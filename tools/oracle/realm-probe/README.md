# Realm probe

A reverse-engineering oracle for the **closed-realm host path** of the unmodified 1.13c game DLLs.
It replaces the original game-server shell with a small executable that hosts `D2Game.dll` through
the realm host library (`d2server.dll`), so the realm-only code paths can be observed on the real
binaries: token check, host-supplied character save, save / leave / close callbacks, and exact
frame-tagged C2S/S2C wire streams.

Findings produced with it are written up in:

- [`kb/network/d2game-realm-host-interface-113c.md`](../../../kb/network/d2game-realm-host-interface-113c.md)
- [`kb/network/d2server-dll-host-and-patches-113c.md`](../../../kb/network/d2server-dll-host-and-patches-113c.md)

## Requirements

- The rootless oracle toolchain (`tools/oracle/setup-wine.sh`): Wine, the i686 MinGW compiler and
  the prefix template with the 1.13c install in `C:\D2`.
- `d2gs/d2server.dll` inside the 1.13c data directory (`D2_DATA_DIR`, default `~/d2-data`). It is
  not part of the retail install and is never committed to this repository.
- Run **without** `d2server.ini` (`REALM_PROBE_INI` unset) so `marsgod` patches (including the
  `0x6FD0BB55` ladder season bypass) remain disabled and stock 1.13c behavior is observed.

## Files

| File | Role |
|---|---|
| `d2gsprobe.c` | The stand-in shell. Snapshots the game DLL images, starts the host library, diffs the images, installs engine callback taps and `D2Net` IAT hooks (`#10035/#10016/#10014` C2S recv, `#10002` S2C send, `#10000` disconnect), creates a realm game, and serves clients. Writes frame-tagged `probe\probe.log` (`F=<dwGameFrame>`) and structured JSONL `probe\trace.ndjson` (`game_created`, `eng_cb`, `save_dump`, `c2s_recv`, `s2c_send`, `net_disconnect`, `shell_action`), plus sequentially numbered `probe\out-<char>-<seq>.save.bin`. |
| `nonladder_probe.inc.c` | Included by `d2gsprobe.c`. Invokes all 19 non-ladder `bGameType == 0 && bLadder == 0` plus 2 realm-only `D2Game.dll` functions under `pGame+0x18` critical section on a live native-Hell closed-realm game (`0x00102004`) and emits `probe\nonladder-branches.json`. |
| `run-realm-probe.sh` | Builds `d2gsprobe.exe` when needed and runs it in a dedicated Wine prefix. Supports `REALM_PROBE_SAVES`, `REALM_PROBE_OUT_DIR`, `REALM_PROBE_PREFIX`, `D2_ORACLE_ROOT`, and `D2_DATA_DIR`. |
| `gsclient.py` | Minimal raw D2GS client (`C2S 0x68` -> `0x6B` -> optional `--actions=<t:hex,...>` -> `0x69`), supports `--delay=<sec>` and `--out-meta=<json>`, records the compressed S2C stream. |
| `decode-s2c.ts` | Decodes a `.s2c.bin` capture into one line per packet + opcode histogram. |
| `record-realm-scenarios.ts` | Generates deterministic starter `.d2s` saves and orchestrates all Phase 1 closed-realm oracle recordings into `tests/fixtures/oracle/realm/`. |

## `d2gsprobe.exe` CLI options

Options are passed after `<seconds> <gameFlags>`:

- `seed=<u32>`: writes stock `D2Game` forced init seed `[0x6FD2E354]` before `D2GSNewEmptyGame`.
- `season=<hi>:<lo>`: sets the `FILETIME` written by live callback `+0x54` (defaults to `0:0` so
  the stack local is always deterministic).
- `playerInfo=<hi>:<lo>`: sets the `PLAYERINFO` `FILETIME` passed to `D2Game.#10035`.
- `rejectToken=<u32>`: causes `FindPlayerToken` to return `FALSE` for that token.
- `acct=<name>` / `acctmap=<char1>:<acct1>[;<char2>:<acct2>]`: maps character names to account names.
- `kick=<charName|clientId|last>[@<sec>]`: calls `D2GSRemoveClientFromGame`.
- `endall[@<sec>]`: calls `D2GSEndAllGames`.
- `chat=<target>:<type>:<color>:<senderName>:<msg>[@<sec>]`: calls `D2GSSendClientChatMessage`.
- `nlprobe[@<sec>]`: runs `nonladder_probe.inc.c` against the live closed-realm game and writes `probe\nonladder-branches.json` (used to record `tests/fixtures/oracle/realm/nonladder-branches.json`).

## Typical runs

```bash
# 1. Image diff + realm game creation dump (stock 1.13c, no d2server.ini)
tools/oracle/realm-probe/run-realm-probe.sh patch 0 0x00100004 seed=0x12345678

# 2. Record all Phase 1 deterministic realm fixtures under tests/fixtures/oracle/realm/
D2_ORACLE_ROOT=~/.local/opt/d2oracle D2_DATA_DIR=~/d2-data \
  npx tsx tools/oracle/realm-probe/record-realm-scenarios.ts

# 3. Record a single scenario
npx tsx tools/oracle/realm-probe/record-realm-scenarios.ts --only=leave-modified
```

Game flags: `0x00000004` base, `| 0x00100000` expansion, `| 0x00200000` ladder,
`| 0x00000800` hardcore, `| difficulty << 12`.

## Notes

- The probe listens on TCP 4000 inside Wine; only one instance can run at a time on a machine.
- The probe links against `d2server.dll` statically so `Storm.dll` is mapped at process start.
- Deterministic markers: `dwGameData` (`pGame+0x20`) = `0x47444154` (`'GDAT'`), `dwPlayerData` =
  `0x50524F42` (`'PROB'`), default `PLAYERINFO` = `0x01D00000:0x4D41524B` (`'MARK'`).
