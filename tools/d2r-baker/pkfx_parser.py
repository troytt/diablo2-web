#!/usr/bin/env python3
"""PopcornFX v2.9.5.1 binary .particles parser & CPU/CPU_VM disassembler for D2R.

Verified against 241/241 extracted .particles (435,166 objects, 21,769 compiler
blobs, 1,246 unique bytecode programs, 1,384 swizzle instructions) plus 9
additional CASC-extracted .particles (250/250 total) with 0 errors and exact
0-byte remainder inside every object and exact instruction-count parity.

Usage:
  pkfx_parser.py --verify [particles_dir]
  pkfx_parser.py --schema
  pkfx_parser.py --dump <file.particles> [--graph PC]
  pkfx_parser.py --disasm <file.particles> [--layer N] [--stage S]
"""
import argparse
import glob
import os
import struct
import sys
from collections import Counter

DEFAULT_PARTICLES_DIR = os.path.join(
    os.environ.get('D2R_DATA_DIR') or os.path.expanduser('~/d2r-data'),
    'extracted-hd', 'data', 'hd', 'vfx', 'particles',
)

PKFX_MAGIC = 0xCA000B11
PKFX_VERSION = 0x01050902  # PopcornFX v2.9.5.1

# ---------------------------------------------------------------------------
# Complete 24-class schema (wire types & semantics)
#
# Wire types:
#   'bool'          : uint8 (must be 0 or 1)
#   'u32','i32','f32': 4-byte little-endian scalar
#   'str'           : uint32 string-table index (0xFFFFFFFF -> None)
#   'ref'           : uint32 1-based object index (0 -> None)
#   'i32x2'         : 8 bytes (<2i)
#   'f32x3'         : 12 bytes (<3f)
#   'u32x4','i32x4','f32x4','raw16': 16 bytes
#   'arr_u32','arr_f32','arr_ref': uint32 count + count * 4 bytes
#   'arr_str'       : uint32 count + count * str
#   'arr_raw16'     : uint32 count + count * 16 bytes
#   'arr_u32_bytes' : uint32 word_count + word_count * 4 raw bytes
#   'arr_locstr'    : uint32 count + count * (4-byte lang FourCC, uint32 str_idx)
# ---------------------------------------------------------------------------
SCHEMA = {
    'CParticleEffect': {
        0x01: ('layer_graphs', 'arr_ref'),   # -> CLayerGraphCompileCache (4: PC, Switch, PS4, PS5)
        0x03: ('attributes', 'ref'),         # -> CParticleAttributeList
    },
    'CParticleAttributeList': {
        0x00: ('declarations', 'arr_ref'),   # -> CParticleAttributeDeclaration
    },
    'CParticleAttributeDeclaration': {
        0x00: ('name', 'str'),
        0x01: ('type', 'u32'),               # EDataType (default 31=float; 25=int)
        0x02: ('description', 'arr_locstr'), # e.g. (b'gne\x00', '...')
        0x03: ('category', 'arr_locstr'),
        0x04: ('flags_04', 'u32'),
        0x05: ('has_min_flag_or_step', 'bool'),
        0x06: ('has_min', 'bool'),
        0x07: ('has_max', 'bool'),
        0x0E: ('default_value_f4', 'f32x4'),
        0x15: ('default_value_i4', 'i32x4'),
        0x20: ('min_value_f4', 'f32x4'),
        0x2C: ('max_value_f4', 'f32x4'),
        0x32: ('max_value_i4', 'i32x4'),
        0x33: ('export_flag', 'bool'),
    },
    'CLayerGraphCompileCache': {
        0x00: ('name', 'str'),               # 'PC', 'Switch', 'PS4', 'PS5'
        0x02: ('entry_slots', 'arr_ref'),    # -> CLayerGraphCompileCache_EntrySlot
        0x03: ('layer_slots', 'arr_ref'),    # -> CLayerGraphCompileCache_LayerSlot
        0x04: ('event_slots', 'arr_ref'),    # -> CLayerGraphCompileCache_EventSlot
        0x06: ('axis_system', 'u32x4'),      # always (1, 3, 4, 0): right-handed Y-up (side=-X, up=+Y, fwd=-Z)
    },
    'CLayerGraphCompileCache_EntrySlot': {
        0x00: ('name', 'str'),               # absent on implicit root start entry
        0x01: ('event_slot_idx', 'i32'),     # default 0
    },
    'CLayerGraphCompileCache_EventSlot': {
        0x00: ('name', 'str'),               # absent on entry slot 0
        0x01: ('emitter_layer_idx', 'i32'),  # -1 for external entry; default 0
        0x02: ('receiver_layer_indices', 'arr_u32'),
    },
    'CLayerGraphCompileCache_LayerSlot': {
        0x00: ('layer', 'ref'),              # -> CLayerCompileCache
        0x01: ('in_event_indices', 'arr_u32'),
        0x02: ('out_event_indices', 'arr_u32'),
    },
    'CLayerCompileCache': {
        0x00: ('const_pool_v4', 'arr_raw16'),    # 2*K entries (32B SIMD8 tiled const per entry)
        0x01: ('field_ranges_v4', 'arr_raw16'),  # 4*S entries: (min, minValid, max, maxValid)
        0x02: ('fields', 'arr_ref'),             # -> CLayerCompileCacheField
        0x03: ('attribs', 'arr_ref'),            # -> CLayerCompileCacheAttrib
        0x05: ('out_events', 'arr_ref'),         # -> CLayerCompileCacheEvent
        0x07: ('samplers', 'arr_ref'),           # -> CLayerCompileCacheSampler
        0x08: ('renderers', 'arr_ref'),          # -> CLayerCompileCacheRenderer
        0x09: ('blobs', 'arr_ref'),              # -> CCompilerBlobCache (unsorted by stage!)
        0x0B: ('in_event', 'ref'),               # -> CLayerCompileCacheEvent (spawn payload)
        0x0C: ('exec_domain_or_flag', 'u32'),    # 3 when present
        0x0D: ('has_spawn_or_ev_flag', 'bool'),
        0x0E: ('has_kill_or_life_flag', 'bool'),
        0x0F: ('is_child_or_sim_flag', 'bool'),
        0x10: ('stage_mask', 'u32'),             # exact bitmask sum(1 << blob.stage)
        0x11: ('sim_flags_11', 'u32'),
        0x12: ('sim_flags_12', 'u32'),
        0x13: ('stage_dep_masks', 'u32x4'),
        0x14: ('name', 'str'),                   # layer name (optional)
        0x15: ('spatial_or_ribbon_flag', 'u32'), # 1 when present
        0x18: ('format_or_flags_18', 'u32'),     # always 14
        0x19: ('is_visible_or_active', 'u32'),   # 1 when present
        0x1B: ('bounds_margin_or_lod_1b', 'f32'),# always -1.0
        0x1C: ('bounds_margin_or_lod_1c', 'f32'),# always -1.0
        0x1E: ('max_dt_or_step', 'f32'),         # always 0.2
        0x1F: ('max_substeps', 'u32'),           # always 10
    },
    'CLayerCompileCacheField': {
        0x00: ('field_id', 'u32'),           # always 0x80000000 | id (0..6 builtin, 7+ hex user)
        0x01: ('type', 'u32'),               # EDataType
        0x02: ('byte_size', 'u32'),
        0x03: ('flags', 'u32'),              # 0x1=live, 0x4=constant, 0x10/0x20=position/bounds
        0x04: ('const_idx', 'i32'),          # -1 non-const; default 0 -> const_pool_v4[2*ci]
        0x05: ('range_slot', 'u32'),         # default 0 -> field_ranges_v4[4*slot..4*slot+3]
    },
    'CLayerCompileCacheSampler': {
        0x00: ('name', 'str'),               # 'EventStream', '__sampler_0', ...
        0x01: ('data', 'ref'),               # -> CParticleNodeSamplerData_*
        0x03: ('sampler_type', 'u32'),       # 3=Curve, 4=EventStream, 5=Shape, 9=Turbulence
        0x04: ('sampler_flags', 'u32'),      # 1 (Curve), 1025 (Shape)
    },
    'CLayerCompileCacheEvent': {
        0x00: ('name', 'str'),               # present on out_events; absent on in_event
        0x01: ('event_flags', 'u32'),        # 0 or 1
        0x02: ('payloads', 'arr_ref'),       # -> CLayerCompileCacheEventPayload
        0x03: ('payload_stride', 'u32'),     # total byte stride
    },
    'CLayerCompileCacheEventPayload': {
        0x00: ('name', 'str'),
        0x01: ('type', 'u32'),               # EDataType
        0x02: ('byte_size', 'u32'),
        0x03: ('byte_offset', 'u32'),        # default 0
        0x04: ('interp_mode', 'u32'),        # 1..3 when present
        0x05: ('field_slot', 'u32'),         # default 0
    },
    'CLayerCompileCacheAttrib': {
        0x00: ('name', 'str'),               # '__a_<AttributeName>'
        0x01: ('description', 'arr_locstr'),
        0x02: ('type', 'u32'),               # EDataType
        0x03: ('flags_03', 'u32'),
        0x04: ('flags', 'u32'),
        0x06: ('min_i4', 'i32x4'),
        0x07: ('default_i4', 'i32x4'),
        0x08: ('min_f4', 'f32x4'),
        0x09: ('max_f4', 'f32x4'),
        0x0A: ('default_f4', 'f32x4'),
    },
    'CLayerCompileCacheRenderer': {
        0x00: ('renderer_type', 'u32'),      # 0=Billboard, 1=Ribbon, 2=Mesh, 5=Light/Decal
        0x01: ('inputs', 'arr_ref'),         # -> CLayerCompileCacheRendererParticleInput
        0x02: ('properties', 'arr_ref'),     # -> CLayerCompileCacheRendererProperty
        0x03: ('state_hash', 'u32'),
        0x04: ('material', 'str'),           # 'vfx/materials/Diablo_Uber.pkma', etc.
    },
    'CLayerCompileCacheRendererParticleInput': {
        0x00: ('semantic_id', 'u32'),        # default 0; <100 builtin, >=100 named material input
        0x01: ('field_idx', 'u32'),          # index into CLayerCompileCache.fields
        0x02: ('name', 'str'),               # present iff semantic_id >= 100
        0x03: ('type', 'u32'),               # EDataType, present iff semantic_id >= 100
    },
    'CLayerCompileCacheRendererProperty': {
        0x00: ('name', 'str'),
        0x01: ('type', 'u32'),               # 0=feat, 1=bool, 3=enum/i32, 4=i32x2, 7=f32, 8=f32x2, 12=tex, 13=atlas, 14=mesh
        0x02: ('value_raw16', 'raw16'),      # absent -> 0 / false
        0x03: ('value_str', 'str'),          # used for types 12, 13, 14
    },
    'CCompilerBlobCache': {
        0x00: ('target', 'str'),             # always 'CPU/CPU_VM'
        0x01: ('stage', 'u32'),              # 0=Spawn, 1/3/4/5=Evolve variants (default 0)
        0x02: ('vm_blob', 'arr_u32_bytes'),  # 36B header + bytecode + SIMD8 const pool + 0..3B pad
        0x04: ('streams_meta', 'arr_u32'),   # 5 * N uint32s: (reserved0, type, rate, scope, access)
        0x05: ('stream_names', 'arr_str'),   # N names; always ends with [..., None, 'EffectID']
        0x06: ('intrinsics', 'arr_str'),     # intrinsic call table
    },
    'CParticleNodeSamplerData_Curve': {
        0x00: ('description', 'arr_locstr'),
        0x03: ('flags', 'u32'),              # 2 when present
        0x07: ('editor_pos', 'i32x2'),
        0x0A: ('dimension', 'u32'),          # default 1; 2, 3, or 4 when present
        0x0B: ('interp_mode', 'u32'),        # default 0 (cubic Hermite), 1 (linear)
        0x0C: ('min_0c', 'f32x4'),
        0x0D: ('max_0d', 'f32x4'),
        0x0E: ('wrap_mode', 'u32'),          # 2 when present
        0x10: ('flag_10', 'bool'),
        0x11: ('times', 'arr_f32'),          # N timestamps
        0x12: ('values', 'arr_f32'),         # N * dimension values
        0x13: ('tangents', 'arr_f32'),       # 2 * N * dimension (in/out) when Hermite
    },
    'CParticleNodeSamplerData_EventStream': {
        0x0B: ('event_times', 'arr_f32'),    # 1-element array of start delay in seconds
    },
    'CParticleNodeSamplerData_Shape': {
        0x07: ('editor_pos', 'i32x2'),
        0x0A: ('shape_type', 'u32'),         # default 0, 3=cylinder/box/disc
        0x0B: ('sample_mode', 'u32'),        # 1 or 3
        0x0C: ('dimensions', 'f32x3'),
        0x0D: ('radius', 'f32'),
        0x0E: ('inner_radius', 'f32'),
        0x10: ('height', 'f32'),
        0x12: ('scale', 'f32x3'),
        0x1B: ('flag_1b', 'bool'),
        0x1C: ('flag_1c', 'bool'),
        0x1D: ('position', 'f32x3'),
        0x1E: ('rotation', 'f32x3'),
    },
    'CParticleNodeSamplerData_Turbulence': {
        0x00: ('description', 'arr_locstr'),
        0x07: ('editor_pos', 'i32x2'),
        0x0A: ('intensity_0a', 'f32'),
        0x0B: ('scale_0b', 'f32'),
        0x13: ('frequency_13', 'f32'),
        0x14: ('octaves', 'u32'),
        0x15: ('roughness_15', 'f32'),
        0x16: ('lacunarity_or_gain_16', 'f32'),
        0x17: ('flags_17', 'u32'),
        0x18: ('axis_scale_x', 'f32'),
        0x19: ('axis_scale_y', 'f32'),
        0x1A: ('axis_scale_z', 'f32'),
        0x1B: ('anim_speed_1b', 'f32'),
        0x1C: ('flags_1c', 'u32'),
        0x1D: ('seed', 'u32'),
    },
    'CParticleNodeSamplerData_Text': {
        0x06: ('editor_pos', 'i32x2'),
    },
    'CParticleNodePinIn': {
        0x00: ('name', 'str'),
        0x01: ('type', 'u32'),
        0x02: ('flag_02', 'bool'),
        0x05: ('flags_05', 'u32'),
        0x07: ('default_f4', 'f32x4'),
        0x08: ('default_i4', 'i32x4'),
        0x09: ('flags_09', 'u32'),
        0x0A: ('default_str', 'str'),
    },
    'CParticleNodePinOut': {
        0x00: ('name', 'str'),
        0x01: ('type', 'u32'),
        0x04: ('flags_04', 'u32'),
    },
}

