# `D2Game.dll` v1.13c — Combat Target Validation & `MonSpcWalk` Retargeting (`0x6FCBCFE0`)

Binary-authoritative reference for the monster AI target-validation pipeline in Diablo II: Lord of Destruction v1.13c (`D2Game.dll`, image base `0x6FC20000`; `D2Common.dll`), covering `0x6FCBD3B0 -> 0x6FCBD160 -> 0x6FCBCFE0 -> 0x6FCD1520 / 0x6FCD0A20`, `D2Common.#10589`, `Levels.bin +0x2F` (`MonSpcWalk`), and the `bInMeleeRange` non-recomputation invariant (Issue `#2221`).

---

## 1. AI Pipeline & Disassembly (`D2Game.dll` / `D2Common.dll`)

### 1.1 `D2Game:0x6FCBD3B0..0x6FCBD4F3` (`AI_RunMonsterAI`)

Allocates a single 36-byte (`0x24`) `D2AiParamStrc` on the stack, zero-fills it, and initializes:

- `+0x00`: `pAiGeneral`
- `+0x1C`: `pMonStatsTxt` (`[[0x6FD1829C]]->+0xA78 + classId * 0x1A8`, where `0x6FD1829C` is the IAT slot holding `&sgptDataTables`)
- `+0x20`: `pMonStats2Txt` (`[[0x6FD1829C]]->+0xA90 + wMonStatsEx * 0x134`)

Executes three stages in order against that **same** `D2AiParamStrc`, aborting the tick early if any returns non-zero:

1. `0x6FCBD486`: `call 0x6FCBCD90` (`AI_HandleStunDoorOrLeaderFollow` — `0x6FCBCCF0` door-open and `0x6FCBCB30` leader-follow; never writes to `pAiParam`).
2. `0x6FCBD494`: `call 0x6FCBD160` (`AI_DispatchTargetByAiFlag`).
3. `0x6FCBD4A2`: `call 0x6FCBCFE0` (`AI_AcquireOrValidateCombatTarget`).

At `0x6FCBD4AB..0x6FCBD4E9`, validates `[pAiParam.pAiControl + 0x04]` (`pfnThink`) and invokes `pfnThink(pGame, pUnit, &aiParam)` directly with the mutated stack struct.

### 1.2 `D2Game:0x6FCBD160..0x6FCBD209` (`AI_DispatchTargetByAiFlag`)

Calls `0x6FCBD0F0` (`AI_LookupDispatchTableRow`) to read `aiMode` from either:

- Special AI table `0x6FD2E668` (`18` rows), or
- Standard `MonAI` table `0x6FD2E788 + wAi * 16` (`148` rows, `wAi = sx16(pMonStatsTxt + 0x1E)`).

For `aiMode == 1` (`0x6FCBD18A..0x6FCBD1A9`), calls `0x6FD13220` (`AI_GeneralFindTargetOrThrottle`), writes:

- `[esi + 0x08] = pTarget`
- `[esi + 0x14] = nDist` (from `0x6FCD1C90` / `0x6FCD08F0`, unadjusted octile distance)
- `[esi + 0x18] = bInMeleeRange`

and returns `pTarget == 0 ? 1 : 0`.

### 1.3 `D2Game:0x6FCBCFE0..0x6FCBD0E2` (`AI_AcquireOrValidateCombatTarget`)

