#!/usr/bin/env python3
"""
D2R HD Static UI & Icons Baker (`tools/d2r-baker/bake_d2r_ui.py`).

Composes real Diablo II: Resurrected `.sprite` (`SpA1`) assets into `2x` / `4x` WebP sheets
aligned to exact Diablo II v1.13c logical coordinates and hitboxes (Hybrid Zero-Drift),
without modifying gameplay rules or 1.13c slot grids (e.g., Stash remains strictly 6x8 LoD).

Usage:
  python3 tools/d2r-baker/bake_d2r_ui.py --d2r-dir ~/d2r-data/extracted-hd --out-root public/d2r-ui --phase u1
  python3 tools/d2r-baker/bake_d2r_ui.py --phase all
"""
from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

_THIS_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _THIS_DIR.parents[1]
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_sprite import decode_d2r_sprite, slice_spa1_strip  # noqa: E402

ALL_PHASES = ("u1", "u2", "u3", "u4", "u5", "u6")


def resolve_default_d2r_dir() -> Path:
    env_dir = os.environ.get("D2R_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return (Path.home() / "d2r-data" / "extracted-hd").resolve()


def resolve_default_vanilla_ui_dir() -> Path:
    env_dir = os.environ.get("D2_VANILLA_UI_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    local = _REPO_ROOT / "public" / "ui"
    if (local / "manifest.json").is_file() and (local / "ctrlpnl-800.png").is_file():
        return local.resolve()
    # Inside a git worktree, fall back to the shared primary checkout's public/ui/.
    try:
        proc = subprocess.run(
            ["git", "-C", str(_REPO_ROOT), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            common = (_REPO_ROOT / proc.stdout.strip()).resolve()
            candidate = common.parent / "public" / "ui"
            if (candidate / "manifest.json").is_file():
                return candidate
    except OSError:
        pass
    return local.resolve()


@dataclass
class BakeContext:
    d2r_dir: Path
    out_root: Path
    vanilla_ui_dir: Path
    bcdec_bin: Path | None = None
    _sprite_cache: dict[str, Image.Image] = field(default_factory=dict)
    _frames_cache: dict[str, list[Image.Image]] = field(default_factory=dict)
    _vanilla_manifest: dict[str, Any] | None = None
    _font_cache: dict[tuple[str, int], ImageFont.FreeTypeFont] = field(default_factory=dict)

    @property
    def ui_root(self) -> Path:
        return self.d2r_dir / "data" / "hd" / "global" / "ui"

    def sprite_path(self, rel: str) -> Path:
        p = self.ui_root / rel
        if not p.is_file():
            raise FileNotFoundError(f"Missing required D2R UI sprite: {rel} (expected {p})")
        return p

    def load_sprite(self, rel: str) -> Image.Image:
        cached = self._sprite_cache.get(rel)
        if cached is not None:
            return cached.copy()
        img = decode_d2r_sprite(self.sprite_path(rel).read_bytes(), bcdec_bin=self.bcdec_bin).convert("RGBA")
        self._sprite_cache[rel] = img
        return img.copy()

    def load_frames(self, rel: str, *, allow_irregular: bool = True) -> list[Image.Image]:
        cached = self._frames_cache.get(rel)
        if cached is not None:
            return [f.copy() for f in cached]
        frames = [
            f.convert("RGBA")
            for f in slice_spa1_strip(
                self.sprite_path(rel).read_bytes(),
                bcdec_bin=self.bcdec_bin,
                allow_irregular=allow_irregular,
            )
        ]
        self._frames_cache[rel] = frames
        return [f.copy() for f in frames]

    def load_vanilla(self, rel: str) -> Image.Image:
        p = self.vanilla_ui_dir / rel
        if not p.is_file():
            raise FileNotFoundError(f"Missing vanilla 1.13c reference UI asset: {rel} (expected {p})")
        return Image.open(p).convert("RGBA")

    def has_vanilla(self, rel: str) -> bool:
        return (self.vanilla_ui_dir / rel).is_file()

    def vanilla_manifest(self) -> dict[str, Any]:
        if self._vanilla_manifest is None:
            p = self.vanilla_ui_dir / "manifest.json"
            if not p.is_file():
                raise FileNotFoundError(f"Missing vanilla UI manifest: {p}")
            self._vanilla_manifest = json.loads(p.read_text(encoding="utf-8"))
        return self._vanilla_manifest

    def load_font(self, name: str, size: int) -> ImageFont.FreeTypeFont:
        key = (name, size)
        cached = self._font_cache.get(key)
        if cached is not None:
            return cached
        candidates = [
            self.d2r_dir / "data" / "hd" / "local" / "font" / name,
            self.d2r_dir / "data" / "local" / "font" / name,
            self.d2r_dir / "data" / "hd" / "global" / "font" / name,
        ]
        for c in candidates:
            if c.is_file():
                f = ImageFont.truetype(str(c), size)
                self._font_cache[key] = f
                return f
        # Fallback search in extracted fonts directory (small flat scan)
        for p in sorted((self.d2r_dir / "data").glob("**/*")):
            if p.is_file() and p.name.lower() == name.lower():
                f = ImageFont.truetype(str(p), size)
                self._font_cache[key] = f
                return f
        raise FileNotFoundError(f"Missing D2R font: {name} under {self.d2r_dir / 'data'}")


# ---------------------------------------------------------------------------
# Image composition utilities
# ---------------------------------------------------------------------------

def save_webp(img: Image.Image, dest: Path, *, quality: int = 92, lossless: bool = False) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    rgba = img.convert("RGBA")
    if lossless:
        rgba.save(dest, format="WEBP", lossless=True, method=4)
    else:
        rgba.save(dest, format="WEBP", quality=quality, method=5, exact=False)


def record_sheet(
    sheets: dict[str, Any],
    out_dir: Path,
    key: str,
    rel_file: str,
    group: str,
    img: Image.Image,
    logical_w: int,
    logical_h: int,
    scale: int,
    *,
    quality: int = 92,
    lossless: bool = False,
) -> None:
    phys_w = logical_w * scale
    phys_h = logical_h * scale
    if img.size != (phys_w, phys_h):
        raise ValueError(
            f"Sheet {key!r} size mismatch: got {img.size}, expected {(phys_w, phys_h)} "
            f"(logical {logical_w}x{logical_h} @ {scale}x)"
        )
    dest = out_dir / rel_file
    save_webp(img, dest, quality=quality, lossless=lossless)
    # Keep per-sheet payloads safely inside verify-d2r-ui budget (2 MB).
    if not lossless and dest.stat().st_size > 1_900_000:
        save_webp(img, dest, quality=80, lossless=False)
    sheets[key] = {
        "file": rel_file,
        "group": group,
        "logicalW": logical_w,
        "logicalH": logical_h,
        "physW": phys_w,
        "physH": phys_h,
        "scaleX": scale,
        "scaleY": scale,
    }


def merge_json_manifest(path: Path, top_key: str | None, updates: dict[str, Any]) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        data = json.loads(path.read_text(encoding="utf-8"))
    else:
        data = {"schema": 1}
    data["schema"] = 1
    if top_key is not None:
        bucket = dict(data.get(top_key) or {})
        bucket.update(updates)
        data[top_key] = bucket
    else:
        data.update(updates)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return data


def resize_hq(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    return img.convert("RGBA").resize(size, Image.LANCZOS)


def fit_contain(img: Image.Image, w: int, h: int, pad: int = 0) -> Image.Image:
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    tw = max(1, w - 2 * pad)
    th = max(1, h - 2 * pad)
    iw, ih = img.size
    if iw <= 0 or ih <= 0:
        return canvas
    s = min(tw / iw, th / ih)
    nw = max(1, round(iw * s))
    nh = max(1, round(ih * s))
    resized = resize_hq(img, (nw, nh))
    canvas.alpha_composite(resized, ((w - nw) // 2, (h - nh) // 2))
    return canvas


def fit_cover(img: Image.Image, w: int, h: int, align_y: float = 0.5) -> Image.Image:
    iw, ih = img.size
    s = max(w / iw, h / ih)
    nw = max(w, round(iw * s))
    nh = max(h, round(ih * s))
    resized = resize_hq(img, (nw, nh))
    x0 = (nw - w) // 2
    y0 = round((nh - h) * align_y)
    return resized.crop((x0, y0, x0 + w, y0 + h))


def trim_alpha(img: Image.Image, threshold: int = 8) -> Image.Image:
    rgba = img.convert("RGBA")
    a = np.asarray(rgba)[:, :, 3]
    ys, xs = np.where(a > threshold)
    if len(xs) == 0:
        return rgba
    return rgba.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))


def adjust_brightness(img: Image.Image, factor: float, *, contrast: float = 1.0) -> Image.Image:
    rgba = img.convert("RGBA")
    r, g, b, a = rgba.split()
    rgb = Image.merge("RGB", (r, g, b))
    if factor != 1.0:
        rgb = ImageEnhance.Brightness(rgb).enhance(factor)
    if contrast != 1.0:
        rgb = ImageEnhance.Contrast(rgb).enhance(contrast)
    nr, ng, nb = rgb.split()
    return Image.merge("RGBA", (nr, ng, nb, a))


def recolor_globe_liquid(red_globe: Image.Image, mode: str) -> Image.Image:
    """Recolor D2R crimson globe liquid into vibrant life (red), mana (sapphire), or poison (emerald)."""
    arr = np.asarray(red_globe.convert("RGBA"), dtype=np.float32) / 255.0
    r, g, b, a = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2], arr[:, :, 3]
    lum = np.clip(0.65 * r + 0.25 * g + 0.10 * b, 0.0, 1.0)
    # Lift midtones subtly so globe liquid reads brightly behind D2R glass overlay.
    lifted = np.power(lum, 0.78)
    spec = np.clip((lum - 0.62) / 0.38, 0.0, 1.0) ** 1.6
    out = np.zeros_like(arr)
    if mode == "life":
        out[:, :, 0] = np.clip(lifted * 1.10 + spec * 0.20, 0.0, 1.0)
        out[:, :, 1] = np.clip(np.power(lum, 1.55) * 0.34 + spec * 0.14, 0.0, 1.0)
        out[:, :, 2] = np.clip(np.power(lum, 1.85) * 0.22 + spec * 0.12, 0.0, 1.0)
    elif mode == "mana":
        out[:, :, 0] = np.clip(np.power(lum, 1.65) * 0.24 + spec * 0.18, 0.0, 1.0)
        out[:, :, 1] = np.clip(np.power(lum, 1.12) * 0.54 + spec * 0.24, 0.0, 1.0)
        out[:, :, 2] = np.clip(lifted * 1.15 + spec * 0.22, 0.0, 1.0)
    elif mode == "poison":
        out[:, :, 0] = np.clip(np.power(lum, 1.55) * 0.26 + spec * 0.14, 0.0, 1.0)
        out[:, :, 1] = np.clip(lifted * 1.06 + spec * 0.20, 0.0, 1.0)
        out[:, :, 2] = np.clip(np.power(lum, 1.70) * 0.20 + spec * 0.10, 0.0, 1.0)
    else:
        raise ValueError(f"Unknown globe mode: {mode}")
    out[:, :, 3] = a
    return Image.fromarray(np.round(out * 255.0).astype(np.uint8), mode="RGBA")


def build_blank_stone_button(ctx: BakeContext, size: int) -> Image.Image:
    """Create a square D2R gothic stone/gold-beveled button plate from real D2R repair_button + panel_bg."""
    rep = ctx.load_frames("panel/vendors/repair_button.sprite")[0]
    bg = ctx.load_sprite("panel/panel_bg.sprite")
    plate = resize_hq(rep, (size, size))
    # Replace central anvil glyph with dark hammered stone from panel_bg.
    inset = max(6, round(size * 0.19))
    inner = size - 2 * inset
    stone = resize_hq(bg.crop((320, 420, 620, 720)), (inner, inner))
    stone = adjust_brightness(stone, 0.92, contrast=1.12)
    # Soft inner bevel shadow
    d = ImageDraw.Draw(stone)
    d.rectangle([0, 0, inner - 1, inner - 1], outline=(8, 7, 6, 220), width=max(1, size // 32))
    plate.alpha_composite(stone, (inset, inset))
    return plate


def make_button_pair(base_up: Image.Image, glyph: Image.Image | None, size: int, glyph_pad: float = 0.22) -> tuple[Image.Image, Image.Image]:
    """Composite a D2R glyph onto a square button plate in (up, pressed) states."""
    up = base_up.copy()
    down = adjust_brightness(base_up, 0.72, contrast=1.08)
    if glyph is not None:
        trimmed = trim_alpha(glyph, threshold=16)
        pad = round(size * glyph_pad)
        fitted = fit_contain(trimmed, size, size, pad=pad)
        up.alpha_composite(fitted, (0, 0))
        fitted_dn = adjust_brightness(fitted, 0.78)
        shift = max(1, size // 40)
        down.alpha_composite(fitted_dn, (shift, shift))
    return up, down


def nine_slice_box(
    src: Image.Image,
    out_w: int,
    out_h: int,
    border_l: int,
    border_t: int,
    border_r: int,
    border_b: int,
    dst_l: int,
    dst_t: int,
    dst_r: int,
    dst_b: int,
) -> Image.Image:
    """9-slice stretch `src` into `(out_w, out_h)` preserving corner crispness."""
    sw, sh = src.size
    out = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
    mw_s = max(1, sw - border_l - border_r)
    mh_s = max(1, sh - border_t - border_b)
    mw_d = max(0, out_w - dst_l - dst_r)
    mh_d = max(0, out_h - dst_t - dst_b)

    def blit(sx0: int, sy0: int, sx1: int, sy1: int, dx0: int, dy0: int, dw: int, dh: int) -> None:
        if dw <= 0 or dh <= 0 or sx1 <= sx0 or sy1 <= sy0:
            return
        out.paste(resize_hq(src.crop((sx0, sy0, sx1, sy1)), (dw, dh)), (dx0, dy0))

    blit(0, 0, border_l, border_t, 0, 0, dst_l, dst_t)
    blit(border_l, 0, border_l + mw_s, border_t, dst_l, 0, mw_d, dst_t)
    blit(sw - border_r, 0, sw, border_t, out_w - dst_r, 0, dst_r, dst_t)
    blit(0, border_t, border_l, border_t + mh_s, 0, dst_t, dst_l, mh_d)
    blit(border_l, border_t, border_l + mw_s, border_t + mh_s, dst_l, dst_t, mw_d, mh_d)
    blit(sw - border_r, border_t, sw, border_t + mh_s, out_w - dst_r, dst_t, dst_r, mh_d)
    blit(0, sh - border_b, border_l, sh, 0, out_h - dst_b, dst_l, dst_b)
    blit(border_l, sh - border_b, border_l + mw_s, sh, dst_l, out_h - dst_b, mw_d, dst_b)
    blit(sw - border_r, sh - border_b, sw, sh, out_w - dst_r, out_h - dst_b, dst_r, dst_b)
    return out


def render_gold_glyph(ctx: BakeContext, text: str, font_name: str, font_size: int, fill_top=(245, 222, 162), fill_bot=(178, 134, 62)) -> Image.Image:
    """Render embossed metallic gold Exocet text using authentic D2R fonts."""
    font = ctx.load_font(font_name, font_size)
    tmp = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    dt = ImageDraw.Draw(tmp)
    bbox = dt.textbbox((0, 0), text, font=font)
    tw = max(1, bbox[2] - bbox[0])
    th = max(1, bbox[3] - bbox[1])
    pad = max(6, font_size // 6)
    w, h = tw + 2 * pad, th + 2 * pad
    ox, oy = pad - bbox[0], pad - bbox[1]

    # Mask of text
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).text((ox, oy), text, font=font, fill=255)

    # Vertical metallic gradient
    grad = np.zeros((h, w, 4), dtype=np.uint8)
    t = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None]
    for c in range(3):
        grad[:, :, c] = np.round(fill_top[c] * (1.0 - t) + fill_bot[c] * t).astype(np.uint8)
    grad[:, :, 3] = np.asarray(mask)
    fg = Image.fromarray(grad, mode="RGBA")

    # Dark drop shadow + subtle 1px dark outline
    shadow_mask = mask.filter(ImageFilter.GaussianBlur(radius=max(1.0, font_size / 22.0)))
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    shadow = Image.new("RGBA", (w, h), (8, 5, 3, 235))
    shadow.putalpha(shadow_mask)
    off = max(1, font_size // 18)
    out.alpha_composite(shadow, (off, off))
    out.alpha_composite(shadow, (0, 1))
    out.alpha_composite(fg, (0, 0))
    return out


def make_spinning_pentagram_strip(ctx: BakeContext, frames_count: int, frame_w: int, frame_h: int, scale: int) -> Image.Image:
    """Build a crisp spinning crimson medallion strip from D2R's talrashasymbol."""
    sym = trim_alpha(ctx.load_frames("panel/quest_log/talrashasymbol.sprite")[0], threshold=20)
    # Tint symbol into classic glowing Diablo crimson/ruby
    arr = np.asarray(sym, dtype=np.float32) / 255.0
    lum = np.clip(0.35 * arr[:, :, 0] + 0.50 * arr[:, :, 1] + 0.15 * arr[:, :, 2], 0.0, 1.0)
    out_arr = np.zeros_like(arr)
    out_arr[:, :, 0] = np.clip(np.power(lum, 0.72) * 1.15, 0.0, 1.0)
    out_arr[:, :, 1] = np.clip(np.power(lum, 1.9) * 0.22, 0.0, 1.0)
    out_arr[:, :, 2] = np.clip(np.power(lum, 2.2) * 0.16, 0.0, 1.0)
    out_arr[:, :, 3] = arr[:, :, 3]
    red_sym = Image.fromarray(np.round(out_arr * 255).astype(np.uint8), mode="RGBA")

    # Add subtle crimson rim ring
    ring_sz = max(red_sym.size) + 24
    base = fit_contain(red_sym, ring_sz, ring_sz, pad=10)
    dr = ImageDraw.Draw(base)
    dr.ellipse([4, 4, ring_sz - 5, ring_sz - 5], outline=(215, 36, 26, 235), width=6)
    dr.ellipse([11, 11, ring_sz - 12, ring_sz - 12], outline=(120, 14, 10, 200), width=3)

    pw, ph = frame_w * scale, frame_h * scale
    strip = Image.new("RGBA", (pw * frames_count, ph), (0, 0, 0, 0))
    for i in range(frames_count):
        angle = (i * math.pi) / frames_count
        cos_a = abs(math.cos(angle))
        horiz = max(0.16, cos_a)
        rot_w = max(2, round(ring_sz * horiz))
        sq = resize_hq(base, (rot_w, ring_sz))
        sq = adjust_brightness(sq, 0.58 + 0.52 * horiz)
        tile = fit_contain(sq, pw, ph, pad=max(1, scale))
        strip.alpha_composite(tile, (i * pw, 0))
    return strip


# ---------------------------------------------------------------------------
# Phase U1: Bottom HUD bar, globes, belt, borders, common controls
# ---------------------------------------------------------------------------

def _compose_ctrlpnl(ctx: BakeContext, fp: Image.Image, logical_w: int, scale: int) -> Image.Image:
    """Compose `ctrlPnl` (800x104) or `ctrlPnl640` (640x104) onto exact 1.13c slot coordinates."""
    logical_h = 104
    w, h = logical_w * scale, logical_h * scale
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    is640 = logical_w == 640
    dx = -80 if is640 else 0

    def S(v: float) -> int:
        return round(v * scale)

    # Extract authentic D2R structural pieces from `front_panel.sprite` (2822x415).
    bar_bg_left = fp.crop((620, 216, 1190, 415))
    top_rail = fp.crop((645, 216, 2175, 258))
    bar_body_fill = fp.crop((620, 258, 650, 415))  # ornate wrought-iron endcap
    stamina_well = fp.crop((670, 258, 1185, 398))
    compass_medallion = fp.crop((1368, 252, 1456, 404))
    belt_tray = fp.crop((1666, 268, 2170, 398))
    skill_well = fp.crop((1210, 256, 1362, 400))

    # 1. Center horizontal stone bar spine (y=50..104 logical; top 496..600 -> bar starts at 546)
    bar_x0 = 108
    bar_x1 = logical_w - 108
    bar_y0 = 51
    bar_h = logical_h - bar_y0

    # Fill dark gothic stone interior from panel_bg across center bar (leaving skill windows open later)
    pbg = ctx.load_sprite("panel/panel_bg.sprite")
    stone_strip = adjust_brightness(pbg.crop((120, 1200, 1040, 1420)), 0.72, contrast=1.18)
    out.paste(resize_hq(stone_strip, (S(bar_x1 - bar_x0), S(bar_h))), (S(bar_x0), S(bar_y0)))

    # Tile D2R wrought-iron relief between skill slots and globes/center
    left_mid_x0 = 165
    left_mid_x1 = 252 + dx
    if left_mid_x1 > left_mid_x0:
        out.alpha_composite(
            resize_hq(bar_bg_left.crop((0, 42, 120, 199)), (S(left_mid_x1 - left_mid_x0), S(bar_h))),
            (S(left_mid_x0), S(bar_y0)),
        )
    right_mid_x0 = 548 + dx
    right_mid_x1 = logical_w - 165
    if right_mid_x1 > right_mid_x0:
        out.alpha_composite(
            resize_hq(bar_bg_left.crop((0, 42, 120, 199)).transpose(Image.FLIP_LEFT_RIGHT), (S(right_mid_x1 - right_mid_x0), S(bar_h))),
            (S(right_mid_x0), S(bar_y0)),
        )

    # 2. Recessed gold-trimmed functional wells at EXACT 1.13c coordinates (offset by y - 496):
    # Stamina + Run + Exp well: x=250..380, y=58..100
    out.alpha_composite(resize_hq(stamina_well, (S(130), S(42))), (S(250 + dx), S(58)))
    # Carve clean dark recessed troughs for exp bar (256..375, y=66..68), run btn (255..271, y=74..94), stamina (273..375, y=77..95)
    dr = ImageDraw.Draw(out)
    dr.rectangle([S(255 + dx), S(65), S(376 + dx), S(69)], fill=(6, 5, 4, 245), outline=(128, 102, 54, 220), width=max(1, scale // 2))
    dr.rectangle([S(272 + dx), S(76), S(376 + dx), S(96)], fill=(10, 8, 6, 245), outline=(112, 88, 46, 210), width=max(1, scale // 2))
    dr.rectangle([S(254 + dx), S(73), S(272 + dx), S(95)], fill=(8, 7, 5, 245), outline=(120, 94, 48, 220), width=max(1, scale // 2))

    # Center compass medallion: x=380..418, y=56..101 (menu toggle sits at x=392..407, y=64..88)
    out.alpha_composite(resize_hq(compass_medallion, (S(38), S(45))), (S(380 + dx), S(56)))

    # 4-slot gold-trimmed potion belt tray: x=420..547, y=63..98 (slots start x=423, y=66)
    out.alpha_composite(resize_hq(belt_tray, (S(127), S(35))), (S(420 + dx), S(63)))

    # Left & right skill icon recessed gold frames: x=115..167 and x=(W-167)..(W-115), y=54..104
    out.alpha_composite(resize_hq(skill_well, (S(52), S(50))), (S(115), S(54)))
    out.alpha_composite(resize_hq(skill_well, (S(52), S(50))), (S(logical_w - 167), S(54)))

    # Subtle top & bottom iron battlement/trim rails across center bar
    out.alpha_composite(resize_hq(top_rail, (S(bar_x1 - bar_x0), S(10))), (S(bar_x0), S(bar_y0 - 2)))
    bottom_trim = resize_hq(fp.crop((645, 398, 2175, 415)), (S(bar_x1 - bar_x0), S(5)))
    out.alpha_composite(bottom_trim, (S(bar_x0), S(logical_h - 5)))

    # Small endcap molding flanking the inner edges of both globes
    out.alpha_composite(resize_hq(bar_body_fill, (S(10), S(bar_h))), (S(107), S(bar_y0)))
    out.alpha_composite(
        resize_hq(bar_body_fill.transpose(Image.FLIP_LEFT_RIGHT), (S(10), S(bar_h))),
        (S(logical_w - 117), S(bar_y0)),
    )

    # 3. Left Angel & Right Demon sculpted stone pedestals flanking the globes.
    # In front_panel (2822x415):
    #   Left globe center=(435, 232), r=170; Angel body spans x=0..300, y=42..415.
    #   In ctrlPnl (logical_w x 104):
    #   Left globe is x=29..109, y=11..91 (center=(69, 51), r=40).
    angel_crop = fp.crop((92, 34, 622, 415))
    angel_scaled = resize_hq(angel_crop, (S(116), S(98)))
    # Carve transparent hole where the life liquid globe sits (cx=69, cy=51, r=39)
    angel_arr = np.asarray(angel_scaled).copy()
    yy, xx = np.mgrid[0 : angel_arr.shape[0], 0 : angel_arr.shape[1]]
    dist_l = np.hypot(xx - S(69), yy - S(51 - 6))
    angel_arr[dist_l < S(38.5), 3] = np.minimum(angel_arr[dist_l < S(38.5), 3], 0)
    out.alpha_composite(Image.fromarray(angel_arr, mode="RGBA"), (0, S(6)))

    demon_crop = fp.crop((2203, 0, 2733, 415))
    demon_scaled = resize_hq(demon_crop, (S(116), S(104)))
    demon_arr = np.asarray(demon_scaled).copy()
    yy, xx = np.mgrid[0 : demon_arr.shape[0], 0 : demon_arr.shape[1]]
    local_cx = S((logical_w - 71) - (logical_w - 116))  # MANA_GLOBE x=689..769 -> cx=729 = W-71
    dist_r = np.hypot(xx - local_cx, yy - S(51))
    demon_arr[dist_r < S(38.5), 3] = np.minimum(demon_arr[dist_r < S(38.5), 3], 0)
    out.alpha_composite(Image.fromarray(demon_arr, mode="RGBA"), (S(logical_w - 116), 0))

    # 4. Crisp recessed dark stone wells behind the two skill slots so the 48x48 icons sit cleanly.
    dr = ImageDraw.Draw(out)
    dr.rectangle([S(117), S(56), S(164), S(103)], fill=(6, 5, 4, 235), outline=(146, 118, 64, 230), width=max(1, scale))
    dr.rectangle([S(logical_w - 165), S(56), S(logical_w - 118), S(103)], fill=(6, 5, 4, 235), outline=(146, 118, 64, 230), width=max(1, scale))

    # 5. Subtle gothic stat/skill plus button socket recesses (matching 206,66 and 563+dx,66)
    if not is640:
        for sx in (206, 563):
            out.alpha_composite(resize_hq(skill_well, (S(34), S(34))), (S(sx - 2), S(64)))
    else:
        for sx in (126, 483):
            pass  # 640 has tight center bar; levelSocket draws on top when points > 0

    return out


def _compose_globe_overlap(fp: Image.Image, side: str, scale: int) -> Image.Image:
    """Extract crisp D2R translucent glass sphere sheen + sculpted angel/demon fingers."""
    lw, lh = 82, 88
    pw, ph = lw * scale, lh * scale
    # Measured 4K glass globe centers in front_panel.sprite (2822x415):
    #   left  = (436.0, 235.0), r = 171.0
    #   right = (2409.0, 233.5), r = 171.0
    r_fp = 171.0
    k = r_fp / 40.0  # 4.275 source px per logical px (matches 80x80 globe liquid)
    if side == "left":
        # Drawn at (28, 507); globe liquid is (29, 507, 80, 80) -> center (41, 40)
        cx_fp, cy_fp = 436.0, 235.0
        cx_log, cy_log = 41.0, 40.0
    else:
        # Drawn at (690, 503); globe liquid is (689, 507, 80, 80) -> center (39, 44)
        cx_fp, cy_fp = 2409.0, 233.5
        cx_log, cy_log = 39.0, 44.0

    crop = fp.crop((
        round(cx_fp - cx_log * k),
        round(cy_fp - cy_log * k),
        round(cx_fp + (lw - cx_log) * k),
        round(cy_fp + (lh - cy_log) * k),
    ))
    img = resize_hq(crop, (pw, ph))
    cx, cy, r = cx_log * scale, cy_log * scale, 40.5 * scale

    # Mask smoothly outside the glass sphere (keeping slightly wider band where fingers grip top/bottom).
    arr = np.asarray(img, dtype=np.float32)
    yy, xx = np.mgrid[0:ph, 0:pw]
    dist = np.hypot(xx - cx, yy - cy)
    # Inside sphere: preserve glass sheen/scratches and finger overlaps (slightly boost rim & cap dark interior opacity)
    in_glass = dist <= r + 1.5 * scale
    # Outside sphere: keep only narrow top/bottom fingertip arcs (|x - cx| < 0.55*r and r < dist < r + 7*scale)
    finger_arc = (dist <= r + 6.5 * scale) & (np.abs(xx - cx) < r * 0.62)
    keep = in_glass | finger_arc
    arr[~keep, 3] = 0.0
    # Smooth 2px feather on outer rim where not a finger arc
    feather = (dist > r) & (dist <= r + 2.0 * scale) & (~finger_arc)
    arr[feather, 3] *= np.clip((r + 2.0 * scale - dist[feather]) / (2.0 * scale), 0.0, 1.0)
    # Keep dark interior glass transparent so liquid shines vividly while preserving specular scratches & dark rim shading
    core = (dist < r * 0.78) & (arr[:, :, 3] < 140)
    arr[core, 3] *= 0.65
    return Image.fromarray(np.round(np.clip(arr, 0, 255)).astype(np.uint8), mode="RGBA")


def _compose_border(ctx: BakeContext, side: str, scale: int) -> Image.Image:
    """Compose `borderLeft` or `borderRight` (400x553 @ 2x) from D2R `sidepanel_l/r` + hinge."""
    lw, lh = 400, 553
    pw, ph = lw * scale, lh * scale
    is_left = side == "left"
    src = ctx.load_sprite("panel/docking_bar/sidepanel_l.sprite" if is_left else "panel/docking_bar/sidepanel_r.sprite")
    hinge = ctx.load_sprite("panel/docking_bar/sidepanel_hinge_l.sprite" if is_left else "panel/docking_bar/sidepanel_hinge_r.sprite")
    # Vanilla hole: left x=80..400 y=61..491; right x=0..320 y=61..491
    # D2R sidepanel_l (739x2160) hole: x=239..738 y=205..1709
    # D2R sidepanel_r (739x2160) hole: x=0..499 y=205..1709
    out = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    S = lambda v: round(v * scale)

    if is_left:
        # Left vertical pillar (80x553)
        pillar = resize_hq(src.crop((0, 0, 239, 2160)), (S(80), S(553)))
        out.paste(pillar, (0, 0))
        # Top horizontal arch (320x61) at x=80..400, y=0..61
        top_bar = resize_hq(src.crop((239, 0, 739, 205)), (S(320), S(61)))
        out.paste(top_bar, (S(80), 0))
        # Bottom horizontal arch (320x62) at x=80..400, y=491..553
        bot_bar = resize_hq(src.crop((239, 1709, 739, 2160)), (S(320), S(62)))
        out.paste(bot_bar, (S(80), S(491)))
        # Center ornate brass hinge
        hg = fit_contain(trim_alpha(hinge), S(78), S(106))
        out.alpha_composite(hg, (S(1), S(223)))
    else:
        pillar = resize_hq(src.crop((500, 0, 739, 2160)), (S(80), S(553)))
        out.paste(pillar, (S(320), 0))
        top_bar = resize_hq(src.crop((0, 0, 500, 205)), (S(320), S(61)))
        out.paste(top_bar, (0, 0))
        bot_bar = resize_hq(src.crop((0, 1709, 500, 2160)), (S(320), S(62)))
        out.paste(bot_bar, (0, S(491)))
        hg = fit_contain(trim_alpha(hinge), S(78), S(106))
        out.alpha_composite(hg, (S(321), S(223)))
    return out


def _compose_boxpieces(ctx: BakeContext, scale: int) -> Image.Image:
    """Build `boxPieces` (308x15 = 22 frames of 14x15) from D2R `tooltipborder.sprite`."""
    lw, lh = 308, 15
    fw, fh = 14 * scale, 15 * scale
    strip = Image.new("RGBA", (lw * scale, lh * scale), (0, 0, 0, 0))
    # Sample rich antique gold/iron trim line from tooltipborder & panel_bg
    tb = ctx.load_frames("panel/tooltipborder/tooltipborder.sprite")
    # tb[0] = TL ornate corner, tb[1] = T gold line, tb[2] = TR, tb[3] = L, tb[5] = R, tb[6] = BL, tb[7] = B, tb[8] = BR
    gold_hi = (196, 162, 92, 255)
    gold_mid = (142, 112, 58, 255)
    gold_dk = (58, 42, 22, 255)

    def frame_box(idx: int) -> Image.Image:
        f = Image.new("RGBA", (fw, fh), (0, 0, 0, 0))
        d = ImageDraw.Draw(f)
        S = scale
        # Match exact vanilla 14x15 opaque strokes (so drawStoneBoxFrame joins seamlessly!)
        if idx == 0:  # TL corner
            d.rectangle([1 * S, 1 * S, 13 * S - 1, 4 * S - 1], fill=gold_mid, outline=gold_dk)
            d.rectangle([1 * S, 1 * S, 4 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.line([(2 * S, 2 * S), (12 * S, 2 * S)], fill=gold_hi, width=max(1, S // 2))
            d.line([(2 * S, 2 * S), (2 * S, 12 * S)], fill=gold_hi, width=max(1, S // 2))
            # Corner filigree tint from D2R tooltipborder[0]
            c0 = resize_hq(tb[0].crop((0, 0, 24, 24)), (8 * S, 8 * S))
            f.alpha_composite(c0, (2 * S, 2 * S))
        elif idx == 1:  # TR corner
            d.rectangle([1 * S, 1 * S, 13 * S - 1, 4 * S - 1], fill=gold_mid, outline=gold_dk)
            d.rectangle([10 * S, 1 * S, 13 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.line([(2 * S, 2 * S), (12 * S, 2 * S)], fill=gold_hi, width=max(1, S // 2))
            d.line([(11 * S, 2 * S), (11 * S, 12 * S)], fill=gold_hi, width=max(1, S // 2))
            c2 = resize_hq(tb[2].crop((24, 0, 48, 24)), (8 * S, 8 * S))
            f.alpha_composite(c2, (4 * S, 2 * S))
        elif idx in (2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21):  # top / bottom edges (y=1..3)
            d.rectangle([0, 1 * S, fw - 1, 4 * S - 1], fill=gold_mid)
            d.line([(0, 1 * S), (fw - 1, 1 * S)], fill=gold_hi, width=max(1, S // 2))
            d.line([(0, 4 * S - 1), (fw - 1, 4 * S - 1)], fill=gold_dk, width=max(1, S // 2))
        elif idx == 8:  # BL corner
            d.rectangle([1 * S, 10 * S, 13 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.rectangle([1 * S, 1 * S, 4 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.line([(2 * S, 11 * S), (12 * S, 11 * S)], fill=gold_hi, width=max(1, S // 2))
            d.line([(2 * S, 2 * S), (2 * S, 12 * S)], fill=gold_hi, width=max(1, S // 2))
            c6 = resize_hq(tb[6].crop((0, 24, 24, 48)), (8 * S, 8 * S))
            f.alpha_composite(c6, (2 * S, 4 * S))
        elif idx == 9:  # BR corner
            d.rectangle([1 * S, 10 * S, 13 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.rectangle([10 * S, 1 * S, 13 * S - 1, 13 * S - 1], fill=gold_mid, outline=gold_dk)
            d.line([(2 * S, 11 * S), (12 * S, 11 * S)], fill=gold_hi, width=max(1, S // 2))
            d.line([(11 * S, 2 * S), (11 * S, 12 * S)], fill=gold_hi, width=max(1, S // 2))
            c8 = resize_hq(tb[8].crop((24, 24, 48, 48)), (8 * S, 8 * S))
            f.alpha_composite(c8, (4 * S, 4 * S))
        elif idx in (10, 11, 12, 13, 14, 15):  # left / right edges (x=5..7)
            d.rectangle([5 * S, 0, 8 * S - 1, fh - 1], fill=gold_mid)
            d.line([(5 * S, 0), (5 * S, fh - 1)], fill=gold_hi, width=max(1, S // 2))
            d.line([(8 * S - 1, 0), (8 * S - 1, fh - 1)], fill=gold_dk, width=max(1, S // 2))
        return f

    for i in range(22):
        strip.alpha_composite(frame_box(i), (i * fw, 0))
    return strip


def _compose_textslid(ctx: BakeContext, scale: int) -> Image.Image:
    """Build `textSlid` (204x13 = 17 frames of 12x13) from D2R scrollbar sprites."""
    fw, fh = 12 * scale, 13 * scale
    strip = Image.new("RGBA", (204 * scale, 13 * scale), (0, 0, 0, 0))
    up_arr = ctx.load_frames("panel/modals/modal_up_arrow.sprite")
    dn_arr = ctx.load_frames("panel/modals/modal_down_arrow.sprite")
    thumb = ctx.load_sprite("frontend/hd/final/frontend_scrollindicator.sprite")
    track = ctx.load_sprite("frontend/hd/final/frontend_scrollbarsmall.sprite")
    # Also seed frames 0..7 with crisp gold borders matching vanilla 12x13 corners
    van = ctx.load_vanilla("textslid.png")
    strip.paste(resize_hq(van.crop((0, 0, 8 * 12, 13)), (8 * fw, fh)), (0, 0))
    # 8: down normal, 9: up normal, 10: down pressed, 11: up pressed
    strip.alpha_composite(resize_hq(dn_arr[0], (fw, fh)), (8 * fw, 0))
    strip.alpha_composite(resize_hq(up_arr[0], (fw, fh)), (9 * fw, 0))
    strip.alpha_composite(resize_hq(dn_arr[2], (fw, fh)), (10 * fw, 0))
    strip.alpha_composite(resize_hq(up_arr[2], (fw, fh)), (11 * fw, 0))
    # 12: thumb, 13: track, 14..16: bar highlights/thumb variants
    strip.alpha_composite(resize_hq(thumb, (fw, fh)), (12 * fw, 0))
    strip.alpha_composite(resize_hq(track.crop((0, 120, 36, 360)), (fw, fh)), (13 * fw, 0))
    for i, br in ((14, 0.9), (15, 1.05), (16, 1.15)):
        strip.alpha_composite(adjust_brightness(resize_hq(thumb, (fw, fh)), br), (i * fw, 0))
    return strip


def _compose_minipanel_bg(ctx: BakeContext, lw: int, lh: int, scale: int) -> Image.Image:
    modal = ctx.load_sprite("panel/modals/modal_no_title_bg.sprite")
    # Dark gothic bar with brass trim
    bg = nine_slice_box(modal, lw * scale, lh * scale, 48, 36, 48, 36, 6 * scale, 4 * scale, 6 * scale, 4 * scale)
    bg = adjust_brightness(bg, 0.78, contrast=1.18)
    d = ImageDraw.Draw(bg)
    d.rectangle([0, 0, lw * scale - 1, lh * scale - 1], outline=(168, 136, 74, 245), width=max(1, scale))
    return bg


def bake_u1(ctx: BakeContext) -> None:
    """Phase U1: Bottom HUD bar, globes, belt, borders, common controls."""
    sheets_dir = ctx.out_root / "sheets"
    sheets: dict[str, Any] = {}
    fp = ctx.load_sprite("panel/hud_02/front_panel.sprite")

    # 1. Control panels (800 & 640)
    record_sheet(sheets, sheets_dir, "ctrlPnl", "ctrlPnl.webp", "hud", _compose_ctrlpnl(ctx, fp, 800, 2), 800, 104, 2)
    record_sheet(sheets, sheets_dir, "ctrlPnl640", "ctrlPnl640.webp", "hud", _compose_ctrlpnl(ctx, fp, 640, 2), 640, 104, 2)

    # 2. Globes (4x = 320x320) & overlaps (4x = 328x352)
    globe_frames = ctx.load_frames("panel/hud_02/healthmanaanimation/healthidle/4k/globe_health_man_idle.sprite")
    globe_base = resize_hq(globe_frames[min(12, len(globe_frames) - 1)], (320, 320))
    record_sheet(sheets, sheets_dir, "globeLife", "globeLife.webp", "hud", recolor_globe_liquid(globe_base, "life"), 80, 80, 4)
    record_sheet(sheets, sheets_dir, "globeMana", "globeMana.webp", "hud", recolor_globe_liquid(globe_base, "mana"), 80, 80, 4)
    record_sheet(sheets, sheets_dir, "globePoison", "globePoison.webp", "hud", recolor_globe_liquid(globe_base, "poison"), 80, 80, 4)
    record_sheet(sheets, sheets_dir, "overlapLeft", "overlapLeft.webp", "hud", _compose_globe_overlap(fp, "left", 4), 82, 88, 4)
    record_sheet(sheets, sheets_dir, "overlapRight", "overlapRight.webp", "hud", _compose_globe_overlap(fp, "right", 4), 82, 88, 4)

    # 3. Pop-up belt row (125x32 @ 2x)
    belt_row = resize_hq(ctx.load_sprite("panel/hud_02/belt_popped_row.sprite"), (250, 64))
    record_sheet(sheets, sheets_dir, "popbelt", "popbelt.webp", "hud", belt_row, 125, 32, 2)

    # 4. Run/walk button (64x20 = 4 frames of 16x20 @ 2x)
    sprint = ctx.load_frames("panel/hud_02/sprint.sprite")
    run_strip = Image.new("RGBA", (128, 40), (0, 0, 0, 0))
    for dst_i, src_i in enumerate((0, 1, 3, 4)):
        run_strip.alpha_composite(resize_hq(sprint[src_i], (32, 40)), (dst_i * 32, 0))
    record_sheet(sheets, sheets_dir, "runBtn", "runBtn.webp", "hud", run_strip, 64, 20, 2)

    # 5. Menu toggle button (60x24 = 4 frames of 15x24 @ 2x: up, up_dn, dn, dn_dn)
    up_arr = ctx.load_frames("panel/modals/modal_up_arrow.sprite")
    dn_arr = ctx.load_frames("panel/modals/modal_down_arrow.sprite")
    menu_strip = Image.new("RGBA", (120, 48), (0, 0, 0, 0))
    for dst_i, src_im in enumerate((up_arr[0], up_arr[2], dn_arr[0], dn_arr[2])):
        btn = Image.new("RGBA", (30, 48), (22, 19, 15, 255))
        d = ImageDraw.Draw(btn)
        d.rectangle([0, 0, 29, 47], outline=(164, 132, 72, 245), width=2)
        d.rectangle([3, 3, 26, 44], outline=(62, 48, 28, 220), width=1)
        btn.alpha_composite(fit_contain(trim_alpha(src_im), 24, 38), (3, 5))
        menu_strip.alpha_composite(btn, (dst_i * 30, 0))
    record_sheet(sheets, sheets_dir, "menuBtn", "menuBtn.webp", "hud", menu_strip, 60, 24, 2)

    # 6. Mini-panel backgrounds & 18 buttons (360x20 = 18 x 20x20 @ 2x)
    # Vanilla 1.13c pair order: 0=Char, 1=Inv, 2=Skills, 3=Party, 4=Map, 5=Messages, 6=Quests, 7=Menu, 8=Merc
    record_sheet(sheets, sheets_dir, "miniPanel", "miniPanel.webp", "hud", _compose_minipanel_bg(ctx, 176, 26, 2), 176, 26, 2)
    record_sheet(sheets, sheets_dir, "miniPanelSingle", "miniPanelSingle.webp", "hud", _compose_minipanel_bg(ctx, 156, 26, 2), 156, 26, 2)
    # Derive mini-panel custom bezel directly from `inventory.sprite` (wiping inner sword with dark charcoal)
    # so custom Pair 5 (Messages) and Pair 8 (Mercenary) match the exact frame style of the other 7 D2R buttons.
    inv_f = ctx.load_frames("panel/hud_02/inventory.sprite")
    def _make_mp_bezel(src_im: Image.Image) -> Image.Image:
        b = resize_hq(src_im, (40, 40))
        db = ImageDraw.Draw(b)
        db.rectangle([7, 7, 32, 32], fill=(16, 15, 13, 255))
        return b
    mp_bezel_up = _make_mp_bezel(inv_f[0])
    mp_bezel_dn = _make_mp_bezel(inv_f[min(1, len(inv_f) - 1)])

    def _mp_custom_pair(glyph: Image.Image, pad: int = 7) -> tuple[Image.Image, Image.Image]:
        g_up = fit_contain(trim_alpha(glyph, threshold=16), 40, 40, pad=pad)
        u = mp_bezel_up.copy()
        u.alpha_composite(g_up, (0, 0))
        d = mp_bezel_dn.copy()
        d.alpha_composite(adjust_brightness(g_up, 1.25), (0, 1))
        return u, d

    # Crisp golden speech bubble glyph for Pair 5 (Messages)
    chat_glyph = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
    dcg = ImageDraw.Draw(chat_glyph)
    dcg.rounded_rectangle([6, 8, 42, 34], radius=10, fill=(232, 196, 118, 255))
    dcg.polygon([(14, 32), (10, 42), (24, 33)], fill=(232, 196, 118, 255))
    dcg.line([(13, 17), (35, 17)], fill=(42, 32, 16, 240), width=3)
    dcg.line([(13, 24), (30, 24)], fill=(42, 32, 16, 240), width=3)

    # Extract helmet alpha from luminance delta against corner background (sprite has opaque dark backdrop)
    helm_raw = np.asarray(ctx.load_sprite("panel/inventory/inventory_paperdoll_headarmor.sprite").convert("RGBA"), dtype=np.float32)
    h_lum = 0.30 * helm_raw[:, :, 0] + 0.59 * helm_raw[:, :, 1] + 0.11 * helm_raw[:, :, 2]
    h_bg = float(np.percentile(h_lum, 10))
    h_mask = np.clip((h_lum - h_bg - 8.0) / max(24.0, float(np.percentile(h_lum, 98)) - h_bg - 8.0), 0.0, 1.0)
    h_mask *= (helm_raw[:, :, 3] / 255.0)
    h_out = np.zeros_like(helm_raw)
    h_out[:, :, 0] = np.clip(180.0 + h_mask * 75.0, 0, 255)
    h_out[:, :, 1] = np.clip(144.0 + h_mask * 64.0, 0, 255)
    h_out[:, :, 2] = np.clip(74.0 + h_mask * 44.0, 0, 255)
    h_out[:, :, 3] = np.clip(np.power(h_mask, 0.72) * 255.0, 0, 255)
    merc_helm = Image.fromarray(h_out.astype(np.uint8), mode="RGBA")
    mp_pairs: list[tuple[Image.Image, Image.Image]] = []
    for rel in (
        "panel/hud_02/character.sprite",
        "panel/hud_02/inventory.sprite",
        "panel/hud_02/skilltree.sprite",
        "panel/hud_02/messages.sprite",  # 3: Party (3-person icon)
        "panel/hud_02/automap.sprite",   # 4: Automap
    ):
        fs = ctx.load_frames(rel)
        mp_pairs.append((resize_hq(fs[0], (40, 40)), resize_hq(fs[min(1, len(fs) - 1)], (40, 40))))
    mp_pairs.append(_mp_custom_pair(chat_glyph, pad=7))  # 5: Messages (speech bubble)
    for rel in (
        "panel/hud_02/questlog.sprite",   # 6: Quests
        "panel/hud_02/pausemenu.sprite",  # 7: Game Menu
    ):
        fs = ctx.load_frames(rel)
        mp_pairs.append((resize_hq(fs[0], (40, 40)), resize_hq(fs[min(1, len(fs) - 1)], (40, 40))))
    mp_pairs.append(_mp_custom_pair(merc_helm, pad=7))   # 8: Mercenary (gold helm)

    mp_strip = Image.new("RGBA", (720, 40), (0, 0, 0, 0))
    for pair_idx, (u_im, d_im) in enumerate(mp_pairs):
        mp_strip.alpha_composite(u_im, (pair_idx * 80, 0))
        mp_strip.alpha_composite(d_im, (pair_idx * 80 + 40, 0))
    record_sheet(sheets, sheets_dir, "miniPanelBtns", "miniPanelBtns.webp", "hud", mp_strip, 360, 20, 2)

    # 7. Level-up '+' button (90x30 = 3 x 30x30 @ 2x) & socket (35x36 @ 2x)
    # Trim soft drop-shadow margin so the '+' button fills its full 30x30 socket cleanly.
    lvlup = ctx.load_frames("panel/character_sheet/levelupbutton.sprite")
    lvl_strip = Image.new("RGBA", (180, 60), (0, 0, 0, 0))
    for dst_i, src_i in enumerate((0, 2, 3)):
        trimmed = trim_alpha(lvlup[src_i], threshold=140)
        if dst_i == 1:
            cell = Image.new("RGBA", (60, 60), (10, 8, 6, 255))
            cell.alpha_composite(resize_hq(trimmed, (56, 56)), (2, 3))
        else:
            cell = resize_hq(trimmed, (60, 60))
        lvl_strip.alpha_composite(cell, (dst_i * 60, 0))
    record_sheet(sheets, sheets_dir, "levelBtn", "levelBtn.webp", "hud", lvl_strip, 90, 30, 2)
    sock = resize_hq(fp.crop((1210, 256, 1362, 400)), (70, 72))
    record_sheet(sheets, sheets_dir, "levelSocket", "levelSocket.webp", "hud", sock, 35, 36, 2)

    # 8. buysellbtn (736x32 = 23 x 32x32 @ 2x = 1472x64)
    bs_strip = Image.new("RGBA", (1472, 64), (0, 0, 0, 0))
    blank_plate = build_blank_stone_button(ctx, 64)
    bs_cur = ctx.load_frames("cursor/buysell.sprite")
    rep_f = ctx.load_frames("panel/vendors/repair_button.sprite")
    repall_f = ctx.load_frames("panel/vendors/repairall_button.sprite")
    close_f = ctx.load_frames("panel/closebtn_4x.sprite")
    lar_f = ctx.load_frames("panel/stash/stash_leftarrow.sprite")
    rar_f = ctx.load_frames("panel/stash/stash_rightarrow.sprite")
    acc_f = ctx.load_frames("panel/trade/acceptbutton.sprite")
    qmark = render_gold_glyph(ctx, "?", "exocetblizzardot-medium.otf", 44)

    def _fit_full_btn(fr: Image.Image, pressed: bool = False, thresh: int = 120) -> Image.Image:
        tr = trim_alpha(fr, threshold=thresh)
        if pressed:
            cell = Image.new("RGBA", (64, 64), (10, 8, 6, 255))
            cell.alpha_composite(resize_hq(tr, (60, 60)), (2, 3))
            return cell
        return resize_hq(tr, (64, 64))

    # Close 'X' (frames 10/11): crop exact 65x65 metallic bezel (9,2,74,67) so normal & pressed match size
    # and fill the full 32x32 socket edge-to-edge without floating at the top.
    close_up = resize_hq(close_f[0].crop((9, 2, 74, 67)), (64, 64))
    close_dn = Image.new("RGBA", (64, 64), (10, 8, 6, 255))
    close_dn.alpha_composite(resize_hq(close_f[1].crop((9, 2, 74, 67)), (60, 60)), (2, 3))

    # Frames 20/21: vanilla "no-person / forbid" icon (bust silhouette + crimson circle-slash)
    char_ic = ctx.load_frames("panel/hud_02/character.sprite")[0]
    cw, ch = char_ic.size
    bust = char_ic.crop((round(cw * 0.20), round(ch * 0.20), round(cw * 0.80), round(ch * 0.80)))
    forbid_up, forbid_dn = make_button_pair(blank_plate, bust, 64, glyph_pad=0.20)
    for fim, alpha_s in ((forbid_up, 240), (forbid_dn, 200)):
        df = ImageDraw.Draw(fim)
        df.ellipse([14, 14, 50, 50], outline=(196, 46, 38, alpha_s), width=5)
        df.line([(20, 20), (44, 44)], fill=(196, 46, 38, alpha_s), width=5)

    pairs: list[tuple[Image.Image, Image.Image]] = [
        (blank_plate, adjust_brightness(blank_plate, 0.72)),  # 0/1 blank
        make_button_pair(blank_plate, bs_cur[6], 64),         # 2/3 buy
        make_button_pair(blank_plate, bs_cur[3], 64),         # 4/5 sell
        (_fit_full_btn(rep_f[0]), _fit_full_btn(rep_f[1], pressed=True)),       # 6/7 repair
        make_button_pair(blank_plate, qmark, 64, glyph_pad=0.14),               # 8/9 identify/help
        (close_up, close_dn),                                                   # 10/11 close/cancel
        (_fit_full_btn(lar_f[0]), _fit_full_btn(lar_f[1], pressed=True)),       # 12/13 left arrow
        (_fit_full_btn(rar_f[0]), _fit_full_btn(rar_f[1], pressed=True)),       # 14/15 right arrow
        (_fit_full_btn(acc_f[0]), _fit_full_btn(acc_f[1], pressed=True)),       # 16/17 accept/check
        (_fit_full_btn(repall_f[0]), _fit_full_btn(repall_f[1], pressed=True)), # 18/19 repair all
        (forbid_up, forbid_dn),                                                 # 20/21 forbid/no-person
    ]
    for pi, (u_im, d_im) in enumerate(pairs):
        bs_strip.alpha_composite(u_im, (pi * 128, 0))
        bs_strip.alpha_composite(d_im, (pi * 128 + 64, 0))
    # Frame 22 stays transparent
    record_sheet(sheets, sheets_dir, "buySellBtn", "buySellBtn.webp", "hud", bs_strip, 736, 32, 2)

    # 9. Gold coin button (40x18 = 2 x 20x18 @ 2x)
    gbtn = ctx.load_frames("panel/goldbutton.sprite")
    g_strip = Image.new("RGBA", (80, 36), (0, 0, 0, 0))
    g_strip.alpha_composite(resize_hq(gbtn[0], (40, 36)), (0, 0))
    g_strip.alpha_composite(resize_hq(gbtn[1], (40, 36)), (40, 0))
    record_sheet(sheets, sheets_dir, "goldCoinBtn", "goldCoinBtn.webp", "hud", g_strip, 40, 18, 2)

    # 10. Gem socket (28x28 @ 4x = 112x112)
    gem = resize_hq(ctx.load_sprite("panel/gemsocket.sprite"), (112, 112))
    record_sheet(sheets, sheets_dir, "gemSocket", "gemSocket.webp", "hud", gem, 28, 28, 4)

    # 11. Side panel docking borders (400x553 @ 2x)
    record_sheet(sheets, sheets_dir, "borderLeft", "borderLeft.webp", "hud", _compose_border(ctx, "left", 2), 400, 553, 2)
    record_sheet(sheets, sheets_dir, "borderRight", "borderRight.webp", "hud", _compose_border(ctx, "right", 2), 400, 553, 2)

    # 12. Common chrome: boxPieces, textSlid, focus16, btnMedium, mediumButtonBlank
    record_sheet(sheets, sheets_dir, "boxPieces", "boxPieces.webp", "hud", _compose_boxpieces(ctx, 2), 308, 15, 2)
    record_sheet(sheets, sheets_dir, "textSlid", "textSlid.webp", "hud", _compose_textslid(ctx, 2), 204, 13, 2)
    record_sheet(sheets, sheets_dir, "focus16", "focus16.webp", "hud", make_spinning_pentagram_strip(ctx, 8, 20, 20, 2), 160, 20, 2)
    mbtn = ctx.load_frames("panel/modals/modalbutton.sprite")
    bm_strip = Image.new("RGBA", (512, 70), (0, 0, 0, 0))
    bm_strip.alpha_composite(resize_hq(mbtn[0], (256, 70)), (0, 0))
    bm_strip.alpha_composite(resize_hq(mbtn[1], (256, 70)), (256, 0))
    record_sheet(sheets, sheets_dir, "btnMedium", "btnMedium.webp", "hud", bm_strip, 256, 35, 2)
    sheets["mediumButtonBlank"] = dict(sheets["btnMedium"])

    # 13. Monster health bar frame (optional hook)
    mhp = resize_hq(ctx.load_sprite("panel/hud_02/monsterhealth.sprite"), (600, 28))
    record_sheet(sheets, sheets_dir, "monsterHealthBar", "monsterHealthBar.webp", "hud", mhp, 300, 14, 2)

    merge_json_manifest(sheets_dir / "manifest.json", "sheets", sheets)
    print(f"[bake_d2r_ui] Phase U1 complete: {len(sheets)} sheets -> {sheets_dir}")


# ---------------------------------------------------------------------------
# Phase U2: Cursors, portraits atlas, quest icons atlas, pentspin
# ---------------------------------------------------------------------------

ESCAPE_MENU_PENTSPIN_FRAMES: tuple[tuple[int, int, int, int], ...] = (
    (0, 0, 51, 52),
    (51, 0, 43, 53),
    (94, 0, 27, 53),
    (121, 0, 9, 53),
    (130, 0, 23, 53),
    (153, 0, 40, 53),
    (193, 0, 50, 52),
    (243, 0, 52, 51),
)


def _find_top_left_hotspot(img: Image.Image, draw_w: int, draw_h: int) -> tuple[int, int]:
    """Detect top-most left-most opaque fingertip pixel and scale to logical cursor size."""
    arr = np.asarray(img.convert("RGBA"))[:, :, 3]
    ys, xs = np.where(arr > 40)
    if len(xs) == 0:
        return (0, 0)
    # Score minimizes x + y (closest to top-left corner tip).
    best_idx = int(np.argmin(xs.astype(np.int32) + ys.astype(np.int32)))
    hx = round(int(xs[best_idx]) * draw_w / img.width)
    hy = round(int(ys[best_idx]) * draw_h / img.height)
    return (max(0, min(draw_w - 1, hx)), max(0, min(draw_h - 1, hy)))


def _make_pentspin_variable_strip(ctx: BakeContext, scale: int) -> Image.Image:
    """Build `pentSpin` (295x53 @ 2x) matching exact variable-width `ESCAPE_MENU_PENTSPIN_FRAMES`."""
    sym = trim_alpha(ctx.load_frames("panel/quest_log/talrashasymbol.sprite")[0], threshold=20)
    arr = np.asarray(sym, dtype=np.float32) / 255.0
    lum = np.clip(0.35 * arr[:, :, 0] + 0.50 * arr[:, :, 1] + 0.15 * arr[:, :, 2], 0.0, 1.0)
    out_arr = np.zeros_like(arr)
    out_arr[:, :, 0] = np.clip(np.power(lum, 0.70) * 1.18, 0.0, 1.0)
    out_arr[:, :, 1] = np.clip(np.power(lum, 1.85) * 0.24, 0.0, 1.0)
    out_arr[:, :, 2] = np.clip(np.power(lum, 2.20) * 0.14, 0.0, 1.0)
    out_arr[:, :, 3] = arr[:, :, 3]
    red_sym = Image.fromarray(np.round(out_arr * 255).astype(np.uint8), mode="RGBA")
    ring_sz = max(red_sym.size) + 28
    base = fit_contain(red_sym, ring_sz, ring_sz, pad=12)
    dr = ImageDraw.Draw(base)
    dr.ellipse([4, 4, ring_sz - 5, ring_sz - 5], outline=(228, 42, 28, 245), width=7)
    dr.ellipse([12, 12, ring_sz - 13, ring_sz - 13], outline=(145, 18, 12, 215), width=3)

    strip = Image.new("RGBA", (295 * scale, 53 * scale), (0, 0, 0, 0))
    for fx, fy, fw, fh in ESCAPE_MENU_PENTSPIN_FRAMES:
        pw, ph = fw * scale, fh * scale
        horiz = max(0.14, fw / 52.0)
        sq = resize_hq(base, (max(2, pw - 2), max(2, ph - 2)))
        sq = adjust_brightness(sq, 0.62 + 0.48 * horiz)
        strip.alpha_composite(sq, (fx * scale + 1, fy * scale + 1))
    return strip


def _make_quest_sockets(ctx: BakeContext, scale: int) -> Image.Image:
    """Build `questSockets` (160x95 = 2 x 80x95 @ 2x) preserving the 1.13c Gothic ogee arch
    silhouette so upper corners stay transparent and never overlap the Act I..V tab strip."""
    fw, fh = 80 * scale, 95 * scale
    strip = Image.new("RGBA", (fw * 2, fh), (0, 0, 0, 0))
    van = ctx.load_vanilla("questsockets.png")
    for idx, selected in enumerate((False, True)):
        van_half = van.crop((idx * 80, 0, (idx + 1) * 80, 95))
        up = resize_hq(van_half, (fw, fh))
        arr = np.asarray(up, dtype=np.float32) / 255.0
        a = arr[:, :, 3]
        # Sharpen/smooth silhouette mask cleanly around the vanilla Gothic arch
        a_smooth = np.clip((a - 0.18) / 0.62, 0.0, 1.0)
        lum = np.clip(0.30 * arr[:, :, 0] + 0.59 * arr[:, :, 1] + 0.11 * arr[:, :, 2], 0.0, 1.0)
        ridge = np.power(np.clip(lum * 1.45 + 0.15, 0.0, 1.0), 0.78)
        out = np.zeros_like(arr)
        if selected:
            # Glowing burnished D2R gold arch for selected quest
            out[:, :, 0] = np.clip(ridge * 1.08 + 0.14, 0.0, 1.0)
            out[:, :, 1] = np.clip(ridge * 0.88 + 0.08, 0.0, 1.0)
            out[:, :, 2] = np.clip(ridge * 0.42, 0.0, 1.0)
            out[:, :, 3] = np.clip(a_smooth * 1.0, 0.0, 1.0)
        else:
            # Dark antique bronze/iron arch for unselected quest
            out[:, :, 0] = np.clip(ridge * 0.62 + 0.08, 0.0, 1.0)
            out[:, :, 1] = np.clip(ridge * 0.50 + 0.06, 0.0, 1.0)
            out[:, :, 2] = np.clip(ridge * 0.30 + 0.04, 0.0, 1.0)
            out[:, :, 3] = np.clip(a_smooth * 0.96, 0.0, 1.0)
        f = Image.fromarray(np.round(out * 255.0).astype(np.uint8), mode="RGBA")
        # Subtle inner warm glow on selected arch
        if selected:
            glow_a = Image.fromarray(np.round(a_smooth * 95).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=1.5 * scale))
            glow = Image.new("RGBA", (fw, fh), (255, 206, 98, 0))
            glow.putalpha(glow_a)
            f = Image.alpha_composite(glow, f)
        strip.alpha_composite(f, (idx * fw, 0))
    return strip


def bake_u2(ctx: BakeContext) -> None:
    """Phase U2: D2R cursors, portraits atlas, quest icons atlas, pentspin, quest chrome."""
    cursors_dir = ctx.out_root / "cursors"
    atlases_dir = ctx.out_root / "atlases"
    sheets_dir = ctx.out_root / "sheets"
    cursors_dir.mkdir(parents=True, exist_ok=True)
    atlases_dir.mkdir(parents=True, exist_ok=True)

    # 1. Animated D2R cursors (ohand, orotate, ppress, protate, buysell)
    cursor_specs = [
        ("ohand", "cursor/ohand.sprite", 42, 39),
        ("orotate", "cursor/orotate.sprite", 42, 39),
        ("ppress", "cursor/ppress.sprite", 42, 39),
        ("protate", "cursor/protate.sprite", 42, 39),
        ("buysell", "cursor/buysell.sprite", 38, 38),
    ]
    cursors_map: dict[str, Any] = {}
    protate_f0: Image.Image | None = None
    for name, rel, draw_w, draw_h in cursor_specs:
        frames = ctx.load_frames(rel)
        if name == "protate":
            protate_f0 = frames[0].copy()
        cell_w, cell_h = frames[0].size
        # Pack cleanly into horizontal strip (fit well under 512 KB WebP budget at 2x-3x retina)
        target_h = 112 if name != "buysell" else 112
        target_w = round(cell_w * target_h / cell_h)
        strip = Image.new("RGBA", (target_w * len(frames), target_h), (0, 0, 0, 0))
        frame_entries: list[dict[str, Any]] = []
        # Use stable frame-0 hotspot for hand animations so cursor never jitters while swaying.
        base_hx, base_hy = _find_top_left_hotspot(frames[0], draw_w, draw_h)
        for i, fr in enumerate(frames):
            scaled = resize_hq(fr, (target_w, target_h))
            strip.alpha_composite(scaled, (i * target_w, 0))
            hx, hy = _find_top_left_hotspot(fr, draw_w, draw_h) if name == "buysell" else (base_hx, base_hy)
            frame_entries.append({
                "x": i * target_w,
                "y": 0,
                "w": target_w,
                "h": target_h,
                "hotspotX": hx,
                "hotspotY": hy,
            })
        out_name = f"{name}.webp"
        dest = cursors_dir / out_name
        save_webp(strip, dest, quality=92)
        if dest.stat().st_size > 490_000:
            save_webp(strip, dest, quality=82)
        cursors_map[name] = {
            "file": out_name,
            "width": strip.width,
            "height": strip.height,
            "drawW": draw_w,
            "drawH": draw_h,
            "frames": frame_entries,
        }
    merge_json_manifest(cursors_dir / "manifest.json", "cursors", cursors_map)

    # 2. Portraits atlas (288x210 @ 2x = 576x420) mapped 1-to-1 from vanilla `portraitRects`
    vm = ctx.vanilla_manifest()
    p_scale = 2
    pw_log = int(vm.get("portraitsAtlasWidth", 288))
    ph_log = int(vm.get("portraitsAtlasHeight", 210))
    p_atlas = Image.new("RGBA", (pw_log * p_scale, ph_log * p_scale), (0, 0, 0, 0))
    p_frame = ctx.load_sprite("panel/portraitframe.sprite")
    hireables_dir = ctx.ui_root / "hireables"
    hireable_lookup = {p.stem.lower(): p for p in hireables_dir.glob("*.sprite")}
    seen_portrait_rects: set[tuple[int, int, int, int]] = set()
    portrait_count = 0
    for key, rect in vm["portraitRects"].items():
        rt = (int(rect["x"]), int(rect["y"]), int(rect["w"]), int(rect["h"]))
        if rt in seen_portrait_rects:
            continue
        seen_portrait_rects.add(rt)
        sp = hireable_lookup.get(key.lower())
        if sp is None:
            raise FileNotFoundError(f"Missing D2R hireable portrait sprite for key {key!r}")
        raw_img = decode_d2r_sprite(sp.read_bytes(), bcdec_bin=ctx.bcdec_bin).convert("RGBA")
        # Crop softly & fit with gold portrait frame
        dw, dh = rt[2] * p_scale, rt[3] * p_scale
        tile = fit_cover(raw_img, dw, dh, align_y=0.32)
        tile.alpha_composite(resize_hq(p_frame, (dw, dh)), (0, 0))
        p_atlas.paste(tile, (rt[0] * p_scale, rt[1] * p_scale))
        portrait_count += 1

    # 3. Quest icons atlas (432x1548 @ 2x = 864x3096) mapped from vanilla `questRects`
    q_scale = 2
    qw_log = int(vm.get("questsAtlasWidth", 432))
    qh_log = int(vm.get("questsAtlasHeight", 1548))
    q_atlas = Image.new("RGBA", (qw_log * q_scale, qh_log * q_scale), (0, 0, 0, 0))
    q_cache: dict[str, list[Image.Image]] = {}

    def get_quest_frames(qid: str) -> list[Image.Image]:
        cached = q_cache.get(qid)
        if cached is not None:
            return cached
        frs = ctx.load_frames(f"questicons/{qid}.sprite")
        q_cache[qid] = frs
        return frs

    # Map sequential questdone_0..26 indices to a{1..5}q{1..6}
    quest_order = [
        *(f"a1q{i}" for i in range(1, 7)),
        *(f"a2q{i}" for i in range(1, 7)),
        *(f"a3q{i}" for i in range(1, 7)),
        *(f"a4q{i}" for i in range(1, 4)),
        *(f"a5q{i}" for i in range(1, 7)),
    ]
    seen_q_rects: set[tuple[int, int, int, int]] = set()
    quest_count = 0
    for key, rect in vm["questRects"].items():
        rt = (int(rect["x"]), int(rect["y"]), int(rect["w"]), int(rect["h"]))
        if rt in seen_q_rects:
            continue
        seen_q_rects.add(rt)
        state = "active"
        qid = key
        if key.startswith("questdone_"):
            suffix = key[len("questdone_") :]
            if suffix.isdigit():
                qid = quest_order[int(suffix)]
            else:
                qid = suffix
            state = "done"
        elif key.endswith("_done"):
            qid = key[: -len("_done")]
            state = "done"
        elif key.endswith("_pressed"):
            qid = key[: -len("_pressed")]
            state = "pressed"
        elif key.endswith("_unstarted"):
            qid = key[: -len("_unstarted")]
            state = "unstarted"

        frs = get_quest_frames(qid)
        if state == "active":
            src = adjust_brightness(frs[0], 1.12, contrast=1.08)
        elif state == "pressed":
            src = adjust_brightness(frs[0], 0.78, contrast=1.10)
        elif state == "done":
            # Frame 13 is D2R's carved silver/stone completed medallion; lift so completed vs unstarted reads clearly.
            src = adjust_brightness(frs[min(13, len(frs) - 1)], 1.75, contrast=1.16)
        else:
            src = adjust_brightness(frs[min(26, len(frs) - 1)], 1.55, contrast=1.18)

        dw, dh = rt[2] * q_scale, rt[3] * q_scale
        # 72x86 is slightly taller than square; pad neatly on dark stone inset, then clip the
        # upper corners to the vanilla quest socket's Gothic ogee arch so nothing peeks outside.
        tile = Image.new("RGBA", (dw, dh), (14, 12, 10, 255))
        fitted = fit_contain(src, dw, dh, pad=2)
        tile.alpha_composite(fitted, (0, 0))
        if not hasattr(bake_u2, "_arch_mask"):
            # Build interior mask from vanilla questsockets frame 0 (80x95); icon is drawn 4px inset horizontally, ~4px down.
            vs = np.asarray(ctx.load_vanilla("questsockets.png").crop((0, 0, 80, 95)))[:, :, 3] > 80
            # Keep every pixel strictly inside/on the arch (per row: between first and last opaque arch pixel,
            # and for rows near top apex above row 20, strictly inside the curve).
            mask80 = np.zeros((95, 80), dtype=np.uint8)
            for ry in range(95):
                xs = np.where(vs[ry])[0]
                if len(xs) >= 2:
                    mask80[ry, int(xs.min()) + 2 : int(xs.max()) - 1] = 255
                elif ry > 85:
                    mask80[ry, 3:77] = 255
            bake_u2._arch_mask = mask80  # type: ignore[attr-defined]
        if (rt[2], rt[3]) == (72, 86):
            # Icon top-left inside 80x95 socket is approximately (4, 5)
            m_crop = Image.fromarray(bake_u2._arch_mask[5:91, 4:76], mode="L").resize((dw, dh), Image.Resampling.BILINEAR)  # type: ignore[attr-defined]
            t_arr = np.asarray(tile).copy()
            t_arr[:, :, 3] = np.minimum(t_arr[:, :, 3], np.asarray(m_crop))
            tile = Image.fromarray(t_arr, mode="RGBA")
        q_atlas.paste(tile, (rt[0] * q_scale, rt[1] * q_scale))
        quest_count += 1

    atlases_entries: dict[str, Any] = {}
    record_sheet(atlases_entries, atlases_dir, "portraits", "portraits.webp", "portraits", p_atlas, pw_log, ph_log, p_scale, quality=92)
    record_sheet(atlases_entries, atlases_dir, "quests", "quests.webp", "portraits", q_atlas, qw_log, qh_log, q_scale, quality=90)
    merge_json_manifest(atlases_dir / "manifest.json", None, atlases_entries)

    # 4. Sheets: cursorHand (32x26 @ 4x), pentSpin (295x53 @ 2x), questSockets (160x95 @ 2x), questLast (60x30 @ 2x)
    sheets: dict[str, Any] = {}
    assert protate_f0 is not None
    record_sheet(sheets, sheets_dir, "cursorHand", "cursorHand.webp", "cursors", fit_contain(trim_alpha(protate_f0), 128, 104), 32, 26, 4)
    record_sheet(sheets, sheets_dir, "pentSpin", "pentSpin.webp", "cursors", _make_pentspin_variable_strip(ctx, 2), 295, 53, 2)
    record_sheet(sheets, sheets_dir, "questSockets", "questSockets.webp", "portraits", _make_quest_sockets(ctx, 2), 160, 95, 2)
    # questLast (60x30 = 2 x 30x30 @ 2x): golden speech-bubble '!' (matches vanilla dialogue replay / info button)
    ql_strip = Image.new("RGBA", (120, 60), (0, 0, 0, 0))
    plate = build_blank_stone_button(ctx, 60)
    bubble = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
    db = ImageDraw.Draw(bubble)
    db.rounded_rectangle([6, 6, 42, 33], radius=9, fill=(28, 22, 14, 235), outline=(228, 188, 102, 255), width=3)
    db.polygon([(15, 31), (12, 42), (24, 32)], fill=(28, 22, 14, 235), outline=(228, 188, 102, 255))
    db.line([(16, 31), (22, 31)], fill=(28, 22, 14, 255), width=3)
    bang = render_gold_glyph(ctx, "!", "exocetblizzardot-medium.otf", 24)
    bubble.alpha_composite(fit_contain(bang, 24, 22, pad=1), (12, 9))
    ql_up, ql_dn = make_button_pair(plate, bubble, 60, glyph_pad=0.14)
    ql_strip.alpha_composite(ql_up, (0, 0))
    ql_strip.alpha_composite(ql_dn, (60, 0))
    record_sheet(sheets, sheets_dir, "questLast", "questLast.webp", "portraits", ql_strip, 60, 30, 2)
    merge_json_manifest(sheets_dir / "manifest.json", "sheets", sheets)

    print(
        f"[bake_d2r_ui] Phase U2 complete: {len(cursors_map)} cursors, "
        f"{portrait_count} portraits, {quest_count} quest rects, {len(sheets)} sheets"
    )


# ---------------------------------------------------------------------------
# Shared Hybrid Zero-Drift Panel Helpers (Phases U3 & U4)
# ---------------------------------------------------------------------------

def _panel_stone_canvas(ctx: BakeContext, lw: int = 320, lh: int = 432, scale: int = 2, *, border: bool = True, tint: tuple[float, float, float] | None = None) -> Image.Image:
    """Create a 2x D2R gothic stone panel canvas from real `panel/panel_bg.sprite` (1162x1507)."""
    pbg = ctx.load_sprite("panel/panel_bg.sprite")
    pw, ph = lw * scale, lh * scale
    if border and lw == 320 and lh == 432:
        # Use clean inner stone fill + slim gothic D2R perimeter rim (avoid clipping outer 1.13c slots).
        stone = resize_hq(pbg.crop((86, 130, 1076, 1420)), (pw, ph))
        stone = adjust_brightness(stone, 1.38, contrast=1.12)
        if tint is not None:
            arr = np.asarray(stone, dtype=np.float32)
            for c in range(3):
                arr[:, :, c] = np.clip(arr[:, :, c] * tint[c], 0, 255)
            stone = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
        # Subtle D2R stone-frame vignette & outer antique-gold hairline
        d = ImageDraw.Draw(stone)
        d.rectangle([0, 0, pw - 1, ph - 1], outline=(138, 110, 60, 240), width=max(1, scale))
        d.rectangle([scale, scale, pw - scale - 1, ph - scale - 1], outline=(36, 28, 18, 220), width=max(1, scale // 2))
        return stone
    stone = resize_hq(pbg.crop((86, 130, 1076, 1420)), (pw, ph))
    stone = adjust_brightness(stone, 1.35, contrast=1.12)
    return stone


def _draw_well(
    canvas: Image.Image,
    x: int,
    y: int,
    w: int,
    h: int,
    scale: int = 2,
    *,
    fill: tuple[int, int, int, int] = (7, 6, 5, 248),
    gold_hi: tuple[int, int, int, int] = (178, 146, 86, 245),
    gold_lo: tuple[int, int, int, int] = (86, 68, 38, 240),
    inner_shadow: bool = True,
) -> None:
    """Draw a recessed dark-obsidian slot well with crisp beveled D2R antique-gold trim."""
    S = scale
    x0, y0, x1, y1 = x * S, y * S, (x + w) * S - 1, (y + h) * S - 1
    d = ImageDraw.Draw(canvas)
    # Outer dark groove (1px outside)
    d.rectangle([max(0, x0 - S), max(0, y0 - S), min(canvas.width - 1, x1 + S), min(canvas.height - 1, y1 + S)], fill=(18, 15, 11, 220))
    # Main obsidian cavity
    d.rectangle([x0, y0, x1, y1], fill=fill)
    if inner_shadow and w >= 12 and h >= 12:
        d.line([(x0 + 1, y0 + 1), (x1 - 1, y0 + 1)], fill=(2, 2, 2, 255), width=max(1, S))
        d.line([(x0 + 1, y0 + 1), (x0 + 1, y1 - 1)], fill=(2, 2, 2, 255), width=max(1, S))
        d.line([(x0 + 1, y1 - 1), (x1 - 1, y1 - 1)], fill=(26, 22, 16, 180), width=max(1, S // 2))
    # Crisp beveled D2R brass/gold border
    d.line([(x0 - 1, y0 - 1), (x1 + 1, y0 - 1)], fill=gold_lo, width=max(1, S // 2))
    d.line([(x0 - 1, y0 - 1), (x0 - 1, y1 + 1)], fill=gold_lo, width=max(1, S // 2))
    d.line([(x0 - 1, y1 + 1), (x1 + 1, y1 + 1)], fill=gold_hi, width=max(1, S // 2))
    d.line([(x1 + 1, y0 - 1), (x1 + 1, y1 + 1)], fill=gold_hi, width=max(1, S // 2))


def _draw_grid(
    canvas: Image.Image,
    x0: int,
    y0: int,
    cols: int,
    rows: int,
    *,
    pitch: int = 29,
    cell: int = 28,
    scale: int = 2,
) -> None:
    """Draw a sharp D2R gold-trimmed item grid at exact 1.13c `(x0, y0, pitch)` coordinates."""
    S = scale
    total_w = cols * pitch - (pitch - cell)
    total_h = rows * pitch - (pitch - cell)
    _draw_well(canvas, x0, y0, total_w, total_h, S, fill=(6, 5, 4, 250), gold_hi=(196, 162, 96, 250), gold_lo=(96, 76, 42, 245))
    d = ImageDraw.Draw(canvas)
    line_col = (94, 76, 44, 230)
    hi_col = (140, 114, 66, 210)
    gx0, gy0 = x0 * S, y0 * S
    gx1, gy1 = (x0 + total_w) * S - 1, (y0 + total_h) * S - 1
    for c in range(1, cols):
        lx = (x0 + c * pitch) * S - 1
        d.line([(lx, gy0 + 1), (lx, gy1 - 1)], fill=line_col, width=max(1, S))
        d.line([(lx + 1, gy0 + 1), (lx + 1, gy1 - 1)], fill=hi_col, width=max(1, S // 2))
    for r in range(1, rows):
        ly = (y0 + r * pitch) * S - 1
        d.line([(gx0 + 1, ly), (gx1 - 1, ly)], fill=line_col, width=max(1, S))
        d.line([(gx0 + 1, ly + 1), (gx1 - 1, ly + 1)], fill=hi_col, width=max(1, S // 2))


def _paste_paperdoll(canvas: Image.Image, img: Image.Image, x: int, y: int, w: int, h: int, scale: int = 2, alpha: float = 0.42) -> None:
    fitted = fit_contain(trim_alpha(img, threshold=10), w * scale, h * scale, pad=3 * scale)
    arr = np.asarray(fitted, dtype=np.float32)
    arr[:, :, 3] *= alpha
    canvas.alpha_composite(Image.fromarray(np.round(arr).astype(np.uint8), mode="RGBA"), (x * scale, y * scale))


def _make_weapon_swap_tab(ctx: BakeContext, active_idx: int, w: int, h: int, scale: int = 2) -> Image.Image:
    """Render D2R `I` / `II` weapon swap header tabs inside `(w, h)`.
    Each frame of `panel/inventory/tab.sprite` (215x60) already contains BOTH tabs side-by-side:
    frame 0 = Set I active (left lit), frame 1 = Set II active (right lit)."""
    tab_f = ctx.load_frames("panel/inventory/tab.sprite")
    pw, ph = w * scale, h * scale
    half = pw // 2
    out = resize_hq(tab_f[0 if active_idx == 0 else 1], (pw, ph))
    for i, label in enumerate(("I", "II")):
        cw = half if i == 0 else pw - half
        ox = 0 if i == 0 else half
        g = render_gold_glyph(
            ctx,
            label,
            "exocetblizzardot-medium.otf",
            max(16, round(ph * 0.62)),
            fill_top=(255, 242, 198) if i == active_idx else (184, 162, 122),
            fill_bot=(210, 166, 86) if i == active_idx else (118, 100, 72),
        )
        out.alpha_composite(fit_contain(g, cw, ph - 2 * scale, pad=2), (ox, 0))
    return out


# ---------------------------------------------------------------------------
# Phase U3: Core Character, Inventory & Mercenary Panels
# ---------------------------------------------------------------------------

def bake_u3(ctx: BakeContext) -> None:
    """Phase U3: invSheet, invTab0/1, charSheet, mercBg, and paperdoll silhouette sheets."""
    sheets_dir = ctx.out_root / "sheets"
    sheets: dict[str, Any] = {}
    S = 2

    # 1. invSheet (320x432 @ 2x)
    inv = _panel_stone_canvas(ctx, 320, 432, S)
    pd_specs = [
        (132, 2, 60, 60, "panel/inventory/inventory_paperdoll_headarmor.sprite"),
        (205, 30, 30, 31, "panel/inventory/inventory_paperdoll_amulet.sprite"),
        (17, 45, 60, 116, "panel/inventory/inventory_paperdoll_weapon.sprite"),
        (248, 45, 60, 117, "panel/inventory/inventory_paperdoll_shield.sprite"),
        (132, 73, 60, 89, "panel/inventory/inventory_paperdoll_chestarmor.sprite"),
        (17, 175, 60, 61, "panel/inventory/inventory_paperdoll_glove.sprite"),
        (91, 175, 30, 31, "panel/inventory/inventory_paperdoll_ring.sprite"),
        (133, 175, 60, 31, "panel/inventory/inventory_paperdoll_belt.sprite"),
        (205, 175, 30, 31, "panel/inventory/inventory_paperdoll_ring.sprite"),
        (248, 175, 60, 61, "panel/inventory/inventory_paperdoll_boots.sprite"),
    ]
    for x, y, w, h, rel in pd_specs:
        _draw_well(inv, x, y, w, h, S)
        _paste_paperdoll(inv, ctx.load_sprite(rel), x, y, w, h, S, alpha=0.65)
    # Default weapon swap tab headers (I active)
    swap_i = _make_weapon_swap_tab(ctx, 0, 60, 20, S)
    inv.alpha_composite(swap_i, (17 * S, 23 * S))
    inv.alpha_composite(swap_i, (248 * S, 23 * S))
    # 10x4 inventory backpack grid (exact 1.13c x=17, y=255, pitch=29)
    _draw_grid(inv, 17, 255, 10, 4, pitch=29, cell=28, scale=S)
    # Bottom close, gold coin, gold amount wells
    _draw_well(inv, 18, 385, 32, 32, S)
    _draw_well(inv, 84, 392, 20, 18, S)
    _draw_well(inv, 106, 392, 91, 18, S)
    record_sheet(sheets, sheets_dir, "invSheet", "invSheet.webp", "panels", inv, 320, 432, S)

    # 2. invTab0 (67x141 @ 2x) and invTab1 (135x141 @ 2x)
    # Per D2Client.dll 0x6fb49c25, BOTH are drawn ONLY when weaponSwapSet === 1 (Set II active):
    # invTab0 over the left weapon slot, invTab1 over the right weapon slot (with x=67..135 transparent!).
    t0 = _panel_stone_canvas(ctx, 67, 141, S, border=False)
    t0.alpha_composite(_make_weapon_swap_tab(ctx, 1, 63, 21, S), (2 * S, 1 * S))
    _draw_well(t0, 3, 23, 61, 115, S)
    record_sheet(sheets, sheets_dir, "invTab0", "invTab0.webp", "panels", t0, 67, 141, S)

    t1 = Image.new("RGBA", (135 * S, 141 * S), (0, 0, 0, 0))
    sub = _panel_stone_canvas(ctx, 67, 141, S, border=False)
    sub.alpha_composite(_make_weapon_swap_tab(ctx, 1, 63, 21, S), (2 * S, 1 * S))
    _draw_well(sub, 3, 23, 61, 115, S)
    t1.alpha_composite(sub, (0, 0))
    record_sheet(sheets, sheets_dir, "invTab1", "invTab1.webp", "panels", t1, 135, 141, S)

    # 3. charSheet (320x432 @ 2x)
    cs = _panel_stone_canvas(ctx, 320, 432, S)
    # Identity & level row
    _draw_well(cs, 11, 10, 171, 17, S)
    _draw_well(cs, 193, 10, 117, 17, S)
    _draw_well(cs, 10, 32, 44, 35, S)
    _draw_well(cs, 65, 32, 117, 35, S)
    _draw_well(cs, 192, 32, 118, 35, S)
    # Primary attributes (Str/Dex/Vit/Ene)
    for ay in (83, 145, 231, 293):
        _draw_well(cs, 10, ay, 65, 18, S)
        _draw_well(cs, 76, ay, 39, 18, S)
    # Attack/damage/defense/life/mana/stamina
    for ry in (83, 107):
        _draw_well(cs, 161, ry, 98, 18, S)
        _draw_well(cs, 260, ry, 50, 18, S)
    for ry in (145, 169, 193):
        _draw_well(cs, 161, ry, 109, 18, S)
        _draw_well(cs, 271, ry, 39, 18, S)
    for ry in (231, 255, 293):
        _draw_well(cs, 161, ry, 69, 18, S)
        _draw_well(cs, 231, ry, 39, 18, S)
        _draw_well(cs, 271, ry, 39, 18, S)
    # 4 Elemental resistances with D2R elemental icons
    elem_icons = [
        (332, "panel/character_sheet/f_elementicon.sprite"),
        (356, "panel/character_sheet/i_elementicon.sprite"),
        (380, "panel/character_sheet/l_elementicon.sprite"),
        (404, "panel/character_sheet/p_elementicon.sprite"),
    ]
    for ry, erel in elem_icons:
        _draw_well(cs, 174, ry, 96, 18, S)
        _draw_well(cs, 271, ry, 39, 18, S)
        eicon = fit_contain(ctx.load_sprite(erel), 13 * S, 15 * S)
        cs.alpha_composite(eicon, (176 * S, (ry + 1) * S))
    # Close / advanced stats socket
    _draw_well(cs, 128, 389, 32, 32, S)
    # Subtle gothic brass horizontal divider under header
    d_cs = ImageDraw.Draw(cs)
    d_cs.line([(8 * S, 74 * S), (312 * S, 74 * S)], fill=(142, 114, 62, 190), width=S)
    d_cs.line([(8 * S, 322 * S), (312 * S, 322 * S)], fill=(142, 114, 62, 160), width=S)
    record_sheet(sheets, sheets_dir, "charSheet", "charSheet.webp", "panels", cs, 320, 432, S)

    # 4. mercBg (320x432 @ 2x)
    merc = _panel_stone_canvas(ctx, 320, 432, S)
    for x, y, w, h, rel in (
        (131, 2, 60, 60, "panel/inventory/inventory_paperdoll_headarmor.sprite"),
        (16, 45, 60, 116, "panel/inventory/inventory_paperdoll_weapon.sprite"),
        (131, 73, 60, 89, "panel/inventory/inventory_paperdoll_chestarmor.sprite"),
        (247, 45, 60, 117, "panel/inventory/inventory_paperdoll_shield.sprite"),
    ):
        _draw_well(merc, x, y, w, h, S)
        _paste_paperdoll(merc, ctx.load_sprite(rel), x, y, w, h, S, alpha=0.65)
    # Subtle ornate D2R divider from hirelingpanel
    h_div = ctx.load_sprite("panel/hireling/hirelingpanel.sprite").crop((60, 680, 1102, 740))
    merc.alpha_composite(resize_hq(h_div, (308 * S, 14 * S)), (6 * S, 179 * S))
    merc.alpha_composite(resize_hq(h_div, (308 * S, 14 * S)), (6 * S, 366 * S))
    _draw_well(merc, 4, 199, 153, 18, S)
    _draw_well(merc, 161, 199, 154, 18, S)
    _draw_well(merc, 7, 223, 122, 35, S)
    _draw_well(merc, 135, 222, 50, 36, S)
    _draw_well(merc, 193, 223, 120, 35, S)
    for ry in (266, 290, 314, 338):
        _draw_well(merc, 7, ry, 98, 18, S)
        _draw_well(merc, 106, ry, 47, 18, S)
        _draw_well(merc, 164, ry, 98, 18, S)
        _draw_well(merc, 263, ry, 49, 18, S)
    _draw_well(merc, 272, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "mercBg", "mercBg.webp", "panels", merc, 320, 432, S)

    # 5. Paperdoll silhouette sheets for merc/inv overlay (invArmor, invHelmGlove, invWeapons)
    arm = fit_contain(ctx.load_sprite("panel/inventory/inventory_paperdoll_chestarmor.sprite"), 54 * S, 82 * S, pad=4)
    record_sheet(sheets, sheets_dir, "invArmor", "invArmor.webp", "panels", adjust_brightness(arm, 0.72), 54, 82, S)
    hg = Image.new("RGBA", (108 * S, 53 * S), (0, 0, 0, 0))
    hg.alpha_composite(adjust_brightness(fit_contain(ctx.load_sprite("panel/inventory/inventory_paperdoll_glove.sprite"), 54 * S, 53 * S, pad=4), 0.72), (0, 0))
    hg.alpha_composite(adjust_brightness(fit_contain(ctx.load_sprite("panel/inventory/inventory_paperdoll_headarmor.sprite"), 54 * S, 53 * S, pad=4), 0.72), (54 * S, 0))
    record_sheet(sheets, sheets_dir, "invHelmGlove", "invHelmGlove.webp", "panels", hg, 108, 53, S)
    wpn = fit_contain(ctx.load_sprite("panel/inventory/inventory_paperdoll_weapon.sprite"), 54 * S, 109 * S, pad=4)
    record_sheet(sheets, sheets_dir, "invWeapons", "invWeapons.webp", "panels", adjust_brightness(wpn, 0.72), 54, 109, S)

    merge_json_manifest(sheets_dir / "manifest.json", "sheets", sheets)
    print(f"[bake_d2r_ui] Phase U3 complete: {len(sheets)} sheets -> {sheets_dir}")


# ---------------------------------------------------------------------------
# Phase U4: Stash (6x8 LoD), Cube, Vendor, Trade, Party, Quest, Waypoint, Scrolls
# ---------------------------------------------------------------------------

def _make_roman_tabs(ctx: BakeContext, src_rel: str, scale: int = 2) -> Image.Image:
    """Build 630x31 (10 x 63x31) Act I..V active/inactive tab strip."""
    t_f = ctx.load_frames(src_rel)
    fw, fh = 63 * scale, 31 * scale
    strip = Image.new("RGBA", (fw * 10, fh), (0, 0, 0, 0))
    for i, roman in enumerate(("I", "II", "III", "IV", "V")):
        for active in (False, True):
            # In 1.13c quest/waypoint tabs: even = active/lit, odd = inactive/dark
            dst_i = i * 2 + (0 if not active else 1)
            is_lit = not active
            cell = resize_hq(t_f[0] if is_lit else t_f[1], (fw, fh))
            cell = adjust_brightness(cell, 1.12 if is_lit else 0.72)
            g = render_gold_glyph(
                ctx,
                roman,
                "exocetblizzardot-medium.otf",
                max(18, round(fh * 0.56)),
                fill_top=(248, 226, 168) if is_lit else (146, 128, 96),
                fill_bot=(182, 138, 66) if is_lit else (88, 74, 52),
            )
            cell.alpha_composite(fit_contain(g, fw, fh, pad=6), (0, 0))
            strip.alpha_composite(cell, (dst_i * fw, 0))
    return strip


def _make_waypoint_icons(ctx: BakeContext, scale: int = 2) -> Image.Image:
    """Build `waypointIcons` (150x30 = 5 x 30x30 @ 2x) from real D2R waypoint row sprites.
    Per 1.13c (left-dock-renderer.ts):
      0 = current waypoint (raised glowing blue star), 1 = current (pressed),
      2 = dim/unused silver portal,
      3 = unlocked other waypoint (raised carved gold star), 4 = unlocked other (pressed)."""
    sz = 30 * scale
    strip = Image.new("RGBA", (sz * 5, sz), (0, 0, 0, 0))
    plate = build_blank_stone_button(ctx, sz)
    wp_act = ctx.load_frames("panel/waypoints/waypoints_button_active.sprite")[0]
    wp_idle = ctx.load_frames("panel/waypoints/waypoints_button.sprite")[0]
    wp_dis = ctx.load_frames("panel/waypoints/waypoints_button_disabled.sprite")[0]
    # Left square emblem region of each 858x129 row sprite (star spans x≈46..128, skip left diamond border x<38)
    act_sq = wp_act.crop((40, 20, 136, 116))
    idle_sq = wp_idle.crop((40, 20, 136, 116))
    dis_sq = wp_dis.crop((40, 20, 136, 116))

    def _extract_blue_star(src: Image.Image) -> Image.Image:
        arr = np.asarray(src.convert("RGBA"), dtype=np.float32)
        bg = np.median(arr[:10, :, :3].reshape(-1, 3), axis=0)
        diff = np.linalg.norm(arr[:, :, :3] - bg, axis=2)
        alpha = np.clip((diff - 18.0) / 55.0, 0.0, 1.0)
        out = arr.copy()
        out[:, :, :3] = np.clip(out[:, :, :3] * 1.35 + 18.0, 0, 255)
        out[:, :, 3] = alpha * 255.0
        return Image.fromarray(out.astype(np.uint8), mode="RGBA")

    def _extract_gold_compass(src: Image.Image) -> Image.Image:
        # In waypoints_button.sprite, the carved compass is darker than its slate background.
        arr = np.asarray(src.convert("RGBA"), dtype=np.float32)
        lum = 0.30 * arr[:, :, 0] + 0.59 * arr[:, :, 1] + 0.11 * arr[:, :, 2]
        bg_lum = float(np.median(lum[:10, :]))
        engrave = np.clip((bg_lum - lum - 6.0) / max(18.0, bg_lum * 0.55), 0.0, 1.0)
        out = np.zeros_like(arr)
        out[:, :, 0] = np.clip(175.0 + engrave * 80.0, 0, 255)
        out[:, :, 1] = np.clip(138.0 + engrave * 72.0, 0, 255)
        out[:, :, 2] = np.clip(72.0 + engrave * 42.0, 0, 255)
        out[:, :, 3] = engrave * 255.0
        return Image.fromarray(out.astype(np.uint8), mode="RGBA")

    blue_star = _extract_blue_star(act_sq)
    gold_star = _extract_gold_compass(idle_sq)
    # Silver-tinted copy for frame 2
    s_arr = np.asarray(blue_star, dtype=np.float32)
    s_lum = 0.30 * s_arr[:, :, 0] + 0.59 * s_arr[:, :, 1] + 0.11 * s_arr[:, :, 2]
    s_arr[:, :, 0] = s_lum * 0.85
    s_arr[:, :, 1] = s_lum * 0.90
    s_arr[:, :, 2] = s_lum * 0.96
    silver_star = Image.fromarray(np.clip(s_arr, 0, 255).astype(np.uint8), mode="RGBA")
    del dis_sq

    f0, f1 = make_button_pair(plate, blue_star, sz, glyph_pad=0.08)
    f2, _ = make_button_pair(adjust_brightness(plate, 0.85), silver_star, sz, glyph_pad=0.10)
    f3, f4 = make_button_pair(plate, gold_star, sz, glyph_pad=0.14)
    for i, cell in enumerate((f0, f1, f2, f3, f4)):
        strip.alpha_composite(cell, (i * sz, 0))
    return strip


def bake_u4(ctx: BakeContext) -> None:
    """Phase U4: All secondary in-game panels, tabs, and controls."""
    sheets_dir = ctx.out_root / "sheets"
    sheets: dict[str, Any] = {}
    S = 2

    # 1. stashBg (320x432 @ 2x) — STRICTLY 1.13c 6x8 LoD grid (x=74, y=83, pitch=29)
    stash = _panel_stone_canvas(ctx, 320, 432, S)
    # Borrow ornate D2R carved Gothic filigree from horadriccube_bg sides & stash bottom lockplate
    cube_src = ctx.load_sprite("panel/horadric_cube/horadriccube_bg.sprite")
    stash_src = ctx.load_sprite("panel/stash/stashpanel_bg_personal.sprite")
    side_l = resize_hq(cube_src.crop((80, 140, 340, 1300)), (64 * S, 300 * S))
    side_r = side_l.transpose(Image.FLIP_LEFT_RIGHT)
    stash.alpha_composite(adjust_brightness(side_l, 1.15), (6 * S, 18 * S))
    stash.alpha_composite(adjust_brightness(side_r, 1.15), (250 * S, 18 * S))
    bot_l = adjust_brightness(resize_hq(stash_src.crop((100, 1290, 420, 1460)), (120 * S, 76 * S)), 1.25)
    lock_plate = Image.new("RGBA", (240 * S, 76 * S), (0, 0, 0, 0))
    lock_plate.alpha_composite(bot_l, (0, 0))
    lock_plate.alpha_composite(bot_l.transpose(Image.FLIP_LEFT_RIGHT), (120 * S, 0))
    dlp = ImageDraw.Draw(lock_plate)
    dlp.rectangle([0, 0, 240 * S - 1, 76 * S - 1], outline=(146, 118, 66, 225), width=S)
    dlp.rectangle([S, S, 240 * S - 1 - S, 76 * S - 1 - S], outline=(18, 14, 10, 220), width=S)
    stash.alpha_composite(lock_plate, (16 * S, 336 * S))
    _draw_well(stash, 74, 23, 20, 18, S)
    _draw_well(stash, 96, 23, 152, 18, S)
    _draw_well(stash, 75, 49, 172, 17, S)
    _draw_grid(stash, 74, 83, 6, 8, pitch=29, cell=28, scale=S)
    _draw_well(stash, 272, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "stashBg", "stashBg.webp", "panels", stash, 320, 432, S)

    # 2. cubeBg (320x432 @ 2x) — exact 3x4 grid at (118, 139) over D2R carved cross
    cube = resize_hq(cube_src.crop((40, 96, 1122, 1455)), (320 * S, 432 * S))
    cube = adjust_brightness(cube, 1.32, contrast=1.12)
    # Clean central D2R stone plinth so D2R's own 3x4 gold frame doesn't double-border the 1.13c grid/transmute button.
    plinth = adjust_brightness(resize_hq(cube_src.crop((420, 940, 740, 1120)), (120 * S, 194 * S)), 1.25)
    cube.alpha_composite(plinth, (101 * S, 116 * S))
    _draw_grid(cube, 118, 139, 3, 4, pitch=29, cell=28, scale=S)
    _draw_well(cube, 144, 261, 32, 32, S)
    _draw_well(cube, 275, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "cubeBg", "cubeBg.webp", "panels", cube, 320, 432, S)

    # 3. horadricBg & upgradeBg (119x184 @ 2x) & miniConvert (64x32 @ 2x)
    imbue_c = ctx.load_sprite("panel/imbueitem/imbueitem_center.sprite")
    plaque = trim_alpha(imbue_c.crop((140, 170, 480, 620)), threshold=12)
    for key, fname in (("horadricBg", "horadricBg.webp"), ("upgradeBg", "upgradeBg.webp")):
        card = _panel_stone_canvas(ctx, 119, 184, S, border=False)
        card.alpha_composite(adjust_brightness(resize_hq(plaque, (103 * S, 118 * S)), 1.18), (8 * S, 8 * S))
        d = ImageDraw.Draw(card)
        d.rectangle([0, 0, 119 * S - 1, 184 * S - 1], outline=(168, 136, 76, 240), width=S)
        _draw_well(card, 13, 138, 32, 32, S)
        _draw_well(card, 74, 138, 32, 32, S)
        record_sheet(sheets, sheets_dir, key, fname, "panels", card, 119, 184, S)

    tm_f = ctx.load_frames("panel/horadric_cube/transmutebutton.sprite")
    mc = Image.new("RGBA", (64 * S, 32 * S), (0, 0, 0, 0))
    mc.alpha_composite(resize_hq(tm_f[0], (32 * S, 32 * S)), (0, 0))
    mc.alpha_composite(resize_hq(tm_f[1], (32 * S, 32 * S)), (32 * S, 0))
    record_sheet(sheets, sheets_dir, "miniConvert", "miniConvert.webp", "panels", mc, 64, 32, S)

    # 4. vendorBg (320x432 @ 2x) & vendorTabs (632x31 = 8 x 79x31 @ 2x)
    vend = _panel_stone_canvas(ctx, 320, 432, S)
    _draw_well(vend, 2, 1, 316, 27, S)
    _draw_grid(vend, 17, 63, 10, 10, pitch=29, cell=28, scale=S)
    _draw_well(vend, 17, 359, 184, 18, S)
    for bx in (116, 168, 220, 272):
        _draw_well(vend, bx, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "vendorBg", "vendorBg.webp", "panels", vend, 320, 432, S)

    vt_f = ctx.load_frames("panel/vendors/vendor_tabs.sprite")
    vt = Image.new("RGBA", (632 * S, 31 * S), (0, 0, 0, 0))
    for i in range(8):
        # First 4 active/lit (frame 1 has D2R highlight pip), next 4 inactive/dark (frame 0)
        src = vt_f[1] if i < 4 else vt_f[0]
        cell = adjust_brightness(resize_hq(src, (79 * S, 31 * S)), 1.20 if i < 4 else 0.72)
        vt.alpha_composite(cell, (i * 79 * S, 0))
    record_sheet(sheets, sheets_dir, "vendorTabs", "vendorTabs.webp", "panels", vt, 632, 31, S)

    # 5. invps (714x93 = 7 x 102x93 @ 2x) — Tal Rasha's 7 glowing tomb symbols
    tr_f = ctx.load_frames("panel/quest_log/talrashasymbol.sprite")
    invps = Image.new("RGBA", (714 * S, 93 * S), (0, 0, 0, 0))
    for i in range(min(7, len(tr_f))):
        # Subtle arcane blue/silver tint matching 1.13c's glowing Tal Rasha tomb glyphs
        sym = trim_alpha(tr_f[i], threshold=14)
        arr = np.asarray(sym, dtype=np.float32) / 255.0
        lum = np.clip(0.35 * arr[:, :, 0] + 0.50 * arr[:, :, 1] + 0.15 * arr[:, :, 2], 0.0, 1.0)
        out_a = np.zeros_like(arr)
        out_a[:, :, 0] = np.clip(np.power(lum, 1.15) * 0.58, 0, 1)
        out_a[:, :, 1] = np.clip(np.power(lum, 0.92) * 0.80, 0, 1)
        out_a[:, :, 2] = np.clip(np.power(lum, 0.72) * 1.15, 0, 1)
        out_a[:, :, 3] = arr[:, :, 3]
        glow = Image.fromarray(np.round(out_a * 255).astype(np.uint8), mode="RGBA")
        invps.alpha_composite(fit_contain(glow, 102 * S, 93 * S, pad=6), (i * 102 * S, 0))
    record_sheet(sheets, sheets_dir, "invps", "invps.webp", "panels", invps, 714, 93, S)

    # 6. tradeBg (320x432 @ 2x) & tradeBtn (154x17 @ 2x)
    trade = _panel_stone_canvas(ctx, 320, 432, S)
    # Warm bronze-tinted upper half (partner offer)
    upper = _panel_stone_canvas(ctx, 320, 216, S, border=False, tint=(1.40, 1.06, 0.78))
    trade.paste(upper, (0, 0))
    dt = ImageDraw.Draw(trade)
    dt.rectangle([0, 0, 320 * S - 1, 432 * S - 1], outline=(138, 110, 60, 240), width=S)
    dt.line([(0, 216 * S), (320 * S, 216 * S)], fill=(176, 142, 82, 245), width=S)
    for row_y in (10, 226):
        _draw_well(trade, 19, row_y, 125, 18, S)
        _draw_well(trade, 158, row_y, 58, 18, S)
        _draw_well(trade, 221, row_y, 86, 18, S)
    _draw_grid(trade, 19, 39, 10, 4, pitch=29, cell=28, scale=S)
    _draw_grid(trade, 19, 255, 10, 4, pitch=29, cell=28, scale=S)
    _draw_well(trade, 275, 170, 32, 32, S)
    _draw_well(trade, 223, 385, 32, 32, S)
    _draw_well(trade, 275, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "tradeBg", "tradeBg.webp", "panels", trade, 320, 432, S)

    inv_btn = ctx.load_frames("panel/party/invitebutton.sprite")
    # Frame 1 = brighter metallic normal, frame 2 = darker recessed pressed (matches vanilla brightness polarity)
    tb = Image.new("RGBA", (154 * S, 17 * S), (0, 0, 0, 0))
    tb.alpha_composite(resize_hq(inv_btn[1], (77 * S, 17 * S)), (0, 0))
    tb.alpha_composite(resize_hq(inv_btn[2], (77 * S, 17 * S)), (77 * S, 0))
    record_sheet(sheets, sheets_dir, "tradeBtn", "tradeBtn.webp", "panels", tb, 154, 17, S)

    # 7. partyBg, partyButtons (106x20), partyBoxes (342x19 = 18x19x19), partyBar (301x4)
    party = _panel_stone_canvas(ctx, 320, 432, S)
    _draw_well(party, 20, 17, 170, 16, S)
    _draw_well(party, 11, 69, 299, 313, S)
    _draw_well(party, 278, 390, 32, 32, S)
    record_sheet(sheets, sheets_dir, "partyBg", "partyBg.webp", "panels", party, 320, 432, S)

    pb = Image.new("RGBA", (106 * S, 20 * S), (0, 0, 0, 0))
    pb.alpha_composite(resize_hq(inv_btn[1], (53 * S, 20 * S)), (0, 0))
    pb.alpha_composite(resize_hq(inv_btn[2], (53 * S, 20 * S)), (53 * S, 0))
    record_sheet(sheets, sheets_dir, "partyButtons", "partyButtons.webp", "panels", pb, 106, 20, S)

    # partyBoxes: 18 frames of 19x19 (hear/deafen, pvp/hostile, squelch, loot, green unlocked / red locked padlock)
    # In D2R's 7-frame party toggle strips: 0..1 = default (normal/hover), 4..5 = crossed-out active (normal/hover).
    p_def = ctx.load_frames("panel/party/deafen.sprite")
    p_pvp = ctx.load_frames("panel/party/pvp.sprite")
    p_sql = ctx.load_frames("panel/party/squelch.sprite")
    p_loo = ctx.load_frames("panel/party/lootbody.sprite")

    def _tint_padlock(src: Image.Image, rgb_mul: tuple[float, float, float]) -> Image.Image:
        arr = np.asarray(src.convert("RGBA"), dtype=np.float32)
        lum = 0.30 * arr[:, :, 0] + 0.59 * arr[:, :, 1] + 0.11 * arr[:, :, 2]
        out = arr.copy()
        out[:, :, 0] = np.clip(lum * rgb_mul[0], 0, 255)
        out[:, :, 1] = np.clip(lum * rgb_mul[1], 0, 255)
        out[:, :, 2] = np.clip(lum * rgb_mul[2], 0, 255)
        return Image.fromarray(out.astype(np.uint8), mode="RGBA")

    pbox = Image.new("RGBA", (342 * S, 19 * S), (0, 0, 0, 0))
    seq = [
        p_def[0], p_def[1], p_def[4], p_def[5],  # 0..3 hear/deafen
        p_pvp[0], p_pvp[1], p_pvp[4], p_pvp[5],  # 4..7 hostile/pvp
        p_sql[0], p_sql[1], p_sql[4], p_sql[5],  # 8..11 squelch
        p_loo[0], p_loo[1], p_loo[4], p_loo[5],  # 12..15 loot
        _tint_padlock(p_loo[0], (0.35, 1.35, 0.45)),  # 16 green unlocked padlock
        _tint_padlock(p_loo[0], (1.40, 0.32, 0.30)),  # 17 red locked padlock
    ]
    for i, fr in enumerate(seq):
        pbox.alpha_composite(resize_hq(fr, (19 * S, 19 * S)), (i * 19 * S, 0))
    record_sheet(sheets, sheets_dir, "partyBoxes", "partyBoxes.webp", "panels", pbox, 342, 19, S)

    pbar = resize_hq(ctx.load_sprite("pausemenu/divider_medium.sprite"), (301 * S, 4 * S))
    record_sheet(sheets, sheets_dir, "partyBar", "partyBar.webp", "panels", adjust_brightness(pbar, 1.35), 301, 4, S)

    # 8. questBg & questTabs (630x31) — bottom sockets at exact vanilla y=391 (32x32)
    quest = _panel_stone_canvas(ctx, 320, 432, S)
    _draw_well(quest, 2, 1, 316, 27, S)
    ql_src = ctx.load_sprite("panel/quest_log/questlog_bg.sprite")
    q_div = resize_hq(ql_src.crop((40, 885, 1122, 955)), (316 * S, 16 * S))
    quest.alpha_composite(adjust_brightness(q_div, 1.25), (2 * S, 212 * S))
    _draw_well(quest, 2, 229, 316, 154, S)
    _draw_well(quest, 226, 391, 32, 32, S)
    _draw_well(quest, 278, 391, 32, 32, S)
    record_sheet(sheets, sheets_dir, "questBg", "questBg.webp", "panels", quest, 320, 432, S)
    record_sheet(sheets, sheets_dir, "questTabs", "questTabs.webp", "panels", _make_roman_tabs(ctx, "panel/quest_log/questlogtab.sprite", S), 630, 31, S)

    # 9. waypointBg, waypointTabs (630x31), waypointIcons (150x30)
    wp = _panel_stone_canvas(ctx, 320, 432, S)
    _draw_well(wp, 2, 2, 316, 27, S)
    _draw_well(wp, 48, 59, 256, 322, S)
    dw = ImageDraw.Draw(wp)
    for i in range(9):
        ry = 59 + i * 36
        _draw_well(wp, 16, ry, 32, 32, S)
        if i > 0:
            dw.line([(50 * S, (ry - 2) * S), (302 * S, (ry - 2) * S)], fill=(72, 58, 36, 165), width=max(1, S // 2))
    _draw_well(wp, 272, 386, 32, 32, S)
    record_sheet(sheets, sheets_dir, "waypointBg", "waypointBg.webp", "panels", wp, 320, 432, S)
    record_sheet(sheets, sheets_dir, "waypointTabs", "waypointTabs.webp", "panels", _make_roman_tabs(ctx, "panel/waypoints/waypoints_tab.sprite", S), 630, 31, S)
    record_sheet(sheets, sheets_dir, "waypointIcons", "waypointIcons.webp", "panels", _make_waypoint_icons(ctx, S), 150, 30, S)

    # 10. Scroll of Inifuss (scroinBg, scroinRunes, scroinGlow) & recipeScrollBg
    soi_src = ctx.load_sprite("scrollofinifuss/panel/soi_panelbg.sprite")
    parchment = soi_src.crop((90, 140, 1072, 1430))
    scroin = _panel_stone_canvas(ctx, 320, 432, S)
    scroin.alpha_composite(resize_hq(parchment, (296 * S, 368 * S)), (12 * S, 8 * S))
    _draw_well(scroin, 275, 385, 32, 32, S)
    record_sheet(sheets, sheets_dir, "scroinBg", "scroinBg.webp", "panels", scroin, 320, 432, S)

    # Recipe scroll: replace center pentagram with dark woven parchment box for crisp recipe text
    rec = scroin.copy()
    _draw_well(rec, 42, 48, 236, 286, S, fill=(28, 22, 14, 238), gold_hi=(152, 122, 68, 220), gold_lo=(74, 56, 30, 220))
    record_sheet(sheets, sheets_dir, "recipeScrollBg", "recipeScrollBg.webp", "panels", rec, 320, 432, S)

    # scroinRunes (200x25 = 5 x 40x25 @ 2x) — crimson blood digits 1..5
    sr = Image.new("RGBA", (200 * S, 25 * S), (0, 0, 0, 0))
    for i in range(5):
        g = render_gold_glyph(ctx, str(i + 1), "exocetblizzardot-medium.otf", 34, fill_top=(230, 42, 28), fill_bot=(120, 12, 8))
        sr.alpha_composite(fit_contain(g, 40 * S, 25 * S, pad=2), (i * 40 * S, 0))
    record_sheet(sheets, sheets_dir, "scroinRunes", "scroinRunes.webp", "panels", sr, 200, 25, S)

    # scroinGlow (2400x160 = 20 x 120x160 @ 2x) — glowing golden rune pulse from scrollanim
    sa_f = ctx.load_frames("scrollofinifuss/animation/scrollanim.sprite")
    sg = Image.new("RGBA", (2400 * S, 160 * S), (0, 0, 0, 0))
    for i in range(20):
        fi = round(i * (len(sa_f) - 1) / 19)
        sg.alpha_composite(fit_contain(sa_f[fi], 120 * S, 160 * S, pad=4), (i * 120 * S, 0))
    record_sheet(sheets, sheets_dir, "scroinGlow", "scroinGlow.webp", "panels", sg, 2400, 160, S, quality=84)

    merge_json_manifest(sheets_dir / "manifest.json", "sheets", sheets)
    print(f"[bake_d2r_ui] Phase U4 complete: {len(sheets)} sheets -> {sheets_dir}")


# ---------------------------------------------------------------------------
# Phase U5: Pause/Death Banners, Loading Door & HD Automap Atlases
# ---------------------------------------------------------------------------

def _render_banner_sheet(ctx: BakeContext, text: str, lw: int, lh: int, scale: int, *, fill_top=(238, 214, 150), fill_bot=(154, 114, 52)) -> Image.Image:
    """Render an embossed D2R Exocet title banner centered cleanly inside `(lw*scale, lh*scale)`."""
    pw, ph = lw * scale, lh * scale
    glyph = render_gold_glyph(ctx, text, "exocetblizzardot-medium.otf", round(ph * 0.82), fill_top=fill_top, fill_bot=fill_bot)
    trimmed = trim_alpha(glyph, threshold=6)
    return fit_contain(trimmed, pw, ph, pad=max(2, scale * 2))


def _load_automap_frames(ctx: BakeContext, kind: str) -> list[Image.Image]:
    if kind == "MaxiMap":
        out: list[Image.Image] = []
        for i in range(15):
            out.extend(ctx.load_frames(f"automap/default{i:02d}/tiles.sprite"))
        return out
    if kind == "Act2Map":
        return ctx.load_frames("automap/act2townn/tiles.sprite") + ctx.load_frames("automap/act2townw/tiles.sprite")
    if kind == "Act4Map":
        return ctx.load_frames("automap/act4town/tiles.sprite")
    raise ValueError(f"Unsupported automap kind: {kind}")


def bake_u5(ctx: BakeContext) -> None:
    """Phase U5: ESC pause menu banners, death text, Act loading door, and 2x HD automap atlases."""
    sheets_dir = ctx.out_root / "sheets"
    automap_dir = ctx.out_root / "automap"
    automap_dir.mkdir(parents=True, exist_ok=True)
    sheets: dict[str, Any] = {}
    S = 2

    # 1. ESC pause & death banners (authentic D2R Exocet metallic gold at 2x)
    banners = [
        ("escOptions", "escOptions.webp", "OPTIONS", 160, 36),
        ("escExit", "escExit.webp", "SAVE AND EXIT GAME", 434, 36),
        ("escReturn", "escReturn.webp", "RETURN TO GAME", 356, 36),
        ("deathInst", "deathInst.webp", "PRESS ESC TO CONTINUE.", 431, 36),
        ("deathHardcore", "deathHardcore.webp", "YOU HAVE DIED", 276, 36),
    ]
    for key, fname, text, lw, lh in banners:
        top_c = (242, 192, 128) if key == "deathHardcore" else (240, 218, 158)
        bot_c = (156, 92, 42) if key == "deathHardcore" else (152, 112, 50)
        record_sheet(sheets, sheets_dir, key, fname, "panels", _render_banner_sheet(ctx, text, lw, lh, S, fill_top=top_c, fill_bot=bot_c), lw, lh, S)

    # 2. In-game Act transition loading door (2560x256 = 10 x 256x256 @ 2x = 5120x512)
    door_frames = ctx.load_frames("loading/loadingscreen_blank.sprite")
    door_strip = Image.new("RGBA", (2560 * S, 256 * S), (0, 0, 0, 255))
    for i in range(10):
        fr = door_frames[min(i, len(door_frames) - 1)]
        # Center-crop square around the glowing Dark Wanderer doorway
        dw, dh = fr.size
        sq_sz = min(dw, dh)
        x0 = (dw - sq_sz) // 2
        sq = resize_hq(fr.crop((x0, 0, x0 + sq_sz, sq_sz)), (256 * S, 256 * S))
        # Soft ornate gold border around door frame
        dd = ImageDraw.Draw(sq)
        dd.rectangle([0, 0, 256 * S - 1, 256 * S - 1], outline=(146, 116, 62, 230), width=S)
        door_strip.paste(sq, (i * 256 * S, 0))
    record_sheet(sheets, sheets_dir, "loadingDoor", "loadingDoor.webp", "panels", door_strip, 2560, 256, S, quality=86)
    merge_json_manifest(sheets_dir / "manifest.json", "sheets", sheets)

    # 3. 2x HD Automap atlases (MaxiMap/MaxiMapS 1499, Act2Map/Act2MapS 40, Act4Map/Act4MapS 4)
    # Note: ExTnMap (8 frames) vs D2R act5town (6 frames) stays vanilla to prevent missing-tile gaps.
    am_manifest_path = ctx.vanilla_ui_dir / "automap" / "manifest.json"
    if not am_manifest_path.is_file():
        raise FileNotFoundError(f"Missing vanilla automap manifest: {am_manifest_path}")
    am_meta = json.loads(am_manifest_path.read_text(encoding="utf-8"))["atlases"]
    automap_entries: dict[str, Any] = {}
    for base_kind in ("MaxiMap", "Act2Map", "Act4Map"):
        d2r_frames = _load_automap_frames(ctx, base_kind)
        for sheet_name in (base_kind, f"{base_kind}S"):
            meta = am_meta[sheet_name]
            aw, ah = int(meta["atlasWidth"]), int(meta["atlasHeight"])
            frames_meta = meta["frames"]
            if len(d2r_frames) != len(frames_meta):
                raise ValueError(f"Automap {sheet_name}: D2R frames={len(d2r_frames)} != vanilla {len(frames_meta)}")
            sc = 2
            atlas = Image.new("RGBA", (aw * sc, ah * sc), (0, 0, 0, 0))
            for idx, fm in enumerate(frames_meta):
                fw, fh = int(fm["width"]), int(fm["height"])
                if fw <= 0 or fh <= 0:
                    continue
                fx, fy = int(fm["x"]), int(fm["y"])
                tile = resize_hq(d2r_frames[idx], (fw * sc, fh * sc))
                atlas.paste(tile, (fx * sc, fy * sc))
            fname = f"{sheet_name}.webp"
            dest = automap_dir / fname
            save_webp(atlas, dest, quality=88)
            if dest.stat().st_size > 3_800_000:
                save_webp(atlas, dest, quality=76)
            automap_entries[sheet_name] = {
                "file": fname,
                "group": "hud",
                "logicalW": aw,
                "logicalH": ah,
                "physW": aw * sc,
                "physH": ah * sc,
                "scaleX": sc,
                "scaleY": sc,
            }
    merge_json_manifest(automap_dir / "manifest.json", "atlases", automap_entries)
    print(f"[bake_d2r_ui] Phase U5 complete: {len(sheets)} sheets, {len(automap_entries)} automap atlases")


# ---------------------------------------------------------------------------
# Phase U6: Pre-Game Frontend 6 Screens (Static UI & Controls)
# ---------------------------------------------------------------------------

def _make_frontend_button_strip(ctx: BakeContext, total_w: int, h: int, scale: int, *, num_frames: int = 2) -> Image.Image:
    """
    Build a D2R sapphire-studded hammered-steel frontend button strip at `scale`x.

    The interior is brightened to brushed champagne-silver (`~178` lum) so `D2Win` `Button_DrawText`'s
    `blendMode='multiply'` black Exocet bitmap text renders with razor-sharp contrast.
    """
    mbtn = ctx.load_frames("panel/modals/modalbutton.sprite")
    fw = (total_w // num_frames) * scale
    fh = h * scale
    pw = total_w * scale
    strip = Image.new("RGBA", (pw, fh), (0, 0, 0, 0))
    border_x = min(fw // 4, max(8 * scale, round(fh * 0.42)))
    border_y = min(fh // 3, max(4 * scale, round(fh * 0.22)))
    for i in range(num_frames):
        src = mbtn[0] if i == 0 else mbtn[1]
        cell = nine_slice_box(src, fw, fh, 54, 22, 54, 22, border_x, border_y, border_x, border_y)
        # Lift central steel interior for multiply-blended dark text while preserving ornate gold border
        arr = np.asarray(cell, dtype=np.float32)
        iy0, iy1 = max(2, border_y - scale), max(3, fh - border_y + scale)
        ix0, ix1 = max(2, border_x - 2 * scale), max(3, fw - border_x + 2 * scale)
        if iy1 > iy0 and ix1 > ix0:
            sub = arr[iy0:iy1, ix0:ix1, :3]
            if i == 0:
                arr[iy0:iy1, ix0:ix1, :3] = np.clip(sub * 1.42 + 82.0, 0, 228)
            else:
                arr[iy0:iy1, ix0:ix1, :3] = np.clip(sub * 1.18 + 56.0, 0, 196)
        cell = Image.fromarray(np.round(arr).astype(np.uint8), mode="RGBA")
        # Crisp antique-gold outer rim
        d = ImageDraw.Draw(cell)
        d.rectangle([0, 0, fw - 1, fh - 1], outline=(168, 136, 76, 245) if i == 0 else (112, 88, 48, 245), width=max(1, scale))
        strip.alpha_composite(cell, (i * fw, 0))
    return strip


def _make_d2r_modal_box(ctx: BakeContext, lw: int, lh: int, scale: int, *, fill_alpha: int = 248) -> Image.Image:
    """Create a gothic D2R framed modal/dialog panel from `panel_bg` + `tooltipborder` filigree corners."""
    pw, ph = lw * scale, lh * scale
    box = _panel_stone_canvas(ctx, lw, lh, scale, border=False)
    box = adjust_brightness(box, 0.78, contrast=1.18)
    arr = np.asarray(box).copy()
    arr[:, :, 3] = fill_alpha
    box = Image.fromarray(arr, mode="RGBA")
    d = ImageDraw.Draw(box)
    d.rectangle([0, 0, pw - 1, ph - 1], outline=(176, 142, 80, 250), width=2 * scale)
    d.rectangle([3 * scale, 3 * scale, pw - 3 * scale - 1, ph - 3 * scale - 1], outline=(58, 44, 24, 235), width=scale)
    tb = ctx.load_frames("panel/tooltipborder/tooltipborder.sprite")
    csz = min(pw // 4, ph // 4, 28 * scale)
    box.alpha_composite(resize_hq(tb[0], (csz, csz)), (scale, scale))
    box.alpha_composite(resize_hq(tb[2], (csz, csz)), (pw - csz - scale, scale))
    box.alpha_composite(resize_hq(tb[6], (csz, csz)), (scale, ph - csz - scale))
    box.alpha_composite(resize_hq(tb[8], (csz, csz)), (pw - csz - scale, ph - csz - scale))
    return box


def _apply_vignette(img: Image.Image, strength: float = 0.58) -> Image.Image:
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32)
    h, w = arr.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    nx = (xx - w * 0.5) / (w * 0.5)
    ny = (yy - h * 0.5) / (h * 0.5)
    r2 = np.clip(nx * nx + ny * ny, 0.0, 2.0)
    mask = np.clip(1.0 - strength * (r2 * 0.62), 0.18, 1.0)
    arr[:, :, :3] *= mask[:, :, None]
    return Image.fromarray(np.round(arr).astype(np.uint8), mode="RGBA")


def bake_u6(ctx: BakeContext) -> None:
    """Phase U6: Pre-game frontend 6 screens (keeps 7-class animated campfire/avatars vanilla)."""
    fe_out = ctx.out_root / "frontend"
    fe_out.mkdir(parents=True, exist_ok=True)
    fe_van = ctx.vanilla_ui_dir / "frontend"
    images: dict[str, Any] = {}
    S = 2

    def add_fe(rel_key: str, img: Image.Image, lw: int, lh: int, sc: int = S, *, quality: int = 90) -> None:
        webp_rel = rel_key[:-4] + ".webp" if rel_key.endswith(".png") else rel_key + ".webp"
        record_sheet(images, fe_out, rel_key, webp_rel, "frontend", img, lw, lh, sc, quality=quality)

    # 1. Full-screen 800x600 (@ 2x = 1600x1200) backgrounds
    eg1 = ctx.load_sprite("splashscreen/endgame_hd.sprite")
    eg2 = ctx.load_sprite("splashscreen/endgame2_hd.sprite")
    main_bg = _apply_vignette(adjust_brightness(fit_cover(eg1, 1600, 1200, align_y=0.45), 0.86, contrast=1.10), 0.52)
    # Soft dark elliptical scrim behind the RESURRECTED subtitle & Battle.net login title/hint text
    # so Tyrael's bright glowing white wings never wash out foreground text legibility.
    yy, xx = np.mgrid[0:1200, 0:1600]
    scrim_d = np.hypot((xx - 860.0) / 480.0, (yy - 500.0) / 210.0)
    scrim_a = np.clip(1.0 - scrim_d, 0.0, 1.0) ** 1.45 * 142.0
    scrim_arr = np.zeros((1200, 1600, 4), dtype=np.uint8)
    scrim_arr[:, :, :3] = (8, 7, 6)
    scrim_arr[:, :, 3] = np.round(scrim_a).astype(np.uint8)
    main_bg.alpha_composite(Image.fromarray(scrim_arr, mode="RGBA"), (0, 0))
    # Subtle RESURRECTED subtitle where 1.13c places "EXPANSION SET" under the burning logo
    res_txt = trim_alpha(ctx.load_sprite("logoanimation/resurrectedtext.sprite"), threshold=14)
    main_bg.alpha_composite(fit_contain(res_txt, 560, 44), (520, 386))
    add_fe("bg-main-menu.png", main_bg, 800, 600, S, quality=88)

    # Character select background: moody darkened cathedral + exact 1.13c list frame (34, 15, 566, 446)
    # stopping cleanly at y=461 above the 3 tall buttons (y=468) and Exit button (y=538).
    cs_bg = _apply_vignette(adjust_brightness(fit_cover(eg1, 1600, 1200, align_y=0.45), 0.40, contrast=1.08), 0.78)
    # Soft right-side darkening so Tyrael's glowing right wing fades cleanly behind the list box edge.
    rx_fade = np.clip((xx - 980.0) / 360.0, 0.0, 1.0) * 165.0
    rf_arr = np.zeros((1200, 1600, 4), dtype=np.uint8)
    rf_arr[:, :, :3] = (6, 5, 4)
    rf_arr[:, :, 3] = np.round(rx_fade).astype(np.uint8)
    cs_bg.alpha_composite(Image.fromarray(rf_arr, mode="RGBA"), (0, 0))
    cs_frame = _make_d2r_modal_box(ctx, 566, 446, S, fill_alpha=236)
    dcs = ImageDraw.Draw(cs_frame)
    # Header divider bar separating the "Select Character" title band (y=15..72) from the 8-slot roster
    dcs.rectangle([4 * S, 55 * S, 562 * S, 59 * S], fill=(28, 22, 14, 240), outline=(176, 142, 78, 240), width=S)
    cs_bg.alpha_composite(cs_frame, (34 * S, 15 * S))
    add_fe("bg-char-select.png", cs_bg, 800, 600, S, quality=88)

    # Character create background (`bg-char-create.png`) is intentionally left vanilla so the 7 animated
    # 1.13c campfire heroes stand on their authentic campfire ground instead of floating over endgame art.

    # Waiting room / Battle.net lobby (exact 1.13c chrome geometry: top bar 0..71, split cols,
    # ornate divider band 448..491, chat gem bezel at (405, 470), chat input well at (24, 417)).
    lob_src = ctx.load_sprite("lobby/lobby_bg.sprite")
    wr_bg = _panel_stone_canvas(ctx, 800, 600, S, border=False)
    wr_bg.alpha_composite(adjust_brightness(fit_cover(lob_src, 1600, 1200), 1.18), (0, 0))
    dwr = ImageDraw.Draw(wr_bg)
    # Top header beam (y=0..71) with recessed pedestals for the twin animated burning D2 logos
    dwr.rectangle([0, 0, 1599, 71 * S], fill=(18, 15, 12, 232))
    _draw_well(wr_bg, 14, 8, 140, 56, S, fill=(6, 5, 5, 240))
    _draw_well(wr_bg, 646, 8, 140, 56, S, fill=(6, 5, 5, 240))
    lob_logo = trim_alpha(ctx.load_sprite("lobby/final/lobbylogo.sprite"), threshold=12)
    wr_bg.alpha_composite(adjust_brightness(fit_contain(lob_logo, 260 * S, 54 * S), 0.72), (270 * S, 9 * S))
    dwr.line([(0, 71 * S), (1599, 71 * S)], fill=(172, 138, 76, 245), width=S)
    # Main left chat column & right sub-panel column (y=72..447)
    _draw_well(wr_bg, 15, 73, 379, 374, S, fill=(6, 6, 8, 244))
    dwr.line([(16 * S, 98 * S), (393 * S, 98 * S)], fill=(122, 98, 54, 210), width=S)
    # Left chat input editbox well (matches frontend-renderer.ts hitbox x=28..363, y=418..446)
    _draw_well(wr_bg, 24, 417, 360, 26, S, fill=(10, 8, 6, 252), gold_hi=(188, 152, 86, 240), gold_lo=(92, 72, 38, 235))
    _draw_well(wr_bg, 415, 73, 369, 374, S, fill=(6, 6, 8, 244))
    # Bottom strips (y=492..594)
    _draw_well(wr_bg, 15, 492, 379, 102, S, fill=(8, 7, 6, 244))
    dwr.line([(114 * S, 492 * S), (114 * S, 594 * S)], fill=(128, 102, 56, 210), width=S)
    _draw_well(wr_bg, 415, 492, 369, 102, S, fill=(8, 7, 6, 244))
    # Central vertical stone pillar (x=395..414) & horizontal ornate divider band (y=448..491)
    dwr.rectangle([395 * S, 72 * S, 414 * S, 596 * S], fill=(32, 26, 18, 255), outline=(168, 136, 76, 240), width=S)
    dwr.rectangle([15 * S, 448 * S, 784 * S, 491 * S], fill=(26, 21, 15, 248), outline=(168, 136, 76, 240), width=S)
    _draw_well(wr_bg, 22, 456, 248, 26, S, fill=(10, 8, 6, 240))
    _draw_well(wr_bg, 534, 456, 242, 26, S, fill=(10, 8, 6, 240))
    # Ornate D2R chat gem bezel centered at (404, 470) behind gembutton.png (398, 461, 20x24)
    cg_bezel = trim_alpha(ctx.load_frames("lobby/chatgem.sprite")[0], threshold=40)
    wr_bg.alpha_composite(resize_hq(cg_bezel, (38 * S, 38 * S)), ((404 - 19) * S, (470 - 19) * S))
    dwr.rectangle([0, 0, 1599, 1199], outline=(168, 136, 76, 245), width=2 * S)
    add_fe("bg-waiting-room.png", wr_bg, 800, 600, S, quality=88)

    # Endgame victory screen (authentic 4K D2R endgame2_hd)
    eg_img = fit_cover(eg2, 1600, 1200, align_y=0.45)
    add_fe("endgame/endgame2.png", eg_img, 800, 600, S, quality=88)

    # 2. All frontend buttons (2-frame sapphire-studded champagne-steel strips)
    btn_specs = [
        ("btn-wide.png", 544, 35),
        ("btn-3wide.png", 544, 35),
        ("btn-wide02.png", 544, 35),
        ("btn-medium.png", 256, 35),
        ("btn-short.png", 512, 25),
        ("btn-narrow.png", 1024, 25),
        ("btn-tall.png", 336, 60),
        ("btn-popup-small.png", 192, 32),
        ("btn-realm-thin.png", 364, 30),
        ("btn-chatleft.png", 160, 20),
        ("btn-chatright.png", 158, 20),
        ("btn-chatrighttop.png", 238, 20),
        ("btn-game.png", 344, 32),
        ("btn-create-cancel.png", 192, 32),
        ("btn-create-game.png", 288, 36),
        ("endgame/endgameok.png", 192, 32),
    ]
    for rel_key, w, h in btn_specs:
        add_fe(rel_key, _make_frontend_button_strip(ctx, w, h, S, num_frames=2), w, h, S)

    # 3. Dialogs & sub-panels with exact 1.13c internal editbox/list wells and scrollbar tracks
    p340 = _make_d2r_modal_box(ctx, 340, 224, S)
    _draw_well(p340, 104, 177, 132, 39, S, fill=(6, 5, 4, 230))
    add_fe("popup-340x224.png", p340, 340, 224, S)

    add_fe("popup-okcancel.png", _make_d2r_modal_box(ctx, 264, 176, S), 264, 176, S)
    add_fe("difficulty-levels.png", _make_d2r_modal_box(ctx, 326, 200, S), 326, 200, S)

    tou = _make_d2r_modal_box(ctx, 593, 451, S)
    dtou = ImageDraw.Draw(tou)
    dtou.line([(4 * S, 66 * S), (589 * S, 66 * S)], fill=(168, 136, 76, 235), width=S)
    dtou.line([(4 * S, 393 * S), (589 * S, 393 * S)], fill=(168, 136, 76, 235), width=S)
    _draw_well(tou, 575, 67, 15, 325, S, fill=(8, 7, 6, 248))
    add_fe("terms-of-use-bg.png", tou, 593, 451, S)

    cg_bg = _make_d2r_modal_box(ctx, 373, 373, S)
    _draw_well(cg_bg, 11, 64, 187, 24, S, fill=(8, 7, 6, 250))
    _draw_well(cg_bg, 11, 118, 187, 24, S, fill=(8, 7, 6, 250))
    _draw_well(cg_bg, 11, 172, 341, 24, S, fill=(8, 7, 6, 250))
    _draw_well(cg_bg, 232, 212, 33, 24, S, fill=(8, 7, 6, 250))
    _draw_well(cg_bg, 232, 248, 33, 24, S, fill=(8, 7, 6, 250))
    add_fe("create-game-bg.png", cg_bg, 373, 373, S)

    jg_bg = _make_d2r_modal_box(ctx, 373, 373, S)
    _draw_well(jg_bg, 11, 50, 166, 24, S, fill=(8, 7, 6, 250))
    _draw_well(jg_bg, 185, 50, 167, 24, S, fill=(8, 7, 6, 250))
    _draw_well(jg_bg, 11, 118, 164, 21, S, fill=(14, 11, 8, 248))
    _draw_well(jg_bg, 11, 139, 164, 182, S, fill=(6, 6, 8, 252))
    _draw_well(jg_bg, 175, 139, 15, 182, S, fill=(10, 8, 6, 252))
    _draw_well(jg_bg, 191, 118, 144, 203, S, fill=(6, 6, 8, 252))
    _draw_well(jg_bg, 336, 118, 16, 203, S, fill=(10, 8, 6, 252))
    add_fe("join-game-bg.png", jg_bg, 373, 373, S)

    rs_bg = _make_d2r_modal_box(ctx, 182, 71, S)
    _draw_well(rs_bg, 16, 3, 150, 21, S, fill=(10, 8, 6, 245))
    add_fe("realmselect.png", rs_bg, 182, 71, S)

    # Character select slot highlight box (272x93 @ 2x)
    cs_box = Image.new("RGBA", (272 * S, 93 * S), (22, 18, 12, 92))
    sel_src = ctx.load_frames("frontend/hd/final/frontend_charactertile.sprite")[1]
    cs_box.alpha_composite(adjust_brightness(resize_hq(sel_src, (272 * S, 93 * S)), 0.72), (0, 0))
    dc = ImageDraw.Draw(cs_box)
    dc.rectangle([0, 0, 272 * S - 1, 93 * S - 1], outline=(218, 182, 104, 245), width=2 * S)
    add_fe("charselectbox.png", cs_box, 272, 93, S)

    # Textbox (169x26) & grey-level-box (33x26) — opaque dark backdrop so input text pops over bright campfire
    tb_src = ctx.load_sprite("panel/modals/inputslot.sprite")
    tb_img = Image.new("RGBA", (169 * S, 26 * S), (10, 8, 6, 232))
    tb_img.alpha_composite(nine_slice_box(tb_src, 169 * S, 26 * S, 32, 18, 32, 18, 10 * S, 5 * S, 10 * S, 5 * S), (0, 0))
    add_fe("textbox.png", tb_img, 169, 26, S)
    glb_img = Image.new("RGBA", (33 * S, 26 * S), (10, 8, 6, 232))
    glb_img.alpha_composite(nine_slice_box(tb_src, 33 * S, 26 * S, 24, 18, 24, 18, 5 * S, 5 * S, 5 * S, 5 * S), (0, 0))
    add_fe("grey-level-box.png", glb_img, 33, 26, S)

    # Checkboxes (30x16 = 2 x 15x16), radiobutton (32x16 = 2 x 16x16), chat gem (24x13 = 2 x 12x13), scrollbar (72x14)
    cb_f = ctx.load_frames("lobby/creategame/creategame_advancedcheckbox.sprite")
    acc_f = ctx.load_frames("panel/trade/acceptbutton.sprite")
    cb = Image.new("RGBA", (30 * S, 16 * S), (0, 0, 0, 0))
    cb.alpha_composite(resize_hq(cb_f[0], (15 * S, 16 * S)), (0, 0))
    cb.alpha_composite(resize_hq(acc_f[0], (15 * S, 16 * S)), (15 * S, 0))
    add_fe("clickbox.png", cb, 30, 16, S)
    add_fe("joingameclickbox.png", cb.copy(), 30, 16, S)

    rb = Image.new("RGBA", (32 * S, 16 * S), (0, 0, 0, 0))
    drb = ImageDraw.Draw(rb)
    for i, checked in enumerate((False, True)):
        ox = i * 16 * S
        drb.ellipse([ox + 2 * S, 2 * S, ox + 14 * S - 1, 14 * S - 1], fill=(18, 14, 10, 250), outline=(188, 154, 86, 250), width=S)
        if checked:
            drb.ellipse([ox + 5 * S, 5 * S, ox + 11 * S - 1, 11 * S - 1], fill=(242, 206, 122, 255))
    add_fe("radiobutton.png", rb, 32, 16, S)

    # Chat gem (24x13 = 2 x 12x13): crop shared tight box around blue gem + soft circular alpha fade on glow
    cg_f = ctx.load_frames("lobby/final/chatgem.sprite")
    gem_box = (32, 36, 98, 102)
    gem = Image.new("RGBA", (24 * S, 13 * S), (0, 0, 0, 0))
    gy, gx = np.mgrid[0 : 13 * S, 0 : 12 * S]
    gd = np.hypot((gx - (6 * S - 0.5)) / (5.8 * S), (gy - (6.5 * S - 0.5)) / (6.3 * S))
    g_fade = np.clip((1.0 - gd) / 0.22, 0.0, 1.0)
    for gi in (0, 1):
        g_im = resize_hq(cg_f[gi].crop(gem_box), (12 * S, 13 * S))
        ga = np.asarray(g_im, dtype=np.float32)
        ga[:, :, 3] *= g_fade
        gem.alpha_composite(Image.fromarray(np.round(ga).astype(np.uint8), mode="RGBA"), (gi * 12 * S, 0))
    add_fe("gembutton.png", gem, 24, 13, S)

    # Scrollbar (72x14 = 6 x 12x14): exact vanilla order is
    #   0=up, 1=down, 2=up_pressed, 3=down_pressed, 4=thumb, 5=transparent!
    sb = Image.new("RGBA", (72 * S, 14 * S), (0, 0, 0, 0))
    up_a = ctx.load_frames("panel/modals/modal_up_arrow.sprite")
    dn_a = ctx.load_frames("panel/modals/modal_down_arrow.sprite")
    th_a = trim_alpha(ctx.load_sprite("frontend/hd/final/frontend_scrollindicator.sprite"), threshold=40)
    for i, im in enumerate((up_a[0], dn_a[0], up_a[2], dn_a[2], th_a)):
        sb.alpha_composite(resize_hq(im, (12 * S, 14 * S)), (i * 12 * S, 0))
    add_fe("scrollbar.png", sb, 72, 14, S)

    # 4. Frontend loading-door-strip.png (2313x513 exact animStrip rects from frontend/manifest.json)
    fe_man_path = fe_van / "manifest.json"
    if fe_man_path.is_file():
        fe_man = json.loads(fe_man_path.read_text(encoding="utf-8"))
        ld_strip = fe_man.get("animStrips", {}).get("loadingDoor")
        if ld_strip:
            door_frames = ctx.load_frames("loading/loadingscreen_blank.sprite")
            lw, lh = int(ld_strip["width"]), int(ld_strip["height"])
            # 1x at 2313x513 keeps WebP tiny & razor sharp (256x256 drawn on 800x600); 2x is 4626x1026 -> use 2x with q=82
            sc = 2
            atlas = Image.new("RGBA", (lw * sc, lh * sc), (0, 0, 0, 0))
            for i, fm in enumerate(ld_strip["frames"]):
                fr = door_frames[min(i, len(door_frames) - 1)]
                dw, dh = fr.size
                sq_sz = min(dw, dh)
                x0 = (dw - sq_sz) // 2
                sq = resize_hq(fr.crop((x0, 0, x0 + sq_sz, sq_sz)), (int(fm["w"]) * sc, int(fm["h"]) * sc))
                atlas.paste(sq, (int(fm["x"]) * sc, int(fm["y"]) * sc))
            add_fe("loading-door-strip.png", atlas, lw, lh, sc, quality=80)

    merge_json_manifest(fe_out / "manifest.json", "images", images)
    print(f"[bake_d2r_ui] Phase U6 complete: {len(images)} frontend images -> {fe_out}")


PHASE_BUILDERS = {
    "u1": bake_u1,
    "u2": bake_u2,
    "u3": bake_u3,
    "u4": bake_u4,
    "u5": bake_u5,
    "u6": bake_u6,
}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Bake D2R HD static UI & icon sheets into public/d2r-ui/.")
    ap.add_argument("--d2r-dir", type=Path, default=resolve_default_d2r_dir())
    ap.add_argument("--out-root", type=Path, default=_REPO_ROOT / "public" / "d2r-ui")
    ap.add_argument("--vanilla-ui-dir", type=Path, default=resolve_default_vanilla_ui_dir())
    ap.add_argument("--phase", action="append", choices=[*ALL_PHASES, "all"], default=None)
    args = ap.parse_args(argv)

    phases_raw = args.phase or ["all"]
    phases: list[str] = []
    for p in phases_raw:
        if p == "all":
            phases = list(PHASE_BUILDERS.keys())
            break
        if p not in phases:
            phases.append(p)

    ctx = BakeContext(
        d2r_dir=args.d2r_dir.expanduser().resolve(),
        out_root=args.out_root.expanduser().resolve(),
        vanilla_ui_dir=args.vanilla_ui_dir.expanduser().resolve(),
    )
    if not ctx.ui_root.is_dir():
        raise SystemExit(f"ERROR: D2R extracted UI directory not found: {ctx.ui_root}")

    for phase in phases:
        fn = PHASE_BUILDERS.get(phase)
        if fn is None:
            raise SystemExit(f"ERROR: Phase {phase!r} is not implemented yet")
        fn(ctx)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
