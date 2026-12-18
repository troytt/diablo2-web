#!/usr/bin/env python3
"""Author or write-back a .d2s fixture through the ORIGINAL 1.13c game:
start from a base .d2s save, optionally raise experience with the oracle
`setexp` op (original PLAYER_LevelUp), optionally spend skill/stat points via
genuine C2S 0x3B AddSkill / 0x3A AddStat packets or equip items via
`oracleEquip`, and finally Save & Exit through the in-game menu so original
D2Game.dll writes the canonical .d2s.

Usage: author-save.py [--keep-work] [--difficulty 0|1|2] <spec.json> <out.d2s>
spec: {"base": "tests/fixtures/oracle/saves/<base>.d2s",
       "exp": N (optional),
       "difficulty": 0|1|2 (optional, overridden by --difficulty),
       "seed": 12345 (optional),
       "charName": "Oracle" (optional; must match base .d2s header name),
       "skills": [[skillId, points], ...], "stats": [[statId, points], ...],
       "equip": [[code, bodyloc, quality, ilvl], ...], "unequip": [slot, ...]}
"""
import argparse
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
D2S_MAGIC = b'\x55\xaa\x55\xaa'


def compute_d2s_checksum(data: bytes) -> int:
  chk = 0
  for idx, byte in enumerate(data):
    b = 0 if 0x0C <= idx < 0x10 else byte
    carry = (chk >> 31) & 1
    chk = (((chk << 1) & 0xFFFFFFFF) + b + carry) & 0xFFFFFFFF
  return chk


def verify_d2s_checksum(data: bytes) -> bool:
  if len(data) < 0x10:
    return False
  stored = struct.unpack_from('<I', data, 0x0C)[0]
  return stored == compute_d2s_checksum(data)


def read_d2s_timestamp(data: bytes) -> int:
  if len(data) < 0x34 or data[:4] != D2S_MAGIC:
    return 0
  return struct.unpack_from('<I', data, 0x30)[0]


def zero_d2s_timestamp_and_rechecksum(data: bytes) -> bytes:
  if len(data) < 0x34 or data[:4] != D2S_MAGIC:
    return data
  buf = bytearray(data)
  struct.pack_into('<I', buf, 0x30, 0)
  struct.pack_into('<I', buf, 0x0C, 0)
  chk = compute_d2s_checksum(bytes(buf))
  struct.pack_into('<I', buf, 0x0C, chk)
  return bytes(buf)


# Exact 1.13c D2Launch.dll 800x600 difficulty-overlay button centers:
#   Normal    0x6FA62EA0: x=264, y_bot=297, w=272, h=35 -> (400, 280), hotkey 'R'
#   Nightmare 0x6FA62ED0: x=264, y_bot=340, w=272, h=35 -> (400, 323), hotkey 'N'
#   Hell      0x6FA62F00: x=264, y_bot=383, w=272, h=35 -> (400, 366), hotkey 'H'
DIFFICULTY_OVERLAY_BUTTON_XY: dict[int, tuple[int, int]] = {
    0: (400, 280),
    1: (400, 323),
    2: (400, 366),
}


def read_d2s_status_and_progression(data: bytes) -> tuple[int, int]:
  if len(data) < 0x26 or data[:4] != D2S_MAGIC:
    return (0x20, 0)
  return (data[0x24], data[0x25] & 0x1F)


def d2launch_opens_difficulty_overlay(status_flags: int, progression: int) -> bool:
  """Exact D2Launch.dll 0x6FA4E0D0..0x6FA4E0DF threshold for the SP difficulty modal."""
  is_expansion = (status_flags & 0x20) != 0
  return progression >= (5 if is_expansion else 4)


def min_progression_for_difficulty(status_flags: int, difficulty: int) -> int:
  """Exact D2Launch.dll 0x6FA4E0D0 / 0x6FA4A849 minimum progression per difficulty."""
  is_expansion = (status_flags & 0x20) != 0
  acts_per_diff = 5 if is_expansion else 4
  return difficulty * acts_per_diff


