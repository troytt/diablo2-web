# Issue #2030 Real-DLL Vector Deepening Ledger (Phase 4B)

Frozen baseline commit: `5925dcd4901fbef9a5324599991dd754de2a34ce` (`manifest-113c.json`: 3,331 D2Game, 1,479 D2Common).
This ledger tracks before/after real-DLL vector counts (`mem_delta` output-diversity audit) for every scenario-uncovered function with `size >= 500` bytes frozen at baseline `5925dcd4`, plus the 10 `#2030`-named degenerate functions.

## Summary Metrics (Baseline Before vs Phase 4B After)

| Metric | Value |
| --- | --- |
| Frozen D2Game `>= 500B` scenario-uncovered list | 105 / 105 |
| Deepened in frozen 105-VA list (strictly more distinct non-assert cases than baseline, `>= 2`, zero degenerate flags) | 105 / 105 |
| Deepened `>= 1,000B` functions in frozen 105-VA list | 22 / 22 |
| Flagged rows in frozen 105-VA list (before: 21 / 105 -> after) | 0 / 105 flagged |
| `#2030`-named degenerate functions remediated (3 all-fog-assert + 7 raw-identical) | 10 / 10 |
| Global D2Game `all-fog-assert` functions (before: 3 -> after) | 0 |
| Frozen D2Common `>= 500B` scenario-uncovered list (K1 real-DLL vector evidence) | 16 / 16 |
| Wired K6 real-DLL vector suites | 38 |

## Table 1 — Issue #2030 Named Degenerate Vectors (10 VAs)

| VA | Name | Size | Role | Before (cases/ok/out/raw/assert) | After (cases/ok/out/raw/assert) | Closed | Suites |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| `0x6FC89C00` | `OBJ_RestoreUnitLifeAndManaToMax_6FC89C00` | 91 | `issue_2030_degenerate_7_ident` | 3/3/3/1/0 | 6/6/6/4/0 | yes | `k6-depth1,k6-w2` |
| `0x6FC8B930` | `OBJECTS_LinkHellPortalToDestinationLevel_6FC8B930` | 116 | `issue_2030_degenerate_3_all_fog_assert` | 3/0/0/0/3 | 6/3/3/3/3 | yes | `k6-depth1,k6-w14` |
| `0x6FC8BB60` | `OBJ_OperateFn_CowAndSpecialPortal_6FC8BB60` | 330 | `issue_2030_degenerate_3_all_fog_assert` | 4/0/0/0/4 | 7/3/3/3/4 | yes | `k6-depth1,k6-w13` |
| `0x6FCB3990` | `SKILLS_SpawnScatteredProjectilesAtTarget_6FCB3990` | 545 | `issue_2030_degenerate_7_ident` | 3/3/2/1/0 | 6/6/5/4/0 | yes | `k6-depth1,k6-p10` |
| `0x6FCB8BA0` | `SKILLS_SrvDo_ApplyClawsOfThunderOrElementalCombo_6FCB8BA0` | 647 | `issue_2030_degenerate_7_ident` | 3/3/2/1/0 | 7/7/6/5/0 | yes | `k6-depth1,k6-p10` |
| `0x6FCBFC00` | `SKILLS_ValidateSkillTargetAlignment113c` | 244 | `issue_2030_degenerate_7_ident` | 3/3/2/1/0 | 8/8/2/6/0 | yes | `k6-depth1,k6-p10` |
| `0x6FCC3980` | `MONAI_ClearAiControlParam0_6FCC3980` | 16 | `issue_2030_degenerate_7_ident` | 2/2/2/1/0 | 5/5/5/4/0 | yes | `k6-depth1,k6-w2` |
| `0x6FCC3990` | `MONAI_InitAiControlDefaultParams_6FCC3990` | 30 | `issue_2030_degenerate_7_ident` | 2/2/1/1/0 | 5/5/4/4/0 | yes | `k6-depth1,k6-w2` |
| `0x6FCDAD40` | `ACT4Q2_InitQuestData_6FCDAD40` | 245 | `issue_2030_degenerate_7_ident` | 3/3/3/1/0 | 7/7/7/5/0 | yes | `k6-depth1,k6-fix2` |
| `0x6FD01C00` | `DUNGEON_ExecuteRoomTileWarpTransition_6FD01C00` | 397 | `issue_2030_degenerate_3_all_fog_assert` | 3/0/0/0/3 | 6/3/3/3/3 | yes | `k6-depth1,k6-w10` |

