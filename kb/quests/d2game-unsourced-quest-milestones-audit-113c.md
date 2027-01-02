# Diablo II v1.13c Exhaustive Audit of the `18` `UNSOURCED_QUEST_MILESTONE_IDS`

Ground truth: `samples/d2/D2Game.dll` v1.13c (`ImageBase 0x6FC20000`, disassembled via `objdump -d -M intel samples/d2/D2Game.dll`), cross-checked empirically against all committed zero-divergence K8 `.dll-trace.ndjson.gz` play recordings (`S2C 0x28` / `0x29` / `0x5D`).
Tracking issue: `#2102` (`[K9-8]`).

---

## 1. Methodology: Exhaustive 391-Site `QUESTRECORD` Write Scan

Every quest-word bit write in `D2Game.dll` goes through the `D2Common` import thunks:
- `0x6FC2A57A`: `QUESTRECORD_SetQuestState(pQuestRecord, wordIdx, bitIdx)` — **345** call sites across all of `D2Game.dll` `.text` (`376,936` instructions).
- `0x6FC2A586`: `QUESTRECORD_ResetQuestState(pQuestRecord, wordIdx, bitIdx)` — **46** call sites across all of `D2Game.dll` `.text`.

Every one of the `391` call sites (both static `push <wordIdx>` and dynamic `[pQuest+0xE0]` / register-passed `wordIdx`) plus the complete callback table of all `10` quest init functions in `D2Game.dll@0x6FD2DBE8` was disassembled and cross-referenced against the committed zero-divergence K8 traces.

### Summary Verdict (`18` Audited -> `2` Migrated to Sourced Bitmasks, `16` Proven No-Direct-Bit)

