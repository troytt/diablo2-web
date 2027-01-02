# Phase V1 Reverse-Engineering Report: D2R PopcornFX v2.9.5.1 VFX Pipeline

**Tools**
- Parser & disassembler: `tools/d2r-baker/pkfx_parser.py`
- Compiler & baker: `tools/d2r-baker/pkfx_compiler.py`, `tools/d2r-baker/bake_d2r_vfx.py`
- Scope: originally reverse-engineered on **241** extracted `.particles` + **9** CASC files (**250/250**), then verified across the **full 7-class + Act 1–5 1.13c × D2R gameplay corpus (708/708 unique `.particles` across 13 packs, 0 parse errors, 0 compile errors, 0 unknown opcodes/subops/intrinsics)**.

**Verification summary**
- Extracted corpus: **241/241 files**, **435,166 objects**, **22 classes**, **129 active `(class_name, field_id)` pairs**, **21,769 `CCompilerBlobCache` blobs**, **1,246 unique VM bytecodes**, **1,384 `0x6e` swizzles** — **0 errors**, exact 0-byte remainder in every object, exact `insn_count` match on every blob, exact 0 non-zero pad bytes.
- Full 7-class + Act 1–5 corpus: **708/708 unique `.particles`** (compiled into 13 packs: `common`, `ama`..`sor`, `act1`..`act5`), **24 classes**, **149 active `(class_name, field_id)` pairs**, **14 `.pkma` materials**, **0 parse errors**, **0 unknown subops**, **0 unknown intrinsics**, **0 missing CASC textures/models**.

---

## 1. Container Format & Complete 22-Class Schema

### Container layout (`magic = 0xCA000B11`, `ver = 0x01050902`)
- Header at `0x00` (`<7I`, 28 bytes): `(magic, ver, a=8000, total_objs, num_classes, str_off, reserved=0)` (`a` is `8000` and `reserved` is `0` on all 241/241 files).
- At `0x1C`: `num_classes` pairs of `<2I` `(class_name_str_idx, instance_count)`.
- Immediately after: `total_objs` records of `(uint32 byte_len, uint8 payload[byte_len])`, ending at exact `str_off`.
- At `str_off`: `uint32 str_count`, followed by `str_count` ULEB128-length-prefixed UTF-8 strings, ending at exact EOF.
- Object payload: `uint8 tag` (always `0x20`), `uint32 class_idx` (index into class table), `uint16 num_fields`, then `num_fields` pairs of `(uint16 field_id, value)`.
- Object references (`ref`) are **1-indexed** (`0` = null, `ref - 1` = index into `objs`). String references (`str`) use `0xFFFFFFFF` for null.

### Data type enum (`EDataType`)
Used in `CLayerCompileCacheField.0x01`, `CLayerCompileCacheAttrib.0x02`, `CParticleAttributeDeclaration.0x01`, `CLayerCompileCacheEventPayload.0x01`, `CLayerCompileCacheRendererParticleInput.0x03`, and `CCompilerBlobCache.streams_meta[*][1]`:

| ID | Type | Bytes | Components |
|---:|---|---:|---:|
| 1 | `bool` | 1 | 1 |
| 3 | `bool3` | 3 | 3 (VM operands only, `0x04`) |
| 5 | `u8` | 1 | 1 (built-in `self.flags`) |
| 25 | `int` | 4 | 1 |
| 26 | `int2` | 8 | 2 |
| 27 | `int3` | 12 | 3 (VM operands only, `0x1c`) |
| 28 | `int4` | 16 | 4 |
| 31 | `float` | 4 | 1 |
| 32 | `float2` | 8 | 2 |
| 33 | `float3` | 12 | 3 |
| 34 | `float4` | 16 | 4 |
| 36 | `orientation` (quat `xyzw`) | 16 | 4 |
| `0xFFFFFFFF` | opaque handle (`pCtxI/S`, `RandCtx`, `SceneCtx`, sampler, event) | — | — |

### Wire types
- `bool`: `u8` (`0` or `1` verified across all instances)
- `u32`, `i32`, `f32`, `str` (`u32` str index, `0xFFFFFFFF` -> null), `ref` (`u32` 1-based obj index, `0` -> null)
- `i32x2` (8B), `u32x4` / `i32x4` / `f32x4` / `raw16` (16B)
- `arr_u32`, `arr_f32`, `arr_ref`, `arr_str`: `u32 count` + `count * 4B`
- `arr_raw16`: `u32 count` + `count * 16B`
- `arr_u32_bytes`: `u32 word_count` + `word_count * 4B` raw bytes
- `arr_locstr`: `u32 count` + `count * (u32 lang_fourcc, u32 str_idx)` (e.g. `b'gne\x00'` = `eng`)

### All 22 classes (129 active fields; omitted fields take default `0`/`false`/`None`)

