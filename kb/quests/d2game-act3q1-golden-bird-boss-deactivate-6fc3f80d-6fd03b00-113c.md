# `D2Game.dll` v1.13c Act 3 Quest 1 (Golden Bird) Boss Release on Inactive Compression (`0x6FC3F80D` -> `0x6FD03B00`)

## Summary

Act 3 Quest 1 (*The Golden Bird*, quest node `0x12`, quest bit ID `0x14`, source `Quests/a3q4.cpp`)
dynamically binds the Jade Figurine (`'j34 '`) drop callback (`0x6FD08010`) to the first eligible
non-flying Act 3 Unique/SuperUnique boss monster spawned via `MONUMOD_SpawnMinionOrUniqueMonster`
(`0x6FC44950` -> `0x6FC56140` -> `0x6FD08200`).

When `ACT3Q1_AttachGoldenBirdBossMonster` (`0x6FD08200`) binds a boss, it sets:
- `pQuest->cb[8]` (`+0xC0`) = `0x6FD08010`
- `pQuestState+0x01` (`bReadyToBindBoss`) = `0`
- `pQuestState+0x02` (`bBossCurrentlyBound`) = `1`
- `pQuestState+0x04` (`dwBossGuid`) = `pMonster->dwUnitId`

If the player moves past that Act 3 boss without killing it and its room deactivates,
`SUNITINACTIVE_CompressMonsterUnit` (`0x6FC3F600`) checks whether the compressed boss unit holds
Act 3 Quest 1 (`nQuestId == 0x14`, `bInit == 1`) and calls `ACT3Q4_OnQuestUnitDeactivate` (`0x6FD03B00`),
which clears `pQuestState+0x02 = 0` and re-arms `pQuestState+0x01 = 1` if `pQuestState+0x04 == dwUnitId`.
This ensures the next Act 3 boss spawned (for example Witch Doctor Endugu in Flayer Dungeon Level 3 `L91`)
can bind Quest `0x12` and drop the Jade Figurine (`'j34 '`) + send `S2C 0x5D` (`5d 12 00 01 00 00`).

## Real 1.13c Disassembly Evidence

### `SUNITINACTIVE_CompressMonsterUnit` (`0x6FC3F600`, lines `0x6FC3F7CB..0x6FC3F812`)

```asm
6fc3f7cb: cmp  DWORD PTR [esi], ebx                ; pUnit->dwType == UNIT_MONSTER (1)
6fc3f7cd: jne  0x6fc3f812
6fc3f7cf: mov  eax, DWORD PTR [esi+0x14]           ; pMonsterData
6fc3f7d2: test eax, eax
6fc3f7d4: je   0x6fc3f812
6fc3f7d6: test BYTE PTR [eax+0x16], bl             ; fFlags & 0x01 (bBoss / bOther)
6fc3f7d9: je   0x6fc3f812
6fc3f7db: or   DWORD PTR [ebp+0x18], ebx           ; pInactiveNode->dwFlags |= 0x01
6fc3f7de: mov  edi, DWORD PTR [esi+0x74]           ; pQuestNode = pUnit->pQuest
6fc3f7e1: test edi, edi
6fc3f7e3: je   0x6fc3f812
6fc3f7e5: push esi
6fc3f7e6: call 0x6fc2a478                          ; UNITS_GetRoom(pUnit)
6fc3f7eb: push eax
6fc3f7ec: call 0x6fc2a556                          ; DUNGEON_GetLevelIdFromRoom(pRoom)
6fc3f7f1: push eax
6fc3f7f2: call 0x6fc2a56e                          ; DRLG_GetActNoFromLevelId(nLevelId)
6fc3f7f7: cmp  al, 0x2                             ; Act 3 (actNo == 2)
6fc3f7f9: jne  0x6fc3f812
6fc3f7fb: mov  eax, DWORD PTR [edi]                ; pQuest = pQuestNode->pQuestData
6fc3f7fd: cmp  DWORD PTR [eax+0xe0], 0x14          ; pQuest->nQuestId == 0x14 (Golden Bird)
6fc3f804: jne  0x6fc3f812
6fc3f806: cmp  BYTE PTR [eax+0xa], bl              ; pQuest->bInit == 1
6fc3f809: jne  0x6fc3f812
6fc3f80b: mov  ecx, esi                            ; ecx = pUnit
6fc3f80d: call 0x6fd03b00                          ; ACT3Q4_OnQuestUnitDeactivate(pQuest, pUnit)
```

### `ACT3Q4_OnQuestUnitDeactivate` (`0x6FD03B00`)

```asm
6fd03b00: mov  eax, DWORD PTR [eax+0x18]           ; pQuestState = pQuest->pState
6fd03b03: push ebx
6fd03b04: mov  bl, BYTE PTR [eax+0x2]
6fd03b07: mov  dl, 0x1
6fd03b09: cmp  bl, dl                              ; if (pQuestState->b02 == 1)
6fd03b0b: jne  0x6fd03b25
6fd03b0d: test ecx, ecx
6fd03b0f: jne  0x6fd03b16
6fd03b11: or   ecx, 0xffffffff                     ; dwGuid = -1
6fd03b14: jmp  0x6fd03b19
6fd03b16: mov  ecx, DWORD PTR [ecx+0xc]            ; dwGuid = pUnit->dwUnitId
6fd03b19: cmp  DWORD PTR [eax+0x4], ecx            ; if (pQuestState->dwBossGuid == dwGuid)
6fd03b1c: jne  0x6fd03b25
6fd03b1e: mov  BYTE PTR [eax+0x2], 0x0             ; pQuestState->b02 = 0
6fd03b22: mov  BYTE PTR [eax+0x1], dl              ; pQuestState->b01 = 1 (re-armed)
6fd03b25: pop  ebx
6fd03b26: ret
```

## Class-of-Bug Sweep (`SUNITINACTIVE` `0x6FC3E960..0x6FC40B00`)

Audited every call from `0x6FC3E960..0x6FC40B00` into `QUESTS` (`0x6FC53000..0x6FC57000`) and Act quest
modules (`0x6FC76000..0x6FC87000`, `0x6FCD8000..0x6FD0F000`):
- `0x6FC3F80D -> 0x6FD03B00`: **Fixed** — wired into `MONSTER_SaveInactiveMonsterNode113c` (`a1c-post150-f150-f276-113c.ts`).
- `0x6FC3FBE5 -> 0x6FCD8940` (Act 4 Q3 seal-boss check during restoration): already wired in `boot-init-gap-a-113c.ts`.
- `0x6FC3FD9B -> 0x6FC44E70` (restoring unique/SU bosses via `0x6FC44950` -> `0x6FC56140`): already wired in `boot-init-gap-a-113c.ts`.
- No other quest deactivation/restoration hooks exist across Acts 1–5 in `SUNITINACTIVE`.
