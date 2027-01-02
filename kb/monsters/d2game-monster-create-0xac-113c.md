# `D2Game.dll` / `D2Common.dll` / `Fog.dll` v1.13c — `MONSTER_Create`, `SUNIT_AllocUnitData`, S2C `0xAC` Assign & `Fog` Items Linker (`0x6FDEFF6C`)

Image bases: `D2Game.dll = 0x6FC20000`, `D2Common.dll = 0x6FD50000`, `Fog.dll = 0x6FF50000`.
Reverse-engineered directly from official Diablo II: Lord of Destruction v1.13c binaries (`samples/d2/{D2Game,D2Common,Fog}.dll`) and compiled `.bin` tables (`Patch_D2.mpq`).

Companion spec: [`d2game-monster-initstats-seeds-113c.md`](./d2game-monster-initstats-seeds-113c.md) (`GAME_InitSeed`, Act outfit palette, `MONSTER_InitStats` HP/EXP rolls).

---

## 1. Monster Creation & Stat Initialization Chain

### 1.1 `MONSTER_Create` (`D2Game.dll` `0x6FD0EF10`, 1,323 bytes)

- **Calling convention**: `pUnit* __fastcall MONSTER_Create(D2MonsterSpawnParamsStrc* pSpawnArgs)` (argument in `ecx`).
- **Input struct `D2MonsterSpawnParamsStrc` (`0x26` bytes)**:
  | Offset | Type | Field | Semantics |
  |---|---|---|---|
  | `+0x00` | `u32` | `pGame` | Active `D2GameStrc*` |
  | `+0x04` | `u32` | `pRoom` | Target `D2ActiveRoomStrc*` |
  | `+0x08` | `u32` | `pCoordNode` | Optional `D2CoordStrc*` (`0` = room bounding box via `DUNGEON_GetRoomCoordinates`) |
  | `+0x0C` | `i32` | `nClassId` | `MonStats.txt` `hcIdx` (`0..733`) |
  | `+0x10` | `i32` | `nMode` | Initial `dwAnimMode` (e.g., `1 = MONMODE_NEUTRAL`) |
  | `+0x14` | `u32` | `dwData` | Explicit `dwUnitId` when `wFlags & 0x20` is set; otherwise `0` (auto-allocate via `SUNIT_GetNewUnitId` `0x6FCFF9C0`) |
  | `+0x18` | `i32` | `nPosX` | Requested subtile X |
  | `+0x1C` | `i32` | `nPosY` | Requested subtile Y |
  | `+0x20` | `i32` | `nMaxRadius` | **`< 0` (e.g., `-1`)** forces `rStart = 0, rMax = 0` (`0x6FD0F052..0x6FD0F05E`) — single-step placement at exact `(nPosX, nPosY)`. `>= 0` searches concentric rings `r = 3, 6, ..., 3 * nMaxRadius` seeded by `pRoom->tSeed (+0x6C)`. |
  | `+0x24` | `u16` | `wFlags` | Bitmask (see below) |
- **`wFlags` bits**:
  - `0x01`: probe-only (returns `1` if tile is free without allocating a unit).
  - `0x02`: skip `MONSTER_InitSpecialClassEvents` (`0x6FD0E260`).
  - `0x08`: `bSkipCount = 1` — sets `pMonData+0x5C |= 2` instead of calling `MONREG_IncrementSpawnCount` (`pMonReg+0x2CC`).
  - `0x20`: sets `allocFlags = 3` (`0x6FD0F352`) passed to `SUNIT_AllocUnitData` so `dwData (+0x14)` is assigned directly as `pUnit->dwUnitId`.
  - `0x40`: skip `MONSTER_SpawnPartyMinions` (`0x6FD0E480`).
  - `0x80`: bypass tile collision mask check (`COLLISION_CheckMaskWithPattern1`, `0x6FD0F2DB: test cl, cl; js 0x6FD0F2F2`). Room AABB `[minX, maxX) x [minY, maxY)` and `MONSTER_CheckSpawnTileFree` (`0x6FD13D20`) still apply.
