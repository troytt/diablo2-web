# Diablo II v1.13c `D2Game.dll` Quest Edge-Branch & Failure-Guard Disassembly

Ground truth: `samples/d2/D2Game.dll` v1.13c (`ImageBase 0x6FC20000`, disassembled via `objdump -d -M intel samples/d2/D2Game.dll`) and `samples/d2/D2Client.dll` v1.13c (`ImageBase 0x6FAB0000`).
Tracking issue: `#2102` (`[K9-8]`).
TS kernel ports: `src/d2kern-113c/game/k2-w16b1-113c.ts`, `k2-w2b2-113c.ts`, `k2-w7b2-113c.ts`, `k2-w6b5-113c.ts`, `k2-w3b7-113c.ts`, `k2-w4b2-113c.ts`, `k2-w4b3-113c.ts`, `k2-w8b1-113c.ts`, `k2-w11b1-113c.ts`, `k2-laneM-0x6fc7-w1-113c.ts`.

---

## 1. Akara Stat/Skill Respec (`C2S 0x38` -> `w41 = 0x29`)

### 1.1 Entry & Guard (`0x6FCEFB30` -> `0x6FCE00C0` Akara `0x94` Branch at `0x6FCE0504..0x6FCE05A7`)

`C2S 0x38` (`NpcMenuRequest`, 13 bytes: `[0x38, u32 menuOption, u32 npcUnitId, u32 itemGuid]`) enters `0x6FCEFB30`:

```asm
6fcefb30: cmp    DWORD PTR [esp+0x8],0xd          ; packet len must be 13 bytes
6fcefb66: call   0x6fcecfe0                       ; range/unit validation
6fcefb79: call   0x6fce00c0                       ; NPCS_HandleEntityValueMenuRequest
```

Inside `0x6FCE00C0`, when `menuOption == 0` and NPC `classId == 0x94` (`148`, Akara):

```asm
6fce0504: cmp    ebx,0x94                         ; Akara (classId 148)
6fce050a: jne    0x6fce05aa
6fce0510: cmp    BYTE PTR [ebp+0x6d],0x2          ; Hell legacy backfill (diff == 2 && w1 bit 0 == 1 && w41 bits 1,0 == 0)
6fce0514: jne    0x6fce055f
6fce0516: push   0x0
6fce0518: push   0x1                              ; w1 (Den of Evil)
...
6fce055a: call   0x6fc82340                       ; ACT1Q1_CompleteAkaraRespecReward (sets w41 bits 13+1 = 0x2002)
6fce055f: push   0x1                              ; bit 1 (0x0002 = QFLAG_REWARDPENDING)
6fce0561: push   0x29                             ; word 41 (0x29 = Akara Respec)
6fce0563: push   ebp
6fce0564: mov    eax,edi
6fce0566: call   0x6fc21020                       ; PLAYER_GetQuestRecordForDifficulty
6fce056b: push   eax
6fce056c: call   0x6fc2a568                       ; QUESTRECORD_GetQuestState(pRec, 0x29, 1)
6fce0571: test   eax,eax
6fce0573: je     0x6fce0b33                       ; GUARD: bit 1 clear -> silent no-op return 0!
6fce0579: push   ebp
6fce057a: mov    eax,edi
6fce057c: call   0x6fcc1280                       ; SKILLS_RespecPlayerClassSkills (refunds spent skills -> STAT_NEWSKILLS=5)
6fce0581: mov    eax,edi
6fce0583: call   0x6fd0af80                       ; PLAYERSTATS_ResetBaseAttributesToCharStats (refunds base Str/Ene/Dex/Vit -> STAT_STATPTS=4)
6fce0588: push   edi
6fce0589: push   0x2                              ; soundId = 2
6fce058b: mov    esi,edi
6fce058d: call   0x6fcfffd0                       ; SUNIT_SetUnitEventSound
6fce0592: mov    eax,edi
6fce0594: mov    edi,ebp
6fce0596: call   0x6fc83bb0                       ; ACT1Q1_ConsumeAkaraRespec (sets w41 bit 0, clears w41 bit 1)
```