| # | Milestone ID | Word | Previous Mask | Verdict | Grounded Mask / Proof Summary |
|---:|---|---:|---|---|---|
| 1 | `a2q2-acquire-cube` | `w10` (`0x0A`) | `0x0010` | **Keep Unsourced** | `0x6FCE5F30` (`'box '`) writes no `w10` bit (`S2C 0x5D` only); `w10` bit 4 is Cain speech `0x150`/`0x153` (`0x6FCE7E2D`/`0x6FCE7E8D`). |
| 2 | `a2q2-acquire-staff` | `w10` (`0x0A`) | `0x0020` | **Keep Unsourced** | `0x6FCE5F30` (`'msf '`) writes no `w10` bit (`S2C 0x5D` only); `w10` bit 5 is Cain speech `0x151`/`0x153` (`0x6FCE7E31`/`0x6FCE7EA1`). |
| 3 | `a2q2-acquire-amulet` | `w10` (`0x0A`) | `0x0040` | **Keep Unsourced** | `0x6FCE5F30` (`'vip '`) writes no `w10` bit (`S2C 0x5D` only); `w10` bit 6 is Cain speech `0x152`/`0x153` (`0x6FCE7E35`/`0x6FCE7E97`). |
| 4 | **`a2q2-transmute-staff`** | **`w10` (`0x0A`)** | `0x0400` | **MIGRATE (`source: 'kb'`)** | **Mask `0x0800` (`w10` bit 11)!** Cube transmute `0x6FC92D29` (`'hst '`) -> `0x6FC92D3E` -> `0x6FCE6CA0` -> `0x6FCE6D08` calls `SetQuestState(pRec, 0x0A, 0x0B)`. Verified empirically in `a2g5-a2q2-a2q6-true-tomb-duriel-act3`: `0x28: 0x0000 -> 0x0800 -> 0x2801`. |
| 5 | **`a2q4-drognan-jerhyn`** | **`w12` (`0x0C`)** | `0x0004` | **MIGRATE (`source: 'kb'`)** | **Mask `0x000C` (`w12` bits 2 + 3)!** `0x6FCE85A0`: Drognan (`0xB1`) scroll `0x175` (`0x6FCE8889 -> 0x6FCE5D10 -> 0x6FCE35B9`) sets `w12` bit 2 (`0x0004`); Jerhyn (`0xC9`) scroll `0x179` (`0x6FCE88C9 -> 0x6FCE35CF`) sets `w12` bit 3 (`0x0008`). Verified empirically in `a2g3-a2q4-harem-palace-arcane`: `0x28: 0x0000 -> 0x0004 -> 0x000C -> 0x01BC`. |
| 6 | `a3q1-meshif-bird` | `w20` (`0x14`) | `0x0010` | **Keep Unsourced** | Meshif (`0x108`) scroll `0x211` (`0x6FD08E1E..0x6FD08EA0`) trades `'j34 '` -> `'g34 '` without calling `SetQuestState`. `w20` bit 4 is Cain (`0xF5`) speech `0x213` (`0x6FD08C26`). |
| 7 | `a3q3-eye` | `w18` (`0x12`) | `0x0008` | **Keep Unsourced** | `0x6FD06190` (`'qey '`) updates per-game state only (0 `SetQuestState` calls). `w18` bits 2..7 are Cain (`0xF5`) speeches `0x21F..0x224` (`0x6FD07940..0x6FD079EB`). |
| 8 | `a3q3-brain` | `w18` (`0x12`) | `0x0010` | **Keep Unsourced** | Same as `a3q3-eye` (`0x6FD06190`, `'qbr '`). |
| 9 | `a3q3-heart` | `w18` (`0x12`) | `0x0020` | **Keep Unsourced** | Same as `a3q3-eye` (`0x6FD06190`, `'qhr '`). |
| 10 | `a3q3-flail-and-transmute` | `w18` (`0x12`) | `0x0080` | **Keep Unsourced** | Unlike `'hst '`, Cube transmute `'qf2 '` (`0x6FC92D49 -> 0x6FD04900..0x6FD0497A`) ONLY updates `pQuestData+0x10..+0x20` item counts and makes 0 `SetQuestState` calls. |
| 11 | `a3q4-acquire-tome` | `w17` (`0x11`) | `0x0004` | **Keep Unsourced** | Tome pickup `0x6FD07AF0` (`'bbb '`) sets per-game `bLastState=2`, `fState=4`, sends `S2C 0x5D` (0 `SetQuestState` calls). `w17` bit 2 (`0x6FD05370 -> 0x6FD053D5`) is called ONLY by Alkor optional intro `0x225` (`0x6FD09078`) and leaving `L75` town after intro (`0x6FD07CA6`); trace `a3g3-a3q4-lam-esens-tome` stays `w17 = 0x0000` until turn-in (`0x2003`). |
| 12 | `a4q2-kill-hephasto` | `w27` (`0x1B`) | `0x0004` | **Keep Unsourced** | MonsterKilled `0x6FCDA810..0x6FCDA84C` drops `'hfh '` and increments `[pQuestData+0x10]` (0 `SetQuestState` calls). `w27` bits 2/5/3 (`0x6FCD8E80`) are called ONLY by Cain (`0xF6`) optional intro deactivate (`0x6FCD9E33`) and leaving `L103` town (`0x6FCDA25F`); trace `a4g1-a4q2-hellforge` stays `w27 = 0x0000` until Hellforge smash (`0x2002`). |
| 13 | `a4q2-place-soulstone` | `w27` (`0x1B`) | `0x0008` | **Keep Unsourced** | Hellforge `OperateFn 49` (`0x6FCDB8D0`, mode 0 branch `0x6FCDBAF8..0x6FCDBB84`) consumes `'mss '`, sets mode `0->1`, and sends `S2C 0x5D` (`0x6FCD9970`) with 0 `SetQuestState` calls. |
| 14 | `a4q3-open-seals-bosses` | `w26` (`0x1A`) | `0x0004` | **Keep Unsourced** | Seal `OperateFn 52` (`0x6FCDBF30..0x6FCDC02E`, invoked by `54..56` `0x6FCDC4A0..0x6FCDC5E0`) updates per-game seal flags `+0x0C..+0x10` and spawns Diablo (0 `SetQuestState` calls). `w26` bits 2/3/4 (`0x6FCD9290`) fire ONLY on Tyrael optional intro `0x2A9` (`0x6FCDB2B3`), leaving `L103` (`0x6FCDA407`), or entering `L108` (`0x6FCDA45F`, BEFORE any seal opens). |
| 15 | `a5q3-find-anya` | `w37` (`0x25`) | `0x0010` | **Keep Unsourced** | Frozen Anya `OperateFn 67` (`0x6FC7CD50..0x6FC7CDF1`) + scroll `0x4EA3` (`0x6FC7FAC5..0x6FC7FB2B`) set per-game `fState=4`, `bLastState=3`, and send `S2C 0x5D 21 00 03` (0 `SetQuestState` calls). `w37` bit 2/3 (`0x6FC78110`) fires on Malah intro `0x4E94` (`0x6FC7F66D`) or entering `L113`/`L114` (`0x6FC7F486`, BEFORE finding Anya); `w37` bit 4 is never written anywhere in `D2Game.dll`. |
| 16 | `a5q3-malah-potion` | `w37` (`0x25`) | `0x0020` | **Keep Unsourced** | Malah scroll `0x4E9F` (`0x6FC7F692..0x6FC7F720`) grants `'ice '` (`0x6FC56470`) and sends `S2C 0x5D` (0 `SetQuestState` calls); `w37` bit 5 is never written anywhere in `D2Game.dll`. |
| 17 | `a5q5-wake-ancients` | `w39` (`0x27`) | `0x0010` | **Keep Unsourced** | Altar `OperateFn 65` (`0x6FC7D0A0`) + scroll `0x4E22` (`0x6FC7F288..0x6FC7F30D`) awaken statues via `0x6FC7E560` and send `S2C 0x5D` (`0x6FC78F90`) with 0 `SetQuestState` calls. `w39` bit 4 (`0x0010`) is set ONLY by message `0x4EC9` (`0x6FC7F32D..0x6FC7F34C`). |
| 18 | `a5q6-clear-throne-waves` | `w40` (`0x28`) | `0x0004` | **Keep Unsourced** | Throne wave kills and Baal retreat (`Obj 563`) make 0 `SetQuestState` calls. `w40` bits 2/3 (`0x6FC77320`) are called ONLY by quest activation `0x6FC7999B`, leaving Harrogath (`0x6FC7AA7D`), and entering `L131`/`L132` (`0x6FC7AAC7`, BEFORE waves spawn). Empirically in `a5g5-a5q6-baal-endgame`, `w40` remains `0x0000` through all 5 waves until Baal dies (`0x2001`). |

