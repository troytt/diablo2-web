#!/usr/bin/env bash
# Run one scenario JSON on the headless 1.13c server host (d2host-113c.exe).
#
# Zero Xvfb, zero Game.exe, zero GUI menu clicks, zero 25 fps wall-clock sleep.
# Supports Normal (0), Nightmare (1), and Hell (2) difficulties directly.
#
# Usage: tools/oracle/run-headless-oracle.sh <scenario.json> <out.ndjson>
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
ROOT=${D2_ORACLE_ROOT:-$HOME/.local/opt/d2oracle}
SCN=$(realpath "${1:?scenario.json}")
OUT=$(realpath -m "${2:?out.ndjson}")
WORK="$OUT.d"
rm -rf "$WORK"
mkdir -p "$WORK"

# Flatten scenario JSON into d2oracle's scenario.txt format + shell variables.
# Assign before eval so Bash `set -e` preserves python3's non-zero exit status on validation error.
FLATTENED=$(python3 - "$SCN" "$WORK/scenario.txt" "$REPO" <<'EOF'
import json, os, shlex, sys
s = json.load(open(sys.argv[1]))
with open(sys.argv[2], 'w') as f:
    f.write(f"frames {int(s['frames'])}\n")
    f.write(f"states {int(s.get('stateCount', 183))}\n")
    if s.get('statIds'):
        f.write('stats ' + ','.join(str(int(x)) for x in s['statIds']) + '\n')
    if s.get('oracleSetExp'):
        f.write('setexp ' + ' '.join(str(int(v)) for v in s['oracleSetExp']) + '\n')
    if s.get('oracleSetGold'):
        f.write('setgold ' + ' '.join(str(int(v)) for v in s['oracleSetGold']) + '\n')
    for eq in s.get('oracleEquip', []):
        f.write(f"equip {int(eq[0])} {str(eq[1])} {int(eq[2])} {int(eq[3])} {int(eq[4])}\n")
    if s.get('oracleDumpColl'):
        f.write('dumpcoll ' + ' '.join(str(int(v)) for v in s['oracleDumpColl']) + '\n')
    for md in s.get('oracleMemDump', []):
        f.write('memdump ' + ' '.join(str(int(v)) for v in md) + '\n')
    for fr in s.get('oracleFnRec', []):
        f.write('fnrec ' + ' '.join(str(v) for v in fr) + '\n')
    if s.get('oracleOrderLog'):
        f.write('orderlog ' + ' '.join(str(int(v)) for v in s['oracleOrderLog']) + '\n')
    if s.get('oracleAnimDump'):
        f.write('animdump ' + ' '.join(str(int(v)) for v in s['oracleAnimDump']) + '\n')
    for fr in s.get('oracleSnapshot', []):
        f.write(f"snapshot {int(fr)}\n")
    if s.get('oracleCover'):
        lo, hi = (int(v) for v in s['oracleCover'])
        f.write(f"cover {lo} {hi}\n")
        man = json.load(open(os.path.join(sys.argv[3], 'tools/oracle/callgraph/manifest-113c.json')))
        for fn in man['functions']:
            mod = {'D2Game': 'g', 'D2Common': 'c'}[fn['module']]
            f.write(f"cva {mod} {fn['va'][2:].lower()}\n")
    for st in s.get('oracleSteer', []):
        f.write('steer ' + ' '.join(str(int(v)) for v in st) + '\n')
    # Out-of-frame S2C capture (`s2cPre` / `s2cPost`) is an explicit capability: only a scenario
    # with `"oracleS2cOutOfFrame": true` runs on the capture build (d2oracle-oof.dll +
    # d2host-113c-oof.exe). Every other scenario runs on the default build, whose output is the
    # pre-existing `s2c`-only schema.
    oof = s.get('oracleS2cOutOfFrame', False)
    if not isinstance(oof, bool):
        raise SystemExit(f'oracleS2cOutOfFrame must be true or false, got {oof!r}')
    queue0 = s.get('oracleQueue0', [])
    if queue0 and not oof:
        raise SystemExit('oracleQueue0 requires "oracleS2cOutOfFrame": true '
                         '(Queue-0 replies are only visible in s2cPre)')
    # `oraclePlayerPosRegistry: true` sets the `PlayerPos` registry value D2Game.#10038
    # (0x6FC4D4B0) loads into [0x6FD31C38], which enables the S2C 0x16 position batch
    # (0x6FC4D54F -> 0x6FC4C060 -> 0x6FCAA2A0) in D2Game.#10024. Off in a stock install.
    player_pos = s.get('oraclePlayerPosRegistry', False)
    if not isinstance(player_pos, bool):
        raise SystemExit(f'oraclePlayerPosRegistry must be true or false, got {player_pos!r}')
    if player_pos and not oof:
        raise SystemExit('oraclePlayerPosRegistry requires "oracleS2cOutOfFrame": true '
                         '(S2C 0x16 is only visible in s2cPost)')
    def req_int(val, label, lo=None, hi=None):
        if isinstance(val, bool) or not isinstance(val, int):
            raise SystemExit(f'{label} must be an integer, got {val!r}')
        if lo is not None and val < lo:
            raise SystemExit(f'{label} out of range: {val} < {lo}')
        if hi is not None and val > hi:
            raise SystemExit(f'{label} out of range: {val} > {hi}')
        return val
    max_frames = req_int(s['frames'], 'frames', 1, 0x7FFFFFFF)
    raw_portals = s.get('oracleSpawnPortal', None)
    if raw_portals is not None:
        if not isinstance(raw_portals, list):
            raise SystemExit(f'oracleSpawnPortal must be a list, got {raw_portals!r}')
        if len(raw_portals) > 16:
            raise SystemExit(f'oracleSpawnPortal exceeds max 16 entries (got {len(raw_portals)})')
        if raw_portals and not oof:
            raise SystemExit('oracleSpawnPortal requires "oracleS2cOutOfFrame": true')
        for idx, sp in enumerate(raw_portals):
            lbl = f'oracleSpawnPortal[{idx}]'
            if isinstance(sp, dict):
                if 'frame' not in sp or 'destLevel' not in sp:
                    raise SystemExit(f'{lbl} requires frame and destLevel')
                unknown = set(sp.keys()) - {'frame', 'destLevel', 'dx', 'dy', 'portalClass', 'directCoords'}
                if unknown:
                    raise SystemExit(f'{lbl} has unknown keys: {sorted(unknown)}')
                sp_frame = req_int(sp['frame'], f'{lbl}.frame', 3, max_frames)
                sp_dest = req_int(sp['destLevel'], f'{lbl}.destLevel', 1, 136)
                sp_dx = req_int(sp.get('dx', 0), f'{lbl}.dx', -256, 256)
                sp_dy = req_int(sp.get('dy', 0), f'{lbl}.dy', -256, 256)
                sp_cls = req_int(sp.get('portalClass', 0x3C), f'{lbl}.portalClass')
                sp_dir = req_int(sp.get('directCoords', 0), f'{lbl}.directCoords')
            elif isinstance(sp, list) and 2 <= len(sp) <= 6:
                sp_frame = req_int(sp[0], f'{lbl}[0](frame)', 3, max_frames)
                sp_dest = req_int(sp[1], f'{lbl}[1](destLevel)', 1, 136)
                sp_dx = req_int(sp[2] if len(sp) > 2 else 0, f'{lbl}[2](dx)', -256, 256)
                sp_dy = req_int(sp[3] if len(sp) > 3 else 0, f'{lbl}[3](dy)', -256, 256)
                sp_cls = req_int(sp[4] if len(sp) > 4 else 0x3C, f'{lbl}[4](portalClass)')
                sp_dir = req_int(sp[5] if len(sp) > 5 else 0, f'{lbl}[5](directCoords)')
            else:
                raise SystemExit(f'{lbl} must be an object or 2..6-element list, got {sp!r}')
            if sp_cls not in (0x3B, 0x3C):
                raise SystemExit(f'{lbl}.portalClass must be 59 (0x3B) or 60 (0x3C), got {sp_cls}')
            if sp_dir not in (0, 1):
                raise SystemExit(f'{lbl}.directCoords must be 0 or 1, got {sp_dir}')
            f.write(f"spawnportal {sp_frame} {sp_dest} {sp_dx} {sp_dy} {sp_cls} {sp_dir}\n")
    raw_monsters = s.get('oracleSpawnMonster', None)
    if raw_monsters is not None:
        if not isinstance(raw_monsters, list):
            raise SystemExit(f'oracleSpawnMonster must be a list, got {raw_monsters!r}')
        if len(raw_monsters) > 64:
            raise SystemExit(f'oracleSpawnMonster exceeds max 64 entries (got {len(raw_monsters)})')
        if raw_monsters and not oof:
            raise SystemExit('oracleSpawnMonster requires "oracleS2cOutOfFrame": true')
        for idx, sm in enumerate(raw_monsters):
            lbl = f'oracleSpawnMonster[{idx}]'
            if isinstance(sm, dict):
                for req_k in ('frame', 'classId', 'dx', 'dy'):
                    if req_k not in sm:
                        raise SystemExit(f'{lbl} requires {req_k}')
                unknown = set(sm.keys()) - {'frame', 'classId', 'dx', 'dy', 'maxRadius', 'flags'}
                if unknown:
                    raise SystemExit(f'{lbl} has unknown keys: {sorted(unknown)}')
                sm_frame = req_int(sm['frame'], f'{lbl}.frame', 3, max_frames)
                sm_cls = req_int(sm['classId'], f'{lbl}.classId', 0, 733)
                sm_dx = req_int(sm['dx'], f'{lbl}.dx', -256, 256)
                sm_dy = req_int(sm['dy'], f'{lbl}.dy', -256, 256)
                sm_rad = req_int(sm.get('maxRadius', 4), f'{lbl}.maxRadius', -1, 64)
                sm_flags = req_int(sm.get('flags', 0), f'{lbl}.flags', 0, 0xFFFF)
            elif isinstance(sm, list) and 4 <= len(sm) <= 6:
                sm_frame = req_int(sm[0], f'{lbl}[0](frame)', 3, max_frames)
                sm_cls = req_int(sm[1], f'{lbl}[1](classId)', 0, 733)
                sm_dx = req_int(sm[2], f'{lbl}[2](dx)', -256, 256)
                sm_dy = req_int(sm[3], f'{lbl}[3](dy)', -256, 256)
                sm_rad = req_int(sm[4] if len(sm) > 4 else 4, f'{lbl}[4](maxRadius)', -1, 64)
                sm_flags = req_int(sm[5] if len(sm) > 5 else 0, f'{lbl}[5](flags)', 0, 0xFFFF)
            else:
                raise SystemExit(f'{lbl} must be an object or 4..6-element list, got {sm!r}')
            if sm_rad == 0:
                raise SystemExit(f'{lbl}.maxRadius must be -1 or 1..64 (0 is forbidden)')
            f.write(f"spawnmonster {sm_frame} {sm_cls} {sm_dx} {sm_dy} {sm_rad} {sm_flags:x}\n")
    raw_clients = s.get('clients', None)
    nclients = 1
    client_copy_specs = []
    if raw_clients is not None:
        if not isinstance(raw_clients, list) or not (1 <= len(raw_clients) <= 8):
            raise SystemExit(f'clients must be a list of 1..8 entries, got {raw_clients!r}')
        nclients = len(raw_clients)
    if nclients > 1:
        if not oof:
            raise SystemExit('multi-client scenarios (clients > 1) require "oracleS2cOutOfFrame": true')
        f.write(f"clients {nclients}\n")
        seen_cids = set()
        seen_names = set()
        for idx, c in enumerate(raw_clients):
            cid = int(c.get('clientId', idx + 1))
            if not (1 <= cid <= 8) or cid in seen_cids:
                raise SystemExit(f'invalid or duplicate clientId {cid!r} in clients')
            seen_cids.add(cid)
            cname = str(c['charName'])
            if not (2 <= len(cname) <= 15) or not all(ch.isalnum() or ch in '_-' for ch in cname) or not cname.isascii():
                raise SystemExit(f'invalid client charName {cname!r}')
            if cname.lower() in seen_names:
                raise SystemExit(f'duplicate client charName {cname!r} (D2Game requires unique names)')
            seen_names.add(cname.lower())
            jfr = int(c.get('joinFrame', 2 if cid == 1 else 4))
            if cid == 1 and jfr != 2:
                raise SystemExit(f'client 1 must have joinFrame=2, got {jfr}')
            if not (2 <= jfr <= int(s['frames'])):
                raise SystemExit(f'client {cid} joinFrame {jfr} is outside 2..{int(s["frames"])}')
            csave = str(c['save'])
            f.write(f"client {cid} {jfr} {cname} Save\\{cname}.d2s\n")
            client_copy_specs.append((cname, csave))
        if 1 not in seen_cids:
            raise SystemExit('multi-client scenarios must include clientId=1')
    for q in queue0:
        if isinstance(q, dict):
            q_frame = int(q['frame'])
            q_hex = str(q['c2s'] if 'c2s' in q else q['hex']).replace(' ', '').lower()
            q_cid = int(q.get('clientId', 1))
        else:
            q_frame = int(q[0])
            q_hex = str(q[1]).replace(' ', '').lower()
            q_cid = int(q[2]) if len(q) >= 3 else 1
        if not q_hex or len(q_hex) % 2 or any(c not in '0123456789abcdef' for c in q_hex):
            raise SystemExit(f'oracleQueue0 entry for frame {q_frame} has an invalid hex payload')
        if not 2 <= q_frame <= int(s['frames']):
            raise SystemExit(f"oracleQueue0 frame {q_frame} is outside 2..{int(s['frames'])}")
        if nclients > 1:
            if q_cid not in seen_cids:
                raise SystemExit(f'oracleQueue0 frame {q_frame} targets unknown clientId={q_cid}')
            f.write(f"q0c {q_frame} {q_cid} {q_hex}\n")
        else:
            f.write(f"q0 {q_frame} {q_hex}\n")
    for i in s.get('inputs', []):
        hex_str = i['c2s'].replace(' ', '').lower()
        if nclients > 1:
            icid = int(i.get('clientId', 1))
            if icid not in seen_cids:
                raise SystemExit(f"input at frame {i['frame']} targets unknown clientId={icid}")
            if not hex_str or len(hex_str) % 2 or any(c not in '0123456789abcdef' for c in hex_str):
                raise SystemExit(f"input at frame {i['frame']} (clientId={icid}) has invalid hex payload")
            f.write(f"inc {int(i['frame'])} {icid} {hex_str}\n")
        else:
            f.write(f"in {int(i['frame'])} {hex_str}\n")
print('SEED=%d' % int(s['seed']))
print('SAVE=%s' % shlex.quote(s['save']))
print('FRAMES=%d' % int(s['frames']))
print('DIFF=%d' % int(s.get('difficulty', 0)))
raw_players = s.get('playersX', 1)
if isinstance(raw_players, bool) or not isinstance(raw_players, int) or not (1 <= raw_players <= 8):
    raise SystemExit(f'invalid playersX {raw_players!r} in scenario (expected integer 1..8)')
print('PLAYERS=%d' % raw_players)
# Play recordings (#2037) keep the recorded character name; authored scenarios use "Oracle".
char = str(s.get('charName', 'Oracle'))
if not (1 <= len(char) <= 15) or not all(c.isalnum() or c in '_-' for c in char) or not char.isascii():
    raise SystemExit(f'invalid charName {char!r} in scenario')
print('CHAR=%s' % shlex.quote(char))
print('OOF=%d' % (1 if oof else 0))
print('PLAYERPOS=%d' % (1 if player_pos else 0))
print('NCLIENTS=%d' % nclients)
print('CLIENT_NAMES=(%s)' % ' '.join(shlex.quote(nm) for nm, _ in client_copy_specs))
print('CLIENT_SAVES=(%s)' % ' '.join(shlex.quote(sv) for _, sv in client_copy_specs))
EOF
)
eval "$FLATTENED"

