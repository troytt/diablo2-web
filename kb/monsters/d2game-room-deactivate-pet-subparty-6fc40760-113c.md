# `D2Game.dll` v1.13c — `ROOM_DeactivateMonsterInRoom` (`0x6FC40760`), Pet Unsummon Ordering & Sub-Party Unlink

Documents the Diablo II: Lord of Destruction v1.13c `D2Game.dll` (image base `0x6FC20000`) and `D2Common.dll` room-deactivation sequence for monsters and player-owned pets, including the shared root cause for issues `#2226` and `#2229` (consolidated fix landed in `#2226`).

## 1. `D2Game:0x6FC40760..0x6FC409A1` (`ROOM_DeactivateMonsterInRoom`)

- **Convention**: `eax = pMonster`, `__stdcall(pGame)` (`580B`).
- **Single caller**: tail-jumped from `ROOM_DeactivateAnyUnitInRoom` (`D2Game:0x6FC409B0`, `0x6FC409D2: jmp`), invoked every 12 frames by `GAME_DeactivateUnusedRoomsTick` (`D2Game:0x6FC4CF30`) for rooms with `idleCount > 10` when `D2Common.#10163` (`DUNGEON_CanFreeActiveRoom`) returns non-zero.

### 1.1 Stack-Slot Proof (`0x6FC40785` and `0x6FC407AE..0x6FC407AF`)

1. At entry (`esp = S`), `sub esp, 8` plus 4 pushes (`ebx, ebp, esi, edi`) places `esp = E = S - 0x18`:
   - `[E + 0x10]`: `bIsDead` (local dead/inactive flag).
   - `[E + 0x14]`: temporary `bFlagDead`, reused as `bKeepUnit`.
   - `[E + 0x1C]`: `pGame` stack argument.
2. `0x6FC4076A` calls `0x6FC2A478` (`D2Common.#10331`, `D2Common:0x6FD7FE10`, `UNITS_GetRoom`), which returns via `ret 4` on all 3 exits (`0x6FD7FE52`, `0x6FD7FE57`, `0x6FD7FE5F`), restoring `esp = E` with `ebx = pRoom`.
3. `0x6FC4077C..0x6FC40785` zeroes `ebp` (`bSave = 0`), sets `[E + 0x10] = 0`, and temporarily stores `bFlagDead = u8([esi + 0xC6]) & 1` (`dwFlags & 0x00010000`, `UNITFLAG_DEAD`) in `[E + 0x14]`.
4. `0x6FC40789..0x6FC407A6` sets `bIsDead = 1` if `bFlagDead != 0`, or `(uType == 0 && mode in {0, 0x11})`, or `(uType == 1 && mode in {0, 0x0C})`, or `uType > 1`. No branch bypasses `0x6FC407AE`.
5. `0x6FC407AE..0x6FC407AF`: `push ebx` shifts `esp` to `E - 4`, and `mov dword ptr [esp + 0x18], ebp` writes `0` to `[(E - 4) + 0x18] = [E + 0x14]` (**`bKeepUnit = 0` unconditionally**).
6. Across all `[esp + 0x10/0x14/0x18]` accesses in `0x6FC40760..0x6FC409A1`, `0x6FC408D8` (`mov [esp + 0x14], eax`, storing the return value of `0x6FCB8070`) is the **only** write that can ever set `bKeepUnit` non-zero. Therefore any unit with `UNITFLAG_DEAD` (`u8(+0xC6) & 1 == 1`) is still freed unless `0x6FCB8070` returns non-zero (e.g., a dead hireling with `petType == 7` and a valid player owner).

### 1.2 Exact Execution Order