1. `0x6FCBCFEC..0x6FCBCFF3`: If `[edi + 0x08]` (`pTarget`) is `NULL`, return `0`.
2. `0x6FCBCFF8`: `call 0x6FCBCA60` (one-time approach taunt sound; reads `[edi]`, `[edi + 0x08]`, `[edi + 0x14]`; sets `pAiControl->wFlags |= 0x10` only when returning `1`; never writes `edi`). If `!= 0`, return `1`.
3. `0x6FCBD003`: `call 0x6FCBCDE0` (boss teleport escape; never writes `edi`). If `!= 0`, return `1`.
4. `0x6FCBD02B`: `call 0x6FC215D0(classId, 1)` — tests `D2MonStatsTxt + 0x0C` bit `1` (`isMelee`, verified at `D2Common:0x6FDAAF91..0x6FDAAFA3`). If `0`, return `0`.
5. `0x6FCBD045`: `call 0x6FC21560(classId, 2)` — tests `D2MonStats2Txt` mode bit `2` (`WL`). If `0`, return `0`.
6. `0x6FCBD05B..0x6FCBD070`: Calls `D2Common.#10331` (`0x6FD7FE10`, `UNITS_GetRoom`), `D2Common.#10826` (`0x6FD8C000`, `DUNGEON_GetLevelIdFromRoom`), `D2Common.#10014` (`0x6FDBCCC0`, `DATATBLS_GetLevelsTxtRecord`), and loads `movzx eax, byte ptr [eax + 0x2F]` (`D2LevelsTxt.nMonSpcWalk`, verified at `D2Common:0x6FDBE54B..0x6FDBE564` `"MonSpcWalk"` at offset `0x2F`).
7. `0x6FCBD074..0x6FCBD07B`: If `nMonSpcWalk <= 0` or `u32([edi + 0x14]) <= u32(nMonSpcWalk)` (unsigned `jbe`), return `0`.
8. `0x6FCBD084`: `call 0x6FCD0E90(pUnit, pCurTarget)` (3-point perpendicular free-coord probe with collision mask `0x805` via `UNITS_FindFreeCoords`). If `!= 0`, return `0`.
9. `0x6FCBD08D..0x6FCBD0AA`: Initializes `ctx = { pBest: 0, bestDist: 0x7FFFFFFF, pExclude: pCurTarget }` and calls `0x6FCD17B0` (`AITARGET_ScanUnitsByModeTable`) with scan index `0x0B` (`0x6FD1B588 + 0x0B * 8`: `{ mode: 2, fn: 0x6FCD1520 }`).
10. `0x6FCBD0AF..0x6FCBD0CC`: If `ctx.pBest == 0`, calls `0x6FD11B10` (`AI_IdleWander(pGame, pUnit, 4)`) and returns `1`.
11. `0x6FCBD0CF..0x6FCBD0E2`:
    ```asm
    6fcbd0cf: mov dword ptr [edi + 8], eax      ; pAiParam->pTarget = ctx.pBest
    6fcbd0d2: mov eax, dword ptr [esp + 0x14]   ; ctx.bestDist
    6fcbd0d6: mov dword ptr [edi + 0x14], eax   ; pAiParam->nDistanceToTarget = ctx.bestDist
    6fcbd0dc: xor eax, eax                      ; return 0
    ```

#### Critical `bInMeleeRange` Invariant

`0x6FCBCFE0` writes **only** `+0x08` (`pTarget`) and `+0x14` (`nDistanceToTarget`). It does **not** recompute or write `+0x18` (`bInMeleeRange`), `+0x00` (`pAiControl`), or `pAiControl->pfnThink`. Callers that execute `0x6FCBCFE0` on a scratch copy of `D2AiParamStrc` must copy back `+0x08` and `+0x14` when `0x6FCBCFE0` returns `0` and leave `bInMeleeRange` untouched from `0x6FCD1C90`.

*(Implementation note: `AI_AcquireOrValidateCombatTarget113c` in `src/server/game/town-runtime-gap-113c.ts:641-698` matches `0x6FCBCFE0..0x6FCBD0E2`; its local variable for `pLevelsTxt + 0x2F` is named `losDraw`, though the actual `D2LevelsTxt` field at `+0x2F` is `MonSpcWalk`.)*

### 1.4 `D2Game:0x6FCD1520..0x6FCD1577` (`scan[0x0B]` Callback), `0x6FCD0A20`, and `D2Common.#10589`

`0x6FCD1520` rejects or accepts each scanned candidate `pCandidate`:

- Skips `pCandidate == pExclude` (`[ebp + 0x08]`).
- Requires `0x6FCD13B0` (valid hostile combat target).
- Computes `nDist = 0x6FCD0A20(pCandidate, pOrigin)`.
- Requires `nDist <= 0x30` (`48`).
- Requires `0x6FCD08A0(pCandidate) > 1` (`0x0E` for `UNIT_PLAYER`, `MonStatsTxt + 0x4E` `threat` for `UNIT_MONSTER`, `0` otherwise).
- Requires `nDist < ctx.bestDist` (strict signed `<`; ties retain the first scanned candidate).
- Requires `0x6FCD0E90(pOrigin, pCandidate) != 0`.

Unlike `0x6FCD08F0` (used by `0x6FCD1C90`, unadjusted octile distance), `0x6FCD0A20` subtracts `D2Common.#10589` (`0x6FD80F80`, `UNITS_GetSize(pCandidate)`) from both `|dx|` and `|dy|` (clamped `>= 0`) before returning `((2 * max + min) >> 1)` (`0x6FCD0AE7..0x6FCD0B0C`, `sar eax, 1` at `0x6FCD0B0C`).

`D2Common.#10589` (`0x6FD80F80`, jump table `0x6FD80FE4`; `src/server/common/unit.ts:1874-1898`) returns:

- `UNIT_PLAYER (0)`: `2` (`0x6FD80F96: mov eax, 2`)
- `UNIT_MONSTER (1)`: `sx8(pMonStats2Txt + 0x08)` (`SizeX`, `0` if null; `0x6FD80F9E` / `0x6FD80FAA`)
- `UNIT_OBJECT (2)`: `u32(pObjectTxt + 0xD0)` (`0x6FD80FB1`, where `pObjectTxt = u32(u32(pUnit + 0x14))`)
- `UNIT_MISSILE (3)`: `u8(pMissilesTxt + 0x18A)` (`MissilesTxt.nSize`, `0` if null; `0x6FD80FC7..0x6FD80FD3` via `0x6FD51150`)
- `UNIT_ITEM (4)`: `1` (`0x6FD80FBF`)
- `UNIT_TILE (5)` (and `pUnit == NULL` / default): `0` (`0x6FD80FDD`)

### 1.5 `D2Game:0x6FCA7BB0..0x6FCA7E55` (`AITHINK_FetishShaman`)

- `MonAI` row `65` (`0x41`, at `0x6FD2EB98`): `[0x1 (aiMode), 0x0, 0x6FCA7BB0 (think), 0x6FC9C8C0 (idle/end)]`.
- Reads `pTarget = [pAiParam + 0x08]` (`ebp`), `nDist = [pAiParam + 0x14]`, and `pMonStatsTxt = [pAiParam + 0x1C]`.
- Evaluates `Skill1` (`+0x170`, `178` `FetishInferno`) level via `D2Common.#10708` (`0x6FD9F080`) + `D2Common.#10306` (`0x6FDA05C0`), defaulting to `1` if `<= 0`.
- When `skill0 >= 0 && nDist < slvl && D2Common.#10494(pUnit, 0x0C) == 0` (`STATE_INFERNO = 12`), broadcasts minion command `1` (`0x6FC412F0`) carrying `pTarget`'s UID and unit type, calls `0x6FD12380` (`AI_CastSkillWithMode`) targeting `pTarget`, and returns without drawing RNG.
- Matches `AI_ThinkFetishShaman_6FCA7BB0_113c` (`src/server/game/k2-w6b3-113c.ts:4602-4715`).

*(Cross-doc note: [`d2game-resurrector-ai-113c.md`](./d2game-resurrector-ai-113c.md) lists `FetishShaman` as row `53` and `FetishInferno` as `#188` (`PrimeFirewall`) with a `<= 5` range. The actual 1.13c values are `MonAI` row `65` — matching [`d2game-monai-dispatch-table-113c.md`](./d2game-monai-dispatch-table-113c.md) — skill `#178` `FetishInferno`, and gate `nDist < slvl`.)*

---

## 2. Compiled `.bin` / `.txt` Data & `MonSpcWalk` Table

