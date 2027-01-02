# `D2Game.dll` / `D2Net.dll` v1.13c — Excluded Single-Player Protocol Opcodes & `S2C 0x6A` Reachability Proof

## Scope & Summary

This document gives verbatim `objdump -d -M intel` evidence against native Diablo II: Lord of Destruction v1.13c binaries (`samples/d2/D2Game.dll`, `samples/d2/D2Common.dll`, `samples/d2/D2Client.dll`, `samples/d2/D2Net.dll`) for every single-player protocol opcode remaining unreached in `F3+` zero-divergence manifest traces after Tier 2 Milestone M4, together with the live-verified reachability proof for `S2C 0x6A` (`NPCAction`) and the note on multiplayer-only exclusions.

With the five M4 `K9-LONG` OOF recordings (`k9-t2-s2c-0x8f-0x91-ping-welcome`, `k9-t2-s2c-0x62-npc-close`, `k9-t2-s2c-0x6a-block-target`, `k9-t2-s2c-0x9a-skill-proc-loc`, `k9-t2-s2c-0xa2-merc-expword`), raw manifest coverage stands at:

- **Functional C2S**: `79 / 80` SP (`81 / 82` combined) — **`79 / 79 (100.00%)`** active reachable SP C2S after excluding the 1 constant-error stub (`C2S 0x22`).
- **Observable `F3+` S2C**: `110 / 114` SP (`116 / 122` combined) — **`110 / 110 (100.00%)`** active reachable SP `F3+` S2C after excluding the 4 special-config / out-of-window opcodes (`S2C 0x16, 0x7B, 0x06, 0xAF`).

| Dir | Opcode | Classification | Authoritative VA(s) | Status |
|---|---|---|---|---|
| C2S | `0x22` | `CONSTANT_ERROR_STUB` | `D2Game:0x6FD1A188 -> 0x6FCED4F0` | Excluded — handler can never return `0` (always returns `3` or nonzero validator code) |
| S2C | `0x16` | `SPECIAL_CONFIG` | `D2Game:0x6FC4D4B1` (`Storm.#423`), `0x6FC4D545 -> 0x6FC4C060 -> 0x6FCAA2A0` | Excluded from default-registry manifest; probe-verified (36 packets in `probes/playerpos-town-walk.dll-trace.ndjson.gz`) |
| S2C | `0x7B` | `OUT_OF_WINDOW` (SP `F3+`) | `D2Game:0x6FCEB0CD -> 0x6FC4E3B7 -> 0x6FC6BE7A -> 0x6FCAA980` | Excluded from SP `F3+` (emitted solely during `C2S 0x6B` EnterGame = `F2` join burst; dead callers `0x6FC6BF20`/`0x6FC6C050`; already ported in TS bridge) |
| S2C | `0x06` | `OUT_OF_WINDOW` (teardown) | `D2Game:0x6FC4DD18`, `0x6FC4D8F2` (Export `#10006`), `0x6FC72758..8C`; dead `0x6FCAA4A0` | Excluded from active `F3+` (emitted solely on disconnect / LeaveGame / shutdown / `>0x708`s kick) |
| S2C | `0xAF` | `OUT_OF_WINDOW` (pre-F1) | `D2Net:0x6FBF6556`, `0x6FBF6575`, `0x6FBF75B0` (`-> #10002`); `0` emitters in `D2Game.dll` | Excluded from `F3+` (pre-`F1` TCP compression negotiation) |
| S2C | `0x6A` | **REACHABLE — RECORDED** | `D2Game:0x6FCAF070 -> 0x6FC5AFD8 -> 0x6FCFD0D4` + `0x6FC4921B -> D2Common.#11129 (0x6FD80E80)` -> `0x6FD13978 -> 0x6FCAC160` | **NOT excluded** — proved reachable and captured 0-div (`k9-t2-s2c-0x6a-block-target`, F350 `6a1f00000012000100000000`) |
| S2C | `0x10`, `0x5C` | MP-only (out of SP scope) | Already partitioned in `MULTIPLAYER_ONLY_S2C_OPCODES_113C` | Out of single-player scope |

---

## 1. `C2S 0x22` — `CONSTANT_ERROR_STUB` (Excluded)

### Dispatch Table Entry

`D2Game.dll` gameplay C2S dispatch table `0x6FD1A078` (`8`-byte entries `{ pfnHandler, bFlag }`):

```text
0x6FD1A078[0x22] @ 0x6FD1A188: { fn = 0x6FCED4F0, flag = 1 }
```

### Handler Disassembly (`D2Game:0x6FCED4F0`)

