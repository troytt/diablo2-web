#!/usr/bin/env python3
"""
Portable Diablo II: Resurrected data source abstraction (`tools/d2r-baker/d2r_source.py`).

Supports:
  - `'loose'`: Extracted D2R directory containing `<root>/data/hd` (or `<root>/hd`)
  - `'casc'`:  Installed D2R CASC storage containing `<root>/Data/data` (or `<root>/Data`),
               extracted on demand via `casc_extract` into a local cache directory.

Stdlib only. Zero hardcoded personal/machine paths.
"""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
from collections.abc import Iterable
from pathlib import Path
from typing import Any, Literal

D2rSourceMode = Literal["loose", "casc"]

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_CASC_EXTRACT = _REPO_ROOT / ".tmp" / "d2r-native" / "bin" / "casc_extract"

# Default allowlisted top-level relative prefixes for on-demand CASC extraction.
DEFAULT_CASC_ALLOWLIST_PREFIXES: tuple[str, ...] = (
    "data/hd/",
    "data/global/",
    "data/local/",
)


def resolve_d2r_root(cli_dir: str | Path | None = None) -> Path:
    """Resolve D2R root from CLI arg -> `D2R_DATA_DIR` env -> `~/d2r-data`."""
    if cli_dir is not None and str(cli_dir).strip():
        return Path(cli_dir).expanduser().resolve()
    env_dir = os.environ.get("D2R_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return (Path.home() / "d2r-data").resolve()


def normalize_rel_path(rel_path: str) -> str:
    """Normalize a D2R relative path to lowercase POSIX form and reject unsafe paths."""
    if not isinstance(rel_path, str):
        raise ValueError(f"Expected string relative path, got {type(rel_path).__name__}")
    cleaned = rel_path.strip().replace("\\", "/")
    while "//" in cleaned:
        cleaned = cleaned.replace("//", "/")
    cleaned = cleaned.lstrip("/")
    if not cleaned or any(ord(ch) < 32 for ch in cleaned):
        raise ValueError(f"Invalid relative D2R path: {rel_path!r}")
    parts = [p for p in cleaned.split("/") if p]
    if any(p in (".", "..") for p in parts) or ":" in cleaned:
        raise ValueError(f"Unsafe relative D2R path: {rel_path!r}")
    return "/".join(parts).lower()


def _find_child_ci(parent: Path, target_lower: str) -> Path | None:
    if not parent.is_dir():
        return None
    direct = parent / target_lower
    if direct.exists():
        return direct
    for child in parent.iterdir():
        if child.name.lower() == target_lower:
            return child
    return None


def _detect_casc_storage(root: Path) -> Path | None:
    """Return CASC storage directory (`<root>/Data` or `<root>/Data/data`) if present."""
    data_sub = root / "Data" / "data"
    if data_sub.is_dir():
        return root / "Data"
    data_dir = root / "Data"
    if data_dir.is_dir() and ((root / ".build.info").is_file() or (data_dir / "config").is_dir()):
        return data_dir
    return None


def _is_populated_hd_tree(hd_dir: Path) -> bool:
    """Distinguish a real extracted `data/hd` tree from a stub folder like `Data/hd/objects/dummy`."""
    for expected in ("global", "character", "items", "env"):
        if _find_child_ci(hd_dir, expected) is not None:
            return True
    # Also accept minimal unit-test loose directories containing sprites/models/textures/json directly
    for _dirpath, _dirnames, filenames in os.walk(hd_dir):
        for fn in filenames:
            low = fn.lower()
            if low.endswith((".sprite", ".texture", ".model", ".skeleton", ".animation")):
                return True
    return False


def _detect_loose_layout(root: Path) -> tuple[Path, str] | None:
    """Return `(walk_root, key_prefix)` if `root` contains a loose `data/hd` or `hd` tree."""
    data_dir = _find_child_ci(root, "data")
    if data_dir is not None and data_dir.is_dir():
        hd_dir = _find_child_ci(data_dir, "hd")
        if hd_dir is not None and hd_dir.is_dir():
            # If this is actually a CASC root with a stray empty/mod `Data/hd`, prefer CASC unless populated.
            if _detect_casc_storage(root) is not None and not _is_populated_hd_tree(hd_dir):
                return None
            return (root, "")
    hd_dir = _find_child_ci(root, "hd")
    if hd_dir is not None and hd_dir.is_dir():
        return (root, "data/")
    return None


class D2rDataSource:
    """Unified read-only interface for loose D2R trees and CASC installations."""

    def __init__(
        self,
        root: str | Path | None = None,
        *,
        casc_extract_bin: str | Path | None = None,
        cache_dir: str | Path | None = None,
        casc_allowlist_prefixes: tuple[str, ...] = DEFAULT_CASC_ALLOWLIST_PREFIXES,
    ) -> None:
        self.root = resolve_d2r_root(root)
        self._casc_allowlist_prefixes = tuple(
            normalize_rel_path(p).rstrip("/") + "/" for p in casc_allowlist_prefixes
        )

        loose = _detect_loose_layout(self.root) if self.root.is_dir() else None
        if loose is not None:
            self._mode: D2rSourceMode = "loose"
            self._loose_walk_root, self._loose_prefix = loose
            self._loose_index: dict[str, Path] = {}
            self._sorted_paths: list[str] = []
            self._build_loose_index()
            self._casc_storage: Path | None = None
            self._casc_bin: Path | None = None
            self._cache_dir: Path | None = None
            self._casc_list_cache: list[str] | None = None
            return

        casc = _detect_casc_storage(self.root) if self.root.is_dir() else None
        if casc is not None:
            self._mode = "casc"
            self._loose_walk_root = self.root
            self._loose_prefix = ""
            self._loose_index = {}
            self._sorted_paths = []
            self._casc_storage = casc
            self._casc_bin = self._resolve_casc_bin(casc_extract_bin)
            self._cache_dir = self._resolve_cache_dir(cache_dir)
            self._casc_list_cache = None
            self._casc_set_cache: set[str] | None = None
            return

        raise FileNotFoundError(
            f"D2R data root not found at '{self.root}'. Expected either:\n"
            f"  1) Loose extracted layout: '{self.root}/data/hd' (or '{self.root}/hd')\n"
            f"  2) CASC installation:    '{self.root}/Data/data' (or '{self.root}/Data')\n"
            "Pass --d2r-dir <path> or set D2R_DATA_DIR."
        )

    @property
    def mode(self) -> D2rSourceMode:
        return self._mode

    def _resolve_casc_bin(self, explicit: str | Path | None) -> Path:
        if explicit is not None and str(explicit).strip():
            return Path(explicit).expanduser().resolve()
        env_bin = os.environ.get("D2R_CASC_EXTRACT", "").strip()
        if env_bin:
            return Path(env_bin).expanduser().resolve()
        return _DEFAULT_CASC_EXTRACT

    def _resolve_cache_dir(self, explicit: str | Path | None) -> Path:
        if explicit is not None and str(explicit).strip():
            return Path(explicit).expanduser().resolve()
        env_cache = os.environ.get("D2R_CASC_CACHE", "").strip()
        if env_cache:
            return Path(env_cache).expanduser().resolve()
        repo_tmp = _REPO_ROOT / ".tmp"
        if repo_tmp.exists() or os.access(_REPO_ROOT, os.W_OK):
            return repo_tmp / "d2r-casc-cache"
        return Path(tempfile.gettempdir()) / "d2r-casc-cache"

    def _build_loose_index(self) -> None:
        index: dict[str, Path] = {}
        walk_root = self._loose_walk_root
        prefix = self._loose_prefix
        for dirpath, _dirnames, filenames in os.walk(walk_root):
            dpath = Path(dirpath)
            for fname in filenames:
                fpath = dpath / fname
                rel_posix = fpath.relative_to(walk_root).as_posix().lower()
                key = f"{prefix}{rel_posix}" if prefix and not rel_posix.startswith(prefix) else rel_posix
                index[key] = fpath
        self._loose_index = index
        self._sorted_paths = sorted(index.keys())

    def _resolve_loose_key(self, rel_path: str) -> str | None:
        norm = normalize_rel_path(rel_path)
        if norm in self._loose_index:
            return norm
        if self._loose_prefix and not norm.startswith(self._loose_prefix):
            prefixed = f"{self._loose_prefix}{norm}"
            if prefixed in self._loose_index:
                return prefixed
        return None

    def _require_casc_bin(self) -> Path:
        assert self._casc_bin is not None
        if not self._casc_bin.is_file():
            raise FileNotFoundError(
                f"CASC extractor binary not found at '{self._casc_bin}'. "
                "Run `bash tools/d2r-baker/bootstrap_native.sh` or set D2R_CASC_EXTRACT."
            )
        return self._casc_bin

    def _is_allowlisted(self, norm_path: str) -> bool:
        return any(norm_path.startswith(p) for p in self._casc_allowlist_prefixes)

    def _list_all_casc(self) -> list[str]:
        if self._casc_list_cache is not None:
            return self._casc_list_cache
        casc_bin = self._require_casc_bin()
        assert self._casc_storage is not None
        proc = subprocess.run(
            [str(casc_bin), "--list", str(self._casc_storage)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"casc_extract --list failed (exit {proc.returncode}): {proc.stderr.strip()}"
            )
        paths = sorted(
            {
                normalize_rel_path(line)
                for line in proc.stdout.splitlines()
                if line.strip()
            }
        )
        self._casc_list_cache = [p for p in paths if self._is_allowlisted(p)]
        self._casc_set_cache = set(self._casc_list_cache)
        return self._casc_list_cache

    def _ensure_casc_extracted(self, norm_path: str) -> Path:
        if not self._is_allowlisted(norm_path):
            raise PermissionError(
                f"Refusing to extract non-allowlisted CASC path: {norm_path!r}"
            )
        assert self._cache_dir is not None
        cached = self._cache_dir / norm_path
        if cached.is_file():
            return cached
        casc_bin = self._require_casc_bin()
        assert self._casc_storage is not None
        cached.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.run(
            [str(casc_bin), "--extract", str(self._casc_storage), norm_path, str(cached)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not cached.is_file():
            raise FileNotFoundError(
                f"Failed to extract '{norm_path}' from CASC storage '{self._casc_storage}': "
                f"{proc.stderr.strip()}"
            )
        return cached

    def exists(self, rel_path: str) -> bool:
        norm = normalize_rel_path(rel_path)
        if self._mode == "loose":
            return self._resolve_loose_key(norm) is not None
        assert self._cache_dir is not None
        if (self._cache_dir / norm).is_file():
            return True
        if self._casc_set_cache is None:
            self._list_all_casc()
        return self._casc_set_cache is not None and norm in self._casc_set_cache

    def open_path(self, rel_path: str) -> Path:
        norm = normalize_rel_path(rel_path)
        if self._mode == "loose":
            key = self._resolve_loose_key(norm)
            if key is None:
                raise FileNotFoundError(f"Missing loose D2R asset: {rel_path}")
            return self._loose_index[key]
        return self._ensure_casc_extracted(norm)

    def extract_batch(self, rel_paths: Iterable[str], *, ignore_missing: bool = False) -> dict[str, Path]:
        """Batch-extract many relative paths in one `casc_extract --extract-batch` call.

        Falls back cleanly to per-file `open_path` if `--extract-batch` is unavailable
        or partially fails. Returns a map of normalized relative path -> local `Path`.
        """
        ordered_norms: list[str] = []
        seen: set[str] = set()
        for raw in rel_paths:
            norm = normalize_rel_path(raw)
            if norm not in seen:
                seen.add(norm)
                ordered_norms.append(norm)

        resolved: dict[str, Path] = {}
        if not ordered_norms:
            return resolved

        if self._mode == "loose":
            for norm in ordered_norms:
                key = self._resolve_loose_key(norm)
                if key is not None:
                    resolved[norm] = self._loose_index[key]
                elif not ignore_missing:
                    raise FileNotFoundError(f"Missing loose D2R asset: {norm}")
            return resolved

        assert self._cache_dir is not None
        assert self._casc_storage is not None
        to_extract: list[str] = []
        for norm in ordered_norms:
            if not self._is_allowlisted(norm):
                if ignore_missing:
                    continue
                raise PermissionError(
                    f"Refusing to extract non-allowlisted CASC path: {norm!r}"
                )
            cached = self._cache_dir / norm
            if cached.is_file():
                resolved[norm] = cached
                continue
            if self._casc_set_cache is None:
                self._list_all_casc()
            if self._casc_set_cache is not None and norm not in self._casc_set_cache:
                if ignore_missing:
                    continue
                raise FileNotFoundError(
                    f"Missing CASC asset '{norm}' in '{self._casc_storage}'"
                )
            to_extract.append(norm)

        if to_extract:
            casc_bin = self._require_casc_bin()
            self._cache_dir.mkdir(parents=True, exist_ok=True)
            stdin_payload = "\n".join(to_extract) + "\n"
            proc = subprocess.run(
                [str(casc_bin), "--extract-batch", str(self._casc_storage), str(self._cache_dir)],
                input=stdin_payload,
                capture_output=True,
                text=True,
                check=False,
            )
            _ = proc  # Check extracted files directly and fall back per file if needed.
            for norm in to_extract:
                cached = self._cache_dir / norm
                if cached.is_file():
                    resolved[norm] = cached
                    continue
                try:
                    resolved[norm] = self.open_path(norm)
                except FileNotFoundError:
                    if not ignore_missing:
                        raise
        return resolved

    def read_bytes(self, rel_path: str) -> bytes:
        norm = normalize_rel_path(rel_path)
        if self._mode == "loose":
            key = self._resolve_loose_key(norm)
            if key is None:
                raise FileNotFoundError(f"Missing loose D2R asset: {rel_path}")
            return self._loose_index[key].read_bytes()
        extracted = self._ensure_casc_extracted(norm)
        return extracted.read_bytes()

    def read_json(self, rel_path: str) -> Any:
        raw = self.read_bytes(rel_path)
        return json.loads(raw.decode("utf-8-sig"))

    def list_prefix(self, prefix: str, suffix: str | None = None) -> list[str]:
        norm_prefix = normalize_rel_path(prefix).rstrip("/")
        if self._loose_prefix and not norm_prefix.startswith(self._loose_prefix):
            # Allow callers to query either 'data/hd/...' or 'hd/...' in `<root>/hd` mode.
            alt_prefix = f"{self._loose_prefix}{norm_prefix}"
        else:
            alt_prefix = norm_prefix
        norm_suffix = suffix.lower() if suffix is not None else None

        candidates = self._sorted_paths if self._mode == "loose" else self._list_all_casc()
        out: list[str] = []
        for path in candidates:
            if not (
                path == norm_prefix
                or path.startswith(norm_prefix + "/")
                or path == alt_prefix
                or path.startswith(alt_prefix + "/")
            ):
                continue
            if norm_suffix is not None and not path.endswith(norm_suffix):
                continue
            out.append(path)
        return out
