# Diablo II v1.13c `.d2s` Load-Time Normalisation of Quest Words and Waypoints

Section layout and bit meanings are in `kb/save/d2s-quests-waypoints-layout-113c.md`. This note
covers only what the real DLLs rewrite while a save is loaded, which routine does it, and where the
TS kernel applies the same rule.

## 1. Binaries and how the routines were identified

`samples/d2/` (`D2_DATA_DIR`): `D2Game.dll` (image base `0x6FC20000`), `D2Common.dll`
(`0x6FD50000`), `Fog.dll` (`0x6FF50000`). Listings below are `objdump -d -M intel` output.

Import thunks in `D2Game.dll` were resolved through its import table, and the targets through the
`D2Common.dll` export table:

| `D2Game` thunk | Import | `D2Common` VA | Role |
|---|---|---|---|
| `0x6FC2A3FA` | `D2Common.#10795` | `0x6FD7D140` | quest buffer -> record (load) |
| `0x6FC2A47E` | `D2Common.#10979` | `0x6FDB7D60` | waypoint slot -> struct (load) |
| `0x6FC2A4B4` | `D2Common.#10027` | `0x6FDB7D00` | waypoint struct -> buffer (save, `S2C 0x63`) |
| `0x6FC2A4C0` | `D2Common.#10920` | `0x6FD7EB70` | `UNITS_GetPlayerData` |

`Fog.dll` bit helpers used by `0x6FD7D140` operate on a raw byte pointer and a bit index, with no
bounds check:

| Ordinal | VA | Operation | Mask table |
|---|---|---|---|
| `#10118` | `0x6FF64090` | `buf[bit >> 3] \|= mask[bit & 7]` | `0x6FF76798` = `01 02 04 08 10 20 40 80` |
| `#10119` | `0x6FF64070` | returns `buf[bit >> 3] & mask[bit & 7]` | `0x6FF76798` |
| `#10120` | `0x6FF64040` | `buf[bit >> 3] &= mask[bit & 7]` | `0x6FF76818` = `FE FD FB F7 EF DF BF 7F` |

## 2. Where the save sections are loaded

`D2Game:0x6FC76140` checks the header (`0xAA55AA55`, at least 8 bytes) and picks a loader by save
version: `dwVersion <= 0x5B` -> `0x6FC75E10` (`0x6FC7617B`), otherwise `0x6FD0DB50` (`0x6FC7618B`).
Version `96` saves take the second one. Both load the three sections in the same order and abort
the load on the first non-zero return:

| Section | v96 loader (`0x6FD0DB50`) | Legacy loader (`0x6FC75E10`) | `D2Common` callee |
|---|---|---|---|
| `Woo!` quests | `0x6FD0B560` (called at `0x6FD0DBD3`) | `0x6FC730D0` (`0x6FC75EB7`) | `#10795` x 3 |
| `WS` waypoints | `0x6FD0B4E0` (`0x6FD0DBEA`) | `0x6FC73040` (`0x6FC75ED5`) | `#10979` x 3 |
| `0x7701` NPC intro | `0x6FD0B440` (`0x6FD0DC00`) | `0x6FC73340` (`0x6FC75EF3`) | none (inline copy) |

`#10795` has exactly two call sites in `D2Game.dll` (`0x6FD0B5A9`, `0x6FC73138`).

The caller `0x6FC761A0` runs the whole save load (`0x6FC76201`, which includes the item list via
`0x6FC75050` -> `0x6FC74810`) and only afterwards the quest join `0x6FC55090` (`0x6FC76238`,
`bSkipRestore = 0`). The other save-load join site is `0x6FC7640E`.

## 3. Quest words: `D2Common:0x6FD7D140` (`#10795`)

### 3.1 Callers

