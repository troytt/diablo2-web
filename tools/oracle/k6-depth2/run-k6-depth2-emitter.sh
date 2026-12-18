#!/usr/bin/env bash
# Build and run tools/oracle/k6-depth2/k6-depth2-d2game-emitter.c under headless Wine
# to produce or verify the [K6] Depth Batch 2 real-DLL D2Game.dll deepening fixture:
#   - tests/fixtures/oracle/k6-depth2/k6-depth2-d2game-vectors.ndjson.gz
#
# Compiles under THREE optimization profiles (-O2, -O2 -fno-omit-frame-pointer, -O1)
# with -m32 -Wall -Wextra -Werror -static-libgcc, verifies register-only inline-asm
# constraints (0 "m"/"g"/"o"), runs all 3 against real Diablo II v1.13c DLLs under
# headless Wine, asserts 3-way SHA-256 identity + 19 exact unique VAs + 0 Fog asserts
# + >= 2 distinct mem_delta outputs per VA (matching acc.py byte-for-byte) + 0
# duplicate inputs vs baseline k6* suites, and writes or checks the gzipped fixture.
#
# Usage:
#   bash tools/oracle/k6-depth2/run-k6-depth2-emitter.sh           # generate fixture
#   bash tools/oracle/k6-depth2/run-k6-depth2-emitter.sh --check   # verify reproducibility
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_DIR="$REPO_ROOT/tests/fixtures/oracle/k6-depth2"
OUT_FILE="$OUT_DIR/k6-depth2-d2game-vectors.ndjson.gz"
DATATBLS_GZ="$REPO_ROOT/tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz"

ROOT="${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}"
CC="${CC:-$ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32}"
WINE_DIR="$ROOT/wine/root/usr/lib/x86_64-linux-gnu/wine"

RUN_BASE="${D2_ORACLE_RUN_BASE:-$HOME/.cache/d2oracle-runs}"
mkdir -p "$OUT_DIR" "$RUN_BASE"

PFX="$(mktemp -d "$RUN_BASE/k6-depth2-wine.XXXXXX")"
cleanup() {
  WINESERVER="$WINE_DIR/wineserver" WINEPREFIX="$PFX" "$WINE_DIR/wineserver" -k >/dev/null 2>&1 || true
  rm -rf "$PFX"
}
trap cleanup EXIT

# 1. Verify register-only inline-asm constraints (zero "m", "g", "o")
python3 -B - "$SCRIPT_DIR/k6-depth2-d2game-emitter.c" << 'PYEOF'
import re, sys
code = open(sys.argv[1], encoding="utf-8").read()
code = re.sub(r'/\*.*?\*/|//[^\n]*', ' ', code, flags=re.S)
blocks = re.findall(r'__asm__\s*(?:volatile)?\s*\((.*?)\);', code, re.S)
bad = []
for idx, blk in enumerate(blocks):
    parts = []
    cur = []
    in_str = False
    esc = False
    for ch in blk:
        if esc:
            cur.append(ch); esc = False; continue
        if ch == '\\' and in_str:
            cur.append(ch); esc = True; continue
        if ch == '"':
            in_str = not in_str; cur.append(ch); continue
        if ch == ':' and not in_str:
            parts.append(''.join(cur)); cur = []; continue
        cur.append(ch)
    parts.append(''.join(cur))
    for sec in parts[1:3]:
        for m in re.finditer(r'"([^"]*)"', sec):
            cstr = m.group(1)
            if any(ch in cstr for ch in ('m', 'g', 'o')):
                bad.append((idx, cstr))
if bad:
    raise SystemExit(f"[k6-depth2] Forbidden inline-asm constraints found: {bad}")
print(f"[k6-depth2] OK: {len(blocks)} inline-asm block(s) verified (register-only constraints)")
PYEOF

cp -a "$ROOT/wine/prefix/." "$PFX/"
mkdir -p "$PFX/drive_c/D2"

D2_DATA_DIR="${D2_DATA_DIR:-$HOME/d2-data}"
for dll in Storm.dll Fog.dll D2Lang.dll D2CMP.dll D2Common.dll D2Net.dll D2Game.dll; do
  if [ ! -f "$PFX/drive_c/D2/$dll" ] && [ -f "$D2_DATA_DIR/$dll" ]; then
    cp "$D2_DATA_DIR/$dll" "$PFX/drive_c/D2/$dll"
  fi
done

