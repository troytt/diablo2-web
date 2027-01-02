# Diablo II v1.13c `D2Game.dll` Monster Collision Footprint Refresh (`D2Common.#10713`) & `MONSTER_EndToAiOrNeutral` (`0x6FC96BF0`)

## 1. Binary-Wide Audit of `D2Common.#10713` (`PATH_AddUnitCollisionFootprint`, `0x6FD859D0`)

In `D2Game.dll` (v1.13c, image base `0x6FC20000`):
- `D2Common.#10713` is imported at IAT slot `0x6FD18AD8` via jump thunk `0x6FC2B066` (`jmp dword ptr [0x6fd18ad8]`).
- Scanning every `E8`/`E9` direct call/jump across the entire `.text` section of `D2Game.dll` yields **exactly one** call site in the entire binary: **`0x6FC95E9E`**, inside `MONSTER_StartMode` (`0x6FC95E10`):

```asm
; D2Game.dll:0x6FC95E92..0x6FC95EA3 (inside MONSTER_StartMode 0x6FC95E10)
6fc95e92: mov  eax, esi
6fc95e94: call 0x6fcffa90       ; SUNIT_IsDeadOrDying(pMonster)
6fc95e99: test eax, eax
6fc95e9b: jne  0x6fc95ea3
6fc95e9d: push esi
6fc95e9e: call 0x6fc2b066       ; D2Common.#10713 PATH_AddUnitCollisionFootprint(pMonster)
```

No other `D2Game.dll` function calls `D2Common.#10713`. (Inside `D2Common.dll`, `0x6FD859D0` is invoked only from path/unit placement & collision helpers at `0x6FD81B0A`, `0x6FD81B1C`, `0x6FD85B8C`, `0x6FD85CA2`, `0x6FD85D20`, `0x6FD861E6`, `0x6FD864C0`, `0x6FD864CA`, and `0x6FD865D7`.)

## 2. `MONSTER_StepWalk` (`0x6FC97010`) / `MONSTER_StepRun` (`0x6FC96FE0`) -> `MONSTER_EndToAiOrNeutral` (`0x6FC96BF0`)

When a walking (`MONMODE_WALK = 2`) or running (`MONMODE_RUN = 15`) monster reaches the end of its path (`0x6FD01930` returns `2`), `0x6FC97010` / `0x6FC96FE0` invokes `MONSTER_EndToAiOrNeutral` (`0x6FC96BF0`).

At `0x6FC96E3D`, `0x6FC96BF0` consults the 16-byte mode table at `.data` **`0x6FD2F14C`**:

```
0x6FD2F14C[0..15]:
  0 (DT): 0,  1 (NU): 0,  2 (WL): 1,  3 (GH): 0,
  4 (A1): 0,  5 (A2): 0,  6 (BL): 0,  7 (SC): 0,
  8 (S1): 0,  9 (S2): 0, 10 (S3): 0, 11 (S4): 0,
 12 (DD): 0, 13 (GH2): 0, 14 (SQ): 0, 15 (RN): 1
```

For `MONMODE_WALK (2)` and `MONMODE_RUN (15)` (`al != 0`), `0x6FC96BF0` takes the direct-neutral inline AI path (`0x6FC96E47..0x6FC96E88`):

```asm
6fc96e3d: mov  al, byte ptr [ebp+0x6fd2f14c]  ; ebp = dwAnimMode (2 or 15 -> 1)
6fc96e43: test al, al
6fc96e45: je   0x6fc96e89
6fc96e47: push 0x1                            ; MONMODE_NEUTRAL (1)
6fc96e49: push esi                            ; pMonster
6fc96e4a: call 0x6fc2a4a2                     ; D2Common.#10563 UNITS_SetAnimMode(pMonster, 1)
6fc96e4f: push 0x1                            ; STATE_FREEZE
6fc96e51: push esi
6fc96e52: call 0x6fc2a68e                     ; STATES_CheckState(pMonster, STATE_FREEZE)
...
6fc96e6a: mov  eax, ds:0x6fd1bc1c             ; pfnAiThinkDispatch (AI_RunMonsterAi)
6fc96e6f: test eax, eax
6fc96e71: je   0x6fc96f11
6fc96e77: push 0x0
6fc96e79: push 0x0
6fc96e7b: mov  edx, esi
6fc96e7d: mov  ecx, edi
6fc96e7f: call eax                            ; AI_RunMonsterAi(pGame, pMonster, 0, 0)
6fc96e88: ret
```

**Critical consequence**:
- `MONSTER_EndToAiOrNeutral` on `WALK` / `RUN` transitions `dwAnimMode` directly to `MONMODE_NEUTRAL (1)` via `D2Common.#10563` and calls `AI_RunMonsterAi` **without calling `MONSTER_StartMode` (`0x6FC95E10`)**.
- If `AI_RunMonsterAi` stays in `MONMODE_NEUTRAL` (e.g., idle stall / wait), **`D2Common.#10713` (`PATH_AddUnitCollisionFootprint`) is NOT called**.
- Because D2's room collision grid uses non-reference-counted shared bitmasks (`0x0100 = COLLIDE_MONSTER`), when another overlapping monster steps away on the same frame and clears an arm of the stationary monster's `+` footprint, that cleared cell remains `0x0000` until the stationary monster next enters `MONSTER_StartMode` (`0x6FC95E10`) or moves.

## 3. Root Cause of `g4-hole-l1-l2` F349 Divergence & Fix (`#2063`)

- **Observed Symptom**: In `g4-hole-l1-l2` (`seed=12345`, Level 6 Black Marsh), Fire Ball #97 flew west across `(15065, 5633)` at F349. In real `D2Game.dll`, `(15065, 5633)` was `0x0000` so the missile passed through and detonated on Monster 15 (`fallen2` at `(15064, 5633)`) at F350, killing only Monster 15 (`0x0F`). In the TS kernel, `(15065, 5633)` still carried `0x0100`, detonating Fire Ball #97 one frame early at F349 and splash-killing both Monster 14 (`0x0E` at `(15068, 5632)`) and Monster 15 (`0x0F`).
- **Root Cause**: On F275, Monster 18 stepped from `(15065, 5632)` to `(15064, 5631)`, clearing the shared cell `(15065, 5633)` (`0x0100 -> 0x0000`). Immediately afterward on F275, Monster 15 finished walking at `(15064, 5633)` (`WALK -> NEUTRAL` via `0x6FC96BF0` inline AI stall, never calling `0x6FC95E10`). However, `preserveMonsterSameRoomCoordNode113c` in `src/d2kern-113c/game/replay-kernel-113c.ts` still contained a stale synthetic workaround (`refreshLivingMonsterFootprintIfRoomGrid113c`) that unconditionally called `PATH_AddUnitCollisionFootprint113c` whenever `modeAfter !== modeBefore` and `!MONSTER_IsContinuousMode113c(modeAfter)` — falsely re-stamping `0x0100` onto `(15065, 5633)`.
- **Fix**: Removed the stale synthetic `refreshLivingMonsterFootprintIfRoomGrid113c` calls from `preserveMonsterSameRoomCoordNode113c`, `startMonsterModeFromBridge113c`, and `onMonsterStartMode` in `src/d2kern-113c/game/replay-kernel-113c.ts`. All real mode transitions already invoke `PATH_AddUnitCollisionFootprint113c` at the authentic `D2Game:0x6FC95E9E` site inside `MONSTER_StartMode113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`).