```asm
; D2Game 0x6FD0B560 (v96)                      ; D2Game 0x6FC730D0 (legacy)
6fd0b576: cmp  DWORD PTR [edi],0x216f6f57      6fc730f7: cmp  DWORD PTR [esp+0x10],0x216f6f57
6fd0b57e: cmp  DWORD PTR [edi+0x4],0x6         6fc73101: cmp  DWORD PTR [esp+0x14],0x6
6fd0b585: mov  eax,0xf       ; bad header      6fc73108: mov  eax,0x2       ; bad header
6fd0b591: call 0x6fc2a4c0    ; pPlayerData     6fc7311a: call 0x6fc2a4c0
6fd0b596: lea  esi,[eax+0x10]                  6fc7311f: lea  esi,[eax+0x10]
6fd0b599: add  edi,0xa                         6fc73122: lea  edi,[esp+0x1a]
6fd0b59c: mov  ebx,0x3                         6fc73126: mov  ebx,0x3
6fd0b5a1: mov  edx,DWORD PTR [esi]             6fc73130: mov  edx,DWORD PTR [esi]
6fd0b5a3: push 0x1                             6fc73132: push 0x1
6fd0b5a5: push 0x60                            6fc73134: push 0x60
6fd0b5a7: push edi                             6fc73136: push edi
6fd0b5a8: push edx                             6fc73137: push edx
6fd0b5a9: call 0x6fc2a3fa    ; #10795          6fc73138: call 0x6fc2a3fa
6fd0b5ae: add  esi,0x4                         6fc7313d: add  esi,0x4
6fd0b5b1: add  edi,0x60                        6fc73140: add  edi,0x60
6fd0b5b4: dec  ebx                             6fc73143: dec  ebx
6fd0b5b5: jne  0x6fd0b5a1                      6fc73144: jne  0x6fc73130
```

Both call `#10795(pPlayerData->pQuestData[d], pSection + 0x0A + d * 0x60, 0x60, 1)` for
`d = 0, 1, 2`. All three difficulties are normalised, not only the active one.

### 3.2 Routine

```asm
6fd7d140: cmp  WORD PTR [esp+0xc],0x60      ; wSize
6fd7d146: je   0x6fd7d164
6fd7d148: push 0x6e                         ; assert line 0x6E, then exit(-1)
...
6fd7d164: mov  eax,DWORD PTR [esp+0x10]     ; bResetSessionBits
6fd7d168: test eax,eax                      ; flags survive the mov / push / rep movs below
6fd7d16a: push ebx
6fd7d16b: mov  ebx,DWORD PTR [esp+0x8]      ; pQuestData (no NULL check)
6fd7d16f: push esi
6fd7d170: mov  esi,DWORD PTR [esp+0x10]     ; pBuffer
6fd7d174: push edi
6fd7d175: mov  edi,DWORD PTR [ebx]          ; pQuestData->pBuffer
6fd7d177: mov  ecx,0x18
6fd7d17c: rep movs DWORD PTR es:[edi],DWORD PTR ds:[esi]   ; copy 0x60 bytes
6fd7d17e: je   0x6fd7d1c1                   ; bResetSessionBits == 0: done
6fd7d180: mov  esi,0xe
6fd7d185: mov  ecx,DWORD PTR [ebx]
6fd7d187: lea  eax,[esi-0x1]
6fd7d18a: push eax
6fd7d18b: push ecx
6fd7d18c: call 0x6fd592ac                   ; Fog.#10120 clear bit q*16 + 13
6fd7d191: mov  edx,DWORD PTR [ebx]
6fd7d193: push esi
6fd7d194: push edx
6fd7d195: call 0x6fd592ac                   ; Fog.#10120 clear bit q*16 + 14
6fd7d19a: mov  ecx,DWORD PTR [ebx]
6fd7d19c: lea  eax,[esi-0xd]
6fd7d19f: push eax
6fd7d1a0: push ecx
6fd7d1a1: call 0x6fd592a6                   ; Fog.#10119 test bit q*16 + 1
6fd7d1a6: test eax,eax
6fd7d1a8: je   0x6fd7d1b6
6fd7d1aa: mov  eax,DWORD PTR [ebx]
6fd7d1ac: lea  edx,[esi+0x1]
6fd7d1af: push edx
6fd7d1b0: push eax
6fd7d1b1: call 0x6fd592b2                   ; Fog.#10118 set bit q*16 + 15
6fd7d1b6: add  esi,0x10
6fd7d1b9: cmp  esi,0x2ae
6fd7d1bf: jl   0x6fd7d185
6fd7d1c1: pop  edi
6fd7d1c2: pop  esi
6fd7d1c3: pop  ebx
6fd7d1c4: ret  0x10
```

### 3.3 Derived rule

`esi` runs `0x0E, 0x1E, ..., 0x29E` (`< 0x2AE`), i.e. quest words `q = 0..41`.