### 2.1 `D2Common` Field Offsets

- `D2LevelsTxt + 0x2F`: `uint8_t nMonSpcWalk` (`Levels.txt` column `MonSpcWalk`, `D2Common:0x6FDBE54B..0x6FDBE564`).
- `D2MonStatsTxt + 0x0C` bit `1`: `isMelee` (`D2Common:0x6FDAAF91..0x6FDAAFA3`).
- `D2MonStatsTxt + 0x4E`: `uint8_t nThreat` (`threat`).
- `D2MonStats2Txt` mode bit `2`: `WL` (walk mode bit).

### 2.2 Selected `MonStats.txt` / `MonStats.bin` & `Skills.txt` Rows (`nMon = 734`, `hcIdx 0..733`)

- `fetishshaman1..5` (`278..282`): `AI=FetishShaman` (`wAi=65`, `aiMode=1`), `threat=12`, `isMelee=1`, `WL=1`, `Skill1=FetishInferno` (`Sk1mode=A1`, `Sk1lvl=7..11`), `Skill2=FetishAura`, `Skill3=Resurrect2`. For `fetishshaman3` (`280`): `Sk1lvl=9` (`9 + 7 = 16` in Hell), `aidel(H)=13`, `aip1..5(H) = 45, 2, 20, 66, 50`.
- `fetishshaman6..8` (`662..664`): `AI=FetishShaman` (`wAi=65`, `aiMode=1`), `threat=10`, `isMelee=1`, `WL=1`, `Sk1lvl=11`.
- `act2hire` (`338`): `AI=Hireable` (`wAi=61`, `aiMode=0`), `threat=11`, `isMelee=1`, `WL=1`.
- `fetish3` (`143`) / `fetish4` (`144`): `AI=Fetish` (`wAi=30`, `aiMode=1`), `isMelee=1`, `WL=1`.
- `fetishblow3` (`398`): `AI=FetishBlowgun` (`wAi=96`, `aiMode=1`), `isMelee=0`, `WL=1`.
- `Skills.txt`: `Id=178` `FetishInferno` (`srvstfunc=53`, `srvdofunc=95`, `monanim=A1`, `Param1=15`); `Id=327` `Resurrect2` (`srvdofunc=97`).

### 2.3 All 136 Levels (`L1..L136`) — Non-Zero `Levels.bin +0x2F` (`MonSpcWalk`)

Exactly **10 / 136** levels have `MonSpcWalk > 0`; all remaining 126 levels are `0`:

| Level ID | Name | `MonSpcWalk` (`+0x2F`) | Act / Notes |
|---|---|---:|---|
| `L29` | Jail Level 1 | `1` | Act 1 Jail |
| `L30` | Jail Level 2 | `1` | Act 1 Jail |
| `L31` | Jail Level 3 | `1` | Act 1 Jail |
| `L52` | Palace Cellar Level 1 | `1` | Act 2 Palace Cellar |
| `L53` | Palace Cellar Level 2 | `1` | Act 2 Palace Cellar |
| `L54` | Palace Cellar Level 3 | `1` | Act 2 Palace Cellar |
| `L76` | Spider Forest | `5` | Act 3 Jungle |
| `L77` | Great Marsh | `5` | Act 3 Jungle |
| `L78` | Flayer Jungle | `5` | Act 3 Jungle (`#2221` repro at `F2538`) |
| `L107` | River of Flame | `5` | Act 4 River of Flame |

---

## 3. Boundary Behavior & Root Cause (`#2221`)