1. **Level / flag save seed (`0x6FC407B3..0x6FC407D3`)**: `D2Common.#10826` (`DUNGEON_GetLevelIdFromRoom`) -> `D2Common.#10929` (`DRLG_GetLevelDefField94`); sets `bSave = 1` if non-zero or if `([esi + 0xC4] & 0x02000000) != 0`.
2. **Corpse 1-in-3 room LCG (`0x6FC407D8..0x6FC4080C`)**: if `animMode == 0x0C`, advances `pRoom + 0x6C` via `lo * 0x6AC690C5 + hi`, writes `(nextLo, nextHi)` back, and clears `bSave = 0` if `nextLo % 3 != 0`. This **still executes** for dead hirelings (`mode == 12`) in a deactivated room.
3. **Dead state/alignment gate (`0x6FC4080E..0x6FC4082D`)**: when `bIsDead != 0`, clears `bSave = 0` if `D2Common.#10541` (`STATES_CheckStateMask33OnUnit`) `!= 0` or `D2Common.#10830` (`UNIT_GetAlignment`) `== 2`.
4. **Sub-party alignment reset & unlink (`0x6FC4082F..0x6FC4085C`, BEFORE `dwFlags` bit 31)**:
   ```asm
   6fc4082f: cmp  dword ptr [esi + 0xd0], 8
   6fc40836: jge  0x6fc4085e
   6fc40838: test edi, edi                   ; bIsDead
   6fc4083a: jne  0x6fc4085c
   6fc4083c: mov  ebp, 1                     ; bSave = 1
   6fc40841: push ebp                        ; bRefreshStats = 1
   6fc40842: xor  bl, bl                     ; nAlignment = 0
   6fc40844: mov  eax, esi                   ; pUnit
   6fc40846: call 0x6fd00460                 ; SUNIT_SetMonsterAlignmentState(pUnit, 0, 1)
   6fc4084b: mov  ebx, dword ptr [esp + 0x1c] ; pGame
   6fc4084f: mov  edi, ebx
   6fc40851: call 0x6fd0fc60                 ; SUBPARTY_UnlinkUnitFromBucket(pGame, pUnit) -> +0xD0 = 0x0B
   6fc40856: mov  edi, dword ptr [esp + 0x10] ; reload bIsDead
   6fc4085a: jmp  0x6fc40879
   6fc4085c: xor  ebp, ebp                   ; bSave = 0
   ```
   - `0x6FD00460` (`0x6FD00498..0x6FD004BF`) early-returns without mutating alignment when `nAlignment == 0`, `(u32([esi + 0xC4]) >>> 31) != 0`, and `classId` is **not** `0x15F..0x161` (`351..353`, `hydra1..3`). Hydras are the sole pet exemption and do not early-return.
   - `0x6FC4085E..0x6FC40891`: when `bIsDead != 0`, clears `bSave = 0` for `classId in {363, 364}` (`0x16B, 0x16C`) or `uType == 1 && (u8([pMonData + 0x16]) & 0x18) != 0`.
5. **Inline player-owned pet handling (`0x6FC40893..0x6FC408DC`)**: re-reads `[esi + 0xC4]` bit 31 (`UNITFLAG_ISPET`). If set:
   ```asm
   6fc408a0: cmp  ecx, 1                     ; uType == UNIT_MONSTER
   6fc408a5: mov  eax, dword ptr [esi + 0x14] ; pMonsterData
   6fc408ac: mov  eax, dword ptr [eax + 0x28] ; pAiGeneral
   6fc408b3: mov  ecx, dword ptr [eax + 0x28] ; pAiGeneral->pGame
   6fc408ba: mov  edx, dword ptr [eax + 0x2c] ; ownerGuid
   6fc408bd: mov  eax, dword ptr [eax + 0x30] ; ownerType
   6fc408c0: call 0x6fd003a0                 ; SUNIT_GetServerUnit(pAiGame, ownerType, ownerGuid)
   6fc408cb: cmp  dword ptr [edi], 0         ; pOwner->dwUnitType == UNIT_PLAYER
   6fc408d0: push ebx                        ; pGame
   6fc408d1: mov  eax, esi                   ; pUnit
   6fc408d3: call 0x6fcb8070                 ; PETS_UnsummonPetAndCheckNodeStillExists
   6fc408d8: mov  dword ptr [esp + 0x14], eax ; bKeepUnit = ret (sole non-zero write)
   6fc408dc: xor  ebp, ebp                   ; bSave = 0 (always when bit 31 was set)
   ```
   - `0x6FCB8070` resolves `nPetType` via `0x6FCB6600`. When `nPetType != 7` (`hireable`), it calls `0x6FCB7B50(pGame, pOwner, dwPetGuid, 0)` -> `0x6FCB7920(..., bKillMonsterUnit = 0)`, unlinking from `pPlayerPets[nPetType]`, emitting `S2C 0x7A`, and executing `0x6FCB79D2: and dword ptr [eax + 0xC4], 0x7FFFFFFF` (clearing bit 31). It then returns `1` iff `dwPetGuid` remains in `pPlayerPets[nPetType]` (`1` for `hireable` `7`, `0` for all 19 other `PetType`s).
   - Because `0x6FCB8070` runs **after** `0x6FC4082F..0x6FC4085A`, `0x6FD00460` still observes bit 31 set (preserving `align == 2` on non-Hydra pets), and `0x6FC40893` still observes bit 31 set so `0x6FC408DC` unconditionally forces `bSave = 0` (preventing false inactive-room serialization of unsummoned `nRestore == 1` pets).
