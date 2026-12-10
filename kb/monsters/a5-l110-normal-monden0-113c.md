# Act 5 `L110` Bloody Foothills (`MonDen[Normal] = 0`) & Normal-Unspawnable Classes (`575`, `580`, `605`)

## Summary

In Diablo II: Lord of Destruction v1.13c (`Patch_D2.mpq`), `Levels.txt` / `Levels.bin` lists seven candidate classes in `L110` (`Act 5 - Siege 1`, Bloody Foothills) with `NumMon = 2`:
- `mon1 = 453:minion1`
- `mon2 = 529:deathmauler1`
- `mon3 = 479:overseer1`
- `mon4 = 492:imp1`
- `mon5 = 575:sk_archer6` (Burning Dead Archer)
- `mon6 = 605:quillrat6` (Quill Bear)
- `mon7 = 580:bighead6` (Slayer)

However, `L110` has **`MonDen[Normal] = 0`** (`MonDen(N) = 650`, `MonDen(H) = 650`) and **`nUMon = 0`** (`umon1..10` all empty). Across all 132 playable Normal levels (`L1..L132`), only `L110` and `L120` (Arreat Summit, where `540..542` are spawned by the A5Q5 Altar script) have `MonDen[Normal] = 0` with `NumMon > 0`.

Consequently, in Normal difficulty:
- `453:minion1`, `529:deathmauler1`, `479:overseer1` (Shenk SU#42), and `494:imp3` (Dac Farren SU#48) spawn in `L110` exclusively via DS1 presets (`LvlPrest 865..879`).
- `492:imp1` spawns via random density in `L111` Frigid Highlands (`mon = [442, 492]`, `MonDen[Normal] = 450`).
- **`575:sk_archer6`, `580:bighead6`, and `605:quillrat6` cannot spawn anywhere in Normal difficulty in 1.13c.** They only spawn in Nightmare/Hell via `nmon` (`MonDen(N/H) > 0` in `L110`, `L111`, `L116`, `L118`).

## Four-Way 1.13c Evidence

### 1. Compiled `Levels.bin` & `Levels.txt` (`Patch_D2.mpq`)
- `Levels.bin` record `110` (`offset = 4 + 110 * 0x220`):
  - `dwMonDen[0]` (Normal) = `0`
  - `dwMonDen[1]` (Nightmare) = `650`
  - `dwMonDen[2]` (Hell) = `650`
  - `bNumMon` = `2`, `bNumUMon` = `0`
- Cross-check across all 132 Normal levels (`Levels.txt`), `MonPreset.txt`, and `SuperUniques.txt`:
  - `575:sk_archer6`: `L110` `mon5`/`nmon5`, `L111` `nmon5` only. Zero `MonPreset.txt` or `SuperUniques.txt` entries.
  - `580:bighead6`: `L110` `mon7`, `L116` `nmon4`, `L118` `nmon10` only. Zero `MonPreset.txt` or `SuperUniques.txt` entries.
  - `605:quillrat6`: `L110` `mon6`/`nmon6` only. Zero `MonPreset.txt` or `SuperUniques.txt` entries.

### 2. Exhaustive DS1 Preset Audit (`LvlPrest 865..879`)
Scanning every `unitType == 1` object across all 15 `L110` DS1 files (`striptownsiege.ds1`, `strip01.ds1`..`strip13.ds1`, `stripseigebar.ds1`) yields strictly 12 Act 5 `MonPreset.txt` indices:
- `5` (`place_impgroup`, 44×), `6` (`Siege Boss` / Shenk `479`, 1×), `9` (`place_imp`, 18×), `10` (`place_minion`, 16×), `11` (`place_miniongroup`, 60×), `12` (`catapult2` / `499`, 15×), `15` (`catapultspotter2` / `518`, 19×), `17` (`act5barb1` / `522`, 25×), `18` (`place_deadbarb`, 37×), `19` (`place_deadminion`, 23×), `20` (`place_deadimp`, 24×), `27` (`Dac Farren` / `494`, 1×).
- Zero `place_unique_pack`, `place_champion`, or `place_group25..100` entries exist in `L110` DS1s.

### 3. Real 1.13c `D2Game.dll` Disassembly
- `0x6FCEABEC` (`MONREG_Init`): copies `pLevelsTxt[110]->dwMonDen[0] == 0` into `pMonReg[110]->dwMonDen`.
- `0x6FC66D0E` (`REGPOP_CanPopulateRoom`): returns `0` immediately when `pMonReg->dwMonDen == 0`, skipping `REGPOP_PopulateRoomMonsters` (`0x6FC67A20`) for every room in Normal `L110`.
- `0x6FCFF4A0` (`MONSTER_ChooseMonsterClass`): at `0x6FCFF4D4`, when `bChampionOrUnique == 1 && diff == 0`, reads `nUMon` (`[edi+0x35]`); when `nUMon == 0`, returns `0` (`NULL`) without falling back to `pMonReg`.
- `0x6FC67CF0` (`ROOM_SpawnMonsterPreset`):
  - `MonPlace 24` (`place_impgroup`) hardcodes `0x211` (`529:deathmauler1`) in `L110`.
  - `MonPlace 26` (`place_miniongroup`) hardcodes `0x1C5` (`453:minion1`) in `L110`.
  - `MonPlace 25` (`place_imp`) and `27` (`place_minion`) jump to `0x6FC681C3` (`return 0`).

### 4. Empirical Real-1.13c-DLL Wine Trace
Running `a5g1-bloody-foothills-seed1` (`seed=12345`, east-to-west sweep through `L110`) and `a5g1-a5q1-shenk-larzuk` (`seed=12345`, western `L110` Shenk kill) against real 1.13c `D2Game.dll` under Wine spawns strictly `[453, 461, 479, 494, 499, 518, 522, 529]` in `L110` (`461:suicideminion1` is transformed from `453:minion1` by Shenk's Overseer Whip) with zero `575`, `580`, or `605` spawns.
