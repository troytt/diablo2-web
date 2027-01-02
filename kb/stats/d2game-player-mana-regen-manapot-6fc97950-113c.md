# D2Game.dll 1.13c — `PLAYER_UpdateManaRegen` (`0x6FC97950`) & `STATE_MANAPOT` (`0x6A`) Expiry Timing

## Summary

During `PLAYER_Event3_RegenTick` (`0x6FC99B10`), `D2Game.dll` runs `PLAYER_UpdateHpRegen` (`0x6FC97CB0`), `PLAYER_UpdateStaminaRegen` (`0x6FC97A50`), and `PLAYER_UpdateManaRegen` (`0x6FC97950`) in order every frame.

Health potions (`STATE_HEALTHPOT = 0x64`) and mana potions (`STATE_MANAPOT = 0x6A`) differ by **1 frame** in when their potion state is cleared upon reaching full HP vs full Mana:

- **`PLAYER_UpdateHpRegen` (`0x6FC97CB0`)**: Adds `hpRegen` to `curHp` first (`nextHp = curHp + hpRegen`), and clears `STATE_HEALTHPOT (0x64)` immediately on the tick where `nextHp > maxHp` (`0x6FC97CDE: cmp edi, eax; jle`).
- **`PLAYER_UpdateManaRegen` (`0x6FC97950`)**: Compares **`curMana` BEFORE adding `delta`** against `maxMana` (`0x6FC979FF: cmp ebp, ebx; jg`). Thus, if mana reaches `maxMana` on frame `N` (starting with `curMana < maxMana`), `STATE_MANAPOT (0x6A)` remains active through frame `N` and is unlinked/removed (`S2C 0xA9`) on frame `N + 1` (when `curMana >= maxMana && delta > 0`).

## Disassembly Evidence (`D2Game.dll` v1.13c)

### `PLAYER_UpdateManaRegen` (`D2Game.dll:0x6FC97950..0x6FC97A4D`)

```asm
6fc9795c: push 0; push 0x8; push edi
6fc97961: call 0x6fc2a42a                   ; ebx = curMana = STATLIST_GetUnitStat(pUnit, 8, 0)
6fc97969: mov  [esp+0x10], ebx
6fc9796d: call 0x6fc2a4ea                   ; ebp = maxMana = STATLIST_GetMaxManaFromUnit(pUnit)
6fc97972: push 0x55; push edi               ; STATE_INFERNO = 85
6fc97977: xor  esi, esi                     ; esi = delta = 0
6fc97979: call 0x6fc2a68e                   ; STATES_CheckState(pUnit, 85)
6fc9797e: test eax, eax
6fc97980: jne  0x6fc979f3                   ; STATE_INFERNO skips ONLY natural regen, NOT stat 0x1A!
...       ; regenFrames = CharStats.bManaRegen (+0x3A) * 25; if (regenFrames == 0) regenFrames = 7500 (0x1D4C)
6fc979c7: mov  eax, ebp; cdq; idiv ecx      ; esi = trunc(maxMana / regenFrames)
6fc979ce: cmp  esi, 0x1                     ; minimum natural baseRate = 1
6fc979d1: jge  0x6fc979d8
6fc979d3: mov  esi, 0x1
6fc979d8: push 0; push 0x1b; push edi       ; STAT_MANARECOVERYBONUS (27)
6fc979dd: call 0x6fc2a42a
6fc979e2: add  eax, 0x64
6fc979e5: mov  ecx, 0x64; mov edx, esi
6fc979ec: call 0x6fc214d0                   ; esi = mulDiv113c(100 + manaBonusPct, baseRate, 100)
6fc979f1: mov  esi, eax
6fc979f3: push 0; push 0x1a; push edi       ; STAT_MANARECOVERY (26) — always added (even under Inferno)
6fc979f8: call 0x6fc2a42a
6fc979fd: add  esi, eax                     ; esi = delta
6fc979ff: cmp  ebp, ebx                     ; compare maxMana (ebp) vs pre-add curMana (ebx)!
6fc97a01: jg   0x6fc97a26                   ; if curMana < maxMana, keep STATE_MANAPOT!
6fc97a03: test esi, esi
6fc97a05: jle  0x6fc97a26                   ; only remove if delta > 0
6fc97a07: push 0x6a; push edi               ; STATE_MANAPOT = 106
6fc97a0a: call 0x6fc2a5d4                   ; STATLIST_GetStatListFromUnitAndState(pUnit, 0x6A)
6fc97a0f: mov  ebx, eax
6fc97a11: test ebx, ebx
6fc97a13: je   0x6fc97a22
6fc97a15: push ebx; push edi
6fc97a17: call 0x6fc2abb6                   ; STATLIST_UnlinkSubList (invokes fpRemove -> 0x6FCBF7A0)
6fc97a1c: push ebx
6fc97a1d: call 0x6fc2abaa                   ; STATLIST_FreeStatListIfNonExtended
6fc97a22: mov  ebx, [esp+0xc]               ; restore pre-add curMana
6fc97a26: mov  eax, ebp; sub eax, ebx       ; maxAdd = maxMana - curMana
6fc97a2a: cmp  esi, eax; jle +2; mov esi, eax
6fc97a30: mov  eax, ebx; neg eax            ; minSub = -curMana
6fc97a34: cmp  esi, eax; jge +2; mov esi, eax
6fc97a3a: test esi, esi; je 0x6fc97a49
6fc97a3e: push 0; push esi; push 0x8; push edi
6fc97a44: call 0x6fc2a4d2                   ; D2Common.STATLIST_AddUnitStat(pUnit, 8, delta, 0)
```

## Class-of-Bug Sweep Across Player Regen Functions (`0x6FC99B10`)

- **`PLAYER_UpdateHpRegen` (`0x6FC97CB0`)**: Verified against disassembly (`0x6FC97CDC..0x6FC97CFF`): uses `nextHp = curHp + hpRegen; if (nextHp > maxHp)` and unlinks/frees `STATE_HEALTHPOT (0x64)` via `STATLIST_UnlinkSubList` + `fpRemove` (`0x6FCBF7A0`) + `STATLIST_FreeStatListIfNonExtended`. Already matches `D2Game.dll`.
- **`PLAYER_UpdateStaminaRegen` (`0x6FC97A50`)**: Verified against disassembly (`0x6FC97A50..0x6FC97B03`): does not strip `STATE_STAMINAPOT`; clamps `curStam + delta` to `maxStam` when `curStam < maxStam`. Already matches `D2Game.dll`.
- **`PLAYER_UpdateManaRegen` (`0x6FC97950`)**: Fixed four discrepancies in `src/d2kern-113c/game/replay-kernel-113c.ts`:
  1. Check `curMana >= maxMana && delta > 0` (pre-add `curMana`) instead of `delta >= maxMana - curMana`, fixing the 1-frame-early `S2C 0xA9` expiry of `STATE_MANAPOT (0x6A)`.
  2. When `STATE_INFERNO (85)` is active, skip only natural mana regen (`delta = 0`) instead of returning early before adding `STAT_MANARECOVERY (0x1A)`.
  3. Clamp natural `baseRate` to at least `1` (`0x6FC979CE`) and scale using `mulDiv113c` (`0x6FC979EC`).
  4. Unlink `STATE_MANAPOT` via `STATLIST_UnlinkSubList113c` + `STATES_OnTimedStateRemoved113c` (`0x6FCBF7A0`) + `STATLIST_FreeStatListIfNonExtended113c` and apply `STATLIST_AddUnitStatMemPort113c(m, pPlayer, STAT_MANA, delta, 0)`.
