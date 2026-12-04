# D2Game v1.13c NPC Trade, Repair (`0x6FCDDE60`), Deckard Cain Identify (`0x6FCDDB10`), & Vendor Sessions (`C2S 0x13, 0x2F–0x35, 0x38`)

> **Ground Truth**: `D2Game.dll` v1.13c (`ImageBase = 0x6FC20000`), `D2Common.dll` v1.13c (`ImageBase = 0x6FD50000`).
> **Cross-References**:
> - `kb/items/d2game-vendor-gamble-113c.md` (vendor/gamble generation & store refresh lifecycle)
> - `kb/npc/npc-interact-0x13-0x28-0x2f-handshake-113c.md` (`0x13`/`0x2F` handshake)
> - `kb/world/d2common-vendor-pricing-113c.md` (`D2Common.#10107` `ITEMS_GetTransactionCost`)

---

## 1. C2S NPC Interaction, Trade, Repair, & Cain Handler Table

| C2S Op | Wire Len | Handler VA (`0x6FD1A078`) | Core Impl VA(s) | Wire Layout (LE) & Verified Semantics |
|---|---|---|---|---|
| `0x13` | `9` | `0x6FCF0910` | `0x6FCF01D0` -> `0x6FCF03D0` -> `0x6FC687A0` (NPC), `0x6FC8A720` -> `0x6FC8A330` (Object) | `[0x13, u32 unitType @1, u32 unitGuid @5]`. For NPCs (`type=1`), sets `pPlayer->bInteract (+0x6C) = 1`, `dwInteractType (+0x68) = 1`, `dwInteractId (+0x64) = npcGuid`, reads quest NPC speech tables in `.data 0x6FD1FBE8..0x6FD27237` (Acts 2–4) and `.data 0x6FD27E50..0x6FD2DBEF` (Acts 1 & 5), and emits `S2C 0x27`, `0x29`, `0x28`. For Objects (`type=2`), dispatches `gObjOperateTable[ObjectsTxt.bOperateFn (+0x1B3)]` at `0x6FD27BB8..0x6FD27D4B`. |
| `0x2F` | `9` | `0x6FCEE440` | `0x6FCECCF0` -> `0x6FC68B60` -> `0x6FCDD810` -> `0x6FCDD490` | `[0x2F, u32 unitType @1, u32 npcGuid @5]`. All 6 town healers (`148 (0x94) Akara`, `176 (0xB0) Atma`, `178 (0xB2) Fara`, `255 (0xFF) Ormus`, `405 (0x195) Jamella`, `513 (0x201) Malah`) restore HP/Mana/Stamina and cure curses/poison, emitting `S2C 0x1E`. |
| `0x30` | `9` | `0x6FCED480` | `0x6FC685C0` | `[0x30, u32 unitType @1, u32 npcGuid @5]`. Terminates NPC interaction, clears `bInteract (+0x6C) = 0`, and frees the player's gamble inventory node via `0x6FCAF620`. |
| `0x31` | `9` | `0x6FCEC9D0` | `0x6FC55C90` | `[0x31, u32 npcGuid @1, u16 msgId @5, u16 pad @7]`. Quest speech/scroll acknowledgement callback (`QUESTS_TriggerCallback0B_6FC55C90`). |
| `0x32` | `17` | `0x6FCEF220` | `0x6FCDF200` -> `0x6FCDE640` | `[0x32, u32 npcGuid @1, u32 itemGuid @5, u32 dwBufferType @9, u32 cost @13]`. Verified at `0x6FCEF242..0x6FCEF25F` & `0x6FCDF277..0x6FCDF289`: `bFillStack = (dwBufferType & 0x80000000) != 0` (shift-buy); **`wBuyMode = dwBufferType & 0xFFFF`** (`0` = regular shop in `pNpc->pInventory`, **`2` = gamble** in `SUNITPROXY_GetPlayerNodeItemInNpcSlot` `0x6FCAFAA0`, NOT `0x00020000`). Computes cost via `D2Common.#10107` (`0x6FD79D60`, requiring `Npc.bin` at `0x6FDF0880`/`0x6FDF0884`), deducts inventory gold (`stat 14`) then stash gold (`stat 15`) via `0x6FCDCC60`, and emits `S2C 0x2A` (`0x6FCAAC90`). |
| `0x33` | `17` | `0x6FCEF570` | `0x6FCDF990` | `[0x33, u32 npcGuid @1, u32 itemGuid @5, u16 animMode @9, u16 pad @11, u32 cost @13]`. Verifies `pItem->dwAnimMode == u16 @9` (`0x6FCDFAAC`) and sellability (`D2Common.#10705`), computes sale gold via `D2Common.#10107 (txType=1)` enforcing Normal Act caps (`5k/10k/15k/20k/25k`) and NM/Hell cap (`35k`), discards non-resellable items (low-quality, broken `0x100`, Unique `q==7`, quest, socketed, ethereal `0x400000`), and emits `S2C 0x2A (type=3, res=1)` + `0x9D (act=6)`. |
| `0x34` | `5` | `0x6FCEF070` | **`0x6FCDDB10`** | `[0x34, u32 npcGuid @1]`. Deckard Cain identify-all (details in §2). |
| `0x35` | `17` | `0x6FCEF0A0` | **`0x6FCDDE60`** + `0x6FCDD9B0` | `[0x35, u32 npcGuid @1, u32 itemGuid @5, u32 tab @9 (ignored), u32 flags @13]`. Single repair, repair-all, and partial durability repair (details in §3). |
| `0x38` | `13` | `0x6FCEFB30` | `0x6FCE00C0` -> `0x6FCDF810` -> `0x6FCDF730` | `[0x38, u32 menuOpt @1, u32 npcGuid @5, u32 itemGuid @9]`. `menuOpt=1`: Trade; `menuOpt=2`: Gamble; `menuOpt=3`: Hireling list (`0x6FCDD330`) (details in §4). |