1. `wSize != 0x60`: assert `QuestRecord.cpp` line `0x6E`.
2. The 96 bytes are copied verbatim.
3. `bResetSessionBits == 0`: nothing else happens. No `D2Game.dll` caller passes `0`.
4. Otherwise, for every word `q` in `0..41`, in this order:
   - bit `13` (`0x2000`) is cleared;
   - bit `14` (`0x4000`) is cleared;
   - if bit `1` (`0x0002`) is set, bit `15` (`0x8000`) is set.
5. Bits `0`, `1`, `2..12` are never written. Bit `15` is never cleared.
6. Words `42..47` are copied verbatim, including their bits `13`, `14`, `15`.
7. A zero word stays zero. A word with neither bit `1`, `13` nor `14` set is unchanged. The rule is
   idempotent, so a save written back by the original game is already a fixed point, which is why
   saves authored that way never showed the difference.

As a word function for `q <= 41`: `w' = (w & ~0x6000) | ((w & 0x0002) ? 0x8000 : 0)`.

### 3.4 Real-DLL observations

`S2C 0x28` at frame 6 (reply to `C2S 0x40` sent on frame 5) from the headless real-DLL oracle,
map seed `12345`, non-zero Normal words only:

| Save | Raw `.d2s` words | Real DLL `0x28` |
|---|---|---|
| `k4-act1-quest.d2s` | `1:0002` | `1:8002` |
| `k4-act2-quest.d2s` | `6:2001 7:0001 9:2021` | `6:0001 7:0001 9:0021` |
| `k4-act3-quest.d2s` | `6:2001 7:0001 14:2001 15:0001 20:0004` | `6:0001 7:0001 14:0001 15:0001 20:0004` |
| `k4-act4-quest.d2s` | `6:2001 7:0001 14:2001 15:0001 22:2001 23:0001 25:0002` | `6:0001 7:0001 14:0001 15:0001 22:0001 23:0001 25:8002` |
| `k4-act5-quest.d2s` | `6:2001 7:0001 14:2001 15:0001 22:2001 23:0001 26:2001 28:2001 37:0202` | `6:0001 7:0001 14:0001 15:0001 22:0001 23:0001 26:0001 28:0001 37:8202` |

Every row equals the rule of 3.3 applied to the raw words.

## 4. Waypoints: `D2Common:0x6FDB7D60` (`#10979`) versus `0x6FDB7D00` (`#10027`)

### 4.1 Callers

```asm
; D2Game 0x6FD0B4E0 (v96); 0x6FC73040 is the same loop at 0x6FC73085..0x6FC730AC
6fd0b4f9: cmp  WORD PTR [esi],0x5357        ; 'WS', else return 0x10
6fd0b50e: lea  ebx,[eax+0x1c]               ; &pPlayerData->pWaypointData[0]
6fd0b511: add  esi,0x8
6fd0b514: mov  ax,WORD PTR [esi]            ; slot header
6fd0b517: cmp  ax,0x102
6fd0b51b: je   0x6fd0b528
6fd0b51d: cmp  ax,0x101
6fd0b521: je   0x6fd0b528
6fd0b523: test ax,ax
6fd0b526: jne  0x6fd0b54c                   ; any other header: return 0x10, load fails
6fd0b528: mov  edx,DWORD PTR [ebx]
6fd0b52a: push esi
6fd0b52b: push edx
6fd0b52c: call 0x6fc2a47e                   ; #10979(pWaypointData[d], pSlot)
6fd0b531: inc  edi
6fd0b532: add  ebx,0x4
6fd0b535: add  esi,0x18
6fd0b538: cmp  edi,0x3
6fd0b53b: jl   0x6fd0b514
```

The writer `0x6FD0B700` calls `#10027` instead (`0x6FD0B774`), as does the `S2C 0x63` builder.

### 4.2 Load routine `0x6FDB7D60`

