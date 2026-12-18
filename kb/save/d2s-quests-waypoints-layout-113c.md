# Diablo II v1.13c `.d2s` Quests (`Woo!`), Waypoints (`WS`), and NPC Intro (`0x7701`) Binary Layout

## 1. Ground Truth Binaries & Offsets

Verified directly against Diablo II: Lord of Destruction v1.13c binaries in `samples/d2/`:
- **`D2Game.dll`** (image base `0x6FC20000`, `.data` VMA `0x6FD1F000` = file offset `0xFF000`)
- **`D2Common.dll`** (image base `0x6FD50000`)
- **`D2Client.dll`** (image base `0x6FAB0000`)
- **`src/netproto/d2s/d2s-reader.ts`** / **`src/netproto/d2s/d2s-writer.ts`** (pure v96 `.d2s` codec)

### 1.1 Relevant `.d2s` v96 (`0x60`) Header Fields (`0x000..0x14E`, 335 bytes)

Verified from `PLAYERSAVE_WriteHeader` (`D2Game.dll` `0x6FD0C470..0x6FD0C7A8`):

| File Offset | Size | Field | 1.13c Binary Detail |
|---|---|---|---|
| `0x00` | 4 | `dwMagic` | `0xAA55AA55` (`0x6FD0C522`) |
| `0x04` | 4 | `dwVersion` | `96` (`0x60`, `0x6FD0C52A`) |
| `0x08` | 4 | `dwFileSize` | Exact file byte length (u32LE) |
| `0x0C` | 4 | `dwChecksum` | Rotating-add checksum with `0x0C..0x0F` zeroed: `csum = (((csum << 1) \| (csum >>> 31)) + byte) >>> 0` |
| `0x10` | 4 | `dwActiveWeapon` | `0` primary / `1` weapon switch (`pClient+0x45C` at `0x6FD0C5CF`) |
| `0x14` | 16 | `szCharName` | Null-terminated ASCII (`1..15` chars; K7 oracle saves use `'Oracle'`) |
| `0x24` | 1 | `bStatusFlags` | Low byte of `u16 [pClient + 0x0A]` (`0x6FD0C53A`): `0x04` Hardcore, `0x08` Dead, `0x20` Expansion (`pGame+0x70`), `0x40` Ladder (`pGame+0x74`) |
| `0x25` | 1 | `bProgression` | High byte of `u16 [pClient + 0x0A]` (`0x6FD0C53A`): acts completed across difficulties (incremented on act-boss kill, e.g., `0x6FC82640` for Andariel) |
| `0x28` | 1 | `bClassId` | `0=Ama, 1=Sor, 2=Nec, 3=Pal, 4=Bar, 5=Dru, 6=Asn` |
| `0x2B` | 1 | `bLevel` | Base `STAT_LEVEL` (`stat 12`, `0x6FD0C565..0x6FD0C573`) |
| `0xA8` | 3 | `bDifficultyLocation[3]` | Per-difficulty `[Normal, NM, Hell]`: active difficulty sets `0x80 \| (actIdx & 0x07)` (`0x6FD0C708..0x6FD0C710`: `0x80` = Normal Act 1, `0x81` = Normal Act 2) |
| `0xAB` | 4 | `dwMapSeed` | `pGame->dwInitSeed (+0x7C)` (`0x6FD0C593..0x6FD0C596`, u32LE; see `kb/save/d2s-map-seed-derivation-113c.md`) |

---

## 2. Quest Block (`Woo!`) — Offset `0x14F`, Size `298` (`0x12A`) Bytes

### 2.1 Binary Layout & Load/Save Routines

Verified from `D2Game.dll` `0x6FD0B560` (reader), `0x6FC730D0` (secondary reader), and `0x6FD0B7B0` (writer):

| Relative Offset | File Offset | Size | Value / Meaning |
|---|---|---|---|
| `+0x00` | `0x14F` | 4 | Magic `'Woo!'` (`57 6F 6F 21`, `0x216F6F57`) |
| `+0x04` | `0x153` | 4 | Version `6` (`u32LE`, checked at `0x6FD0B57E` & `0x6FC73101`) |
| `+0x08` | `0x157` | 2 | Total block size `298` (`0x012A`, `u16LE`, written at `0x6FD0B81F`) |
| `+0x0A` | `0x159` | 96 (`0x60`) | Difficulty `0` (Normal): `48 × u16LE` quest words (`word w` at `0x159 + w * 2`) |
| `+0x6A` | `0x1B9` | 96 (`0x60`) | Difficulty `1` (Nightmare): `48 × u16LE` quest words (`0x1B9 + w * 2`) |
| `+0xCA` | `0x219` | 96 (`0x60`) | Difficulty `2` (Hell): `48 × u16LE` quest words (`0x219 + w * 2`) |

