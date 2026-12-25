# D2Game.dll `/players 1..8` Scaling (`D2Game.#10049`, `0x6FC57430`) & `NoDrop` Exponent (v1.13c)

## Summary

In Diablo II: Lord of Destruction v1.13c, `/players N` (`1..8`) is **not** parsed by `D2Game.dll`
inside the `C2S 0x15` chat handler (`0x6FCEDBB0`). Instead, `D2Client.dll` (`0x6FB20A4B`) parses
`/players` locally in Single Player / local TCP-IP games, calls **`D2Game.#10049`** (`0x6FC57430`,
`__fastcall void(int)`) directly to write the process-global **`gdwDifficultyPlayers`** at
`0x6FD31C1C`, rewrites the chat buffer to `"players set to %d"`, and transmits that plain string via
ordinary `C2S 0x15` chat.

All addresses below are verified directly against `samples/d2/D2Game.dll` (image base `0x6FC20000`)
and `samples/d2/D2Client.dll` (image base `0x6FAB0000`).

---

## 1. Global Variable `gdwDifficultyPlayers` (`0x6FD31C1C`) — Complete `.text` Xref Sweep

A full binary scan of `samples/d2/D2Game.dll`'s `.text` section finds **exactly two** references
to `0x6FD31C1C`:

| Site VA | Function | Role |
| --- | --- | --- |
| `0x6FC5743B` | `D2Game.#10049` (`0x6FC57430`, `GAME_SetDifficultyPlayers`) | Sole writer (`0 <= ecx <= 8`) |
| `0x6FC579CF` | `GAME_GetEffectivePlayerCount` (`0x6FC579A0`) | Sole reader (when `1 <= *(u8*)(pGame + 0x6A) <= 3`) |

---

## 2. Writer — `D2Game.#10049` (`0x6FC57430`, `__fastcall void(int ecx)`)

Export table verification (`samples/d2/D2Game.dll`): Export Base = `10000`, Ordinal `10049` ->
VA `0x6FC57430`.

```asm
6fc57430: 85 c9                test   ecx, ecx
6fc57432: 7c 0b                jl     0x6fc5743f
6fc57434: 83 f9 08             cmp    ecx, 0x8
6fc57437: 7f 06                jg     0x6fc5743f
6fc57439: 89 0d 1c 1c d3 6f    mov    DWORD PTR ds:0x6fd31c1c, ecx
6fc5743f: c3                   ret
```

Contract:
- Calling convention: `__fastcall` (`ecx = nPlayers`, no stack arguments).
- Silently ignores values outside `[0, 8]` (returns without modifying `[0x6FD31C1C]`).
- Default `.data` initial value of `[0x6FD31C1C]` is `0`.

---

## 3. Reader — `GAME_GetEffectivePlayerCount` (`0x6FC579A0`, `eax = pGame`)

```asm
6fc579a0: 51                   push   ecx
6fc579a1: 53                   push   ebx
6fc579a2: 57                   push   edi
6fc579a3: 8b f8                mov    edi, eax                 ; pGame
6fc579a5: 8d 44 24 08          lea    eax, [esp+0x8]
6fc579a9: 50                   push   eax                      ; &nLivingPlayers
6fc579aa: bb 10 78 c5 6f       mov    ebx, 0x6fc57810          ; callback: counts living players
6fc579af: c7 44 24 0c 00 00 00 00  mov DWORD PTR [esp+0xc], 0  ; nLivingPlayers = 0
6fc579b7: e8 54 82 0a 00       call   0x6fcffc10               ; GAME_ForEachPlayer(pGame, cb, &count)
6fc579bc: 8a 4f 6a             mov    cl, BYTE PTR [edi+0x6a]  ; bGameType (1=Closed, 2=Open/TCP, 3=SP)
6fc579bf: 84 c9                test   cl, cl
6fc579c1: 8b 54 24 08          mov    edx, DWORD PTR [esp+0x8] ; edx = nLivingPlayers
6fc579c5: 5f                   pop    edi
6fc579c6: 5b                   pop    ebx
6fc579c7: 76 0e                jbe    0x6fc579d7               ; bGameType == 0 -> ignore global
6fc579c9: 80 f9 03             cmp    cl, 0x3
6fc579cc: 77 09                ja     0x6fc579d7               ; bGameType > 3 -> ignore global
6fc579ce: a1 1c 1c d3 6f       mov    eax, ds:0x6fd31c1c       ; eax = gdwDifficultyPlayers
6fc579d3: 3b c2                cmp    eax, edx
6fc579d5: 7f 02                jg     0x6fc579d9               ; return max(nLivingPlayers, gdwDifficultyPlayers)
6fc579d7: 8b c2                mov    eax, edx
6fc579d9: 59                   pop    ecx
6fc579da: c3                   ret
```

