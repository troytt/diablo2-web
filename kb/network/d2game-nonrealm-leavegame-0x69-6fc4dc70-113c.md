# `D2Game.dll` Non-Realm `C2S 0x69` (`CS_LEAVEGAME`) & `CLIENTS_DisconnectAndSaveClientById` (`0x6FC4DC70`)

## Scope & Binary Provenance

Authoritative disassembly of `C2S 0x69` (`LeaveGame`) in non-realm / Open TCP/IP multiplayer (`pGame->nGameType == 2`, `pGame + 0x6A`) and Single Player (`nGameType == 3`) modes on unmodified Diablo II: Lord of Destruction v1.13c `D2Game.dll` (ImageBase `0x6FC20000`).

- **Queue 0 Dispatcher (`0x6FCEAF30`) -> `C2S 0x69` (`0x6FCEB08A`)**
- **`CLIENTS_DisconnectAndSaveClientById` (`0x6FC4DC70`)**
- **`CLIENTS_DrainAllPendingSaveChunks` (`0x6FC4D790`) -> `CLIENTS_SendNextSaveChunkPacketB3` (`0x6FC4D140`)**
- **`CLIENTS_RemoveClientFromGameAndFree` (`0x6FC6B7F0`)**

---

## 1. Queue 0 `C2S 0x69` Entry (`0x6FCEB08A..0x6FCEB0A9`)

```asm
6fceb08a: push   0x4                ; expected dwClientState == 4 (in-game)
6fceb08c: mov    esi, ebx           ; dwClientId
6fceb08e: call   0x6fc69930         ; CLIENTS_CheckClientState(dwClientId, 4)
6fceb093: test   eax, eax
6fceb095: je     0x6fceb151         ; ignore if client is not linked or state != 4
6fceb09b: push   0x1                ; bBroadcastLeaveMsg = 1
6fceb09d: push   ebx                ; dwClientId
6fceb09e: call   0x6fc4dc70         ; CLIENTS_DisconnectAndSaveClientById(dwClientId, 1)
6fceb0a9: ret    0x4
```

Key invariant: `0x6FCEB08A` is a silent no-op unless the client is still linked and in `dwClientState == 4` (so a redundant `C2S 0x69` after Hardcore `C2S 0x41` permadeath removal never touches kernel state or emits `S2C 0x5C`).

---

## 2. `CLIENTS_DisconnectAndSaveClientById` (`0x6FC4DC70..0x6FC4DE26`)

```asm
6fc4dc79: push   ebp                ; dwClientId
6fc4dc7a: call   0x6fc2a364         ; D2Net.#10015(dwClientId) -> dwGameHashKey
6fc4dc7f: push   eax
6fc4dc80: call   0x6fc4aae0         ; GAME_LookupAndLockGameByKey -> edi = pGame
...
6fc4dc8f: mov    eax, [edi+0x88]    ; verify dwClientId is still in pGame->pClientList (+0x88)
...
6fc4dcc2: call   0x6fc69fe0         ; CLIENTS_FindClientByIdInGame -> esi = pClient
6fc4dcd7: test   byte ptr [esi+0x3d4], 0x20 ; bCloseAll (host closing entire Open game)
...
6fc4dce8: mov    al, [edi+0x6a]     ; pGame->nGameType
6fc4dceb: xor    ebx, ebx           ; bCloseAll = 0
6fc4dced: test   al, al
6fc4dcef: je     0x6fc4dcf7         ; closed realm (nGameType == 0) skips pre-loop save-all
6fc4dcf1: push   edi
6fc4dcf2: call   0x6fc4c830         ; PLAYERSAVE_SaveAllClientCharactersInGame(pGame)
```

For `nGameType == 2` (`0x6FC74320 -> 0x6FC7438F -> 0x6FC73E50`), `0x6FC4C830` serializes each player's `.d2s` buffer into `pClient+0x17C` and sets `pClient->dwFlags (+0x3D4) |= 0x10`.

Then inside the per-client disconnect loop (`0x6FC4DCF7..0x6FC4DDD4`):

