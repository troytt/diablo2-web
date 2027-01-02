# D2Game.dll Unit Room Transition Client Sync (`0x6FD01610 -> 0x6FC9B0A0`)

**Source**: Diablo II: Lord of Destruction v1.13c `D2Game.dll` (`ImageBase = 0x6FC20000`)  
**Issue**: `#2081` (`K8b-4` Act 5 Group `A5G1` — Frigid Highlands `L111` `a5g1-a5q2-rescue-barbarians` F2607)

---

## 1. Disassembly (`0x6FD01610` `SUNIT_UpdateUnitPositionAndRoom`)

`D2Game:0x6FD01610` (`eax = pPrevRoomOverride`, `ebx = pUnit`, `[esp+4] = pGame`, `ret 4`) runs whenever a unit's path transitions rooms (walk, run, knockback, teleport via `0x6FD019C0`, pet warp, etc.):

1. Checks `UNITS_GetPathRoomRefreshFlag(pUnit)` (`D2Common.#10142`); returns immediately if `0`.
2. Resolves `edi = pCurRoom = UNITS_GetRoom(pUnit)` (the room the unit just moved into) and `esi = pPrevRoom = pPrevRoomOverride || SUNIT_FindValidNextRoomInAct(pUnit, pGame)`. Returns if `edi == esi`.
3. Performs a sorted merge-diff of the two rooms' client arrays (`pCurRoom->ppClients [+0x48]`, `nClients [+0x78]` vs `pPrevRoom->ppClients [+0x48]`, `nClients [+0x78]`):
   - **Client in `pCurRoom \ pPrevRoom` (unit entered client's active neighborhood)** — main loop (`0x6FD01712..0x6FD01773`) and tail loop (`0x6FD01833..0x6FD0185B`):
     ```asm
     6fd01767: mov  ecx, DWORD PTR [esp+0x2c]  ; pGame
     6fd0176b: push eax                        ; pClient
     6fd0176c: push ebx                        ; pUnit
     6fd0176d: push ecx                        ; pGame
     6fd0176e: call 0x6fc9b0a0                 ; UNIT_SendFullUnitSyncToClient(pGame, pUnit, pClient)
     ```
     There is **no** unit-type filter here: every unit type (`0` player, `1` monster, `2` object, `3` missile, `4` item) other than the client's own player unit triggers `0x6FC9B0A0`.
   - **Client in `pPrevRoom \ pCurRoom` (unit left client's active neighborhood)** — `0x6FD0177F..0x6FD017FA` and `0x6FD016B3..0x6FD018E5`:
     Emits `S2C 0x0A` (`RemoveUnit`) if `pUnit != pClientPlayer && pUnit->dwUnitType != 3` (missiles are never removed via `0x0A`).
4. Clears the path's room-refresh flag (`PATH_SetCurrentRoomInvalid(pPath, 0)`).

## 2. Disassembly (`0x6FC9B0A0` `UNIT_SendFullUnitSyncToClient`, Monster Branch `0x6FC9B45C`)

In the second switch of `0x6FC9B0A0` (`dwUnitType == 1` monster):

```asm
6fc9b45c: mov  edx, DWORD PTR [esp+0x2c]  ; pGame
6fc9b460: push esi                        ; pClient
6fc9b461: push edx                        ; pGame
6fc9b462: mov  eax, ebp                   ; pUnit
6fc9b464: call 0x6fd135c0                 ; D2GAME_MONSTER_SendMonsterMovementSync
```

When a monster (such as `492:imp1` casting skill `330` `Imp Teleport`) teleports from an out-of-range room into a client's active neighborhood via `0x6FD019C0 -> 0x6FD01610 -> 0x6FC9B0A0`, `0x6FC9B0A0` emits:
1. `S2C 0xAC` (`D2GAME_PACKET_SendMonsterAssign`)
2. `S2C 0xAA` (`UNIT_SendAllStatesBitstreamToClient`)
3. `S2C 0x4D` / `0x4C` (via `0x6FD135C0 -> 0x6FD134C0` because the Imp is in skill mode `8` with `pUsedSkill = 330`)
4. Followed at end-of-frame by `S2C 0x15` (`ReassignUnit`) from `UNITFLAGEX_TELEPORTED (0x10000)`.

---

## 3. Disassembly (`0x6FCB71F0` `PETS_WarpPetUnitToRoomAndCoord`)

When warping or resurrecting a pet/mercenary (`0x6FCB723B..0x6FCB724F`):

```asm
6fcb723b: cmp    esi, edi             ; pTargetRoom == pOldRoom?
6fcb723d: je     0x6fcb724f
6fcb723f: push   0x1
6fcb7241: push   ebx                  ; pPetUnit
6fcb7242: call   0x6fc2a6e8           ; UNITS_SetPathRoomRefreshFlag(pPetUnit, 1)
6fcb7247: push   ebp                  ; pGame
6fcb7248: mov    eax, edi             ; eax = pOldRoom (pPrevRoom)
6fcb724a: call   0x6fd01610           ; SUNIT_UpdateUnitPositionAndRoom(pOldRoom, pPetUnit, pGame)
```

`0x6FCB71F0` delegates client synchronization **exclusively** to `0x6FD01610 -> 0x6FC9B0A0`; there is no pre-sync loop before `0x6FD01610`.

---

## 4. Defects Fixed & Complete Class-of-Bug Sweep

1. `SUNIT_UpdateUnitPositionAndRoom113c` (`src/d2kern-113c/game/town-runtime-gap-113c.ts`) previously guarded `unitEnterClientRoomSyncHook113c` with `&& m.u8(pUnit) === 3` (missiles only), passed `pGame ?? 0` instead of resolved `gamePtr`, and used inverted `pOldRoom`/`pNewRoom` local variable names.
2. Because `0x6FD01610` omitted non-missile room-entry sync, three partial pre-sync workarounds had accumulated across callers:
   - `notifyNewlyEnteredRoomClientsK2` before `0x6FD01610` in `MONSTER_StepPath113c` (`k2-real-s2c-combat-113c.ts`)
   - `notifyNewlyEnteredRoomClientsK2` before `0x6FD01610` in player walk step (`replay-kernel-113c.ts`)
   - `syncWarpedPetClientsBeforeUpdate113c` passed as `syncClientsBeforeUpdate` into `PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c` (`k2-w5b2-113c.ts` / `k2-w4b5-113c.ts`), which caused double `0xAC`/`0xAA`/`0x9F`/`0x6D` emission on merc resurrection (`k6s3-crafting-runewords-c2s-monai` F1090) once `0x6FD01610` was fixed.
3. `UNIT_SendFullUnitSyncToClient113c` (`src/d2kern-113c/game/boot-init-gap-a-113c.ts`) passed `dwFlags` (`0`) instead of `pGame` into `D2GAME_MONSTER_SendMonsterMovementSync113c` (`0x6FD135C0`).

All room transitions (walk, run, knockback, monster/player teleport `0x6FD019C0`, and pet/mercenary warp/resurrect `0x6FCB71F0`) now flow uniformly through canonical `0x6FD01610 -> 0x6FC9B0A0`, with all three duplicate pre-sync workarounds removed.
