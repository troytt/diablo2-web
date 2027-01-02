#!/usr/bin/env bash
# Build and run tools/oracle/vectors/itemgen-emitter.c under Wine to produce or
# verify the [K2] ITEMGEN D2TV binary fixture:
#   - tests/fixtures/oracle/k2/itemgen-113c.d2tv.gz
#
# Executes unhooked Diablo II v1.13c top-level entry points:
#   - Mode 0: D2GAME_CreateItemEx (D2Game:0x6FC31490) -> D2Common.#10987
#   - Mode 1: ITEMS_ChooseTreasureClassAndDrop (D2Game:0x6FC32380)
#             -> 0x6FC31880 -> 0x6FC31490 -> 0x6FC31070 -> D2Common.#10987
#
# Usage:
#   bash tools/oracle/vectors/run-itemgen-emitter.sh           # generate fixture
#   bash tools/oracle/vectors/run-itemgen-emitter.sh --check   # verify reproducibility & compiler-flag parity
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_DIR="$REPO_ROOT/tests/fixtures/oracle/k2"
OUT_FILE="$OUT_DIR/itemgen-113c.d2tv.gz"
DATATBLS_GZ="$REPO_ROOT/tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz"

ORACLE_ROOT="${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}"
if [ -x "$ORACLE_ROOT/bin/i686-w64-mingw32-gcc-win32" ]; then
  CC="$ORACLE_ROOT/bin/i686-w64-mingw32-gcc-win32"
else
  CC="$ORACLE_ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32"
fi
WINE_DIR="$ORACLE_ROOT/wine/root/usr/lib/x86_64-linux-gnu/wine"
D2_DATA_DIR="${D2_DATA_DIR:-$HOME/d2-data}"

CACHE_DIR="${D2_VECTOR_CACHE_DIR:-$HOME/.cache/k2-eg-vectors}"
PFX="$CACHE_DIR/pfx-itemgen"
mkdir -p "$CACHE_DIR" "$OUT_DIR"

if [ ! -d "$PFX/drive_c/D2" ]; then
  rm -rf "$PFX"
  mkdir -p "$PFX"
  cp -a "$ORACLE_ROOT/wine/prefix/." "$PFX/"
  mkdir -p "$PFX/drive_c/D2"
fi

for dll in Storm.dll Fog.dll D2Lang.dll D2CMP.dll D2Common.dll D2Net.dll D2Game.dll; do
  if [ ! -f "$PFX/drive_c/D2/$dll" ] && [ -f "$D2_DATA_DIR/$dll" ]; then
    cp "$D2_DATA_DIR/$dll" "$PFX/drive_c/D2/$dll"
  fi
done

DATATBLS_IMG="$PFX/drive_c/D2/d2game-datatbls-113c.img"
gzip -dc "$DATATBLS_GZ" > "$DATATBLS_IMG"

cleanup() {
  WINESERVER="$WINE_DIR/wineserver" WINEPREFIX="$PFX" "$WINE_DIR/wineserver" -k 2>/dev/null || true
  rm -f "$DATATBLS_IMG" \
        "$PFX/drive_c/D2/itemgen-o2.d2tv" "$PFX/drive_c/D2/itemgen-fp.d2tv" "$PFX/drive_c/D2/itemgen-o1.d2tv" \
        "$PFX/drive_c/D2/itemgen-emitter-o2.exe" "$PFX/drive_c/D2/itemgen-emitter-fp.exe" "$PFX/drive_c/D2/itemgen-emitter-o1.exe"
}
trap cleanup EXIT

CFLAGS_COMMON=(-m32 -Wall -Wextra -Werror -Wno-cast-function-type -static-libgcc -I"$SCRIPT_DIR")

echo "[run-itemgen-emitter] Compiling itemgen-emitter.c (-O2, -O2 -fno-omit-frame-pointer, -O1)..."
"$CC" "${CFLAGS_COMMON[@]}" -O2 "$SCRIPT_DIR/itemgen-emitter.c" -o "$PFX/drive_c/D2/itemgen-emitter-o2.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O2 -fno-omit-frame-pointer "$SCRIPT_DIR/itemgen-emitter.c" -o "$PFX/drive_c/D2/itemgen-emitter-fp.exe"
"$CC" "${CFLAGS_COMMON[@]}" -O1 "$SCRIPT_DIR/itemgen-emitter.c" -o "$PFX/drive_c/D2/itemgen-emitter-o1.exe"

export WINEPREFIX="$PFX"
export WINESERVER="$WINE_DIR/wineserver"
export WINELOADER="$WINE_DIR/wine"
export WINEDEBUG=-all
export WINEDLLOVERRIDES="mscoree,mshtml=;winex11.drv=;winedbg.exe=d"
unset DISPLAY || true

run_wine() {
  (cd "$PFX/drive_c/D2" && timeout 300 "$WINE_DIR/wine" "$@")
  "$WINE_DIR/wineserver" -k 2>/dev/null || true
}

echo "[run-itemgen-emitter] Running itemgen-emitter (-O2)..."
run_wine itemgen-emitter-o2.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\itemgen-o2.d2tv"

echo "[run-itemgen-emitter] Running itemgen-emitter (-O2 -fno-omit-frame-pointer)..."
run_wine itemgen-emitter-fp.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\itemgen-fp.d2tv"

echo "[run-itemgen-emitter] Running itemgen-emitter (-O1)..."
run_wine itemgen-emitter-o1.exe "C:\\D2\\d2game-datatbls-113c.img" "C:\\D2\\itemgen-o1.d2tv"

SHA_O2="$(sha256sum "$PFX/drive_c/D2/itemgen-o2.d2tv" | awk '{print $1}')"
SHA_FP="$(sha256sum "$PFX/drive_c/D2/itemgen-fp.d2tv" | awk '{print $1}')"
SHA_O1="$(sha256sum "$PFX/drive_c/D2/itemgen-o1.d2tv" | awk '{print $1}')"

echo "  ITEMGEN -O2: $SHA_O2"
echo "  ITEMGEN -fp: $SHA_FP"
echo "  ITEMGEN -O1: $SHA_O1"

if [ "$SHA_O2" != "$SHA_FP" ] || [ "$SHA_O2" != "$SHA_O1" ]; then
  echo "[run-itemgen-emitter] ERROR: Compiler-flag parity failed (-O2 vs -fp vs -O1)!" >&2
  exit 1
fi

if [ "${1:-}" = "--check" ]; then
  SHA_OLD="$(gzip -dc "$OUT_FILE" | sha256sum | awk '{print $1}')"
  echo "  itemgen-113c: $SHA_O2 (expected $SHA_OLD)"
  if [ "$SHA_O2" != "$SHA_OLD" ]; then
    echo "[run-itemgen-emitter] ERROR: Reproducibility check failed!" >&2
    exit 1
  fi
  echo "[run-itemgen-emitter] --check PASSED (100% byte-identical)."
  exit 0
fi

gzip -n -9 -c "$PFX/drive_c/D2/itemgen-o2.d2tv" > "$OUT_FILE"
ls -lh "$OUT_FILE"