### 2.2 Critical Load-Time Bit Normalization (`D2Common.#10795` @ `0x6FD7D140`)

Both `0x6FD0B560` (at `0x6FD0B5A3..0x6FD0B5A9`) and `0x6FC730D0` (at `0x6FC73132..0x6FC73138`) call `D2Common.#10795` (`QUESTRECORD_CopyBufferToRecord`, VA `0x6FD7D140`) with `wSize = 0x60` and **`bResetSessionBits = 1`**.

Disassembly of `D2Common:0x6FD7D17E..0x6FD7D1C4`:
```asm
6fd7d180: mov esi, 0xe             ; start at bit 14 of word 0
6fd7d185: lea eax, [esi-1]         ; bit 13 (0x2000) of word q
          call Fog.#10120          ; ClearBit(pBuf, q*16 + 13)
6fd7d193: push esi                 ; bit 14 (0x4000) of word q
          call Fog.#10120          ; ClearBit(pBuf, q*16 + 14)
6fd7d19c: lea eax, [esi-0xd]       ; bit 1 (0x0002, QFLAG_REWARDPENDING) of word q
          call Fog.#10119          ; TestBit(pBuf, q*16 + 1)
          test eax, eax
          jz   +0x0c
6fd7d1ac: lea edx, [esi+1]         ; bit 15 (0x8000, QFLAG_COMPLETEDBEFORE) of word q
          call Fog.#10118          ; SetBit(pBuf, q*16 + 15)
6fd7d1b6: add esi, 0x10            ; next quest word
6fd7d1b9: cmp esi, 0x2ae           ; 0x2AE = 42 * 16 + 14 -> words 0..41
          jl   0x6fd7d185
```

**Consequence for `.d2s` authoring & save chaining**:
For every quest word index `q ∈ [0, 41]` loaded from disk:
1. Bit `13` (`0x2000`, `QFLAG_COMPLETEDNOW` / completed in current game) is **cleared**.
2. Bit `14` (`0x4000`, session alert flag) is **cleared**.
3. If bit `1` (`0x0002`, `QFLAG_REWARDPENDING`) is set, bit `15` (`0x8000`, `QFLAG_COMPLETEDBEFORE`) is **set**.
4. Words `42..47` are copied verbatim.

On Save & Exit, `D2Game:0x6FD0B7B0` calls `D2Common.#10579` (`0x6FD7CF40`, `QUESTRECORD_CopyRecordToBuffer`), which copies the 96-byte buffer verbatim back into `Woo!`. Therefore, passing any byte-modified or kernel-exported `.d2s` through original-game write-back (`tools/oracle/author-save.py`) produces a canonical **fixed point** of `0x6FD7D140` — ensuring both real `D2Game.dll` and `D2gsKernelBridge113c` observe byte-identical quest words on load (`S2C 0x28`). For example, writing `word 6 = 0x2001` before write-back normalizes to `word 6 = 0x0001` after `Game.exe` Save & Exit.

### 2.3 Exact Act 1 Quest Word Index Mapping (`D2Game:0x6FD2DBF0` & `D2Client:0x6FBA8188`)

**CRITICAL 1.13c REORDERING**: Internal `.d2s` quest word indices `3, 4, 5` do **NOT** match the Quest Log UI order (`Q3, Q4, Q5`). Verified from `D2Game.dll` `.data` table `0x6FD2DBF0` (`37 × 0x18`, stride `0x18`: `+0x00 pfnInit`, `+0x04 bAct`, `+0x0C bSkipRestore`, `+0x10 dwQuestId`, `+0x14 nQuestStateId`) and `D2Client.dll` `0x6FBA8188` (`QUEST_LOG_DESCRIPTORS`, stride `0x10`):

