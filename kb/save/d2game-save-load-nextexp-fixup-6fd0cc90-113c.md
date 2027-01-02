# Diablo II v1.13c: `nextexp` (stat `0x1e`) on a Loaded Player and the Ancients Level-Up

Ground truth: `objdump -d -M intel` of `samples/d2/D2Game.dll` (image base `0x6FC20000`).
D2Common thunks as in `kb/progression/d2game-levelup-vitals-gold-113c.md`:
`0x6FC2A3E2` = `STATLIST_GetUnitBaseStat`, `0x6FC2A42A` = `STATLIST_GetUnitStat`,
`0x6FC2A472` = `STATLIST_SetUnitStat`, `0x6FC2A3D6` = `#10399 GetExpThreshold(class, level)`
(`0x6FDAE810`, the experience at which `level` ends), `0x6FC2A48A` = `GetMaxLevel(class)`.

## 1. Symptom

Recording `a5g4-a5q5-rite-of-passage` (A5Q5, level 40 sorceress, starting save experience
`18,000,000` and `18,123,754` after `L118` transit kills on frame 8,883): on frame 8,884 when the
third Ancient dies the real DLL sends eleven packets that the TS kernel did not send (1 diverging
frame out of 9,026, no unit-state divergence):

```
75 01000000ffff290000000100
47 00000100000000000000
48 00000100000000000000
2c 00010000000200
1d 0c 29            stat 0x0c level     = 41
1d 04 05            stat 0x04 statpts   = 5
1d 05 01            stat 0x05 newskills = 1
1f 07 00180100      stat 0x07 maxhp
1f 09 00310100      stat 0x09 maxmana
1e 0b 00d6          stat 0x0b maxstamina
1d 0c 29
```

The kernel added the reward to `experience` (`18,123,754 -> 19,523,754`) and stayed at level 40.

## 2. The reward: `0x6FC7BF70`

```asm
6fc7bf88: mov  ebx,0x155cc0          ; Normal reward 1,400,000 (NM 0x1312d00, Hell 0x2625a00)
6fc7bfb8: call 0x6fc2a48a            ; ebp = max level
6fc7bfc8: call 0x6fc2a42a            ; edi = level (stat 0xc)
6fc7bfd5: jge  0x6fc7c075            ; level >= max: no reward
6fc7bfe4: call 0x6fc2a3d6            ; threshold(class, level + 1)
6fc7bff1: call 0x6fc2a3d6            ; threshold(class, level)
6fc7bff6: sub  ebp,eax
6fc7bff8: cmp  ebx,ebp
6fc7bffa: jle  0x6fc7c000
6fc7bffc: mov  ebx,ebp               ; reward capped to the size of the NEXT level
6fc7c000: test ebx,ebx               ; loop
6fc7c004: push 0x0
6fc7c006: push 0x1e
6fc7c008: push esi
6fc7c009: call 0x6fc2a3e2            ; ebp = base stat 0x1e (nextexp)
6fc7c00e: push 0x0
6fc7c010: push 0xd
6fc7c013: mov  ebp,eax
6fc7c015: call 0x6fc2a3e2            ; eax = base stat 0xd (experience)
6fc7c01a: mov  edi,ebp
6fc7c01c: sub  edi,eax               ; edi = nextexp - experience
6fc7c01e: cmp  ebx,edi
6fc7c022: jb   0x6fc7c054            ; reward < remainder: only add experience
6fc7c028: call 0x6fc2a472            ; SetStat(0xd, nextexp)
6fc7c033: call 0x6fc2a472            ; SetStat(0x1d, remainder)
6fc7c03d: call 0x6fd0b090            ; PLAYER_LevelUp
6fc7c047: sub  ebx,edi               ; rest of the reward goes into the new level
...
6fc7c054: ... SetStat(0xd, experience + reward) ; xor ebx,ebx
```