### S2C `0x2A` (`NPCTransaction`, 15 Bytes, `0x6FCAAC90`)

```text
@0  u8  opcode        = 0x2A
@1  u8  txType        = 0 (fail / Cain ok), 1 (repair ok), 3 (sell ok), 4 (buy ok)
@2  u8  result        = 0 (buy ok), 1 (sell ok), 2 (repair ok), 3 (Cain ok),
                        7 (invalid item / cursor busy), 9 (not interacting / nothing to do),
                        0x0C (insufficient gold)
@3  u32 reserved      = 0
@7  u32 itemGuid
@11 u32 playerInvGold (current stat 14 value)
```

---

## 2. Deckard Cain Identify-All (`0x6FCDDB10`)

Calling convention: `eax = dwNpcGuid`, `ecx = pPlayer`, `[esp+4] = pGame` (`ret 4`).

1. **Interaction & ClassId Gate (`0x6FCDDB17..0x6FCDDBCD`)**:
   - Requires `pPlayer->bInteract (+0x6C) != 0` and resolved `pInteract == pNpc` (looked up in `pGame+0x1320` monster hash).
   - Allowed Cain `classId`s (`0x6FCDDBA0..0x6FCDDBCD`):
     - `0xF4` (`244`, Act 2 town)
     - `0xF5` (`245`, Act 3 town)
     - `0xF6` (`246`, Act 4 town)
     - `0x109` (`265`, Act 1 town)
     - `0x208` (`520`, Act 5 town)
   - **Important**: `146` (`0x92`, Tristram caged Cain) is **explicitly rejected with silent return** (`0x6FCDDBB0 -> 0x6FCDDD6E`: no `S2C 0x2A`, items remain unidentified, 0 gold deducted); `pInteract != pNpc` or `count == 0` emits `S2C 0x2A (type=0, res=9)`.
2. **Item Counting & Quest 4 Free Check**:
   - Counts unidentified items on inventory page `0`, cube page `3`, or equipped (`nodePos == 3`) via `D2Common.#10640` (`0x6FD73E30`). If `count == 0`, emits `S2C 0x2A (type=0, res=9)`.
   - Checks Quest `4` (`A1Q3`, Search for Cain) bit `0` on the player's quest record OR bit `1` on the game quest record via `D2Common.#10174`:
     - If either bit is set -> **free** (`0` gold).
     - Otherwise charges `count * 100` (`imul ebx, ebx, 0x64`) via `0x6FCDCC60` (short gold -> `S2C 0x2A (type=0, res=0x0C)`).
3. **Identification & Feedback**:
   - Marks each eligible item identified via `0x6FCF6BC0` (sets `ITEMFLAG_IDENTIFIED 0x10` and queues `0x9C` update), emits `S2C 0x2A (type=0, res=3)`, and triggers sound `0x2C`.

---

## 3. Blacksmith Repair (`0x6FCDDE60` + `0x6FCDD9B0`)

Calling convention: `eax = dwNpcGuid`, `ecx = pPlayer`, `edx = pGame`, `[esp+4] = dwItemGuid`, `[esp+8] = dwFlags` (`ret 8`).