## Table 2 — Frozen D2Common >= 500B Scenario-Uncovered List (16 VAs)

| VA | Name | Size | Subsystem | K6 Cases (Before/After) | K1 Real-DLL Diff Evidence |
| --- | --- | ---: | --- | --- | --- |
| `0x6FD5AFD0` | `DRLGPRESET_SpawnMapAIPathPresets` | 648 | DRLG | 0/0 | tests/oracle/k1/laneC-B037-drlg-room.test.ts (4 real-DLL vectors; 44 total in tests/fixtures/oracle/k1/b037-vectors.ndjson via k1r2-laneC-it6-emitter.c) |
| `0x6FD60EB0` | `DRLGMAZE_FinalizeAct1JailConnect` | 691 | DRLG | 0/0 | tests/oracle/k1/laneA-I14A-2.test.ts (real-DLL vectors via k1r13-laneA-it14-emitter.c -> i14a-2-vectors.ndjson) |
| `0x6FD64F90` | `DRLGOUTPLACE_LinkAct1Rotating` | 666 | DRLG | 0/0 | tests/oracle/k1/laneC-B022-out-place.test.ts (11 real-DLL vectors via k1r2-laneC-it4-emitter.c) |
| `0x6FD65250` | `DRLGOUTPLACE_LinkAct1FixedSize` | 520 | DRLG | 0/0 | tests/oracle/k1/laneC-B022-out-place.test.ts (11 real-DLL vectors via k1r2-laneC-it4-emitter.c) |
| `0x6FD6E920` | `INVENTORY_InitItemGfxCodeTable` | 780 | Items/Inventory | 0/0 | Real D2Common.dll differential vectors in tests/fixtures/oracle/k1/laneA/b005-gfx-cache-vectors.json replayed in tests/oracle/k1/laneA-B005-gfx-cache.test.ts |
| `0x6FD751C0` | `ITEMS_GetItemColorColormap` | 1588 | Items/Inventory | 0/0 | Real D2Common.dll differential vectors in tests/fixtures/oracle/k1/i13b-1-vectors.ndjson (emitted by tools/oracle/vectors/k1r11-laneB-it13-emitter.c) replayed in tests/oracle/k1/laneB-I13B-1.test.ts |
| `0x6FD79F30` | `ITEMS_EnsureMinimumBaseDamageAndACStats` | 531 | Items/Inventory | 0/0 | 14 real D2Common.dll differential vectors (86 total in tests/fixtures/oracle/k1/b030-vectors.ndjson) replayed in tests/oracle/k1/laneB-B030-items.test.ts |
| `0x6FD92EB0` | `DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect` | 591 | DRLG | 0/0 | Real D2Common.dll differential vectors in tests/fixtures/oracle/k1/i14b-3-vectors.ndjson (emitted by tools/oracle/vectors/k1r13-laneB-it14-emitter.c) replayed in tests/oracle/k1/laneB-I14B-3.test.ts |
| `0x6FD98BD0` | `ITEMMODS_ApplyStateSkillTripletMod` | 669 | Items/Inventory | 0/0 | tests/oracle/k1/laneA-I13A-2.test.ts (real-DLL vectors via k1r11-laneA-it13-emitter.c -> i13a-2-vectors.ndjson) |
| `0x6FD997E0` | `ITEMMODS_ApplyEnhancedDamageProperty` | 780 | Items/Inventory | 0/0 | Real D2Common.dll differential vectors in tests/fixtures/oracle/k1/i12b-1-vectors.ndjson (emitted by tools/oracle/vectors/k1r9-laneB-it12-emitter.c) replayed in tests/oracle/k1/laneB-I12B-1.test.ts |
| `0x6FD99AF0` | `ITEMMODS_ApplyItemModProperty` | 1073 | Items/Inventory | 0/0 | tests/oracle/k1/laneA-I13A-2.test.ts (real-DLL vectors via k1r11-laneA-it13-emitter.c -> i13a-2-vectors.ndjson) |
| `0x6FD99F30` | `ITEMMODS_RemoveItemModProperty` | 1073 | Items/Inventory | 0/0 | tests/oracle/k1/laneA-I13A-2.test.ts (real-DLL vectors via k1r11-laneA-it13-emitter.c -> i13a-2-vectors.ndjson) |
| `0x6FD9CB90` | `COLLISION_FindFreeCoordsNear` | 502 | Path/Collision | 0/0 | tests/oracle/k1/laneC-B066-collision.test.ts (9 real-DLL vectors; 155 total in tests/fixtures/oracle/k1/b066-vectors.ndjson via k1r4-laneC-it9-emitter.c) |
| `0x6FDC08F0` | `PATH_IdaStar_SearchLoop` | 691 | Path/Collision | 0/0 | tests/oracle/k1/laneC-I10C-2.test.ts (6 real-DLL vectors; 79 total in tests/fixtures/oracle/k1/i10c-2-vectors.ndjson via k1r7-laneC-it10-emitter.c) |
| `0x6FDC0BB0` | `PATH_IdaStar_ComputeInRoomBounds` | 646 | Path/Collision | 0/0 | tests/oracle/k1/laneC-I11C-1.test.ts (6 real-DLL vectors; 101 total in tests/fixtures/oracle/k1/i11c-1-vectors.ndjson via k1r8-laneC-it11-emitter.c) |
| `0x6FDD4890` | `DRLGTILESUB_StampMatchedTemplates` | 566 | DRLG | 0/0 | tests/oracle/k1/laneC-I14C-3.test.ts (3 real-DLL vectors in tests/fixtures/oracle/k1/i14c-3-vectors.ndjson via k1r13-laneC-it14-emitter.c) |

