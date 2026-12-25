# `D2Common.dll` v1.13c `LvlTypes.bin` Record Stride (`0x788`) & Room DT1 Loading (`0x6FDB8400`)

**Primary Binary Ground Truth:** `D2Common.dll` v1.13c (image base `0x6FD50000`, `samples/d2/D2Common.dll`)
**Related Tables & Modules:** `src/d2kern-113c/tables/drlg-datatbls-113c.ts`, `src/d2kern-113c/common/drlg/drlg-room.ts`, `src/d2kern-113c/common/collision.ts`

---

## 1. Root Cause Summary

In `src/d2kern-113c/tables/drlg-datatbls-113c.ts`, `LVL_TYPES_STRIDE_113C` was mistakenly defined as `0x2EC` (`748` bytes) instead of the true `D2Common.dll` record size `0x788` (`1,928` bytes), truncating the embedded `LvlTypes.bin` payload (`LVL_TYPES_BIN_B64_113C`) from `36 × 0x788 = 69,408` bytes to `36 × 0x2EC = 26,928` bytes.

Because `26,928 / 1,928 = 13.967`, only `LvlTypes` records `0..13` (all of Act 1 `1..11`, Act 2 Lut Gholein `12`, and Act 2 Sewers `13`) lay inside the hydrated allocation:

- **Act 2 dungeons (`drlgType = 14..19`)**, **all of Act 3 (`20..25`)**, **all of Act 4 (`26..28`)**, and **all of Act 5 (`29..35`)** indexed past the end of `sgpLvlTypesTxt` (`0x6FDF141C`) into adjacent heap memory (zeroes or unrelated table bytes).
- `DRLGROOM_LoadDt1Files` (`D2Common:0x6FDB8400`) therefore failed to resolve any level-specific `.dt1` files for every `drlgType >= 14` and loaded only the 3 universal `.dt1`s (`Blank.dt1`, `InvisWal.dt1`, `Warp.dt1`).
- Every tile lookup in `DRLGROOMTILE_LoadDT1Files` / `D2CMP.#10059` fell back to empty collision flags (`0x0000`), causing massive room collision divergence against real 1.13c `D2Common.dll`:
  - **Act 3 Town (`L75` Kurast Docks, `drlgType = 20`)**: `9,785` mismatched sub-tiles in the spawn `121×121` collision window (including river/dock edges `0x0001`/`0x0007` at `y = 5154..5160`), causing the TS kernel player to step onto `(5122, 5161)` at F24 while the real DLL player was blocked by dock railing collision at `y = 5160` and slid east along `y = 5162` (eventually triggering the 50-sub-tile walk gate `rc=1` at F341).
  - **Act 5 Town (`L109` Harrogath, `drlgType = 29`)**: `2,436` mismatched sub-tiles in the spawn `121×121` collision window (missing all 20 Harrogath `.dt1` files including `Expansion\town\blacksmith.dt1`), causing:
    1. `(5143, 5026)` to have `0x0000` instead of `0x0005` (`COLLIDE_WALL | COLLIDE_BLOCK_MISSILE`), so TS spawned Larzuk (`class 511`) inside the forge wall at `(5143, 5026)` instead of the DLL's free-coord placement `(5145, 5031)` at F2/F3; and
    2. Harrogath plaza step/railing walls `0x0001` at `(5105..5114, 5026..5033)` to be missing, so the TS player walked a pure 45-degree diagonal while the real DLL player routed steeper southward and crossed the `y = 5040` room boundary 1 frame earlier (F50 vs F51, emitting three `S2C 0x07` room packets at F50 instead of F51).

---

## 2. Disassembly Evidence (`D2Common.dll` v1.13c)

### 2.1 `DATATBLS_LoadLvlTypesTxt` (`0x6FDBD89A..0x6FDBD9AA`)

`D2Common.dll` compiles `lvltypes` (`0x6FDDF7C8`) via `DATATBLS_CompileTxt` (`0x6FDAEF40`) with explicit record stride **`0x788`** (`1,928` bytes), writes the table pointer to `sgpLvlTypesTxt` (`0x6FDF141C`) and record count (`36`) to `sgnLvlTypesTxtCount` (`0x6FDF1428`), and then normalizes all 32 filename fields (`File 1`..`File 32`, stride `0x3C`) via `0x6FDBC710`:

