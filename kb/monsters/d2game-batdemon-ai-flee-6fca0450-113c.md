# `D2Game.dll` `BatDemon` AI (`0x6FCA0450`) & `AI_FleeFrom` (`0x6FD12D80`) Calling Convention

## Summary

Authoritative Diablo II: Lord of Destruction v1.13c disassembly of `AI_RegeneratingMultiStateMonster` (`D2Game.dll:0x6FCA0450`, `MonAI` index `29` = `BatDemon`: `batdemon1..5`, `hcIdx` `136..140` / `283` / `556`) and its three low-life / post-melee retreat calls into `AI_FleeFrom` (`0x6FD12D80`).

## Authoritative 1.13c Disassembly (`D2Game.dll`)

### 1. `AI_FleeFrom` (`0x6FD12D80`) `__usercall` Signature

```asm
; int __usercall AI_FleeFrom(D2UnitStrc* pFrom@<eax>, D2GameStrc* pGame, D2UnitStrc* pMonster, int nDistSteps, BOOL bRun)
6fd12d80: push   ecx
6fd12d81: push   ebx
6fd12d82: mov    ebx, DWORD PTR [esp+0x10] ; pMonster (stack arg 2)
6fd12d86: push   ebp
6fd12d87: mov    ebp, DWORD PTR [esp+0x1c] ; bRun (stack arg 4)
6fd12d8b: push   esi
6fd12d8c: push   edi
6fd12d8d: xor    edi, edi
6fd12d8f: cmp    ebx, edi                  ; pMonster == NULL?
6fd12d91: mov    esi, eax                  ; esi = pFrom (@<eax>)
6fd12d93: je     0x6fd12eef
6fd12d99: cmp    esi, edi                  ; pFrom == NULL?
6fd12d9b: je     0x6fd12eef
...
6fd12ed3: push   edx                       ; bRun ? 4 : 0
6fd12ed4: push   0x1                       ; bUseTargetCoords = 1
6fd12ed6: push   eax                       ; targetY = mY + nDist * sy
6fd12ed7: push   ecx                       ; targetX = mX + nDist * sx
6fd12ed8: mov    ecx, DWORD PTR [esp+0x28] ; pGame (stack arg 1)
6fd12edc: push   0x2                       ; nMode = MONMODE_WALK (2)
6fd12ede: push   0x0                       ; pTargetUnit = NULL (coord move -> S2C 0x67)
6fd12ee0: mov    edx, ebx                  ; pMonster
6fd12ee2: call   0x6fd12540                ; AI_ApproachTarget
```

### 2. `AI_RegeneratingMultiStateMonster` (`0x6FCA0450`) Retreat Call Sites

In `0x6FCA0450`, `ebp = pGame`, `esi = pUnit` (the `BatDemon`), `edi = pTarget`, `edx = STATLIST_GetUnitLifePercent(pUnit)` (`0x6FC2A718`):

1. **State `2` low-life flee (`0x6FCA0575..0x6FCA0595`)**: when `lifePct < aip1` (`MonStats + nDiff*2 + 0x56`, `33` for `batdemon2`), calls `AI_FleeFrom(pFrom=edi, pGame=ebp, pMonster=esi, nDist=0x0f, bRun=0)` -> if non-zero, transitions `pAiControl->dwState (+0x14) = 4` (perch & regenerate) and emits `S2C 0x67` (`NPCMove` to escape coord).
2. **State `3` low-life flee (`0x6FCA05DF..0x6FCA060F`)**: when `lifePct < aip1`, calls `AI_FleeFrom(pFrom=edi, pGame=ebp, pMonster=esi, nDist=0x0f, bRun=0)` -> if non-zero, sets `dwState = 4` and emits `S2C 0x67`.
3. **State `3` melee hit-and-run retreat (`0x6FCA0687..0x6FCA06A6`)**: when `MONSTER_HasAlwaysChaseFlag` is non-zero and `roll(100) < aip2` (`+0x5c`), calls `AI_FleeFrom(pFrom=edi, pGame=ebp, pMonster=esi, nDist=0x0c, bRun=0)` -> if non-zero, sets `dwState = 2`.

```asm
; State 3 low-life flee at 0x6FCA05DF..0x6FCA060F
6fca05e7: movsx  ecx, WORD PTR [eax+ecx*2+0x56] ; aip1
6fca05ec: cmp    edx, ecx                       ; lifePct < aip1?
6fca05ee: jge    0x6fca0612
6fca05f0: push   0x0                            ; bRun = 0
6fca05f2: push   0xf                            ; nDist = 15
6fca05f4: push   esi                            ; pMonster = pUnit
6fca05f5: push   ebp                            ; pGame
6fca05f6: mov    eax, edi                       ; pFrom = pTarget
6fca05f8: call   0x6fd12d80                     ; AI_FleeFrom
6fca05fd: test   eax, eax
6fca05ff: je     0x6fca0612
6fca0604: mov    DWORD PTR [ebx+0x14], 0x4      ; pAiControl->dwState = 4
```

## Root Cause & Class-of-Bug Sweep

In `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`, the `Memory113c` overload of `AI_FleeFrom113c` takes `(m, pGame, pMonster, pFrom, distSteps, bRun)`. The three call sites in `AI_RegeneratingMultiStateMonster_6FCA0450_113c` (`src/d2kern-113c/game/k2-w3b8-113c.ts`) passed the x86 register-first order `(m, pTarget, pGame, pUnit, ...)` instead of `(m, pGame, pUnit, pTarget, ...)`, causing `AI_FleeFrom113c` to fail and fall through to `aiApproachTarget6FD12540` (`S2C 0x68` toward player instead of `S2C 0x67` fleeing away).

All other `AI_FleeFrom113c` call sites across `src/d2kern-113c/game/` (`k2-w13b1`, `k2-w5b6`, `k2-w6b2`, `ai-fallen`, `town-runtime-gap`, `k2-w9b1`, `k2-real-s2c-combat`, `k2-w7b3`, `k2-w7b1`, `k2-w4b7`, `k2-w11b1`, `k2-w6b3`, `k2-w6b1`) were audited and verified to pass `(m, pGame, pMonster, pFrom, ...)`.
