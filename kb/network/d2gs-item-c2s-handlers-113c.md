# D2GS v1.13c Item C2S Packet Handlers (`0x16–0x27, 0x29, 0x2A, 0x60, 0x63`)

> **Ground Truth**: `D2Game.dll` v1.13c (`ImageBase = 0x6FC20000`), `D2Common.dll` v1.13c (`ImageBase = 0x6FD50000`).
> **Cross-References**:
> - `kb/network/d2gs-c2s-dispatch-and-sizes-113c.md` (103-entry `0x6FD1A078` dispatch table and `0x6FCEC67C` player gate)
> - `kb/items/potion-healing-mana-6fccedc0-113c.md` (`0x6FD27238` `pSpell` table, `0x6FCCD0F0`, `0x6FCCEDC0`, `0x6FCF9470`)
> - `kb/items/belt-scrolls-town-portal-identify-113c.md` (`tsc`/`isc`/`tbk`/`ibk` and belt scroll flows)
> - `kb/save/d2game-items-jm-deserialize-6fc74810-113c.md` (`.d2s` `"JM"` load/save lifecycle)

---

## 1. Calling Convention & Return Codes

All C2S packet handlers registered in `D2Game.dll:0x6FD1A078` use the uniform fastcall/stdcall hybrid ABI:

```c
// ecx = D2GameStrc* pGame
// edx = D2UnitStrc* pPlayer
// [esp+4] = const uint8_t* pPacket
// [esp+8] = int32_t nPacketLen
// ret 8 -> int32_t status
```

Return codes consumed by `C2S_Dispatch` (`0x6FCEC550`):
- `0` — accepted/handled cleanly (dispatcher advances by `nPacketLen`).
- `1` — rejected cleanly (precondition/gate not met; e.g., UI closed, out-of-range target coords, slot empty).
- `2` — invalid argument/state (e.g., `unitType >= 6`, `bodyLoc` outside `1..10`, cursor occupied -> `S2C 0x5A` type `0x0E`).
- `3` — protocol/invariant error or unimplemented opcode (`C2S 0x22` always returns `3`).

---

## 2. Complete Wire Format & Handler Matrix (22 Opcodes)

All multi-byte fields are little-endian. Byte `@0` is the 1-byte opcode.