```asm
; ecx = pGame, edx = pPlayer, [esp+0x4] = pPacket, [esp+0x8] = nPacketLen (callee-pop 8)
6fced4f0:  8b c1                 mov    eax,ecx
6fced4f2:  83 7c 24 08 05        cmp    DWORD PTR [esp+0x8],0x5
6fced4f7:  74 08                 je     0x6fced501
6fced4f9:  b8 03 00 00 00        mov    eax,0x3
6fced4fe:  c2 08 00              ret    0x8
6fced501:  8b 4c 24 04           mov    ecx,DWORD PTR [esp+0x4]
6fced505:  8b 49 01              mov    ecx,DWORD PTR [ecx+0x1]   ; dwItemGuid
6fced508:  57                    push   edi
6fced509:  8b fa                 mov    edi,edx                   ; pPlayer
6fced50b:  e8 10 f9 ff ff        call   0x6fcece20                ; validate item in player inv/cursor
6fced510:  85 c0                 test   eax,eax
6fced512:  5f                    pop    edi
6fced513:  75 0b                 jne    0x6fced520                ; nonzero -> returns validator error (1)
6fced515:  8b 44 24 08           mov    eax,DWORD PTR [esp+0x8]   ; guaranteed == 5 (from 0x6fced4f2)
6fced519:  f7 d8                 neg    eax                       ; CF = 1 (since 5 != 0)
6fced51b:  1b c0                 sbb    eax,eax                   ; eax = 0xffffffff
6fced51d:  83 e0 03              and    eax,0x3                   ; eax = 3
6fced520:  c2 08 00              ret    0x8
```

Sub-validator `D2Game:0x6FCECE20` performs only read-only hash-table lookup (`pGame + 0x1720 + (dwItemGuid & 0x7F)*4`), `D2Common.#10391` (`0x6FC2AB26`, inventory membership), and `D2Common.#11017` (`0x6FC2A6A6`, cursor item), returning `0` if owned or `1` otherwise:

```asm
6fcece63:  b8 01 00 00 00        mov    eax,0x1
6fcece68:  5e                    pop    esi
6fcece69:  c3                    ret
6fcece6a:  8b 47 60              mov    eax,DWORD PTR [edi+0x60]
6fcece6d:  56                    push   esi
6fcece6e:  50                    push   eax
6fcece6f:  e8 b2 dc f3 ff        call   0x6fc2ab26                ; D2Common.#10391
6fcece74:  85 c0                 test   eax,eax
6fcece76:  74 04                 je     0x6fcece7c
6fcece78:  33 c0                 xor    eax,eax
6fcece7a:  5e                    pop    esi
6fcece7b:  c3                    ret
6fcece7c:  8b 4f 60              mov    ecx,DWORD PTR [edi+0x60]
6fcece7f:  51                    push   ecx
6fcece80:  e8 21 d8 f3 ff        call   0x6fc2a6a6                ; D2Common.#11017
6fcece85:  33 d2                 xor    edx,edx
6fcece87:  3b c6                 cmp    eax,esi
6fcece89:  0f 95 c2              setne  dl
6fcece8c:  5e                    pop    esi
6fcece8d:  8b c2                 mov    eax,edx
6fcece8f:  c3                    ret
```

Because `0x6FCED4F0` has only three exits and **every exit returns a nonzero error code** (`3` when `len != 5`, `1` when `0x6FCECE20 != 0`, and `neg(5); sbb; and 3 == 3` when `0x6FCECE20 == 0` — note `0x6FCED4F0` never calls any state-mutating function or packet sender; the historical server-side action was stubbed out to return an error/disconnect code `3`!), there is **no input** for which `0x6FCED4F0` returns `0` (accept).

### Closure on Dead-Player Dispatch Short-Circuit (`D2Game:0x6FCEC550`)

In the outer C2S dispatcher `D2Game:0x6FCEC550`, opcodes in `0x14..0x66` index the state-guard table `0x6FCEC68C[opcode - 0x14]`. For `0x22`, `0x6FCEC68C[0x0E] == 3`, routing to `0x6FCEC5DD`:

```asm
6fcec580:  8d 47 ec              lea    eax,[edi-0x14]
6fcec583:  83 f8 52              cmp    eax,0x52
6fcec586:  77 55                 ja     0x6fcec5dd
6fcec588:  0f b6 80 8c c6 ce 6f  movzx  eax,BYTE PTR [eax+0x6fcec68c] ; [0x0e] = 3
6fcec58f:  ff 24 85 7c c6 ce 6f  jmp    DWORD PTR [eax*4+0x6fcec67c]  ; -> 0x6fcec5dd
...
6fcec5dd:  6a 36                 push   0x36                          ; STATE_PLAYERBODY
6fcec5df:  56                    push   esi                           ; pPlayer
6fcec5e0:  e8 a9 e0 f3 ff        call   0x6fc2a68e                    ; D2Common.#10494
6fcec5e5:  85 c0                 test   eax,eax
6fcec5e7:  75 17                 jne    0x6fcec600
6fcec5e9:  85 f6                 test   esi,esi
6fcec5eb:  74 13                 je     0x6fcec600
6fcec5ed:  8b 46 10              mov    eax,DWORD PTR [esi+0x10]      ; dwAnimMode
6fcec5f0:  85 c0                 test   eax,eax                       ; PLRMODE_DEATH (0)
6fcec5f2:  74 0c                 je     0x6fcec600
6fcec5f4:  83 f8 11              cmp    eax,0x11                      ; PLRMODE_DEAD (17)
6fcec5f7:  74 07                 je     0x6fcec600
6fcec5f9:  b8 01 00 00 00        mov    eax,0x1
6fcec5fe:  eb 02                 jmp    0x6fcec602
6fcec600:  33 c0                 xor    eax,eax
...
6fcec60b:  85 c0                 test   eax,eax
6fcec60d:  75 5b                 jne    0x6fcec66a                    ; drop silently while dead
...
6fcec66a:  5f                    pop    edi
6fcec66b:  33 c0                 xor    eax,eax                       ; returns 0 WITHOUT calling handler
6fcec66d:  5d                    pop    ebp
6fcec66e:  c2 08 00              ret    0x8
```

