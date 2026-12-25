# `D2Game.dll` Failed `.d2s` Join Rollback, `SUNIT_FreeUnit` (`0x6FD020A0`), and `dwGroupIdx` (`+0xD0`) `0x0B` Sentinel Invariant

## Scope & Binary Provenance

Authoritative disassembly from unmodified **Diablo II: Lord of Destruction v1.13c** binaries (`D2Common.dll` ImageBase `0x6FD50000`, `D2Game.dll` ImageBase `0x6FC20000`) for Issue `#2214` (`[B1](b)` and `[I1]`):

- `D2Common.#11153` (`0x6FD7F370`, `UNIT_Alloc`) vs all 36 `D2Game.dll` call sites (`thunk 0x6FC2A6B8`)
- `D2Game:0x6FD0FD40` (`SUBPARTY_ClearUnitBucketList`) and `0x6FD0FC60` (`SUBPARTY_UnlinkUnitFromBucket`)
- `D2Game:0x6FD020A0` (`SUNIT_FreeUnit`) and `0x6FC587E0` (`PLAYER_DestroyPlayerUnitResources`)
- `D2Game:0x6FCB7640` (`PETS_FreePlayerPetTable`), `0x6FCB7420` (`PETS_CleanupOrMarkDeadPetSlot`), and `0x6FCB77E0` (`PETS_KillOrUnsummonPetByGuid`)
- `D2Game:0x6FD0CF30` (`PLAYERSAVE_LoadCorpseSection`, `0x6FD0D18A..0x6FD0D233`)
- `D2Game:0x6FD0DD1F..0x6FD0DD67` (`PLAYERSAVE_ReadPlayerSaveData` rollback)
- `D2Game:0x6FC4E3B7..0x6FC4E3FF` (`EnterGame` rejection path) and `0x6FC6B7F0` (`CLIENTS_RemoveClientFromGameAndFree`)
- `D2Common.#10885` (`0x6FD8B500`), `#10622` (`0x6FD8CC40`), `#10043` (`0x6FD8C810`), `#11002` (`0x6FD80880`)

---

## 1. `D2Common.#11153` (`0x6FD7F370`) vs `D2Game.dll` `+0xD0` (`dwGroupIdx`) `0x0B` Sentinel

### 1.1 `D2Common.dll` `0x6FD7F370..0x6FD7F3D3` (`UNIT_Alloc`)

```asm
6fd7f383: mov    edx, 0xf4          ; sizeof(D2UnitStrc) = 244 bytes
6fd7f388: mov    ecx, ebx           ; pMemPool
6fd7f38a: call   0x6fd59222         ; Fog.#10045 alloc
6fd7f38f: mov    esi, eax
6fd7f391: xor    eax, eax
6fd7f393: mov    ecx, 0x3d          ; 0x3D * 4 = 0xF4 bytes
6fd7f398: mov    edi, esi
6fd7f39a: rep stosd                 ; zero-fills entire D2UnitStrc (including +0xD0 = 0!)
6fd7f39c: mov    eax, [esp+0x14]    ; unitType
6fd7f3a0: mov    [esi], eax         ; +0x00 dwUnitType
6fd7f3a2: dec    eax
6fd7f3a3: mov    [esi+8], ebx       ; +0x08 pMemPool
6fd7f3a6: jne    0x6fd7f3ce         ; if unitType == 1 (UNIT_MONSTER):
6fd7f3b4: mov    edx, 0x60          ;   alloc 0x60-byte D2MonsterDataStrc
6fd7f3bb: call   0x6fd59222
6fd7f3c9: mov    [esi+0x14], edi    ;   +0x14 pMonsterData (zero-filled)
6fd7f3d3: ret    8
```

`D2Common.#11153` **never** writes `0x0B` to `[pUnit + 0xD0]`; it leaves `+0xD0` as `0`.

### 1.2 All 36 `D2Game.dll` Call Sites to `D2Common.#11153` (`thunk 0x6FC2A6B8`, IAT `0x6FD18464`)