Direct `E8 CALL` sweep of `0x6FC579A0` in `D2Game.dll` finds **exactly two** callers:
1. `0x6FCCF87B` inside `MONSTER_ComputePlayerScaleBonuses` (`0x6FCCF840`) — monster HP/XP scaling
   and `stat 100` (`monster_playercount`).
2. `0x6FC324F7` inside `ITEMS_DropFromTreasureClass` (`0x6FC324B5..0x6FC325FB`) — `NoDrop`
   reduction exponent.

---

## 4. Monster HP, XP & `stat 100` (`monster_playercount`) Scaling (`0x6FCCF840`)

`0x6FCCF840` (`edi = pGame`, `ecx = pMonster`, `esi = pOutBonus`):

```asm
6fccf872: 8a 48 4c             mov    cl, BYTE PTR [eax+0x4c]  ; MonStats.NoRatio
6fccf875: 84 c9                test   cl, cl
6fccf877: 75 2b                jne    0x6fccf8a4               ; NoRatio != 0 -> [esi+0x10] = 1, bonuses = 0
6fccf879: 8b c7                mov    eax, edi
6fccf87b: e8 20 81 f8 ff       call   0x6fc579a0               ; eax = effectivePlayers
6fccf880: 8b c8                mov    ecx, eax
6fccf882: 83 f9 01             cmp    ecx, 0x1
6fccf885: 7d 05                jge    0x6fccf88c
6fccf887: b9 01 00 00 00       mov    ecx, 0x1                 ; clamp effectivePlayers >= 1
6fccf88c: 8b c1                mov    eax, ecx
6fccf88e: e8 5d fd ff ff       call   0x6fccf5f0               ; hpBonusPct (table 0x6FD1B614)
6fccf893: 89 06                mov    DWORD PTR [esi], eax     ; out.hpBonusPct
6fccf895: 8b c1                mov    eax, ecx
6fccf897: e8 34 fd ff ff       call   0x6fccf5d0               ; xpBonusPct (table 0x6FD1B5F0)
6fccf89c: 89 46 04             mov    DWORD PTR [esi+0x4], eax ; out.xpBonusPct
6fccf89f: 89 4e 10             mov    DWORD PTR [esi+0x10], ecx ; out.playerCount -> stat 100!
```

Verified lookup tables in `.rdata`:
- `0x6FD1B614` (`0x6FCCF5F0`, HP bonus % for `N = 0..8`): `[0, 0, 50, 100, 150, 200, 250, 300, 350]` (`+50 * (N - 1)%` for `N in 1..8`; for `N >= 9`, `(N - 2) * 50`).
- `0x6FD1B5F0` (`0x6FCCF5D0`, XP bonus % for `N = 0..8`): `[0, 0, 50, 100, 150, 200, 250, 300, 350]` (`+50 * (N - 1)%` for `N in 1..8`; for `N >= 9`, `(5 * N + 130) << 1`).

Thus:
- **`/players 4`**: `hpBonusPct = +150%` (`2.5x` HP), `xpBonusPct = +150%` (`2.5x` XP), `stat 100 = 4`.
- **`/players 8`**: `hpBonusPct = +350%` (`4.5x` HP), `xpBonusPct = +350%` (`4.5x` XP), `stat 100 = 8`.

Monster initialization stores `out.playerCount` (`[esi+0x10]`) on the spawned monster as
**`stat 100` (`0x64`, `monster_playercount`)** (`src/d2kern-113c/game/regpop-spawn-113c.ts`).

---

## 5. Exact `NoDrop` Exponent Formula (`0x6FC324B5..0x6FC325FB`)

```asm
; edi = nPartiedNearby (clamped to [1, 8]; 1 in single-player / unpartied)
6fc324f5: 8b c3                mov    eax, ebx                 ; pGame
6fc324f7: e8 a4 54 02 00       call   0x6fc579a0               ; eax = effectivePlayers
6fc324fc: 2b c7                sub    eax, edi                 ; eax = effectivePlayers - partiedNearby
6fc324fe: 99                   cdq
6fc324ff: 2b c2                sub    eax, edx
6fc32501: d1 f8                sar    eax, 1                   ; trunc((effectivePlayers - partiedNearby) / 2)
6fc32503: 03 f8                add    edi, eax                 ; dropN = partiedNearby + floor((effectivePlayers - partiedNearby) / 2)

; Cap dropN by the dropping monster's spawn-time stat 100 (monster_playercount):
6fc32505: 8b 45 0c             mov    eax, DWORD PTR [ebp+0xc] ; pDropper
6fc32508: 85 c0                test   eax, eax
6fc3250a: 74 1f                je     0x6fc3252b
6fc3250c: 83 38 01             cmp    DWORD PTR [eax], 0x1     ; UNIT_MONSTER?
6fc3250f: 75 1a                jne    0x6fc3252b
6fc32511: 6a 00                push   0x0
6fc32513: 6a 64                push   0x64                     ; stat 100 (monster_playercount)
6fc32515: 50                   push   eax
6fc32516: e8 0f 7f ff ff       call   0x6fc2a42a               ; D2Common.#10519
6fc3251b: 83 f8 01             cmp    eax, 0x1
6fc3251e: 7d 05                jge    0x6fc32525
6fc32520: b8 01 00 00 00       mov    eax, 0x1
6fc32525: 3b f8                cmp    edi, eax
6fc32527: 7c 02                jl     0x6fc3252b
6fc32529: 8b f8                mov    edi, eax                 ; dropN = min(dropN, max(1, stat[100]))
```

