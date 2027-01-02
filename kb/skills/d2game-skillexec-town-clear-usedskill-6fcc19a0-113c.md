# D2Game.dll In-Town Skill Abort `SKILLS_SetUsedSkill(pUnit, NULL)` & Pet Warp `mode=14` Preservation (v1.13c)

## Summary

Verified against official Diablo II: Lord of Destruction v1.13c `D2Game.dll` (`ImageBase=0x6FC20000`) and `D2Common.dll` (`ImageBase=0x6FD50000`):

1. **Pet/mercenary warps do NOT reset `MONMODE_SEQUENCE (14)` to `MONMODE_NEUTRAL (1)`**. `PETS_WarpPetUnitToRoomAndCoord` (`D2Game:0x6FCB71F0`) preserves `dwAnimMode`, `pUsedSkill`, and `EVENT_MODE_STEP` (type `0`), and `NET_SendMonsterSkillCastPacket4COr4D` (`D2Game:0x6FD134C0`) legitimately emits 17-byte `S2C 0x4D` on non-action frames in town while `pUsedSkill != NULL`.
2. **In-town / `NULL`-room skill abort clears `pUsedSkill`**. When a non-`InTown` skill (`pSkillsTxt[+0x05] & 0x01 == 0`) aborts inside `SKILLS_ExecuteSkillDoFunc` (`D2Game:0x6FCC19A0`, for `dwUnitType in {0, 1}`, `pUsedSkill != NULL`, `(pUsedSkill->dwFlags & 1) == 0`, and `pRoom == NULL || DUNGEON_CheckRoomIsTown(pRoom) != 0`) or `SKILLS_ExecuteSkillStart` (`D2Game:0x6FCBFD00`, in town after non-null `pRoom`), `D2Game.dll` calls `SKILLS_SetUsedSkill(pUnit, NULL)` (`D2Common.#11103`, `D2Common:0x6FD803E0`). For `UNIT_PLAYER` (`dwUnitType == 0`) only, it also calls `PLAYER_StartModeAtCoords(pGame, pUnit, 0, PLRMODE_TNEUTRAL=5, 0, 0, 1)` (`D2Game:0x6FC98550`). For `UNIT_MONSTER` (`dwUnitType == 1`), `dwAnimMode` remains unchanged until animation end.
3. **Why `S2C 0x4D`/`0x4C` vanishes and `dwSeqSpeed` stays frozen**: Once an in-town action frame clears `pUsedSkill = NULL`, `NET_SendMonsterSkillCastPacket4COr4D` (`D2Game:0x6FD134C0`) sees `pSkill == NULL` and suppresses `S2C 0x4D`/`0x4C`, returning to the dungeon before animation end cannot fire a second ghost hit, and `D2Common.#10819` (`UNITS_SetUnitAnimMode`, `D2Common:0x6FD83110`) skips rewriting `dwSeqSpeed` (`pUnit + 0x3C`) because `UNITS_IsAttackAnimMode` (`D2Common:0x6FD80BD0`) returns `0` when `pUsedSkill == NULL`.

## Verified `D2Game.dll` Import Thunks