- `bestTarget == 0`: handled before `0x6FCBCFE0` (always-chase / overhang wander or `AI_Stall`).
- `isMelee == 0`, `WL == 0`, `pRoom == 0`, `MonSpcWalk == 0`, or `(nDist >>> 0) <= (MonSpcWalk >>> 0)`: `0x6FCBCFE0` returns `0` without mutating `pAiParam`.
- `0x6FCD0E90(pUnit, pCurTarget) != 0`: returns `0` without mutating `pAiParam`.
- `0x6FCD0E90 == 0` with no valid alternate target (none, `threat <= 1`, `nDist > 48`, or all blocked): calls `AI_IdleWander(pGame, pUnit, 4)` and returns `1`, aborting `pfnThink`. `0x6FCBCFE0` never returns `0` with `pAiParam + 0x08 == 0`.
- `bInMeleeRange` (`+0x18`): remains whatever `0x6FCD1C90` computed for the original target even when retargeted.

### Defect & Verified Trace (`F2538`)

In `AI_GeneralFindTargetOrThrottle113c` (`src/server/game/k2-real-s2c-combat-113c.ts`, `isMonsterSliceWorldK2` branch for `aiMode === 1`), `AI_AcquireOrValidateCombatTarget113c` ran against a temporary scratch `D2AiParamStrc` (`pAiParamVal`), checked only `!== 0`, and discarded the rewritten `pTarget` (`+0x08`) and `nDistanceToTarget` (`+0x14`).

In Hell `L78` Flayer Jungle (`MonSpcWalk = 5`, `seed=77777`, `difficulty=2`, `charClass=4`, `hireAct2Merc=true`) at `F2538`, Flayer Shaman `uid=73` (`classId=280`, `(5283, 3626)`) saw `1:28` (`(5271, 3633)`, `d_08f0 = 15`) closer than Player `0:1` (`(5276, 3639)`, `d_08f0 = 16`). With `1:28` surrounded by Flayers (`0x6FCD0E90 == 0`), `0x6FCBCFE0` retargeted to `0:1` with size-adjusted distance `dx = |5283 - 5276| - 2 = 5`, `dy = |3626 - 3639| - 2 = 11`, `(2 * 11 + 5) >> 1 = 13` (`<= 48`, `threat = 14 > 1`). Because `13 < 16` (`slvl`), `0x6FCA7BB0` cast `FetishInferno (178)` at `0:1` (whereas unadjusted `16 < 16` would have been false, and discarding the write-back cast at stale `1:28`).

---

## 4. Full Class-of-Bug Sweep (`734` Monsters / `136` Levels / Callsites)

- Standard `MonAI` (`0x6FD2E788`, `148` rows) `aiMode` distribution: `{ 0: 26, 1: 104, 2: 16, 4: 1, 5: 1 }`.
- Special AI (`0x6FD2E668`, `18` rows): `10` rows use `aiMode === 1` (`spec[2, 3, 8, 9, 10, 11, 13, 14, 15, 16]`).
- Across all `734` `MonStats` rows: `430` have `isMelee = 1`, `599` have `WL = 1`, and `375` have both (`aiMode=0: 69`, `aiMode=1: 294`, `aiMode=2: 12`).
- All **294** eligible `aiMode = 1` monster classes (spanning `48` distinct `MonAI` entries, including all 8 `FetishShaman` classes `278..282, 662..664`) dispatch through `AI_GeneralFindTargetOrThrottle113c` (`AiFallen113c`, `AiZombie113c`, and `runSliceWorldAiThinkWithStackK2`), so reading back `+0x08` and `+0x14` before those three sub-branches resolves the entire class on all 10 `MonSpcWalk > 0` levels (out of 136).

### Callsite Audit (`0x6FCBCFE0` & `0x6FCBCD90`)

