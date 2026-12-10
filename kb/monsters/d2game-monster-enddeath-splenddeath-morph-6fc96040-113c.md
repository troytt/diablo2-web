# D2Game.dll 1.13c — `MONSTER_EndDeath` (`0x6FC96040`) & `bSplEndDeath` Morph (`0x6FCCFC50`)

## Summary

At the end of a monster's `DT` (`MONMODE_DEATH = 0`) animation, `D2Game.dll` executes `MONSTER_EndDeath` (`0x6FC96040`) to transition the unit into `DD` (`MONMODE_DEAD = 12`), dispatch `EVENT_DEATH` (`0x0D`) item callbacks, and inspect `MonStats.bin` byte `bSplEndDeath` (`+0x1A4`):

- **`bSplEndDeath == 1`** (Fetish Shamans): Morphs the unit **in place** (preserving `dwUnitId`, `pPath`, `pRoom`, and `pMonsterData`) into `wMinion1` (`+0x26`) in `MONMODE_NEUTRAL (1)` via `MONSTER_MorphMonsterClassId` (`0x6FCCFC50`) and schedules its initial AI tick (`+2` frames) via `MONSTER_ScheduleInitialAiEvent` (`0x6FCCF920`). Because the unit ends the frame in `MONMODE_NEUTRAL (1)` with `UNITFLAG_DIRTY (0x01)` set, the server broadcasts **`S2C 0x6D` (`NPCStop`, `life = 0x80`)** instead of `S2C 0x69` (`NPCState` mode `0x09` dead).
- **`bSplEndDeath == 2`** (Owner-linked suicide/mount minions): Resolves the monster's owner via `SUNIT_GetOwnerUnit` (`0x6FD00A20`) and kills the owner via `0x6FCFEEE0(pGame, pOwner, 0, 1)`.

## Disassembly Evidence (`D2Game.dll` v1.13c)

### 1. `MONSTER_EndDeath` (`D2Game.dll:0x6FC96040..0x6FC960E5`)

```asm
6fc96040: push ebx
6fc96041: mov  ebx, edx                     ; ebx = pMonster
6fc96046: mov  esi, ecx                     ; esi = pGame
6fc96050: mov  edi, ebx
6fc96052: call 0x6fcfa750                   ; SUNITDMG_FreeAttackerCombatList(pMonster, pGame)
6fc96057: push 0xc                          ; MONMODE_DEAD = 12
6fc96059: push ebx
6fc9605a: call 0x6fc2a4a2                   ; D2Common.UNITS_ChangeAnimMode(pMonster, 12)
6fc9605f: push 0; push 0; push 0xd; push esi
6fc96066: call 0x6fc57030                   ; SUNIT_DispatchItemEventCallbacks(pMonster, pGame, 0x0D, 0, 0)
6fc9606b: mov  eax, [ebx+0x4]               ; dwClassId
...       ; pMonStats = sgptDataTables->pMonStatsTxt (+0xA78) + dwClassId * 0x1A8
6fc96096: movzx ecx, byte ptr [eax+0x1a4]   ; MonStats.bSplEndDeath
6fc9609d: dec  ecx
6fc9609e: je   0x6fc960c0                   ; bSplEndDeath == 1 -> morph into wMinion1
6fc960a0: dec  ecx
6fc960a1: jne  0x6fc960e2
; bSplEndDeath == 2:
6fc960a3: push esi
6fc960a4: mov  eax, ebx
6fc960a6: call 0x6fd00a20                   ; pOwner = SUNIT_GetOwnerUnit(pMonster, pGame)
6fc960ab: test eax, eax
6fc960ad: je   0x6fc960e2
6fc960af: push 1; push 0; mov edx, eax; mov ecx, esi
6fc960b7: call 0x6fcfeee0                   ; SUNITDMG_KillMonster(pGame, pOwner, 0, 1)
6fc960bf: ret
; bSplEndDeath == 1:
6fc960c0: mov  ax, word ptr [eax+0x26]      ; MonStats.wMinion1
6fc960c4: test ax, ax
6fc960c7: jl   0x6fc960e2
6fc960c9: movsx eax, ax
6fc960cc: cmp  eax, edx                     ; edx = nMonStatsTxtRecordCount (+0xA80)
6fc960ce: jg   0x6fc960e2
6fc960d0: push 1                            ; nAnimMode = MONMODE_NEUTRAL (1)
6fc960d2: push eax                          ; nNewClassId = wMinion1
6fc960d3: push esi                          ; pGame
6fc960d4: mov  eax, ebx                     ; pUnit
6fc960d6: call 0x6fccfc50                   ; MONSTER_MorphMonsterClassId(pUnit, pGame, morphId, 1)
6fc960db: mov  eax, esi
6fc960dd: call 0x6fccf920                   ; MONSTER_ScheduleInitialAiEvent(pGame, pUnit)
```