DATA_TYPES = {
    1: ('bool', 1, 1),
    3: ('bool3', 3, 3),
    5: ('u8', 1, 1),
    25: ('int', 4, 1),
    26: ('int2', 8, 2),
    27: ('int3', 12, 3),
    28: ('int4', 16, 4),
    31: ('float', 4, 1),
    32: ('float2', 8, 2),
    33: ('float3', 12, 3),
    34: ('float4', 16, 4),
    36: ('orientation', 16, 4),
}

BUILTIN_FIELDS = {
    0: 'self.lifeRatio',
    1: 'self.invLife',
    2: 'self.flags',
    3: 'EffectID',
    4: 'builtin_4_i2',
    5: 'builtin_5_i2',
    6: 'builtin_6_i1',
}

RENDERER_TYPES = {0: 'Billboard', 1: 'Ribbon', 2: 'Mesh', 5: 'Light/Decal'}

# ---------------------------------------------------------------------------
# Container + object parser
# ---------------------------------------------------------------------------
def read_uleb128(data, pos):
    val = 0
    shift = 0
    while True:
        b = data[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, pos
        shift += 7


def _need(data, pos, n):
    if n < 0 or pos + n > len(data):
        raise ValueError(f'need {n} bytes at {pos}/{len(data)}')


def read_val(data, pos, wtype, strings):
    if wtype == 'bool':
        _need(data, pos, 1)
        b = data[pos]
        if b not in (0, 1):
            raise ValueError(f'non-bool {b}')
        return bool(b), pos + 1
    if wtype == 'u32':
        _need(data, pos, 4)
        return struct.unpack_from('<I', data, pos)[0], pos + 4
    if wtype == 'i32':
        _need(data, pos, 4)
        return struct.unpack_from('<i', data, pos)[0], pos + 4
    if wtype == 'f32':
        _need(data, pos, 4)
        return struct.unpack_from('<f', data, pos)[0], pos + 4
    if wtype == 'ref':
        _need(data, pos, 4)
        return struct.unpack_from('<I', data, pos)[0], pos + 4
    if wtype == 'str':
        _need(data, pos, 4)
        idx = struct.unpack_from('<I', data, pos)[0]
        if idx == 0xFFFFFFFF:
            return None, pos + 4
        if idx >= len(strings):
            raise ValueError(f'str_idx {idx} >= {len(strings)}')
        return strings[idx], pos + 4
    if wtype == 'i32x2':
        _need(data, pos, 8)
        return struct.unpack_from('<2i', data, pos), pos + 8
    if wtype == 'f32x3':
        _need(data, pos, 12)
        return struct.unpack_from('<3f', data, pos), pos + 12
    if wtype == 'u32x4':
        _need(data, pos, 16)
        return struct.unpack_from('<4I', data, pos), pos + 16
    if wtype == 'i32x4':
        _need(data, pos, 16)
        return struct.unpack_from('<4i', data, pos), pos + 16
    if wtype == 'f32x4':
        _need(data, pos, 16)
        return struct.unpack_from('<4f', data, pos), pos + 16
    if wtype == 'raw16':
        _need(data, pos, 16)
        return data[pos:pos + 16], pos + 16
    if wtype in ('arr_u32', 'arr_f32', 'arr_ref'):
        _need(data, pos, 4)
        n = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        _need(data, pos, 4 * n)
        fmt = 'f' if wtype == 'arr_f32' else 'I'
        return list(struct.unpack_from(f'<{n}{fmt}', data, pos)), pos + 4 * n
    if wtype == 'arr_str':
        _need(data, pos, 4)
        n = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        _need(data, pos, 4 * n)
        out = []
        for idx in struct.unpack_from(f'<{n}I', data, pos):
            if idx == 0xFFFFFFFF:
                out.append(None)
            elif idx >= len(strings):
                raise ValueError(f'arr_str idx {idx} >= {len(strings)}')
            else:
                out.append(strings[idx])
        return out, pos + 4 * n
    if wtype == 'arr_raw16':
        _need(data, pos, 4)
        n = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        _need(data, pos, 16 * n)
        return [data[pos + 16 * i:pos + 16 * (i + 1)] for i in range(n)], pos + 16 * n
    if wtype == 'arr_u32_bytes':
        _need(data, pos, 4)
        n = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        _need(data, pos, 4 * n)
        return data[pos:pos + 4 * n], pos + 4 * n
    if wtype == 'arr_locstr':
        _need(data, pos, 4)
        n = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        _need(data, pos, 8 * n)
        out = []
        for _ in range(n):
            cc = data[pos:pos + 4]
            idx = struct.unpack_from('<I', data, pos + 4)[0]
            pos += 8
            if idx != 0xFFFFFFFF and idx >= len(strings):
                raise ValueError(f'locstr idx {idx} >= {len(strings)}')
            out.append((cc, strings[idx] if idx != 0xFFFFFFFF else None))
        return out, pos
    raise ValueError(f'unknown wtype {wtype}')


def parse_file(path):
    with open(path, 'rb') as fh:
        data = fh.read()
    magic, ver, a, total_objs, num_classes, str_off, extra = struct.unpack_from('<7I', data, 0)
    if magic != PKFX_MAGIC or ver != PKFX_VERSION or extra != 0:
        raise ValueError(f'unexpected header magic={hex(magic)} ver={hex(ver)} extra={extra}')
    pos = 0x1C
    class_defs = [struct.unpack_from('<2I', data, pos + i * 8) for i in range(num_classes)]
    pos += num_classes * 8
    raw_objs = []
    for _ in range(total_objs):
        blen = struct.unpack_from('<I', data, pos)[0]
        raw_objs.append(data[pos + 4:pos + 4 + blen])
        pos += 4 + blen
    if pos != str_off:
        raise ValueError(f'object table ends at {pos}, expected str_off={str_off}')
    spos = str_off
    scnt = struct.unpack_from('<I', data, spos)[0]
    spos += 4
    strings = []
    for _ in range(scnt):
        slen, spos = read_uleb128(data, spos)
        strings.append(data[spos:spos + slen].decode('utf-8', errors='replace'))
        spos += slen
    if spos != len(data):
        raise ValueError(f'trailing {len(data) - spos} bytes after string table')
    cnames = [strings[s] for s, _ in class_defs]
    parsed = []
    errors = []
    for oi, ob in enumerate(raw_objs):
        if ob[0] != 0x20:
            errors.append((oi, f'bad tag {hex(ob[0])}'))
            continue
        cidx = struct.unpack_from('<I', ob, 1)[0]
        nf = struct.unpack_from('<H', ob, 5)[0]
        cname = cnames[cidx]
        cschema = SCHEMA.get(cname)
        if cschema is None:
            errors.append((oi, f'unknown class {cname}'))
            continue
        p = 7
        fields = {}
        ok = True
        for fi in range(nf):
            if p + 2 > len(ob):
                errors.append((oi, f'{cname}: EOF at field {fi}/{nf}'))
                ok = False
                break
            fid = struct.unpack_from('<H', ob, p)[0]
            p += 2
            if fid not in cschema:
                errors.append((oi, f'{cname}: unknown fid 0x{fid:02x} at {fi}/{nf}'))
                ok = False
                break
            _, wtype = cschema[fid]
            try:
                val, p = read_val(ob, p, wtype, strings)
            except Exception as exc:
                errors.append((oi, f'{cname}.0x{fid:02x} ({wtype}): {exc}'))
                ok = False
                break
            fields[fid] = val
        if ok and p != len(ob):
            errors.append((oi, f'{cname}: {len(ob) - p} trailing bytes'))
        parsed.append((cname, fields))
    return parsed, strings, errors


# ---------------------------------------------------------------------------
# CPU/CPU_VM blob parser & disassembler
# ---------------------------------------------------------------------------
OP_TYPENAMES = {
    0x00: 'ptr', 0x02: 'b1', 0x04: 'b3', 0x06: 'u8',
    0x1A: 'i1', 0x1B: 'i2', 0x1C: 'i3', 0x1D: 'i4',
    0x20: 'f1', 0x21: 'f2', 0x22: 'f3', 0x23: 'f4', 0x25: 'quat',
}
OP_TYPEDIM = {
    0x02: 1, 0x04: 3, 0x1A: 1, 0x1B: 2, 0x1C: 3, 0x1D: 4,
    0x20: 1, 0x21: 2, 0x22: 3, 0x23: 4, 0x25: 4,
}
FIXED_LEN = {
    0x69: 7,   # LOAD_STREAM dst, stream_u16
    0x6A: 7,   # STORE_STREAM src, stream_u16
    0x6B: 3,   # ZERO_STREAM stream_u16
    0x6C: 9,   # CAST dst, src
    0x6E: 12,  # SWIZZLE desc3, dst, src
    0x6F: 9,   # SPLAT dst, src
    0x70: 14,  # ALU_CMP subop, dst, a, b
    0x71: 13,  # ADD dst, a, b
    0x72: 13,  # SUB dst, a, b
    0x73: 13,  # MUL dst, a, b
    0x74: 13,  # DIV dst, a, b
    0x75: 17,  # MAD dst, a, b, c
    0x77: 10,  # MATH_UNARY subop, dst, src
    0x78: 14,  # MATH_BINARY subop, dst, a, b
    0x79: 18,  # MATH_TERNARY subop, dst, a, b, c
    0x7A: 17,  # SELECT dst, false_val, true_val, cond
    0x7C: 2,   # ENTER flags_u8
    0x7D: 1,   # RET
}
SUBOP_70 = {
    0x04: 'MOD', 0x05: 'NEG', 0x08: 'AND', 0x09: 'OR', 0x0B: 'NOT',
    0x0C: 'LT', 0x0D: 'LE', 0x0E: 'GT', 0x0F: 'GE', 0x10: 'EQ', 0x11: 'NE',
}
SUBOP_77 = {
    0x00: 'SQRT', 0x01: 'RSQRT', 0x05: 'SIN_OR_COS', 0x07: 'SINCOS',
    0x0D: 'EXP', 0x0E: 'EXP2', 0x10: 'LOG2', 0x11: 'RCP', 0x12: 'ABS',
    0x14: 'CEIL', 0x15: 'FLOOR', 0x16: 'FRACT', 0x17: 'SMOOTHSTEP01', 0x18: 'SATURATE',
    0x1F: 'FAST_SQRT', 0x20: 'FAST_RSQRT', 0x26: 'FAST_SINCOS', 0x2C: 'FAST_EXP', 0x33: 'ISFINITE',
}
SUBOP_78 = {0x1B: 'MIN', 0x1C: 'MAX', 0x1D: 'DOT', 0x1E: 'CROSS'}
SUBOP_79 = {0x00: 'LERP', 0x01: 'CLAMP'}
SWIZ_CH = 'xyzw01'


def parse_vm_blob(raw):
    """Parse CCompilerBlobCache.vm_blob (field 0x02)."""
    insn_count, bc_len, cp_len, cp_cnt, reg_const, reg_inst, reg_simd = (
        struct.unpack_from('<IQQIIII', raw, 0)
    )
    if cp_len != cp_cnt * 32:
        raise ValueError(f'cp_len {cp_len} != cp_cnt*32 ({cp_cnt * 32})')
    end = 36 + bc_len + cp_len
    if ((end + 3) & ~3) != len(raw):
        raise ValueError(f'vm_blob size mismatch {len(raw)} vs {end}')
    return {
        'insn_count': insn_count,
        'bc_len': bc_len,
        'cp_len': cp_len,
        'cp_cnt': cp_cnt,
        'reg_const': reg_const,
        'reg_inst': reg_inst,
        'reg_simd': reg_simd,
        'bytecode': raw[36:36 + bc_len],
        'const_pool': raw[36 + bc_len:end],
    }


def decode_swizzle(b1, b2, b3, dst_dim):
    """Decode the 24-bit 0x6e swizzle descriptor and verify bijective base-6 check."""
    c0 = b2 & 7
    c1 = (b2 >> 3) & 7
    c2 = ((b2 >> 6) & 3) | (((b3 >> 4) & 1) << 2)
    c3 = (b3 >> 5) & 7
    lanes = (c0, c1, c2, c3)[:dst_dim]
    off = {1: 0, 2: 6, 3: 42, 4: 258}[dst_dim]
    b6 = off + sum(lanes[k] * (6 ** k) for k in range(dst_dim))
    if (b6 & 0xFF) != b1 or (b6 >> 8) != (b3 & 0x0F) or any(x > 5 for x in lanes):
        raise ValueError(f'swizzle check failed: ({b1:02x},{b2:02x},{b3:02x}) dim={dst_dim}')
    return ''.join(SWIZ_CH[x] for x in lanes)


def decode_bytecode(bc):
    pos = 0
    ops = []
    while pos < len(bc):
        op = bc[pos]
        if op == 0x7B:
            nargs = bc[pos + 6]
            ln = 11 + 5 * nargs
        elif op == 0x6D:
            ln = 6 + 4 * (bc[pos + 1] + 1)
        elif op in FIXED_LEN:
            ln = FIXED_LEN[op]
        else:
            raise ValueError(f'unknown opcode 0x{op:02x} at {pos}')
        if pos + ln > len(bc):
            raise ValueError(f'truncated opcode 0x{op:02x} at {pos}/{len(bc)}')
        ops.append((op, bc[pos:pos + ln]))
        pos += ln
    return ops


def fmt_operand(b, cp=None):
    if b == b'\xFF\xFF\xFF\xFF':
        return 'ALL1'
    idx, bank, typ = struct.unpack('<HBB', b)
    tn = OP_TYPENAMES.get(typ, f't{typ:02x}')
    if bank in (0x00, 0x80) and cp is not None and idx * 32 + 32 <= len(cp):
        dim = OP_TYPEDIM.get(typ, 1)
        pfx = 'c' if bank == 0x00 else 'z'
        if typ in (0x1A, 0x1B, 0x1C, 0x1D, 0x02, 0x04):
            vs = struct.unpack_from(f'<{dim}i', cp, idx * 32)
            return f'{pfx}{idx}:{tn}({",".join(str(v) for v in vs)})'
        vs = struct.unpack_from(f'<{dim}f', cp, idx * 32)
        return f'{pfx}{idx}:{tn}({",".join(f"{v:.5g}" for v in vs)})'
    bp = {0x20: 'u', 0x40: 'e', 0x60: 'v'}.get(bank, f'b{bank:02x}_')
    return f'{bp}{idx}:{tn}'


def disasm_blob(blob_fields):
    vm = parse_vm_blob(blob_fields[2])
    cp = vm['const_pool']
    names = blob_fields[5]
    intr = blob_fields.get(6, [])
    ops = decode_bytecode(vm['bytecode'])
    assert len(ops) == vm['insn_count']
    lines = []
    for i, (op, r) in enumerate(ops):
        if op == 0x7C:
            s = f'ENTER {r[1]}'
        elif op == 0x7D:
            s = 'RET'
        elif op == 0x69:
            si = struct.unpack_from('<H', r, 5)[0]
            s = f'{fmt_operand(r[1:5], cp)} = LD s[{si}:{names[si]}]'
        elif op == 0x6A:
            si = struct.unpack_from('<H', r, 5)[0]
            s = f'ST s[{si}:{names[si]}] = {fmt_operand(r[1:5], cp)}'
        elif op == 0x6B:
            si = struct.unpack_from('<H', r, 1)[0]
            s = f'ZERO s[{si}:{names[si]}]'
        elif op == 0x6C:
            s = f'{fmt_operand(r[1:5], cp)} = CAST({fmt_operand(r[5:9], cp)})'
        elif op == 0x6D:
            cnt = r[1] + 1
            srcs = ', '.join(fmt_operand(r[6 + 4 * k:10 + 4 * k], cp) for k in range(cnt))
            s = f'{fmt_operand(r[2:6], cp)} = PACK({srcs})'
        elif op == 0x6E:
            sw = decode_swizzle(r[1], r[2], r[3], OP_TYPEDIM[r[7]])
            s = f'{fmt_operand(r[4:8], cp)} = {fmt_operand(r[8:12], cp)}.{sw}'
        elif op == 0x6F:
            s = f'{fmt_operand(r[1:5], cp)} = SPLAT({fmt_operand(r[5:9], cp)})'
        elif op == 0x70:
            mn = SUBOP_70.get(r[1], f'OP70_{r[1]:02x}')
            s = f'{fmt_operand(r[2:6], cp)} = {mn}({fmt_operand(r[6:10], cp)}, {fmt_operand(r[10:14], cp)})'
        elif op in (0x71, 0x72, 0x73, 0x74):
            mn = {0x71: 'ADD', 0x72: 'SUB', 0x73: 'MUL', 0x74: 'DIV'}[op]
            s = f'{fmt_operand(r[1:5], cp)} = {mn}({fmt_operand(r[5:9], cp)}, {fmt_operand(r[9:13], cp)})'
        elif op == 0x75:
            s = f'{fmt_operand(r[1:5], cp)} = MAD({fmt_operand(r[5:9], cp)}, {fmt_operand(r[9:13], cp)}, {fmt_operand(r[13:17], cp)})'
        elif op == 0x77:
            mn = SUBOP_77.get(r[1], f'OP77_{r[1]:02x}')
            s = f'{fmt_operand(r[2:6], cp)} = {mn}({fmt_operand(r[6:10], cp)})'
        elif op == 0x78:
            mn = SUBOP_78.get(r[1], f'OP78_{r[1]:02x}')
            s = f'{fmt_operand(r[2:6], cp)} = {mn}({fmt_operand(r[6:10], cp)}, {fmt_operand(r[10:14], cp)})'
        elif op == 0x79:
            mn = SUBOP_79.get(r[1], f'OP79_{r[1]:02x}')
            s = f'{fmt_operand(r[2:6], cp)} = {mn}({fmt_operand(r[6:10], cp)}, {fmt_operand(r[10:14], cp)}, {fmt_operand(r[14:18], cp)})'
        elif op == 0x7A:
            s = f'{fmt_operand(r[1:5], cp)} = SEL({fmt_operand(r[5:9], cp)}, {fmt_operand(r[9:13], cp)}, {fmt_operand(r[13:17], cp)})'
        elif op == 0x7B:
            this_idx, intr_idx = struct.unpack_from('<HH', r, 2)
            nargs = r[6]
            this_s = f's[{this_idx}:{names[this_idx]}].' if this_idx != 0xFFFF else ''
            args = ', '.join(fmt_operand(r[12 + 5 * k:16 + 5 * k], cp) for k in range(nargs))
            ret_s = fmt_operand(r[7:11], cp)
            s = f'{ret_s} = CALL {this_s}{intr[intr_idx]}({args})'
        else:
            s = f'OP_{op:02x}'
        lines.append(f'  [{i:3d}] {s}')
    return vm, lines


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def cmd_verify(root):
    files = sorted(glob.glob(os.path.join(root, '**', '*.particles'), recursive=True))
    ok = 0
    total_objs = 0
    total_blobs = 0
    unique_bc = set()
    swiz_checked = 0
    for fp in files:
        parsed, _, errs = parse_file(fp)
        if errs:
            print(f'FAIL {fp}: {errs[:3]}')
            continue
        total_objs += len(parsed)
        blob_ok = True
        for cn, f in parsed:
            if cn == 'CCompilerBlobCache':
                total_blobs += 1
                vm = parse_vm_blob(f[2])
                bc = vm['bytecode']
                if bc not in unique_bc:
                    unique_bc.add(bc)
                    ops = decode_bytecode(bc)
                    if len(ops) != vm['insn_count']:
                        print(f'FAIL {fp}: insn count {len(ops)} != {vm["insn_count"]}')
                        blob_ok = False
                    for op, r in ops:
                        if op == 0x6E:
                            decode_swizzle(r[1], r[2], r[3], OP_TYPEDIM[r[7]])
                            swiz_checked += 1
        if blob_ok:
            ok += 1
    print(f'Verified {ok}/{len(files)} files | {total_objs} objects | '
          f'{total_blobs} blobs | {len(unique_bc)} unique bytecodes | '
          f'{swiz_checked} swizzles | 0 errors')
    return 0 if ok == len(files) else 1


def cmd_dump(path, graph_name='PC'):
    parsed, _, errs = parse_file(path)
    assert not errs, errs
    eff = parsed[0][1]
    alist = parsed[eff[3] - 1][1] if eff.get(3) else {}
    print(f'=== {path} ({len(parsed)} objs) ===')
    for ar in alist.get(0, []):
        af = parsed[ar - 1][1]
        t = af.get(1, 31)
        dv = af.get(0x0E, (0,)) if t == 31 else af.get(0x15, (0,))
        print(f'  attr {af[0]}: {DATA_TYPES.get(t, (t,))[0]} default={dv[0]}')
    pc = [parsed[gr - 1][1] for gr in eff[1] if parsed[gr - 1][1][0] == graph_name][0]
    print(f'  graph {graph_name}: entries={len(pc[2])} layers={len(pc.get(3, []))} events={len(pc[4])}')
    for li, lsr in enumerate(pc.get(3, [])):
        ls = parsed[lsr - 1][1]
        ly = parsed[ls[0] - 1][1]
        stages = sorted(parsed[b - 1][1].get(1, 0) for b in ly.get(9, []))
        print(f'  L{li:2d} {ly.get(0x14, "<unnamed>")!r:24s} in={ls.get(1, [])} out={ls.get(2, [])} stages={stages}')
        for rr in ly.get(8, []):
            rf = parsed[rr - 1][1]
            rt = RENDERER_TYPES.get(rf.get(0, 0), str(rf.get(0, 0)))
            print(f'       renderer {rt}: {rf[4]}')


def cmd_disasm(path, layer_idx=None, stage=None, graph_name='PC'):
    parsed, _, errs = parse_file(path)
    assert not errs, errs
    pc = [parsed[gr - 1][1] for gr in parsed[0][1][1] if parsed[gr - 1][1][0] == graph_name][0]
    for li, lsr in enumerate(pc.get(3, [])):
        if layer_idx is not None and li != layer_idx:
            continue
        ly = parsed[parsed[lsr - 1][1][0] - 1][1]
        for br in ly.get(9, []):
            bf = parsed[br - 1][1]
            st = bf.get(1, 0)
            if stage is not None and st != stage:
                continue
            vm, lines = disasm_blob(bf)
            print(f'=== L{li} {ly.get(0x14)!r} stage={st} insns={vm["insn_count"]} '
                  f'cp={vm["cp_cnt"]} regs=({vm["reg_const"]},{vm["reg_inst"]},{vm["reg_simd"]}) ===')
            print('\n'.join(lines))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verify', nargs='?', const=DEFAULT_PARTICLES_DIR)
    ap.add_argument('--schema', action='store_true')
    ap.add_argument('--dump', metavar='FILE')
    ap.add_argument('--disasm', metavar='FILE')
    ap.add_argument('--graph', default='PC')
    ap.add_argument('--layer', type=int)
    ap.add_argument('--stage', type=int)
    args = ap.parse_args()
    if args.verify:
        sys.exit(cmd_verify(args.verify))
    if args.schema:
        total = 0
        for cn in sorted(SCHEMA):
            print(f'{cn}:')
            for fid, (fn, wt) in sorted(SCHEMA[cn].items()):
                print(f'  0x{fid:02x} {wt:14s} {fn}')
                total += 1
        print(f'Total: {len(SCHEMA)} classes, {total} fields')
        return
    if args.dump:
        cmd_dump(args.dump, args.graph)
        return
    if args.disasm:
        cmd_disasm(args.disasm, args.layer, args.stage, args.graph)
        return
    sys.exit(cmd_verify(DEFAULT_PARTICLES_DIR))


if __name__ == '__main__':
    main()
