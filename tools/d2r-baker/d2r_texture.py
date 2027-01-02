#!/usr/bin/env python3
"""
Diablo II: Resurrected 3D `.texture` (BlizTexture / DDS / D2TX) decoder & WebP writer
(`tools/d2r-baker/d2r_texture.py`).

Supported containers:
  1. Standard DirectDraw Surface (`b'DDS '`):
     - 128-byte DDS_HEADER (`dwSize == 124`, `pfSize == 32`).
     - Legacy FourCC pixel formats: `DXT1` (BC1), `DXT5` (BC3), `ATI1`/`BC4U`/`BC4S` (BC4),
       `ATI2`/`BC5U`/`BC5S` (BC5), and uncompressed 32-bit `RGBA8` / `BGRA8` via bitmasks.
     - Extended `DX10` FourCC with 20-byte `DDS_HEADER_DXT10` (`dxgiFormat` at offset 128):
       - `28, 29` -> `RGBA8`
       - `87, 91` -> `BGRA8`
       - `70, 71, 72` -> `BC1`
       - `76, 77, 78` -> `BC3`
       - `79, 80, 81` -> `BC4`
       - `82, 83, 84` -> `BC5`
       - `97, 98, 99` -> `BC7`

  2. Compact D2R test container (`b'D2TX'`):
     - 20-byte little-endian header `<4sIIII`: `(magic, width, height, fmt_code, mip_count)`.
     - Mip 0 payload starts immediately at byte offset 20.

  3. D2R BlizTexture container (`b'D2RT'`):
     - Supports 28-byte header `<4sIIIIII`:
       `(magic, version, width, height, fmt_code, mip_count, mip0_offset)`
       (when `mip0_offset == 0`, payload starts at byte 28; if `data[mip0_offset:mip0_offset+4] == b'DDS '`,
       delegates to the DDS parser).
     - Also supports 24-byte header `<4sIIIII` followed by `mip_count` `(offset: uint32, size: uint32)`
       mip table entries when `mip0_offset` points past the table.

Pixel decoders:
  - `RGBA8`, `BGRA8`: direct NumPy reshape / channel swizzle.
  - `BC1`, `BC3`: reuses `d2r_sprite.py` NumPy decoders or `bcdec_cli`.
  - `BC4` (ATI1), `BC5` (ATI2 RG normal maps): pure-NumPy vectorized block decoders.
  - `BC7`: native `bcdec_cli` (`D2R_BCDEC_BIN` or `.tmp/d2r-native/bin/bcdec_cli`).
"""
from __future__ import annotations

import io
import struct
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_sprite import (  # noqa: E402
    _decode_bc1_numpy,
    _decode_bc3_numpy,
    _decode_dxt5_alpha_blocks,
    _decode_via_bcdec,
    _expand_blocks,
    _resolve_bcdec_bin,
)

DDS_MAGIC = b"DDS "
D2TX_MAGIC = b"D2TX"
D2RT_MAGIC = b"D2RT"
D2R_BLIZ_TEX_MAGIC = b"<DE("  # 0x2845443C little-endian (real D2R .texture container)

D2TX_HEADER_STRUCT = struct.Struct("<4sIIII")
D2RT_HEADER_STRUCT = struct.Struct("<4sIIIIII")
D2RT_COMPACT_STRUCT = struct.Struct("<4sIIIII")
D2R_BLIZ_TEX_HEADER_STRUCT = struct.Struct("<4sIIIIIIII")
DDS_PIXELFORMAT_STRUCT = struct.Struct("<II4sIIIII")

_D2R_BLIZ_FMT_MAP: dict[int, str] = {
    31: "RGBA8",
    57: "BC1",  # DXT1 UNORM
    58: "BC1",  # DXT1 SRGB
    59: "BC2",  # DXT3 UNORM
    60: "BC2",  # DXT3 SRGB
    61: "BC3",  # DXT5 UNORM (also DXT5nm normal maps & ORM)
    62: "BC3",  # DXT5 SRGB (albedo / emissive)
    63: "BC4",  # BC4 UNORM
    64: "BC4",  # BC4 SNORM
    65: "BC5",  # BC5 UNORM
    66: "BC5",  # BC5 SNORM
    67: "BC7",  # BC7 UNORM
    68: "BC7",  # BC7 SRGB
}

