# Diablo II v1.13c Kernel Replay Parity Fixes (`k6-s2c` & `k6-s4`, Issue #2108)

Exact PE32 disassembly proofs (`objdump -d -M intel` against official v1.13c `D2Game.dll` and
`D2Common.dll`) for all kernel divergences and F3+ runtime-execution gaps resolved while bringing
all 11 previously untested K6 golden scenarios (`k6-s2c`: 3 scenarios, 1,370 frames; `k6-s4`: 8
scenarios, 5,107 frames; total 6,477 frames) to full-horizon strict & position zero-divergence and
`0` unexempted F3+ VA gaps.

## 1. `D2Game:0x6FC9ADF0` — `UNIT_FlushEventNotifyQueueToClient` (`case 0x9A` wire layout)

**Scenario**: `k6s2c-act1-repair-merc-intro` F521 (`S2C 0x9A` triggered skill cast at coords).

**Exact disassembly (`D2Game.dll`, `0x6FC9AE67..0x6FC9AEB4`, jump table `0x6FC9AFE0[2]`, `0x6FC9B008[0x9A-0x23]`)**:

```asm
; esi = pUnit, ebp = pNode (0x14-byte node queued by 0x6FC9A440)
; Before pushes, pPkt = [esp+0x18] (after push 0x11: lea edx,[esp+0x1c]; after push edx: [esp+0x20])
6fc9ae67: mov    eax,DWORD PTR [esi+0xc]      ; pUnit->dwUnitId
6fc9ae6a: mov    ecx,DWORD PTR [esi]          ; pUnit->dwUnitType
6fc9ae6c: movzx  edx,WORD PTR [ebp+0x8]       ; wSkillId (zero-extended to u32)
6fc9ae70: mov    DWORD PTR [esp+0x1a],eax     ; pPkt+0x02 = dwUnitId (u32)
6fc9ae74: mov    ax,WORD PTR [ebp+0xc]        ; wTargetX
6fc9ae78: mov    BYTE PTR [esp+0x19],cl       ; pPkt+0x01 = bUnitType (u8)
6fc9ae7c: mov    cx,WORD PTR [ebp+0xe]        ; wTargetY
6fc9ae80: mov    WORD PTR [esp+0x23],ax       ; pPkt+0x0b = wTargetX (u16)
6fc9ae85: mov    al,BYTE PTR [ebp+0xa]        ; bSkillLevel
6fc9ae88: mov    WORD PTR [esp+0x25],cx       ; pPkt+0x0d = wTargetY (u16)
6fc9ae8d: movzx  cx,BYTE PTR [ebp+0x10]       ; bExtra (zero-extended to u16)
6fc9ae92: mov    DWORD PTR [esp+0x1e],edx     ; pPkt+0x06 = dwSkillId (u32)
6fc9ae96: push   0x11                         ; length = 17 bytes
6fc9ae98: lea    edx,[esp+0x1c]               ; pPkt
6fc9ae9c: mov    BYTE PTR [esp+0x26],al       ; pPkt+0x0a = bSkillLevel (u8)
6fc9aea0: mov    eax,DWORD PTR [esp+0x38]     ; pClient
6fc9aea4: push   edx
6fc9aea5: mov    BYTE PTR [esp+0x20],0x9a     ; pPkt+0x00 = 0x9A (u8)
6fc9aeaa: mov    WORD PTR [esp+0x2f],cx       ; pPkt+0x0f = wExtra (u16)
6fc9aeaf: call   0x6fcaa3e0                   ; NET_QueuePacketToClientBuffer
```

**Root cause & fix**: `UNIT_FlushEventNotifyQueueToClient113c` in
`src/d2kern-113c/game/boot-init-gap-a-113c.ts` omitted `bUnitType` at `+0x01`, packed `wSkillId` as
u16 at `+0x07`, and wrote `pNode->pNext` (`[pNode+0x00]`) at `+0x09`. Fixed to the exact 17-byte
layout above. All 8 sibling opcodes in `0x6FC9B008` (`0x23, 0x99, 0x9E, 0xA1, 0xA3, 0xA4, 0xA5,
0xAB`) were audited against `0x6FC9AE30..0x6FC9AFDC`; `0xA4` (`+0x00=0xA4, +0x01=u16[pNode+0x08]`,
3 bytes) and all delegated handlers already match.