| Op | Handler VA | Size | Wire Payload Offsets (LE) | Precondition / Error Gates | Core Helper VA(s) | Immediate / Deferred S2C |
|---|---|---|---|---|---|---|
| `0x16` | `0x6FCF08B0` | `13` | `@1 u32 unitType`, `@5 u32 unitId`, `@9 u32 toCursor` | `unitType >= 6` -> ret `2`; `pGame`/`pPlayer` null asserts | `0x6FCF01D0` -> `0x6FCF6E30` (inv/auto-equip/gold) or `0x6FCF7160` (cursor) | Deferred `0x9C`/`0x9D` (`0x6FCBBB10`), gold `0x19`/`0x1D..0x1F`, ground remove `0x0A` |
| `0x17` | `0x6FCEF380` | `5` | `@1 u32 itemId` | `0x6FCECF70` cursor ownership check (miss -> `1`/`2`); trade gate `0x6FC90D60` | `0x6FCF8310` (drop cursor item to room ground) | Ground `0x9C act=0x03`, deferred `0x9C`/`0x9D` |
| `0x18` | `0x6FCEF0E0` | `17` | `@1 u32 itemId`, `@5 u32 x`, `@9 u32 y`, `@13 u32 buffer` (`0`=inv, `2`=trade, `3`=cube, `4`=stash) | `0x6FCECF70`; `buffer != 0` requires `0x6FC57680` UI-open check (else ret `1`); `buffer == 4` requires town check (`#10331` + `#10057`); `buffer == 2` calls `0x6FC90D60`; sets page via `D2Common.#10012` | `0x6FCF76A0` (`ITEMS_PlaceItemInUnitInventoryGrid`) | Deferred `0x9C act=0x04` (`0x6FCBBB10`) |
| `0x19` | `0x6FCF1370` | `5` | `@1 u32 itemId` | `0x6FCECF00`; cursor occupied (`D2Common.#11017` -> `0x6FCEBED0` emits `0x5A` type `0x0E`, ret `2`); rejects `page == 1` (`D2Common.#10020`, ret `3`); `0x6FC588C0` | `0x6FCF62E0` (remove grid item to cursor) | Deferred `0x9D act=0x05` |
| `0x1A` | `0x6FCEEE60` | `9` | `@1 u32 itemId`, `@5 u8 bodyLoc` (`1..10`) | `bodyLoc` outside `1..10` -> ret `2`; `0x6FCECF70` | `0x6FCF60D0` (`ITEMS_EquipCursorItemToBodyLoc`), `0x6FCF47C0`, `0x6FCF51A0` | Deferred `0x9D act=0x06`, `0x21`/`0x23` (via `0x6FCF9470`), `0x47`/`0x48` |
| `0x1B` | `0x6FCEF2F0` | `9` | `@1 u32 itemId`, `@5 u8 bodyLoc` (`1..10`) | `bodyLoc` outside `1..10` -> ret `2`; `0x6FCECF70` | `0x6FCF8020` (2H / hand weapon swap-equip) | Deferred `0x9D act=0x06`/`0x08`/`0x09` |
| `0x1C` | `0x6FCF12E0` | `3` | `@1 u16 bodyLoc` (`1..10`) | `bodyLoc` outside `1..10` -> ret `2`; `D2Common.#11139` bodyLoc lookup; `0x6FC588C0`; `bodyLoc == 8` belt check `0x6FC901F0` | `0x6FCF8970` (unequip to cursor; handles belt overflow) | Deferred `0x9D act=0x08`, `0x21`/`0x23` via `0x6FCF9470` |
| `0x1D` | `0x6FCF1200` | `9` | `@1 u32 itemId`, `@5 u8 bodyLoc` (`1..10`) | `bodyLoc` outside `1..10` -> ret `2`; `0x6FCECF70`; requires existing `#11139` else ret `1`; `bodyLoc == 8` `0x6FC901F0`; `0x6FC588C0` | `0x6FCF8600` (swap cursor with single equipped slot) | Deferred `0x9D act=0x09` (×2), `0x21`/`0x23` |
| `0x1E` | `0x6FCF1140` | `9` | `@1 u32 itemId`, `@5 u8 bodyLoc` (`4` or `5` only) | `bodyLoc != 4 && bodyLoc != 5` -> ret `3`; requires existing `#11139` else ret `1`; `0x6FCECF70`; `0x6FC588C0` | `0x6FCF5C30` (requires `INVENTORY_CanAutoEquipItem == 7`: 2H replacing both hand slots `4`+`5`, placing off-hand into grid and main-hand onto cursor) | Deferred `0x9D`/`0x9C` |
| `0x1F` | `0x6FCF1010` | `17` | `@1 u32 cursorItemId`, `@5 u32 targetItemId`, `@9 u32 x`, `@13 u32 y` | `0x6FCECF70`, `0x6FCECF00`; rejects target `page == 1 || page == 2` (ret `3`); `0x6FC588C0` | `0x6FCF7300` (swap cursor with inventory grid item) | Deferred `0x9C act=0x0D` (×2) |
| `0x20` | `0x6FCEF730` | `13` | `@1 u32 itemId`, `@5 u32 targetX`, `@9 u32 targetY` | `0x6FCECF00`; `0x6FCEB690` enforces `\|plrX - targetX\| <= 50 && \|plrY - targetY\| <= 50` (else ret `1`) | `0x6FCF9BF0` (`ITEMS_UseInventoryItem`) -> `0x6FCCD0F0` (`ITEMS_UseSpell`) + inline quest/special items (`ass `, `xyz `, `tr2 `, `toa ` `0x20616F74` at `0x6FCF9F55`) | `0x3E`, `0x3F`, `0x77` (cube open), `0x7C`, `0x22`, `0x9D act=0x05` (consume), `0x5D` |
| `0x21` | `0x6FCEE4B0` | `9` | `@1 u32 srcItemId`, `@5 u32 dstItemId` | `srcItemId == dstItemId` -> ret `3`; `0x6FCECE20` ×2 | `0x6FCF4230` (stack merge) | `0x3E` (quantity), `0x42`, `0x9C act=0x0A` (delete emptied source) |
| `0x22` | `0x6FCED4F0` | `5` | `@1 u32 itemId` | `0x6FCECE20` followed by `neg nSize; sbb eax, eax; and eax, 3` | **None — unimplemented v1.13c stub (always returns `3`)** | None |
| `0x23` | `0x6FCEEC70` | `9` | `@1 u32 itemId`, `@5 u32 beltSlot` (`0..15`) | `0x6FCECF70` | `0x6FCF4E80` (place cursor item into belt slot) | Deferred `0x9C act=0x0E` |
| `0x24` | `0x6FCF0F80` | `5` | `@1 u32 itemId` | `0x6FCECDB0`; `0x6FC588C0`; cursor occupied (`#11017` -> ret `2`) | `0x6FCF4D30` (remove belt item to cursor; shifts upper column down via `0x6FCF2540`) | Deferred `0x9C act=0x0F`, `0x9D act=0x15` (shifted belt item) |
| `0x25` | `0x6FCEEDE0` | `9` | `@1 u32 cursorItemId`, `@5 u32 beltItemId` | `0x6FCECF70`, `0x6FCECDB0` | `0x6FCF5A00` (swap cursor item with belt item) | Deferred `0x9C act=0x10` (×2) |
| `0x26` | `0x6FCEF5B0` | `13` | `@1 u32 itemId`, `@5 u32 bShiftMerc`, `@9 u32 unused` | Reads player `(posX, posY)`; `0x6FCECDB0`; `0x6FCEB690` | `0x6FCF8BA0` -> `0x6FCCD0F0` (resolving `pOwnerUnit = pMerc` when `bShiftMerc != 0`), `0x6FCF3950` (remove belt item + shift column) | `0x3F`, `0x9C act=0x0F`, `0x9D act=0x15` (if shifted), `0x22`, `0x7C` on failure |
| `0x27` | `0x6FCEF6B0` | `9` | `@1 u32 targetItemId`, `@5 u32 scrollItemId` | `0x6FCECE20` ×2 | `0x6FCF9FB0` -> `0x6FCCD0F0` phase 2 (`0x6FCCDAC0`), `0x6FCF3950` if belt scroll | `0x3E` / `0x9C` (identified item), `0x7C`, `0x9D act=0x05` or `0x9C act=0x0F` |
| `0x29` | `0x6FCEDB30` | `9` | `@1 u32 scrollId`, `@5 u32 bookId` | `0x6FCED6D0`, `0x6FCECF00` | `0x6FCF34B0` (insert scroll into matching tome) | `0x42`, `0x3E` (tome qty), `0x22` (skill charge), `0x9C`/`0x9D` consume scroll |
| `0x2A` | `0x6FCEF270` | `9` | `@1 u32 itemId`, `@5 u32 cubeId` | `0x6FCED6D0`, `0x6FCECF00` | `0x6FCF7CC0` -> `0x6FCF76A0` (auto-place cursor item into cube page `3`) | Deferred `0x9C act=0x04` |
| `0x60` | `0x6FCEF510` | `1` | *(opcode only)* | `pGame+0x70` (`bExpansion != 0` else ret `3`); `D2Common.#10511`; `0x6FCFFA90` alive check | `0x6FCF8EA0` (swaps bodyLoc `4/5 <-> 11/12`, toggles `pClient+0x45C`, swaps left/right hand skills, calls `0x6FCF47C0`/`0x6FCF51A0`) | `0x97` (1B SwitchWeapons), `0x23` (hand skills), deferred `0x9D act=0x17` |
| `0x63` | `0x6FCF0950` | `5` | `@1 u32 itemId` | `0x6FCECF00`; rejects cursor occupied (`0x6FCEBED0` `0x5A` type `0x0E`, ret `2`); `#10792` beltable; `page == 0` inv-only (`#10020`, ret `3`); `#10842` free belt slot | Inline in `0x6FCF0950`: removes from grid (`0x6FCAC810` `0x9D 0x05`), inserts into belt (`0x6FCADE50` `0x9C 0x0E`), `#10201(pPlayer, 1)` | Immediate `0x9D act=0x05` + `0x9C act=0x0E` |