1. **`0x6FC4DCFD..0x6FC4DD05`**: Queue 1-byte `S2C 0x05` (`UnloadDone`) to `pClient` via `0x6FCAA3E0` (`CLIENTS_QueuePacket`, captured in `s2cPreByClient[leavingCid]`).
2. **`0x6FC4DD0A`**: Call `0x6FC4D790` (`CLIENTS_DrainAllPendingSaveChunks`): when `nGameType ∈ {1, 2}` and `dwFlags & 0x10`, loops `0x6FC4D140`, which sends `S2C 0xB3` save chunks directly on **Queue 0** (`D2Net.#10002(0, dwClientId, pB3, len)` at `0x6FC4D21C`, bypassing `0x6FCAA3E0`) and frees `pClient+0x17C` via `0x6FC69630` upon final chunk.
3. **`0x6FC4DD18..0x6FC4DD1D`**: Queue 1-byte `S2C 0x06` (`GameLogoutSuccess`) to `pClient` via `0x6FCAA3E0` (captured in `s2cPreByClient[leavingCid]`).
4. **`0x6FC4DD2C..0x6FC4DD31`**: Send 1-byte `0xB0` directly on **Queue 0** via `D2Net.#10002(0, dwClientId, &[0xB0], 1)` (bypasses `0x6FCAA3E0`).
5. **`0x6FC4DD3B`**: Call `0x6FC4D500(pClient, pGame, 0)` to flush `pClient`'s buffered S2C queue (`0x05`, `0x06`, plus any pending Queue-1 bytes).
6. **`0x6FC4DD40..0x6FC4DD9D`**: Build 40-byte `S2C 0x5A` (`EventMessage`: `type = 0x03`, `color = 0x04`, `arg = 0`, `name1 = pClient+0x0D` [16B], `name2 = pClient+0x1D` [account, empty in Open TCP/IP]).
7. **`0x6FC4DDAD`**: Call `CLIENTS_RemoveClientFromGameAndFree(dwClientId, pGame, bSendSave = (bCloseAll == 0 ? 1 : 0))` (`0x6FC6B7F0`):
   - Updates portrait desc (`0x6FC6AE90`), runs `0x6FC4C910` (`bSendSave == 1`),
   - Unlinks `pClient` from global ID hash (`0x6FD307B8`), `pGame->pClientList (+0x88)`, and name hash (`0x6FD303B8`),
   - Broadcasts 5-byte **`S2C 0x5C` (`PlayerLeftGame`)** to every remaining client via `0x6FC4BED0` -> `0x6FCAA3E0`,
   - Executes full player-unit teardown:
     - `PARTY_LeavePartyForPlayer` (`0x6FCBC840`) — removes departing player from party & broadcasts `S2C 0x8D` / `S2C 0x5A` to party peers,
     - `PETS_FreePlayerPetTable` (`0x6FCB7640`) — destroys merc/summons and notifies peers,
     - `NPCS_UpdateTownVendorSlotsOnPlayerLeave` (`0x6FCB0560`),
     - `QUESTS_RefreshInventoryQuestItems` (`0x6FC54760`) — invokes quest disconnect callbacks (`0x6FC854A0`, `0x6FC80A30`, etc.),
     - `PLRTRADE_CancelPlayerTrade` (`0x6FC93AA0`) — cancels active player-to-player trade & rolls back partner items (`S2C 0x77` / `0x92`),
     - `DUNGEON_AddRoomPortalNode` (queues `S2C 0x0A` `RemoveUnit` into room remove list) + `SUNIT_FreeUnit` + `DUNGEON_SyncActiveRoomStatusChange` + `DUNGEON_UpdateRoomLevelChange`,
   - Removes client from adjacent rooms (`0x6FCBD550`), frees client memory, decrements `pGame->nClients (+0x8C)`.
8. **`0x6FC4DDB2..0x6FC4DDBF`**: Because `bBroadcastLeaveMsg == 1`, calls `D2GAME_PLRMODES_BroadcastPlayerJoinNotification` (`0x6FCEBDB0`) to broadcast the 40-byte **`S2C 0x5A` (`type = 0x03`, `color = 0x04`)** `"<charName> left our world"` to every remaining client via `0x6FCAA3E0`.
9. **`0x6FC4DE00..0x6FC4DE1B`**: Releases `pGame->pLock`, sleeps 100ms when `nGameType ∈ {1, 2}`, and calls `D2Net.#10000(dwClientId)` (`DisconnectClient`).