Sending `C2S 0x22` while dead only hits this generic silent-drop guard before `0x6FCED4F0` is ever invoked; it does not execute or accept `C2S 0x22`. Thus `C2S 0x22` is strictly a `CONSTANT_ERROR_STUB`.

---

## 2. `S2C 0x16` (`Relator1` / `PlayerPos` Debug Broadcast) — `SPECIAL_CONFIG` (Excluded)

### Sole Emitter & Call Chain

1. **Emitter `D2Game:0x6FCAA2A0`** (writes `[0x16, wLen:u16 = 9*nCount+13, bCount:u8, entries[nCount]*9]` directly into `[pClient+0x1B8]` send chunk):
   ```asm
   6fcaa2a0:  51                    push   ecx
   6fcaa2a1:  8b 82 bc 03 00 00     mov    eax,DWORD PTR [edx+0x3bc]     ; nCount
   6fcaa2a7:  85 c0                 test   eax,eax
   6fcaa2a9:  74 63                 je     0x6fcaa30e
   ...
   6fcaa2b9:  8d 7c c0 0d           lea    edi,[eax+eax*8+0xd]           ; 9*nCount + 13
   6fcaa2bd:  c6 01 16              mov    BYTE PTR [ecx],0x16
   6fcaa2c0:  88 41 03              mov    BYTE PTR [ecx+0x3],al
   6fcaa2c3:  66 89 79 01           mov    WORD PTR [ecx+0x1],di
   ```
2. **Sole reference to `0x6FCAA2A0`**: tail-call in `D2Game:0x6FC4C060` at `0x6FC4C0DD`:
   ```asm
   6fc4c0dd:  e9 be e1 05 00        jmp    0x6fcaa2a0
   ```
3. **Sole caller of `0x6FC4C060`**: `D2Game:0x6FC4D54F` inside client-flush `0x6FC4D500`, strictly gated on global `DWORD PTR [0x6FD31C38] != 0`:
   ```asm
   6fc4d539:  39 5c 24 14           cmp    DWORD PTR [esp+0x14],ebx      ; ebx = 0
   6fc4d53d:  74 1a                 je     0x6fc4d559
   6fc4d53f:  83 7e 04 04           cmp    DWORD PTR [esi+0x4],0x4       ; client state IN_GAME
   6fc4d543:  75 14                 jne    0x6fc4d559
   6fc4d545:  39 1d 38 1c d3 6f     cmp    DWORD PTR ds:0x6fd31c38,ebx   ; gdwPlayerPosEnabled
   6fc4d54b:  74 07                 je     0x6fc4d554
   6fc4d54d:  8b c6                 mov    eax,esi
   6fc4d54f:  e8 0c eb ff ff        call   0x6fc4c060
   ```
4. **Sole other reference to `0x6FD31C38` in the entire `D2Game.dll` binary** (verified: exactly `2` binary `u32` occurrences total, `0x6FC4D4B1` and `0x6FC4D545`): server startup `0x6FC4D4B0` calls `0x6FC2A29E` (`IAT 0x6FD18D2C -> Storm.dll!#423`, `SRegLoadValue`) with key `0x6FD1CDC0 = "Diablo II"`, value `0x6FD1CDCC = "PlayerPos"`, flags `0`, output `&[0x6FD31C38]` (`.bss` default `0`):
   ```asm
   6fc4d4b0:  57                    push   edi
   6fc4d4b1:  68 38 1c d3 6f        push   0x6fd31c38                    ; &gdwPlayerPosEnabled
   6fc4d4b6:  6a 00                 push   0x0
   6fc4d4b8:  68 cc cd d1 6f        push   0x6fd1cdcc                    ; "PlayerPos"
   6fc4d4bd:  68 c0 cd d1 6f        push   0x6fd1cdc0                    ; "Diablo II"
   6fc4d4c2:  e8 d7 cd fd ff        call   0x6fc2a29e                    ; Storm.dll!#423
   ```

### Dedicated Non-Default Probe Evidence

Under default Diablo II v1.13c registry configuration (`PlayerPos` absent / `0`), `S2C 0x16` can never be emitted. With `HKCU\Software\Blizzard Entertainment\Diablo II\PlayerPos = 1`, `S2C 0x16` is already probe-verified in `tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz` (**36 packets** observed; first at F11 `s2cPost`: `16160001000100000087174513000000000000000000`, `wLen = 0x0016 = 22 = 9*1 + 13`).

---

## 3. `S2C 0x7B` (`AssignSkillHotkey`) — `OUT_OF_WINDOW` in SP `F3+` (Excluded)

### Sole Emitter & Exhaustive Call Graph

