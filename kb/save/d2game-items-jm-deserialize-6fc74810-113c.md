# D2Game / D2Common 1.13c: `.d2s` `"JM"` Item Stream Deserialization (`0x6FC74810`), Save Roundtrip (`0x6FC737D0`), Join Sync (`0x6FCBBB10`), and Item Tables

> Ground truth: `samples/d2/D2Game.dll` v1.13c (image base `0x6FC20000`),
> `samples/d2/D2Common.dll` v1.13c (image base `0x6FD50000`), and compiled MPQ
> `.bin` tables from `samples/d2/{Patch_D2,d2exp,d2data}.mpq`.

---

## 1. Core Function Map (`D2Game.dll`)

| VA | Size | Ret | Role & Calling Convention |
|---|---:|---|---|
| `0x6FC74810` | `514 B` (`..0x6FC74A11`) | `ret 0x14` | `ITEMS_DeserializeAndPlaceItemListFromJMStream`: custom `eax = pBitstream`, `ecx = pGame`, `[esp+4] = pOwnerUnit`, `[esp+8] = nSaveVersion`, `[esp+0xC] = nMaxBufferSize`, `[esp+0x10] = bIsMercOrDirect`, `[esp+0x14] = pOutBytesRead`. |
| `0x6FC74420` | `417 B` (`..0x6FC745C0`) | `ret 0x08` | Direct / hireling / corpse placer (`bIsMercOrDirect != 0`): custom `eax = pParentItem`, `ecx = pItem`, `[esp+4] = pGame`, `[esp+8] = pOwnerUnit`. Handles `mode 0` (grid via `0x6FCF76A0` with `bUpdateClient = 0`), `mode 1` (direct bodyLoc without requirement check + `QUESTS_TriggerItemDropped`), `mode 6` (socket via `0x6FCF4A70`, `bClearCursor = 1`). Returns `0` or `0x0D`. |
| `0x6FC745D0` | `308 B` code (`..0x6FC74703`) + `28 B` jump table (`0x6FC74704..0x6FC7471F`) = `336 B` total | `ret 0x04` | Player placer with sync flags (`bIsMercOrDirect == 0`): custom `eax = pParentItem`, `ecx = pItem`, `edx = pOwnerUnit`, `[esp+4] = pGame`. Dispatches `pItem->dwAnimMode` (`+0x10`) through jump table `0x6FC74704..0x6FC7471F` (7 × 4 B entries). Returns `0` or `0x0C`. |
| `0x6FC2EAE0` | `207 B` (`..0x6FC2EBAE`) | `ret 0x18` | `ITEMS_AllocAndLoadFromBitstream`: custom `edi = pGame`, `esi = pDecodedHdr`, stack `[pRoom=0, pCur, nRem, bHasVersionCoords=1, pOutBytesRead, nSaveVersion]`. Allocates unit via `0x6FD01D90` (`SUNIT_AllocUnitData`), loads bitstream stats via `D2Common.#11145` (`0x6FD7C470`), modifies **`D2ItemDataStrc+0x18`** (`d2kern-113c` `dwCommandFlags` / D2MOO `dwItemFlags`, serialized bitstream flags, via `0x6FC2A65E -> D2Common.#10977` `0x6FD73900`) to set `0x80000` (`ITEMFLAG_NEWITEM` / init) and clear `0x2000`, and schedules replenish durability (`0x6FC2EA70`) and quantity (`0x6FC2EA10`). |
| `0x6FC737D0` | — | — | `PLAYERSAVE_WriteInventoryAndCursorItems`: serializes `"JM"` (`0x4D4A`) + `uint16 nCount` + pass 1 (non-hand items) + pass 2 (`bodyLoc 4/5` ordered by composite weapon) + pass 3 (cursor item) via `0x6FC73470` (`SAVE_SerializeUnflaggedItemToBuffer` -> `D2Common.#10987` `ITEMS_SerializeItemToBuffer`, skipping `dwFlagsEx & 0x8000`). |
| `0x6FCBBB10` | — | — | `ITEMS_BroadcastUnitInventoryCommandFlags`: iterates `pInventory->pNodeList` and invokes `0x6FCBB630` (`ITEMS_DispatchCommandFlagPacketsToClient`) to emit S2C `0x9C`/`0x9D` (`0x6FCAB0F0` owned `0x9D`, `0x6FCAC810` `0x9D` action `0x05`, `0x6FCADF70` `0x9C` action `0x04`, `0x6FCADE50` `0x9C` belt `0x0E`). For socketed parents (`dwFlagsEx & 1`), `0x6FCBBBF6` passes `eax = esi` (parent item) into `0x6FCBB630`. |
| `0x6FC57C90` | — | — | `PLAYER_SendInventoryItemsSyncPackets`: other-client visibility sync; emits `0x9D` action `0x06` (`0x6FCAB0F0`) **only** for `nNodePos == 3` (equipped bodyLoc items, not inventory/stash/cube/belt/cursor/alt-weapon). |