| Class (instances) | `field_id` | Wire | Name / Semantics |
|---|---:|---|---|
| `CParticleEffect` (241) | `0x01` | `arr_ref` | `layer_graphs` -> 4 `CLayerGraphCompileCache` (`PC`, `Switch`, `PS4`, `PS5`) |
| | `0x03` | `ref` | `attributes` -> `CParticleAttributeList` |
| `CParticleAttributeList` (241) | `0x00` | `arr_ref` | `declarations` -> `CParticleAttributeDeclaration` |
| `CParticleAttributeDeclaration` (508) | `0x00` | `str` | `name` |
| | `0x01` | `u32` | `type` (`EDataType`, default `31`=`float`) |
| | `0x02` | `arr_locstr` | `description` |
| | `0x03` | `arr_locstr` | `category` (1 instance) |
| | `0x05` | `bool` | `has_min_flag_or_step` (14 instances) |
| | `0x06` | `bool` | `has_min` |
| | `0x07` | `bool` | `has_max` |
| | `0x0E` | `f32x4` | `default_value_f4` |
| | `0x15` | `i32x4` | `default_value_i4` |
| | `0x2C` | `f32x4` | `max_value_f4` |
| | `0x32` | `i32x4` | `max_value_i4` |
| | `0x33` | `bool` | `export_flag` |
| `CLayerGraphCompileCache` (964) | `0x00` | `str` | `name` (`PC`, `Switch`, `PS4`, `PS5` — 241 each) |
| | `0x02` | `arr_ref` | `entry_slots` -> `EntrySlot` |
| | `0x03` | `arr_ref` | `layer_slots` -> `LayerSlot` |
| | `0x04` | `arr_ref` | `event_slots` -> `EventSlot` |
| | `0x06` | `u32x4` | `axis_system` — always `(1, 3, 4, 0)` (Y-up right-handed/D2R frame) |
| `CLayerGraphCompileCache_EntrySlot` (496) | `0x00` | `str` | `name` (absent on implicit start slot 0) |
| | `0x01` | `i32` | `event_slot_idx` (default `0`) |
| `CLayerGraphCompileCache_EventSlot` (7,089) | `0x00` | `str` | `name` (absent on entry event 0) |
| | `0x01` | `i32` | `emitter_layer_idx` (`-1` = external entry; default `0`) |
| | `0x02` | `arr_u32` | `receiver_layer_indices` |
| `CLayerGraphCompileCache_LayerSlot` (22,336) | `0x00` | `ref` | `layer` -> `CLayerCompileCache` |
| | `0x01` | `arr_u32` | `in_event_indices` |
| | `0x02` | `arr_u32` | `out_event_indices` |
| `CLayerCompileCache` (7,569) | `0x00` | `arr_raw16` | `const_pool_v4` — always `2*K` entries (32B SIMD8 tiled constant per entry; `float3` is tiled `[x,y,z,x,y,z,x,y]`, read first `byte_size` bytes!) |
| | `0x01` | `arr_raw16` | `field_ranges_v4` — `4*S` entries of `(min, minValidMask, max, maxValidMask)` static compiler range analysis |
| | `0x02` | `arr_ref` | `fields` -> `CLayerCompileCacheField` |
| | `0x03` | `arr_ref` | `attribs` -> `CLayerCompileCacheAttrib` |
| | `0x05` | `arr_ref` | `out_events` -> `CLayerCompileCacheEvent` |
| | `0x07` | `arr_ref` | `samplers` -> `CLayerCompileCacheSampler` |
| | `0x08` | `arr_ref` | `renderers` -> `CLayerCompileCacheRenderer` |
| | `0x09` | `arr_ref` | `blobs` -> `CCompilerBlobCache` (**not sorted by stage**; dispatch via `blob.0x01`) |
| | `0x0B` | `ref` | `in_event` -> `CLayerCompileCacheEvent` (spawn input payload layout) |
| | `0x0C` | `u32` | `exec_domain_or_flag` (`3` when present, 3,165) |
| | `0x0D` | `bool` | `has_spawn_or_ev_flag` (4,500) |
| | `0x0E` | `bool` | `has_kill_or_life_flag` (4,010) |
| | `0x0F` | `bool` | `is_child_or_sim_flag` (6,549) |
| | `0x10` | `u32` | `stage_mask` — exact `sum(1 << blob.stage)` (`0x01`: 690, `0x31`: 6,437, `0x33`: 3, `0x39`: 439) |
| | `0x11` | `u32` | `sim_flags_11` (1,934) |
| | `0x12` | `u32` | `sim_flags_12` (2,843) |
| | `0x13` | `u32x4` | `stage_dep_masks` (2,843) |
| | `0x14` | `str` | `name` (6,407; unnamed compiler helper layers omit) |
| | `0x15` | `u32` | `spatial_or_ribbon_flag` (`1` when present, 2,081) |
| | `0x18` | `u32` | always `14` (7,569) |
| | `0x19` | `u32` | `is_visible_or_active` (`1` when present, 6,549) |
| | `0x1B` | `f32` | always `-1.0` |
| | `0x1C` | `f32` | always `-1.0` |
| | `0x1E` | `f32` | `max_dt` — always `0.2` |
| | `0x1F` | `u32` | `max_substeps` — always `10` |
| `CLayerCompileCacheField` (105,344) | `0x00` | `u32` | `field_id` — **always** `0x80000000 | id` (`0`=`self.lifeRatio`, `1`=`self.invLife`, `2`=`self.flags`, `3`=`EffectID`, `4..6`=builtin, `7+`=user field named in uppercase hex `id - 7`: `'0'..'9','A'..`) |
| | `0x01` | `u32` | `type` (`EDataType`) |
| | `0x02` | `u32` | `byte_size` |
| | `0x03` | `u32` | `flags` (`0x01`=live, `0x04`=constant, `0x08/0x10/0x20`=position/bounds) |
| | `0x04` | `i32` | `const_idx` (`-1` if non-const; default `0` -> `const_pool_v4[2*ci : 2*ci+2]`) |
| | `0x05` | `u32` | `range_slot` (default `0` -> `field_ranges_v4[4*s : 4*s+4]`) |
| `CLayerCompileCacheAttrib` (7,440) | `0x00` | `str` | `name` (`'__a_<Name>'`) |
| | `0x01` | `arr_locstr` | `description` (3 instances) |
| | `0x02` | `u32` | `type` (`EDataType`) |
| | `0x04` | `u32` | `flags` |
| | `0x06` | `i32x4` | `min_i4` |
| | `0x07` | `i32x4` | `default_i4` |
| | `0x09` | `f32x4` | `max_f4` |
| | `0x0A` | `f32x4` | `default_f4` |
| `CLayerCompileCacheEvent` (15,751) | `0x00` | `str` | `name` (present on 8,182 `out_events`, absent on 7,569 `in_event`) |
| | `0x01` | `u32` | `event_flags` (`0` or `1`) |
| | `0x02` | `arr_ref` | `payloads` -> `CLayerCompileCacheEventPayload` |
| | `0x03` | `u32` | `payload_stride` (bytes) |
| `CLayerCompileCacheEventPayload` (22,859) | `0x00` | `str` | `name` |
| | `0x01` | `u32` | `type` (`EDataType`) |
| | `0x02` | `u32` | `byte_size` |
| | `0x03` | `u32` | `byte_offset` (default `0`) |
| | `0x04` | `u32` | `interp_mode` (`1..3`) |
| | `0x05` | `u32` | `field_slot` (default `0`) |
| `CLayerCompileCacheSampler` (6,680) | `0x00` | `str` | `name` (`'EventStream'`, `'__sampler_0'`, ...) |
| | `0x01` | `ref` | `data` -> `CParticleNodeSamplerData_*` |
| | `0x03` | `u32` | `sampler_type` (`3`=Curve [5,164], `4`=EventStream [1,020], `5`=Shape [28], `9`=Turbulence [468]) |
| | `0x04` | `u32` | `sampler_flags` (`1` for Curve, `1025` for Shape) |
| `CLayerCompileCacheRenderer` (3,461) | `0x00` | `u32` | `renderer_type` (`0`=Billboard [2,487], `1`=Ribbon [205], `2`=Mesh [352], `5`=Light/Decal [417]) |
| | `0x01` | `arr_ref` | `inputs` -> `CLayerCompileCacheRendererParticleInput` |
| | `0x02` | `arr_ref` | `properties` -> `CLayerCompileCacheRendererProperty` |
| | `0x03` | `u32` | `state_hash` |
| | `0x04` | `str` | `material` (`.pkma` path) |
| `CLayerCompileCacheRendererParticleInput` (52,790) | `0x00` | `u32` | `semantic_id` (default `0`; `<100` builtin, `>=100` named) |
| | `0x01` | `u32` | `field_idx` (index into `CLayerCompileCache.fields`) |
| | `0x02` | `str` | `name` (present iff `semantic_id >= 100`) |
| | `0x03` | `u32` | `type` (`EDataType`, present iff `semantic_id >= 100`) |
| `CLayerCompileCacheRendererProperty` (152,945) | `0x00` | `str` | `name` |
| | `0x01` | `u32` | `type` (`0`=feature toggle, `1`=bool, `3`=enum/i32, `4`=i32x2, `7`=f32, `8`=f32x2, `12`=tex, `13`=atlas, `14`=mesh) |
| | `0x02` | `raw16` | `value_raw16` (for `type 0/1`: absent=`false`, `0xFFFFFFFF×4`=`true`) |
| | `0x03` | `str` | `value_str` (for `type 12/13/14`) |
| `CCompilerBlobCache` (21,769) | `0x00` | `str` | `target` — always `'CPU/CPU_VM'` |
| | `0x01` | `u32` | `stage` (default `0`) |
| | `0x02` | `arr_u32_bytes` | `vm_blob` (see Section 2) |
| | `0x04` | `arr_u32` | `streams_meta` — `5*N` u32s |
| | `0x05` | `arr_str` | `stream_names` — `N` names |
| | `0x06` | `arr_str` | `intrinsics` — call table |
| `CParticleNodeSamplerData_Curve` (5,164) | `0x00` | `arr_locstr` | `description` (20) |
| | `0x03` | `u32` | `flags` (`2`, 12) |
| | `0x07` | `i32x2` | `editor_pos` |
| | `0x0A` | `u32` | `dimension` (default `1`; `3` [76], `4` [165]) |
| | `0x0B` | `u32` | `interp_mode` (default `0`=cubic Hermite [4,977], `1`=linear [187]) |
| | `0x0E` | `u32` | `wrap_mode` (`2`, 10) |
| | `0x11` | `arr_f32` | `times` (`N` floats) |
| | `0x12` | `arr_f32` | `values` (`N * dim` floats) |
| | `0x13` | `arr_f32` | `tangents` (`2 * N * dim` floats, in/out; present iff Hermite) |
| `CParticleNodeSamplerData_EventStream` (1,020) | `0x0B` | `arr_f32` | `event_times` (always 1-element start delay in seconds: `0.0..0.203125`) |
| `CParticleNodeSamplerData_Shape` (28) | `0x07` | `i32x2` | `editor_pos` |
| | `0x0A` | `u32` | `shape_type` (default `0`, `3` [8]) |
| | `0x0B` | `u32` | `sample_mode` (`1` or `3`) |
| | `0x0D` | `f32` | `radius` |
| | `0x0E` | `f32` | `inner_radius` (8) |
| | `0x10` | `f32` | `height` (observed in `fire_hit.particles`: `1.0`, `2.0`) |
| `CParticleNodeSamplerData_Turbulence` (468) | `0x07` | `i32x2` | `editor_pos` |
| | `0x0A` | `f32` | `intensity_0a` (`0.25..2.0`) |
| | `0x0B` | `f32` | `scale_0b` (`0.04..15.0`) |
| | `0x13` | `f32` | `frequency_13` (`0.1..8.0`) |
| | `0x14` | `u32` | `octaves` (`1..12`) |
| | `0x15` | `f32` | `roughness_15` (`0.232..1.0`) |
| | `0x16` | `f32` | `lacunarity_or_gain_16` (`0.328..0.75`) |
| | `0x17` | `u32` | `flags_17` (`2`) |
| | `0x18..0x1A` | `f32` | `axis_scale_x/y/z` |
| | `0x1B` | `f32` | `anim_speed_1b` (`1.244, 1.5`) |
| | `0x1D` | `u32` | `seed` (`11142296`, 4) |
| `CParticleNodePinIn` (3) | `0x00` | `str` | `name` (`'W'`, `'ValueStart'`, `'ValueEnd'` — orphaned, 0 inbound refs) |

### Built-in `RendererParticleInput.semantic_id` (`< 100`)
- `0` (`float3`): `Position` (all renderer types)
- `1`: `Size` (`float`, Billboard/Ribbon) or `Scale` (`float3`, Mesh)
- `2` (`bool`): `Enabled` (all renderer types)
- `4` (`float3`, Billboard): `Axis` (modes 2, 3, 4, 5)
- `5` (`float3`, Billboard): `Axis2` / `NormalAxis` (mode 5)
- `6` (`float`, Billboard): `Rotation` in radians (verified `[-6.283, +6.283]`, modes 0 and 5)
- `8` (`float3`, Ribbon): `Axis` (modes 1, 2)
- `9`, `10` (`int2`, Ribbon): `RibbonID` / `RibbonPrevID` chain link handles
- `14` (`orientation`, Mesh): `Orientation` quaternion