1. **Sole emitter `D2Game:0x6FCAA980`** (8-byte packet `[0x7B, bSlot, wSkillAndLeftBit, dwItemGuid]`):
   ```asm
   6fcaa980:  83 ec 08              sub    esp,0x8
   6fcaa983:  25 ff 0f 00 00        and    eax,0xfff
   6fcaa988:  66 89 44 24 02        mov    WORD PTR [esp+0x2],ax
   6fcaa98d:  8b 44 24 10           mov    eax,DWORD PTR [esp+0x10]
   6fcaa991:  85 c0                 test   eax,eax
   6fcaa993:  c6 04 24 7b           mov    BYTE PTR [esp],0x7b
   6fcaa997:  88 4c 24 01           mov    BYTE PTR [esp+0x1],cl
   6fcaa99b:  89 54 24 04           mov    DWORD PTR [esp+0x4],edx
   6fcaa99f:  74 05                 je     0x6fcaa9a6
   6fcaa9a1:  80 4c 24 03 80        or     BYTE PTR [esp+0x3],0x80
   6fcaa9a6:  6a 08                 push   0x8
   6fcaa9a8:  8d 44 24 04           lea    eax,[esp+0x4]
   6fcaa9ac:  50                    push   eax
   6fcaa9ad:  8b 44 24 14           mov    eax,DWORD PTR [esp+0x14]
   6fcaa9b1:  e8 2a fa ff ff        call   0x6fcaa3e0
   ```
2. **Sole caller of `0x6FCAA980`**: `D2Game:0x6FC6BE7A` inside `0x6FC6BCC0` (client join-burst player-load sync, looping `ebx = 0..15` over `[pClient + 0x3DC + slot*8]`):
   ```asm
   6fc6be6f:  0f b6 55 02           movzx  edx,BYTE PTR [ebp+0x2]        ; bLeft
   6fc6be73:  52                    push   edx
   6fc6be74:  8b 55 04              mov    edx,DWORD PTR [ebp+0x4]       ; dwItemGuid
   6fc6be77:  56                    push   esi                           ; pClient
   6fc6be78:  8a cb                 mov    cl,bl                         ; bSlot
   6fc6be7a:  e8 01 eb 03 00        call   0x6fcaa980
   6fc6be7f:  43                    inc    ebx
   6fc6be80:  83 c5 08              add    ebp,0x8
   6fc6be83:  83 fb 10              cmp    ebx,0x10
   6fc6be86:  7c c9                 jl     0x6fc6be51
   ```
3. **All 3 callers of `0x6FC6BCC0` in `D2Game.dll`**:
   - **`0x6FC4E3B7`** in `0x6FC4E360`, whose sole caller is **`0x6FCEB0CD`** — Queue-0 `C2S 0x6B` (`EnterGame`), which requires client state `== 1` (`push 1; call 0x6FC69930`) and runs exclusively during the initial **`F2` join burst** in single-player:
     ```asm
     6fceb0ba:  6a 01                 push   0x1
     6fceb0bc:  8b f3                 mov    esi,ebx
     6fceb0be:  e8 6d e8 f7 ff        call   0x6fc69930
     6fceb0c3:  85 c0                 test   eax,eax
     6fceb0c5:  0f 84 86 00 00 00     je     0x6fceb151
     6fceb0cb:  8b c3                 mov    eax,ebx
     6fceb0cd:  e8 8e 32 f6 ff        call   0x6fc4e360
     ...
     6fc4e3b7:  e8 04 d9 01 00        call   0x6fc6bcc0
     ```
   - **`0x6FC6C01A`** (inside `0x6FC6BF20`) and **`0x6FC6C125`** (inside `0x6FC6C050`): **both functions are dead/unreferenced** — `0` assembly callers, `0` binary `u32` occurrences in `D2Game.dll`, and neither RVA (`0x4BF20`, `0x4C050`) is present in the `D2Game.dll` export table.
4. **`C2S 0x51` (`SetSkillHotkey`) never emits `S2C 0x7B`**: `0x6FD1A078[0x51] @ 0x6FD1A300 = { fn = 0x6FCEBC70, flag = 0 }` validates `len == 9`, slot `0..15`, and skill ID, then calls `0x6FC57890` (`0x6FCEBCD1`) and returns. `0x6FC57890` only writes `[pClient + slot*8 + 0x3DC..0x3E3]` for future `.d2s` save persistence:
   ```asm
   6fc578b7:  66 89 8c f0 dc 03 00 00  mov  WORD PTR  [eax+esi*8+0x3dc],cx  ; wSkillId
   6fc578c3:  88 94 f0 de 03 00 00     mov  BYTE PTR  [eax+esi*8+0x3de],dl  ; bLeft
   6fc578ca:  89 8c f0 e0 03 00 00     mov  DWORD PTR [eax+esi*8+0x3e0],ecx ; dwItemGuid
   6fc578d1:  b8 01 00 00 00           mov  eax,0x1
   6fc578d6:  c2 0c 00                 ret  0xc
   ```

### Implementation Note & Why Other `F2` Join Opcodes Appear in `F3+` Metrics

- `S2C 0x7B` **is already ported** in the TypeScript server bridge at `src/server-host/d2gs-kernel-bridge-113c.ts:5798-5814` (iterating slots `0..15` at `[pClient + 0x3DC + slot*8]`, building the exact 8-byte `0x7B` frame during `F2` join).
- Other join-burst-only opcodes (`0x00, 0x01, 0x02, 0x0B, 0x5E, 0x5F, 0x7E, 0x94`) appear in the manifest `F3+` metric only because 4 multiplayer recordings (`k9-mp-chat-whisper-quest-share`, `k9-mp-hostile-pvp-ear`, `k9-mp-party-xp-loot-tp`, `k9-mp-trade-window`) join Client 2 mid-game at `F >= 3` (`s2cPreByClient['2']`), and those Client-2 `.d2s` fixtures have `boundHotkeys = 0` (`0xFFFF` in all 16 slots). In single-player, the sole client enters exclusively at `F2`, so `S2C 0x7B` is strictly `OUT_OF_WINDOW` for SP `F3+` (and outside `KNOWN_DLL_PRE_OPCODES` because SP manifest saves enforce `boundHotkeys = 0`).

