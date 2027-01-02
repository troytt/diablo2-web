# D2Game.dll v1.13c Frame-2 Join Burst, Pre-`0x03` Item/Skill Stream Order & Player Init Fields (`+0x48` / `+0x4C` / `+0xC8`)

> **Authoritative binary ground truth**: Diablo II: Lord of Destruction v1.13c `samples/d2/D2Game.dll` (ImageBase `0x6FC20000`) and `samples/d2/D2Common.dll` (ImageBase `0x6FD50000`), cross-checked against real D2GS capture `tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap` and all 147 real-DLL Frame-2 traces (`tests/fixtures/oracle/play/`).

---

## 1. Exact Pre-Frame-2 (`C2S 0x6B`) Stream Order (`0x6FC6BCC0` + `0x6FC6B500`)

When a client sends `C2S 0x6B EnterGame`, `D2Game.dll` executes `CLIENTS_JoinPlayerToGame` (`0x6FC6BCC0`) followed by `CLIENTS_PlacePlayerInActAndSendSync` (`0x6FC6B500`).

### 1.1 `CLIENTS_JoinPlayerToGame` (`D2Game:0x6FC6BCC0..0x6FC6BF40`)

| VA | Call / Instruction | Emitted S2C / State Effect |
|---|---|---|
| `0x6FC6BD2C` | `PLAYERSAVE_LoadAndJoin` (`0x6FC76430` -> `0x6FD0DB50` -> `0x6FD0D250`, `0x6FD0CA60`, `0x6FC74810`, `0x6FD0CC90`, `0x6FC55090`) | Loads player unit, attributes (`0x6FD0B910`), skills (`0x94` from `0x6FD0CA60`), items (`0x6FC74810` -> `0x22`/`0x21` and `UNITS_SetUnitUpdateFlags(pPlayer, 1)` setting `dwFlags2 \|= 0x03`), companions (`0x6FD0CF30`/`0x6FD0D960`/`0x6FD0CBD0`/`0x6FD0D880`), stat/hand-skill fixups (`0x6FD0CC90`), and quest join (`0x6FC55090` -> `0x5E`, `0x28`, `0x29`). |
| `0x6FC6BE00` | `call 0x6FC6AB70` | Emits `0x0B GameHandshake` (6B). |
| `0x6FC6BE10` | `call 0x6FCAC380` | Emits `0x5F`. |
| `0x6FC6BE1C` | `call 0x6FC2B1F2` (`D2Common.#10627 STATLIST_EnumerateCopyListStats`, callback `0x6FCEC2F0`) | Enumerates player copy-list stats (`0x1D`/`0x1E`/`0x1F`). |
| `0x6FC6BE25..0x6FC6BE44` | `mov ecx, [edi+0xC8]; and ecx, 1` -> `0x6FC6BE38: call 0x6FCBBB10` -> `0x6FC6BE3D: or dword ptr [edi+0xC8], 0x00200000` | Streams owned inventory/equipped/belt/stash/cursor items (`0x9C`/`0x9D`, incl. socketed children) via `ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10` **before** `0x03 LoadAct`, and arms `pPlayer->dwFlags2 \|= 0x00200000` (bit 21) so Frame-2 `CLIENTS_UpdatePlayerRoom` (`0x6FC6B400`) executes the first `0x6FCF51A0(..., 1)` pass. |
| `0x6FC6BE49..0x6FC6BE86` | Hotkey loop `slot = 0..15` (`pClient + 0x3DC + slot*8`, `0x6FC6BE7A: call 0x6FCAA980`) | Emits `0x7B AssignSkillHotkey` (8B) for each bound slot (`wSkillId != 0xFFFF`). |
| `0x6FC6BEB5`, `0x6FC6BEDB` | `call 0x6FCAB710` (`NET_SendPacket0x23_AssignSkill`) | Emits left-hand (`bLeft = 1`) and right-hand (`bLeft = 0`) `0x23 AssignSkill` (13B). |
| `0x6FC6BEE7` | `call 0x6FC2B1F2` (`D2Common.#10627 STATLIST_EnumerateCopyListStats`, callback `0x6FCEC2F0`) | Second copy-list stat flush. |
| `0x6FC6BEF2` | `call 0x6FCEC030` | Initial `0x95` life/mana/stamina sync. |
| `0x6FC6BEFE` | `call 0x6FCBB3B0` (`destroyUnitInventoryNodesIfAny`) | Destroys queued item-sync nodes and calls `UNITS_SetUnitUpdateFlags(pPlayer, 0)` (`0x6FD80DC0`), clearing `dwFlags2` bit `0` (`~0x01`) while preserving bit `1` (`0x02`) and bit `21` (`0x00200000`). Clearing bit `0` ensures Frame-2 `0x6FC988B0` (`0x6FC98972: mov edx, [esi+0xC8]; and edx, 1`) skips `0x6FC98985: call 0x6FCBBB10`, `0x6FC9898D: call 0x6FCAAEC0`, and `0x6FC98997: call 0x6FCAAE60`, avoiding a spurious `0x47`/`0x48`/`0x9C`. |