| `.d2s` Word (`nQuestStateId`) | Normal Offset | `D2Game` `dwQuestId` | `D2Game` `pfnInit` | `bSkipRestore` | `D2Client` UI Slot (`0..5`) | Quest Name & Binary Proof |
|---|---|---|---|---|---|---|
| `0` | `0x159` | `0` | `0x6FC82D90` | `1` | *(prologue)* | **Act 1 Prologue (Warriv Intro)** (`0x6FC82410`/`0x6FC82490`) |
| `1` | `0x15B` | `1` | `0x6FC85990` | `0` | `0` (**A1Q1**) | **Den of Evil** (Akara reward `0x6FC85260`, `wScrollId=0x4C`; linked respec word `+0xE4 = 0x29` = Word `41`) |
| `2` | `0x15D` | `2` | `0x6FC89130` | `0` | `1` (**A1Q2**) | **Sisters' Burial Grounds** (Blood Raven kill `0x6FC85620`, Kashya reward `0x6FC88920`) |
| `3` | `0x15F` | `3` | `0x6FC87210` | `0` | **`4` (A1Q5!)** | **Tools of the Trade** (Horadric Malus `'hdm '` `0x206D6468`, Charsi `0x9A` `0x6FC87000`, Imbue check `k2-w16b1-113c.ts:2490` tests word `3` bit `1`) |
| `4` | `0x161` | `4` | `0x6FC887D0` | `0` | **`2` (A1Q3!)** | **The Search for Cain** (Inifuss Tree `0x6FC85B40` `'bks '`/`'bkd '`, Akara/Cain `0x6FC86CE0`, Cairn Stones/Tristram) |
| `5` | `0x163` | `5` | `0x6FC89200` | `0` | **`3` (A1Q4!)** | **The Forgotten Tower** (Moldy Tome `0x6FC84430` `wMsgIdx=0x7F`, Countess kill `0x6FC88B90` asserting `Act1Q5.cpp`, `Objects.txt 371` Tower Chest `0x6FC85E90`) |
| `6` | `0x165` | `6` | `0x6FC88060` | `0` | `5` (**A1Q6**) | **Sisters to the Slaughter** (Andariel kill `0x6FC87E00` -> `0x6FC82640` sets bits `1` + `13`; Warriv `wMsgIdx=0xB7` `0x6FC83F90` clears bit `1` & sets bit `0`; Warriv Go East `C2S 0x38` tests word `6` bit `0`) |
| `7` | `0x167` | *(inter-act)* | *(Act 2 travel)* | — | *(hidden)* | **Act 2 Unlocked / Travelled East** (`0x0001` required with Word `6` bit `0` by `D2Game:0x6FD0BB00` to spawn directly in Act 2) |
| `29` (`0x1D`) | `0x193` | `25` (`0x19`) | `0x6FC82FA0` | `1` | *(hidden)* | **Act 1 Cain Town Intro** (`bSkipRestore = 1`) |
| `41` (`0x29`) | `0x1AB` | `30` (`0x1E`) | `0x6FC82FA0` | `0` | *(hidden)* | **Akara Respec** (granted by `0x6FC85260`: sets bits `1` + `13` on A1Q1 completion; consumed via Akara `C2S 0x38` `k2-w16b1-113c.ts:2556`: clears bit `1`, sets bit `0`) |

### 2.4 Act 1 Quest Bit Flags (`QFLAG_*`, 16-bit Word)

Verified across `k2-w3b6-113c.ts`, `k2-w8b1-113c.ts`, `k2-w14b1-113c.ts`, `k2-w16b1-113c.ts`, and `quests-join-113c.ts`:

| Bit | Hex Mask | Canonical Meaning | Act 1 Usage Examples |
|---|---|---|---|
| `0` | `0x0001` | `QFLAG_REWARDGRANTED` | Quest fully completed & reward claimed (Akara `+1` skill, Kashya rogue merc, Charsi Imbue used, Akara ring, Countess killed, Warriv Go East enabled); marks quest inactive on join (`0x6FC55090`) |
| `1` | `0x0002` | `QFLAG_REWARDPENDING` | Objective met, return to NPC (Den cleared -> Akara `0x4C`; Blood Raven killed -> Kashya; Malus returned -> Charsi Imbue ready; Cain rescued -> Akara ring `0x76`; Andariel killed -> Warriv `0xB7`; Word `41` respec available) |
| `2` | `0x0004` | `QFLAG_STARTED` | Quest started / NPC intro heard (`bLastState = 2`) |
| `3` | `0x0008` | `QFLAG_LEAVETOWN` | Stage 2 progression (left town / mid-quest step) |
| `4` | `0x0010` | `QFLAG_ENTERAREA` | Stage 3 progression (entered Den of Evil, Burial Grounds, Cairn Stones, Tower, Catacombs) |
| `5` | `0x0020` | `QFLAG_CUSTOM1` | A1Q4 Forgotten Tower cellar stage |
| `6` | `0x0040` | `QFLAG_CUSTOM2` | A1Q4 Forgotten Tower Level 5 stage |
| `10` | `0x0400` | `QFLAG_CUSTOM6` | Cow King killed flag (Word `4` in 1.13c) |
| `12` | `0x1000` | `QFLAG_UPDATEQUESTLOG` | Quest log tab animation / update pending |
| `13` | `0x2000` | `QFLAG_COMPLETEDNOW` | Completed in current game session (**cleared on `.d2s` load** by `D2Common:0x6FD7D140`) |
| `14` | `0x4000` | `QFLAG_COMPLETEDBEFORE_ALERT` | Session alert bit (**cleared on `.d2s` load** by `D2Common:0x6FD7D140`) |
| `15` | `0x8000` | `QFLAG_COMPLETEDBEFORE` | Previously completed / cannot repeat in game (set on load if bit `1` set; marks quest inactive on join in `0x6FC55090`) |

