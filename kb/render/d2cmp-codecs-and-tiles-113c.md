# D2CMP Codecs, Palette Shifts & DT1 Tiles (v1.13c)

Ground truth: `D2CMP.dll` (ImageBase `0x6FE10000`) and shipped v1.13c MPQ archives
(`d2data.mpq`, `d2char.mpq`, `d2exp.mpq`, `Patch_D2.mpq`).

## 1. DC6 RLE Draw (`#10015`, `0x6FE21890`) & Header Validator (`#10006`, `0x6FE21AC0`)

- **Header validation** (`0x6FE21ACD..0x6FE21AF2`, `0x6FE2189C..0x6FE218AC`):
  - Requires `version === 6` (when caller expected version is `-1`).
  - Requires `(flags & 1) !== 0` (serialized on-disk format).
  - `#10015` rejects `(flags & 4) !== 0` (uncompressed 24-bit RGB).
  - `#10015` dispatches on `[encoding * 4 + 0x6FE2D5C0]` (slot 0 = `0x6FE20270`, slot 2 = `0x6FE20710`).
- **Frame pointers** (`0x6FE21B5F..0x6FE21B7D`):
  - Each 32-bit frame offset is relocated independently (`ptr[i] += base`). Monotonic or distinct
    offsets are not assumed; each frame's RLE stream is bounded by its own `nLength` (`+0x1C`).
- **`nFlip` & row order** (`0x6FE202F5..0x6FE202FC`):
  - `test BYTE PTR [pBlock+0x00], 0x1`: when set, pitch stays positive (top-down rows starting at
    `y + offsetY`); when clear, pitch is negated (bottom-up rows starting at `y + offsetY`,
    top edge at `offsetY - height + 1`).
- **Literal RLE runs** (`0x6FE203E0..0x6FE204D8`):
  - All literal-run loops (`control < 0x80`) emit every byte verbatim without skipping palette index `0`.
    Only transparent-skip control bytes (`control > 0x80`) leave pixels unwritten.
- **MPQ scan** (1,640 DC6 files, 26,465 frames): all 1,640 have `version = 6`, `flags = 0x1`,
  `encoding = 0`; 0 non-monotonic or shared pointers; 0 truncated `nLength`; 0 literal zero bytes;
  140 frames have `nFlip = 1` (`inv1x1.DC6`: 50, `inv1x2.DC6`: 7, `inv2x2.DC6`: 25, `inv2x3.DC6`: 58).
- **Port**: `src/common/formats/dc6.ts` (`decodeDc6`, `Dc6Frame.flipped`), with `flipped` anchor
  handling in `src/common/units/monster-art.ts` (`dc6ToDccFile`), `pack-act-assets.ts`,
  `pack-overlays.ts`, and `pack-frontend-ui.ts`.

## 2. DCC Direction Decompressor (`0x6FE240A0`)

- **Overlapping equal-cell copy** (`0x6FE237D8..0x6FE2385A`): same-size cell reuse when `cur.dst !== prev.dst`
  copies through a 5x5 stack scratch buffer (`[esp+0x1C]`, stride 5) before writing to `cur.dst`.
- **Optional frame data** (`0x6FE24563..0x6FE246FA`): sums unsigned per-frame `nOptBytes`; only when
  the total is non-zero does it byte-align (`(bitPos + 7) & ~7`) and skip `total * 8` bits.
- **`bottomUp` frames** (`0x6FE23290..0x6FE232A2`, `0x6FE24C2A..0x6FE24C3E`, `0x6FE23428..0x6FE2343A`,
  `EncodeRLE` `0x6FE23628..0x6FE23658`): `frameTop` omits subtracting `height` when `bottomUp !== 0`
  (anchors at `offsetY`), and `EncodeRLE` walks `+pitch` vs `-pitch` so decoded scratch rows are
  already in top-down display order (no in-place vertical mirror).
- **Empty frames** (`0x6FE233F0..0x6FE23409`): frames with `width === 0 || height === 0` are skipped
  by the cell iterator without consuming pixel-buffer entries or equal-cell bits.
- **8-bit displacement wrap** (`0x6FE23EA0..0x6FE23EAE`): displacement accumulation uses 8-bit `bl`
  (`add bl, al`) before comparing against `lastPixel` (`cmp BYTE PTR [esp+0xF], bl`) to end the run.
- **Port**: `src/common/formats/dcc.ts` (`decodeDcc`).

## 3. Item Palette-Shift LUT Getter (`#10091`, `0x6FE24EC0`)

- `0x6FE24EC0..0x6FE24EF2` returns `NULL` unless `tableIdx` is in `{1, 2, 5, 6, 7, 8}` and `colorIdx`
  is in `0..20` (`Colors.txt`: `whit`..`bwht`), explicitly rejecting `0`, `3` (`gold.dat`),
  `4` (`brown.dat`), and `>= 9` (`0x6FE34AA8 + (tableIdx * 0x69 + colorIdx) * 256`).
- **MPQ Excel check**: `Armor.txt` (203 rows, `Transform ∈ {0,1,2,5,7,8}`, `InvTrans ∈ {0,2,5,8}`),
  `Weapons.txt` (307 rows, `Transform ∈ {0,1,2,5}`, `InvTrans ∈ {0,2,8}`), `Misc.txt` (152 rows,
  `Transform = InvTrans = {0}`), `Colors.txt` (21 rows).
- **Port**: `VALID_ITEM_PALETTE_TRANSFORMS` / `isValidItemPaletteTransform` in
  `src/common/units/char-appearance.ts`, enforced by `SorceressLayerCompositor.getPaletteRemap`,
  `src/baker/packers/pack-char-so-layers.ts` (`PALETTE_SHIFT_FILES`), and
  `src/client/frontend/avatar-compositor.ts` (matching `src/common/items/item-palette-dyer.ts` and
  `pack-ui.ts`).

## 4. DT1 v7 Deserialization (`#10093`, `0x6FE25D10`)

- Validates `version === 7` (`0x6FE25D15`) and `(dwFlags & 3) !== 0` (`0x6FE25D39`).
- Each `0x14`-byte block header stores unsigned 16-bit `format` at `+0x08` and unsigned 16-bit `length`
  at `+0x0A` (`0x6FE25DC9: movzx eax, WORD PTR [eax+0xA]`); bytes `+0x0C..+0x0F` are reserved padding.
- `fileOffset` (`+0x10`) is relocated unconditionally relative to the tile's block-section start
  (`0x6FE25DC3: add DWORD PTR [eax+edi+0x10], ebp`) — there is no fallback to an absolute file offset.
- **MPQ scan**: 259 v7.6 DT1 files (362,162 blocks; 6 unused legacy v4.1 files): 0 non-zero bytes at
  `+0x0C..+0x0D`, `format ∈ {1, 4097, 8197}`, 0 relative-offset out-of-bounds blocks, 0 `blockHeaderPointer`
  mismatches against running block-section `ebp`.
- **Port**: `src/common/formats/dt1.ts` (`decodeDt1`, `resolveBlockDataOffset`, `decodeBlock`).
