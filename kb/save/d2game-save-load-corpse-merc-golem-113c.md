# Diablo II v1.13c Save-Load of Corpse (`0x6FD0CF30`), Mercenary (`0x6FD0D960`), `jf` Merc Items (`0x6FD0CBD0`), and `kf` Iron Golem (`0x6FD0D880`)

Disassembly evidence from 1.13c `samples/d2/D2Game.dll` (image base `0x6FC20000`) and
`samples/d2/D2Common.dll` (image base `0x6FD50000`) via `objdump -d -M intel`, plus empirical
headless real-DLL oracle verification (`tools/oracle/run-headless-oracle.sh`).

---

## 1. End-to-End Sequence: Save Load (`0x6FD0DB50`) vs Town Entry (`0x6FC6B500`)

In 1.13c `D2Game.dll`, loading and placing saved companions happens in **two** distinct phases:

1. **Save load (`0x6FD0DB50`, during client logon before quest join `0x6FC55090`)**:
   - `0x6FD0DC83` -> `0x6FD0CB50` -> `0x6FC74810`: player `'JM'` items (`dwUnitId` `1..N_p`).
   - `0x6FD0DCA6` -> `0x6FD0CF30`: corpse `'JM'` list; creates corpse `UNIT_PLAYER` with `pRoom = NULL, (0, 0)`, rolls its unit seed from `pGame + 0xD0`, loads its items into `pCorpse->pInventory`, registers corpse in `pPlayer->pInventory`, and broadcasts `S2C 0x8E`.
   - `0x6FD0DCC0` -> `0x6FD0D960`: mercenary `UNIT_MONSTER` from `.d2s` header `+0xAF..+0xBE`; creates merc with `pRoom = NULL, (0, 0)`, rolls its unit seed from `pGame + 0xD0`, links pet bucket `7`, restores exact saved `{ dwMercSeed, absNameId, wMercTypeId }`, levels up to saved EXP (`0x6FC68BA0`), and if `dwMercFlags & 0x10000` marks dead (`0x6FCB8120`).
   - `0x6FD0DCDA` -> `0x6FD0CBD0`: Expansion `'jf'` (`0x666A`) mercenary items; deserializes into `pMerc->pInventory` (`0x6FD0CB50` -> `0x6FC74810`), refreshes equipment stats (`0x6FCF51A0`), and refills HP to `STATLIST_GetMaxLifeFromUnit` when alive (`0x6FCFFA90 == 0`).
   - `0x6FD0DCEF` -> `0x6FC68950`: `MONSTER_SendMercStatPackets9EForPlayer` (only when `pMerc != NULL`).
   - `0x6FD0DD06` -> `0x6FD0D880`: Expansion `'kf'` (`0x666B`) Iron Golem item; deserializes the single `'JM'` item (+ socketed children via `0x6FD0D710`), sets item mode `3` (`ITEMMODE_ON_GROUND`), and stores `pItem->dwUnitId` in **`pClient + 0x484`** via `0x6FC69B40`. It does **not** spawn the Iron Golem monster yet.
   - `0x6FD0DD9A` -> `0x6FD0CC90`: final stat fix-ups + saved hand skills (`0x6FCC2100`).
   - `0x6FC76238` -> `0x6FC55090`: `QUESTS_OnClientJoinGame`.