### 1.2 `CLIENTS_PlacePlayerInActAndSendSync` (`D2Game:0x6FC6B500..0x6FC6B7F0`)

After `0x6FC6BCC0` finishes streaming `0x94` -> `0x9C`/`0x9D` -> `0x7B` -> `0x23`, the act transition emits **`0x03 LoadAct`** + **`0x53 EnvironmentSync`** via `CLIENT_SendLoadActAndEnvStatePackets` (`0x6FCBD610`, called at `0x6FCBE109` / `0x6FC4BFD3`), and `CLIENTS_PlacePlayerInActAndSendSync` (`0x6FC6B500`) places the player into the spawn room:

1. `0x6FC6B571`: `call 0x6FC2ABA4` (`DUNGEON_FindFreeSpawnPositionInLevel`), then `0x6FC6B5B6: call 0x6FCABF50` (**`0x07 RoomReveal`** for the spawn room).
2. `0x6FC6B5CF`: `call 0x6FC6B3C0` (`CLIENTS_SetPlayerCurrentRoom` -> `0x6FC6B1D0` -> `0x6FCABF50`) -> **`0x07 RoomReveal` × N** for adjacent rooms, and sets `pClient->pRoom (+0x1B4) = pSpawnRoom`.
3. `0x6FC6B5E4`: `call 0x6FD00F40` (places `pPlayer` into `pSpawnRoom` -> `0x6FC57E20` -> `UNITROOM_RefreshUnit`), inserting `pPlayer` at the head of `pSpawnRoom->pUpdateList (+0x1C)` **before** Frame-2 `GAME_UpdateActRooms` prepends town objects/NPCs. As a result, during Frame 2 `pPlayer` sits at the **tail** of `pSpawnRoom->pUpdateList`.
4. `0x6FC6B60C`: `call 0x6FCABF80` (**`0x15 ReassignPlayer`**, `bFlash = 1`).
5. `0x6FC6B61F`: `call 0x6FCAA3E0` (5-byte `0x7E`), then `0x6FC6B624..0x6FC6B7DE` places saved corpse/mercenary/Iron Golem units in town.
6. Sets `pClient->dwClientState (+0x04) = 3`.

This matches the wire order captured in `tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap`:
`0x59`/`0x75` -> `0x94` -> `0x22`.. -> `0x5E 0x28 0x29` -> `0x0B` -> `0x5F` -> `0x9C`/`0x9D`.. -> `0x7B`.. -> `0x23`×2 -> `0x03` -> `0x53` -> `0x07`×N -> `0x15`.

---

## 2. Exact Frame-2 Join Burst (`GAME_StepClientJoinStatesAndTimeouts` `D2Game:0x6FC4D9B0`)

On Frame 2, `GAME_UpdateGameFrame` (`0x6FC4E050`) runs:
1. `GAME_UpdateActRooms` (`0x6FCBD9B0`) — activates spawn-adjacent rooms and spawns town presets (NPCs/objects), prepending them ahead of `pPlayer` in `pSpawnRoom->pUpdateList`.
2. Frame-2 timer events — including `pPlayer`'s `EVENT 3` (`PLAYER_Event3_RegenTick`, scheduled at `placedFrame + 1 = 2` by `0x6FC57E81`).
3. `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4D9B0`) — transitions `pClient->dwClientState` from `3` to `4`.
4. `GAME_ClearAllActRoomUpdateLists` (`0x6FCBD850` -> `0x6FD00860` `SUNIT_ResetUnitFrameFlags`) — clears end-of-frame unit flags, `dwFlags2 &= 0xFFDEE7FF`, `dwFlags2 &= ~0x01`, and `pStatListEx->pModStats`.

### 2.1 `0x6FC4D9B0` Preconditions