### `0x6FC745D0` Jump Table (`0x6FC74704..0x6FC7471F`, 7 × 4 B entries indexed by `dwAnimMode` `0..6`)

| Mode (`+0x10`) | Table Entry | Handler Target | Semantics |
|---:|---|---|---|
| `0` (`STORED`) | `0x6FC745F5` | `0x6FCF76A0` (`ITEMS_PlaceItemInUnitInventoryGrid`, `bUpdateClient = 1`) | Places into inventory/stash/cube/trade grid page (`D2ItemData+0x45`). |
| `1` (`EQUIP`) | `0x6FC74645` | `0x6FCF60D0` (`ITEMS_EquipCursorItemToBodyLoc`, `bSecondarySlot = 1`) | Places into `bodyLoc` (`D2ItemData+0x44`), skipping `ITEMS_CheckRequirements`, and activates stats (`0x6FCF47C0`, `0x6FCF51A0`). |
| `2` (`INBELT`) | `0x6FC74673` | `0x6FCF4E80` (`ITEMS_PlaceCursorItemIntoBelt`) | Places into belt grid cell (`Belts.bin` at `0x6FDF13DC`). |
| `3` (`ONGROUND`) | `0x6FC74639` | Error exit `0x0C` | Invalid in player `.d2s` `"JM"` stream. |
| `4` (`ONCURSOR`) | `0x6FC746A3` | `0x6FC2AA54` (`INVENTORY_SetCursorItem`) + `0x6FCF1650` (`ITEMS_FinalizeCursorItem`) | Restores cursor-held item. |
| `5` (`DROPPING`) | `0x6FC74639` | Error exit `0x0C` | Invalid in player `.d2s` `"JM"` stream. |
| `6` (`SOCKETED`) | `0x6FC746BF` | `0x6FCF4A70` (`ITEMS_InsertFillerIntoSocketedItem`) | Inserts socketed filler into `pParentItem` (`eax`). |
| `> 6` | `ja 0x6FC74639` | Error exit `0x0C` | Invalid mode (`INVALID_ITEM_LOCATION`). |

### Join-Time `0x9C`/`0x9D` Sync Path (`0x6FC6BE25..0x6FC6BE47`)

During initial player entry (`0x6FC4E43E` -> `0x6FC6B500`):
1. `0x6FD0CB50` calls `0x6FC74810` (`bIsMercOrDirect = 0`), placing each item via `0x6FC745D0`, setting server sync flags on **`D2ItemDataStrc+0x14`** (`d2kern-113c` `dwItemFlags` / D2MOO `dwCmdFlags`, via `0x6FC2A916 -> D2Common.#10892` `0x6FD73870`, checked by `0x6FCBB630` via `0x6FC2AA0C -> D2Common.#11051` `0x6FD738B0`: `0x08` equip, `0x04` store, `0x400` belt, `0x02` cursor, `0x200000`/`0x4000` socket — distinct from serialized bitstream flags at **`D2ItemDataStrc+0x18`** accessed via `0x6FD738E0`/`0x6FD73900`), appending each item GUID to `pInventory->pNodeList`, and setting `pPlayer->dwFlagsEx (+0xC8) |= 0x01`.
2. At `0x6FC6BE25`, if `(pPlayer->dwFlagsEx & 0x01) != 0`, `0x6FC6BE38` calls `0x6FCBBB10` (`ITEMS_BroadcastUnitInventoryCommandFlags(0, pGame, pPlayer, pClient)`).
3. At `0x6FC6BE3D`, `pPlayer->dwFlagsEx |= 0x200000` marks `pInventory->pNodeList` and per-item sync flags for end-of-frame cleanup so initial items are not re-emitted on subsequent ticks.

---

## 2. All 4 Callers of `0x6FC74810` & Error Codes