Scanning the entire `.text` section of `D2Game.dll` for `E8 rel32` targeting thunk `0x6FC2A6B8` (`jmp dword ptr [0x6FD18464]` -> `D2Common.#11153`) finds exactly **36 call sites** (including `SUNIT_AllocUnitData` `0x6FD01DF8 -> 0x6FD01EAF`, corpse load `0x6FD0D035 -> 0x6FD0D0B9`, player save load `0x6FD0D58F -> 0x6FD0D613`, monster spawns `0x6FC750EA`, `0x6FC7588F`, object/missile/item spawns across `0x6FC4FB93..0x6FD0D58F`). **36 / 36** explicitly execute:

```asm
mov dword ptr [reg + 0xd0], 0xb
```

immediately after allocation.

**TS Implementation Contract**:
- `UNIT_Alloc113c` (`src/server/common/unit.ts`, `@va D2Common:0x6FD7F370`) stays 100% byte-faithful to `D2Common.#11153` (leaving `+0xD0 === 0` so `D2Common.#11153` vector tests stay byte-exact).
- `UNITS_Create113c` (`src/server/common/unit.ts`, non-VA factory used by `src/server-host/` and tests) writes `m.setU32((pUnit + 0xd0) >>> 0, 0x0b)`.
- Every `UNIT_Alloc113c` call site in `src/server/game/*.ts` writes `+0xD0 = 0x0B`, and adopted/synthetic players in `src/server-host/d2gs-kernel-bridge-113c.ts` guard against a false `0` bucket index when not linked in `pGame + 0x10F8[0]`.

---

## 2. Sub-Party Bucket Bounds (`0x6FD0FD40` & `0x6FD0FC60`)

`pGame + 0x10F8` (`pSubPartyBuckets`) holds **10** linked-list head pointers (`0..7` for players, `8..9` for non-player buckets).

### 2.1 `SUBPARTY_ClearUnitBucketList` (`D2Game:0x6FD0FD40..0x6FD0FDAA`)

```asm
6fd0fd40: test   edi, edi                 ; pGame != 0
6fd0fd44: test   eax, eax                 ; pUnit != 0
6fd0fd48: mov    ecx, [eax]               ; dwUnitType in {0, 1}
6fd0fd54: mov    ebx, [eax+0xd0]          ; nBucket = pUnit->dwGroupIdx
6fd0fd5a: cmp    ebx, 0xb                 ; sentinel 0x0B check only (no >= 10 check in DLL)
6fd0fd5d: je     0x6fd0fda9
6fd0fd5f: mov    edx, [edi+ebx*4+0x10f8]  ; pHead = pGame->pSubPartyBuckets[nBucket]
6fd0fd70: mov    eax, [edx]               ; pNodeUnit = pNode->pUnit
6fd0fd74: mov    esi, [edx+8]             ; pNext = pNode->pNext
6fd0fd79: mov    [eax+0xd0], 0xb          ; reset pNodeUnit->dwGroupIdx = 0x0B
6fd0fd92: call   0x6fc2a2ec               ; Fog.#10046 free pNode
6fd0fd9e: mov    [edi+ebx*4+0x10f8], 0    ; clear bucket head
```

### 2.2 `SUBPARTY_UnlinkUnitFromBucket` (`D2Game:0x6FD0FC60..0x6FD0FD30`)

Same entry check (`pGame != 0`, `pUnit != 0`, `unitType in {0, 1}`, `dwGroupIdx == 0x0B` skip), indexing `[pGame + listIdx*4 + 0x10F8]` (`listIdx < 8` skips sentinel head `[pHead + 0x08]`; `listIdx ∈ {8, 9}` walks from `pHead`), freeing the 16-byte node, and resetting `[pUnit + 0xD0] = 0x0B`.

**TS Guard (`src/server/game/k2-w5b9-113c.ts`, `src/server/game/a1c-post150-f150-f276-113c.ts`)**: Both functions guard `if ((nBucket >>> 0) >= 10) return`, covering sentinel `0x0B`, index `10`, negative integers, and any out-of-bounds value while preserving exact behavior on valid buckets `0..9`.

---