The comparison at `0x6FC7C01E` is unsigned (`jb`). With `nextexp == 0` the remainder is
`0 - experience` as an unsigned number, far above any reward, so the function falls through to the
"only add experience" branch. That is what the kernel did: its loaded player had no `nextexp`.

## 3. Who writes `nextexp` on a player

Every `push 0x1e` followed by `call 0x6fc2a472` (SetUnitStat) in `D2Game.dll`:

| Site | Function | Value |
|---|---|---|
| `0x6FD0CEFD` | `.d2s` load fix-up `0x6FD0CC90` (v96 loader `0x6FD0DB50`, call at `0x6FD0DD9A`) | `threshold(class, base level)` |
| `0x6FC7610A` | legacy loader `0x6FC75E10` (saves with version `<= 0x5B`) | `threshold(class, base level)` |
| `0x6FD0B3D6` | character creation | `threshold(class, 1)` |
| `0x6FD0B0E2` | `PLAYER_LevelUp` `0x6FD0B090` | `threshold(class, new level)` |
| `0x6FC68D6D` | mercenary stat setup | mercenary only |

```asm
; tail of 0x6FD0CC90
6fd0ce96: call 0x6fcc2100            ; saved hand skills
6fd0cea5: call 0x6fc2a472            ; SetStat(6, saved hp)
6fd0ceb4: call 0x6fc2a472            ; SetStat(8, saved mana)
6fd0cec0: call 0x6fc2a472            ; SetStat(0x44, 100)
6fd0cecc: call 0x6fc2a472            ; SetStat(0x43, 100)
6fd0ced8: call 0x6fc2a472            ; SetStat(0x45, 100)
6fd0cedd: test esi,esi
6fd0cee6: mov  edi,DWORD PTR [esi+0x4]   ; class
6fd0cee9: push 0x0
6fd0ceeb: push 0xc
6fd0ceed: push esi
6fd0ceee: call 0x6fc2a3e2            ; base level
6fd0cef3: push eax
6fd0cef4: push edi
6fd0cef5: call 0x6fc2a3d6            ; threshold(class, level)
6fd0cefa: push 0x0
6fd0cefc: push eax
6fd0cefd: push 0x1e
6fd0ceff: push esi
6fd0cf00: call 0x6fc2a472            ; SetStat(0x1e, threshold)
```

The legacy loader has the identical block at `0x6FC760EA..0x6FC7610D`.

Readers of stat `0x1e` (`push 0x1e` followed by a get-stat thunk): `0x6FC7C006` (the reward above)
and `0x6FC68A8C` (mercenary). Kill experience (`0x6FCFE6D0`) recomputes the level from the
experience table and never reads `nextexp`, which is why no earlier recording noticed the missing
stat. The remaining `push 0x1e` sites in the image do not pass a stat id to a stat thunk:
`0x6FC9C42F`, `0x6FC9C54F`, `0x6FCC598F` call `0x6FD122C0` (`AI_Stall`), `0x6FC9D770`, `0x6FCA70A8`,
`0x6FCA715F` call `0x6FD12040` (AI think timer), `0x6FCE2770` / `0x6FCE4936` call `0x6FC2A568`
(quest-flag test, flag 30), `0x6FCF0671` calls the two-argument import `0x6FC2A430`
(IAT `0x6FD182B4`; the stat thunks take a layer argument), and `0x6FCC7148` / `0x6FCC722A` push it
as an argument of the AI movement helpers `0x6FD12C10` / `0x6FD12D80` (`AI_FleeFrom`).

## 3.1 The other stat writes of `0x6FD0CC90`