---

## 3. Waypoint Block (`WS`) — Offset `0x279`, Size `80` (`0x50`) Bytes

### 3.1 Binary Layout & Load/Save Routines

Verified from `D2Game.dll` `0x6FD0B4E0` / `0x6FC73040` (readers), `0x6FD0B700` (writer), and `D2Common.dll` `0x6FDB7D60` (`#10979`) / `0x6FDB7D00` (`#10027` `WAYPOINT_CopyAndValidateWaypointData`):

| Relative Offset | File Offset | Size | Value / Meaning |
|---|---|---|---|
| `+0x00` | `0x279` | 2 | Magic `'WS'` (`57 53`, `u16LE = 0x5357`) |
| `+0x02` | `0x27B` | 4 | Version `1` (`u32LE`, written at `0x6FD0B754`) |
| `+0x06` | `0x27F` | 2 | Total block size `80` (`0x0050`, `u16LE`, written at `0x6FD0B75C`) |
| `+0x08` | `0x281` | 24 (`0x18`) | Difficulty `0` (Normal) waypoint slot |
| `+0x20` | `0x299` | 24 (`0x18`) | Difficulty `1` (Nightmare) waypoint slot |
| `+0x38` | `0x2B1` | 24 (`0x18`) | Difficulty `2` (Hell) waypoint slot |

Each 24-byte (`0x18`) per-difficulty slot contains:
- **`+0x00..+0x01`** (`2B`): `D2WaypointDataStrc` header magic `0x02, 0x01` (`u16LE = 0x0102`). Loaders (`0x6FD0B514`, `0x6FC73085`, `0x6FDB7D81`) accept `0x0102`, `0x0101`, or `0x0000` (upgrading the latter two to `0x0102`), and assert `Waypoint.cpp:0x113` on any other value.
- **`+0x02..+0x0F`** (`14B`): Waypoint bitmask (112 bits; 39 used in 1.13c, bytes `+0x02..+0x06` active, `+0x07..+0x0F` zero). Together with the 2-byte magic this forms the 16-byte (`0x10`) in-memory `D2WaypointDataStrc` pointed to by `PlayerData+0x1C + diff*4`.
- **`+0x10..+0x17`** (`8B`): Trailing zero padding in `.d2s` (not copied into the 16-byte in-memory struct).

### 3.2 Bit Indexing (`D2Common:0x6FDE9C58`)

Verified from `D2Common.dll` `.data` table `gwWaypointTable` (`0x6FDE9C58`, `gdwWaypointTableCount = 0x70` at `0x6FDE9E18`), `WAYPOINT_GetWaypointNoFromLevelId` (`0x6FDB7E50`, reads `LevelsTxt+0xE4`), `WAYPOINT_ActivateWaypoint` (`0x6FDB7C20`), and `WAYPOINT_GetWaypointState` (`0x6FDB7C90`):

- Entry `wpIdx ∈ [0, 38]` stores `{ wordIdx = 1 + (wpIdx >> 4), bitMask = 1 << (wpIdx & 15) }`.
- In byte coordinates inside `D2WaypointDataStrc`:
  - `byteOffset = 2 + (wpIdx >> 3)` (file offset `0x283 + diff * 24 + (wpIdx >> 3)`)
  - `bitMask = 1 << (wpIdx & 7)`

### 3.3 Complete 1.13c 39-Waypoint Table (`WAYPOINT_AREA_IDS_113C`)

