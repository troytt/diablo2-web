# Function Map — D2Game / D2Common 1.13c → TS server

Status legend: **diff-verified** = covered by a real-DLL differential suite or oracle golden scenario with
no divergence in the relevant columns; **ported** = implemented in `src/d2kern-113c/`, awaiting direct
real-DLL differential trace/snapshot execution; **diff-observed** = exercised by a golden scenario,
divergence open (see `P4-first-divergence.md` / `parity-baseline.json`); **unverified** = mapped by reading
code only.

Evidence for addresses: `kb/engine/oracle-hooks-113c.md` and the kb documents listed per row.
This table is meant to grow one row per original function as P4 iterations proceed; the long-term
metric is the share of rows in **diff-verified**.

> **Manifest Status Accounting (`manifest-113c.json` / `src/d2kern-113c/`)**: `manifest-113c.json` binds
> the **`4,810` reachable `D2Game.dll` (`3,331`) + `D2Common.dll` (`1,479`)** room-tick/packet closure
> functions (`4,285` Tarjan SCCs across `37` topological layers `0..36`, `45` binary-verified dispatch
> tables, `49` pruned host/CRT/Realm targets, `721` `D2Game` + `880` `D2Common` outside closure) strictly
> 1-to-1 against `src/d2kern-113c/**/*.ts`: **`4,810` `diff-verified` (`100.00%`) + `0` `ported` (`0.00%`) =
> `4,810` implemented closure functions** (`0` `unported`, **`0` unblocked `ready`** = `0`
> `readyPureLeaf` + `0` `readyHostImport` + `0` `readyInternalComposite`). Startup `.bin` loaders
> (`0x6FDC3330`, `0x6FDB0A80`), outer loop / standalone persistent-event wrappers (`0x6FC4E460`,
> `0x6FCAE940`, `0x6FCAE960`), and the external 11-slot `D2Net.dll` IAT boundary
> (`0x6FD18B48..0x6FD18B70`) sit outside the room-tick closure. Historical non-kernel rows below
> (`src/server/`, `src/client/`, `src/common/`) are retained for P4/P5 provenance only (`0` `legacyRef`
> entries remain in `manifest-113c.json`; all `4,810` closure functions are bound 1-to-1 in
> `src/d2kern-113c/`).

Golden recordings: 53 (`*.oracle.ndjson.gz` under `tests/fixtures/oracle/`: `14` legacy `golden/`
recordings including `parity-baseline.json`, `5` `k4/` quest recordings, and `34` `k6*` longitudinal
recordings [`7` `k6`, `8` `k6-s2`, `3` `k6-s2c`, `8` `k6-s3`, `8` `k6-s4`]; scenario-only coverage is audited by
`tools/oracle/k6/audit-dll-coverage.py`). Historical P4/P5 rows below note earlier 10- and 13-scenario pilot cohorts.

## Engine core

