# D2Common.dll `0x6FDA971D` (`DATATBLS_LoadHirelingTxt`) SubType Index LUT (`0x6FDF0080`, v1.13c)

## Summary

After loading `Hireling.bin` (`120` records, stride `0x118`) into `sgptDataTables->pHirelingTxt` (`0x6FDF0078`) and `nHirelingTxtRecordCount` (`0x6FDF007C`), `D2Common.dll` (`0x6FDA971D..0x6FDA9825`) constructs a 512-entry `int32[2][256]` lookup table `nHirelingSubTypeStartIndices` at **`0x6FDF0080..0x6FDF0880`** (immediately preceding `pNpcTxt` at `0x6FDF0880`), mapping `(bExpansion ? 1 : 0, dwSubTypeId)` to the first record index in `pHirelingTxt` for that hireling subtype.

`DATATBLS_GetHirelingTxtRecordFromIdAndLevel` (`D2Common.#11156`, `0x6FDA32C0`) relies on this LUT to locate the starting index before scanning forward for the highest record with `dwHirelingLevel <= nLevel`. If `0x6FDF0080..0x6FDF0880` is left zero-initialized, every Expansion lookup (`bExpansion = 1`, `lutIdx = 0x100 + id`) reads `startIdx = 0`, scans Classic (`wVersion = 0`) records until `recId > id`, and returns `NULL`, causing `D2Game.dll:0x6FC68FC0` (`0x6FC69170`) to abort hireling initialization before leveling up the mercenary, syncing stats (`S2C 0x9E`/`0x9F`/`0xA0`), sending the level-up greeting (`S2C 0x27`), or assigning hireling UMod `0x13` (`S2C 0xAC`).

## Disassembly Proof (`samples/d2/D2Common.dll` & `samples/d2/D2Game.dll`)

```asm
; D2Common.dll:0x6FDA9718..0x6FDA9747 — fill nHirelingSubTypeStartIndices[2][256] at 0x6FDF0080 with -1
6fda9718: mov    ds:0x6fdf0078, eax           ; pHirelingTxt
6fda971d: mov    eax, 0x6fdf0480              ; &lut[1][0]
6fda9730: mov    DWORD PTR [eax-0x400], -1    ; lut[0][i] = -1
6fda973a: mov    DWORD PTR [eax], -1          ; lut[1][i] = -1
6fda9740: add    eax, edi                     ; += 4
6fda9742: cmp    eax, 0x6fdf0880
6fda9747: jl     0x6fda9730

; D2Common.dll:0x6FDA97E4..0x6FDA9825 — record first index per (wVersion >= 100, dwSubTypeId)
6fda97e4: mov    edx, DWORD PTR [edi+ecx+0x4] ; edx = pRec->dwSubTypeId
6fda97e8: cmp    edx, 0x100
6fda97ee: jge    0x6fda9817
6fda97f0: cmp    WORD PTR [edi+ecx], 0x64     ; pRec->wVersion >= 100 (Expansion)
6fda97f5: sbb    eax, eax                     ; -1 if Classic (<100), 0 if Expansion (>=100)
6fda97f7: inc    eax                          ; 0 if Classic, 1 if Expansion
6fda97f8: shl    eax, 0x8                     ; (isExp << 8)
6fda97fb: add    eax, edx                     ; lutIdx = (isExp << 8) + dwSubTypeId
6fda97fd: mov    edx, DWORD PTR [eax*4+0x6fdf0080]
6fda9804: cmp    edx, esi                     ; esi == 0; already populated (>= 0)?
6fda9806: lea    eax, [eax*4+0x6fdf0080]
6fda980d: jge    0x6fda9817
6fda980f: mov    DWORD PTR [eax], ebx         ; lut[lutIdx] = recordIndex
```

```asm
; D2Game.dll:0x6FC69158..0x6FC691A6 — D2Game_6FC68FC0 hireling creation / reward initialization
6fc69158: cmp    WORD PTR [esp+0x68], 0xffff  ; wMercHireFlag == 0xFFFF (fresh hire / A1Q2 Kashya reward)
6fc6915f: jne    0x6fc6919e
6fc69161: mov    edi, DWORD PTR [esp+0x20]    ; nRolledLevel
6fc69165: movzx  eax, WORD PTR [esp+0x1c]     ; wSubTypeId
6fc6916a: mov    ecx, DWORD PTR [esi+0x70]    ; bExpansion
6fc6916d: push   edi
6fc6916e: push   eax
6fc6916f: push   ecx
6fc69170: call   0x6fc2a3be                   ; D2Common.#11156 DATATBLS_GetHirelingTxtRecordFromIdAndLevel
6fc69175: test   eax, eax
6fc69177: je     0x6fc691ff                   ; returns early if NULL!
6fc69187: call   0x6fc2a472                   ; STATLIST_SetUnitStat(pMerc, STAT_EXPERIENCE, dwExp, 0)
6fc69190: call   0x6fc68ba0                   ; HIRELING_LevelUpHirelingAndSyncSkills
6fc69199: call   0x6fc68950                   ; MONSTER_SendMercStatPackets9EForPlayer
6fc691a6: call   0x6fc432b0                   ; MONUMOD_AssignSpecificUModAndInit(pMerc, 0x13, pGame, 0)
```

## Fix

In `src/d2kern-113c/tables/phase2d-datatbls-113c.ts` (`hydratePhase2dBinTablesIntoMemory113c`), whenever `Hireling.bin` is hydrated into `0x6FDF0078`/`0x6FDF007C` (or `0x6FDF0080` is not yet loaded), fill all `512` slots at `0x6FDF0080..0x6FDF0880` with `0xffffffff` and populate the first matching record index for every `(wVersion >= 0x64 ? 1 : 0, dwSubTypeId)` entry across all `120` records. This resolves fresh mercenary hiring and quest rewards across all 5 Acts (A1Q2 Kashya Rogue Scout, A2 Greiz, A3 Asheara, A5 Qual-Kehk).