---

## 3. Deferred Inventory Sync & End-of-Frame Cleanup Lifecycle

1. **Mutation Registration**:
   - Item mutations set command flags in `D2ItemData->dwCmdFlags (+0x14)`, append the item GUID onto `pUnit->pInventory->pFirstNode (+0x2C)`, and call `D2Common.#10201` (`0x6FD80DC0` `UNITS_SetUnitUpdateFlags(pUnit, 1)`).
   - `UNITS_SetUnitUpdateFlags(pUnit, 1)` calls `UNITROOM_RefreshUnit`, linking `pUnit` into `pRoom->pRoomUpdateList (+0x1C)`, setting `*pAct = 1`, and setting `pUnit->dwFlagsEx (+0xC8) |= 3` (players) or `|= 1` (monsters/NPCs).
2. **Per-Frame S2C Broadcast (`0x6FCBBB10` -> `0x6FCBB630`)**:
   - During client room sync, `ITEMS_BroadcastUnitInventoryCommandFlags` (`0x6FCBBB10`) walks `pUnit->pInventory->pFirstNode`, resolves each `pItem` in `pGame+0x1720` (item hash table), and invokes `ITEMS_DispatchCommandFlagPacketsToClient` (`0x6FCBB630`) to emit `0x9C`/`0x9D`/`0x7D`/`0x47`/`0x48`.
   - Authentic 1.13c quirk at `0x6FCBBBF6`: for socketed parents (`pItem->dwFlagsEx & 1`), `0x6FCBBBF6` (`mov eax, esi; mov ecx, ebp; call 0x6fcbb630`) passes `esi` (the parent `pItem`), not the child `pSubItem`, into `0x6FCBB630`.