For single-player (unpartied, `partiedNearby = 1`):

```text
dropN = 1 + floor((effectivePlayers - 1) / 2)
```

| `playersX` | `dropN` | `hpBonusPct` | `xpBonusPct` | `stat 100` |
| ---: | ---: | ---: | ---: | ---: |
| `1` | `1` | `+0%` (`1.0x`) | `+0%` (`1.0x`) | `1` |
| `2` | `1` | `+50%` (`1.5x`) | `+50%` (`1.5x`) | `2` |
| `3` | `2` | `+100%` (`2.0x`) | `+100%` (`2.0x`) | `3` |
| `4` | `2` | `+150%` (`2.5x`) | `+150%` (`2.5x`) | `4` |
| `5` | `3` | `+200%` (`3.0x`) | `+200%` (`3.0x`) | `5` |
| `6` | `3` | `+250%` (`3.5x`) | `+250%` (`3.5x`) | `6` |
| `7` | `4` | `+300%` (`4.0x`) | `+300%` (`4.0x`) | `7` |
| `8` | `4` | `+350%` (`4.5x`) | `+350%` (`4.5x`) | `8` |

When `dropN > 1` (`0x6FC3252B..0x6FC325FB`):
- `p = NoDrop / (NoDrop + ProbSum)`
- `pN = p ^ dropN` (repeated x87 `fmul`)
- `denom = 1.0 - pN` (`0x6FD1D1A0 = 1.0`, `0x6FD1D198 = 0.0`)
- If `denom > 0.0`: `effectiveNoDrop = trunc((pN / denom) * ProbSum)` (`0x6FD15724` `_ftol2`); else `0`.

---

## 6. Why `C2S 0x15` Never Parses `/players` (`0x6FCEDBB0` vs `D2Client:0x6FB20A4B`)

1. **`D2Client.dll` (`0x6FB20A4B..0x6FB20AA7`)**:
   - `0x6FB20A4B`: compares chat input prefix against `"/players"` (`0x6FB84E14`, length `8`).
   - `0x6FB20A5F..0x6FB20A75`: verifies game mode (`[0x6FBCC394]` in `{0, 1, 6, 8}`).
   - `0x6FB20A77..0x6FB20A94`: parses `atoi(text + 8)` and clamps `edi` into `[1, 8]`.
   - `0x6FB20A94..0x6FB20A96`: `mov ecx, edi; call 0x6FABD054` (IAT import of `D2Game.#10049`).
   - `0x6FB20A9B..0x6FB20AA7`: formats `"players set to %d"` (`0x6FB84E00`) into the chat buffer
     and falls through (`0x6FB20AF7`) to transmit a normal `C2S 0x15` chat packet (`chatType=0x01`).
2. **`D2Game.dll` (`0x6FCEDBB0`, `PACKET_ProcessChatOrWhisperMessage`)**:
   - Copies the chat type (`pkt[1]`), message string (`pkt[3..]`), and optional whisper target into
     an `S2C 0x26` broadcast/whisper packet (`0x6FCAB470`). It contains zero string checks for
     `"/players"` or `"players set to"`, and zero writes to `0x6FD31C1C`.

---

## 7. Headless Oracle Host & TS Kernel Alignment

- **`tools/oracle/headless/d2host-113c.c`**: accepts `--players <1..8>` (default `1`), resolves
  `D2Game.#10049`, and unconditionally invokes `p_SetDifficultyPlayers((int)playersX)` immediately
  after `p_SetInitSeed(seed)` (for `playersX == 1`, setting `[0x6FD31C1C] = 1` produces behaviorally
  identical results to the initial `.bss` `0` on both callers, preserving byte-identical K1–K6
  goldens). Appends `players=%u` after `effective_fps=%.1f` on the final `done:` line.
- **`tools/oracle/run-headless-oracle.sh`**: reads `playersX` (default `1`) from scenario JSON and
  passes `--players "$PLAYERS"`.
- **`src/server/net/d2gs-kernel-bridge-113c.ts`**: `setPlayersX(value)` writes both
  `pGame + 0x1D20` and `0x6FD31C1C`, initialized from `options.initialPlayersX` (`scenario.playersX`)
  before game ticks begin, matching `D2Game.#10049(playersX)` in `d2host-113c.exe` bit-for-bit.
