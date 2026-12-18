#!/usr/bin/env bash
# Build d2host-113c.exe with the rootless i686 mingw toolchain.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}
CC=${CC:-$ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32}
OUT=${1:-$ROOT/build}
mkdir -p "$OUT"
CFLAGS="-O2 -Wall -Wextra -Wno-unused-parameter -static-libgcc"

build() { # <output> [extra flags...]
  local out=$1 src="$HERE/d2host-113c.c" src_hash old_hash tmp
  shift
  src_hash=$(sha256sum "$src" | cut -d' ' -f1)
  old_hash=$(cat "$out.sha256" 2>/dev/null || true)
  if [ ! -f "$out" ] || [ "$src" -nt "$out" ] || [ "$src_hash" != "$old_hash" ]; then
    tmp=$(mktemp "$OUT/.build.XXXXXX")
    $CC $CFLAGS -o "$tmp" "$src" "$@" -Wl,--enable-stdcall-fixup
    mv -f "$tmp" "$out"
    printf '%s\n' "$src_hash" > "$out.sha256"
  fi
  echo "built: $out"
}

build "$OUT/d2host-113c.exe"
# Out-of-frame S2C capture variant: drives d2oracle-oof.dll (`d2oracle_finish_frame`, Queue-0
# `q0` injection). The default host above compiles the same source without the define.
build "$OUT/d2host-113c-oof.exe" -DD2ORACLE_S2C_OUT_OF_FRAME