| `D2Game` Thunk | IAT Slot | `D2Common` Ordinal | Semantic Role |
|---|---|---|---|
| `0x6FC2A478` | `0x6FD182E4` | `#10331` | `UNITS_GetRoom(pUnit)` |
| `0x6FC2A496` | `0x6FD182F8` | `#11103` | `SKILLS_SetUsedSkill(pUnit, pSkill)` (`0x6FD803E0`) |
| `0x6FC2A4A2` | `0x6FD18300` | `#11090` | `UNITS_ChangeAnimMode(pUnit, nMode)` |
| `0x6FC2A4DE` | `0x6FD18328` | `#10158` | `UNITROOM_RefreshUnit(pUnit)` |
| `0x6FC2A682` | `0x6FD18440` | `#11056` | `PATH_SetCollisionMask(pPath, mask)` |
| `0x6FC2A688` | `0x6FD18444` | `#10648` | `MONSTERS_IsDead(pUnit)` |
| `0x6FC2A6CA` | `0x6FD18470` | `#10533` | `PATH_WarpUnitToRoomAndCoord(pPath, pUnit, pRoom, x, y)` |
| `0x6FC2A6E8` | `0x6FD18484` | `#10067` | `UNITS_SetPathRoomRefreshFlag(pUnit, 1)` |
| `0x6FC2A79C` | `0x6FD184FC` | `#10397` | `SKILLS_GetFlags(pSkill)` (`0x6FD9DE40`, reads `*(u32*)(pSkill + 0x0C)`) |
| `0x6FC2A808` | `0x6FD18544` | `#10057` | `DUNGEON_CheckRoomIsTown(pRoom)` (`0x6FD8C390`) |
| `0x6FC2AABA` | `0x6FD18710` | `#10511` | `SKILLS_GetUsedSkill(pUnit)` (`0x6FD803A0`; asserts `'Skills.cpp':0x65c` if `pUnit == 0`) |
| `0x6FC2AAC6` | `0x6FD18718` | `#10983` | `PATH_GetFirstPointX(pPath)` |
| `0x6FC2AAD8` | `0x6FD18724` | `#10764` | `PATH_GetFirstPointY(pPath)` |
| `0x6FC2B084` | `0x6FD18AEC` | `#10426` | `UNITS_HasAnimFinished(pUnit)` |
| `0x6FC2B08A` | `0x6FD18AF0` | `#10853` | `UNITS_AdvanceAnimFrame(pUnit)` |

## Disassembly Proof

### 1. `SKILLS_ExecuteSkillDoFunc` (`D2Game:0x6FCC1A01..0x6FCC1A75`)

```asm
6fcc1a01: je  0x6fcc1a11                  ; dwUnitType == 0 (UNIT_PLAYER)
6fcc1a03: cmp eax, 1                      ; dwUnitType == 1 (UNIT_MONSTER)
6fcc1a06: je  0x6fcc1a11
6fcc1a0c: jmp 0x6fcc1ac5                  ; skip town check for other unit types
6fcc1a1a: call 0x6fc2aaba                 ; SKILLS_GetUsedSkill(pUnit)
6fcc1a21: test ebx, ebx
6fcc1a23: je  0x6fcc1a7e                  ; skip when pUsedSkill == NULL
6fcc1a26: call 0x6fc2a79c                 ; SKILLS_GetFlags(pUsedSkill)
6fcc1a2b: test al, 1
6fcc1a2d: jne 0x6fcc1a7e                  ; skip when (dwFlags & 1) != 0
6fcc1a2f: mov edx, dword ptr [0x6fd18be0] ; gdwBitMasks (0x01)
6fcc1a35: mov cl, byte ptr [esi + 5]      ; pSkillsTxt[+0x05] bit 0 = InTown
6fcc1a38: test byte ptr [edx], cl
6fcc1a3a: jne 0x6fcc1a7e                  ; skip when InTown == 1
6fcc1a3c: push edi
6fcc1a3d: call 0x6fc2a478                 ; UNITS_GetRoom(pUnit)
6fcc1a42: test eax, eax
6fcc1a44: je  0x6fcc1a50                  ; pRoom == NULL aborts too
6fcc1a47: call 0x6fc2a808                 ; DUNGEON_CheckRoomIsTown(pRoom)
6fcc1a4c: test eax, eax
6fcc1a4e: je  0x6fcc1a7e
6fcc1a50: push 0 / push edi
6fcc1a53: call 0x6fc2a496                 ; SKILLS_SetUsedSkill(pUnit, NULL)
6fcc1a58: cmp dword ptr [edi], 0          ; UNIT_PLAYER only
6fcc1a5b: jne 0x6fcc1a72
6fcc1a5d: mov ecx, dword ptr [esp + 0x28] ; pGame
6fcc1a61: push 1 / push 0 / push 0 / push 5 / push 0
6fcc1a6b: mov edx, edi
6fcc1a6d: call 0x6fc98550                 ; PLAYER_StartModeAtCoords(pGame, pUnit, 0, PLRMODE_TNEUTRAL=5, 0, 0, 1)
6fcc1a75: xor eax, eax                    ; return 0
```

