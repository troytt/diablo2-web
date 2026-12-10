# `D2Game.dll` v1.13c — Druid Summon AI Target Acquisition & Melee-Range Check (`0x6FCD1C90` / `0x6FCCAC30`)

## Ground Truth & Disassembly Evidence

### 1. `D2Game:0x6FCD1C90` (`AI_FindNearestPlayerOrAlly`)

At the tail of `D2Game:0x6FCD1C90` (`0x6FCD20C5..0x6FCD2110`), whenever a target `esi` is acquired:

```asm
6fcd20ee: push 0x0
6fcd20f0: push esi               ; pTarget
6fcd20f1: push edi               ; pUnit
6fcd20f2: call 0x6fc2a754        ; D2Common.#10345 UNITS_CanUnitMeleeAttackTarget(pUnit, pTarget, 0)
6fcd20f7: mov  ecx, [esp+0x70]   ; pbOutInMeleeRange (4th stack arg)
6fcd20fb: mov  edx, [esp+0x6c]   ; pnOutDist (3rd stack arg)
6fcd20ff: mov  [ecx], eax        ; *pbOutInMeleeRange = UNITS_CanUnitMeleeAttackTarget(...)
6fcd2101: mov  eax, [esp+0x14]   ; dist
6fcd2107: mov  [edx], eax        ; *pnOutDist = dist
```

For aligned units (`UNIT_GetAlignment(pUnit) != 0`, including both allied summons `alignment == 2` and `UNIT_PLAYER` owners), `0x6FCD1C90` scans hostile candidates via `AITARGET_ScanUnitsByModeTable(..., mode=5, ...)` (`0x6FCD17B0` + callback `0x6FCD1660`), resolves blocking obstacles via `0x6FCD1AB0`, and evaluates melee reach strictly through `D2Common.#10345` (`UNITS_CanUnitMeleeAttackTarget`, accounting for both units' `MonStats2.SizeX` footprints and attacker `MeleeRng`).

### 2. Druid Summon AIs (`0x6FCCA260`, `0x6FCCA710`, `0x6FCCAC30`)

`D2Game_6FCCA260` (Oak Sage `422`, Heart of Wolverine `423`, Spirit of Barbs `424`), `D2Game_6FCCA710` (Dire Wolf `421` / Grizzly `428`), and `D2Game_6FCCAC30` (Spirit Wolf `420`) all call `0x6FCD1C90` for both `pUnit` and `pOwner`. In `0x6FCCAC30` (`0x6FCCAF61..0x6FCCAFDE`):

- `*pbOutInMeleeRange !== 0` -> `AI_StartAttackMode(MONMODE_ATTACK1 = 4, pUnit, pGame, pTarget)` (`S2C 0x6C`).
- `*pbOutInMeleeRange === 0` -> `AI_ApproachTarget(..., MONMODE_RUN = 15, ...)` (`S2C 0x68`).

### Root Defect Swept

`aiFindTarget6FCD1C90` in `src/d2kern-113c/game/k2-w13b1-113c.ts` invoked the 3-argument non-DLL fallback of `AI_FindNearestPlayerOrAlly113c(m, pGame, pUnit)`, which skipped `aiFindNearestPlayerOrAllyDirect113c` (`0x6FCD1C90` full port) and approximated melee range as `state.bestDist <= Math.max(1, row.meleeRng + 1)`. For Spirit Wolf (`420`: `SizeX=2`, `MeleeRng=1`) vs Zombie (`5`: `SizeX=2`) at `dx=2, dy=4`, the approximation misclassified the wolf as in melee range (emitting `S2C 0x6C` ATTACK1) while `D2Common.#10345` returned `0` (emitting `S2C 0x68` RUN).

## Kernel Fixes Applied

- `src/d2kern-113c/game/k2-w13b1-113c.ts`: Delegate `aiFindTarget6FCD1C90` directly to `AI_FindNearestPlayerOrAlly113c(m, pGame, pUnit, pAiControl, pOutDistance, pOutInMeleeRange, true)` whenever `isSgptDataTablesLoaded113c(m)` is true.
- `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`: In the 3-argument `(m, pGame, pMonster)` overload of `AI_FindNearestPlayerOrAlly113c`, compute `inMeleeRange` via `UNITS_CanUnitMeleeAttackTarget113c(m, pMonster, state.pBestUnit, 0)` when `hasHydratedAnimDataTableK2(m)` is true.