| Call Site | Enclosing Function | `bIsMercOrDirect` | Version / Buffer Rules | Error Handling |
|---|---|---:|---|---|
| `0x6FD0CBA5` | `0x6FD0CB50` (`.d2s` player & hireling `"JM"` loader) | `0` | `ver == 0x47` dispatches legacy `0x6FC74D90`; `0x48 <= ver <= 0x60` calls `0x6FC74810`; otherwise returns inner error `1`. | Any non-zero return is written to `*pOutDetail` and mapped to outer error `0x14`. |
| `0x6FC75081` | `0x6FC75050` (`0x6FC75050..0x6FC75092`, version-gated `"JM"` loader) | `edi` (forwarded; both `D2Game.dll` callers `0x6FC75DAF` and `0x6FC76038` pass `edi = 0`) | `ver == 0x47` dispatches legacy `0x6FC74D90`; `0x48 <= ver <= 0x60` calls `0x6FC74810` (`0x6FC7507D: push edi`); otherwise returns `1`. | Propagates `0x6FC74810` status (`0x00` or `0x0E`) directly (`1` on unsupported version). |
| `0x6FC75309` | `0x6FC750A0` (`0x6FC750A0..0x6FC7531E`, corpse creation & item load) | `1` (`0x6FC752FE: push 0x1`) | `ver == 0x47` dispatches legacy `0x6FC74D90` (`0x6FC7528F`, `bIsMercOrDirect = 1`); `0x48 <= ver <= 0x60` calls `0x6FC74810`; otherwise returns `1`. | Propagates `0x6FC74810` status (`0x00` or `0x0E`) directly (`1` on unsupported version). |
| `0x6FC91687` | `0x6FC915E0` (trade cancel / rollback) | `0` | Hardcodes `nSaveVersion = 0x60`, `nMaxBufferSize = 0x2000`. | Restores pre-trade `"JM"` snapshot into player inventory. |

### Outer Return Codes of `0x6FC74810` (ONLY `0x00` or `0x0E`)
- `0x00` (`0x6FC749FA`): Success (`*pOutBytesRead = ebx - pBitstream_start` written when `pOutBytesRead != 0`).
- `0x0E` (`0x6FC74825`, `0x6FC74A06`): Missing `"JM"` (`0x4D4A`) signature, `hdr.nClassId (+0x00) == -1` from `D2Common:0x6FD72000` (`0x6FC2A3EE`), or `pItem == 0 && nStep <= 0` from `0x6FC2EAE0` (on a top-level item or socketed child).

### Internal Placer Status Codes (Absorbed Inside `0x6FC74810`, Never Returned to Callers)
- `0x0C` (from `0x6FC745D0` at `0x6FC7463C`): Invalid `dwAnimMode` (`mode 3, 5, >6`), or failed grid/equip/belt/socket placement.
- `0x0D` (from `0x6FC74420` at `0x6FC74487`/`0x6FC745B8`): Placement failed in direct/hireling/corpse placer.
- **Absorption (`0x6FC748DC..0x6FC748FB`)**: When `0x6FC745D0` or `0x6FC74420` returns non-zero (`0x0C` or `0x0D`), `0x6FC74810` frees `pItem` (`0x6FD020A0`), clears `pParentItem = 0`, drains and frees any socketed children to keep the byte stream aligned, and still returns `0x00` unless a subsequent item fails header/bitstream decoding (`0x0E`).

---

## 3. Socketed-Child Nesting, Stream-Alignment Recovery & Runeword Validation

Inside the top-level `i = 0 .. nItemCount - 1` loop (`0x6FC74851..0x6FC749E3`):
1. Decode compact header via `0x6FC2A3EE` -> `D2Common:0x6FD72000` (`ITEMSReadInfoFromStreamVersioned`). If `hdr.nClassId == -1`, return `0x0E`.
2. Allocate and load stats via `0x6FC2EAE0`. If `pItem == 0 && nStep <= 0`, return `0x0E`. Advance `ebx += nStep`.
3. If `pItem != 0`, place via `0x6FC74420` (`bIsMercOrDirect != 0`) or `0x6FC745D0` (`bIsMercOrDirect == 0`).
4. **Stream-alignment recovery invariant (`0x6FC748DC..0x6FC74998`)**:
   - Read `nSocketedCount = hdr[+0x14]`.
   - If parent placement returned non-zero `err`, free `pItem` via `0x6FD020A0` (`SUNIT_FreeUnit`) and clear `pParentItem = 0`, **but still execute the full `s = 0 .. nSocketedCount - 1` loop**!
   - For each socketed child: decode header (`0x6FC2A3EE`), create via `0x6FC2EAE0` (returning `0x0E` if `pSubItem == 0 && nSubStep <= 0`), advance `ebx += nSubStep`. If `pParentItem == 0`, immediately free `pSubItem` (`0x6FD020A0`); otherwise place `pSubItem` into `pParentItem` via `0x6FC74420` / `0x6FC745D0`.
   - This guarantees the byte cursor `ebx` remains aligned with the next top-level `"JM"` item even if a parent fails placement.
