# `D2Game.dll` `SUNITDMG_FillDamageValues` (`0x6FCFD450`) — Elemental Stun (`STAT_STUNLENGTH = 0x42`), Cold, and Burn Length Accumulation (`0x6FCFD8A6..0x6FCFD957`)

## Summary

Authoritative Diablo II: Lord of Destruction v1.13c disassembly of the elemental duration fields populated inside `SUNITDMG_FillDamageValues` (`D2Game.dll:0x6FCFD450`), invoked on both player and monster melee/ranged strikes (`0x6FCFDDE0` -> `0x6FCFD450`).

When a monster enters an attack mode (`MONSTER_StartMode` `0x6FC95E10`), `MONSTER_ApplyElementalDamageAndResistStats` (`0x6FC97240`) writes any mode-matched `MonStats.txt` `El1..El3` stats onto the monster's `flag=1` attack statlist (`0x6FC976F6`: `ElType = 9` `stun` writes `STAT_STUNLENGTH = 0x42 (66)` with `elLen`). During `SUNITDMG_FillDamageValues` (`0x6FCFD450`), `D2Game.dll` unconditionally scales and copies `STAT_STUNLENGTH (0x42)` into `D2DamageStrc.dwStunLen (+0x44)` whenever `pDmg->dwStunLen == 0` (`0x6FCFD8CB..0x6FCFD8EF`), regardless of whether `pAttacker` is a `UNIT_PLAYER` or `UNIT_MONSTER`.

## Authoritative 1.13c Disassembly (`D2Game.dll`)

### 1. `MONSTER_ApplyElementalDamageAndResistStats` (`0x6FC97240`) — `ElType = 9 (stun)` (`0x6FC976F6`)

```asm
6fc976f6: push   0x0                  ; nLayer = 0
6fc976f8: push   ebp                  ; elLen (from MonStats El*Dur + player-count bonus)
6fc976f9: push   0x42                 ; STAT_STUNLENGTH (66)
6fc976fb: jmp    0x6fc97721           ; -> STATLIST_SetStat(pStatList, 0x42, elLen, 0)
```

### 2. `SUNITDMG_FillDamageValues` (`0x6FCFD450`) — Cold / Stun / Burn Length (`0x6FCFD8A6..0x6FCFD957`)

Registers at `0x6FCFD8A6`:
- `ebx` = `pAttacker` (`UNIT_PLAYER` or `UNIT_MONSTER`)
- `ebp` = `pDmg` (`D2DamageStrc*`)
- `esi` = `effSrc` (`nSrcDam & 0xff`, defaulted to `0x80` when `0`)

```asm
; 0x6FCFD8A6..0x6FCFD8CA: Cold length (+0x30) accumulated when pDmg->dwColdDamage (+0x24) > 0
6fcfd8a6: mov    eax, DWORD PTR [ebp+0x24] ; pDmg->dwColdDamage
6fcfd8a9: test   eax, eax
6fcfd8ab: jle    0x6fcfd8cb
6fcfd8ad: push   0x0
6fcfd8af: push   0x38                      ; STAT_COLDLENGTH (56)
6fcfd8b1: push   ebx                       ; pAttacker
6fcfd8b2: call   0x6fc2a42a                ; D2Common.#10519 STATLIST_GetUnitStat
6fcfd8b7: imul   eax, esi                  ; * effSrc
6fcfd8ba: mov    ecx, DWORD PTR [ebp+0x30] ; pDmg->dwColdLen
6fcfd8bd: cdq
6fcfd8be: and    edx, 0x7f
6fcfd8c1: add    eax, edx
6fcfd8c3: sar    eax, 0x7                  ; sdiv32(..., 128)
6fcfd8c6: add    ecx, eax
6fcfd8c8: mov    DWORD PTR [ebp+0x30], ecx

; 0x6FCFD8CB..0x6FCFD8EF: Stun length (+0x44) filled from STAT_STUNLENGTH (0x42) when 0
6fcfd8cb: mov    eax, DWORD PTR [ebp+0x44] ; pDmg->dwStunLen
6fcfd8ce: test   eax, eax
6fcfd8d0: jne    0x6fcfd8f0
6fcfd8d2: push   0x0
6fcfd8d4: push   0x42                      ; STAT_STUNLENGTH (66)
6fcfd8d6: push   ebx                       ; pAttacker
6fcfd8d7: call   0x6fc2a42a                ; D2Common.#10519 STATLIST_GetUnitStat
6fcfd8dc: imul   eax, esi                  ; * effSrc
6fcfd8df: mov    ecx, DWORD PTR [ebp+0x44]
6fcfd8e2: cdq
6fcfd8e3: and    edx, 0x7f
6fcfd8e6: add    eax, edx
6fcfd8e8: sar    eax, 0x7                  ; sdiv32(..., 128)
6fcfd8eb: add    ecx, eax
6fcfd8ed: mov    DWORD PTR [ebp+0x44], ecx

; 0x6FCFD928..0x6FCFD957: Burn length (+0x18) accumulated from STAT_BURNLEN (0x13B) when != 0
6fcfd928: mov    eax, DWORD PTR [ebp+0x18] ; pDmg->dwBurnLen
6fcfd92b: test   eax, eax
6fcfd92d: mov    DWORD PTR [ebp+0x14], ecx
6fcfd930: je     0x6fcfd958
6fcfd932: push   0x0
6fcfd934: push   0x13b                     ; STAT_BURNLEN (315)
6fcfd939: push   ebx
6fcfd93a: call   0x6fc2a42a
6fcfd93f: movzx  ecx, BYTE PTR [esp+0x30]  ; effSrc
6fcfd944: imul   eax, ecx
6fcfd947: mov    ecx, DWORD PTR [ebp+0x18]
6fcfd94a: cdq
6fcfd94b: and    edx, 0x7f
6fcfd94e: add    eax, edx
6fcfd950: sar    eax, 0x7
6fcfd953: add    ecx, eax
6fcfd955: mov    DWORD PTR [ebp+0x18], ecx
```

## Downstream Effect & Class-of-Bug Scope

When `pDmg->dwStunLen > 0`, `SUNITDMG_ApplyDamage` (`0x6FCFE27B`) calls `SUNITDMG_ApplyStunEffect` (`0x6FCFCC20`), applying `STATE_STUNNED (21 / 0x15)` (emitting `S2C 0xA7 0x15`) before `SUNITDMG_ApplySideEffectsAndKill` (`0x6FCFD3EF`). Because `0x6FCFD3EF` checks `STATLIST_GetStatListFromUnitAndState(pDefender, 21)`, any stunned player unconditionally enters `PLRMODE_GETHIT (4)` (`S2C 0x0D` action `0x06`) instead of skipping GetHit into `dwFlags |= 0x8000` (`S2C 0x0D` action `0x13`).

In 1.13c `MonStats.txt`, 11 monsters carry `El*Type = stun` across Acts 2, 3, 5, and Uber Tristram:
- Act 2: `duriel` (`hcIdx=211`, `A2`, `El1Dur=15`)
- Act 3: `thornhulk1..5` (`hcIdx=127..130, 609`, `A2`, `El1Dur=7`)
- Act 5: `snowyeti1..4` (`hcIdx=446..449`, `A1`, `El1Dur=50..200`)
- Uber: `uberduriel` (`hcIdx=708`, `A2`, `El1Dur=15`)

All 11 monsters (plus any attacker carrying `STAT_COLDLENGTH`/`STAT_BURNLEN` on the non-`dllAbi` path of `SUNITDMG_FillDamageValues113c`) share this exact code path in `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`.