## Table 3 — Frozen D2Game >= 500B Scenario-Uncovered List (105 VAs, Before vs After)

| VA | Name | Size | Subsystem | Before (cases/ok/out/assert) | After (cases/ok/out/assert) | Flags After | Deepened | Suites |
| --- | --- | ---: | --- | --- | --- | --- | --- | --- |
| `0x6FC2B9A0` | `OBJRGN_AllocObjectControl_6FC2B9A0` | 569 | DRLG/Room/SUnit | 3/2/2/1 | 7/6/6/1 | `none` | yes | `k6-depth4,k6-w11` |
| `0x6FC2DE70` | `SKILLS_SrvDo139_ChanneledHoseTick_6FC2DE70` | 560 | Skills | 3/3/1/0 | 7/7/4/0 | `none` | yes | `k6-depth1,k6-w14` |
| `0x6FC335E0` | `ITEMS_AddStaffModSkillsByTier_6FC335E0` | 517 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w11` |
| `0x6FC337F0` | `ITEMS_ApplyLowQualityItemMods_6FC337F0` | 569 | Items/Cube/Trade | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-w11` |
| `0x6FC348A0` | `ITEMS_RollAutoMagicAffixId_6FC348A0` | 585 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC34BF0` | `ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0` | 810 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC34F20` | `ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20` | 798 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC366D0` | `AI_ThinkImpregnatedMonster_6FC366D0` | 669 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC36E30` | `AI_ThinkPatrolAndAttack_6FC36E30` | 1137 | MonAI | 3/2/1/1 | 8/7/6/1 | `none` | yes | `k6-depth1,k6-w15` |
| `0x6FC373D0` | `AI_ThinkPackIdlePatrol_6FC373D0` | 726 | MonAI | 4/4/1/0 | 8/8/5/0 | `none` | yes | `k6-depth1,k6-fix2` |
| `0x6FC38730` | `AI_Thinker_PutridDefiler_6FC38730` | 683 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC38A90` | `AI_Thinker_MeleeRangedApproachStall_6FC38A90` | 590 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FC39E70` | `AI_ThinkHomeLeashedCaster_6FC39E70` | 1757 | MonAI | 4/4/4/0 | 9/9/9/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FC3A550` | `AI_ThinkPutridDefiler_6FC3A550` | 1170 | MonAI | 4/4/4/0 | 9/9/9/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FC3AF80` | `AI_ThinkCurseCaster_6FC3AF80` | 865 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC3B2F0` | `AI_ThinkMinionCommandSkirmisher_6FC3B2F0` | 1168 | MonAI | 4/4/4/0 | 9/9/9/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FC3C1E0` | `AI_StepTurnAndCastSkill4_6FC3C1E0` | 761 | MonAI | 4/4/1/0 | 8/8/5/0 | `none` | yes | `k6-depth1,k6-fix2` |
| `0x6FC43E20` | `MONUMOD_EventReviveOrCorpseCheck_6FC43E20` | 518 | Combat/SUnitDmg | 4/4/2/0 | 8/8/6/0 | `none` | yes | `k6-depth4,k6-w11` |
| `0x6FC4C2D0` | `GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0` | 670 | Party/Player/Client | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC4C570` | `GAME_CreateMultiClientGame_6FC4C570` | 691 | Party/Player/Client | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC4FA90` | `OBJECTS_PopulateRoomEdgeObjects_6FC4FA90` | 1066 | DRLG/Room/SUnit | 3/3/3/0 | 8/8/8/0 | `none` | yes | `k6-depth2,k6-w14` |
| `0x6FC4FEC0` | `OBJECTS_PopulateGridObjectsInRect_6FC4FEC0` | 642 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-w13` |
| `0x6FC50150` | `OBJECTS_PopulateCrateClustersInRoom_6FC50150` | 1709 | DRLG/Room/SUnit | 3/2/2/1 | 8/7/7/1 | `none` | yes | `k6-depth2,k6-w14` |
| `0x6FC50800` | `OBJECTS_PopulateBarrelClustersInRoom_6FC50800` | 1607 | DRLG/Room/SUnit | 3/2/2/1 | 8/7/7/1 | `none` | yes | `k6-depth2,k6-w14` |
| `0x6FC548A0` | `QUESTS_AllocAndInitGameQuests_6FC548A0` | 506 | Quests | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC60070` | `MISSILE_SrvDo_ScatterSubMissile_6FC60070` | 514 | Missiles | 3/3/2/0 | 7/7/5/0 | `none` | yes | `k6-depth4,k6-w13` |
| `0x6FC608D0` | `MISSILES_SrvDo_StashGoldFountain_6FC608D0` | 590 | Missiles | 4/3/3/1 | 8/7/7/1 | `none` | yes | `k6-depth4,k6-w13` |
| `0x6FC61FB0` | `SKILLS_AbsorbDamageByManaShield_6FC61FB0` | 625 | Skills | 3/3/2/0 | 7/7/6/0 | `none` | yes | `k6-depth3,k6-w13` |
| `0x6FC65850` | `SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850` | 672 | Skills | 4/4/1/0 | 8/8/4/0 | `none` | yes | `k6-depth1,k6-w13` |
| `0x6FC671E0` | `REGPOP_SpawnMonsterFormation_6FC671E0` | 616 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-w14` |
| `0x6FC6AE90` | `CLIENTS_BuildPlayerPortraitDescString_6FC6AE90` | 528 | Party/Player/Client | 3/2/2/1 | 7/6/6/1 | `none` | yes | `k6-depth4,k6-w13` |
| `0x6FC6B7F0` | `CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0` | 1228 | Party/Player/Client | 3/2/2/1 | 7/6/6/1 | `none` | yes | `k6-depth2,k6-w15` |
| `0x6FC6CE10` | `SKILLS_SrvDo_LightningStrikeBounce_6FC6CE10` | 551 | Skills | 3/3/1/0 | 7/7/5/0 | `none` | yes | `k6-depth1,k6-w13` |
| `0x6FC6D040` | `SKILLS_SrvDo_ChargedStrikeBolts_6FC6D040` | 545 | Skills | 3/3/2/0 | 7/7/4/0 | `none` | yes | `k6-depth3,k6-fix3` |
| `0x6FC6F090` | `SKILLS_IronMaidenThornsReflectDamage_6FC6F090` | 732 | Skills | 3/3/2/0 | 7/7/4/0 | `none` | yes | `k6-depth3,k6-w13` |
| `0x6FC71340` | `SKILLS_SrvDo_MonsterConvert_6FC71340` | 509 | Skills | 3/3/1/0 | 7/7/4/0 | `none` | yes | `k6-depth1,k6-w14` |
| `0x6FC74000` | `PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000` | 786 | Party/Player/Client | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC74810` | `ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810` | 514 | Items/Cube/Trade | 7/7/5/0 | 11/11/9/0 | `none` | yes | `k6-depth3,k6-p2,k6-w15` |
| `0x6FC7A310` | `ACT5Q2_Callback02_MonsterKilled_6FC7A310` | 543 | Quests | 3/3/3/0 | 7/7/6/0 | `none` | yes | `k6-depth4,k6-w14` |
| `0x6FC7B9B0` | `ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0` | 1014 | Quests | 4/4/1/0 | 8/8/5/0 | `none` | yes | `k6-depth1,k6-w14` |
| `0x6FC7CD50` | `ACT5Q3_Callback02_OnFrozenAnyaObjectActivate_6FC7CD50` | 533 | Quests | 3/3/2/0 | 7/7/4/0 | `none` | yes | `k6-depth4,k6-w14` |
| `0x6FC85760` | `ACT1Q1_OnMonsterKilled_6FC85760` | 560 | Quests | 3/2/2/1 | 7/6/6/1 | `none` | yes | `k6-depth4,k6-w14` |
| `0x6FC85B40` | `ACT1Q4_OperateInifussTree_6FC85B40` | 509 | Quests | 3/2/2/1 | 7/6/4/1 | `none` | yes | `k6-depth4,k6-w14` |
| `0x6FC85E90` | `ACT1Q3_SpawnCairnStonePortalLightning_6FC85E90` | 563 | Quests | 3/2/1/1 | 7/6/4/1 | `none` | yes | `k6-depth1,k6-w14` |
| `0x6FC864F0` | `ACT1Q4_Callback02_OnCairnStoneActivate_6FC864F0` | 1136 | Quests | 3/3/3/0 | 8/8/8/0 | `none` | yes | `k6-depth2,k6-w14` |
| `0x6FC8BF00` | `OBJ_SpawnCompanionObjectsA2AndA0_6FC8BF00` | 757 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-w15` |
| `0x6FC8C200` | `OBJ_ShrineEffectPoisonPotionsAndClouds_6FC8C200` | 888 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC8C580` | `OBJ_ShrineEffectExplodingPotionsAndMissiles_6FC8C580` | 888 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC8C900` | `OBJ_ShrineEffectFireNovaAndHpDamage_6FC8C900` | 768 | DRLG/Room/SUnit | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-fix4` |
| `0x6FC8F040` | `OBJ_OperateChestAndSparkyChest_6FC8F040` | 1193 | DRLG/Room/SUnit | 3/3/3/0 | 8/8/8/0 | `none` | yes | `k6-depth2,k6-w14` |
| `0x6FC90D90` | `PLRTRADE_TryInitiatePlayerTrade_6FC90D90` | 530 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC91330` | `PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330` | 685 | Items/Cube/Trade | 3/2/1/1 | 7/6/3/1 | `none` | yes | `k6-depth1,k6-w15` |
| `0x6FC91B00` | `PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00` | 780 | Items/Cube/Trade | 3/2/1/1 | 7/6/5/1 | `none` | yes | `k6-depth1,k6-w13` |
| `0x6FC91E10` | `D2GAME_Sub_6FC91E10` | 1016 | Party/Player/Client | 3/3/1/0 | 7/7/5/0 | `none` | yes | `k6-depth1,k6-w15` |
| `0x6FC93570` | `D2GAME_Sub_6FC93570` | 715 | Party/Player/Client | 5/5/5/0 | 10/10/9/0 | `none` | yes | `k6-depth4,k6-w13` |
| `0x6FC93D90` | `PLRTRADE_ExecutePlayerTradeSwap_6FC93D90` | 1126 | Items/Cube/Trade | 3/3/3/0 | 8/8/8/0 | `none` | yes | `k6-depth2,k6-w15` |
| `0x6FC9C910` | `AI_CardinalBeamTurret_6FC9C910` | 503 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FC9D910` | `AI_PackBroadcastOrMeleeApproach_6FC9D910` | 595 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FC9DB70` | `AI_SelfBuffOrSkillAndStrafe_6FC9DB70` | 909 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FC9E640` | `AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640` | 962 | MonAI | 4/4/1/0 | 8/8/5/0 | `none` | yes | `k6-depth1,k6-fix2` |
| `0x6FC9F370` | `AI_MeleeStrafeOrStepApproach_6FC9F370` | 548 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FC9F760` | `AI_ComboMeleeAndDualSkill_6FC9F760` | 566 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FC9FB30` | `AI_ChargeRunOrTripleSkillMelee_6FC9FB30` | 806 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA00C0` | `AI_ThinkThreePhaseMeleeRetreat_6FCA00C0` | 909 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA08A0` | `AI_ThinkMultiStrikeComboMelee_6FCA08A0` | 598 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA0F20` | `MONAI_GloamPackLightningDanceThink_6FCA0F20` | 3410 | MonAI | 4/4/4/0 | 10/10/10/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FCA1C80` | `MONAI_SandMaggotThink_6FCA1C80` | 718 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA20D0` | `AI_ThinkPackLeaderCommand1Melee_6FCA20D0` | 858 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA2990` | `AI_ThinkRegenBoostRetreatMelee_6FCA2990` | 1317 | MonAI | 4/4/4/0 | 9/9/9/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FCA2EC0` | `AI_ThinkChargerRunOrAttack_6FCA2EC0` | 623 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA3550` | `AI_Skeleton` | 856 | MonAI | 7/7/7/0 | 11/11/11/0 | `none` | yes | `k6-depth3,k6-p2,k6-w15` |
| `0x6FCA4800` | `AI_ThinkPackFollowerMelee_6FCA4800` | 655 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA77B0` | `AI_ThinkBurrowerSpawner_6FCA77B0` | 674 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA7BB0` | `AI_ThinkFetishShaman_6FCA7BB0` | 680 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w15` |
| `0x6FCA8810` | `AI_ThinkBloodLord_6FCA8810` | 602 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA8A70` | `MONAI_SuccubusThink_6FCA8A70` | 772 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA8D80` | `MONAI_FetishShamanOrCasterThink_6FCA8D80` | 794 | MonAI | 4/4/4/0 | 8/8/8/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA9870` | `AI_Think_SandMaggot_6FCA9870` | 958 | MonAI | 4/4/2/0 | 8/8/6/0 | `none` | yes | `k6-depth3,k6-fix2` |
| `0x6FCA9C30` | `AI_Think_BurrowingScarabOrFrog_6FCA9C30` | 1571 | MonAI | 4/4/4/0 | 9/9/9/0 | `none` | yes | `k6-depth2,k6-fix2` |
| `0x6FCAFBE0` | `NPCS_InitGameNpcControl_6FCAFBE0` | 1104 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth2,k6-w15` |
| `0x6FCB4370` | `SKILLS_SpawnNovaRingOfGuidedProjectiles_6FCB4370` | 1531 | Skills | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth2,k6-w15` |
| `0x6FCBC270` | `PARTY_DistributeGoldPickupAndReturnRemainder_6FCBC270` | 634 | Party/Player/Client | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth4,k6-w11` |
| `0x6FCC4FD0` | `AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0` | 598 | MonAI | 7/7/7/0 | 11/11/11/0 | `none` | yes | `k6-depth3,k6-fix2,k6-w12` |
| `0x6FCC5350` | `AI_TickSummonedFollowTeleportSkill292_6FCC5350` | 549 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w12` |
| `0x6FCC66E0` | `MONAI_SiegeRunnerThink_6FCC66E0` | 967 | MonAI | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-fix3` |
| `0x6FCC7580` | `MONAI_NihlathakThink_6FCC7580` | 1162 | MonAI | 7/7/7/0 | 12/12/12/0 | `none` | yes | `k6-depth2,k6-fix2,k6-w12` |
| `0x6FCC7A10` | `MONAI_RescuedBarbarianSoldierThink_6FCC7A10` | 517 | MonAI | 7/7/4/0 | 11/11/8/0 | `none` | yes | `k6-depth3,k6-fix2,k6-w12` |
| `0x6FCCE200` | `ITEMEVENT_ReanimateCorpseAsReturned_6FCCE200` | 714 | Items/Cube/Trade | 3/2/1/1 | 7/6/4/1 | `none` | yes | `k6-depth1,k6-w12` |
| `0x6FCCEA40` | `ITEMS_UseFlatOrBuffPotion_6FCCEA40` | 891 | Items/Cube/Trade | 3/3/3/0 | 7/7/7/0 | `none` | yes | `k6-depth3,k6-w10` |
| `0x6FCD3B20` | `SKILLS_DoFeralRageOrHungerHit_6FCD3B20` | 566 | Skills | 3/3/1/0 | 7/7/3/0 | `none` | yes | `k6-depth1,k6-fix3` |
| `0x6FCD4DE0` | `SKILLS_DoTeethOrMultipleShotFan_6FCD4DE0` | 519 | Skills | 3/3/3/0 | 7/7/6/0 | `none` | yes | `k6-depth3,k6-fix3` |
| `0x6FCD60C0` | `SKILLS_SrvDo_MonsterLeapStep_6FCD60C0` | 703 | Skills | 5/5/5/0 | 9/9/9/0 | `none` | yes | `k6-depth3,k6-w12` |
| `0x6FCD6380` | `SKILLS_DoChargeOrSmiteKnockbackStart_6FCD6380` | 594 | Skills | 4/4/3/0 | 8/8/6/0 | `none` | yes | `k6-depth3,k6-w12` |
| `0x6FCD6840` | `SKILLS_SrvDoInfernoChannelTick_6FCD6840` | 539 | Skills | 3/3/1/0 | 7/7/5/0 | `none` | yes | `k6-depth1,k6-fix3` |
| `0x6FCDB6A0` | `ACT4Q2_ProcessHellforgeSmashRewardWave_6FCDB6A0` | 531 | Quests | 3/2/1/1 | 8/7/6/1 | `none` | yes | `k6-depth1,k6-w12` |
| `0x6FCE1030` | `D2GAME_Sub_6FCE1030` | 531 | Party/Player/Client | 3/3/1/0 | 7/7/4/0 | `none` | yes | `k6-depth1,k6-w10` |
| `0x6FCE76B0` | `ACT2Q3_OperateTaintedSunAltar_6FCE76B0` | 1166 | Quests | 3/3/2/0 | 7/7/5/0 | `none` | yes | `k6-depth2,k6-fix3` |
| `0x6FCEA760` | `MONREG_SelectRegionMonsterTypes_6FCEA760` | 972 | DRLG/Room/SUnit | 0/0/0/0 | 7/7/7/0 | `none` | yes | `k6-depth1` |
| `0x6FCEC030` | `PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030` | 698 | Party/Player/Client | 4/4/4/0 | 9/9/7/0 | `none` | yes | `k6-depth4,k6-w10` |
| `0x6FCF3A10` | `ITEMS_AutoStackGroundScrollIntoInventoryTome_6FCF3A10` | 547 | Items/Cube/Trade | 3/2/1/1 | 7/6/4/1 | `none` | yes | `k6-depth1,k6-w10` |
| `0x6FCF3CB0` | `ITEMS_AutoStackGroundItemIntoBeltOrInventory_6FCF3CB0` | 1082 | Items/Cube/Trade | 3/3/2/0 | 8/8/4/0 | `none` | yes | `k6-depth2,k6-w12` |
| `0x6FCF57F0` | `ITEMS_EquipStoredItemToBodyLoc_6FCF57F0` | 527 | Items/Cube/Trade | 4/2/1/2 | 8/6/4/2 | `none` | yes | `k6-depth1,k6-w12` |
| `0x6FCF6760` | `ITEMS_TransferCorpseItemsToPlayer_6FCF6760` | 1116 | Items/Cube/Trade | 3/3/3/0 | 8/8/7/0 | `none` | yes | `k6-depth2,k6-w12` |
| `0x6FD00D00` | `SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00` | 544 | DRLG/Room/SUnit | 4/1/1/3 | 9/6/6/3 | `none` | yes | `k6-depth1,k6-w10` |
| `0x6FD06190` | `ACT3Q3_OnKhalimRelicPickedUp_6FD06190` | 652 | Quests | 4/4/4/0 | 8/8/7/0 | `none` | yes | `k6-depth4,k6-w12` |