## 3. `SUNIT_FreeUnit` (`D2Game:0x6FD020A0`) & `PLAYER_DestroyPlayerUnitResources` (`D2Game:0x6FC587E0`)

### 3.1 `SUNIT_FreeUnit` (`0x6FD020A0..0x6FD021CE`, 303 B; jump table `0x6FD021D0`, 24 B)

Calling convention: custom/fastcall `ecx = pGame` (`edi`), `edx = pUnit` (`esi`), `ret` (0 stack bytes popped).

1. Prologue & asserts (`0x6FD020A0..0x6FD020D9`): `edi = ecx` (`pGame`), `esi = edx` (`pUnit`), `ebp = 0`; asserts `pGame != 0` (`SUnit.cpp:0x5A`, line 90), `pUnit != 0` (`0x5D`, line 93), and signed `[pUnit] < 6` (`0x62`, line 98) via `Fog.#10265` (`0x6FC2A2DA`) + `Fog.#10024` (`0x6FC2A2C2`).
2. `0x6FD020DD`: `SUNIT_DeactivateAndRemoveUnit(pGame, pUnit, 0)` (`0x6FD00C80`, `edi = pGame`, `eax = pUnit`, `[esp+4] = 0`) — cancels player interaction (`0x6FD00BF0`), removes path collision (`D2Common.#10505`; for `dwUnitType` `0..3` at `0x6FD00CB4`, `case 3` jumps to `0x6FD00CC8`), removes from room (`D2Common.#11016`), and unlinks from the `pGame` server-unit hash (`0x6FD002A0`, offsets `0x1120`/`0x1320`/`0x1520`/`0x1920`/`0x1720`/`0x1B20` for types `0..5`).
3. `0x6FD020E2..0x6FD020EE`: if `[pUnit + 0x74] != 0`, calls `0x6FC53FF0` (`edi = pGame`, `edx = [pUnit + 0x74]`, `QUESTS_FreeUnitQuestChain`) and zeroes `[pUnit + 0x74]`.
4. Switch unsigned `[pUnit]` (`cmp eax, 5; ja 0x6fd021b6`) via jump table `0x6FD021D0` (`0 -> 0x6FD02104`, `1 -> 0x6FD0213F`, `2 -> 0x6FD02160`, `3 -> 0x6FD02185`, `4 -> 0x6FD021A1`, `5 -> 0x6FD021B0`). Exact native register/stack ABIs (verified from each callee prologue):

| `dwUnitType` | Label VA | Native `D2Game.dll` calls & exact register/stack ABI |
|---|---|---|
| `0` (`UNIT_PLAYER`) | `0x6FD02104` | `0x6FD02106`: `0x6FD0FD40` (`SUBPARTY_ClearUnitBucketList`, `edi = pGame`, `eax = pUnit`); `0x6FD0210F`: `0x6FC586F0` (`PLAYER_DestroyPlayerTownPortalPair`, `eax = pUnit`, `ebx = pGame` — asserts `pPlayerData != 0` at `Player.cpp:0x25C`); `0x6FD02117`: `0x6FCBC840` (`PARTY_LeavePartyForPlayer`, `eax = pUnit`, `[esp+4] = pGame`); `0x6FD02120`: `0x6FC587E0` (`PLAYER_DestroyPlayerUnitResources`, `eax = pUnit`, `ecx = pGame`); `0x6FD02125..0x6FD0213A`: if `[esi+0x2C] != 0`, `0x6FC2A58C` -> `D2Common.#10692` (`0x6FD84DC0`, `PATH_FreeDynamicPath`, `stdcall([edi+0x1C], [esi+0x2C])`) and `[esi+0x2C] = 0`. |
| `1` (`UNIT_MONSTER`) | `0x6FD0213F` | `0x6FD0FC60` (`SUBPARTY_UnlinkUnitFromBucket`, `edi = pGame`, `esi = pUnit`); if `[esi+0x2C] != 0`, `D2Common.#10692([edi+0x1C], [esi+0x2C])` and `[esi+0x2C] = 0`; `0x6FCCFB90` (`MONSTER_DestroyMonsterUnit`, `esi = pUnit`, `[esp+4] = pGame`). |
| `2` (`UNIT_OBJECT`) | `0x6FD02160` | `0x6FC4EE60` (`OBJECT_DestroyObjectUnit`, `eax = pGame`, `esi = pUnit`); `0x6FC2A5BC` -> `D2Common.#10234` (`0x6FD7F3E0`, `stdcall(pUnit)`); `0x6FC2A2EC` -> `Fog.#10046(ecx=[edi+0x1C], edx=[esi+0x14], "..\\Source\\D2Game\\UNIT\\SUnit.cpp", 0xA5, 0)` (does not zero `[esi+0x14]`). |
| `3` (`UNIT_MISSILE`) | `0x6FD02185` | If `[esi+0x2C] != 0`, `D2Common.#10692([edi+0x1C], [esi+0x2C])` and `[esi+0x2C] = 0`; `0x6FD02199`: `push edi; call 0x6FC8F880` (`MISSILE_DestroyDataAndEvents`, **`esi = pUnit` (missile), `[esp+4] = edi = pGame`**). |
| `4` (`UNIT_ITEM`) | `0x6FD021A1` | `0x6FC30700` (`edi = pGame`, `esi = pUnit`); `0x6FC2A652` -> `D2Common.#11095` (`0x6FD7A5C0`, `stdcall([edi+0x1C], pUnit)`); `D2Common.#10234(pUnit)`. |
| `5` (`UNIT_TILE`) | `0x6FD021B0` | Shares tail of `case 4`: `D2Common.#10234(pUnit)`. |