_MAX_DIM = 16384

_DXGI_FORMAT_MAP: dict[int, str] = {
    0: "RGBA8",  # compact default
    28: "RGBA8",  # DXGI_FORMAT_R8G8B8A8_UNORM
    29: "RGBA8",  # DXGI_FORMAT_R8G8B8A8_UNORM_SRGB
    87: "BGRA8",  # DXGI_FORMAT_B8G8R8A8_UNORM
    91: "BGRA8",  # DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
    70: "BC1",    # DXGI_FORMAT_BC1_TYPELESS
    71: "BC1",    # DXGI_FORMAT_BC1_UNORM
    72: "BC1",    # DXGI_FORMAT_BC1_UNORM_SRGB
    76: "BC3",    # DXGI_FORMAT_BC3_TYPELESS
    77: "BC3",    # DXGI_FORMAT_BC3_UNORM
    78: "BC3",    # DXGI_FORMAT_BC3_UNORM_SRGB
    79: "BC4",    # DXGI_FORMAT_BC4_TYPELESS
    80: "BC4",    # DXGI_FORMAT_BC4_UNORM
    81: "BC4",    # DXGI_FORMAT_BC4_SNORM
    82: "BC5",    # DXGI_FORMAT_BC5_TYPELESS
    83: "BC5",    # DXGI_FORMAT_BC5_UNORM
    84: "BC5",    # DXGI_FORMAT_BC5_SNORM
    97: "BC7",    # DXGI_FORMAT_BC7_TYPELESS
    98: "BC7",    # DXGI_FORMAT_BC7_UNORM
    99: "BC7",    # DXGI_FORMAT_BC7_UNORM_SRGB
}

_FOURCC_FORMAT_MAP: dict[bytes, str] = {
    b"DXT1": "BC1",
    b"DXT5": "BC3",
    b"ATI1": "BC4",
    b"BC4U": "BC4",
    b"BC4S": "BC4",
    b"ATI2": "BC5",
    b"BC5U": "BC5",
    b"BC5S": "BC5",
}


@dataclass(frozen=True)
class DecodedD2rTexture:
    width: int
    height: int
    format: str
    image: Image.Image


def _validate_dims(width: int, height: int, container: str) -> None:
    if width <= 0 or height <= 0 or width > _MAX_DIM or height > _MAX_DIM:
        raise ValueError(f"Invalid {container} texture dimensions: {width}x{height}")


def _expected_mip0_bytes(fmt: str, width: int, height: int) -> int:
    if fmt in ("RGBA8", "BGRA8"):
        return width * height * 4
    bw, bh = (width + 3) // 4, (height + 3) // 4
    if fmt in ("BC1", "BC4"):
        return bw * bh * 8
    if fmt in ("BC2", "BC3", "BC5", "BC7"):
        return bw * bh * 16
    raise ValueError(f"Unsupported texture format: {fmt}")


def _resolve_fmt_code(fmt_code: int) -> str:
    if fmt_code in _DXGI_FORMAT_MAP:
        return _DXGI_FORMAT_MAP[fmt_code]
    fourcc = struct.pack("<I", fmt_code)
    if fourcc in _FOURCC_FORMAT_MAP:
        return _FOURCC_FORMAT_MAP[fourcc]
    raise ValueError(f"Unsupported texture format code: {fmt_code} ({fourcc!r})")


