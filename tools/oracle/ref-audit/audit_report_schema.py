#!/usr/bin/env python3
"""Arbitration gate, zero-literal privacy/clean-room validator, ROI reporter,
and offline Gitea issue draft generator for offline static semantic audits.

Pure Python 3 stdlib — standalone with zero third-party or sibling dependencies.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

FINDINGS_SCHEMA = "d2w-ref-audit-findings-v1"
GITEA_DRAFTS_SCHEMA = "d2w-gitea-drafts-v1"
CANARY_VA = "0x6FCC80C0"
PILOT_SUBSYSTEMS = frozenset({"MonAI", "Combat/SUnitDmg"})

VALID_TRACKS = frozenset({"server", "client"})
VALID_VERDICTS = frozenset(
    {
        "confirmed_113c_bug",
        "confirmed_113c_gap",
        "version_delta_113d_114d",
        "equivalent",
        "deprecated_or_unreachable",
        "out_of_scope_mp_or_warden",
    }
)
PROOF_REQUIRED_VERDICTS = frozenset(
    {
        "confirmed_113c_bug",
        "confirmed_113c_gap",
        "version_delta_113d_114d",
    }
)
CONFIRMED_VERDICTS = frozenset({"confirmed_113c_bug", "confirmed_113c_gap"})
VALID_SEVERITIES = frozenset({"P0", "P1", "P2", "info"})
CONFIRMED_SEVERITIES = frozenset({"P0", "P1", "P2"})
SEVERITY_RANK = {"P0": 0, "P1": 1, "P2": 2, "info": 3}

VALID_DLLS = frozenset(
    {"D2Game.dll", "D2Common.dll", "D2Client.dll", "D2Net.dll"}
)
PHASE2_VALID_DLLS = VALID_DLLS | frozenset(
    {
        "D2Win.dll",
        "D2sound.dll",
        "D2Sound.dll",
        "D2CMP.dll",
        "D2gfx.dll",
        "D2Lang.dll",
    }
)
PHASE2_DLL_CANON = {"D2Sound.dll": "D2sound.dll"}
VALID_RUNTIME_VERIFICATIONS = frozenset(
    {
        "wine_trace_repro",
        "unit_test",
        "browser_e2e",
        "d2cap_replay",
        "static_only",
        "n/a",
    }
)
VALID_DISPOSITIONS = frozenset(
    {
        "fixed_in_pilot",
        "gitea_issue_created",
        "deferred_phase2",
        "no_action",
    }
)
PHASE2_VALID_DISPOSITIONS = VALID_DISPOSITIONS | frozenset({"fixed_in_phase2"})
FIXED_DISPOSITIONS = frozenset({"fixed_in_pilot", "fixed_in_phase2"})

CANON_MODULE_CASE = {
    "d2game": "D2Game",
    "d2common": "D2Common",
    "d2client": "D2Client",
    "d2net": "D2Net",
}
PHASE2_CANON_MODULE_CASE = {
    **CANON_MODULE_CASE,
    "d2win": "D2Win",
    "d2sound": "D2Sound",
    "d2cmp": "D2CMP",
    "d2gfx": "D2gfx",
    "d2lang": "D2Lang",
}

METRIC_ORDER = (
    "server_l1_auto_match",
    "client_s2c_completeness",
    "version_delta_fp_rate",
    "actionable_p0_p1",
    "t3_trigger_hint_yield",
)

SERVER_MOD_TARGET_RE = re.compile(
    r"^([A-Za-z0-9_]+):(?:0x)?([0-9A-Fa-f]{6,8})$"
)
SERVER_BARE_TARGET_RE = re.compile(r"^0x([0-9A-Fa-f]{6,8})$")
CLIENT_TARGET_RE = re.compile(r"^S2C:0x([0-9A-Fa-f]{1,2})$")
CLIENT_PHASE2_TARGET_RE = re.compile(r"^([A-Za-z0-9_]+):0x([0-9A-Fa-f]{6,8})$")
EVIDENCE_VA_RE = re.compile(r"^0x[0-9A-Fa-f]{6,8}$")
SECONDARY_TAG_RE = re.compile(r"^[a-z0-9_]+$")

_GENERIC_USERNAMES = frozenset({"root", "user", "node", "runner", "admin"})

# Generic zero-literal privacy regexes (no hardcoded private identifiers).
PII_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("unix_home_path", re.compile(r"/(?:home|Users)/[A-Za-z0-9._-]+")),
    (
        "usr_local_home_path",
        re.compile(r"/usr/local/[^/\s]+/home(?:/[A-Za-z0-9._-]+)?"),
    ),
    ("windows_user_path", re.compile(r"[A-Za-z]:\\Users\\[A-Za-z0-9._-]+")),
    (
        "email_address",
        re.compile(
            r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\."
            r"(?!(?:dll|exe|mpq|cpp|hpp|inl|ts|tsx|js|mjs|py|json|txt|map|md|asm|tsv|h|c)\b)"
            r"[A-Za-z]{2,}(?![A-Za-z0-9]|\.[A-Za-z0-9])",
            re.IGNORECASE,
        ),
    ),
)

# 9 clean-room leak patterns (allows bare calling-convention nouns like __fastcall).
CLEAN_ROOM_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("static_assert", re.compile(r"\bstatic_assert\s*\(")),
    ("D2_NEW_POOL_AT", re.compile(r"\bD2_NEW_POOL_AT\s*\(")),
    ("D2_ALLOC_POOL_AT", re.compile(r"\bD2_ALLOC_POOL_AT\s*\(")),
    ("D2_FREE_POOL_AT", re.compile(r"\bD2_FREE_POOL_AT\s*\(")),
    ("D2_STATIC_GUARD", re.compile(r"\bD2_STATIC_GUARD(?:_BSS)?\s*\(")),
    ("D2_GLOBAL_GUARD", re.compile(r"\bD2_GLOBAL_GUARD(?:_BSS)?\s*\(")),
    (
        "ghidra_mcp_banner",
        re.compile(r"Auto-generated\s+by\s+ghidra-mcp", re.IGNORECASE),
    ),
    ("mac_114d_comment", re.compile(r"//\s*1\.14d\s+mac:", re.IGNORECASE)),
    (
        "cpp_func_def",
        re.compile(
            r"\b__(?:fastcall|stdcall|cdecl|thiscall)\s+"
            r"[A-Za-z_][A-Za-z0-9_:]*\s*\([^)]*\)\s*\{",
            re.DOTALL,
        ),
    ),
)

# Additional Gitea-only v1.13c-source-only gate.
GITEA_113C_ONLY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("non_113c_ref_name", re.compile(r"\bredivivus\b", re.IGNORECASE)),
    ("non_113c_ref_author", re.compile(r"\bjaenster\b", re.IGNORECASE)),
    ("non_113c_version_114", re.compile(r"\b1\.14[a-d]\b", re.IGNORECASE)),
    ("non_113c_version_113d", re.compile(r"\b1\.13d\b", re.IGNORECASE)),
    (
        "non_113c_source_path",
        re.compile(
            r"Source/D2(?:Game|Common|Client|Win|CMP|Sound|gfx|Lang|Net)/",
            re.IGNORECASE,
        ),
    ),
    ("non_113c_cpp_map", re.compile(r"\.cpp\.map\b", re.IGNORECASE)),
)


def parse_int_val(raw: Any) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"boolean is not an integer: {raw!r}")
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str):
        return int(raw.strip(), 0)
    raise ValueError(f"cannot parse integer from {raw!r}")


def norm_target(track: str, raw: Any, *, mode: str = "pilot") -> str:
    """Normalize a finding target according to the track- and mode-specific contract."""
    if not isinstance(raw, str):
        raise ValueError(f"invalid {track} target (not a string): {raw!r}")
    s = raw.strip()
    mod_case = PHASE2_CANON_MODULE_CASE if mode == "phase2" else CANON_MODULE_CASE
    if track == "server":
        if ":" in s:
            m = SERVER_MOD_TARGET_RE.match(s)
            if not m:
                raise ValueError(f"invalid server target: {raw!r}")
            mod, hex_part = m.group(1), m.group(2)
            val = int(hex_part, 16)
            if mod.lower() == "d2game":
                return f"0x{val:08X}"
            canon_mod = mod_case.get(mod.lower(), mod)
            return f"{canon_mod}:0x{val:08X}"
        m = SERVER_BARE_TARGET_RE.match(s)
        if not m:
            raise ValueError(f"invalid server target: {raw!r}")
        return f"0x{int(m.group(1), 16):08X}"
    if track == "client":
        m = CLIENT_TARGET_RE.match(s)
        if m:
            return f"S2C:0x{int(m.group(1), 16):02X}"
        if mode == "phase2":
            m2 = CLIENT_PHASE2_TARGET_RE.match(s)
            if m2:
                mod_raw, hex_part = m2.group(1), m2.group(2)
                mod_l = mod_raw.lower()
                if mod_l not in PHASE2_CANON_MODULE_CASE:
                    raise ValueError(
                        f"invalid phase2 client target module {mod_raw!r} in {raw!r} "
                        f"(expected one of {sorted(PHASE2_CANON_MODULE_CASE.values())})"
                    )
                return f"{PHASE2_CANON_MODULE_CASE[mod_l]}:0x{int(hex_part, 16):08X}"
        raise ValueError(f"invalid client target: {raw!r}")
    raise ValueError(f"unknown track: {track!r}")


def load_expected_targets(
    path: Path,
    track: str,
    mode: str,
    label: str,
    errors: list[str],
    stage_filter: int | None = None,
) -> set[str]:
    """Load & normalize frozen expected target IDs from a flat list or manifest dict.

    Accepts:
      - list of strings: ["D2Game:0x6FC49BA0", ...]
      - list of objects: [{"target": "..."}] or [{"module": "...", "va": "0x..."}]
      - dict with "targets" or "entries" list, or "stages" (list/dict of stage dicts)
    Enforces non-empty and zero duplicate normalized targets.
    """
    raw = load_json_file(path, label, errors)
    if raw is None:
        return set()

    items: list[Any] = []
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, dict):
        if isinstance(raw.get("targets"), list):
            items = raw["targets"]
        elif isinstance(raw.get("entries"), list):
            items = raw["entries"]
        elif isinstance(raw.get("stages"), (list, dict)):
            if isinstance(raw["stages"], dict) and stage_filter is not None:
                key_hit = raw["stages"].get(f"stage{stage_filter}") or raw["stages"].get(
                    str(stage_filter)
                )
                stage_objs = [key_hit] if isinstance(key_hit, dict) else list(raw["stages"].values())
            else:
                stage_objs = (
                    raw["stages"]
                    if isinstance(raw["stages"], list)
                    else list(raw["stages"].values())
                )
            for so in stage_objs:
                if not isinstance(so, dict):
                    continue
                if stage_filter is not None and so.get("stage") is not None:
                    try:
                        if int(so["stage"]) != stage_filter:
                            continue
                    except (TypeError, ValueError):
                        pass
                if isinstance(so.get("targets"), list):
                    items.extend(so["targets"])
                elif isinstance(so.get("entries"), list):
                    items.extend(so["entries"])
        else:
            errors.append(
                f"{label}: expected JSON list or object with 'targets'/'entries'/'stages'"
            )
            return set()
    else:
        errors.append(f"{label}: expected JSON list or object")
        return set()

    expected: set[str] = set()
    dups: list[str] = []
    for i, entry in enumerate(items):
        if isinstance(entry, str):
            raw_t: Any = entry
        elif isinstance(entry, dict):
            if stage_filter is not None and entry.get("stage") is not None:
                try:
                    if int(entry["stage"]) != stage_filter:
                        continue
                except (TypeError, ValueError):
                    pass
            if "target" in entry:
                raw_t = entry["target"]
            elif "va" in entry:
                mod = entry.get("module")
                raw_t = f"{mod}:{entry['va']}" if mod else entry["va"]
            else:
                errors.append(f"{label}[{i}]: missing 'target' or 'va'")
                continue
        else:
            errors.append(f"{label}[{i}]: entry must be string or object")
            continue
        try:
            nt = norm_target(track, raw_t, mode=mode)
        except ValueError as exc:
            errors.append(f"{label}[{i}]: {exc}")
            continue
        if nt in expected:
            dups.append(nt)
        else:
            expected.add(nt)

    if dups:
        errors.append(format_missing(f"{label}: duplicate normalized targets", sorted(set(dups))))
    if not expected:
        errors.append(f"{label}: contains 0 expected targets")
    return expected


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "general"


def is_pos_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool) and val >= 1


def md_cell(text: str) -> str:
    return text.replace("\r\n", " ").replace("\n", " ").replace("|", "\\|").strip()


def load_json_file(path: Path, label: str, errors: list[str]) -> Any:
    if not path.is_file():
        errors.append(f"{label}: file not found: {path}")
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        errors.append(f"{label}: failed to parse JSON ({path}): {exc}")
        return None


def load_pii_denylist(
    cli_path: str | None, errors: list[str]
) -> list[tuple[str, str]]:
    """Return list of (label, lowercased_term) from runtime OS user and external files."""
    terms: list[tuple[str, str]] = []
    seen: set[str] = set()

    def _add(label: str, raw_term: str) -> None:
        t = raw_term.strip().lower()
        if t and t not in seen:
            seen.add(t)
            terms.append((label, t))

    try:
        runtime_user = getpass.getuser()
    except Exception:
        runtime_user = os.environ.get("USER", "")
    if not runtime_user:
        runtime_user = os.environ.get("USER", "")
    if (
        len(runtime_user) >= 4
        and runtime_user.lower() not in _GENERIC_USERNAMES
    ):
        _add("runtime_user", runtime_user)

    paths: list[tuple[str, Path]] = []
    if cli_path is not None:
        paths.append(("--pii-denylist-file", Path(cli_path)))
    env_path = os.environ.get("REF_AUDIT_PII_DENYLIST", "").strip()
    if env_path:
        p = Path(env_path)
        if not any(existing.resolve() == p.resolve() for _, existing in paths if existing.exists() and p.exists()):
            paths.append(("$REF_AUDIT_PII_DENYLIST", p))

    idx = 0
    for source, path in paths:
        if not path.is_file():
            errors.append(f"PII denylist ({source}) not found: {path}")
            continue
        try:
            content = path.read_text(encoding="utf-8")
        except OSError as exc:
            errors.append(f"PII denylist ({source}) unreadable ({path}): {exc}")
            continue
        for line in content.splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            idx += 1
            _add(f"external_denylist#{idx}", stripped)

    return terms


def iter_strings(obj: Any, prefix: str) -> list[tuple[str, str]]:
    """Recursively collect (path, str_value) pairs from JSON-compatible structures."""
    out: list[tuple[str, str]] = []
    if isinstance(obj, str):
        out.append((prefix, obj))
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            out.extend(iter_strings(item, f"{prefix}[{i}]"))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            out.extend(iter_strings(v, f"{prefix}.{k}"))
    return out


def scan_pii_text(
    text: str,
    location: str,
    denylist: list[tuple[str, str]],
    errors: list[str],
) -> None:
    for rule_name, pat in PII_PATTERNS:
        if pat.search(text):
            errors.append(f"PII violation ({rule_name}) at {location}")
    low = text.lower()
    for label, term in denylist:
        if term in low:
            errors.append(f"PII violation ({label}) at {location}")


def scan_patterns_text(
    text: str,
    location: str,
    patterns: tuple[tuple[str, re.Pattern[str]], ...],
    category: str,
    errors: list[str],
) -> None:
    for rule_name, pat in patterns:
        if pat.search(text):
            errors.append(f"{category} violation ({rule_name}) at {location}")


def unpack_findings_payload(
    raw: Any, expected_track: str, label: str, errors: list[str]
) -> tuple[list[Any], list[Any]]:
    if isinstance(raw, list):
        return raw, []
    if isinstance(raw, dict):
        if "schema" in raw and raw["schema"] != FINDINGS_SCHEMA:
            errors.append(
                f"{label}: expected schema {FINDINGS_SCHEMA!r}, got {raw['schema']!r}"
            )
        if "track" in raw and raw["track"] != expected_track:
            errors.append(
                f"{label}: wrapper track {raw['track']!r} does not match expected {expected_track!r}"
            )
        findings = raw.get("findings")
        if not isinstance(findings, list):
            errors.append(f"{label}: 'findings' must be a list")
            findings = []
        p2 = raw.get("phase2Candidates")
        if p2 is None:
            p2_list: list[Any] = []
        elif isinstance(p2, list):
            for i, item in enumerate(p2):
                if not isinstance(item, (str, dict)):
                    errors.append(
                        f"{label}.phase2Candidates[{i}]: must be a string or object"
                    )
            p2_list = p2
        else:
            errors.append(f"{label}: 'phase2Candidates' must be a list")
            p2_list = []
        return findings, p2_list
    errors.append(f"{label}: top-level JSON must be an object or list")
    return [], []


def validate_finding(
    item: Any,
    idx: int,
    expected_track: str,
    seen_ids: dict[str, str],
    errors: list[str],
    *,
    mode: str = "pilot",
) -> dict[str, Any] | None:
    allowed_dlls = PHASE2_VALID_DLLS if mode == "phase2" else VALID_DLLS
    allowed_disps = (
        PHASE2_VALID_DISPOSITIONS if mode == "phase2" else VALID_DISPOSITIONS
    )
    loc = f"{expected_track}.findings[{idx}]"
    if not isinstance(item, dict):
        errors.append(f"{loc}: finding must be an object")
        return None

    fid = item.get("id")
    if not isinstance(fid, str) or not fid.strip():
        errors.append(f"{loc}: 'id' must be a non-empty string")
        fid_str = f"<missing-{idx}>"
    else:
        fid_str = fid.strip()
        if fid_str in seen_ids:
            errors.append(
                f"{loc}: duplicate finding id {fid_str!r} (already seen at {seen_ids[fid_str]})"
            )
        else:
            seen_ids[fid_str] = loc
    tag = f"{loc}({fid_str})"

    track = item.get("track")
    if track not in VALID_TRACKS:
        errors.append(f"{tag}: invalid 'track' {track!r}")
    elif track != expected_track:
        errors.append(
            f"{tag}: 'track' is {track!r}, expected {expected_track!r}"
        )

    ntarget: str | None = None
    try:
        ntarget = norm_target(expected_track, item.get("target"), mode=mode)
    except ValueError as exc:
        errors.append(f"{tag}: {exc}")

    ref_anchor = item.get("refAnchor")
    if not isinstance(ref_anchor, str) or not ref_anchor.strip():
        errors.append(f"{tag}: 'refAnchor' must be a non-empty string")

    d2w_files = item.get("diablo2WebFiles")
    if not isinstance(d2w_files, list) or not all(
        isinstance(f, str) and bool(f.strip()) for f in d2w_files
    ):
        errors.append(
            f"{tag}: 'diablo2WebFiles' must be a list of non-empty strings"
        )

    verdict = item.get("verdict")
    if verdict not in VALID_VERDICTS:
        errors.append(f"{tag}: invalid 'verdict' {verdict!r}")

    sec_tags = item.get("secondaryTags")
    if not isinstance(sec_tags, list):
        errors.append(f"{tag}: 'secondaryTags' must be a list of strings")
    else:
        for ti, st in enumerate(sec_tags):
            if not isinstance(st, str) or not SECONDARY_TAG_RE.match(st):
                errors.append(
                    f"{tag}: secondaryTags[{ti}]={st!r} must match ^[a-z0-9_]+$"
                )

    severity = item.get("severity")
    if severity not in VALID_SEVERITIES:
        errors.append(f"{tag}: invalid 'severity' {severity!r}")

    summary = item.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        errors.append(f"{tag}: 'summary' must be a non-empty string")

    evidence = item.get("dll113cEvidence")
    norm_evidence: dict[str, Any] | None = None
    if verdict in PROOF_REQUIRED_VERDICTS:
        if not isinstance(evidence, dict):
            errors.append(
                f"{tag}: verdict {verdict!r} requires non-null 'dll113cEvidence' object"
            )
        else:
            dll = evidence.get("dll")
            if dll not in allowed_dlls:
                errors.append(
                    f"{tag}: dll113cEvidence.dll={dll!r} must be one of {sorted(allowed_dlls)}"
                )
            else:
                norm_evidence = dict(evidence)
                if mode == "phase2" and isinstance(dll, str) and dll in PHASE2_DLL_CANON:
                    norm_evidence["dll"] = PHASE2_DLL_CANON[dll]
            eva = evidence.get("va")
            if not isinstance(eva, str) or not EVIDENCE_VA_RE.match(eva.strip()):
                errors.append(
                    f"{tag}: dll113cEvidence.va={eva!r} must match ^0x[0-9A-Fa-f]{{6,8}}$"
                )
            proof = evidence.get("objdumpProof")
            if not isinstance(proof, str) or len(proof.strip()) < 20:
                plen = len(proof.strip()) if isinstance(proof, str) else 0
                errors.append(
                    f"{tag}: verdict {verdict!r} requires dll113cEvidence.objdumpProof >= 20 chars (got {plen})"
                )
    elif evidence is not None:
        if not isinstance(evidence, dict):
            errors.append(
                f"{tag}: 'dll113cEvidence' must be an object or null"
            )
        else:
            dll = evidence.get("dll")
            if dll not in allowed_dlls:
                errors.append(
                    f"{tag}: dll113cEvidence.dll={dll!r} must be one of {sorted(allowed_dlls)}"
                )
            else:
                norm_evidence = dict(evidence)
                if mode == "phase2" and isinstance(dll, str) and dll in PHASE2_DLL_CANON:
                    norm_evidence["dll"] = PHASE2_DLL_CANON[dll]
            eva = evidence.get("va")
            if not isinstance(eva, str) or not EVIDENCE_VA_RE.match(eva.strip()):
                errors.append(
                    f"{tag}: dll113cEvidence.va={eva!r} must match ^0x[0-9A-Fa-f]{{6,8}}$"
                )
            proof = evidence.get("objdumpProof")
            if proof is not None and not isinstance(proof, str):
                errors.append(
                    f"{tag}: dll113cEvidence.objdumpProof must be a string"
                )

    rtv = item.get("runtimeVerification")
    if rtv not in VALID_RUNTIME_VERIFICATIONS:
        errors.append(f"{tag}: invalid 'runtimeVerification' {rtv!r}")

    hint = item.get("t3TriggerHint")
    if hint is not None and not isinstance(hint, str):
        errors.append(f"{tag}: 't3TriggerHint' must be a string or null")

    disp = item.get("disposition")
    if disp not in allowed_disps:
        errors.append(f"{tag}: invalid 'disposition' {disp!r}")

    gitea_issue = item.get("giteaIssue")
    if disp in ("gitea_issue_created", "fixed_in_phase2"):
        if not is_pos_int(gitea_issue):
            errors.append(
                f"{tag}: disposition {disp!r} requires positive integer 'giteaIssue' (got {gitea_issue!r})"
            )
    elif gitea_issue is not None and not is_pos_int(gitea_issue):
        errors.append(
            f"{tag}: 'giteaIssue' must be a positive integer or null (got {gitea_issue!r})"
        )

    if disp == "fixed_in_phase2":
        fc_raw = item.get("fixedCommit")
        if not isinstance(fc_raw, str) or not fc_raw.strip():
            errors.append(
                f"{tag}: disposition 'fixed_in_phase2' requires non-empty string 'fixedCommit'"
            )

    if verdict in CONFIRMED_VERDICTS:
        if severity not in CONFIRMED_SEVERITIES:
            errors.append(
                f"{tag}: verdict {verdict!r} requires severity in {{P0, P1, P2}} (got {severity!r})"
            )
        if disp == "no_action":
            errors.append(
                f"{tag}: verdict {verdict!r} cannot have disposition 'no_action'"
            )

    for opt_str_key in ("groupKey", "parentTarget", "fixedCommit", "phase2Notes"):
        ov = item.get(opt_str_key)
        if ov is not None and not isinstance(ov, str):
            errors.append(f"{tag}: '{opt_str_key}' must be a string or null")
    if item.get("isCallee") is not None and not isinstance(
        item.get("isCallee"), bool
    ):
        errors.append(f"{tag}: 'isCallee' must be a boolean or null")

    # Clean-room leak scan on finding text fields.
    if isinstance(summary, str):
        scan_patterns_text(
            summary, f"{tag}.summary", CLEAN_ROOM_PATTERNS, "Clean-room", errors
        )
    if isinstance(evidence, dict) and isinstance(evidence.get("objdumpProof"), str):
        scan_patterns_text(
            evidence["objdumpProof"],
            f"{tag}.dll113cEvidence.objdumpProof",
            CLEAN_ROOM_PATTERNS,
            "Clean-room",
            errors,
        )
    if isinstance(hint, str):
        scan_patterns_text(
            hint,
            f"{tag}.t3TriggerHint",
            CLEAN_ROOM_PATTERNS,
            "Clean-room",
            errors,
        )
    if isinstance(item.get("phase2Notes"), str):
        scan_patterns_text(
            item["phase2Notes"],
            f"{tag}.phase2Notes",
            CLEAN_ROOM_PATTERNS,
            "Clean-room",
            errors,
        )

    is_flagged_callee = (
        item.get("isCallee") is True
        or (
            isinstance(item.get("parentTarget"), str)
            and bool(item["parentTarget"].strip())
        )
        or (isinstance(fid, str) and "-callee-" in fid)
    )

    return {
        "raw": item,
        "id": fid_str,
        "track": expected_track,
        "normTarget": ntarget,
        "dedupTarget": ntarget,
        "verdict": verdict if isinstance(verdict, str) else "",
        "severity": severity if isinstance(severity, str) else "",
        "secondaryTags": (
            [t for t in sec_tags if isinstance(t, str)]
            if isinstance(sec_tags, list)
            else []
        ),
        "summary": summary if isinstance(summary, str) else "",
        "diablo2WebFiles": (
            [f for f in d2w_files if isinstance(f, str)]
            if isinstance(d2w_files, list)
            else []
        ),
        "evidence": norm_evidence if norm_evidence is not None else (evidence if isinstance(evidence, dict) else None),
        "runtimeVerification": rtv if isinstance(rtv, str) else "",
        "t3TriggerHint": hint if isinstance(hint, str) else None,
        "disposition": disp if isinstance(disp, str) else "",
        "giteaIssue": gitea_issue if is_pos_int(gitea_issue) else None,
        "groupKey": (
            item["groupKey"].strip()
            if isinstance(item.get("groupKey"), str) and item["groupKey"].strip()
            else None
        ),
        "isFlaggedCallee": is_flagged_callee,
        "fixedCommit": (
            item["fixedCommit"].strip()
            if isinstance(item.get("fixedCommit"), str)
            and item["fixedCommit"].strip()
            else None
        ),
        "phase2Notes": (
            item["phase2Notes"].strip()
            if isinstance(item.get("phase2Notes"), str)
            and item["phase2Notes"].strip()
            else None
        ),
    }


def format_missing(label: str, items: list[str], limit: int = 20) -> str:
    head = ", ".join(items[:limit])
    extra = f" (+{len(items) - limit} more)" if len(items) > limit else ""
    return f"{label} ({len(items)}): {head}{extra}"


def infer_client_layer(files: list[str], *, mode: str = "pilot") -> str:
    for f in files:
        norm = f.replace("\\", "/").lower()
        if "src/netproto" in norm or norm.startswith("netproto/"):
            return "netproto"
        if "src/client/session" in norm or "/session/" in norm:
            return "session"
        if "src/client/world" in norm or "/world/" in norm:
            return "world"
        if mode == "phase2":
            if "src/client/ui" in norm or "/hud" in norm:
                return "ui"
            if "skill" in norm or "missile" in norm:
                return "skills"
            if "audio" in norm or "sound" in norm:
                return "sound"
            if "render" in norm or "draw" in norm or "gfx" in norm or "palette" in norm:
                return "render"
            if "asset" in norm or "dc6" in norm or "dcc" in norm or "dt1" in norm or "ds1" in norm:
                return "assets"
    return "client" if mode == "phase2" else "s2c"


def build_server_metadata(
    match_data: Any,
    repo_root: Path,
    need_expected: bool,
    errors: list[str],
    *,
    mode: str = "pilot",
    expected_server_override: set[str] | None = None,
) -> tuple[
    set[str],
    list[tuple[str, str, dict[str, Any]]],
    dict[str, dict[str, Any]],
    set[str],
    list[dict[str, Any]],
    bool,
]:
    """Returns (core_targets, callee_entries, entry_by_target, dual_slot_targets, pilot_entries, has_match)."""
    core_targets: set[str] = set()
    callee_entries: list[tuple[str, str, dict[str, Any]]] = []
    entry_by_target: dict[str, dict[str, Any]] = {}
    dual_slot_targets: set[str] = set()
    pilot_entries: list[dict[str, Any]] = []
    has_override = expected_server_override is not None

    if match_data is not None:
        if not isinstance(match_data, dict) or not isinstance(
            match_data.get("entries"), list
        ):
            errors.append("--match: must be an object containing list 'entries'")
            return (
                set(expected_server_override) if has_override else core_targets,
                callee_entries,
                entry_by_target,
                dual_slot_targets,
                pilot_entries,
                False,
            )
        for i, e in enumerate(match_data["entries"]):
            if not isinstance(e, dict) or "va" not in e:
                errors.append(f"--match.entries[{i}]: missing 'va'")
                continue
            mod = str(e.get("module") or "D2Game")
            raw_va = e["va"]
            try:
                va_int = parse_int_val(raw_va)
                bare = f"0x{va_int:08X}"
                canon = norm_target("server", f"{mod}:{bare}", mode=mode)
            except ValueError as exc:
                errors.append(f"--match.entries[{i}]: invalid va {raw_va!r}: {exc}")
                continue
            entry_by_target[canon] = e
            in_pilot = bool(e.get("inPilot"))
            is_callee = bool(e.get("isCalleeOfCanary"))
            if not has_override:
                if in_pilot:
                    core_targets.add(canon)
                    pilot_entries.append(e)
                if is_callee:
                    callee_entries.append((canon, bare, e))
            flags = e.get("flags") or []
            in_dual_scope = (
                (canon in expected_server_override)
                if has_override
                else (in_pilot or is_callee)
            )
            if (
                in_dual_scope
                and isinstance(flags, list)
                and "dual_slot_requires_check" in flags
            ):
                dual_slot_targets.add(canon)
        if has_override:
            core_targets = set(expected_server_override)
            pilot_entries = [
                entry_by_target[t] for t in sorted(core_targets) if t in entry_by_target
            ]
        elif mode == "pilot" and not core_targets:
            errors.append("--match: contains 0 'inPilot' entries")
        return (
            core_targets,
            callee_entries,
            entry_by_target,
            dual_slot_targets,
            pilot_entries,
            True,
        )

    if has_override:
        return (
            set(expected_server_override),
            callee_entries,
            entry_by_target,
            dual_slot_targets,
            pilot_entries,
            False,
        )

    if mode == "phase2":
        return (
            core_targets,
            callee_entries,
            entry_by_target,
            dual_slot_targets,
            pilot_entries,
            False,
        )

    if need_expected:
        unr_path = repo_root / "docs/oracle/k6-coverage/scenario-unreached.json"
        unr = load_json_file(unr_path, "scenario-unreached.json", errors)
        if isinstance(unr, dict) and isinstance(unr.get("entries"), list):
            for e in unr["entries"]:
                if not isinstance(e, dict):
                    continue
                if (
                    e.get("module") == "D2Game"
                    and e.get("subsystem") in PILOT_SUBSYSTEMS
                ):
                    try:
                        canon = norm_target(
                            "server", f"{e['module']}:{e['va']}"
                        )
                    except ValueError:
                        continue
                    core_targets.add(canon)
                    entry_by_target[canon] = {
                        "module": "D2Game",
                        "va": canon,
                        "subsystem": e.get("subsystem", ""),
                        "structural": bool(e.get("structural", False)),
                        "isUnreached": True,
                        "inPilot": True,
                        "tsSymbol": e.get("name", ""),
                        "kernFile": "",
                        "flags": [],
                    }
            core_targets.add(CANARY_VA)
            entry_by_target.setdefault(
                CANARY_VA,
                {
                    "module": "D2Game",
                    "va": CANARY_VA,
                    "subsystem": "MonAI",
                    "structural": False,
                    "isUnreached": False,
                    "inPilot": True,
                    "isCanary": True,
                    "tsSymbol": "",
                    "kernFile": "",
                    "flags": [],
                },
            )
        elif unr is not None:
            errors.append(
                f"scenario-unreached.json: missing list 'entries' ({unr_path})"
            )

    return (
        core_targets,
        callee_entries,
        entry_by_target,
        dual_slot_targets,
        pilot_entries,
        False,
    )


def derive_active_sp_targets(
    core_targets: set[str],
    entry_by_target: dict[str, dict[str, Any]],
    server_by_target: dict[str, list[dict[str, Any]]],
) -> tuple[list[str], dict[str, list[str]]]:
    """Derive active SP targets and strictly mutually exclusive excluded VA buckets."""
    active: list[str] = []
    excluded_structural: list[str] = []
    excluded_deprecated: list[str] = []
    excluded_unreferenced: list[str] = []

    for t in sorted(core_targets):
        e = entry_by_target.get(t)
        if not e or not bool(e.get("isUnreached", False)):
            continue
        if bool(e.get("structural", False)):
            excluded_structural.append(t)
            continue
        flags = set(e.get("flags") or [])
        if "unreferenced_113c_monai" in flags:
            excluded_unreferenced.append(t)
            continue
        if "deprecated_113c_monai" in flags:
            tf = server_by_target.get(t, [])
            if (
                "dual_slot_requires_check" in flags
                and tf
                and not all(
                    f["verdict"] == "deprecated_or_unreachable" for f in tf
                )
            ):
                active.append(t)
            else:
                excluded_deprecated.append(t)
            continue
        active.append(t)

    return (
        sorted(active),
        {
            "structural": sorted(excluded_structural),
            "deprecated": sorted(excluded_deprecated),
            "unreferenced": sorted(excluded_unreferenced),
        },
    )


def compute_roi(
    has_server: bool,
    has_match: bool,
    pilot_entries: list[dict[str, Any]],
    scmd_entries: list[dict[str, Any]] | None,
    all_findings: list[dict[str, Any]],
    active_sp_targets: list[str],
    server_by_target: dict[str, list[dict[str, Any]]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Compute all 5 exact ROI metrics with continuous half-open boundaries."""
    metrics: dict[str, dict[str, Any]] = {}
    extra: dict[str, Any] = {
        "strictS2cNum": None,
        "strictS2cDen": None,
        "sizeConflictOps": [],
        "sizeConflictCount": None,
    }

    # 1. server_l1_auto_match
    if has_match and pilot_entries:
        den1 = len(pilot_entries)
        num1 = sum(
            1
            for e in pilot_entries
            if e.get("confidence") in {"exact", "high"}
        )
        if num1 * 100 >= 85 * den1:
            st1 = "Go"
        elif num1 * 100 >= 65 * den1:
            st1 = "Conditional"
        else:
            st1 = "No-Go"
        metrics["server_l1_auto_match"] = {
            "denominator": den1,
            "numerator": num1,
            "status": st1,
            "value": round(num1 / den1, 6),
        }
    else:
        metrics["server_l1_auto_match"] = {
            "denominator": None,
            "numerator": None,
            "status": "N/A",
            "value": None,
        }

    # 2. client_s2c_completeness
    if scmd_entries:
        den2 = len(scmd_entries)
        num2 = 0
        strict_num2 = 0
        sc_ops: list[str] = []
        for e in scmd_entries:
            is_resolved = not bool(e.get("refConflict")) and (
                e.get("handlerKind") == "system"
                or e.get("refHandler") is not None
                or e.get("refUnitHandler") is not None
                or e.get("handlerKind") == "null"
            )
            has_sc = bool(e.get("sizeConflict"))
            if has_sc:
                try:
                    sc_ops.append(f"0x{parse_int_val(e['opcode']):02X}")
                except (KeyError, ValueError):
                    pass
            if is_resolved:
                num2 += 1
                if not has_sc:
                    strict_num2 += 1
        if num2 * 100 >= 98 * den2:
            st2 = "Go"
        elif num2 * 100 >= 90 * den2:
            st2 = "Conditional"
        else:
            st2 = "No-Go"
        metrics["client_s2c_completeness"] = {
            "denominator": den2,
            "numerator": num2,
            "status": st2,
            "value": round(num2 / den2, 6),
        }
        extra["strictS2cNum"] = strict_num2
        extra["strictS2cDen"] = den2
        extra["sizeConflictOps"] = sorted(sc_ops)
        extra["sizeConflictCount"] = len(sc_ops)
    else:
        metrics["client_s2c_completeness"] = {
            "denominator": None,
            "numerator": None,
            "status": "N/A",
            "value": None,
        }

    # 3. version_delta_fp_rate (incl. callee findings)
    u_bug: set[tuple[str, str]] = set()
    u_gap: set[tuple[str, str]] = set()
    u_vd: set[tuple[str, str]] = set()
    u_p0p1: set[tuple[str, str]] = set()
    for f in all_findings:
        dt = f["dedupTarget"]
        if not dt:
            continue
        key = (f["track"], dt)
        v = f["verdict"]
        if v == "confirmed_113c_bug":
            u_bug.add(key)
        elif v == "confirmed_113c_gap":
            u_gap.add(key)
        elif v == "version_delta_113d_114d":
            u_vd.add(key)
        if v in CONFIRMED_VERDICTS and f["severity"] in {"P0", "P1"}:
            u_p0p1.add(key)

    num3 = len(u_vd)
    den3 = max(1, len(u_bug | u_gap | u_vd))
    if num3 * 100 <= 15 * den3:
        st3 = "Go"
    elif num3 * 100 <= 35 * den3:
        st3 = "Conditional"
    else:
        st3 = "No-Go"
    metrics["version_delta_fp_rate"] = {
        "denominator": den3,
        "numerator": num3,
        "status": st3,
        "value": round(num3 / den3, 6),
    }

    # 4. actionable_p0_p1 (incl. callee findings)
    n4 = len(u_p0p1)
    if n4 >= 5:
        st4 = "Go"
    elif n4 >= 2:
        st4 = "Conditional"
    else:
        st4 = "No-Go"
    metrics["actionable_p0_p1"] = {
        "denominator": None,
        "numerator": n4,
        "status": st4,
        "value": n4,
    }

    # 5. t3_trigger_hint_yield (guard div-by-zero -> "N/A")
    if has_server and has_match:
        den5 = len(active_sp_targets)
        if den5 == 0:
            metrics["t3_trigger_hint_yield"] = {
                "denominator": 0,
                "numerator": 0,
                "status": "N/A",
                "value": None,
            }
        else:
            num5 = sum(
                1
                for t in active_sp_targets
                if any(
                    isinstance(f["t3TriggerHint"], str)
                    and bool(f["t3TriggerHint"].strip())
                    for f in server_by_target.get(t, [])
                )
            )
            if num5 * 100 >= 75 * den5:
                st5 = "Go"
            elif num5 * 100 >= 40 * den5:
                st5 = "Conditional"
            else:
                st5 = "No-Go"
            metrics["t3_trigger_hint_yield"] = {
                "denominator": den5,
                "numerator": num5,
                "status": st5,
                "value": round(num5 / den5, 6),
            }
    else:
        metrics["t3_trigger_hint_yield"] = {
            "denominator": None,
            "numerator": None,
            "status": "N/A",
            "value": None,
        }

    statuses = [metrics[m]["status"] for m in METRIC_ORDER]
    if "N/A" in statuses:
        overall = "Incomplete"
    elif all(s == "Go" for s in statuses):
        overall = "Go"
    elif statuses.count("No-Go") >= 2:
        overall = "No-Go"
    else:
        overall = "Conditional"

    summary_obj: dict[str, Any] = {
        "activeSpTargets": len(active_sp_targets) if has_match else None,
        "metrics": metrics,
        "overallVerdict": overall,
        "sizeConflictCount": extra["sizeConflictCount"],
    }
    return summary_obj, extra