### 1.2 Unlock (`0x6FC82340`) & Consumption (`0x6FC83BB0`)

- `0x6FC82340`: sets `w41` (`0x29`) bit `13` (`0x2000` at `0x6FC82358`) and bit `1` (`0x0002` at `0x6FC82362`) -> `w41 = 0x2002`.
- `0x6FC83BB0`:

```asm
6fc83bbf: push   0x0
6fc83bc1: push   0x29
6fc83bc3: push   esi
6fc83bc4: call   0x6fc2a57a                       ; SetQuestState(pRec, 0x29, 0) -> sets bit 0 (0x0001)
6fc83bc9: push   0x1
6fc83bcb: push   0x29
6fc83bcd: push   esi
6fc83bce: call   0x6fc2a586                       ; ResetQuestState(pRec, 0x29, 1) -> clears bit 1 (0x0002)
```

After the two writes, `0x6FC83BD3..0x6FC83BE0` tests `w41` bit `15` (`push 0xf; push 0x29; call 0x6fc2a568`): when it is set the function returns immediately (`jne 0x6fc83c3a`); when it is clear (respec earned earlier in this same game) it walks the quest chain for quest `0x1E` (`0x6FC83BF2`) and clears its flag byte `+0x0A` (`0x6FC83C20`).

Thus `w41` transitions `0x2002 -> 0x2001` in the game that earned the respec (bit `0` set, bit `1` cleared).

**Loaded-save form (`0x8002 -> 0x8001`)**: a `.d2s` saved with `w41 = 0x2002` is loaded as `0x8002`, because `D2Common.#10795` (`0x6FD7D140`, `QUESTRECORD_CopyBufferToRecord` with `bResetSessionBits = 1`, see `kb/save/d2s-quests-waypoints-layout-113c.md` §2.2) clears bits `13`/`14` and sets bit `15` whenever bit `1` is set. The `k9-quest-akara-respec` recording starts from such a save (`k9-quest-akara-respec.d2s`, spec `41: 8194`), so the real DLL reports `S2C 0x28` `w41 = 0x8002` before the first `C2S 0x38` and `0x8001` after it, and takes the bit-`15`-set early return above. Any subsequent `C2S 0x38(0, akaraId, 0)` tests `w41` bit `1` at `0x6FCE056C`, sees `0`, jumps to `0x6FCE0B33`, and returns `0` as a pure no-op without touching stats, skills, or playing sound `2`.

---

## 2. Cow King Lockout (`0x6FC874A0`, `w4 & 0x0400`)

When transmuting Wirt's Leg (`leg`) + Tome of Town Portal (`tbk`) via `C2S 0x4F` (`wButton = 0x18`), `ACT1Q4_TrySpawnSecretCowLevelPortal_6FC874A0` validates all 4 preconditions before spawning `Obj 60` (Red Portal to `L39` Moo Moo Farm):

```asm
6fc874da: push   0xb                              ; bit 11 (0x0800): global cow portal already opened this game
6fc874dc: push   0x4                              ; word 4
6fc874de: push   eax                              ; pQuestCtrl->pGlobalQuests
6fc874df: call   0x6fc2a568
6fc874e4: test   eax,eax
6fc874ea: jne    0x6fc876d5                       ; failCowPortal
6fc874f0: push   esi                              ; pPlayer
6fc874f1: call   0x6fc2a4c0                       ; UNITS_GetPlayerData
6fc874f6: movzx  ecx,BYTE PTR [ebp+0x6d]          ; pGame->nDifficulty
6fc874fa: mov    eax,DWORD PTR [eax+ecx*4+0x10]   ; pPlayerQuestRecord[diff]
6fc874fe: push   0xa                              ; bit 10 (0x0400): Cow King already killed by player!
6fc87500: push   0x4                              ; word 4
6fc87502: push   eax
6fc87503: call   0x6fc2a568
6fc87508: test   eax,eax
6fc8750a: jne    0x6fc876d5                       ; LOCKOUT GUARD -> failCowPortal!
...
6fc8754c: push   0x0                              ; bit 0 (0x0001): LoD requires w40 (Baal) bit 0; Classic requires w26 (Diablo) bit 0
6fc8754e: push   0x28                             ; word 40 (LoD) / 0x1a (Classic at 0x6fc87527)
...
6fc87574: cmp    eax,0x1                          ; player must be in Level 1 (Rogue Encampment)
6fc87577: jne    0x6fc876d5
```