- Executes before mana/charges checks and before `wSrvMissile` spawning (`0x6FCC1C03`).
- `UNITS_GetRoom` is called strictly inside the non-`InTown` branch so immediate auras (`InTown == 1`) and `pUsedSkill == NULL` calls succeed even when `pRoom == NULL`.
- All 8 xrefs in `D2Game.dll`: `0x6FC6B7CB`, `0x6FCC1DB9`, `0x6FCC1F0A`, `0x6FCC2012`, `0x6FCC209B`, `0x6FCC3840`, `0x6FCCDBE4`, `0x6FD116B4`.

### 2. `SKILLS_ExecuteSkillStart` (`D2Game:0x6FCBFD00`)

- Returns `0` early without clearing `pUsedSkill` if `pGame == NULL`, `pUnit == NULL`, or `UNITS_GetRoom(pUnit) == NULL` (`0x6FCBFD0D..0x6FCBFD25`).
- At `0x6FCBFD6E..0x6FCBFDB9`, when `(pSkillsTxt[+0x05] & 1) == 0` and `(pRoom == NULL || DUNGEON_CheckRoomIsTown(pRoom) != 0)`, calls `SKILLS_SetUsedSkill(pUnit, NULL)` (`0x6FCBFD92`, no `dwUnitType` or `dwFlags & 1` guard), then if `dwUnitType == 0` calls `PLAYER_StartModeAtCoords(pGame, pUnit, 0, 5, 0, 0, 1)` (`0x6FCBFDAD`), and returns `0`.

### 3. `SKILLS_StartUsedSkill` (`D2Game:0x6FCC0830`)

- At `0x6FCC0925..0x6FCC0963`, checks `(pSkillsTxt[+0x05] & 1) == 0` and `DUNGEON_CheckRoomIsTown(UNITS_GetRoom(pUnit)) != 0` (`D2Common.#10057`, `0x6FD8C390`, handles `pRoom == NULL` internally), calls `SKILLS_SetUsedSkill(pUnit, NULL)` (`0x6FCC0944`), calls `PLAYER_StartModeAtCoords(pGame, pUnit, 0, 5, 0, 0, 1)` for `UNIT_PLAYER`, and returns `0`.

### 4. `SKILLS_DoUsedSkillAction` (`D2Game:0x6FCC2060..0x6FCC20B0`)

- Reads `pSkill = SKILLS_GetUsedSkill(pUnit)` (asserts if `pUnit == NULL`), returns if `NULL`.
- Calls `SKILLS_ExecuteSkillDoFunc(pUnit, pGame, nSkillId, nSkillLevel, 1, 0, 0)` (`0x6FCC209B`).
- Unconditionally calls `SKILLS_SetSkillDelayTimer(nSkillId, pGame, pUnit, nSkillLevel, 0)` (`0x6FCC20A8` -> `0x6FCBF3B0`), even when `0x6FCC19A0` returns `0`.
- All 5 xrefs in `D2Game.dll`: `0x6FC95D20`, `0x6FC95D40` (modes `4/5/7/8/9`), `0x6FC96F81`, `0x6FC96FBE` (mode `14`), `0x6FC991EC` (player cast/sequence).

### 5. `PETS_WarpPetUnitToRoomAndCoord` (`D2Game:0x6FCB71F0`) & `MONSTER_ScheduleInitialAiEvent` (`D2Game:0x6FCCF920`)