def _render_draft_body(
    header_meta: str,
    group_findings: list[dict[str, Any]],
    dedup_key: str,
) -> str:
    """Render strictly v1.13c-only Gitea issue body (NEVER emits refAnchor)."""
    lines = [
        "## 1.13c 静态审计缺口（仅引用本地 v1.13c DLL 实证）",
        "",
        header_meta,
        "",
    ]
    ordered = sorted(
        group_findings,
        key=lambda f: (
            SEVERITY_RANK.get(f["severity"], 99),
            f["dedupTarget"] or "",
            f["id"],
        ),
    )
    for f in ordered:
        target = f["dedupTarget"] or f["normTarget"] or "UNKNOWN"
        lines.append(f"### {target} ({f['severity']}, {f['verdict']})")
        lines.append(f"- **Finding ID**: `{f['id']}`")
        files_str = (
            ", ".join(f"`{p}`" for p in f["diablo2WebFiles"])
            if f["diablo2WebFiles"]
            else "(none)"
        )
        lines.append(f"- **Files**: {files_str}")
        lines.append(f"- **Summary**: {f['summary']}")
        ev = f["evidence"]
        if ev:
            dll = ev.get("dll", "")
            va = ev.get("va", "")
            proof = (ev.get("objdumpProof") or "").strip()
            lines.append(
                f"- **v1.13c DLL Evidence**: `{dll}` @ `{va}` — {proof}"
            )
        lines.append("")
    lines.append(f"<!-- dedupKey: {dedup_key} -->")
    return "\n".join(lines) + "\n"


