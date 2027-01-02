# Client-Only & Unreferenced Critters Audit (`D2Game.dll` / `D2Common.dll` / `D2Client.dll` v1.13c)

> Authoritative ground-truth exclusion proof for Gitea Issue `#2124` (`[T2][Monsters-C]`, Group `C_client_only_critters` in `tools/oracle/report-parity-metrics.ts` → `docs/oracle/coverage.md`).
> Companion ledger: [`d2game-deprecated-unreachable-monsters-113c.md`](./d2game-deprecated-unreachable-monsters-113c.md) (Groups `D1..G`, 93 zero-ref non-NPC rows).
>
> Every claim below is verified directly against unmodified shipped Diablo II: Lord of Destruction v1.13c MPQ archives (`Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq`; `monstats.bin` `734 × 0x1A8`, `monstats2.bin` `609 × 0x134`, `levels.bin` `137 × 0x220`), an exhaustive decode of all **`2,077` unique DS1 files** (`2,043` `LvlPrest.txt` `File1..6` + `34` `LvlSub.txt` `File`, `0` overlap, `0` missing, `0` decode errors, `2,268` `type=1` presets), and verbatim `objdump -d -M intel` disassembly of:
> - `samples/d2/D2Game.dll` (image base `0x6FC20000`, `1,138,688 B`, SHA-1 `b452c203b00f48bbb95cb5cda6419e4f2466cdea`)
> - `samples/d2/D2Common.dll` (image base `0x6FD50000`, `679,936 B`, SHA-1 `7221fc21acfc81a5cbcf7f80ce6b1c0106e8bf0c`)
> - `samples/d2/D2Client.dll` (image base `0x6FAB0000`, `1,093,632 B`, SHA-1 `26c2b536744ec8bba05dc43150b179313404d5ee`)

---

## 1. Executive Summary & Complete 14-Critter Table

All **14** `MonStats.txt` rows in Group C share the following verified invariants:
- `enabled = 1`, `npc = 0`, `AI = Idle` (`MonAI.txt` index `1`; `42` enabled rows total / `38` non-NPC use `Idle`, including active `179:cow` and `340..343:boneprison1..4`, so excluding these 14 rows does **not** deprecate `MonAI 1:Idle`).
- Singleton class chains: `BaseId == hcIdx`, `NextInClass = -1` (empty), `spawn = ""`, `minion1 = ""`, `minion2 = ""`, and **`0` reverse references** from any of the `734` rows in `MonStats.txt` / `monstats.bin`.
- `isSel = 0`, `SizeX = 0`, `SizeY = 0`, `interact = 0`, `wMonStatsEx` (`monstats.bin +0x18`) `== hcIdx`.
- **`0` server-side table references**: `0` hits in `Levels.txt` (`mon1..10`, `nmon1..10`, `umon1..10`, `smon1..4`), `SuperUniques.txt`, `Skills.txt` (`summon` and all columns), `Hireling.txt`, `PetType.txt`, `MonUMod.txt`, `MonPlace.txt`, and all 9 item/cube tables (`UniqueItems.txt`, `SetItems.txt`, `Sets.txt`, `Runes.txt`, `MagicPrefix.txt`, `MagicSuffix.txt`, `Automagic.txt`, `Gems.txt`, `CubeMain.txt` — only `Tomb Reaver` and `Faith` [`Runeword38`] carry `reanimate`, both targeting `1:skeleton2`).
- **Full-corpus class sweep**: across all `734` `MonStats.txt` rows, the **only** `10` rows with `MonStats2.critter = 1` are inside this set (`149, 151, 227, 268, 269, 283, 318, 319, 339, 556`); across all `136` levels in `levels.bin`, the **only** `10` unique IDs in `cmon1..4` are inside this set (`149, 151, 159, 268, 269, 283, 318, 319, 339, 556`).
- **`0` server-side `D2Game.dll` spawn sites**: verified by exhaustive `Levels.bin` reader proof (Section 2), preset `bit 0x0D` gate proof (Section 3), and 237-call-site spawn audit + full non-Fog immediate classification (Section 4).

> **Denominator impact**: `DEPRECATED_NON_NPC_MONSTER_GROUPS_113C` grows from `93` (`D1..G`) to **`107`** (`D1..G + C_client_only_critters`), narrowing the effective Tier 2 non-NPC monster denominator from `644 − 93 = 551` to **`644 − 107 = 537`** (`522 / 537 = 97.21%` prior to `#2122`/`#2123`). Fail-closed: if any of these 14 IDs ever appears in a real-DLL `t1` trace, `report-parity-metrics.ts --check` fails immediately.