2. **Enter-game town placement (`0x6FC6B500`, called on `C2S 0x6B` at `0x6FC4E43E`, strictly BEFORE `GAME_UpdateActRooms` populates town NPCs)**:
   - Places `pPlayer` at town spawn (`0x6FD00F40`), sends `0x15` and `0x7E`.
   - `0x6FC6B624..0x6FC6B739`: iterates `pPlayer->pInventory` corpses; for each saved corpse, finds town spawn coordinates (`D2Common.#10816`) and calls `0x6FC57B10` to place it next to town spawn in `PLRMODE_DEAD (17)`.
   - `0x6FC6B73E` -> `0x6FCDFFA0` -> `0x6FCB7340`: warps alive mercenary (`(pPetNode->dwFlags & 1) == 0`) from `pRoom = NULL` to player's town room `(playerX, playerY)`. Dead mercenaries (`dwFlags & 1`) remain off-map (`pRoom = NULL, x = 0, y = 0, level = -1`).
   - `0x6FC6B743..0x6FC6B7DE`: reads `dwItemGuid = *(u32*)(pClient + 0x484)`; if non-zero and `!= 0xFFFFFFFF`, looks up `pItem` in `pGame + 0x1720`, places it at player `(x, y)`, targets it (`D2Common.#11129`), invokes `0x6FCC19A0(pGame, pPlayer, 0x5A, effLvl, 1, 0, 0)` -> `0x6FC71540` (`SKILLS_SrvDo_IronGolem`) to summon `classId 291` (`petType 3`) and equip `pItem`, and clears `*(u32*)(pClient + 0x484) = 0xFFFFFFFF`.

Because both mercenary creation (during `0x6FD0D960`) and Iron Golem summon (during `0x6FC6B500`) run **before** `GAME_UpdateActRooms` populates town NPCs, the mercenary or Iron Golem takes monster `dwUnitId = 1` ahead of town NPCs (`2..9`), matching real 1.13c DLL traces bit-for-bit.

---

## 2. `0x6FD0CB50` (`PLAYERSAVE_LoadItemListSection`, `114B`)

Custom LTCG ABI: `eax = pBufEnd`, `ebx = ppCurPos`, `edx = nSaveVersion`, `edi = pOwnerUnit`, `[esp+4] = pGame`, `[esp+8] = pOutSubErr`, `ret 0x8`.

- `pCur = *ppCurPos`, `nRem = pBufEnd - pCur`.
- If `nSaveVersion == 0x47`: dispatches legacy `0x6FC74D90`.
- Else if `0x48 <= nSaveVersion <= 0x60`: calls `0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`) with **`bIsMercOrDirect = 0`** (`push 0x0` at `0x6FD0CB9E`) for player, corpse, and mercenary item lists alike.
- On error: writes sub-error into `*pOutSubErr` (if non-null) and returns `0x14`.
- On success: advances `*ppCurPos += bytesRead` and returns `0`.

---

## 3. `0x6FD0CF30` (`PLAYERSAVE_LoadCorpseSection`, `800B`), `0x6FCACF80`, `0x6FC57B10`

### 3.1 `0x6FD0CF30`
Custom LTCG ABI: `ret 0x18`, args `(pGame, pPlayerUnit, ppCurPos, pBufEnd, nSaveVersion, pOutSubErr)`.