---

## 4. `S2C 0x06` (`GameLogoutSuccess`) — `OUT_OF_WINDOW` (Teardown, Excluded)

Exhaustive scan of all 1-byte `0x06` packet emitters in `D2Game.dll` (`0x6FCAA3E0` client queue and `0x6FC2A35E` -> `IAT 0x6FD18B64` = `D2Net.dll!#10002` direct send) yields exactly **4 sites**, all disconnect/teardown or dead:

1. **`D2Game:0x6FC4DD18` inside `0x6FC4DC70` (LeaveGame / client disconnect teardown)** — queues `0x05`, flushes (`0x6FC4D790`), queues `0x06`, sends `0xB0` on Queue 0 via `D2Net.#10002`, and calls `0x6FC4D500` to flush before removing the client:
   ```asm
   6fc4dd00:  c6 44 24 44 05        mov    BYTE PTR [esp+0x44],0x5
   6fc4dd05:  e8 d6 c6 05 00        call   0x6fcaa3e0
   6fc4dd0a:  e8 81 fa ff ff        call   0x6fc4d790
   6fc4dd0f:  6a 01                 push   0x1
   ...
   6fc4dd18:  c6 44 24 44 06        mov    BYTE PTR [esp+0x44],0x6
   6fc4dd1d:  e8 be c6 05 00        call   0x6fcaa3e0
   ...
   6fc4dd2c:  c6 44 24 4c b0        mov    BYTE PTR [esp+0x4c],0xb0
   6fc4dd31:  e8 28 c6 fd ff        call   0x6fc2a35e                    ; D2Net.dll!#10002 (q0)
   6fc4dd3b:  e8 c0 f7 ff ff        call   0x6fc4d500
   ```
   All 4 callers of `0x6FC4DC70`: `0x6FCEB09E` (Queue-0 `C2S 0x69` `LeaveGame`, gated on client state `4`) and `0x6FC4E18D`, `0x6FC4E1BD`, `0x6FC4E1CF` (server disconnect/removal loop).

2. **`D2Game:0x6FC4D8F2` inside `0x6FC4D820` (`D2Game.dll` Export `#10006`, RVA `0x0002D820`, `0` internal callers / `0` binary `u32` refs — global game-server shutdown)**: saves each client, flushes, sends `0x06` directly on Queue 1 via `D2Net.#10002`, and calls `0x6FC6B7F0` (remove client):
   ```asm
   6fc4d8ef:  52                    push   edx                           ; dwClientId
   6fc4d8f0:  6a 01                 push   0x1                           ; queue 1
   6fc4d8f2:  c6 44 24 23 06        mov    BYTE PTR [esp+0x23],0x6
   6fc4d8f7:  e8 62 ca fd ff        call   0x6fc2a35e                    ; D2Net.dll!#10002
   6fc4d902:  e8 e9 de 01 00        call   0x6fc6b7f0                    ; remove client
   ```

3. **`D2Game:0x6FC72758..0x6FC7278C` inside `0x6FC726F0` (sole caller `0x6FC72A18`, server-shutdown / `>0x708`s forced kick)**: reads current time via `0x6FC2A2F2` (`Fog.dll!#10055`), fires only when `[pGame+0x1DC4] == 1` (shutdown flag) or `now - [pGame+0x1DC4] > 0x708` (`1800` seconds = 30 min shutdown deadline), sends `0xB0` (q0) + `0x06` (q1) via `D2Net.#10002`, then immediately removes the client (`0x6FC6B7F0`):
   ```asm
   6fc72735:  e8 b8 7b fb ff        call   0x6fc2a2f2                    ; Fog.dll!#10055
   6fc7273a:  8b 8f c4 1d 00 00     mov    ecx,DWORD PTR [edi+0x1dc4]
   6fc72740:  83 f9 01              cmp    ecx,0x1
   6fc72743:  74 09                 je     0x6fc7274e
   6fc72745:  2b c1                 sub    eax,ecx
   6fc72747:  3d 08 07 00 00        cmp    eax,0x708                     ; 1800s
   6fc7274c:  76 68                 jbe    0x6fc727b6
   ...
   6fc72758:  b3 06                 mov    bl,0x6
   ...
   6fc72772:  c6 44 24 23 b0        mov    BYTE PTR [esp+0x23],0xb0
   6fc72777:  e8 e2 7b fb ff        call   0x6fc2a35e                    ; D2Net.dll!#10002 (q0)
   ...
   6fc72786:  6a 01                 push   0x1
   6fc72788:  88 5c 24 23           mov    BYTE PTR [esp+0x23],bl        ; 0x06
   6fc7278c:  e8 cd 7b fb ff        call   0x6fc2a35e                    ; D2Net.dll!#10002 (q1)
   6fc72796:  e8 55 90 ff ff        call   0x6fc6b7f0                    ; remove client
   ```

