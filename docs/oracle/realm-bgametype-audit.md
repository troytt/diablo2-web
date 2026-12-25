# D2Game.dll `bGameType` (`pGame + 0x6A`) Complete 45-Site Audit Ledger

Exhaustive audit of every instruction in unmodified Diablo II: Lord of Destruction v1.13c
`D2Game.dll` that reads or writes `D2GameStrc.bGameType` (`pGame + 0x6A`).

- `0`: Closed Battle.net Realm (`D2Game.#10044` / `D2GSNewEmptyGame`)
- `1`: Open Battle.net / TCP-IP host
- `2`: Open Battle.net / TCP-IP secondary
- `3`: Single-Player

**Summary counts (19 + 3 + 9 + 13 + 1 = 45 total sites, 0 unclassified):**

| Category | Count | Predicate | Verification Status |
|---|---:|---|---|
| A. Non-Ladder Realm Branches | 19 | `bGameType == 0 && bLadder == 0` | **19/19** real-DLL recorded (native Hell `0x00102004`, stock 1.13c, no `d2server.ini`) & TS-replayed with VA-trace + branch sensitivity |
| B. Realm-Only Branches | 3 | `bGameType == 0` | **3/3** verified (`0x6FC4DCE8` in Phase 1; `0x6FCEFE75` & `0x6FC579BC` in Phase 2 real-DLL probe + TS replay) |
| C. Open-Multiplayer-Only Save Transport | 9 | `bGameType == 1 \|\| 2` (or `== 1`) | Not taken in closed realm; realm side verified in Phase 1 (`S2C 0xB3` never sent; server DB callbacks used) |
| D. Single-Player-Only Branches | 13 | `bGameType == 3` | Realm takes the multiplayer (`!= 3`) side, matching open multiplayer semantics |
| E. Write Site | 1 | `mov byte ptr [ebx+0x6a], cl` | Only executed by SP/TCP-IP creation (`C2S 0x67`), never closed realm (`#10044` zero-initializes `+0x6A = 0`) |

---

## Key Empirical Findings from Stock 1.13c Real-DLL Recording

1. **`MonLvl.bin` (`111` rows, `0..110`) stock non-ladder vs ladder column diffs (`[Normal, NM, Hell]`):**
   - `AC` vs `L-AC`: `[0, 109, 109]` rows differ (e.g. row 85: `1403` vs `1651` in Hell, `949` vs `1116` in NM).
   - `HP` vs `L-HP`: `[0, 0, 109]` rows differ (e.g. row 85: `4637` vs `6182` in Hell, +33%).
   - `TH` vs `L-TH`: `[0, 0, 0]` rows differ in stock 1.13c (row 85 Hell: `3408` vs `3408`).
   - `DM` vs `L-DM`: `[0, 0, 0]` rows differ in stock 1.13c (row 85 Hell: `96` vs `96`).
   - `XP` vs `L-XP`: `[0, 0, 0]` rows differ in stock 1.13c (row 85 Hell: `51195` vs `51195`).
   - For the 9 sites that read only `DM`/`L-DM` (and `TH`/`L-TH`), `tests/fixtures/oracle/realm/nonladder-branches.json` records **both** unmodified stock `MonLvl[85]` outputs **and** a transient sentinel column check (`L-DM(H)=192`, `L-TH(H)=5112`, restored immediately) on the real DLL to prove genuine column-selection branch sensitivity.
