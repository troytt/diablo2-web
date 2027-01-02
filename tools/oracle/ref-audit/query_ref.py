#!/usr/bin/env python3
"""Read-only dossier query and .cache/-guarded Markdown workpack exporter.

Displays side-by-side local v1.13c native DLL disassembly (sole authoritative
ground truth) and aligned v1.14d external reference C++ slices (secondary
offline reference only; NEVER copy into the repository).

Refuses to write exported workpacks outside <repo_root>/.cache/ unless
--allow-outside-cache is explicitly supplied.

Exit codes:
  0  Success
  2  Output path outside <repo_root>/.cache/ (without --allow-outside-cache),
     missing/ambiguous target VA or S2C opcode, or missing required input file.
"""

from __future__ import annotations

import argparse
import bisect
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
    find_function_boundaries,
    resolve_dll_path,
    slice_function_insns,
)

SECONDARY_REF_NOTICE = (
    "> **1.14d secondary reference — verify against 1.13c objdump above; "
    "DO NOT copy into repo.**"
)
MAX_CALLER_CONTEXT_LINES = 200
MAX_S2C_INSN_LINES = 150
MAX_CLIENT_VA_INSN_LINES = 200
DEFAULT_STAGE_BATCH_SIZE = 15

_RET_INSN_RE = re.compile(r"^ret(?:\s|$)", re.IGNORECASE)
_UNCOND_TERM_RE = re.compile(r"^(?:ret|retn|jmp|ud2)(?:\s|$)", re.IGNORECASE)
_DIRECT_JMP_IMM_RE = re.compile(r"^jmp\s+0x([0-9a-fA-F]+)$", re.IGNORECASE)
_DIRECT_JCC_IMM_RE = re.compile(r"^j(?!mp\b)[a-z]+\s+0x([0-9a-fA-F]+)$", re.IGNORECASE)
_NOP_PAD_RE = re.compile(
    r"^(?:nop(?:\s|$)|xchg\s+ax\s*,\s*ax|data16\s+nop|mov\s+edi\s*,\s*edi|"
    r"lea\s+(?:e[a-z]{2})\s*,\s*\[(?:e[a-z]{2})(?:\+eiz\*1)?\+0x0\])$",
    re.IGNORECASE,
)


def fail(msg: str) -> NoReturn:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(2)


def load_json_required(path: Path, label: str) -> Any:
    if not path.is_file():
        fail(f"missing {label}: {path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"failed to read {label} ({path}): {exc}")


def check_cache_write_guard(
    out_dir: Path, repo_root: Path, allow_outside_cache: bool
) -> Path:
    """Fail-closed write guard enforcing outputs stay under <repo_root>/.cache/."""
    cache_root = (repo_root.resolve() / ".cache").resolve()
    target = out_dir.resolve()
    if not allow_outside_cache:
        try:
            target.relative_to(cache_root)
        except ValueError:
            fail(f"refusing to write ref workpack outside {cache_root}: {target}")
    return target


def safe_disasm_cache_path(
    artifact_path: Path,
    dll_name: str,
    repo_root: Path,
    no_disasm_cache: bool,
) -> Path | None:
    """Allow disasm disk caching ONLY under <repo_root>/.cache/."""
    if no_disasm_cache:
        return None
    cache_root = (repo_root.resolve() / ".cache").resolve()
    candidate = (
        artifact_path.resolve().parent / "disasm" / f"{dll_name}.asm"
    ).resolve()
    try:
        candidate.relative_to(cache_root)
    except ValueError:
        return None
    return candidate


def parse_va_int(raw: int | str) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"invalid VA: {raw!r}")
    if isinstance(raw, str):
        s = raw.strip()
        if s.lower().startswith("0x"):
            return int(s, 16)
        return int(s, 16)
    return int(raw)


def parse_va_spec(raw: str) -> tuple[str | None, str]:
    """Normalize '[Module:][0x]HEX' -> (module_lower_or_none, '0xXXXXXXXX')."""
    s = raw.strip()
    if not s:
        raise ValueError("empty VA specification")
    if ":" in s:
        mod_part, va_part = s.split(":", 1)
        mod_l = mod_part.strip().lower()
        if not mod_l:
            raise ValueError(f"empty module in VA specification: {raw!r}")
        va_int = parse_va_int(va_part)
        return (mod_l, f"0x{va_int:08X}")
    va_int = parse_va_int(s)
    return (None, f"0x{va_int:08X}")


def parse_opcode_hex(raw: str) -> int:
    s = raw.strip()
    if not s:
        raise ValueError("empty opcode")
    val = int(s, 16)
    if val < 0 or val > 0xFF:
        raise ValueError(f"opcode out of range 0x00..0xFF: {raw!r}")
    return val


def fmt_lines_tag(ref_file: str | None, ref_lines: Any) -> str:
    if not ref_file:
        return "—"
    if (
        isinstance(ref_lines, (list, tuple))
        and len(ref_lines) == 2
        and ref_lines[0] is not None
        and ref_lines[1] is not None
    ):
        return f"`{ref_file}:{int(ref_lines[0])}-{int(ref_lines[1])}`"
    return f"`{ref_file}`"


def valid_ref_lines(ref_lines: Any) -> tuple[int, int] | None:
    if (
        isinstance(ref_lines, (list, tuple))
        and len(ref_lines) == 2
        and ref_lines[0] is not None
        and ref_lines[1] is not None
    ):
        return (int(ref_lines[0]), int(ref_lines[1]))
    return None


