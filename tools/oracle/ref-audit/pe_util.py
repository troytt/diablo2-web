#!/usr/bin/env python3
"""Shared PE32 reader, single-pass objdump wrapper, and x86 feature helpers.

Pure Python 3 stdlib only. Used by the offline ref-audit toolchain.
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile

DEFAULT_SECURITY_COOKIE = 0xBB40E64E
IMAGE_SCN_MEM_EXECUTE = 0x20000000
IMAGE_SCN_MEM_READ = 0x40000000
IMAGE_SCN_MEM_DISCARDABLE = 0x02000000

SOURCE_EXT_RE = re.compile(r"\.(?:cpp|c|h|hpp|inl)$", re.IGNORECASE)

IMM_LOAD_RE = re.compile(
    r"^(?:push|mov\s+(?:eax|ebx|ecx|edx|esi|edi|ebp)\s*,)\s*"
    r"(?:dword\s+ptr\s+)?(0x[0-9a-fA-F]+|\d+)$",
    re.IGNORECASE,
)

_OBJDUMP_LINE_RE = re.compile(r"^\s*([0-9a-fA-F]+):(?:\t|\s+)(.*)$")
_HEX_BYTES_RE = re.compile(r"^[0-9a-fA-F]{2}(?:\s+[0-9a-fA-F]{2})*$")
_TRAILING_HASH_COMMENT_RE = re.compile(r"\s*#.*$")
_TRAILING_ANGLE_ANNOT_RE = re.compile(r"\s*<[^>]*>\s*$")
_SWITCH_JMP_RE = re.compile(
    r"^jmp\s+(?:dword\s+ptr\s+)?\[[^\]]*\*\s*4[^\]]*\]",
    re.IGNORECASE,
)
_BRACKET_EXPR_RE = re.compile(r"\[[^\]]*\]")
_CONST_OPERAND_RE = re.compile(
    r"(?:^push\s+|,\s*)(?:(?:dword|word|byte)\s+ptr\s+)?"
    r"(-?(?:0x[0-9a-fA-F]+|\d+))(?=\s*$|\s*,)",
    re.IGNORECASE,
)
_SOURCE_PREFIX_ABS_OR_REL_RE = re.compile(
    r"^(?:[a-z]:/.*?|(?:\.\./)+)source/[^/]+/"
)
_SOURCE_PREFIX_BARE_RE = re.compile(r"^source/[^/]+/")
_LEADING_DOT_SLASH_RE = re.compile(r"^(?:\./)+")
_MULTI_SLASH_RE = re.compile(r"/+")
_ASSERT_WINDOW_DELTAS = (-1, -2, 1, -3, -4, 2)
_DIRECT_CALL_IMM_RE = re.compile(r"^call\s+0x([0-9a-fA-F]+)$", re.IGNORECASE)
_DIRECT_JMP_IMM_RE = re.compile(r"^jmp\s+0x([0-9a-fA-F]+)$", re.IGNORECASE)
_DIRECT_JCC_IMM_RE = re.compile(r"^j(?!mp\b)[a-z]+\s+0x([0-9a-fA-F]+)$", re.IGNORECASE)
_UNCOND_TERM_RE = re.compile(r"^(?:ret|retn|jmp|ud2)(?:\s|$)", re.IGNORECASE)
_INT3_INSN_RE = re.compile(r"^int3$", re.IGNORECASE)
_NOP_PAD_RE = re.compile(
    r"^(?:nop(?:\s|$)|xchg\s+ax\s*,\s*ax|data16\s+nop|mov\s+edi\s*,\s*edi|"
    r"lea\s+e[a-z]{2}\s*,\s*\[e[a-z]{2}(?:\+eiz\*1)?\+0x0\])$",
    re.IGNORECASE,
)
_PROLOGUE_HINT_RE = re.compile(
    r"^(?:push\s+(?:ebp|ebx|esi|edi|ecx|edx|-?0x[0-9a-fA-F]+|\d+)|"
    r"sub\s+esp\s*,|mov\s+e[a-z]{2}\s*,\s*(?:dword\s+ptr\s+\[esp|e[a-z]{2}|fs:|0x|ds:)|"
    r"xor\s+e[a-z]{2}\s*,\s*e[a-z]{2}|test\s+e[a-z]{2}\s*,\s*e[a-z]{2}|"
    r"cmp\s+(?:dword|word|byte)|lea\s+e[a-z]{2}\s*,\s*\[)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class PeSection:
    """Parsed 40-byte PE32 section header."""

    name: str
    virtual_address: int
    virtual_size: int
    raw_offset: int
    raw_size: int
    characteristics: int

    @property
    def mapped_raw_size(self) -> int:
        if self.virtual_size > 0:
            return min(self.virtual_size, self.raw_size)
        return self.raw_size

    @property
    def virtual_span(self) -> int:
        return max(self.virtual_size, self.raw_size)


def parse_va(v: int | str) -> int:
    """Parse a virtual address from an int or decimal/hex string."""
    if isinstance(v, bool):
        raise ValueError(f"invalid VA boolean: {v!r}")
    if isinstance(v, int):
        return v
    if isinstance(v, str):
        text = v.strip()
        if not text:
            raise ValueError("empty VA string")
        return int(text, 0)
    raise ValueError(f"invalid VA type: {type(v).__name__}")


def resolve_dll_path(d2_data_dir: Path | str, dll_name: str) -> Path:
    """Case-insensitive filename lookup in d2_data_dir.

    Checks exact path first, then scans d2_data_dir.iterdir() matching
    p.name.lower() == dll_name.lower(). Raises FileNotFoundError if the
    directory or matching file is missing.
    """
    base = Path(d2_data_dir)
    if not base.is_dir():
        raise FileNotFoundError(f"DLL directory not found: {base}")
    exact = base / dll_name
    if exact.is_file():
        return exact
    want = dll_name.lower()
    for entry in sorted(base.iterdir(), key=lambda p: p.name):
        if entry.name.lower() == want and entry.is_file():
            return entry
    raise FileNotFoundError(f"DLL '{dll_name}' not found in {base}")


def collapse_dup_ns(ns: str) -> str:
    """Collapse consecutive duplicate '::' namespace segments.

    Example: 'D2Game::Monsters::Monsters::Umod' -> 'D2Game::Monsters::Umod'.
    Non-consecutive repeated segments are preserved.
    """
    if not ns:
        return ""
    parts = ns.split("::")
    collapsed: list[str] = []
    for part in parts:
        if not collapsed or part != collapsed[-1]:
            collapsed.append(part)
    return "::".join(collapsed)


def norm_source_path(raw: str) -> str:
    """Normalize 1.13c and 1.14d source-file assertion strings identically.

    Intentionally avoids C/unicode_escape decoding so raw PE backslash
    sequences such as '\\Town' or '\\a1q2' are never corrupted.
    """
    s = raw
    while True:
        prev = s
        s = s.strip()
        if s.startswith('\\"'):
            s = s[2:]
        elif s.startswith('"'):
            s = s[1:]
        if s.endswith('\\"'):
            s = s[:-2]
        elif s.endswith('"'):
            s = s[:-1]
        if s == prev:
            break
    s = s.replace("\\", "/")
    s = _MULTI_SLASH_RE.sub("/", s)
    s = s.lower()
    s = _SOURCE_PREFIX_ABS_OR_REL_RE.sub("", s)
    s = _SOURCE_PREFIX_BARE_RE.sub("", s)
    s = _LEADING_DOT_SLASH_RE.sub("", s)
    s = _SOURCE_PREFIX_BARE_RE.sub("", s)
    return s


def is_source_path(norm_str: str) -> bool:
    """Return True iff norm_str ends with a C/C++ source or header extension."""
    return SOURCE_EXT_RE.search(norm_str) is not None


class PeImage:
    """Minimal read-only PE32 binary image parser."""

    path: Path
    data: bytes
    image_base: int
    export_dir_rva: int
    export_dir_size: int
    sections: list[PeSection]

    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        data = self.path.read_bytes()
        self.data = data

        if len(data) < 0x40 or data[:2] != b"MZ":
            raise ValueError(f"not a valid MZ/PE file: {self.path}")

        pe_off = struct.unpack_from("<I", data, 0x3C)[0]
        if pe_off + 24 > len(data) or data[pe_off : pe_off + 4] != b"PE\x00\x00":
            raise ValueError(f"missing PE signature in {self.path}")

        coff_off = pe_off + 4
        num_sections = struct.unpack_from("<H", data, coff_off + 2)[0]
        opt_size = struct.unpack_from("<H", data, coff_off + 16)[0]
        opt_off = coff_off + 20

        if opt_size < 32 or opt_off + opt_size > len(data):
            raise ValueError(f"invalid PE optional header size {opt_size} in {self.path}")

        magic = struct.unpack_from("<H", data, opt_off)[0]
        if magic != 0x10B:
            raise ValueError(
                f"unsupported PE optional header magic 0x{magic:04X} (expected PE32 0x010B) in {self.path}"
            )

        self.image_base = struct.unpack_from("<I", data, opt_off + 28)[0]
        self.export_dir_rva = 0
        self.export_dir_size = 0
        if opt_size >= 104:
            num_rva_and_sizes = struct.unpack_from("<I", data, opt_off + 92)[0]
            if num_rva_and_sizes >= 1:
                exp_rva, exp_sz = struct.unpack_from("<II", data, opt_off + 96)
                self.export_dir_rva = exp_rva
                self.export_dir_size = exp_sz

        sec_table_off = opt_off + opt_size
        if sec_table_off + num_sections * 40 > len(data):
            raise ValueError(f"truncated PE section table in {self.path}")

        sections: list[PeSection] = []
        for idx in range(num_sections):
            off = sec_table_off + idx * 40
            raw_name, vsize, vaddr, rsize, roff, _, _, _, _, chars = struct.unpack_from(
                "<8sIIIIIIHHI", data, off
            )
            name = raw_name.split(b"\x00", 1)[0].decode("ascii", errors="replace")
            sections.append(
                PeSection(
                    name=name,
                    virtual_address=vaddr,
                    virtual_size=vsize,
                    raw_offset=roff,
                    raw_size=rsize,
                    characteristics=chars,
                )
            )
        self.sections = sections

    def section_for_va(self, va: int) -> PeSection | None:
        """Return the section whose virtual range contains va, or None."""
        rva = va - self.image_base
        if rva < 0:
            return None
        for sec in self.sections:
            if sec.virtual_address <= rva < sec.virtual_address + sec.virtual_span:
                return sec
        return None

    def _raw_section_and_offset(self, va: int) -> tuple[PeSection, int, int] | None:
        """Return (section, file_offset, remaining_mapped_bytes) for va, or None."""
        rva = va - self.image_base
        if rva < 0:
            return None
        data_len = len(self.data)
        for sec in self.sections:
            mapped = sec.mapped_raw_size
            if sec.virtual_address <= rva < sec.virtual_address + mapped:
                rel = rva - sec.virtual_address
                file_off = sec.raw_offset + rel
                if file_off < 0 or file_off >= data_len:
                    return None
                avail = min(mapped - rel, data_len - file_off)
                return (sec, file_off, avail)
        return None

    def va_to_offset(self, va: int) -> int | None:
        """Return raw file offset for va, or None if unmapped."""
        hit = self._raw_section_and_offset(va)
        return None if hit is None else hit[1]

    def in_code_section(self, va: int) -> bool:
        """Return True iff va lies in an executable section."""
        sec = self.section_for_va(va)
        return sec is not None and (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) != 0

    def in_data_section(self, va: int) -> bool:
        """Return True iff va lies in a readable, non-executable, non-discardable section."""
        sec = self.section_for_va(va)
        if sec is None:
            return False
        chars = sec.characteristics
        return (chars & IMAGE_SCN_MEM_READ) != 0 and (
            chars & (IMAGE_SCN_MEM_EXECUTE | IMAGE_SCN_MEM_DISCARDABLE)
        ) == 0

    def read_bytes(self, va: int, n: int) -> bytes:
        """Read n mapped raw bytes starting at va; raise ValueError if out of bounds."""
        if n < 0:
            raise ValueError(f"negative read length: {n}")
        hit = self._raw_section_and_offset(va)
        if hit is None:
            raise ValueError(f"unmapped VA 0x{va:08X} in {self.path}")
        _, file_off, avail = hit
        if n > avail:
            raise ValueError(
                f"read of {n} bytes at VA 0x{va:08X} exceeds section/file bounds ({avail} available) in {self.path}"
            )
        return self.data[file_off : file_off + n]

    def read_u32(self, va: int) -> int:
        """Read a little-endian unsigned 32-bit integer at va."""
        return struct.unpack("<I", self.read_bytes(va, 4))[0]

    def read_i32(self, va: int) -> int:
        """Read a little-endian signed 32-bit integer at va."""
        return struct.unpack("<i", self.read_bytes(va, 4))[0]

    def read_cstring(self, va: int, max_len: int = 256, min_len: int = 1) -> str | None:
        """Read a NUL-terminated printable ASCII C-string at va.

        Returns None if unmapped, no NUL byte appears within max_len bytes,
        any non-printable byte (outside 32..126 and \\t/\\r/\\n) is encountered,
        or the trimmed string length is below min_len.
        """
        if max_len <= 0:
            return None
        hit = self._raw_section_and_offset(va)
        if hit is None:
            return None
        _, file_off, avail = hit
        limit = min(max_len, avail)
        data = self.data
        end_idx: int | None = None
        for i in range(limit):
            b = data[file_off + i]
            if b == 0:
                end_idx = i
                break
            if not (32 <= b < 127 or b in (9, 10, 13)):
                return None
        if end_idx is None:
            return None
        text = data[file_off : file_off + end_idx].decode("ascii").strip("\r\n\t")
        if len(text) < min_len:
            return None
        return text

    def read_exports(self) -> list[tuple[int, int, str]]:
        """Return sorted-by-ordinal (ordinal, va, name) tuples from IMAGE_EXPORT_DIRECTORY.

        Skips empty (RVA == 0) slots and forwarded exports (RVA inside the export
        directory range). Unnamed ordinal-only exports carry name == ''. Returns []
        when the PE image has no export directory.
        """
        exp_rva = self.export_dir_rva
        exp_sz = self.export_dir_size
        if exp_rva == 0 or exp_sz < 40:
            return []
        try:
            hdr = self.read_bytes(self.image_base + exp_rva, 40)
        except ValueError:
            return []
        (
            _,
            _,
            _,
            _,
            ordinal_base,
            num_funcs,
            num_names,
            addr_tbl_rva,
            name_ptr_rva,
            name_ord_rva,
        ) = struct.unpack("<IIIIIIIIII", hdr)
        if num_funcs == 0 or addr_tbl_rva == 0:
            return []

        name_by_idx: dict[int, str] = {}
        if num_names > 0 and name_ptr_rva != 0 and name_ord_rva != 0:
            try:
                name_ptrs = self.read_bytes(self.image_base + name_ptr_rva, num_names * 4)
                name_ords = self.read_bytes(self.image_base + name_ord_rva, num_names * 2)
            except ValueError:
                name_ptrs = b""
                name_ords = b""
            count_n = min(len(name_ptrs) // 4, len(name_ords) // 2)
            for ni in range(count_n):
                nrva = struct.unpack_from("<I", name_ptrs, ni * 4)[0]
                oidx = struct.unpack_from("<H", name_ords, ni * 2)[0]
                if oidx >= num_funcs or nrva == 0 or oidx in name_by_idx:
                    continue
                nm = self.read_cstring(self.image_base + nrva, max_len=512, min_len=1)
                if nm is not None:
                    name_by_idx[oidx] = nm

        try:
            func_rvas = self.read_bytes(self.image_base + addr_tbl_rva, num_funcs * 4)
        except ValueError:
            return []

        exports: list[tuple[int, int, str]] = []
        exp_end = exp_rva + exp_sz
        for fi in range(num_funcs):
            frva = struct.unpack_from("<I", func_rvas, fi * 4)[0]
            if frva == 0:
                continue
            # Forwarded export strings reside strictly inside the export directory.
            if exp_rva <= frva < exp_end:
                continue
            va = (self.image_base + frva) & 0xFFFFFFFF
            exports.append((ordinal_base + fi, va, name_by_idx.get(fi, "")))
        exports.sort(key=lambda item: item[0])
        return exports

    def read_dispatch_table(
        self, base_va: int, stride: int, count: int, ptr_offsets: list[int]
    ) -> list[dict[int, int]]:
        """Read count fixed-stride dispatch table rows for the requested u32 offsets."""
        rows: list[dict[int, int]] = []
        for idx in range(count):
            row_va = base_va + idx * stride
            rows.append({off: self.read_u32(row_va + off) for off in ptr_offsets})
        return rows

    def read_scmd_table(self, base_va: int, count: int = 175) -> list[tuple[int, int, int]]:
        """Read count 12-byte '<IiI' S2C rows as (handler_va, expected_size, unit_handler_va)."""
        raw = self.read_bytes(base_va, count * 12)
        return [struct.unpack_from("<IiI", raw, idx * 12) for idx in range(count)]

    def is_single_byte_ret(self, va: int) -> bool:
        """Return True iff va is mapped and its first byte is 0xC3 (ret)."""
        if va == 0:
            return False
        hit = self._raw_section_and_offset(va)
        if hit is None:
            return False
        _, file_off, avail = hit
        return avail >= 1 and self.data[file_off] == 0xC3

    def resolve_branch_target(self, va: int) -> int | None:
        """Follow a short valid prologue (offset < 8) to a direct call/jmp rel32 target.

        Steps strictly over:
        - 0x50..0x57 (push reg32, 1 byte)
        - 0x8B / 0x89 + ModRM 0xC0..0xFF (mov reg32, reg32, 2 bytes)
        Matches 0xE8 (call rel32) or 0xE9 (jmp rel32) and returns the target VA
        only if it lands inside an executable section. Returns None immediately
        on 0xC3, unmapped memory, or any unrecognized opcode.
        """
        if va == 0 or not self.in_code_section(va):
            return None
        off = 0
        while off < 8:
            try:
                opcode = self.read_bytes(va + off, 1)[0]
            except ValueError:
                return None
            if 0x50 <= opcode <= 0x57:
                off += 1
                continue
            if opcode in (0x8B, 0x89):
                try:
                    modrm = self.read_bytes(va + off + 1, 1)[0]
                except ValueError:
                    return None
                if 0xC0 <= modrm <= 0xFF:
                    off += 2
                    continue
                return None
            if opcode in (0xE8, 0xE9):
                try:
                    rel32 = self.read_i32(va + off + 1)
                except ValueError:
                    return None
                target = (va + off + 5 + rel32) & 0xFFFFFFFF
                return target if self.in_code_section(target) else None
            return None
        return None


def parse_objdump_text(text: str) -> list[tuple[int, str]]:
    """Parse Intel-syntax objdump disassembly (with or without raw bytes column).

    Skips '#' comment lines (including '# meta:' cache headers), strips trailing
    '# ...' and '<...>' annotations, normalizes internal whitespace, and returns
    instructions sorted ascending by VA.
    """
    insns: list[tuple[int, str]] = []
    for line in text.splitlines():
        stripped = line.lstrip()
        if not stripped or stripped.startswith("#"):
            continue
        match = _OBJDUMP_LINE_RE.match(line)
        if match is None:
            continue
        addr = int(match.group(1), 16)
        rest = match.group(2)
        if "\t" in rest:
            first, second = rest.split("\t", 1)
            if _HEX_BYTES_RE.match(first.strip()):
                rest = second
        elif _HEX_BYTES_RE.match(rest.strip()):
            # Continuation line carrying spilled raw instruction bytes.
            continue
        rest = _TRAILING_HASH_COMMENT_RE.sub("", rest)
        rest = _TRAILING_ANGLE_ANNOT_RE.sub("", rest)
        insn = " ".join(rest.split())
        if not insn:
            continue
        insns.append((addr, insn))
    insns.sort(key=lambda item: item[0])
    return insns


def disassemble_dll_once(
    dll_path: Path | str,
    cache_path: Path | str | None = None,
    objdump_bin: str = "/usr/bin/objdump",
) -> list[tuple[int, str]]:
    """Disassemble dll_path in one pass using Intel-syntax objdump.

    When cache_path is supplied, validates a first-line '# meta: {...}' JSON
    header matching resolved path, byte size, and mtime_ns; on cache miss,
    writes atomically via a temp file in cache_path.parent + os.replace().
    """
    dll = Path(dll_path)
    st = dll.stat()
    expected_meta = {
        "path": str(dll.resolve()),
        "size": st.st_size,
        "mtime_ns": st.st_mtime_ns,
    }

    cache = Path(cache_path) if cache_path is not None else None
    if cache is not None and cache.is_file():
        try:
            with cache.open("r", encoding="utf-8", errors="replace") as fh:
                first_line = fh.readline()
                if first_line.startswith("# meta: "):
                    cached_meta = json.loads(first_line[8:].strip())
                    if cached_meta == expected_meta:
                        return parse_objdump_text(fh.read())
        except (OSError, json.JSONDecodeError):
            pass

    exe = objdump_bin if os.path.isfile(objdump_bin) else (shutil.which("objdump") or objdump_bin)
    try:
        proc = subprocess.run(
            [exe, "-d", "-M", "intel", "--no-show-raw-insn", str(dll)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        raise RuntimeError(f"failed to invoke objdump '{exe}': {exc}") from exc

    if proc.returncode != 0:
        raise RuntimeError(
            f"objdump exited with code {proc.returncode} for {dll}: {proc.stderr.strip()}"
        )

    if cache is not None:
        cache.parent.mkdir(parents=True, exist_ok=True)
        meta_line = "# meta: " + json.dumps(expected_meta, sort_keys=True, ensure_ascii=False) + "\n"
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=cache.parent,
                prefix=f".{cache.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = tmp.name
                tmp.write(meta_line)
                tmp.write(proc.stdout)
            os.replace(tmp_path, cache)
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    return parse_objdump_text(proc.stdout)


def slice_function_insns(
    insns: list[tuple[int, str]],
    va: int,
    size: int,
    addrs: list[int] | None = None,
) -> list[tuple[int, str]]:
    """Binary-search and return instructions whose VAs lie in [va, va + size)."""
    if size <= 0 or not insns:
        return []
    keys = addrs if addrs is not None else [addr for addr, _ in insns]
    lo = bisect_left(keys, va)
    hi = bisect_left(keys, va + size)
    return insns[lo:hi]


def extract_x86_features(insns: list[tuple[int, str]], pe: PeImage) -> dict[str, object]:
    """Extract normalized strings, source assertions, constants, calls, and switch hints."""
    imm_loads: list[int | None] = []
    for _, text in insns:
        match = IMM_LOAD_RE.match(text)
        imm_loads.append(int(match.group(1), 0) if match is not None else None)

    strings: set[str] = set()
    source_assertions: set[tuple[str, int]] = set()
    constants: set[int] = set()
    call_count = 0
    switch_hint_count = 0
    n_insns = len(insns)

    for idx, (_, text) in enumerate(insns):
        if not text:
            continue
        mnem = text.split(None, 1)[0].lower()
        if mnem == "call":
            call_count += 1
        elif mnem == "jmp" and _SWITCH_JMP_RE.match(text):
            switch_hint_count += 1

        imm = imm_loads[idx]
        if imm is not None and pe.in_data_section(imm):
            raw_str = pe.read_cstring(imm, min_len=4)
            if raw_str is not None:
                norm_basic = raw_str.replace("\\", "/").lower()
                if is_source_path(norm_basic):
                    src_path = norm_source_path(raw_str)
                    strings.add(src_path)
                    for delta in _ASSERT_WINDOW_DELTAS:
                        nbr = idx + delta
                        if 0 <= nbr < n_insns:
                            line_val = imm_loads[nbr]
                            if line_val is not None and 1 <= line_val <= 50000:
                                source_assertions.add((src_path, line_val))
                                break
                else:
                    strings.add(norm_basic)

        if mnem == "call" or mnem.startswith("j") or mnem in ("ret", "retn", "int3") or mnem.startswith("."):
            continue

        no_mem = _BRACKET_EXPR_RE.sub("[]", text)
        for cm in _CONST_OPERAND_RE.finditer(no_mem):
            val = int(cm.group(1), 0)
            if val < 0:
                val &= 0xFFFFFFFF
            if val <= 255 or val >= 0xFFFFFFFF or val == DEFAULT_SECURITY_COOKIE:
                continue
            if pe.va_to_offset(val) is not None:
                continue
            constants.add(val)

    return {
        "strings": sorted(strings),
        "sourceAssertions": sorted(source_assertions),
        "constants": sorted(constants),
        "callCount": call_count,
        "switchHintCount": switch_hint_count,
    }


def find_function_boundaries(
    insns: list[tuple[int, str]],
    pe: PeImage | None = None,
    seed_starts: set[int] | None = None,
) -> list[int]:
    """Heuristically recover sorted function-start VAs for DLLs without a manifest.

    Combines:
    - validated seed_starts (PE exports, dispatch-table slots, S2C handlers),
    - direct `call 0x...` target VAs that land on a decoded instruction, and
    - first non-padding instructions after `int3` padding, or after an unconditional
      terminator (`ret`/`jmp`/`ud2`) + NOP/LEA alignment padding (or 16-byte aligned
      prologue hint) provided the landing VA is neither the immediate `jmp` target
      nor an intra-function forward branch target (preventing splits on MSVC loop
      alignment such as `jmp <next>; lea reg,[reg+0x0]` or fall-through NOP/LEA).
    """
    if not insns:
        return []
    addr_set = {addr for addr, _ in insns}
    starts: set[int] = set()

    if seed_starts:
        for va in seed_starts:
            if va in addr_set and (pe is None or pe.in_code_section(va)):
                starts.add(va)

    saw_int3 = True  # treat start of disassembly stream as a boundary
    saw_term = False
    saw_pad = False
    term_jmp_target: int | None = None
    max_fwd_jcc = 0

    for addr, text in insns:
        if not text:
            continue
        if _INT3_INSN_RE.match(text):
            saw_int3 = True
            saw_term = False
            saw_pad = False
            term_jmp_target = None
            max_fwd_jcc = 0
            continue
        if _NOP_PAD_RE.match(text):
            # Only treat NOP/LEA/mov-edi-edi padding as an inter-function gap when it
            # follows an unconditional terminator (never on fall-through loop alignment!).
            if saw_term or saw_pad:
                saw_pad = True
            continue

        # An instruction strictly within the extent of an earlier forward conditional
        # jump (in the same int3-delimited run) or spanned/targeted by the preceding
        # short forward `jmp` (e.g. MSVC loop alignment `jmp <next>; lea reg,[reg+0x0]`
        # or switch/if-else merge `jmp <end>`) is mid-function, never a new entry.
        is_internal = (addr <= max_fwd_jcc) or (
            term_jmp_target is not None and addr <= term_jmp_target <= addr + 0x100
        )
        if saw_int3:
            if pe is None or pe.in_code_section(addr):
                starts.add(addr)
        elif (
            saw_pad
            or (saw_term and (addr & 0xF) == 0 and _PROLOGUE_HINT_RE.match(text))
        ) and not is_internal:
            if pe is None or pe.in_code_section(addr):
                starts.add(addr)
            max_fwd_jcc = 0

        saw_int3 = False
        saw_term = False
        saw_pad = False
        term_jmp_target = None

        cm = _DIRECT_CALL_IMM_RE.match(text)
        if cm is not None:
            tgt = int(cm.group(1), 16)
            if tgt in addr_set and (pe is None or pe.in_code_section(tgt)):
                starts.add(tgt)
            continue

        jm = _DIRECT_JMP_IMM_RE.match(text)
        if jm is not None:
            tgt = int(jm.group(1), 16)
            saw_term = True
            term_jmp_target = tgt
            continue

        jccm = _DIRECT_JCC_IMM_RE.match(text)
        if jccm is not None:
            tgt = int(jccm.group(1), 16)
            # Only track plausible intra-function forward conditional branches.
            if addr < tgt <= addr + 0x4000 and tgt > max_fwd_jcc:
                max_fwd_jcc = tgt
            continue

        if _UNCOND_TERM_RE.match(text):
            saw_term = True

    return sorted(starts)


def find_string_and_assertion_hits(
    insns: list[tuple[int, str]],
    pe: PeImage,
    func_starts: list[int] | None = None,
) -> dict[str, object]:
    """Single-pass index mapping normalized assertions & .rdata C-strings to function VAs.

    Uses the exact same `IMM_LOAD_RE` / `norm_source_path` / `_ASSERT_WINDOW_DELTAS`
    conventions as `extract_x86_features`. When `func_starts` is omitted, derives
    approximate function entry points via `find_function_boundaries(insns, pe=pe)`.
    """
    if not insns:
        return {
            "funcStarts": [],
            "assertions": {},
            "strings": {},
            "assertionSites": {},
            "stringSites": {},
            "sourceFiles": [],
        }

    starts = sorted(set(func_starts)) if func_starts is not None else find_function_boundaries(insns, pe=pe)

    def _containing_fn(va: int) -> int:
        if not starts:
            return va
        pos = bisect_right(starts, va) - 1
        return starts[pos] if pos >= 0 else va

    imm_loads: list[int | None] = []
    for _, text in insns:
        m = IMM_LOAD_RE.match(text)
        imm_loads.append(int(m.group(1), 0) if m is not None else None)

    str_cache: dict[int, str | None] = {}
    assertions: dict[tuple[str, int], set[int]] = {}
    assertion_sites: dict[tuple[str, int], set[int]] = {}
    strings: dict[str, set[int]] = {}
    string_sites: dict[str, set[int]] = {}
    source_files: set[str] = set()
    n_insns = len(insns)

    for idx, (va, _) in enumerate(insns):
        imm = imm_loads[idx]
        if imm is None:
            continue
        if imm in str_cache:
            raw_str = str_cache[imm]
        else:
            raw_str = pe.read_cstring(imm, min_len=4) if pe.in_data_section(imm) else None
            str_cache[imm] = raw_str
        if raw_str is None:
            continue

        fn_va = _containing_fn(va)
        norm_basic = raw_str.replace("\\", "/").lower()
        if is_source_path(norm_basic):
            src_path = norm_source_path(raw_str)
            source_files.add(src_path)
            strings.setdefault(src_path, set()).add(fn_va)
            string_sites.setdefault(src_path, set()).add(va)
            for delta in _ASSERT_WINDOW_DELTAS:
                nbr = idx + delta
                if 0 <= nbr < n_insns:
                    # Do not pair a line immediate across a function boundary.
                    if _containing_fn(insns[nbr][0]) != fn_va:
                        continue
                    line_val = imm_loads[nbr]
                    if line_val is not None and 1 <= line_val <= 50000:
                        key = (src_path, line_val)
                        assertions.setdefault(key, set()).add(fn_va)
                        assertion_sites.setdefault(key, set()).add(va)
                        break
        else:
            strings.setdefault(norm_basic, set()).add(fn_va)
            string_sites.setdefault(norm_basic, set()).add(va)

    return {
        "funcStarts": starts,
        "assertions": {k: sorted(v) for k, v in sorted(assertions.items())},
        "strings": {k: sorted(v) for k, v in sorted(strings.items())},
        "assertionSites": {k: sorted(v) for k, v in sorted(assertion_sites.items())},
        "stringSites": {k: sorted(v) for k, v in sorted(string_sites.items())},
        "sourceFiles": sorted(source_files),
    }