## 2. `D2Game:0x6FD11680` & `0x6FCC19A0` — Triggered Skill `wSrvDoFunc` / `wSrvMissile` / Cost Tail

**Scenarios**: `k6s2c-act1-repair-merc-intro` F474 (Fire Ball #47 `item_skillonattack` infinite
recursion) & F487 (`decquant` `0x6FCC1790`), `k6s2c-nm-merc-expword` F236 (`stat8` mana
`0x6FCBF850`), `k6s4-combat-procs-necro-events` F664 (`stat8` mana).

**Exact disassembly (`D2Game.dll`, `0x6FD11695..0x6FD116B9`)**:

```asm
6fd1169e: mov    eax,DWORD PTR [esp+0x44]     ; bUseItemTargetOffset (arg6)
6fd116a2: mov    ecx,DWORD PTR [esp+0x28]     ; nSkillLevel
6fd116a6: mov    edx,DWORD PTR [esp+0x20]     ; pGame
6fd116aa: push   eax                          ; bUseAltFunc = bUseItemTargetOffset
6fd116ab: push   0x1                          ; bCheckItem = 1
6fd116ad: push   0x0                          ; bConsumeMana = 0
6fd116af: push   ecx
6fd116b0: push   ebp                          ; nSkillId
6fd116b1: push   edx
6fd116b2: mov    eax,esi                      ; pCaster
6fd116b4: call   0x6fcc19a0                   ; SKILLS_ExecuteSkillDoFunc
```

**Exact disassembly (`D2Game.dll`, `0x6FCC1B05..0x6FCC1CA8`)**:

```asm
; ecx = movsx WORD PTR [esi+0x2e] (wSrvDoFunc); override with wItemEffect (+0x16a) > 1
; when bUseAltFunc ([esp+0x3c]) && bCheckItem ([esp+0x38]). NO fallback to +0x0a (flags) / +0x0c (nCharClass).
6fcc1b0d: mov    ax,WORD PTR [esi+0x16a]
6fcc1b14: cmp    ax,0x1
6fcc1b18: jle    0x6fcc1b1d
6fcc1b1a: movsx  ecx,ax
6fcc1b1d: mov    eax,DWORD PTR [ecx*4+0x6fd274a8]
...
; Launch wSrvMissile (+0x46) if >= 0 and valid via 0x6FC21250; set doResult ([esp+0x10]) = 1
6fcc1b3a: mov    ax,WORD PTR [esi+0x46]
6fcc1b3e: test   ax,ax
6fcc1b41: jl     0x6fcc1c3f
6fcc1b47: movsx  eax,ax
6fcc1b4a: call   0x6fc21250                   ; MISSILES_GetTxtRecordFast
6fcc1b4f: test   eax,eax
6fcc1b51: je     0x6fcc1c3f
...
6fcc1bd4: mov    cl,BYTE PTR [eax+0x4]        ; Skills.txt dwFlags[0] & 0x02 (bit 1)
6fcc1c03: call   0x6fcc1880                   ; SKILLS_CreateProjectileAtOffsetWithAmmoCheck
6fcc1c10: mov    DWORD PTR [esp+0x10],0x1     ; doResult = 1
; else:
6fcc1c28: call   0x6fcc28f0                   ; SKILLS_CreateDirectionalProjectileWithToHitAndAmmo
6fcc1c35: mov    DWORD PTR [esp+0x10],0x1     ; doResult = 1
...
6fcc1c3f: mov    eax,DWORD PTR [esp+0x10]     ; return 0 if doResult == 0
6fcc1c43: test   eax,eax
6fcc1c45: je     0x6fcc1a72
6fcc1c4b: mov    eax,DWORD PTR [esp+0x34]     ; if bConsumeMana == 0, skip mana/decquant/delay tail
6fcc1c4f: test   eax,eax
6fcc1c51: je     0x6fcc1cf5
6fcc1c8a: call   0x6fcbf850                   ; SKILLS_ConsumeSkillManaOrCharge
6fcc1ca3: call   0x6fcc1790                   ; SKILLS_ConsumeThrowOrQuiverQuantityForPlayer
```