2. **`UniqueItems.bin` `version < 100` ladder bit:** Stock 1.13c has `0` enabled rows with `version < 100 && (flags & 0x08)`. Site `0x6FC2F4B0` records both unmodified stock `wFormat = 0` (`hax` -> `ret=1, fileIndex=0`) and a transient `flags |= 0x08` check (`NL: ret=0, fileIndex=-1` vs `Ladder: ret=1, fileIndex=0`). Site `0x6FC2F582` (`wFormat = 0x65`) exercises a 100% stock ladder-only unique (`7sm`, index `290`).
3. **Related `bLadder` (`pGame + 0x74`)-only sites (no `bGameType` check):**
   - `D2Game:0x6FC9649A` (Bone Fetish `baseId == 0xD4` death explosion): passes `pGame+0x74` directly to `DATATBLS_CalculateMonsterStatsByLevel` without checking `pGame+0x6A`. Confirmed in TS (`k2-real-s2c-combat-113c.ts`).
   - `D2Game:0x6FCF4C76` (inside `0x6FCF4A70` `ITEMS_InsertFillerIntoSocketedItem`, Runeword completion): allows `Runes.txt` `server`/ladder-only runewords (`+0x81 != 0`, checked at `0x6FCF4C68`) strictly when `pGame+0x74 != 0`. Confirmed in TS (`k2-w6b6-113c.ts`).
4. **TS Kernel Bugs Discovered & Fixed in Phase 2 Class-of-Bug Sweep:**
   - `src/server/game/boot-init-gap-a-113c.ts` (`MONSTER_ApplyElementalDamageAndResistStats113c`, `D2Game:0x6FC972B7`): erroneously ORed `|| dwExpansion !== 0` into `bIsExpansion`, forcing ladder `MonLvl` columns in Expansion Non-Ladder realm games (`bGameType=0, bLadder=0, bExpansion=1`). Removed.
   - `src/server/game/k2-real-s2c-combat-113c.ts` (`setMonsterAttackStatsForModeK2`, 4 `aidel` fallback sites incl. `MONSTER_EndToAiOrNeutral113c`, and `rollMonsterDeathDropSeedOnlyK2`): removed bogus `|| dwExpansion !== 0` / `|| bExpansion !== 0` ORs so fallback monster attack stats and `aidel` difficulty selection strictly match `bGameType !== 0 || bLadder !== 0` (with `aidel <= 0` defaulting to `15`), and fixed `rollMonsterDeathDropSeedOnlyK2` to read `D2GameStrc.bExpansion` alone (dropping `u16(pGame+0x6a) === 3`).
   - `src/server/game/combat-a1c-113c.ts` (`getEffectiveDiff113c`) & `src/server/game/replay-kernel-113c.ts` (`pScratchGame`): read `nDifficulty` directly for TC difficulty without gating on `bGameType`/`bLadder`/`bExpansion` (fixes Classic Non-Ladder NM/Hell), and propagate `pGame+0x74` (`bLadder`) onto `pScratchGame`.
   - `src/server/game/regpop-spawn-113c.ts` (`MONSTER_InitStats113c`, `D2Game:0x6FCCFEE4..0x6FCCFF0B`): removed spurious `&& pRoom !== 0` guard before `DUNGEON_GetLevelIdFromRoom113c` -> `DATATBLS_GetLevelMonsterLevel113c`, matching unmodified `D2Game.dll` (where `pRoom == NULL` resolves to levelId `0` -> `mlvl = 1`).

---

## A. 19 Non-Ladder Realm Branches (`bGameType == 0 && bLadder == 0`)