6. **Flag bit 9 (`0x6FC408DE..0x6FC408F0`)**: re-reads `[esi + 0xC4]`; if `(dwFlags >>> 9) & 1 != 0`, clears `bSave = 0`.
7. **`MonStats2.nRestore` (`0x6FC408F2..0x6FC4094F`)**: resolves `monstats.bin[classId].wMonStatsEx (+0x18)` into `monstats2.bin[exIdx].nRestore (+0x130)`. Out-of-bounds or `0` -> `bSave = 0`; `2` -> `bSave = 1` (even when `bit 31` was set); `1` -> unchanged.
8. **Keep vs. free (`0x6FC4094F..0x6FC409A1`)**: if `bKeepUnit != 0`, sets `[esi + 0xC8] |= 0x100`, calls `0x6FC404E0` (`UNIT_SaveInactiveUnitNode`) if `bSave != 0`, calls `D2Common.#10650` (`UNITROOM_ClearUnitRoom`), and leaves the unit in the server hash. Otherwise calls `0x6FC404E0` if `bSave != 0` and frees via `0x6FD020A0` (`SUNIT_FreeUnit`).

## 2. Why Hirelings Stay at `dwGroupIdx = 0x0B` After Leash Teleport

When an alive hireling (`petType == 7`, `dwGroupIdx < 8`) is left inside a room that deactivates, `0x6FC40851` unlinks it from `pGame + 0x10F8[dwGroupIdx]` and writes `dwGroupIdx (+0xD0) = 0x0B`, while `0x6FCB8070` returns `1` so the hireling stays in the server hash and leash-teleports back on a later frame (`S2C 0xAC` + `0x15`).

In `D2Game.dll`, only `HIRELING_AssignMercenaryToPlayer` (`0x6FC68FC0`, xref `0x6FC69027`) and `NPCS_ResurrectOrReplacePlayerMerc` (`0x6FCE0B90`, xref `0x6FCE0C24`) ever re-insert a hireling into `pGame + 0x10F8[0..7]`. Consequently, the hireling remains unlinked (`+0xD0 = 0x0B`) until it dies and is resurrected (or replaced). Monsters calling `AI_FindNearestPlayerOrAlly` (`0x6FCD1C90`, scanning `pGame + 0x10F8[0..7]`) skip the unlinked hireling and target the player or another ally in the bucket (such as Oak Sage `424`), while monsters scanning rooms via callback modes (e.g., `0x6FCD1BC0` mode `6`) can still acquire it.

## 3. Threat Helper (`D2Game:0x6FCD08A0`) & `0x6FCD1C90`

- `D2Game:0x6FCD08A0..0x6FCD08E4` returns `0` for `pUnit == 0`, `0x0E` (`14`) for `UNIT_PLAYER (0)`, `u8(pMonStats + 0x4E)` (`MonStats.threat`) for `UNIT_MONSTER (1)`, and `0` otherwise.
- `0x6FCD1C90` **never calls `0x6FCD08A0` or reads `MonStats.threat`**; it walks `pGame + 0x10F8[0..7]` in linked-list order and compares unadjusted octile distance (`0x6FCD08F0`: `(2 * max + min) >> 1`) with strict unsigned `<`.
- `0x6FCD08A0` is called at only 4 sites (`0x6FCD154F` mode `11`, `0x6FCD15B0` mode `7`, `0x6FCD1605` mode `6`, `0x6FCD16D3` mode `5`), strictly as a binary threshold (`> 1` vs `<= 1`).
- `SKILLS_SrvDo119_DruidSummon` (`0x6FC66560`, call `0x6FC666B1`) inserts all three Druid spirits (`422` `spiritofbarbs`, `423` `heartofwolverine`, `424` `oaksage`, each with `threat = 8`) plus wolves/grizzly via `0x6FD0FE40(pGame, pPet, pOwner->dwGroupIdx, bAtTail = 0)`. There is no Oak Sage priority defect in `0x6FCD1C90`.

