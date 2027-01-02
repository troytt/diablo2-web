# `D2Game.dll` `AI_IdleWander` (`0x6FD11B10`) & Hydrated-Kernel Tail-Call to `AI_ApproachTarget` (`0x6FD12540`)

## Summary

Authoritative Diablo II: Lord of Destruction v1.13c disassembly of `AI_IdleWander` (`D2Game.dll:0x6FD11B10`, `282B`) and `AI_ApproachTarget` (`D2Game.dll:0x6FD12540`, `360B`).

`AI_IdleWander` draws 4 LCG steps from `pMonster->pSeed` (`+0x20`) to compute an offset `(dx, dy)` along the perimeter of a square of radius `bl = nRange & 0xff`, and unconditionally tail-calls `AI_ApproachTarget(pGame, pMonster, NULL, MONMODE_WALK (2), x + dx, y + dy, stepNum=1, flags=0)`. It **never** calls `AI_Stall(..., 15)` on path failure and **never** overrides `pPath->dwType` to `6`. When `MONSTER_StartMode` fails (`0`), `MONSTER_StartNeutral` (`0x6FC94E60`) schedules `MON_EVENT_AI_THINK` at `curFrame + aidel` (`+1` for `act3hire` Iron Wolf town guards `hcIdx=359`), and because `flags == 0`, `AI_ApproachTarget` leaves that event untouched.

## Authoritative 1.13c Disassembly (`D2Game.dll`)

### 1. `AI_IdleWander` (`0x6FD11B10`)

```asm
; int __usercall AI_IdleWander(uint8_t nRange@<al>, D2GameStrc* pGame, D2UnitStrc* pMonster)
6fd11b10: sub    esp, 0x8
6fd11b13: push   ebx
6fd11b14: push   ebp
6fd11b15: mov    ebp, DWORD PTR [esp+0x18] ; pMonster
6fd11b19: push   esi
6fd11b1a: mov    bl, al                    ; bl = nRange & 0xff (never remapped from 0 -> 8)
...                                        ; [esp+0x14] = x, [esp+0x10] = y
6fd11b85: mov    eax, DWORD PTR [ebp+0x20] ; LCG draw #1: axis parity
6fd11b88: lea    edi, [ebp+0x20]
6fd11b8b: mov    ecx, 0x6ac690c5
6fd11b90: mul    ecx
...
6fd11b9b: test   al, 0x1
6fd11ba2: mov    ecx, edi
6fd11ba4: je     0x6fd11bb4
6fd11ba6: movzx  esi, bl                   ; odd: dx = bl, dy = SEED_RollLimitedFast(pSeed, bl)
6fd11ba9: call   0x6fc211d0                ; SEED_RollLimitedFast
6fd11bae: mov    DWORD PTR [esp+0x20], eax
6fd11bb2: jmp    0x6fd11bc4
6fd11bb4: movzx  ebx, bl                   ; even: dx = SEED_RollLimitedFast(pSeed, bl), dy = bl
6fd11bb7: mov    esi, ebx
6fd11bb9: call   0x6fc211d0                ; SEED_RollLimitedFast
6fd11bbe: mov    esi, eax
6fd11bc0: mov    DWORD PTR [esp+0x20], ebx
6fd11bc4: ...                              ; LCG draw #3: if (lo & 1) dx = -dx
6fd11be3: ...                              ; LCG draw #4: if (lo & 1) dy = -dy
6fd11bff: mov    ecx, DWORD PTR [esp+0x10] ; y
6fd11c03: mov    edx, DWORD PTR [esp+0x14] ; x
6fd11c07: push   0x0                       ; flags = 0 (NO stall/wander fallback, NO Event-2 delete)
6fd11c09: push   0x1                       ; stepNum = 1
6fd11c0b: add    eax, ecx                  ; targetY = y + dy
6fd11c0d: mov    ecx, DWORD PTR [esp+0x24] ; pGame
6fd11c11: push   eax
6fd11c12: add    esi, edx                  ; targetX = x + dx
6fd11c14: push   esi
6fd11c15: push   0x2                       ; nMode = MONMODE_WALK (2)
6fd11c17: push   0x0                       ; pTarget = NULL
6fd11c19: mov    edx, ebp                  ; pMonster
6fd11c1b: call   0x6fd12540                ; AI_ApproachTarget -> returns eax directly
6fd11c27: ret    0x8
```

### 2. Failure Path via `AI_ApproachTarget` (`0x6FD12540`, `flags = 0`)

At `0x6FD125D4`, `AI_ApproachTarget` calls `MONSTER_StartMode(pGame, &modeChange, 1)`. When pathing fails (e.g. an Iron Wolf town guard `hcIdx=359` in `L75` Kurast Docks whose `AI_ThinkSpecialGuard` `0x6FC39640` calls `AI_IdleWander(pGame, pMonster, 5)` toward a blocked dock subtile):

1. `MONSTER_StartMode` (`0x6FC95E10`) falls back to `MONSTER_StartNeutral` (`0x6FC94E60`), which schedules `MON_EVENT_AI_THINK` at `dwGameFrame + aidel` (`+1` frame for `act3hire`).
2. `AI_ApproachTarget` tests `flags` (`0x6FD125EB` bit 2, `0x6FD1261F` bit 0, `0x6FD1263C` bit 1); since `flags == 0`, all three are skipped and `0` is returned directly to `AI_IdleWander` and its caller.

## Root Cause & Class-of-Bug Sweep

In `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`, the `Memory113c` overloads of sibling helpers already checked `hasHydratedAnimDataTableK2(m)`:

- `AI_ApproachTarget113c` (`0x6FD12540`): `KERNEL_MONSTER_AI_BRIDGE_BY_MEM_113C.has(m) || stepNum <= 1 || hasHydratedAnimDataTableK2(m)`
- `AI_FleeFrom113c` (`0x6FD12D80`): `hasHydratedAnimDataTableK2(m) || opts !== undefined`
- `AI_IdleWander113c` (`0x6FD11B10`): only checked `opts !== undefined` and `KERNEL_MONSTER_AI_BRIDGE_BY_MEM_113C.get(m)`, omitting `hasHydratedAnimDataTableK2(m)`.

In fresh-D2S live/play worlds (`LocalKernelD2gsAdapter113c`), `KERNEL_MONSTER_AI_BRIDGE_BY_MEM_113C` is not registered while `hasHydratedAnimDataTableK2(m)` is `true`. Consequently, `AI_IdleWander113c(m, pGame, pMonster, range)` fell through to its unhydrated legacy fallback, which forced `PATH_SetType(pPath, 6)` and called `AI_Stall113c(m, pGame, pMonster, 15)` on failure — overwriting `act3hire`'s `F+1` `MON_EVENT_AI_THINK` with `F+15` and causing a 10-frame state/packet drift in `L75` (`a3g1-a3q1-golden-bird` F2363/F2373).

All 6 `KERNEL_MONSTER_AI_BRIDGE_BY_MEM_113C` lookup sites in `k2-real-s2c-combat-113c.ts` (`scheduleUnitModeAnimEventsFromMemK2`, `AI_DispatchTargetByAiFlag113c`, `getEquippedWeaponK2`, `MONSTER_StartMode113c`, `AI_Stall113c`, `AI_IdleWander113c`) were audited; only `AI_IdleWander113c` was missing the `hasHydratedAnimDataTableK2(m)` branch.