| Original (VA) | Name (role) | TS | Status |
|---|---|---|---|
| D2Game #10008 `0x6FC4E1E0` | `GAME_UpdateGames` wall-clock frame scheduler (40 ms) | replica runner fixed step (`tools/oracle/lib/replica.ts`), `LocalLoopbackAdapter.tick` | n/a (driver) |
| D2Game `0x6FC4E050` | `GAME_UpdateGameFrame` (`dwGameFrame++`, per-frame sub-updates, %20/%12/%11 periodic work) | `stepFrame` `src/server/engine/game-instance/frame-and-commands.ts:42` | diff-observed |
| D2Game `0x6FC4A900` | `GAME_InitSeed` (override `[0x6FD2E354]` / QPC; `pGame+0x7C`, seed `pGame+0xD0`) | `initGameSeed113c` `src/common/rng/unit-seeds-113c.ts`, `GameInstanceState.gameSeed113c` | **diff-verified** (P4 iteration 5; `gs` matches frames 2..23 across all 10 scenarios) |
| D2Game #10017 `0x6FC4A210` | seed override setter (`-seed`) | scenario `seed` | **diff-verified** (oracle `seedOverride=1`) |
| D2Game `0x6FCFF9C0` | `SUNIT_GetNewUnitId(type, pGame)` per-type counters `pGame+0x90` | `allocateUnitId(unitType)` `area-and-session.ts` | **diff-verified** (P4 iteration 1) |
| D2Game `0x6FD01D90` → `0x6FD00110` / `0x6FD000C0` | `SUNIT_AllocUnitData` & unit/item `D2SeedStrc` allocation | `allocUnitSeed113c` / `allocItemUnitSeedDraws113c` `unit-seeds-113c.ts` | **diff-verified** (P4 iteration 5; `seedLo`/`seedHi` match all players & town monsters) |
| D2Game `0x6FC4CBE0` → `0x6FD01430` | DRLG room activation & preset spawn order (objects incl. `Sync=0` -> monsters -> tiles) | `activatePresetRoomsNearPlayer113c` `world-spawning-and-aoi.ts` | **diff-verified** (P4 iterations 2 & 5) |
| D2Game `0x6FCEA5F0` → `0x6FCFF1A0`, `0x6FCCF730` | Per-Act 13-slot monster outfit palette & `MONSTER_ChooseOutfit` | `registerMonsterOutfitPalette113c`, `chooseMonsterOutfit113c` `monstats2-outfit-113c.ts` | **diff-verified** (P4 iteration 5) |
| D2Game `0x6FCCFDB0`, D2Common #11089 `0x6FDA4A00` | `MONSTER_InitStats` level, inclusive HP roll & `STAT_VELOCITYPERCENT = 75` (`0x6FCCFFD1`) | `spawnMonsterInternal` `world-spawning-and-aoi.ts`, `computeMonsterWalkVelocity113c` `town-npc-ai-113c.ts` (note: legacy float hostile monster stepper in `pvp-and-monster-locomotion.ts` still uses `100%` pending hostile `D2Path` migration) | **diff-verified** (P4 iterations 5 & 6) |
| D2Common #10819 `0x6FD83140`, `0x6FD82EA0`, #10149 `0x6FD84D40` | `UNITS_UpdateAnimRateAndVelocity`, `UNITS_SetRunBonus` (`+50%`), `PATH_SetVelocity` | `computePlayerVelocity113c`, `computeMonsterWalkVelocity113c` `src/server/ai/town-npc-ai-113c.ts` | **diff-verified** (P4 iteration 6; `a1-town-walk` player matches through frame 155) |
| D2Common #10334 `0x6FD86230`, #10226 `0x6FD8E9A0` | `D2Common_10142` (`PATH_ComputePath`), `PATH_StepDynamicPath` (Q16.16) | `D2Common_10142` `path-compute.ts`, `D2Common_10226` `step.ts`, `TownNpcPathEngine113c` | **diff-verified** (P4 iteration 6; Kashya `#3` & Akara `#5` 0 diffs over 750 frames) |
| D2Game `0x6FC3DB40`, `0x6FC39C20`, `0x6FC36A30`, `0x6FC3BBC0`, `0x6FC95E10` | `AI_Npc`, `QUESTS_NpcGreetingAi`, `AI_HandleNpcNodes`, `AI_FollowDs1NpcPath`, `MONSTER_StartMove` | `TownNpcPathEngine113c.runNpcAiThink` & `startNpcWalkToPos113c` `src/server/ai/town-npc-ai-113c.ts` | **diff-verified** through frames 59..65 across all 10 scenarios (P4 iteration 6) |
| D2Game `0x6FCEC550` | C2S dispatcher (`ebx`=packet, `esi`=player, stack `pGame,size`; table `0x6FD1A078`) | `decodeD2gsC2sPacketToCommand` `src/server/net/session.ts:51` → `enqueueCommand` `world-spawning-and-aoi.ts:1628` | diff-observed |
| D2Common `0x6FD51050` / `0x6FD51080` | `UNITS_GetX/Y` (dynamic `wPosX/wPosY`, static `+0x0C/+0x10`) | `UNITS_GetX113c`, `UNITS_GetY113c` `src/d2kern-113c/common/unit.ts` | **diff-verified** (`tests/oracle/kern-10k-diff.test.ts` `500` `SUNIT_UNITROOM_CALL` DLL records) |
| D2Common #10331 / #10826 | `UNITS_GetRoom`, `DUNGEON_GetLevelIdFromRoom` | `areaId` | diff-observed |
| D2Common `0x6FD51330`, `0x6FD9C570`, #10573 `0x6FD9CE00` | room-by-subtile, collision mask read, `COLLISION_CheckMaskWithSize` | collision maps (`MapService`) | unverified (oracle `dumpcoll` available) |

## Stats / states

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Common #10973 `0x6FD88B70` | `STATLIST_GetUnitStat` (accrued) | `UnitStatList` `stat-list.ts`, `playerCombatContext` / `monsterCombatContext` | **diff-verified** (P4 iteration 5; player & monster stats match frames 2..23) |
| D2Common #10587 `0x6FD88C20` | `STATLIST_GetUnitBaseStat` | `UnitStatList.getBaseStat` `stat-list.ts` | **diff-verified** |
| D2Common `0x6FD8A280` / #10887 `0x6FD8A740` | `STATLIST_SetStat` / `STATLIST_SetUnitStat` (sparse zero deletion) | `UnitStatList.setBaseStat` / `addStat` `stat-list.ts` | **diff-verified** (P4 iteration 5; `0`-HP NPC `maxhp = 0`) |
| D2Common #10494 `0x6FD83CD0` | `STATES_CheckState` (`st` bitmap) | `StateBus` / `PASSIVE_SKILL_TABLE_113C` / `STATE_ALIGNMENT = 105` | **diff-verified** (P4 iteration 5; `st` matches across all 10 scenarios) |
| D2Game `0x6FD0B090` | `PLAYER_LevelUp` (`esi`=unit, stack pGame) | level-up path | unverified (used to author saves) |