def _resolve_existing_issue(
    dedup_key: str,
    group_findings: list[dict[str, Any]],
    errors: list[str],
) -> int | None:
    issues = sorted(
        {
            f["giteaIssue"]
            for f in group_findings
            if f["giteaIssue"] is not None
        }
    )
    if len(issues) > 1:
        errors.append(
            f"Gitea draft {dedup_key!r} has conflicting giteaIssue numbers: {issues}"
        )
        return None
    return issues[0] if len(issues) == 1 else None


def build_gitea_drafts(
    has_server: bool,
    all_findings: list[dict[str, Any]],
    entry_by_target: dict[str, dict[str, Any]],
    active_sp_targets: list[str],
    excluded_vas: dict[str, list[str]],
    server_by_target: dict[str, list[dict[str, Any]]],
    errors: list[str],
    *,
    mode: str = "pilot",
    stage_tag: str | None = None,
    emit_comment_2126: bool = False,
) -> dict[str, Any]:
    """Assemble deterministic offline gitea-issue-drafts.json (v1.13c evidence only)."""
    p0p1_groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    p0p1_label: dict[tuple[str, str], str] = {}
    p2_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for f in all_findings:
        if f["verdict"] not in CONFIRMED_VERDICTS:
            continue
        if f["disposition"] in FIXED_DISPOSITIONS:
            continue
        track = f["track"]
        sev = f["severity"]
        if sev in {"P0", "P1"}:
            if f["groupKey"]:
                raw_gk = f["groupKey"]
            elif track == "server":
                e = entry_by_target.get(f["dedupTarget"] or "") or {}
                raw_gk = str(e.get("subsystem") or "general")
            else:
                raw_gk = infer_client_layer(f["diablo2WebFiles"], mode=mode)
            sk = slugify(raw_gk)
            gkey = (track, sk)
            p0p1_groups[gkey].append(f)
            if gkey not in p0p1_label or raw_gk < p0p1_label[gkey]:
                p0p1_label[gkey] = raw_gk
        elif sev == "P2":
            p2_groups[track].append(f)

    active_tracks = {t for (t, _) in p0p1_groups} | set(p2_groups)
    tag_slug = slugify(stage_tag) if (stage_tag and stage_tag.strip()) else None

    def _dedup_prefix(track: str) -> str:
        if mode != "phase2":
            return f"ref-audit:{track}"
        if tag_slug:
            if len(active_tracks) > 1:
                return f"ref-audit:p2:{tag_slug}:{track}"
            return f"ref-audit:p2:{tag_slug}"
        return f"ref-audit:p2:{track}"

    drafts: list[dict[str, Any]] = []

    for (track, sk), grp in sorted(p0p1_groups.items()):
        dedup_key = f"{_dedup_prefix(track)}:p0p1:{sk}"
        sev = "P0" if any(f["severity"] == "P0" for f in grp) else "P1"
        targets = sorted(
            {f["dedupTarget"] for f in grp if f["dedupTarget"]}
        )
        finding_ids = sorted(f["id"] for f in grp)
        label_text = p0p1_label[(track, sk)]
        if track == "client":
            is_s2c_only = mode == "pilot" or all(t.startswith("S2C:") for t in targets)
            if is_s2c_only:
                title = (
                    f"[Client][S2C][{sev}] v1.13c 静态审计缺口：{label_text}"
                    f"（{len(targets)} 个槽位）"
                )
                labels = ["parity", "1.13c", "client", "s2c"]
            else:
                title = (
                    f"[Client][{sev}] v1.13c 静态审计缺口：{label_text}"
                    f"（{len(targets)} 个目标）"
                )
                labels = ["parity", "1.13c", "client"]
        else:
            title = (
                f"[Server][{sev}] v1.13c 静态审计缺口：{label_text}"
                f"（{len(targets)} 个目标）"
            )
            labels = ["parity", "1.13c", "server"]
        existing = _resolve_existing_issue(dedup_key, grp, errors)
        meta = (
            f"- **Track**: `{track}` | **Severity**: `{sev}` | "
            f"**Cluster**: `{sk}` | **Targets**: {len(targets)}"
        )
        if mode == "phase2" and tag_slug:
            meta += f" | **Stage**: `{tag_slug}`"
        body = _render_draft_body(meta, grp, dedup_key)
        drafts.append(
            {
                "body": body,
                "dedupKey": dedup_key,
                "existingIssue": existing,
                "findingIds": finding_ids,
                "kind": "p0p1_cluster",
                "labels": labels,
                "severity": sev,
                "targets": targets,
                "title": title,
                "track": track,
            }
        )

    for track, grp in sorted(p2_groups.items()):
        dedup_key = f"{_dedup_prefix(track)}:p2-rollup"
        targets = sorted(
            {f["dedupTarget"] for f in grp if f["dedupTarget"]}
        )
        finding_ids = sorted(f["id"] for f in grp)
        if track == "client":
            is_s2c_only = mode == "pilot" or all(t.startswith("S2C:") for t in targets)
            if is_s2c_only:
                title = (
                    f"[Client][S2C][P2] v1.13c 静态审计 P2 缺口汇总"
                    f"（{len(targets)} 个槽位）"
                )
                labels = ["parity", "1.13c", "client", "s2c"]
            else:
                stage_lbl = f"[{tag_slug}]" if tag_slug else ""
                title = (
                    f"[Client]{stage_lbl}[P2] v1.13c 静态审计 P2 缺口汇总"
                    f"（{len(targets)} 个目标）"
                )
                labels = ["parity", "1.13c", "client"]
        else:
            stage_lbl = f"[{tag_slug}]" if (mode == "phase2" and tag_slug) else ""
            title = (
                f"[Server]{stage_lbl}[P2] v1.13c 静态审计 P2 缺口汇总"
                f"（{len(targets)} 个目标）"
            )
            labels = ["parity", "1.13c", "server"]
        existing = _resolve_existing_issue(dedup_key, grp, errors)
        meta = (
            f"- **Track**: `{track}` | **Severity**: `P2` | "
            f"**Kind**: `p2_rollup` | **Targets**: {len(targets)}"
        )
        if mode == "phase2" and tag_slug:
            meta += f" | **Stage**: `{tag_slug}`"
        body = _render_draft_body(meta, grp, dedup_key)
        drafts.append(
            {
                "body": body,
                "dedupKey": dedup_key,
                "existingIssue": existing,
                "findingIds": finding_ids,
                "kind": "p2_rollup",
                "labels": labels,
                "severity": "P2",
                "targets": targets,
                "title": title,
                "track": track,
            }
        )

    drafts.sort(
        key=lambda d: (
            SEVERITY_RANK.get(d["severity"], 99),
            d["track"],
            d["dedupKey"],
        )
    )

    comment2126: dict[str, Any] | None = None
    should_emit_2126 = has_server if mode == "pilot" else (has_server and emit_comment_2126)
    if should_emit_2126:
        covered_vas: list[str] = []
        ordered_active = sorted(
            active_sp_targets,
            key=lambda t: (
                str((entry_by_target.get(t) or {}).get("subsystem") or ""),
                t,
            ),
        )
        clines = [
            "## Tier 3 试点活跃 SP 函数纯 C2S 触发路径（MonAI + Combat/SUnitDmg）",
            "",
        ]
        table_rows: list[str] = []
        for t in ordered_active:
            e = entry_by_target.get(t) or {}
            sub = str(e.get("subsystem") or "")
            ts_sym = str(e.get("tsSymbol") or "")
            kfile = str(e.get("kernFile") or "")
            tfs = server_by_target.get(t, [])
            hints: list[str] = []
            for f in tfs:
                h = f["t3TriggerHint"]
                if isinstance(h, str) and h.strip():
                    hs = h.strip()
                    if hs not in hints:
                        hints.append(hs)
            if hints:
                covered_vas.append(t)
            # Keep Gitea comment strictly v1.13c-scoped.
            verdicts_seen: list[str] = []
            for f in tfs:
                v = (
                    "equivalent_113c"
                    if f["verdict"] == "version_delta_113d_114d"
                    else f["verdict"]
                )
                if v and v not in verdicts_seen:
                    verdicts_seen.append(v)
            v_str = ", ".join(verdicts_seen) if verdicts_seen else "—"
            h_str = "; ".join(hints) if hints else "—"
            table_rows.append(
                f"| `{md_cell(t)}` | {md_cell(sub)} | `{md_cell(ts_sym)}` | "
                f"`{md_cell(kfile)}` | {md_cell(v_str)} | {md_cell(h_str)} |"
            )

        covered_vas_sorted = sorted(covered_vas)
        total_active = len(active_sp_targets)
        pct_str = (
            f"{(len(covered_vas_sorted) / total_active) * 100:.2f}%"
            if total_active > 0
            else "N/A"
        )
        clines.append(
            f"基于本地 v1.13c `D2Game.dll` 静态核验，共覆盖活跃 SP 目标 "
            f"**{len(covered_vas_sorted)} / {total_active}**（{pct_str}）。"
        )
        clines.append("")
        clines.append(
            "| VA | Subsystem | tsSymbol | kernFile | Verdict | Pure-C2S Trigger Hint |"
        )
        clines.append("|---|---|---|---|---|---|")
        clines.extend(table_rows)
        clines.append("")
        clines.append("### 排除目标汇总（互斥分桶）")
        for bucket in ("structural", "deprecated", "unreferenced"):
            vas = excluded_vas.get(bucket, [])
            va_list = ", ".join(f"`{v}`" for v in vas) if vas else "(none)"
            clines.append(f"- **{bucket}** ({len(vas)}): {va_list}")
        clines.append("")
        clines.append("<!-- dedupKey: ref-audit:comment:2126 -->")

        comment2126 = {
            "activeSpTotal": total_active,
            "body": "\n".join(clines) + "\n",
            "coveredVas": covered_vas_sorted,
            "excludedVas": {
                "deprecated": list(excluded_vas.get("deprecated", [])),
                "structural": list(excluded_vas.get("structural", [])),
                "unreferenced": list(excluded_vas.get("unreferenced", [])),
            },
            "issueNumber": 2126,
        }

    return {
        "comment2126": comment2126,
        "drafts": drafts,
        "schema": GITEA_DRAFTS_SCHEMA,
    }