---

## 2. Verbatim Disassembly Proofs for the `2` Migrated Milestones

### 2.1 `a2q2-transmute-staff` -> `w10` (`0x0A`) Bit `11` (`0x0800`)

Quest init `0x6FCE7ED0` (`id = 0x08`, `word = 0x0A`).
Inside Horadric Cube transmute completion (`0x6FC92D23..0x6FC92D47`):

```asm
6fc92d23: mov    eax,DWORD PTR [eax+0x80]         ; pItemsTxt->dwCode
6fc92d29: cmp    eax,0x20747368                   ; 'hst ' (Horadric Staff)
6fc92d2e: jne    0x6fc92d49
6fc92d30: mov    edi,DWORD PTR [esp+0x12c]        ; pPlayer
6fc92d37: mov    ebx,DWORD PTR [esp+0x128]        ; pGame
6fc92d3e: call   0x6fce6ca0                       ; ACT2Q2_OnTransmuteHoradricStaff
```

Inside `0x6FCE6CA0`:

```asm
6fce6ced: push   edi
6fce6cee: call   0x6fc2a4c0                       ; UNITS_GetPlayerData
6fce6cf3: movzx  ecx,BYTE PTR [ebx+0x6d]          ; pGame->nDifficulty
6fce6cf7: mov    esi,DWORD PTR [eax+ecx*4+0x10]   ; pPlayerQuestRecord[diff]
6fce6cfb: push   ebx
6fce6cfc: mov    eax,edi
6fce6cfe: call   0x6fc54c00                       ; sync quest flags
6fce6d03: push   0xb                              ; bit 11 (0x0800)
6fce6d05: push   0xa                              ; word 10 (0x0A)
6fce6d07: push   esi
6fce6d08: call   0x6fc2a57a                       ; QUESTRECORD_SetQuestState(pRec, 10, 11)
```

Empirical verification on `a2g5-a2q2-a2q6-true-tomb-duriel-act3.dll-trace.ndjson.gz`:
`S2C 0x28` word 10 transitions `0x0000 -> 0x0800` (immediately upon transmuting `msf + vip -> hst`) `-> 0x2801` (upon inserting `hst` into `Obj 152` Horadric Orifice).

### 2.2 `a2q4-drognan-jerhyn` -> `w12` (`0x0C`) Bits `2 | 3` (`0x000C`)

Quest init `0x6FCE9400` (`id = 0x0A`, `word = 0x0C`), ScrollMessage callback `0x6FCE85A0` (`+0xCC`), Sync callback `0x6FCE3550`:

```asm
; Drognan (0xB1 = 177) scroll 0x175 -> fState = 2 -> 0x6FCE5D10 -> 0x6FCE3550
6fce8882: cmp    cx,0xb1
6fce8887: jne    0x6fce88c2
6fce8889: cmp    ax,0x175
6fce888d: jne    0x6fce8921
6fce8893: mov    eax,0x2
6fce8898: mov    esi,edi
6fce889a: call   0x6fc55eb0                       ; QUESTS_StateDebug(pQuest, 2) -> fState = 2
6fce889f: push   edi
6fce88a0: mov    eax,ebx
6fce88a2: mov    BYTE PTR [ebx+0x4],0x1
6fce88a6: call   0x6fce5d10                       ; iterates players calling 0x6FCE3550 at 0x6FCE5D34

; Jerhyn (0xC9 = 201) scroll 0x179 -> fState = 3 -> 0x6FCE3550
6fce88c2: cmp    cx,0xc9
6fce88c7: jne    0x6fce8921
6fce88c9: cmp    ax,0x179
6fce88cd: jne    0x6fce8921
6fce88cf: mov    eax,0x3
6fce88d4: mov    esi,edi
6fce88d6: call   0x6fc55eb0                       ; QUESTS_StateDebug(pQuest, 3) -> fState = 3
...
6fce8915: mov    ebx,0x6fce3550
6fce891c: call   0x6fcffcc0                       ; iterates players calling 0x6FCE3550
```

Inside `0x6FCE3550` (`ACT2Q4_UnitIterate_SyncQuestProgress`):

```asm
6fce35ac: mov    cl,BYTE PTR [eax+0xc]            ; pQuest->fState
6fce35af: cmp    cl,0x2
6fce35b2: jne    0x6fce35c5
6fce35b4: push   0x2                              ; bit 2 (0x0004)
6fce35b6: push   0xc                              ; word 12
6fce35b8: push   edi
6fce35b9: call   0x6fc2a57a                       ; SetQuestState(pRec, 12, 2)
...
6fce35c5: cmp    cl,0x3
6fce35c8: jne    0x6fce35db
6fce35ca: push   0x3                              ; bit 3 (0x0008)
6fce35cc: push   0xc                              ; word 12
6fce35ce: push   edi
6fce35cf: call   0x6fc2a57a                       ; SetQuestState(pRec, 12, 3)
```

Empirical verification on `a2g3-a2q4-harem-palace-arcane.dll-trace.ndjson.gz`:
`S2C 0x28` word 12 transitions `0x0000 -> 0x0004` (Drognan `0x175`) `-> 0x000C` (Jerhyn `0x179`, bits `2 | 3`) `-> 0x01BC` (Harem/Arcane entry, preserving bits `2 | 3`).

---

## 3. Exhaustive Callback-Table Proofs for the `16` Unsourced (No-Direct-Bit) Milestones

### 3.1 `A2Q2` (`w10 = 0x0A`, Init `0x6FCE7ED0`): `a2q2-acquire-{cube,staff,amulet}`
- Registered callbacks: `0xAC=0x6FCE3EC0`, `0xB0=0x6FCE5F30` (ItemPickedUp), `0xB4=0x6FCE3E10`, `0xC0=0x6FCE2450`, `0xC4=0x6FCE23C0`, `0xC8=0x6FCE3EB0`, `0xCC=0x6FCE7DC0` (ScrollMessage), `0xD4=0x6FCE3A80`, `0xD8=0x6FCE39B0`, `0xE8=0x6FCE3BD0`, `0xEC=0x6FCE5440`.
- All `24` `SetQuestState`/`ResetQuestState` sites for `w10` in `D2Game.dll`:
  - `0x6FC56890` (`0x6FC569BB`, `0x6FC569C5`): Act 2 -> Act 3 sail auto-completion (`bits 0, 13`).
  - `0x6FCE2900` / `0x6FCE29C0`: clear bit `9`.
  - `0x6FCE3A80` / `0x6FCE3E10`: clear bits `4, 5, 6` on join/drop.
  - `0x6FCE6CA0` (`0x6FCE6D08`): **set bit `11` (`0x0800`) on Horadric Staff transmute** (migrated above!).
  - `0x6FCE7D00` (`0x6FCE7D4B..0x6FCE7D55` orifice completion `bits 0, 13`; `0x6FCE7DC0` Cain `0xF4` speeches `0x14F..0x153` setting bits `3, 4, 5, 6, 10`).
  - `0x6FCE9CB0`: orifice completion `bits 0, 13`.
- Item pickup `0x6FCE5F30` checks `'vip '` (`0x6FCE5FAF`), `'box '` (`0x6FCE5FC1`), `'msf '` (`0x6FCE5FD3`), updates `pQuest->bLastState` (`+0x0B`), and sends `S2C 0x5D` (`0x6FC554F0` at `0x6FCE6000`) — **0 `SetQuestState` calls**.