1. **Interaction & Blacksmith ClassId Gate (`0x6FCDDE8F..0x6FCDDF09`)**:
   - Validates `bInteract != 0` and `pInteract == pNpc`.
   - Allowed repair `classId`s: **`0x9A` (154 Charsi), `0xB2` (178 Fara), `0xFD` (253 Hratli), `0x101` (257 Halbu), `0x1FF` (511 Larzuk)**; all other NPCs emit `S2C 0x2A (type=0, res=9)`.
2. **Branch A — Repair All (`(dwFlags | 0) < 0`, i.e., `dwFlags & 0x80000000`)**:
   - Sums total repair cost across equipped body slots (`0..12`, Grid0 `0x6FDED378`) via `D2Common.#10071` (`0x6FD7A210`, `pfnCallback = 0`).
   - If `cost == 0`, emits `S2C 0x2A (type=1, res=2)` immediately.
   - Deducts `cost` via `0x6FCDCC60` (short gold -> `S2C 0x2A (type=0, res=0x0C)`).
   - Executes `D2Common.#10071` with callback `0x6FCDDE50` -> `0x6FCDD9B0` (restores stack `stat 70` via `#10463`, skill charges via `0x6FCF2380`, clears broken flag `0x100` via `0x6FCF5690`, restores `stat 72` durability to `#11116` max durability, and sends `S2C 0x3E` via `0x6FCAB010`), then emits `S2C 0x2A (type=1, res=2)`.
3. **Branch B — Single-Item Repair (`(dwFlags | 0) >= 0`)**:
   - Resolves `dwItemGuid` in `pGame+0x1720`, verifies player ownership (`0x6FC2E150`), checks repairability (`D2Common.#10087`), and verifies repair need (`curQty < maxQty`, depleted charges via `#10607`, or `curDur < maxDur`).
   - Computes full repair cost via `D2Common.#10107 (txType = 3)`.
   - If `0x6FCDCC60(fullCost)` succeeds -> runs `0x6FCDD9B0` and emits `S2C 0x2A (type=1, res=2)`.
4. **Partial Durability Repair Fallback (`0x6FCDE104..0x6FCDE1BA`)**:
   - If `0x6FCDCC60(fullCost)` fails, `invGold > 0`, `curDur < maxDur`, and item is **not broken** (`!(dwFlags & 0x100)`):
     - `costPerDur = trunc((fullCost << 10) / (maxDur - curDur))`
     - `gainDur = trunc((invGold << 10) / costPerDur)`
     - If `gainDur > 0` and `0x6FCDCC60(invGold)` succeeds: updates `stat 72 = min(maxDur, curDur + gainDur)`, sends `S2C 0x3E` + `S2C 0x2A (type=1, res=2)`.
     - Otherwise emits `S2C 0x2A (type=0, res=0x0C)`.

---

## 4. `NPCS_OpenNpcShopOrGambleSession` (`0x6FCDF810`) & `0x6FCDCD90` Ownership

Verified directly from `D2Game.dll:0x6FCDF810..0x6FCDF8E8`:

- At `0x6FCDF812`, `ebx = eax = pNpc` (NOT `pPlayer`).
- At `0x6FCDF8BB` (`bGamble == 0`, Trade): calls `0x6FCDCD90(pNpc->pInventory, pNpc)`.
- At `0x6FCDF8DB` (`bGamble != 0`, Gamble): calls `0x6FCDCD90(pGambleInv, pNpc)`.
- `0x6FCDCD90` (`NPC_TransferInventoryItemsToOwner`) reads `[ebx + 0x60]` (`pNpc->pInventory`) and appends every shop/gamble item GUID onto `pNpc->pInventory->pFirstNode` while marking `pNpc` dirty via `UNITS_SetUnitUpdateFlags(pNpc, 1)`.
- At end-of-frame, `D2GAME_MONSTER_SyncMonsterUnitToClient` (`0x6FD13A40`) calls `ITEMS_BroadcastUnitInventoryCommandFlags` (`0x6FCBBB10(0, pGame, pNpc, pClient)`), flushing all shop/gamble `S2C 0x9C (act=11)` packets cleanly to the client.
- Gamble item generation (`0x6FCDE2A0`) reads `DifficultyLevels.bin` (`0x6FDF0B54`/`0x6FDF0B58`, stride `0x58`) via `D2Common.#10237` (`0x6FDB03C0`), `Gamble` via `D2Common.#10041`, and cached `'rin '` / `'amu '` class IDs at `.bss 0x6FD31F80`/`0x6FD31F7C`.
