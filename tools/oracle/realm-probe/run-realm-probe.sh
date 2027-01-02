#!/usr/bin/env bash
# Run d2gsprobe.exe (see d2gsprobe.c) under the rootless oracle Wine with the real 1.13c DLLs.
#
# Usage: tools/oracle/realm-probe/run-realm-probe.sh <patch|serve> [seconds] [gameFlags] [opts...]
#   REALM_PROBE_SAVES   directory of <CharName>.d2s files offered as database characters
#   REALM_PROBE_INI     optional d2server.ini copied next to the executable (leave unset for stock 1.13c)
#   REALM_PROBE_OUT_DIR optional directory to copy probe.log, trace.ndjson, stdout.txt, out-*.save.bin, nonladder-branches.json
#   REALM_PROBE_PREFIX  Wine prefix to (create and) reuse; default ~/.cache/d2oracle-runs/realm-probe-pfx
#   D2_ORACLE_ROOT      rootless toolchain root (default ~/.local/opt/d2oracle)
#   D2_DATA_DIR         1.13c install with d2gs/d2server.dll (default ~/d2-data)
# Prints the path of the resulting probe.log.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}
DATA=${D2_DATA_DIR:-$HOME/d2-data}
PFX=${REALM_PROBE_PREFIX:-$HOME/.cache/d2oracle-runs/realm-probe-pfx}
CC=${CC:-$ROOT/mingw/usr/bin/i686-w64-mingw32-gcc-win32}
W=$ROOT/wine/root/usr/lib/x86_64-linux-gnu/wine
SERVER_DLL=$DATA/d2gs/d2server.dll
[ -f "$SERVER_DLL" ] || { echo "missing $SERVER_DLL" >&2; exit 2; }

if [ ! -d "$PFX/drive_c/D2" ]; then
  mkdir -p "$(dirname "$PFX")"
  cp -a "$ROOT/wine/prefix/." "$PFX/"
fi
C=$PFX/drive_c
mkdir -p "$C/D2/probe"
EXE=$C/D2/d2gsprobe.exe
if [ ! -f "$EXE" ] || [ "$HERE/d2gsprobe.c" -nt "$EXE" ] || [ "$HERE/nonladder_probe.inc.c" -nt "$EXE" ]; then
  "$CC" -O1 -Wall -Wno-unused-parameter -static-libgcc -o "$EXE" "$HERE/d2gsprobe.c" "$SERVER_DLL" \
    -Wl,--enable-stdcall-fixup
fi
cp -f "$SERVER_DLL" "$C/D2/d2server.dll"
[ -f "$DATA/d2gs/d2gs.script" ] && cp -f "$DATA/d2gs/d2gs.script" "$C/D2/d2gs.script"
rm -f "$C/D2/d2server.ini"
[ -n "${REALM_PROBE_INI:-}" ] && cp -f "$REALM_PROBE_INI" "$C/D2/d2server.ini"

rm -f "$C/D2/probe/probe.log" "$C/D2/probe/trace.ndjson" "$C/D2/probe/ready.txt" "$C/D2/probe/nonladder-branches.json" "$C/D2/probe"/out-*.save.bin
if [ -n "${REALM_PROBE_SAVES:-}" ]; then
  rm -f "$C/D2/probe"/*.d2s
  for f in "$REALM_PROBE_SAVES"/*.d2s; do [ -f "$f" ] && cp -f "$f" "$C/D2/probe/"; done
fi

export WINEPREFIX="$PFX" WINESERVER="$W/wineserver" WINELOADER="$W/wine"
export WINEDEBUG=${WINEDEBUG:--all}
export WINEDLLOVERRIDES="mscoree,mshtml=;winex11.drv=;winedbg.exe=d"
unset DISPLAY
rc=0
(cd "$C/D2" && timeout "${REALM_PROBE_TIMEOUT:-180}" "$W/wine" d2gsprobe.exe "$@" >"$C/D2/probe/stdout.txt" 2>&1) || rc=$?
"$W/wineserver" -k 2>/dev/null || true

if [ -n "${REALM_PROBE_OUT_DIR:-}" ]; then
  mkdir -p "$REALM_PROBE_OUT_DIR"
  for f in "$C/D2/probe/probe.log" "$C/D2/probe/trace.ndjson" "$C/D2/probe/stdout.txt" "$C/D2/probe/nonladder-branches.json" "$C/D2/probe"/out-*.save.bin; do
    [ -f "$f" ] && cp -f "$f" "$REALM_PROBE_OUT_DIR/"
  done
fi

echo "$C/D2/probe/probe.log"
exit "$rc"
