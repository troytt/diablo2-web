#!/usr/bin/env bash
# Build and run tools/oracle/vectors/monspawn-emitter.c under Wine to produce or
# verify the [K2] MONSPAWN D2TV binary fixture:
#   - tests/fixtures/oracle/k2/monspawn-113c.d2tv.gz
#
# Usage:
#   bash tools/oracle/vectors/run-monspawn-emitter.sh           # generate fixture
#   bash tools/oracle/vectors/run-monspawn-emitter.sh --check   # verify reproducibility & compiler-flag parity
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_DIR="$REPO_ROOT/tests/fixtures/oracle/k2"
OUT_FILE="$OUT_DIR/monspawn-113c.d2tv.gz"
DATATBLS_GZ="$REPO_ROOT/tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz"

ORACLE_ROOT="${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}"
if [ -x "$ORACLE_ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32" ]; then
  CC="$ORACLE_ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32"
else
  CC="$ORACLE_ROOT/bin/i686-w64-mingw32-gcc-win32"
fi
WINE_DIR="$ORACLE_ROOT/wine/root/usr/lib/x86_64-linux-gnu/wine"

CACHE_DIR="${D2_VECTOR_CACHE_DIR:-$HOME/.cache/k2-eg-vectors}"
PFX="$CACHE_DIR/pfx-monspawn"
mkdir -p "$CACHE_DIR" "$OUT_DIR"

if [ ! -d "$PFX/drive_c/D2" ]; then
  rm -rf "$PFX"
  mkdir -p "$PFX"
  cp -a "$ORACLE_ROOT/wine/prefix/." "$PFX/"
  mkdir -p "$PFX/drive_c/D2"
fi

D2_DATA_DIR="${D2_DATA_DIR:-$HOME/d2-data}"
for dll in Storm.dll Fog.dll D2Lang.dll D2CMP.dll D2Common.dll D2Net.dll D2Win.dll D2Game.dll; do
  if [ ! -f "$PFX/drive_c/D2/$dll" ] && [ -f "$D2_DATA_DIR/$dll" ]; then
    cp "$D2_DATA_DIR/$dll" "$PFX/drive_c/D2/$dll"
  fi
done

gzip -dc "$DATATBLS_GZ" > "$PFX/drive_c/D2/d2game-datatbls-113c.img"

# Verify register-only inline-asm constraints (zero "m", "g", "o")
python3 -B - "$SCRIPT_DIR/monspawn-emitter.c" << 'PYEOF'
import re, sys
code = open(sys.argv[1], encoding="utf-8").read()
code = re.sub(r'/\*.*?\*/|//[^\n]*', ' ', code, flags=re.S)
blocks = re.findall(r'__asm__\s*(?:volatile)?\s*\((.*?)\);', code, re.S)
bad = []
for idx, blk in enumerate(blocks):
    parts, cur, in_str, esc = [], [], False, False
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
    raise SystemExit(f"[run-monspawn-emitter] Forbidden inline-asm constraints found: {bad}")
print(f"[run-monspawn-emitter] OK: {len(blocks)} inline-asm block(s) verified (register-only constraints)")
PYEOF

CFLAGS_COMMON=(-m32 -Wall -Wextra -Werror -Wno-cast-function-type -static-libgcc -I"$SCRIPT_DIR")

echo "[run-monspawn-emitter] Compiling monspawn-emitter.c (-O2, -O2 -fno-omit-frame-pointer, -O1)..."
"$CC" "${CFLAGS_COMMON[@]}" -O2 "$SCRIPT_DIR/monspawn-emitter.c" -o "$PFX/drive_c/D2/monspawn-emitter-o2.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O2 -fno-omit-frame-pointer "$SCRIPT_DIR/monspawn-emitter.c" -o "$PFX/drive_c/D2/monspawn-emitter-fp.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O1 "$SCRIPT_DIR/monspawn-emitter.c" -o "$PFX/drive_c/D2/monspawn-emitter-o1.exe"

export WINEPREFIX="$PFX"
export WINESERVER="$WINE_DIR/wineserver"
export WINELOADER="$WINE_DIR/wine"
export WINEDEBUG=-all
export WINEDLLOVERRIDES="mscoree,mshtml=;winex11.drv=;winedbg.exe=d"
unset DISPLAY || true

run_wine() {
  (cd "$PFX/drive_c/D2" && timeout 300 "$WINE_DIR/wine" "$@")
}

echo "[run-monspawn-emitter] Running monspawn-emitter (-O2)..."
run_wine monspawn-emitter-o2.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\monspawn-o2.d2tv"

echo "[run-monspawn-emitter] Running monspawn-emitter (-O2 -fno-omit-frame-pointer)..."
run_wine monspawn-emitter-fp.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\monspawn-fp.d2tv"

echo "[run-monspawn-emitter] Running monspawn-emitter (-O1)..."
run_wine monspawn-emitter-o1.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\monspawn-o1.d2tv"

SHA_O2="$(sha256sum "$PFX/drive_c/D2/monspawn-o2.d2tv" | awk '{print $1}')"
SHA_FP="$(sha256sum "$PFX/drive_c/D2/monspawn-fp.d2tv" | awk '{print $1}')"
SHA_O1="$(sha256sum "$PFX/drive_c/D2/monspawn-o1.d2tv" | awk '{print $1}')"
rm -f "$PFX/drive_c/D2/monspawn-fp.d2tv" "$PFX/drive_c/D2/monspawn-o1.d2tv" \
      "$PFX/drive_c/D2/monspawn-emitter-o2.exe" "$PFX/drive_c/D2/monspawn-emitter-fp.exe" "$PFX/drive_c/D2/monspawn-emitter-o1.exe"

echo "  MONSPAWN -O2: $SHA_O2"
echo "  MONSPAWN -fp: $SHA_FP"
echo "  MONSPAWN -O1: $SHA_O1"

if [ "$SHA_O2" != "$SHA_FP" ] || [ "$SHA_O2" != "$SHA_O1" ]; then
  echo "[run-monspawn-emitter] ERROR: Compiler-flag parity failed (-O2 vs -fp vs -O1)!" >&2
  exit 1
fi

if [ "${1:-}" = "--check" ]; then
  SHA_OLD="$(gzip -dc "$OUT_FILE" | sha256sum | awk '{print $1}')"
  rm -f "$PFX/drive_c/D2/monspawn-o2.d2tv"
  echo "  monspawn-113c: $SHA_O2 (expected $SHA_OLD)"
  if [ "$SHA_O2" != "$SHA_OLD" ]; then
    echo "[run-monspawn-emitter] ERROR: Reproducibility check failed!" >&2
    exit 1
  fi
  echo "[run-monspawn-emitter] --check PASSED (100% byte-identical)."
  exit 0
fi

gzip -n -9 -c "$PFX/drive_c/D2/monspawn-o2.d2tv" > "$OUT_FILE"
rm -f "$PFX/drive_c/D2/monspawn-o2.d2tv"
ls -lh "$OUT_FILE"
