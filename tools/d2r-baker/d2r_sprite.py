#!/usr/bin/env python3
"""
Diablo II: Resurrected `.sprite` (`SpA1`) binary decoder & RGBA encoder (`tools/d2r-baker/d2r_sprite.py`).

SpA1 40-byte little-endian header:
  0..4   : magic (4s) == b'SpA1'
  4..6   : version (uint16, typically 31)
  6..8   : tile_w (uint16)
  8..12  : width (uint32)
  12..16 : height (uint32)
  16..20 : unk1 (uint32)
  20..24 : frames (uint32)
  24..28 : unk2 (uint32)
  28..32 : unk3 (uint32)
  32..36 : format_or_flags (uint32)
  36..40 : unk4 (uint32)

Supports raw RGBA8, BC1/DXT1, BC3/DXT5 (pure-Python NumPy or `bcdec_cli`), and BC7 (`bcdec_cli`).
"""
from __future__ import annotations

import os
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

SPA1_MAGIC = b"SpA1"
SPA1_HEADER_SIZE = 40
SPA1_HEADER_STRUCT = struct.Struct("<4sHHIIIIIIII")

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_BCDEC_BIN = _REPO_ROOT / ".tmp" / "d2r-native" / "bin" / "bcdec_cli"

# DXGI_FORMAT_BC7_UNORM / BC7_UNORM_SRGB
_DXGI_BC7_FORMATS = {98, 99}


@dataclass(frozen=True)
class SpA1Header:
    version: int
    tile_w: int
    width: int
    height: int
    unk1: int
    frames: int
    unk2: int
    unk3: int
    format_or_flags: int
    unk4: int


def parse_spa1_header(data: bytes) -> SpA1Header:
    if len(data) < SPA1_HEADER_SIZE:
        raise ValueError(
            f"Truncated .sprite data: {len(data)} bytes < {SPA1_HEADER_SIZE}-byte SpA1 header"
        )
    magic, version, tile_w, width, height, unk1, frames, unk2, unk3, fmt_flags, unk4 = (
        SPA1_HEADER_STRUCT.unpack_from(data, 0)
    )
    if magic != SPA1_MAGIC:
        raise ValueError(f"Invalid .sprite magic {magic!r}; expected {SPA1_MAGIC!r}")
    if width == 0 or height == 0 or width > 16384 or height > 16384:
        raise ValueError(f"Invalid .sprite dimensions {width}x{height}")
    return SpA1Header(
        version=version,
        tile_w=tile_w,
        width=width,
        height=height,
        unk1=unk1,
        frames=max(1, frames),
        unk2=unk2,
        unk3=unk3,
        format_or_flags=fmt_flags,
        unk4=unk4,
    )


def _resolve_bcdec_bin(bcdec_bin: Path | str | None) -> Path | None:
    if bcdec_bin is not None:
        p = Path(bcdec_bin).expanduser().resolve()
        return p if p.is_file() else None
    env_bin = os.environ.get("D2R_BCDEC_BIN", "").strip()
    if env_bin:
        p = Path(env_bin).expanduser().resolve()
        return p if p.is_file() else None
    return _DEFAULT_BCDEC_BIN if _DEFAULT_BCDEC_BIN.is_file() else None