5. **Runeword post-check (`0x6FC749AD..0x6FC749D4`)**:
   - If `pParentItem != 0`, `(D2Common.#10838(pParentItem) & 0x04000000) != 0` (`ITEMFLAG_RUNEWORD`), and `D2Common.#10918(pParentItem) == 0` (`ITEMS_FindMatchingRunesTxtRecord` returns NULL), call `0x6FCF3280` (`ITEMS_ClearInvalidRunewordOnItem`) to strip the invalid runeword flag/stats.

---

## 4. `D2Common.dll:0x6FD7A600` (`ITEMS_ReadItemBitstream`) Authoritative Field Details

Exact binary behavior verified against `samples/d2/D2Common.dll` (`0x6FD7A600..0x6FD7BF1C`), symmetric with `ITEMS_SerializeItemBitstream` (`0x6FD77180`, called at `D2Common:0x6FD78E06`):

1. **Quality Range Validation (`0x6FD7A902..0x6FD7A906` -> `0x6FD7ABBC`)**:
   - `dec eax; cmp eax, 8; ja 0x6FD7ABBC` — any `quality == 0` or `quality > 9` sets `bFailed = 1`.
2. **Quality `1` (Low) & `3` (Superior) 3-Bit Read (`0x6FD7A913..0x6FD7A922`)**:
   - Reads **3 bits unconditionally** -> `ITEMS_SetItemCell` (`0x6FD725F0`), with **no** `bHasVersionCoords` or `0x10` (identified) guard.
3. **Quality `2` (Normal) Post-Extras (`0x6FD7A927..0x6FD7A9D0`, jump table `0x6FD7BF60[1]`)**:
   - **Charm (`ItemType 0x0D`)**, guarded by `bHasVersionCoords != 0 || (D2ItemDataStrc+0x18 & 0x10) != 0` (`d2kern-113c` `dwCommandFlags` / D2MOO `dwItemFlags`, serialized bitstream flags read via `D2Common:0x6FD738E0`): reads 1-bit `isPrefix`; if `1`, reads 11 bits (`+ nSuffixes` / `prefixStart` if `> 0`, where `ebp = (pMagicPrefix - pMagicAffix) / 0x90`) -> `ITEMS_SetMagicPrefix(item, v, 0)`; if `0`, reads 11 bits -> `ITEMS_SetMagicSuffix(item, v, 0)`.
   - **Body Part (`ItemType 0x28 && !0x07`)**, unconditional: reads 10 bits -> `ITEMS_SetItemCell(item, monId)`.
   - **Scroll / Book (`ItemType 0x16 || 0x12`)**, unconditional: reads 5 bits -> `ITEMS_SetMagicSuffix(item, v, 0)`.
4. **Low-Quality (`dwQuality == 1`) Weapon Base Damage Offsets (`0x6FD7AF36..0x6FD7AFEA`)**:
   - 1H max `pTxt+0xFF` -> `max((v*3)/4, 2)` -> stat `0x16`; 1H min `pTxt+0xFE` -> `max((v*3)/4, 1)` -> stat `0x15`.
   - 2H max `pTxt+0x103` -> `max((v*3)/4, 2)` -> stat `0x18`; 2H min `pTxt+0x102` -> `max((v*3)/4, 1)` -> stat `0x17`.
   - Missile/throw: if `pTxt+0x101 != 0`, `pTxt+0x100` -> `max((v*3)/4, 1)` -> stat `0x9F`, and `pTxt+0x101` -> `max((v*3)/4, 2)` -> stat `0xA0`.
5. **Non-Compact Gold (`ItemType 4`, `0x6FD7B1B0..0x6FD7B1DE`)**:
   - Reads **1-bit `bBigGold`** from the bitstream; if `1`, reads 32 bits, else 12 bits -> stat `0x0E` (`STAT_GOLD`).
