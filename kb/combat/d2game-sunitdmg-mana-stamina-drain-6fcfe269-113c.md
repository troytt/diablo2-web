# D2Game.dll 1.13c — `SUNITDMG_ApplyDamage` (`0x6FCFE0C0`) Pre-HP Steal & Defender Mana/Stamina Drain (`0x6FCFA970` / `0x6FCFA930`)

## Summary

Inside `SUNITDMG_ApplyDamage` (`D2Game.dll:0x6FCFE0C0`), `D2Game.dll` executes life/mana/stamina steal and defender mana/stamina drain in a strict order:

1. **Pre-HP Steal (`0x6FCFE211..0x6FCFE218`)**: Calls `SUNITDMG_ApplyLifeManaSteal` (`0x6FCFBA40`) **before** subtracting `pDmg->dwDmgTotal` (`+0x4C`) from defender `STAT_HITPOINTS (6)` and **before** draining defender `STAT_MANA (8)` / `STAT_STAMINA (10)`.
   - For non-hireling monsters (`0x6FCFBC22..0x6FCFBCBC`), `0x6FCFBA40` reads the defender's **pre-drain** `STAT_MANA` and `STAT_STAMINA`, restores `pDmg->dwLifeLeech` (`+0x38`) and `pDmg->dwManaLeech` (`+0x3C`) to their unshifted drain amounts, and heals the monster by `min(dwLifeLeech, dwPhysDamage) + min(dwManaLeech, curMana) + min(dwStamLeech, curStam)` scaled by `drainFactor / 100`.
2. **HP Subtraction (`0x6FCFE242..0x6FCFE264`)**: Subtracts `pDmg->dwDmgTotal` (`+0x4C`) from defender `STAT_HITPOINTS (6)` with `< 0x100 -> 0` fixed-point death clamping.
3. **Unconditional Defender Mana & Stamina Drain (`0x6FCFE269..0x6FCFE276`)**: Calls `SUNITDMG_ConsumeManaCost(pDefender, pDmg->dwManaLeech)` (`0x6FCFA970`) and `SUNITDMG_ConsumeStaminaCost(pDefender, pDmg->dwStamLeech)` (`0x6FCFA930`) unconditionally, regardless of whether damage originated from melee (`SUNITDMG_ExecuteMissileOrMeleeDmg` `0x6FCFE5A0` -> `0x6FCFED30`), a missile, or a monster skill (`SrvDoFunc 107` `Mosquito` `0x6FCD3B20`). Both callees guard `cost <= 0` and apply `< 0x100 -> 0` fixed-point clamping.

## Disassembly Evidence (`D2Game.dll` v1.13c)

### 1. `SUNITDMG_ApplyDamage` (`D2Game.dll:0x6FCFE205..0x6FCFE27B`)

```asm
6fcfe205: mov  ecx, [ebp+0x8]           ; dwPhysDamage
6fcfe208: cmp  ecx, eax                 ; min(dwPhysDamage, curHp)
6fcfe20a: jge  0x6fcfe20e
6fcfe20c: mov  eax, ecx
6fcfe20e: mov  [ebp+0x8], eax
6fcfe211: push edi                      ; arg4 = pAttacker
6fcfe212: mov  eax, ebp                 ; eax = pDmg
6fcfe214: mov  ecx, esi                 ; ecx = pDefender
6fcfe216: mov  edx, ebx                 ; edx = pGame
6fcfe218: call 0x6fcfba40               ; SUNITDMG_ApplyLifeManaSteal(pDmg, pDefender, pGame, pAttacker)
...
6fcfe242: mov  edi, [ebp+0x4c]          ; dwDmgTotal
6fcfe245: test edi, edi
6fcfe247: jle  0x6fcfe269
...       ; subtract dwDmgTotal from STAT_HITPOINTS (6), clamp < 0x100 -> 0
6fcfe269: mov  edi, [ebp+0x3c]          ; edi = pDmg->dwManaLeech (+0x3C)
6fcfe26c: mov  ebx, esi                 ; ebx = pDefender
6fcfe26e: call 0x6fcfa970               ; SUNITDMG_ConsumeManaCost(pDefender, pDmg+0x3C)
6fcfe273: mov  edi, [ebp+0x40]          ; edi = pDmg->dwStamLeech (+0x40)
6fcfe276: call 0x6fcfa930               ; SUNITDMG_ConsumeStaminaCost(pDefender, pDmg+0x40)
6fcfe27b: mov  edx, [ebp+0x44]          ; dwStunLen
```

### 2. `SUNITDMG_ConsumeStaminaCost` (`0x6FCFA930`) & `SUNITDMG_ConsumeManaCost` (`0x6FCFA970`)