| `wpIdx` | Act | `Levels.txt` Area ID | Level Name | Normal `.d2s` Byte (`D2WaypointData` Off) | Bit / Mask |
|---|---|---|---|---|---|
| **`0`** | **Act 1** | **`1`** | **Rogue Encampment** | **`0x283` (`+0x02`)** | **bit `0` (`0x01`)** |
| **`1`** | **Act 1** | **`3`** | **Cold Plains** | **`0x283` (`+0x02`)** | **bit `1` (`0x02`)** |
| **`2`** | **Act 1** | **`4`** | **Stony Field** | **`0x283` (`+0x02`)** | **bit `2` (`0x04`)** |
| **`3`** | **Act 1** | **`5`** | **Dark Wood** | **`0x283` (`+0x02`)** | **bit `3` (`0x08`)** |
| **`4`** | **Act 1** | **`6`** | **Black Marsh** | **`0x283` (`+0x02`)** | **bit `4` (`0x10`)** |
| **`5`** | **Act 1** | **`27`** | **Outer Cloister** | **`0x283` (`+0x02`)** | **bit `5` (`0x20`)** |
| **`6`** | **Act 1** | **`29`** | **Jail Level 1** | **`0x283` (`+0x02`)** | **bit `6` (`0x40`)** |
| **`7`** | **Act 1** | **`32`** | **Inner Cloister** | **`0x283` (`+0x02`)** | **bit `7` (`0x80`)** |
| **`8`** | **Act 1** | **`35`** | **Catacombs Level 2** | **`0x284` (`+0x03`)** | **bit `0` (`0x01`)** |
| `9` | Act 2 | `40` | Lut Gholein | `0x284` (`+0x03`) | bit `1` (`0x02`) |
| `10` | Act 2 | `48` | Sewers Level 2 | `0x284` (`+0x03`) | bit `2` (`0x04`) |
| `11` | Act 2 | `42` | Dry Hills | `0x284` (`+0x03`) | bit `3` (`0x08`) |
| `12` | Act 2 | `57` | Halls of the Dead Level 2 | `0x284` (`+0x03`) | bit `4` (`0x10`) |
| `13` | Act 2 | `43` | Far Oasis | `0x284` (`+0x03`) | bit `5` (`0x20`) |
| `14` | Act 2 | `44` | Lost City | `0x284` (`+0x03`) | bit `6` (`0x40`) |
| `15` | Act 2 | `52` | Palace Cellar Level 1 | `0x284` (`+0x03`) | bit `7` (`0x80`) |
| `16` | Act 2 | `74` | Arcane Sanctuary | `0x285` (`+0x04`) | bit `0` (`0x01`) |
| `17` | Act 2 | `46` | Canyon of the Magi | `0x285` (`+0x04`) | bit `1` (`0x02`) |
| `18` | Act 3 | `75` | Kurast Docktown | `0x285` (`+0x04`) | bit `2` (`0x04`) |
| `19` | Act 3 | `76` | Spider Forest | `0x285` (`+0x04`) | bit `3` (`0x08`) |
| `20` | Act 3 | `77` | Great Marsh | `0x285` (`+0x04`) | bit `4` (`0x10`) |
| `21` | Act 3 | `78` | Flayer Jungle | `0x285` (`+0x04`) | bit `5` (`0x20`) |
| `22` | Act 3 | `79` | Lower Kurast | `0x285` (`+0x04`) | bit `6` (`0x40`) |
| `23` | Act 3 | `80` | Kurast Bazaar | `0x285` (`+0x04`) | bit `7` (`0x80`) |
| `24` | Act 3 | `81` | Upper Kurast | `0x286` (`+0x05`) | bit `0` (`0x01`) |
| `25` | Act 3 | `83` | Travincal | `0x286` (`+0x05`) | bit `1` (`0x02`) |
| `26` | Act 3 | `101` | Durance of Hate Level 2 | `0x286` (`+0x05`) | bit `2` (`0x04`) |
| `27` | Act 4 | `103` | The Pandemonium Fortress | `0x286` (`+0x05`) | bit `3` (`0x08`) |
| `28` | Act 4 | `106` | City of the Damned | `0x286` (`+0x05`) | bit `4` (`0x10`) |
| `29` | Act 4 | `107` | River of Flame | `0x286` (`+0x05`) | bit `5` (`0x20`) |
| `30` | Act 5 | `109` | Harrogath | `0x286` (`+0x05`) | bit `6` (`0x40`) |
| `31` | Act 5 | `111` | Rigid Highlands | `0x286` (`+0x05`) | bit `7` (`0x80`) |
| `32` | Act 5 | `112` | Arreat Plateau | `0x287` (`+0x06`) | bit `0` (`0x01`) |
| `33` | Act 5 | `113` | Crystalized Cavern Level 1 | `0x287` (`+0x06`) | bit `1` (`0x02`) |
| `34` | Act 5 | `115` | Crystalized Cavern Level 2 | `0x287` (`+0x06`) | bit `2` (`0x04`) |
| `35` | Act 5 | `123` | Halls of Death's Calling (Halls of Pain) | `0x287` (`+0x06`) | bit `3` (`0x08`) |
| `36` | Act 5 | `117` | Tundra Wastelands | `0x287` (`+0x06`) | bit `4` (`0x10`) |
| `37` | Act 5 | `118` | Glacial Caves Level 1 | `0x287` (`+0x06`) | bit `5` (`0x20`) |
| `38` | Act 5 | `129` | The Worldstone Keep Level 2 | `0x287` (`+0x06`) | bit `6` (`0x40`) |