| VA | Check | Requirement |
|---|---|---|
| `0x6FC4D9E0..0x6FC4DA11` | `pArenaCtrl = [pGame + 0x1D28]`; asserts non-null (`line 0x27`) and `(pArenaCtrl->dwFlags [+0x08] & 4) != 0` (`line 0xCDF = 3295`) | `pGame + 0x1D28` must point to a valid `D2ArenaStrc` with bit `0x04` set (and bit `0x400` clear for single-player so `0x6FCD2D90` is a clean no-op). |
| `0x6FC4DA38` | `call 0x6FC4D670` (`GAME_CheckAndDisconnectTimedOutClients`) | Checks `dwTickMs - pClient->dwLastRecvTick (+0x3D8)` (`> 0x2710 = 10000` when `(wFlags+0x0A & 4) != 0` and `[pClient+0x500] > 10`; `> 0xAFC8 = 45000` unconditionally) and `[pClient+0x504] != 0` (never reads `pClient + 0x484`, which is `dwIronGolemItemGuid`). `pClient + 0x3D8` must be initialized to `dwTickMs` before `0x6FC4D9B0`. |
| `0x6FC4DAE6` | `call 0x6FC2B306` (`DUNGEON_AreAllAdjacentRoomsActive(pClient->pRoom [+0x1B4])`) | `pClient + 0x1B4` must be `pSpawnRoom` and all adjacent rooms must already be active (`GAME_UpdateActRooms`). |

### 2.2 Exact S2C Packet Sequence Inside `0x6FC4D9B0` (`dwClientState === 3`)

| Step | VA | Function | Observable Frame-2 S2C Packets |
|---|---|---|---|
| 1a | `0x6FC4DADA` -> `0x6FC6B400` | `CLIENTS_UpdatePlayerRoom` -> `0x6FCBD780` + `0x6FCBDEC0` (`SUNIT_SyncAdjacentRoomUnitsToClient`) | Syncs adjacent-room units (`0x51`/`0x0E`, `0xAC`/`0xAA`/`0x6D`, etc.). When visiting `pPlayer` (self, at the tail of `pSpawnRoom->pUpdateList`), skips `0x6FC9B0A0` and invokes **`0x6FC988B0` (`UNIT_SyncStateAndStatsToClient`)**: emits active player states (**`0xA8`/`0xA7`** in ascending state-id order, starting with `STATE_ALIGNMENT = 0x69` and any equipped/aura states), followed by `STATLIST_NotifyIfStatModified` (`0x6FD8A8D0`) over the 5-entry table at `0x6FD22DD0` (`[0x43, 0x44, 0x0C, 0x00, 0x02]`). Because `ItemStatCost.txt` `ISC_FLAG_SAVED` (`+0x05 & 0x10`) is clear on `0x43`/`0x44` and set on `0x0C`/`0x00`/`0x02`, this emits **`0x1D`/`0x1E` for stats `0x0C` (level), `0x00` (strength), `0x02` (dexterity)** in exact table order! |
| 1b | `0x6FC6B463` | `call 0x6FC2B1F2` (`D2Common.#10627 STATLIST_EnumerateCopyListStats`, callback `0x6FCEC2F0`) | Enumerates `pStatListEx->pModStats` (`+0x50/+0x54`) via `D2GAME_PLRMODES_SendStatToClientOrParty` (`0x6FCEC2F0`): emits **`0x1D`/`0x1E`/`0x1F` for modified saved stats** (`0, 1, 2, 3`, `4` if non-zero, `5` if non-zero, `7, 9, 11, 12`, `15` if non-zero — `6, 8, 10, 13, 14` are excluded by `D2Common:0x6FD88550` `STATLIST_RecordModStat`). |
| 1c | `0x6FC6B468..0x6FC6B484` | `(pPlayer->dwFlags2 >>> 0x15) & 1` -> `0x6FC6B480: call 0x6FCF51A0(..., bSendPacket = 1)` | Executes **1st `D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats(..., 1)`**: re-cycles any equipped set pieces (`quality == 5`, emitting `0x21 UpdateSkill` for any `+skill` set bonuses) and emits **1st `0x48` (11B: `48 00 00 <unitId:u32> 00 00 00 00`)**. Also calls `UNITS_SetUnitUpdateFlags(pPlayer, 1)` (`dwFlags2 \|= 0x03`). |
| 1d | `0x6FC6B4E0` | `call 0x6FCD2D90` (`D2GAME_ARENA_SyncArenaJoinState`) | Checks `(pArenaCtrl->dwFlags [+0x08] & 0x400) != 0`; no-op in standard single-player games. |
| 2 | `0x6FC4DB0F..0x6FC4DB16` | `call 0x6FCAA3E0` (1-byte `0x04`), set `pClient->dwClientState = 4` | Emits **`0x04 LoadDone`** (1B) and advances `dwClientState` from `3` to `4`. |
| 3 | `0x6FC4DB26` | `call 0x6FCF51A0(..., bSendPacket = 1)` | Executes **2nd `D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats(..., 1)`**: re-cycles any equipped set pieces (`0x21` × k) and emits **2nd `0x48` (11B)**. Calls `UNITS_SetUnitUpdateFlags(pPlayer, 1)` (`dwFlags2 \|= 0x03`). |
| 4 | `0x6FC4DB2D` | `GAME_SyncNewClientWithExistingPlayers` (`0x6FC4C120`) | Runs unconditionally even for single-player (`clients.size == 1`): emits **`0x5B PlayerInGame`** (36B `0x24`, `wPartyId = 0xFFFF`) for self (`0x6FC4C288: call 0x6FCAE170`) and calls `D2GAME_ARENA_SyncClientKillCountsOnJoin` (`0x6FC4C293: call 0x6FCD2D40`) emitting **`0x65 PlayerKillCount`** (7B: `65 <unitId:u32> 00 00`). |
| 5 | `0x6FC4DB4F` | `D2GAME_SUNIT_IterateAllLivingPlayers(..., 0x6FD10480, pPlayer)` | `D2GAME_PARTY_SyncAllPlayerRelationsOnJoin` (`0x6FD10480`) emits **`0x8D AssignPlayerToParty`** (7B: `8d <unitId:u32> ff ff`) for self (`EnsurePlayerRelationNode` skips self, so no `0x8B`/`0x8C` is emitted in single-player). |
| 6 | `0x6FC4DC2A` | `D2GAME_PLRMODES_BroadcastPlayerJoinNotification` (`0x6FCEBDB0`) | Emits **`0x5A EventMessage`** (40B: `5a 02 04 00 00 00 00 00 <charName:16> <acct:16>`) to all clients in state `4` (including self). |