### 3.2 `A3Q1` (`w20 = 0x14`, Init `0x6FD092D0`): `a3q1-meshif-bird`
- All `10` `SetQuestState`/`ResetQuestState` sites for `w20` in `D2Game.dll`:
  - `0x6FCF9BF0` (`0x6FCF9EE2`): clear bit `5` on drinking Potion of Life (`xyz`).
  - `0x6FD07640` (`0x6FD07734`): set bit `6` on picking up Jade Figurine (`j34`).
  - `0x6FD08B60`: Cain (`0xF5`) `0x20F` -> bit `2` (`0x6FD08BC3`), Cain `0x213` -> bit `4` (`0x6FD08C26`), Alkor (`0xFE`) `0x216` -> bit `1` (`0x6FD08CE7`), Alkor `0x21A` -> clear `1`, set `0, 13, 5` (`0x6FD08D46..0x6FD08D71`).
  - `0x6FD03C70` (`0x6FD03CCC`, called only via `0x6FD06B90` from Cain `0x20F`/`0x213` and Alkor `0x216`): mirrors `[pQuestData+0x18]` (`2`, `4`, or `1`) to party members.
- Meshif (`0x108`) scroll `0x211` (`0x6FD08E1E..0x6FD08EA0`) consumes `'j34 '` (`0x6FD08E59`), grants `'g34 '` (`0x6FD08E7A`), calls `0x6FC55EB0(3)` (`0x6FD08E8D`), and sets `bNpcDeactivate` to `0x6FD06BD0` (which sends `S2C 0x5D` only) — **0 `SetQuestState` calls**.

### 3.3 `A3Q3` (`w18 = 0x12`, Init `0x6FD07CE0`): `a3q3-{eye,brain,heart,flail-and-transmute}`
- All `12` `SetQuestState` sites for `w18` in `D2Game.dll`:
  - `0x6FC566C0` (`0x6FC5670D`, `0x6FC56717`): Act 3 -> Act 4 red portal auto-completion (`bits 0, 13`).
  - `0x6FD07940` (`0x6FD0798F..0x6FD079EB`): Cain (`0xF5`) speeches `0x21F..0x224` setting bits `2..7`.
  - `0x6FD087E0` / `0x6FD0A140`: Compelling Orb smash (`bits 0, 13`).
- Relic pickup `0x6FD06190` and Cube transmute `'qf2 '` (`0x6FC92D49 -> 0x6FD04900..0x6FD0497A`) make **0 `SetQuestState` calls**.

### 3.4 `A3Q4` (`w17 = 0x11`, Init `0x6FD093C0`): `a3q4-acquire-tome`
- All `7` `SetQuestState`/`ResetQuestState` sites for `w17` in `D2Game.dll`:
  - `0x6FD050C0` (`0x6FD05121` bit `13`), `0x6FD05230` (`0x6FD05264` bit `14`), `0x6FD06470` (clear `1`), `0x6FD064C0` (Alkor reward bits `13, 0, 1`), and **`0x6FD05370`** (`0x6FD053D5` bit `2`).
- `0x6FD05370` has ONLY two callers: Alkor (`0xFE`) optional intro scroll `0x225` (`0x6FD09078`) and leaving `L75` Kurast Docks after that intro (`0x6FD07CA6`).
- Tome pickup `0x6FD07AF0` (`'bbb '`) sets `bLastState = 2`, `fState = 4`, and calls `0x6FD06550` (`S2C 0x5D`) with **0 `SetQuestState` calls**.

### 3.5 `A4Q2` (`w27 = 0x1B`, Init `0x6FCDAD40`): `a4q2-kill-hephasto`, `a4q2-place-soulstone`
- All `8` static + `2` dynamic `SetQuestState`/`ResetQuestState` sites for `w27` in `D2Game.dll`:
  - `0x6FCD8E80` (bits `5, 2, 3`), `0x6FCD9920` (bit `14`), `0x6FCDAF20` & `0x6FCDB8D0` (Hellforge smash bits `13, 1`), `0x6FCDAA50` (bit `0` / clear `1`).
- `0x6FCD8E80` has ONLY two callers: Cain (`0xF6`) optional intro deactivate (`0x6FCD9DE0` at `0x6FCD9E33`) and leaving `L103` Pandemonium Fortress afterward (`0x6FCDA1E0` at `0x6FCDA25F`).
- Hephasto death (`0x6FCDA810..0x6FCDA84C`) only drops `'hfh '` and increments `[pQuestData+0x10]`.
- Placing Mephisto's Soulstone (`0x6FCDB8D0`, mode 0 branch `0x6FCDBAF8..0x6FCDBB84`) only transitions Obj 376 `mode 0 -> 1`, consumes `'mss '`, and sends `S2C 0x5D` (`0x6FCD9970`). Neither calls `SetQuestState`.