## Math / Primitives / Progression

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Common `0x6FD511E0`, D2Game `0x6FC214D0`, Fog `0x6FF687A0` | `muldiv` (`imul` + `idiv` 64-bit signed intermediate) | `mulDiv113c` `src/common/data/mul-div-113c.ts`, `fogMulDiv113c` `src/common/items/transaction-cost.ts` | **diff-verified** (P5.3 `primitives.ndjson`: 100.00% agreement on 99,953 non-faulting vectors) |
| D2Common #10115 `0x6FD9DC30` | `SKILLS_CalcDiminishingReturns` (`dm12..dm78`) | `computeDiminishingReturnsRaw` `src/common/data/calc-ast.ts` | **diff-verified** (P5.3 `primitives.ndjson`, in-domain `lvl >= 1`) |
| D2Common `0x6FD9DDB0` | `SKILLS_Calc5BandLinear` (`ln12..ln78` / `edmn..edln`) | `compute5BandScaling` `src/common/data/calc-ast.ts` | **diff-verified** (P5.3 `primitives.ndjson`, normal `lvl <= 99` domain) |
| D2Common #10385 `0x6FD82240`, `0x6FD823E0` | `AnimData.d2` character clip lookup & diminishing-rate table | `getCharAnimClip113c`, `computeDiminishingRate113c` `src/common/units/char-anim-speed.ts`, `char-anim-clips-113c.generated.ts` | **diff-verified** (P5.3 `frames.ndjson`: `animdata.frames` & `animdata.speed` 755/755 = 100.00%) |
| D2Game `0x6FC7D2F0`, `0x6FC7D1C0` | `EXP_ScaleByLevelDiff` (`explvl`), `EXP_ApplyExpRatio` (`expratio`) | `computeMonsterExpGrant113c`, `applyExpRatio113c` `src/common/progression/experience-113c.ts` | **diff-verified** (P5.3 `exp.ndjson`, normal `clvl 1..99` & positive `exp`) |

## Combat

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Game `0x6FCFC0B0` | `SUNITDMG_ApplyDamage(pGame, att, def, pDamage)` (resists loop `0x6FCFBD00`, absorb `0x6FCFB500`, DR->MDR overflow `0x6FCFBD41..0x6FCFBD80`) | `executeSUnitDmg`, `applyResist113c`, `applyElementalAbsorb113c` `src/server/engine/combat-pipeline.ts` | **diff-verified** on isolated P5.3 `dmg.ndjson` channels; wild-area trace `dmg` diff-observed |
| D2Game `0x6FCFB3C0` | `SUNITDMG_GetEffectiveResistance` (player/merc cap + `DifficultyLevels.ResistPenalty` + `1/5` pierce) | `computeEffectiveResistance`, `defenderResistParams113c` `src/server/engine/combat-pipeline.ts` | **diff-verified** (P5.3 `resist.ndjson`) |
| D2Game `0x6FCFE011`, `0x6FCFDE90` | `SUNITDMG_CheckToHit` (`AR` vs `Def` + `Alvl`/`Dlvl` `[5..95]`) | `computeToHitChance` `src/server/engine/combat-pipeline.ts` | **diff-verified** (P5.3 `hit.ndjson`) |
| D2Game `0x6FCFB7A0`, D2Common #10802 `0x6FD837E0` | Shield block chance (`block`, running `1/3`, `[0..75]` cap) | `computeBlockRate113c` `src/server/engine/combat-pipeline.ts` | **diff-verified** (P5.3 `block.ndjson`) |
| D2Game `0x6FCFCD80` → `0x6FCFBED0`, `0x6FCFD51A` | `SUNITDMG_RollDamageValue` & sequential Mastery/CS/DS crit rolls | `rollDamageRange256`, `executeSUnitDmg` `src/server/engine/combat-pipeline.ts` | **diff-verified** frame-exact in `a1-bloodmoor-melee` and the 8 full-length `p52-*` scenarios; P5.5 statistical test (`tests/oracle/stat-tests.test.ts`) kept as a regression net |
| D2Game `0x6FCFBA40` | `SUNITDMG_ApplyLifeManaSteal` (`LifeStealDivisor` / `ManaStealDivisor` + `MonStats.Drain`) | `computeLifeManaSteal113c` `src/server/engine/combat-pipeline.ts` | **diff-verified** (P5.3 `steal.ndjson`) |