def _rgb565(c: np.ndarray) -> np.ndarray:
    r = ((c >> 11) & 0x1F).astype(np.uint16)
    g = ((c >> 5) & 0x3F).astype(np.uint16)
    b = (c & 0x1F).astype(np.uint16)
    return np.stack([(r * 255 + 15) // 31, (g * 255 + 31) // 63, (b * 255 + 15) // 31], axis=-1)


def _expand_blocks(values: np.ndarray, width: int, height: int) -> np.ndarray:
    bw, bh = (width + 3) // 4, (height + 3) // 4
    channels = values.shape[-1]
    img = values.reshape(bh, bw, 4, 4, channels).transpose(0, 2, 1, 3, 4).reshape(bh * 4, bw * 4, channels)
    return img[:height, :width]


def _decode_dxt_color_blocks(data: np.ndarray, dxt1: bool) -> np.ndarray:
    c0 = data[:, 0].astype(np.uint16) | (data[:, 1].astype(np.uint16) << 8)
    c1 = data[:, 2].astype(np.uint16) | (data[:, 3].astype(np.uint16) << 8)
    bits = (
        data[:, 4].astype(np.uint32)
        | (data[:, 5].astype(np.uint32) << 8)
        | (data[:, 6].astype(np.uint32) << 16)
        | (data[:, 7].astype(np.uint32) << 24)
    )
    p0, p1 = _rgb565(c0), _rgb565(c1)
    pal = np.zeros((len(data), 4, 4), dtype=np.uint16)
    pal[:, 0, :3], pal[:, 1, :3] = p0, p1
    pal[:, :, 3] = 255
    four = (c0 > c1) | (not dxt1)
    f = four[:, None]
    pal[:, 2, :3] = np.where(f, (2 * p0 + p1 + 1) // 3, (p0 + p1) // 2)
    pal[:, 3, :3] = np.where(f, (p0 + 2 * p1 + 1) // 3, 0)
    pal[:, 3, 3] = np.where(four, 255, 0)
    idx = (bits[:, None] >> (2 * np.arange(16, dtype=np.uint32))[None, :]) & 3
    return np.take_along_axis(pal, idx[:, :, None].astype(np.int64).repeat(4, axis=2), axis=1)


def _decode_dxt5_alpha_blocks(data: np.ndarray) -> np.ndarray:
    a0 = data[:, 0].astype(np.uint16)
    a1 = data[:, 1].astype(np.uint16)
    bits = np.zeros(len(data), dtype=np.uint64)
    for i in range(6):
        bits |= data[:, 2 + i].astype(np.uint64) << np.uint64(8 * i)
    pal = np.zeros((len(data), 8), dtype=np.uint16)
    pal[:, 0], pal[:, 1] = a0, a1
    eight = a0 > a1
    for i in range(1, 7):
        pal[:, 1 + i] = np.where(eight, ((7 - i) * a0 + i * a1) // 7, 0)
    for i in range(1, 5):
        pal[:, 1 + i] = np.where(eight, pal[:, 1 + i], ((5 - i) * a0 + i * a1) // 5)
    pal[:, 6] = np.where(eight, pal[:, 6], 0)
    pal[:, 7] = np.where(eight, pal[:, 7], 255)
    idx = ((bits[:, None] >> (np.uint64(3) * np.arange(16, dtype=np.uint64))[None, :]) & np.uint64(7)).astype(
        np.int64
    )
    return np.take_along_axis(pal, idx, axis=1)


def _decode_bc1_numpy(payload: bytes, width: int, height: int) -> np.ndarray:
    blocks = ((width + 3) // 4) * ((height + 3) // 4)
    arr = np.frombuffer(payload, dtype=np.uint8, count=blocks * 8).reshape(blocks, 8)
    rgba = _decode_dxt_color_blocks(arr, dxt1=True)
    return _expand_blocks(rgba, width, height).astype(np.uint8)


def _decode_bc3_numpy(payload: bytes, width: int, height: int) -> np.ndarray:
    blocks = ((width + 3) // 4) * ((height + 3) // 4)
    raw = np.frombuffer(payload, dtype=np.uint8, count=blocks * 16).reshape(blocks, 16)
    rgba = _decode_dxt_color_blocks(raw[:, 8:], dxt1=False)
    rgba[:, :, 3] = _decode_dxt5_alpha_blocks(raw[:, :8])
    return _expand_blocks(rgba, width, height).astype(np.uint8)


def _decode_via_bcdec(
    bcdec_bin: Path, fmt: str, payload: bytes, width: int, height: int
) -> np.ndarray:
    with tempfile.TemporaryDirectory(prefix="d2r-bcdec-") as tmp:
        in_file = Path(tmp) / "in.bin"
        out_file = Path(tmp) / "out.rgba"
        in_file.write_bytes(payload)
        proc = subprocess.run(
            [str(bcdec_bin), fmt, str(width), str(height), str(in_file), str(out_file)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not out_file.is_file():
            raise RuntimeError(
                f"bcdec_cli ({fmt}, {width}x{height}) failed (exit {proc.returncode}): "
                f"{proc.stderr.strip()}"
            )
        raw = out_file.read_bytes()
    return np.frombuffer(raw, dtype=np.uint8, count=width * height * 4).reshape(height, width, 4).copy()


def _decode_single_surface(
    hdr: SpA1Header,
    frame_bytes: bytes,
    width: int,
    height: int,
    bcdec_bin: Path | None,
) -> Image.Image:
    bw, bh = (width + 3) // 4, (height + 3) // 4
    rgba_bytes = width * height * 4
    bc1_bytes = bw * bh * 8
    bc3_bytes = bw * bh * 16
    resolved_bcdec = _resolve_bcdec_bin(bcdec_bin)

    if len(frame_bytes) == rgba_bytes:
        arr = np.frombuffer(frame_bytes, dtype=np.uint8, count=rgba_bytes).reshape(height, width, 4).copy()
        return Image.fromarray(arr, mode="RGBA")
    if len(frame_bytes) == bc1_bytes:
        if bcdec_bin is not None and resolved_bcdec is not None:
            arr = _decode_via_bcdec(resolved_bcdec, "bc1", frame_bytes, width, height)
        else:
            arr = _decode_bc1_numpy(frame_bytes, width, height)
        return Image.fromarray(arr, mode="RGBA")
    if len(frame_bytes) == bc3_bytes:
        if hdr.format_or_flags in _DXGI_BC7_FORMATS:
            if resolved_bcdec is None:
                raise RuntimeError(
                    "BC7 .sprite requires native bcdec_cli helper. "
                    "Run `bash tools/d2r-baker/bootstrap_native.sh` first."
                )
            arr = _decode_via_bcdec(resolved_bcdec, "bc7", frame_bytes, width, height)
        elif bcdec_bin is not None and resolved_bcdec is not None:
            arr = _decode_via_bcdec(resolved_bcdec, "bc3", frame_bytes, width, height)
        else:
            arr = _decode_bc3_numpy(frame_bytes, width, height)
        return Image.fromarray(arr, mode="RGBA")
    raise ValueError(
        f"Unsupported SpA1 surface size {len(frame_bytes)} bytes for {width}x{height} "
        f"(format_or_flags={hdr.format_or_flags})"
    )


def slice_spa1_strip(
    data: bytes,
    bcdec_bin: Path | None = None,
    *,
    allow_irregular: bool = False,
) -> list[Image.Image]:
    """
    Decode all frames of a D2R `.sprite` (`SpA1`) buffer into a list of RGBA `PIL.Image`s.

    Supports both:
      1. Horizontal atlas strips used by D2R UI sheets (e.g. `soskillicon.sprite`,
         `soskilltree.sprite`, `closebtn_4x.sprite`), where `len(payload) == single_surface_bytes`,
         `width % frames == 0`, `stride = width // frames`, and each frame of width `tile_w`
         is centered inside its stride slot (`pad = (stride - tile_w) // 2`).
         When `allow_irregular=True`, also supports D2R UI strips whose width is not an exact
         multiple of `frames` (e.g. `width = frames * tile_w + (frames - 1)` with 1px inter-frame
         gaps or fractional spacing) by placing frame `i` at
         `round(i * (width - crop_w) / (frames - 1))`.
      2. Sequential stacked multi-frame payloads (`len(payload) == frames * single_surface_bytes`).
    """
    hdr = parse_spa1_header(data)
    payload = data[SPA1_HEADER_SIZE:]
    w, h = hdr.width, hdr.height
    bw, bh = (w + 3) // 4, (h + 3) // 4
    valid_sizes = (w * h * 4, bw * bh * 8, bw * bh * 16)

    if len(payload) in valid_sizes:
        sheet = _decode_single_surface(hdr, payload, w, h, bcdec_bin)
        if hdr.frames <= 1:
            return [sheet]
        if w % hdr.frames == 0:
            stride = w // hdr.frames
            crop_w = hdr.tile_w if 0 < hdr.tile_w <= stride else stride
            pad_left = (stride - crop_w) // 2
            return [
                sheet.crop((idx * stride + pad_left, 0, idx * stride + pad_left + crop_w, h))
                for idx in range(hdr.frames)
            ]
        if not allow_irregular:
            raise ValueError(
                f"SpA1 horizontal strip width {w} is not divisible by frames={hdr.frames}"
            )
        crop_w = hdr.tile_w if 0 < hdr.tile_w <= w else max(1, w // hdr.frames)
        span = max(0, w - crop_w)
        frames: list[Image.Image] = []
        for idx in range(hdr.frames):
            x0 = round(idx * span / (hdr.frames - 1))
            if x0 + crop_w > w:
                x0 = w - crop_w
            frames.append(sheet.crop((x0, 0, x0 + crop_w, h)))
        return frames

    if hdr.frames > 1:
        for sz in valid_sizes:
            if len(payload) == hdr.frames * sz:
                return [
                    _decode_single_surface(hdr, payload[i * sz : (i + 1) * sz], w, h, bcdec_bin)
                    for i in range(hdr.frames)
                ]

    raise ValueError(
        f"Unsupported SpA1 payload size {len(payload)} bytes for {w}x{h} (frames={hdr.frames}, "
        f"format_or_flags={hdr.format_or_flags})"
    )


def decode_d2r_sprite(data: bytes, bcdec_bin: Path | None = None) -> Image.Image:
    """Decode a D2R `.sprite` (`SpA1`) byte buffer (full sheet or frame 0) to RGBA `PIL.Image`."""
    hdr = parse_spa1_header(data)
    payload = data[SPA1_HEADER_SIZE:]
    w, h = hdr.width, hdr.height
    bw, bh = (w + 3) // 4, (h + 3) // 4
    valid_sizes = (w * h * 4, bw * bh * 8, bw * bh * 16)

    if len(payload) in valid_sizes:
        return _decode_single_surface(hdr, payload, w, h, bcdec_bin)
    if hdr.frames > 1:
        for sz in valid_sizes:
            if len(payload) == hdr.frames * sz:
                return _decode_single_surface(hdr, payload[:sz], w, h, bcdec_bin)

    raise ValueError(
        f"Unsupported SpA1 payload size {len(payload)} bytes for {w}x{h} (frames={hdr.frames}, "
        f"format_or_flags={hdr.format_or_flags}): expected RGBA={valid_sizes[0]}, "
        f"BC1={valid_sizes[1]}, or BC3/BC7={valid_sizes[2]}"
    )


def encode_d2r_sprite_rgba(img: Image.Image) -> bytes:
    """Encode a PIL Image as a 40-byte `SpA1` header + raw RGBA8 payload."""
    rgba_img = img.convert("RGBA")
    w, h = rgba_img.size
    header = SPA1_HEADER_STRUCT.pack(
        SPA1_MAGIC,
        31,  # version
        min(w, 0xFFFF),  # tile_w
        w,
        h,
        0,  # unk1
        1,  # frames
        0,  # unk2
        0,  # unk3
        len(rgba_img.tobytes("raw", "RGBA")),  # format_or_flags (payload bytes for raw RGBA8)
        0,  # unk4
    )
    return header + rgba_img.tobytes("raw", "RGBA")


def encode_d2r_sprite_strip_rgba(frames: list[Image.Image], pad_x: int = 1) -> bytes:
    """Encode equal-sized PIL Images as a horizontal `SpA1` RGBA8 strip with symmetric `pad_x` gutters."""
    if not frames:
        raise ValueError("encode_d2r_sprite_strip_rgba requires at least 1 frame")
    rgba_frames = [f.convert("RGBA") for f in frames]
    tile_w, h = rgba_frames[0].size
    for idx, f in enumerate(rgba_frames):
        if f.size != (tile_w, h):
            raise ValueError(f"Frame {idx} size {f.size} does not match frame 0 size {(tile_w, h)}")
    stride = tile_w + 2 * pad_x
    total_w = stride * len(rgba_frames)
    sheet = Image.new("RGBA", (total_w, h), (0, 0, 0, 0))
    for idx, f in enumerate(rgba_frames):
        sheet.paste(f, (idx * stride + pad_x, 0))
    raw = sheet.tobytes("raw", "RGBA")
    header = SPA1_HEADER_STRUCT.pack(
        SPA1_MAGIC,
        31,
        min(tile_w, 0xFFFF),
        total_w,
        h,
        0,
        len(rgba_frames),
        0,
        0,
        len(raw),
        0,
    )
    return header + raw