5. Common tail (`0x6FD021B6..0x6FD021CE`): `0x6FD021B8`: `0x6FC57220` (`edi = pGame`, `ebx = pUnit` — frees `[pUnit+0x90]` chain via `+0x1C`, zeroes `[pUnit+0x90]`); `0x6FD021BF`: `0x6FC99FE0` (`edi = pUnit` — frees `[pUnit+0xEC]` list via `+0x00`, zeroes `[pUnit+0xEC]` and `[pUnit+0xF0]`); `0x6FD021C5`: `0x6FC2A5CE` -> `D2Common.#10124` (`0x6FD83990`, `UNITS_FreeUnit(pUnit)` — frees statlist/skilllist, writes `dwUnitType = 6`, `dwUnitId = 0xFFFFFFFF`, frees `pUnit`).

#### `case 3` (`UNIT_MISSILE`) Teardown Chain & Issue `#2220` (`pGame + 0xDC` Alias)

- **`MISSILE_DestroyDataAndEvents` (`D2Game:0x6FC8F880..0x6FC8F896`, 23 B; `esi = pMissile`, `[esp+4] = pGame`, `ret 4`)** — sole direct xref in `D2Game.dll` is `0x6FD0219A`:
  ```asm
  6fc8f880: test   esi, esi                 ; pMissile == 0 -> early return
  6fc8f882: je     0x6fc8f894
  6fc8f884: push   esi
  6fc8f885: call   0x6fc2b0e4               ; jmp [0x6fd18b2c] -> D2Common.#10178 (0x6FDBA350)
  6fc8f88a: mov    eax, [esp+4]             ; pGame (pushed at 0x6FD02199)
  6fc8f88e: push   esi                      ; pMissile
  6fc8f88f: call   0x6fcae880               ; EVENT_RemoveUnitEvents(eax=pGame, [esp+4]=pMissile)
  6fc8f894: ret    4
  ```
