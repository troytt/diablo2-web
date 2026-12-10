# `D2Game.dll` v1.13c — Unified Player & Monster `SUNITDMG_FillDamageValues` (`0x6FCFD450`) & Radial Skill Damage (`0x6FCB3040`)

## Ground Truth & Disassembly Evidence

### 1. `SKILLS_ApplyRadialDamageCallback` (`D2Game:0x6FCB3040`) — Blade Shield (`277`) & Radial Weapon-Scaled Pulses

Disassembly of `D2Game:0x6FCB30A2..0x6FCB30EF`:

```asm
6fcb30a2: mov  ecx, [ebx+0xc]      ; pSub->dwHitFlags (sets bit 0x02 for Blade Shield)
6fcb30a5: or   [esp+0x18], ecx     ; pDmg->dwHitFlags |= pSub->dwHitFlags
6fcb30a9: movzx ebx, byte ptr [ebx+0x10] ; bSrcDam (32 for Blade Shield)
6fcb30ad: test bl, bl
6fcb30af: je   0x6fcb30cb
6fcb30b8: push ebx                 ; nSrcDam
6fcb30b9: push 0x0                 ; bUseAttack2 = 0
6fcb30bf: push edx                 ; pDmg
6fcb30c3: push eax                 ; pDefender
6fcb30c4: push ecx                 ; pAttacker (player OR monster, e.g. Shadow Master 418)
6fcb30c5: push edx                 ; pGame
6fcb30c6: call 0x6fcfd450          ; SUNITDMG_FillDamageValues
6fcb30dd: call 0x6fcfdde0          ; SUNITDMG_AllocCombat (skips 0x6FCFD450 when dwHitFlags & 0x02)
6fcb30ef: call 0x6fcfed30          ; SUNITDMG_ExecuteEvents
```

### 2. `SUNITDMG_FillDamageValues` (`D2Game:0x6FCFD450`) Runs Identically for `UNIT_PLAYER` and `UNIT_MONSTER`

In `D2Game.dll`, `0x6FCFD450` is a single unified function for both players and monsters (including summoned monsters equipped with weapons such as Shadow Warrior `417`, Shadow Master `418`, Valkyrie `357`, and hirelings):

1. Calls `0x6FCFC530` (`SUNITDMG_ComputeWeaponBaseDamage`), which adds `pDmg->dwPhysDamage` (the skill's pre-filled base physical damage) into `SUNITDMG_RollDamageValue` (`0x6FCFBED0`) along with equipped-weapon stats (`STR`/`DEX` weights + `SKILLS_GetWeaponMasteryBonus` `0x6FC2A80E` such as Claw Mastery `252`), and scales by `nSrcDam / 128`.
2. Evaluates `0x6FCFD8F0..0x6FCFD92D` burn-damage rounding:
   ```asm
   6fcfd8f0: mov  edi, [ebp+0x14]     ; pDmg->dwBurnDamage
   6fcfd8f3: imul edi, esi            ; * effSrc
   6fcfd8fe: add  edi, 0x13c          ; literal STAT_BURNMIN ID 0x13C (1.13c quirk)
   6fcfd908: call 0x6fc211d0          ; SEED_RollLimited(pSeed, 1)
   6fcfd910: add  edi, eax
   ...
   6fcfd923: sar  eax, 0x7            ; / 128 -> yields +2 when dwBurnDamage == 0
   6fcfd926: add  ecx, eax
   6fcfd92d: mov  [ebp+0x14], ecx
   ```
   This authentic 1.13c quirk writes `dwBurnDamage = 2` (uncounted in `dwDmgTotal` by `0x6FCFC0B0` and `0x6FCFDDE0`) whenever `0x6FCFD450` runs.

### Root Defect Swept

`SUNITDMG_FillDamageValues113c` in `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` gated `useHydratedDllAbi` strictly on `(m.u32(pAttacker) | 0) === UNIT_PLAYER`, causing hydrated `UNIT_MONSTER` callers that invoke `SUNITDMG_FillDamageValues113c` without explicit `dllAbi = true` (including `0x6FCB3040` Blade Shield radial pulses, `0x6FCB2360` Assassin kick/finisher skills used by Shadow Master/Warrior, and `k2-w5b1`/`k2-w5b2` melee skills) to fall back to the legacy path which dropped pre-filled skill `dwPhysDamage` and subtracted `0x13C` from `dwBurnDamage`.

## Kernel Fix Applied

- `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`: Widen `useHydratedDllAbi` in `SUNITDMG_FillDamageValues113c` to accept both `UNIT_PLAYER` and `UNIT_MONSTER` when `isSgptDataTablesLoaded113c(m) && hasHydratedAnimDataTableK2(m)` holds.