## 4. Class-of-Bug Sweep (1.13c MPQ & `D2Game.dll` Xrefs)

- **`PetType.txt` (20 rows)**:
  - `petType == 7` (`hireable`): `271` `roguehire`, `338` `act2hire`, `359` `act3hire`, `560` `act5hire1`, `561` `act5hire2`. All 5 previously skipped `0x6FC4082F..0x6FC4085A` (staying at `dwGroupIdx < 8`), skipped dead `pRoom + 0x6C` LCG rolls (`0x6FC407D8`), and skipped `nRestore == 2` / VA hits.
  - `petType in {0..6, 8..19}` (19 non-hireable types): previously had bit 31 cleared at `0x6FCB79D2` before `0x6FC40760`, bypassing `0x6FD00460`'s guard and `0x6FC408DC`'s `bSave = 0` clear (causing false inactive-room saves when `nRestore == 1`, including `289..292` golems, `356` `dopplezon`, `357` `valkyrie`, `363..364` skeletons, `417..418` shadows, `428` `druidbear`, and `nRestore == 1` revives).
- **`monstats.bin` (734 rows, stride `0x1A8`) -> `monstats2.bin` (609 rows, stride `0x134`)**:
  - `threat` (`+0x4E`): `0` mismatches against `MonStats.txt` (`0`: 144 rows, `1`: 8 rows [`340..344` bone prison/wall, `392..393` windows, `534` `act5pow`], `> 1`: 582 rows).
  - `nRestore` (`+0x130` via `wMonStatsEx` at `+0x18`): `0`: 18 rows, `1`: 698 rows, `2`: 18 rows (17 unique `monstats2.bin` rows, since `710` `demonspawner` shares `minionspawner8`; 0 hirelings or standard summons).
- **Sub-party xrefs in `D2Game.dll`**:
  - `0x6FD0FE40` (`SUBPARTY_InsertUnitAfterBucketHead`): 15 xrefs total — 1 unreferenced dead-code function (`0x6FC664FB` inside `0x6FC663F0`) and 14/14 live callers ported in `src/server/game/`.
  - `0x6FD0FC60` (`SUBPARTY_UnlinkUnitFromBucket`): 7/7 xrefs ported in `src/server/game/`.
- **Shared `#2229` & `#2226` root cause**: both `#2226` (`k9-diff-hell-g5-sweep`, `F3624 -> F3890`, `corruptrogue3` `classId = 45`) and `#2229` (`k9-diff-hell-g2-sweep` at `seed=13579` with Act 2 merc, `F3444 -> F3723`, `zombie2` `classId = 6`) hit the same hoisted-`0x6FCB8070` room-deactivation defect. Moving `0x6FCB8070` inline into `ROOM_DeactivateMonsterInRoom113c` also covers `stepFallenSliceFrame113c`'s raw-memory overload (`src/server/game/replay-kernel-113c.ts`, `GAME_DeactivateUnusedRoomsTick113c(m, pGame)` at line `4465`) and all direct callers of `ROOM_DeactivateAnyUnitInRoom113c` / `ROOM_DeactivateMonsterInRoom113c`.

## 5. Kernel Fixes Applied

- `src/server/game/act-rooms-113c.ts`: in `ROOM_DeactivateMonsterInRoom113c` (`0x6FC40760`), separate `bFlagDead = u8(pUnit + 0xC6) & 1` from `let bKeepUnit = 0` per `0x6FC407AE..0x6FC407AF`, re-read `pUnit + 0xC4` at `0x6FC40893` and `0x6FC408DE`, and directly invoke `SUNIT_GetServerUnit113c` (`0x6FD003A0`) + `PETS_UnsummonPetAndCheckNodeStillExists_6FCB8070_113c` (`0x6FCB8070`, imported from `./k2-w8b2-113c.ts`) inline after `0x6FD00460`/`0x6FD0FC60`.
- `src/server/game/replay-kernel-113c.ts`: remove `deactivateUnusedRoomsTickWithItemBitstream113c` (which hoisted `0x6FCB8070` ahead of `0x6FC409B0` and short-circuited kept hirelings), call `GAME_DeactivateUnusedRoomsTick113c` directly, and drop the 3 unused imports (`UNITROOM_ClearUnitRoom113c`, `ROOM_DeactivateAnyUnitInRoom113c`, `PETS_UnsummonPetAndCheckNodeStillExists_6FCB8070_113c`).