- **`MISSILE_FreeMissileData` (`D2Common.#10178`, `D2Common:0x6FDBA350..0x6FDBA380`, 49 B; `stdcall(pMissile)`)**: returns immediately if `pMissile == 0`, `[pMissile] != 3` (`UNIT_MISSILE`), or `[pMissile + 0x14] == 0`; otherwise frees `[pMissile + 0x14]` via `Fog.#10046` (`ecx = [pMissile + 8]`, `edx = [pMissile + 0x14]`, `"..\\Source\\D2Common\\UNITS\\Missile.cpp"`, line `0x3E`, `0`) and zeroes `[pMissile + 0x14]`.
- **`EVENT_RemoveUnitEvents` (`D2Game:0x6FCAE880..0x6FCAE8BB`, 60 B; `eax = pGame`, `[esp+4] = pUnit`, `ret 4`)**: returns immediately if `pUnit == 0`; walks `eax = [pUnit + 0xDC]` (`pEventFirst`) saving `esi = [eax + 0x24]` (`pUnitNext`), calls `0x6FCAE6F0` (`EVENT_FreeNode(eax=pNode, edi=pGame)`), writes `[eax + 8] = 0` (`pNode->pUnit = 0`, including when `EVENT_FLAG_FIRING` `0x01` defers the free via `EVENT_FLAG_DEFERRED_FREE` `0x08`), and writes `[pUnit + 0xDC] = 0`.
- **MPQ / table provenance**: `SUNIT_FreeUnit` `case 3`, `0x6FC8F880`, `D2Common.#10178`, `0x6FCAE880`, and `ROOM_DeactivateAnyUnitInRoom` `case 3` perform **zero** `sgptDataTables` / MPQ reads. Upstream caller `MISSILE_DispatchFrameTick` (`D2Game:0x6FC5E3F0`) reads `Missiles.bin` `+0x05` against byte offsets `0x08` and `0x0C` into `gdwBitMasks` (`u32[]` at `[0x6FD18BE0]`) — masks `0x04` (bit 2, `gdwBitMasks[2]`, `0x6FC5E4CB..0x6FC5E4D6`) and `0x08` (bit 3, `gdwBitMasks[3]`, `0x6FC5E484..0x6FC5E494`) — and dispatches `wSrvDoFunc` (`+0x0C`) via table `0x6FD2D970`, calling `SUNIT_FreeUnit` (`0x6FD020A0`) when it returns `2` (`0x6FC5E4E2..0x6FC5E4FE`).
- **Idle-room deactivation & `pGame + 0xDC` root cause (`#2220`)**:
  - `GAME_DeactivateUnusedRoomsTick` (`D2Game:0x6FC4CF30..0x6FC4CFC8`, 153 B, `stdcall(pGame)`) walks `pGame + 0xBC[0..4]` for rooms with `idleCount > 10` (`cmp eax, 0xa; jle`) and `canFree != 0`, walks `pRoom + 0x74` via `[esi + 0xE8]`, pushes `pGame`, and calls `ROOM_DeactivateAnyUnitInRoom` (`D2Game:0x6FC409B0`, jump table `0x6FC40B18`, `esi = pUnit`, `[esp+4] = pGame`). Its `case 3` (`0x6FC40A81`, shared tail; `cmp edi, 4; je 0x6fc40a91` skips only `dwUnitType == 4` `UNIT_ITEM`) skips serialization and unconditionally calls `SUNIT_FreeUnit(pGame, pUnit)` (`0x6FD020A0`).
  - Per `MONREG_FindOrAllocActRoomNode` (`D2Game:0x6FC3E96A`: `mov esi, [ebp + ecx*4 + 0xd8]`), `pGame + 0xD8` is the 5-element per-act inactive-room node list head array (`pMonRegRoomNodes[0..4]`), so **`pGame + 0xDC` is Act 2 (`nAct = 1`) `pMonRegRoomNodes[1]`**.
  - Passing swapped `(m, pGame, pUnit)` to `MISSILE_DestroyDataAndEvents113c` in `SUNIT_FreeUnit113c` (`src/server/game/replay-final11-113c.ts`, `case 3`) skipped freeing `pUnit + 0x14` (and zeroed `pGame + 0x14` whenever `*(u32*)(pGame + 0x00) === 3`) and invoked `EVENT_RemoveUnitEvents113c(m, pUnit, pGame)`, reading `pGame + 0xDC` (`pMonRegRoomNodes[1]`) instead of `pUnit->pEventFirst`. When `pGame + 0xDC !== 0`, `EVENT_FreeNode113c` dereferenced `*(u32*)(pUnit + 0xB8)` (`0`), throwing `SparseMemory113c: NULL base` (or corrupting `cur + 0x02 |= 0x08`, `cur + 0x08 = 0`, and `pGame + 0xDC = 0` if `*(u8*)(cur + 0x02) & 0x01` was set); when `0`, it leaked `pUnit + 0xDC` pointing at the freed missile. Fixed in `#2220` by calling `MISSILE_DestroyDataAndEvents113c(m, pUnit, pGame)`.