```asm
6fcfa930: test edi, edi                 ; if (cost <= 0) return 0
6fcfa932: jg   0x6fcfa937
6fcfa934: xor  eax, eax
6fcfa936: ret
6fcfa937: push esi
6fcfa938: push 0; push 0xa; push ebx    ; STAT_STAMINA (10)
6fcfa93d: call 0x6fc2a42a               ; D2Common.STATLIST_GetUnitStat
6fcfa942: mov  esi, eax
6fcfa944: sub  esi, edi
6fcfa946: js   0x6fcfa950
6fcfa948: cmp  esi, 0x100               ; clamp < 0x100 -> 0
6fcfa94e: jge  0x6fcfa952
6fcfa950: xor  esi, esi
6fcfa952: push 0; push esi; push 0xa; push ebx
6fcfa958: call 0x6fc2a472               ; D2Common.STATLIST_SetUnitStat

6fcfa970: test edi, edi                 ; if (cost <= 0) return 0
6fcfa972: jg   0x6fcfa977
6fcfa974: xor  eax, eax
6fcfa976: ret
6fcfa977: push esi
6fcfa978: push 0; push 0x8; push ebx    ; STAT_MANA (8)
6fcfa97d: call 0x6fc2a42a               ; D2Common.STATLIST_GetUnitStat
6fcfa982: mov  esi, eax
6fcfa984: sub  esi, edi
6fcfa986: cmp  esi, 0x100               ; clamp < 0x100 -> 0
6fcfa98c: jge  0x6fcfa990
6fcfa98e: xor  esi, esi
6fcfa990: push 0; push esi; push 0x8; push ebx
6fcfa996: call 0x6fc2a472               ; D2Common.STATLIST_SetUnitStat
```

### 3. Triggering Skill Path: `SrvDoFunc 107` (`Skill 206` `Mosquito`, `D2Game.dll:0x6FCD3B20`)

`Mosquito` (`Skills.txt` ID `206`, `srvdofunc = 107`) populates `pDmg->dwManaLeech` (`+0x3C`) and `pDmg->dwStamLeech` (`+0x40`) and calls `SUNITDMG_ExecuteEvents` -> `SUNITDMG_ApplyDamage` (`0x6FCFE0C0`) directly — bypassing `SUNITDMG_ExecuteMissileOrMeleeDmg` (`0x6FCFE5A0`).

## Class-of-Bug Sweep Across All 734 `MonStats.txt` & 357 `Skills.txt` Rows (Acts 1–5)

| Source | `hcIdx` / Skill ID | Monster / Mechanic | Drain Field |
|---|---|---|---|
| `Skills.txt` `SrvDoFunc 107` | Skill `206` (`Mosquito`) | `114..117` (`mosquito1..4`, Act 3 Kurast / Sewers) | `dwManaLeech` (`+0x3C`) & `dwStamLeech` (`+0x40`) |
| `MonStats.txt` `El1Type = mana` | `38..42`, `631..633`, `732` | `wraith1..9` (Acts 1–5) | `dwManaLeech` (`+0x3C`) |
| `MonStats.txt` `El1Type = mana` | `118..121`, `639..641`, `733` | `willowisp1..8` (Acts 3–5) | `dwManaLeech` (`+0x3C`) |
| `MonStats.txt` `El1Type = mana` | `585`, `592` | `goatman6`, `foulcrow7` (Act 5 Guest) | `dwManaLeech` (`+0x3C`) |
| `MonStats.txt` `El1Type = stam` | `87..90`, `715`, `114..117` | `swarm1..5`, `mosquito1..4` (Acts 2–5) | `dwStamLeech` (`+0x40`) |
| `MonUMod` `25` (Mana Burn) | Any Unique Boss | `4×` mana burn (`SUNITDMG_ClampManaBurnByMonsterSkill`) | `dwManaLeech` (`+0x3C`) |

## Root Causes Fixed in `src/d2kern-113c/`

1. **`SUNITDMG_ApplyDamage113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`)**:
   - Previously invoked `SUNITDMG_ApplyLifeManaSteal113c` *after* HP subtraction and passed hardcoded `0, 0` to `SUNITDMG_ConsumeManaCost113c` / `SUNITDMG_ConsumeStaminaCost113c`.
   - Fixed to run `SUNITDMG_ApplyLifeManaSteal113c` (`0x6FCFBA40`) **before** HP subtraction (`0x6FCFE211..0x6FCFE218`) and unconditionally call `SUNITDMG_ConsumeManaCost113c(m, def, m.u32(dmg + 0x3c) | 0, true)` and `SUNITDMG_ConsumeStaminaCost113c(m, def, m.u32(dmg + 0x40) | 0, true)` (`0x6FCFE269..0x6FCFE276`).
   - Eliminated a 13-mana drift starting on `115:mosquito2`'s `SrvDoFunc 107` hit in Act 3 `L92` Kurast Sewers (`a3g3-sewers-seed1`, F1387 -> F1960/F1965 `STATE_MANAPOT` expiry).
2. **`SUNITDMG_ExecuteMissileOrMeleeDmg113c` (`src/d2kern-113c/game/replay-kernel-113c.ts`)**:
   - Removed the obsolete post-`SUNITDMG_ExecuteEvents113c` duplicate `SUNITDMG_ConsumeManaCost113c` / `SUNITDMG_ConsumeStaminaCost113c` workaround (`onMonsterDrainCaptured` / `landedManaDrain` / `landedStamDrain`) so melee mana/stamina drain hits are drained exactly once inside `0x6FCFE0C0`, matching real `D2Game.dll`.