**Root cause & fix**:
- `SKILLS_CastTriggeredSkillCore113c` (`src/d2kern-113c/game/k2-gap-itemdef-113c.ts`) passed the
  wrong `(bConsumeMana, bCheckItem, bUseAltFunc)` tuple; fixed to `(0, 1, bUseItemEffect)` (the
  identical fix landed in base `#2106`, so `k2-gap-itemdef-113c.ts` is 0-diff in `#2108`).
- `SKILLS_ExecuteSkillDoFunc113c` (`src/d2kern-113c/game/a1c-post150-f786-f1040-113c.ts`) fell back
  to `Skills.txt+0x0a` (flag bytes) / `+0x0c` (`nCharClass`) when `wSrvDoFunc === 0`, causing Fire
  Ball `#47` (`wSrvDoFunc=0, wSrvMissile=62, nCharClass=+0x0c=1 [Sorceress]`) to recursively
  dispatch `SrvDoFunc_001_Attack113c`. Removed the bogus fallback, added canonical `wSrvMissile`
  validation (`0x6FC21250`) and triggered-cast projectile spawn (`0x6FCBFA30`, `0x6FCC1880` /
  `0x6FCC28F0`) with `doResult = 1` so active casts still execute `0x6FCBF850` mana consume and
  `0x6FCC1790` `decquant`, and preserved base `#2106`'s `bConsumeMana !== 0` guard around the
  cost/delay tail.

## 3. `D2Game:0x6FC32D60` — `ITEMS_DropMonsterTreasure` (`bSkipNoDrop` forwarded verbatim)

**Scenario**: `k6s4-barb-corpses-throw-procs` F488 (Barbarian Find Item corpse pop missing gold
drop `t4[17]`).

**Exact disassembly (`D2Game.dll`, `0x6FC32D60..0x6FC32DE0`)**:

```asm
; edi = pGame, esi = pMonster, [esp+0x04..0x20] = 8 stack args:
;   arg5 ([esp+0x14] at entry) = bSkipNoDrop (Find Item 0x6FC958D7: push 1 -> 0x6FC95680 -> 0x6FC958C0: call 0x6fc32d60)
;   arg8 ([esp+0x20] at entry) = nMaxDrops
6fc32d60: mov    eax,DWORD PTR [edi+0x70]     ; bExpansion
6fc32d64: xor    ebx,ebx                      ; lookupLvl = 0 (never gated by bSkipNoDrop!)
6fc32d6a: mov    al,BYTE PTR [edi+0x6d]       ; nDifficulty > 0
...
6fc32d9e: call   0x6fc2a42a                   ; STATLIST_GetUnitStat(pMonster, STAT_LEVEL=12, 0)
6fc32da3: mov    ebx,eax
6fc32da5: mov    eax,DWORD PTR [esp+0xc]      ; wTcId (arg2; +4 for saved ebx)
6fc32da9: push   ebx
6fc32daa: push   eax
6fc32dab: call   0x6fc2b44a                   ; DATATBLS_GetTreasureClassExFromIdAndLevel
6fc32db2: pop    ebx                          ; restore entry esp
6fc32db5: mov    ecx,DWORD PTR [esp+0x20]     ; arg8 = nMaxDrops
6fc32db9: mov    edx,DWORD PTR [esp+0x1c]     ; arg7
6fc32dbd: push   ecx
6fc32dbe: mov    ecx,DWORD PTR [esp+0x1c]     ; arg6 (esp shifted -4)
6fc32dc2: push   edx
6fc32dc3: mov    edx,DWORD PTR [esp+0x1c]     ; arg5 = bSkipNoDrop ([entry esp+0x14]; received at [ebp+0x20] in 0x6FC32380)
6fc32dc7: push   ecx
...
6fc32dcc: push   edx                          ; forward bSkipNoDrop verbatim
...
6fc32ddb: call   0x6fc32380                   ; ITEMS_ChooseTreasureClassAndDrop(..., bSkipNoDrop, ...)
6fc32de0: ret    0x20
```

**Root cause & fix**: `ITEMS_DropMonsterTreasure_6FC32D60_113c`
(`src/d2kern-113c/game/k2-real-itemdrop-113c.ts`) misnamed `bSkipNoDrop` as `bNoUpgrade`, gated the
NM/Hell `lookupLvl` upgrade on it, and hardcoded `0` as the final argument to `0x6FC32380`. Fixed
to compute `lookupLvl` unconditionally and forward `bSkipNoDrop` verbatim.