- Validates `pPlayerUnit != NULL && dwUnitType == 0`, resolves `pClient = pPlayerData->pClient (+0x9C)` (returns `0x15`, subErr `0x65` if null).
- Checks `pCur + 4 <= pBufEnd` (else `0x15`, subErr `0x66`), checks `u16LE(pCur) == 0x4D4A` (`'JM'`, else `0x15`, subErr `0x67`), reads `nCorpses = u16LE(pCur + 2)`, advances `pCur += 4`.
- Validates `nCorpses <= 1` (else `0x15`, subErr `0x68`). If `nCorpses == 0`, writes `*ppCurPos = pCur` and returns `0`.
- For each corpse (`0 < nCorpses <= 1`):
  - Checks `pCur + 0x0C <= pBufEnd` (else `0x15`, subErr `0x69`) and **skips** the 12-byte corpse header (`+0x00` flags, `+0x04` saved X, `+0x08` saved Y — saved X/Y are ignored on load).
  - Validates `pPlayer->dwClassId < 7` (else `0x15`, subErr `0x6A`).
  - Allocates `pCorpse = D2Common.#11153(pGame->pMemPool, 0)` (`UNIT_PLAYER`, `0xF4` bytes).
  - Sets `dwUnitType = 0`, `dwClassId = pPlayer->dwClassId`, `pMemPool = pGame->pMemPool`, `pGame = pGame`, `dwFlags2`: sets/clears `0x02000000` from `pGame->bExpansion (+0x70)` and sets `0x04000000`, `nAct = 0`, `pAct = pGame->pAct[0]`, `pPath = 0` (`+0x74`), `dwFlags |= 0x10`, `dwGroupIdx = 0x0B`.
  - Allocates corpse unit ID by incrementing `pGame + 0x90` (`dwUnitCounter[UNIT_PLAYER]`, wrapping `0xFFFFFFFF -> 1`).
  - Calls `0x6FC58620` (`PLAYER_InitPlayerUnitSubsystems_6FC58620_113c(pGame, pCorpse, dwCorpseId)`).
  - Calls `0x6FD00F40` (`SUNIT_PlaceServerUnitInRoom113c(0, 0, pCorpse, 0, pGame, 1)` — `pRoom = NULL`, allocates `D2DynamicPathStrc` at `(0, 0)` and inserts `pCorpse` into `pGame + 0x1120` hash table).
  - Since `dwAnimMode == 0` (or `0x11`), clears collision footprint (`#10775(pCorpse, 1)`, `#10671(pCorpse, 5)`, `#11056(pCorpse->pPath, 0x8000)`).
  - Clears `pCorpse->dwFlags &= ~0x04` (`0x6FD0D11E`).
  - Sets `pCorpse->pPlayerData->pClient = pClient` (`0x6FD00040`), copies player name from `pClient + 0x0D` (`0x6FC69A20` -> `#10140` `UNITS_SetPlayerName`).
  - Rolls corpse unit seed from `pGame + 0xD0` (`0x6FD00110` `SUNIT_InitUnitSeed113c`).
  - Sets gfx state flag 7 (`#10945(pCorpse, 7, 1)`), clears `pCorpse->dwFlags &= ~0x10`.
  - Stores player GUID into corpse inventory owner field (`#10268(pCorpse->pInventory, pPlayer->dwUnitId)` -> `pCorpseInv + 0x24`).
  - Deserializes corpse `'JM'` item list into `pCorpse` via `0x6FD0CB50` -> `0x6FC74810` (if non-zero, writes sub-error and returns `0x15`).
  - Registers corpse in player inventory: `#10990` (`INVENTORY_AllocCorpse(pPlayer->pInventory, dwCorpseId, 0, 1)`).
  - Broadcasts 10-byte `S2C 0x8E` (`[0x8E, 0x01, u32LE playerGuid, u32LE corpseGuid]`) via `0x6FCACF80` (`0x6FCFFC10` + `0x6FCAC530`).

### 3.2 Town Placement (`0x6FC6B624..0x6FC6B739` -> `0x6FC57B10`)
When `pPlayer` enters town in `0x6FC6B500`:
- Walks `pPlayer->pInventory` corpse list (`#10284` `INVENTORY_GetFirstCorpse` / `#10348` `INVENTORY_GetNextCorpse`).
- For each corpse (`#10209` `bCountAsCorpse != 0`, `#10155` `dwCorpseGuid`), resolves `pCorpse` from `pGame + 0x1120`, computes `townLevelId = #10585(act)` (`DRLG_GetTownLevelIdFromActNo`), calls `#10816` (`DUNGEON_FindFreeSpawnPositionInLevel113c(pAct, townLevelId, 0, &x, &y, #10589(pCorpse))`), and invokes `0x6FC57B10(pGame, pCorpseRoom, &coords, dwCorpseGuid)`:
  - Calls `#11049` (`COLLISION_FindFreePositionWithStep113c(pRoom, &coords, 2, 0x9C19, 4)`).
  - Calls `#10075` (`PATH_WarpUnitToRoomAndCoord113c(pCorpse->pPath, pCorpse, pRoom, coords.x, coords.y)`).
  - Sets `pCorpse->dwFlags |= 2`, `UNITS_ChangeAnimMode(pCorpse, 0x11)` (`PLRMODE_DEAD = 17`), clears `dwFlags &= ~8`, `#10945(pCorpse, 7, 1)`, sets `dwFlags |= 0x10`.
  - Frees unit event nodes of types `3`, `4`, `6` via `0x6FCAE6F0` (`EVENT_FreeNode`).
  - Reads `#11134(pCorpse->pInventory)` (`dwOwnerId`); if `!= 0xFFFFFFFF`, broadcasts `S2C 0x8E` (`bAdd = 1`) via `0x6FCFFC10` + `0x6FCAC530`.

