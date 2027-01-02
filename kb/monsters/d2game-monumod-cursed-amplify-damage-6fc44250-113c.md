# Diablo II v1.13c `D2Game.dll` `MonUMod #7` Cursed Amplify Damage (`0x6FC44250` -> `0x6FCC06F0` -> `0x6FC44030`)

## 1. Authoritative Binary Disassembly (`D2Game.dll` v1.13c, Image Base `0x6FC20000`)

When a monster carrying `MonUMod #7` (`cursed` / Cursed) lands a hit, `D2Game.dll` invokes `MONUMOD_OnHitApplyCursedAmplifyDamage` (`0x6FC44250`, `__fastcall (D2GameStrc* pGame, D2UnitStrc* pAttacker, D2UnitStrc* pDefender, BOOL bCanApply)`):

```asm
; D2Game.dll:0x6FC44250..0x6FC442FC
6fc44250: mov  eax, dword ptr [esp+0x8]    ; bCanApply
6fc44254: test eax, eax
6fc44256: push ebx
6fc44257: push esi
6fc44258: mov  esi, edx                    ; esi = pAttacker
6fc4425a: mov  ebx, ecx                    ; ebx = pGame
6fc4425c: je   0x6fc442fa
...                                        ; step pAttacker->tSeed (+0x20), require (seedLo & 3) >= 1 (75% proc)
6fc44282: push edi                         ; 0
6fc44283: push 0xc                         ; STAT_LEVEL (12)
6fc44285: push esi                         ; pAttacker
6fc44286: call 0x6fc2a42a                  ; D2Common.#10519 STATLIST_GetUnitStat
6fc4428b: mov  ecx, eax                    ; mlvl
6fc4428d: mov  eax, 0x66666667             ; signed div by 5
6fc44292: imul ecx
6fc44294: sar  edx, 1
6fc44296: mov  eax, edx
6fc44298: shr  eax, 0x1f
6fc4429b: lea  edi, [edx+eax+0x1]          ; edi = skillLvl = sdiv32(mlvl, 5) + 1
6fc4429f: cmp  edi, 0x1
6fc442a2: jge  0x6fc442a9
6fc442a4: mov  edi, 0x1                    ; skillLvl = max(1, mlvl / 5 + 1)
...                                        ; evaluate SkillsTxt[0x42].dwAuraRangeCalc (+0x64) with skillLvl, clamp [1, 40] -> eax
6fc442ea: push 0x6fc44030                  ; pfnCallback = MONUMOD_ApplyCursedAmplifyDamage
6fc442ef: push edi                         ; pCallbackArg = skillLvl  <-- FORWARDED TO CALLBACK!
6fc442f0: push esi                         ; pAttacker
6fc442f1: push 0x3                         ; dwFlags = 3
6fc442f3: push ebx                         ; pGame
6fc442f4: call 0x6fcc06f0                  ; SKILLS_ForEachUnitNearTargetCoords (eax = nRadius)
```

`SKILLS_ForEachUnitNearTargetCoords` (`0x6FCC06F0`, sole caller `0x6FC442F4` in `D2Game.dll`) forwards `pCallbackArg` (`[esp+0x88]`, holding `skillLvl`) as stack argument #2 to `pfnCallback`:

```asm
; D2Game.dll:0x6FCC07F0..0x6FCC0817
6fcc07f0: mov  edx, dword ptr [esp+0x88]   ; edx = pCallbackArg (= skillLvl)
6fcc07f7: mov  eax, dword ptr [esp+0x18]   ; pUnitFindData->pUnitsArray
6fcc07fb: mov  ecx, dword ptr [eax+esi*4]  ; ecx = pFoundUnit
6fcc07fe: push edx                         ; arg2 on stack = skillLvl
6fcc07ff: push ecx                         ; arg1 on stack = pFoundUnit
6fcc0800: mov  ecx, dword ptr [esp+0x84]   ; ecx = pGame
6fcc0807: mov  edx, ebp                    ; edx = pAttacker
6fcc0809: call dword ptr [esp+0x94]        ; pfnCallback(pGame, pAttacker, pFoundUnit, skillLvl)
```