---

## 3. Exact `0x6FCAA3E0` (`s2cPreByClient`) Visibility on Leave Frame `F`

When Client `k` (`k >= 2`, `bCloseAll == 0`) sends Queue-0 `C2S 0x69` on frame `F`:
- **`s2cPreByClient[k]`** receives `[0x05, 0x06]` (flushed to `D2Net.#10002` at `0x6FC4DD3B -> 0x6FC4D500`; Queue-0 `0xB3` and `0xB0` bypass `0x6FCAA3E0`). Because `0x6FC4DDAD -> 0x6FC6B7F0` runs `PARTY_LeavePartyForPlayer` (`0x6FCBC840`) / `PLRTRADE_CancelPlayerTrade` (`0x6FC93AA0`) while `pPlayerData->pClient` still points to the already-unlinked `pRemoved`, `0x6FCAA3E0` (`d2oracle-oof.dll`) also observes dead-buffer `0x75`/`0x8D`/`0x77` calls queued into `pRemoved+0x1C0` right before `0x6FC6BC50` frees `pRemoved+0x1C0` without flushing to `D2Net.#10002` — those post-`0x06` bytes are never transmitted on the wire.
- **`s2cPreByClient[peer]`** (for each remaining client `peer != k`) receives in order:
  1. `S2C 0x5C` (`[0x5C, u32 playerUnitId]`) from `0x6FC4BED0`,
  2. Any party-leave (`0x75` / `0x8D` / `0x5A`), pet-free, quest-refresh, or trade-cancel (`0x77` / `0x92`) packets queued inside `0x6FC6B7F0`,
  3. `S2C 0x5A` (`type = 0x03`, `color = 0x04`, `name1 = charName`, `name2 = ""`) from `0x6FCEBDB0`.
  These stay buffered on remaining peers during `0x6FC4DC70` and are flushed by `D2Game.#10024` at the end of frame `F`.
- **`s2cByClient[peer]`** on frame `F` (`GAME_UpdateGameFrame` -> `CLIENTS_UpdatePlayerRoom`) then emits `S2C 0x0A` (`RemoveUnit`) for the removed player unit (and any removed pets/summons) if `peer` is in an adjacent room.
- For all frames `> F`, `s2cPreByClient[k]`, `s2cByClient[k]`, and `s2cPostByClient[k]` are strictly empty (`[]`).

## 5. Leave-Game Relation List Cleanup on `SUNIT_FreeUnit` (`0x6FD020A0 -> 0x6FC587E0 -> 0x6FD10390`)

Verified via `objdump -d -M intel ~/d2-data/D2Game.dll` (`0x6FD02104..0x6FD02124`, `0x6FC587E8..0x6FC5880B`, `0x6FD10040..0x6FD1004E`, `0x6FD0FFD0..0x6FD10031`) and proven by the closed-realm `mp-party-leave-rejoin` golden fixture:

- `SUNIT_FreeUnit` (`0x6FD020A0`, `case 0: UNIT_PLAYER`) calls `PLAYER_DestroyPlayerUnitResources` (`0x6FC587E0`), which calls `PLAYERLIST_FreeAllPlayerRelations` (`0x6FD10390`) at `0x6FC587F9`.
- `0x6FD10390` iterates all remaining living players via `SUNIT_IterateAllLivingPlayers` (`0x6FCFFC10`) with callback `0x6FD10040 -> 0x6FD0FFD0` (`PLAYERLIST_RemoveRelationNode`), unlinking the departing player's `D2PlayerListStrc` node (`pPlayerData + 0x38`, linked via `+0x10`) from every remaining player before freeing the departing player's own list.
- Without this unlink, any subsequent player who joins the room later receives a spurious `S2C 0x8C` (`RelationshipStatus`) packet referencing the departed player's GUID during `D2GAME_PARTY_SyncAllPlayerRelationsOnJoin` (`0x6FD10480`).
- Fixed in `src/server/game/replay-final11-113c.ts` (`SUNIT_FreeUnit113c`, `case 0`).