def _parse_dds_header(data: bytes) -> tuple[int, int, str, int]:
    if len(data) < 128:
        raise ValueError(f"Truncated DDS header: {len(data)} bytes < 128")
    dw_size = struct.unpack_from("<I", data, 4)[0]
    if dw_size != 124:
        raise ValueError(f"Invalid DDS dwSize {dw_size}; expected 124")
    height, width = struct.unpack_from("<II", data, 12)
    _validate_dims(width, height, "DDS")

    pf_size, pf_flags, pf_fourcc, pf_bitcount, r_mask, g_mask, b_mask, _a_mask = (
        DDS_PIXELFORMAT_STRUCT.unpack_from(data, 76)
    )
    if pf_size != 32:
        raise ValueError(f"Invalid DDS_PIXELFORMAT size {pf_size}; expected 32")

    is_fourcc = bool(pf_flags & 0x4) or pf_fourcc in _FOURCC_FORMAT_MAP or pf_fourcc == b"DX10"
    if is_fourcc:
        if pf_fourcc == b"DX10":
            if len(data) < 148:
                raise ValueError(f"Truncated DDS DX10 header: {len(data)} bytes < 148")
            dxgi_format = struct.unpack_from("<I", data, 128)[0]
            if dxgi_format not in _DXGI_FORMAT_MAP or dxgi_format == 0:
                raise ValueError(f"Unsupported DXGI format in DDS DX10 header: {dxgi_format}")
            return width, height, _DXGI_FORMAT_MAP[dxgi_format], 148
        if pf_fourcc in _FOURCC_FORMAT_MAP:
            return width, height, _FOURCC_FORMAT_MAP[pf_fourcc], 128
        raise ValueError(f"Unsupported DDS FourCC: {pf_fourcc!r}")

    if (pf_flags & 0x40) and pf_bitcount == 32:
        if r_mask == 0x000000FF and g_mask == 0x0000FF00 and b_mask == 0x00FF0000:
            return width, height, "RGBA8", 128
        if r_mask == 0x00FF0000 and g_mask == 0x0000FF00 and b_mask == 0x000000FF:
            return width, height, "BGRA8", 128
        if r_mask == 0 and g_mask == 0 and b_mask == 0:
            return width, height, "BGRA8", 128

    raise ValueError(
        f"Unsupported DDS pixel format (flags=0x{pf_flags:x}, bitcount={pf_bitcount}, fourcc={pf_fourcc!r})"
    )


def _parse_d2tx_header(data: bytes) -> tuple[int, int, str, int]:
    if len(data) < D2TX_HEADER_STRUCT.size:
        raise ValueError(f"Truncated D2TX header: {len(data)} bytes < {D2TX_HEADER_STRUCT.size}")
    _magic, width, height, fmt_code, mip_count = D2TX_HEADER_STRUCT.unpack_from(data, 0)
    _validate_dims(width, height, "D2TX")
    if mip_count == 0:
        raise ValueError("Invalid D2TX mip_count: 0")
    fmt = _resolve_fmt_code(fmt_code)
    return width, height, fmt, D2TX_HEADER_STRUCT.size


def _parse_d2rt_header(data: bytes) -> tuple[int, int, str, int]:
    if len(data) < D2RT_HEADER_STRUCT.size:
        raise ValueError(f"Truncated D2RT header: {len(data)} bytes < {D2RT_HEADER_STRUCT.size}")
    _magic, _version, width, height, fmt_code, mip_count, mip0_offset = (
        D2RT_HEADER_STRUCT.unpack_from(data, 0)
    )
    _validate_dims(width, height, "D2RT")
    if mip_count == 0 or mip_count > 32:
        raise ValueError(f"Invalid D2RT mip_count: {mip_count}")

    # Embedded DDS check at explicit mip0_offset or immediately after 28-byte header
    if mip0_offset >= D2RT_HEADER_STRUCT.size and mip0_offset + 4 <= len(data):
        if data[mip0_offset : mip0_offset + 4] == DDS_MAGIC:
            dds_w, dds_h, dds_fmt, dds_off = _parse_dds_header(data[mip0_offset:])
            return dds_w, dds_h, dds_fmt, mip0_offset + dds_off
    if data[D2RT_HEADER_STRUCT.size : D2RT_HEADER_STRUCT.size + 4] == DDS_MAGIC:
        dds_w, dds_h, dds_fmt, dds_off = _parse_dds_header(data[D2RT_HEADER_STRUCT.size :])
        return dds_w, dds_h, dds_fmt, D2RT_HEADER_STRUCT.size + dds_off

    fmt = _resolve_fmt_code(fmt_code)
    expected = _expected_mip0_bytes(fmt, width, height)

    # Layout 1: 28-byte header with explicit mip0_offset (or 0 => immediately at byte 28)
    if mip0_offset == 0:
        return width, height, fmt, D2RT_HEADER_STRUCT.size
    if D2RT_HEADER_STRUCT.size <= mip0_offset < len(data) and (len(data) - mip0_offset) >= expected:
        return width, height, fmt, mip0_offset

    # Layout 2: 24-byte compact header + mip_count * (offset: uint32, size: uint32) table
    table_end = D2RT_COMPACT_STRUCT.size + mip_count * 8
    if len(data) >= table_end:
        entry_off, entry_size = struct.unpack_from("<II", data, D2RT_COMPACT_STRUCT.size)
        if entry_off >= table_end and entry_size >= expected and entry_off + entry_size <= len(data):
            return width, height, fmt, entry_off

    raise ValueError(
        f"Invalid D2RT mip0_offset={mip0_offset} for {width}x{height} {fmt} (total={len(data)} bytes)"
    )