Inside `MONUMOD_ApplyCursedAmplifyDamage` (`0x6FC44030`, sole reference `0x6FC442EB` in `D2Game.dll`), stack argument #2 (`[esp+0x3c]` after frame setup) is loaded into `ebx` and passed to `D2Common.#11276` (`SKILLS_EvalCalcByOffset`) for `SkillsTxt[0x42]` (`Amplify Damage`, skill ID `66`):
- Duration (`+0x60`, `Skills.txt` `auralencalc = len`): `200 + (skillLvl - 1) * 75` frames (`200` at `slvl=1`, `275` at `slvl=2`, `350` at `slvl=3`, etc.),
- Primary aura stat 0 (`+0x54`/`+0x68`) and secondary aura stats `1..5` (`+0x56..+0x5E` / `+0x6C..+0x7C`),
- Stored into `tAuraStateArg+0x0C` (`dwSkillLevel`) before `STATES_CreateOrUpdateAuraStatList` (`0x6FCC00B0`).

## 2. Kernel Defect & Full Class-of-Bug Sweep (`#2064`)

- **Symptom**: During Stage 3 Group G5 real-DLL parity runs (`g5-a1q5-tools-of-the-trade` @ `F653 -> F853` vs `F1003` and `g5-jail-l1-l2-l3` @ `F1453 -> F1653` vs `F1803`), a Cursed (`MonUMod #7`) unique boss (`mlvl = 10..14`, so `skillLvl = floor(mlvl / 5) + 1 = 3`) applied `STATE_AMPLIFYDAMAGE` (`0x09`) to the player. Real `D2Game.dll` expired state `0x09` after `350` frames (`200 + (3 - 1) * 75`), whereas the TS kernel emitted a premature `S2C 0xA9` (`EndState`) after `200` frames (`slvl = 1`).
- **Root Cause**: `SKILLS_ForEachUnitNearTargetCoords_6FCC06F0_113c` (`src/d2kern-113c/game/k2-w5b3-113c.ts:811`) already forwarded `pCallbackArg` as the 5th callback argument, but the closure inside `MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c` (`src/d2kern-113c/game/k2-w6b1-113c.ts:1037-1039`) accepted only 4 parameters `(mem, cbGame, cbAttacker, pFoundUnit)` and omitted `cbSkillLvl` when calling `MONUMOD_ApplyCursedAmplifyDamage_6FC44030_113c`, silently falling back to its default `nSkillLevel = 1`.
- **Fix**: Forward `cbSkillLvl | 0` from the `0x6FCC06F0` callback into `MONUMOD_ApplyCursedAmplifyDamage_6FC44030_113c(mem, cbGame, cbAttacker, pFoundUnit, cbSkillLvl | 0)`.
- **Full Class-of-Bug Sweep Across `src/d2kern-113c/game/`**:
  - Audited all `21` callback-closure call sites across `SKILLS_ForEachUnitNearTargetCoords_6FCC06F0_113c`, `SKILLS_ForEachUnitInCoordsRadius_6FCBF340_113c`, `SKILLS_ForEachUnitInSearchRadius_6FCBEEB0_113c`, `AURA_ForEachUnitInTargetRadius_6FCC0AD0_113c`, `AURA_ForEachUnitInRadius113c`, `MONAI_ForEachUnitInAdjacentRooms_6FCD0720_113c`, and `MONAI_ForEachUnitInNonTownAdjacentRoomsWithPlayer_6FCD0CE0_113c`, plus all exported `src/d2kern-113c/game/*_113c` functions carrying non-underscore value-default parameters.
  - Verified `0x6FC442F4` is the sole caller of `0x6FCC06F0` and `0x6FC442EB` is the sole reference to `0x6FC44030` in `D2Game.dll`, and confirmed no other `ForEachUnit` / `AURA` callback closure drops `pCallbackArg` / `nSkillLevel`.