```asm
6fd0ccbc: push 0x0 ; push 0xe ; push esi
6fd0ccc7: call 0x6fc2a42a            ; edi = gold
6fd0ccd0: jl   0x6fd0ccdc            ; negative -> reset
6fd0ccd3: call 0x6fc2a45a            ; #10049 inventory gold limit (level * 10000)
6fd0ccd8: cmp  edi,eax
6fd0ccda: jle  0x6fd0ccf7            ; within the limit -> keep
6fd0cceb: push 0x0 ; push 0x0 ; push 0xe ; push esi
6fd0ccf2: call 0x6fc2a472            ; SetStat(0xe, 0)
6fd0ccf7: ... same shape for stat 0xf against 0x6fc2a4a8 (#11060, 2,500,000) ...
6fd0cd27: call 0x6fc2a472            ; SetStat(0xf, 0)
6fd0cd2c: push ebx                   ; callee-saved spill (paired with 6fd0ce8a: pop ebx), not an arg to #10578
6fd0cd2d: push esi
6fd0cd2e: call 0x6fc2a460            ; #10578 maximum stamina (1-arg stdcall: pUnit)
6fd0cd33: push 0x0 ; push eax ; push 0xa ; push esi
6fd0cd39: call 0x6fc2a472            ; SetStat(0xa, max stamina)
```

So a loaded player always starts with full stamina, and gold above a limit is dropped, not clamped.

## 4. Kernel change

- `PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c` (`src/d2kern-113c/game/k2-w6b6-113c.ts`) ports the
  four stat writes of `0x6FD0CC90`: gold, stash gold, stamina and `nextexp`.
- The bridge join (`enterGameAndSyncWorld`, `src/server/net/d2gs-kernel-bridge-113c.ts`) calls it
  right after the item load and before the quest join, where the loader calls `0x6FD0CC90`
  (`0x6FD0DD9A`, then `0x6FC55090` from `0x6FC76238`). A character without save stats is level 1
  there, so the same call also yields the creation value `threshold(class, 1)`.
- Rest of `0x6FD0CC90` against the bridge: `PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c` also
  restores the raw saved `stat 6` (HP) and `stat 8` (Mana) captured before item load (`0x6FD0DC3C`,
  `0x6FD0DC49` -> `0x6FD0CEA5`, `0x6FD0CEB4`, written directly via `STATLIST_SetUnitStat` without
  clamping inside `0x6FD0CC90`), preventing item activation (`0x6FCF9470`) from refilling missing
  vitals on saves below max HP/Mana (`nec-pb`, `pal-deffensive`, `sor-ice`). During Frame-2 join
  (`enterGameAndSyncWorld`), the bridge also runs
  Frame-2's `EVENT 3` regen tick (`0x6FC57E81` -> `0x6FC99B10`, fixing `bar-combat-1`) followed by
  both Frame-2 `D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats` (`0x6FCF51A0`) passes
  (`0x6FC6B480` via `dwFlags2 & 0x200000` set at `0x6FC6BE3D`, then `0x6FC4DB26` on client state
  `3 -> 4`), matching both `1/256` fixed-point set-item vital scaling and the 40 real-DLL Trang-Oul
  `S2C 0x21` oskill updates before end-of-frame cleanup (`0x6FD00860`). The saved hand skills
  (`0x6FD0CE96`) and the three `100` rate stats (`0x44`, `0x43`, `0x45`) are applied by the bridge;
  the legacy skill-id remap (`0x6FD0B8B0`) and `S2C 0x97` alternate-weapon sync
  (`0x6FD0CF05..0x6FD0CF21`) remain separate.

`ItemStatCost` row 30 has `dwFlags == 0` (no `fCallback`, no send bits), so writing `nextexp` runs
no stat-change callback and produces no packet. Before this change the bridge hydrated `stamina`
from the save and never reset gold; the committed saves all have full stamina and gold inside the
limits, so no existing recording changes.

## 5. Evidence

- `a5g4-a5q5-rite-of-passage`: 9,025 / 9,026 matching frames before, 9,026 / 9,026 after, with the
  inputs frozen before the fix.
- Regression test: `tests/oracle/k8b/a5g4-kernel-parity-113c.test.ts`.
