# Act 4 `A4Q3` Chaos Sanctuary & Diablo v1.13c Kernel Parity Notes (`#2080`)

This document records the three Diablo II: Lord of Destruction v1.13c binary ground-truth fixes discovered while verifying Act 4 Group `A4G2` (`L108` Chaos Sanctuary, 5 Chaos Seals `Obj 392..396`, 3 SuperUnique seal bosses, `243:diablo`, and `L103` Tyrael -> `Obj 566` -> `L109` Harrogath transition) in byte-exact lockstep against `D2Common.dll` and `D2Game.dll`.

---

## 1. `D2Common.dll:0x6FDA9BD0` (`DATATBLS_LoadSuperUniquesTxt`) — `sgptDataTables->nSuperUniqueIds[66]` (`sgpt+0xAE0..+0xB63` / `0x6FDF09B8..0x6FDF0A3B`)

### Symptom
Opening Chaos Sanctuary boss seals (`Obj 396` Grand Vizier, `Obj 394` Lord De Seis, `Obj 392` Infector of Souls) spawned `Obj 131` marker units and triggered `ACT4Q3_SpawnChaosSealBossOrRetryEvent7` (`D2Game.dll:0x6FCDBC00`), but `nBossesKilled` (`pQuestState + 0x48`) stayed `0` and Diablo never spawned because `sgpt + 0xB28`, `0xB2A`, and `0xB2C` all read `0` (SuperUnique ID `0` = Bishibosh) instead of `36`, `37`, and `38`.

### Binary Ground Truth (`objdump -d -M intel ~/d2-data/D2Common.dll`, image base `0x6FD50000`)
```asm
6fda9bf1: call 0x6fdaef40                    ; load SuperUniques.bin -> eax, count -> 0x6fdf09b4
6fda9bfc: mov  ds:0x6fdf09ac, eax            ; sgptDataTables->pSuperUniquesTxt (+0xAD4)
6fda9c10: or   eax, 0xffffffff
6fda9c13: mov  ecx, 0x21                     ; 33 dwords = 66 uint16 entries (132 bytes)
6fda9c18: mov  edi, 0x6fdf09b8               ; sgptDataTables->nSuperUniqueIds[66] (+0xAE0)
6fda9c1d: rep  stos DWORD PTR es:[edi], eax  ; fill all 66 slots with 0xFFFF
6fda9c1f: mov  eax, ds:0x6fdf09b4            ; nSuperUniquesTxtRecordCount (66)
6fda9c24: xor  ecx, ecx
6fda9c31: mov  eax, ds:0x6fdf09ac
6fda9c36: mov  eax, DWORD PTR [edx+eax+0x8]  ; rec[idx].dwHcIdx (+0x08, stride 0x34)
6fda9c3a: cmp  eax, esi                      ; >= 0
6fda9c3e: cmp  eax, 0x42                     ; < 66
6fda9c43: cmp  WORD PTR [eax*2+0x6fdf09b8], di
6fda9c4b: jne  0x6fda9c55
6fda9c4d: mov  WORD PTR [eax*2+0x6fdf09b8], cx
```

### Root Cause & Class-of-Bug Sweep
- `hydrateD2GameMonsterTablesIntoMemory113c` (`src/d2kern-113c/tables/monster-datatbls-113c.ts`) hydrated `sgpt+0xAD4` (`pSuperUniquesTxt`) and `sgpt+0xADC` (`66`), but left `sgpt+0xAE0..+0xB63` (`nSuperUniqueIds[66]`) zero-filled.
- Full `sgptDataTables` (`0x6FDEFED8..+0xD00`) diff against `tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz` confirmed `sgpt+0xAE0..+0xB63` was the sole missing scalar table in `sgptDataTables`.
- Populating all 66 entries via the exact `0x6FDA9C10..0x6FDA9C60` loop fixes all Act 4 Chaos Sanctuary seal bosses (`+0xB28=36` Infector of Souls, `+0xB2A=37` Lord De Seis, `+0xB2C=38` Grand Vizier of Chaos) as well as Act 5 quest SuperUniques (Ancients, Baal Throne waves, Nihlathak, etc.), while preserving zero-write / zero-alloc invariance on already-hydrated snapshots.

---

## 2. `D2Common.dll:0x6FD6E920` (`INVENTORY_InitItemGfxCodeTable`) — `.bss` Zero-Sentinel `0x6FDF13A0` (`ItemGfxCacheCount`)

### Symptom
Any single-player save triggered on freshly hydrated bridge memory (`PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c` -> `PLAYERSAVE_WriteSaveHeader335_6FD0C470_113c` -> `INVENTORY_FindItemGfxCodeIndex113c` -> `INVENTORY_InitItemGfxCodeTable113c`) threw `SparseMemory113c: read of unloaded byte 0x6fdf13a0`.

### Binary Ground Truth (`objdump -d -M intel ~/d2-data/D2Common.dll`)
In `D2Common.dll`, the `.data` section spans `0x6FDE9000..0x6FDF2FFF` (raw `0x7000` bytes + zero-initialized `.bss` tail `0x6FDF0000..0x6FDF2FFF`).
- `0x6FDF0BA8..0x6FDF139F`: `sgItemGfxCache[255]` (`255 × 8` bytes = `0x1FE` dwords, cleared via `rep stosd` at `0x6FD6E938..0x6FD6E93D`).
- `0x6FDF13A0`: `sgItemGfxCacheCount` (`.bss`, zero-initialized before `0x6FD6EC1D` writes `0xFF`).