def _fmt_phase2_candidate(item: Any) -> str:
    if isinstance(item, str):
        return item.strip()
    if isinstance(item, dict):
        name = item.get("name") or item.get("subsystem") or item.get("target") or ""
        note = item.get("reason") or item.get("note") or item.get("summary") or ""
        if name and note:
            return f"**{name}**: {note}"
        return json.dumps(item, sort_keys=True, ensure_ascii=False)
    return str(item)


def build_roi_report_md(
    roi_summary: dict[str, Any],
    roi_extra: dict[str, Any],
    elapsed: str,
    server_findings: list[dict[str, Any]],
    client_findings: list[dict[str, Any]],
    core_targets: set[str],
    callee_target_set: set[str],
    active_sp_targets: list[str],
    excluded_vas: dict[str, list[str]],
    has_match: bool,
    server_p2_candidates: list[Any],
    client_p2_candidates: list[Any],
    gitea_drafts: dict[str, Any],
) -> str:
    metrics = roi_summary["metrics"]
    overall = roi_summary["overallVerdict"]

    thresholds = {
        "server_l1_auto_match": ">= 85% / 65%–<85% / < 65%",
        "client_s2c_completeness": ">= 98% / 90%–<98% / < 90%",
        "version_delta_fp_rate": "<= 15% / >15%–35% / > 35%",
        "actionable_p0_p1": ">= 5 / 2–4 / < 2",
        "t3_trigger_hint_yield": ">= 75% / 40%–<75% / < 40%",
    }

    lines = [
        "# Dual-Track Static Semantic Audit Pilot — ROI Report",
        "",
        f"**Overall Verdict:** {overall}",
        f"**Elapsed Time:** {elapsed}",
        "",
        "## Go/No-Go ROI Metrics",
        "",
        "| # | Metric ID | Ratio / Count | Value | Thresholds (Go / Conditional / No-Go) | Status |",
        "|---:|---|---:|---:|---|---|",
    ]
    for idx, mid in enumerate(METRIC_ORDER, 1):
        m = metrics[mid]
        num = m["numerator"]
        den = m["denominator"]
        status = m["status"]
        if mid == "actionable_p0_p1":
            ratio_s = str(num) if num is not None else "N/A"
            val_s = str(num) if num is not None else "N/A"
        elif status == "N/A":
            ratio_s = f"{num}/{den}" if (num is not None and den is not None) else "N/A"
            val_s = "N/A"
        else:
            ratio_s = f"{num}/{den}"
            val_s = f"{(num / den) * 100:.2f}%"
        lines.append(
            f"| {idx} | `{mid}` | {ratio_s} | {val_s} | {thresholds[mid]} | **{status}** |"
        )

    lines.append("")
    if roi_extra["strictS2cDen"]:
        s_num = roi_extra["strictS2cNum"]
        s_den = roi_extra["strictS2cDen"]
        sc_ops = roi_extra["sizeConflictOps"]
        ops_str = ", ".join(f"`{op}`" for op in sc_ops) if sc_ops else "none"
        m2 = metrics["client_s2c_completeness"]
        lines.append(
            f"> **Metric 2 Transparency Note (`sizeConflict`)**: Excluding internal v1.13c "
            f"`D2Net.dll` vs `D2Client.dll` table size differences (`not refConflict and not sizeConflict`), "
            f"strict completeness is **{s_num}/{s_den} ({(s_num / s_den) * 100:.2f}%)** "
            f"(vs {m2['numerator']}/{m2['denominator']} = {(m2['numerator'] / m2['denominator']) * 100:.2f}% "
            f"with `not refConflict`); `sizeConflict` count = {len(sc_ops)} ({ops_str})."
        )
        lines.append("")

    # Per-track verdict & severity counts
    lines.append("## Per-Track Findings Breakdown")
    lines.append("")
    for label, flist in (
        ("Server (Track 2)", server_findings),
        ("Client (Track 1)", client_findings),
    ):
        if not flist:
            lines.append(f"### {label}")
            lines.append("- *(not provided in this run)*")
            lines.append("")
            continue
        uniq_t = {f["dedupTarget"] for f in flist if f["dedupTarget"]}
        vc = Counter(f["verdict"] for f in flist)
        sc = Counter(f["severity"] for f in flist)
        dc = Counter(f["disposition"] for f in flist)
        lines.append(f"### {label}")
        lines.append(
            f"- Findings: **{len(flist)}** across **{len(uniq_t)}** unique targets"
        )
        if label.startswith("Server") and has_match:
            lines.append(
                f"- Core pilot targets: **{len(core_targets)}** | "
                f"Active SP targets (`#2126` denominator): **{len(active_sp_targets)}** | "
                f"Excluded: structural={len(excluded_vas['structural'])}, "
                f"deprecated={len(excluded_vas['deprecated'])}, "
                f"unreferenced={len(excluded_vas['unreferenced'])}"
            )
        lines.append(
            "- By verdict: "
            + ", ".join(f"`{k}`={vc[k]}" for k in sorted(vc))
        )
        lines.append(
            "- By severity: "
            + ", ".join(
                f"`{k}`={sc[k]}"
                for k in ("P0", "P1", "P2", "info")
                if sc[k] > 0
            )
        )
        lines.append(
            "- By disposition: "
            + ", ".join(f"`{k}`={dc[k]}" for k in sorted(dc))
        )
        lines.append("")

    # Canary, Depth-1 Callees & fixed_in_pilot summary
    lines.append("## Flavie Canary, Depth-1 Callees & Fixed-in-Pilot Summary")
    lines.append("")
    canary_fs = [f for f in server_findings if f["dedupTarget"] == CANARY_VA]
    callee_fs = [
        f
        for f in server_findings
        if f["isFlaggedCallee"] or (f["dedupTarget"] in callee_target_set)
    ]
    if canary_fs:
        cv = Counter(f["verdict"] for f in canary_fs)
        lines.append(
            f"- **Canary `{CANARY_VA}`**: {len(canary_fs)} finding(s) ("
            + ", ".join(f"`{k}`={cv[k]}" for k in sorted(cv))
            + ")"
        )
    else:
        lines.append(f"- **Canary `{CANARY_VA}`**: *(not present in this run)*")
    if callee_fs:
        cu = sorted({f["dedupTarget"] for f in callee_fs if f["dedupTarget"]})
        kvc = Counter(f["verdict"] for f in callee_fs)
        lines.append(
            f"- **Depth-1 Callees**: {len(callee_fs)} finding(s) across {len(cu)} unique callee target(s) ("
            + ", ".join(f"`{k}`={kvc[k]}" for k in sorted(kvc))
            + ")"
        )
    else:
        lines.append("- **Depth-1 Callees**: 0 findings")

    fixed_fs = sorted(
        [
            f
            for f in (*server_findings, *client_findings)
            if f["disposition"] == "fixed_in_pilot"
        ],
        key=lambda f: (
            f["track"],
            SEVERITY_RANK.get(f["severity"], 99),
            f["dedupTarget"] or "",
            f["id"],
        ),
    )
    lines.append("")
    lines.append(f"### Fixed in Pilot ({len(fixed_fs)})")
    if fixed_fs:
        lines.append(
            "| ID | Track | Target | Severity | Commit | Verification | Summary |"
        )
        lines.append("|---|---|---|---|---|---|---|")
        for f in fixed_fs:
            commit = f["fixedCommit"] or "—"
            lines.append(
                f"| `{md_cell(f['id'])}` | {f['track']} | "
                f"`{md_cell(f['dedupTarget'] or '')}` | {f['severity']} | "
                f"`{md_cell(commit)}` | `{md_cell(f['runtimeVerification'])}` | "
                f"{md_cell(f['summary'])} |"
            )
    else:
        lines.append("- *(none yet)*")
    lines.append("")

    # Offline Gitea Draft Summary
    draft_list = gitea_drafts["drafts"]
    lines.append(f"### Offline Issue Drafts Summary ({len(draft_list)} draft(s))")
    if draft_list:
        for d in draft_list:
            ex = f" (existing #{d['existingIssue']})" if d["existingIssue"] else ""
            lines.append(
                f"- `{d['dedupKey']}` [{d['severity']}, {d['kind']}]: "
                f"{len(d['targets'])} target(s), {len(d['findingIds'])} finding(s){ex}"
            )
    else:
        lines.append("- *(no open drafts)*")
    lines.append("")

    # Phase 2 Recommended Ordering
    lines.append("## Phase 2 Recommended Ordering")
    lines.append("")
    lines.append(
        "- **Track 1 (Client)**: (1) `D2Client/Unit/` (`HandleMessage` state machines) "
        "-> (2) `D2Client/UI/` + `D2Win/` (stat panels / automap) "
        "-> (3) `D2Client/Skills/` (client FX / projectiles) "
        "-> (4) `D2Client/Game/` (draw/render/env/select/view) + `D2Sound/` + `D2CMP/`."
    )
    lines.append(
        "- **Track 2 (Server — remaining 618 unreached functions)**: "
        "(1) `Party/Player/Client` (78) "
        "-> (2) `Skills` (55) + `Missiles` (35) "
        "-> (3) `Items/Cube/Trade` (52) + `D2Common` (109) "
        "-> (4) `DRLG/Room/SUnit` (94) + `Quests` (194) + `C2S` (1)."
    )

    recorded_p2: list[str] = []
    for label, cand_list in (
        ("server", server_p2_candidates),
        ("client", client_p2_candidates),
    ):
        for c in cand_list:
            txt = _fmt_phase2_candidate(c)
            if txt:
                recorded_p2.append(f"[{label}] {txt}")
    for f in (*server_findings, *client_findings):
        if f["phase2Notes"]:
            recorded_p2.append(
                f"[{f['track']} `{f['dedupTarget']}`] {f['phase2Notes']}"
            )
    if recorded_p2:
        lines.append("")
        lines.append("### Recorded Phase 2 Candidates from Audit Findings")
        for entry in recorded_p2:
            lines.append(f"- {entry}")

    lines.append("")
    summary_json = json.dumps(
        roi_summary, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    lines.append(f"<!-- roi-summary: {summary_json} -->")
    return "\n".join(lines) + "\n"


def build_phase2_report_md(
    *,
    stage_tag: str | None,
    elapsed: str,
    has_server: bool,
    has_client: bool,
    expected_server: set[str],
    expected_client: set[str],
    server_findings: list[dict[str, Any]],
    client_findings: list[dict[str, Any]],
    server_p2_candidates: list[Any],
    client_p2_candidates: list[Any],
    gitea_drafts: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    """Build Phase 2 stage reconciliation report & machine-readable summary dict."""
    all_findings = [*server_findings, *client_findings]
    by_verdict = dict(sorted(Counter(f["verdict"] for f in all_findings).items()))
    by_severity = dict(sorted(Counter(f["severity"] for f in all_findings).items()))
    by_disposition = dict(sorted(Counter(f["disposition"] for f in all_findings).items()))

    confirmed = [f for f in all_findings if f["verdict"] in CONFIRMED_VERDICTS]
    fixed_p2 = sorted(
        [f for f in all_findings if f["disposition"] in FIXED_DISPOSITIONS],
        key=lambda f: (
            f["track"],
            SEVERITY_RANK.get(f["severity"], 99),
            f["dedupTarget"] or "",
            f["id"],
        ),
    )
    fixed_p2_p0 = sum(
        1
        for f in confirmed
        if f["severity"] == "P0" and f["disposition"] in FIXED_DISPOSITIONS
    )
    open_new_p0 = sum(
        1
        for f in confirmed
        if f["severity"] == "P0" and f["disposition"] not in FIXED_DISPOSITIONS
    )

    tracks_meta: dict[str, dict[str, int]] = {}
    total_expected = 0
    total_audited_unique = 0
    for track, present, exp_set, flist in (
        ("server", has_server, expected_server, server_findings),
        ("client", has_client, expected_client, client_findings),
    ):
        if not present:
            continue
        uniq_t = {f["dedupTarget"] for f in flist if f["dedupTarget"]}
        t_conf = [f for f in flist if f["verdict"] in CONFIRMED_VERDICTS]
        t_open_p0 = sum(
            1 for f in t_conf if f["severity"] == "P0" and f["disposition"] not in FIXED_DISPOSITIONS
        )
        t_fixed_p0 = sum(
            1 for f in t_conf if f["severity"] == "P0" and f["disposition"] in FIXED_DISPOSITIONS
        )
        tracks_meta[track] = {
            "expected": len(exp_set),
            "audited_unique": len(uniq_t),
            "findings": len(flist),
            "confirmed_p0": sum(1 for f in t_conf if f["severity"] == "P0"),
            "confirmed_p1": sum(1 for f in t_conf if f["severity"] == "P1"),
            "confirmed_p2": sum(1 for f in t_conf if f["severity"] == "P2"),
            "fixed_in_phase2_p0": t_fixed_p0,
            "open_new_p0": t_open_p0,
        }
        total_expected += len(exp_set)
        total_audited_unique += len(uniq_t)

    summary_obj: dict[str, Any] = {
        "audited_unique": total_audited_unique,
        "by_disposition": by_disposition,
        "by_severity": by_severity,
        "by_verdict": by_verdict,
        "drafts_count": len(gitea_drafts["drafts"]),
        "fixed_in_phase2": len(fixed_p2),
        "fixed_in_phase2_p0": fixed_p2_p0,
        "mode": "phase2",
        "open_new_p0": open_new_p0,
        "stage_tag": stage_tag or None,
        "total_expected": total_expected,
        "tracks": tracks_meta,
    }

    title_tag = f" — `{stage_tag}`" if stage_tag else ""
    p0_gate = "PASS (`open_new_p0 == 0`)" if open_new_p0 == 0 else f"ACTION REQUIRED (`open_new_p0 == {open_new_p0}`)"
    lines = [
        f"# Phase 2 Static Semantic Audit Reconciliation Report{title_tag}",
        "",
        f"- **Stage Tag**: `{stage_tag or 'all'}`",
        f"- **Coverage**: **{total_audited_unique} / {total_expected}** unique targets ({(total_audited_unique / total_expected * 100.0):.2f}%)" if total_expected else f"- **Coverage**: **{total_audited_unique} / 0** unique targets",
        f"- **New-P0 Gate**: {p0_gate} (fixed P0: {fixed_p2_p0})",
        f"- **Elapsed Time**: {elapsed}",
        "",
        "## Track Reconciliation",
        "",
        "| Track | Expected | Audited Unique | Findings | Confirmed P0 | Confirmed P1 | Confirmed P2 | Fixed P0 | Open New P0 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for track, tm in sorted(tracks_meta.items()):
        lines.append(
            f"| `{track}` | {tm['expected']} | {tm['audited_unique']} | {tm['findings']} | "
            f"{tm['confirmed_p0']} | {tm['confirmed_p1']} | {tm['confirmed_p2']} | "
            f"{tm['fixed_in_phase2_p0']} | {tm['open_new_p0']} |"
        )
    lines.append("")
    lines.append("## Breakdown")
    lines.append("")
    lines.append(
        "- **By verdict**: "
        + (", ".join(f"`{k}`={v}" for k, v in by_verdict.items()) or "(none)")
    )
    lines.append(
        "- **By severity**: "
        + (
            ", ".join(
                f"`{k}`={by_severity[k]}"
                for k in ("P0", "P1", "P2", "info")
                if by_severity.get(k, 0) > 0
            )
            or "(none)"
        )
    )
    lines.append(
        "- **By disposition**: "
        + (", ".join(f"`{k}`={v}" for k, v in by_disposition.items()) or "(none)")
    )
    lines.append("")

    lines.append(f"## Fixed in Phase 2 ({len(fixed_p2)})")
    lines.append("")
    if fixed_p2:
        lines.append(
            "| ID | Track | Target | Severity | Issue | Commit | Verification | Summary |"
        )
        lines.append("|---|---|---|---|---|---|---|---|")
        for f in fixed_p2:
            issue_s = f"#{f['giteaIssue']}" if f["giteaIssue"] is not None else "—"
            commit_s = f["fixedCommit"] or "—"
            lines.append(
                f"| `{md_cell(f['id'])}` | {f['track']} | "
                f"`{md_cell(f['dedupTarget'] or '')}` | {f['severity']} | "
                f"{issue_s} | `{md_cell(commit_s)}` | "
                f"`{md_cell(f['runtimeVerification'])}` | {md_cell(f['summary'])} |"
            )
    else:
        lines.append("- *(none)*")
    lines.append("")

    draft_list = gitea_drafts["drafts"]
    lines.append(f"## Offline Gitea Issue Drafts ({len(draft_list)})")
    lines.append("")
    if draft_list:
        for d in draft_list:
            ex = f" (existing #{d['existingIssue']})" if d["existingIssue"] else ""
            lines.append(
                f"- `{d['dedupKey']}` [{d['severity']}, {d['kind']}]: "
                f"{len(d['targets'])} target(s), {len(d['findingIds'])} finding(s){ex}"
            )
    else:
        lines.append("- *(no open drafts)*")
    lines.append("")

    recorded_notes: list[str] = []
    for label, cand_list in (
        ("server", server_p2_candidates),
        ("client", client_p2_candidates),
    ):
        for c in cand_list:
            txt = _fmt_phase2_candidate(c)
            if txt:
                recorded_notes.append(f"[{label}] {txt}")
    for f in all_findings:
        if f["phase2Notes"]:
            recorded_notes.append(
                f"[{f['track']} `{f['dedupTarget']}`] {f['phase2Notes']}"
            )
    if recorded_notes:
        lines.append("## Follow-Up Notes")
        lines.append("")
        for note in recorded_notes:
            lines.append(f"- {note}")
        lines.append("")

    summary_json = json.dumps(
        summary_obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    lines.append(f"<!-- phase2-summary: {summary_json} -->")
    return ("\n".join(lines) + "\n", summary_obj)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_repo_root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(
        description=(
            "Validate offline static audit findings, enforce v1.13c arbitration, "
            "privacy & clean-room gates, compute Go/No-Go ROI metrics, and emit "
            "offline Gitea issue drafts."
        )
    )
    parser.add_argument(
        "--server-findings",
        default=None,
        help="Path to pilot-server-findings.json",
    )
    parser.add_argument(
        "--client-findings",
        default=None,
        help="Path to pilot-client-findings.json",
    )
    parser.add_argument(
        "--match",
        default=None,
        help="Path to match-113c-114d.json (optional)",
    )
    parser.add_argument(
        "--scmd",
        default=None,
        help="Path to scmd-0x00-0xb4.json (optional)",
    )
    parser.add_argument(
        "--repo-root",
        default=str(default_repo_root),
        help="Repository root (default: auto-detected 3 levels up from script)",
    )
    parser.add_argument(
        "--out-report",
        default=None,
        help="Output path for pilot-roi-report.md (ignored with --check-only)",
    )
    parser.add_argument(
        "--out-issues",
        default=None,
        help="Output path for gitea-issue-drafts.json (ignored with --check-only)",
    )
    parser.add_argument(
        "--pii-denylist-file",
        default=None,
        help="Optional external private denylist file (1 term per line, # comments); also checks $REF_AUDIT_PII_DENYLIST",
    )
    parser.add_argument(
        "--elapsed",
        default="n/a",
        help="Optional human-readable elapsed time string embedded in ROI report",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Validate findings and in-memory assembled outputs without writing files",
    )
    parser.add_argument(
        "--mode",
        choices=("pilot", "phase2"),
        default="pilot",
        help="Validation mode: 'pilot' (default, strict 4-DLL/S2C contract) or 'phase2' (enables 5 Phase 2 extensions)",
    )
    parser.add_argument(
        "--expected-server-targets",
        default=None,
        help="In --mode phase2: JSON list or manifest dict defining exact expected server targets",
    )
    parser.add_argument(
        "--expected-client-targets",
        default=None,
        help="In --mode phase2: JSON list or manifest dict defining exact expected client targets",
    )
    parser.add_argument(
        "--stage",
        type=int,
        default=None,
        help="Optional stage number filter when --expected-*-targets points to a multi-stage manifest",
    )
    parser.add_argument(
        "--stage-tag",
        default=None,
        help="In --mode phase2: dedupKey & report tag (e.g. 'srv-s1', 'cli-s2')",
    )
    parser.add_argument(
        "--emit-comment-2126",
        action="store_true",
        help="In --mode phase2: explicitly re-enable Pilot #2126 comment draft (suppressed by default in phase2)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    mode: str = args.mode
    errors: list[str] = []

    if not args.server_findings and not args.client_findings:
        print(
            "ERROR: at least one of --server-findings or --client-findings is required",
            file=sys.stderr,
        )
        return 1

    if mode == "pilot" and (
        args.expected_server_targets or args.expected_client_targets
    ):
        errors.append(
            "--expected-server-targets / --expected-client-targets require --mode phase2"
        )

    repo_root = Path(args.repo_root)
    denylist = load_pii_denylist(args.pii_denylist_file, errors)

    server_raw = (
        load_json_file(Path(args.server_findings), "--server-findings", errors)
        if args.server_findings
        else None
    )
    client_raw = (
        load_json_file(Path(args.client_findings), "--client-findings", errors)
        if args.client_findings
        else None
    )
    match_data = (
        load_json_file(Path(args.match), "--match", errors)
        if args.match
        else None
    )
    scmd_data = (
        load_json_file(Path(args.scmd), "--scmd", errors)
        if args.scmd
        else None
    )

    has_server = args.server_findings is not None
    has_client = args.client_findings is not None

    seen_ids: dict[str, str] = {}
    server_findings: list[dict[str, Any]] = []
    client_findings: list[dict[str, Any]] = []
    server_p2: list[Any] = []
    client_p2: list[Any] = []

    if server_raw is not None:
        raw_list, server_p2 = unpack_findings_payload(
            server_raw, "server", "--server-findings", errors
        )
        for i, item in enumerate(raw_list):
            vf = validate_finding(item, i, "server", seen_ids, errors, mode=mode)
            if vf is not None:
                server_findings.append(vf)
        for loc, text in iter_strings(server_raw, "server_json"):
            scan_pii_text(text, loc, denylist, errors)
        for loc, text in iter_strings(server_p2, "server.phase2Candidates"):
            scan_patterns_text(
                text, loc, CLEAN_ROOM_PATTERNS, "Clean-room", errors
            )

    if client_raw is not None:
        raw_list, client_p2 = unpack_findings_payload(
            client_raw, "client", "--client-findings", errors
        )
        for i, item in enumerate(raw_list):
            vf = validate_finding(item, i, "client", seen_ids, errors, mode=mode)
            if vf is not None:
                client_findings.append(vf)
        for loc, text in iter_strings(client_raw, "client_json"):
            scan_pii_text(text, loc, denylist, errors)
        for loc, text in iter_strings(client_p2, "client.phase2Candidates"):
            scan_patterns_text(
                text, loc, CLEAN_ROOM_PATTERNS, "Clean-room", errors
            )

    # Optional Phase 2 frozen expected-target overrides
    expected_server_override: set[str] | None = None
    expected_client_override: set[str] | None = None
    if mode == "phase2":
        if args.expected_server_targets:
            expected_server_override = load_expected_targets(
                Path(args.expected_server_targets),
                "server",
                mode,
                "--expected-server-targets",
                errors,
                stage_filter=args.stage,
            )
        elif has_server:
            errors.append(
                "--mode phase2 with --server-findings requires --expected-server-targets <json>"
            )
        if args.expected_client_targets:
            expected_client_override = load_expected_targets(
                Path(args.expected_client_targets),
                "client",
                mode,
                "--expected-client-targets",
                errors,
                stage_filter=args.stage,
            )
        elif has_client and scmd_data is None:
            errors.append(
                "--mode phase2 with --client-findings requires --expected-client-targets <json> (or --scmd)"
            )

    # Server metadata & coverage
    (
        core_targets,
        callee_entries,
        entry_by_target,
        dual_slot_targets,
        pilot_entries,
        has_match,
    ) = build_server_metadata(
        match_data,
        repo_root,
        has_server,
        errors,
        mode=mode,
        expected_server_override=expected_server_override,
    )

    bare_to_canons: dict[str, set[str]] = defaultdict(set)
    callee_canon_set: set[str] = set()
    allowed_callee_targets: set[str] = set()
    for canon, bare, _e in callee_entries:
        callee_canon_set.add(canon)
        allowed_callee_targets.add(canon)
        allowed_callee_targets.add(bare)
        if bare not in core_targets:
            bare_to_canons[bare].add(canon)

    # Canonicalize bare callee references when uniquely mapping to a match callee.
    server_by_target: dict[str, list[dict[str, Any]]] = defaultdict(list)
    seen_server_raw_targets: set[str] = set()
    for f in server_findings:
        nt = f["normTarget"]
        if not nt:
            continue
        seen_server_raw_targets.add(nt)
        if nt in bare_to_canons and len(bare_to_canons[nt]) == 1:
            f["dedupTarget"] = next(iter(bare_to_canons[nt]))
        server_by_target[f["dedupTarget"]].append(f)

    if has_server and server_raw is not None:
        if core_targets:
            missing_core = sorted(core_targets - seen_server_raw_targets)
            if missing_core:
                errors.append(
                    format_missing("Missing required server core targets", missing_core)
                )
        missing_callees: list[str] = []
        for canon, bare, _e in callee_entries:
            if (
                canon not in seen_server_raw_targets
                and bare not in seen_server_raw_targets
            ):
                missing_callees.append(canon)
        if missing_callees:
            errors.append(
                format_missing(
                    "Missing required canary Depth-1 callee targets",
                    sorted(set(missing_callees)),
                )
            )
        unknown_server: list[str] = []
        for f in server_findings:
            nt = f["normTarget"]
            if not nt:
                continue
            if (
                nt not in core_targets
                and nt not in allowed_callee_targets
                and not f["isFlaggedCallee"]
            ):
                unknown_server.append(f"{nt} ({f['id']})")
        if unknown_server and (core_targets or allowed_callee_targets):
            errors.append(
                format_missing("Unknown unflagged server targets", sorted(unknown_server))
            )
        for dt in sorted(dual_slot_targets):
            tfs = server_by_target.get(dt, [])
            if tfs and not any(
                "dual_slot_checked" in f["secondaryTags"] for f in tfs
            ):
                errors.append(
                    f"Dual-slot target {dt} requires 'dual_slot_checked' in secondaryTags"
                )

    # Client metadata & coverage
    scmd_entries: list[dict[str, Any]] | None = None
    expected_client: set[str] = set()
    if expected_client_override is not None:
        expected_client = set(expected_client_override)
    elif scmd_data is not None:
        if not isinstance(scmd_data, dict) or not isinstance(
            scmd_data.get("entries"), list
        ):
            errors.append("--scmd: must be an object containing list 'entries'")
        else:
            scmd_entries = []
            for i, e in enumerate(scmd_data["entries"]):
                if not isinstance(e, dict) or "opcode" not in e:
                    errors.append(f"--scmd.entries[{i}]: missing 'opcode'")
                    continue
                try:
                    op = parse_int_val(e["opcode"])
                except ValueError as exc:
                    errors.append(
                        f"--scmd.entries[{i}]: invalid opcode: {exc}"
                    )
                    continue
                if not (0 <= op <= 0xFF):
                    errors.append(
                        f"--scmd.entries[{i}]: opcode out of range: {op}"
                    )
                    continue
                scmd_entries.append(e)
                expected_client.add(f"S2C:0x{op:02X}")
            if not expected_client:
                errors.append("--scmd: contains 0 entries")
    elif has_client and mode == "pilot":
        expected_client = {f"S2C:0x{op:02X}" for op in range(0xB5)}

    if has_client and client_raw is not None and expected_client:
        seen_client_targets = {
            f["normTarget"] for f in client_findings if f["normTarget"]
        }
        client_lbl = "client" if mode == "phase2" else "client S2C"
        missing_client = sorted(expected_client - seen_client_targets)
        if missing_client:
            errors.append(
                format_missing(f"Missing required {client_lbl} targets", missing_client)
            )
        unknown_client = sorted(seen_client_targets - expected_client)
        if unknown_client:
            errors.append(
                format_missing(f"Unknown {client_lbl} targets", unknown_client)
            )

    # Derive active SP targets, ROI/Phase2 metrics, Gitea drafts & Markdown report
    # ALWAYS assembled in memory — even under --check-only — so all output gates run.
    active_sp_targets, excluded_vas = derive_active_sp_targets(
        core_targets, entry_by_target, server_by_target
    )
    all_findings = [*server_findings, *client_findings]
    gitea_drafts = build_gitea_drafts(
        has_server=has_server,
        all_findings=all_findings,
        entry_by_target=entry_by_target,
        active_sp_targets=active_sp_targets,
        excluded_vas=excluded_vas,
        server_by_target=server_by_target,
        errors=errors,
        mode=mode,
        stage_tag=args.stage_tag,
        emit_comment_2126=bool(args.emit_comment_2126),
    )
    elapsed_str = args.elapsed if isinstance(args.elapsed, str) and args.elapsed.strip() else "n/a"
    phase2_summary: dict[str, Any] | None = None
    roi_summary: dict[str, Any] | None = None
    if mode == "phase2":
        report_md, phase2_summary = build_phase2_report_md(
            stage_tag=args.stage_tag,
            elapsed=elapsed_str,
            has_server=has_server,
            has_client=has_client,
            expected_server=core_targets,
            expected_client=expected_client,
            server_findings=server_findings,
            client_findings=client_findings,
            server_p2_candidates=server_p2,
            client_p2_candidates=client_p2,
            gitea_drafts=gitea_drafts,
        )
        report_label = "assembled:phase2-report.md"
    else:
        roi_summary, roi_extra = compute_roi(
            has_server=has_server,
            has_match=has_match,
            pilot_entries=pilot_entries,
            scmd_entries=scmd_entries,
            all_findings=all_findings,
            active_sp_targets=active_sp_targets,
            server_by_target=server_by_target,
        )
        report_md = build_roi_report_md(
            roi_summary=roi_summary,
            roi_extra=roi_extra,
            elapsed=elapsed_str,
            server_findings=server_findings,
            client_findings=client_findings,
            core_targets=core_targets,
            callee_target_set=callee_canon_set,
            active_sp_targets=active_sp_targets,
            excluded_vas=excluded_vas,
            has_match=has_match,
            server_p2_candidates=server_p2,
            client_p2_candidates=client_p2,
            gitea_drafts=gitea_drafts,
        )
        report_label = "assembled:pilot-roi-report.md"
    drafts_json_str = (
        json.dumps(gitea_drafts, indent=2, sort_keys=True, ensure_ascii=False)
        + "\n"
    )

    # Scan assembled report & Gitea drafts (including under --check-only).
    scan_pii_text(report_md, report_label, denylist, errors)
    scan_patterns_text(
        report_md,
        report_label,
        CLEAN_ROOM_PATTERNS,
        "Clean-room",
        errors,
    )

    for di, d in enumerate(gitea_drafts["drafts"]):
        dk = d["dedupKey"]
        for field in ("title", "body"):
            loc = f"assembled:gitea.drafts[{di}]({dk}).{field}"
            text = d[field]
            scan_pii_text(text, loc, denylist, errors)
            scan_patterns_text(text, loc, CLEAN_ROOM_PATTERNS, "Clean-room", errors)
            scan_patterns_text(
                text, loc, GITEA_113C_ONLY_PATTERNS, "Gitea-1.13c-only", errors
            )
    c2126 = gitea_drafts.get("comment2126")
    if isinstance(c2126, dict):
        loc = "assembled:gitea.comment2126.body"
        body = c2126["body"]
        scan_pii_text(body, loc, denylist, errors)
        scan_patterns_text(body, loc, CLEAN_ROOM_PATTERNS, "Clean-room", errors)
        scan_patterns_text(
            body, loc, GITEA_113C_ONLY_PATTERNS, "Gitea-1.13c-only", errors
        )
    # Catch any privacy token anywhere else in serialized drafts JSON.
    for loc, text in iter_strings(gitea_drafts, "assembled:gitea_json"):
        if loc.endswith(".title") or loc.endswith(".body"):
            continue
        scan_pii_text(text, loc, denylist, errors)

    if errors:
        print(
            f"Validation FAILED with {len(errors)} error(s):", file=sys.stderr
        )
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    if not args.check_only:
        if args.out_report:
            out_r = Path(args.out_report)
            out_r.parent.mkdir(parents=True, exist_ok=True)
            out_r.write_text(report_md, encoding="utf-8")
        if args.out_issues:
            out_i = Path(args.out_issues)
            out_i.parent.mkdir(parents=True, exist_ok=True)
            out_i.write_text(drafts_json_str, encoding="utf-8")

    if mode == "phase2" and phase2_summary is not None:
        print(
            f"OK: validated {len(server_findings)} server + {len(client_findings)} client findings; "
            f"mode=phase2; coverage={phase2_summary['audited_unique']}/{phase2_summary['total_expected']}; "
            f"open_new_p0={phase2_summary['open_new_p0']}; "
            f"drafts={len(gitea_drafts['drafts'])}"
        )
    else:
        assert roi_summary is not None
        print(
            f"OK: validated {len(server_findings)} server + {len(client_findings)} client findings; "
            f"overallVerdict={roi_summary['overallVerdict']}; "
            f"drafts={len(gitea_drafts['drafts'])}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