| # | Site VA | Function VA | D2Game Function | TS File & Symbol | Non-Ladder Realm Behavior (`gt=0, lad=0`) | Oracle Proof (`nonladder-branches.json`) |
|---:|---|---|---|---|---|---|
| 1 | `0x6FC2F4B0` | `0x6FC2F370` | `ITEMS_SelectAndApplyUniqueItemMods` | `src/server/game/k2-w4b1-113c.ts::ITEMS_SelectAndApplyUniqueItemMods_6FC2F370_113c` | `wFormat == 0` loop skips `UniqueItems` rows with `flags & 0x08` (ladder) | Stock + transient bit-3: NL `(0,-1)` vs Ladder `(1,0)` |
| 2 | `0x6FC2F582` | `0x6FC2F370` | `ITEMS_SelectAndApplyUniqueItemMods` | `src/server/game/k2-w4b1-113c.ts::ITEMS_SelectAndApplyUniqueItemMods_6FC2F370_113c` | `wFormat != 0` (`0x65`) weighted unique roll excludes ladder-only uniques | Stock `7sm` (#290): NL `(0,-1)` vs Ladder `(1,290)` |
| 3 | `0x6FC42054` | `0x6FC41FE0` | `MONUMOD_ApplyElementalDamageBonus` | `src/server/game/k2-w3b2-113c.ts::MONUMOD_ApplyElementalDamageBonus_6FC41FE0_113c` | Reads `MonLvl.DM[diff]` (col `18+diff`) instead of `L-DM[diff]` (col `21+diff`) | Stock + sentinel `L-DM(H)=192`: NL `63..96` vs Ladder `126..192` |
| 4 | `0x6FC4220F` | `0x6FC421D0` | `MONUMOD_ApplyPoisonEnchantedStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyPoisonEnchantedStats_6FC421D0_113c` | Reads `MonLvl.DM[diff]` for stats `0x3E/0x3F` (`<< 8`) | Stock + sentinel: NL `7936..12288` vs Ladder `16128..24576` |
| 5 | `0x6FC42369` | `0x6FC42320` | `MONUMOD_ApplyColdEnchantedStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyColdEnchantedStats_6FC42320_113c` | Reads `MonLvl.DM[diff]` for stats `0x39/0x3A/0x3B` | Stock + sentinel: NL `31..48` vs Ladder `63..96` |
| 6 | `0x6FC424D9` | `0x6FC42490` | `MONUMOD_ApplyColdDamageAndLengthStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyColdDamageAndLengthStats_6FC42490_113c` | Reads `MonLvl.DM[diff]` for stats `0x36/0x37/0x38` | Stock + sentinel: NL `31..48` vs Ladder `63..96` |
| 7 | `0x6FC4263F` | `0x6FC42600` | `MONUMOD_ApplyLightningEnchantedStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyLightningEnchantedStats_6FC42600_113c` | Reads `MonLvl.DM[diff]` for stats `0x32/0x33` | Stock + sentinel: NL `31..48` vs Ladder `63..96` |
| 8 | `0x6FC4277F` | `0x6FC42740` | `MONUMOD_ApplyFireEnchantedStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyFireEnchantedStats_6FC42740_113c` | Reads `MonLvl.DM[diff]` for stats `0x30/0x31` | Stock + sentinel: NL `31..48` vs Ladder `63..96` |
| 9 | `0x6FC438BE` | `0x6FC43850` | `MONUMOD_ApplyChampionGhostlyStats` | `src/server/game/k2-w4b1-113c.ts::MONUMOD_ApplyChampionGhostlyStats_6FC43850_113c` | Reads `MonLvl.DM[diff]` (after `0x6FC42DA0` decrements `mlvl` by 1) for stats `0x36/0x37` | Stock + sentinel on effective row 85 (`mlvl=86->85`): NL `31..48` vs Ladder `63..96` |
| 10 | `0x6FC45822` | `0x6FC457D0` | `MONSTER_OnDeathSuicideMinionExplosion` | `src/server/game/k2-w7b1-113c.ts::MONSTER_OnDeathSuicideMinionExplosion_6FC457D0_113c` | Passes `bLadder=0` (`flags=8`, A1 DM) to `DATATBLS_CalculateMonsterStatsByLevel` | Stock + sentinel (cid 461): NL `25088` vs Ladder `61952` |
| 11 | `0x6FC46755` | `0x6FC466B0` | `MONSTER_OnDeathCorpseExplosionScaledByMonLvl` | `src/server/game/k2-w7b1-113c.ts::MONSTER_OnDeathCorpseExplosionScaledByMonLvl_6FC466B0_113c` | Passes `bLadder=0` (`flags=1`, HP) to `DATATBLS_CalculateMonsterStatsByLevel` | Stock (cid 0, lvl 85): NL `6464` vs Ladder `6784` |
| 12 | `0x6FC6E33B` | `0x6FC6E2A0` | `SKILLS_ApplySummonLevelAcAndToHit` | `src/server/game/k2-laneL-0x6fc6-w1-113c.ts::SKILLS_ApplySummonLevelAcAndToHit_6FC6E2A0_113c` | Reads `MonLvl.AC[diff]` / `TH[diff]` instead of `L-AC` / `L-TH` | Stock (lvl 85): NL `ac=1403` vs Ladder `ac=1651` |
| 13 | `0x6FC6F584` | `0x6FC6F4D0` | `SKILLS_SrvDo_CorpseExplosion` | `src/server/game/k2-w3b4-113c.ts::SKILLS_SrvDo_CorpseExplosion_6FC6F4D0_113c` | Passes `bLadder=0` (`flags=1`, HP) for corpse base max HP | Stock (skill 74 slvl 1): NL `594800` vs Ladder `795800` |
| 14 | `0x6FC713F2` | `0x6FC71340` | `SKILLS_SrvDo_MonsterConvert` (Revive) | `src/server/game/k2-w12b1-113c.ts::SKILLS_SrvDo_MonsterConvert_6FC71340_113c` | Passes `bLadder=0` (`flags=1`, HP) for revived monster base HP | Stock (skill 95 slvl 1): NL `3448896` vs Ladder `4541128` |
| 15 | `0x6FC93059` | `0x6FC92FC0` | `CUBE_TransmuteHoradricCubeItems` | `src/server/game/k2-w14b1-113c.ts::CUBE_TransmuteHoradricCubeItems_6FC92FC0_113c` | Skips `CubeMain` recipes with `ladder (+0x01) != 0` | Stock (`3×r14 + gcg`): NL `0` matches vs Ladder recipe `104` -> `r15` |
| 16 | `0x6FC94ED3` | `0x6FC94E60` | `MONSTER_StartNeutral` | `src/server/game/monster-events.ts::MONSTER_StartNeutral113c` | Uses `MonStats.aidel[0]` (Normal) instead of `aidel[diff]` | Stock (cid 0, Hell): NL `15` frames vs Ladder `13` frames |
| 17 | `0x6FC972B7` | `0x6FC97240` | `MONSTER_ApplyElementalDamageAndResistStats` | `src/server/game/boot-init-gap-a-113c.ts::MONSTER_ApplyElementalDamageAndResistStats113c` | Passes `bLadder=0` (NEVER ORs `bExpansion`) to `CalculateMonsterStatsByLevel` for A1/A2/S1 & El1..El3 | Stock + sentinel (cid 73, mode 4): NL `[4600,57,76,57,67]` vs Ladder `[6901,115,153,115,134]` (**bug fixed**) |
| 18 | `0x6FCCFFFB` | `0x6FCCFDB0` | `MONSTER_InitStats` | `src/server/game/regpop-spawn-113c.ts::MONSTER_InitStats113c` | Passes `bLadder=0` (`flags=7`, HP/AC/XP) on monster stat initialization | Stock (`pRoom=NULL`, Hell, cid 0, lvl 1): NL `hp=156160, ac=147` vs Ladder `hp=198912, ac=173` (**`pRoom !== 0` bug fixed**) |
| 19 | `0x6FCFBE41` | `0x6FCFBD90` | `SUNITDMG_OnStunOrFreezeEndNeutralCallback` | `src/server/game/k2-w5b7-113c.ts::SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c` | Uses `MonStats.aidel[0]` (Normal) instead of `aidel[diff]` when stun/freeze ends | Stock (cid 0, Hell, state 55): NL `15` frames vs Ladder `13` frames |

---

## B. 3 Realm-Only Branches (`bGameType == 0`)

| # | Site VA | Function VA | D2Game Function | TS File & Symbol | Realm Behavior (`bGameType == 0`) | Verification Evidence |
|---:|---|---|---|---|---|---|
| 20 | `0x6FC4DCE8` | `0x6FC4DC70` | `CLIENTS_DisconnectAndSaveClientById` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c` | Skips global `SaveAllClientCharactersInGame` loop when `bCloseAll == 0 && bGameType == 0`; saves via `0x6FC6B7F0` server callback path | Phase 1 fixtures (`leave-modified`, `leave-unchanged`, `kick-player`) |
| 21 | `0x6FC579BC` | `0x6FC579A0` | `GAME_GetEffectivePlayerCount` | `src/server/game/regpop-spawn-113c.ts::GAME_GetEffectivePlayerCount113c` | Ignores `/players N` global (`[0x6FD31C1C]`); strictly counts living players | Phase 2 fixture: with `[0x6FD31C1C]=8` & 1 player, Realm `1` vs SP `8` |
| 22 | `0x6FCEFE75` | `0x6FCEFE40` | `PLAYER_TeleportToCoordsWithRateLimitDelay` | `src/server/game/k2-w11b1-113c.ts::PLAYER_TeleportToCoordsWithRateLimitDelay_6FCEFE40_113c` | When 5 recent actions occurred within `0x8CA` frames, rolls `pPlayer->tSeed % 100` against `0x6FD1B170` (`50%->1500, 25%->3000, 25%->4500` frames) instead of fixed `125` (`0x7D`) | Phase 2 fixture: Realm `3000` frames + stepped seed vs SP `125` frames + untouched seed |

---

## C. 9 Open-Multiplayer-Only Save Transport Sites (`bGameType == 1 || 2`)

None of these branches are taken when `bGameType == 0` (closed realm persists characters via engine DB callbacks `+0x0C`/`+0x38`, never client-held `S2C 0xB3` chunk streams).

| # | Site VA | Function VA | D2Game Function | TS File & Symbol | Disassembly Predicate & Realm Side (`bGameType == 0`) | Evidence |
|---:|---|---|---|---|---|---|
| 23 | `0x6FC4C47D` | `0x6FC4C2D0` | `GAME_CreateSinglePlayerOrTcpIpGame` | `src/server/game/k2-w8b1-113c.ts::GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c` | `cmp [ebx+0x6a], 1`: guards `0x6FC69580` (`CLIENTS_SetClientFlag20`, sets host flag `0x20` on `pClient+0x3D4`); `0x6FCBBE40` (`PARTY_AllocPartyControl`) runs unconditionally; skipped in realm (uses `#10044`) | Disasm + Phase 1 `#10044` empty realm creation |
| 24 | `0x6FC4D559` | `0x6FC4D500` | `CLIENTS_FlushPositionsSaveAndPacketQueue` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_FlushPositionsSaveAndPacketQueue_6FC4D500_113c` | `al == 1 \|\| al == 2`: pump `S2C 0xB3` client save chunks; skipped in realm | Disasm + Phase 1 S2C parity (zero `0xB3`) |
| 25 | `0x6FC4D62F` | `0x6FC4D500` | `CLIENTS_FlushPositionsSaveAndPacketQueue` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_FlushPositionsSaveAndPacketQueue_6FC4D500_113c` | `al == 1 \|\| al == 2`: caps Open MP flush loop to 3 `D2Net.#10002` buffers (`nSentCount >= 3` -> `break`); uncapped in closed realm | Disasm + Phase 1 leave/kick parity |
| 26 | `0x6FC4D790` | `0x6FC4D790` | `CLIENTS_DrainAllPendingSaveChunks` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_DrainAllPendingSaveChunks_6FC4D790_113c` | `al == 1 \|\| al == 2`: drain `S2C 0xB3` ring; immediate no-op in realm | Disasm + Phase 1 `end-all-games` |
| 27 | `0x6FC4DE07` | `0x6FC4DC70` | `CLIENTS_DisconnectAndSaveClientById` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c` | `al == 1 \|\| al == 2`: sleep `100ms` draining open save stream; skipped in realm | Disasm + Phase 1 disconnect parity |
| 28 | `0x6FC4DE33` | `0x6FC4DE30` | `CLIENTS_SaveAndDrainAllSinglePlayerClients` | `src/server/game/k2-w16b1-113c.ts::CLIENTS_SaveAndDrainAllSinglePlayerClients_6FC4DE30_113c` | `al == 1 \|\| al == 2`: open client save-chunk drain; skipped in realm | Disasm + Phase 1 `end-all-games` |
| 29 | `0x6FC7437A` | `0x6FC74320` | `PLAYERSAVE_SavePlayerCharacter` | `src/server/game/k2-w9b1-113c.ts::PLAYERSAVE_SavePlayerCharacter_6FC74320_113c` | `al == 1 \|\| al == 2`: serialize to client `S2C 0xB3` vs realm `0x6FC74000` (`+0x0C`/`+0x38`) | Phase 1 `leave-modified`, `leave-unchanged`, `hardcore-death-save` |
| 30 | `0x6FC76220` | `0x6FC761A0` | `PLAYERSAVE_PostLoadInit` (unmanifested) | Host bridge `deliverRealmCharacter()` / `C2S 0x6B` loader | `al == 1 \|\| al == 2`: invokes `0x6FC69630` (`CLIENTS_FreeSaveDataBuffer`); skipped in closed realm to retain cached save bytes (`pClient+0x17C/+0x180`) for `SaveUnchanged (+0x38)` comparison in `0x6FC74000` | Disasm + Phase 1 `leave-unchanged` |
| 31 | `0x6FC76442` | `0x6FC76430` | `PLAYERSAVE_DispatchLoadSave` (unmanifested) | Host bridge `deliverRealmCharacter()` / `C2S 0x6B` loader | `al == 1 \|\| al == 2` or `[0x6FD31C3C] != 0`: skips local disk `.d2s` load, uses server-supplied buffer | Disasm + Phase 1 `C2S 0x68 -> #10035 -> 0x6B` |

---

## D. 13 Single-Player-Only Branches (`bGameType == 3`)

In closed realm (`bGameType == 0`), all 13 instructions take the `!= 3` (multiplayer) side, matching open multiplayer behavior.

| # | Site VA | Function VA | D2Game Function | TS File & Symbol | Disassembly Predicate & Realm Side (`!= 3`) | Evidence |
|---:|---|---|---|---|---|---|
| 32 | `0x6FC55F09` | `0x6FC55EF0` | `QUESTS_OnMonsterKill` | `src/server/game/a1c-post150-f786-f1040-113c.ts::QUESTS_OnMonsterKill113c` | `== 3`: falls back to sole SP client when `killer == NULL`; realm skips fallback | Disasm + TS `u8(game+0x6a) === 3` |
| 33 | `0x6FC5822E` | `0x6FC58180` | `PLAYER_ApplyDeathGoldPenaltyAndDrop` | `src/server/game/k2-w4b4-113c.ts::PLAYER_ApplyDeathGoldPenaltyAndDrop_6FC58180_113c` | `== 3`: SP gold drop clamp differs from MP; realm takes MP drop rule | Disasm + TS `u8(game+0x6a)` check |
| 34 | `0x6FC75621` | `0x6FC75320` | `PLAYERSAVE_LoadLegacyPre109D2s` (unmanifested) | N/A (1.13c realm rejects non-`0x60` saves) | `== 3 && seedFixed == 0`: restores SP map seed `[esi+0x7c]` from legacy save; realm keeps server seed | Disasm (`cmp [esi+0x6a], 3`) |
| 35 | `0x6FC7A168` | `0x6FC7A160` | `ACT5Q2_HasNearbySoldierPrisonDoorInMode12` | `src/server/game/k2-w3b5-113c.ts::ACT5Q2_HasNearbySoldierPrisonDoorInMode12_6FC7A160_113c` | `== 3`: inspects sole SP client's quest flag; realm iterates MP quest state | Disasm + TS `u8(game+0x6a) === 3` |
| 36 | `0x6FC7F9A5` | `0x6FC7F5E0` | `ACT5Q3_OnMalahOrAnyaScrollCallback` | `src/server/game/k2-w14b1-113c.ts::ACT5Q3_OnMalahOrAnyaScrollCallback_6FC7F5E0_113c` | `== 3`: bypasses `nPlayerLvl > 65` check for Hell Anya item tier; realm enforces `> 65` | Disasm + TS `u8(pArgGame+0x6a) === 3` |
| 37 | `0x6FC7F9B7` | `0x6FC7F5E0` | `ACT5Q3_OnMalahOrAnyaScrollCallback` | `src/server/game/k2-w14b1-113c.ts::ACT5Q3_OnMalahOrAnyaScrollCallback_6FC7F5E0_113c` | `== 3`: bypasses `nPlayerLvl > 45` check for NM Anya item tier; realm enforces `> 45` | Disasm + TS `u8(pArgGame+0x6a) === 3` |
| 38 | `0x6FCB0566` | `0x6FCB0560` | `NPCS_UpdateTownVendorSlotsOnPlayerLeave` | `src/server/game/k2-w4b5-113c.ts::NPCS_UpdateTownVendorSlotsOnPlayerLeave_6FCB0560_113c` | `== 3`: skips vendor refresh/cleanup on player leave; realm refreshes vendor slots | Disasm + TS `if (u8(pGame+0x6a) === 3) return` |
| 39 | `0x6FCE19D4` | `0x6FCE1990` | `ACT2Q6_UpdateDurielQuestStateFromPortalFlag` | `src/server/game/k2-w5b4-113c.ts::ACT2Q6_UpdateDurielQuestStateFromPortalFlag_6FCE1990_113c` | `== 3`: sets quest log state `8` directly; realm takes MP branch | Disasm + TS `u8(pQuestGame+0x6a) === 3` |
| 40 | `0x6FD03DDE` | `0x6FD03CE0` | `ACT3Q1_GoldenBirdStatusFilter` | `src/server/game/k2-w5b8-113c.ts::ACT3Q1_GoldenBirdStatusFilter_6FD03CE0_113c` | `setne al; add al, 6`: SP -> `6`, realm/MP -> `7` | Disasm + TS `!== 3 ? 7 : 6` |
| 41 | `0x6FD04644` | `0x6FD045B0` | `ACT3Q2_GidbinnStatusFilter` | `src/server/game/k2-w5b8-113c.ts::ACT3Q2_GidbinnStatusFilter_6FD045B0_113c` | `sete cl; add cl, 7`: SP -> `8`, realm/MP -> `7` | Disasm + TS `=== 3 ? 8 : 7` |
| 42 | `0x6FD0680A` | `0x6FD067C0` | `ACT3Q3_KhalimsWillStatusFilter` (unmanifested) | Covered by K4 quest sync (MP default `7`) | `setne dl; add edx, 6`: SP -> `6`, realm/MP -> `7` | Disasm (`cmp bl, 3; setne dl; add edx, 6`) |
| 43 | `0x6FD06F0D` | `0x6FD06E00` | `ACT3Q4_StatusFilter` | `src/server/game/k2-w5b9-113c.ts::ACT3Q4_StatusFilter_6FD06E00_113c` | `setne dl; add dl, 8`: SP -> `8`, realm/MP -> `9` | Disasm + TS `!== 3 ? 9 : 8` |
| 44 | `0x6FD0D3AC` | `0x6FD0D250` | `PLAYERSAVE_LoadV96D2s` (unmanifested) | Host bridge `createEmptyRealmGame` / `deliverRealmCharacter` | `== 3 && seedFixed == 0`: copies `.d2s` header `+0xAB` map seed into `pGame+0x7C`; realm always keeps server-generated `initSeed` | Disasm + Phase 1 (`initSeed` untouched by char load) |

---

## E. 1 Write Site

| # | Site VA | Function VA | D2Game Function | TS File & Symbol | Behavior | Evidence |
|---:|---|---|---|---|---|---|
| 45 | `0x6FC4C3BD` | `0x6FC4C2D0` | `GAME_CreateSinglePlayerOrTcpIpGame` | `src/server/game/k2-w8b1-113c.ts::GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c` | `mov byte ptr [ebx+0x6a], cl`: writes `bGameType` (`1..3`) for SP/TCP-IP games (`C2S 0x67`); closed-realm `#10044` leaves `pGame+0x6A = 0` | Disasm + Phase 1 `D2GameStrc` dump (`bGameType=0`) |