class LazyRefIndex:
    """Loads ref-index-114d.json strictly on demand if embedded metadata is incomplete."""

    def __init__(self, index_path: Path) -> None:
        self._path = index_path
        self._loaded = False
        self._funcs: dict[str, dict[str, Any]] = {}
        self._qname_by_mod: dict[str, dict[str, str]] = {}
        self._qname_global: dict[str, str] = {}

    def _ensure(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if not self._path.is_file():
            return
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        funcs = data.get("functions")
        if not isinstance(funcs, dict):
            return
        self._funcs = funcs
        for key in sorted(funcs.keys()):
            fn = funcs[key]
            mod = str(fn.get("module") or "").lower()
            raw_q = str(fn.get("qualifiedName") or "").lstrip(":")
            nq = collapse_dup_ns(raw_q) if raw_q else ""
            if nq:
                self._qname_by_mod.setdefault(mod, {}).setdefault(nq, key)
                self._qname_global.setdefault(nq, key)

    def lookup_key(self, ref_key: str) -> tuple[str | None, tuple[int, int] | None]:
        self._ensure()
        fn = self._funcs.get(ref_key)
        if fn is None:
            return (None, None)
        return (fn.get("file"), valid_ref_lines([fn.get("startLine"), fn.get("endLine")]))

    def lookup_symbol(
        self, sym: str, module: str = ""
    ) -> tuple[str | None, tuple[int, int] | None]:
        self._ensure()
        if sym in self._funcs:
            return self.lookup_key(sym)
        nq = collapse_dup_ns(sym.strip().lstrip(":"))
        key = self._qname_by_mod.get(module.lower(), {}).get(nq)
        if key is None:
            key = self._qname_global.get(nq)
        if key is None:
            return (None, None)
        return self.lookup_key(key)


class LazyRefSource:
    """Reads and caches external reference C++ slices strictly on demand."""

    def __init__(self, ref_dir: Path) -> None:
        self._ref_dir = ref_dir
        self._lines_cache: dict[str, list[str] | None] = {}

    def _get_file_lines(self, rel_path: str) -> list[str] | None:
        if rel_path in self._lines_cache:
            return self._lines_cache[rel_path]
        full = self._ref_dir / rel_path
        if not full.is_file():
            self._lines_cache[rel_path] = None
            return None
        try:
            lines = full.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            self._lines_cache[rel_path] = None
            return None
        self._lines_cache[rel_path] = lines
        return lines

    def read_slice(
        self,
        rel_path: str,
        start_line: int,
        end_line: int,
        max_lines: int | None = None,
    ) -> str:
        lines = self._get_file_lines(rel_path)
        if lines is None:
            return f"_(reference source file unavailable: `{rel_path}`)_"
        lo = max(1, start_line)
        hi = min(len(lines), end_line)
        if lo > hi:
            return f"_(empty line range {start_line}-{end_line} in `{rel_path}`)_"
        total = hi - lo + 1
        truncated = False
        if max_lines is not None and total > max_lines:
            hi = lo + max_lines - 1
            truncated = True
        numbered = [f"{ln:5d} | {lines[ln - 1]}" for ln in range(lo, hi + 1)]
        if truncated:
            numbered.append(
                f"      | ... (truncated cleanly at {max_lines} of {total} lines)"
            )
        return "```cpp\n" + "\n".join(numbered) + "\n```"


class LazyDisasm:
    """Disassembles only queried DLLs, caching only under <repo_root>/.cache/."""

    def __init__(
        self,
        d2_data_dir: Path,
        dll_filenames: dict[str, str],
        artifact_path: Path,
        repo_root: Path,
        no_disasm_cache: bool,
    ) -> None:
        self._d2_data_dir = d2_data_dir
        self._dll_filenames = dll_filenames
        self._artifact_path = artifact_path
        self._repo_root = repo_root
        self._no_disasm_cache = no_disasm_cache
        self._cache: dict[str, tuple[str, list[tuple[int, str]], list[int]]] = {}

    def dll_name_for(self, module: str) -> str:
        norm = module.strip()
        if norm.lower().endswith(".dll"):
            norm = norm[:-4]
        for k, v in self._dll_filenames.items():
            if k.lower() == norm.lower():
                return v
        return f"{norm}.dll"

    def _ensure(self, module: str) -> tuple[str, list[tuple[int, str]], list[int]]:
        key = module.strip().lower()
        if key.endswith(".dll"):
            key = key[:-4]
        if key in self._cache:
            return self._cache[key]
        dll_name = self.dll_name_for(key)
        if not self._d2_data_dir.is_dir():
            fail(f"missing --d2-data directory: {self._d2_data_dir}")
        try:
            dll_path = resolve_dll_path(self._d2_data_dir, dll_name)
        except FileNotFoundError as exc:
            fail(f"missing DLL for module {module} ({dll_name}): {exc}")
        cpath = safe_disasm_cache_path(
            self._artifact_path, dll_name, self._repo_root, self._no_disasm_cache
        )
        try:
            insns = disassemble_dll_once(dll_path, cache_path=cpath)
        except (OSError, RuntimeError) as exc:
            fail(f"disassembly failed for {dll_path}: {exc}")
        addrs = [a for a, _ in insns]
        item = (dll_path.name, insns, addrs)
        self._cache[key] = item
        return item

    def infer_func_starts(self, module: str) -> set[int]:
        """Compute & cache heuristic function start VAs for unsized DLL slicing."""
        if not hasattr(self, "_starts_cache"):
            self._starts_cache: dict[str, set[int]] = {}
        key = module.strip().lower()
        if key.endswith(".dll"):
            key = key[:-4]
        if key in self._starts_cache:
            return self._starts_cache[key]
        dll_name, insns, _ = self._ensure(key)
        pe: PeImage | None = None
        seeds: set[int] = set()
        try:
            pe = PeImage(resolve_dll_path(self._d2_data_dir, dll_name))
            for _, eva, _ in pe.read_exports():
                if pe.in_code_section(eva):
                    seeds.add(eva)
        except (FileNotFoundError, OSError, ValueError):
            pe = None
        starts = set(find_function_boundaries(insns, pe=pe, seed_starts=seeds))
        self._starts_cache[key] = starts
        return starts

    def slice_fixed(
        self, module: str, va_int: int, size: int
    ) -> tuple[str, list[tuple[int, str]]]:
        dll_name, insns, addrs = self._ensure(module)
        return (dll_name, slice_function_insns(insns, va_int, size, addrs=addrs))

    def slice_handler(
        self,
        module: str,
        va_int: int,
        known_starts: set[int] | None = None,
        max_lines: int = MAX_S2C_INSN_LINES,
    ) -> tuple[str, list[tuple[int, str]], bool]:
        """Slice an unsized handler from va_int up to max_lines or next int3/padding/handler."""
        dll_name, insns, addrs = self._ensure(module)
        idx = bisect.bisect_left(addrs, va_int)
        if idx >= len(addrs) or addrs[idx] != va_int:
            # Start at nearest instruction >= va_int if misaligned/empty
            if idx >= len(addrs) or addrs[idx] > va_int + 16:
                return (dll_name, [], False)
        out: list[tuple[int, str]] = []
        truncated = False
        n = len(insns)
        saw_term = False
        term_jmp_target: int | None = None
        max_fwd_jcc = 0
        i = idx
        while i < n:
            addr, text = insns[i]
            if out:
                if known_starts and addr in known_starts and addr != va_int:
                    break
                if text.lower().startswith("int3"):
                    break
                if saw_term and _NOP_PAD_RE.match(text):
                    # Peek past NOP/LEA/mov-edi-edi alignment run; keep slicing if the
                    # terminator jumped to/over the next instruction (MSVC loop header
                    # `jmp <next>; lea reg,[reg+0x0]`) or an earlier forward jcc spans it.
                    j = i + 1
                    while j < n and _NOP_PAD_RE.match(insns[j][1]):
                        j += 1
                    next_non_pad = insns[j][0] if j < n else None
                    is_internal_pad = next_non_pad is not None and (
                        next_non_pad <= max_fwd_jcc
                        or (
                            term_jmp_target is not None
                            and next_non_pad <= term_jmp_target <= next_non_pad + 0x100
                        )
                    )
                    if not is_internal_pad:
                        break
            if len(out) >= max_lines:
                truncated = True
                break
            out.append((addr, text))
            if len(out) == 1 and _RET_INSN_RE.match(text):
                break
            if _NOP_PAD_RE.match(text):
                # Preserve saw_term/term_jmp_target across continued internal pad run.
                i += 1
                continue
            jm = _DIRECT_JMP_IMM_RE.match(text)
            if jm is not None:
                saw_term = True
                term_jmp_target = int(jm.group(1), 16)
            else:
                jccm = _DIRECT_JCC_IMM_RE.match(text)
                if jccm is not None:
                    tgt = int(jccm.group(1), 16)
                    if addr < tgt <= addr + 0x4000 and tgt > max_fwd_jcc:
                        max_fwd_jcc = tgt
                saw_term = bool(_UNCOND_TERM_RE.match(text))
                term_jmp_target = None
            i += 1
        return (dll_name, out, truncated)


def format_insns_block(
    insns: list[tuple[int, str]], truncated: bool = False, max_lines: int = 0
) -> str:
    if not insns:
        return "_(no disassembly instructions found at target VA)_"
    lines = [f"{addr:08x}: {text}" for addr, text in insns]
    if truncated:
        lines.append(f"; ... (truncated at {max_lines} instructions)")
    return "```asm\n" + "\n".join(lines) + "\n```"


def load_pin_dll_filenames(pin_file: Path) -> dict[str, str]:
    data = load_json_required(pin_file, "PINNED_REF.json")
    return {str(k): str(v) for k, v in (data.get("dllFilenames") or {}).items()}


def canon_module_name(raw_mod: str, dll_filenames: dict[str, str]) -> str:
    """Resolve canonical module casing (e.g. 'd2sound' / 'D2sound.dll' -> 'D2Sound')."""
    s = raw_mod.strip()
    if s.lower().endswith(".dll"):
        s = s[:-4]
    sl = s.lower()
    for k in dll_filenames:
        if k.lower() == sl:
            return k
    return s


def _slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "batch"


class TsSymbolLocator:
    """Lazily locates 1-based definition line numbers for TS symbols in kernFiles."""

    def __init__(self, repo_root: Path) -> None:
        self._repo_root = repo_root
        self._file_lines: dict[str, list[str] | None] = {}

    def find_line(self, rel_path: str | None, symbol: str | None) -> int | None:
        if not rel_path or not symbol or rel_path == "—" or symbol == "—":
            return None
        lines = self._file_lines.get(rel_path)
        if rel_path not in self._file_lines:
            fp = self._repo_root / rel_path
            if fp.is_file():
                try:
                    lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
                except OSError:
                    lines = None
            else:
                lines = None
            self._file_lines[rel_path] = lines
        if not lines:
            return None
        pat = re.compile(
            rf"^\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+{re.escape(symbol)}\b"
        )
        for idx, line in enumerate(lines, 1):
            if pat.search(line):
                return idx
        return None


class LazyClientAnchors:
    """Optional on-demand loader for phase2/client-anchors-113c.json."""

    def __init__(self, path: Path | None, *, required: bool = False) -> None:
        self._path = path
        self._required = required
        self._loaded = False
        self._by_mod_va: dict[tuple[str, str], dict[str, Any]] = {}
        self._starts_by_mod: dict[str, set[int]] = {}

    def _ensure(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if self._path is None:
            return
        if not self._path.is_file():
            if self._required:
                fail(f"missing --client-anchors JSON: {self._path}")
            return
        data = load_json_required(self._path, "client-anchors JSON")
        if not isinstance(data, dict):
            return
        raw_by = data.get("byTarget")
        if isinstance(raw_by, dict):
            for tk, rec in raw_by.items():
                if not isinstance(rec, dict):
                    continue
                try:
                    ml, vn = parse_va_spec(str(tk))
                except ValueError:
                    continue
                if ml is not None:
                    self._by_mod_va[(ml, vn)] = rec
        raw_mods = data.get("modules")
        if isinstance(raw_mods, dict):
            for mod, mdoc in raw_mods.items():
                if not isinstance(mdoc, dict):
                    continue
                st: set[int] = set()
                for raw_va in mdoc.get("funcStarts") or []:
                    try:
                        st.add(parse_va_int(raw_va))
                    except ValueError:
                        pass
                if st:
                    self._starts_by_mod[mod.lower()] = st

    def lookup(self, module: str, va_str: str) -> dict[str, Any] | None:
        self._ensure()
        ml = module.strip().lower()
        if ml.endswith(".dll"):
            ml = ml[:-4]
        try:
            vn = f"0x{parse_va_int(va_str):08X}"
        except ValueError:
            return None
        return self._by_mod_va.get((ml, vn))

    def func_starts(self, module: str) -> set[int] | None:
        self._ensure()
        ml = module.strip().lower()
        if ml.endswith(".dll"):
            ml = ml[:-4]
        return self._starts_by_mod.get(ml)


# ---------------------------------------------------------------------------
# Server (--va, --export-pilot-server)
# ---------------------------------------------------------------------------


class MatchLookup:
    """Normalized (module_lower, '0xXXXXXXXX') index over match-113c-114d.json."""

    def __init__(self, entries: list[dict[str, Any]]) -> None:
        self.entries = entries
        self._by_mod_va: dict[tuple[str, str], dict[str, Any]] = {}
        self._by_va: dict[str, list[dict[str, Any]]] = {}
        for e in entries:
            mod_l = str(e.get("module") or "").lower()
            try:
                va_norm = f"0x{parse_va_int(e['va']):08X}"
            except (KeyError, ValueError):
                continue
            self._by_mod_va[(mod_l, va_norm)] = e
            self._by_va.setdefault(va_norm, []).append(e)

    def resolve(self, raw: str, *, strict: bool = False) -> dict[str, Any] | None:
        try:
            mod_l, va_norm = parse_va_spec(raw)
        except ValueError as exc:
            if strict:
                fail(str(exc))
            return None
        if mod_l is not None:
            found = self._by_mod_va.get((mod_l, va_norm))
            if found is None and strict:
                fail(f"VA not found in match JSON: {raw}")
            return found
        hits = self._by_va.get(va_norm, [])
        if len(hits) == 1:
            return hits[0]
        if strict:
            if not hits:
                fail(f"VA not found in match JSON: {raw}")
            mods = ", ".join(f"{h['module']}:{h['va']}" for h in hits)
            fail(f"ambiguous VA {raw} (specify module prefix): {mods}")
        return None


def _resolve_server_ref_loc(
    entry: dict[str, Any], ref_index: LazyRefIndex
) -> tuple[str | None, tuple[int, int] | None]:
    rf = entry.get("refFile")
    rl = valid_ref_lines(entry.get("refLines"))
    if rf and rl is not None:
        return (str(rf), rl)
    mk = entry.get("matchKey")
    if mk:
        rf2, rl2 = ref_index.lookup_key(str(mk))
        return (rf or rf2, rl or rl2)
    return (str(rf) if rf else None, rl)


def render_va_dossier(
    entry: dict[str, Any],
    lookup: MatchLookup,
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    *,
    include_callees: bool = False,
    heading_level: int = 2,
) -> str:
    h = "#" * heading_level
    sub_h = "#" * (heading_level + 1)
    mod = str(entry["module"])
    va_str = f"0x{parse_va_int(entry['va']):08X}"
    va_int = parse_va_int(va_str)
    size = int(entry.get("size") or 0)
    name113c = str(entry.get("name113c") or "")
    ts_sym = entry.get("tsSymbol") or "—"
    kern_file = entry.get("kernFile") or "—"
    subsys = entry.get("subsystem") or "—"
    structural = bool(entry.get("structural", False))
    conf = str(entry.get("confidence") or "unmatched")
    score = int(entry.get("score") or 0)
    signals = entry.get("signals") or []
    flags = entry.get("flags") or []
    match_key = entry.get("matchKey")
    ref_qname = entry.get("refQualifiedName")
    ref_file, ref_lines = _resolve_server_ref_loc(entry, ref_index)
    callers = entry.get("callers") or []
    callees = entry.get("callees") or []

    out: list[str] = []
    tags: list[str] = []
    if entry.get("isCanary"):
        tags.append("CANARY")
    if entry.get("isCalleeOfCanary"):
        tags.append("CANARY-CALLEE")
    if structural:
        tags.append("STRUCTURAL")
    tag_suffix = f" [{' | '.join(tags)}]" if tags else ""
    out.append(f"{h} {mod}:{va_str} — `{name113c}`{tag_suffix}")
    out.append("")
    out.append("| Field | Value |")
    out.append("|---|---|")
    out.append(f"| **Module / VA / Size** | `{mod}` / `{va_str}` / `{size}` B |")
    out.append(f"| **kernFile** | `{kern_file}` |")
    out.append(f"| **tsSymbol** | `{ts_sym}` |")
    out.append(
        f"| **Subsystem / Structural / Unreached** | `{subsys}` / `{structural}` / `{bool(entry.get('isUnreached', False))}` |"
    )
    out.append(f"| **Confidence / Score** | `{conf}` ({score}) |")
    sig_str = ", ".join(f"`{s}`" for s in signals) if signals else "—"
    flag_str = ", ".join(f"`{f}`" for f in flags) if flags else "—"
    out.append(f"| **Signals** | {sig_str} |")
    out.append(f"| **Flags** | {flag_str} |")
    out.append(
        f"| **Ref Match (1.14d)** | `{ref_qname}` (`{match_key}`) |"
        if ref_qname
        else "| **Ref Match (1.14d)** | — |"
    )
    out.append(f"| **Ref Location** | {fmt_lines_tag(ref_file, ref_lines)} |")
    out.append(
        f"| **Callers ({len(callers)})** | "
        + (", ".join(f"`{c}`" for c in callers) if callers else "—")
        + " |"
    )
    out.append(
        f"| **Callees ({len(callees)})** | "
        + (", ".join(f"`{c}`" for c in callees) if callees else "—")
        + " |"
    )
    out.append("")

    # 1.13c authoritative objdump slice
    dll_name, insns = disasm.slice_fixed(mod, va_int, size)
    out.append(f"{sub_h} 1.13c Disassembly (`{dll_name}` @ `{va_str}`, {size}B)")
    out.append("")
    out.append(format_insns_block(insns))
    out.append("")

    # 1.14d secondary reference C++ slice
    if ref_file and ref_lines is not None:
        out.append(
            f"{sub_h} Reference C++ — `{ref_qname or match_key}` "
            f"(`{ref_file}:{ref_lines[0]}-{ref_lines[1]}`)"
        )
        out.append("")
        out.append(SECONDARY_REF_NOTICE)
        out.append("")
        out.append(ref_src.read_slice(ref_file, ref_lines[0], ref_lines[1]))
        out.append("")
    elif match_key:
        out.append(f"{sub_h} Reference C++ — `{ref_qname or match_key}`")
        out.append("")
        out.append(SECONDARY_REF_NOTICE)
        out.append("")
        out.append(
            f"_(source line bounds unavailable; file: `{ref_file or 'unknown'}`)_"
        )
        out.append("")

    # Top-3 candidates for non-exact/high matches
    candidates = entry.get("candidates") or []
    if conf not in ("exact", "high") and candidates:
        out.append(f"{sub_h} Top Candidates")
        out.append("")
        out.append("| # | Score | Ref Qualified Name | Location | Signals |")
        out.append("|---|---:|---|---|---|")
        for idx, cand in enumerate(candidates[:3], 1):
            cq = cand.get("refQualifiedName") or cand.get("refKey") or "—"
            cloc = fmt_lines_tag(cand.get("refFile"), cand.get("refLines"))
            csigs = ", ".join(f"`{s}`" for s in (cand.get("signals") or [])) or "—"
            out.append(f"| {idx} | {cand.get('score', 0)} | `{cq}` | {cloc} | {csigs} |")
        out.append("")

    # Aligned caller context when inlined_candidate is flagged
    if "inlined_candidate" in flags:
        out.append(f"{sub_h} Aligned Caller Context (`inlined_candidate`)")
        out.append("")
        emitted_any = False
        for raw_caller in callers:
            c_entry = lookup.resolve(str(raw_caller))
            if c_entry is None or not c_entry.get("matchKey"):
                continue
            crf, crl = _resolve_server_ref_loc(c_entry, ref_index)
            c_qname = c_entry.get("refQualifiedName") or c_entry.get("matchKey")
            c_va = f"{c_entry['module']}:{c_entry['va']}"
            out.append(
                f"#### Caller `{c_va}` (`{c_entry.get('name113c', '')}`) -> "
                f"`{c_qname}` ({fmt_lines_tag(crf, crl)}, `{c_entry.get('confidence')}`)"
            )
            out.append("")
            out.append(SECONDARY_REF_NOTICE)
            out.append("")
            if crf and crl is not None:
                out.append(
                    ref_src.read_slice(
                        crf, crl[0], crl[1], max_lines=MAX_CALLER_CONTEXT_LINES
                    )
                )
            else:
                out.append("_(caller reference source line bounds unavailable)_")
            out.append("")
            emitted_any = True
        if not emitted_any:
            out.append("_(no aligned caller entries present in match JSON)_")
            out.append("")

    # Depth-1 direct callee expansion (never recurse past Depth-1)
    if include_callees and callees:
        out.append(f"{sub_h} Direct Callees (Depth-1)")
        out.append("")
        for raw_callee in callees:
            ce = lookup.resolve(str(raw_callee))
            if ce is None:
                out.append(f"- `{raw_callee}`: _(not present in match JSON)_")
                out.append("")
                continue
            out.append(
                render_va_dossier(
                    ce,
                    lookup,
                    disasm,
                    ref_src,
                    ref_index,
                    include_callees=False,
                    heading_level=min(heading_level + 2, 4),
                )
            )

    return "\n".join(out).rstrip() + "\n"


def export_pilot_server(
    out_dir: Path,
    lookup: MatchLookup,
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    include_callees: bool,
) -> None:
    entries = lookup.entries
    canaries = sorted(
        [e for e in entries if e.get("isCanary")], key=lambda e: (e["module"], e["va"])
    )
    canary_callees = sorted(
        [e for e in entries if e.get("isCalleeOfCanary")],
        key=lambda e: (e["module"], e["va"]),
    )
    monai = sorted(
        [
            e
            for e in entries
            if e.get("inPilot")
            and not e.get("isCanary")
            and e.get("subsystem") == "MonAI"
        ],
        key=lambda e: (e["module"], e["va"]),
    )
    combat = sorted(
        [
            e
            for e in entries
            if e.get("inPilot")
            and not e.get("isCanary")
            and e.get("subsystem") == "Combat/SUnitDmg"
        ],
        key=lambda e: (e["module"], e["va"]),
    )
    other_pilot = sorted(
        [
            e
            for e in entries
            if e.get("inPilot")
            and not e.get("isCanary")
            and e.get("subsystem") not in ("MonAI", "Combat/SUnitDmg")
        ],
        key=lambda e: (e["module"], e["va"]),
    )

    monai_all = monai + other_pilot
    monai_mid = (len(monai_all) + 1) // 2
    monai_p1, monai_p2 = monai_all[:monai_mid], monai_all[monai_mid:]

    combat_mid = (len(combat) + 1) // 2
    combat_p1, combat_p2 = combat[:combat_mid], combat[combat_mid:]

    out_dir.mkdir(parents=True, exist_ok=True)

    def _write_batch(
        filename: str,
        title: str,
        batch: list[dict[str, Any]],
        expand_callees: bool,
    ) -> None:
        parts = [f"# {title}", "", SECONDARY_REF_NOTICE, ""]
        if not batch:
            parts.append("_(no entries in this batch)_")
            parts.append("")
        else:
            for e in batch:
                parts.append(
                    render_va_dossier(
                        e,
                        lookup,
                        disasm,
                        ref_src,
                        ref_index,
                        include_callees=expand_callees,
                        heading_level=2,
                    )
                )
                parts.append("---")
                parts.append("")
        (out_dir / filename).write_text("\n".join(parts), encoding="utf-8")

    # 01-flavie-canary-and-callees.md always includes canary's direct callees
    _write_batch(
        "01-flavie-canary-and-callees.md",
        "Server Pilot — Flavie Canary & Depth-1 Direct Callees",
        canaries,
        expand_callees=True,
    )
    _write_batch(
        "02-monai-part1.md",
        f"Server Pilot — MonAI Unreached Part 1 ({len(monai_p1)} VAs)",
        monai_p1,
        expand_callees=include_callees,
    )
    _write_batch(
        "03-monai-part2.md",
        f"Server Pilot — MonAI Unreached Part 2 ({len(monai_p2)} VAs)",
        monai_p2,
        expand_callees=include_callees,
    )
    _write_batch(
        "04-combat-sunitdmg-part1.md",
        f"Server Pilot — Combat/SUnitDmg Unreached Part 1 ({len(combat_p1)} VAs)",
        combat_p1,
        expand_callees=include_callees,
    )
    _write_batch(
        "05-combat-sunitdmg-part2.md",
        f"Server Pilot — Combat/SUnitDmg Unreached Part 2 ({len(combat_p2)} VAs)",
        combat_p2,
        expand_callees=include_callees,
    )

    # 00-index.md
    file_of: dict[tuple[str, str], str] = {}
    for fname, grp in (
        ("01-flavie-canary-and-callees.md", canaries + canary_callees),
        ("02-monai-part1.md", monai_p1),
        ("03-monai-part2.md", monai_p2),
        ("04-combat-sunitdmg-part1.md", combat_p1),
        ("05-combat-sunitdmg-part2.md", combat_p2),
    ):
        for e in grp:
            file_of[(e["module"], e["va"])] = fname

    core_all = canaries + monai_all + combat
    idx_lines = [
        "# Server Pilot Workpack Index",
        "",
        SECONDARY_REF_NOTICE,
        "",
        f"- **Core pilot VAs**: {len(core_all)} (Canary: {len(canaries)}, MonAI: {len(monai)}, Combat/SUnitDmg: {len(combat)})",
        f"- **Canary Depth-1 callees**: {len(canary_callees)}",
        "",
        "## Core Pilot Targets",
        "",
        "| # | Module | VA | Size | Subsystem | Confidence | Score | Ref Qualified Name | Flags | Workpack |",
        "|---:|---|---|---:|---|---|---:|---|---|---|",
    ]
    for i, e in enumerate(core_all, 1):
        sub = "Canary(MonAI)" if e.get("isCanary") else (e.get("subsystem") or "—")
        rq = f"`{e['refQualifiedName']}`" if e.get("refQualifiedName") else "—"
        fl = ", ".join(f"`{f}`" for f in (e.get("flags") or [])) or "—"
        wf = file_of.get((e["module"], e["va"]), "—")
        idx_lines.append(
            f"| {i} | `{e['module']}` | `{e['va']}` | {e.get('size', 0)} | `{sub}` | "
            f"`{e.get('confidence')}` | {e.get('score', 0)} | {rq} | {fl} | [{wf}]({wf}) |"
        )
    idx_lines.append("")
    if canary_callees:
        idx_lines.extend(
            [
                "## Canary Depth-1 Callees",
                "",
                "| # | Module | VA | Size | Confidence | Score | Ref Qualified Name | Flags | Workpack |",
                "|---:|---|---|---:|---|---:|---|---|---|",
            ]
        )
        for i, e in enumerate(canary_callees, 1):
            rq = f"`{e['refQualifiedName']}`" if e.get("refQualifiedName") else "—"
            fl = ", ".join(f"`{f}`" for f in (e.get("flags") or [])) or "—"
            idx_lines.append(
                f"| {i} | `{e['module']}` | `{e['va']}` | {e.get('size', 0)} | "
                f"`{e.get('confidence')}` | {e.get('score', 0)} | {rq} | {fl} | "
                "[01-flavie-canary-and-callees.md](01-flavie-canary-and-callees.md) |"
            )
        idx_lines.append("")

    (out_dir / "00-index.md").write_text("\n".join(idx_lines), encoding="utf-8")


# ---------------------------------------------------------------------------
# Phase 2: Server Stage Workpack Exporter (--export-server-stage)
# ---------------------------------------------------------------------------


def _load_server_stage_entries(
    manifest_path: Path, stage_filter: int | None
) -> tuple[str, list[dict[str, Any]]]:
    data = load_json_required(manifest_path, "stage manifest JSON")
    raw_entries: list[Any]
    stage_title = f"Stage {stage_filter}" if stage_filter is not None else "All Stages"
    if isinstance(data, list):
        raw_entries = data
    elif isinstance(data, dict):
        if isinstance(data.get("entries"), list):
            raw_entries = data["entries"]
        elif isinstance(data.get("targets"), list):
            raw_entries = data["targets"]
        else:
            fail(f"stage manifest missing 'entries' or 'targets' list: {manifest_path}")
        if stage_filter is not None and isinstance(data.get("stages"), dict):
            smeta = data["stages"].get(f"stage{stage_filter}")
            if isinstance(smeta, dict) and smeta.get("name"):
                stage_title = f"Stage {stage_filter}: {smeta['name']}"
    else:
        fail(f"stage manifest must be JSON object or list: {manifest_path}")

    selected: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_entries):
        if isinstance(item, str):
            if stage_filter is not None:
                continue
            selected.append({"target": item, "stage": 0, "subsystem": ""})
            continue
        if not isinstance(item, dict):
            fail(f"stage manifest entry[{idx}] must be string or object")
        st_val = item.get("stage")
        if stage_filter is not None:
            if st_val is None or int(st_val) != stage_filter:
                continue
        tgt = item.get("target")
        if not tgt:
            mod = item.get("module")
            va = item.get("va")
            if not va:
                fail(f"stage manifest entry[{idx}] missing 'target'/'va'")
            tgt = f"{mod}:{va}" if mod else str(va)
        rec = dict(item)
        rec["target"] = str(tgt)
        selected.append(rec)

    if not selected:
        fail(
            f"stage manifest {manifest_path} yielded 0 entries"
            + (f" for --stage {stage_filter}" if stage_filter is not None else "")
        )
    return (stage_title, selected)


def export_server_stage(
    out_dir: Path,
    manifest_path: Path,
    stage_filter: int | None,
    batch_size: int,
    lookup: MatchLookup,
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    repo_root: Path,
    include_callees: bool,
) -> None:
    """Export frozen Phase 2 Server Stage targets joined against --scope all match JSON."""
    if batch_size < 1:
        fail(f"--batch-size must be >= 1 (got {batch_size})")
    stage_title, raw_items = _load_server_stage_entries(manifest_path, stage_filter)
    ts_loc = TsSymbolLocator(repo_root)

    resolved: list[tuple[dict[str, Any], dict[str, Any], int | None]] = []
    missing: list[str] = []
    seen_keys: set[tuple[str, str]] = set()
    for mitem in raw_items:
        entry = lookup.resolve(mitem["target"], strict=False)
        if entry is None:
            missing.append(mitem["target"])
            continue
        va_norm = f"0x{parse_va_int(entry['va']):08X}"
        dk = (str(entry["module"]), va_norm)
        if dk in seen_keys:
            continue
        seen_keys.add(dk)
        kline = ts_loc.find_line(
            entry.get("kernFile") or mitem.get("kernFile"),
            entry.get("tsSymbol") or mitem.get("tsSymbol"),
        )
        resolved.append((mitem, entry, kline))

    if missing:
        head = ", ".join(missing[:10])
        extra = f" (+{len(missing) - 10} more)" if len(missing) > 10 else ""
        fail(
            f"{len(missing)} frozen stage target(s) missing from --match "
            f"(regenerate match-113c-114d.json with --scope all): {head}{extra}"
        )

    # Sort deterministically by (stage, subsystem, module, va).
    resolved.sort(
        key=lambda t: (
            int(t[0].get("stage") or 0),
            str(t[0].get("subsystem") or t[1].get("subsystem") or ""),
            str(t[1]["module"]),
            f"0x{parse_va_int(t[1]['va']):08X}",
        )
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    batches_meta: list[dict[str, Any]] = []
    entries_meta: list[dict[str, Any]] = []
    by_conf: dict[str, int] = {}

    # Chunk within (stage, subsystem) groups so every batch is subsystem-cohesive.
    groups: list[tuple[str, list[tuple[dict[str, Any], dict[str, Any], int | None]]]] = []
    for item in resolved:
        sub = str(item[0].get("subsystem") or item[1].get("subsystem") or "general")
        if not groups or groups[-1][0] != sub:
            groups.append((sub, [item]))
        else:
            groups[-1][1].append(item)

    batch_num = 0
    for sub, grp in groups:
        sub_slug = _slugify(sub)
        for start in range(0, len(grp), batch_size):
            batch_num += 1
            chunk = grp[start : start + batch_size]
            fname = f"batch-{batch_num:02d}-{sub_slug}.md"
            total_bytes = sum(int(e.get("size") or 0) for _, e, _ in chunk)
            parts = [
                f"# {stage_title} — Batch {batch_num:02d}: `{sub}` ({len(chunk)} VAs, {total_bytes:,} B)",
                "",
                SECONDARY_REF_NOTICE,
                "",
            ]
            batch_targets: list[str] = []
            for mitem, entry, kline in chunk:
                mod = str(entry["module"])
                va_str = f"0x{parse_va_int(entry['va']):08X}"
                tstr = f"{mod}:{va_str}"
                batch_targets.append(tstr)
                kfile = entry.get("kernFile") or mitem.get("kernFile") or ""
                ts_sym = entry.get("tsSymbol") or mitem.get("tsSymbol") or ""
                is_mp = bool(mitem.get("isMultiplayerBlindspot", False))
                structural = bool(mitem.get("structural", entry.get("structural", False)))
                conf = str(entry.get("confidence") or "unmatched")
                by_conf[conf] = by_conf.get(conf, 0) + 1

                # Overlay frozen subsystem/structural onto a shallow copy if match entry is bare
                # (e.g. when a VA transitioned to T3-executed post-D1c).
                dossier_entry = dict(entry)
                if not dossier_entry.get("subsystem") and sub:
                    dossier_entry["subsystem"] = sub
                dossier_entry["structural"] = structural

                kptr = f"`{kfile}:{kline}`" if kfile and kline else (f"`{kfile}`" if kfile else "—")
                mp_badge = " | **MP-54 Blindspot**: `true`" if is_mp else ""
                parts.append(
                    f"<!-- target: {tstr} | batch: {fname} -->\n"
                    f"**TS Pointer**: {kptr} (`{ts_sym or '—'}`){mp_badge}\n"
                )
                parts.append(
                    render_va_dossier(
                        dossier_entry,
                        lookup,
                        disasm,
                        ref_src,
                        ref_index,
                        include_callees=include_callees,
                        heading_level=2,
                    )
                )
                parts.append("---")
                parts.append("")
                entries_meta.append(
                    {
                        "target": tstr,
                        "stage": int(mitem.get("stage") or stage_filter or 0),
                        "module": mod,
                        "va": va_str,
                        "size": int(entry.get("size") or 0),
                        "subsystem": sub,
                        "structural": structural,
                        "isUnreachedNow": bool(entry.get("isUnreached", False)),
                        "isMultiplayerBlindspot": is_mp,
                        "kernFile": kfile or None,
                        "kernLine": kline,
                        "tsSymbol": ts_sym or None,
                        "confidence": conf,
                        "score": int(entry.get("score") or 0),
                        "refQualifiedName": entry.get("refQualifiedName"),
                        "refFile": entry.get("refFile"),
                        "refLines": entry.get("refLines"),
                        "flags": list(entry.get("flags") or []),
                        "batchFile": fname,
                    }
                )
            (out_dir / fname).write_text("\n".join(parts), encoding="utf-8")
            batches_meta.append(
                {
                    "file": fname,
                    "subsystem": sub,
                    "count": len(chunk),
                    "totalBytes": total_bytes,
                    "targets": batch_targets,
                }
            )

    # Write 00-index.md
    total_bytes_all = sum(b["totalBytes"] for b in batches_meta)
    eh_cnt = by_conf.get("exact", 0) + by_conf.get("high", 0)
    mp_cnt = sum(1 for e in entries_meta if e["isMultiplayerBlindspot"])
    idx_lines = [
        f"# Server Phase 2 Workpack Index — {stage_title}",
        "",
        SECONDARY_REF_NOTICE,
        "",
        f"- **Targets**: {len(entries_meta)} ({total_bytes_all:,} B) across {len(batches_meta)} batch(es) (batchSize={batch_size})",
        f"- **Confidence**: `{json.dumps(by_conf, sort_keys=True)}` (E+H: {eh_cnt}/{len(entries_meta)} = {(eh_cnt / len(entries_meta) * 100.0):.1f}%)",
        f"- **MP-54 blindspots**: {mp_cnt}",
        "",
        "| # | Target | Size | Subsystem | Struct | MP54 | Conf (Score) | TS Pointer | Ref Match | Batch |",
        "|---:|---|---:|---|---|---|---|---|---|---|",
    ]
    for i, em in enumerate(entries_meta, 1):
        kptr = (
            f"`{em['kernFile']}:{em['kernLine']}`"
            if em["kernFile"] and em["kernLine"]
            else (f"`{em['kernFile']}`" if em["kernFile"] else "—")
        )
        rq = f"`{em['refQualifiedName'].rsplit('::', 1)[-1]}`" if em["refQualifiedName"] else "—"
        idx_lines.append(
            f"| {i} | `{em['target']}` | {em['size']} | `{em['subsystem']}` | "
            f"{'Y' if em['structural'] else 'N'} | {'MP' if em['isMultiplayerBlindspot'] else '—'} | "
            f"`{em['confidence']}` ({em['score']}) | {kptr} | {rq} | [{em['batchFile']}]({em['batchFile']}) |"
        )
    idx_lines.append("")
    (out_dir / "00-index.md").write_text("\n".join(idx_lines), encoding="utf-8")

    # Write 00-index.json
    index_doc = {
        "schema": "d2w-server-stage-workpack-v1",
        "stage": stage_filter,
        "stageTitle": stage_title,
        "totalTargets": len(entries_meta),
        "totalBytes": total_bytes_all,
        "batchSize": batch_size,
        "byConfidence": dict(sorted(by_conf.items())),
        "mp54Count": mp_cnt,
        "batches": batches_meta,
        "entries": entries_meta,
    }
    (out_dir / "00-index.json").write_text(
        json.dumps(index_doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------------------
# Phase 2: Client VA Dossier & Stage Exporter (--client-va, --export-client-stage)
# ---------------------------------------------------------------------------


def render_client_va_dossier(
    module: str,
    va_str: str,
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    anchors: LazyClientAnchors,
    *,
    meta: dict[str, Any] | None = None,
    ref_symbol: str | None = None,
    max_insns: int = MAX_CLIENT_VA_INSN_LINES,
    heading_level: int = 2,
) -> str:
    h = "#" * heading_level
    sub_h = "#" * (heading_level + 1)
    va_int = parse_va_int(va_str)
    va_norm = f"0x{va_int:08X}"
    tkey = f"{module}:{va_norm}"
    anc = anchors.lookup(module, va_norm) or {}
    meta = meta or {}

    exp_ord = anc.get("exportOrdinal")
    exp_name = anc.get("exportName")
    exp_str = (
        f"`#{exp_ord}`" + (f" (`{exp_name}`)" if exp_name else " (ordinal-only)")
        if exp_ord is not None
        else "—"
    )
    slots = anc.get("dispatchSlots") or []
    slots_str = (
        ", ".join(f"`{s['table']}[{s['index']}]`" for s in slots) if slots else "—"
    )
    kb_docs = list(anc.get("kbDocs") or [])
    for kd in meta.get("kbDocs") or []:
        if kd not in kb_docs:
            kb_docs.append(str(kd))
    ts_files = [str(f) for f in (meta.get("tsFiles") or [])]
    group_id = meta.get("groupId") or "—"
    source_tag = meta.get("source") or (
        ", ".join(anc.get("sources") or []) if anc.get("sources") else "manual"
    )

    rq = ref_symbol or meta.get("refQualifiedName") or anc.get("refQualifiedName")
    rkey = meta.get("refKey") or anc.get("matchKey")
    rsig = anc.get("matchSignal") or ("explicit" if (ref_symbol or meta.get("refQualifiedName")) else "—")
    rf = meta.get("refFile") or anc.get("refFile")
    rl = valid_ref_lines(meta.get("refLines")) or valid_ref_lines(anc.get("refLines"))
    if rq and (not rf or rl is None):
        rf2, rl2 = ref_index.lookup_symbol(str(rq), module=module)
        rf = rf or rf2
        rl = rl or rl2
    elif rkey and (not rf or rl is None):
        rf2, rl2 = ref_index.lookup_key(str(rkey))
        rf = rf or rf2
        rl = rl or rl2

    fixed_size = meta.get("size")
    if isinstance(fixed_size, int) and fixed_size > 0:
        dll_name, insns = disasm.slice_fixed(module, va_int, fixed_size)
        trunc = False
    else:
        known_starts = anchors.func_starts(module)
        if known_starts is None:
            known_starts = disasm.infer_func_starts(module)
        dll_name, insns, trunc = disasm.slice_handler(
            module, va_int, known_starts=known_starts, max_lines=max_insns
        )

    title_suffix = f" — `{exp_name}`" if exp_name else (f" — `#{exp_ord}`" if exp_ord is not None else "")
    out = [
        f"{h} {tkey}{title_suffix}",
        "",
        "| Field | Value |",
        "|---|---|",
        f"| **Module / DLL / VA** | `{module}` / `{dll_name}` / `{va_norm}` |",
        f"| **Group / Source** | `{group_id}` / `{source_tag}` |",
        f"| **PE Export** | {exp_str} |",
        f"| **Dispatch Slots** | {slots_str} |",
        f"| **tsFiles ({len(ts_files)})** | "
        + (", ".join(f"`{p}`" for p in ts_files) if ts_files else "—")
        + " |",
        f"| **kbDocs ({len(kb_docs)})** | "
        + (", ".join(f"`{p}`" for p in kb_docs) if kb_docs else "—")
        + " |",
        f"| **Ref Match (1.14d)** | "
        + (f"`{rq}` ({f'`{rkey}`, ' if rkey else ''}signal: `{rsig}`)" if rq else "—")
        + " |",
        f"| **Ref Location** | {fmt_lines_tag(rf, rl)} |",
        "",
        f"{sub_h} 1.13c Disassembly (`{dll_name}` @ `{va_norm}`, {len(insns)} insns)",
        "",
        format_insns_block(insns, truncated=trunc, max_lines=max_insns),
        "",
    ]

    if rq and rf and rl is not None:
        out.extend(
            [
                f"{sub_h} Reference C++ — `{rq}` (`{rf}:{rl[0]}-{rl[1]}`)",
                "",
                SECONDARY_REF_NOTICE,
                "",
                ref_src.read_slice(rf, rl[0], rl[1]),
                "",
            ]
        )
    elif rq:
        out.extend(
            [
                f"{sub_h} Reference C++ — `{rq}`",
                "",
                SECONDARY_REF_NOTICE,
                "",
                f"_(source line bounds unavailable; file: `{rf or 'unknown'}`)_",
                "",
            ]
        )

    return "\n".join(out).rstrip() + "\n"


def _load_client_targets_file(
    targets_path: Path, dll_filenames: dict[str, str]
) -> tuple[str, list[dict[str, Any]]]:
    data = load_json_required(targets_path, "client targets JSON")
    title = targets_path.stem
    if isinstance(data, list):
        raw_list = data
    elif isinstance(data, dict):
        if isinstance(data.get("name"), str) and data["name"].strip():
            title = data["name"].strip()
        elif isinstance(data.get("stageName"), str) and data["stageName"].strip():
            title = data["stageName"].strip()
        if isinstance(data.get("targets"), list):
            raw_list = data["targets"]
        elif isinstance(data.get("entries"), list):
            raw_list = data["entries"]
        else:
            fail(f"client targets JSON missing 'targets' or 'entries' list: {targets_path}")
    else:
        fail(f"client targets JSON must be list or object: {targets_path}")

    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for idx, entry in enumerate(raw_list):
        if isinstance(entry, str):
            raw_t = entry
            rec: dict[str, Any] = {}
        elif isinstance(entry, dict):
            raw_t = str(entry.get("target") or "")
            if not raw_t and entry.get("module") and entry.get("va"):
                raw_t = f"{entry['module']}:{entry['va']}"
            rec = dict(entry)
        else:
            fail(f"client targets entry[{idx}] must be string or object")
        try:
            mod_l, va_norm = parse_va_spec(raw_t)
        except ValueError as exc:
            fail(f"client targets entry[{idx}]: {exc}")
        if mod_l is None:
            fail(f"client targets entry[{idx}] requires DLL:0xVA module prefix: {raw_t!r}")
        canon_mod = canon_module_name(mod_l, dll_filenames)
        dk = (canon_mod, va_norm)
        if dk in seen:
            continue
        seen.add(dk)
        rec["module"] = canon_mod
        rec["va"] = va_norm
        rec["target"] = f"{canon_mod}:{va_norm}"
        items.append(rec)

    if not items:
        fail(f"client targets JSON yielded 0 entries: {targets_path}")
    return (title, items)


def export_client_stage(
    out_dir: Path,
    targets_path: Path,
    batch_size: int,
    max_insns: int,
    dll_filenames: dict[str, str],
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    anchors: LazyClientAnchors,
) -> None:
    """Export frozen Phase 2 Client Stage targets into batched Markdown workpacks."""
    if batch_size < 1:
        fail(f"--batch-size must be >= 1 (got {batch_size})")
    title, items = _load_client_targets_file(targets_path, dll_filenames)
    items.sort(key=lambda r: (str(r.get("groupId") or ""), r["module"], r["va"]))

    out_dir.mkdir(parents=True, exist_ok=True)
    groups: list[tuple[str, list[dict[str, Any]]]] = []
    for it in items:
        gid = str(it.get("groupId") or it["module"])
        if not groups or groups[-1][0] != gid:
            groups.append((gid, [it]))
        else:
            groups[-1][1].append(it)

    batches_meta: list[dict[str, Any]] = []
    entries_meta: list[dict[str, Any]] = []
    batch_num = 0
    for gid, grp in groups:
        gslug = _slugify(gid)
        for start in range(0, len(grp), batch_size):
            batch_num += 1
            chunk = grp[start : start + batch_size]
            fname = f"batch-{batch_num:02d}-{gslug}.md"
            parts = [
                f"# Client Phase 2 Workpack — {title} — Batch {batch_num:02d}: `{gid}` ({len(chunk)} targets)",
                "",
                SECONDARY_REF_NOTICE,
                "",
            ]
            for it in chunk:
                parts.append(
                    render_client_va_dossier(
                        it["module"],
                        it["va"],
                        disasm,
                        ref_src,
                        ref_index,
                        anchors,
                        meta=it,
                        max_insns=max_insns,
                        heading_level=2,
                    )
                )
                parts.append("---")
                parts.append("")
                anc = anchors.lookup(it["module"], it["va"]) or {}
                entries_meta.append(
                    {
                        "target": it["target"],
                        "module": it["module"],
                        "dll": disasm.dll_name_for(it["module"]),
                        "va": it["va"],
                        "groupId": it.get("groupId"),
                        "source": it.get("source"),
                        "tsFiles": list(it.get("tsFiles") or []),
                        "refQualifiedName": it.get("refQualifiedName")
                        or anc.get("refQualifiedName"),
                        "exportOrdinal": anc.get("exportOrdinal"),
                        "exportName": anc.get("exportName"),
                        "kbDocsCount": len(anc.get("kbDocs") or []),
                        "batchFile": fname,
                    }
                )
            (out_dir / fname).write_text("\n".join(parts), encoding="utf-8")
            batches_meta.append(
                {
                    "file": fname,
                    "groupId": gid,
                    "count": len(chunk),
                    "targets": [it["target"] for it in chunk],
                }
            )

    matched_cnt = sum(1 for e in entries_meta if e["refQualifiedName"])
    idx_lines = [
        f"# Client Phase 2 Workpack Index — {title}",
        "",
        SECONDARY_REF_NOTICE,
        "",
        f"- **Targets**: {len(entries_meta)} across {len(batches_meta)} batch(es) (batchSize={batch_size})",
        f"- **With Ref Match**: {matched_cnt}/{len(entries_meta)}",
        "",
        "| # | Target | DLL | Group | Export | Ref Match | tsFiles | kbDocs | Batch |",
        "|---:|---|---|---|---|---|---:|---:|---|",
    ]
    for i, em in enumerate(entries_meta, 1):
        exp = (
            f"`#{em['exportOrdinal']}`" + (f" `{em['exportName']}`" if em["exportName"] else "")
            if em["exportOrdinal"] is not None
            else "—"
        )
        rq = f"`{em['refQualifiedName'].rsplit('::', 1)[-1]}`" if em["refQualifiedName"] else "—"
        idx_lines.append(
            f"| {i} | `{em['target']}` | `{em['dll']}` | `{em['groupId'] or '—'}` | "
            f"{exp} | {rq} | {len(em['tsFiles'])} | {em['kbDocsCount']} | "
            f"[{em['batchFile']}]({em['batchFile']}) |"
        )
    idx_lines.append("")
    (out_dir / "00-index.md").write_text("\n".join(idx_lines), encoding="utf-8")

    index_doc = {
        "schema": "d2w-client-stage-workpack-v1",
        "title": title,
        "totalTargets": len(entries_meta),
        "matchedTargets": matched_cnt,
        "batchSize": batch_size,
        "batches": batches_meta,
        "entries": entries_meta,
    }
    (out_dir / "00-index.json").write_text(
        json.dumps(index_doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------------------
# Client (--s2c, --export-pilot-client)
# ---------------------------------------------------------------------------


def _collect_known_s2c_starts(entries: list[dict[str, Any]]) -> set[int]:
    starts: set[int] = set()
    for e in entries:
        for field in ("handlerVa", "unitHandlerVa"):
            raw = e.get(field)
            if raw:
                try:
                    v = parse_va_int(raw)
                    if v:
                        starts.add(v)
                except ValueError:
                    pass
    return starts


def _resolve_s2c_ref_loc(
    entry: dict[str, Any], ref_index: LazyRefIndex
) -> tuple[str | None, str | None, tuple[int, int] | None]:
    """Return (active_ref_symbol, ref_file, (start, end) | None).

    For handlerKind == 'unit', ALWAYS targets refUnitHandler (never the shared
    ReceiveIgnoreShared3 outer stub).
    """
    is_unit = entry.get("handlerKind") == "unit"
    active_sym = entry.get("refUnitHandler") if is_unit else entry.get("refHandler")
    rf = entry.get("refFile")
    rl = valid_ref_lines(entry.get("refLines"))
    if active_sym:
        # Prefer explicit index resolution for active_sym if embedded loc is missing
        if not rf or rl is None:
            rf2, rl2 = ref_index.lookup_symbol(str(active_sym), module="D2Client")
            rf = rf or rf2
            rl = rl or rl2
    return (str(active_sym) if active_sym else None, str(rf) if rf else None, rl)


def render_s2c_dossier(
    entry: dict[str, Any],
    known_starts: set[int],
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
    *,
    heading_level: int = 2,
) -> str:
    h = "#" * heading_level
    sub_h = "#" * (heading_level + 1)
    op = int(entry["opcode"])
    op_hex = str(entry.get("opcodeHex") or f"0x{op:02X}")
    kind = str(entry.get("handlerKind") or "unknown")
    is_noop = bool(entry.get("isNoop113c", False))
    h_va = entry.get("handlerVa")
    uh_va = entry.get("unitHandlerVa")
    reg_name = entry.get("registryName")
    tsv_name = entry.get("refTsvName")
    title_label = reg_name or tsv_name or "unused"
    dec_file = entry.get("decoderFile")
    dec_fn = entry.get("decoderFn")
    dec_str = f"`{dec_file}:{dec_fn}`" if dec_file and dec_fn else (f"`{dec_fn}`" if dec_fn else "—")
    ev_types = entry.get("eventTypes") or []
    consumers = entry.get("clientConsumers") or []

    active_sym, ref_file, ref_lines = _resolve_s2c_ref_loc(entry, ref_index)
    active_va_field = "unitHandlerVa" if kind == "unit" else "handlerVa"
    active_va = uh_va if kind == "unit" else h_va

    out = [
        f"{h} S2C {op_hex} — `{title_label}` (`{kind}`)",
        "",
        "| Field | Value |",
        "|---|---|",
        f"| **Opcode** | `{op_hex}` ({op}) |",
        f"| **D2Net / D2Client / Ref Sizes** | `{entry.get('d2netSize')}` / `{entry.get('d2clientExpectedSize')}` / `{entry.get('refExpectedSize')}` |",
        f"| **sizeConflict / refConflict** | `{bool(entry.get('sizeConflict', False))}` / `{bool(entry.get('refConflict', False))}` |",
        f"| **handlerKind / isNoop113c** | `{kind}` / `{is_noop}` |",
        f"| **handlerVa / unitHandlerVa** | `{h_va or 'null'}` / `{uh_va or 'null'}` |",
        f"| **Active 1.13c Handler** | `{active_va_field}` = `{active_va or 'null'}` |",
        f"| **refHandler / refUnitHandler** | `{entry.get('refHandler') or 'null'}` / `{entry.get('refUnitHandler') or 'null'}` |",
        f"| **refTsvName** | `{tsv_name or '—'}` |",
        f"| **Ref Location (active)** | {fmt_lines_tag(ref_file, ref_lines)} |",
        f"| **inRegistry / registryName** | `{bool(entry.get('inRegistry', False))}` / `{reg_name or '—'}` |",
        f"| **Decoder** | {dec_str} (viaRareSwitch: `{bool(entry.get('viaRareSwitch', False))}`) |",
        f"| **eventTypes** | "
        + (", ".join(f"`{t}`" for t in ev_types) if ev_types else "—")
        + f" (sharedEventType: `{bool(entry.get('sharedEventType', False))}`) |",
        f"| **clientConsumers ({len(consumers)})** | "
        + (", ".join(f"`{c}`" for c in consumers) if consumers else "—")
        + " |",
        "",
    ]

    # 1.13c active handler disassembly
    if active_va:
        va_int = parse_va_int(active_va)
        dll_name, insns, trunc = disasm.slice_handler(
            "D2Client", va_int, known_starts=known_starts, max_lines=MAX_S2C_INSN_LINES
        )
        out.append(
            f"{sub_h} 1.13c Disassembly (`{dll_name}` `{active_va_field}` @ `{active_va}`)"
        )
        out.append("")
        out.append(
            format_insns_block(insns, truncated=trunc, max_lines=MAX_S2C_INSN_LINES)
        )
        out.append("")
    else:
        out.append(f"{sub_h} 1.13c Disassembly")
        out.append("")
        out.append("_(null handler slot — no 1.13c handler VA)_")
        out.append("")

    # 1.14d secondary reference C++ slice (active handler only!)
    if active_sym:
        loc_part = (
            f" (`{ref_file}:{ref_lines[0]}-{ref_lines[1]}`)"
            if ref_file and ref_lines is not None
            else ""
        )
        out.append(f"{sub_h} Reference C++ — `{active_sym}`{loc_part}")
        out.append("")
        out.append(SECONDARY_REF_NOTICE)
        out.append("")
        if ref_file and ref_lines is not None:
            out.append(ref_src.read_slice(ref_file, ref_lines[0], ref_lines[1]))
        else:
            out.append(
                f"_(source line bounds unavailable for `{active_sym}`; file: `{ref_file or 'unknown'}`)_"
            )
        out.append("")
    else:
        out.append(f"{sub_h} Reference C++")
        out.append("")
        out.append("_(no active reference handler symbol)_")
        out.append("")

    return "\n".join(out).rstrip() + "\n"


def _format_s2c_summary_row(entry: dict[str, Any], block_file: str | None = None) -> str:
    op_hex = str(entry.get("opcodeHex") or f"0x{int(entry['opcode']):02X}")
    kind = str(entry.get("handlerKind") or "?")
    is_noop = bool(entry.get("isNoop113c", False))
    active_va = (
        entry.get("unitHandlerVa") if kind == "unit" else entry.get("handlerVa")
    ) or "null"
    active_ref = (
        entry.get("refUnitHandler") if kind == "unit" else entry.get("refHandler")
    )
    ref_short = f"`{active_ref.rsplit('::', 1)[-1]}`" if active_ref else "—"
    sizes = f"{entry.get('d2netSize')}/{entry.get('d2clientExpectedSize')}/{entry.get('refExpectedSize')}"
    conflicts: list[str] = []
    if entry.get("sizeConflict"):
        conflicts.append("size")
    if entry.get("refConflict"):
        conflicts.append("ref")
    conf_str = ",".join(conflicts) if conflicts else "—"
    reg = f"`{entry['registryName']}`" if entry.get("registryName") else "—"
    evs = ", ".join(f"`{t}`" for t in (entry.get("eventTypes") or [])) or "—"
    ncons = len(entry.get("clientConsumers") or [])
    row = (
        f"| `{op_hex}` | `{sizes}` | `{conf_str}` | `{kind}` | `{is_noop}` | "
        f"`{active_va}` | {ref_short} | {reg} | {evs} | {ncons} |"
    )
    if block_file is not None:
        row += f" [{block_file}]({block_file}) |"
    return row


def export_pilot_client(
    out_dir: Path,
    scmd_data: dict[str, Any],
    disasm: LazyDisasm,
    ref_src: LazyRefSource,
    ref_index: LazyRefIndex,
) -> None:
    entries = sorted(scmd_data.get("entries") or [], key=lambda e: int(e["opcode"]))
    known_starts = _collect_known_s2c_starts(entries)
    out_dir.mkdir(parents=True, exist_ok=True)

    max_op = max((int(e["opcode"]) for e in entries), default=0)
    by_block: dict[int, list[dict[str, Any]]] = {}
    for e in entries:
        blk = (int(e["opcode"]) // 16) * 16
        by_block.setdefault(blk, []).append(e)

    block_file_of: dict[int, str] = {}
    for blk_start in sorted(by_block.keys()):
        blk_entries = by_block[blk_start]
        blk_end = min(blk_start + 15, max_op)
        fname = f"0x{blk_start:02X}-0x{blk_end:02X}.md"
        for e in blk_entries:
            block_file_of[int(e["opcode"])] = fname

        active = [
            e
            for e in blk_entries
            if not e.get("isNoop113c") and e.get("handlerKind") != "null"
        ]
        compact = [
            e
            for e in blk_entries
            if e.get("isNoop113c") or e.get("handlerKind") == "null"
        ]

        lines = [
            f"# Client S2C Workpack — `0x{blk_start:02X}..0x{blk_end:02X}` (Depth-1)",
            "",
            SECONDARY_REF_NOTICE,
            "",
            f"- **Slots in block**: {len(blk_entries)} (active expanded: {len(active)}, compact no-op/null: {len(compact)})",
            "",
            "## Block Summary (Compact Rows — No-Op / Null Slots Not Expanded Below)",
            "",
            "| Opcode | Net/Cli/Ref Size | Conflict | Kind | NoOp | Active VA | Active Ref | Registry Name | Event Types | Consumers |",
            "|---|---|---|---|---|---|---|---|---|---:|",
        ]
        for e in blk_entries:
            lines.append(_format_s2c_summary_row(e))
        lines.append("")

        if active:
            lines.append("## Active Handler Dossiers (Depth-1)")
            lines.append("")
            for e in active:
                lines.append(
                    render_s2c_dossier(
                        e,
                        known_starts,
                        disasm,
                        ref_src,
                        ref_index,
                        heading_level=3,
                    )
                )
                lines.append("---")
                lines.append("")

        (out_dir / fname).write_text("\n".join(lines), encoding="utf-8")

    # 00-index.md
    summary = scmd_data.get("summary") or {}
    idx_lines = [
        "# Client S2C Workpack Index (Depth-1)",
        "",
        SECONDARY_REF_NOTICE,
        "",
        f"- **Total slots**: {summary.get('total', len(entries))}",
        f"- **byHandlerKind**: `{json.dumps(summary.get('byHandlerKind', {}), sort_keys=True)}`",
        f"- **inRegistry**: {summary.get('inRegistry', 0)} (viaRareSwitch: {summary.get('viaRareSwitch', 0)})",
        f"- **sizeConflicts**: `{summary.get('sizeConflicts', [])}`",
        f"- **refConflicts**: `{summary.get('refConflicts', [])}`",
        "",
        "| Opcode | Net/Cli/Ref Size | Conflict | Kind | NoOp | Active VA | Active Ref | Registry Name | Event Types | Consumers | Workpack |",
        "|---|---|---|---|---|---|---|---|---|---:|---|",
    ]
    for e in entries:
        idx_lines.append(
            _format_s2c_summary_row(e, block_file=block_file_of[int(e["opcode"])])
        )
    idx_lines.append("")
    (out_dir / "00-index.md").write_text("\n".join(idx_lines), encoding="utf-8")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_arg_parser() -> argparse.ArgumentParser:
    default_ref_dir = os.environ.get("REDIVIVUS_DIR") or os.path.expanduser(
        "~/redivivus-ref"
    )
    default_d2_data = os.environ.get("D2_DATA_DIR") or os.path.expanduser("~/d2-data")
    default_repo_root = _SCRIPT_DIR.parents[2]

    p = argparse.ArgumentParser(
        description="Read-only ref-audit dossier query and .cache/-guarded workpack exporter."
    )
    p.add_argument(
        "--match",
        type=Path,
        default=Path(".cache/ref-audit/match-113c-114d.json"),
        help="Path to match-113c-114d.json",
    )
    p.add_argument(
        "--scmd",
        type=Path,
        default=Path(".cache/ref-audit/scmd-0x00-0xb4.json"),
        help="Path to scmd-0x00-0xb4.json",
    )
    p.add_argument(
        "--index",
        type=Path,
        default=Path(".cache/ref-audit/ref-index-114d.json"),
        help="Path to ref-index-114d.json (lazily loaded only if needed)",
    )
    p.add_argument(
        "--ref-dir",
        type=Path,
        default=Path(default_ref_dir),
        help="External read-only reference root (default: $REDIVIVUS_DIR or ~/redivivus-ref)",
    )
    p.add_argument(
        "--d2-data",
        type=Path,
        default=Path(default_d2_data),
        help="Local v1.13c DLL directory (default: $D2_DATA_DIR or ~/d2-data)",
    )
    p.add_argument(
        "--repo-root",
        type=Path,
        default=default_repo_root,
        help="Repository root directory (default: auto-detected 3 levels up from script)",
    )
    p.add_argument(
        "--pin-file",
        type=Path,
        default=_SCRIPT_DIR / "PINNED_REF.json",
        help="Path to PINNED_REF.json",
    )

    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--va",
        type=str,
        help="Print Markdown dossier for single VA (e.g. 0x6FCC80C0 or D2Common:0x6FD803E0)",
    )
    mode.add_argument(
        "--s2c",
        type=str,
        help="Print Markdown dossier for single S2C opcode (e.g. 0x62 or 0x0C)",
    )
    mode.add_argument(
        "--export-pilot-server",
        type=Path,
        metavar="DIR",
        help="Write batched server pilot Markdown workpacks under DIR (guarded under .cache/)",
    )
    mode.add_argument(
        "--export-pilot-client",
        type=Path,
        metavar="DIR",
        help="Write batched client S2C Markdown workpacks under DIR (guarded under .cache/)",
    )
    mode.add_argument(
        "--export-server-stage",
        type=Path,
        metavar="DIR",
        help="Write batched Phase 2 server stage Markdown workpacks + 00-index.json from --stage-manifest (guarded under .cache/)",
    )
    mode.add_argument(
        "--client-va",
        type=str,
        metavar="DLL:0xVA",
        help="Print Markdown dossier for a client/secondary DLL VA (e.g. D2Client:0x6FADA750, D2Sound:0x6F9B1000, D2Win:0x...)",
    )
    mode.add_argument(
        "--export-client-stage",
        type=Path,
        metavar="DIR",
        help="Write batched Phase 2 client stage Markdown workpacks + 00-index.json from --targets-file (guarded under .cache/)",
    )

    p.add_argument(
        "--stage-manifest",
        type=Path,
        default=None,
        help="With --export-server-stage: frozen d2-server-618-manifest.json path",
    )
    p.add_argument(
        "--stage",
        type=int,
        choices=(1, 2, 3, 4),
        default=None,
        help="With --export-server-stage: optional stage filter (1|2|3|4)",
    )
    p.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_STAGE_BATCH_SIZE,
        help=f"With --export-{{server,client}}-stage: targets per Markdown batch file (default: {DEFAULT_STAGE_BATCH_SIZE})",
    )
    p.add_argument(
        "--targets-file",
        type=Path,
        default=None,
        help="With --export-client-stage: frozen expected-targets JSON file",
    )
    p.add_argument(
        "--client-anchors",
        type=Path,
        default=None,
        help="With --client-va / --export-client-stage: optional phase2/client-anchors-113c.json",
    )
    p.add_argument(
        "--ref-symbol",
        type=str,
        default=None,
        help="With --client-va: optional ref qualifiedName/key to pair alongside 1.13c disassembly",
    )
    p.add_argument(
        "--max-insns",
        type=int,
        default=MAX_CLIENT_VA_INSN_LINES,
        help=f"With --client-va / --export-client-stage: max instructions per unsized handler slice (default: {MAX_CLIENT_VA_INSN_LINES})",
    )

    p.add_argument(
        "--include-callees",
        action="store_true",
        help="With --va or --export-pilot-server: expand Depth-1 direct callees",
    )
    p.add_argument(
        "--no-disasm-cache",
        action="store_true",
        help="Always disassemble in memory (never read/write disasm cache files)",
    )
    p.add_argument(
        "--allow-outside-cache",
        action="store_true",
        help="Explicitly bypass <repo_root>/.cache/ write guard",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)

    # Enforce .cache/ write guard FIRST before loading inputs or creating dirs
    for export_dir in (
        args.export_pilot_server,
        args.export_pilot_client,
        args.export_server_stage,
        args.export_client_stage,
    ):
        if export_dir is not None:
            check_cache_write_guard(
                export_dir, args.repo_root, args.allow_outside_cache
            )

    dll_filenames = load_pin_dll_filenames(args.pin_file)
    ref_src = LazyRefSource(args.ref_dir)
    ref_index = LazyRefIndex(args.index)

    if (
        args.va is not None
        or args.export_pilot_server is not None
        or args.export_server_stage is not None
    ):
        if args.export_server_stage is not None and args.stage_manifest is None:
            fail("--export-server-stage requires --stage-manifest <json>")
        match_data = load_json_required(args.match, "match JSON")
        entries = match_data.get("entries")
        if not isinstance(entries, list):
            fail(f"match JSON missing 'entries' list: {args.match}")
        lookup = MatchLookup(entries)
        disasm = LazyDisasm(
            d2_data_dir=args.d2_data,
            dll_filenames=dll_filenames,
            artifact_path=args.match,
            repo_root=args.repo_root,
            no_disasm_cache=args.no_disasm_cache,
        )
        if args.va is not None:
            entry = lookup.resolve(args.va, strict=True)
            assert entry is not None
            md = render_va_dossier(
                entry,
                lookup,
                disasm,
                ref_src,
                ref_index,
                include_callees=args.include_callees,
            )
            sys.stdout.write(md)
        elif args.export_pilot_server is not None:
            export_pilot_server(
                args.export_pilot_server,
                lookup,
                disasm,
                ref_src,
                ref_index,
                include_callees=args.include_callees,
            )
        else:
            assert args.export_server_stage is not None
            assert args.stage_manifest is not None
            export_server_stage(
                args.export_server_stage,
                args.stage_manifest,
                args.stage,
                args.batch_size,
                lookup,
                disasm,
                ref_src,
                ref_index,
                args.repo_root,
                include_callees=args.include_callees,
            )
        return 0

    if args.client_va is not None or args.export_client_stage is not None:
        if args.export_client_stage is not None and args.targets_file is None:
            fail("--export-client-stage requires --targets-file <json>")
        default_anchors = (
            args.repo_root / ".cache" / "ref-audit" / "phase2" / "client-anchors-113c.json"
        )
        anchors = LazyClientAnchors(
            args.client_anchors if args.client_anchors is not None else default_anchors,
            required=args.client_anchors is not None,
        )
        disasm = LazyDisasm(
            d2_data_dir=args.d2_data,
            dll_filenames=dll_filenames,
            artifact_path=args.index,
            repo_root=args.repo_root,
            no_disasm_cache=args.no_disasm_cache,
        )
        if args.client_va is not None:
            try:
                mod_l, va_norm = parse_va_spec(args.client_va)
            except ValueError as exc:
                fail(str(exc))
            if mod_l is None:
                fail(
                    f"--client-va requires explicit DLL:0xVA module prefix (got {args.client_va!r})"
                )
            canon_mod = canon_module_name(mod_l, dll_filenames)
            md = render_client_va_dossier(
                canon_mod,
                va_norm,
                disasm,
                ref_src,
                ref_index,
                anchors,
                ref_symbol=args.ref_symbol,
                max_insns=max(1, int(args.max_insns)),
            )
            sys.stdout.write(md)
        else:
            assert args.export_client_stage is not None
            assert args.targets_file is not None
            export_client_stage(
                args.export_client_stage,
                args.targets_file,
                args.batch_size,
                max(1, int(args.max_insns)),
                dll_filenames,
                disasm,
                ref_src,
                ref_index,
                anchors,
            )
        return 0

    # Client modes (--s2c, --export-pilot-client): never require --match or D2Game.dll
    scmd_data = load_json_required(args.scmd, "scmd JSON")
    entries = scmd_data.get("entries")
    if not isinstance(entries, list):
        fail(f"scmd JSON missing 'entries' list: {args.scmd}")
    disasm = LazyDisasm(
        d2_data_dir=args.d2_data,
        dll_filenames=dll_filenames,
        artifact_path=args.scmd,
        repo_root=args.repo_root,
        no_disasm_cache=args.no_disasm_cache,
    )
    if args.s2c is not None:
        try:
            op = parse_opcode_hex(args.s2c)
        except ValueError as exc:
            fail(str(exc))
        found = next((e for e in entries if int(e.get("opcode", -1)) == op), None)
        if found is None:
            fail(f"S2C opcode 0x{op:02X} not found in scmd JSON: {args.scmd}")
        known_starts = _collect_known_s2c_starts(entries)
        md = render_s2c_dossier(found, known_starts, disasm, ref_src, ref_index)
        sys.stdout.write(md)
    else:
        assert args.export_pilot_client is not None
        export_pilot_client(
            args.export_pilot_client, scmd_data, disasm, ref_src, ref_index
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