### 3.6 `A4Q3` (`w26 = 0x1A`, Init `0x6FCDC5F0`): `a4q3-open-seals-bosses`
- All `14` `SetQuestState`/`ResetQuestState` sites for `w26` in `D2Game.dll`:
  - `0x6FCD8F20`/`0x6FCD8FE0` (clear `9`), `0x6FCD9290` (bits `2, 3, 4`), `0x6FCD9A30` (Diablo killed bits `13, 0, 6, 7`), `0x6FCD9BC0` (bit `14`), `0x6FCDB250` (Tyrael scroll callback: clear `7` at `0x6FCDB2F6`, clear `6` at `0x6FCDB370`, set `8` at `0x6FCDB39F`, set `9` at `0x6FCDB32C` on message `0x4E20` in expansion games).
- `0x6FCD9290` has ONLY three callers: Tyrael optional intro `0x2A9` (`0x6FCDB2B3`), leaving `L103` (`0x6FCDA407`), and entering `L108` Chaos Sanctuary (`0x6FCDA45F`, which fires `w26` bit 3 BEFORE any seal opens).
- Chaos Sanctuary Seal `OperateFn 52` (`0x6FCDBF30..0x6FCDC02E`, invoked by `OperateFn 54..56` `0x6FCDC4A0..0x6FCDC5E0`) updates per-game `pQuestData+0x0C..+0x10` and spawns Diablo via `0x6FCDB3B0`/`0x6FCDBDC0` with **0 `SetQuestState` calls**.

### 3.7 `A5Q3` (`w37 = 0x25`, Init `0x6FC7FC20`): `a5q3-find-anya`, `a5q3-malah-potion`
- All `15` `SetQuestState`/`ResetQuestState` sites for `w37` in `D2Game.dll`:
  - `0x6FC780A0` & `0x6FC7CD50` (thaw Anya: bits `13, 1`), `0x6FC78110` (bits `2, 3`), `0x6FC79120` (bit `14`), `0x6FC7F5E0` (Malah scroll reward `0x4EA4` bit `8`, Anya rare reward `0x4EA8` bits `9, 10, 0` / clear `1`), `0x6FCF9BF0` (consuming Scroll of Resistance `tr2` bit `7`).
- `0x6FC78110` has ONLY three callers: Malah intro `0x4E94` (`0x6FC7F66D`) and `ACT5Q3_ChangedLevel` (`0x6FC7F3F0` at `0x6FC7F486` on entering `L113`/`L114` and `0x6FC7F54E` on leaving `L109` — BEFORE finding Anya).
- Frozen Anya `OperateFn 67` (`0x6FC7CD50..0x6FC7CDF1`), scroll `0x4EA3` (`0x6FC7FAC5..0x6FC7FB2B`), and Malah scroll `0x4E9F` (`0x6FC7F692..0x6FC7F720`) make **0 `SetQuestState` calls**; `w37` bits `4` and `5` are never written anywhere in `D2Game.dll`.

### 3.8 `A5Q5` (`w39 = 0x27`, Init `0x6FC7FB50`): `a5q5-wake-ancients`
- All `8` static + `3` dynamic `SetQuestState` sites for `w39` in `D2Game.dll`:
  - `0x6FC77750` (bits `2, 3` on Qual-Kehk intro / entering `L120` with `level >= (diff+1)*20`), `0x6FC78F40` (bit `14`), `0x6FC7C080` / `0x6FC7C100` / `0x6FC7EED0` (victory bits `0, 13`), `0x6FC7F200` (`0x6FC7F34C` bit `4` on message `0x4EC9`, and `0x6FC7F3AF` bits `5..9` on town NPC chatter `0x4EC4..0x4EC8`).
- Altar `OperateFn 65` (`0x6FC7D0A0`) and scroll `0x4E22` (`0x6FC7F288..0x6FC7F30D`) awaken the Ancients via `0x6FC7E560` with **0 `SetQuestState` calls**.