Failure path `failCowPortal` (`0x6FC876D5..0x6FC8771D`):

```asm
6fc876f8: push   esi
6fc876f9: mov    WORD PTR [esi+0x6e],0x14         ; voice sound 0x14 ("I cannot use this yet")
6fc876ff: mov    DWORD PTR [esi+0x70],esi
6fc87702: call   0x6fc2a4de                       ; UNITROOM_RefreshUnit
6fc87707: mov    eax,DWORD PTR [esi+0xc4]
6fc8770d: or     eax,0x400                        ; UNITFLAG_UPDATESND (triggers S2C 0x2C voice sound)
6fc87713: mov    DWORD PTR [esi+0xc4],eax
6fc8771b: xor    eax,eax                          ; return 0 (Cube transmute fails; leg + tbk remain unconsumed!)
```

---

## 3. Ancients (`A5Q5`, `w39 = 0x27`) Failure Guards

### 3.1 Exact Level Requirement Guard (`baseLevel < (nDifficulty + 1) * 20`: `< 20` Normal, `< 40` NM, `< 60` Hell)

Exhaustive scan of `D2Game.dll` `.text` for every `(nDifficulty + 1) * 20` calculation (`lea r, [r+r*4]; shl r, 2`) and every reference to `0x4E22` (`D2Game.dll`: `0x6FC7D112`, `0x6FC7D159`, `0x6FC7F288`; `D2Client.dll`: `0x6FB2D38F`) establishes two critical facts:

1. **Altar `546` (`OperateFn 65`, `0x6FC7D0A0`) and Scroll `0x4E22` (`0x6FC7F200` -> `0x6FC7E560`) do NOT check player level.**
   - `0x6FC7D0A0` checks only `pAltar->dwAnimMode != 0` (`0x6FC7D0E5..0x6FC7D0EA`), sends scroll `0x4E22` (`0x6FC7D112`/`0x6FC7D159`), transitions Altar `546` to `mode 1` (`0x6FC7D12A..0x6FC7D132`), and sets `bLastState = 3` (`S2C 0x5D` via `0x6FC78F90`).
   - `0x6FC7F200` on `0x4E22` (`0x6FC7F288..0x6FC7F30D`) checks only `pQuestData->nActivePortals <= 0` and `nStatueMode[0..2] == 0`, then calls `0x6FC7E560` to transition statues `474..476` to `mode 3` and schedule `0x6FC7E420` (+20 frames) to spawn Talic/Madawc/Korlic (`540..542`).
   - Therefore, a Lv15 Normal character entering `L120` Arreat Summit and clicking Altar `546` + `0x4E22` **does awaken the 3 Ancients**, while being refused quest-start credit and completion/XP credit!

