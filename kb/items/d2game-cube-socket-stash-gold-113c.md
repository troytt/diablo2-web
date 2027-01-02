# D2Game v1.13c Horadric Cube (`0x6FC92FC0`), Socketing & Runewords (`0x6FCF4A70`), Stash (`0x6FC917E0`), & Drop Gold (`0x6FC57F80`)

> **Ground Truth**: `D2Game.dll` v1.13c (`ImageBase = 0x6FC20000`), `D2Common.dll` v1.13c (`ImageBase = 0x6FD50000`), `CubeMain.bin` (`151 × 0x148`), `Runes.bin` (`169 × 0x120`), `Objects.bin` (`573 × 0x1C0`).
> **Cross-References**:
> - `kb/network/d2gs-c2s-dispatch-and-sizes-113c.md` (`0x6FD1A078` dispatch table)
> - `kb/progression/d2game-levelup-vitals-gold-113c.md` (inventory and stash gold caps)
> - `kb/ui/d2client-useitem-imbue-socket-orifice-113c.md` (client UI state flow)

---

## 1. C2S Handler Summary (`0x28`, `0x4F`, `0x50`)

| C2S Op | Wire Len | Handler VA (`0x6FD1A078`) | Core Impl VA(s) | Wire Layout (LE) |
|---|---|---|---|---|
| `0x28` | `9` | `0x6FCEEBD0` | `0x6FCF4A70`, `D2Common.#10918` (`0x6FD76BA0`), `D2Common.#10260` (`0x6FD96770`) | `[0x28, u32 fillerGuid @1, u32 targetGuid @5]` |
| `0x4F` | `7` | `0x6FCF1470` | `0x6FC94200` -> `0x6FC917E0` (Stash) / `0x6FC934E0` -> `0x6FC92FC0` (Cube) | `[0x4F, u16 button @1, u16 hi16 @3, u16 lo16 @5]` (`amount = (hi16 << 16) \| lo16`) |
| `0x50` | `9` | `0x6FCEEF40` | `0x6FC57F80` | `[0x50, u32 playerGuid @1, u32 amount @5]` |

---

## 2. Socketing & Runeword Formation (`C2S 0x28` -> `0x6FCF4A70`)

1. **Validation & Insertion (`0x6FCF4A70..0x6FCF4CF0`)**:
   - Resolves `fillerGuid` in `pGame+0x1720` (`UNIT_ITEM`, must be on cursor `dwAnimMode == 4`).
   - Validates target item is identified (`ITEMFLAG_IDENTIFIED 0x10`), socketed (`ITEMFLAG_SOCKETED 0x800`), and `usedSockets < maxSockets`.
   - Inserts `pFiller` into target's socket inventory via `D2Common.#10405` (`INVENTORY_PlaceItemInSocket`), merges gem/rune/jewel modifiers via `0x6FCF47C0` / `D2Common.#10381`, and emits `S2C 0x9D (act=0x13, loc=6)`.
2. **Runeword Matching & Ladder Gate (`D2Common.#10918` `0x6FD76BA0`)**:
   - When the final socket fills and target is Normal/Low/Superior quality (`quality <= 3`), scans `Runes.bin` (`169 × 0x120` at `0x6FDEFBD4` count / `0x6FDEFBD8` ptr).
   - Enforces the Ladder gate: if `pRunes->bServer (+0x81) != 0` (e.g., `Spirit`), requires `pGame->bLadder (+0x74) != 0`.
   - Checks item type (`itype[0..5]`), excluded types (`etype[0..2]`), exact rune count, and exact ordered rune codes (`rune[0..5]`).
3. **Runeword Application (`D2Common.#10260` `0x6FD96770`) & Bitstream ID (`0x6FD77A67`)**:
   - Sets `ITEMFLAG_RUNEWORD (0x04000000)` on `pTarget` and applies up to 7 runeword properties from `pRunes+0xB0`.
   - **Exact Bitstream Runeword Word (`D2Common:0x6FD77A67`)**: `ITEMS_WriteItemBitstream` writes the 16-bit `*(uint16_t*)(pRunes + 0x82)` directly (`12-bit runewordId | (4-bit param << 12)`), e.g.:
     - `Stealth` (`Tal + Eth` in 2os armor): `0x509E`
     - `Delirium` (`Lem + Ist + Io` in 3os helm): `0x2A9E` (note high nibble `0x2`, NOT `0x5`)
     - `Spirit` (`Tal + Thul + Ort + Amn` in 4os sword/shield, Ladder-only): verified from `Runes.bin+0x82`.

---

## 3. Horadric Cube Open (`C2S 0x20`) & Transmute (`C2S 0x4F`, `button 0x17/0x18`)

1. **Opening the Cube (`C2S 0x20` on `'box '`)**:
   - `ITEMS_UseSpell` (`0x6FCCD0F0`) dispatches `gItemSpellTable[7]` (`0x6FCCD9C0`), closing an open Stash (`0x10B`) with `S2C 0x77 (0x11)` if open, calling `0x6FCFFAE0(pPlayer, 4, dwCubeGuid)` (`pPlayer->bInteract (+0x6C) = 1`, `dwInteractType (+0x68) = 4`), and emitting `S2C 0x77 (0x15)` (Open Cube UI).