### 2.3 Verification Across All 147 Real-DLL Frame-2 Traces

Scanning every committed real-DLL trace (`play-town-walk` + 13 manual + 133 bot = 147 bundles) confirms the exact structure above with zero exceptions:
- `0x1D`/`0x1E`/`0x1F` stats on Frame 2: `0` (294 = 2×147), `1` (147), `2` (294 = 2×147), `3` (147), `4` (9 — only saves with `statPts > 0`), `5` (138 — only saves with `skillPts > 0`), `7` (147), `9` (147), `11` (147), `12` (294 = 2×147).
- Post-`0x04` opcodes across all 147 traces: strictly `['21', '48', '5a', '5b', '65', '8d']`, with `0x48` emitted twice per bundle (294 total), `0x5B` always 36B, `0x65` always 7B, `0x8D` always 7B, `0x5A` always 40B (`5a 02 04 00 00 00 00 00 ...`).

---

## 3. Player Unit Init Fields (`+0x48`, `+0x4C`, `+0xC8`)

### 3.1 `pPlayer->dwFlags2` (`+0xC8`)

Traced across `D2Game.dll` and `D2Common.dll`:

| VA | Operation | Bits Set / Cleared |
|---|---|---|
| `D2Game:0x6FD01E1F..0x6FD01E48` (`SUNIT_AllocUnitData` `0x6FD01D90`) | Reads `pGame->bExpansion (+0x70)`: if non-zero sets `0x02000000`, else clears `~0x02000000`. Unconditionally sets `0x04000000` (server unit). | Expansion: `0x06000000`; Classic: `0x04000000` |
| `D2Common:0x6FD80DC0` (`#10201 UNITS_SetUnitUpdateFlags(pUnit, 1)`) | Called during item load (`0x6FC74810`) and at the tail of `0x6FCF51A0` (`0x6FCF54C9`). For `UNIT_PLAYER`, sets `dwFlags2 \|= 0x03` (`bit 0` update-inv + `bit 1` has-inv). | `\|= 0x00000003` |
| `D2Game:0x6FC6BE3D` (`CLIENTS_JoinPlayerToGame`) | After `0x6FCBBB10` streams owned `0x9C`/`0x9D` items, arms `dwFlags2 \|= 0x00200000` (bit 21) so Frame-2 `0x6FC6B400` runs the first `0x6FCF51A0(..., 1)`. | `\|= 0x00200000` |
| `D2Game:0x6FC6BEFE` (`0x6FCBB3B0` -> `#10201(..., 0)`) | Clears bit `0` (`dwFlags2 &= ~0x01`) while preserving bit `1` (`0x02`) and bit `21` (`0x00200000`). | `&= ~0x00000001` |
| `D2Game:0x6FCBD850` -> `0x6FD00860` (`SUNIT_ResetUnitFrameFlags`) | End of Frame 2: masks `dwFlags2 &= 0xFFDEE7FF` (clears bit `21` = `0x00200000`) and calls `0x6FCBB3B0` (clears bit `0` = `0x01`, preserving bit `1` = `0x02`). | **Final Frame-2 value**: **Expansion = `0x06000002`**, **Classic = `0x04000002`**. |