gzip -dc "$DATATBLS_GZ" > "$PFX/drive_c/D2/d2game-datatbls-113c.img"

CFLAGS_COMMON=(-m32 -Wall -Wextra -Werror -static-libgcc)

echo "[k6-depth2] Compiling k6-depth2-d2game-emitter.c (-O2, -O2 -fno-omit-frame-pointer, -O1)..."
"$CC" "${CFLAGS_COMMON[@]}" -O2 \
  "$SCRIPT_DIR/k6-depth2-d2game-emitter.c" \
  -o "$PFX/drive_c/D2/k6-depth2-emitter-o2.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O2 -fno-omit-frame-pointer \
  "$SCRIPT_DIR/k6-depth2-d2game-emitter.c" \
  -o "$PFX/drive_c/D2/k6-depth2-emitter-fp.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O1 \
  "$SCRIPT_DIR/k6-depth2-d2game-emitter.c" \
  -o "$PFX/drive_c/D2/k6-depth2-emitter-o1.exe"

export WINEPREFIX="$PFX"
export WINESERVER="$WINE_DIR/wineserver"
export WINELOADER="$WINE_DIR/wine"
export WINEDEBUG="-all"
export WINEDLLOVERRIDES="mscoree,mshtml=;winex11.drv=;winedbg.exe=d"
unset DISPLAY || true

run_wine_profile() {
  local exe="$1"
  local out_ndjson="$2"
  local log_file="$PFX/drive_c/D2/${exe}.log"
  local rc=0
  (
    cd "$PFX/drive_c/D2"
    timeout 120s "$WINE_DIR/wine" "$exe" \
      "C:\\D2\\d2game-datatbls-113c.img" \
      "C:\\D2\\$out_ndjson" </dev/null >"$log_file" 2>&1 || rc=$?
    "$WINE_DIR/wineserver" -k >/dev/null 2>&1 || true
    exit "$rc"
  ) || rc=$?
  cat "$log_file" >&2
  return "$rc"
}

echo "[k6-depth2] Running k6-depth2-emitter-o2.exe under headless Wine..."
run_wine_profile k6-depth2-emitter-o2.exe vectors-o2.ndjson

echo "[k6-depth2] Running k6-depth2-emitter-fp.exe under headless Wine..."
run_wine_profile k6-depth2-emitter-fp.exe vectors-fp.ndjson

echo "[k6-depth2] Running k6-depth2-emitter-o1.exe under headless Wine..."
run_wine_profile k6-depth2-emitter-o1.exe vectors-o1.ndjson

SHA_O2="$(sha256sum "$PFX/drive_c/D2/vectors-o2.ndjson" | awk '{print $1}')"
SHA_FP="$(sha256sum "$PFX/drive_c/D2/vectors-fp.ndjson" | awk '{print $1}')"
SHA_O1="$(sha256sum "$PFX/drive_c/D2/vectors-o1.ndjson" | awk '{print $1}')"

echo "  k6-depth2 -O2: $SHA_O2"
echo "  k6-depth2 -fp: $SHA_FP"
echo "  k6-depth2 -O1: $SHA_O1"

if [ "$SHA_O2" != "$SHA_FP" ] || [ "$SHA_O2" != "$SHA_O1" ]; then
  echo "[k6-depth2] ERROR: Compiler-profile SHA-256 mismatch!" >&2
  exit 1
fi

# 2. Validate exact 19 VAs, 0 asserts, acc.py-exact mem_delta non-degeneracy, and 0 duplicate inputs vs baseline
python3 -B - "$PFX/drive_c/D2/vectors-o2.ndjson" "$REPO_ROOT/tests/fixtures/oracle" << 'PYEOF'
import gzip, hashlib, json, sys
from collections import defaultdict
from pathlib import Path

def mem_bytes(regions):
    out = {}
    if not regions:
        return out
    if isinstance(regions, str):
        for idx, b in enumerate(bytes.fromhex(regions)):
            out[idx] = b
    elif isinstance(regions, dict):
        for k, hx_s in regions.items():
            if not hx_s:
                continue
            base_a = int(str(k), 0)
            for idx, b in enumerate(bytes.fromhex(str(hx_s))):
                out[base_a + idx] = b
    elif isinstance(regions, list):
        for item in regions:
            if not isinstance(item, dict):
                continue
            hx_s = item.get("hex") or ""
            if not hx_s:
                continue
            base_a = int(str(item.get("addr", "0")), 0)
            for idx, b in enumerate(bytes.fromhex(hx_s)):
                out[base_a + idx] = b
    return out