```asm
6fd6eb00: mov edx, DWORD PTR [esp+0x10]      ; s = nextFree..
6fd6eb04: mov esi, DWORD PTR [edx*8+0x6fded88c]
...                                          ; collision checks against static table 0x6FDED888
6fd6eba7: mov ecx, DWORD PTR [esp+0x10]
6fd6ebab: mov edx, DWORD PTR [ecx*8+0x6fdf0ba8]
6fd6ebb2: test edx, edx
6fd6ebb4: je   0x6fd6ebbf                    ; s == 0xFF reads [0x6FDF13A0] == 0 -> exits loop!
6fd6ebb6: inc  DWORD PTR [esp+0x10]
6fd6ebba: jmp  0x6fd6eb00
6fd6ebbf: cmp  ecx, 0xff                     ; clamp s >= 0xFF back to nextFree
6fd6ebc5: jl   0x6fd6ebcf
6fd6ebc7: mov  ecx, DWORD PTR [esp+0x18]
...
6fd6ec1d: mov  DWORD PTR ds:0x6fdf13a0, 0xff
```

### Root Cause & Class-of-Bug Sweep
- When collision probing reaches `s = 0xFF` (`255`), `0x6FD6EBAB` reads `[0xFF * 8 + 0x6FDF0BA8] = [0x6FDF13A0]`, relying on `.bss` zero-initialization of `0x6FDF13A0` to terminate the loop and fall into the `s >= 0xFF` clamp at `0x6FD6EBBF`.
- `hydrateD2CommonItemStaticTables113c` (`src/d2kern-113c/tables/item-datatbls-113c.ts`) hydrated `0x6FDF1488` (`ItemGfxInitFlag`), but omitted `0x6FDF13A0` (`ItemGfxCacheCount`).
- Audited all `0x6FDFxxxx` references across `src/d2kern-113c/` and probed full `PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c` execution on freshly hydrated bridge memory: `0x6FDF13A0` was the sole unhydrated `.bss` read.
- Guarding with `if (!hasLoadedU32_113c(m, ITEM_GFX_CACHE_COUNT_VA_113C))` guarantees 0 writes and 0 allocations on real `d2game-datatbls-113c.img.gz` and all booted snapshots.

---

## 3. `D2Game.dll:0x6FCFE0C0` (`SUNITDMG_ApplyDamage`) — Remove Spurious Inline `STATE_LIFETAP (58)` Leech & Overlay `0x97`

### Symptom
During real-1.13c-DLL lockstep comparison of `a4g2-a4q3-diablo-and-act5` (12,173 frames), exactly 4 frames (`F3124`, `F3158`, `F6205`, `F9438`) diverged — all while the player carried `STATE_LIFETAP` (`58` / `0x3A`) cast by an Oblivion Knight (`312:doomknight3`). On all 4 frames the TS kernel emitted an extra `S2C 0x11` (`11 01 <monId> 97 00`, overlay `0x97 = 151`) for the attacking monster, and on `F3124` the spurious `STATES_SetMonsterSkillIconOnUnit` -> `UNITROOM_RefreshUnit` call re-linked monster `0x71` in its room unit list, swapping the frame's `S2C 0x4C` and `S2C 0x0D` emission order.

### Binary Ground Truth (`objdump -d -M intel ~/d2-data/D2Game.dll`)
```asm
6fcfe1db: push ebp                           ; pDmg
6fcfe1dc: push esi                           ; pDefender
6fcfe1dd: push 0x5                           ; EVENT_DAMAGEDINMELEE (attacker)
6fcfe1df: push ebx                           ; pGame
6fcfe1e0: mov  ebx, edi
6fcfe1e2: call 0x6fc57030                    ; UNIT_ExecuteEventList
...
6fcfe1eb: push ebp                           ; pDmg
6fcfe1ec: push edi                           ; pAttacker
6fcfe1ed: push 0x1                           ; EVENT_HITBYMELEE (defender)
6fcfe1ef: push eax                           ; pGame
6fcfe1f0: mov  ebx, esi
6fcfe1f2: call 0x6fc57030                    ; UNIT_ExecuteEventList -> 0x6FC6E760 when registered!
...
6fcfe20e: mov  DWORD PTR [ebp+0x8], eax      ; clamp pDmg->dwPhysDamage to defender HP
6fcfe211: push edi                           ; pAttacker
6fcfe212: mov  eax, ebp                      ; pDmg
6fcfe214: mov  ecx, esi                      ; pDefender
6fcfe216: mov  edx, ebx                      ; pGame
6fcfe218: call 0x6fcfba40                    ; SUNITDMG_ApplyLifeManaSteal ONLY (no inline state 58 check!)
```

### Root Cause & Resolution
- In `D2Game.dll:0x6FCFE0C0`, `SUNITDMG_ApplyDamage` never checks `STATES_CheckState(pDefender, 58)` inline before `0x6FCFBA40` (`SUNITDMG_ApplyLifeManaSteal`). Life Tap healing and overlay `0x97` (`151`, from `Skills.txt[82]+0x10C`) are dispatched strictly through registered `D2UnitEventStrc` callbacks (`0x6FC57030` -> `SKILLS_LifeTapHealAttackerOnHit` `0x6FC6E760`, event func `5`).
- Removing the spurious 4-line inline `STATES_CheckState113c(m, def, 58)` block from the hydrated `dllAbi` path of `SUNITDMG_ApplyDamage113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) restored **12,173 / 12,173 (`100%`)** byte-exact S2C packet and unit-state parity across the entire Chaos Sanctuary + Diablo + Act 5 Harrogath run (zero packet divergences, zero unit-state divergences).