### 3.3 `SUNIT_PlaceServerUnitInRoom113c` (`0x6FD00F40`) `pRoom == NULL` Bug Fixed
In real `D2Game:0x6FD00F40`, only `UNIT_OBJECT (2)` (`0x6FD01033`) and `UNIT_TILE (5)` (`0x6FD0108B`) assert `pRoom != NULL`. `UNIT_PLAYER (0)`, `UNIT_MONSTER (1)`, `UNIT_MISSILE (3)`, and `UNIT_ITEM (4)` all accept `pRoom == NULL` (allocating their path at `(0, 0)` without linking into a room, then calling `SUNIT_InsertServerUnit113c` at `0x6FD010A3` to register in `pGame`'s unit hash table). Previously `regpop-spawn-113c.ts:3679` returned early whenever `pRoom === 0 && dwType !== 4`; this was corrected to `if (pRoom === 0 && (dwType === 2 || dwType === 5)) return`.

---

## 4. `0x6FD0D960` (`PLAYERSAVE_LoadHireling`, `496B`), `0x6FCE1250`, `0x6FCB6680`, `0x6FCDFFA0`

### 4.1 `.d2s` Header Layout (`+0xAF..+0xBE`, 16 bytes)

| `.d2s` offset | Relative to `+0xAF` | Type | Field |
|---|---|---|---|
| `0xAF` | `+0x00` | `u32LE` | `dwMercFlags` (bit `0x10000`, i.e. `u16` bit `0` at `0xB1`, = dead flag) |
| `0xB3` | `+0x04` | `u32LE` | `dwMercSeed` |
| `0xB7` | `+0x08` | `u16LE` | `wMercNameId` (offset relative to `pHirelingTxt->wNameFirst (+0x114)`) |
| `0xB9` | `+0x0A` | `u16LE` | `wMercTypeId` (`D2HirelingTxt.dwSubTypeId`) |
| `0xBB` | `+0x0C` | `u32LE` | `dwMercExp` |

### 4.2 Exact `0x6FD0D960` Control Flow
Custom LTCG ABI: `eax = pMercHeader (+0xAF)`, `[esp+4] = pGame`, `[esp+8] = pPlayerUnit`, `ret 0x8` -> `pMercUnit` (or `0`).

1. **Early-return condition (`0x6FD0D966..0x6FD0D97B`)**: returns `0` **only** when **all three** of `dwMercExp === 0 && dwMercSeed === 0 && wMercNameId === 0`.
2. **Table lookup (`0x6FD0D995..0x6FD0D9A8`)**: `pHirelingTxt = DATATBLS_GetHirelingTxtRecordFromIdAndLevel(bExpansion, wMercTypeId, 1)` (`#11156`). Returns `0` if null.
3. **Absolute name ID clamp (`0x6FD0D9B3..0x6FD0D9D7`)**:
   ```c
   uint16_t absName = (uint16_t)(wNameFirst + wMercNameId);
   if (absName > pHirelingTxt->wNameLast) absName = wNameFirst;
   ```
   (`wNameFirst` at `pHirelingTxt + 0x114`, `wNameLast` at `pHirelingTxt + 0x116`).
4. **Unit creation (`0x6FD0D9D8..0x6FD0DA09` -> `0x6FCE1250`)**:
   - Computes `bDead = dwMercFlags & 0x10000`, `nClassId = pHirelingTxt->dwClass (+0x08)`.
   - `0x6FCE1250` validates Classic act match (when `!bExpansion`), looks up `pHirelingTxt`, marks vendor roster slot hired in `pGame + 0x1D24` (`0x6FCAF5C0`) if present, allocates `UNIT_MONSTER` (`#11153`), sets `dwClassId = nClassId`, `pGame`, `dwFlags2` (`0x02000000` if expansion, `0x04000000`), `nAct = 0`, `pAct = pGame->pAct[0]`, **rolls merc unit seed via `0x6FD00110`**, sets `dwFlags |= 0x10`, `dwGroupIdx = 0x0B`, increments `pGame + 0x94` (`dwUnitCounter[UNIT_MONSTER]`), sets `dwAnimMode = bDead ? 12 : 1`, calls `0x6FCD0320` (`MONSTER_InitMonsterUnit`, `pRoom = 0`), calls `0x6FD00F40` (`SUNIT_PlaceServerUnitInRoom`, `pRoom = 0, x = 0, y = 0, bNoActivate = 1`), if dead (`#10648` != 0) clears collision (`#10775`, `#10671`, `#11056`), and calls `0x6FC68FC0` (`HIRELING_AssignMercenaryToPlayer`) with `wHireFlag = wMercTypeId` (non-`0xFFFF`, so initial hire roll-level block is skipped) and `bSkipSubParty = bDead`.
5. **Exact saved pet-arg overwrite (`0x6FD0DA0F..0x6FD0DA33` -> `0x6FCB6680`)**:
   - Writes `{ dwMercSeed, absName, wMercTypeId }` directly into pet bucket `7`'s node (`+0x08/+0x0C/+0x10`) matching `pMerc->dwUnitId`, overriding whatever subtype `HIRELING_RollAndPopulateStatsEntry` rolled inside `0x6FC68FC0`.
6. **Experience & level recomputation (`0x6FD0DA38..0x6FD0DAF3`)**:
   - Reads `maxLevel = DATATBLS_GetMaxLevel(0)` (`#10066`).
   - If `STATLIST_GetUnitStat(pMerc, 0x0D, 0) < dwMercExp`, sets `STAT_EXPERIENCE (0x0D) = dwMercExp`.
   - Queues `S2C 0x9E/0x9F/0xA0` for stat `0x0D` (`0x6FC9A3A0`).
   - Starting from `lvl = 1` with `pRec = DATATBLS_GetHirelingTxtRecordFromIdAndLevel(bExp, wMercTypeId, 1)`: while `lvl + 1 <= maxLevel` and `dwMercExp >= HIRELING_GetExpForLevel(lvl + 1, pRec->dwExpPerLvl (+0x20))` (`#10448`), increments `lvl` and refreshes `pRec = DATATBLS_GetHirelingTxtRecordFromIdAndLevel(bExp, wMercTypeId, lvl)` (freeing `pMerc` via `0x6FD020A0` and returning `0` if `pRec == NULL`).
   - Calls `0x6FC68BA0` (`HIRELING_LevelUpHirelingAndSyncSkills(pGame, pPlayer, pMerc, lvl)`).
7. **Dead-mercenary finalization (`0x6FD0DAF3..0x6FD0DB26`)**:
   - If `bDead != 0`: calls `0x6FCB8120` (`PETS_OnPetOrMercKilled`, setting pet node flag `0x01` and queueing `S2C 0x9B` + `0x7A`), sets `pMerc->dwFlags |= 0x10000`, frees attacker combat list (`0x6FCFA750`), sets `dwAnimMode = 12` (`#11090`), and deletes AI/regen events (`0x6FCCF8D0`).
8. **Inventory guarantee (`0x6FD0DB26..0x6FD0DB35`)**:
   - If `pMerc->pInventory == NULL`, calls `#10387` (`INVENTORY_AllocInventory(0, pMerc)`).

### 4.3 Town Warp (`0x6FCDFFA0`)
Called at `0x6FC6B73E`: inspects `pPlayerData->pPetList (+0x44)` bucket `7` (`+0x54`). Finds the first entry with `(node->dwFlags & 1) == 0` (alive). If found in `pGame + 0x1320`, calls `0x6FCB7340` (`PETS_WarpOrUnsummonPlayerPets(pGame, pPlayer, playerX, playerY)`), moving the alive merc into the player's town room and activating its AI.

---

## 5. `0x6FD0CBD0` (`PLAYERSAVE_LoadHirelingItems`, `192B`, `'jf'`) & `0x6FC68950`

- If `pGame->bExpansion (+0x70) == 0` or `pCur + 2 > pBufEnd`, returns `0` immediately.
- Validates `u16LE(pCur) == 0x666A` (`'jf'`, else writes sub-error `0x65` and returns `0x16`). Advances `pCur += 2`.
- If `pMerc != NULL`:
  - Calls `0x6FD0CB50` -> `0x6FC74810` (`bIsMercOrDirect = 0`) to deserialize merc `'JM'` items into `pMerc->pInventory` (on failure, writes sub-error and returns `0x16`).
  - Calls `0x6FCF51A0` (`D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats(pGame, pMerc, 0)`).
  - Calls `0x6FCFFA90` (`SUNIT_IsDeadOrDying(pMerc)`); if `0` (alive), sets `STAT_HITPOINTS (6)` to `STATLIST_GetMaxLifeFromUnit(pMerc, 0)` (`#10913` -> `#10887`).
- Advances `*ppCurPos = pCur` and returns `0`.
- Immediately afterward in `0x6FD0DB50` (`0x6FD0DCE5..0x6FD0DCEF`), if `pMerc != NULL`, calls `0x6FC68950` (`MONSTER_SendMercStatPackets9EForPlayer`).
- **Critical `'jf'` Presence Invariant (`0x6FD0C1E0` / `0x6FD0D960` / `0x6FD0CBD0`)**:
  - `0x6FD0D960` (`0x6FD0D966..0x6FD0D97B`) returns `0` early **only** when `dwMercExp === 0 && dwMercSeed === 0 && wMercNameId === 0`; any save with `dwMercSeed === 0 && (dwMercExp > 0 || wMercNameId > 0)` spawns `pMerc != NULL`.
  - `0x6FD0C1E0` (`0x6FD0C20A..0x6FD0C22F`) writes `'jf'` followed by a `'JM'` item list whenever `PETS_GetFirstPetUnitByType(pPlayer, 7, 1, pGame) != NULL` (regardless of `dwMercSeed === 0`), and omits `'JM'` when no mercenary exists.
  - `0x6FD0CBD0` (`0x6FD0CC12..0x6FD0CC31`) requires `'JM'` immediately after `'jf'` whenever `pMerc != NULL` (failing with `rc = 0x16, subErr = 0x0e` if `'kf'` immediately follows `'jf'`).
  - Therefore both `src/netproto/d2s/d2s-writer.ts` and `src/netproto/d2s/d2s-reader.ts` MUST gate the `'jf'` `'JM'` item list on `mercSeed !== 0 || mercExp !== 0 || (mercNameId & 0xffff) !== 0` (never `mercSeed !== 0` alone), so saves with `dwMercSeed === 0 && (dwMercExp > 0 || wMercNameId > 0)` preserve both `mercItems` and the trailing `'kf'` Iron Golem section across save/load round-trips.

---

## 6. `0x6FD0D880` (`PLAYERSAVE_LoadIronGolem`, `224B`, `'kf'`), `0x6FD0D710`, `0x6FC69B40`, `0x6FC6B743..0x6FC6B7DE`

### 6.1 `0x6FD0D880` & `0x6FD0D710`
- If `pGame->bExpansion (+0x70) == 0` or `pCur + 2 > pBufEnd`, returns `0`.
- Validates `u16LE(pCur) == 0x666B` (`'kf'`, else returns `0x17`). Reads `hasGolem = u8(pCur + 2)`, advances `pCur += 3`.
- If `hasGolem == 0`, writes `*ppCurPos = pCur` and returns `0`.
- Looks up `pSkill = #10630(pPlayer, 0x5A)` (`SKILLS_GetHighestLevelSkillFromUnitAndId`); if null, returns `0x17` (a character without Iron Golem skill cannot load a `kf 01` save!).
- Calls `#11103` (`SKILLS_SetUsedSkill(pPlayer, pSkill)`).
- Calls `0x6FD0D710(pGame, pPlayer, &pGolemItem, &pCur, pBufEnd, nSaveVersion)`:
  - Calls `ITEMSReadInfoFromStreamVersioned` (`0x6FC2A3EE`) + `0x6FC2EAE0` (`ITEMS_AllocAndLoadFromBitstream`) for the host `'JM'` item.
  - Loops `nSocketedCount` (`pHeader + 0x14`) times: decodes each socketed child via `0x6FC2A3EE` + `0x6FC2EAE0`, sets child mode = `4` (`#11090`), inserts into host via `0x6FCF4A70` (`ITEMS_InsertFillerIntoSocketedItem`, `bSendPacket = 1`, `bSkipReq = 0`). On any failure, frees host via `0x6FD020A0` and returns `0`.
  - Checks `ITEMS_GetCommandFlags(pGolemItem) & 0x04000000` (runeword bit); if set and `ITEMS_FindMatchingRunesTxtRecord(pGolemItem) == 0`, clears invalid runeword via `0x6FCF3280` and sets `pGolemItem = 0`.
  - Advances `*ppCurPos` and returns `1`.
- Sets `UNITS_ChangeAnimMode(pGolemItem, 3)` (`ITEMMODE_ON_GROUND` via `#11090`), and calls `0x6FC69B40(pClient, pGolemItem ? pGolemItem->dwUnitId : 0xFFFFFFFF)` which writes **`*(u32*)(pClient + 0x484) = dwGolemItemGuid`**.
  - Note: `pClient + 0x484` is authentically `dwIronGolemItemGuid` (only 4 references in `D2Game.dll`: `0x6FC69B33` getter, `0x6FC69B67` setter, `0x6FC6B747` reader, `0x6FC6B7D4` clear to `0xFFFFFFFF`), whereas ping timestamp is `pClient + 0x3D8`.

### 6.2 Town-Entry Iron Golem Summon (`0x6FC6B743..0x6FC6B7DE`)
In `0x6FC6B500`, right after `0x6FCDFFA0`:
- Reads `dwItemGuid = *(u32*)(pClient + 0x484)`. If `0` or `0xFFFFFFFF`, exits.
- Looks up `pItem` in `pGame + 0x1720` (`UNIT_ITEM` hash bucket `dwItemGuid & 0x7F`).
- Looks up `pSkill = #10630(pPlayer, 0x5A)` and computes `effLvl = #10306(pPlayer, pSkill, 1)`.
- Places `pItem`'s static coordinates at `(playerX, playerY)` (`#10882`, `#11118`), sets player's target unit to `pItem` (`#11129` `UNITS_SetTargetUnitForDynamicUnit`), and calls `0x6FCC19A0(pGame, pPlayer, 0x5A, effLvl, 1, 0, 0)` -> `0x6FC71540` (`SKILLS_SrvDo_IronGolem`), spawning Iron Golem `classId 291` (`petType 3`), equipping `pItem` into `pGolem->pInventory`, applying metallic item stats/auras (including `STATE_THORNS = 36`), and joining the player's subparty.
- Clears `*(u32*)(pClient + 0x484) = 0xFFFFFFFF`.

---

## 7. Real 1.13c DLL Headless Oracle Observations (`seed = 12345`, Act 1 Normal)

| Probe Save | Frame 2/3 Real-DLL Units & Seeds | Verified Invariants |
|---|---|---|
| **Corpse** (`paladin-item-defense` equipped gear moved to `corpseItems`) | `t0`: player `[id=1, mode=5, (5653, 5918), seedLo=3081094168]`, corpse `[id=2, mode=17, (5652, 5917), seedLo=2380248923, stats=0]`; `t4`: player items `1..6` (`ownerId=1`), corpse items `7..12` (`ownerId=2`); `gs=[732282606, 1117525336]` | Corpse placed adjacent to town spawn (`(5652, 5917)`), NOT raw `corpseX/Y`; `st=[0, 2, 105]`; `F2` emits `0x59` (id=2), `0x74` (player=1, corpse=2), `0xA8` (state 105). |
| **Alive Merc + `jf`** (`paladin-l40-merc-aura`, Act 1 Rogue `typeId=1`, `sbw`/`qui`/`cap`) | `t1`: merc `[id=1, class=271, mode=1 (F2) -> 2 (F3), (5653, 5918), lvl=35, exp=4630500, hp=maxhp=85248, str=75, dex=109]`; `t4`: player `1..8`, merc `9..11` (`ownerId=-1`, `cmdFlags=0`); `gs=[2559061077, 708529546]` | Merc gets `dwUnitId=1` before town NPCs (`2..9`); warped to player town coords; ticks AI on F3 (`S2C 0x67`); `st=[1, 1, 105]`. |
| **Dead Merc + `jf`** (same save, `flags=0x10000`) | `t1`: merc `[id=1, class=271, mode=12, (0, 0), level=-1, lvl=35, exp=4630500, hp=maxhp=85248]`; `t4`: merc `9..11` (`ownerId=-1`, `itemFlags=0x80011`, `cmdFlags=8`); `gs=[2559061077, 708529546]` | Identical `gs` seed to alive merc; dead merc remains in `pGame+0x1320` at `(0, 0)` with `pRoom=NULL` (`level=-1`) and `mode=12`; zero F3 AI movement. |
| **Iron Golem `kf`** (`necromancer-l40-poison-golem` + Iron Golem Lv10 + `ssd`) | `t1`: golem `[id=1, class=291, mode=8, (5650, 5919), lvl=40, hp=maxhp=94003]`; `t4`: player `1..7`, golem item `8` (`class=25 ssd`, `mode=1`, `bodyLoc=4`, `ownerId=-1`); `gs=[2952324356, 913417248]` | Golem item gets `t4` `id=8` during `0x6FD0D880`; golem spawns during `0x6FC6B500` taking `t1` `id=1` before town NPCs (`2..9`); `st=[[0, 1, 105, 111], [1, 1, 36, 105]]`; `F2` emits `0xAC` (id=1), `0x9D`, `0x7A` (petType=3). |

### 7.1 Step 11 (`dwGameFrame == 1`) Town-Entry Timing Note
In Single Player logon (`d2host-113c.c` Steps 10–12), `C2S 0x6B` executes `0x6FC6B500` (`0x6FC6B624..0x6FC6B7DE`) while `pGame->dwGameFrame == 1`, strictly before Frame 2 runs `GAME_UpdateActRooms` (`0x6FCBD7E0`):
- `0x6FCDFFA0` -> `0x6FCB71F0` -> `0x6FCCF920` (`MONSTER_ScheduleInitialAiEvent`) schedules an alive mercenary's initial `EVENT_AITHINK` (`ev2`) at `dwGameFrame + 2 = 1 + 2 = Frame 3` (verified by `S2C 0x67` walk on Frame 3).
- `0x6FC6B743` -> `0x6FC71540` (`SKILLS_SrvDo_IronGolem`) schedules the Iron Golem's spawn animation (`mode = 8 -> 1`) relative to `dwGameFrame == 1`.
- Because `D2gsKernelBridge113c.resolveFreshDrlgSpawn` pre-advances `dwGameFrame` to `2` prior to `enterGameAndSyncWorld`, `enterGameAndSyncWorld` temporarily restores `dwGameFrame = curFrame - 1` (`1`) strictly around `PLAYERSAVE_PlaceLoadedCompanionsInTown_6FC6B624_113c` (matching `spawnPlayerUnitForClient`'s `placedFrame` offset for `EVENT 0x0B`), restoring `dwGameFrame = 2` before `GAME_UpdateActRooms113c`. All four probes above pass bit-exact `gs`, `t0`/`t1`/`t4`, and F3..F27 S2C lockstep against real `samples/d2/D2Game.dll` (`tests/oracle/k9/save-load-corpse-merc-golem-113c.test.ts`).