6. **Stackable Quantity (`0x6FD7B1DF..0x6FD7B206`)**:
   - Executed **after** the armor / weapon / gold branches (converging at `0x6FD7B1DF`) so stackable weapons (e.g. `jav`), tomes (`tbk`, `ibk`), quivers (`aqv`, `cqv`), keys, and non-compact gold all read quantity.
   - Calls `0x6FD72E20` (`ITEMS_IsStackable`, checking `pItemsTxt[+0x132] != 0`); if non-zero, reads **9 bits** (`8` bits if `(nVersion >>> 0) <= 0x50`) -> stat `0x46` (`STAT_QUANTITY`).

---

## 5. Authoritative `D2Common.dll` & `D2Game.dll` Item Table VAs

### Binary Tables (`sgptDataTables = 0x6FDEFED8` & `D2Common.dll` Globals)

| Table | Authoritative VA(s) | Layout (`count × stride`) | Notes |
|---|---|---|---|
| `ItemsTxt` | `0x6FDEFB94` cnt (`659`), `0x6FDEFB98` ptr; `0x6FDEFF6C` Fog linker | `659 × 0x1A8` | Weapons `0..305`, Armor `306..507`, Misc `508..658`. |
| `ItemIndexTable` | `0x6FDEFBB4` ptr | `659 × 2 B` | Populated by `0x6FDCAB11..0x6FDCAB41` with Classic (`+0xF6 == 0`) indices (`361` rows, rest zeroed). |
| `UniqueItems` | `sgpt+0xC24` (`0x6FDF0AFC`) ptr, `+0xC28` (`0x6FDF0B00`) cnt | `402 × 0x14C` | Post-load `wUniqueId`/`wStringId` populated (0 heap ptrs). |
| `SetItems` | `sgpt+0xC18` (`0x6FDF0AF0`) ptr, `+0xC1C` (`0x6FDF0AF4`) cnt | `127 × 0x1B8` | Must be allocated before `Sets` for live `pSetItem[6]` linking. |
| `Sets` | `sgpt+0xC0C` (`0x6FDF0AE4`) ptr, `+0xC10` (`0x6FDF0AE8`) cnt | `32 × 0x128` | Runtime loader links `+0x0C nSetItems` and `+0x110..+0x127 pSetItem[6]` from `SetItems[i]+0x2C` (`wSetId`). |
| `Runes` | `0x6FDEFBD4` cnt (`169`), `0x6FDEFBD8` ptr | `169 × 0x120` | Post-load `wStringId` at `+0x82`. |
| `Gems` | `0x6FDEFBCC` cnt (`68`), `0x6FDEFBD0` ptr | `68 × 0xC0` | Exact `Patch_D2.mpq` `gems.bin`. |
| `Inventory` | `0x6FDEFA58` cnt (`32`), `0x6FDEFA5C` ptr | `32 × 0xF0` | Exact `d2exp.mpq` `inventory.bin` (`16 × 2` resolutions). |
| `Belts` | `0x6FDF13DC` ptr | `14 × 0x108` | Exact `d2exp.mpq` `belts.bin` (`7 × 2` resolutions). |
| `Gamble` (compiled) | `0x6FDEFBF0` cnt (`125`), `0x6FDEFBF4` ptr, `0x6FDEFBF8..0x6FDEFD84` `nLevelBuckets[100]` | `125 × 4 B` + `400 B` inline | Sorted `ItemsTxt` IDs + level bucket counts (`[0]=2 .. [99]=125`). |
| `ItemRatio` / `QualityItems` / `LowQualityItems` / `Books` | `0x6FDEFD88/8C` (`6`), `0x6FDEFD90/94` (`8`), `0x6FDEFD98/9C` (`4`), `0x6FDEFDA0/A4` (`3`) | `6×0x44`, `8×0x70`, `4×0x20`, `3×0x20` | Note `0x6FDEFD84` is `sgGambleDataTables.nLevelBuckets[99]`, **not** `pItemRatio` (`0x6FDEFD8C`). |
| `pItemsCode` | `sgpt+0x98` (`0x6FDEFF70`) ptr, `+0x9C` len, `+0xA0` cap | `158 B` | Runtime-compiled item calc bytecode paired with `0x6FDED354`. |
| `ArmType` / `Composit` | `0x6FDF13D4` (`3 × 0x34`), `0x6FDF13D8` (`16 × 0x34`) | `156 B`, `832 B` | Exact `d2exp.mpq` `.bin` tables. |
| `MonItemPercent` | `sgpt+0xC84` (`0x6FDF0B5C`) cnt (`2`), `+0xC88` (`0x6FDF0B60`) ptr | `2 × 4 B` | Exact `d2exp.mpq` `monitempercent.bin`. |
| `UniqueTitle/Prefix/Suffix/Appellation` | `sgpt+0xC8C..+0xCA8` (`0x6FDF0B64..0x6FDF0B80`) | `16/53/69/25 × 2 B` | Exact `Patch_D2.mpq` `.bin` tables. |
| `dwItemSkillParamShift` / `Mask` | `sgpt+0xC6C` (`0x6FDF0B44`) = `6`, `sgpt+0xC70` (`0x6FDF0B48`) = `0x3F` | `2 × u32` | Charged/proc skill `(skillId << 6) | (level & 0x3F)` encoding. |
| `gChestTcTable[45]` | `0x6FDF089C..0x6FDF094F` (`sgpt+0x9C4..+0xA74`) | `45 × ptr` | `pTreasureClassEx + (385 + i) * 44` (`0x6FDA440D..0x6FDA441F`). Index `44` (`0x6FDF094C`) is Act 5 Hell Chest C; `nSuperUniques` is at `0x6FDF09B4` (`sgpt+0xADC`), **never** `0x6FDF094C`. |