```asm
6fdb7d60: mov  eax,DWORD PTR [esp+0x4]      ; pDst
6fdb7d64: mov  ecx,DWORD PTR [esp+0x8]      ; pSrc
6fdb7d68: push esi
6fdb7d69: mov  esi,DWORD PTR [ecx]          ; copy 4 dwords pSrc -> pDst
6fdb7d6b: mov  edx,eax
6fdb7d6d: mov  DWORD PTR [edx],esi
6fdb7d6f: mov  esi,DWORD PTR [ecx+0x4]
6fdb7d72: mov  DWORD PTR [edx+0x4],esi
6fdb7d75: mov  esi,DWORD PTR [ecx+0x8]
6fdb7d78: mov  DWORD PTR [edx+0x8],esi
6fdb7d7b: mov  ecx,DWORD PTR [ecx+0xc]
6fdb7d7e: mov  DWORD PTR [edx+0xc],ecx
6fdb7d81: mov  cx,WORD PTR [eax]            ; header of the copy
6fdb7d84: cmp  cx,0x102
6fdb7d89: pop  esi
6fdb7d8a: je   0x6fdb7dcb
6fdb7d8c: test cx,cx
6fdb7d8f: je   0x6fdb7db7
6fdb7d91: cmp  cx,0x101
6fdb7d96: je   0x6fdb7db7
6fdb7d98: push 0x113                        ; assert line 0x113, then exit(-1)
...
6fdb7db7: mov  WORD PTR [eax],0x102
6fdb7dbc: xor  edx,edx
6fdb7dbe: mov  ecx,eax
6fdb7dc0: mov  DWORD PTR [ecx],edx          ; zero all 16 bytes, header included
6fdb7dc2: mov  DWORD PTR [ecx+0x4],edx
6fdb7dc5: mov  DWORD PTR [ecx+0x8],edx
6fdb7dc8: mov  DWORD PTR [ecx+0xc],edx
6fdb7dcb: movzx edx,WORD PTR ds:0x6fde9c58  ; waypoint table entry 0: word index
6fdb7dd2: mov  cx,WORD PTR ds:0x6fde9c5a    ; waypoint table entry 0: mask
6fdb7dd9: or   WORD PTR [eax+edx*2],cx
6fdb7ddd: lea  eax,[eax+edx*2]
6fdb7de0: ret  0x8
```

`D2Common.dll` `.data` `0x6FDE9C58..0x6FDE9C5B` = `01 00 01 00`: word index `1`, mask `0x0001`,
which is waypoint index `0` (Act 1 town, byte `+0x02` bit `0`).

### 4.3 Save-direction routine `0x6FDB7D00`

```asm
6fdb7d00: mov  eax,DWORD PTR [esp+0x4]      ; pSrc
6fdb7d04: mov  cx,WORD PTR [eax]
6fdb7d07: cmp  cx,0x102
6fdb7d0c: je   0x6fdb7d3e
6fdb7d0e: test cx,cx
6fdb7d11: je   0x6fdb7d39
6fdb7d13: cmp  cx,0x101
6fdb7d18: je   0x6fdb7d39
6fdb7d1a: push 0x113                        ; assert line 0x113
...
6fdb7d39: mov  WORD PTR [eax],0x102         ; rewrite header in pSrc only
6fdb7d3e: mov  edx,DWORD PTR [eax]          ; copy 4 dwords pSrc -> pDst
...
6fdb7d58: ret  0x8
```

### 4.4 Derived rule

| Slot header | `#10979` (load) | `#10027` (save / `0x63`) |
|---|---|---|
| `0x0102` | copy, then OR waypoint `0` | copy |
| `0x0000`, `0x0101` | result is 16 zero bytes, then OR waypoint `0` (header stays `0x0000`) | header rewritten to `0x0102`, bits kept |
| anything else | assert `0x113` (unreachable from the loaders, which return `0x10` / `0x3` first) | assert `0x113` |

So after a load the player always has waypoint `0`, a slot with header `0x0102` keeps every saved
bit, and a slot with a legacy or empty header loses every saved bit. A slot that is `0x0102` with
waypoint `0` already set is unchanged. The `0x0000` header left in memory by the legacy branch is
turned into `0x0102` the next time `#10027` reads the struct.

## 5. NPC intro flags: no normalisation

`D2Game:0x6FD0B440` (`159B`, custom ABI `ebx = ppCurPos`, `eax = pBufEnd`, `[esp+4] = pPlayerUnit`,
`ret 0x4`) checks that at least `0x34` bytes remain (`0x6FD0B444..0x6FD0B449`) and checks the
`0x7701` header (`cmp WORD PTR [esi], 0x7701` at `0x6FD0B44B`), returning `0x11` on failure without
inspecting bytes `+0x02..+0x03`. On match it resolves `pPlayerData` via `0x6FC2A4C0`
(`UNITS_GetPlayerData`) and stores the six 8-byte groups verbatim with plain `mov` dword pairs
(`0x6FD0B466..0x6FD0B4D2`) into
`pPlayerData->pNpcIntro[d]->{pIntroFlags (+0x00), pWelcomeFlags (+0x04)}->pBuffer (+0x00)`:

| Section offset | Size | Destination (`pPlayerData`) |
|---|---|---|
| `+0x04..+0x0B` | 8 | `pNpcIntro[0]->pIntroFlags->pBuffer` (`+0x60 -> *[0] -> *[0]`) |
| `+0x0C..+0x13` | 8 | `pNpcIntro[1]->pIntroFlags->pBuffer` (`+0x64 -> *[0] -> *[0]`) |
| `+0x14..+0x1B` | 8 | `pNpcIntro[2]->pIntroFlags->pBuffer` (`+0x68 -> *[0] -> *[0]`) |
| `+0x1C..+0x23` | 8 | `pNpcIntro[0]->pWelcomeFlags->pBuffer` (`+0x60 -> *[1] -> *[0]`) |
| `+0x24..+0x2B` | 8 | `pNpcIntro[1]->pWelcomeFlags->pBuffer` (`+0x64 -> *[1] -> *[0]`) |
| `+0x2C..+0x33` | 8 | `pNpcIntro[2]->pWelcomeFlags->pBuffer` (`+0x68 -> *[1] -> *[0]`) |

`0x6FC73340` does the same in a loop (`0x6FC73380..0x6FC733B9`, header failure returns `0xB`).
Neither calls `D2Common` or `Fog` bit helpers; the bytes are loaded as stored. Its writer inverse
is `D2Game:0x6FD0B610` (`PLAYERSAVE_WritePlrIntroSection`), which writes header `0x7701`, size
`0x0034`, and the same six 8-byte groups.

## 6. TS kernel mapping

| DLL | TS |
|---|---|
| `D2Common:0x6FD7D140` | `QUESTRECORD_CopyBufferToRecord113c` (`src/d2kern-113c/common/quest-record.ts`) |
| `D2Common:0x6FDB7D60` | `WAYPOINT_LoadWaypointData113c` (`src/d2kern-113c/common/waypoint.ts`) |
| `D2Common:0x6FDB7D00` | `WAYPOINT_CopyAndValidateWaypointData113c` (same file, unchanged) |
| `D2Game:0x6FD0B440` | `PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c` (`src/d2kern-113c/game/playersave-load-113c.ts`), called in `spawnPlayerUnitForClient` right after `PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c` |
| `D2Game:0x6FD0B610` | `PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c` (`src/d2kern-113c/game/k2-w5b9-113c.ts`), invoked by `D2gsKernelBridge113c.getPlayerNpcIntroBytes` and `LocalKernelD2gsAdapter113c.exportD2s` |
| loader loops `0x6FD0B5A1..0x6FD0B5B5`, `0x6FD0B514..0x6FD0B53B` | per-difficulty loop in `spawnPlayerUnitForClient` (`src/server/net/d2gs-kernel-bridge-113c.ts`) and the snapshot hydrate in `src/d2kern-113c/game/k4-quest-replay-113c.ts` |

Before this change the bridge copied the 96 quest bytes verbatim, loaded waypoints through the
save-direction `0x6FDB7D00` port, and never loaded `.d2s 0x7701` NPC intro bytes into the kernel.
Neither `0x6FD7D140`, `0x6FDB7D60`, nor any of the D2Game section loaders in section 2 (including
`0x6FD0B440`) is listed in `tools/oracle/callgraph/manifest-113c.json`, so those load ports carry
no VA-trace hit call (`0x6FD0B610` is manifest-bound and keeps its `hitD2GameVa113c(0x6FD0B610)`).

Regression tests: `tests/oracle/k8a/save-load-normalisation-113c.test.ts` and
`tests/oracle/k9/save-load-npc-intro-113c.test.ts`.

## 7. Related behaviour that is not part of this rule

With only the quest words normalised, two differences remained on the `k4-act2` and `k4-act3`
saves at frame 6 (`0x28` word `9`, `0x52` byte `21`). They come from the order of the item load and
the quest join, not from the load rule; see
`kb/save/d2game-save-load-order-and-quest-join-113c.md`.