def mem_delta(pre, post):
    if not post:
        return []
    pm, qm = mem_bytes(pre), mem_bytes(post)
    if not qm:
        return []
    return [[a, qm.get(a, 0)] for a in sorted(set(pm) | set(qm)) if pm.get(a, 0) != qm.get(a, 0)]

def input_hash(row):
    i_obj = [row.get("tsArgs"), row.get("extraCaps"), row.get("preMem")]
    return hashlib.sha1(json.dumps(i_obj, sort_keys=True).encode()).hexdigest()

def output_delta_hash(row):
    a = bool(row.get("asserted"))
    u_obj = [row.get("ret"), mem_delta(row.get("preMem"), row.get("postMem")), row.get("heapHex") or "", a, row.get("assertLine") or 0]
    return hashlib.sha1(json.dumps(u_obj, sort_keys=True).encode()).hexdigest()

fixture_root = Path(sys.argv[2])
base_in = defaultdict(set)
for gz in sorted(fixture_root.glob("k6*/*vectors*.ndjson.gz")):
    if gz.parent.name == "k6-depth2":
        continue
    with gzip.open(gz, "rt", encoding="utf-8") as fh:
        for ln in fh:
            ln = ln.strip()
            if not ln:
                continue
            r = json.loads(ln)
            raw_va = r.get("va")
            if not raw_va or "caseIdx" not in r:
                continue
            va = f"0x{int(raw_va, 16):08X}"
            base_in[va].add(input_hash(r))

lines = [l for l in open(sys.argv[1], encoding="utf-8").read().splitlines() if l.strip()]
by_va = defaultdict(list)
asserts = []
dups = []
for line in lines:
    row = json.loads(line)
    va = f"0x{int(row['va'], 16):08X}"
    if row.get("asserted"):
        asserts.append((va, row.get("caseIdx"), row.get("assertLine")))
    ih = input_hash(row)
    if ih in base_in[va]:
        dups.append((va, row.get("caseIdx"), "baseline_dup"))
    by_va[va].append((ih, output_delta_hash(row), row.get("label")))

under4 = []
degen_delta = []
intra_dups = []
for va, items in sorted(by_va.items()):
    if len(items) < 4:
        under4.append((va, len(items)))
    ihs = [x[0] for x in items]
    if len(set(ihs)) != len(ihs):
        intra_dups.append((va, len(ihs), len(set(ihs))))
    d_cnt = len({x[1] for x in items})
    if d_cnt < 2:
        degen_delta.append((va, len(items), d_cnt))

print(
    f"[k6-depth2] Gate: unique_VAs={len(by_va)}/19, total_vectors={len(lines)}, "
    f"asserts={len(asserts)}, under4={len(under4)}, intra_dups={len(intra_dups)}, "
    f"base_dups={len(dups)}, degen_delta={len(degen_delta)}"
)
if len(by_va) != 19 or asserts or under4 or intra_dups or dups or degen_delta:
    if asserts:     print("  ASSERTS:", asserts, file=sys.stderr)
    if under4:      print("  UNDER4:", under4, file=sys.stderr)
    if intra_dups:  print("  INTRA_DUPS:", intra_dups, file=sys.stderr)
    if dups:        print("  BASE_DUPS:", dups, file=sys.stderr)
    if degen_delta: print("  DEGEN_DELTA:", degen_delta, file=sys.stderr)
    raise SystemExit(1)
PYEOF

if [ "${1:-}" = "--check" ]; then
  if [ ! -f "$OUT_FILE" ]; then
    echo "[k6-depth2] ERROR: $OUT_FILE missing; run without --check first." >&2
    exit 1
  fi
  EXP_SHA="$(gzip -dc "$OUT_FILE" | sha256sum | awk '{print $1}')"
  echo "  expected:  $EXP_SHA"
  if [ "$SHA_O2" != "$EXP_SHA" ]; then
    echo "[k6-depth2] ERROR: Reproducibility drift vs committed k6-depth2-d2game-vectors.ndjson.gz!" >&2
    exit 1
  fi
  echo "[k6-depth2] --check PASSED (100% 3-way SHA-256 identical)."
else
  gzip -n -9 -c "$PFX/drive_c/D2/vectors-o2.ndjson" > "$OUT_FILE"
  ls -lh "$OUT_FILE"
fi