```asm
6fdbd89a: push   0x788                        ; nRecordSize = 0x788 (1928 bytes)
6fdbd89f: push   0x6fdf1428                   ; &sgnLvlTypesTxtCount (36)
...
6fdbd8be: push   0x6fddf7c8                   ; "lvltypes"
...
; Schema tail fields:
;   +0x000..+0x77F : char szFile[32][60]      ; "File 1" .. "File 32" (0x6FDDF7E0), 32 * 0x3C = 0x780
;   +0x780         : uint8_t nAct (padded 4B) ; "Act"       (0x6FDDFF3C), type 4
;   +0x784         : uint32_t dwExpansion     ; "Expansion" (0x6FDDF7D4), type 2
6fdbd8f3: mov    DWORD PTR [esp+0x2ac], 0x780 ; offsetof(D2LvlTypesTxt, nAct)
6fdbd922: mov    DWORD PTR [esp+0x2c0], 0x784 ; offsetof(D2LvlTypesTxt, dwExpansion)
6fdbd95b: call   0x6fdaef40                   ; DATATBLS_CompileTxt
6fdbd960: mov    ds:0x6fdf141c, eax           ; sgpLvlTypesTxt = pTable
6fdbd965: mov    ebx, eax
6fdbd967: mov    eax, ds:0x6fdf1428           ; sgnLvlTypesTxtCount (= 36)
6fdbd973: mov    esi, ebx
6fdbd975: mov    edi, 0x20                    ; 32 file slots per record
6fdbd980: push   0x6fddf7b4                   ; "DATA\\GLOBAL\\TILES"
6fdbd985: call   0x6fdbc710                   ; normalize '/' -> '\\' and sprintf("%s\\%s") if len > 1
6fdbd98a: add    esi, 0x3c                    ; next file slot (60 bytes)
6fdbd98d: dec    edi
6fdbd98e: jne    0x6fdbd980
6fdbd995: add    ebx, 0x788                   ; next D2LvlTypesTxt record (1928 bytes)
```

### 2.2 `DRLGROOM_LoadDt1Files` (`D2Common.#10006`, `0x6FDB8400`)

```asm
6fdb840c: mov    ecx, DWORD PTR ds:0x6fdf141c ; sgpLvlTypesTxt
6fdb8414: mov    eax, DWORD PTR [esi+0x58]    ; pRoomEx->pLevel
6fdb8417: mov    eax, DWORD PTR [eax+0x1c0]   ; pLevel->nDrlgType (0..35)
6fdb8440: mov    ebx, DWORD PTR [esi+0x50]    ; pRoomEx->dwDT1Mask
6fdb8443: imul   eax, eax, 0x788              ; stride = 0x788
6fdb8449: add    eax, ecx                     ; &sgpLvlTypesTxt[nDrlgType]
; Loop bitIdx = 0..31: if (dwDT1Mask & (1 << bitIdx)) D2CMP.#10085(&pRoomEx->pTiles, eax); eax += 0x3c;
; Then unconditionally loads Blank.dt1, InvisWal.dt1, Warp.dt1.
```

### 2.3 `DRLG_GetActFromLevelType` (`0x6FD7D570`)

```asm
6fd7d570: mov    ecx, DWORD PTR ds:0x6fdf141c ; sgpLvlTypesTxt
6fd7d599: imul   eax, eax, 0x788              ; stride = 0x788
6fd7d59f: mov    al, BYTE PTR [eax+ecx*1+0x780] ; nAct
6fd7d5a6: ret
```

---

## 3. Class-of-Bug Sweep Across All 77 Hydrated `sgptDataTables` Tables

All 77 tables hydrated by `hydrateD2GameMonsterTablesIntoMemory113c` + `hydrateDrlgDataTablesIntoMemory113c` (`drlg-datatbls-113c.ts`, `monster-datatbls-113c.ts`, `phase2d-datatbls-113c.ts`, `item-datatbls-113c.ts`, `skills-datatbls-113c.ts`) were audited against the exact `0xCAFEBABE` allocation headers in both reference 1.13c page images (`tests/fixtures/oracle/vectors/drlg-datatbls-113c.img.gz` and `tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz`, accounting for `DATATBLS_CompileTxt`'s `800`-byte trailing slack):

- **All 8 other DRLG tables**: exact size and 0-byte diff (`LevelDefs` `137 × 0x9C = 21,372 B`, `LvlPrest` `1,091 × 0x1B0 = 471,312 B`, `PortalLevelIds` `16 × 4 = 64 B`, `LvlWarp` `88 × 0x30 = 4,224 B`, `LvlMaze` `81 × 0x1C = 2,268 B`, `LvlSub` `34 × 0x15C = 11,832 B`, `LvlSubIndex` `13 × 4 = 52 B`, `MonPreset` `229 × 4 = 916 B`).
- **All non-DRLG tables**: exact byte sizes (all `code` buffers match `realAlloc - 800`, and pointer-bearing runtime tables `pTcEx`, `pMonSeqTable`, `pAnimTbl`, `pHireling` differ only in rebased heap addresses).
- **`LvlTypes` (`0x6FDF141C`) was the sole truncated table** (`26,928 B` vs `69,408 B`).
- **DT1 bundle completeness sweep**: all `230` unique `.dt1` paths referenced across all `36` `LvlTypes` records (`drlgType = 0..35`, Acts 1–5) exist in `public/act-packs/tiles/drlg-bundle.json` (`0` missing; plus the `3` universal `.dt1`s = `233` total).
- **Real-DLL collision verification after fix**: `0 / 14,641` collision cell diffs in Act 3 `L75` Kurast Docks (down from `9,785`) and `0 / 14,641` collision cell diffs in Act 5 `L109` Harrogath (down from `2,436`), with 100% zero packet and unit-state divergence across all Acts 2–5 town waypoint verifications (`L40`, `L75`, `L103`, `L109`).