def read_d2s_char_name(path: str) -> str | None:
  with open(path, 'rb') as f:
    hdr = f.read(0x24)
  if len(hdr) < 0x24 or hdr[:4] != D2S_MAGIC:
    return None
  raw = hdr[0x14:0x24].split(b'\x00', 1)[0]
  try:
    name = raw.decode('ascii')
  except UnicodeDecodeError as exc:
    raise SystemExit(f'invalid non-ASCII charName in .d2s header: {path}') from exc
  return name if name else None


def validate_char_name(name: str) -> str:
  if (
      not (1 <= len(name) <= 15)
      or not name.isascii()
      or not all(c.isalnum() or c in '_-' for c in name)
  ):
    raise SystemExit(f'invalid charName {name!r}')
  return name


def dump_oracle_log_tails(oracle_work_dir: str) -> None:
  for log_name in ('log.txt', 'inject.log', 'menu.log'):
    lp = os.path.join(oracle_work_dir, log_name)
    if os.path.exists(lp):
      with open(lp, 'r', encoding='utf-8', errors='replace') as lf:
        tail = lf.read()[-1200:]
      print(f'--- {log_name} tail ---\n{tail}', file=sys.stderr)


def main() -> None:
  ap = argparse.ArgumentParser(description='Author / write-back a 1.13c .d2s via original Game.exe.')
  ap.add_argument('--keep-work', action='store_true', help='Retain temporary work directory after exit')
  ap.add_argument(
      '--difficulty',
      type=int,
      choices=(0, 1, 2),
      default=None,
      help='Override spec difficulty (0=Normal, 1=Nightmare, 2=Hell)',
  )
  ap.add_argument('spec_path', help='Path to JSON spec')
  ap.add_argument('out_path', help='Output .d2s path')
  args = ap.parse_args()

  with open(args.spec_path, 'r', encoding='utf-8') as f:
    spec = json.load(f)

  difficulty = int(args.difficulty if args.difficulty is not None else spec.get('difficulty', 0))
  if difficulty not in (0, 1, 2):
    raise SystemExit(f'invalid difficulty={difficulty} (expected 0, 1, or 2)')

  out = os.path.abspath(args.out_path)
  base_raw = str(spec['base'])
  base_abs = base_raw if os.path.isabs(base_raw) else os.path.join(REPO, base_raw)
  if not os.path.exists(base_abs):
    raise SystemExit(f'base save not found: {base_abs}')

  with open(base_abs, 'rb') as bf:
    base_bytes = bf.read()
  base_is_d2s = len(base_bytes) >= 0x34 and base_bytes[:4] == D2S_MAGIC
  base_char_name = read_d2s_char_name(base_abs)
  base_ts = read_d2s_timestamp(base_bytes)
  status_flags, progression = read_d2s_status_and_progression(base_bytes)

  if (status_flags & 0x04) != 0 and (status_flags & 0x08) != 0:
    raise SystemExit(
        f'cannot enter game with dead Hardcore character '
        f'(statusFlags=0x{status_flags:02x}, progression={progression})'
    )
  req_prog = min_progression_for_difficulty(status_flags, difficulty)
  if progression < req_prog:
    mode_label = 'LoD' if (status_flags & 0x20) != 0 else 'Classic'
    raise SystemExit(
        f'staged .d2s progression={progression} ({mode_label}, statusFlags=0x{status_flags:02x}) '
        f'cannot enter difficulty={difficulty} (requires progression >= {req_prog})'
    )
  needs_diff_overlay = d2launch_opens_difficulty_overlay(status_flags, progression)

  if spec.get('charName') is not None:
    requested_name = validate_char_name(str(spec['charName']))
    if base_is_d2s:
      if base_char_name is None or requested_name != base_char_name:
        raise SystemExit(
            f'charName mismatch: spec charName={requested_name!r} disagrees with '
            f'base .d2s header name={base_char_name!r} ({base_abs})'
        )
    char_name = requested_name
  else:
    if base_char_name is None:
      raise SystemExit(f'cannot read character name from base .d2s header: {base_abs}')
    char_name = validate_char_name(base_char_name)

  inputs = [
      {'frame': int(item['frame']), 'c2s': str(item['c2s'])}
      for item in spec.get('inputs', [])
  ]
  frame = max([80] + [item['frame'] + 10 for item in inputs])
  for sid, pts in spec.get('skills', []):
    for _ in range(int(pts)):
      inputs.append({'frame': frame, 'c2s': '3b' + int(sid).to_bytes(2, 'little').hex()})
      frame += 2
  for st, pts in spec.get('stats', []):
    for _ in range(int(pts)):
      inputs.append({'frame': frame, 'c2s': '3a' + int(st).to_bytes(2, 'little').hex()})
      frame += 2
  for c2s_hex in spec.get('c2s', []):
    inputs.append({'frame': frame, 'c2s': str(c2s_hex).replace(' ', '').lower()})
    frame += 4
  unequip = [int(s) for s in spec.get('unequip', [])]
  oracle_equip = []
  for idx, (code, bodyloc, quality, ilvl) in enumerate(spec.get('equip', [])):
    if idx < len(unequip):
      inputs.append({'frame': frame, 'c2s': '1c' + unequip[idx].to_bytes(2, 'little').hex()})
      frame += 2
    frame += 2
    oracle_equip.append([frame, str(code), int(bodyloc), int(quality), int(ilvl)])
    frame += 2
  inputs.sort(key=lambda item: item['frame'])
  game_secs = (frame + 100) // 25 + 4

  oracle_root = os.environ.get(
      'D2_ORACLE_ROOT',
      os.path.join(os.path.expanduser('~'), '.local', 'opt', 'd2oracle'),
  )
  wine_dir = os.path.join(oracle_root, 'wine', 'root', 'usr', 'lib', 'x86_64-linux-gnu', 'wine')

  work = tempfile.mkdtemp(prefix='author-save-')
  ephemeral_prefix = None
  try:
    # Zero lastPlayedTimestamp (0x30..0x33) on the staged copy so we can prove
    # Game.exe genuinely rewrote the save (with a fresh Unix timestamp) instead
    # of silently returning the staged input file after a crash or failed exit.
    staged_bytes = zero_d2s_timestamp_and_rechecksum(base_bytes) if base_is_d2s else base_bytes
    staged_base = os.path.join(work, 'staged-base.d2s')
    with open(staged_base, 'wb') as sf:
      sf.write(staged_bytes)

    menu = os.path.join(work, 'menu.txt')
    with open(os.path.join(HERE, 'menus', 'sp-first-char.txt'), 'r', encoding='utf-8') as mf:
      base_menu = mf.read()
    with open(menu, 'w', encoding='utf-8') as f:
      f.write(base_menu)
      if not base_menu.endswith('\n'):
        f.write('\n')
      if needs_diff_overlay:
        btn_x, btn_y = DIFFICULTY_OVERLAY_BUTTON_XY[difficulty]
        f.write(f'wait 1500\nclick {btn_x} {btn_y}\n')
      # In game (640x480): Esc menu, "Save and Exit Game" is the 2nd item.
      close_dlg = 'key Escape\nwait 800\n' if spec.get('closeDialogBeforeExit') else ''
      f.write(
          f'wait {game_secs * 1000 + 6000}\n{close_dlg}key Escape\nwait 1500\n'
          'click 320 200\nwait 6000\ndone\n'
      )

    scn = {
        'name': 'author-save',
        'seed': int(spec.get('seed', 12345)),
        'save': staged_base,
        'charName': char_name,
        'difficulty': difficulty,
        'frames': 100000,
        'inputs': inputs,
        'oracleMenu': menu,
    }
    if spec.get('exp') is not None:
      scn['oracleSetExp'] = [60, int(spec['exp'])]
    if spec.get('gold') is not None:
      scn['oracleSetGold'] = [62, int(spec['gold'])]
    if oracle_equip:
      scn['oracleEquip'] = oracle_equip

    scn_path = os.path.join(work, 'scenario.json')
    with open(scn_path, 'w', encoding='utf-8') as f:
      json.dump(scn, f)

    env = os.environ.copy()
    env['ORACLE_CHAR_NAME'] = char_name
    env.setdefault('ORACLE_SECS', str(game_secs + 60))
    if not env.get('ORACLE_PREFIX'):
      src_prefix = os.path.join(oracle_root, 'wine', 'prefix')
      if not os.path.isdir(src_prefix):
        raise SystemExit(f'oracle wine prefix not found: {src_prefix}')
      ephemeral_prefix = os.path.join(work, 'wine-prefix')
      subprocess.run(['cp', '-a', src_prefix + '/.', ephemeral_prefix], check=True)
      env['ORACLE_PREFIX'] = ephemeral_prefix

    trace = os.path.join(work, 'trace.ndjson')
    oracle_work_dir = trace + '.d'
    run_proc = subprocess.run(
        [os.path.join(HERE, 'run-oracle-scenario.sh'), scn_path, trace],
        cwd=REPO,
        env=env,
        check=False,
    )

    done_path = os.path.join(oracle_work_dir, 'done')
    if (
        run_proc.returncode != 0
        or not os.path.exists(done_path)
        or not os.path.exists(trace)
        or os.path.getsize(trace) == 0
    ):
      dump_oracle_log_tails(oracle_work_dir)
      raise SystemExit(
          f'oracle run did not complete cleanly (rc={run_proc.returncode}, '
          f'done={os.path.exists(done_path)}, trace_bytes={os.path.getsize(trace) if os.path.exists(trace) else 0})'
      )

    save_dir = os.path.join(oracle_work_dir, 'save')
    saved = os.path.join(save_dir, f'{char_name}.d2s')
    if not os.path.exists(saved) or os.path.getsize(saved) < 400:
      dump_oracle_log_tails(oracle_work_dir)
      raise SystemExit(
          f'no full save produced at {saved} (save_dir contents: '
          f'{sorted(os.listdir(save_dir)) if os.path.isdir(save_dir) else "missing"})'
      )

    with open(saved, 'rb') as sf:
      saved_bytes = sf.read()
    if saved_bytes[:4] != D2S_MAGIC or not verify_d2s_checksum(saved_bytes):
      dump_oracle_log_tails(oracle_work_dir)
      raise SystemExit(f'game-written save failed magic/checksum verification: {saved}')

    saved_name = read_d2s_char_name(saved)
    if saved_name != char_name:
      dump_oracle_log_tails(oracle_work_dir)
      raise SystemExit(
          f'game-written save charName={saved_name!r} does not match expected {char_name!r}'
      )

    saved_ts = read_d2s_timestamp(saved_bytes)
    if (
        saved_bytes == staged_bytes
        or saved_bytes == base_bytes
        or saved_ts == 0
        or (base_ts != 0 and saved_ts == base_ts)
    ):
      dump_oracle_log_tails(oracle_work_dir)
      raise SystemExit(
          f'false-positive write-back detected: Game.exe did not rewrite {saved} '
          f'(base_ts={base_ts}, saved_ts={saved_ts}, unchanged_vs_staged={saved_bytes == staged_bytes}, '
          f'unchanged_vs_base={saved_bytes == base_bytes})'
      )

    os.makedirs(os.path.dirname(out), exist_ok=True)
    shutil.copyfile(saved, out)
    size = os.path.getsize(out)
    if args.keep_work:
      print('wrote', out, size, 'bytes; kept work dir', work)
    else:
      print('wrote', out, size, 'bytes')
  finally:
    if ephemeral_prefix is not None:
      wineserver = os.path.join(wine_dir, 'wineserver')
      if os.path.exists(wineserver):
        kill_env = os.environ.copy()
        kill_env['WINEPREFIX'] = ephemeral_prefix
        subprocess.run(
            [wineserver, '-k'],
            env=kill_env,
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    if not args.keep_work:
      shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
  main()