2. **The `(nDifficulty + 1) * 20` guard executes at exactly four `ACT5Q5` sites in `D2Game.dll`:**
   - **Site 1 — `0x6FC77750` (`ACT5Q5_SyncRiteOfPassageQuestStateCallback`; its only 3 references in `D2Game.dll` are the player-iterator callbacks loaded at `0x6FC7AC1C` and `0x6FC7ACB8` in the `ACT5Q5` level-change callback — the first after it advances the quest to state `3`, the second on entering `L120` (`cmp ebp,0x78` at `0x6FC7AC2C`) — and at `0x6FC7F273` on Qual-Kehk (`0x203`) intro `0x4EB9`)**. It first returns early when `w39` bit `0` is already set (`0x6FC77765..0x6FC77772`), then applies the level guard:
     ```asm
     6fc77774: push   0x0
     6fc77776: push   0xc                          ; STAT_LEVEL = 12
     6fc77778: push   edi                          ; pPlayer
     6fc77779: call   0x6fc2a3e2                   ; STATLIST_GetUnitBaseStat
     6fc7777e: movzx  ecx,BYTE PTR [esi+0x6d]      ; pGame->nDifficulty (0/1/2)
     6fc77782: inc    ecx                          ; diff + 1
     6fc77783: lea    edx,[ecx+ecx*4]              ; (diff + 1) * 5
     6fc77786: shl    edx,0x2                      ; (diff + 1) * 20  -> 20 / 40 / 60
     6fc77789: cmp    eax,edx
     6fc7778b: jl     0x6fc777dc                   ; UNDER-LEVEL GUARD: refuse w39 bit 2/3 (0x0004/0x0008)!
     ```
     Entering `L120` at Lv40 sets `w39 = 0x0008` (bit 3); entering `L120` at Lv15 leaves `w39 = 0x0000`!
   - **Site 2 — `0x6FC7EED0` (`ACT5Q5_MonsterKilled`, killer reward at `0x6FC7EFB4..0x6FC7EFD0`)**:
     Same `(nDifficulty + 1) * 20` comparison at `0x6FC7EFC0..0x6FC7EFD0`: if `baseLevel < (diff + 1) * 20`, skips setting `w39` bits `0` & `13` (`0x2001`) and skips `0x6FC7BF70` (Ancients XP grant).
   - **Site 3 — `0x6FC7C100` (`ACT5Q5_RewardPlayersInSummitCallback`, called at `0x6FC7EFF9`)**:
     Same comparison at `0x6FC7C156..0x6FC7C16D`: skips `w39` bits `0` & `13` and `0x6FC7BF70` XP grant for any under-level player in `L120`.
   - **Site 4 — `0x6FC7C080` (`ACT5Q5_CheckAndGrantAncientsRewardInAct5`, party callback at `0x6FC7C1CF`)**:
     Same comparison at `0x6FC7C0A3..0x6FC7C0B9`: skips `w39` bits `0` & `13` and `0x6FC7BF70` XP grant for any under-level party member in Act 5.
   - Following `0x6FC7C100`, `0x6FC78F40` (`0x6FC7F00C`) runs for every player whose `w39` still has bits `0` and `13` clear (including under-level players) and sets `w39` bit `14` (`0x4000`, `QFLAG_CANNOTCOMPLETE`) at `0x6FC78F77`.

### 3.2 Worldstone Keep Gate (`Obj 547`, `OperateFn 66`, `0x6FC7E2A0`) & Level Transition Block (`0x6FC54020`)

- `0x6FC7E2A0` (`AncientsDoor` `OperateFn 66`):
  ```asm
  6fc7e2ec: push   0x0                             ; w39 bit 0 (QFLAG_REWARDGRANTED)
  6fc7e2ee: push   edx                             ; 0x27 (w39)
  6fc7e2ef: push   edi
  6fc7e2f0: call   0x6fc2a568
  6fc7e2f5: test   eax,eax
  6fc7e2f7: jne    0x6fc7e30c
  6fc7e2ff: push   0x1                             ; w39 bit 1 (QFLAG_REWARDPENDING)
  6fc7e301: push   eax
  6fc7e302: push   edi
  6fc7e303: call   0x6fc2a568
  6fc7e308: test   eax,eax
  6fc7e30a: je     0x6fc7e327                      ; REFUSED: neither bit 0 nor bit 1 set!
  ...
  6fc7e327: mov    esi,DWORD PTR [ebx+0x8]         ; pPlayer
  6fc7e32a: push   esi
  6fc7e32b: push   0x13                            ; voice sound 0x13 (19, "I cannot")
  6fc7e32d: call   0x6fcfffd0                      ; SUNIT_SetUnitEventSound
  6fc7e334: xor    eax,eax                         ; Gate 547 stays in mode 0 (closed)
  ```
  Additionally, at `0x6FC7E30C..0x6FC7E325`, even if `w39` bit `0`/`1` is set, if the game's Ancients encounter is active (`pQuest->bActive && pQuestData->bCompleted == 0`, or `pQuestData->bAncientsSpawned && !bCompleted`), Gate `547` also refuses with sound `0x13`.