2. **Closing the Cube (`C2S 0x4F`, `button = 0x17`)**:
   - Requires `bInteract != 0 && dwInteractType == 4`; clears `bInteract = 0` via `0x6FCF4570`.
3. **Transmuting (`C2S 0x4F`, `button = 0x18` -> `0x6FC934E0` -> `0x6FC92FC0`)**:
   - Reads `CubeMain.bin` (`0x6FDF1464` ptr, `0x6FDF1468` count = `151`, stride `0x148`) via `D2Common.#10675` (count) and `D2Common.#10783(i)` (record).
   - Counts items on inventory page `3` (Cube) via `0x6FC90190`.
   - For each recipe `0..150`:
     - Checks `enabled != 0 || *(uint32_t*)0x6FD31C14 != 0` (`bAllowDisabledCubeRecipes`).
     - Checks `bExpansion` (`pGame+0x70`), `bLadder` (`pGame+0x74`), `minDiff` (`pGame+0x6D`), player class (`pPlayer+0x04`), and `numInputs`.
     - Evaluates the 14-case recipe `op` jump table at `0x6FC934A4`: native `D2Game.dll:0x6FC92FF9` calls `kernel32!GetLocalTime(&sysTime)` (`ds:0x6FD18D0C`) onto stack local `[esp+0x18]` (while `.bss 0x6FD31C00` `wDayOfWeek` / `0x6FD31C02` `wDayOfMonth` is strictly the TypeScript kernel port's virtual clock shadow in `src/d2kern-113c/game/k2-w14b1-113c.ts`).
     - Matches up to 7 inputs (`0x6FC90CF0` -> `0x6FC90240`).
   - Executes the first matching recipe via `0x6FC92220`, using the 4-entry quest/special output validator table at `.rdata 0x6FD1A5E8 = [0, 0x6FC92210, 0x6FC90180, 0x6FC90170]`, destroying consumed inputs (`0x9D act=5`), spawning output(s) on page `3` (`0x9C`), and playing the transmute sound (`0x2C`).

---

## 4. Stash Interaction (`C2S 0x13 #267` + `C2S 0x4F`, `button 0x12–0x14`)

1. **Opening the Stash (`C2S 0x13`, `unitType = 2`, `classId = 267` `'bank'`)**:
   - Requires `pObjData->pObjectTxt (+0x00)` pointing to authentic `Objects.bin[267]` (`bOperateFn (+0x1B3) == 32`).
   - Dispatches `gObjOperateTable[32]` (`0x6FD27BB8 + 32*4` -> `0x6FC91290`), setting `pPlayer->bInteract = 1`, `dwInteractType = 2`, `dwInteractId = stashGuid`, and emitting `S2C 0x77 (0x10)` (Open Stash UI).
2. **Stash Buttons (`0x6FC94200` -> `0x6FC917E0`)**:
   - Validates `bInteract != 0`, `dwInteractType == 2`, `pObject->dwClassId == 0x10B` (`267`), and both player and stash are in town (`D2Common.#10057`).
   - Note wire packing at `0x6FCF1485..0x6FCF149C`: `amount = (u16 @3 << 16) | u16 @5` (high word first!).
   - **`button 0x12` (Close)**: clears `bInteract = 0` via `0x6FCF4570`.
   - **`button 0x13` (Withdraw `stash -> inv`)**: transfers `amount` from `stat 15` (`STAT_GOLDBANK`) to `stat 14` (`STAT_GOLD`), capped by `D2Common.#10049` (`level * 10000`); overflow plays sound `0x13`; emits `S2C 0x1E (stat=15)` immediately.
   - **`button 0x14` (Deposit `inv -> stash`)**: transfers `amount` from `stat 14` to `stat 15`, clamped to `D2Common.#11060` (`2,500,000` in Expansion); emits `S2C 0x1E (stat=15)`.
   - Player `stat 14` (inventory gold) delta syncs via `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20` -> `S2C 0x19` / `0x1D..0x1F`).
   - *(Note: `button 0x02..0x08` handles P2P Trade when `dwInteractType == 0` via jump table `0x6FC94850`; if `bInteract == 0`, `0x6FC94200` emits `S2C 0x77 (0x0C)`.)*

---

## 5. Drop Gold (`C2S 0x50` -> `0x6FCEEF40` -> `0x6FC57F80`)

1. **Packet Gate (`0x6FCEEF40`)**:
   - Wire payload: `[0x50, u32 playerGuid @1, u32 amount @5]` (9 bytes).
   - Rejects (`rc = 3`) if `nPacketLen != 9` or if player is currently in a P2P trade (`bInteract != 0 && dwInteractType == 0`).
2. **Execution (`0x6FC57F80`, `eax = pGame`, `ecx = playerGuid`, `[esp+4] = pPlayer`, `[esp+8] = amount`, `ret 8`)**:
   - Resolves `playerGuid` in `pGame+0x1120` (player hash) and requires exact match `resolved == pPlayer`.
   - Validates `0 < amount <= STAT_GOLD (stat 14)` and `amount <= D2Common.#10049 (level * 10000)`, clamping against `0x77359400` (`2,000,000,000`).
   - Spawns ground `'gld '` item via `0x6FC31CA0`, writes gold quantity via `0x6FC21040`, assigns owner GUID via `D2Common.#10210`, deducts `amount` from player `stat 14` via `0x6FC21040`, and broadcasts `S2C 0x9C (act=0, loc=3)`.