- **Return behavior**: Returns `pUnit` (or `1` for probe `wFlags & 1`), or `0` on invalid `nClassId`, missing `MonStats`/`MonStats2`, null `pRoom`, out-of-bounds/blocked tile, or `SUNIT_AllocUnitData` failure.
- **Alignment (`0x6FD0F3C7..0x6FD0F3F7`)**: When `MonStats.bAlign (+0x4C) == 1` (town NPCs, critters), sets alignment state `2` (friendly) and `pUnit->dwFlags (+0xC4) |= 0x20000` (`UNITFLAG_ISALLY`).
- **TS implementation**: `MONSTER_Create113c` in `src/d2kern-113c/game/regpop-spawn-113c.ts`.

### 1.2 `SUNIT_AllocUnitData` (`D2Game.dll` `0x6FD01D90`, 754 bytes)

- **Monster `enabled` guard (`0x6FD01DAB..0x6FD01DE5`)**:
  - For `nUnitType == 1` (`UNIT_MONSTER`), validates `0 <= nClassId < sgptDataTables->nMonStatsTxtRecordCount (+0xA80)` and resolves `pMonStats = pMonStatsTxt + nClassId * 0x1A8`.
  - Reads `cl = *(u8*)(pMonStats + 0x0F)` (`0x6FD01DD0`), loads `edx = *ds:[0x6FD18BE0]` (`gdwBitMasks`), and tests `*(u8*)(edx + 0x04) & cl` (`gdwBitMasks[1] = 0x02`, i.e. `MonStats.txt` `enabled` flag at `+0x0F` bit 1).
  - If bit 1 is `0`, returns `0` immediately (`0x6FD01DDE..0x6FD01DE5`).
- Allocates `D2UnitStrc` (`0xF4` B), allocates `D2MonsterDataStrc` (`0x60` B at `+0x14`), assigns `dwUnitId` (`dwData` if `wFlags & 2`, else `SUNIT_GetNewUnitId`), initializes `pUnit->tSeed (+0x20)` from `pGame->tSeed (+0xD0)` via `SUNIT_InitUnitSeed` (`0x6FD00110`), binds `nAct`/`pAct`, calls `MONSTER_InitMonsterUnit` (`0x6FCD0320`), and links into room & game unit hash via `SUNIT_PlaceServerUnitInRoom` (`0x6FD00F40`).
- **TS implementation**: `SUNIT_AllocUnitData113c` in `src/d2kern-113c/game/regpop-spawn-113c.ts`.

### 1.3 `MONSTER_InitMonsterUnit` (`D2Game.dll` `0x6FCD0320`, 484 bytes)

- Allocates `pAiGeneral` (`0x40` B at `pMonData+0x28`, initializing `+0x0C = -1, +0x10 = 1, +0x2C = -1, +0x30 = 1`), `pAiControl` (`0x24` B at `+0x2C`), and `pMonInteract` (`4` B at `+0x30`).
- Stores `pMonData+0x00 = pMonStats`, sets `pUnit->dwAnimMode (+0x10) = nMode`, looks up/creates the Act outfit entry via `MONREG_GetOrCreateActOutfit` (`0x6FCEA5F0`, using `pGame->pMonReg[nAct]` at `pGame + 0xF0 + nAct*4`, `0x2DC` B per area), calls `MONSTER_InitStats` (`0x6FCCFDB0`), initializes AI think function (`AI_InitMonsterAiThinkFn`), records spawn level at `pMonData+0x58`, refreshes passive aura skills, and initializes anim data.
- **Town NPCs (`MonStats+0x0D` `interact | npc`, `bAlign = 1`)**: `MonStats` stores `wLevel = [0,0,0]`, `wMinHP = 0`, `wMaxHP = 0`, `wAC = 0`, `wExp = 0`. `MONSTER_InitStats` naturally produces `STAT_MAXHP = 0`, `STAT_HITPOINTS = 0`, `STAT_ARMORCLASS = 0`, `STAT_EXPERIENCE = 0`. When `npc == 1 && inventory == 1` (`+0x0D` bit 1 & `+0x0F` bit 0, `0x6FCD014C..0x6FCD017E`), attaches vendor inventory via `pGame->pNpcControl (+0x1D24)` if non-null.
- **TS implementation**: `MONSTER_InitMonsterUnit113c` in `src/d2kern-113c/game/regpop-spawn-113c.ts`.

### 1.4 `MONSTER_GetDifficultyAndPlayerBonus` (`D2Game.dll` `0x6FCCF840`) & `D2Common.#10237` (`0x6FDB03C0`)