def _decode_bc4_numpy(payload: bytes, width: int, height: int) -> np.ndarray:
    """Decode BC4 (ATI1, 1-channel) 8-byte blocks to `(height, width, 4)` RGBA uint8."""
    blocks = ((width + 3) // 4) * ((height + 3) // 4)
    raw = np.frombuffer(payload, dtype=np.uint8, count=blocks * 8).reshape(blocks, 8)
    r_blocks = _decode_dxt5_alpha_blocks(raw)  # (blocks, 16) uint16
    r_plane = _expand_blocks(r_blocks[:, :, None], width, height)[:, :, 0].astype(np.uint8)
    out = np.zeros((height, width, 4), dtype=np.uint8)
    out[:, :, 0] = r_plane
    out[:, :, 1] = r_plane
    out[:, :, 2] = r_plane
    out[:, :, 3] = 255
    return out


def _decode_bc5_numpy(payload: bytes, width: int, height: int) -> np.ndarray:
    """Decode BC5 (ATI2, 2-channel RG) 16-byte blocks to `(height, width, 4)` RGBA uint8."""
    blocks = ((width + 3) // 4) * ((height + 3) // 4)
    raw = np.frombuffer(payload, dtype=np.uint8, count=blocks * 16).reshape(blocks, 16)
    rg_blocks = np.empty((blocks, 16, 2), dtype=np.uint16)
    rg_blocks[:, :, 0] = _decode_dxt5_alpha_blocks(raw[:, :8])
    rg_blocks[:, :, 1] = _decode_dxt5_alpha_blocks(raw[:, 8:])
    rg = _expand_blocks(rg_blocks, width, height).astype(np.uint8)
    out = np.zeros((height, width, 4), dtype=np.uint8)
    out[:, :, 0] = rg[:, :, 0]
    out[:, :, 1] = rg[:, :, 1]
    out[:, :, 2] = 0
    out[:, :, 3] = 255
    return out


def _parse_d2r_bliz_tex_header(
    data: bytes, max_dim: int | None = None
) -> tuple[int, int, str, int, int]:
    """
    Parse real Diablo II: Resurrected `.texture` container (`0x2845443C` / `b'<DE('`).

    Layout (36-byte header + `mip_count * 8`-byte relative mip table):
      0..4   : magic (`b'<DE('`)
      4..8   : fmt_word (`fmt_word & 0xFF` = D2R pixel format enum: 57/58=BC1, 61/62=BC3, ...)
      8..12  : width (uint32)
      12..16 : height (uint32)
      16..20 : depth / array_size (uint32)
      20..28 : reserved (2 x uint32)
      28..32 : mip_count (uint32)
      32..36 : unknown (uint32, typically 4)
      36 + m*8 : (mip_size: uint32, rel_offset: uint32), where payload starts at `40 + m*8 + rel_offset`.
    """
    if len(data) < D2R_BLIZ_TEX_HEADER_STRUCT.size + 8:
        raise ValueError(f"Truncated D2R .texture header: {len(data)} bytes")
    _magic, fmt_word, width, height, _depth, _u5, _u6, mip_count, _u8 = (
        D2R_BLIZ_TEX_HEADER_STRUCT.unpack_from(data, 0)
    )
    _validate_dims(width, height, "D2R .texture")
    if mip_count == 0 or mip_count > 32:
        raise ValueError(f"Invalid D2R .texture mip_count: {mip_count}")

    fmt_code = fmt_word & 0xFF
    fmt = _D2R_BLIZ_FMT_MAP.get(fmt_code)
    if fmt is None:
        raise ValueError(f"Unsupported D2R .texture format byte: {fmt_code} (0x{fmt_code:02x})")

    table_end = 36 + mip_count * 8
    if len(data) < table_end:
        raise ValueError(f"Truncated D2R .texture mip table: {len(data)} < {table_end}")

    chosen_mip = 0
    mw, mh = width, height
    if max_dim is not None and max_dim > 0:
        while chosen_mip + 1 < mip_count and max(mw, mh) > max_dim and min(mw, mh) > 4:
            chosen_mip += 1
            mw = max(1, mw >> 1)
            mh = max(1, mh >> 1)

    mip_size, rel_offset = struct.unpack_from("<II", data, 36 + chosen_mip * 8)
    abs_offset = 40 + chosen_mip * 8 + rel_offset
    if abs_offset < table_end or abs_offset + mip_size > len(data):
        raise ValueError(
            f"Invalid D2R .texture mip[{chosen_mip}] range [{abs_offset}..{abs_offset + mip_size}] "
            f"(total={len(data)})"
        )
    return mw, mh, fmt, abs_offset, mip_size


def reconstruct_normal_z(rg_img: Image.Image, *, flip_y: bool = False) -> Image.Image:
    """
    Reconstruct unit-length tangent-space RGB normal map from 2-channel normal data.

    Automatically detects DXT5nm swizzled BC3 normal maps (where `R ≈ 255, B ≈ 0` and
    `X` is stored in `Alpha`, `Y` in `Green`) vs standard `RG` (`BC5`) normal maps.
    """
    rgba = np.asarray(rg_img.convert("RGBA"), dtype=np.uint8)
    r_mean = float(rgba[:, :, 0].mean())
    b_mean = float(rgba[:, :, 2].mean())
    a_var = float(rgba[:, :, 3].std())
    # Real D2R BC3 normal maps pack X in Alpha, Y in Green, with R=255 and B=0.
    is_dxt5nm = (r_mean > 245.0 and b_mean < 10.0) and (a_var > 0.5 or float(rgba[:, :, 3].mean()) < 245.0)
    x_u8 = rgba[:, :, 3] if is_dxt5nm else rgba[:, :, 0]
    y_u8 = (255 - rgba[:, :, 1]).astype(np.uint8) if flip_y else rgba[:, :, 1]
    nx = (x_u8.astype(np.float32) / 255.0) * 2.0 - 1.0
    ny = (y_u8.astype(np.float32) / 255.0) * 2.0 - 1.0
    nz = np.sqrt(np.maximum(0.0, 1.0 - nx * nx - ny * ny))
    z_u8 = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0.0, 255.0).astype(np.uint8)
    out = np.stack([x_u8, y_u8, z_u8], axis=-1)
    return Image.fromarray(out, mode="RGB")


def decode_d2r_texture(
    data: bytes,
    bcdec_bin: Path | None = None,
    is_normal: bool = False,
    max_dim: int | None = None,
    flip_normal_y: bool = False,
) -> DecodedD2rTexture:
    """Decode D2R `.texture` (`<DE(`, `D2RT`, `D2TX`, or `DDS `) bytes into a `DecodedD2rTexture`."""
    if len(data) < 20:
        raise ValueError(f"Truncated texture buffer: {len(data)} bytes")

    magic = data[:4]
    mip_size_override: int | None = None
    if magic == D2R_BLIZ_TEX_MAGIC:
        width, height, fmt, payload_offset, mip_size_override = _parse_d2r_bliz_tex_header(
            data, max_dim=max_dim
        )
    elif magic == DDS_MAGIC:
        width, height, fmt, payload_offset = _parse_dds_header(data)
    elif magic == D2TX_MAGIC:
        width, height, fmt, payload_offset = _parse_d2tx_header(data)
    elif magic == D2RT_MAGIC:
        width, height, fmt, payload_offset = _parse_d2rt_header(data)
    else:
        raise ValueError(
            f"Unknown texture magic {magic!r}; expected {D2R_BLIZ_TEX_MAGIC!r}, "
            f"{D2RT_MAGIC!r}, {D2TX_MAGIC!r}, or {DDS_MAGIC!r}"
        )

    expected = _expected_mip0_bytes(fmt, width, height)
    payload = (
        data[payload_offset : payload_offset + mip_size_override]
        if mip_size_override is not None
        else data[payload_offset:]
    )
    if len(payload) < expected:
        raise ValueError(
            f"Truncated {fmt} payload: got {len(payload)} bytes, need {expected} for {width}x{height}"
        )
    mip0 = payload[:expected]

    resolved_bcdec = _resolve_bcdec_bin(bcdec_bin)

    if fmt == "RGBA8":
        arr = np.frombuffer(mip0, dtype=np.uint8, count=expected).reshape(height, width, 4).copy()
    elif fmt == "BGRA8":
        arr = np.frombuffer(mip0, dtype=np.uint8, count=expected).reshape(height, width, 4)[:, :, [2, 1, 0, 3]].copy()
    elif fmt == "BC1":
        if resolved_bcdec is not None:
            arr = _decode_via_bcdec(resolved_bcdec, "bc1", mip0, width, height)
        else:
            arr = _decode_bc1_numpy(mip0, width, height)
    elif fmt == "BC2":
        if resolved_bcdec is None:
            raise RuntimeError("BC2 .texture requires native bcdec_cli helper.")
        arr = _decode_via_bcdec(resolved_bcdec, "bc2", mip0, width, height)
    elif fmt == "BC3":
        if resolved_bcdec is not None:
            arr = _decode_via_bcdec(resolved_bcdec, "bc3", mip0, width, height)
        else:
            arr = _decode_bc3_numpy(mip0, width, height)
    elif fmt == "BC4":
        arr = _decode_bc4_numpy(mip0, width, height)
    elif fmt == "BC5":
        arr = _decode_bc5_numpy(mip0, width, height)
    elif fmt == "BC7":
        if resolved_bcdec is None:
            raise RuntimeError(
                "BC7 .texture requires native bcdec_cli helper. "
                "Run `bash tools/d2r-baker/bootstrap_native.sh` first."
            )
        arr = _decode_via_bcdec(resolved_bcdec, "bc7", mip0, width, height)
    else:
        raise ValueError(f"Unsupported decoded texture format: {fmt}")

    img = Image.fromarray(arr, mode="RGBA")
    if is_normal:
        img = reconstruct_normal_z(img, flip_y=flip_normal_y)

    if max_dim is not None and max_dim > 0 and max(img.width, img.height) > max_dim:
        scale = max_dim / float(max(img.width, img.height))
        nw = max(1, int(round(img.width * scale)))
        nh = max(1, int(round(img.height * scale)))
        img = img.resize((nw, nh), Image.Resampling.LANCZOS)

    return DecodedD2rTexture(width=img.width, height=img.height, format=fmt, image=img)


def encode_d2r_texture_rgba(img: Image.Image) -> bytes:
    """Encode a PIL Image into a deterministic `D2TX` container with `RGBA8` (DXGI 28) payload."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    header = D2TX_HEADER_STRUCT.pack(D2TX_MAGIC, w, h, 28, 1)
    return header + rgba.tobytes("raw", "RGBA")


def encode_bc5_block_test(x_u8: int, y_u8: int) -> bytes:
    """Encode a single constant 4x4 BC5 (ATI2) 16-byte block for deterministic unit tests."""
    if not (0 <= x_u8 <= 255 and 0 <= y_u8 <= 255):
        raise ValueError(f"BC5 test channel values must be in 0..255, got ({x_u8}, {y_u8})")
    return struct.pack("<BB6sBB6s", x_u8, x_u8, b"\x00" * 6, y_u8, y_u8, b"\x00" * 6)


def save_pbr_webp(
    img: Image.Image, out_path: Path | None = None, quality: int = 90, lossless: bool = False
) -> bytes:
    """Encode `img` to WebP bytes and optionally write them to `out_path`."""
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=quality, lossless=lossless, method=4)
    webp_bytes = buf.getvalue()
    if out_path is not None:
        dest = Path(out_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(webp_bytes)
    return webp_bytes