### 3.2 `pPlayer->dwFrameCountPrecise` (`+0x48`) and `pPlayer->wAnimSpeed` (`+0x4C`)

Real `D2Game:0x6FD00F40` -> `0x6FC57E20` -> `0x6FC982F0` sets the player's animation mode via `D2Common.#11090 UNITS_ChangeAnimMode` (`0x6FD83920`) -> `D2Common.#10595 UNITS_UpdateAnimFrame` (`0x6FD835F0`) -> `UNITS_LookupAnimData` (`0x6FD83110`).

`UNITS_UpdateAnimFrame` looks up `(dwClassId, weaponClass, dwAnimMode)` in `AnimData.d2`, scales the base `wAnimSpeed` by `stat 0x45 (other_animrate = 100)` for neutral/town-neutral modes, writes `pUnit->dwFrameCountPrecise (+0x48) = framesPerDir << 8` and `pUnit->wAnimSpeed (+0x4C)`, and consumes **zero** RNG seeds (`outType == 0`).

**These values are class- and weapon-dependent — never hardcode `0x1000` / `0x80` globally!** For unarmed characters in `PLRMODE_TOWN_NEUTRAL (5)` with `stat 0x45 = 100`, `AnimData.d2` produces:

| Class ID | Class | `dwFrameCountPrecise (+0x48)` | `wAnimSpeed (+0x4C)` |
|---|---|---|---|
| `0` | Amazon | `0x1000` (16 frames) | `0x50` |
| `1` | Sorceress | `0x1000` (16 frames) | `0x50` |
| `2` | Necromancer | `0x1000` (16 frames) | `0x50` |
| `3` | Paladin | `0x1000` (16 frames) | `0x80` |
| `4` | Barbarian | `0x1000` (16 frames) | `0x50` |
| `5` | Druid | `0x0A00` (10 frames) | `0x60` |
| `6` | Assassin | `0x0C00` (12 frames) | `0x40` |

Invoking `UNITS_UpdateAnimFrame113c` during `spawnPlayerUnitForClient` (after `stat 0x45 = 100` and `pInventory` exist) and re-invoking it after `loadInitialItemsIntoKernelInventory` + `0x6FD0CC90` (once `pInventory->dwWeaponId` reflects equipped weapons) matches real `D2Game.dll` for every class and weapon combination, including Paladin `(0x1000, 0x80)` in `play-town-walk`.

---

## 4. Saved Attribute Zero-Omission (`D2Game:0x6FD0BDA0` -> `0x6FD0B910`)

In v96 `.d2s` saves, `PLAYERSAVE_ReadAttributesSection` (`0x6FD0BDA0` -> `0x6FD0B910`) reads only the stat IDs present in the `'gf'` bitstream and passes each `(statId, value)` to `STATLIST_SetUnitStat` (`0x6FD8A740`). Zero-valued stats such as `STAT_STATPTS (4)` or `STAT_NEWSKILLS (5)` are omitted from `'gf'` and therefore never enter `pStatListEx->pModStats` (`+0x50/+0x54`). Pre-populating synthetic defaults (`statpts = 5`, `newskills = 1`) before applying save stats causes subsequent `0` writes to trigger `oldVal != 0` inside `STATLIST_SetStat`, recording spurious `4`/`5` entries into `pModStats` and emitting extra Frame-2 `1d 04 00` / `1d 05 00` packets. Synthetic defaults must therefore be restricted to the non-DRLG K5 single-room sandbox.