4. **`D2Game:0x6FCAA4A0..0x6FCAA4B6` (dead helper)**: writes `0x06` at `0x6FCAA4AB` and calls `D2Net.#10002`, with `0` assembly callers, `0` binary `u32` occurrences in `D2Game.dll`, and RVA `0x8A4A0` absent from the export table.

Every live path terminates the client session, so `S2C 0x06` cannot occur inside an active single-player `F3+` lockstep gameplay window.

---

## 5. `S2C 0xAF` (`CompressionHandshake`) — `OUT_OF_WINDOW` (Pre-F1, Excluded)

- **`D2Game.dll` has `0` emitters**: exhaustive scan of `D2Game.dll.asm` finds zero `BYTE PTR ..., 0xaf` writes and zero immediate `0xaf` opcode loads across all packet-builder and session functions (`0x6FCAA..0x6FCAE`, `0x6FC4D..0x6FC4E`, `0x6FC6A..0x6FC6B`, `0x6FC72`, `0x6FCEB`).
- **`D2Net.dll` emits `S2C 0xAF` exclusively** at 3 pre-`F1` transport-handshake sites calling `0x6FBF63E0` (`D2Net.dll` Export `#10002`, RVA `0x000063E0`, Queue 0):

```asm
; Site 1 — D2Net:0x6FBF6548..0x6FBF6556 (2B: [0xAF, 0x00])
6fbf654c:  c6 44 24 10 af        mov    BYTE PTR [esp+0x10],0xaf
6fbf6551:  c6 44 24 11 00        mov    BYTE PTR [esp+0x11],0x0
6fbf6556:  e8 85 fe ff ff        call   0x6fbf63e0                    ; D2Net.#10002

; Site 2 — D2Net:0x6FBF6560..0x6FBF6575 (2B: [0xAF, 0x01])
6fbf656b:  c6 44 24 10 af        mov    BYTE PTR [esp+0x10],0xaf
6fbf6570:  c6 44 24 11 01        mov    BYTE PTR [esp+0x11],0x1
6fbf6575:  e8 66 fe ff ff        call   0x6fbf63e0                    ; D2Net.#10002

; Site 3 — D2Net:0x6FBF75A1..0x6FBF75B0 (2B: [0xAF, 0x00])
6fbf75a6:  c6 44 24 14 af        mov    BYTE PTR [esp+0x14],0xaf
6fbf75ab:  c6 44 24 15 00        mov    BYTE PTR [esp+0x15],0x0
6fbf75b0:  e8 2b ee ff ff        call   0x6fbf63e0                    ; D2Net.#10002
```

Because `S2C 0xAF` is transmitted by `D2Net.dll` during initial TCP connection negotiation prior to `D2Game.dll` game-frame execution (`F1`), it is strictly `OUT_OF_WINDOW` for `F3+` traces.

---

## 6. `S2C 0x6A` (`NPCAction`, 12B) — **PROVED REACHABLE & CAPTURED** (Correction to Prior Assumption)

Earlier static analysis checked only `D2Common:0x6FD8504A` (`D2Common.#10336`, `PATH_SetTargetUnit`) as the sole non-zero writer to `[pDynamicPath + 0x58]` (`pTargetUnit`) and therefore hypothesized `S2C 0x6A` to be unreachable. Direct exhaustive audit of `D2Common.dll` and `D2Game.dll` caught a **second imported non-zero writer**, **`D2Common.#11129` (`0x6FD80E80`, `UNITS_SetTargetUnitForDynamicUnit`)**, and proved `S2C 0x6A` is **genuinely reachable in normal single-player Diablo II v1.13c** without cheats or multiplayer.

### 6.1 Complete `0x6FD1A718` Mode-Sync Table & Sole Emitter (`0x6FD13978 -> 0x6FCAC160`)

`D2Game:0x6FD135C0` indexes `0x6FD1A718[dwAnimMode]` (`16 × 6` `u32` rows: `[f00_allowTarget, f04_useLastPt, f08_isMove, f0C_isActionPos, f10_actNoTgt, f14_actTgt]`):

| Mode | Name | `f00` | `f04` | `f08` | `f0C` | `f10` | `f14` | Switch (`0x6FD13A24`) |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 0 | `DT` (Death) | `0` | `1` | `0` | `0` | `0x08` | `0x08` | `0` (`0x6FD137E2`) |
| 1 | `NU` (Neutral) | `0` | `0` | `0` | `0` | `0x07` | `0x07` | `5` (`0x6FD13865`) |
| 2 | `WL` (Walk) | `1` | `1` | `1` | `0` | `0x01` | `0x00` | `5` (`0x6FD13865`) |
| 3 | `GH` (GetHit) | `0` | `0` | `0` | `0` | `0x06` | `0x06` | `1` (`0x6FD13829`) |
| 4 | `A1` | `1` | `1` | `0` | `1` | `0x0B` | `0x0A` | `5` (`0x6FD13865`) |
| 5 | `A2` | `1` | `1` | `0` | `1` | `0x11` | `0x10` | `5` (`0x6FD13865`) |
| **6** | **`BL` (Block)** | **`1`** | **`1`** | **`0`** | **`0`** | **`0x12`** | **`0x12`** | **`2` (`0x6FD13775`)** |
| 7 | `SC` | `1` | `1` | `0` | `1` | `0x04` | `0x05` | `5` (`0x6FD13865`) |
| 8 | `S1` | `1` | `1` | `0` | `1` | `0x0C` | `0x0D` | `5` (`0x6FD13865`) |
| 9 | `S2` | `1` | `1` | `0` | `1` | `0x0E` | `0x0F` | `5` (`0x6FD13865`) |
| 10 | `S3` | `1` | `1` | `0` | `1` | `0x1A` | `0x1B` | `5` (`0x6FD13865`) |
| 11 | `S4` | `1` | `1` | `0` | `1` | `0x1C` | `0x1D` | `5` (`0x6FD13865`) |
| 12 | `DD` (Dead) | `0` | `0` | `0` | `0` | `0x09` | `0x09` | `3` (`0x6FD137F8`) |
| 13 | `KB` (Knockback) | `0` | `1` | `1` | `0` | `0x14` | `0x14` | `4` (`0x6FD13807`) |
| 14 | `SQ` (Sequence) | `1` | `1` | `0` | `1` | `0x0C` | `0x0D` | early `0x6FD139F5` |
| 15 | `RN` (Run) | `1` | `1` | `1` | `0` | `0x17` | `0x18` | `5` (`0x6FD13865`) |