3. **End-of-Frame Room Update Queue Sweep (`0x6FCBD850` -> `0x6FCBB3B0` -> `0x6FD00860`)**:
   - `GAME_ClearAllActRoomUpdateLists` (`0x6FCBD850`) MUST walk `pRoom->pRoomUpdateList (+0x1C)` **before** `UNITROOM_ClearUpdateQueue` clears `pRoom+0x1C`.
   - For each dirty unit, `D2GAME_INVENTORY_DestroyUnitInventoryItems` (`0x6FCBB3B0`) clears `pUnit->dwFlagsEx` bit `0`, clears item sync/command flags via `0x6FCBB340`, removes and frees items flagged with `ITEMFLAG_DELETE` (`flag 1`, via `0x6FC2E7E0` + `SUNIT_FreeUnit`), and frees all update nodes via `D2Common.#10545` (`0x6FD6DF20` `INVENTORY_FreeAllNodes`) so `pInventory->pFirstNode == 0` on the next frame.

---

## 4. Dual-Wield Off-Hand Stat Merging & Scroll/Tome Book Index

- **Dual-Wield Stat Merging (`D2Common.#10164` `0x6FD8AC90` -> `#10807` `0x6FD8A7D0`)**:
  - Inactive off-hand weapons (`bActive = 0`) set flag `0x40000000` on their item `D2StatListStrc` and suppress only `ISC_FLAG_DAMAGE_RELATED (0x04)` stats, keeping `+STR`, `+DEX`, resistances, and `+skills` active.
- **Scroll/Tome `wMagicSuffix[0]` Book Index (`D2Common:0x6FD7C0C0`, `0x6FD7A600`, `0x6FDC14D0`)**:
  - `Books.bin` (`3 × 0x20` at `0x6FDEFDA0` count / `0x6FDEFDA4` ptr, accessed by `D2Common.#11065` `0x6FDC14D0`) maps index `0` -> Town Portal (`tsc`/`tbk`, `pSpell = 2`) and index `1` -> Identify (`isc`/`ibk`, `pSpell = 1`).
  - Compact scroll bitstreams (`0x6FD7C0C0`) automatically assign `D2ItemData.wMagicSuffix[0] (+0x3E) = 0` for `'tsc '` and `1` for `'isc '`. Extended bitstreams (`0x6FD7A600`) read the 5-bit `tomeData` field directly into `wMagicSuffix[0]`.