## Skills & Client Display (D2Client.dll 1.13c)

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Common #10147 `0x6FDA174C`, #10121 `0x6FDA0460`, #11091 `0x6FDA0360` | `Skills.txt` calc evaluator (`skcalc`, `skform`, `elmin`, `elmax`, `elen`, `tohit`, `rawmana`) | `evaluateCalc` `src/common/data/calc-ast.ts`, `evaluateSkill113c` `src/server/skills/registry.ts`, `skill-calc-engine.ts` | **diff-verified** (`elmin`/`elmax` 100.00%, `tohit` 99.84%, `skills` overall 98.49% in `P5-formula-sweep.md`) |
| D2Game / D2Common `unit+0xA8` skill list init | Classless default skills `0..5` (`Attack`, `Kick`, `Throw`, `Unsummon`, `Left Hand Throw/Swing`) & `217..220` (scroll/tome skills) | `DEFAULT_SKILLS_113C` `src/common/units/default-skills-113c.ts`, `world-event-applier.ts`, `self.ts` | **diff-verified** (P5.4 `skills.list` 5/5 classes 100%) |
| D2Client `0x6FB6CEA0` (table `0x6FB8D6F0`) | `UI_DrawCharSheet` 18 stat cells + block / AR | `CharacterSheetPanel` `src/client/ui/character-sheet.ts`, `hud-world-sync.ts` | **diff-verified** (P5.4 `sheet.*` 23/23 = 100.0% across all 5 classes) |
| D2Client `0x6FADFD30` (`0x6FBA5210[descdam]`, `0x6FBA52A0[descatt]`) | Per-skill left/right attack block (`str short`, conditional Damage / AR visibility, item requirement guard) | `doesSkillShowDamageRow`, `doesSkillUseAttackRating` `src/client/ui/character-sheet.ts`, `pack-skilldesc.ts` | **diff-verified** (P5.4 `skill.*` 95.5%–98.5% across all 5 classes; see `P5-client-display.md`) |
| D2Client `0x6FAE3B50` / `0x6FAE16C0` | Skill tree & popup tooltip line builder (`descline1..6`, `dsc2line1..4`, `dsc3line1..7`) | `formatSkillDescLines113c` `src/common/skills/skilldesc-lines.ts`, `skilldesc-table.ts` | diff-observed (P5.4 tooltip lines ~86%–90%; remaining `no-tooltip-nontree` & `kick-damage` tracked in `client-ui-known-mismatches.json`) |

## Phase 5.2 combat scenarios (DRLG wild-area path)

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Game `0x6FC3E900`, `0x6FC3E640`, `0x6FC3E140`, `0x6FC3CAE0` | `NecroPet` AI dispatcher / melee think / follow check / `PetMove` | `stepNecroPet113c`, `necroPetMeleeThink113c`, `petFollowCheck113c`, `petMoveToOwner113c` `necropet-ai-113c.ts` | diff-observed (golem 859 / Valkyrie 989 frames matched; `PetMove` states 1/3/5 and ranged `0x6FC3E3D0` not ported) |
| D2Game `0x6FD12220`, `0x6FC64AC0` → `0x6FCFE5A0` | Pet `A1` attack start and melee action (SUNITDMG) | `aiAttack113c`, `petAttackTiming113c`, `resolvePetMeleeSwing113c` `necropet-ai-113c.ts` | **diff-verified** for Clay Golem F823 / Valkyrie F860 swings (`kb/monsters/d2game-necropet-ai-113c.md` §2.1) |
| D2Game `0x6FCC3610`, `0x6FC71750`, `0x6FC6D710`, `0x6FC6F970` | `D2GAME_SummonPet`, Golem / Valkyrie SrvDo, HP bonus / sumskills | `initOracleSummonedPet113c` `necropet-ai-113c.ts`, `summonPet` `summoned-pets.ts` | **diff-verified** (spawn seeds, stats, states) |
| D2Game `0x6FC718B0` (corpse via `SUNIT_RemoveUnit` `0x6FD020A0`), `0x6FC6EB50` | Raise Skeleton / Skeletal Mage | `summonPet` `summoned-pets.ts` | diff-observed (corpse removal ported; skeleton init `0x6FC6E960` / `0x6FC6E390` not ported → F1517) |
| D2Common `0x6FD82220` (table `0x6FDE4480`), `0x6FD835F0` | Player-type A1/A2 start frame | `playerAnimStartFrame113c` `char-anim-speed.ts`, `AnimDispatcher` | **diff-verified** (`p52-amazon-defense`, `p52-amazon-valkyrie`) |
| D2Game `0x6FCBFD00` (`0x6FCBFE69..0x6FCBFE87` → `0x6FCBF850`) | `SKILLS_DoSkillStart` start-phase mana | `schedulePlayerSkillWindup113c` `player-skills-target-and-melee.ts` | **diff-verified** (`p52-necromancer-curses` F1510) |
| D2Game `0x6FCFE2E2..0x6FCFE335` | `Event 3` re-arm after damage | `armMonsterEvent3AfterDamage113c` `monster-damage.ts` | **diff-verified** (`p52-dot-ticks`, golem scenario) |
| D2Game `0x6FC96740`, `0x6FC99B10`, `0x6FC97CB0` | `MONSTER_Event3_HpRegen`, `PLAYER_Event3_StatRegen`, `PLAYER_UpdateHpRegen` | `d2game-statregen-dot-113c.md` TS refs | **diff-verified** (`p52-dot-ticks`, `p52-sorceress-fire-dot`) |
| D2Game `0x6FC6F090` and item event table | Item defense / absorb / thorns / CTC | `d2game-item-defense-absorb-thorns-ctc-113c.md` TS refs | **diff-verified** (`p52-item-defense`) |
| D2Game hireable AI (`d2game-pet-hireable-ai-113c.md`) | Act 1 Rogue mercenary AI, missiles, aura | `hireable-ai-113c.ts` | **diff-verified** (`p52-paladin-merc-aura`) |
| D2Game `0x6FCFD51A..0x6FCFD5B4` | Mastery / 337 / deadly-strike block (any attacker) | `executeSUnitDmg`, `resolvePetMeleeSwing113c` | **diff-verified** (Valkyrie F860 draw) |
| — | Barbarian run path (F1105), Amazon missed-swing player draws (F1226) | `pvp-and-monster-locomotion.ts`, `player-skills-target-and-melee.ts` | diff-observed (open, see `P5-combat-scenarios.md`) |