---

## 4. NPC Intro Block (`0x01 0x77`) — Offset `0x2C9`, Size `52` (`0x34`) Bytes

Verified from `D2Game.dll` `0x6FD0B440` (reader) and `0x6FD0B610` (writer):

| Relative Offset | File Offset | Size | In-Memory Source (`PlayerData`) |
|---|---|---|---|
| `+0x00` | `0x2C9` | 2 | Magic `0x01, 0x77` (`u16LE = 0x7701`) |
| `+0x02` | `0x2CB` | 2 | Block size `52` (`u16LE = 0x0034`) |
| `+0x04` | `0x2CD` | 8 | Normal `pNpcIntro[0]->pIntroFlags->pBuffer` (`PlayerData+0x60 -> *[0] -> *[0]`) |
| `+0x0C` | `0x2D5` | 8 | Nightmare `pNpcIntro[1]->pIntroFlags->pBuffer` (`PlayerData+0x64 -> *[0] -> *[0]`) |
| `+0x14` | `0x2DD` | 8 | Hell `pNpcIntro[2]->pIntroFlags->pBuffer` (`PlayerData+0x68 -> *[0] -> *[0]`) |
| `+0x1C` | `0x2E5` | 8 | Normal `pNpcIntro[0]->pWelcomeFlags->pBuffer` (`PlayerData+0x60 -> *[1] -> *[0]`) |
| `+0x24` | `0x2ED` | 8 | Nightmare `pNpcIntro[1]->pWelcomeFlags->pBuffer` (`PlayerData+0x64 -> *[1] -> *[0]`) |
| `+0x2C` | `0x2F5` | 8 | Hell `pNpcIntro[2]->pWelcomeFlags->pBuffer` (`PlayerData+0x68 -> *[1] -> *[0]`) |

---

## 5. Headless Real-DLL Verification Protocol (F3+ Active Frame)

In `tools/oracle/hook/d2oracle.c` (`s2c_record` line 107, `on_pre_frame` line 680), `g_s2c_active` is `0` during Frames 0–2 client join, so join-time `S2C 0x28` / `0x29` / `0x5E` are not recorded in `trace.ndjson`, and `S2C 0x63` (`WaypointMenu`) is only sent on object interaction.

To verify that real `D2Game.dll` (`tools/oracle/run-headless-oracle.sh`) loads a prerequisite `.d2s` with exact quest and waypoint fidelity, verification scenarios send F3+ active C2S packets:
1. **`C2S 0x40` (`RequestQuestLog`, `[0x40]`)**: triggers `D2Game:0x6FCEBD30 -> 0x6FC55640`, emitting `S2C 0x28` (103B: `updateType = 6`, `unitId = 0`, 96B player quest words) and `S2C 0x52` (42B status bytes) in `trace.ndjson`.
2. **Walk to Town Waypoint + `C2S 0x13` (`InteractWithEntity`, `[0x13, u32 2, u32 wpUnitId]`)**: triggers `D2Game` waypoint object operate (`Objects.txt 119` Rogue Encampment Waypoint), emitting `S2C 0x63` (21B: `[0x63, u32 unitId, 0x02, 0x01, ...14B bitmask]`) in `trace.ndjson`.
3. **Item Load Check (`t4` rows in `trace.ndjson`)**: verifies any added inventory or equipped item codes (e.g., `cap`, quality `2`) are deserialized cleanly by `D2Game:0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`).
4. **Lockstep Parity**: replays the identical C2S input sequence on `LocalKernelD2gsAdapter113c` and asserts zero S2C packet divergence (`compareOracleWithRecording`) and zero unit-state divergence across F3..N.