- `MONSTER_GetDifficultyAndPlayerBonus` (`0x6FCCF840..0x6FCCF8CC`):
  - Zeroes the 20-byte output struct `[nHpBonus, nExpBonus, nSkillBonus, nDifficulty, nPlayers]`.
  - If `MonStats.bAlign (+0x4C) != 0`: forces `nPlayers = 1` (`0x6FCCF8A4`) and leaves `nHpBonus = 0, nExpBonus = 0`.
  - Else queries effective player count (`0x6FC579A0`, clamping `>= 1`), computes `nHpBonus` (`0x6FCCF5F0`, `0x6FD1B5F0`: `[0, 0, 50, 100, 150, 200, 250, 300, 350]` or `(nPlayers - 2) * 50`) and `nExpBonus` (`0x6FCCF5D0`, `0x6FD1B614`).
  - Calls `D2Common.#10237` (`0x6FDB03C0`, `DATATBLS_GetDifficultyLevelsTxtRecord`) with `nDiff = *(u8*)(pGame + 0x6D)` (`0x6FCCF8AB..0x6FCCF8B0`), clamps `pGame+0x6D >= 3` to `2` (`0x6FCCF8B5..0x6FCCF8BD`), and stores `nSkillBonus = *(u32*)(pDiffTxt + 0x10)` (`0x6FCCF8BF..0x6FCCF8C2`).
- **`D2Common.#10237` (`0x6FDB03C0..0x6FDB03E5`)**:
  - Reads `nCount = *ds:[0x6FDF0B58]` (`sgptDataTables + 0xC80`, value `3`) and `pTable = *ds:[0x6FDF0B54]` (`sgptDataTables + 0xC7C`).
  - Clamps `nDifficulty` to `[0, nCount - 1]` and returns `pTable + nDifficulty * 0x58`.
  - Authentic `DifficultyLevels.txt` `+0x10 dwMonsterSkillBonus`: **Normal = `0`, Nightmare = `3`, Hell = `7`**.
- **TS implementation**: `MONSTER_GetDifficultyAndPlayerBonus113c` in `src/d2kern-113c/game/regpop-spawn-113c.ts`, `DATATBLS_GetMonLvlTxtRecord113c` (`0x6FDB03C0`) in `src/d2kern-113c/common/datatbls-113c.ts`.

---

## 2. S2C `0xAC` Monster Assign Packet (`D2Game.dll` `0x6FCACA20..0x6FCACF73`, 1,364 bytes)

`D2GAME_PACKET_SendMonsterAssign` serializes a monster unit into a variable-length S2C `0xAC` packet and enqueues it via `0x6FCAA3E0`.

### 2.1 Fixed 13-Byte Header (`pkt[0..12]`)

| Byte Offset | Type | Field | Source (`0x6FCACA20`) |
|---|---|---|---|
| `0` | `u8` | `opcode` | `0xAC` |
| `1..4` | `u32 LE` | `dwUnitId` | `pUnit->dwUnitId (+0x0C)` |
| `5..6` | `u16 LE` | `wClassId` | `pUnit->dwClassId (+0x04) & 0xFFFF` |
| `7..8` | `u16 LE` | `wPosX` | `UNITS_GetX(pUnit)` |
| `9..10` | `u16 LE` | `wPosY` | `UNITS_GetY(pUnit)` |
| `11` | `u8` | `bLifeByte` | `MONSTER_GetLifeByte` (`0x6FC97060`): `0x80` (`128`) if `pUnit == 0`, `maxHp <= 0`, or `curHp >= maxHp`; else `trunc((curHp << 7) / maxHp) & 0xFF`. Town NPCs (`maxHp == 0`) always emit `128` (`0x80`). |
| `12` | `u8` | `bPacketLen` | `(13 + ((bitPos + 7) >> 3)) & 0xFF` (`0x6FCACF49..0x6FCACF52`) |

### 2.2 LSB-First Bitstream (`pkt[13..]`, `Fog.#10128` `BITMANIP_Write`)

