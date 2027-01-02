# D2Game.dll v1.13c Room-Sync Monster Target Client Check (`0x6FD135C0` -> `0x6FC69A50`)

## Summary

When `ROOM_ActivateRoomForClient` (`D2Game.dll@0x6FCBDC10`) streams a newly activated room and its units to a client (`0x07 AddRoom`, `0xAC AssignNpc`, followed by `D2GAME_MONSTER_SendMonsterMovementSync` at `0x6FD135C0`), a monster in Room A may already have `pPath->pTargetUnit` pointing to another monster or friendly NPC (e.g. `453:minion1` chasing `522:act5barb1` in `L110` Bloody Foothills) whose own room Room B has **not yet** been activated for `pClient` (`pTargetRoom->nNumClients == 0`).

In real 1.13c `D2Game.dll`, `0x6FD135C0` unconditionally calls `UNITROOM_IsClientInUnitRoom` (`0x6FC69A50`). Because `0x6FC69A50` returns `0` whenever `pTargetRoom->nNumClients == 0`, `0x6FD135C0` clears `pTargetUnit = 0` and falls back to **`S2C 0x67` (`NpcMove` coordinate move)** instead of emitting **`S2C 0x68` (`NpcMoveToTarget` referencing a unit GUID not yet known to the client)**.

## Verified `D2Game.dll` Disassembly (Image Base `0x6FC20000`)

### `0x6FD135C0` (`D2GAME_MONSTER_SendMonsterMovementSync`)

```asm
6fd13647: mov    eax, DWORD PTR [edi+0x2c]      ; pPath
6fd1364a: push   eax
6fd1364b: call   0x6fc2a598                     ; D2Common.#10695 PATH_GetTargetUnit
6fd13650: cmp    eax, edi
6fd13652: jne    0x6fd1365c
6fd13654: xor    esi, esi                       ; self-target -> clear
6fd13656: mov    DWORD PTR [esp+0x18], esi
6fd1365a: jmp    0x6fd13671
6fd1365c: test   eax, eax
6fd1365e: mov    DWORD PTR [esp+0x18], eax      ; pTargetUnit
6fd13662: je     0x6fd1366d
6fd13664: call   0x6fc69a50                     ; UNITROOM_IsClientInUnitRoom(eax=pTargetUnit, esi=pClient)
6fd13669: test   eax, eax
6fd1366b: je     0x6fd13677                     ; NOT in client's active rooms -> clear pTargetUnit!
6fd1366d: mov    esi, DWORD PTR [esp+0x18]
6fd13671: cmp    DWORD PTR [ebp+0x0], 0x0       ; modeRow.allowTargetUnit
6fd13675: jne    0x6fd13683
6fd13677: mov    DWORD PTR [esp+0x18], 0x0      ; pTargetUnit = NULL -> emit S2C 0x67
6fd1367f: mov    esi, DWORD PTR [esp+0x18]
```

### `0x6FC69A50` (`UNITROOM_IsClientInUnitRoom`)

```asm
6fc69a50: push   eax                            ; pUnit
6fc69a51: call   0x6fc2a478                     ; D2Common.#10342 UNITS_GetRoom
6fc69a56: test   eax, eax
6fc69a58: jne    0x6fc69a5b
6fc69a5a: ret                                   ; pRoom == NULL -> return 0
6fc69a5b: mov    ecx, DWORD PTR [eax+0x78]      ; nNumClients
6fc69a5e: mov    edx, DWORD PTR [eax+0x48]      ; ppClients
6fc69a61: xor    eax, eax
6fc69a63: test   ecx, ecx
6fc69a65: jbe    0x6fc69a71                     ; nNumClients == 0 -> return 0 (NO fallback!)
6fc69a67: cmp    DWORD PTR [edx+eax*4], esi
6fc69a6a: je     0x6fc69a74                     ; found pClient -> return 1
6fc69a6c: inc    eax
6fc69a6d: cmp    eax, ecx
6fc69a6f: jb     0x6fc69a67
6fc69a71: xor    eax, eax
6fc69a73: ret
6fc69a74: mov    eax, 0x1
6fc69a79: ret
```

## Class-of-Bug Sweep in `src/d2kern-113c/`

Audited all `checkMonsterTargetValid` callbacks across `src/d2kern-113c/game/`:
1. `src/d2kern-113c/game/act-rooms-113c.ts` (`ROOM_ActivateRoomForClient113c`): previously returned `1` when `pTargetRoom->nNumClients === 0`. Fixed to delegate directly to `UNITROOM_IsClientInUnitRoom113c(mem, pTarget, pClient)`.
2. `src/d2kern-113c/game/boot-init-gap-a-113c.ts` (`buildFullMonsterMovementSyncCallees113c`): had the identical stale `nNumClients === 0 ? 1 : 0` fallback. Fixed to delegate directly to `UNITROOM_IsClientInUnitRoom113c(mem, pTarget, pClient)`.
3. `src/d2kern-113c/game/replay-kernel-113c.ts` (`monsterSyncCallees.checkMonsterTargetValid`): already guarded on `world.hasFullDrlg === true` (returning `UNITROOM_IsClientInUnitRoom113c` directly for full DRLG games).

## Reproduction Evidence

Observed in `a5g1-bloody-foothills-seed1` (`seed=12345`, `L110`) at frame `536`:
- Room `(0x3c8, 0x408)` activated before adjacent room `(0x3d0, 0x408)`.
- `453:minion1` (`uid=0x4f`) in room `(0x3c8, 0x408)` targeted `522:act5barb1` (`uid=0x4d`) in room `(0x3d0, 0x408)`.
- Real 1.13c `D2Game.dll` emitted `674f000000010b133f1401000d4b0005` (`S2C 0x67`); before the fix, the TS kernel emitted `684f000000000b134214014d00000001000d4b0005` (`S2C 0x68`).
- After removing the stale `nNumClients === 0` fallback in both `act-rooms-113c.ts` and `boot-init-gap-a-113c.ts`, `a5g1-bloody-foothills-seed1` matched real 1.13c DLLs across all `2782/2782` frames with zero packet or unit-state divergences.