| `hcIdx` | Hex | `MonStats.Id` | `Code` | `AI` | `en`/`npc` | `isSpawn` | `ms2 +0x04` (`byte +0x05`) | `bit0D` (`critter`) | `Levels.txt` `cmon1..4` Slots (Unique Lvls) & Representative Levels | `MonPreset.txt` | DS1 Count (of 2,077) | Sub-group / Server Unreachability Reason |
|---:|---:|---|---|---|---:|---:|---|---:|---|---|---:|---|
| `149` | `0x095` | `chicken` | `CK` | `Idle` | `1/0` | `0` | `0x00007022` (`0x70`) | **`1`** | `1` (`1`): `L1` Rogue Encampment (`30%`) | `A1[3]`, `A5[48]` | **`22`** | **C1**: All 22 DS1 presets rejected by `D2Game:0x6FC66FC0` (`bit0D=1 → return 0`); `cmon` read only by `D2Client:0x6FAC8370` |
| `151` | `0x097` | `rat` | `RT` | `Idle` | `1/0` | `0` | `0x00007022` (`0x70`) | **`1`** | `70` (`68`\*): A1/A2/A3/A5 (`L8` Den of Evil, `L9..12`, …, `L133`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `157` | `0x09D` | `bird1` | `BS` | `Idle` | `1/0` | `0` | `0x00005022` (`0x50`) | **`0`** | `0` | — | `0` | **C5**: Zero MPQ refs, `0` DS1, `0` `D2Game` spawn sites |
| `158` | `0x09E` | `bird2` | `BL` | `Idle` | `1/0` | `0` | `0x00005022` (`0x50`) | **`0`** | `0` | — | `0` | **C5**: Zero MPQ refs, `0` DS1, `0` `D2Game` spawn sites |
| `159` | `0x09F` | `bat` | `B9` | `Idle` | `1/0` | `0` | `0x00005022` (`0x50`) | **`0`** | `57` (`57`): A1/A2/A3/A5 (`L8` Den of Evil, `L9..12`, …, `L102`, `L133`) | — | `0` | **C3**: Referenced **only** in `cmon1..4` (`+0xCC..+0xD2`); `0` `D2Game` readers, `0` DS1, `0` code spawns |
| `227` | `0x0E3` | `maggot` | `MA` | `Idle` | `1/0` | `0` | `0x00006022` (`0x60`) | **`1`** | `0` | — | `0` | **C5**: Zero MPQ refs, `0` DS1, `0` `D2Game` spawn sites (`bit0D=1`) |
| `268` | `0x10C` | `bug` | `BG` | `Idle` | `1/0` | `1` | `0x00006022` (`0x60`) | **`1`** | `1` (`1`): `L40` Lut Gholein (`30%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `269` | `0x10D` | `scorpion` | `DS` | `Idle` | `1/0` | `1` | `0x00006022` (`0x60`) | **`1`** | `34` (`34`): A2/A5 (`L41..45`, …, `L73`, `L134`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `283` | `0x11B` | `larva` | `LV` | `Idle` | `1/0` | `1` | `0x00006022` (`0x60`) | **`1`** | `1` (`1`): `L73` Duriel's Lair (`100%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `318` | `0x13E` | `snake` | `CO` | `Idle` | `1/0` | `0` | `0x00003022` (`0x30`) | **`1`** | `8` (`8`): `L76..L83` (Spider Forest … Travincal, `30%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `319` | `0x13F` | `parrot` | `PR` | `Idle` | `1/0` | `0` | `0x00007022` (`0x70`) | **`1`** | `8` (`8`): `L76..L83` (Spider Forest … Travincal, `30%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `320` | `0x140` | `fish` | `FJ` | `Idle` | `1/0` | `1` | `0x00005022` (`0x50`) | **`0`** | `0` | `A2[28]` | `0` | **C4**: Dangling `MonPreset` entry; `0` DS1 placements, `0` `cmon`, `0` `D2Game` spawn sites |
| `339` | `0x153` | `minispider` | `LS` | `Idle` | `1/0` | `0` | `0x0000E022` (`0xE0`) | **`1`** | `2` (`2`): `L84` Spider Cave, `L85` Spider Cavern (`30%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |
| `556` | `0x22C` | `bunny` | `48` | `Idle` | `1/0` | `0` | `0x00007022` (`0x70`) | **`1`** | `4` (`4`): `L110` (`3%`), `L111` (`2%`), `L112` (`2%`), `L117` (`2%`) | — | `0` | **C2**: `cmon` client-only + `bit0D=1` rejected at `0x6FC66FC0` |

*\*`151:rat` occupies 2 slots (`cmon1=rat, cmon2=rat`) on both `L92` (Act 3 Sewer 1) and `L93` (Act 3 Sewer 2), giving `70` slot entries across `68` unique levels. `Levels.txt` vs compiled `levels.bin` (`+0xCC..+0xD2`) cross-check: `0` mismatches across all `136 × 4 = 544` slots. Example `levels.bin` bytes (`+0xCC..+0xDF`): `L1` = `95 00 ff ff ff ff ff ff 1e 00 00 00 00 00 00 00 00 00 00 00` (`cmon=[149,-1,-1,-1]`, `cpct=[30,0,0,0]`, `camt=[0,0,0,0]`).*

---

## 2. Proof Part 1 — `Levels.bin` `cmon1..4` Is Strictly Client-Only (Covers `159:bat` & All 10 `cmon` Critters)

### 2.1 Exact `Levels.bin` Schema (`D2Common:0x6FDBE130` @ `0x6FDBF545..0x6FDBF79B`)

Record stride is **`0x220`** (`544 B`, `push 0x220` at `0x6FDBF691`). At function entry (`0x6FDBE13C..0x6FDBE14A`), register constants are: `edx = 0x03` (`FIELDTYPE_DATA_WORD`, 2-byte integer), `esi = 0x00`, `edi = 0x02` (`DWORD`), `ebx = 0x14` (`FIELDTYPE_CODE_TO_WORD` / MonStats name linker, 2-byte signed ID, empty = `-1`).

- **`umon25`** ends at **`+0xCA`** (`0x6FDBF533`), followed immediately by:
  - **`cmon1..4`**: `+0xCC`, `+0xCE`, `+0xD0`, `+0xD2` (`4 × i16`, `type = 0x14`).
  - **`cpct1..4`**: `+0xD4`, `+0xD6`, `+0xD8`, `+0xDA` (`4 × i16`, `type = 0x03`).
  - **`camt1..4`**: `+0xDC..+0xE3` (`8 B` = `4 × i16` immediately before `Waypoint` at **`+0xE4`**, `0x6FDBF840`). Note a quirk of the original 1.13c compiler table: `0x6FDBF66B..0x6FDBF685` writes field offset `0xDC` into all four `camt1..4` `D2BinFieldStrc` entries (the 4 pushes at `0x6FDBF691..0x6FDBF6E4` shift `esp` by `+0x10`, aligning `[esp+0xa38..0xa74]` with `camt1..4`'s `+0x0C` offset slots `[esp+0xa48..0xa84]`), and `D2Client:0x6FAC8477` reads `WORD PTR [ebp+0x10]` (`+0xDC, +0xDE, +0xE0, +0xE2`). Across all `136` shipped levels, `camt1..4` is `0` (`0` non-zero bytes in `+0xDC..+0xE3`).
- **Post-load pool counts cannot overrun into `+0xCC`**: `D2Common:0x6FDBF9B0..0x6FDBFA7A` populates `BYTE [+0x33]` (`nNumNormalMon` for `mon[0..24]` at `+0x36..+0x66`), `BYTE [+0x34]` (`nNumNightmareMon` for `nmon[0..24]` at `+0x68..+0x98`), and `BYTE [+0x35]` (`nNumUniqueMon` for `umon[0..24]` at `+0x9A..+0xCA`), each strictly terminating at `cmp ecx, 0x19` (`25`), so the highest reachable `umon` word is `0x9A + 24×2 = 0xCA < 0xCC`.

```asm
; D2Common.dll — DATATBLS_LoadLevelsTxt (0x6FDBE130), objdump -d -M intel
; Setup: edx=0x3 (WORD), esi=0x0, ebx=0x14 (MonStats linker WORD), eax=pMonStatsLinker
6fdbf545: c7 84 24 8c 09 00 00 4c fb dd 6f  mov    DWORD PTR [esp+0x98c],0x6fddfb4c  ; "cmon1"
6fdbf550: 89 9c 24 90 09 00 00              mov    DWORD PTR [esp+0x990],ebx         ; type=0x14
6fdbf55e: c7 84 24 98 09 00 00 cc 00 00 00  mov    DWORD PTR [esp+0x998],0xcc        ; offset=+0xCC
6fdbf570: c7 84 24 a0 09 00 00 44 fb dd 6f  mov    DWORD PTR [esp+0x9a0],0x6fddfb44  ; "cmon2"
6fdbf589: c7 84 24 ac 09 00 00 ce 00 00 00  mov    DWORD PTR [esp+0x9ac],0xce        ; offset=+0xCE
6fdbf59b: c7 84 24 b4 09 00 00 3c fb dd 6f  mov    DWORD PTR [esp+0x9b4],0x6fddfb3c  ; "cmon3"
6fdbf5b4: c7 84 24 c0 09 00 00 d0 00 00 00  mov    DWORD PTR [esp+0x9c0],0xd0        ; offset=+0xD0
6fdbf5c6: c7 84 24 c8 09 00 00 34 fb dd 6f  mov    DWORD PTR [esp+0x9c8],0x6fddfb34  ; "cmon4"
6fdbf5df: c7 84 24 d4 09 00 00 d2 00 00 00  mov    DWORD PTR [esp+0x9d4],0xd2        ; offset=+0xD2
6fdbf5f1: c7 84 24 dc 09 00 00 2c fb dd 6f  mov    DWORD PTR [esp+0x9dc],0x6fddfb2c  ; "cpct1"
6fdbf5fc: 89 94 24 e0 09 00 00              mov    DWORD PTR [esp+0x9e0],edx         ; type=0x03 (WORD)
6fdbf60a: c7 84 24 e8 09 00 00 d4 00 00 00  mov    DWORD PTR [esp+0x9e8],0xd4        ; offset=+0xD4
6fdbf61c: c7 84 24 f0 09 00 00 24 fb dd 6f  mov    DWORD PTR [esp+0x9f0],0x6fddfb24  ; "cpct2"
6fdbf635: c7 84 24 fc 09 00 00 d6 00 00 00  mov    DWORD PTR [esp+0x9fc],0xd6        ; offset=+0xD6
6fdbf647: c7 84 24 04 0a 00 00 1c fb dd 6f  mov    DWORD PTR [esp+0xa04],0x6fddfb1c  ; "cpct3"
6fdbf660: c7 84 24 10 0a 00 00 d8 00 00 00  mov    DWORD PTR [esp+0xa10],0xd8        ; offset=+0xD8
6fdbf66b: b8 dc 00 00 00                    mov    eax,0xdc
6fdbf670: 89 84 24 38 0a 00 00              mov    DWORD PTR [esp+0xa38],eax         ; camt1 offset=+0xDC (pre-push)
6fdbf677: 89 84 24 4c 0a 00 00              mov    DWORD PTR [esp+0xa4c],eax         ; camt2 offset=+0xDC (pre-push)
6fdbf67e: 89 84 24 60 0a 00 00              mov    DWORD PTR [esp+0xa60],eax         ; camt3 offset=+0xDC (pre-push)
6fdbf685: 89 84 24 74 0a 00 00              mov    DWORD PTR [esp+0xa74],eax         ; camt4 offset=+0xDC (pre-push)
6fdbf691: 68 20 02 00 00                    push   0x220                             ; sizeof(D2LevelsTxt)
...
6fdbf6f0: c7 84 24 28 0a 00 00 14 fb dd 6f  mov    DWORD PTR [esp+0xa28],0x6fddfb14  ; "cpct4"
6fdbf709: c7 84 24 34 0a 00 00 da 00 00 00  mov    DWORD PTR [esp+0xa34],0xda        ; offset=+0xDA
6fdbf71b: c7 84 24 3c 0a 00 00 0c fb dd 6f  mov    DWORD PTR [esp+0xa3c],0x6fddfb0c  ; "camt1" (type=edx=0x03)
6fdbf73b: c7 84 24 50 0a 00 00 04 fb dd 6f  mov    DWORD PTR [esp+0xa50],0x6fddfb04  ; "camt2"
6fdbf75b: c7 84 24 64 0a 00 00 fc fa dd 6f  mov    DWORD PTR [esp+0xa64],0x6fddfafc  ; "camt3"
6fdbf77b: c7 84 24 78 0a 00 00 f4 fa dd 6f  mov    DWORD PTR [esp+0xa78],0x6fddfaf4  ; "camt4"
6fdbf79b: c7 84 24 8c 0a 00 00 ec fa dd 6f  mov    DWORD PTR [esp+0xa8c],0x6fddfaec  ; "Themes" (+0x210)
```

### 2.2 Sole Reader of `+0xCC..+0xE3`: `D2Client:0x6FAC8370` (Client-Local Ambient Units)

When the client activates a room (`D2Client:0x6FAF40DE`), it calls `D2Client:0x6FAC8370(pRoom1)`, which loads `pLevelsTxt` via `D2Common.#10014`, loops `i = 0..3` over `ebp = pLevelsTxt + 0xCC + 2*i`, rolls `roomSeed % 100 < i16[ebp+0x08]` (`cpct[i]`), rolls count from `MonStats.[MinGrp (+0x2F), MaxGrp (+0x30)]` multiplied by `camt[i]` (`WORD [ebp+0x10]`, if nonzero), and calls `D2Client:0x6FAC81A0` → `D2Client:0x6FB57780` to allocate purely client-local ambient units (no server unit, no `S2C 0xAC`, no server RNG):

```asm
; D2Client.dll — Client room ambient critter spawner (called by 0x6FAF40DE)
6fac8370: 83 ec 08              sub    esp,0x8
6fac8373: 56                    push   esi
6fac8374: 8b 74 24 10           mov    esi,DWORD PTR [esp+0x10]    ; pRoom1
6fac8378: 56                    push   esi
6fac8379: e8 60 3e ff ff        call   0x6fabc1de                  ; D2Common.#10826 (GetLevelIdFromRoom)
6fac837e: 85 c0                 test   eax,eax
6fac8380: 0f 84 34 01 00 00     je     0x6fac84ba
6fac8386: 50                    push   eax
6fac8387: e8 88 3e ff ff        call   0x6fabc214                  ; D2Common.#10014 (0x6FDBCCC0)
...
6fac83a1: 8d a8 cc 00 00 00     lea    ebp,[eax+0xcc]              ; &pLevelsTxt->wCMon[0]
6fac83a7: 57                    push   edi
6fac83a8: eb 06                 jmp    0x6fac83b0
6fac83b0: 66 83 7d 00 00        cmp    WORD PTR [ebp+0x0],0x0      ; cmon[i] < 0 => break
6fac83b5: 0f 8c fc 00 00 00     jl     0x6fac84b7
; ... 64-bit LCG on pRoom1->seed (+0x6C) % 100 -> edx ...
6fac83e1: 0f bf 45 08           movsx  eax,WORD PTR [ebp+0x8]      ; cpct[i] (+0xD4..+0xDA)
6fac83e5: 3b d0                 cmp    edx,eax
6fac83e7: 0f 83 b5 00 00 00     jae    0x6fac84a2
; ... lookup MonStats[cmon[i]], roll MinGrp(+0x2F) + rand(MaxGrp(+0x30) - MinGrp) ...
6fac8477: 66 8b 4d 10           mov    cx,WORD PTR [ebp+0x10]      ; camt[i] (+0xDC..+0xE2)
6fac847b: 03 c2                 add    eax,edx
6fac847d: 66 85 c9              test   cx,cx
6fac8480: 74 06                 je     0x6fac8488
6fac8482: 0f bf c9              movsx  ecx,cx
6fac8485: 0f af c1              imul   eax,ecx
6fac8488: 85 c0                 test   eax,eax
6fac848a: 7e 16                 jle    0x6fac84a2
6fac848c: 8b f8                 mov    edi,eax
6fac8490: 0f bf 55 00           movsx  edx,WORD PTR [ebp+0x0]      ; cmon[i]
6fac8494: 8b 44 24 1c           mov    eax,DWORD PTR [esp+0x1c]    ; pRoom1
6fac8498: 52                    push   edx
6fac8499: 50                    push   eax
6fac849a: e8 01 fd ff ff        call   0x6fac81a0                  ; client-local critter spawn -> 0x6FB57780
6fac849f: 4f                    dec    edi
6fac84a0: 75 ee                 jne    0x6fac8490
6fac84a2: 8b 44 24 14           mov    eax,DWORD PTR [esp+0x14]
6fac84a6: 40                    inc    eax
6fac84a7: 83 c5 02              add    ebp,0x2
6fac84aa: 83 f8 04              cmp    eax,0x4
6fac84ad: 89 44 24 14           mov    DWORD PTR [esp+0x14],eax
6fac84b1: 0f 8c f9 fe ff ff     jl     0x6fac83b0
```

### 2.3 Exhaustive `D2Common.dll` Export Audit (`0` Getters for `+0xCC..+0xE3`)

An exhaustive scan of every non-`esp` `[reg+0xC58]` (`sgptDataTables->pLevelsTxt`) dereference across all of `D2Common.dll` finds **0 internal callers** of `0x6FDBCCC0` and only **10 functions total** (2 lifecycle routines + 8 exports):

| VA | Export | Imported by `D2Game`? | Exact `D2LevelsTxt` Offsets Accessed | `+0xCC..+0xE3`? |
|---|---|---|---|:---:|
| `0x6FDBE130` | *(loader)* | No | Compiles `levels.bin` (`0x220` stride), computes `+0x33/+0x34/+0x35` (`<= 25`) | Schema only |
| `0x6FDBC7E0` | *(unloader)* | No | Frees `pLevelsTxt` (`Fog.#10046`), zeroes `+0xC5C` | **0** |
| `0x6FDBCC30` | `#10499` | No | `BYTE [+0x06]` (`Mud`) | **0** |
| `0x6FDBCC60` | `#10884` | No | `BYTE [+0x07]` (`NoPer`) | **0** |
| `0x6FDBCC90` | `#10215` | No | `BYTE [+0x05]` (`Rain`) | **0** |
| `0x6FDB7EB0` | `#10085` | No | `BYTE [+0xE4]` (`Waypoint` → `levelId`) | **0** |
| `0x6FDB7E50` | `#10436` | Yes (`0x6FC2AB02`, 9 calls) | `BYTE [+0xE4]` (`levelId` → `Waypoint`; note `0x6FC8CFF5 [eax+0xDC]` follows `0x6FC2A520 = D2Common.#10688` `GetObjectsTxtRecord`, not `Levels.bin`) | **0** |
| `0x6FDBE0C0` | `#10894` | Yes (`0x6FC2ADA8`, 14 calls) | `i16 [+0x10 + diff*2]` (`MonLvl1..3`) / `i16 [+0x16 + diff*2]` (`MonLvl1Ex..3Ex`) | **0** |
| `0x6FD6A770` | `#10581` | Yes (`0x6FC2ADFC`, 8 calls) | `BYTE [+0x33]`, `i16 [+0x36 + i*2]` (`mon1..25`), `i16 [+0x16]` (`MonLvl1Ex`) | **0** |
| `0x6FDBCCC0` | `#10014` | Yes (`0x6FC2A74E`, **16 calls**) | Returns `D2LevelsTxt*` (`pLevelsTxt + levelId * 0x220`) — all 16 callers audited below | **0** |

### 2.4 Exhaustive `D2Game.dll` Audit (`0` Direct `+0xC58` Derefs & ALL 16 `#10014` Callers)

1. **Zero direct `sgptDataTables+0xC58` dereferences**: The **only** occurrence of immediate `0xC58` anywhere in `D2Game.dll` is a source-file line number (`3160`):
   ```asm
   6fc8ffd9: 6a 00                 push   0x0
   6fc8ffdb: 68 58 0c 00 00        push   0xc58                       ; line 3160 (NOT sgptDataTables+0xC58)
   6fc8ffe0: 68 3c bd d1 6f        push   0x6fd1bd3c                  ; "..\Source\D2Game\PLAYER\PlrTrade.cpp"
   6fc8ffe5: ba 0c 00 00 00        mov    edx,0xc
   6fc8ffea: e8 f7 a2 f9 ff        call   0x6fc2a2e6                  ; Fog pool alloc
   ```
   *(Direct reads of `sgptDataTables+0xC5C` only read `nLevelsTxtRecordCount`, never the pointer at `+0xC58`.)*

2. **All 16 callers of `D2Common.#10014`** (IAT slot `0x6FD184C8`, sole ref is thunk `0x6FC2A74E: jmp DWORD PTR ds:0x6fd184c8`), including **every forwarded callee** receiving `D2LevelsTxt*`:

| # | Call Site VA | Enclosing Function | Exact `D2LevelsTxt*` Offsets Read (incl. Forwarded Callees) | `+0xCC..+0xE3`? |
|---:|---|---|---|:---:|
| 1 | `0x6FC2BA69` | `0x6FC2B9A0` | `BYTE [+0x03]` (`Act`) *(note: `[ebp+0xD0/+0xD4]` at `0x6FC2B9F5..BA1C` precede `#10014` and update `pGame` LCG seed)* | **0** |
| 2 | `0x6FC4CC77` | `0x6FC4CBE0` | `BYTE [+0x2E]` (`MonWndr`), `lea [+0x1C]` (`MonDen`); forwards to `0x6FC67820 → 0x6FC67660`, which reads only `BYTE [+0x03]` (`Act`) to index `0x6FD2F3FC`/`0x6FD2F408` = `{270:rogue2}` | **0** |
| 3 | `0x6FC4EA56` | `0x6FC4EA40` | `i16 [+0x10]` (`MonLvl1`) (trap chance `MonLvl1/8 + 5`) | **0** |
| 4 | `0x6FC4ECD3` | `0x6FC4ECB0` | `i16 [+0x10]` (`MonLvl1`) (locked chest chance `MonLvl1/2 + 8`) | **0** |
| 5 | `0x6FC4F0E0` | `0x6FC4F0D0` | Forwards to `0x6FC4EEA0` (`DWORD [+0x210]` `Themes` only); loop reads `BYTE [+0xE5+i]` (`ObjGrp0..7`) and `BYTE [+0xED+i]` (`ObjPrb0..7`) | **0** |
| 6 | `0x6FC55DFB` | `0x6FC55DF0` | `BYTE [+0x30]` (`Quest`) | **0** |
| 7 | `0x6FC6347B` | `0x6FC63450` | `BYTE [+0x04]` (`Teleport`) | **0** |
| 8 | `0x6FC66B63` | `0x6FC66B20` | `DWORD [+0x0C]` (`WarpDist`) | **0** |
| 9 | `0x6FC6798B` | `0x6FC67950` | `BYTE [+0x2E]` (`MonWndr`), `lea [+0x1C]` (`MonDen`); forwards to `0x6FC67820 → 0x6FC67660` (`BYTE [+0x03]` `Act` only) | **0** |
| 10 | `0x6FCB3745` | `0x6FCB3680` | `BYTE [+0x04]` (`Teleport`) | **0** |
| 11 | `0x6FCBD06B` | `0x6FCBCFE0` | `BYTE [+0x2F]` (`MonSpcWalk`) | **0** |
| 12 | `0x6FCD04A8` | `0x6FCD0320` | `BYTE [+0x30]` (`Quest`) *(note: `[esi+0xDC]` at `0x6FCD0340/5E` precede `#10014` and clear `pUnit->pEventList`)* | **0** |
| 13 | `0x6FCD342A` | `0x6FCD33B0` | `BYTE [+0x30]` (`Quest`) | **0** |
| 14 | `0x6FCEABD8` | `0x6FCEAB30` | `+0x03` (`Act`), `+0x1C` (`MonDen`), `+0x28` (`MonUMin`), `+0x2B` (`MonUMax`), `+0x2E` (`MonWndr`), `+0x30` (`Quest`), `+0x10`/`+0x16` (`MonLvl`/`MonLvlEx`); forwards to `0x6FCEA760` (`+0x32` `NumMon`, `+0x33/+0x34` counts `<= 25`, `+0x36` `mon[25]`, `+0x68` `nmon[25]`) | **0** |
| 15 | `0x6FCFF4CD` | `0x6FCFF4A0` | `BYTE [+0x35]` (`nNumUniqueMon <= 25`), `i16 [+0x9A + i*2]` (`umon[0..24]`, max `+0xCA`) | **0** |
| 16 | `0x6FD0F6BE` | `0x6FD0F6B0` | `BYTE [+0x33]` (`nNumNormalMon <= 25`), `i16 [+0x36 + i*2]` (`mon[0..24]`, max `+0x66`) | **0** |

This directly proves that **`159:bat`** (even though `MonStats2.critter == 0`) — and every other `cmon`-only critter — is **never read by `D2Game.dll`**.

---

## 3. Proof Part 2 — Unconditional Preset-Spawn `critter` Gate (`bit 0x0D`) Blocks All 22 DS1 Placements of `149:chicken`

### 3.1 `MonStats2.bin` Flag Bit `0x0D` (`"critter"`) Schema (`D2Common:0x6FDA7C9C`)

In `D2Common`'s `MonStats2.bin` schema loader (`stride = 0x134`), `eax = 0` (`0x6FDA6C16`), `ecx = 0x04` (struct offset `+0x04`, `0x6FDA6C1A`), `edx = 0x1A` (`FIELDTYPE_BIT`, `0x6FDA6EE1`), and `ebx = 0x0D` (`13`, `0x6FDA7B6D`):

```asm
; D2Common.dll — MonStats2.bin schema definition, objdump -d -M intel
6fda7b6d: bb 0d 00 00 00                    mov    ebx,0xd                           ; bit index 13 (0x0D)
...
6fda7c9c: c7 84 24 f4 07 00 00 cc 1d de 6f  mov    DWORD PTR [esp+0x7f4],0x6fde1dcc  ; "critter"
6fda7ca7: 89 94 24 f8 07 00 00              mov    DWORD PTR [esp+0x7f8],edx         ; type=0x1A (bit flag)
6fda7cae: 89 9c 24 fc 07 00 00              mov    DWORD PTR [esp+0x7fc],ebx         ; bitIndex=0x0D
6fda7cb5: 89 8c 24 00 08 00 00              mov    DWORD PTR [esp+0x800],ecx         ; fieldOffset=+0x04
6fda7cbc: 89 84 24 04 08 00 00              mov    DWORD PTR [esp+0x804],eax         ; pLookup=NULL
```

Thus `bit 0x0D` resides at `BYTE [pMonStats2 + 0x04 + (0x0D >> 3)] & (1 << (0x0D & 7))` = **`BYTE [pMonStats2 + 0x05] & 0x20`** (`DWORD [+0x04] & 0x00002000`).

### 3.2 Complete Server Preset-Spawn Chain (`0x6FD01430 → 0x6FD013B0 → 0x6FD012D0 → 0x6FC67CF0 → 0x6FC67E60 → 0x6FC66F70`)

1. **`D2Game:0x6FD01430`** (`ROOM_SpawnPresetUnits`) is the **sole** caller of `D2Common.#10476` (`DUNGEON_GetPresetUnits`, thunk `0x6FC2A664` @ `0x6FD01444`) in `D2Game.dll`. For every preset with `dwType (+0x14) == 1` (`UNIT_MONSTER`) and `(dwFlags (+0x1C) & 1) == 0`, Pass 2 (`0x6FD01536..0x6FD01542`) calls `0x6FD013B0`, which calls `0x6FD012D0` (`0x6FD013DA`).
2. **`D2Game:0x6FD012D0`** branches unconditionally on `dwType == 1` (`0x6FD012E7: dec edx; je 0x6fd01386`) to `0x6FD01392: call 0x6fc67cf0` (`ROOM_SpawnMonsterPreset`). It does **not** fall through to `SUNIT_Create` (`0x6FD01D90`) for `UNIT_MONSTER`.
3. **`D2Game:0x6FC67CF0`** (`ROOM_SpawnMonsterPreset`, all 5 callers in `D2Game.dll`: `0x6FC56856`, `0x6FC5BCF4`, `0x6FC5BD83`, `0x6FC7CFD4`, `0x6FD01392`) routes every direct `MonStats` preset (`0 <= edi < 734` → `ebx = 1` at `0x6FC67D14..0x6FC67D1B`, ignoring only `0x1F2/0x205` `catapult*` and `0x1C5/0x211` L110 NM/H) straight to **`0x6FC67E60: call 0x6fc66f70`**.
4. **`D2Game:0x6FC66F70`** unconditionally calls **`0x6FC213B0(eax=hcIdx, edx=0x0D)`** at **`0x6FC66FC0..0x6FC66FD4`** before any call to `0x6FD0F650` / `MONSTER_Create` (`0x6FD0EF10`), returning `NULL` whenever `bit 0x0D != 0` — regardless of `inTown`, `isSpawn`, or `Populate`:

```asm
; D2Game.dll — ROOM_SpawnMonsterPreset tail (0x6FC67E4F..0x6FC67E6A)
6fc67e4f: 8b 4c 24 24           mov    ecx,DWORD PTR [esp+0x24]
6fc67e53: 8b 44 24 20           mov    eax,DWORD PTR [esp+0x20]
6fc67e57: 51                    push   ecx                         ; dwMode
6fc67e58: 8b 4c 24 20           mov    ecx,DWORD PTR [esp+0x20]
6fc67e5c: 50                    push   eax                         ; nY
6fc67e5d: 51                    push   ecx                         ; nX
6fc67e5e: 56                    push   esi                         ; pRoom1
6fc67e5f: 52                    push   edx                         ; pGame
6fc67e60: e8 0b f1 ff ff        call   0x6fc66f70                  ; edi = nClassId (e.g. 0x95 = 149:chicken)
6fc67e65: 5d                    pop    ebp
6fc67e66: 5b                    pop    ebx
6fc67e67: 5f                    pop    edi
6fc67e68: 5e                    pop    esi
6fc67e69: 59                    pop    ecx
6fc67e6a: c2 10 00              ret    0x10

; D2Game.dll — MONSTER_SpawnPresetOrEvilUrn (0x6FC66F70) @ 0x6FC66FC0..0x6FC66FD4
6fc66fc0: ba 0d 00 00 00        mov    edx,0xd                     ; MonStats2 flag bit 0x0D = critter
6fc66fc5: 8b c7                 mov    eax,edi                     ; nClassId
6fc66fc7: e8 e4 a3 fb ff        call   0x6fc213b0                  ; MONSTATS2_TestFlagBit(eax=id, edx=bit)
6fc66fcc: 85 c0                 test   eax,eax
6fc66fce: 74 07                 je     0x6fc66fd7
6fc66fd0: 5e                    pop    esi
6fc66fd1: 33 c0                 xor    eax,eax                     ; return NULL — reject critter preset!
6fc66fd3: 5d                    pop    ebp
6fc66fd4: c2 14 00              ret    0x14

; D2Game.dll — MONSTATS2_TestFlagBit (0x6FC213B0..0x6FC21410)
6fc213c5: 8b b1 78 0a 00 00     mov    esi,DWORD PTR [ecx+0xa78]   ; pMonStatsTxt
6fc213cb: 69 c0 a8 01 00 00     imul   eax,eax,0x1a8               ; stride 0x1A8
6fc213d1: 0f bf 44 06 18        movsx  eax,WORD PTR [esi+eax*1+0x18] ; wMonStatsEx (149 for chicken)
...
6fc213e2: 8b b1 90 0a 00 00     mov    esi,DWORD PTR [ecx+0xa90]   ; pMonStats2Txt
6fc213e8: 69 c0 34 01 00 00     imul   eax,eax,0x134               ; stride 0x134
6fc213ee: 03 c6                 add    eax,esi
...
6fc213f8: 8b ca                 mov    ecx,edx                     ; 0x0D
6fc213fa: c1 fa 03              sar    edx,0x3                     ; 0x0D >> 3 = 1
6fc213fd: 0f b6 54 02 04        movzx  edx,BYTE PTR [edx+eax*1+0x4]  ; BYTE [pMonStats2 + 0x05] (= 0x70 for 149)
6fc21402: a1 e0 8b d1 6f        mov    eax,ds:0x6fd18be0           ; Fog.gdwBitMasks
6fc21407: 83 e1 07              and    ecx,0x7                     ; 0x0D & 7 = 5
6fc2140a: 8b 04 88              mov    eax,DWORD PTR [eax+ecx*4]   ; 1 << 5 = 0x20
6fc2140d: 23 c2                 and    eax,edx                     ; 0x70 & 0x20 = 0x20 (nonzero!)
6fc2140f: 5e                    pop    esi
6fc21410: c3                    ret
```

### 3.3 Exhaustive `2,077`-DS1 Placement Audit (`LvlPrest.txt` `File1..6` ∪ `LvlSub.txt` `File`)

All **`2,077`** unique DS1 paths (`2,043` from `LvlPrest.txt` + `34` from `LvlSub.txt`, `0` overlap, `0` missing, `0` decode errors, `2,268` total `type=1` presets; `0` cross-act / raw-ID anomalies) were decoded using the repository's `decodeDs1` against `MonPreset.txt` (Act 1: 47 rows, Act 2: 59, Act 3: 39, Act 4: 28, Act 5: 56). The `34` `LvlSub.txt` DS1 files contain only `1` `type=1` preset (`Expansion/Siege/treesandrocksSmall.ds1 @(15,5) id=50 = evilhut`).

- **`149:chicken` — exactly `22` placements** (all `flags = 0`, all rejected by `0x6FC66FC0` because `ms2[149]+0x05 = 0x70`, `bit0D = 1`):

| `LvlPrest` `Def` | `Name` (`Populate`) | DS1 File | `MonPreset` Slot | Count | Exact `(x, y, dwFlags)` Coordinates |
|---:|---|---|---|---:|---|
| `1` | `Act 1 - Town 1` (`1`) | `Act1/Town/TownN1.ds1` | `Act 1[3]` | `4` | `(82,62,0)`, `(138,98,0)`, `(208,57,0)`, `(177,11,0)` |
| `1` | `Act 1 - Town 1` (`1`) | `Act1/Town/TownE1.ds1` | `Act 1[3]` | `5` | `(257,83,0)`, `(202,118,0)`, `(234,59,0)`, `(138,48,0)`, `(97,93,0)` |
| `1` | `Act 1 - Town 1` (`1`) | `Act1/Town/TownS1.ds1` | `Act 1[3]` | `4` | `(192,182,0)`, `(77,172,0)`, `(148,97,0)`, `(213,117,0)` |
| `1` | `Act 1 - Town 1` (`1`) | `Act1/Town/TownW1.ds1` | `Act 1[3]` | `5` | `(42,152,0)`, `(7,72,0)`, `(107,66,0)`, `(120,122,0)`, `(121,153,0)` |
| `863` | `Act 5 - Town` (`0`) | `Expansion/Town/townWest.ds1` | `Act 5[48]` | `4` | `(152,57,0)`, `(156,59,0)`, `(155,60,0)`, `(157,60,0)` |
| **Total** | | **5 DS1 files** | | **22** | *(0 other occurrences; per-`LvlPrest`-slot count is also 22)* |

- **`320:fish`** (`MonPreset: Act 2[28]`, `bit0D = 0`): **`0` placements** across all `2,077` DS1 files.
- **All other 12 critters** (`151, 157, 158, 159, 227, 268, 269, 283, 318, 319, 339, 556`): no `MonPreset.txt` entry, **`0` placements** across all `2,077` DS1 files.

---

## 4. Proof Part 3 — Exhaustive `D2Game.dll` Direct-Constant & Dynamic-Spawn Audit

1. **All `UNIT_MONSTER` creation sites funnel through `MONSTER_Create` (`0x6FD0EF10`)**: Among all `28` direct callers of `SUNIT_Create` (`0x6FD01D90`), only `0x6FD0EF10` (`@0x6FD0F36B`, `mov ecx, 0x1`) allocates `UNIT_MONSTER` (`0x6FD012D0` branches away on `edx == 1` to `0x6FC67CF0`).
2. **28 monster-spawn functions & wrappers (`237` direct call sites) → `0` critter immediate hits**:
   - `MONSTER_Create` (`0x6FD0EF10`: 39), `MONSTER_SpawnAtCoords` (`0x6FD0F450`: 9), `MONSTER_SpawnExact` (`0x6FD0F650`: 42), `MONSTER_SpawnSubClassMinionInRing` (`0x6FD0DF20`: 3), `MONSTER_SpawnMinions` (`0x6FD0E480`: 1), `MONSTER_SpawnRing` (`0x6FD0F940`: 2), `MONSTER_SpawnPresetOrEvilUrn` (`0x6FC66F70`: 1), `ROOM_SpawnMonsterPreset` (`0x6FC67CF0`: 5), `OBJ_SpawnMonsterFromObjectInRings` (`0x6FC8A050`: 3), `OBJ_SpawnChestTrapMonster` (`0x6FC8B7A0`: 4), `D2GAME_SummonPet` (`0x6FCC3610`: 15), `MONSTER_MorphClass` (`0x6FCCFC50`: 3), `MONUMOD_SpawnSuperUniquePack` (`0x6FC451F0`: 1), `D2Common.#10581` (`0x6FC2ADFC`: 8), `D2Common.#10751` (`0x6FC2AC64`: 4), `SUNIT_Create` (`0x6FD01D90`: 28), `SKILLS_ResolveSummonClass` (`0x6FCBEE50`: 20), plus all remaining `0x6FD0EF10` wrappers (`0x6FD0F4B0`: 0, `0x6FD0F510`: 2, `0x6FD0F570`: 4, `0x6FD0F7D0`: 1, `0x6FD0F8B0`: 1, `0x6FD0DDB0`: 21, `0x6FD0E0A0`: 1, `0x6FC671E0`: 1, `0x6FC67450`: 11, `0x6FC446D0`: 1, `0x6FC44950`: 6) — **`0` hits** for all 14 critter IDs (`0x95, 0x97, 0x9D, 0x9E, 0x9F, 0xE3, 0x10C, 0x10D, 0x11B, 0x13E, 0x13F, 0x140, 0x153, 0x22C`).
   - `ROOM_SpawnMonsterPreset` `MonPlace` switch (`0x6FC67E6D..0x6FC68218`): **`0` critter IDs**.
   - `REGPOP_RemapDirectionalMonsterClassId` (`0x6FC66E80`): remaps only `0x13` (`19→20/21`) and `0x3A` (`58→59/60`).
   - `D2Common:0x6FD5B8C7..0x6FD5B96F` (`DRLGPRESET_ParseDS1File`): remaps only `0x129/0x16E` (Act 3) and `0x202/0x219..0x21B` (Act 5) to `UNIT_OBJECT`.
   - `OBJRGN_ResolveMonsterShrineBaseClassId` (`0x6FC2B510`): only `{0xEA, 0x00, 0x05, 0x60, 0xAA, 0x112, 0x17B, 0x17F, 0x183}`.
   - `MonWndr` table (`0x6FD2F3FC` / `0x6FD2F408`, used by `0x6FC67660`): only `{270:rogue2}` (`0` critters).
   - `D2Common.#10581` (`0x6FD6A770`) & `#10751` (`0x6FD6AA00`): `0` critter immediates; every critter has singleton `BaseId == hcIdx, NextInClass == -1`.
3. **Complete classification of EVERY non-`Fog` / non-source-line `push`/`mov` immediate in `D2Game.dll` for `149:chicken` and all four `bit0D=0` critters (`157, 158, 159, 320`)**:

| ID (Hex) | Total `push`/`mov` | Non-Fog/Line Hits | Exact Verified Semantics (0 Monster Spawns) |
|---|---:|---:|---|
| `149:chicken` (`0x95`) | 3 | 1 | `0x6FCAB806`: `push 0x8; push 0x95; call Fog.#10128` (`BITMANIP_WriteBits` writing 8-bit **S2C `0x95` `UpdateSelfStats`** opcode) |
| `157:bird1` (`0x9D`) | 1 | 1 | `0x6FCBEBDD`: `push 0x9d; push ebx; call D2Common.#10910` (stat `157` = **`item_magicarrow`**) |
| `158:bird2` (`0x9E`) | 2 | 1 | `0x6FCCE45B`: `mov edx, 0x9e; mov ecx, ebp; call D2Common.#10708` (skill `158` = **`SkeletonRaise`**) |
| `159:bat` (`0x9F`) | 5 | 5 | `0x6FC2E90C`, `0x6FC3398E`, `0x6FC339A6`, `0x6FC34009`, `0x6FC34021`: `push 0x9f; call D2Common.#10910 / #10887` (stat `159` = **`item_throw_mindamage`**) |
| `320:fish` (`0x140`) | 3 | 2 | `0x6FC28BD5`: `push 0x140; push 0; call HeapAlloc` (CRT 320-byte buffer); `0x6FCC49DA`: `mov eax, 0x140; sub eax, ecx; imul eax, esi; add ecx, 0x64; idiv ecx` (arithmetic `(320−x)·y/(x+100)`) |

*(All remaining `push`/`mov` occurrences are `Fog` assert/alloc source-line numbers paired with `.cpp` strings.)*

---

## 5. Reproducibility

Run against `DEFAULT_NODE_MPQ_DIR` (`$D2_DATA_DIR` / `~/d2-data/`) and the unmodified 1.13c DLLs:
1. **MPQ + 2,077-DS1 check**: Mount `Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq` via `mountNodeArchives(DEFAULT_NODE_MPQ_DIR)`, collect the normalized union of `LvlPrest.txt` `File1..6` (`2,043` unique paths) and `LvlSub.txt` `File` (`34` unique paths), decode all `2,077` with `decodeDs1` (`src/common/formats/ds1.ts`), resolve `type=1` objects via `MonPreset.txt` (0-based per Act 1..5), and verify `149:chicken = 22` placements, all other 13 critters `= 0`, `0` non-`cmon` table references, and `monstats2.bin[id]+0x05 & 0x20` matches Section 1.
2. **Automated unit-test guard**: `tests/oracle/play/report-parity-metrics.test.ts` enforces that `C_client_only_critters` is disjoint from `D1..G`, has `proof` existing on disk, has `0` references in `Levels.txt` (`mon/nmon/umon/smon`), `SuperUniques.txt`, `Skills.txt` (`summon`), and `Hireling.txt` (may only appear in `cmon1..4`), and fails closed if any of the 14 IDs is observed in any real-DLL F3+ trace.
3. **Disassembly**: `objdump -d -M intel` on `samples/d2/{D2Common,D2Game,D2Client}.dll` reproduces every instruction address and byte sequence quoted in Sections 2–4 verbatim.