case "$SAVE" in /*) ;; *) SAVE="$REPO/$SAVE" ;; esac

BUILD_DIR=${ORACLE_BUILD:-$ROOT/build}
"$HERE/hook/build.sh" "$BUILD_DIR" >/dev/null
"$HERE/headless/build.sh" "$BUILD_DIR" >/dev/null

# Unified teardown & prefix scrub helpers (#2110).
# Guarantees wineserver is stopped and bounded-waited (releasing all FDs/sockets without
# hanging CI indefinitely), ephemeral prefixes are removed, and reused pooled prefixes
# are scrubbed both pre-run and post-run while preserving the script's original exit code.
CLEAN_PREFIX=0
SCRUB_ON_EXIT=0
WINE_NEEDS_STOP=0
CLEANUP_DONE=0
WINE_PID=""
CP_PID=""
PFX=""
BASE_PFX=""
C=""
W="$ROOT/wine/root/usr/lib/x86_64-linux-gnu/wine"

terminate_pid() {
  local pid="${1:-}"
  if [ -z "$pid" ]; then
    return 0
  fi
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    # Brief bounded grace before escalating to SIGKILL so cancellation exits promptly.
    local i
    for i in 1 2 3 4; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.05
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  wait "$pid" 2>/dev/null || true
}

stop_wineserver() {
  if [ -n "${WINE_PID:-}" ]; then
    kill -TERM "$WINE_PID" 2>/dev/null || true
  fi
  if [ "${WINE_NEEDS_STOP:-0}" = 1 ]; then
    if [ -n "${PFX:-}" ] && [ -d "$PFX" ] && [ -n "${W:-}" ] && [ -x "$W/wineserver" ]; then
      local wait_secs="${ORACLE_WINESERVER_WAIT_SECS:-10}"
      local kill9_wait_secs="${ORACLE_WINESERVER_KILL9_WAIT_SECS:-2}"
      if ! [[ "$wait_secs" =~ ^[1-9][0-9]*$ ]]; then wait_secs=10; fi
      if ! [[ "$kill9_wait_secs" =~ ^[1-9][0-9]*$ ]]; then kill9_wait_secs=2; fi
      WINEPREFIX="$PFX" "$W/wineserver" -k 2>/dev/null || true
      if ! WINEPREFIX="$PFX" timeout "$wait_secs" "$W/wineserver" -w 2>/dev/null; then
        WINEPREFIX="$PFX" "$W/wineserver" -k9 2>/dev/null || true
        WINEPREFIX="$PFX" timeout "$kill9_wait_secs" "$W/wineserver" -w 2>/dev/null || true
      fi
    fi
    WINE_NEEDS_STOP=0
  fi
  if [ -n "${WINE_PID:-}" ]; then
    if kill -0 "$WINE_PID" 2>/dev/null; then
      kill -KILL "$WINE_PID" 2>/dev/null || true
    fi
    wait "$WINE_PID" 2>/dev/null || true
    WINE_PID=""
  fi
}

clear_dir_contents() {
  local dir="$1"
  # Never traverse symlinks during prefix scrubbing.
  if [ -d "$dir" ] && [ ! -L "$dir" ]; then
    find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + 2>/dev/null || true
  fi
}

scrub_prefix_state() {
  if [ -z "${C:-}" ] || [ -z "${PFX:-}" ] || [ "$PFX" = "/" ] || [ "$C" != "$PFX/drive_c" ] || [ ! -d "$C" ] || [ -L "$C" ]; then
    return 0
  fi
  # Defense-in-depth: never scrub the shared base Wine prefix template or any subpath beneath it.
  if [ -n "${BASE_PFX:-}" ] && { [ "$PFX" = "$BASE_PFX" ] || [[ "$PFX" == "$BASE_PFX/"* ]]; }; then
    return 0
  fi
  # Clears trace.ndjson, oracle.ndjson, cover.ndjson, snap_*.ndjson, snap-*.ndjson,
  # coll_*.bin, fnrec.ndjson, anim.txt, log.txt, done, scenario/menu files, single- and
  # multi-client Save/*.d2s artifacts, Fog/Bnet logs, dumped D2/*.bin, and Wine temp files.
  if [ ! -L "$C/oracle" ]; then
    clear_dir_contents "$C/oracle/out"
    rm -f "$C/oracle/scenario.txt" "$C/oracle/menu.txt" 2>/dev/null || true
  fi
  if [ ! -L "$C/D2" ]; then
    clear_dir_contents "$C/D2/Save"
    rm -f "$C/D2/D2"*.txt "$C/D2/BnetLog.txt" "$C/D2/"*.bin 2>/dev/null || true
  fi
  if [ ! -L "$C/windows" ]; then
    clear_dir_contents "$C/windows/temp"
  fi
  if [ ! -L "$C/users" ]; then
    local user_dir
    for user_dir in "$C/users/"*; do
      if [ -d "$user_dir" ] && [ ! -L "$user_dir" ]; then
        clear_dir_contents "$user_dir/Temp"
        if [ ! -L "$user_dir/AppData" ] && [ ! -L "$user_dir/AppData/Local" ]; then
          clear_dir_contents "$user_dir/AppData/Local/Temp"
        fi
      fi
    done
  fi
}

cleanup() {
  local rc=$?
  set +e
  if [ "${CLEANUP_DONE:-0}" = 1 ]; then
    exit "$rc"
  fi
  CLEANUP_DONE=1
  trap - EXIT INT TERM
  if [ -n "${CP_PID:-}" ]; then
    terminate_pid "$CP_PID"
    CP_PID=""
  fi
  stop_wineserver
  cd / 2>/dev/null || true
  if [ "${CLEAN_PREFIX:-0}" = 1 ]; then
    if [ -n "${PFX:-}" ]; then
      rm -rf "$PFX" 2>/dev/null || true
    fi
  elif [ "${SCRUB_ON_EXIT:-0}" = 1 ]; then
    scrub_prefix_state
  fi
  exit "$rc"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

BASE_PFX=$(realpath -m "$ROOT/wine/prefix")

# Use an isolated ephemeral WINEPREFIX if ORACLE_PREFIX is unset so concurrent
# headless runs never collide on C:\oracle or wineserver.
if [ -n "${ORACLE_PREFIX:-}" ]; then
  if [ "$PLAYERPOS" = 1 ]; then
    echo "oraclePlayerPosRegistry needs an ephemeral WINEPREFIX (unset ORACLE_PREFIX)" >&2
    exit 1
  fi
  if [ -z "${ORACLE_PREFIX//[[:space:]]/}" ]; then
    echo "invalid ORACLE_PREFIX (must be a non-empty non-symlink directory)" >&2
    exit 1
  fi
  # Strip trailing "/" and "/." before `[ -L ]` so POSIX slash dereferencing cannot bypass lstat.
  RAW_PFX="$ORACLE_PREFIX"
  while [ "$RAW_PFX" != "/" ]; do
    if [ "${RAW_PFX%/}" != "$RAW_PFX" ]; then
      RAW_PFX="${RAW_PFX%/}"
    elif [ "${RAW_PFX%/.}" != "$RAW_PFX" ]; then
      RAW_PFX="${RAW_PFX%/.}"
    else
      break
    fi
  done
  if [ -L "$RAW_PFX" ] || [ ! -d "$RAW_PFX" ]; then
    echo "invalid ORACLE_PREFIX (must be an existing non-symlink directory): $ORACLE_PREFIX" >&2
    exit 1
  fi
  PFX=$(realpath "$RAW_PFX")
  HOME_DIR=$(realpath -m "${HOME:-/}")
  if [ "$PFX" = "/" ] || [ "$PFX" = "$HOME_DIR" ] || [ "$PFX" = "$BASE_PFX" ] || [[ "$PFX" == "$BASE_PFX/"* ]]; then
    echo "invalid ORACLE_PREFIX (refusing to use/scrub protected or base template path): $PFX" >&2
    exit 1
  fi
  # Reject missing, non-directory, or symlinked harness directories/files before mkdir/cp/scrub
  # so writes can never escape the prefix or bypass post-run cleanup.
  if [ -L "$PFX/drive_c" ] || [ ! -d "$PFX/drive_c" ] \
    || [ -L "$PFX/drive_c/D2" ] || [ ! -d "$PFX/drive_c/D2" ]; then
    echo "invalid ORACLE_PREFIX (missing non-symlink drive_c/D2): $PFX" >&2
    exit 1
  fi
  if [ -L "$PFX/drive_c/D2/Save" ] || { [ -e "$PFX/drive_c/D2/Save" ] && [ ! -d "$PFX/drive_c/D2/Save" ]; } \
    || [ -L "$PFX/drive_c/oracle" ] || { [ -e "$PFX/drive_c/oracle" ] && [ ! -d "$PFX/drive_c/oracle" ]; } \
    || [ -L "$PFX/drive_c/oracle/out" ] || { [ -e "$PFX/drive_c/oracle/out" ] && [ ! -d "$PFX/drive_c/oracle/out" ]; } \
    || [ -L "$PFX/drive_c/oracle/scenario.txt" ] \
    || [ -L "$PFX/drive_c/D2/d2oracle.dll" ] \
    || [ -L "$PFX/drive_c/D2/d2host-113c.exe" ]; then
    echo "invalid ORACLE_PREFIX (symlinked or non-directory Save/oracle/harness path): $PFX" >&2
    exit 1
  fi
  SCRUB_ON_EXIT=1
else
  mkdir -p "${TMPDIR:-$HOME/.cache/d2oracle-runs}"
  PFX=$(mktemp -d "${TMPDIR:-$HOME/.cache/d2oracle-runs}/d2host-pfx.XXXXXX")
  CLEAN_PREFIX=1
  cp_rc=0
  cp -a "$ROOT/wine/prefix/." "$PFX/" &
  CP_PID=$!
  wait "$CP_PID" || cp_rc=$?
  CP_PID=""
  if [ "$cp_rc" -ne 0 ]; then
    exit "$cp_rc"
  fi
fi
WINE_NEEDS_STOP=1

export WINEPREFIX="$PFX" WINESERVER="$W/wineserver" WINELOADER="$W/wine"
export WINEDEBUG=${WINEDEBUG:--all}
export WINEDLLOVERRIDES="mscoree,mshtml=;winex11.drv=;winedbg.exe=d"
unset DISPLAY ORACLE_DISPLAY

C="$PFX/drive_c"
mkdir -p "$C/oracle/out" "$C/D2/Save"
scrub_prefix_state
cp "$WORK/scenario.txt" "$C/oracle/scenario.txt"
cp "$SAVE" "$C/D2/Save/$CHAR.d2s"
if [ "$NCLIENTS" -gt 1 ]; then
  for idx in "${!CLIENT_NAMES[@]}"; do
    cname="${CLIENT_NAMES[$idx]}"
    csave="${CLIENT_SAVES[$idx]}"
    case "$csave" in /*) ;; *) csave="$REPO/$csave" ;; esac
    cp "$csave" "$C/D2/Save/$cname.d2s"
  done
fi
HOST_ARGS=(--seed "$SEED" --frames "$FRAMES" --difficulty "$DIFF" --players "$PLAYERS" --char "$CHAR"
  --oracle-dll "d2oracle.dll")
if [ "$OOF" = 1 ]; then
  cp "$BUILD_DIR/d2oracle-oof.dll" "$C/D2/d2oracle.dll"
  cp "$BUILD_DIR/d2host-113c-oof.exe" "$C/D2/d2host-113c.exe"
  # The capture host reads the `q0` (Queue-0 input) and multi-client directives itself.
  HOST_ARGS+=(--scenario 'C:\oracle\scenario.txt')
  if [ "$NCLIENTS" -gt 1 ]; then
    HOST_ARGS+=(--clients "$NCLIENTS")
  fi
else
  cp "$BUILD_DIR/d2oracle.dll" "$BUILD_DIR/d2host-113c.exe" "$C/D2/"
fi

if [ "$PLAYERPOS" = 1 ]; then
  reg_rc=0
  "$W/wine" reg add 'HKCU\Software\Blizzard Entertainment\Diablo II' /v PlayerPos /t REG_DWORD \
    /d 1 /f >"$WORK/reg.log" 2>&1 &
  WINE_PID=$!
  wait "$WINE_PID" || reg_rc=$?
  WINE_PID=""
  if [ "$reg_rc" -ne 0 ]; then
    echo "failed to set the PlayerPos registry value (see $WORK/reg.log)" >&2
    exit 1
  fi
fi

cd "$C/D2"
rc=0
# Run asynchronously + `wait` so Bash dispatches SIGINT/SIGTERM traps immediately instead of
# deferring cleanup() until Wine exits.
"$W/wine" d2host-113c.exe "${HOST_ARGS[@]}" >"$WORK/host.log" 2>&1 &
WINE_PID=$!
wait "$WINE_PID" || rc=$?
WINE_PID=""
stop_wineserver

if [ "$rc" -ne 0 ] || [ ! -f "$C/oracle/out/done" ]; then
  echo "headless oracle did not reach frame $FRAMES (rc=$rc; see $WORK/host.log)" >&2
  cat "$WORK/host.log" >&2 2>/dev/null || true
  cat "$C/oracle/out/log.txt" >&2 2>/dev/null || true
  if [ "$rc" -ne 0 ]; then
    exit "$rc"
  fi
  exit 1
fi
cp "$C/oracle/out/"* "$WORK/" 2>/dev/null || true
# The trace header is the ground truth of what was captured: it must advertise out-of-frame
# capture exactly when the scenario asked for it.
if head -n 1 "$WORK/trace.ndjson" | grep -q '"s2cOutOfFrame":true'; then HDR_OOF=1; else HDR_OOF=0; fi
if [ "$HDR_OOF" != "$OOF" ]; then
  echo "headless oracle trace header s2cOutOfFrame=$HDR_OOF does not match the scenario (oracleS2cOutOfFrame=$OOF)" >&2
  exit 1
fi
cp "$WORK/trace.ndjson" "$OUT"
cat "$WORK/host.log"
echo "headless oracle trace: $OUT ($(wc -l <"$OUT") lines)"