## 4. `D2Game:0x6FCFE1EB` -> `0x6FC57030` (`EVENT_HITBYMELEE = 1`) — Defender Melee Event Callbacks

**Scenario**: `k6s4-combat-procs-necro-events` F432 (Life Tap `0x6FC6E760` `S2C 0x11` overlay `0x97`
and D2Common `0x6FD88080` / `0x6FD880E0`).

**Exact disassembly (`D2Game.dll`, `0x6FCFE1EB..0x6FCFE1F2`)**:

```asm
6fcfe1eb: push   ebp                          ; pDamage
6fcfe1ec: push   edi                          ; pAttacker
6fcfe1ed: push   0x1                          ; EVENT_HITBYMELEE = 1
6fcfe1ef: push   eax                          ; pGame
6fcfe1f0: mov    ebx,esi                      ; pDefender
6fcfe1f2: call   0x6fc57030                   ; SUNIT_DispatchItemEventCallbacks
```

**Root cause & resolution**: Originally `onDamagedInMeleeEvents` in
`src/d2kern-113c/game/replay-kernel-113c.ts` manually whitelisted only 3 defender `EVENT_HITBYMELEE`
callbacks, dropping `0x6FC6E760` (Life Tap) and sibling callbacks. Wave 2-2 (`#2104`/`#2105`)
upgraded `onDamagedInMeleeEvents` directly to canonical
`SUNIT_DispatchItemEventCallbacks113c(mem, pDef, pg, 1, pAtt, dmgPtr)` (`0x6FC57030`), which
handles `0x6FC6E760` and all sibling defender `EVENT_HITBYMELEE` callbacks uniformly (rebased cleanly
in `#2108` Phase B-1 with zero whitelist duplication).

## 5. `D2Common:0x6FD7C7C0` — `ITEMMODS_UpdateSetItemBonusStates` (`addFunc == 2`, `count == 0` underflow)

**Scenario**: `k6s4-death-corpse-c2s-tomes-craft` F405 (player death unequip of Set item `Arctic
Furs` `#16`, `fidx=55`, `addFunc=2`, `dwMask=0` -> lost all 5 base magic stats `stat 16=277,
39/41/43/45=10`, collapsing corpse item `#22` `stat(31:0)` from `45` to `12`).

**Exact disassembly & `.rdata` (`D2Common.dll`, `0x6FD7C825..0x6FD7C896`, `0x6FDDCA00..0x6FDDCA1C`)**:

```asm
; .rdata: [0x6FDDCA04] = 0x00000000, [0x6FDDCA08..0x6FDDCA18] = [0xA5, 0xA6, 0xA7, 0xA8, 0xA9]
6fd7c825: mov    eax,DWORD PTR [ebp*4+0x6fde4748] ; popcount(dwMask); 0 when unequipped
6fd7c82c: lea    edi,[eax-0x1]                    ; edi = -1
...
6fd7c853: lea    edi,[edi*4+0x6fddca08]           ; starts at 0x6FDDCA04 when edi = -1
6fd7c85a: mov    ebp,0x2000                       ; STATLIST_FLAG_SET
6fd7c860: mov    edx,DWORD PTR [edi]              ; loads 0x00000000 at index -1
6fd7c862: test   edx,edx
6fd7c864: je     0x6fd7c89b                       ; skips safely in native DLL!
6fd7c874: call   0x6fd87f80                       ; STATLIST_FindSubListByStateAndFlags
...
6fd7c890: or     eax,ebp                          ; STATLIST_FLAG_SET (0x2000) -> moves to pMyStats (+0x40)
```

**Root cause & fix**: In `src/d2kern-113c/common/statlist.ts`, `SET_BONUS_STATES_6FDDCA08[-1]`
evaluated to `undefined`, failing `if (stateId === 0) continue` and coercing to `state = 0` inside
`findSubListByStateAndFlags113c`, moving the item's own `state=0` magic statlist (`0x2CE25C0`) onto
inactive `+0x40` with flag `0x2000`. Clamped out-of-bounds index reads to `0` across both
`addFunc === 1` and `addFunc === 2`.