### `General.BillboardingMode` vs pinned inputs
- Billboard (`rt=0`): `0` -> `(0,1,2,6)` (ScreenAligned, 350); `2` -> `(0,1,2,4)` (74); `3` -> `(0,1,2,4)` (1,082); `4` -> `(0,1,2,4)` (711); `5` -> `(0,1,2,4,5,6)` (PlaneAligned, 270). (Modes 2/3/4 correspond to PopcornFX's `AxisAlignedSpheroid` / `AxisAlignedCapsule` / `AxisAligned` / velocity-aligned variants.)
- Ribbon (`rt=1`): `0` -> `(0,1,2,9,10)` (ViewposAligned, 165); `1` -> `(0,1,2,8,9,10)` (SideAxisAligned, 32); `2` -> `(0,1,2,8,9,10)` (NormalAxisAligned, 8).

### Renderer material breakdown (3,461 total)
- `rt=0` Billboard: `Diablo_Uber.pkma` (2,422), `Default_Billboard.pkma` (65)
- `rt=1` Ribbon: `Diablo_Uber_Ribbon.pkma` (205)
- `rt=2` Mesh: `Diablo_Default_Mesh.pkma` (203), `Diablo_Uber_Mesh.pkma` (145), `Diablo_Standard_Mesh.pkma` (4)
- `rt=5` Light/Decal: `Diablo_Light.pkma` (412), `Diablo_Decal.pkma` (5)

---

## 2. `CCompilerBlobCache` & `CPU/CPU_VM` Bytecode

### `vm_blob` (field `0x02`) binary layout — 21,769/21,769 exact
- `0x00`..`0x23` (36 bytes, `<IQQIIII`):
  - `0x00` `u32 insn_count` (exact number of decoded VM instructions)
  - `0x04` `u64 bc_len` (bytecode byte length)
  - `0x0C` `u64 cp_len` (constant pool byte length; always `cp_cnt * 32`)
  - `0x14` `u32 cp_cnt` (number of 32-byte SIMD8 constant vectors)
  - `0x18` `u32 reg_const` (bank `0x20` scene/const-rate register count, 0..5)
  - `0x1C` `u32 reg_inst` (bank `0x40` instance/effect-rate register count)
  - `0x20` `u32 reg_simd` (bank `0x60` per-particle SIMD8 register count)
- `0x24`..`0x24 + bc_len`: bytecode (always begins with `7c 00`, ends with `7d`).
- `0x24 + bc_len`..`0x24 + bc_len + cp_len`: SIMD8 constant pool (`cp_cnt` × 32B, tiled identically to `const_pool_v4`).
- Followed by `0..3` zero pad bytes to 4-byte alignment (`0` non-zero pad bytes across 21,769 blobs).

### Stream descriptors (`0x04` `streams_meta`, `0x05` `stream_names`)
- `5` `u32`s per stream: `(reserved0=0, data_type, rate, scope, access)`.
  - `rate`: `0`=sentinel, `1`=sampler, `2`=constant/scene, `3`=effect-uniform (`__a_*`, `ParticleContextI`), `4`=per-particle SIMD.
  - `scope`: `0`=particle field buffer, `2`=uniform/context/attrib/sampler/event.
  - `access`: bit `0`=read (`1`), bit `1`=write (`2`), bit `2`=const-init (`4`, so `6`=const-write, `7`=const-rw, `13`=special read).
- Every blob's `stream_names` ends with `[..., None, 'EffectID']` (21,769/21,769).

### Blob stage IDs (`CCompilerBlobCache.0x01`)
- `0` (7,569): **Spawn**.
- `5` (6,879): **Evolve (full)** — includes `samplerVectorField` and `rand`.
- `4` (6,879): **Evolve (reduced)** — byte-identical to stage `5` on 6,624/6,879 (96.3%) layers; on the remaining 255 layers it omits `samplerVectorField:sample_float3_float_SceneCtx` (252) or `rand_float_float_RandCtx` (3).
- `3` (439): **byte-identical to stage `5`** on 439/439 layers (present on layers with turbulence/vector fields).
- `1` (3): **byte-identical to stage `5`** on 3/3 layers (`vfx_lightningenchant.particles`).
- For a runtime, executing `stage=0` on spawn and `stage=5` (full) on evolve covers 100% of layers (fall back to `stage=4` for low-quality/no-turbulence).

### Operand encoding (4 bytes: `<HBB` = `(index, bank, type_plus_1)`)
- Sentinel `0xFFFFFFFF` = unused / void return / `ALL1` (used only on `0x70.05` `b`, `0x70.0b` `b`, and `0x7b` void return).
- `bank`:
  - `0x00`: constant pool `cp[index]`
  - `0x80`: constant pool `cp[index]` zero/identity-flagged constant (always `(0,0,0,0)` or `(0,0,0,1)`)
  - `0x20`: scene/const-rate register `u[index]`
  - `0x40`: instance/effect-rate register `e[index]`
  - `0x60`: per-particle SIMD8 register `v[index]`
- `type_plus_1`: `0x00`=ptr, `0x02`=bool, `0x04`=bool3, `0x1A`=int, `0x1B`=int2, `0x1C`=int3, `0x1D`=int4, `0x20`=float, `0x21`=float2, `0x22`=float3, `0x23`=float4, `0x25`=orientation.

### All 20 top-level opcodes (100% exact length/encoding across 1,246 unique bytecodes)

| Op | Size | Encoding | Mnemonic / Semantics | Certainty |
|---:|---:|---|---|---|
| `0x69` | 7 | `op dst4 stream2` | `LOAD_STREAM` (`dst = stream[stream2]`) | **Proven** |
| `0x6A` | 7 | `op src4 stream2` | `STORE_STREAM` (`stream[stream2] = src`) | **Proven** |
| `0x6B` | 3 | `op stream2` | `ZERO_STREAM` (`stream[stream2] = 0`) | **Proven** |
| `0x6C` | 9 | `op dst4 src4` | `CAST` (`int<->float`, `bool->int`) | **Proven** |
| `0x6D` | `6+4n` | `op (n-1) dst4 src4[n]` | `PACK` / concat (`(f1,f1)->f2`, `(f1,f1,f1)->f3`, `(f1×4)->f4`, `(f3,f1)->f4`) | **Proven** |
| `0x6E` | 12 | `op b1 b2 b3 dst4 src4` | `SWIZZLE` (see exact formula below; 1,384/1,384 verified) | **Proven** |
| `0x6F` | 9 | `op dst4 src4` | `SPLAT` (`f1 -> f2/f3/f4`) | **Proven** |
| `0x70` | 14 | `op sub dst4 a4 b4` | `ALU_CMP` (11 subops below) | **Proven** |
| `0x71` | 13 | `op dst4 a4 b4` | `ADD` (`a + b`, `f1/f3/f4/i1`) | **Proven** |
| `0x72` | 13 | `op dst4 a4 b4` | `SUB` (`a - b`, `f1/f3/i1`) | **Proven** |
| `0x73` | 13 | `op dst4 a4 b4` | `MUL` (`a * b`, `f1/f2/f3/f4`) | **Proven** |
| `0x74` | 13 | `op dst4 a4 b4` | `DIV` (`a / b`, `f1/f3`) | **Proven** |
| `0x75` | 17 | `op dst4 a4 b4 c4` | `MAD` (`a * b + c`, `f1/f2/f3/f4`) | **Proven** |
| `0x77` | 10 | `op sub dst4 src4` | `MATH_UNARY` (15 subops below) | 14/15 Proven, 1 minor |
| `0x78` | 14 | `op sub dst4 a4 b4` | `MATH_BINARY` (4 subops below) | **Proven** |
| `0x79` | 18 | `op sub dst4 a4 b4 c4` | `MATH_TERNARY` (1 subop below) | **Proven** |
| `0x7A` | 17 | `op dst4 a4 b4 cond4` | `SELECT` = **`cond ? b : a`** (proven by IEC sRGB & `isTeleporting`) | **Proven** |
| `0x7B` | `11+5k` | `op rflg this2 intr2 k ret4 (aflg1 arg4)[k]` | `CALL` `stream[this2].intr[intr2](args...)` (`this2=0xFFFF` = free fn) | **Proven** |
| `0x7C` | 2 | `op flags1` | `ENTER` (`flags1` always `0`) | **Proven** |
| `0x7D` | 1 | `op` | `RET` | **Proven** |

*(Opcode `0x76` is unused in the corpus.)*

#### Exact `0x6E` 3-byte swizzle formula (1,384/1,384 bit-exact)
Alphabet: `0='x', 1='y', 2='z', 3='w', 4='0' (literal 0.0), 5='1' (literal 1.0)`.
- `c0 = b2 & 7`
- `c1 = (b2 >> 3) & 7`
- `c2 = ((b2 >> 6) & 3) | (((b3 >> 4) & 1) << 2)`
- `c3 = (b3 >> 5) & 7`
- Redundant 12-bit bijective base-6 ID `b6 = b1 | ((b3 & 0x0F) << 8)` satisfies `b6 == {1:0, 2:6, 3:42, 4:258}[dst_dim] + sum(c[k] * 6**k)` on **100%** of instances (verified e.g. `(0x88,0x88,0xa5)` -> `.xyz1`, `(0x78,0x88,0x00)` -> `.xyz`, `(0x0c,0x08,0x00)` -> `.xy`, `(0x6e,0x04,0x32)` -> `.0x0y`, `(0x82,0x20,0x32)` -> `.x00y`).

#### `0x70` subops (11) — standard PopcornFX `EOp` enum order
- `0x04` `MOD` (`a % b` / `fmod`, 14 `i1` + 1 `f1` in `lightningcast_02`)
- `0x05` `NEG` (`-a`, `b=ALL1`) — proof: `-effect.dt` before `exp`
- `0x08` `AND` (`a & b` / `&&`) — proof: `(lifeRatio >= 1) && isRunning`
- `0x09` `OR` (`a | b` / `||`) — proof: `triggered = triggered || fired`
- `0x0B` `NOT` (`!a`, `b=ALL1`) — proof: `!effect.isRunning() -> self.kill`
- `0x0C` `LT` (`a < b`) — proof: `SEL(norm, 0, lenSq < 1e-16)`
- `0x0D` `LE` (`a <= b`) — proof: sRGB `SEL(srgb_hi, c*12.92, c <= 0.0031308)` & `age <= duration`
- `0x0E` `GT` (`a > b`) — proof: enum order + `MissileIndex` wrap (`idx > 61 ? idx - 61 : idx + 2`)
- `0x0F` `GE` (`a >= b`) — proof: `lifeRatio >= 1.0` -> `OnDeath` trigger
- `0x10` `EQ` (`a == b`) — proof: `WeaponState == 0 -> self.kill`
- `0x11` `NE` (`a != b`) — proof: `isRunning != -1 -> self.kill`

#### `0x77` / `0x78` / `0x79` math subops (20 total; `0x77` and `0x78` share one enum)
- `0x77 0x00` `SQRT` — `sqrt(dot(dp, dp))`
- `0x77 0x01` `RSQRT` — `v * rsqrt(dot(v, v))`
- `0x77 0x05` **`SIN` or `COS` (1 single occurrence: `electric_nova_missile` stage 4)** — called on `lifeRatio * 0.01745329 * rand(360, 1080)` to oscillate a point via `LERP(pos+2.5*side, pos-2.5*side, t)`. Because it occurs only once with a `[-1, 1]` oscillation and `D2R.exe` could not be unpacked (see blocker below), `sin` vs `cos` (a `π/2` phase shift) is the **only** unconfirmed opcode; `0x07=sincos` favors `cos` (`04=sin, 05=cos, 06=tan, 07=sincos`) or `sin` (`05=sin, 06=cos, 07=sincos`).
- `0x77 0x07` `SINCOS` -> `float2(sin(x), cos(x))` — proof: `sincos(deg * 0.0087266).0x0y` & `.x00y` build unit rotation quaternions `(0, sin(a/2), 0, cos(a/2))` and `(sin(a/2), 0, 0, cos(a/2))`
- `0x77 0x0D` `EXP` (`e^x`) — proof: drag `1 - exp(-dt)`
- `0x77 0x0E` `EXP2` (`2^x`) — always paired with `0x10` `LOG2` as `pow(x, y)` (e.g. sRGB `1.055 * exp2(0.41667 * log2(c)) - 0.055`)
- `0x77 0x10` `LOG2` — always paired with `0x0E` `EXP2` (0 standalone occurrences)
- `0x77 0x11` `RCP` (`1/x`) — proof: `self.invLife = rcp(rand(0.2, 0.6))`
- `0x77 0x12` `ABS` (`|x|`) — proof: `dot(axisFwd, (1,0,-1))` (`[-2,2]`) -> `abs` (`[0,2]`) -> `* 2.5 + 2.5` -> verified static range `[2.5, 7.5]`
- `0x77 0x15` `FLOOR` — proof: `floor(rand(0, 3.99))` (atlas frame index 0..3)
- `0x77 0x16` `FRACT` — proof: `samplerCurve1:sample(fract(lifeRatio * 2))`
- `0x77 0x18` `SATURATE` (`clamp(x, 0, 1)`) — proof: `15 - saturate(lod * 2.5 - 1) * 10`
- `0x77 0x1F` `FAST_SQRT` — `v * rsqrt(d2)` alongside `fast_sqrt(d2) * 0.014 + 0.15` (2 occurrences)
- `0x77 0x20` `FAST_RSQRT` — `v * fast_rsqrt(dot(v, v))`
- `0x77 0x33` `ISFINITE` — called solely on `scene.intersect(...).w` (`+inf` on miss), followed by `SEL(pos, hitPos, isfinite(w))`
- `0x78 0x1B` `MIN` — `min(lod * 1.25, 1.0)`
- `0x78 0x1C` `MAX` — `max(slowFactor * 0.6, 0.0)`
- `0x78 0x1D` `DOT` — `dot(v, v)` (`f3`, `f4`)
- `0x78 0x1E` `CROSS` — `cross(axis, pos - viewPos)` (`f3`)
- `0x79 0x00` `LERP` (`a + (b - a) * t`) — `lerp(pos, pos + offset, t)`

**Overall opcode certainty**: **20/20** top-level opcodes (100% length/encoding), **30/31** subops fully proven (or mathematically invariant for `exp2/log2` pairs and `isfinite/!isinf`), **1/31** (`0x77 0x05`, 1 occurrence in `electric_nova_missile`) narrowed to `sin` vs `cos` -> **50/51 = 98.0% exact** (100% structural). **77** distinct intrinsics across the 241 files (enumerated via `pkfx_parser.py` and implemented in `src/common/d2r-vfx/pkfx-vm.ts`).

### `D2R.exe` extraction blocker
`D2R.exe` (32,109,264 bytes) is present inside `D2R-3.3.93787.part01.exe` (non-solid multi-volume RAR5, `Method = v6:32M:m0:m3`), but `/usr/bin/7z` fails with `ERROR: Unsupported Method : D2R.exe` and no `unrar`/`unar`/`rar` binary is installed. Extracting it with RARLab `unrar` is only needed if you want to confirm `0x77 0x05` (`sin` vs `cos`) or double-check `BillboardingMode` 2/3/4 and `Transparent.Type` host-side mapping.

---

## 3. DXBC Shader Bundles (`SHAD` / `SHEX`)

All 7 `.bin` shader bundles are D2R `SHAD` containers (`TXT[`, `SYM[`, `SHMD`, `PRM[`, `BTCD` + uncompressed SM5.0 `DXBC` at `btcd + 0x5C`). **All `RDEF` chunks are stripped** (only `ISGN`, `OSGN`, `SHEX` remain). Permutation indices use **first-macro-fastest** stride.

### `ps_additive_tonemap.bin` (1 perm, 460B DXBC, 7 instructions)
**Not ACES.** It is exact **max-RGB Reinhard** (Karis luma-preserving):
```hlsl
float2 uv = sv_pos.xy * cb3[0].zw;       // 1 / renderTargetSize
float3 c  = t10.Sample(s3, uv).rgb;
float  m  = max(c.r, max(c.g, c.b));
o0.rgb    = c * rcp(1.0 + m);            // no ACES coefficients at all!
```

### `ps_popcorn_uber_billboard_p.bin` (4,608 perms) & `ps_popcorn_uber_mesh_p.bin` (1,536 perms)

**Texture & sampler bindings**
- `t4` (`ByteAddressBuffer`, VS): per-particle attribute buffer (`ld_raw`)
- `t6` (`StructuredBuffer`, PS `COLOR_VARIANT=1`): color shift LUT (`idx > 7 ? idx - 8 : none`, offset 12=`float4(gamma, tint.rgb)`, offset 28=`float weight`)
- `t10` (`s5`): `Blend.TextureBase` (`.r` single channel — **Uber never reads RGB from `t10`!** By contrast `ps_popcorn_default_p` reads full `.rgba` from `t10`.)
- `t11` (`s6`, `POPCORN_BLEND=1`): `Blend.TextureBlend` (`.r`)
- `t12` (`s7`, `POPCORN_BLEND_MASK=1`): `BlendMask.Mask` (`.r`)
- `t13` (`s8`): `AlphaMask.Mask` (`.r`)
- `t14` / `t15` (`s0`, `UV_DISTORTION=1`): `UVDistortion.BlendDistort` / `MaskDistort` (`.rg`)
- `t16` (`s9`, `ALPHA_REMAP=1`): `AlphaRemap.AlphaMap` (`.r`)
- `t17` (`s10`, `GRADIENT_REMAP=1`): `GradientRemap.GradientMap` (`.rgb`, converted sRGB->linear)
- `t18` (`s0`, mesh VS `VERTEX_DISPLACEMENT=1`): `VertexDisplacement.DisplacementMap` (`.r`)
- `t19` (`s1`, mesh PS `FRESNEL=1`): `Fresnel.Gradient` (`.rgba`, `.rgb` converted sRGB->linear)
- `t38` (`s3`, `SOFT_PARTICLES=1`): scene depth (`SampleLevel(..., 0).r`)

*(Note: `*.Sample` enum properties are sampler wrap mode: `0`=Clamp, `1`=Wrap/Repeat.)*

**`cb4` key constant slots (verified from `SHEX`)**
- `cb4[0].y`: `Transparent.Type` / `Transparency.Type` (`0..4`)
- `cb4[0].z`: base-skip / alpha-mask-only override (`== 1` skips blending `base` into alpha)
- `cb4[0].w`: `Exposure.PhysicalExposure` (`> 0` enables `PhysicalIntensity * (1/pi = 0.31831) * cb10[0].x`, else `1.0`)
- `cb4[1].x` / `.y` / `.z`: `Blend.BlendOp` / `BlendMask.MaskOp` / `AlphaMask.MaskOp`
- `cb4[1].w`: `AlphaMask.AlphaOnly`
- `cb4[2].x` / `.y`: `BlendMask.Invert` / `AlphaMask.Invert`
- `cb4[3].x/.y/.z/.w`: `Fresnel.BlendOp` / `ApplyToColor` / `ApplyToAlpha` / `TwoSided` (`abs(ndotv)`)
- `cb4[4].x`: `Atlas.Blending` (`== 1` crossfades frame A & B by `fract(texID)`); `cb4[4].y`: flipbook/atlas UV remap toggle; `cb4[4].zw`: `Atlas.SubDiv` `(cols, rows)`
- `cb4[5].x`: mesh base normal offset push; `cb4[5].y`: `1.0 / SoftParticles.SoftnessDistance`
- `cb4[6].x`: `AlphaRemap.Dissolve` (`!= 0` erode mode, `0` LUT mode); `cb4[6].y`: `General.MipBias` (added to `cb10[13].y`)
- `cb4[7].x`: `ColorVariant` blend factor; `cb4[7].y`: `UV_MODE=2` skip `UVScaleAndOffset` flag

**Core math**
- **sRGB->linear** (applied in VS to `Color.Color.rgb`, and in PS to `GradientRemap` `t17` and `Fresnel` `t19`): `c < 0.04045 ? c * 0.0773994 : pow(|c + 0.055| * 0.947867, 2.4)`.
- **Exposure & alpha** (in VS): `exp = ExposureMultiplier * (PhysicalExposure > 0 ? PhysicalIntensity * 0.31831 * cb10[0].x : 1.0)`; `color.a = MonsterFade.Fade * Color.Color.a`.
- **Alpha discard**: `1.0 / 1023.0 = 0.000977517` (both before sampling and after mask/remap/soft-particles).
- **`BlendOp` / `MaskOp` (`applyOp(a, b, op)`)**:
  - `0` (Multiply): `a * b`
  - `1` (Add): `a + b`
  - `2` (Subtract): `min(a, max(a - b, 0.0))` *(Fresnel uses raw `a - b`, then clamps final `max(..., 0)`)*
  - `3` (AddMul / default): `a + a * b`
- **`UV_MODE`** (`0, 1, 2`): `0` = plain UV; `1` = ribbon/9-slice deformed UV via VS `icb` lookup (PS is byte-identical to `UV_MODE=0`); `2` = flipbook atlas (`cell = floor(fmod(texID, cols*rows))`, optional `lerp(sampleA, sampleB, fract(texID))`).
- **`UV_DISTORTION=1`**: `d = t14.Sample(uv * scale + off).rg * 2 - 1`; `uv = clamp(uv + d * strength, 0.0, 0.99)` (same for `t15` on `AlphaMask`), then apply layer `UVScaleAndOffset`.
- **`ALPHA_REMAP=1`**:
  - Dissolve (`cb4[6].x != 0`): `m = saturate(t16.SampleBias(uv * scale + off).r - cursor.x)`; `baseVal = saturate(baseVal * m)`; `alpha = saturate(alpha * m)`.
  - LUT (`cb4[6].x == 0`): `alpha = t16.SampleBias(float2(alpha + cursor.x, cursor.y)).r`.
- **`GRADIENT_REMAP=1`**: `rgb = srgbToLinear(t17.Sample(s10, float2(baseVal + cursor.x, cursor.y)).rgb) * color.rgb * exp` (replaces `baseVal * color.rgb * exp`; enabled on 2,171/2,772 = 78.3% of Uber renderers).
- **`SOFT_PARTICLES=1`**: `sceneZ = t38.SampleLevel(sv_pos.xy * invRT, 0).r * cb10[53].x + cb10[53].z`; `alpha *= saturate((sceneZ + viewZ) * cb4[5].y)`.
- **`FRESNEL=1` (mesh PS)**: `ndotv = dot(-normalize(viewVec), normalize(N))`; `if (cb4[3].w == 1) ndotv = abs(ndotv)`; `f = t19.SampleBias(float2(1 - ndotv, FresnelCursor), mipBias)`; `f.rgb = srgbToLinear(f.rgb)`; combine with `float4(baseVal, baseVal, baseVal, alpha)` via `cb4[3].x`, mask by `cb4[3].yyyz`, `max(..., 0)`.
- **`VERTEX_DISPLACEMENT=1` (mesh VS)**: unpack quantized position `pos = v0.xyz * exp2(v0.w * 13.0)`; `d = t18.SampleLevel(uv * dispUV.xy + dispUV.zw, 0).r * 2 - 1`; `pos += N * (d * dispAmount + cb4[5].x)`.
- **Output / `Transparent.Type` (`cb4[0].y`)**:
  - `POPCORN_ADDITIVE=1` (1 MRT `o0`): `case 0` -> `float4(rgb, 0)` (pure additive); `case 1` -> `float4(rgb * alpha, 0)` (alpha-weighted additive).
  - `POPCORN_ADDITIVE=0` (2 MRTs `o0` accum, `o1` revealage — McGuire-Bavoil WBOIT, `w = max(1e6 / (1e5 - viewZ^3), 0)`):
    - `case 2` (Premultiplied WBOIT): `o0 = float4(rgb * w, alpha * w)`, `o1 = float4(1, 1, 1, alpha)`.
    - `case 3` (AlphaBlend WBOIT): `o0 = float4(rgb * alpha * w, alpha * w)`, `o1 = float4(1, 1, 1, alpha)`.
    - When `POPCORN_MULTIPLICATIVE=1`, `o1.rgb = 1 + alpha * (rgb - 1) = lerp(1, rgb, alpha)` in both `case 2` and `case 3`.
    - `case 4` (mesh PS only): opaque/alpha-test (`alpha < 0.001` discard) G-buffer with octahedral-encoded normal.

---

## 4. PC-Graph Summaries of Target `.particles`

*(Textures equal to default `White.texture` / `Black.texture` omitted.)*

### 4.1 `missiles/frost_nova/fx_ice_frost_nova.particles` (274,371 B)
- **Attributes**: `MissileIndex` (`int=0`), `Fade` (`float=1`), `MissileCurrentFrame` (`float=0`), `MissileFrames` (`float=0`), `MissileSlowFactor` (`float=0`).
- **Graph**: 2 entries, 15 layers, 32 event slots. `L0 Root` (`EventStream t=[0.02]`) -> `L1` (MissileIndex gate) -> `L2 Core` & `L3->L4->L5` (constant-folded platform filter) -> `L6 EventDelay` -> `L7/L8 EventRandPick` -> `L9->L10 SmokeGrit`, `L11->L12 SmokePuff`, `L13->L14 SnowDust`.
- **`MissileIndex` gating (`L1`, stage 0 + stage 5)**:
  - `scale = (MissileSlowFactor == 1) ? 1.0 : 0.33`
  - `progress = MissileCurrentFrame / MissileFrames`
  - `fire = (MissileIndex % 4 == 0) || ((MissileIndex % 2 == 0) && progress >= 0.2 * scale) || (progress >= 0.425 * scale)`
  - Prevents 4× overdraw at the ring center; passing `MissileFrames=0` produces `NaN` so only `idx % 4 == 0` fires.
  - *(The only other file declaring `MissileIndex` in the 241-file set is `electric_nova_missile.particles`, whose `MissileIndexSpawner` selects `__e_Lights` / `__e_ElectricTail` / `__e_Whisp` via `idx % 5 == 0` and `((idx > 61 ? idx - 61 : idx + 2) % 6) == 0`.)*
- **Rendered layers** (all `Diablo_Uber.pkma` Billboard):
  - `L2 Core`: `bm=5`, `Transparent.Type=0`, `BlendOp=1`, `BlendMask.MaskOp=1`, `Softness=1.0`, `Size=[1.25, 3.0]`. Base=`T_FX_Noise_FluidBands_Spikey_02`, Blend=`T_FX_cloud_noise_03`, BlendMask=`T_FX_linearGradient_SharFallOff_exponent_notinvert_tight`, AlphaMask=`T_FX_trailgradient_mask_02`, Blend/MaskDistort=`T_FX_gaussian_distortion_verticle`, Gradient=`T_FX_Bluelightning_Gradient`.
  - `L10 SmokeGrit`: `bm=0`, `Transparent.Type=0`, `Softness=1.0`, `Size=[0.946, 2.16]`. Base=`T_FX_puffy_smoke_plate`, Blend=`T_FX_smokey_02`, BlendMask=`T_FX_Noise_01`, AlphaMask=`T_FX_Generic_Smoke_Mask_01`, Blend/MaskDistort=`T_FX_gaussian_distortion`, AlphaRemap=`T_FX_AlphaRemapLinear`, Gradient=`Default_AlphaMap`.
  - `L12 SmokePuff`: `bm=0`, `Transparent.Type=0`, `Atlas.SubDiv=(2,2)`, `AlphaRemap.Dissolve=True`, `FastLit`, `NormalWrap=0.957`, `NormalBend=1.0`, `Softness=1.0`, `Size=[1.576, 4.801]`. Base=`T_FX_cloud_noise_03`, AlphaMask=`T_FX_Vol_ChunkyCloud_Atlas_2x2`, AlphaRemap=`T_FX_gaussian_noise_01`.
  - `L14 SnowDust`: `bm=0`, `Transparent.Type=2`, `Atlas.SubDiv=(2,2)`, `Turbulence`, `Size=[0.06, 0.1]`. AlphaMask=`T_FX_Debris_DirtRock`.

### 4.2 `missiles/ice_icefrozenorb/fx_ice_frozen_orb.particles` (284,629 B)
- **Attributes**: `Fade=1`, `MissileSpawnType=0`, `MissileSourceType=6`, `MissileSourceClass=0` (no `MissileIndex`).
- **Graph**: 3 entries, 27 layers, 37 event slots. `L0 Root` (`EventStream t=[0.093826]`), `L1 Orb` (`EventStream t=[0.1]`). `L5` branches on source type (`__e_Default`, `__e_Catapult`, `__e_Overseer`).
- **Rendered layers**:
  - `L2 Base Polar` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=0`): `fx_mesh_polar_disk_subdiv_vertalpharim.model`; Base=`T_FX_Noise_Plasma_Caustic_mono`, Blend=`T_FX_linearGradient`, AlphaMask=`T_FX_Linear_Gradient_Mirrored_Horizontal_Imbalanced_02_nomirror`, BlendDistort=`T_FX_gaussian_distortion`, Gradient=`T_FX_Bluelightning_Gradient`.
  - `L4 Mesh` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=2`, `AlphaOnly=True`): `lit_mesh/frozen_orb/fx_mesh_frozen_orb.model`; Base=`T_FX_FrozenOrb`, Gradient=`T_FX_IceBolt_gradient`.
  - `L7 Light`, `L11 Light` (`Diablo_Light.pkma`, steepness `0.3` / `0.35`).
  - `L12 Glow` (2× Billboard, `Diablo_Uber.pkma`, `bm=0`, `Transparent.Type=0`, `Softness=3.0`): `T_FX_ParaboloidGradient_Padded_02` (R0 on Base; R1 on BlendMask+AlphaMask).
  - `L14 SnowDust` (Billboard, `bm=5`, `Transparent.Type=0`, `Atlas.SubDiv=(2,2)`): Base=`T_FX_debris_basic`, `Turbulence`.
  - `L19 flash_Center` (Billboard, `bm=0`, `Transparent.Type=0`): Base=`T_FX_Flash_Center`.
  - `L21 Base Polar` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=0`, `Softness=3.0`): same mesh/textures as `L2`.
  - `L26 SnowDust` (Billboard, `bm=0`, `Transparent.Type=0`, `Atlas.SubDiv=(2,2)`): Base=`T_FX_debris_basic`, `Turbulence`.

### 4.3 `missiles/ice_blizzard/fx_ice_blizzard_missile.particles` (169,756 B)
- **Attributes**: `Fade=1`. **Graph**: 2 entries, 8 layers, 3 event slots. `L0 Root` (`EventStream t=[0.03125]`).
- **Rendered layers**:
  - `L2 headGlow` (Billboard, `Diablo_Uber.pkma`, `bm=5`, `Transparent.Type=0`): Base/Blend=`T_FX_soft_glowcard`, Gradient=`T_FX_Bluelightning_Gradient`.
  - `L3 Light` (`Diablo_Light.pkma`, steepness `0.235`).
  - `L4 SmokeMesh` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=0`, `BlendMask.MaskOp=3`, `BackfaceCulling`, `VertexDisplacement`, `Fresnel.ApplyToAlpha=True`): `fx_mesh_cylinder_smoke02.model`; Base=`T_FX_cloud_noise_03`, Blend=`T_FX_cloudnoise_generic`, BlendMask=`T_FX_linearGradient_test_v1`, Disp=`T_FX_gaussian_noise_01`, Fresnel=`T_FX_AlphaRemapLinear_HoriMirror`, AlphaRemap=`T_FX_AlphaRemapLinear`.
  - `L5 Mesh` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=0`, `VertexDisplacement`, `NormalWrap=1.0`): `fx_mesh_polarSphere_2ft.model`; Base=`T_FX_Geo_Ice`, AlphaMask=`T_FX_Geo_Ice_Alpha`, Disp=`T_FX_gaussian_noise_01`, Gradient=`T_FX_Bluelightning_Gradient`.
  - `L6 Crunchy` (Billboard, `Diablo_Uber.pkma`, `bm=5`, `Transparent.Type=0`): Base=`T_FX_puffy_smoke_plate`, Blend=`T_FX_Noise_01`, AlphaMask=`T_FX_FlatBottomGradientWide`, BlendDistort=`T_FX_gaussian_distortion`, AlphaRemap=`T_FX_AlphaRemap_WD`, Gradient=`Default_AlphaMap`.
  - `L7 SnowDustSwirls` (Billboard, `Diablo_Uber.pkma`, `bm=5`, `Transparent.Type=0`, `Atlas.SubDiv=(2,2)`, `Turbulence`): AlphaMask=`T_FX_debris_basic`.

### 4.4 `missiles/ice_icestormfallvar01/fx_ice_icestormfallvar01.particles` (173,479 B)
- **Attributes**: `Fade=1`. **Graph**: 2 entries, 9 layers, 5 event slots. `L0 Root` (`EventStream t=[0.03125]`).
- **Rendered layers**: Nearly identical to `fx_ice_blizzard_missile` except `L3 SmokeMesh` uses `BlendMask=T_FX_towngradient` (`MaskOp=1`) and `Fresnel.ApplyToColor=True` + `ApplyToAlpha=True`, and `L4 Mesh` uses `lit_mesh/icebolt/fx_mesh_icebolt.model` (Base=`T_FX_IceBolt`, `AlphaOnly=True`, Gradient=`T_FX_IceBolt_gradient`, `BackfaceCulling`). (`L1 Light`, `L2 headGlow`, `L5 Crunchy`, `L8 SnowDustSwirls` match `blizzard_missile`.)

### 4.5 Fireball: `missiles/fireball/vfx_fireball_trail.particles` (178,431 B)
*(There is **no** `fx_fireball.particles` in the CASC archive; `data/hd/missiles/fireball.json` binds `vfx_fireball_trail.particles` at offset `(0, 4.0, 2.3)`.)*
- **Attributes**: `Fade=1`. **Graph**: 2 entries, 11 layers, 12 event slots. `L0 Root` (`EventStream t=[0.0]`).
- **Rendered layers**:
  - `L1 MeshFlameHead` (Mesh, `Diablo_Uber_Mesh.pkma`, `Transparency.Type=2`, `BlendMask.MaskOp=2`, `BackfaceCulling`, `VertexDisplacement`): `fx_mesh_fireballVertPaint.model`; Blend=`T_FX_fire_plate_med_04`, BlendMask=`T_FX_ExpoGrad_BtmTop02`, Disp=`T_FX_gaussian_noise_01`, BlendDistort=`T_FX_gaussian_distortion_strong`, Gradient=`T_FX_flame_gradient_02`.
  - `L2 headGlow` (Billboard `Diablo_Uber.pkma` `bm=5` `Transparent.Type=0`: Base=`T_FX_softFlame_mask_`, Gradient=`T_FX_flame_gradient_02`; plus `Diablo_Light.pkma`, steepness `0.2`).
  - `L3 Smoke` (Billboard, `Diablo_Uber.pkma`, `bm=5`, `Transparent.Type=2`, `BlendMask.MaskOp=1`, `Softness=1.0`): Base=`T_FX_fire_plate_med_03`, Blend=`T_FX_Noise_Plasma_Caustic_mono_halfrez`, BlendMask=`T_FX_gaussian_noise_01`, AlphaMask=`T_FX_FlatBottomGradientWide`, Blend/MaskDistort=`T_FX_goopy_distortion_02`, AlphaRemap=`T_FX_AlphaRemapLinear`.
  - `L8 SparksTrailing`, `L10 Sparks` (Billboard, `Default_Billboard.pkma`, `bm=2`, `Transparent.Type=0`, `Turbulence`, `Curve(d=4)`): Diffuse=`debug/white.texture`.

---

## 5. D2R Coordinate Scale & All 30 Sorceress Skills

### Coordinate scale: **1 D2R unit = 1 foot; 1 sub-tile = 2.0 D2R units; 1 DT1 tile = 10.0 D2R units**
Verified from 4 independent measurements:
1. `fx_mesh_polarsphere_2ft_lod0.model`: exact `[-1, -1, -1]` to `[+1, +1, +1]` -> span `2.0` units = 2 ft.
2. `TownE1.ds1` width = **57 DT1 tiles** (= 285 sub-tiles); `act1/town/towne1/terrain_lod0.model` spans `[0.0, 570.0]` -> **`570.0 / 57 = 10.0` D2R units/tile** -> **`10.0 / 5 = 2.0` D2R units/sub-tile** (matches classic D2: 3 sub-tiles = 2 yards = 6 ft).
3. `sorceress` GR2 meshes: `legs` `minZ = -0.014` to `head` `maxZ = 6.483` -> height **6.497 ft**.
4. Missile `TransformDefinitionComponent.position.y`: `ice_orb`/`fireball`/`glacial_spike`/`lightningbolt` = `4.0` ft (chest), `arrow` = `5.0` ft, `frost_nova`/`electric_nova` = `1.0` ft (ankle), `blizzard` = `0.0` ft; `energyshield_overlay` orb sits at `y = 8.0` ft.
- **Coordinate frame**: D2R JSON & PopcornFX are **Y-up** (`axis_system = (1,3,4,0)`). `UnitRootComponent.rotationOverride = (0, 0.3826834, 0, 0.9238795)` is a **+45° Y rotation** aligning D2's isometric tile grid with D2R world axes. (Note `d2r_gr2.py` exports GR2 meshes in Z-up; swap Y/Z when pairing with PopcornFX.)

### `SKINNING_MODE` check
- **`Animation` renderer feature toggle**: **0 / 241** extracted files (0 / 352 mesh renderers) and **0 / 9** extra CASC files.
- **`_pksi_vvCreateAnimatedModelInstance_SI_pCtxI`**: **7 / 241** files, all enemy equipment `objfx` (`ancientbarb1`, `colbarbfrenzy`, `colbarbthrow`, `colbarbwhirl`, `colossal1`, `wraith1`).
- **0 Sorceress `.particles` files** use `SKINNING_MODE` or animated model instances (`ModelInstanceTracking` is enabled as static boilerplate on all 352 mesh renderers with constant invalid handle `0x80000000`).

### All 30 Sorceress skills (`skills.txt` IDs 36–65)

| ID | Skill | Missiles / Sub-missiles | Overlays (cast / hit / state) | Primary `.particles` (E=extracted, C=CASC only) |
|---:|---|---|---|---|
| 36 | Fire Bolt | `firebolt` | `fire_cast_1` | `vfx_firebolt_trail` (E), `vfx_fire_cast_1` (E) |
| 37 | Warmth | — | *(passive, no overlay)* | — |
| 38 | Charged Bolt | `chargedbolt` | `light_cast_1` | `ChragedBolt` (E), `LightningCastOverlay` (E) |
| 39 | Ice Bolt | `icebolt` | `ice_cast_1` | `fx_ice_projectile_bolt_fr_a` (E), `fx_ice_cast_1` (E) |
| 40 | Frozen Armor | — | `ice_cast_1`, `frozenarmor_hit`, state `frozenarmor` | `fx_ice_cast_1` (E), `fx_ice_frozenarmor_hit` (E), `fx_ice_shivern_armor` (E) |
| 41 | Inferno | `infernoflame1`, `infernoflame2` (via `flamethrower`/`_2`) | — | `vfx_flamethrower` (E) |
| 42 | Static Field | — | `light_cast_1` *(+ hardcoded hit `lightning`)* | `LightningCastOverlay` (E), `ShockhitSm_overlay` (C) |
| 43 | Telekinesis | — | `light_cast_2` | `LightningCast_02` (E) |
| 44 | Frost Nova | `frostnova` | `ice_cast_2` | `fx_ice_frost_nova` (E), `fx_ice_cast_2` (E) |
| 45 | Ice Blast | `iceblast` | `ice_cast_1` | `fx_ice_projectile_blast` (E), `fx_ice_cast_1` (E) |
| 46 | Blaze | `blaze`, `firewall`, `firesmall`, `firemedium` | `fire_cast_2` | `vfx_ground_fire_{big,medium,small,firewall}` (E), `vfx_fire_cast_2` (E) |
| 47 | Fire Ball | `fireball`, `fireexplosion2` (`fire_arrow_explode_2`) | `fire_cast_2` | `vfx_fireball_trail` (E), `vfx_fire_arrow_explode_2` (E), `vfx_fire_cast_2` (E) |
| 48 | Nova | `nova` | `light_cast_1` | `electric_nova_missile` (E), `LightningCastOverlay` (E) |
| 49 | Lightning | `lightningbolt`, `lightninghit` | `light_cast_1` | `Lightning` (E), `LightningStrike` (E), `LightningCastOverlay` (E) |
| 50 | Shiver Armor | `sparkle` (`gleam`) | `ice_cast_2`, `shiverarmor_hit`, `ice_cast_3`, state `shiverarmor` | `fx_ice_gleam` (C), `fx_ice_cast_{2,3}` (E), `fx_ice_shiverarmor_hit` (E), `fx_ice_shivern_armor` (E) |
| 51 | Fire Wall | `firewallmaker`, `firewall`, `firesmall`, `firemedium` | `fire_cast_2` | `vfx_firewallmaker` (E), `vfx_ground_fire_*` (E), `vfx_fire_cast_2` (E) |
| 52 | Enchant | — | state `enchant` | `vfx_enchant` (E) |
| 53 | Chain Lightning | `chainlightning`, `lightninghit` | `light_cast_1` | `Lightning_lightningStrike` (E), `LightningStrike` (E), `LightningCastOverlay` (E) |
| 54 | Teleport | — | `teleport` | `TeleportOverlay` (E) |
| 55 | Glacial Spike | `glacialspike`, `freezingarrowexp1/2` | `ice_cast_2` | `fx_ice_glacial_spike` (E), `fx_ice_freeze_explode_{center,ejecta}` (C), `fx_ice_cast_2` (E) |
| 56 | Meteor | `meteorcenter`, `meteor`, `meteorexplode`, `meteorfire`, `firemedium` | `fire_cast_2` | `vfx_meteor_target_indicator` (E), `vfx_meteor` (E), `vfx_exp_arrow_explode` (E), `vfx_meteor_fire` (E), `vfx_fire_cast_2` (E) |
| 57 | Thunder Storm | `thunderstorm1` (`lightningbolt_big`) | `lightning`, `light_cast_2`, state `thunderstorm{back,cast}` | `lightning_Bolt_Big` (E), `ShockhitSm_overlay` (C), `LightningCast_02` (E), `ThunderCastOverlay{,Oper}` (E) |
| 58 | Energy Shield | — | `energyshieldhit_0..7`, `light_cast_2`, state `energyshield` | `energyshield_Overlay` (E), `ManaShieldDir00..07_Overlay` (E), `LightningCast_02` (E) |
| 59 | Blizzard | `blizzard1` (`icestormfallvar_01`), `blizzard4` (`blizzard`) | `ice_cast_3` | `fx_ice_icestormfallvar01` (E), `fx_ice_blizzard_missile` (E), `fx_ice_cast_3` (E) |
| 60 | Chilling Armor | `chillingarmorbolt` | `ice_cast_3`, `chillarmor_hit`, state `chillarmor` | `fx_ice_projectile_bolt_fr_a` (E), `fx_ice_chillarmor_hit` (E), `fx_ice_shivern_armor` (E), `fx_ice_cast_3` (E) |
| 61 | Fire Mastery | — | *(passive)* | — |
| 62 | Hydra | summon `hydra1` (fires `firebolt`) | `fire_cast_2` | `vfx_hydra1_{ambientfire,decal,muzzleflash}` (C), `vfx_firebolt_trail` (E), `vfx_fire_cast_2` (E) |
| 63 | Lightning Mastery | — | *(passive)* | — |
| 64 | Frozen Orb | `frozenorb`, `frozenorbbolt`, `frozenorbnova` (`+ice_orb_explode`) | `ice_cast_3` | `fx_ice_frozen_orb` (E), `fx_ice_projectile_bolt_fr_a` (E), `fx_ice_FrozenOrbExplode` (E), `fx_ice_cast_3` (E) |
| 65 | Cold Mastery | — | *(passive)* | — |

---

## 7. Unit definition entity filters (`data/hd/missiles/*.json`)

### `UnitSourceSkillFilterComponent`
13 missile definitions bind several `VfxDefinitionComponent` entities to the **same** missile and select one by the
Skills.txt `skill` name of the skill that created the unit (`sourceSkill`, compared case-insensitively):
`flamethrower`, `flamethrower_2`, `gleam`, `electric_nova`, `ground_fire_small`, `ground_fire_medium`,
`ground_fire_big`, `lightningbolt_big`, `meteor_target_indicator`, `fire_arrow_explode_2`, `lightning_strike`,
`poison_nova`, `exp_arrow_explode`.

- Entity without the component: always spawned.
- `sourceSkill: ""`: default variant, spawned only when no other filtered entity names the unit's source skill.
- `sourceSkill: "<Skill>"` with a filename: spawned only for that skill (e.g. `ground_fire_medium.json`:
  `Fire Wall`/`Blaze` -> `vfx_ground_fire_firewall`, `Meteor` -> `vfx_meteor_fire`, default -> `vfx_ground_fire_medium`).
- `sourceSkill: "<Skill>"` with an **empty** filename: nothing is spawned for that skill (e.g. `lightning_strike.json`
  for `Lightning` / `Chain Lightning`: the bolt is drawn only by the `lightningbolt` / `chainlightning` ribbon).

Spawning every entity at once stacks up to 9 effects per missile (`firesmall`/`firemedium`), which over-exposes
fire to flat yellow and exhausts the instance budget. The baker stores `sourceSkill` per entity and
`suppressedSkills` per catalog entry; `isD2rVfxBindingActive` applies the selection at runtime.

### Sprite-less 1.13c missiles
`lightningbolt` has `CelFile = null` in 1.13c `Missiles.txt` (the classic bolt is drawn by its `lightninghit`
sub-missiles), while D2R binds the bolt ribbon (`Lightning.particles`) to `lightningbolt` itself. Such missiles must
still reach the VFX bridge even though the classic renderer draws nothing for them.

### `dead.animation` without scale tracks
Hydra `death.animation` shrinks the head bones to zero scale; `dead.animation` only stores rotation/translation.
Replaying `dead` at rest scale leaves a stump model after the Hydra expires, so the end pose of `death` is held.

---

## 8. Full 7-Class + Act 1–5 Corpus Extensions (708/708 `.particles` Verified)

Expanding beyond Phase 1 Sorceress to the entire 1.13c × D2R gameplay VFX universe (**684** missiles, **293** overlays, **734** monsters, all **7** player classes, and **126** enemy timeline archetypes) uncovered the following additional PopcornFX v2 schema fields, VM math subops, materials, GR2 embedded textures, and timeline rules.

### 8.1 Extended Schema (24 Classes, New `f32x3` Wire Type)
Added wire type `'f32x3'` (`struct.unpack_from('<3f', data, pos)`, 12 bytes) and:
- New classes:
  - `CParticleNodePinOut`: `0x00 name (str)`, `0x01 type (u32)`, `0x04 flags_04 (u32)`
  - `CParticleNodeSamplerData_Text`: `0x06 editor_pos (i32x2)`
- Extended existing classes:
  - `CParticleNodePinIn`: `0x01 type (u32)`, `0x02 flag_02 (bool)`, `0x05 flags_05 (u32)`, `0x07 default_f4 (f32x4)`, `0x08 default_i4 (i32x4)`, `0x09 flags_09 (u32)`, `0x0A default_str (str)`
  - `CParticleAttributeDeclaration`: `0x04 flags_04 (u32)`, `0x20 min_value_f4 (f32x4)`
  - `CLayerCompileCacheAttrib`: `0x03 flags_03 (u32)`, `0x08 min_f4 (f32x4)`
  - `CParticleNodeSamplerData_Shape`: `0x0C dimensions (f32x3)`, `0x12 scale (f32x3)`, `0x1B flag_1b (bool)`, `0x1C flag_1c (bool)`, `0x1D position (f32x3)`, `0x1E rotation (f32x3)` (compiled into `.pvfx` sampler JSON as `dimensions`, `scale`, `position`, `rotation` when present)
  - `CParticleNodeSamplerData_Curve`: `0x0C min_0c (f32x4)`, `0x0D max_0d (f32x4)`, `0x10 flag_10 (bool)`
  - `CParticleNodeSamplerData_Turbulence`: `0x00 description (arr_locstr)`

### 8.2 Non-Finite Field Constants (`CLayerCompileCache.const_pool_v4`)
- **2,332** constant float fields across the 708-file corpus encode IEEE `+inf` (for instant 0-life emitter `self.invLife`), `-inf`, or `NaN`.
- `pkfx_compiler.py` clamps `+inf -> +1e20` (matching `INSTANT_INV_LIFE` in `pkfx-runtime.ts`), `-inf -> -1e20`, and `NaN -> 0.0` so `.pvfx` JSON serialization succeeds with `allow_nan=False` across 100% of files.

### 8.3 New `0x77` Unary Math Subops & VM Intrinsics
- **`0x77 0x14` (`CEIL`)**: component-wise `ceil(x)` (`vfx_hurricane_swoosh`, `t_fx_redemptionghost_missile`, `fx_light_beams_missiles`, `vfx_maggotegg1_spawn`).
- **`0x77 0x26` (`FAST_SINCOS`)**: `0x07 + 0x1F` fast offset matching `FAST_SQRT`/`FAST_RSQRT`/`FAST_EXP`, returns `float2(sin(x), cos(x))` (`vfx_barbarian_berserk`, `vfx_nihlathakboss_death_vortex`).
- **11 additional intrinsics** verified across the 708 files (0 remaining unknowns):
  `orientation_axisSide_orientation`, `orientation_axisUp_orientation`, `rand_float2_float2_RandCtx`, `samplerCurve2:sample_float`, `samplerCurve1:derive_float`, `xform_w2w_d_masked_float3_int_pCtxS`, `buildPayloadElementD_int3_float3_float3_float3_float3_int_pCtxS`, `samplerShape:samplePCoords_RandCtx`, `samplerShape:projectPCoords_float3`, `samplerShape:samplePosition_int3`, `samplerShape:sampleNormal_int3`.

### 8.4 Full 14-Material Corpus & Embedded GR2 Textures
All 14 encountered `.pkma` materials across the 708-file corpus (normalized in exact Title_Snake_Case):
- `Diablo_Uber` (1,526), `Diablo_Uber_Mesh` (313), `Diablo_Uber_Ribbon` (290), `Diablo_Default_Mesh` (308), `Diablo_Light` (285), `Diablo_Decal` (205), `Diablo_Liquid` (157), `Diablo_Standard_Mesh` (97), `Default_Billboard` (73), `Diablo_Smoke` (36), `Diablo_Liquid_Ribbon` (7), `Diablo_Liquid_Mesh` (7), `Diablo_Stencil_Mesh` (6), `Default_Ribbon` (1).
- **`Diablo_Smoke`**: identical texture/property pipeline to `Diablo_Uber` (`Blend.*`, `BlendMask.*`, `AlphaMask.*`, `Atlas.*`, `Color.*`, `Exposure.*`).
- **`Diablo_Liquid` / `Diablo_Liquid_Ribbon` / `Diablo_Liquid_Mesh`**: maps `Liquid.LiquidBase -> baseTex`, `Liquid.LiquidBaseInvert -> baseInvert`, `Liquid.LiquidBaseOp -> alphaMaskOp`, `Liquid.LiquidMask -> alphaMaskTex` (`hasAlphaMask = true`), `LiquidColorMap.ColorMap` (when non-white) `-> blendTex` (`hasBlend = true`), `LiquidColorMap.ColorMapOp -> blendOp`, plus `UVDistortion.*`, `AlphaRemap.*`, `GradientRemap.*`, `Fresnel.*`, `VertexDisplacement.*`, `Transparent.Type`/`Transparency.Type`.
- **`Default_Ribbon`**: identical to `Default_Billboard` (`Diffuse.DiffuseMap -> diffuseTex`).
- **`Diablo_Stencil_Mesh`**: cutout mask helper; compiled with `enableRendering = false` in 2D floor mode.
- **`Diablo_Standard_Mesh` & untextured `Diablo_Default_Mesh` embedded GR2 maps**: 59 of 68 untextured mesh `.model` files store embedded `Gr2MaterialMaps.albedo` (and optional `.emissive`) inside the GR2 binary (`load_native_gr2_model(raw_bytes, convert_axes=False).materials[sm.material_name]`). The baker extracts and registers these into `props.diffuseTex` / `props.emissiveTex` (0 missing CASC textures).

### 8.5 Complete 1.13c × D2R Coverage & Timeline Rules (13 Packs)
- **Missiles (`684` 1.13c rows)**: `510` VFX (including `17` elemental arrows/blowdart carrying `ModelDefinitionComponent` + `VfxDefinitionComponent` marked `keepVanillaSprite: true`) + `141` `hideVanillaOnly: true` (`78` explicit `null` + `63` empty JSON) = `651` catalog entries; `33` physical `model_only` weapon missiles omitted so classic 2D projectiles render cleanly.
- **Overlays (`293` 1.13c rows)**: `205` VFX (including artless `#120 convictionfront` whose 1.13c `Filename='null'` maps to `FX_Conviction_Overlay.particles`) + `79` `hideVanillaOnly: true` = `284` catalog entries; `9` null/dev rows omitted (`0 null`, `73`/`74` under `overlays/test/`, and `96`/`115`/`118`/`143`/`144`/`162` 1.13c-null + empty D2R JSON).
- **Monster Ambient VFX (`108` `hcIdx` rows across `30` enemy archetypes)**: keyed strictly by `String(hcIdx)` (never 2-char `MonStats.Code`). Preserves `UnitPartComponent` (`part`/`variant`) for `necromage` (`364`: `special4`/`special5`) and `doomknight2`/`3` (`311`/`312` + `dkmag1..3` `701`/`702`/`713`: `special3`/`special4`).
- **Enemy & Boss Timelines (`482` `hcIdx` rows across `126` enemy archetypes)**:
  - Resolve `combined.timelines` via `UnitRootComponent.state_machine_filename`'s parent directory **first**, falling back to `data/hd/character/enemy/<d2rName>/animation/combined.timelines` (so `412 lightningsentry` inherits `chargeboltsentry`, `570 baalclone` inherits `baalcrab`, and Uber/Clone bosses `333`/`704..709` inherit their base boss timelines).
  - Process `SpawnVFX` and `SpawnVFXConnected` with `delaySec` (`eventTimestamp`) and `durationSec` (`duration > 0`); skip `SpawnObjectEffect`, exclude `/warlock/` DLC summon events (`bighead1`, `goatman1`, `putriddefiler1`), and allowlist-skip D2R's single broken CASC ref (`data/hd/vfx/particles/character/enemy/cantor1/cantor_attack1.particles`).
  - Map D2R timeline names to 1.13c monster modes: `death->DT`, `neutral->NU`, `walk->WL`, `gethit`/`knockback->GH`, `attack1->A1`, `attack2->A2`, `block->BL`, `cast`/`cast_start`/`cast_loop->SC`, `skill1..4->S1..S4`, `dead->DD`, `sequence`/`whirlwind`/`leap_*->SQ`, `run->RN`.
- **Player States & Timelines**:
  - `playerStates['101']`: Paladin Holy Shield (`fx_holyshield.particles`, attached to `shield_attach` bone offset).
  - `playerTimelines.pal.S2`: Paladin Charge (`vfx_paladin_charge_skill2.particles`, `boneName='root'`, offset `[0, 5.0, 0]`, deduplicated across all 8 weapon-class `*_skill2` timelines).
  - `playerTimelines.<cls>.DT`: 7-class death blood pool (`vfx_player_death_blood_pool.particles`, grounded at floor Y=0 with per-class `delaySec` `0.500..1.867s`); front-end `hth_fe_*` character-select timelines excluded.
- **13-Pack Architecture & Global Cross-Pack Texture Merge**:
  - Packs: `common`, 7 class packs (`ama`, `ass`, `bar`, `dru`, `nec`, `pal`, `sor`), and 5 Act packs (`act1`..`act5`).
  - `bake_d2r_vfx.py` merges `tex_requests` globally across all 13 packs (strongest `role` `gradient > srgb > linear`, max `sub_div`, unified `clamp`/`colorSpace`/`isGradient`) BEFORE encoding each `textures/<slug>.webp` once, guaranteeing byte-identical `D2rVfxTextureMeta` in every pack manifest.
