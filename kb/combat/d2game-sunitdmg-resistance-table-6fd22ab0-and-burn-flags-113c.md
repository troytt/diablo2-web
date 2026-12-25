# Diablo II v1.13c: `SUNITDMG_ApplyResistancesAndAbsorb` Table (`0x6FD22AB0`), `dwBurnDamage`, `dwPoisLen`, and Melee `dwHitFlags`

Ground truth: `objdump -d` and raw `.rdata` inspection of `samples/d2/D2Game.dll` (image base `0x6FC20000`), verified across all 143 real-DLL play recordings under full-snapshot probing (`#2095`).

## 1. The 12-Entry Damage Resistance Table (`D2Game.dll:0x6FD22AB0`)

`SUNITDMG_ApplyResistancesAndAbsorb` (`0x6FCFC0B0`) iterates a 12-entry table at `0x6FD22AB0` (`stride = 0x2C`, loop `0x6FCFC4CC..0x6FCFC4F5`), calling `SUNITDMG_ApplySingleChannelResistance` (`0x6FCFBD00`) for each entry:

| Row | `dmgOff` | Field (`D2DamageStrc`) | `resistStat` | `maxResStat` | `pierceStat` | `absPctStat` | `absFlatStat` | `drIdx` | `bIsDrain` | `scalePvP` |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | `+0x08` | `dwPhysDamage` | `36` | `-1` | `-1` | `-1` | `-1` | `1` | `0` | `1` |
| 1 | `+0x10` | `dwFireDamage` | `39` | `40` | `333` | `142` | `143` | `2` | `0` | `1` |
| 2 | `+0x1C` | `dwLtngDamage` | `41` | `42` | `334` | `144` | `145` | `2` | `0` | `1` |
| 3 | `+0x24` | `dwColdDamage` | `43` | `44` | `335` | `148` | `149` | `2` | `0` | `1` |
| 4 | `+0x20` | `dwMagDamage` | `37` | `38` | `-1` | `146` | `147` | `2` | `0` | `1` |
| 5 | `+0x30` | `dwColdLen` | `43` | `44` | `335` | `-1` | `-1` | `0` | `0` | `0` |
| 6 | `+0x34` | `dwFrzLen` | `43` | `44` | `335` | `-1` | `-1` | `0` | `0` | `0` |
| 7 | `+0x2C` | `dwPoisLen` | `110` | `-1` | `336` | `-1` | `-1` | `0` | `0` | `0` |
| 8 | `+0x28` | `dwPoisDamage` | `45` | `46` | `336` | `-1` | `-1` | `0` | `0` | `1` |
| 9 | `+0x38` | `dwLifeDrain` | `-1` | `-1` | `-1` | `-1` | `-1` | `0` | `1` | `1` |
| 10 | `+0x3C` | `dwManaDrain` | `-1` | `-1` | `-1` | `-1` | `-1` | `0` | `1` | `1` |
| 11 | `+0x40` | `dwStamDrain` | `-1` | `-1` | `-1` | `-1` | `-1` | `0` | `1` | `1` |

### Key binary invariants proven by `0x6FCFC0B0..0x6FCFC52D`

1. **`dwBurnDamage (+0x14)` and `dwBurnLen (+0x18)` are completely absent from `0x6FD22AB0` and `0x6FCFC0B0`**:
   - There are zero references to `0x14(%ebp)` or `0x18(%ebp)` anywhere inside `0x6FCFC0B0..0x6FCFC52D`.
   - `dwDmgTotal (+0x4C)` at `0x6FCFC4F7..0x6FCFC523` sums strictly `dwPhysDamage (+0x08) + dwFireDamage (+0x10) + dwLtngDamage (+0x1C) + dwMagDamage (+0x20) + dwColdDamage (+0x24) + dwPoisDamage (+0x28)` (plus `dwLifeDrain (+0x38)` when `bAttNonHireMon != 0`).
   - Consequently, `SUNITDMG_ApplyResistancesAndAbsorb` MUST NOT resist, PvP-scale, or sum `dwBurnDamage (+0x14)` (previously exposed on `ama-jav` F766, `bar-combat-2` F1229, `bar-warcry` F1055, and `sor-fire` F623 where Fire Resistance reduced `raw[5]` from `2` to `1`/`0`).
2. **`dwPoisLen (+0x2C)` (Row 7) runs independently BEFORE `dwPoisDamage (+0x28)` (Row 8)**:
   - `0x6FCFBD00` processes Row 7 (`resistStat = 110`, `maxResStat = -1`, `pierceStat = 336`) without inspecting `dwPoisDamage (+0x28)`.
   - `dwPoisLen` is NEVER zeroed merely because `dwPoisDamage <= 0` (previously exposed on `a2g5-tal-rasha-tomb-1-2` F2651 where monster `classId = 328` produced `raw[10] = 0, raw[11] = 300`, whereas the non-`dllAbi` TS branch zeroed `dwPoisLen` to `0`). `SUNITDMG_ApplyPoisonEffect` (`0x6FCFC530`) independently gates poison application on `dwPoisDamage > 0`.