### Static PE / `.bss` & IAT Tables Required by Item / Drop / Inventory Paths

- **`Fog!gdwInvBitMasks` (`~(1 << i)`)**: bound to both `D2Common` IAT `0x6FDD9078` and `D2Game` IAT `0x6FD18BAC` (never aliased to `gdwBitMasks` `1 << i`).
- **`D2Game.dll`**: `0x6FD1D058` (`RareAffixCountTable`, 32 B `[3,4,4,5,5,5,6,6]`), `0x6FD22CC0` (`QuestItemCompleteTable`, 32 B), `0x6FD1A5E8` (`CubeQuestValidateCbTable`, 16 B), `0x6FD1B39C` (`"Cracked\0"`, 8 B), `.bss` `0x6FD31F74..0x6FD31F88`, `0x6FD31F94`, `0x6FD39FA0..0x6FD39FA8`.
- **`D2Common.dll`**: `0x6FDED354` (`ItemCalcCallbackTable`, 36 B), `0x6FDED378` (`Grid0Info` `13×1`, 24 B), `0x6FDED390` (`Grid1Info` `16×1`, 24 B), `0x6FDED888` (`ItemGfxDefTable`, 2,268 B = `283×8` + count `0x11B` at `0x6FDEE160`), `0x6FDEEFA0` (`ItemGraphicCellCount=6`, 28 B), `0x6FDEEFE4` (`CharInvRecCount=7`, 60 B), `0x6FDEF068` (`StackablePotionGroups`, 60 B), `.bss` `0x6FDF1488` (`ItemGfxInitFlag`, 4 B).

---

## 6. `.d2s` `"JM"` Item Stream Order & Sequential `dwUnitId` Assignment

`0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`) loops `i = 0 .. nItemCount - 1` strictly in `.d2s` `"JM"` file order, allocating each item's `dwUnitId` sequentially (`1..N`) via `0x6FC2EAE0` -> `SUNIT_AllocUnitData` (`0x6FD01D90`).

In real 1.13c `.d2s` files (verified across all 25 real saves in `tests/fixtures/oracle/saves/`), `PLAYERSAVE_WriteInventoryAndCursorItems` (`0x6FC737D0`) writes non-hand items first (e.g., belt potions `hp1[0..3]`, inventory scrolls `tsc`, `isc`) and equipped hand weapons (`bodyLoc 4/5`) in pass 2, with any cursor item (`loc == 4`) last. Reordering `loc == 1` equipped items to the front before invoking `0x6FC74810` shifts every subsequent item's `dwUnitId` (e.g., `tsc` shifted from `5` to `6`, `isc` from `6` to `7`), causing `C2S 0x20` (`UseItem`) on a real-DLL recording to target the wrong item.

`encodeJmItemList113c` in `src/server/net/d2gs-kernel-bridge-113c.ts` therefore preserves the exact `.d2s` item order (only promoting an equipped belt `bodyLoc === 8` ahead of row-2+ belt potions `x >= 4` when needed for synthetic hand-built lists, and keeping `loc === 4` cursor items last).