### 3.9 `A5Q6` (`w40 = 0x28`, Init `0x6FC80080`): `a5q6-clear-throne-waves`
- All `7` static + `4` dynamic `SetQuestState` sites for `w40` in `D2Game.dll`:
  - `0x6FC77320` (bits `2, 3`), `0x6FC78BA0` (bit `14`), `0x6FC78BE0` / `0x6FC78C90` (Baal death bits `0, 13`), `0x6FC76EB0` / `0x6FC78930` / `0x6FC7FD00` (`0x6FC7FE06`, Destruction's End `S2C 0x61 0x07`, `[pQuest+0xE0]` bit `10`), `0x6FC77000` (NPC speech bit `9`).
- `0x6FC77320` has ONLY three callers: quest activation `0x6FC79930` (`0x6FC7999B`), leaving `L109` Harrogath (`0x6FC7AA7D`), and entering `L131`/`L132` (`0x6FC7AAC7` — BEFORE any wave spawns).
- Clearing all 5 Throne waves (`62, 105, 557, 558, 571`) and Baal retreating through `Obj 563` make **0 `SetQuestState` calls**.

---

## 4. Independent Re-Verification: Method, Results and Limits

The claims above were re-checked against a fresh `objdump -d -M intel` listing of `samples/d2/D2Game.dll` with three mechanical passes. This section states what each pass proves and what it does not.

### 4.1 Call-Site Census

Counting `call 0x6fc2a57a` and `call 0x6fc2a586` over the whole `.text` listing gives `345` and `46` (`391` total), matching §1. The quest init table holds `37` entries of `0x18` bytes with the init pointers at `0x6FD2DBF0 + 0x18 * n`; all `10` init functions named in §2–§3 are in it.

### 4.2 Sites Whose Word Operand Is Not an Immediate

Every `Set`/`Reset` site whose word argument is a register was resolved to its word (through the owning quest's init function, which stores the word index at `pQuest+0xE0`) and its bit. None of them can write a placeholder `(word, bit)` pair of the `16` unsourced milestones:

| Site(s) | Word | Bit(s) | Note |
|---|---|---|---|
| `0x6FC5395A` (helper `0x6FC53920(pGame, word, bit)`) | caller-supplied | `13` at `22` call sites, `11` at one (`0x6FC876BD`, `w4`) | `23` callers in total |
| `0x6FC55153` | caller-supplied | `15` | |
| `0x6FC55A9F`, `0x6FC55AA8` | caller-supplied | `13`, `1` | single caller `0x6FC85865` |
| `0x6FC569BB`, `0x6FC5670D` | `w10`, `w18` (immediate) | register, always `0` (fall-through of `test eax,eax; jne`) | act-transition auto-completion |
| `0x6FC76EE4`, `0x6FC789D3` | `w40` | `10` | `ACT5Q6` callbacks `+0xD8`, `+0xD4` |
| `0x6FC772F7` | `w40` | `9` | |
| `0x6FC781C1` | `w36` | reset `4` | `ACT5Q2` callback `+0xD4` |
| `0x6FC7B5D5` | `w35` | `5` | `ACT5Q1` callback `+0xCC` |
| `0x6FC7C1A5`, `0x6FC7C1B4` | `w39` | `13`, `0` | |
| `0x6FC7CB91`, `0x6FC7CBA0` | `w36` | `0`, reset `1` | |
| `0x6FC7F3AF` | `w39` | `5..9` (messages `0x4EC7`, `0x4EC5`, `0x4EC6`, `0x4EC8`, `0x4EC4`) | never bit `4` |
| `0x6FC7FE06` | `[pQuest+0xE0]` | `10` | |
| `0x6FC832E1`, `0x6FC832EA`, `0x6FC84241`, `0x6FC8538E`..`0x6FC853BB`, `0x6FC85752`, `0x6FC88A43`, `0x6FC88A52`, `0x6FC88C6D` | Act 1 quests | `0`, `1`, `13` only | |
| `0x6FCDA71B`, `0x6FCDA72A` | `w25` | `0`, reset `1` | |
| `0x6FCDA7A9` | `w25` | `5` | `ACT4Q1` callback `+0xCC` |
| `0x6FCDABA3`, `0x6FCDABB2` | `w27` | `0`, reset `1` | |
| `0x6FCE6167`, `0x6FCE6176`, `0x6FCE7034`, `0x6FCE7043`, `0x6FCE75E2` | Act 2 quests | `0`, `1`, `13` only | |
| `0x6FCEB400` | caller-supplied | `12` | |
| `0x6FD03CCC` | `w20` (immediate) | `[pQuestData+0x18]` | see below |

`0x6FD03CCC` is the one site with a data-dependent bit on a placeholder word. Its function `0x6FD03C70` is referenced once, as the callback pushed at `0x6FD06BB0` inside `0x6FD06B90`, and `0x6FD06B90` has exactly three callers, each right after storing an immediate into `[pQuestData+0x18]`: `2` at `0x6FD08BFE` (call at `0x6FD08C0A`), `4` at `0x6FD08C41` (call at `0x6FD08C4D`), `1` at `0x6FD08CFA` (call at `0x6FD08D06`). All three are in the NPC speech callback `0x6FD08B60` (Cain `0x20F`, Cain `0x213`, Alkor `0x216`). So `w20` bit `4` is the Cain `0x213` speech propagated to the party, never the Meshif trade.

### 4.3 Reachability From Each Milestone's Own Handler

For each handler range below, the listing was scanned for direct `Set`/`Reset` calls, and then every function reachable from the range through direct `call`/`jmp` targets and through code addresses loaded as immediates (callbacks passed in registers or pushed) was scanned the same way, to a depth of `6`.

| Milestone(s) | Handler range | Direct calls | Functions scanned | Reachable `Set`/`Reset` sites |
|---|---|---:|---:|---|
| `a2q2-acquire-{cube,staff,amulet}` | `0x6FCE5F30..0x6FCE6009` | `0` | `14` (depth `4`) | `0` |
| `a3q1-meshif-bird` | `0x6FD08E1E..0x6FD08EA0` | `0` | `264` | `0` |
| `a3q3-{eye,brain,heart}` | `0x6FD06190..0x6FD0641F` | `0` | `3` | `0` |
| `a3q3-flail-and-transmute` | `0x6FD04900..0x6FD0497F` | `0` | `0` | `0` |
| `a3q4-acquire-tome` | `0x6FD07AF0..0x6FD07BDF` | `0` | `53` | `0` |
| `a4q2-kill-hephasto` | `0x6FCDA810..0x6FCDA84C` | `0` | `243` | `0` |
| `a4q2-place-soulstone` | `0x6FCDBAF8..0x6FCDBB84` | `0` | `195` | `0` |
| `a4q3-open-seals-bosses` | `0x6FCDBF30..0x6FCDC02E` | `0` | `355` | `2`, both on `w10` (`0x6FCE9CCD` bit `0`, `0x6FCE9CE5` bit `13`) through the generic object path `0x6FC58930 -> 0x6FC8F520 -> 0x6FC8E680 -> 0x6FCE9CB0`; none on `w26` |
| `a4q3-open-seals-bosses` | `0x6FCDC4A0..0x6FCDC5E0` | `0` | `191` | `0` |
| `a5q3-find-anya` | `0x6FC7CD50..0x6FC7CDF1`, `0x6FC7FAC5..0x6FC7FB2B` | `0`, `0` | `33`, `165` | `0`, `0` |
| `a5q3-malah-potion` | `0x6FC7F692..0x6FC7F720` | `0` | `221` | `0` |
| `a5q5-wake-ancients` | `0x6FC7D0A0..0x6FC7D1CF`, `0x6FC7F288..0x6FC7F30D` | `0`, `0` | `136`, `98` | `0`, `0` |

`a5q6-clear-throne-waves` has no single handler, so the whole `ACT5Q6` callback table registered by `0x6FC80080` was scanned instead (depth `2`): `+0xC0 = 0x6FC7FE30` reaches only `w40` bit `14` (`0x6FC78BC8`) and bits `0`/`13` (`0x6FC78BEB`, `0x6FC78BF5`, `0x6FC78CE6`, `0x6FC78CF0`); `+0xAC = 0x6FC7A9B0` and `+0xF0 = 0x6FC79930` reach `0x6FC77320` (bits `2`/`3`, which additionally requires the player to stand in an Act 5 level, `0x6FC7736D`); `+0xCC` writes bit `9`; `+0xD4` and `+0xD8` write bit `10`; `+0xA8`, `+0xC8`, `+0xEC` reach none. `w40` bit `2` therefore has the single writer `0x6FC773A2`, and that writer is not reachable from the `+0xC0` callback (the slot that receives monster deaths: `ACT5Q5` registers `0x6FC7EED0` there).

### 4.4 What These Passes Do Not Prove

- The reachability scan does not follow calls through memory operands (`call DWORD PTR [reg+off]`, e.g. dispatch through another quest's callback table) or jump tables. A write reached only that way would be missed by §4.3. It would still appear in the per-word writer lists of §3, which come from the full census (§4.1) and the register-operand table (§4.2) and do not depend on reachability.
- Function boundaries in the scan are inferred (call targets, code-address immediates, `int3` padding); a mis-split function could only make a scanned range shorter, never add a write.
- §4.2 resolves register word operands through the owning quest's init function. For the helper sites marked "caller-supplied" the bit is fixed at the site, so the conclusion does not depend on the word.
- Which game event leads to each writer (for example "leaving `L103`" or "optional intro") is taken from reading the surrounding code and, for the `5` migrated-candidate words, from the committed real-DLL traces staying at `0x0000` until quest completion (`a3g3-a3q4-lam-esens-tome`: `w17`; `a4g1-a4q2-hellforge`: `w27`; `a5g5-a5q6-baal-endgame`: `w40`). Traces show the quest log only at the frames where it was requested.