### 3.2 `PLAYER_DestroyPlayerUnitResources` (`0x6FC587E0..0x6FC5884F`)

Exact 12-call order:
1. `0x6FC587E8`: `PETS_FreePlayerPetTable(pGame, pPlayer)` (`0x6FCB7640`)
2. `0x6FC587F0`: `PARTY_LeavePartyForPlayer(pPlayer, pGame)` (`0x6FCBC840`)
3. `0x6FC587F9`: `PLAYERLIST_FreeAllPlayerRelations(pPlayer, pGame)` (`0x6FD10390`)
4. `0x6FC587FF`: `SUNITDMG_FreeAttackerCombatList(pPlayer, pGame)` (`0x6FCFA750`)
5. `0x6FC58806`: `PLAYER_FreePlayerCorpses(pPlayer, pGame)` (`0x6FC579E0`)
6. `0x6FC5880D`: `SUNIT_ClearUnitInventoryItems(pGame, pPlayer)` (`0x6FD01110`)
7. `0x6FC58816`: `D2Common.#10820` (`INVENTORY_FreeInventory(pPlayer->pInventory)`)
8. `0x6FC5881E`: `ARENA_FreePlayerArenaUnit(pPlayer, pGame)` (`0x6FCD2480`)
9. `0x6FC58827`: `PLAYER_FreePlayerDataQuestAndList98(pPlayer, pGame)` (`0x6FC576B0`)
10. `0x6FC58831`: `D2Common.#11002` (`UNITS_FreePlayerData(pMemPool, pPlayer)`, `0x6FD80880`) — validates/writes `0x0102` magic at `[pPlayerData + 0x1C/+0x20/+0x24]` and zeroes `[pPlayer + 0x14]`.
11. `0x6FC58836..0x6FC58845`: if `[pPlayer + 0xA4] != 0`, calls `D2Common.#10422` (`CHAT_FreeHoverMsg`, `0x6FD68260`). **Note**: `0x6FC58836..0x6FC5884A` does **not** zero `[pPlayer + 0xA4]`.
12. `0x6FC5884A`: tail-jumps to `EVENT_RemoveUnitEvents(pGame, pPlayer)` (`0x6FCAE880`).

---

## 4. `PETS_FreePlayerPetTable` (`0x6FCB7640`) Cleanup Order vs `0x6FD0FD40`

- `0x6FCB7640` reads `pPetTable = [pPlayerData + 0x44]`, iterates `esi = 1 .. nPetTypesTxtRecordCount - 1` (`[sgptDataTables + 0xBF0]`), and calls `0x6FCB7420` (`PETS_CleanupOrMarkDeadPetSlot(pGame, pPlayer, pSlot, bPlayerAlive = (esi == 7 ? 1 : 0), bKeepHirelingDeadNode = 0)`), then frees `pPetTable->pSlots` (`0x6FCB76F2`), `pPetTable` (`0x6FCB770A`), and sets `[pPlayerData + 0x44] = 0` (`0x6FCB7713`).
- For `esi == 7` (Hireling/Mercenary, `bPlayerAlive = 1, bKeepHirelingDeadNode = 0`): `0x6FCB7420` looks up the merc in `pGame + 0x1320`, broadcasts `S2C 0x7A` (`0x6FCB6810`), calls `D2Common.#10885` (`DUNGEON_AddRoomPortalNode`, which is a safe no-op when `pRoom == 0`), and calls **`SUNIT_FreeUnit` (`0x6FD020A0`)** directly (freeing merc items, Event 3 timers, AI data, and unlinking from `pGame + 0x1320`).
- For `esi != 7` (Summons, `bPlayerAlive = 0`): `0x6FCB7420` jumps to `0x6FCB760A -> 0x6FCB77E0` (`PETS_KillOrUnsummonPetByGuid`), which sets `dwFlags |= 0x4000000`, kills or starts death mode `0` (`MONMODE_DEATH`), and broadcasts `S2C 0x7A`.
- **Ordering invariant**: In `CLIENTS_RemoveClientFromGameAndFree` (`0x6FC6B7F0`), `0x6FCB7640` runs at `0x6FC6BAA8` before `SUNIT_FreeUnit` (`0x6FC6BAE5`). When `SUNIT_FreeUnit` is called directly (e.g., failed `.d2s` rollback at `0x6FD0DD46`), `0x6FD0FD40` (`0x6FD02106`) resets `[pPet + 0xD0] = 0x0B` and clears `pGame + 0x10F8[bucket]`, and then `0x6FC587E0 -> 0x6FCB7640` (`0x6FD02120`) immediately frees/kills every pet in `pPlayerData + 0x44` so no pet is left alive with `+0xD0 = 0x0B`.