## Phase 0 Isomorphic Kernel (`src/d2kern-113c/` — Milestone 31 `[K0]`)

K0 ported-row notes (frozen at the K0 close; hand-written prose moved out of the table row, which is now
generated from `manifest-113c.json` by `tools/oracle/callgraph/sync-gates.py` and must not be hand-edited):

- K0 ported set (`40` functions) with export ordinals: D2Common #10245 `0x6FD8A330`, #10551 `0x6FD8A710`, `0x6FD87F80`, #10871 `0x6FD88520`, #10415 `0x6FD8AE60`, #11103 `0x6FD803E0`, #10695 `0x6FDC19A0`, #10744 `0x6FD74430`, #11006 `0x6FD73EF0`, #10213 `0x6FD729A0`, #10120 `0x6FD72970`, #10711 `0x6FD74C30`, `0x6FD6E1B0`, #11139 `0x6FD6E670`, #10061 `0x6FD70320`, #10101 `0x6FD70700`, #10062 `0x6FD70830`, #10747 `0x6FD80530`, #10511 `0x6FD803A0`, #10397 `0x6FD9DE40`, #10804 `0x6FD9F640`, #10057 `0x6FD8C390`, D2Game `0x6FC4A900`, `0x6FD009D0`, `0x6FC94F20`, `0x6FC94E60`, `0x6FC950F0`, `0x6FC40EC0`, `0x6FC95260`, `0x6FC40D50`, `0x6FC572C0`, `0x6FC97BB0`, `0x6FC97CB0`, `0x6FC97950`, `0x6FC97A50`, `0x6FC40F30`, `0x6FC41290`, `0x6FD11B10`, `0x6FCA38B0`, `0x6FC96FE0`.
- K0 evidence note: those functions were exercised on slice/entry paths in `F786..F825` real-DLL replay and unit-tested in `kern-fallen-f790-f821.test.ts`.