**Snapshot hydration complement** (`src/d2kern-113c/game/replay-kernel-113c.ts`,
`hydrateSnapshotKernelTables113c`): `d2oracle` snapshots dump `D2StatListEx+0x3C` (`pMyLastList`)
but omit inactive `D2StatListEx+0x40` (`pMyStats`) sublists. When hydrating a unit/item whose
`+0x3C`/`+0x40` contains an unloaded native pointer, dangling links are zeroed; if a `dwQuality==5`
Set item (`addFunc != 0`, `format != 0`) had an unloaded non-zero `+0x40`, its inactive `0x2040`
partial-set sublists (`0xA5..0xA9`) are reconstructed from `SetItems.txt` `aprop1a..5b` (`+0x118`)
via canonical `ITEMMODS_ApplyItemProperty113c` (`D2Common:0x6FD95AA0`) while preserving the item's
live RNG seed (`+0x20/+0x24`). For `Arctic Furs` (`fidx=55`), this restores `state=0xA5`
(`stat 214=24` def/lvl) and `state=0xA6` (`stat 43=15` cold res), producing byte-exact `S2C 0x9D`
action `0x08` (`51` bytes, `setMask=0b00011`) and corpse item `#22` `stat(31:0)=45`.

## 6. F3+ Runtime Execution Deduplication (6 Inlined / Short-Circuited Calls)

All 6 remaining F3+ VA gaps were caused by inline copies or premature short-circuits bypassing
already-ported canonical `@va` functions:

| Gap VA | Scenario / Frame | Exact Binary Call Site (`objdump -d -M intel`) | Canonical Fix |
| --- | --- | --- | --- |
| `D2Common:0x6FD73EF0` (`ITEMS_CheckNotBrokenOrUnequipping`) | `k6s4-act3` | `0x6FD6FFEF: mov esi,[ecx+0x14]; push esi; call 0x6fd73ef0` (no NULL guard) | Removed `pLeft !== 0 &&` short-circuit in `INVENTORY_GetEquippedShield113c` (`common/inventory.ts`) |
| `D2Common:0x6FD80530` (`UNITS_CanDualWield`) | `k6s4-barb` | `0x6FD82EF5: push ebx; call 0x6fd80530` | Registered `UNITS_CanDualWield113c` via `registerUnitCanDualWieldHook113c` (`common/unit.ts`, `game/replay-kernel-113c.ts`) |
| `D2Common:0x6FD882F0` (`STATLIST_GetStatsByIdFromList`) | `k6s4-act3` | `0x6FDBBA32: push 0x80; push 0xb4; lea ecx,[esp+0x18]; call 0x6fd882f0` | Replaced inline loop in `MISSILE_ApplyDamageDataToStatList113c` with `STATLIST_GetStatsByIdFromList113c` (`common/statlist.ts`) |
| `D2Game:0x6FC60E10` (`MISSILE_SrvDo_PeriodicSrvDoFunc`) | `k6s4-barb` F543 | `0x6FD2D970[14] = 0x6FC60E10` (Grim Ward missile `253`) | Added optional hooks params to `MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c` (`game/k2-w3b4-113c.ts`) and replaced inline `case 14` (`game/k3-p52-sorc-handlers-113c.ts`) |
| `D2Game:0x6FD00D00` (`SUNIT_PlaceUnitAtRoomAndCoords`) | `k6s4-death-corpse` F613 | `0x6FC4016A: call 0x6fd00d00` in `ROOM_RefreshUnitsAndLoadSaved` | Delegated `uType === 0` corpse relocation in `relocateSavedUnitToRoom113c` to `SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00_113c` (`game/act-rooms-113c.ts`) |
| `D2Game:0x6FD12220` (`AI_StartAttackMode`) | `k6s2c-act1-repair-merc-intro` F452 | `0x6FCA33AD: mov eax,0x9; call 0x6fd12220` and `0x6FCA340C: mov eax,0x9; call 0x6fd12220` | Replaced direct `MONSTER_StartMode113c(..., 9, ...)` in `AiFallen113c` world branch with `AI_StartAttackMode113c` and fixed swapped args at sibling call (`game/k2-real-s2c-combat-113c.ts`) |
