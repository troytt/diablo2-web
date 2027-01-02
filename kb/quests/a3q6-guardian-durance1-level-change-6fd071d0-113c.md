# Act 3 Quest 6 (`a3q6`, "The Guardian") — Entering Durance of Hate L1 (`L100`) Level-Change Callback (`D2Game.dll:0x6FD071D0`)

## 1. Authoritative Binary Proof (`D2Game.dll` 1.13c)

`ACT3Q6_InitQuestData` (`D2Game.dll:0x6FD0A080`, `dwQuestNo = 0x16` = 22 `a3q6`, `nQuest = 6`) registers `0x6FD071D0` at `pQuest + 0xAC` (`pfnCallback[3]`, `QUESTEVENT_CHANGEDLEVEL`).

Disassembly of `D2Game.dll:0x6FD072A5..0x6FD07328` (handling `nToLevel == 0x64` = `L100` Durance of Hate Level 1):

```asm
6fd072a5: 33 c9                  xor    ecx, ecx            ; cl = 0
6fd072a7: 83 ff 62               cmp    edi, 0x62           ; nToLevel >= 98 (Kurast Causeway / Travincal / Durance)
...
6fd072c4: 83 ff 64               cmp    edi, 0x64           ; nToLevel == 100 (Durance of Hate Level 1)
6fd072c7: 75 61                  jne    0x6fd0732a
6fd072c9: 8a 46 0b               mov    al, BYTE PTR [esi+0xb]  ; fLast = pQuest->bLastState
6fd072cc: 3c 02                  cmp    al, 0x2             ; if (fLast == 2) -> transition to state 3
6fd072ce: 75 47                  jne    0x6fd07317
6fd072d0: ba e0 5b d0 6f         mov    edx, 0x6fd05be0     ; ACT3Q7_SendMephistoQuestAlertCallback
6fd072d5: 85 d2                  test   edx, edx
6fd072d7: 88 4e 14               mov    BYTE PTR [esi+0x14], cl  ; pQuest->bSent = 0
6fd072da: c6 46 0b 03            mov    BYTE PTR [esi+0xb], 0x3  ; pQuest->bLastState = 3
6fd072de: 0f 84 b4 00 00 00      je     0x6fd07398
6fd072e4: 8b 7e 04               mov    edi, DWORD PTR [esi+0x4]
6fd072e7: 51                     push   ecx
6fd072e8: bb e0 5b d0 6f         mov    ebx, 0x6fd05be0
6fd072ed: 33 c0                  xor    eax, eax
6fd072ef: e8 cc 89 ff ff         call   0x6fcffcc0          ; SUNIT_IteratePlayers -> emits S2C 0x5D (14 00 03 00 00)
6fd072f4: b9 01 00 00 00         mov    ecx, 0x1            ; bSync = true
6fd072f9: 80 7e 0c 01            cmp    BYTE PTR [esi+0xc], 0x1
...
6fd07317: 3a c1                  cmp    al, cl              ; <-- compares fLast against cl == 0 (NOT 1!)
6fd07319: 75 de                  jne    0x6fd072f9
6fd0731b: b8 e0 5b d0 6f         mov    eax, 0x6fd05be0
6fd07320: 85 c0                  test   eax, eax
6fd07322: eb b3                  jmp    0x6fd072d7          ; joins identical state-3 transition + S2C 0x5D + w22 |= 0x100
```

## 2. Root Cause & Observable Wire Effect

- When a player enters `L100` (Durance of Hate Level 1) — for example via Travincal stairs or climbing up from the `L101` Durance of Hate Level 2 waypoint — without having first received Ormus's town alert (`pQuest->bLastState == 0`), real `D2Game.dll` takes the `0x6FD07317 cmp al, cl` (`cl == 0`) branch:
  1. Sets `pQuest->bSent = 0` (`+0x14`) and `pQuest->bLastState = 3` (`+0x0B`), reflected in `S2C 0x52` byte `0x16` (`22`) = `0x03`.
  2. Broadcasts `S2C 0x5D` (`5d 14 00 03 00 00`: `questId = 0x14`, `alertFlags = 0x00`, `filterStatus = 0x03`, `extra = 0x0000`) via `0x6FD05BE0`.
  3. Synchronizes player quest flags via `0x6FD03560`, setting `w22 |= 0x0100` (bit 8, reflected in `S2C 0x28` word `22`).
- In `src/d2kern-113c/game/a1c-post150-f150-f276-113c.ts` (`ACT3Q4_Callback03_LevelChanged113c`), `cmp al, cl` was mistakenly transcribed as `fLast === 2 || fLast === 1` instead of `fLast === 2 || fLast === 0`, causing both the `S2C 0x5D` alert at `L100` entry and the subsequent `w22 |= 0x0100` + `S2C 0x52[0x16] = 0x03` quest-log updates to be omitted whenever `bLastState` started at `0`.

## 3. Full Class-of-Bug Sweep (All 27 `Callback03_LevelChanged` Functions Across Acts 1–5)

All 27 `Callback03_LevelChanged` functions in `src/d2kern-113c/game/a1c-post150-f150-f276-113c.ts` (registered at `pQuest + 0xAC` across all 27 Acts 1–5 quests) were disassembled and cross-checked against `D2Game.dll` 1.13c for `[esi+0x0b]` / `[ebp+0x0b]` register-comparison operands (`cmp reg, cl/bl/dl/al` and `test reg, reg`):

- Act 1 (6 quests: `0x6FC85040`, `0x6FC84ED0`, `0x6FC884B0`, `0x6FC842D0`, `0x6FC84D30`, `0x6FC83DD0`): all match (`0x6FC84ED0` already uses `f0b === 1 || f0b === 0`).
- Act 2 (6 quests: `0x6FCE6E00`, `0x6FCE3EC0`, `0x6FCE73A0`, `0x6FCE9190`, `0x6FCE2E20`, `0x6FCE6450`): all match.
- Act 3 (6 quests: `0x6FD03E00`, `0x6FD07880`, `0x6FD07A10`, `0x6FD07BE0`, `0x6FD07560`, `0x6FD071D0`): only `0x6FD071D0` had the `fLast === 1` vs `fLast === 0` transcription error.
- Act 4 (3 quests: `0x6FCDA550`, `0x6FCDA1E0`, `0x6FCDA3A0` — bound to legacy TS names `ACT3Q3`/`ACT3Q1`/`ACT3Q2_Callback03_LevelChanged113c`): all match.
- Act 5 (6 quests: `0x6FC7B380`, `0x6FC7B1E0`, `0x6FC7F3F0`, `0x6FC7AD50`, `0x6FC7AB60`, `0x6FC7A9B0` — bound to legacy TS names `ACT4Q*_Callback03_*LevelChanged113c`): all match.