| Original (VA) | Name | TS | Status |
|---|---|---|---|
| D2Game `0x6FC21180`, D2Common #10912 `0x6FD510B0` | `SEED_RollLimitedRandomNumber`, `SEED_RollRandomNumber` (`0x6AC690C5` 64-bit LCG, signed `nMax <= 0 -> 0`) | `seedInit`, `seedNext`, `seedRoll` `src/d2kern-113c/prng.ts` | **diff-verified** (`prng-10k.d2tv` `10,000` real-DLL vectors in `tests/oracle/vector-format.test.ts` + `tests/oracle/kern-fallen-f790-f821.test.ts`) |
| D2Common `0x6FD511E0`, D2Game `0x6FC214D0` | `COMMON_MulDiv`, `GAME_MulDiv` (`imul` + `idiv` 64-bit signed intermediate) | `mulDiv113c` `src/d2kern-113c/common/int-math.ts` | **diff-verified** (`kern-10k-diff.test.ts` `2,500` DLL tuples + `kern-fallen-f790-f821.test.ts`) |
| D2Common `0x6FDC3330`, `0x6FDB0A80` | `DATATBLS_LoadItemStatCostTxt` (`359 × 0x144`B, `wBaseDepStats`, post-load `dwFlags` bits `5..8` at `0x6FDC3DC4..0x6FDC3E7A` on 12 rows), `DATATBLS_LoadCharStatsTxt` (`7 × 0xC4`B) | `parseItemStatCostBin113c`, `parseCharStatsBin113c` `src/d2kern-113c/tables/item-stat-cost-113c.ts` | **diff-verified** (`item-stat-cost-113c.test.ts` `359/359` rows vs live `sgptDataTables`; startup `.bin` loaders outside K0 closure) |
| D2Common #11013 `0x6FD88100`, #11166 `0x6FD8AF00` | `STATLIST_AllocStatList` (`0x3C`), `STATLIST_AllocStatListEx` (`0x64`, `dwFlags |= 0x80000000`, `+0x58` `pStateFlags` pointer to `48`-byte `uint32[6]` active + `uint32[6]` dirty/gfx state bitmaps for `185` states `0..184`, `+0x50` `ModStats.pKey` dynamic array) | `STATLIST_AllocList113c`, `STATLIST_CreateEx113c` `src/d2kern-113c/common/statlist.ts` | **diff-verified** (`kern-10k-diff.test.ts` `5,100` `SNAP_CALL` + `MULTILIST_STAT_CALL` DLL cases) |
| D2Common `0x6FD88270`, `0x6FD882B0`, `0x6FD88640`, `0x6FD881A0`, `0x6FD889E0`, `0x6FD88160`, `0x6FD88550` | `STATLIST_FindInsertPos`, `STATLIST_FindStatIndex` (`dwKey = (statId << 16) + layer`), `STATLIST_InsertStatSlot` (`+4` grow), `STATLIST_RemoveStatSlot` (`-4` shrink when `cap - count > 8`), `STATLIST_AddFullStatDelta` (`bKeepZero` `FullStats` write), `STATLIST_FindModStatInsertPos`, `STATLIST_RecordModStat` | `STATLIST_FindInsertPos113c`, `STATLIST_FindStatIndex113c`, `insertStatSlot`, `removeStatSlot`, `addFullStatDelta`, `STATLIST_FindModStatInsertPos113c`, `STATLIST_RecordModStat113c` `src/d2kern-113c/common/statlist.ts` | **diff-verified** (`kern-10k-diff.test.ts` + `route2-replay-setevent.test.ts`) |
| D2Common #11044 `0x6FD87470`, #10449 `0x6FD96330`, `0x6FD88CD0`, `0x6FD89530`, `0x6FD89CE0`, `0x6FD89F70`, `0x6FD88A80`, #10973 `0x6FD88B70`, `0x6FD88B00`, #10587 `0x6FD88C20`, #10261 `0x6FD8A280`, #10887 `0x6FD8A740`, #10188 `0x6FD8A7B0`, #10807 `0x6FD8A7D0`, #11111 `0x6FD8A5F0`, `0x6FD8A3B0` | `ENVIRONMENT_GetTimeOfDayAndAngle`, `ITEMS_CalcByTimeStat`, `STATLIST_SumDirectAndSubLists`, `EvalStatWithOps` (`op 1..13`), `STATLIST_RecomputeExStat` (`0x6FD89DEA` carrier suppression + `wBaseDepStats`), `STATLIST_PropagateDelta`, `fMin` clamp getters/setters, `STATLIST_SetStatIfListIsValid` (`#10188`), sub-list merge/unlink | `ENVIRONMENT_GetTimeOfDayAndAngle113c`, `ITEMS_CalcByTimeStat113c`, `STATLIST_SumDirectAndSubLists113c`, `EvalStatWithOps113c`, `STATLIST_RecomputeExStat113c`, `STATLIST_PropagateDelta113c`, `STATLIST_GetUnitStat113c`, `STATLIST_GetUnitBaseStat113c`, `STATLIST_SetStat113c`, `STATLIST_SetUnitStat113c`, `STATLIST_MergeStatLists113c`, `STATLIST_UnlinkSubList113c`, `STATLIST_RemoveSubList113c` `src/d2kern-113c/common/statlist.ts` | **diff-verified** (`kern-10k-diff.test.ts` + `route2-replay-setevent.test.ts` `80` live `fnrec` snapshots) |
| D2Common #10494 `0x6FD83CD0`, `0x6FD83C20`, `0x6FD88730`, `0x6FD84510`, `0x6FD84450` | `STATES_CheckState` (`0..184`, `185` states, unit types `{0,1,3}`), `STATES_CheckStateMaskOnUnit`, `STATES_ToggleState` (`unit+0x5C` `pStatListEx == 0` or `!(dwFlags & 0x80000000)` early return, `pStateFlags` `+0x58` `uint32[6]` active + `uint32[6]` dirty/gfx), `STATES_ToggleGfxStateFlag`, `STATES_ClearGfxStateFlag` | `STATES_CheckState113c`, `STATES_CheckStateMaskOnUnit113c`, `STATES_ToggleState113c`, `STATES_ToggleGfxStateFlag113c`, `STATES_ClearGfxStateFlag113c` `src/d2kern-113c/common/statlist.ts` | **diff-verified** (`kern-10k-diff.test.ts` `2,000` DLL sequences + `route2-replay-setevent.test.ts` `39` live `fnrec` snapshots) |
| D2Common #11153 `0x6FD7F370`, `0x6FD51050`, `0x6FD51080`, #10899 `0x6FD891F0`, #10935 `0x6FD8B650`, #10366 `0x6FDB63B0`, #10158 `0x6FDB65C0`, #10531 `0x6FDB6800`, #11016 `0x6FDB6700`, #10873 `0x6FD8AFD0` | `UNIT_Alloc` (`0xF4` / `244`B `D2UnitStrc`), `UNITS_GetX`, `UNITS_GetY`, `UNIT_GetAlignment`, `STATLIST_GetUnitAlignment`, `UNITROOM_ClearUpdateQueue`, `UNITROOM_RefreshUnit`, `UNITROOM_AddUnitToRoom` (LIFO `pUnitFirst +0x74`), `UNITROOM_RemoveUnitFromRoom`, `ROOM_RecordMonsterDeath` (`dwDeathRing[0..3]`) | `UNIT_Alloc113c`, `UNITS_GetX113c`, `UNITS_GetY113c`, `UNIT_GetAlignment113c`, `UNITROOM_ClearUpdateQueue113c`, `UNITROOM_RefreshUnit113c`, `UNITROOM_AddUnitToRoom113c`, `UNITROOM_RemoveUnitFromRoom113c` `src/d2kern-113c/common/unit.ts`, `ROOM_RecordMonsterDeath113c` `src/d2kern-113c/game/fallen-ai-113c.ts` | **diff-verified** (`kern-10k-diff.test.ts` `500` `SUNIT_UNITROOM_CALL` records + `kern-fallen-f790-f821.test.ts`) |
| D2Game `0x6FCFF9C0`, `0x6FD00310`, `0x6FD003A0`, `0x6FD002A0`, `0x6FCFFA90` | `SUNIT_GetNewUnitId` (`0xFFFFFFFE -> 1` and `0xFFFFFFFF -> 0` wrap), `SUNIT_InsertServerUnit` (descending `dwUnitId` bucket `& 0x7F`, swapped missile/item offsets `+0x1920`/`+0x1720`), `SUNIT_GetServerUnit`, `SUNIT_RemoveServerUnit`, `SUNIT_IsDeadOrDying` | `SUNIT_GetNewUnitId113c`, `SUNIT_InsertServerUnit113c`, `SUNIT_GetServerUnit113c`, `SUNIT_RemoveServerUnit113c` `src/d2kern-113c/game/game-strc.ts`, `SUNIT_IsDeadOrDying113c` `src/d2kern-113c/game/monster-events.ts` | **diff-verified** (`kern-10k-diff.test.ts` `500` `SUNIT_UNITROOM_CALL` records + `kern-fallen-f790-f821.test.ts`) |
| D2Game `0x6FCAE420`, `0x6FCAE630`, `0x6FCAE540`, `0x6FCAE680`, `0x6FCAE6F0`, `0x6FD02240`, `0x6FCAE810`, `0x6FCAEA80`, `0x6FCAE880`, `0x6FCAE8C0`, `0x6FCAE900`, `0x6FCAE490`, `0x6FCAF070` | 64-slot partitioned `D2TimerStrc` (`0xA20`), `0x7088` chunk pool (`600` nodes), `fFlags & 0x01/0x08` re-entrant delete guard, `MONSTER_SetUninterruptableAndClearAiEvents` (`state 0x36` & `0x5C`), `EVENT_SetPersistentEvent`, `EVENT_SetEvent`, `EVENT_RemoveUnitEvents`, `EVENT_DeleteEventByType` (`nType` `+0x00` & `pfnHandler` `+0x2C`), `EVENT_DeleteEventByArg14` (`nType` `+0x00` & `dwArg14` `+0x14`), `EVENT_GetNextEventFrame`, `EVENT_UpdateTimers` (`2->0->1->3->4`) | `EVENT_AllocChunk113c`, `EVENT_InitTimerQueue113c`, `EVENT_AllocNodeWithGrowth113c`, `EVENT_CreateNodeWithGrowth113c`, `EVENT_FreeNode113c`, `MONSTER_RefreshAiEvent113c`, `EVENT_SetPersistentEventFull113c`, `EVENT_SetEventFull113c`, `EVENT_RemoveUnitEvents113c`, `EVENT_DeleteEventByType113c`, `EVENT_DeleteEventByArg14_113c`, `EVENT_GetNextEventFrame113c`, `EVENT_UpdateTimers113c` `src/d2kern-113c/game/timer-wheel.ts` | **diff-verified** (`eventwheel-113c.d2tv` `45,101` events + `94` `fnrec` + `kern-10k-diff.test.ts` `3,000` sequences) |
| D2Game `0x6FC949A0`, `0x6FC95320`, `0x6FD00750`, `0x6FD00B40`, `0x6FC952E0`, `0x6FC952A0`, `0x6FCBD3B0`, `0x6FC969A0`, D2Common #10348 `0x6FD83920` | `MONSTER_GetModeEntry` (`0x6FD1A498` 21-row table + `0x6FC94A18` jump-table overrides), `MONSTER_ClearStepEvents`, `MONSTER_ClearModeEvents` (2-pass `type 0/1`), `MONSTER_RegisterContinuousModeEvent`, `MONSTER_Event0_ModeStep`, `MONSTER_Event1_ModeEnd`, `AI_RunMonsterAI`, `MONSTER_DispatchEvent` (`0..14`), `UNITS_ChangeAnimMode` | `MONSTER_GetModeEntry113c`, `MONSTER_ClearStepEvents113c`, `MONSTER_ClearModeEvents113c`, `MONSTER_RegisterContinuousModeEvent113c`, `MONSTER_Event0_ModeStep113c`, `MONSTER_Event1_ModeEnd113c`, `AI_RunMonsterAI113c`, `MONSTER_DispatchEvent113c`, `UNITS_ChangeAnimMode113c` `src/d2kern-113c/game/monster-events.ts` | **diff-verified** (`route2-replay-setevent.test.ts` `75` live `fnrec` snapshots + `kern-fallen-f790-f821.test.ts`) |
| D2Game `0x6FCD08F0`, `0x6FD122C0`, `0x6FC95E10`, `0x6FC94F90`, `0x6FD12540`, `0x6FD12D80`, `0x6FCA3130`, `0x6FC96BF0`, `0x6FD01930`, `0x6FC97010`, `0x6FC96270`, `0x6FC96040`, `0x6FCFDE90`, `0x6FC99B10`, `0x6FC99A60`, `0x6FCFF7B0`, `0x6FC987C0`, `0x6FC4E050` | `UNITS_GetDistanceToCoordinates`, `AI_Stall`, `MONSTER_StartMode`, `MONSTER_StartMove`, `AI_ApproachTarget`, `AI_FleeFrom`, `AiFallen`, `MONSTER_EndToAiOrNeutral` (`0x6FD2F14C` inline AI), `MONSTER_StepPath`, `MONSTER_StepWalk`, `MONSTER_StartDeath` (`DT = 0`), `MONSTER_EndDeath` (`DT 0 -> DD 12`), `SUNITDMG_CheckToHit`, `PLAYER_Event3_RegenTick`, `PLAYER_Event11_PeriodicTick`, `SUNIT_ScheduleModeAnimEvents`, `PLAYER_StartModeAttackWithTarget`, `GAME_UpdateGameFrame` | `MONSTER_StartMode113c`, `MONSTER_StartDeath113c`, `MONSTER_EndDeath113c`, `MONSTER_EndToAiOrNeutral113c`, `MONSTER_StepPath113c`, `MONSTER_StepWalk113c`, `AiFallen113c`, `SUNITDMG_CheckToHit113c`, `stepFallenSliceFrame113c` `src/d2kern-113c/game/fallen-ai-113c.ts` | **diff-verified** (`kern-fallen-f790-f821.test.ts` `40/40` frames `F786..F825`: `ord`, `dmg`, `dwPrecisionX/Y`, `dwVelocity=1600`, `dwDeathRing[0]=12`) |
| — | — | `src/d2kern-113c/` (0 remaining) | **ported** (`0` closure functions remaining in `src/d2kern-113c/`; `100.00%` function-level `diff-verified` in `manifest-113c.json`) |
| D2Net #10003, #10017, #10000, #10016, #10035, #10014, #10015, #10002, #10001, #10009, #10021 (11 IAT slots `0x6FD18B48..0x6FD18B70`) | Complete 11-slot `D2Game.dll -> D2Net.dll` IAT contract + `Fog.#10223` (`0x6FF6EE60`, bit-lengths `0x6FF7F210`) & `Fog.#10156` (`0x6FF5DA60`) | `D2NetPacketSink113c`, `dispatchD2NetIat113c`, `buildFogHuffmanCodes113c` `src/d2kern-113c/net/packet-sink.ts` | **diff-verified** (`tests/oracle/d2net-iat-113c.test.ts` `559`-packet real-DLL `Fog.#10223` + `D2Net.#10002` verification and `778` `--test-huffman` vectors; external DLL IAT boundary) |