Mode `6` (`MONMODE_BLOCK`) is indeed the unique row with `f00=1, f08=0, f0C=0`. When `0x6FD135C0` runs (from `0x6FD13A40 @ 0x6FD13B1F` when `[pMon+0xC4] & 1` end-of-frame, or `0x6FC9B0A0 @ 0x6FC9B464` on room sync) with `dwAnimMode == 6` and a live valid `pTargetUnit` in the client's room:

```asm
6fd13642:  e8 59 d1 fe ff        call   0x6fd007a0        ; validates (dwTargetType, dwTargetId) == pTargetUnit
6fd1364b:  e8 48 6f f1 ff        call   0x6fc2a598        ; D2Common.#10392 PATH_GetTargetUnit
...
6fd136c4:  85 f6                 test   esi,esi           ; pTargetUnit != 0
6fd136db:  c7 44 24 1c 68 00 00 00  mov DWORD PTR [esp+0x1c],0x68
...
6fd13775:  ...                                            ; switch case 2 (mode 6), f08=0, f0C=0 -> 0x6fd13963
6fd13963:  83 f8 68              cmp    eax,0x68
6fd13969:  75 1e                 jne    0x6fd13989        ; otherwise emits S2C 0x69
6fd13978:  b1 6a                 mov    cl,0x6a
6fd1397a:  e8 e1 87 f9 ff        call   0x6fcac160        ; sole caller of 0x6FCAC160
```

**Zero uninitialized padding bytes**: `0x6FCAC160` explicitly zero-initializes all 12 stack bytes before filling `[0x6A, dwMonGuid:u32, bAction:u8, bTargetType:u8, dwTargetGuid:u32, bDir:u8]`:

```asm
6fcac160:  83 ec 0c              sub    esp,0xc
6fcac163:  33 c0                 xor    eax,eax
6fcac165:  89 04 24              mov    DWORD PTR [esp],eax
6fcac168:  89 44 24 04           mov    DWORD PTR [esp+0x4],eax
6fcac16c:  89 44 24 08           mov    DWORD PTR [esp+0x8],eax
...
6fcac18f:  6a 0c                 push   0xc
6fcac1a2:  e8 39 e2 ff ff        call   0x6fcaa3e0
```

(`D2Client.dll` table `0x6FB8DE60[0x6A] @ 0x6FB8E358` registers `{ fn = 0x6FB5C520, size = 12 }`, where `0x6FB5C520` is a single `ret`.)

### 6.2 Why `S2C 0x6A` Is Reachable: `D2Common.#11129` + `0x6FCAF070` Frame Phase Ordering

1. **Block entry (`SUNITDMG_ExecuteEvents`, `D2Game:0x6FCFCF20`)** — *(note: `kb/combat/d2game-monster-block-mode6-target-6fcfd0d4-113c.md` previously cited `0x6FCFCF50`, which is mid-instruction of `6fcfcf4f: test ebx, ebx`; the true function entry after `int3` padding at `0x6FCFCF1C..1F` is `0x6FCFCF20`)* — enters mode `6` at `0x6FCFD0D4` via `0x6FC95070` + `0x6FC95E10`, setting `dwAnimMode = 6`, `dwFlags |= 1`, and clearing `[pPath+0x58] = 0` via `0x6FC95EDB -> 0x6FC2AB2C` (`D2Common.#10286`, `0x6FD849D0`). On a ranged arrow/missile hit, `0x6FC5AF4E..0x6FC5AFD8` sets `RESULTFLAG_BLOCK (0x10)` and invokes `0x6FCFCF20` **immediately during Missile event processing**.
2. **`D2Common.#11129` (`0x6FD80E80`, imported by `D2Game` at `IAT 0x6FD18874 -> thunk 0x6FC2ACD0`, 33 call sites)** writes `pTargetUnit`, `dwTargetType`, and `dwTargetId` directly onto `[pUnit+0x2C]` without modifying `dwAnimMode`:
   ```asm
   6fd80ebe:  8b 41 2c              mov    eax,DWORD PTR [ecx+0x2c]      ; pDynamicPath
   6fd80ec1:  8b 4c 24 08           mov    ecx,DWORD PTR [esp+0x8]       ; pTargetUnit
   6fd80ec5:  85 c9                 test   ecx,ecx
   6fd80ec7:  89 48 58              mov    DWORD PTR [eax+0x58],ecx      ; pTargetUnit
   6fd80eca:  74 0b                 je     0x6fd80ed7
   6fd80ecc:  8b 11                 mov    edx,DWORD PTR [ecx]
   6fd80ece:  89 50 5c              mov    DWORD PTR [eax+0x5c],edx      ; dwTargetType
   6fd80ed1:  8b 49 0c              mov    ecx,DWORD PTR [ecx+0xc]
   6fd80ed4:  89 48 60              mov    DWORD PTR [eax+0x60],ecx      ; dwTargetId
   6fd80ed7:  c2 08 00              ret    0x8
   ```
   *(For completeness, `D2Common:0x6FD80E20` `#10420` also writes `[eax+0x58]` at `0x6FD80E62` but is not imported by `D2Game.dll`.)*