---

## 5. Failed `.d2s` Load Rollback (`0x6FD0DD1F..0x6FD0DD67`), Mid-Corpse Edge Case (`0x6FD0CF30`), and `EnterGame` Rejection (`0x6FC4E3C0..0x6FC4E3FF` / `0x6FC6B7F0`)

### 5.1 `PLAYERSAVE_ReadPlayerSaveData` Rollback (`0x6FD0DD1F..0x6FD0DD67`)

```asm
6fd0dd1f: test   edi, edi                 ; pPlayer != 0
6fd0dd21: je     0x6fd0dd4b
6fd0dd23: push   edi
6fd0dd24: call   0x6fc2a478               ; D2Common.#10331 UNITS_GetRoom(pPlayer)
6fd0dd29: test   eax, eax
6fd0dd2b: je     0x6fd0dd40
6fd0dd2d: mov    eax, [edi+0xc]           ; dwUnitId
6fd0dd30: mov    ecx, [edi]               ; dwUnitType
6fd0dd32: push   eax
6fd0dd33: push   ecx
6fd0dd34: push   edi
6fd0dd35: call   0x6fc2a478               ; UNITS_GetRoom(pPlayer)
6fd0dd3a: push   eax
6fd0dd3b: call   0x6fc2a44e               ; D2Common.#10885 DUNGEON_AddRoomPortalNode
6fd0dd40: mov    ecx, [esp+0x24]          ; pGame
6fd0dd44: mov    edx, edi                 ; pPlayer
6fd0dd46: call   0x6fd020a0               ; SUNIT_FreeUnit(pGame, pPlayer)
6fd0dd4b: mov    ecx, [esp+0x28]          ; pClient
6fd0dd4f: mov    [ecx+0x174], 0           ; zero pClient->pPlayer AFTER SUNIT_FreeUnit
6fd0dd59: mov    eax, [esi*4+0x6fd19f68]  ; translate internal error code -> wire S2C 0xB4 code
6fd0dd67: ret    0x1c
```

### 5.2 Mid-Corpse & Socketed-Item Placement Failure Guards (`0x6FD0CF30`, `0x6FD0D710`, `0x6FC74810`)