- `0x6FCB71F0..0x6FCB72B7` warps `pPath` via `D2Common.#10533`, calls `UNITS_SetPathRoomRefreshFlag(pPet, 1)` and `SUNIT_UpdateUnitPositionAndRoom` if the room changed, updates `nAct`/`pAct`, sets `dwFlags2 |= 0x10000`, refreshes via `D2Common.#10158`, invokes `0x6FCCF920`, and restores `PATH_SetCollisionMask(pPath, 0x100)` when alive. It does **not** check `DUNGEON_CheckRoomIsTown`, does **not** alter `dwAnimMode`, does **not** clear `pUsedSkill`, and does **not** remove `EVENT_MODE_STEP` (type `0`).
- `0x6FCCF920..0x6FCCFA10` frees only `EVENT_AI` (type `2`, `0x6FCCF936`), returns immediately on `dwAnimMode == 0` (`DEATH`) or `12` (`DEAD`) (`0x6FCCF990..0x6FCCF997`), and schedules a new `EVENT_AI` at `dwGameFrame + 2` only for `dwAnimMode == 1` (`0x6FCCF94C`) or `baseId in {110, 118, 136, 247}`.
- Mode 14 table entry `0x6FD1A498[14]`: `pfnStart = 0x6FC954E0`, `pfnStep = 0x6FC96F20`, `pfnEnd = 0x6FC96BF0`, `scheduleEvents = 1`. Continuous-mode table `0x6FD1BC50[14] = [1, 0, 0]`; inline-AI-on-end table `0x6FD2F14C[14] = 0`.
- `MONSTER_StepSkillCastAnim` (`0x6FC96F20`) calls `MONSTER_EndToAiOrNeutral` (`0x6FC96BF0`, clearing `pUsedSkill` at `0x6FC96EAC` and switching to `mode=1`) once `UNITS_HasAnimFinished != 0`, triggers `0x6FCC2060` on action frames (`bActionFlag == 4`, or `bActionFlag in {1, 2}` when `bAllowFrameTrigger != 0` and `(dwFlags & 0x40) == 0`), and calls `UNITS_AdvanceAnimFrame`.

### 6. `NET_SendMonsterSkillCastPacket4COr4D` (`D2Game:0x6FD134C0..0x6FD13594` through `S2C 0x4D` return; `S2C 0x4C` continues at `0x6FD13597+`)

- Starts with `pSkill = SKILLS_GetUsedSkill(pMonster)` (`0x6FD134CA`) and returns immediately when `NULL` (no `S2C 0x4C` or `0x4D`).
- Otherwise emits `S2C 0x4C` if `pTargetUnit`'s room contains `pClient`, or 17-byte `S2C 0x4D` using `PATH_GetFirstPointX/Y`.
- When a player takes a Town Portal on the tick before a Jab action frame, `C2S 0x13` warps the player and merc to town, partition-1 `EVENT_MODE_STEP` runs `0x6FC96F20 -> 0x6FCC2060 -> 0x6FCC19A0` and clears `pUsedSkill = NULL`, and end-of-frame `0x6FC6B3C0 -> 0x6FD13A40 -> 0x6FD135C0 -> 0x6FD134C0` emits no `S2C 0x4D`. On non-action arrival frames, `pUsedSkill` is still non-null so `S2C 0x4D` is legitimately emitted.

### 7. `D2Common.#10819` `dwSeqSpeed` Preservation When `pUsedSkill == NULL`

- `UNITS_SetUnitAnimMode` (`D2Common:#10819`, `0x6FD83110`) calls `UNITS_IsAttackAnimMode` (`D2Common:0x6FD80BD0`) at `0x6FD833E8` (sole xref).
- For `mode=14`, both monster mode-switch tables (`0x6FDDC788[14]` for `classId < 0x19a` and `0x6FDDC8C8[14]` for `classId >= 0x19a`) contain `(1, 0, 1, 0, 0)` (`+0x08 == 1`, `+0x0C == 0`), so `0x6FD80BD0` calls `SKILLS_GetUsedSkill` (`D2Common:0x6FD803A0`, `#10511`) at `0x6FD80C46`.
- After an in-town action frame clears `pUsedSkill = NULL`, `0x6FD80BD0` returns `0` (`0x6FD80C4F`), and `0x6FD833EF` (`je 0x6FD83568`) skips writing `dwSeqSpeed` (`pUnit + 0x3C`, `0x6FD83544`) and `wFrameRate` (`pUnit + 0x4C`, `0x6FD83547`). If a speed-modifying state (e.g., `STATE_HOLYWINDCOLD = 44`) expires during the remainder of `mode=14`, `dwSeqSpeed` stays unchanged instead of being recalculated (explaining both `#2224` `seed=10101` `F4010` `mode=14` vs `mode=1` finish-frame drift and `#2229` `seed=13579` `F4106` vs `F4109`).