## 2. Melee `dwHitFlags` (`0x20` vs `0x22`) and `dwBurnDamage` (`+0x13C >> 7 = 2`)

- `SUNITDMG_FillDamageValues` (`0x6FCFD450`) sets ONLY `dwHitFlags |= 0x20` at `0x6FCFD492` (never `0x02`), and computes `dwBurnDamage (+0x14)` at `0x6FCFD8FE..0x6FCFD92D` by adding `0x13C` (`316`) before `sar 7` without subtracting `0x13C` back out (so `rawBurn = 0` yields `316 >> 7 = 2`, see `kb/combat/d2game-sunitdmg-fill-stun-cold-burn-len-6fcfd8cb-113c.md`).
- **Monster melee** (`0x6FC97790 -> 0x6FCFDDE0` `SUNITDMG_AllocCombat`): passes a zeroed `D2DamageStrc` (`dwHitFlags = 0`) into `SUNITDMG_AllocCombat`, which calls `SUNITDMG_FillDamageValues` (`0x6FCFD450`) -> resulting `raw[0] = 0x20` (`32`), `raw[5] = 2`.
- **Player melee** (`0x6FCC2D54` `SKILLS_SrvDo001_Attack`, plus `0x6FC64EC0`, `0x6FC65000`, `0x6FCB2B00`): explicitly sets `dwHitFlags |= 0x02` before calling `SUNITDMG_FillDamageValues` and `SUNITDMG_AllocCombat` -> resulting `raw[0] = 0x22` (`34`), `raw[5] = 2`.
- In TS `SUNITDMG_ExecuteMissileOrMeleeDmg113c` (`src/d2kern-113c/game/replay-kernel-113c.ts`), pre-calling `SUNITDMG_FillDamageValues113c` with `dllAbi = false` for monsters previously produced `raw[0] = 34, raw[5] = 0` across 68 recordings; delegating monster melee fill to `SUNITDMG_AllocCombat113c` and using `dllAbi = true` with `dwHitFlags |= 0x02` for player melee matches real `D2Game.dll` across all 18,822 recorded `dmg` events.
- **Unarmed hireling strength bonus (`0x6FCFC6A7..0x6FCFC6B9`)**: Because `SUNITDMG_ComputeWeaponBaseDamage` (`0x6FCFC530`, `dllAbi = true`) natively adds `STAT_STRENGTH (0)` to `edPct` when `pWeapon == 0 && bUseWeapon != 0` (matching real `D2Game.dll:0x6FCFC6A7..0x6FCFC6B9`), the legacy `appliedUnarmedMercStr` temporary `STAT_DAMAGEPERCENT (25)` injection inside `EVENT_ExecuteMonsterEvents113c` (`0x6FCAEBC0`, `src/d2kern-113c/game/boot-init-gap-a-113c.ts`) was double-counting unarmed Act 5 Barbarian hireling Strength (`59 + 129 + 129 = 317` instead of `59 + 129 = 188`, dealing `1340` instead of `1248` on `k6s2-act5-harrogath-shenk-anya` F821). Removing that workaround restores exact `1248` (`[32, 5, 1248, 0, 0, 2, ...]`) and `860/860` strict parity while matching real `D2Game:0x6FCAEBC0` (which never mutates `STAT_DAMAGEPERCENT`).

## 3. Frame-2 Join Vitals (`0x6FD0CC90`, `EVENT 3`, Dual `0x6FCF51A0`)

- Save loading (`0x6FD0DB50`) reads `savedHp` (`0x6FD0DC3C`) and `savedMana` (`0x6FD0DC49`) before deserializing items (`0x6FD0DC83`), then restores them in `0x6FD0CC90` (`0x6FD0CEA5`, `0x6FD0CEB4`) so equipment activation (`0x6FCF9470`) does not refill missing vitals (`nec-pb`, `pal-deffensive`, `sor-ice`).
- `PLAYER_PlaceUnitAndScheduleEvents` (`0x6FC57E20`) places the player on frame 1 and schedules `EVENT 3` (`0x6FC99B10`) for frame 2 (`0x6FC57E81`, fixing `bar-combat-1` F3 mana `-33`).
- During frame 2, `CLIENTS_UpdatePlayerRoom` (`0x6FC6B480`, gated by `pPlayer->dwFlags2 & 0x200000` set at `0x6FC6BE3D`) and `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4DB26`, state `3 -> 4`) each invoke `D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats` (`0x6FCF51A0`), cycling equipped set items (`quality === 5`) through `0x6FCF9470` vital scaling twice and emitting 40 `S2C 0x21` oskill packets for 5-piece Trang-Oul necromancers before end-of-frame flag cleanup (`0x6FD00860`).