1. **`nAnimMode` (`4` bits, `0x6FCACAE5..0x6FCACB01`)**: If `pUnit->dwAnimMode (+0x10)` is `0 (DT)`, `8 (S1)`, `9 (S2)`, or `12 (DD)`, writes `dwAnimMode`; otherwise writes `1 (NU)`.
2. **`hasAnimComp` (`1` bit, `0x6FCACB09..0x6FCACB85`)**: `1` iff `D2GAME_MONSTER_HasComponentChoices` (`0x6FCCF610`, true when `MonStats2.nTotalPieces (+0xEC) > 2` or any component has `> 1` choice).
   - If `1`: for `comp = 0..15`, reads `val = *(u8*)(pMonData + 0x04 + comp)` and `choiceCount = UNITS_GetMonStats2ComponentChoice(pUnit, comp)` (`D2Common.#10627`). Bit width = `choiceCount < 3 ? 1 : (32 - clz32(choiceCount - 1))`. Writes `(val, bitWidth)`.
3. **`hasExtraInfo` (`1` bit, `0x6FCACB85..0x6FCACBC9`)**: `1` iff `(pMonData != 0 && *(u8*)(pMonData + 0x1C) != 0) || ((pUnit->dwFlags (+0xC4) >>> 9) & 1) != 0`.
   - If `1`:
     - `5` bits from `pMonData->bTypeFlags (+0x16)` in exact bit order: bit 2 (`Champion 0x04`), bit 3 (`Unique 0x08`), bit 1 (`SuperUnique 0x02`), bit 4 (`Minion 0x10`), bit 6 (`Ghostly 0x40`).
     - If `SuperUnique (0x02)`: `16` bits `*(i16*)(pMonData + 0x26) & 0xFFFF` (`wBossId`).
     - `anMonUMod[0..8]` (`pMonData + 0x1C..+0x24`): writes `8` bits per non-zero mod until first `0` or index `9`, then **unconditionally writes `8` bits of `0`** (`0x6FCACD1D..0x6FCACD26`).
     - `16` bits `wNameSeed`: `pMonData ? *(u16*)(pMonData + 0x14) : 0x1506`.
     - `1` bit `hasMercOwner` (`0x6FCACD52..0x6FCACDB8`): resolves owner via `pAiGeneral` (`+0x28 pGame`, `+0x30 ownerType`, `+0x2C ownerId`); if `ownerType == 0` (player) and `PETS_FindPetTypeByGuid` (`0x6FCB6600`) `== 7`, writes `1` + `32` bits `pOwner->dwUnitId (+0x0C)`, else `0`.
4. **`hasPlayerOwner` (`1` bit, `0x6FCACDBD..0x6FCACE05`)**: If `((pUnit->dwFlags2 (+0xC8) >>> 10) & 1) != 0 && pUnit->dwOwnerType (+0x94) == 0`, writes `1` + `31` bits `(pUnit->dwOwnerId (+0x98) & 0x8FFFFFFF)`, else `0`.
5. **`SendOther` statlist (`0x6FCACE0A..0x6FCACF43`)**:
   - Calls `pStatList = STATLIST_GetStatListFromUnitStateAndFlag(pUnit, 0, 0x40)`.
   - If `pStatList != 0`: copies up to `16` base stats (`STATLIST_CopyBaseStatsToBuffer`, `0x6FC2A4C6`). For each stat, reads `pTables = *ds:[0x6FD1829C]` (`0x6FDEFED8`), `pIsc = pTables[+0xBCC] + statId * 0x144` (guarded by `statId < pTables[+0xBD4]`). If `(pIsc[+0x04] & 0x01) != 0` (`SendOther`) and `bSendBits = pIsc[+0x08] > 0`: writes `1` once (`wroteAnyStat = 1`), then `9` bits `statId`, optional `bSendParamBits = pIsc[+0x09]` bits `wParam`, and `bSendBits` bits `dwVal`.
   - **Exact Terminator Branches (`0x6FCACF0C..0x6FCACF43`)**:
     - `pStatList == 0`: jumps directly to `0x6FCACF36` -> writes **1 zero bit** (`0`).
     - `pStatList != 0 && nStats <= 0`: `0x6FCACF28` writes `0` (`1` bit) and falls through to `0x6FCACF36` -> writes **2 zero bits** (`0, 0`).
     - `pStatList != 0 && nStats > 0 && wroteAnyStat == 0`: `0x6FCACF1D` writes `0` (`1` bit) and falls through to `0x6FCACF36` -> writes **2 zero bits** (`0, 0`).
     - `pStatList != 0 && nStats > 0 && wroteAnyStat != 0`: `0x6FCACF14` pushes `(0x1FF, 9)` and `jmp 0x6FCACF3A` -> writes **`0x1FF` (`9` bits) and SKIPS `0x6FCACF36` (NO trailing `0` bit)**.