- `0x6FC54020` (`QUESTS_CheckLevelTransitionBlocked`):
  - For `nDestLvl == 0x76` (`L118` Ancients' Way) or `nDestLvl == 0x80` (`L128` Worldstone Keep L1) with `nSrcLvl == 0x78` (`L120` Arreat Summit, checked at `0x6FC5404B`), calls `0x6FC76600`, which returns `1` (blocked) when `pQuest->bActive != 0 && pQuestData->bCompleted == 0`.

### 3.3 Town Portal Reset on Arreat Summit (`0x6FC7E3C0` -> `0x6FC7E0E0`)

When a Town Portal is created on `L120` (`0x78`), `0x6FC7E3C0` runs:

```asm
6fc7e3cc: cmp    eax,0x78                         ; LEVEL_ARREATSUMMIT (120)
6fc7e3cf: jne    0x6fc7e415
...
6fc7e3f7: cmp    BYTE PTR [ecx],dl                ; pQuestData->bCompleted == 0
6fc7e3f9: jne    0x6fc7e415
6fc7e3fb: inc    DWORD PTR [ecx+0xc]              ; pQuestData->nActivePortals++
6fc7e401: mov    BYTE PTR [ecx+0x11],dl           ; bEncounterActive = 0
6fc7e407: mov    BYTE PTR [ecx+0x10],dl           ; bAltarActivated = 0
6fc7e410: call   0x6fc7e0e0                       ; ACT5Q5_ResetAncientsToStatuesAndAltar
```

Inside `0x6FC7E0E0`:
- Loops `esi = 0..2` (`0x6FC7E0F3..0x6FC7E146`): for each spawned Ancient (`pQuestData->bAncientSpawned[i] != 0`), despawns the Ancient monster unit (`0x6FC7E000` / `0x6FC3EC40`), decrements `nSpawned (+0x40)` and `nAlive (+0x44)`, and clears `bAncientSpawned[i] = 0`.
- Clears `bAncientsSpawned (+0x48) = 0`.
- Loops `esi = 0..2` (`0x6FC7E150..0x6FC7E193`): restores each statue object (`474..476`) to `OBJMODE_NEUTRAL (0)` via `0x6FC2A4A2` and clears `nStatueMode[i] (+0x30) = 0`.
- Clears `nAltarMode (+0x4C) = 0` and restores Altar `546` (`pQuestData->dwAltarGuid +0x50`) to `OBJMODE_NEUTRAL (0)` (`0x6FC7E1EA`), allowing re-activation (note: `0x6FC7D0F3` / `0x6FC7D147` close any active `L120` town portals via `0x6FC7CFF0` -> `0x6FC586F0` when the Altar is operated again, which decrements `nActivePortals` back to `0` so `0x6FC7F200` can re-awaken the statues!).

---

## 4. Skip-Cain 100-Gold Identify Branch (`C2S 0x34` `0x6FCEF070` -> `0x6FCDDB10`)

`C2S 0x34` (`CainIdentifyItems`, 5 bytes: `[0x34, u32 npcUnitId]`) enters `0x6FCEF070` and tail-calls `NPCS_CainIdentifyAllItems` (`0x6FCDDB10`):

```asm
6fcddba0: cmp    ecx,0x109                        ; Act 1 Cain (265)
...
6fcddbaa: cmp    ecx,0xf4                         ; Act 2/3/4 Cain (244..246)
6fcddbb6: cmp    ecx,0xf6
...
6fcddbc7: cmp    ecx,0x208                        ; Act 5 Cain (520)
6fcddbd4: call   0x6fc2abc2                       ; count unidentified items in inventory/cube/equipped
6fcddbdb: test   ebx,ebx
6fcddbdd: jne    0x6fcddc17
; nUnid == 0 -> sends S2C 0x2A status=0x09 (nothing to identify) at 0x6fcddc09
6fcddc17: push   esi
6fcddc18: call   0x6fc2a4c0                       ; UNITS_GetPlayerData
6fcddc1d: movzx  edx,BYTE PTR [edi+0x6d]
6fcddc21: mov    eax,DWORD PTR [eax+edx*4+0x10]   ; pPlayerQuestRecord[diff]
6fcddc25: push   0x0                              ; bit 0 (A1Q3 rescued Cain)
6fcddc27: push   0x4                              ; word 4 (A1Q3)
6fcddc29: push   eax
6fcddc2a: call   0x6fc2a568
6fcddc2f: cmp    eax,0x1
6fcddc32: je     0x6fcddc90                       ; FREE if player w4 bit 0 == 1
6fcddc34: push   0x1                              ; bit 1 (A1Q3 reward pending)
6fcddc36: push   0x4                              ; word 4
6fcddc38: push   edi
6fcddc39: mov    eax,esi
6fcddc3b: call   0x6fc21020
6fcddc40: push   eax
6fcddc41: call   0x6fc2a568
6fcddc46: cmp    eax,0x1
6fcddc49: je     0x6fcddc90                       ; FREE if player w4 bit 1 == 1
6fcddc4b: imul   ebx,ebx,0x64                     ; nCost = nUnid * 100 (0x64) gold!
6fcddc4e: push   ebx
6fcddc4f: call   0x6fcdcc60                       ; NPC_DeductPlayerGoldAndStash (checks inv+stash >= nCost, deducts inv first then stash)
6fcddc54: test   eax,eax
6fcddc56: jne    0x6fcddc90                       ; sufficient gold -> identify all items
; insufficient gold -> sends S2C 0x2A status=0x0C (insufficient gold), dwGold=stat14, param=-1, 0:
6fcddc7e: mov    cl,0xc                           ; status 0x0C
6fcddc80: mov    al,0x2a                          ; S2C 0x2A NPCTransaction
6fcddc82: call   0x6fcaac90
```

When deduction succeeds (or identification is free), `0x6FCDDC90..0x6FCDDD00` iterates the player's inventory (pages `0` inventory & `3` Horadric Cube) and equipped items (`nodePos == 3`), identifies every item with `ITEMFLAG_IDENTIFIED (0x10)` clear via `0x6FCF6BC0`, and sends `S2C 0x2A` with status `0x03` (`0x6FCDDD20+`).

---

## 5. Findings That Correct the `#2102` Planning Assumptions

Three points where the binary (and the real-DLL recordings) differ from what the issue planning assumed. Each is stated with the addresses that decide it.

### 5.1 The Ancients Altar Has No Level Gate (Lv15 Awakens the Ancients)

Planning assumption: a Normal character below Lv20 is refused when operating Altar `546`.

Binary: neither the altar nor the wake scroll reads the player's level.

- Altar `OperateFn 65` `0x6FC7D0A0..0x6FC7D1CF`: tests only the altar object mode (`[pObj+0x10]`, `0x6FC7D0E5..0x6FC7D0EA`), `pQuest->bActive` (`+0x09`, `0x6FC7D0EC`), the quest state (`+0x0C < 4`, `0x6FC7D141`) and `pQuestData->nActivePortals` (`+0x0C`, `0x6FC7D0F3` / `0x6FC7D147`), then sends scroll `0x4E22` (`0x6FC7D112` / `0x6FC7D159`).
- Scroll `0x4E22` in `0x6FC7F200` (`0x6FC7F288..0x6FC7F30D`): tests `+0x09`, `+0x0C < 4`, `+0x0B`, `pQuestData->nActivePortals <= 0` (`0x6FC7F2C9..0x6FC7F2CE`) and the three statue modes `+0x30..+0x38 == 0` (`0x6FC7F2D6..0x6FC7F2F0`), then calls `0x6FC7E560` (`0x6FC7F2F4`).
- None of `0x6FC7D0A0..0x6FC7D1CF`, `0x6FC7F288..0x6FC7F30D`, `0x6FC7E560..0x6FC7E650` contains a call to the base-stat reader `0x6FC2A3E2` or to `QUESTRECORD_GetQuestState` (`0x6FC2A568`): `0` occurrences each.
- The `(nDifficulty + 1) * 20` comparison exists at exactly four addresses in the `ACT5Q5` code (`0x6FC77783`, `0x6FC7C0B1`, `0x6FC7C165`, `0x6FC7EFC8`, see §3.1); all four only decide whether `w39` bits and the XP reward are granted.

Recording `k9-quest-ancients-guards-lv15`: the Lv15 character operates the altar, sends `C2S 0x31` `0x4E22`, Talic/Madawc/Korlic (`540..542`) spawn, and `w39` stays `0x0000` in every `S2C 0x28` on `L120`.

### 5.2 The `L120 -> L128` Transition Block Is Keyed on Per-Game Encounter State, Not on `w39` Bit 0

Planning assumption: `QUESTS_CheckLevelTransitionBlocked` (`0x6FC54020`) blocks entering Worldstone Keep Level 1 while `w39` bit `0` is unset.

Binary: `0x6FC54020` never reads a quest record for this case.

- `0x6FC54020..0x6FC5402F` indexes a byte table at `0x6FC5407C` with `nDestLvl - 0x49` and jumps through `0x6FC54068`. Only five destination levels have a non-default entry: `0x49`, `0x64`, `0x76`, `0x80`, `0x84`. Both `0x76` (`L118`) and `0x80` (`L128`) select case `2` = `0x6FC5404B`.
- `0x6FC5404B`: `cmp DWORD PTR [esp+0x8],0x78` — the source level must be `L120`; otherwise `0x6FC54062` returns `0`.
- `0x6FC54052`: `call 0x6FC76600`, which finds quest `0x23` and returns `pQuest->bActive (+0x09) != 0 && pQuestData->bCompleted (+0x00) == 0` (`0x6FC76621..0x6FC76637`). It contains `0` calls to `0x6FC2A568`.

So the block applies to both exits of the Summit while the fight is live in this game, for every player regardless of `w39`. The `w39` bit `0` / bit `1` test belongs to the door object instead: `OperateFn 66` `0x6FC7E2A0` at `0x6FC7E2EC..0x6FC7E30A` (§3.2), which is what the Lv15 recording exercises (sound `0x13`, door stays in mode `0`). The transition function itself is covered by a kernel unit test (`tests/oracle/k9/quest-edge-guards-113c.test.ts`), not by a recording, because with the door closed the warp behind it cannot be reached.

### 5.3 The Cow King Lockout Save Carries `w40 = 0x0401`, Not `0x0001`

Planning assumption: the prerequisite save has `w40 = 0x0001` (Baal killed).

Committed save `k9-quest-cow-king-lockout.d2s` (spec `"40": 1025`) has `w40 = 0x0401`.

- The cow-portal function reads only bit `0` of `w40`: `0x6FC8754C` `push 0x0`, `0x6FC8754E` `push 0x28`, `0x6FC87551` `call 0x6FC2A568`. That is the only read of `w40` in `0x6FC874A0..0x6FC87721` (one `push 0x28` in the whole function), so `w40` bit `10` cannot influence the lockout; the refusal in the recording comes from `w4` bit `10` at `0x6FC874FE..0x6FC8750A`.
- Bit `10` of `w40` is what the game itself leaves behind after Baal dies: the `ACT5Q6` callbacks `0x6FC76EB0` (`0x6FC76EE0..0x6FC76EE4`: `push 0xa`, word `[pQuest+0xE0]`) and `0x6FC78930` (`0x6FC789D3`) set it. The real-DLL trace `a5g5-a5q6-baal-endgame` shows `w40` going `0x0000 -> 0x2001 -> 0x2401`, and the save-load normalization (`D2Common.#10795`, `0x6FD7D140`) clears bit `13`, giving `0x0401`.

The save therefore holds the value a character really has after finishing Act 5, which is why it was kept.