| File & Line | Function / Path | Status |
|---|---|---|
| `src/server/game/k2-real-s2c-combat-113c.ts:6238` | `AI_GeneralFindTargetOrThrottle113c` (`aiMode === 1` slice-world) | Fixed — reads back `+0x08` and `+0x14` when `0x6FCBCFE0` returns `0`; preserves `inMelee` (`targetInfo.inMeleeRange !== 0`). |
| `src/server/game/k2-real-s2c-combat-113c.ts:6119` | `runSliceWorldAiThinkWithStackK2` (`aiMode 0/2/4/5` slice-world) | Safe — mutates shared `savedSp` passed directly to `pfnThink`. |
| `src/server/game/k2-real-s2c-combat-113c.ts:6771` | `validateNoTarget` (town NPC / hireable) | Safe — `pTarget === 0` no-op. |
| `src/server/game/monster-events.ts:1011` | `AI_RunMonsterAI113c` (`acquireOrValidateCombatTarget`, `0x6FCBCFE0`) | Partial / legacy deferred — mutates `sp` in place, forwarded only to prime-evil (`0x6fcd6c80`, `0x6fc9b4e0`, `0x6fcc39d0`) and rogue-town (`0x6fcbcb00`) hooks; all other `pfnThink` values (after the `0x6fcbc990` no-op return) fall through to `defaultMonsterAiThinkCallback113c` at lines `1046-1047` without `sp` (see Out-of-Scope Legacy Observations). |
| `src/server/game/town-runtime-gap-113c.ts:171` | Pipeline hook shim (`0x6FCBCFE0`) | Safe — forwards `pAiTickArgs` directly. |
| `src/server/game/monster-events.ts:1009` | `AI_RunMonsterAI113c` (`handleStunDoorOrLeaderFollow`, `0x6FCBCD90`) | Safe — shared `sp`; `0x6FCBCD90` never writes `pAiParam`. |
| `src/server/game/town-runtime-gap-113c.ts:167` | Pipeline hook shim (`0x6FCBCD90`) | Safe — forwards `pAiTickArgs` directly; never writes `pAiParam`. |
| `src/server/game/k2-real-s2c-combat-113c.ts:6755, 6933` | `AI_HandleStunDoorOrLeaderFollow113c` (`0x6FCBCD90`) | Safe — `0x6FCBCD90` / `0x6FCBCCF0` / `0x6FCBCB30` never write `pAiParam`. |

### Out-of-Scope Legacy Observations

- `src/server/game/monster-events.ts:1011, 1046-1047` (legacy non-slice-world `AI_RunMonsterAI113c` fallback): after `acquireOrValidateCombatTarget` mutates `sp` in place at line `1011`, `sp` is forwarded only to prime-evil (`0x6fcd6c80`, `0x6fc9b4e0`, `0x6fcc39d0`) and rogue-town (`0x6fcbcb00`) hooks (and `0x6fcbc990` returns early). All other `pfnThink` values invoke `defaultMonsterAiThinkCallback113c` (`src/server/game/k2-real-s2c-combat-113c.ts:6949-6951`) without `sp`, re-entering the legacy 3-arg `AI_DispatchTargetByAiFlag113c` -> 4-arg `AI_GeneralFindTargetOrThrottle113c`, which allocates a fresh stack frame via `k2RealStackPtr` (base `0x7fd80000`, line `892`), discards the retargeted `sp`, and skips `0x6FCBCFE0`. Live `D2gsKernelBridge113c` / `src/server/game/replay-kernel-113c.ts` never reaches line `1046` (it supplies `callbacks.onAiThink` / slice `world` / `onAnimFinished` / `onPostModeCallback`), while direct non-world callers (`AI_RunMonsterAIA1c113c` at `src/server/index.ts:70`, `src/server/game/k2-real-s2c-combat-113c.ts:13104, 14778`, and `src/server/game/k2-w3b7-113c.ts:3637` when `onPostModeCallback` is omitted) do; deferred alongside the legacy 4-arg path below.
- `src/server/game/k2-real-s2c-combat-113c.ts:6324-6326` (legacy non-slice-world, non-`dllAbi` 4-arg overload): calls `AI_CheckApproachTauntSound113c` with swapped `(pGame, pUnit, pAiParam)` argument order, ignores its return value, and does not invoke `AI_AcquireOrValidateCombatTarget113c`.
- `src/server/game/k2-w4b7-113c.ts:734` (`0x6FCC7F60`, `spec[12]`): calls the legacy 4-arg overload of `AI_GeneralFindTargetOrThrottle113c` instead of `dllAbi = true` (`D2Game:0x6FCC8000` calls `0x6FD13220` directly).