Three native `D2Game.dll` save-deserialization error exits omit freeing a newly allocated child unit on error; the TS kernel adds explicit `SUNIT_FreeUnit113c` guards on those failure paths only (never affecting valid saves or vector parity):
- **`0x6FD0CF30` (`PLAYERSAVE_LoadCorpseSection`, `0x6FD0D18A..0x6FD0D233`)**: allocates and inserts `pCorpse` into `pGame + 0x1120` before calling `0x6FD0CB50` (`0x6FD0D18A`) and only links `pCorpse` onto `pPlayer->pInventory` via `D2Common.#10483` (`0x6FD0D1A7`) on success. On `0x6FD0D191: jne 0x6fd0d219`, the native DLL returns `0x15` without freeing `pCorpse`. `PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c` (`src/server/game/playersave-load-113c.ts`) frees `pCorpse` via `SUNIT_FreeUnit113c` on `itemRc !== 0`.
- **`0x6FD0D710` (`PLAYERSAVE_DeserializeSingleItemWithSockets`, `0x6FD0D7FD..0x6FD0D86F`)**: calls `ITEMS_InsertFillerIntoSocketedItem` (`0x6FCF4A70` at `0x6FD0D7FD`); on `eax == 0` (`0x6FD0D804: je 0x6fd0d869`), the native DLL frees only `pHostItem` (`[esp+0x48]`) via `0x6FD020A0`, leaking unattached `pSubItem` (`esi`) and any Event 3 timer. `PLAYERSAVE_DeserializeSingleItemWithSockets_6FD0D710_113c` (`src/server/game/playersave-load-113c.ts`) frees `pSubItem` before freeing `pHostItem`.
- **`0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`, `0x6FC74975..0x6FC74998`)**: inside the socketed-child loop, `0x6FC74985: call 0x6fc74420` (`ITEMS_PlaceLoadedPlayerOrMercItem`) and `0x6FC74993: call 0x6fc745d0` (`ITEMS_PlaceLoadedPlayerItemWithSync`) ignore their non-zero placement-error return value, leaving any unattached `pSubItem` in `pGame + 0x1720` with an active Event 3 replenish timer. `ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c` (`src/server/game/k2-w12b1-113c.ts`) checks `nSubPlaceErr !== 0` and frees unattached `pSubItem` via `SUNIT_FreeUnit113c`.

### 5.3 `EnterGame` Error Path (`0x6FC4E3B7..0x6FC4E3FF`) & `CLIENTS_RemoveClientFromGameAndFree` (`0x6FC6B7F0`)

```asm
6fc4e3b7: call   0x6fc6bcc0               ; CLIENTS_JoinPlayerToGame
6fc4e3bc: test   eax, eax                 ; non-zero wire error code (e.g. 0x09 / 0x0E)
6fc4e3be: je     0x6fc4e400
6fc4e3c0: ...                             ; build 5B [0xB4, errCode, 0, 0, 0]
6fc4e3d3: call   0x6fc2a35e               ; D2Net.#10002 Queue-0 send S2C 0xB4
6fc4e3d8: push   1                        ; bSendSave
6fc4e3da: push   ebx                      ; pGame
6fc4e3db: mov    eax, esi                 ; dwClientId
6fc4e3dd: call   0x6fc6b7f0               ; CLIENTS_RemoveClientFromGameAndFree
6fc4e3ed: call   0x6fc2a358               ; D2Net.#10000 DisconnectClient
```

Key verified properties of `0x6FC6B7F0` and its `D2Common` callees:
- Because `0x6FD0DD4F` already zeroed `pClient + 0x174`, `0x6FC6B7F0` takes its `pPlayer == 0` branch: `0x6FC4BED0` (`S2C 0x5C`) returns immediately without broadcasting, `onLeaveGame04` fires with zeroed player stats in realm mode, `0x6FCBD550` removes adjacent-room client links, `0x6FC6BB8C..0x6FC6BBFF` frees `+0x17C` and all `+0x1C0` packet buffers, frees `pClient`, and decrements `pGame->nClients (+0x8C)`.
- `0x6FC6BB8C..0x6FC6BBB0` frees and zeroes `[pClient + 0x17C]` (`pSaveData`) only, leaving `[pClient + 0x180]` (`dwSaveSize`) untouched; calling `CLIENTS_FreeSaveDataBuffer_6FC69630_113c` before `0x6FC6B7F0` ensures both `+0x17C` and `+0x180` are zeroed cleanly.
- When `pPlayer != 0` inside `0x6FC6B7F0`, `0x6FC6BAEA..0x6FC6BAF5` calls `D2Common.#10622` (`0x6FD8CC40`, `DUNGEON_SyncActiveRoomStatusChange(pRoom, 0)`) and `D2Common.#10043` (`0x6FD8C810`, `DUNGEON_UpdateRoomLevelChange(pRoom, 0)`). Both `D2Common.#10622` (`0x6FD8CC4A: test eax, eax; je`), `D2Common.#10043` (`0x6FD8C814: test eax, eax; je`), and `D2Common.#10885` (`0x6FD8B505: test esi, esi; je`) treat `pRoom == 0` as a safe no-op.