- **TS implementation**: `D2GAME_PACKET_SendMonsterAssign113c` in `src/d2kern-113c/game/boot-init-gap-b-113c.ts`.

---

## 3. `D2Common` Items Linker (`0x6FDEFF6C`) & `Fog.dll` `#10211`/`#10213`/`#10215`

Monster creation hits `0x6FDEFF6C` directly on live spawns with `MonEquip.oninit == 1` (`cid=267` Blood Raven `'sbw '`, `cid=234` Flying Scimitar `'scm '`) and Ancients (`cid=540..542`) via `MONSTER_EquipMonEquipItems` (`0x6FCB2ED0`) -> `DATATBLS_GetItemsTxtRecordByCode` (`D2Common.dll:0x6FDC1960`) -> `Fog.#10213`.

### 3.1 `D2Common.dll:0x6FDCA8A0..0x6FDCAAE0` (`DATATBLS_LoadItemsTxt` Linker Hydration)

- `0x6FDCA8BB`: calls `Fog.#10211` (`FOG_AllocLinker`), stores returned 16-byte struct pointer at **`ds:[0x6FDEFF6C]`** (`sgptDataTables + 0x094`).
- `0x6FDCAAA0..0x6FDCAAC9`: loops `i = 0 .. nItems - 1` (`nItems = *ds:[0x6FDEFB94]`, `pItemsTxt = *ds:[0x6FDEFB98]`, `nItems = 659` in 1.13c), reads `dwCode = *(u32*)(pItemsTxt + i * 0x1A8 + 0x80)` (does not skip `0`), and calls `Fog.#10215(pLinker, dwCode)`.

### 3.2 `Fog.dll` Linker Struct & Primitives

- **`D2TxtLinkStrc` (`0x10` bytes)**:
  - `+0x00 (i32)`: `nCount` (number of entries inserted)
  - `+0x04 (i32)`: `nCapacity` (allocated slots in `pEntries`, grows in steps of `+0x40` = `64`)
  - `+0x08 (u32)`: `pEntries` (pointer to sorted array of `8`-byte `{ +0x00: u32 dwCode, +0x04: u32 dwRowIdx }`)
  - `+0x0C (u32)`: `pTree` (`0` while inserting)
- **`Fog.#10211` (`0x6FF62720`, `FOG_AllocLinker`)**: Allocates `0x10` bytes, zero-initializes all 4 dwords, returns pointer.
- **`Fog.#10215` (`0x6FF62930..0x6FF62A5D`, `FOG_AddCodeToLinker(pLinker, dwCode)`)**:
  1. `0x6FF629A5..0x6FF629E3`: If `nCapacity <= nCount`, increases `nCapacity += 0x40`, reallocates `pEntries` to `nCapacity * 8` bytes, copies existing `nCount * 8` bytes, zero-fills the new `0x200`-byte tail.
  2. `0x6FF629F0..0x6FF62A1C`: Binary search on `pEntries[0..nCount)` using **unsigned 32-bit** comparisons (`cmp ebp, ecx; jbe / jae`).
     - **Duplicate collision rule (`0x6FF62A1A`)**: If `pEntries[mid].dwCode == dwCode`, increments `dwCode = (dwCode + 1) >>> 0` (`inc ebp`) and restarts the binary search from `[0, nCount)`.
  3. `0x6FF62A1D..0x6FF62A5D`: Shifts `pEntries[lo..nCount)` right by 1 entry (`8` bytes), writes `{ dwCode, dwRowIdx: nCount }` at `pEntries[lo]`, increments `nCount`, returns `dwRowIdx`.
- **`Fog.#10213` (`0x6FF61F00..0x6FF61F45`, `FOG_GetRowFromTxt(pLinker, dwCode, bAssert)`)**: Unsigned 32-bit binary search over `pEntries[0..nCount)`; returns `dwRowIdx` on exact match or `-1` (`0xFFFFFFFF`).
- **TS implementation**: `FOG_AllocLinker113c`, `FOG_AddCodeToLinker113c`, `DATATBLS_HydrateItemsLinkerFromItemsTxt113c` in `src/d2kern-113c/common/fog-linker-113c.ts`; `fogGetRowFromTxt113c` in `src/d2kern-113c/common/inline-helpers.ts`.
