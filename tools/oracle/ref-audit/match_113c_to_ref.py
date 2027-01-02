#!/usr/bin/env python3
"""L1 full-graph 1.13c-to-1.14d aligner & client S2C 2-hop TS pipeline scanner.

Local v1.13c native DLLs ($D2_DATA_DIR/*.dll) are the sole authoritative ground
truth. The indexed 1.14d external reference (d2w-ref-index-v1) is strictly a
secondary offline matching aid.

Outputs (under --out-dir, default .cache/ref-audit):
  - match-113c-114d.json  (d2w-ref-match-v1)
  - scmd-0x00-0xb4.json   (d2w-scmd-map-v1)

Exit codes:
  0  Success
  2  Missing input file/DLL, S1 dispatch-table validation failure (>5% null-mask
     mismatch, non-zero tail, or unallowed length mismatch), or s2c-sizes.ts
     cross-check mismatch.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, NoReturn

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from pe_util import (  # noqa: E402
    PeImage,
    collapse_dup_ns,
    disassemble_dll_once,
    extract_x86_features,
    find_function_boundaries,
    find_string_and_assertion_hits,
    is_source_path,
    resolve_dll_path,
    slice_function_insns,
)

CANARY_MODULE = "D2Game"
CANARY_VA = 0x6FCC80C0
PILOT_SUBSYSTEMS = frozenset({"MonAI", "Combat/SUnitDmg"})

DEFAULT_DEPRECATED_MONAI_IDS_113C = frozenset({62, 75, 82, 87, 88, 103, 132})
UNREFERENCED_MONAI_IDS_113C = frozenset({0, 46, 83, 143})

DEFAULT_CLIENT_LAYOUT: dict[str, int | None] = {
    "d2netS2cVa": 0x6FBFA900,
    "d2netCount": 181,
    "d2clientTableVa": 0x6FB8DE60,
    "d2clientCount": 175,
    "sharedNoopVa": 0x6FB5C520,
    "sysJumpTableVa": 0x6FB5D490,
    "sysStartOpcode": 0xAF,
    "sysCount": 6,
}

MAX_S3_ROUNDS = 5
S1_MAX_MISMATCH_RATE = 0.05
CLIENT_ANCHOR_MODULES = ("D2Client", "D2Win", "D2Sound", "D2CMP", "D2gfx", "D2Lang")
_KB_VA_RE = re.compile(r"\b0x([0-9A-Fa-f]{8})\b")
_MSVC_MANGLED_RE = re.compile(r"^\?([A-Za-z_][A-Za-z0-9_]*)@")
CONFIDENCE_TIERS = ("exact", "high", "medium", "ambiguous", "unmatched")
HANDLER_KINDS = ("direct", "unit", "noop", "null", "system")

DEPRECATED_MONAI_RE = re.compile(
    r"DEPRECATED_MONAI_IDS_113C\s*(?::[^=]+)?=\s*\[([^\]]+)\]"
)

KNOWN_113D_114D_RE = re.compile(
    r"(?:aura|merc.*aura|dupe|ignorelist|warden|crash[-_]?report|"
    r"save[-_]?path|render(?:er|ing)|d2gfx|glide)",
    re.IGNORECASE,
)

# S5 normalized identifier tokenization
_LEADING_PREFIX_RE = re.compile(
    r"^(?:"
    r"D2Game_sub_|D2Common_sub_|sub_|"
    r"MONAI_|AIBAAL_|AI_|MONUMOD_|MONMODE_|MONSTER_|MONTYPE_|"
    r"MONSTATS2_|MONSTATS_|SUNITDMG_|SUNIT_|SKILLS_|SKILL_|STATES_|"
    r"PLAYER_|ITEMS_|ITEM_|MISSILE_|OBJECTS_|QUESTS_|UNITS_|UNIT_|"
    r"GAME_|EVENT_|DRLG_|SEED_|STORM_|"
    r"SrvDoFunc|SrvStFunc|SrvPrgFunc|SrvDo_|SrvSt_|PSpell\d*|"
    r"Monumod|Monmode|Think|Init"
    r")",
    re.IGNORECASE,
)
_TRAILING_SUFFIX_RE = re.compile(
    r"(?:_113c|113c|_6F[0-9A-Fa-f]{6}|_[0-9A-Fa-f]{8}|Callback|MemPort)+$",
    re.IGNORECASE,
)
_CAMEL_SPLIT_1 = re.compile(r"([a-z0-9])([A-Z])")
_CAMEL_SPLIT_2 = re.compile(r"([A-Z]+)([A-Z][a-z])")
_NAME_STOPWORDS = frozenset(
    {
        "func",
        "unit",
        "game",
        "get",
        "set",
        "the",
        "and",
        "for",
        "with",
        "from",
        "data",
        "param",
        "info",
        "sub",
        "113c",
        "callback",
        "think",
        "init",
        "memport",
        "d2game",
        "d2common",
    }
)

# Client S2C TypeScript scanning regexes
_S2C_HANDLER_ROW_RE = re.compile(
    r"\{\s*opcode:\s*0x([0-9a-fA-F]+)\s*,\s*"
    r"handlerVa:\s*0x([0-9a-fA-F]+)\s*,\s*"
    r"expectedSize:\s*(-?(?:0x[0-9a-fA-F]+|\d+))\s*,\s*"
    r"unitHandlerVa:\s*0x([0-9a-fA-F]+)\s*,?\s*\}"
)
_S2C_IMPORT_RE = re.compile(
    r"\bimport\s*\{([^}]*)\}\s*from\s*['\"]\./s2c/([^'\"]+?)(?:\.ts)?['\"]"
)
_TYPE_LIT_RE = re.compile(r"\btype\s*:\s*['\"]([A-Za-z0-9_]+)['\"]")
_RETURN_CALL_RE = re.compile(r"\breturn\s+([A-Za-z_]\w*)\s*\(")
_CASE_EVENT_RE = re.compile(r"\bcase\s+['\"]([A-Za-z0-9_]+)['\"]\s*:")
_DOT_TYPE_EQ_RE = re.compile(r"\.type\s*===\s*['\"]([A-Za-z0-9_]+)['\"]")
_DOT_OPCODE_EQ_RE = re.compile(r"\.opcode\s*===\s*(0x[0-9a-fA-F]+|\d+)\b")
_CASE_OPCODE_RE = re.compile(r"\bcase\s+(0x[0-9a-fA-F]+|\d+)\s*:")
_TYPE_LITERAL_PRECEDERS = frozenset(
    {":", "&", "|", "=>", "<", ",", "?", "(", "=", "extends", "readonly", "keyof"}
)


def fail(msg: str) -> NoReturn:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(2)


def parse_va(value: int | str) -> int:
    """Parse an integer or hex/decimal string VA safely."""
    if isinstance(value, bool):
        raise ValueError(f"invalid VA boolean: {value!r}")
    if isinstance(value, str):
        return int(value.strip(), 0)
    return int(value)


def fmt_va(va: int) -> str:
    return f"0x{va:08X}"


def fmt_ref_lines(fn: dict[str, Any] | None) -> list[int] | None:
    if fn is None:
        return None
    start = fn.get("startLine")
    end = fn.get("endLine")
    if start is None or end is None:
        return None
    return [int(start), int(end)]


def load_json_required(path: Path, label: str) -> Any:
    if not path.is_file():
        fail(f"missing {label}: {path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"failed to read {label} ({path}): {exc}")


def write_json_deterministic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    path.write_text(text, encoding="utf-8")


def parse_edge_key(raw: str) -> tuple[str, int] | None:
    if ":" not in raw:
        return None
    mod, addr = raw.split(":", 1)
    addr = addr.strip()
    try:
        va_int = int(addr, 16)
    except ValueError:
        return None
    return (mod.strip().lower(), va_int)


def load_deprecated_monai_ids(repo_root: Path) -> frozenset[int]:
    path = repo_root / "tools" / "oracle" / "report-parity-metrics.ts"
    if not path.is_file():
        return DEFAULT_DEPRECATED_MONAI_IDS_113C
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        fail(f"failed to read {path}: {exc}")
    match = DEPRECATED_MONAI_RE.search(text)
    if match is None:
        fail(f"DEPRECATED_MONAI_IDS_113C regex did not match in {path}")
    ids = [int(tok) for tok in re.findall(r"\d+", match.group(1))]
    if not ids:
        fail(f"DEPRECATED_MONAI_IDS_113C parsed empty list in {path}")
    return frozenset(ids)


def strip_identifier_affixes(raw: str) -> str:
    s = raw.strip()
    if "::" in s:
        s = s.rsplit("::", 1)[-1]
    prev = None
    while s and s != prev:
        prev = s
        cand = _TRAILING_SUFFIX_RE.sub("", s)
        if cand:
            s = cand
        cand = _LEADING_PREFIX_RE.sub("", s)
        if cand:
            s = cand
    return s.strip("_")


def tokenize_name(raw: str) -> tuple[str, frozenset[str]]:
    stripped = strip_identifier_affixes(raw)
    if not stripped:
        return ("", frozenset())
    expanded = _CAMEL_SPLIT_2.sub(r"\1_\2", stripped)
    expanded = _CAMEL_SPLIT_1.sub(r"\1_\2", expanded)
    parts = [p.lower() for p in re.split(r"[^A-Za-z0-9]+", expanded) if p]
    tokens = frozenset(p for p in parts if len(p) >= 3 and p not in _NAME_STOPWORDS)
    canonical = "".join(parts)
    return (canonical, tokens)


def build_ref_qname_index(
    ref_funcs: dict[str, dict[str, Any]],
) -> tuple[dict[str, dict[str, list[str]]], dict[str, list[str]]]:
    by_mod: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    global_map: dict[str, list[str]] = defaultdict(list)
    for key in sorted(ref_funcs.keys()):
        fn = ref_funcs[key]
        mod = str(fn.get("module", ""))
        raw_qname = str(fn.get("qualifiedName") or "").lstrip(":")
        norm_qname = collapse_dup_ns(raw_qname) if raw_qname else ""
        if not norm_qname:
            ns = collapse_dup_ns(str(fn.get("namespace") or "").lstrip(":"))
            name = str(fn.get("name") or "")
            norm_qname = f"{ns}::{name}" if ns else name
        if norm_qname:
            by_mod[mod][norm_qname].append(key)
            global_map[norm_qname].append(key)
    return by_mod, global_map


def resolve_ref_qname(
    sym: str,
    mod: str,
    qname_by_mod: dict[str, dict[str, list[str]]],
    qname_global: dict[str, list[str]],
    ref_funcs: dict[str, dict[str, Any]],
    *,
    require_unique: bool = True,
) -> str | None:
    if not sym:
        return None
    if sym in ref_funcs:
        fn_mod = str(ref_funcs[sym].get("module", ""))
        if not mod or fn_mod == mod:
            return sym
    norm = collapse_dup_ns(sym.strip().lstrip(":"))
    hits = qname_by_mod.get(mod, {}).get(norm, [])
    if len(hits) == 1:
        return hits[0]
    if hits and not require_unique:
        return hits[0]
    if not require_unique:
        ghits = qname_global.get(norm, [])
        if ghits:
            return ghits[0]
    return None


def _get_ref_row_field(row: dict[str, Any], offset: int) -> str | None:
    fields = row.get("fields")
    if not isinstance(fields, dict):
        return None
    val = fields.get(str(offset))
    if val is None:
        val = fields.get(offset)
    if val is None or val == "":
        return None
    return str(val)


def _record_ai_table_slots(
    tbl_name: str,
    tbl_mod: str,
    rows_113: list[dict[int, int]],
    ptr_offsets: list[int],
    manifest_lookup: dict[tuple[str, int], str],
    monai_slots: dict[str, set[int]],
    hireai_slots: dict[str, set[int]],
) -> None:
    if tbl_name == "gpMonsterAiFunctionTable":
        dest = monai_slots
    elif tbl_name == "gpHirelingAndPetAiFunctionTable":
        dest = hireai_slots
    else:
        return
    mod_l = tbl_mod.lower()
    for idx, row in enumerate(rows_113):
        for off in ptr_offsets:
            va = row.get(off, 0)
            if va:
                mkey = manifest_lookup.get((mod_l, va))
                if mkey is not None:
                    dest[mkey].add(idx)


def _open_pe(
    mod: str,
    pe_cache: dict[str, tuple[Path, str, PeImage]],
    dll_filenames: dict[str, str],
    d2_data_dir: Path,
) -> tuple[Path, str, PeImage]:
    if mod in pe_cache:
        return pe_cache[mod]
    dll_name = dll_filenames.get(mod, f"{mod}.dll")
    try:
        dll_path = resolve_dll_path(d2_data_dir, dll_name)
    except FileNotFoundError as exc:
        fail(f"missing DLL for module {mod} ({dll_name}): {exc}")
    try:
        pe = PeImage(dll_path)
    except (OSError, ValueError) as exc:
        fail(f"failed to parse PE {dll_path}: {exc}")
    item = (dll_path, dll_name, pe)
    pe_cache[mod] = item
    return item


# ---------------------------------------------------------------------------
# Track 2: Server 5-Signal Full-Graph Alignment
# ---------------------------------------------------------------------------


def run_server_match(
    ref_index: dict[str, Any],
    d2_data_dir: Path,
    repo_root: Path,
    out_dir: Path,
    scope: str,
    no_disasm_cache: bool,
    dll_filenames: dict[str, str],
    s3_rounds: int = MAX_S3_ROUNDS,
) -> dict[str, Any]:
    manifest_path = repo_root / "tools" / "oracle" / "callgraph" / "manifest-113c.json"
    dt_path = repo_root / "tools" / "oracle" / "callgraph" / "dispatch-tables-113c.json"
    unreached_path = (
        repo_root / "docs" / "oracle" / "k6-coverage" / "scenario-unreached.json"
    )

    manifest = load_json_required(manifest_path, "manifest-113c.json")
    dt_json = load_json_required(dt_path, "dispatch-tables-113c.json")
    if unreached_path.is_file():
        unreached_json = load_json_required(unreached_path, "scenario-unreached.json")
    elif scope == "pilot":
        fail(f"missing scenario-unreached.json: {unreached_path}")
    else:
        print(
            f"WARNING: scenario-unreached.json not found at {unreached_path}; "
            "continuing with empty unreached set under --scope all",
            file=sys.stderr,
        )
        unreached_json = {"entries": []}

    deprecated_monai_ids = load_deprecated_monai_ids(repo_root)

    manifest_funcs_raw = manifest.get("functions")
    if not isinstance(manifest_funcs_raw, list):
        fail(f"manifest-113c.json missing 'functions' list: {manifest_path}")

    # Index manifest functions
    mfuncs: dict[str, dict[str, Any]] = {}
    manifest_lookup: dict[tuple[str, int], str] = {}
    mod_113: dict[str, list[str]] = defaultdict(list)
    mod_of: dict[str, str] = {}
    va_of: dict[str, int] = {}

    for item in manifest_funcs_raw:
        mod = str(item["module"])
        va_int = parse_va(item["va"])
        key = f"{mod}:{va_int:08X}"
        mfuncs[key] = item
        manifest_lookup[(mod.lower(), va_int)] = key
        mod_113[mod].append(key)
        mod_of[key] = mod
        va_of[key] = va_int

    for mod in mod_113:
        mod_113[mod].sort()

    # Build normalized 1.13c call graph (keeping cross-module edges, stripping self-edges,
    # and symmetrizing callers/callees so either side populated works consistently).
    callers_113: dict[str, set[str]] = {k: set() for k in mfuncs}
    callees_113: dict[str, set[str]] = {k: set() for k in mfuncs}
    for key, item in mfuncs.items():
        for raw_c in item.get("callers") or []:
            parsed = parse_edge_key(str(raw_c))
            if parsed is None:
                continue
            ck = manifest_lookup.get(parsed)
            if ck is not None and ck != key:
                callers_113[key].add(ck)
                callees_113[ck].add(key)
        for raw_c in item.get("callees") or []:
            parsed = parse_edge_key(str(raw_c))
            if parsed is None:
                continue
            ck = manifest_lookup.get(parsed)
            if ck is not None and ck != key:
                callees_113[key].add(ck)
                callers_113[ck].add(key)

    # Index unreached metadata
    unreached_by_key: dict[str, dict[str, Any]] = {}
    for entry in unreached_json.get("entries") or []:
        mod = str(entry.get("module", ""))
        try:
            va_int = parse_va(entry["va"])
        except (KeyError, ValueError):
            continue
        mk = manifest_lookup.get((mod.lower(), va_int))
        if mk is not None:
            unreached_by_key[mk] = entry

    # Index reference functions and call + callback graph
    ref_funcs: dict[str, dict[str, Any]] = ref_index.get("functions") or {}
    qname_by_mod, qname_global = build_ref_qname_index(ref_funcs)
    ref_by_mod: dict[str, list[str]] = defaultdict(list)
    ref_mod: dict[str, str] = {}
    out_ref: dict[str, set[str]] = {}
    in_ref: dict[str, set[str]] = defaultdict(set)

    for rkey in sorted(ref_funcs.keys()):
        rfn = ref_funcs[rkey]
        rmod = str(rfn.get("module", ""))
        ref_by_mod[rmod].append(rkey)
        ref_mod[rkey] = rmod
        outs = (
            set(rfn.get("calledFunctions") or [])
            | set(rfn.get("referencedFunctions") or [])
        )
        outs.discard(rkey)
        out_ref[rkey] = outs
        for tgt in outs:
            if tgt in ref_funcs:
                in_ref[tgt].add(rkey)
    for rkey in ref_funcs:
        in_ref.setdefault(rkey, set())

    # Lazy PE cache (load only needed modules)
    pe_cache: dict[str, tuple[Path, str, PeImage]] = {}
    manifest_modules = sorted(mod_113.keys())
    for mod in manifest_modules:
        _open_pe(mod, pe_cache, dll_filenames, d2_data_dir)

    # Index 1.13c dispatchTables (top-level key is "dispatchTables")
    raw_dt_list = dt_json.get("dispatchTables")
    if not isinstance(raw_dt_list, list):
        fail(f"dispatch-tables-113c.json missing 'dispatchTables' list: {dt_path}")
    json_tables: dict[str, dict[str, Any]] = {}
    for tbl in raw_dt_list:
        if isinstance(tbl, dict) and tbl.get("name"):
            json_tables[str(tbl["name"])] = tbl

    # Anchor state
    anchor: dict[str, str] = {}
    anchor_score: dict[str, int] = {}
    anchor_conf: dict[str, str] = {}
    anchor_signals: dict[str, list[str]] = {}
    anchored_refs: set[str] = set()

    # ------------------------------------------------------------------
    # S1: Dispatch table 1:1 slot matching (fail-closed validation)
    # ------------------------------------------------------------------
    monai_slots: dict[str, set[int]] = defaultdict(set)
    hireai_slots: dict[str, set[int]] = defaultdict(set)
    read_ai_tables: set[str] = set()
    s1_tables_summary: dict[str, dict[str, int]] = {}
    s1_hits: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))

    ref_dispatch_tables: dict[str, dict[str, Any]] = (
        ref_index.get("dispatchTables") or {}
    )
    for tbl_name in sorted(ref_dispatch_tables.keys()):
        if tbl_name not in json_tables:
            continue
        ref_tbl = ref_dispatch_tables[tbl_name]
        jtbl = json_tables[tbl_name]
        tbl_mod = str(jtbl.get("module") or "D2Game")
        ref_tbl_mod = ref_tbl.get("module")
        if ref_tbl_mod is not None and str(ref_tbl_mod).lower() != tbl_mod.lower():
            fail(
                f"S1 table {tbl_name}: module mismatch json={tbl_mod!r} vs ref={ref_tbl_mod!r}"
            )
        # Keep module loading strictly lazy: skip tables whose DLL is absent from manifest.
        if tbl_mod not in mod_113 and tbl_mod not in pe_cache:
            continue

        try:
            base_raw = (
                ref_tbl["baseAddressOverride"]
                if ref_tbl.get("baseAddressOverride") is not None
                else jtbl["baseAddress"]
            )
            base_va = parse_va(base_raw)
            count_113c = (
                int(ref_tbl["countOverride"])
                if ref_tbl.get("countOverride") is not None
                else int(jtbl["count"])
            )
            stride = int(jtbl["stride"])
        except (KeyError, TypeError, ValueError) as exc:
            fail(f"S1 table {tbl_name}: invalid metadata: {exc}")

        if ref_tbl.get("pointerOffsets") is not None:
            raw_offs = ref_tbl["pointerOffsets"]
        elif ref_tbl.get("fieldOffsets") is not None:
            raw_offs = ref_tbl["fieldOffsets"]
        else:
            raw_offs = jtbl.get("pointerOffsets")
        if not raw_offs:
            fail(f"S1 table {tbl_name}: empty pointerOffsets")
        ptr_offsets = [int(o) for o in raw_offs]
        prefix_ok = bool(ref_tbl.get("prefixMatchWithZeroTail", False))

        _, _, pe = _open_pe(tbl_mod, pe_cache, dll_filenames, d2_data_dir)
        try:
            rows_113 = pe.read_dispatch_table(base_va, stride, count_113c, ptr_offsets)
        except ValueError as exc:
            fail(f"S1 table {tbl_name}: PE read error at {fmt_va(base_va)}: {exc}")

        if tbl_name in (
            "gpMonsterAiFunctionTable",
            "gpHirelingAndPetAiFunctionTable",
        ):
            _record_ai_table_slots(
                tbl_name,
                tbl_mod,
                rows_113,
                ptr_offsets,
                manifest_lookup,
                monai_slots,
                hireai_slots,
            )
            read_ai_tables.add(tbl_name)

        ref_rows: list[dict[str, Any]] = list(ref_tbl.get("rows") or [])
        count_ref = len(ref_rows)
        overlap = min(count_113c, count_ref)

        tail_non_zero = 0
        if count_113c != count_ref:
            if count_113c > count_ref:
                for i in range(overlap, count_113c):
                    for off in ptr_offsets:
                        if rows_113[i][off] != 0:
                            tail_non_zero += 1
            else:
                for i in range(overlap, count_ref):
                    for off in ptr_offsets:
                        if _get_ref_row_field(ref_rows[i], off) is not None:
                            tail_non_zero += 1
            if not prefix_ok:
                fail(
                    f"S1 table {tbl_name}: length mismatch 113c={count_113c} "
                    f"vs ref={count_ref} (prefixMatchWithZeroTail is false)"
                )
            if tail_non_zero > 0:
                fail(
                    f"S1 table {tbl_name}: {tail_non_zero} non-zero excess tail "
                    f"slot(s) (113c={count_113c}, ref={count_ref})"
                )

        total_slots = overlap * len(ptr_offsets)
        mismatches = 0
        for i in range(overlap):
            r113 = rows_113[i]
            rref = ref_rows[i]
            for off in ptr_offsets:
                has_113 = bool(r113[off])
                has_ref = _get_ref_row_field(rref, off) is not None
                if has_113 != has_ref:
                    mismatches += 1
        if total_slots == 0 or (mismatches / total_slots) > S1_MAX_MISMATCH_RATE:
            rate = (mismatches / total_slots * 100.0) if total_slots else 100.0
            fail(
                f"S1 table {tbl_name}: null-mask mismatch {mismatches}/{total_slots} "
                f"({rate:.2f}% > {S1_MAX_MISMATCH_RATE * 100:.2f}%)"
            )

        s1_tables_summary[tbl_name] = {
            "count113c": count_113c,
            "countRef": count_ref,
            "overlap": overlap,
            "mismatches": mismatches,
            "tailNonZero": tail_non_zero,
        }

        tbl_mod_l = tbl_mod.lower()
        for i in range(overlap):
            r113 = rows_113[i]
            rref = ref_rows[i]
            for off in ptr_offsets:
                va_113 = r113[off]
                sym_ref = _get_ref_row_field(rref, off)
                if not va_113 or not sym_ref:
                    continue
                mkey = manifest_lookup.get((tbl_mod_l, va_113))
                if mkey is None:
                    continue  # Pruned non-manifest VA
                rkey = resolve_ref_qname(
                    sym_ref, tbl_mod, qname_by_mod, qname_global, ref_funcs
                )
                if rkey is None:
                    continue
                sig = f"S1:{tbl_name}[{i}]+{off}"
                sig_list = s1_hits[mkey][rkey]
                if sig not in sig_list:
                    sig_list.append(sig)

    # Also read gpMonsterAiFunctionTable & gpHirelingAndPetAiFunctionTable directly
    # from PE when present in dispatch-tables-113c.json even if omitted from ref_index.
    for ai_tbl in ("gpMonsterAiFunctionTable", "gpHirelingAndPetAiFunctionTable"):
        if ai_tbl in read_ai_tables or ai_tbl not in json_tables:
            continue
        jtbl = json_tables[ai_tbl]
        tbl_mod = str(jtbl.get("module") or "D2Game")
        if tbl_mod not in pe_cache:
            dll_name = dll_filenames.get(tbl_mod, f"{tbl_mod}.dll")
            try:
                resolve_dll_path(d2_data_dir, dll_name)
            except FileNotFoundError:
                continue
        _, _, pe = _open_pe(tbl_mod, pe_cache, dll_filenames, d2_data_dir)
        try:
            base_va = parse_va(jtbl["baseAddress"])
            count_113c = int(jtbl["count"])
            stride = int(jtbl["stride"])
            ptr_offsets = [int(o) for o in jtbl["pointerOffsets"]]
            rows_113 = pe.read_dispatch_table(base_va, stride, count_113c, ptr_offsets)
        except (KeyError, TypeError, ValueError) as exc:
            fail(f"AI slot table {ai_tbl}: PE read error: {exc}")
        _record_ai_table_slots(
            ai_tbl,
            tbl_mod,
            rows_113,
            ptr_offsets,
            manifest_lookup,
            monai_slots,
            hireai_slots,
        )

    s1_conflicts: dict[str, set[str]] = defaultdict(set)
    for mkey in sorted(s1_hits.keys()):
        by_rkey = s1_hits[mkey]
        if len(by_rkey) == 1:
            rkey, sigs = next(iter(by_rkey.items()))
            anchor[mkey] = rkey
            anchor_score[mkey] = 100
            anchor_conf[mkey] = "exact"
            anchor_signals[mkey] = sorted(sigs)
            anchored_refs.add(rkey)
        else:
            print(
                f"WARNING: S1 conflict for {mkey}: {sorted(by_rkey.keys())}",
                file=sys.stderr,
            )
            s1_conflicts[mkey].update(by_rkey.keys())

    # ------------------------------------------------------------------
    # Lazy single-pass disassembly & x86 feature extraction (only manifest modules)
    # ------------------------------------------------------------------
    feats_113: dict[str, dict[str, Any]] = {}
    for mod in manifest_modules:
        dll_path, dll_name, pe = pe_cache[mod]
        cache_path = (
            None if no_disasm_cache else (out_dir / "disasm" / f"{dll_name}.asm")
        )
        try:
            insns = disassemble_dll_once(dll_path, cache_path=cache_path)
        except (OSError, RuntimeError) as exc:
            fail(f"disassembly failed for {dll_path}: {exc}")
        addrs = [a for a, _ in insns]
        for mkey in mod_113[mod]:
            va_int = va_of[mkey]
            size = int(mfuncs[mkey].get("size", 0))
            fn_insns = slice_function_insns(insns, va_int, size, addrs=addrs)
            feats_113[mkey] = extract_x86_features(fn_insns, pe)

    # Pre-normalize ref features for fast S2/S4/S5 scoring
    ref_asserts: dict[str, set[tuple[str, int]]] = {}
    ref_assert_files: dict[str, set[str]] = {}
    ref_strings: dict[str, set[str]] = {}
    ref_consts: dict[str, set[int]] = {}
    ref_has_switch: dict[str, bool] = {}
    ref_line_span: dict[str, int | None] = {}
    ref_name_canon: dict[str, str] = {}
    ref_name_tokens: dict[str, frozenset[str]] = {}

    for mod in manifest_modules:
        for rkey in ref_by_mod.get(mod, []):
            rfn = ref_funcs[rkey]
            aset: set[tuple[str, int]] = set()
            afiles: set[str] = set()
            for pair in rfn.get("sourceAssertions") or []:
                if isinstance(pair, (list, tuple)) and len(pair) == 2:
                    np = str(pair[0]).lower()
                    ln = int(pair[1])
                    aset.add((np, ln))
                    afiles.add(np)
            ref_asserts[rkey] = aset
            ref_assert_files[rkey] = afiles
            sset = {str(s).lower() for s in (rfn.get("strings") or [])}
            ref_strings[rkey] = sset
            cset = {int(c) & 0xFFFFFFFF for c in (rfn.get("constants") or [])}
            ref_consts[rkey] = cset
            ref_has_switch[rkey] = bool(rfn.get("switchCases"))
            rl = fmt_ref_lines(rfn)
            ref_line_span[rkey] = (rl[1] - rl[0] + 1) if rl is not None else None
            canon, toks = tokenize_name(str(rfn.get("name") or ""))
            ref_name_canon[rkey] = canon
            ref_name_tokens[rkey] = toks

    # Pre-normalize 1.13c features
    m_asserts: dict[str, set[tuple[str, int]]] = {}
    m_assert_files: dict[str, set[str]] = {}
    m_strings: dict[str, set[str]] = {}
    m_consts: dict[str, set[int]] = {}
    m_has_switch: dict[str, bool] = {}
    m_name_canons: dict[str, set[str]] = {}
    m_name_tokens: dict[str, frozenset[str]] = {}

    for mkey, f in feats_113.items():
        aset = {(str(p).lower(), int(ln)) for p, ln in (f.get("sourceAssertions") or [])}
        m_asserts[mkey] = aset
        m_assert_files[mkey] = {p for p, _ in aset}
        m_strings[mkey] = {str(s).lower() for s in (f.get("strings") or [])}
        m_consts[mkey] = {int(c) & 0xFFFFFFFF for c in (f.get("constants") or [])}
        m_has_switch[mkey] = int(f.get("switchHintCount") or 0) > 0
        item = mfuncs[mkey]
        c1, t1 = tokenize_name(str(item.get("name") or ""))
        c2, t2 = tokenize_name(str(item.get("tsSymbol") or ""))
        canons = {c for c in (c1, c2) if c}
        m_name_canons[mkey] = canons
        m_name_tokens[mkey] = t1 | t2

    # ------------------------------------------------------------------
    # S2: Unique source assertions & non-source .rdata strings (score=95)
    # ------------------------------------------------------------------
    s2_conflicts: dict[str, set[str]] = defaultdict(set)

    def _run_s2_pass(
        mod: str,
        extract_113: Any,
        extract_ref: Any,
        signal_name: str,
    ) -> None:
        idx_113: dict[Any, list[str]] = defaultdict(list)
        idx_ref: dict[Any, list[str]] = defaultdict(list)
        for u in mod_113[mod]:
            if u in anchor:
                continue
            for feat in extract_113(u):
                idx_113[feat].append(u)
        for r in ref_by_mod.get(mod, []):
            if r in anchored_refs:
                continue
            for feat in extract_ref(r):
                idx_ref[feat].append(r)

        u_to_rs: dict[str, set[str]] = defaultdict(set)
        r_to_us: dict[str, set[str]] = defaultdict(set)
        for feat, us in idx_113.items():
            if len(us) != 1:
                continue
            rs = idx_ref.get(feat)
            if rs is not None and len(rs) == 1:
                u, r = us[0], rs[0]
                u_to_rs[u].add(r)
                r_to_us[r].add(u)

        for u in sorted(u_to_rs.keys()):
            rs = u_to_rs[u]
            if len(rs) == 1:
                r = next(iter(rs))
                if len(r_to_us[r]) == 1:
                    anchor[u] = r
                    anchor_score[u] = 95
                    anchor_conf[u] = "exact"
                    anchor_signals[u] = [signal_name]
                    anchored_refs.add(r)
                    continue
            s2_conflicts[u].update(rs)

    for mod in manifest_modules:
        _run_s2_pass(
            mod,
            lambda u: m_asserts[u],
            lambda r: ref_asserts[r],
            "S2:assert",
        )
        _run_s2_pass(
            mod,
            lambda u: (s for s in m_strings[u] if len(s) >= 6 and not is_source_path(s)),
            lambda r: (
                s for s in ref_strings[r] if len(s) >= 6 and not is_source_path(s)
            ),
            "S2:string",
        )

    # Precompute per-module feature frequencies & inverted indices for S4/S5
    const_freq_ref: dict[str, Counter[int]] = {}
    str_freq_ref: dict[str, Counter[str]] = {}
    assert_freq_ref: dict[str, Counter[tuple[str, int]]] = {}
    rare_const_inv: dict[str, dict[int, list[str]]] = {}
    rare_str_inv: dict[str, dict[str, list[str]]] = {}
    rare_assert_inv: dict[str, dict[tuple[str, int], list[str]]] = {}
    name_tok_inv: dict[str, dict[str, list[str]]] = {}
    name_canon_inv: dict[str, dict[str, list[str]]] = {}

    for mod in manifest_modules:
        cf: Counter[int] = Counter()
        sf: Counter[str] = Counter()
        af: Counter[tuple[str, int]] = Counter()
        cinv: dict[int, list[str]] = defaultdict(list)
        sinv: dict[str, list[str]] = defaultdict(list)
        ainv: dict[tuple[str, int], list[str]] = defaultdict(list)
        tinv: dict[str, list[str]] = defaultdict(list)
        caninv: dict[str, list[str]] = defaultdict(list)

        for r in ref_by_mod.get(mod, []):
            for c in ref_consts[r]:
                cf[c] += 1
                cinv[c].append(r)
            for s in ref_strings[r]:
                if len(s) >= 4:
                    sf[s] += 1
                    sinv[s].append(r)
            for a in ref_asserts[r]:
                af[a] += 1
                ainv[a].append(r)
            for tok in ref_name_tokens[r]:
                tinv[tok].append(r)
            canon = ref_name_canon[r]
            if len(canon) >= 4:
                caninv[canon].append(r)

        const_freq_ref[mod] = cf
        str_freq_ref[mod] = sf
        assert_freq_ref[mod] = af
        rare_const_inv[mod] = {c: rs for c, rs in cinv.items() if len(rs) <= 5}
        rare_str_inv[mod] = {s: rs for s, rs in sinv.items() if len(rs) <= 5}
        rare_assert_inv[mod] = {a: rs for a, rs in ainv.items() if len(rs) <= 5}
        name_tok_inv[mod] = {t: rs for t, rs in tinv.items() if len(rs) <= 40}
        name_canon_inv[mod] = dict(caninv)

    def _compute_s4(
        mod: str, u: str, r: str
    ) -> tuple[int, list[str], bool, int]:
        """Return (s4_bonus [0..25], signals, has_concrete_hit, rare_const_count)."""
        cf = const_freq_ref[mod]
        sf = str_freq_ref[mod]
        af = assert_freq_ref[mod]
        sigs: list[str] = []
        has_concrete = False

        # 1. Shared nontrivial 32-bit constants (0..12)
        shared_consts = m_consts[u] & ref_consts[r]
        const_pts = 0
        rare_consts = 0
        if shared_consts:
            has_concrete = True
            for c in shared_consts:
                freq = cf.get(c, 999)
                if freq <= 3:
                    const_pts += 6
                    rare_consts += 1
                elif freq <= 10:
                    const_pts += 4
                    if freq <= 5:
                        rare_consts += 1
                else:
                    const_pts += 2
            const_pts = min(12, const_pts)
            sigs.append("S4:const")

        # 2. Shared switch hint / switchCases (0..5)
        switch_pts = 0
        if m_has_switch[u] and ref_has_switch[r]:
            switch_pts = 5
            has_concrete = True
            sigs.append("S4:switch")

        # 3. Shared low-frequency (1..5) strings or assertions (0..5)
        str_pts = 0
        shared_asserts = m_asserts[u] & ref_asserts[r]
        if any(1 <= af.get(a, 999) <= 5 for a in shared_asserts):
            str_pts = 5
            has_concrete = True
            sigs.append("S4:assert")
        else:
            shared_strs = m_strings[u] & ref_strings[r]
            if any(
                len(s) >= 4 and not is_source_path(s) and 1 <= sf.get(s, 999) <= 5
                for s in shared_strs
            ):
                str_pts = 5
                has_concrete = True
                sigs.append("S4:str")
            elif m_assert_files[u]:
                r_file_l = str(ref_funcs[r].get("file") or "").lower().replace("\\", "/")
                if (m_assert_files[u] & ref_assert_files[r]) or any(
                    r_file_l.endswith("/" + ap) or r_file_l == ap
                    for ap in m_assert_files[u]
                ):
                    str_pts = 3
                    has_concrete = True
                    sigs.append("S4:srcfile")

        # 4. Call-degree + code-size similarity (0..3)
        shape_pts = 0
        out_diff = abs(len(callees_113[u]) - len(out_ref[r]))
        in_diff = abs(len(callers_113[u]) - len(in_ref[r]))
        if out_diff <= 1 and in_diff <= 1:
            shape_pts += 2
        elif out_diff <= 2 and in_diff <= 3:
            shape_pts += 1

        span = ref_line_span[r]
        size_113 = int(mfuncs[u].get("size") or 0)
        if span is not None and span > 0 and size_113 > 0:
            est_bytes = span * 8
            ratio = min(size_113, est_bytes) / max(size_113, est_bytes)
            if ratio >= 0.45:
                shape_pts += 1
        shape_pts = min(3, shape_pts)
        if shape_pts > 0:
            sigs.append("S4:shape")

        return (min(25, const_pts + switch_pts + str_pts + shape_pts), sigs, has_concrete, rare_consts)

    def _compute_s5(u: str, r: str) -> tuple[int, float, int, bool]:
        """Return (s5_bonus [0..15], jaccard, shared_tok_count, exact_stripped_name)."""
        t1 = m_name_tokens[u]
        t2 = ref_name_tokens[r]
        rc = ref_name_canon[r]
        exact_name = bool(rc and len(rc) >= 4 and rc in m_name_canons[u])
        if t1 and t2:
            shared = len(t1 & t2)
            jacc = shared / len(t1 | t2)
            bonus = int(round(15.0 * jacc))
        else:
            shared = 0
            jacc = 1.0 if exact_name else 0.0
            bonus = 15 if exact_name else 0
        return (min(15, bonus), jacc, shared, exact_name)

    def _score_s3_candidates(
        mod: str,
        u: str,
        unmatched_113_set: set[str],
        unmatched_ref_set: set[str],
        unmatched_callees_by_caller: dict[str, set[str]],
        unmatched_callers_by_callee: dict[str, set[str]],
        unmatched_out_by_ref: dict[str, set[str]],
        unmatched_in_by_ref: dict[str, set[str]],
    ) -> list[tuple[int, int, str, list[str]]]:
        """Return sorted list of (-score, deg_diff, rkey, signals) for S3 candidates."""
        anc_callers = [c for c in callers_113[u] if c in anchor]
        anc_callees = [c for c in callees_113[u] if c in anchor]
        if not anc_callers and not anc_callees:
            return []

        mapped_callers = {anchor[c] for c in anc_callers}
        mapped_callees = {anchor[c] for c in anc_callees}

        cands: set[str] = set()
        for rp in mapped_callers:
            cands.update(unmatched_out_by_ref.get(rp, ()))
        for rq in mapped_callees:
            cands.update(unmatched_in_by_ref.get(rq, ()))
        if not cands:
            return []

        # Precompute caller/callee-intersection unique slots
        unique_slot_refs: set[str] = set()
        for p in anc_callers:
            if unmatched_callees_by_caller.get(p) == {u}:
                rp_unm = unmatched_out_by_ref.get(anchor[p])
                if rp_unm is not None and len(rp_unm) == 1:
                    unique_slot_refs.update(rp_unm)
        for q in anc_callees:
            if unmatched_callers_by_callee.get(q) == {u}:
                rq_unm = unmatched_in_by_ref.get(anchor[q])
                if rq_unm is not None and len(rq_unm) == 1:
                    unique_slot_refs.update(rq_unm)

        if len(mapped_callers) >= 2:
            it_in = iter(mapped_callers)
            inter_in = set(unmatched_out_by_ref.get(next(it_in), ()))
            for rp in it_in:
                inter_in &= unmatched_out_by_ref.get(rp, set())
                if not inter_in:
                    break
            if len(inter_in) == 1:
                unique_slot_refs.update(inter_in)

        if len(mapped_callers) >= 1 and len(mapped_callees) >= 1:
            inter_ref: set[str] | None = None
            for rp in mapped_callers:
                s = unmatched_out_by_ref.get(rp, set())
                inter_ref = set(s) if inter_ref is None else (inter_ref & s)
            for rq in mapped_callees:
                s = unmatched_in_by_ref.get(rq, set())
                inter_ref = set(s) if inter_ref is None else (inter_ref & s)
            if inter_ref is not None and len(inter_ref) == 1:
                inter_u: set[str] | None = None
                for p in anc_callers:
                    s = unmatched_callees_by_caller.get(p, set())
                    inter_u = set(s) if inter_u is None else (inter_u & s)
                for q in anc_callees:
                    s = unmatched_callers_by_callee.get(q, set())
                    inter_u = set(s) if inter_u is None else (inter_u & s)
                if inter_u == {u}:
                    unique_slot_refs.update(inter_ref)

        if len(mapped_callees) >= 2:
            it_out = iter(mapped_callees)
            inter_out = set(unmatched_in_by_ref.get(next(it_out), ()))
            for rq in it_out:
                inter_out &= unmatched_in_by_ref.get(rq, set())
                if not inter_out:
                    break
            if len(inter_out) == 1:
                it_u_out = iter(anc_callees)
                inter_u_out = set(unmatched_callers_by_callee.get(next(it_u_out), ()))
                for q in it_u_out:
                    inter_u_out &= unmatched_callers_by_callee.get(q, set())
                    if not inter_u_out:
                        break
                if inter_u_out == {u}:
                    unique_slot_refs.update(inter_out)

        deg_113 = len(callers_113[u]) + len(callees_113[u])
        scored: list[tuple[int, int, str, list[str]]] = []
        for r in cands:
            if r not in unmatched_ref_set:
                continue
            r_in_anc = in_ref[r] & anchored_refs
            r_out_anc = out_ref[r] & anchored_refs
            shared_in = len(mapped_callers & r_in_anc)
            shared_out = len(mapped_callees & r_out_anc)
            shared_total = shared_in + shared_out
            if shared_total == 0:
                continue

            denom = max(
                1,
                len(mapped_callers | r_in_anc) + len(mapped_callees | r_out_anc),
            )
            j_anc = shared_total / denom

            total_anc_u = len(mapped_callers) + len(mapped_callees)
            total_anc_r = len(r_in_anc) + len(r_out_anc)
            # Require neighborhood consistency so a single stray caller in a
            # high-degree function (e.g. 1/114 shared) cannot hijack unique_slot.
            is_valid_unique = r in unique_slot_refs and (
                (total_anc_u <= 3 and total_anc_r <= 3)
                or j_anc >= 0.25
                or (
                    shared_total >= 3
                    and (
                        shared_total / max(1, total_anc_u) >= 0.75
                        or shared_total / max(1, total_anc_r) >= 0.75
                    )
                )
            )

            sigs: list[str] = []
            if is_valid_unique:
                s3 = 86 + min(6, 2 * (shared_total - 1))
                sigs.append("S3:unique_slot")
            elif shared_total >= 2:
                # Preserve 88..92 at j_anc=1.0 while spreading low-Jaccard
                # high-degree distractors cleanly below high-overlap matches.
                s3 = int(
                    round(50.0 + 38.0 * j_anc + min(4, shared_total - 2) * j_anc)
                )
                sigs.append("S3:nbr_jaccard")
            else:
                s3 = int(round(55.0 + 15.0 * j_anc))
                sigs.append("S3:single_nbr")

            s4, s4_sigs, _, _ = _compute_s4(mod, u, r)
            s5, _, _, _ = _compute_s5(u, r)
            sigs.extend(s4_sigs)
            if s5 > 0:
                sigs.append("S5:name")

            total = min(94, s3 + s4 + s5)
            deg_ref = len(in_ref[r]) + len(out_ref[r])
            scored.append((-total, abs(deg_113 - deg_ref), r, sigs))

        scored.sort()
        return scored

    def _build_unmatched_neighbor_caches(
        mod: str,
    ) -> tuple[
        set[str],
        set[str],
        dict[str, set[str]],
        dict[str, set[str]],
        dict[str, set[str]],
        dict[str, set[str]],
    ]:
        unm_113 = {u for u in mod_113[mod] if u not in anchor}
        unm_ref = {r for r in ref_by_mod.get(mod, []) if r not in anchored_refs}

        # Populate for all anchored nodes touching an unmatched node in module `mod`
        unm_callees_by_caller: dict[str, set[str]] = defaultdict(set)
        unm_callers_by_callee: dict[str, set[str]] = defaultdict(set)
        for u in unm_113:
            for p in callers_113[u]:
                if p in anchor:
                    unm_callees_by_caller[p].add(u)
            for q in callees_113[u]:
                if q in anchor:
                    unm_callers_by_callee[q].add(u)

        unm_out_by_ref: dict[str, set[str]] = defaultdict(set)
        unm_in_by_ref: dict[str, set[str]] = defaultdict(set)
        for r in unm_ref:
            for rp in in_ref[r]:
                if rp in anchored_refs:
                    unm_out_by_ref[rp].add(r)
            for rq in out_ref[r]:
                if rq in anchored_refs:
                    unm_in_by_ref[rq].add(r)

        return (
            unm_113,
            unm_ref,
            unm_callees_by_caller,
            unm_callers_by_callee,
            unm_out_by_ref,
            unm_in_by_ref,
        )

    # ------------------------------------------------------------------
    # S3: Full-graph bidirectional propagation (up to s3_rounds to fixpoint)
    # ------------------------------------------------------------------
    max_rounds = max(0, int(s3_rounds))
    s3_rounds_executed = 0
    for _round in range(max_rounds):
        s3_rounds_executed += 1
        proposals: dict[str, list[tuple[int, int, str, list[str]]]] = defaultdict(list)
        for mod in manifest_modules:
            (
                unm_113,
                unm_ref,
                unm_callees_by_caller,
                unm_callers_by_callee,
                unm_out_by_ref,
                unm_in_by_ref,
            ) = _build_unmatched_neighbor_caches(mod)
            if not unm_113 or not unm_ref:
                continue
            for u in sorted(unm_113):
                scored = _score_s3_candidates(
                    mod,
                    u,
                    unm_113,
                    unm_ref,
                    unm_callees_by_caller,
                    unm_callers_by_callee,
                    unm_out_by_ref,
                    unm_in_by_ref,
                )
                if not scored:
                    continue
                top_neg, top_dd, top_r, top_sigs = scored[0]
                score1 = -top_neg
                score2 = -scored[1][0] if len(scored) >= 2 else 0
                if score1 >= 80 and (score1 - score2) >= 15:
                    proposals[top_r].append((score1, -top_dd, u, top_sigs))

        promoted = 0
        for rkey in sorted(proposals.keys()):
            claimants = proposals[rkey]
            claimants.sort(key=lambda x: (-x[0], -x[1], x[2]))
            if len(claimants) >= 2 and claimants[0][0] == claimants[1][0]:
                # Exact top-score tie between two 1.13c fns claiming the same ref fn;
                # leave unpromoted to avoid arbitrary assignment.
                continue
            best_score, _, best_u, best_sigs = claimants[0]
            anchor[best_u] = rkey
            anchor_score[best_u] = best_score
            anchor_conf[best_u] = "high"
            anchor_signals[best_u] = best_sigs
            anchored_refs.add(rkey)
            promoted += 1

        if promoted == 0:
            break

    # ------------------------------------------------------------------
    # Final S3 + S4 + S5 scoring for remaining unmatched functions
    # ------------------------------------------------------------------
    final_results: dict[str, dict[str, Any]] = {}
    for mod in manifest_modules:
        (
            unm_113,
            unm_ref,
            unm_callees_by_caller,
            unm_callers_by_callee,
            unm_out_by_ref,
            unm_in_by_ref,
        ) = _build_unmatched_neighbor_caches(mod)

        rc_inv = rare_const_inv[mod]
        rs_inv = rare_str_inv[mod]
        ra_inv = rare_assert_inv[mod]
        nt_inv = name_tok_inv[mod]
        nc_inv = name_canon_inv[mod]

        # Collect provisional scores for unmatched fns in this module
        provisional: dict[str, list[tuple[int, int, str, list[str], bool]]] = {}
        for u in sorted(unm_113):
            s3_list = _score_s3_candidates(
                mod,
                u,
                unm_113,
                unm_ref,
                unm_callees_by_caller,
                unm_callers_by_callee,
                unm_out_by_ref,
                unm_in_by_ref,
            )
            by_r: dict[str, tuple[int, int, str, list[str], bool]] = {}
            for neg_sc, dd, r, sigs in s3_list:
                by_r[r] = (neg_sc, dd, r, sigs, True)

            # Standalone S4/S5 candidate pool (always strictly capped <= 79!)
            extra_cands: set[str] = set()
            extra_cands.update(s1_conflicts.get(u, ()))
            extra_cands.update(s2_conflicts.get(u, ()))
            for c in m_consts[u]:
                extra_cands.update(rc_inv.get(c, ()))
            for s in m_strings[u]:
                if len(s) >= 4 and not is_source_path(s):
                    extra_cands.update(rs_inv.get(s, ()))
            for a in m_asserts[u]:
                extra_cands.update(ra_inv.get(a, ()))
            for canon in m_name_canons[u]:
                if len(canon) >= 4:
                    extra_cands.update(nc_inv.get(canon, ()))
            tok_hits: Counter[str] = Counter()
            for tok in m_name_tokens[u]:
                for r in nt_inv.get(tok, ()):
                    tok_hits[r] += 1
            for r, cnt in tok_hits.items():
                if cnt >= 2:
                    extra_cands.add(r)

            deg_113 = len(callers_113[u]) + len(callees_113[u])
            for r in extra_cands:
                if r not in unm_ref or r in by_r:
                    continue
                s4, s4_sigs, has_concrete, rare_cnt = _compute_s4(mod, u, r)
                s5, jacc, shared_toks, exact_name = _compute_s5(u, r)
                has_conflict_seed = (r in s2_conflicts.get(u, ())) or (
                    r in s1_conflicts.get(u, ())
                )
                sigs_out: list[str] = []
                if has_concrete or has_conflict_seed:
                    s4_standalone = min(
                        64,
                        s4 * 2
                        + (14 if has_conflict_seed else 0)
                        + (10 if rare_cnt >= 2 else 0),
                    )
                    total = min(79, s4_standalone + s5)
                    if r in s2_conflicts.get(u, ()):
                        sigs_out.append("S2:conflict")
                    sigs_out.extend(s4_sigs)
                    if s5 > 0:
                        sigs_out.append("S5:name")
                else:
                    # Strictly S5-only: capped at 70 (<= 79, never high)
                    if exact_name:
                        total = 65
                    elif shared_toks >= 2 and jacc >= 0.75:
                        total = min(70, 60 + int(round(10.0 * (jacc - 0.75) / 0.25)))
                    elif shared_toks >= 2:
                        total = int(round(58.0 * jacc))
                    else:
                        continue
                    sigs_out.append("S5:name")

                if total <= 0:
                    continue
                deg_ref = len(in_ref[r]) + len(out_ref[r])
                by_r[r] = (-total, abs(deg_113 - deg_ref), r, sigs_out, False)

            ranked = sorted(by_r.values(), key=lambda x: (x[0], x[1], x[2]))
            provisional[u] = ranked

        # Detect top-1 collisions among remaining high-scoring unmatched entries
        top1_best_scores: dict[str, list[tuple[int, str]]] = defaultdict(list)
        for u, ranked in provisional.items():
            if ranked:
                top1_best_scores[ranked[0][2]].append((-ranked[0][0], u))

        for u in sorted(unm_113):
            ranked = provisional[u]
            if not ranked:
                final_results[u] = {
                    "confidence": "unmatched",
                    "score": 0,
                    "signals": [],
                    "matchKey": None,
                    "candidates": [],
                }
                continue
            neg_sc1, _, r1, sigs1, has_s3 = ranked[0]
            score1 = -neg_sc1
            score2 = -ranked[1][0] if len(ranked) >= 2 else 0
            # Guard against S4/S5 ever exceeding 79 without S3
            if not has_s3 and score1 > 79:
                score1 = 79
            # If another unmatched fn ties for r1 with >= score1, avoid promoting to high
            r1_claimants = top1_best_scores[r1]
            tied_externally = (
                sum(1 for sc, other in r1_claimants if other != u and sc >= score1) > 0
            )
            eff_score2 = max(score2, score1) if tied_externally and score1 >= 80 else score2
            gap = score1 - eff_score2

            if has_s3 and 80 <= score1 <= 94 and gap >= 15:
                conf = "high"
            elif 60 <= score1 <= 79 and gap >= 15:
                conf = "medium"
            elif score1 >= 60 and gap < 15:
                conf = "ambiguous"
            else:
                conf = "unmatched"

            if conf == "high":
                cands_out: list[dict[str, Any]] = []
                match_key: str | None = r1
            else:
                cands_out = []
                for c_neg, _, cr, csigs, c_has_s3 in ranked[:3]:
                    csc = -c_neg if c_has_s3 else min(79, -c_neg)
                    rfn = ref_funcs[cr]
                    cands_out.append(
                        {
                            "refKey": cr,
                            "refQualifiedName": rfn.get("qualifiedName"),
                            "refFile": rfn.get("file"),
                            "refLines": fmt_ref_lines(rfn),
                            "score": csc,
                            "signals": csigs,
                        }
                    )
                match_key = r1 if conf != "unmatched" else None

            final_results[u] = {
                "confidence": conf,
                "score": score1,
                "signals": sigs1,
                "matchKey": match_key,
                "candidates": cands_out,
            }

    # Include anchored entries in final_results
    for u, rkey in anchor.items():
        final_results[u] = {
            "confidence": anchor_conf[u],
            "score": anchor_score[u],
            "signals": anchor_signals[u],
            "matchKey": rkey,
            "candidates": [],
        }

    # ------------------------------------------------------------------
    # Pilot, Canary, Canary Callees, Flags & Caller-Context tagging
    # ------------------------------------------------------------------
    canary_key = manifest_lookup.get((CANARY_MODULE.lower(), CANARY_VA))
    canary_callee_keys: set[str] = set()
    if canary_key is not None:
        for raw_c in mfuncs[canary_key].get("callees") or []:
            parsed = parse_edge_key(str(raw_c))
            if parsed is not None:
                ck = manifest_lookup.get(parsed)
                if ck is not None and ck != canary_key:
                    canary_callee_keys.add(ck)

    # First compute flags & pilot membership for every manifest function
    flags_by_key: dict[str, list[str]] = {}
    in_pilot_by_key: dict[str, bool] = {}

    effective_anchor: dict[str, str] = {
        k: str(r["matchKey"])
        for k, r in final_results.items()
        if r["confidence"] in ("exact", "high") and r["matchKey"] is not None
    }

    for u, item in mfuncs.items():
        res = final_results[u]
        conf = res["confidence"]
        mkey_ref = res["matchKey"]
        rfn = ref_funcs.get(mkey_ref) if mkey_ref else None
        size = int(item.get("size") or 0)
        unr = unreached_by_key.get(u)
        is_canary = u == canary_key
        in_pilot = is_canary or (
            unr is not None
            and str(item.get("module")) == "D2Game"
            and str(unr.get("subsystem") or "") in PILOT_SUBSYSTEMS
        )
        in_pilot_by_key[u] = in_pilot

        flags: set[str] = set()

        # 1. inlined_candidate (exempt ALL exact matches; check calledFunctions | referencedFunctions)
        if size <= 80 and conf != "exact":
            anc_callers = [c for c in callers_113[u] if c in effective_anchor]
            if anc_callers:
                if mkey_ref is None or not any(
                    mkey_ref in out_ref.get(effective_anchor[c], ())
                    for c in anc_callers
                ):
                    flags.add("inlined_candidate")

        # 2. known_113d_114d_area
        haystacks = [
            str(item.get("name") or ""),
            str(item.get("tsSymbol") or ""),
            str((rfn.get("qualifiedName") if rfn else "") or ""),
            str((rfn.get("file") if rfn else "") or ""),
        ]
        if any(KNOWN_113D_114D_RE.search(h) for h in haystacks if h) or any(
            KNOWN_113D_114D_RE.search(s) for s in m_strings[u]
        ):
            flags.add("known_113d_114d_area")

        # 3 & 4. deprecated_113c_monai / unreferenced_113c_monai (ALL rows in set)
        gen_rows = monai_slots.get(u)
        hire_rows = hireai_slots.get(u)
        if gen_rows:
            if all(idx in deprecated_monai_ids for idx in gen_rows):
                flags.add("deprecated_113c_monai")
            if all(idx in UNREFERENCED_MONAI_IDS_113C for idx in gen_rows):
                flags.add("unreferenced_113c_monai")

        # 5. dual_slot_requires_check
        if gen_rows and hire_rows:
            flags.add("dual_slot_requires_check")

        flags_by_key[u] = sorted(flags)

    # Identify anchored callers of inlined_candidate entries (for caller context in --scope pilot)
    caller_context_keys: set[str] = set()
    for u in mfuncs:
        if "inlined_candidate" not in flags_by_key[u]:
            continue
        if scope == "pilot" and not (in_pilot_by_key[u] or u in canary_callee_keys):
            continue
        for c in callers_113[u]:
            if c in effective_anchor and not in_pilot_by_key[c]:
                caller_context_keys.add(c)

    # Build summary and entries
    by_conf = {t: 0 for t in CONFIDENCE_TIERS}
    pilot_by_conf = {t: 0 for t in CONFIDENCE_TIERS}
    pilot_total = 0
    entries: list[dict[str, Any]] = []

    for u in sorted(mfuncs.keys(), key=lambda k: (mod_of[k], fmt_va(va_of[k]))):
        item = mfuncs[u]
        res = final_results[u]
        conf = res["confidence"]
        by_conf[conf] += 1
        in_pilot = in_pilot_by_key[u]
        is_canary = u == canary_key
        is_callee_of_canary = u in canary_callee_keys
        is_caller_ctx = u in caller_context_keys and not in_pilot
        if in_pilot:
            pilot_total += 1
            pilot_by_conf[conf] += 1

        if scope == "pilot" and not (
            in_pilot or is_callee_of_canary or is_caller_ctx
        ):
            continue

        unr = unreached_by_key.get(u)
        subsystem: str | None
        if unr is not None and unr.get("subsystem") is not None:
            subsystem = str(unr["subsystem"])
        elif is_canary:
            subsystem = "MonAI"
        else:
            subsystem = None

        mkey_ref = res["matchKey"]
        rfn = ref_funcs.get(mkey_ref) if mkey_ref else None

        entries.append(
            {
                "module": mod_of[u],
                "va": fmt_va(va_of[u]),
                "name113c": str(item.get("name") or ""),
                "size": int(item.get("size") or 0),
                "kernFile": item.get("kernFile"),
                "tsSymbol": item.get("tsSymbol"),
                "inPilot": in_pilot,
                "isCanary": is_canary,
                "isCalleeOfCanary": is_callee_of_canary,
                "isCallerContext": is_caller_ctx,
                "isUnreached": unr is not None,
                "structural": bool(unr.get("structural", False)) if unr else False,
                "subsystem": subsystem,
                "confidence": conf,
                "score": int(res["score"]),
                "signals": list(res["signals"]),
                "matchKey": mkey_ref,
                "refFile": rfn.get("file") if rfn else None,
                "refLines": fmt_ref_lines(rfn),
                "refQualifiedName": rfn.get("qualifiedName") if rfn else None,
                "candidates": res["candidates"],
                "flags": flags_by_key[u],
                "callers": list(item.get("callers") or []),
                "callees": list(item.get("callees") or []),
            }
        )

    return {
        "schema": "d2w-ref-match-v1",
        "scope": scope,
        "summary": {
            "total": len(mfuncs),
            "pilotTotal": pilot_total,
            "byConfidence": by_conf,
            "pilotByConfidence": pilot_by_conf,
            "s1Tables": s1_tables_summary,
            "s3RoundsConfigured": max_rounds,
            "s3RoundsExecuted": s3_rounds_executed,
        },
        "entries": entries,
    }


# ---------------------------------------------------------------------------
# Track 1: TypeScript Lexing Helpers & 2-Hop S2C Scanner
# ---------------------------------------------------------------------------


def _strip_ts_comments_preserve_lines(text: str) -> str:
    """Strip // and /* */ comments while preserving string literals and newlines."""
    out: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch in ("'", '"', "`"):
            quote = ch
            out.append(ch)
            i += 1
            while i < n:
                c = text[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    out.append(text[i + 1])
                    i += 2
                    continue
                i += 1
                if c == quote:
                    break
        elif ch == "/" and i + 1 < n and text[i + 1] == "/":
            out.append("  ")
            i += 2
            while i < n and text[i] != "\n":
                out.append(" ")
                i += 1
        elif ch == "/" and i + 1 < n and text[i + 1] == "*":
            out.append("  ")
            i += 2
            while i < n:
                if text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                    out.append("  ")
                    i += 2
                    break
                out.append("\n" if text[i] == "\n" else " ")
                i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _find_matching_delim(
    text: str, open_idx: int, open_ch: str, close_ch: str
) -> int:
    """Return index of matching closing delimiter in comment-stripped TS, or -1."""
    n = len(text)
    depth = 0
    i = open_idx
    while i < n:
        ch = text[i]
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                c = text[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                i += 1
                if c == quote:
                    break
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _prev_ts_token(text: str, idx: int) -> str:
    """Return the token immediately before idx in comment-stripped TS."""
    j = idx - 1
    while j >= 0 and text[j].isspace():
        j -= 1
    if j < 0:
        return ""
    if j >= 1 and text[j - 1 : j + 1] == "=>":
        return "=>"
    if text[j].isalnum() or text[j] == "_":
        k = j
        while k >= 0 and (text[k].isalnum() or text[k] == "_"):
            k -= 1
        return text[k + 1 : j + 1]
    return text[j]


def _skip_return_type_to_body_brace(text: str, after_paren: int) -> int:
    """Starting right after parameter list ')', locate function body '{' (or -1).

    Skips TypeScript inline return-type object literal braces such as:
      `function f(pkt: Uint8Array): ServerEvent & { readonly type: 'A' | 'B' } {`
    """
    n = len(text)
    i = after_paren
    while i < n and text[i].isspace():
        i += 1
    if i >= n:
        return -1
    if text[i] == "{":
        return i
    if text[i] != ":":
        return -1
    i += 1
    paren = 0
    bracket = 0
    while i < n:
        ch = text[i]
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                c = text[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                i += 1
                if c == quote:
                    break
            continue
        if ch == "(":
            paren += 1
        elif ch == ")":
            paren = max(0, paren - 1)
        elif ch == "[":
            bracket += 1
        elif ch == "]":
            bracket = max(0, bracket - 1)
        elif ch == ";" and paren == 0 and bracket == 0:
            return -1
        elif ch == "{":
            if paren > 0 or bracket > 0:
                end = _find_matching_delim(text, i, "{", "}")
                if end < 0:
                    return -1
                i = end + 1
                continue
            prev = _prev_ts_token(text, i)
            if prev in _TYPE_LITERAL_PRECEDERS:
                end = _find_matching_delim(text, i, "{", "}")
                if end < 0:
                    return -1
                i = end + 1
                continue
            return i
        i += 1
    return -1


def _extract_ts_function_body(
    stripped: str, fn_name: str, visited: set[str] | None = None
) -> str | None:
    """Resolve optional `export const alias = target` and extract TS function body."""
    if visited is None:
        visited = set()
    if fn_name in visited:
        return None
    visited.add(fn_name)

    # 1. `function fn_name(...) [: ReturnType] { ... }`
    fn_re = re.compile(
        rf"\b(?:export\s+)?(?:async\s+)?function\s+{re.escape(fn_name)}\s*(?:<[^>]*>)?\s*\("
    )
    for m in fn_re.finditer(stripped):
        open_paren = m.end() - 1
        close_paren = _find_matching_delim(stripped, open_paren, "(", ")")
        if close_paren < 0:
            continue
        body_open = _skip_return_type_to_body_brace(stripped, close_paren + 1)
        if body_open < 0:
            continue
        body_close = _find_matching_delim(stripped, body_open, "{", "}")
        if body_close > body_open:
            return stripped[body_open + 1 : body_close]

    # 2. `export const fn_name = targetFn` alias (not a call, not an arrow)
    alias_re = re.compile(
        rf"\b(?:export\s+)?const\s+{re.escape(fn_name)}\s*(?::[^=]+)?=\s*([A-Za-z_]\w*)\s*(?:as\s+[^;\n]+)?(?:;|\n|$)"
    )
    am = alias_re.search(stripped)
    if am is not None:
        target = am.group(1)
        if target not in ("function", "async", "new", "true", "false", "null", "undefined"):
            resolved = _extract_ts_function_body(stripped, target, visited)
            if resolved is not None:
                return resolved

    # 3. `export const fn_name = (...) [: Ret] => { ... }` or `=> ({ ... })`
    arrow_re = re.compile(
        rf"\b(?:export\s+)?const\s+{re.escape(fn_name)}\s*(?::[^=]+)?=\s*(?:async\s+)?(?:<[^>]*>)?\s*\("
    )
    for m in arrow_re.finditer(stripped):
        open_paren = m.end() - 1
        close_paren = _find_matching_delim(stripped, open_paren, "(", ")")
        if close_paren < 0:
            continue
        # Scan for top-level `=>` skipping inline return-type braces
        n = len(stripped)
        i = close_paren + 1
        while i < n:
            ch = stripped[i]
            if ch == "{":
                end = _find_matching_delim(stripped, i, "{", "}")
                if end < 0:
                    break
                i = end + 1
                continue
            if ch == "(" :
                end = _find_matching_delim(stripped, i, "(", ")")
                if end < 0:
                    break
                i = end + 1
                continue
            if ch == "=" and i + 1 < n and stripped[i + 1] == ">":
                j = i + 2
                while j < n and stripped[j].isspace():
                    j += 1
                if j < n and stripped[j] == "{":
                    end = _find_matching_delim(stripped, j, "{", "}")
                    if end > j:
                        return stripped[j + 1 : end]
                elif j < n and stripped[j] == "(":
                    end = _find_matching_delim(stripped, j, "(", ")")
                    if end > j:
                        return "return " + stripped[j + 1 : end]
                else:
                    end = stripped.find("\n", j)
                    return "return " + (stripped[j:] if end < 0 else stripped[j:end])
                break
            if ch == ";":
                break
            i += 1
    return None


def _extract_event_types_from_snippet(
    snippet: str,
    file_stripped: str,
    visited: set[str],
) -> set[str]:
    types: set[str] = set()
    # Filter out unitLookupMiss lines when scanning inline type literals
    for line in snippet.splitlines():
        if "unitLookupMiss" in line:
            continue
        for tm in _TYPE_LIT_RE.finditer(line):
            types.add(tm.group(1))
    # Follow delegated `return helperFn(...)` within the same file
    for cm in _RETURN_CALL_RE.finditer(snippet):
        callee = cm.group(1)
        if callee in ("unitLookupMiss", "new", "Boolean", "Number", "String", "Array"):
            continue
        if callee in visited:
            continue
        sub_body = _extract_ts_function_body(file_stripped, callee, set(visited))
        if sub_body is not None:
            types.update(
                _extract_event_types_from_snippet(
                    sub_body, file_stripped, visited | {callee}
                )
            )
    if not types and "unitLookupMiss" in snippet:
        types.add("ProtocolSync")
    return types


def _parse_rare_switch_event_types(
    file_stripped: str, fn_name: str
) -> tuple[dict[int, list[str]], list[str]]:
    """Parse switch (op) in decodeRare113cS2cPacket with stacked fallthrough cases."""
    body = _extract_ts_function_body(file_stripped, fn_name)
    if body is None:
        return ({}, [])
    sw_m = re.search(r"\bswitch\s*\([^)]*\)\s*\{", body)
    if sw_m is None:
        return ({}, [])
    sw_open = sw_m.end() - 1
    sw_close = _find_matching_delim(body, sw_open, "{", "}")
    if sw_close <= sw_open:
        return ({}, [])
    sw_body = body[sw_open + 1 : sw_close]

    # Locate top-level (depth == 0) `case <int>:` and `default:` labels
    label_re = re.compile(r"\b(?:case\s+(0x[0-9a-fA-F]+|\d+)|default)\s*:")
    labels: list[tuple[int, int, int | None]] = []  # (start, end, op_or_none_for_default)
    depth_brace = 0
    depth_paren = 0
    depth_brack = 0
    n = len(sw_body)
    i = 0
    while i < n:
        ch = sw_body[i]
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                c = sw_body[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                i += 1
                if c == quote:
                    break
            continue
        if ch == "{":
            depth_brace += 1
            i += 1
            continue
        if ch == "}":
            depth_brace = max(0, depth_brace - 1)
            i += 1
            continue
        if ch == "(":
            depth_paren += 1
            i += 1
            continue
        if ch == ")":
            depth_paren = max(0, depth_paren - 1)
            i += 1
            continue
        if ch == "[":
            depth_brack += 1
            i += 1
            continue
        if ch == "]":
            depth_brack = max(0, depth_brack - 1)
            i += 1
            continue
        if depth_brace == 0 and depth_paren == 0 and depth_brack == 0 and (
            ch in ("c", "d")
        ):
            if i == 0 or not (sw_body[i - 1].isalnum() or sw_body[i - 1] == "_"):
                lm = label_re.match(sw_body, i)
                if lm is not None:
                    op_val = int(lm.group(1), 0) if lm.group(1) is not None else None
                    labels.append((lm.start(), lm.end(), op_val))
                    i = lm.end()
                    continue
        i += 1

    # Segment between labels and propagate stacked fallthrough labels (including into default)
    segments: list[tuple[int | None, str]] = []
    for idx, (_st, en, op_val) in enumerate(labels):
        nxt_st = labels[idx + 1][0] if idx + 1 < len(labels) else len(sw_body)
        segments.append((op_val, sw_body[en:nxt_st]))

    by_op_types: dict[int, set[str]] = defaultdict(set)
    default_types: set[str] = set()
    pending: list[int | None] = []
    term_re = re.compile(r"\b(?:return|break|throw)\b")

    for op_val, seg_text in segments:
        pending.append(op_val)
        stripped_seg = seg_text.strip()
        if not stripped_seg:
            # Empty stacked fallthrough case label -> shares next body
            continue
        evs = _extract_event_types_from_snippet(
            stripped_seg, file_stripped, {fn_name}
        )
        for p_op in pending:
            if p_op is None:
                default_types.update(evs)
            else:
                by_op_types[p_op].update(evs)
        if term_re.search(stripped_seg):
            pending = []

    default_sorted = sorted(default_types)
    by_op_sorted: dict[int, list[str]] = {}
    for op_val, evs in by_op_types.items():
        by_op_sorted[op_val] = sorted(evs) if evs else list(default_sorted)
    return (by_op_sorted, default_sorted)


def _parse_registry_ts(
    registry_path: Path,
) -> dict[int, dict[str, str | None]]:
    """Parse D2GS_S2C_REGISTRY and ./s2c/* imports from registry.ts."""
    raw = registry_path.read_text(encoding="utf-8")
    stripped = _strip_ts_comments_preserve_lines(raw)

    # Map local imported identifier -> (rel_file_path, original_exported_name)
    import_map: dict[str, tuple[str, str]] = {}
    for im in _S2C_IMPORT_RE.finditer(stripped):
        spec_list = im.group(1)
        rel_sub = im.group(2)
        rel_file = f"src/netproto/d2gs/s2c/{rel_sub}.ts"
        for part in spec_list.split(","):
            tok = part.strip()
            if not tok or tok.startswith("type "):
                continue
            as_m = re.match(r"^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$", tok)
            if as_m:
                import_map[as_m.group(2)] = (rel_file, as_m.group(1))
            elif re.match(r"^[A-Za-z_]\w*$", tok):
                import_map[tok] = (rel_file, tok)

    # Find `export const D2GS_S2C_REGISTRY ... = { ... }`
    reg_m = re.search(r"\bD2GS_S2C_REGISTRY\b[^=]*=\s*\{", stripped)
    if reg_m is None:
        return {}
    obj_open = reg_m.end() - 1
    obj_close = _find_matching_delim(stripped, obj_open, "{", "}")
    if obj_close <= obj_open:
        return {}
    body = stripped[obj_open + 1 : obj_close]

    entry_key_re = re.compile(r"(0x[0-9a-fA-F]+|\d+)\s*:\s*\{")
    name_re = re.compile(r"\bname\s*:\s*['\"]([^'\"]+)['\"]")
    decode_re = re.compile(
        r"\bdecode\s*:\s*"
        r"(?:\([^)]*\)(?:\s*:\s*[^=]+)?\s*=>\s*(?:\{\s*return\s+)?|"
        r"[A-Za-z_]\w*\s*=>\s*(?:\{\s*return\s+)?)?"
        r"([A-Za-z_]\w*)"
    )

    result: dict[int, dict[str, str | None]] = {}
    i = 0
    n = len(body)
    while i < n:
        km = entry_key_re.search(body, i)
        if km is None:
            break
        op = int(km.group(1), 0)
        b_open = km.end() - 1
        b_close = _find_matching_delim(body, b_open, "{", "}")
        if b_close <= b_open:
            break
        ebody = body[b_open + 1 : b_close]
        nm = name_re.search(ebody)
        dm = decode_re.search(ebody)
        reg_name = nm.group(1) if nm else None
        dec_local = dm.group(1) if dm else None
        dec_file: str | None = None
        dec_fn: str | None = dec_local
        if dec_local and dec_local in import_map:
            dec_file, dec_fn = import_map[dec_local]
        result[op] = {
            "registryName": reg_name,
            "decoderFile": dec_file,
            "decoderFn": dec_fn,
        }
        i = b_close + 1
    return result


def _find_protocol_sync_line_ranges(stripped: str) -> list[tuple[int, int]]:
    """Find 1-based inclusive (start_line, end_line) blocks handling ProtocolSync."""
    ranges: list[tuple[int, int]] = []
    n = len(stripped)

    # 1. `case 'ProtocolSync':` / `case "ProtocolSync":`
    for m in re.finditer(r"\bcase\s+['\"]ProtocolSync['\"]\s*:", stripped):
        start_line = stripped.count("\n", 0, m.start()) + 1
        j = m.end()
        while j < n and stripped[j].isspace():
            j += 1
        if j < n and stripped[j] == "{":
            end_idx = _find_matching_delim(stripped, j, "{", "}")
            if end_idx < 0:
                end_idx = n
        else:
            # Scan until next top-level case/default/closing brace
            depth = 0
            k = j
            end_idx = n
            stop_re = re.compile(r"\b(?:case\b|default\s*:)")
            while k < n:
                ch = stripped[k]
                if ch in ("'", '"', "`"):
                    q = ch
                    k += 1
                    while k < n:
                        if stripped[k] == "\\" and k + 1 < n:
                            k += 2
                            continue
                        k += 1
                        if stripped[k - 1] == q:
                            break
                    continue
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    if depth == 0:
                        end_idx = k
                        break
                    depth -= 1
                elif depth == 0 and ch in ("c", "d"):
                    if k == 0 or not (stripped[k - 1].isalnum() or stripped[k - 1] == "_"):
                        if stop_re.match(stripped, k):
                            end_idx = k
                            break
                k += 1
        end_line = stripped.count("\n", 0, end_idx) + 1
        ranges.append((start_line, end_line))

    # 2. `if (... .type === 'ProtocolSync' ...)` blocks (and guard returns)
    for m in re.finditer(r"\.type\s*===\s*['\"]ProtocolSync['\"]", stripped):
        start_line = stripped.count("\n", 0, m.start()) + 1
        # Check enclosing `(...)` of an `if`
        k = m.end()
        pdepth = 1
        while k < n and pdepth > 0:
            if stripped[k] == "(":
                pdepth += 1
            elif stripped[k] == ")":
                pdepth -= 1
            elif stripped[k] in (";", "{"):
                break
            k += 1
        while k < n and stripped[k].isspace():
            k += 1
        if k < n and stripped[k] == "{":
            end_idx = _find_matching_delim(stripped, k, "{", "}")
            end_line = stripped.count("\n", 0, end_idx if end_idx >= 0 else n) + 1
            ranges.append((start_line, end_line))
        else:
            # Single-line or chained ternary/expression
            end_nl = stripped.find("\n", m.end())
            end_line = stripped.count("\n", 0, end_nl if end_nl >= 0 else n) + 1
            ranges.append((start_line, end_line))

    return ranges


def _scan_client_consumers(
    repo_root: Path,
) -> tuple[dict[str, set[str]], dict[int, set[str]]]:
    """Scan src/client/{session,world}/**/*.ts for event & ProtocolSync opcode consumers."""
    by_event: dict[str, set[str]] = defaultdict(set)
    ps_by_op: dict[int, set[str]] = defaultdict(set)

    for rel_dir in ("src/client/session", "src/client/world"):
        root = repo_root / rel_dir
        if not root.is_dir():
            continue
        for ts_path in sorted(root.rglob("*.ts")):
            if not ts_path.is_file():
                continue
            rel = ts_path.relative_to(repo_root).as_posix()
            try:
                raw = ts_path.read_text(encoding="utf-8")
            except OSError:
                continue
            stripped = _strip_ts_comments_preserve_lines(raw)
            lines = stripped.splitlines()
            for lineno, line in enumerate(lines, 1):
                for cm in _CASE_EVENT_RE.finditer(line):
                    by_event[cm.group(1)].add(f"{rel}:{lineno}")
                for dm in _DOT_TYPE_EQ_RE.finditer(line):
                    by_event[dm.group(1)].add(f"{rel}:{lineno}")

            if "ProtocolSync" in stripped:
                ranges = _find_protocol_sync_line_ranges(stripped)
                if not ranges:
                    ranges = [(1, len(lines))]
                for lineno, line in enumerate(lines, 1):
                    if not any(lo <= lineno <= hi for lo, hi in ranges):
                        continue
                    for om in _DOT_OPCODE_EQ_RE.finditer(line):
                        ps_by_op[int(om.group(1), 0)].add(f"{rel}:{lineno}")
                    for om in _CASE_OPCODE_RE.finditer(line):
                        ps_by_op[int(om.group(1), 0)].add(f"{rel}:{lineno}")

    return (by_event, ps_by_op)


def _crosscheck_s2c_sizes_ts(
    s2c_sizes_path: Path,
    d2client_rows: list[tuple[int, int, int]],
    d2client_count: int,
) -> None:
    try:
        text = s2c_sizes_path.read_text(encoding="utf-8")
    except OSError as exc:
        fail(f"failed to read {s2c_sizes_path}: {exc}")

    # Scope to D2CLIENT_S2C_HANDLERS if marker is present
    marker = re.search(r"\bD2CLIENT_S2C_HANDLERS\b", text)
    scan_text = text[marker.start() :] if marker else text
    matches = list(_S2C_HANDLER_ROW_RE.finditer(scan_text))
    if len(matches) != d2client_count:
        fail(
            f"D2CLIENT_S2C_HANDLERS entry count mismatch in {s2c_sizes_path}: "
            f"TS has {len(matches)}, expected {d2client_count}"
        )
    for idx, m in enumerate(matches):
        ts_op = int(m.group(1), 16)
        ts_h = int(m.group(2), 16)
        ts_sz = int(m.group(3), 0)
        ts_uh = int(m.group(4), 16)
        pe_h, pe_sz, pe_uh = d2client_rows[idx]
        if (ts_op, ts_h, ts_sz, ts_uh) != (idx, pe_h, pe_sz, pe_uh):
            fail(
                f"D2CLIENT_S2C_HANDLERS mismatch at slot {idx} (0x{idx:02X}): "
                f"TS=(0x{ts_op:02X}, {fmt_va(ts_h)}, {ts_sz}, {fmt_va(ts_uh)}) vs "
                f"PE=(0x{idx:02X}, {fmt_va(pe_h)}, {pe_sz}, {fmt_va(pe_uh)})"
            )


def run_client_match(
    ref_index: dict[str, Any],
    d2_data_dir: Path,
    repo_root: Path,
    client_layout_path: Path | None,
    dll_filenames: dict[str, str],
) -> dict[str, Any]:
    layout = dict(DEFAULT_CLIENT_LAYOUT)
    if client_layout_path is not None:
        raw_layout = load_json_required(client_layout_path, "client-layout JSON")
        if not isinstance(raw_layout, dict):
            fail(f"client-layout JSON must be an object: {client_layout_path}")
        for key in (
            "d2netS2cVa",
            "d2netCount",
            "d2clientTableVa",
            "d2clientCount",
            "sharedNoopVa",
            "sysStartOpcode",
            "sysCount",
        ):
            if key in raw_layout and raw_layout[key] is not None:
                try:
                    layout[key] = parse_va(raw_layout[key])
                except ValueError as exc:
                    fail(f"client-layout invalid {key}: {exc}")
        if "sysJumpTableVa" in raw_layout:
            v = raw_layout["sysJumpTableVa"]
            if v is None:
                layout["sysJumpTableVa"] = None
            else:
                try:
                    layout["sysJumpTableVa"] = parse_va(v)
                except ValueError as exc:
                    fail(f"client-layout invalid sysJumpTableVa: {exc}")

    d2net_s2c_va = int(layout["d2netS2cVa"])  # type: ignore[arg-type]
    d2net_count = int(layout["d2netCount"])  # type: ignore[arg-type]
    d2client_table_va = int(layout["d2clientTableVa"])  # type: ignore[arg-type]
    d2client_count = int(layout["d2clientCount"])  # type: ignore[arg-type]
    shared_noop_va = int(layout["sharedNoopVa"])  # type: ignore[arg-type]
    sys_jump_table_va = layout["sysJumpTableVa"]
    sys_start_opcode = int(layout["sysStartOpcode"])  # type: ignore[arg-type]
    sys_count = int(layout["sysCount"])  # type: ignore[arg-type]

    if sys_count > 0 and sys_jump_table_va is None:
        fail("client-layout: sysJumpTableVa cannot be null when sysCount > 0")

    pe_cache: dict[str, tuple[Path, str, PeImage]] = {}
    _, _, pe_d2net = _open_pe("D2Net", pe_cache, dll_filenames, d2_data_dir)
    _, _, pe_d2client = _open_pe("D2Client", pe_cache, dll_filenames, d2_data_dir)

    try:
        d2net_sizes = [
            pe_d2net.read_i32(d2net_s2c_va + i * 4) for i in range(d2net_count)
        ]
    except ValueError as exc:
        fail(f"failed reading D2Net S2C size table at {fmt_va(d2net_s2c_va)}: {exc}")

    try:
        d2client_rows = pe_d2client.read_scmd_table(d2client_table_va, d2client_count)
    except ValueError as exc:
        fail(
            f"failed reading D2Client S2C table at {fmt_va(d2client_table_va)}: {exc}"
        )

    # Cross-check D2CLIENT_S2C_HANDLERS in s2c-sizes.ts
    s2c_sizes_path = (
        repo_root / "src" / "netproto" / "d2gs" / "tables" / "s2c-sizes.ts"
    )
    if s2c_sizes_path.is_file():
        _crosscheck_s2c_sizes_ts(s2c_sizes_path, d2client_rows, d2client_count)
    elif client_layout_path is None:
        fail(f"missing required cross-check file: {s2c_sizes_path}")

    # Index ref SCmd table and functions
    ref_scmd_by_op: dict[int, dict[str, Any]] = {}
    for row in ref_index.get("scmdTable") or []:
        if isinstance(row, dict) and "opcode" in row:
            ref_scmd_by_op[int(row["opcode"])] = row
    ref_funcs: dict[str, dict[str, Any]] = ref_index.get("functions") or {}
    qname_by_mod, qname_global = build_ref_qname_index(ref_funcs)

    # 2-Hop TS Pipeline Scan
    registry_path = repo_root / "src" / "netproto" / "d2gs" / "registry.ts"
    if registry_path.is_file():
        reg_by_op = _parse_registry_ts(registry_path)
    elif client_layout_path is None:
        fail(f"missing required registry file: {registry_path}")
    else:
        reg_by_op = {}

    ts_file_cache: dict[str, str] = {}
    rare_switch_cache: dict[tuple[str, str], tuple[dict[int, list[str]], list[str]]] = {}
    fn_events_cache: dict[tuple[str, str], list[str]] = {}

    def _get_ts_stripped(rel_file: str) -> str | None:
        if rel_file in ts_file_cache:
            return ts_file_cache[rel_file]
        p = repo_root / rel_file
        if not p.is_file():
            return None
        s = _strip_ts_comments_preserve_lines(p.read_text(encoding="utf-8"))
        ts_file_cache[rel_file] = s
        return s

    op_event_types: dict[int, list[str]] = {}
    op_via_rare: dict[int, bool] = {}
    event_type_op_count: Counter[str] = Counter()

    for op, rinfo in sorted(reg_by_op.items()):
        dec_file = rinfo["decoderFile"]
        dec_fn = rinfo["decoderFn"]
        via_rare = dec_fn == "decodeRare113cS2cPacket"
        op_via_rare[op] = via_rare
        evs: list[str] = []
        if dec_file and dec_fn:
            stripped = _get_ts_stripped(dec_file)
            if stripped is not None:
                if via_rare:
                    ckey = (dec_file, dec_fn)
                    if ckey not in rare_switch_cache:
                        rare_switch_cache[ckey] = _parse_rare_switch_event_types(
                            stripped, dec_fn
                        )
                    rare_map, rare_default = rare_switch_cache[ckey]
                    evs = list(rare_map.get(op, rare_default))
                else:
                    ckey = (dec_file, dec_fn)
                    if ckey not in fn_events_cache:
                        body = _extract_ts_function_body(stripped, dec_fn)
                        if body is not None:
                            fn_events_cache[ckey] = sorted(
                                _extract_event_types_from_snippet(
                                    body, stripped, {dec_fn}
                                )
                            )
                        else:
                            fn_events_cache[ckey] = []
                    evs = list(fn_events_cache[ckey])
        op_event_types[op] = evs
        for ev in evs:
            event_type_op_count[ev] += 1

    consumers_by_event, ps_consumers_by_op = _scan_client_consumers(repo_root)

    # Assemble entries for d2clientCount direct/unit/noop/null + sysCount system opcodes
    opcode_plan: list[tuple[int, bool]] = [(op, False) for op in range(d2client_count)]
    opcode_plan.extend(
        (op, True) for op in range(sys_start_opcode, sys_start_opcode + sys_count)
    )

    by_handler_kind = {k: 0 for k in HANDLER_KINDS}
    shared_noop_count = 0
    in_registry_count = 0
    via_rare_count = 0
    size_conflicts: list[str] = []
    ref_conflicts: list[str] = []
    entries: list[dict[str, Any]] = []

    for op, is_system in opcode_plan:
        op_hex = f"0x{op:02X}"
        d2net_size = d2net_sizes[op] if 0 <= op < d2net_count else 0

        if not is_system:
            handler_va_int, d2client_exp_size, unit_handler_va_int = d2client_rows[op]
        else:
            sys_idx = op - sys_start_opcode
            assert sys_jump_table_va is not None
            try:
                jt = pe_d2client.read_u32(sys_jump_table_va + sys_idx * 4)
            except ValueError as exc:
                fail(
                    f"failed reading D2Client system jump table for {op_hex} "
                    f"at {fmt_va(sys_jump_table_va + sys_idx * 4)}: {exc}"
                )
            resolved = pe_d2client.resolve_branch_target(jt)
            handler_va_int = resolved if resolved is not None else jt
            d2client_exp_size = None
            unit_handler_va_int = 0

        # Exact handlerKind & isNoop113c classification
        if is_system:
            handler_kind = "system"
            is_noop = pe_d2client.is_single_byte_ret(handler_va_int)
        elif handler_va_int == 0 and unit_handler_va_int == 0:
            handler_kind = "null"
            is_noop = True
        elif unit_handler_va_int != 0:
            handler_kind = "unit"
            is_noop = pe_d2client.is_single_byte_ret(unit_handler_va_int)
        elif handler_va_int == shared_noop_va or pe_d2client.is_single_byte_ret(
            handler_va_int
        ):
            handler_kind = "noop"
            is_noop = True
            if handler_va_int == shared_noop_va:
                shared_noop_count += 1
        else:
            handler_kind = "direct"
            is_noop = False

        by_handler_kind[handler_kind] += 1

        # Conflicts (sizeConflict vs refConflict strictly separated)
        size_conflict = (
            d2client_exp_size is not None and d2net_size != d2client_exp_size
        )
        if size_conflict:
            size_conflicts.append(op_hex)

        ref_row = ref_scmd_by_op.get(op)
        if ref_row is None:
            ref_exp_size: int | None = None
            ref_handler: str | None = None
            ref_unit_handler: str | None = None
            ref_tsv_name: str | None = None
            ref_conflict = True
        else:
            ref_exp_size = ref_row.get("expectedSize")
            ref_handler = ref_row.get("handler")
            ref_unit_handler = ref_row.get("unitHandler")
            ref_tsv_name = ref_row.get("tsvName")
            if bool(ref_row.get("tableConflict", False)):
                ref_conflict = True
            elif not is_system:
                ref_conflict = (
                    (d2client_exp_size != ref_exp_size)
                    or (bool(handler_va_int) != bool(ref_handler))
                    or (bool(unit_handler_va_int) != bool(ref_unit_handler))
                )
            else:
                ref_conflict = bool(not is_noop) != bool(ref_handler)

        if ref_conflict:
            ref_conflicts.append(op_hex)

        # For handlerKind == "unit", resolve refUnitHandler (NOT shared ignore stub)
        active_ref_sym = (
            ref_unit_handler if handler_kind == "unit" else ref_handler
        )
        ref_file: str | None = None
        ref_lines: list[int] | None = None
        if active_ref_sym:
            rkey = resolve_ref_qname(
                active_ref_sym,
                "D2Client",
                qname_by_mod,
                qname_global,
                ref_funcs,
                require_unique=False,
            )
            if rkey is not None:
                rfn = ref_funcs[rkey]
                ref_file = rfn.get("file")
                ref_lines = fmt_ref_lines(rfn)

        # TS pipeline metadata
        rinfo = reg_by_op.get(op)
        in_registry = rinfo is not None
        if in_registry:
            in_registry_count += 1
        via_rare = bool(op_via_rare.get(op, False))
        if via_rare:
            via_rare_count += 1
        event_types = list(op_event_types.get(op, []))
        shared_event_type = any(event_type_op_count[t] >= 2 for t in event_types)

        consumers: set[str] = set()
        for t in event_types:
            consumers.update(consumers_by_event.get(t, ()))
        if "ProtocolSync" in event_types:
            consumers.update(ps_consumers_by_op.get(op, ()))

        entries.append(
            {
                "opcode": op,
                "opcodeHex": op_hex,
                "d2netSize": d2net_size,
                "d2clientExpectedSize": d2client_exp_size,
                "sizeConflict": size_conflict,
                "refExpectedSize": ref_exp_size,
                "refConflict": ref_conflict,
                "handlerVa": fmt_va(handler_va_int) if handler_va_int else None,
                "unitHandlerVa": (
                    fmt_va(unit_handler_va_int) if unit_handler_va_int else None
                ),
                "isNoop113c": is_noop,
                "handlerKind": handler_kind,
                "refHandler": ref_handler,
                "refUnitHandler": ref_unit_handler,
                "refFile": ref_file,
                "refLines": ref_lines,
                "refTsvName": ref_tsv_name,
                "inRegistry": in_registry,
                "registryName": rinfo["registryName"] if rinfo else None,
                "decoderFile": rinfo["decoderFile"] if rinfo else None,
                "decoderFn": rinfo["decoderFn"] if rinfo else None,
                "viaRareSwitch": via_rare,
                "eventTypes": event_types,
                "sharedEventType": shared_event_type,
                "clientConsumers": sorted(consumers),
            }
        )

    return {
        "schema": "d2w-scmd-map-v1",
        "summary": {
            "total": len(entries),
            "byHandlerKind": by_handler_kind,
            "sharedNoopCount": shared_noop_count,
            "inRegistry": in_registry_count,
            "viaRareSwitch": via_rare_count,
            "sizeConflicts": size_conflicts,
            "refConflicts": ref_conflicts,
        },
        "entries": entries,
    }


# ---------------------------------------------------------------------------
# Phase 2: Client Multi-DLL Anchor Indexer (--match-client-anchors)
# ---------------------------------------------------------------------------


def _scan_kb_text_vas(
    repo_root: Path, loaded_pes: dict[str, tuple[Path, str, PeImage]]
) -> dict[str, dict[int, list[str]]]:
    """Scan <repo_root>/kb/**/*.md once for 0xXXXXXXXX literals in client DLL .text."""
    kb_dir = repo_root / "kb"
    hits: dict[str, dict[int, set[str]]] = {m: defaultdict(set) for m in loaded_pes}
    if not kb_dir.is_dir():
        return {m: {} for m in loaded_pes}

    # Precompute executable section VA intervals per module for fast range checks.
    code_ranges: list[tuple[int, int, str]] = []
    for mod, (_, _, pe) in sorted(loaded_pes.items()):
        for sec in pe.sections:
            if sec.characteristics & 0x20000000:  # IMAGE_SCN_MEM_EXECUTE
                lo = pe.image_base + sec.virtual_address
                hi = lo + sec.virtual_span
                code_ranges.append((lo, hi, mod))

    for md_path in sorted(kb_dir.rglob("*.md")):
        if not md_path.is_file():
            continue
        try:
            text = md_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        rel = md_path.relative_to(repo_root).as_posix()
        seen_vas: set[int] = set()
        for m in _KB_VA_RE.finditer(text):
            va = int(m.group(1), 16)
            if va in seen_vas:
                continue
            seen_vas.add(va)
            for lo, hi, mod in code_ranges:
                if lo <= va < hi:
                    hits[mod][va].add(rel)
                    break

    return {
        mod: {va: sorted(docs) for va, docs in sorted(vmap.items())}
        for mod, vmap in hits.items()
    }


def _export_base_name(raw_name: str) -> str:
    """Extract normalized lookup token from a plain or MSVC-decorated PE export name."""
    s = raw_name.strip()
    if not s:
        return ""
    mm = _MSVC_MANGLED_RE.match(s)
    if mm:
        return mm.group(1).lower()
    # Strip leading stdcall '_' and trailing '@N'
    if s.startswith("_") and "@" in s:
        s = s[1:].split("@", 1)[0]
    return s.lower()


def run_client_anchors(
    ref_index: dict[str, Any],
    d2_data_dir: Path,
    repo_root: Path,
    out_dir: Path,
    no_disasm_cache: bool,
    dll_filenames: dict[str, str],
) -> dict[str, Any]:
    """Build deterministic phase2/client-anchors-113c.json across all 6 client DLLs."""
    loaded_pes: dict[str, tuple[Path, str, PeImage]] = {}
    missing_dlls: list[str] = []
    for mod in CLIENT_ANCHOR_MODULES:
        dll_name = dll_filenames.get(mod, f"{mod}.dll")
        try:
            dll_path = resolve_dll_path(d2_data_dir, dll_name)
        except FileNotFoundError:
            missing_dlls.append(f"{mod}:{dll_name}")
            continue
        try:
            pe = PeImage(dll_path)
        except (OSError, ValueError) as exc:
            fail(f"client-anchors: failed to parse PE {dll_path}: {exc}")
        loaded_pes[mod] = (dll_path, dll_path.name, pe)

    if not loaded_pes:
        fail(
            f"client-anchors: none of {list(CLIENT_ANCHOR_MODULES)} found in {d2_data_dir}"
        )

    ref_funcs: dict[str, dict[str, Any]] = ref_index.get("functions") or {}
    qname_by_mod, qname_global = build_ref_qname_index(ref_funcs)

    # Index ref assertions, unique strings, and short names per module (case-insensitive).
    ref_assert_inv: dict[str, dict[tuple[str, int], list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    ref_str_inv: dict[str, dict[str, list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    ref_name_inv: dict[str, dict[str, list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for rkey in sorted(ref_funcs.keys()):
        rfn = ref_funcs[rkey]
        rmod_l = str(rfn.get("module") or "").lower()
        for pair in rfn.get("sourceAssertions") or []:
            if isinstance(pair, (list, tuple)) and len(pair) == 2:
                try:
                    ap = (str(pair[0]).lower(), int(pair[1]))
                except (TypeError, ValueError):
                    continue
                ref_assert_inv[rmod_l][ap].append(rkey)
        for s in rfn.get("strings") or []:
            if isinstance(s, str):
                sl = s.lower()
                if len(sl) >= 6 and not is_source_path(sl):
                    ref_str_inv[rmod_l][sl].append(rkey)
        rname = str(rfn.get("name") or "").strip().lower()
        if rname and len(rname) >= 3:
            ref_name_inv[rmod_l][rname].append(rkey)

    # 1. Scan kb/**/*.md for documented .text VAs in loaded client DLLs.
    kb_vas_by_mod = _scan_kb_text_vas(repo_root, loaded_pes)

    # 2. Validate & pair client S1 dispatch tables (fail-closed <= 5% null-mask + 0 non-zero tail).
    client_dt_raw: dict[str, dict[str, Any]] = (
        ref_index.get("clientDispatchTables") or {}
    )
    dispatch_tables_out: dict[str, dict[str, Any]] = {}
    dispatch_summary: dict[str, dict[str, int]] = {}
    dt_seeds_by_mod: dict[str, set[int]] = defaultdict(set)
    # (mod, va_int) -> list of {table, index, offset, refQualifiedName, refKey, refFile, refLines}
    dt_slots_by_va: dict[tuple[str, int], list[dict[str, Any]]] = defaultdict(list)

    for tbl_name in sorted(client_dt_raw.keys()):
        rtbl = client_dt_raw[tbl_name]
        tbl_mod = str(rtbl.get("module") or "D2Client")
        if tbl_mod not in loaded_pes:
            continue
        _, _, pe = loaded_pes[tbl_mod]
        try:
            base_raw = (
                rtbl["baseAddressOverride"]
                if rtbl.get("baseAddressOverride") is not None
                else rtbl["baseAddress113c"]
            )
            base_va = parse_va(base_raw)
            count_113c = int(
                rtbl["countOverride"]
                if rtbl.get("countOverride") is not None
                else rtbl["count113c"]
            )
            stride = int(rtbl.get("stride") or 4)
            ptr_offsets = [int(o) for o in (rtbl.get("pointerOffsets") or [0])]
        except (KeyError, TypeError, ValueError) as exc:
            fail(f"client S1 table {tbl_name}: invalid metadata: {exc}")

        if not ptr_offsets:
            fail(f"client S1 table {tbl_name}: empty pointerOffsets")
        prefix_ok = bool(rtbl.get("prefixMatchWithZeroTail", False))

        try:
            rows_113 = pe.read_dispatch_table(base_va, stride, count_113c, ptr_offsets)
        except ValueError as exc:
            fail(f"client S1 table {tbl_name}: PE read error at {fmt_va(base_va)}: {exc}")

        ref_rows: list[dict[str, Any]] = list(rtbl.get("rows") or [])
        count_ref = len(ref_rows)
        overlap = min(count_113c, count_ref)

        tail_non_zero = 0
        if count_113c != count_ref:
            if count_113c > count_ref:
                for i in range(overlap, count_113c):
                    for off in ptr_offsets:
                        if rows_113[i][off] != 0:
                            tail_non_zero += 1
            else:
                for i in range(overlap, count_ref):
                    for off in ptr_offsets:
                        if _get_ref_row_field(ref_rows[i], off) is not None:
                            tail_non_zero += 1
            if not prefix_ok:
                fail(
                    f"client S1 table {tbl_name}: length mismatch 113c={count_113c} "
                    f"vs ref={count_ref} (prefixMatchWithZeroTail is false)"
                )
            if tail_non_zero > 0:
                fail(
                    f"client S1 table {tbl_name}: {tail_non_zero} non-zero excess tail "
                    f"slot(s) (113c={count_113c}, ref={count_ref})"
                )

        total_slots = overlap * len(ptr_offsets)
        mismatches = 0
        for i in range(overlap):
            for off in ptr_offsets:
                if bool(rows_113[i][off]) != (_get_ref_row_field(ref_rows[i], off) is not None):
                    mismatches += 1
        if total_slots == 0 or (mismatches / total_slots) > S1_MAX_MISMATCH_RATE:
            rate = (mismatches / total_slots * 100.0) if total_slots else 100.0
            fail(
                f"client S1 table {tbl_name}: null-mask mismatch {mismatches}/{total_slots} "
                f"({rate:.2f}% > {S1_MAX_MISMATCH_RATE * 100:.2f}%)"
            )

        slots_out: list[dict[str, Any]] = []
        unique_nz: set[int] = set()
        resolved_ref_cnt = 0
        for i in range(overlap):
            for off in ptr_offsets:
                va_113 = rows_113[i][off]
                sym_ref = _get_ref_row_field(ref_rows[i], off)
                if not va_113 and not sym_ref:
                    continue
                rkey = (
                    resolve_ref_qname(
                        sym_ref,
                        tbl_mod,
                        qname_by_mod,
                        qname_global,
                        ref_funcs,
                        require_unique=False,
                    )
                    if sym_ref
                    else None
                )
                if (
                    rkey is not None
                    and str(ref_funcs[rkey].get("module") or "").lower()
                    != tbl_mod.lower()
                ):
                    rkey = None
                rfn = ref_funcs.get(rkey) if rkey is not None else None
                if rkey is not None:
                    resolved_ref_cnt += 1
                srec = {
                    "index": i,
                    "offset": off,
                    "va": fmt_va(va_113) if va_113 else None,
                    "refQualifiedName": (rfn.get("qualifiedName") if rfn else sym_ref),
                    "refKey": rkey,
                    "refFile": rfn.get("file") if rfn else None,
                    "refLines": fmt_ref_lines(rfn) if rfn else None,
                }
                slots_out.append(srec)
                if va_113:
                    unique_nz.add(va_113)
                    if pe.in_code_section(va_113):
                        dt_seeds_by_mod[tbl_mod].add(va_113)
                    dt_slots_by_va[(tbl_mod, va_113)].append(
                        {"table": tbl_name, **srec}
                    )

        dispatch_tables_out[tbl_name] = {
            "module": tbl_mod,
            "baseAddress": fmt_va(base_va),
            "stride": stride,
            "count113c": count_113c,
            "countRef": count_ref,
            "overlap": overlap,
            "nonZeroCount": sum(1 for s in slots_out if s["va"] is not None),
            "uniqueNonZeroVas": len(unique_nz),
            "resolvedRefCount": resolved_ref_cnt,
            "mismatches": mismatches,
            "tailNonZero": tail_non_zero,
            "slots": slots_out,
        }
        dispatch_summary[tbl_name] = {
            "count113c": count_113c,
            "countRef": count_ref,
            "overlap": overlap,
            "uniqueNonZeroVas": len(unique_nz),
            "resolvedRefCount": resolved_ref_cnt,
            "mismatches": mismatches,
            "tailNonZero": tail_non_zero,
        }

    # 3. Per-DLL PE exports + single-pass assertion/string matching + unified byTarget map.
    modules_out: dict[str, dict[str, Any]] = {}
    summary_by_mod: dict[str, dict[str, int]] = {}
    by_target: dict[str, dict[str, Any]] = {}

    def _ensure_target(mod: str, dll_name: str, va_int: int, source: str) -> dict[str, Any]:
        va_s = fmt_va(va_int)
        tkey = f"{mod}:{va_s}"
        rec = by_target.get(tkey)
        if rec is None:
            rec = {
                "module": mod,
                "dll": dll_name,
                "va": va_s,
                "sources": [],
            }
            by_target[tkey] = rec
        if source not in rec["sources"]:
            rec["sources"].append(source)
        return rec

    def _set_primary_match(
        rec: dict[str, Any],
        rkey: str | None,
        qname: str | None,
        rfile: str | None,
        rlines: list[int] | None,
        signal: str,
    ) -> None:
        if rec.get("matchSignal"):
            return
        if not qname and not rkey:
            return
        rec["matchKey"] = rkey
        rec["refQualifiedName"] = qname
        rec["refFile"] = rfile
        rec["refLines"] = rlines
        rec["matchSignal"] = signal

    totals = {
        "exportsTotal": 0,
        "exportsNamed": 0,
        "assertionMatches": 0,
        "stringMatches": 0,
        "namedExportMatches": 0,
        "kbTextVas": 0,
        "dispatchTablesMatched": len(dispatch_tables_out),
        "dispatchUniqueHandlers": 0,
    }
    all_dt_handlers: set[tuple[str, int]] = set()

    for mod in CLIENT_ANCHOR_MODULES:
        if mod not in loaded_pes:
            continue
        dll_path, dll_name, pe = loaded_pes[mod]
        mod_l = mod.lower()

        # Exports
        raw_exports = pe.read_exports()
        exports_out: list[dict[str, Any]] = []
        # Seed only true function entrypoints (dispatch slots, S2C handlers, PE exports).
        # Do NOT seed kb/ VAs — kb/ docs frequently cite mid-function call sites.
        seeds: set[int] = set(dt_seeds_by_mod.get(mod, ()))

        # For D2Client, also seed S2C handler VAs if default table is mapped.
        if mod == "D2Client":
            scmd_va = DEFAULT_CLIENT_LAYOUT["d2clientTableVa"]
            scmd_cnt = DEFAULT_CLIENT_LAYOUT["d2clientCount"]
            if isinstance(scmd_va, int) and isinstance(scmd_cnt, int):
                try:
                    for hva, _, uhva in pe.read_scmd_table(scmd_va, scmd_cnt):
                        if hva and pe.in_code_section(hva):
                            seeds.add(hva)
                        if uhva and pe.in_code_section(uhva):
                            seeds.add(uhva)
                except ValueError:
                    pass

        raw_named_exp_cands: list[tuple[int, int, str, str]] = []
        ref_exp_claims: dict[str, set[int]] = defaultdict(set)
        va_exp_claims: dict[int, set[str]] = defaultdict(set)
        exp_named_cnt = 0
        for ordinal, eva, ename in raw_exports:
            in_code = pe.in_code_section(eva)
            if in_code:
                seeds.add(eva)
            if ename:
                exp_named_cnt += 1
            exports_out.append(
                {
                    "ordinal": ordinal,
                    "va": fmt_va(eva),
                    "name": ename,
                    "inCode": in_code,
                }
            )
            trec = _ensure_target(mod, dll_name, eva, "export")
            trec["exportOrdinal"] = ordinal
            if ename:
                trec["exportName"] = ename
                bname = _export_base_name(ename)
                cands = ref_name_inv.get(mod_l, {}).get(bname, []) if bname else []
                if len(cands) == 1:
                    rk = cands[0]
                    raw_named_exp_cands.append((ordinal, eva, ename, rk))
                    ref_exp_claims[rk].add(eva)
                    va_exp_claims[eva].add(rk)

        # Keep strictly unambiguous 1:1 (export VA <-> refKey) named-export matches.
        named_export_matches: list[dict[str, Any]] = []
        seen_exp_vas: set[int] = set()
        for ordinal, eva, ename, rk in raw_named_exp_cands:
            if (
                len(ref_exp_claims[rk]) != 1
                or len(va_exp_claims[eva]) != 1
                or eva in seen_exp_vas
            ):
                continue
            seen_exp_vas.add(eva)
            rfn = ref_funcs[rk]
            named_export_matches.append(
                {
                    "ordinal": ordinal,
                    "exportName": ename,
                    "va": fmt_va(eva),
                    "refKey": rk,
                    "refQualifiedName": rfn.get("qualifiedName"),
                    "refFile": rfn.get("file"),
                    "refLines": fmt_ref_lines(rfn),
                }
            )

        # Attach S1 dispatch slots FIRST (highest priority primary match).
        for (smod, sva), sslots in sorted(dt_slots_by_va.items()):
            if smod != mod:
                continue
            all_dt_handlers.add((smod, sva))
            trec = _ensure_target(mod, dll_name, sva, "dispatch_table")
            trec["dispatchSlots"] = [
                {
                    "table": s["table"],
                    "index": s["index"],
                    "offset": s["offset"],
                    "refQualifiedName": s["refQualifiedName"],
                }
                for s in sslots
            ]
            for s in sslots:
                if s["refQualifiedName"] or s["refKey"]:
                    _set_primary_match(
                        trec,
                        s["refKey"],
                        s["refQualifiedName"],
                        s["refFile"],
                        s["refLines"],
                        f"S1:{s['table']}[{s['index']}]",
                    )
                    break

        # Single-pass disassembly + assertion/string index.
        cache_p = None if no_disasm_cache else (out_dir / "disasm" / f"{dll_name}.asm")
        try:
            insns = disassemble_dll_once(dll_path, cache_path=cache_p)
        except (OSError, RuntimeError) as exc:
            fail(f"client-anchors: objdump failed for {dll_path}: {exc}")
        func_starts = find_function_boundaries(insns, pe=pe, seed_starts=seeds)
        hit_idx = find_string_and_assertion_hits(insns, pe=pe, func_starts=func_starts)
        dll_asserts: dict[tuple[str, int], list[int]] = hit_idx["assertions"]  # type: ignore[assignment]
        dll_strings: dict[str, list[int]] = hit_idx["strings"]  # type: ignore[assignment]
        source_files: list[str] = hit_idx["sourceFiles"]  # type: ignore[assignment]

        # Unique 1:1 (normSourcePath, line) assertion matches within the same module.
        a_pairs: dict[int, dict[str, list[list[Any]]]] = defaultdict(
            lambda: defaultdict(list)
        )
        r_a_inv = ref_assert_inv.get(mod_l, {})
        for ap, d_vas in dll_asserts.items():
            if len(d_vas) != 1:
                continue
            r_keys = r_a_inv.get(ap)
            if r_keys and len(r_keys) == 1:
                a_pairs[d_vas[0]][r_keys[0]].append([ap[0], ap[1]])

        # Drop conflicting 1:N / N:1 assertion claims.
        ref_a_claims: dict[str, set[int]] = defaultdict(set)
        for dva, rmap in a_pairs.items():
            if len(rmap) == 1:
                ref_a_claims[next(iter(rmap.keys()))].add(dva)
        assertion_matches: list[dict[str, Any]] = []
        matched_vas: set[int] = set()
        matched_refs: set[str] = set()
        for dva in sorted(a_pairs.keys()):
            rmap = a_pairs[dva]
            if len(rmap) != 1:
                continue
            rk, apairs = next(iter(rmap.items()))
            if len(ref_a_claims[rk]) != 1:
                continue
            rfn = ref_funcs[rk]
            matched_vas.add(dva)
            matched_refs.add(rk)
            assertion_matches.append(
                {
                    "va": fmt_va(dva),
                    "refKey": rk,
                    "refQualifiedName": rfn.get("qualifiedName"),
                    "refFile": rfn.get("file"),
                    "refLines": fmt_ref_lines(rfn),
                    "assertions": sorted(apairs),
                }
            )
            trec = _ensure_target(mod, dll_name, dva, "assertion")
            trec["matchedAssertions"] = sorted(apairs)
            _set_primary_match(
                trec,
                rk,
                rfn.get("qualifiedName"),
                rfn.get("file"),
                fmt_ref_lines(rfn),
                "S2:assert",
            )

        # Unique 1:1 non-source string matches (len >= 6) within the same module.
        s_pairs: dict[int, dict[str, list[str]]] = defaultdict(
            lambda: defaultdict(list)
        )
        r_s_inv = ref_str_inv.get(mod_l, {})
        for s_val, d_vas in dll_strings.items():
            if len(s_val) < 6 or is_source_path(s_val) or len(d_vas) != 1:
                continue
            r_keys = r_s_inv.get(s_val)
            if r_keys and len(r_keys) == 1:
                dva = d_vas[0]
                rk = r_keys[0]
                if dva in matched_vas or rk in matched_refs:
                    continue
                s_pairs[dva][rk].append(s_val)

        ref_s_claims: dict[str, set[int]] = defaultdict(set)
        for dva, rmap in s_pairs.items():
            if len(rmap) == 1:
                ref_s_claims[next(iter(rmap.keys()))].add(dva)
        string_matches: list[dict[str, Any]] = []
        for dva in sorted(s_pairs.keys()):
            rmap = s_pairs[dva]
            if len(rmap) != 1:
                continue
            rk, strs = next(iter(rmap.items()))
            if len(ref_s_claims[rk]) != 1:
                continue
            rfn = ref_funcs[rk]
            string_matches.append(
                {
                    "va": fmt_va(dva),
                    "refKey": rk,
                    "refQualifiedName": rfn.get("qualifiedName"),
                    "refFile": rfn.get("file"),
                    "refLines": fmt_ref_lines(rfn),
                    "strings": sorted(strs)[:10],
                }
            )
            trec = _ensure_target(mod, dll_name, dva, "string")
            trec["matchedStrings"] = sorted(strs)[:5]
            _set_primary_match(
                trec,
                rk,
                rfn.get("qualifiedName"),
                rfn.get("file"),
                fmt_ref_lines(rfn),
                "S2:str",
            )

        # Apply named-export primary matches if not already matched by S1/S2.
        for nem in named_export_matches:
            trec = _ensure_target(mod, dll_name, parse_va(nem["va"]), "export")
            _set_primary_match(
                trec,
                nem["refKey"],
                nem["refQualifiedName"],
                nem["refFile"],
                nem["refLines"],
                "export:name",
            )

        # Attach kb/ documented .text VAs.
        kb_map_raw = kb_vas_by_mod.get(mod, {})
        kb_map_out = {fmt_va(va): docs for va, docs in kb_map_raw.items()}
        for va, docs in kb_map_raw.items():
            trec = _ensure_target(mod, dll_name, va, "kb")
            trec["kbDocs"] = docs

        modules_out[mod] = {
            "dll": dll_name,
            "imageBase": fmt_va(pe.image_base),
            "exports": exports_out,
            "funcStarts": [fmt_va(v) for v in func_starts],
            "sourceFiles": source_files,
            "assertionMatches": assertion_matches,
            "stringMatches": string_matches,
            "namedExportMatches": named_export_matches,
            "kbVas": kb_map_out,
        }
        summary_by_mod[mod] = {
            "exportsTotal": len(exports_out),
            "exportsNamed": exp_named_cnt,
            "funcBoundaries": len(func_starts),
            "sourceFiles": len(source_files),
            "dllAssertionsTotal": len(dll_asserts),
            "assertionMatches": len(assertion_matches),
            "stringMatches": len(string_matches),
            "namedExportMatches": len(named_export_matches),
            "kbTextVas": len(kb_map_out),
        }
        totals["exportsTotal"] += len(exports_out)
        totals["exportsNamed"] += exp_named_cnt
        totals["assertionMatches"] += len(assertion_matches)
        totals["stringMatches"] += len(string_matches)
        totals["namedExportMatches"] += len(named_export_matches)
        totals["kbTextVas"] += len(kb_map_out)

    totals["dispatchUniqueHandlers"] = len(all_dt_handlers)
    totals["byTargetTotal"] = len(by_target)
    for rec in by_target.values():
        rec["sources"].sort()

    return {
        "schema": "d2w-client-anchors-v1",
        "summary": {
            "totals": totals,
            "byModule": summary_by_mod,
            "dispatchTables": dispatch_summary,
            "missingDlls": missing_dlls,
        },
        "dispatchTables": dispatch_tables_out,
        "modules": modules_out,
        "byTarget": dict(sorted(by_target.items())),
    }


def build_arg_parser() -> argparse.ArgumentParser:
    default_d2_data = os.environ.get("D2_DATA_DIR") or os.path.expanduser("~/d2-data")
    default_repo_root = _SCRIPT_DIR.parents[2]
    p = argparse.ArgumentParser(
        description="L1 full-graph 1.13c-to-1.14d matcher and client S2C 2-hop scanner."
    )
    p.add_argument(
        "--index",
        type=Path,
        default=Path(".cache/ref-audit/ref-index-114d.json"),
        help="Path to d2w-ref-index-v1 JSON (default: .cache/ref-audit/ref-index-114d.json)",
    )
    p.add_argument(
        "--d2-data",
        type=Path,
        default=Path(default_d2_data),
        help="Path to local v1.13c DLL directory (default: $D2_DATA_DIR or ~/d2-data)",
    )
    p.add_argument(
        "--repo-root",
        type=Path,
        default=default_repo_root,
        help="Repository root directory (default: auto-detected 3 levels up from script)",
    )
    p.add_argument(
        "--out-dir",
        type=Path,
        default=Path(".cache/ref-audit"),
        help="Output directory (default: .cache/ref-audit)",
    )
    p.add_argument(
        "--scope",
        choices=("pilot", "all"),
        default="pilot",
        help="Server output scope (always propagates S1-S3 on full manifest graph)",
    )
    p.add_argument(
        "--s3-rounds",
        type=int,
        default=MAX_S3_ROUNDS,
        help=f"Maximum S3 bidirectional propagation rounds (default: {MAX_S3_ROUNDS}; use 8 for Phase 2)",
    )
    p.add_argument(
        "--match-client-anchors",
        action="store_true",
        help="Emit <out_dir>/phase2/client-anchors-113c.json (PE exports, assertion/string matches, client S1 dispatch tables, kb/ VAs)",
    )
    p.add_argument(
        "--skip-server",
        action="store_true",
        help="Omit match-113c-114d.json",
    )
    p.add_argument(
        "--skip-client",
        action="store_true",
        help="Omit scmd-0x00-0xb4.json",
    )
    p.add_argument(
        "--no-disasm-cache",
        action="store_true",
        help="Disable <out_dir>/disasm/<dll_name>.asm disk caching",
    )
    p.add_argument(
        "--client-layout",
        type=Path,
        default=None,
        help="Optional JSON override for D2Net/D2Client S2C table layout",
    )
    p.add_argument(
        "--pin-file",
        type=Path,
        default=_SCRIPT_DIR / "PINNED_REF.json",
        help="Path to PINNED_REF.json (default: <script_dir>/PINNED_REF.json)",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    pin_data = load_json_required(args.pin_file, "PINNED_REF.json")
    dll_filenames: dict[str, str] = {
        str(k): str(v) for k, v in (pin_data.get("dllFilenames") or {}).items()
    }
    ref_index = load_json_required(args.index, "ref-index JSON")
    if not isinstance(ref_index, dict):
        fail(f"ref-index JSON must be an object: {args.index}")

    if not args.d2_data.is_dir():
        fail(f"missing --d2-data directory: {args.d2_data}")
    if not args.repo_root.is_dir():
        fail(f"missing --repo-root directory: {args.repo_root}")

    if args.s3_rounds < 0:
        fail(f"--s3-rounds must be >= 0 (got {args.s3_rounds})")

    if not args.skip_server:
        server_out = run_server_match(
            ref_index=ref_index,
            d2_data_dir=args.d2_data,
            repo_root=args.repo_root,
            out_dir=args.out_dir,
            scope=args.scope,
            no_disasm_cache=args.no_disasm_cache,
            dll_filenames=dll_filenames,
            s3_rounds=args.s3_rounds,
        )
        write_json_deterministic(args.out_dir / "match-113c-114d.json", server_out)

    if not args.skip_client:
        client_out = run_client_match(
            ref_index=ref_index,
            d2_data_dir=args.d2_data,
            repo_root=args.repo_root,
            client_layout_path=args.client_layout,
            dll_filenames=dll_filenames,
        )
        write_json_deterministic(args.out_dir / "scmd-0x00-0xb4.json", client_out)

    if args.match_client_anchors:
        anchors_out = run_client_anchors(
            ref_index=ref_index,
            d2_data_dir=args.d2_data,
            repo_root=args.repo_root,
            out_dir=args.out_dir,
            no_disasm_cache=args.no_disasm_cache,
            dll_filenames=dll_filenames,
        )
        write_json_deterministic(
            args.out_dir / "phase2" / "client-anchors-113c.json", anchors_out
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