### 2. `MONSTER_MorphMonsterClassId` (`D2Game.dll:0x6FCCFC50..0x6FCCFCD8`)

```asm
6fccfc98: push esi
6fccfc99: call 0x6fc2a478                   ; pRoom = D2Common.UNITS_GetRoom(pUnit)
6fccfc9e: mov  ebx, [esi+0xc]               ; dwUnitId
6fccfca1: mov  edi, eax                     ; pRoom
6fccfca3: mov  eax, [esp+0x14]              ; pGame
6fccfca7: push eax
6fccfca8: call 0x6fccfb90                   ; MONSTER_DestroyMonsterUnit(pUnit, pGame)
6fccfcad: mov  ecx, [esp+0x14]              ; ecx = pGame
6fccfcb1: push ebx                          ; arg2 = dwUnitId (real DLL ABI of 0x6FCD0320!)
6fccfcb2: push esi                          ; arg1 = pUnit
6fccfcb3: mov  edx, edi                     ; edx = pRoom
6fccfcb5: mov  [esi+0x4], ebp               ; pUnit->dwClassId = nNewClassId
6fccfcb8: call 0x6fcd0320                   ; MONSTER_InitMonsterUnit(pGame, pRoom, pUnit, dwUnitId)
6fccfcbd: mov  ecx, [esp+0x1c]              ; nAnimMode
6fccfcc1: push ecx
6fccfcc2: push esi
6fccfcc3: call 0x6fc2a4a2                   ; D2Common.UNITS_ChangeAnimMode(pUnit, nAnimMode)
```

### 3. `MONSTER_InitStats` Skill-List Reallocation (`D2Game.dll:0x6FCD0188..0x6FCD0195`)

```asm
6fcd0188: mov  ecx, [esp+0x6c]              ; pGame
6fcd018c: mov  edx, [ecx+0x1c]              ; pMemPool
6fcd018f: push edx
6fcd0190: call 0x6fc2ad8a                   ; D2Common.SKILLS_AllocSkillList(pMemPool)
6fcd0195: mov  [ebx+0xa8], eax              ; unconditionally replaces pUnit->pInfo!
```

When morphing a Fetish Shaman (which owns Inferno and Resurrect skills in `pUnit+0xA8`) into a Fetish (which has no skills), unconditionally replacing `pUnit+0xA8` prevents the morphed Fetish from inheriting the shaman's old skill list.

## Class-of-Bug Sweep Across All 734 `MonStats.bin` Rows (Acts 1–5)

| `hcIdx` | `baseId` | `bSplEndDeath` (`+0x1A4`) | `wMinion1` (`+0x26`) | Act / Monster |
|---|---|---|---|---|
| `278` | `278` | `1` | `141` (`fetish1`) | Act 3 `fetishshaman1` |
| `279` | `278` | `1` | `142` (`fetish2`) | Act 3 `fetishshaman2` |
| `280` | `278` | `1` | `143` (`fetish3`) | Act 3 `fetishshaman3` |
| `281` | `278` | `1` | `144` (`fetish4`) | Act 3 `fetishshaman4` (incl. Witch Doctor Endugu) |
| `282` | `278` | `1` | `145` (`fetish5`) | Act 3 `fetishshaman5` |
| `662` | `278` | `1` | `656` (`fetish6`) | Act 5 Guest `fetishshaman6` |
| `663` | `278` | `1` | `657` (`fetish7`) | Act 5 Guest `fetishshaman7` |
| `664` | `278` | `1` | `658` (`fetish8`) | Act 5 Guest `fetishshaman8` |
| `435` | `435` | `2` | `-1` | Act 5 `putriddefiler` / minion owner kill |

## Root Causes Fixed in `src/d2kern-113c/`

1. **`MONSTER_EndDeath113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`)**: The `MonsterSliceWorldLike113c` replay branch omitted `SUNITDMG_FreeAttackerCombatList113c` and the entire `bSplEndDeath` (`1` morph / `2` owner kill) block, leaving killed Fetish Shamans dead in mode `12` (`S2C 0x69` wire state `0x09`) instead of morphing into `wMinion1` in mode `1` (`S2C 0x6D`).
2. **`MONSTER_MorphMonsterClassId_6FCCFC50_113c` (`src/d2kern-113c/game/k2-w4b7-113c.ts`)**: Defaulted `dllAbi = false` while passing `dwUnitId` as argument 5 to `MONSTER_InitMonsterUnit113c` (which interprets argument 5 as `nMode` when `dllAbi === false` and `dwUnitId` only when `dllAbi === true`). Changed default to `dllAbi = true`.
3. **`MONSTER_InitStats113c` (`src/d2kern-113c/game/regpop-spawn-113c.ts`)**: Guarded `pUnit + 0xA8` allocation with `if (m.u32(pUnit + 0xa8) === 0)`, causing morphed units to retain pre-morph skills; updated to unconditionally allocate a fresh skill list matching `0x6FCD0188..0x6FCD0195`.