## MPQ / `.txt` / `.bin` Data (`samples/d2/`)

- `Skills.txt` row `10` (`Jab`): `srvstfunc=5`, `srvdofunc=7`, `srvmissile=''`, `anim=SQ`, `seqnum=1`, `InTown=''` (`+0x05` bit `0` is `0`), `UseAttackRate=1`.
- `Skills.txt` `InTown=1` with non-empty `srvmissile`: `0` skills.
- `Skills.txt` non-`InTown` with `aura`/`periodic`: `7` skills (`57` Thunder Storm, `127..129` Masteries, `296..298` Spirit Auras); falling through to `0x6FCC2060` ensures `0x6FCBF3B0` still runs.
- `MonSeq.bin` `MonSeq[31]` (`seq_act2guardjab`, referenced by `MonStats[338]` `sk0=10, sk0mode=14, sk0seq=31`): `14` rows (`0..13`), `ev=1` at index `5` (`mode=4, frame=11`) and index `9` (`mode=4, frame=11`); all other rows `ev=0`.
- `Hireling.txt` (`Version=100`): Desert Mercenary (`act2hire`, `classId=338`) is the only hireling with `Mode=14` (`Jab`, Hell level `22 = 0x16`). Rogue Scout (`Mode=4`), Eastern Sorceror (`Mode=7`), and Barbarian (`Mode=5`) also dispatch through `0x6FCC2060` via `0x6FC95CE0`.
- `MonStats.txt` / `MonStats2.txt`: `245` total monsters with `seq_`/`SQ` `Sk*mode`, including pet/merc classes `338` (`act2hire`), `417` (`shadowwarrior`), `418` (`shadowmaster`), `428` (`druidbear`), and `198` revivable monsters.
- `PetType.bin` (`20` rows, stride `0xE0`, flags at `+0x04`): `warp=1` (`0x01`) on rows `1..7` and `9..16`; `range=1` (`0x02`) on rows `17..19`; row `8` (decoy) `0x38` (unsummoned on warp); row `0` is `0x0`.

## Class-of-Bug Sweep

All 7 xrefs to `SKILLS_SetUsedSkill` (`0x6FC2A496`) in `D2Game:0x6FCB7000..0x6FCC3000` (`0x6FCB750A`, `0x6FCB7898`, `0x6FCB96DB`, `0x6FCBFD92`, `0x6FCC0944`, `0x6FCC1A53`, `0x6FCC2E35`), all 6 xrefs to `PETS_WarpOrUnsummonPlayerPets` (`0x6FCB7340`), and all 20 xrefs to `SUNIT_WarpUnitToCoords` (`0x6FD019C0`) were audited:

- `SKILLS_ExecuteSkillStart113c` (`src/server/game/a1c-post150-f786-f1040-113c.ts`, `0x6FCBFD00`): fixed to clear `pUsedSkill` and reset `UNIT_PLAYER` to `PLRMODE_TNEUTRAL (5)` on town abort.
- `SKILLS_ExecuteSkillDoFunc113c` (`src/server/game/a1c-post150-f786-f1040-113c.ts`, `0x6FCC19A0`): fixed to clear `pUsedSkill` and reset `UNIT_PLAYER` to `PLRMODE_TNEUTRAL (5)` on town or `NULL`-room abort (leaving `UNIT_MONSTER` mode intact).
- `SKILLS_StartUsedSkill113c` (`src/server/game/a1c-post150-f786-f1040-113c.ts`, `0x6FCC0830`): already matched `0x6FCC0925..0x6FCC0963`.
- `safeGetSkillsTxtPtr113c` (`src/server/game/a1c-post150-f786-f1040-113c.ts`): guarded against falling through to `pFallbackSkill->pSkillsTxt` once `sgptDataTables` (`0x6FD1829C` -> `pTables !== 0`) is loaded, matching `D2Game:0x6FCBFD37..0x6FCBFD57` and `0x6FCC19D1..0x6FCC19F9` so out-of-range `nSkillId` (`>= sgpt->nSkillsTxtRecordCount`, `357`) returns `0` immediately without calling `SKILLS_SetUsedSkill` or `PLAYER_StartModeAtCoords`.
- `SKILLS_DoUsedSkillActionK3_113c` (`src/server/game/k3-p52-sorc-handlers-113c.ts`): fixed premature `pRoom === 0` / town `return 0` so inline `wSrvMissile` spawning (and `dwFlags |= 0x40`) is skipped on `isTownBlocked` or `pGame === 0`, while delegating to `SKILLS_DoUsedSkillAction113c` (`0x6FCC2060`) for cleanup and `0x6FCBF3B0`.
- `stepTargetedMissileKeyframeK3_113c` (`src/server/game/replay-kernel-113c.ts`): fixed matching premature `pRoom === 0` / town `return 0` (plus `pg === 0` guard) to skip `dwFlags |= 0x40` and projectile pre-spawn, delegate to `SKILLS_DoUsedSkillAction113c`, and return `0`.
- `NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c` (`src/server/game/k2-w5b10-113c.ts`), `PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c` (`k2-w4b5-113c.ts`), and `UNITS_SetUnitAnimMode113c` / `UNITS_IsAttackAnimMode113c` (`src/server/common/unit.ts`): already matched 1.13c.
- **Deferred follow-up (`PLAYER_StartModeDispatch113c`, `dllAbi = true`)**: `src/server/game/k2-real-s2c-combat-113c.ts:5375-5392` (`@va D2Game:0x6FC99170`) performs a premature inline town-abort (clearing `pUsedSkill` and switching `UNIT_PLAYER` to town-neutral before calling `0x6FCC2060`), bypassing `0x6FCC2060`, `0x6FCC19A0`, `0x6FCBF3B0` (`SKILLS_SetSkillDelayTimer113c`), and `0x6FC98550` (`PLAYER_StartModeAtCoords`). Its sole runtime `dllAbi = true` caller (`src/server/game/replay-kernel-113c.ts:4842`, gated at line `4839`) requires `mode === 18 && (seqFlags & 1) !== 0`, so the `(flags & 1) === 0` inline abort branch is unreachable at runtime (exercised directly by `tests/oracle/k6-p14/k6-p14-d2game-vectors.test.ts:79`); deferred to a separate follow-up.

## Live 1.13c Oracle Probe Summary (Issue #2224)

Replaying `seed=10101` (`L41` Rocky Waste -> `L40` Lut Gholein TP) through `F1235` and clicking TP across every frame of a 14-frame Act 2 merc `Jab` (`F1309` start -> `F1314` thrust #1 -> `F1318` thrust #2 -> `F1322` end):

- **Non-action arrival frames** (`F1310..F1313`, `F1315..F1317`, `F1319..F1321`): real 1.13c `D2Game.dll` keeps `mode=14` until `F1322` and emits `S2C 0x4D` (`4d011d0000000a00000016e4136f130000`), then emits `S2C 0x6D` (`mode=1`) on `F1322`.
- **Action-frame arrivals** (`cf1313` -> `F1314`, `cf1317` -> `F1318`): real 1.13c keeps `mode=14` and emits **no** `S2C 0x4D` because `pUsedSkill` is cleared at `0x6FCC1A53`; pre-fix kernel emitted an extra stale `S2C 0x4D`.
- **Round-trip back to `L41` after `F1314` abort** (`ret4` -> `F1315`, `ret5` -> `F1316`, `ret7` -> `F1318`): pre-fix kernel emitted an extra stale `S2C 0x4C` and executed a ghost thrust #2 (diverging `t1` `seedLo` on `unitId=29` at `F1318`).
- **Animation-end arrival** (`cf1321` -> `F1322`): transitions to `mode=1` with `S2C 0x6D`.