3. **External callers of `0x6FC2ACD0` that accept `dwAnimMode == 6` and do NOT change mode**:
   - **Barbarian `Taunt` (`Skill #137`, `D2Game:0x6FC49000 @ 0x6FC4921B`)**: target filter `0x6FC47130` accepts any alive non-boss monster (including `mode == 6`), applies the curse state without changing mode, reschedules AI event type `2` for `frame + 1` (`0x6FC4920A..10`), and calls `0x6FC2ACD0(pMonster, pPlayer)` (`0x6FC4921B`).
   - **`MONAI_ApplyTauntOrAttractTarget` (`D2Game:0x6FCD2120 @ 0x6FCD2266`)**: checks only `mode != 0 && mode != 12` (`0x6FCD2159..64`), applies Terror state `0x38`, calls `0x6FC2ACD0(pMonster, pSource)`, and reschedules AI event type `2` for `frame + 1` (called from `0x6FC5E887` Grim Ward, `0x6FC5EBE8` Howl, and `0x6FCCF350` on-hit flee).
4. **Same-frame phase ordering (`D2Game:0x6FCAF070`, `EVENT_ProcessEvents`, called from `0x6FC4E0D5` before client sync `0x6FC4E0DB`)**:
   ```asm
   6fcaf094 / 6fcaf0a8:  call 0x6fcae9a0   ; Phase 1: MISSILE events (arrow block -> mode=6, dwFlags|=1, pTarget=0)
   6fcaf0b6 / 6fcaf0c7:  call 0x6fcaecc0   ; Phase 2: PLAYER  events (Barbarian Taunt -> #11129 sets pTarget=pPlayer)
   6fcaf0d6 / 6fcaf0eb:  call 0x6fcaebc0   ; Phase 3: MONSTER events (mode-6 entry cancelled events 0 & 1; Taunt AI is frame+1)
   ```
   When a friendly missile (Act 1 Rogue mercenary arrow, Flavie arrow, or thrown weapon) is blocked by a normal monster on frame `F` in Phase 1 and Barbarian `Taunt` executes on that same monster on frame `F` in Phase 2, end-of-frame client sync (`0x6FC4E0DB -> ... -> 0x6FD13B1F -> 0x6FD135C0 @ 0x6FD13978 -> 0x6FCAC160`) observes `mode == 6`, `dwFlags & 1 != 0`, and `pTargetUnit == pPlayer`, and emits **12-byte `S2C 0x6A`**.

### 6.3 Real-DLL Zero-Divergence Capture

- **Recording**: `tests/fixtures/oracle/play/bot-recordings/k9-t2-s2c-0x6a-block-target.{d2play.json,dll-trace.ndjson.gz}` (`group: 'K9-LONG'`, `s2cOutOfFrame: true`, `d=1`, `seed=12346`, `372` frames, `64` inputs, save `tests/fixtures/oracle/saves/k9/t2-proto-barb-0x6a.d2s`, `370/370` frames identical, `425/425` S2C packets, F2 `101/101` exact).
- **Real 1.13c `D2Game.dll` packet at F350 (`s2c`)**: `6a1f00000012000100000000` (`op=0x6A`, `dwMonGuid=31` `22:fallen4`, `bAction=0x12`, `bTargetType=0` `UNIT_PLAYER`, `dwTargetGuid=1`, `bDir=0`).
- **Real-DLL INT3 hardware coverage** (`tests/fixtures/oracle/k9-coverage/k9-t2-s2c-0x6a-block-target.coverage.ndjson.gz`): confirmed hits on `D2Game:0x6FCAF070`, `0x6FC5AE10`, `0x6FCFCF20`, `0x6FC49000`, `0x6FD135C0`, `0x6FCAC160`, and `D2Common:0x6FD80E80`.
- *(Note: independently confirmed on genuine `D2Game.dll` on a second trigger as well: Cold Plains `seed=12348`, Flavie `266` arrow blocked by `19:fallen1` `uid=31` + Taunt at F484 -> F492 `6a1f00000012000100000000`.)*

---

## 7. Multiplayer-Only Opcodes (Out of Single-Player Scope)

`S2C 0x10` (`CharToObj` / other-player unit action) and `S2C 0x5C` (`PlayerInGame` leave broadcast) remain classified in `MULTIPLAYER_ONLY_S2C_OPCODES_113C` and are explicitly out of single-player parity scope.
