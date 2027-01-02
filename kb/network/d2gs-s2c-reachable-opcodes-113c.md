# 1.13c 服务端可达 S2C opcode 清单 (`D2Game.dll` + `D2Net.dll`)

> Authoritative ground-truth inventory of all **176** Diablo II v1.13c Server-to-Client (S2C) opcode slots (`0x00..0xAF`) derived directly from `samples/d2/D2Net.dll` (file offset `0xA900`, `181 × int32` table `D2Net_S2C_PacketSizeTable`) and `samples/d2/D2Game.dll` (live send-sites into `NET_QueuePacketToClientBuffer` `0x6FCAA3E0`, `D2Net.#10002` / `D2Net.#10006` direct sends, and `D2Game.#10024` `SendUpdates` / `0x6FC4D500` flush paths).

## Inventory Summary & Golden Coverage

- **Total opcode space (`0x00..0xAF`)**: `176` opcodes (`0xB0..0xB4` are out-of-range client/sentinel entries in `D2Net.dll` and are omitted from the 176-row specification table).
- **Server-reachable (`LIST`)**: **`122`** opcodes (`114` single-player or general server-reachable + `8` multiplayer-only `mp-only` opcodes retained in `LIST` because the 1.13c server genuinely emits them in multi-client games).
- **Excluded (`EXCL`)**: **`54`** opcodes (`37` with `D2Net.dll` `0xA900` table size `0` + `17` non-zero table entries with no live server send-site in 1.13c `D2Game.dll` / `D2Net.dll`).
- **Real-DLL Golden S2C coverage (`G ∩ LIST`)**: **`90 / 122`** (**73.77%**) across `53` committed `.oracle.ndjson.gz` recordings (`37` with live S2C frames, `16` legacy pre-S2C recordings listed below).
- **D2TV-only supplemental evidence (`T - G`)**: **`8`** opcodes present in `tests/fixtures/oracle/k4/s2c-113c.d2tv.gz` (`34` total D2TV opcodes) that occur outside the headless oracle per-frame `p_UpdateGames(1)` capture window: `0x18`, `0x19`, `0x1A`, `0x1B`, `0x1C`, `0x95`, `0x96`, `0xAF`.
- **Combined `G ∪ T` evidence (`(G ∪ T) ∩ LIST`)**: **`98 / 122`** (**80.33%**).
- **New `#2034` real-DLL golden scenarios (`tests/fixtures/oracle/k6-s2c/`)**:
  - `k6s2c-act1-repair-merc-intro` (`660` frames, `27` C2S inputs, `0` C2S errors): closes `0x7D` (`SetItemState`, repairing an `IFLAG_BROKEN` equipped buckler at Charsi), `0x9A` (`SkillTriggeredOnLocation`, combat level-up `item_skillonlevelup` proc), and `0xA1` (`MercExpByte`, Normal Blood Moor combat with Act 1 Rogue merc).
  - `k6s2c-nm-merc-expword` (`440` frames, `17` C2S inputs, `0` C2S errors): closes `0xA2` (`MercExpWord`, Nightmare Blood Moor combat yielding 16-bit merc XP).
  - `k6s2c-act5-evilhut` (`270` frames, `14` C2S inputs, `0` C2S errors): captures `0x98` (`EvilHut`, Act 5 Frigid Highlands Evil Hut monster unit `classId 0x210`).
  - Together these 3 scenarios lift real-DLL golden S2C coverage from `85 / 122` to **`90 / 122`** and close all 3 previously in-frame `T - G` opcodes (`0x7D`, `0xA1`, `0xA2`), leaving strictly the 8 structural out-of-window opcodes in `T - G`.

## Methodology & Static Challenge-Set Disambiguation

- Every opcode `op ∈ [0x00, 0xAF]` is cross-checked against:
  1. `samples/d2/D2Net.dll` offset `0xA900` (`int32[181]` wire-size table; `-1` = variable-length packet, `0` = unallocated/client-only/disabled slot).
  2. Static x86 call-site scan of `samples/d2/D2Game.dll` for every call to `NET_QueuePacketToClientBuffer` (`0x6FCAA3E0`), `NET_QueuePacketToClientBuffer16B` / `32B` wrappers, and `D2Net.#10002` / `#10006` direct sends.
  3. Dynamic verification against all committed real-DLL Wine `.oracle.ndjson.gz` traces (`G`) and `s2c-113c.d2tv.gz` (`T`).
- **Five static `0x6FCAA3E0` call-site false positives (`CH - LIST`) explicitly verified as `excluded` (`not reachable`)**:
  - `0x13` (`excluded (no live send-site)`): heuristic `sendsites.py` hits `0x6FCEBC55` (in `0x6FCEBBB0` `SUNITDMG_ApplyArmorDurabilityAndGetHit`) and `0x6FD133FC` (in `0x6FD13360` `MONSTER_SendPacket0x0C_LifeSync113c_6FD13360`), which actually emit `0x0D` (`0x6FCEBC35`) and `0x0C` (`0x6FD133E1`) with payload byte `+6 = 0x13` (`0x6FCEBC43` / `0x6FD133EF`); `0` S2C send-sites exist in `D2Game.dll` / `D2Net.dll` (`D2Client.dll` `0x6FB5C360` is a single `ret` no-op).
  - `0x40` (`excluded (no live send-site)`): static scan flags `0x6FCAAF9F` inside sole builder `0x6FCAAF60` (`0x6FCAAF76: mov byte ptr [esp], 0x40`), which is unreferenced dead code (`0` incoming E8/E9/reloc/export refs in `D2Game.dll`).
  - `0x93` (`excluded (no live send-site)`): static scan flags `0x6FCAB572` (and `0x6FCAB58D`) inside sole builder `0x6FCAB540` (`0x6FCAB551: mov byte ptr [esp], 0x93`), which is unreferenced dead code (`0` incoming E8/E9/reloc/export refs in `D2Game.dll`).
  - `0xA6` (`excluded (no live send-site)`): `D2Net.dll` `0xA900` size is `-1` (var), and static scan flags `0x6FCAA63F` inside sole builder `0x6FCAA5D0` (`0x6FCAA5F1: mov byte ptr [esp + 8], 0xA6`), which is unreferenced dead code (`0` incoming E8/E9/reloc/export refs in `D2Game.dll`).
  - `0xAE` (`excluded (no live send-site)`): `D2Net.dll` `0xA900` size is `-1` (var), and static scan flags `0x6FCAA535` inside sole builder `0x6FCAA4F0` (`0x6FCAA517: mov byte ptr [esp + 8], 0xAE`), which is unreferenced dead code (`0` incoming E8/E9/reloc/export refs in stock 1.13c `D2Game.dll`; Warden is Battle.net realm-external only).

## Full 176-Opcode Reference Table (`0x00..0xAF`)

Coverage tags in `DLL Evidence / Notes` reflect live empirical observation across committed fixtures: `[G+T]` = observed in both real-DLL golden traces (`G`) and `s2c-113c.d2tv.gz` (`T`); `[G]` = observed in real-DLL golden traces (`G`); `[T-only]` = observed in `s2c-113c.d2tv.gz` (`T`) only (outside `p_UpdateGames(1)` capture window); `[uncovered]` = reachable in 1.13c server binary but not yet observed in `G` or `T`.

| Opcode | Status | D2Net Size | Name | DLL Evidence / Notes |
| --- | --- | --- | --- | --- |
| `0x00` | reachable | 1 | GameLoading | [uncovered] D2Game.dll `0x6FC4AC60` (`CLIENTS_SendHandshakeAndSetInitState1_6FC4AC60`) @ `0x6FC4AC77` (`mov byte ptr [esp+0xb], 0`, 1B); D2Client `0x6FB5C520`. |
| `0x01` | reachable | 8 | GameFlags | [uncovered] D2Game.dll `0x6FCAC420` (`NET_SendPacket8B_GameHandshake_6FCAC420`) @ `0x6FCAC480`; wrapper caller `0x6FC4AC64` (`0x6FC4AC60`, `cl=0x01`); D2Client `0x6FB5FA90`. |
| `0x02` | reachable | 1 | GameLogonSuccess | [uncovered] D2Game.dll `0x6FC4BB10` @ `0x6FC4BC72`, `0x6FC4C2D0` (`GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0`) @ `0x6FC4C561`, `0x6FCAC490` (`S2C_QueueSingleBytePacket1_6FCAC490`) @ `0x6FCAC4A0`; wrapper caller `0x6FC4D49C` (`0x6FC4D3B0` Export `#10035`, `al=0x02`); D2Client `0x6FB5C4F0`. |
| `0x03` | reachable | 12 | LoadAct | [G] D2Game.dll `0x6FCBD610` (`CLIENT_SendLoadActAndEnvStatePackets_6FCBD610`) @ `0x6FCBD682`; D2Client `0x6FB5DB50`. |
| `0x04` | reachable | 1 | LoadDone | [G] D2Game.dll `0x6FC4D9B0` (`GAME_StepClientJoinStatesAndTimeouts`) @ `0x6FC4DAA5`, `0x6FC4DB0F` (`0x6FC4DA0A: mov ebx, 4`, 1B); D2Client `0x6FB5DFE0`. |
| `0x05` | reachable | 1 | UnloadDone | [G] D2Game.dll `0x6FC4DC70` (`CLIENTS_DisconnectAndSaveClientById_6FC4DC70`) @ `0x6FC4DD05`, `0x6FCAC490` (`S2C_QueueSingleBytePacket1_6FCAC490`) @ `0x6FCAC4A0`; wrapper caller `0x6FCBE0E2` (`0x6FCBDF40`, `al=0x05`); D2Client `0x6FB5CB70`. |
| `0x06` | reachable | 1 | GameLogoutSuccess | [uncovered] D2Game.dll `0x6FC4DC70` @ `0x6FC4DD1D` (`0x6FCAA3E0`); also raw `D2Net.#10002` (`0x6FC2A35E`) @ `0x6FC4D8F7` (`0x6FC4D820`, Export `#10006`) and `0x6FC7278C` (`0x6FC726F0`); D2Client `0x6FB5CAA0`. |
| `0x07` | reachable | 6 | RoomReveal | [G] D2Game.dll `0x6FC8BD60` (`OBJ_TeleportPlayerToRoomPad_6FC8BD60`) @ `0x6FC8BE19`, `0x6FCABF50` (`NET_SendPacket07_RoomTileCoords_6FCABF50`) @ `0x6FCABF75`, `0x6FCBDC10` (`ROOM_ActivateRoomForClient`) @ `0x6FCBDC76`; D2Client `0x6FB5C440`. |
| `0x08` | reachable | 6 | RoomHide | [G] D2Game.dll `0x6FCBD980` (`ROOM_DeactivateRoomForClient`) @ `0x6FCBDA32`; D2Client `0x6FB5C3D0`. |
| `0x09` | reachable | 11 | AssignWarp | [G] D2Game.dll `0x6FC9B0A0` (`UNIT_SendFullUnitSyncToClient`) @ `0x6FC9B389`; D2Client `0x6FB5DF70`. |
| `0x0A` | reachable | 6 | RemoveGroundUnit | [G] D2Game.dll `0x6FC4A9F0` (`CLIENT_SendUnitRemoveIfInNearRoom_6FC4A9F0`) @ `0x6FC4AAA8`, `0x6FC9A540` (`NET_SendRemoveUnitPacket0A113c_6FC9A540`) @ `0x6FC9A564`, `0x6FCBD780` (`SUNIT_SendRemovePortalsInAdjacentRooms`) @ `0x6FCBD82F`, +3 more; D2Client `0x6FB5CA40`. |
| `0x0B` | reachable | 6 | GameHandshake | [uncovered] D2Game.dll `0x6FC6AB70` @ `0x6FC6AB9E`; D2Client `0x6FB5D6E0`. |
| `0x0C` | reachable | 9 | NPCGetHit | [G] D2Game.dll `0x6FD13360` (`MONSTER_SendPacket0x0C_LifeSync113c_6FD13360`) @ `0x6FD133FC`; D2Client unit_cb `0x6FB5F5F0`. |
| `0x0D` | reachable | 13 | PlayerStop | [G] D2Game.dll `0x6FC8E930` (`D2GAME_Sub_6FC8E930`) @ `0x6FC8EB18`, `0x6FCAC280` (`NET_SendPacket13B_UnitCoordEvent_6FCAC280`) @ `0x6FCAC2E8`, `0x6FCEB950` (`SUNITDMG_TriggerBlockEvents`) @ `0x6FCEBA0A`, +2 more; wrapper callers `0x6FC8D4D9` (`0x6FC8D0F0`), `0x6FD01D7F` (`0x6FD01C00`, `cl=0x0D`); D2Client unit_cb `0x6FB5F590`. |
| `0x0E` | reachable | 12 | SetObjectState | [G] D2Game.dll `0x6FC8A0D0` (`OBJECT_SendUpdatePacketsToClient`) @ `0x6FC8A115`; D2Client unit_cb `0x6FB5F560`. |
| `0x0F` | reachable | 16 | PlayerMove | [G+T] D2Game.dll `0x6FCEBA20` (`NET_SendUnitMovePacket0F113c_6FCEBA20`) @ `0x6FCEBAF3`, `0x6FCEE150` (`SPLAYER_BroadcastUnitMovementToClient`) @ `0x6FCEE300`; D2Client unit_cb `0x6FB5F510`. |
| `0x10` | mp-only | 16 | PlayerMoveToTarget | [uncovered] D2Game.dll `0x6FCAC230` (`S2C_QueueUnitTargetMovePacket16_6FCAC230`) @ `0x6FCAC275` (16B); sole caller `0x6FCEE262` (`mov al, 0x10`) inside `0x6FCEE150` (`SPLAYER_BroadcastUnitMovementToClient`), where `0x6FCEE1C2` (`cmp esi, eax; je 0x6fcee305`) explicitly skips the moving player's own client, so only a second client in-game receives `0x10` (retained in `LIST` per multiplayer-reachable contract); D2Client unit_cb `0x6FB5F4C0`. |
| `0x11` | reachable | 8 | UnitOverlay | [G] D2Game.dll `0x6FC9A570` (`UNIT_SendStatB2Packet11ToClient_6FC9A570`) @ `0x6FC9A5D1`; D2Client `0x6FB5DAA0`. |
| `0x12` | excluded (no live send-site) | 26 | UnloadAct | No send-site in D2Game.dll (0 of 286 `0x6FCAA3E0` / 22 `D2Net.#10002` / `0x6FCAA2A0` sites) or D2Net.dll; D2Client.dll `0x6FB5C370` is single `ret` no-op (legacy UnloadAct slot). |
| `0x13` | excluded (no live send-site) | 14 | UnitStateReset13 | False-positive in heuristic `sendsites.py` (`0x6FCEBC55` in `0x6FCEBBB0` `SUNITDMG_ApplyArmorDurabilityAndGetHit` actually sends `0x0D` at `0x6FCEBC35` with payload byte `+6 = 0x13` at `0x6FCEBC43`; `0x6FD133FC` in `0x6FD13360` `MONSTER_SendPacket0x0C_LifeSync113c_6FD13360` actually sends `0x0C` at `0x6FD133E1` with payload byte `+6 = 0x13` at `0x6FD133EF`); no send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C360` is single `ret` no-op. |
| `0x14` | excluded (no live send-site) | 18 | UnitStateReset14 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C350` is single `ret` no-op. |
| `0x15` | reachable | 11 | ReassignPlayer | [G+T] D2Game.dll `0x6FCABF80` (`S2C_QueueLocationPacket11_6FCABF80`) @ `0x6FCABFB5`, `0x6FCEBB10` (`NET_SendReassignUnitPacket15_6FCEBB10`) @ `0x6FCEBB99`, `0x6FD13A40` (`D2GAME_MONSTER_SyncMonsterUnitToClient`) @ `0x6FD13AEF`; wrapper callers `0x6FC6B60C` (`0x6FC6B500`), `0x6FCEBFFC` (`0x6FCEBF50`, `al=0x15`); D2Client `0x6FB5F640`. |
| `0x16` | reachable | -1 (var) | MultipleUnitAssign | [uncovered] D2Game.dll `0x6FCAA2A0` (`NET_FlushPacket16_GroundUnitBatch_6FCAA2A0`, direct write to `[pClient+0x1B8]` bypassing `0x6FCAA3E0`, reached via `0x6FC4D500` -> `0x6FC4C060` -> `0x6FC4C0DD: jmp 0x6FCAA2A0`); D2Client `0x6FB5D9D0`. |
| `0x17` | unframeable (size 0) | 0 | Unused17 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=-1`). |
| `0x18` | reachable | 15 | HPMPUpdate | [T-only] D2Game.dll `0x6FCAB8C0` (`NET_SendPacket18_HpManaPot_6FCAB8C0`) @ `0x6FCAB998` (`0x6FCAB8D6: push 0x18; call Fog_BitWrite 0x6FC2A2CE`); D2Client `0x6FB5ECA0`. |
| `0x19` | reachable | 2 | GoldToInvByte | [T-only] D2Game.dll `0x6FCABE10` (`NET_SendPacket19_1D1E1F_GoldUpdate_6FCABE10`) @ `0x6FCABE33`; D2Client `0x6FB5EDF0`. |
| `0x1A` | reachable | 2 | AddExpByte | [T-only] D2Game.dll `0x6FCABDA0` (`NET_SendPacket1A1B1C_StatUpdate_6FCABDA0`) @ `0x6FCABDC9`; D2Client `0x6FB5EDF0`. |
| `0x1B` | reachable | 3 | AddExpWord | [T-only] D2Game.dll `0x6FCABDA0` (`NET_SendPacket1A1B1C_StatUpdate_6FCABDA0`) @ `0x6FCABDE3`; D2Client `0x6FB5EDF0`. |
| `0x1C` | reachable | 5 | AddExpDword | [T-only] D2Game.dll `0x6FCABDA0` (`NET_SendPacket1A1B1C_StatUpdate_6FCABDA0`) @ `0x6FCABDFC`; D2Client `0x6FB5EDF0`. |
| `0x1D` | reachable | 3 | BaseAttributeByte | [G+T] D2Game.dll `0x6FCABD00` (`D2GAME_PACKET_SendStatByteWordDword`) @ `0x6FCABD45`, `0x6FCABE10` (`NET_SendPacket19_1D1E1F_GoldUpdate_6FCABE10`) @ `0x6FCABE59`; D2Client `0x6FB5EDF0`. |
| `0x1E` | reachable | 4 | BaseAttributeWord | [G+T] D2Game.dll `0x6FCABD00` (`D2GAME_PACKET_SendStatByteWordDword`) @ `0x6FCABD6B`, `0x6FCABE10` (`NET_SendPacket19_1D1E1F_GoldUpdate_6FCABE10`) @ `0x6FCABE80`; D2Client `0x6FB5EDF0`. |
| `0x1F` | reachable | 6 | BaseAttributeDword | [G+T] D2Game.dll `0x6FCABD00` (`D2GAME_PACKET_SendStatByteWordDword`) @ `0x6FCABD88`, `0x6FCABE10` (`NET_SendPacket19_1D1E1F_GoldUpdate_6FCABE10`) @ `0x6FCABE9E`; D2Client `0x6FB5EDF0`. |
| `0x20` | reachable | 10 | AttributeNotification | [G] D2Game.dll `0x6FCAB9B0` (`NET_SendPacket10B_UnitByteStat_6FCAB9B0`) @ `0x6FCAB9FE`; wrapper caller `0x6FCEC35F` (`0x6FCEC2F0`, `push 0x20`); D2Client `0x6FB5ED80`. |
| `0x21` | reachable | 12 | UpdateSkill | [G+T] D2Game.dll `0x6FCAD5F0` (`NET_SendPacket21_UpdateUnitSkill_6FCAD5F0`) @ `0x6FCAD661`; D2Client `0x6FB5C910`. |
| `0x22` | reachable | 12 | UpdateSkillStatus | [G+T] D2Game.dll `0x6FCAD570` (`NET_SendPacket22_UnitSkillAmmoCount_6FCAD570`) @ `0x6FCAD5E0`; D2Client `0x6FB5C800`. |
| `0x23` | reachable | 13 | AssignSkill | [G+T] D2Game.dll `0x6FCAB710` (`NET_SendPacket0x23_AssignSkill113c_6FCAB710`) @ `0x6FCAB745`, `0x6FCF8EA0` (`ITEMS_SwitchWeaponSlots_6FCF8EA0`) @ `0x6FCF92F4`, `0x6FD0CC90` @ `0x6FD0CE7C`; D2Client `0x6FB5C780`. |
| `0x24` | excluded (no live send-site) | 90 | UnusedQuest24 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C520` is shared `ret` no-op. |
| `0x25` | excluded (no live send-site) | 90 | UnusedQuest25 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C520` is shared `ret` no-op. |
| `0x26` | reachable | -1 (var) | ChatMessage | [G] D2Game.dll `0x6FCAB470` (`NET_SendPacket26_ChatMessage_6FCAB470`) @ `0x6FCAB526`; wrapper callers `0x6FC834FE` (`0x6FC833C0`), `0x6FC9AD85` (`0x6FC9ACB0`), `0x6FCEDF11` (`0x6FCEDBB0`), cb `0x6FCEB580`; D2Client `0x6FB5F9F0`. |
| `0x27` | reachable | 40 | NPCInfo | [G] D2Game.dll `0x6FC54B80` (`QUESTS_SendNpcMessagePacket27`) @ `0x6FC54BE4`, `0x6FC55910` (`QUESTS_TriggerNpcInteractAndSendPacket27_6FC55910`) @ `0x6FC55994`, `0x6FC68BA0` (`HIRELING_LevelUpHirelingAndSyncSkills_6FC68BA0`) @ `0x6FC68D02`, +1 more; also wrapper `0x6FCAB3D0` called from `0x6FC68903` (`0x6FC687A0`); D2Client `0x6FB5D680`. |
| `0x28` | reachable | 103 | QuestInfo | [G] D2Game.dll `0x6FC54C00` (`QUESTS_SendPlayerQuestLogPacket28`) @ `0x6FC54C61`, `0x6FCAAD40` (`NET_SendPacket103B_QuestRecord_6FCAAD40`) @ `0x6FCAAD75`; wrapper caller `0x6FC68932` (`0x6FC687A0`, `al=0x28`); D2Client `0x6FB5FA70`. |
| `0x29` | reachable | 97 | GameQuestLog | [G] D2Game.dll `0x6FC55030` (`QUESTS_SendGameQuestStatePacket29_6FC55030`) @ `0x6FC55081`; D2Client `0x6FB5C330`. |
| `0x2A` | reachable | 15 | NPCTransaction | [G] D2Game.dll `0x6FCAAC90` (`NET_SendPacket15B_TransactionResult_6FCAAC90`) @ `0x6FCAACB9`, `0x6FCDDB10` (`NPCS_CainIdentifyAllItems_6FCDDB10`) @ `0x6FCDDD69`, `0x6FCDDE60` (`NPCS_RepairPlayerItemOrAllItems_6FCDDE60`) @ `0x6FCDE276`, +7 more; 26 live callers to `0x6FCAAC90` (`al=0x2A`) plus 10 direct sites; D2Client `0x6FB5F9B0`. |
| `0x2B` | unframeable (size 0) | 0 | Unused2B | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x2C` | reachable | 8 | PlaySound | [G] D2Game.dll `0x6FC9AC50` (`MONSTER_BroadcastEventSoundToClients`) @ `0x6FC9AC9D`; D2Client `0x6FB5D740`. |
| `0x2D` | unframeable (size 0) | 0 | Unused2D | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x2E` | unframeable (size 0) | 0 | Unused2E | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x2F` | unframeable (size 0) | 0 | Unused2F | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x30` | unframeable (size 0) | 0 | Unused30 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x31` | unframeable (size 0) | 0 | Unused31 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x32` | unframeable (size 0) | 0 | Unused32 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x33` | unframeable (size 0) | 0 | Unused33 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x34` | unframeable (size 0) | 0 | Unused34 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x35` | unframeable (size 0) | 0 | Unused35 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x36` | unframeable (size 0) | 0 | Unused36 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x37` | unframeable (size 0) | 0 | Unused37 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x38` | unframeable (size 0) | 0 | Unused38 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x39` | unframeable (size 0) | 0 | Unused39 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x3A` | unframeable (size 0) | 0 | Unused3A | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x3B` | unframeable (size 0) | 0 | Unused3B | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x3C` | unframeable (size 0) | 0 | Unused3C | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x3D` | unframeable (size 0) | 0 | Unused3D | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x3E` | reachable | -1 (var) | UpdateItemStats | [G+T] D2Game.dll `0x6FCAB010` (`NET_SendPacket0x3E_ItemStatBitStream113c_6FCAB010`) @ `0x6FCAB0E3`, `0x6FCF3CB0` (`ITEMS_AutoStackGroundItemIntoBeltOrInventory_6FCF3CB0`) @ `0x6FCF3F02`; D2Client `0x6FB5E300`. |
| `0x3F` | reachable | 8 | UseStackableItem | [G] D2Game.dll `0x6FCC1580` (`SKILLS_ClearPlayerCursorIdentifyOrUseState_6FCC1580`) @ `0x6FCC15EB`, `0x6FCCCF10` (`ITEMS_SendInventoryItemCmdFlag4Updates3F_6FCCCF10`) @ `0x6FCCCFA7`, `0x6FCCCFD0` (`ITEMS_SendUseScrollOrTomePacket3F_6FCCCFD0`) @ `0x6FCCD03A`, +1 more; D2Client `0x6FB5F910`. |
| `0x40` | excluded (no live send-site) | 13 | QuestItemVerify | Dead code only in D2Game.dll: sole builder `0x6FCAAF60` (`0x6FCAAF76: mov byte ptr [esp], 0x40`, call site `0x6FCAAF9F`) has 0 incoming E8/E9/reloc/export refs (rebuts `sendsites.py` hit `0x6FCAAF9F`); D2Client.dll `0x6FB5D340`. |
| `0x41` | unframeable (size 0) | 0 | Unused41 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x42` | reachable | 6 | ClearCursor | [G] D2Game.dll `0x6FC97D90` (`PLAYER_ClearCursorItemAndNotify42_6FC97D90`) @ `0x6FC97DD1`, `0x6FCAAF10` (`NET_SendPacket42_ClearCursor_6FCAAF10`) @ `0x6FCAAF4B`; D2Client `0x6FB5DB70`. |
| `0x43` | unframeable (size 0) | 0 | Unused43 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x44` | unframeable (size 0) | 0 | Unused44 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x45` | excluded (no live send-site) | 13 | Unknown0x45 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C130` is single `ret` no-op. |
| `0x46` | unframeable (size 0) | 0 | Unused46 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x47` | reachable | 11 | Relator1 | [G] D2Game.dll `0x6FCAAEC0` (`NET_SendPacket47_UnitRelator1_6FCAAEC0`) @ `0x6FCAAF03`; D2Client `0x6FB5E2B0`. |
| `0x48` | reachable | 11 | Relator2 | [G] D2Game.dll `0x6FCAAE60` (`NET_SendPacket48_UnitRequestStatus_6FCAAE60`) @ `0x6FCAAEAB`, `0x6FCF51A0` (`D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats`) @ `0x6FCF5551`; D2Client `0x6FB5E260`. |
| `0x49` | unframeable (size 0) | 0 | Unused49 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x4A` | unframeable (size 0) | 0 | Unused4A | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x4B` | unframeable (size 0) | 0 | Unused4B | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x4C` | reachable | 16 | UnitUseSkillOnTarget | [G] D2Game.dll `0x6FCAD210` (`NET_SendUnitTargetedSkillAction`) @ `0x6FCAD2A7`, `0x6FCAD3BF` (dynamic `0x4C`/`0x99` via `sete/dec/and 0x4D/add 0x4C` at `0x6FCAD261`, `0x6FCAD377`); D2Client unit_cb `0x6FB5F1D0`. |
| `0x4D` | reachable | 17 | UnitUseSkill | [G] D2Game.dll `0x6FCAD210` @ `0x6FCAD35F` (dynamic `0x4D`/`0x9A`), `0x6FCEE310` @ `0x6FCEE428`, `0x6FD134C0` @ `0x6FD13589`; D2Client unit_cb `0x6FB5F160`. |
| `0x4E` | reachable | 7 | MercForHire | [G] D2Game.dll `0x6FCDD330` (`NPC_SendHirelingListPacketsToClient_6FCDD330`) @ `0x6FCDD474` (`0x6FCDD430: mov bl, 0x4E`); D2Client `0x6FB5C0B0`. |
| `0x4F` | reachable | 1 | MercForHireListStart | [G] D2Game.dll `0x6FCDD330` (`NPC_SendHirelingListPacketsToClient_6FCDD330`) @ `0x6FCDD374`; D2Client `0x6FB5C0E0`. |
| `0x50` | reachable | 15 | QuestItemState | [G] D2Game.dll `0x6FC55640` (`QUESTS_SendQuestLogPackets50And52_6FC55640`) @ `0x6FC55862`, `0x6FC78A40` (`ACT5Q6_SendPacket50Quest24WordA4_6FC78A40`) @ `0x6FC78AD0`, `0x6FC847B0` (`ACT1Q4_SendScrollOfInifussOrderPacket50_6FC847B0`) @ `0x6FC8487E`, +3 more; also wrapper `0x6FCAABF0` called from `0x6FCE11D1` (`0x6FCE1030`); D2Client `0x6FB5D4B0`. |
| `0x51` | reachable | 14 | AssignObject | [G] D2Game.dll `0x6FCAD670` (14B opcode-in-stack1 wrapper) @ `0x6FCAD6F7`; caller `0x6FC9B1E2` in `0x6FC9B0A0` (`UNIT_SendFullUnitSyncToClient`, `push 0x51`); D2Client `0x6FB5DF40`. |
| `0x52` | reachable | 42 | QuestHistory | [G] D2Game.dll `0x6FC55640` (`QUESTS_SendQuestLogPackets50And52_6FC55640`) @ `0x6FC55872` (`0x6FC5567C: mov byte ptr [esp+0x38], 0x52`, 42B); D2Client `0x6FB5D520`. |
| `0x53` | reachable | 10 | EnvironmentSync | [G] D2Game.dll `0x6FC4CA20` (`GAME_StepActEnvironmentCycles`) @ `0x6FC4CB21`, `0x6FCBD610` (`CLIENT_SendLoadActAndEnvStatePackets_6FCBD610`) @ `0x6FCBD6DE`, `0x6FCE5100` (`ACT2Q3_SendEclipseStartPacket53Callback_6FCE5100`) @ `0x6FCE517D`, +1 more; D2Client `0x6FB5E9C0`. |
| `0x54` | excluded (no live send-site) | 3 | Unknown0x54 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C120` is single `ret` no-op. |
| `0x55` | unframeable (size 0) | 0 | Unused55 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x56` | unframeable (size 0) | 0 | Unused56 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x57` | reachable | 14 | MonsterEnchant | [G] D2Game.dll `0x6FD13410` (`NET_SendPacket57MonsterUniqueEnchants_6FD13410`) @ `0x6FD134AF`; D2Client `0x6FB5D560`. |
| `0x58` | reachable | 7 | OpenUiBox | [G] D2Game.dll `0x6FCAAB20` (`NET_SendPacketBuffer7B_6FCAAB20`) @ `0x6FCAAB43`; 10 live callers incl. `0x6FC8A8CE` (`0x6FC8A7A0`), `0x6FC8E7B1` (`0x6FC8E680`), `0x6FCE043F` (`0x6FCE00C0`), `0x6FCE6373` (`0x6FCE6240`); D2Client `0x6FB5F980`. |
| `0x59` | reachable | 26 | AssignPlayer | [G] D2Game.dll `0x6FCAD710` (`NET_SendPacket59_AssignPlayerAndPartyRoster_6FCAD710`) @ `0x6FCAD785`; D2Client `0x6FB5DF20`. |
| `0x5A` | reachable | 40 | EventMessages | [G] D2Game.dll `0x6FCAB400` (`NET_SendFixed40BytePacketToClient`) @ `0x6FCAB454`; 11 live callers incl. `0x6FC90C67` (`0x6FC90BF0`), `0x6FCEBF28` (`0x6FCEBED0`), `0x6FCEDE30` (`0x6FCEDBB0`), `0x6FD10784` (`0x6FD10720`), cb `0x6FCEB570`; D2Client `0x6FB5D6B0`. |
| `0x5B` | reachable | -1 (var) | PlayerInGame | [G] D2Game.dll `0x6FCAE170` (`D2GAME_PACKET_Send0x5BPlayerInGame`) @ `0x6FCAE279`; D2Client `0x6FB5D8F0`. |
| `0x5C` | mp-only | 5 | PlayerLeftGame | [uncovered] D2Game.dll `0x6FC4BED0` (`CLIENT_BroadcastPlayerLeftPacket5C_6FC4BED0`) @ `0x6FC4BF6B`; D2Client `0x6FB5D8E0`. |
| `0x5D` | reachable | 6 | QuestStatus | [G] D2Game.dll `0x6FC54AA0` (`QUESTS_SendQuestStateAlert5D`) @ `0x6FC54B0E`, `0x6FC54B20` (`QUESTS_SendQuestItemState2_5D`) @ `0x6FC54B69`, `0x6FC78AE0` (`ACT5Q6_SendPacket5DAndTriggerSpeech53_6FC78AE0`) @ `0x6FC78B4B`, +9 more; also 6 live callers to wrapper `0x6FCAACD0`; D2Client `0x6FB5F8F0`. |
| `0x5E` | reachable | 38 | GameQuestAvailability | [uncovered] D2Game.dll `0x6FC55090` @ `0x6FC55433` (`0x6FC55337: mov byte ptr [esp+0x10], 0x5E`, 38B); D2Client `0x6FB5C090`. |
| `0x5F` | reachable | 5 | PlayerSlotSync | [uncovered] D2Game.dll `0x6FCAC380` @ `0x6FCAC396`; caller `0x6FC6BE10` in `0x6FC6BCC0` (`al=0x5F`, live via Export `#10040` `0x6FC4E460` -> `0x6FCEAF30` -> `0x6FC4E360`); D2Client `0x6FB5C050`. |
| `0x60` | reachable | 7 | TownPortalState | [G] D2Game.dll `0x6FCAAAE0` (`NET_SendPacket60_PortalInfo_6FCAAAE0`) @ `0x6FCAAB0E`; D2Client `0x6FB5D2F0`. |
| `0x61` | reachable | 2 | CanGoToAct | [G] D2Game.dll `0x6FC566C0` (`ACT3Q7_OnMephistoPortalWarpToAct4_6FC566C0`) @ `0x6FC56808`, `0x6FC7FD00` (`ACT5Q6_OnTyraelPortalEnteredTriggerEndgame_6FC7FD00`) @ `0x6FC7FDF3`, `0x6FCAAAC0` (`NET_SendPacket61_ByteParam_6FCAAAC0`) @ `0x6FCAAAD5`; D2Client `0x6FB5F940`. |
| `0x62` | reachable | 7 | CanUseTownPortal | [uncovered] D2Game.dll `0x6FC58930` (`PLAYER_CloseActiveInteractAndSendPacket62_6FC58930`) @ `0x6FC58A88`, `0x6FC68410` (`MONSTER_CloseAllNpcInteractionsAndNotify_6FC68410`) @ `0x6FC6848C`, `0x6FCAAD10` (`NET_SendPacket7B_ByteAndDword_6FCAAD10`) @ `0x6FCAAD29`; 6 live callers in `0x6FC58930` to `0x6FCAAD10` (`al=0x62`); D2Client `0x6FB5DFD0`. |
| `0x63` | reachable | 21 | WaypointMenu | [G] D2Game.dll `0x6FCAAA70` (`NET_SendPacketBuffer21B_6FCAAA70`) @ `0x6FCAAAA6`; caller `0x6FC8D0B9` in `0x6FC8CF90` (`mov byte ptr [esp+0x10], 0x63`); D2Client `0x6FB5F8B0`. |
| `0x64` | unframeable (size 0) | 0 | Unused64 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x65` | reachable | 7 | PlayerKillCount | [G] D2Game.dll `0x6FCD2760` (`D2GAME_PACKET_Send0x65PlayerKillCount`) @ `0x6FCD27BA`; D2Client `0x6FB5D890`. |
| `0x66` | excluded (no live send-site) | 7 | PartyMemberUpdate | No send-site in D2Game.dll or D2Net.dll; D2Client.dll `0x6FB5C040` is single `ret` no-op. |
| `0x67` | reachable | 16 | NPCMove | [G+T] D2Game.dll `0x6FCAD860` (16B opcode-in-dl wrapper A) @ `0x6FCAD97D`, `0x6FCADB00` (16B opcode-in-dl wrapper B) @ `0x6FCADC16`; callers `0x6FD1391F` (`0x6FCAD860`) and `0x6FD139E6` (`0x6FCADB00`) in `0x6FD135C0` (`dl=0x67` from `[esp+0x1c]` set at `0x6FD13725`); D2Client unit_cb `0x6FB5F460`. |
| `0x68` | reachable | 21 | NPCMoveToTarget | [G+T] D2Game.dll `0x6FCAD990` (21B opcode-in-dl wrapper A) @ `0x6FCADAE6`, `0x6FCADC30` (21B opcode-in-dl wrapper B) @ `0x6FCADD89`; callers `0x6FD138F9` (`0x6FCAD990`) and `0x6FD139C6` (`0x6FCADC30`) in `0x6FD135C0` (`dl=0x68`); D2Client unit_cb `0x6FB5F3F0`. |
| `0x69` | reachable | 12 | SetNPCMode | [G] D2Game.dll `0x6FCAC100` (12B opcode-in-cl wrapper A) @ `0x6FCAC14E`; caller `0x6FD1399D` in `0x6FD135C0` (`cl=0x69`); D2Client unit_cb `0x6FB5F390`. |
| `0x6A` | reachable | 12 | NPCAction | [uncovered] D2Game.dll `0x6FCAC160` (12B opcode-in-cl wrapper B) @ `0x6FCAC1A2`; caller `0x6FD1397A` in `0x6FD135C0` (`cl=0x6A`); D2Client unit_cb `0x6FB5F340`. |
| `0x6B` | reachable | 16 | NPCAction2 | [G] D2Game.dll `0x6FCAC010` (16B opcode-in-cl wrapper A) @ `0x6FCAC076`; caller `0x6FD13954` in `0x6FD135C0` (`cl=0x6B`); D2Client unit_cb `0x6FB5F7C0`. |
| `0x6C` | reachable | 16 | NPCAttack | [G] D2Game.dll `0x6FCAC090` (16B opcode-in-cl wrapper B) @ `0x6FCAC0EA`; caller `0x6FD137D3` in `0x6FD135C0` (`cl=0x6C`); D2Client unit_cb `0x6FB5F750`. |
| `0x6D` | reachable | 10 | NPCStop | [G+T] D2Game.dll `0x6FCABFC0` (`D2GAME_PACKET_SendUnitStop`) @ `0x6FCABFFC`; D2Client unit_cb `0x6FB5F2B0`. |
| `0x6E` | excluded (no live send-site) | 1 | ClearSync6E | No send-site in D2Game.dll or D2Net.dll; D2Client.dll handler `0x6FB5C520` and unit_cb `0x6FB5C3C0` are both `ret` no-ops. |
| `0x6F` | excluded (no live send-site) | 1 | ClearSync6F | No send-site in D2Game.dll or D2Net.dll; D2Client.dll handler `0x6FB5C520` and unit_cb `0x6FB5C3B0` are both `ret` no-ops. |
| `0x70` | excluded (no live send-site) | 1 | ClearSync70 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll handler `0x6FB5C520` and unit_cb `0x6FB5C3A0` are both `ret` no-ops. |
| `0x71` | excluded (no live send-site) | 1 | ClearSync71 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll handler `0x6FB5C520` and unit_cb `0x6FB5C390` are both `ret` no-ops. |
| `0x72` | excluded (no live send-site) | 1 | ClearSync72 | No send-site in D2Game.dll or D2Net.dll; D2Client.dll handler `0x6FB5C520` and unit_cb `0x6FB5C380` are both `ret` no-ops. |
| `0x73` | reachable | 32 | CreateMissile | [uncovered] D2Game.dll `0x6FCAAA10` (`NET_SendPacketBuffer32B_6FCAAA10`) @ `0x6FCAAA2D`; caller `0x6FC8F871` in `0x6FC8F740` (`0x6FC8F7EE: mov byte ptr [esp+0xc], 0x73`); D2Client `0x6FB5EEE0`. |
| `0x74` | reachable | 10 | PlayerCorpseAssign | [G] D2Game.dll `0x6FCAA9C0` (`NET_SendPacket74_PlayerCorpseAssign_6FCAA9C0`) @ `0x6FCAA9FA`; D2Client `0x6FB5DEF0`. |
| `0x75` | reachable | 13 | PlayerPartyInfo | [G] D2Game.dll `0x6FCAD120` (`NET_SendPacket75_PartyUnitRosterUpdate_6FCAD120`) @ `0x6FCAD1F7`; D2Client `0x6FB5D870`. |
| `0x76` | reachable | 6 | HoverTextClear | [G] D2Game.dll `0x6FC9ACB0` (`SUNIT_SendHoverMsgOrClearPacketToClient_6FC9ACB0`) @ `0x6FC9ADB9`; D2Client `0x6FB5D370`. |
| `0x77` | reachable | 2 | ButtonActions | [G] D2Game.dll `0x6FC90B70` (`PLRTRADE_SendTradeAcceptButtonAndSetState3_6FC90B70`) @ `0x6FC90B9B`, `0x6FC90B70` (`PLRTRADE_SendTradeAcceptButtonAndSetState3_6FC90B70`) @ `0x6FC90BCA`, `0x6FC91330` (`PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330`) @ `0x6FC91370`, +23 more; D2Client `0x6FB5F930`. |
| `0x78` | mp-only | 21 | TradeAccepted | [uncovered] D2Game.dll `0x6FCAB2F0` (`NET_SendPacketBuffer21B_Alt_6FCAB2F0`) @ `0x6FCAB326`; 3 live callers in `0x6FC94200` (`0x6FC944B2`/`0x6FC9450C`/`0x6FC94524`, `0x6FC94456: mov byte ptr [esp+0x10], 0x78`); D2Client `0x6FB5BFD0`. |
| `0x79` | mp-only | 6 | GoldInTrade | [uncovered] D2Game.dll `0x6FC91330` (`PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330`) @ `0x6FC91536`, `0x6FC91330` (`PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330`) @ `0x6FC91563`, `0x6FC91B00` (`PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00`) @ `0x6FC91D65`, +10 more; D2Client `0x6FB5BFB0`. |
| `0x7A` | reachable | 13 | SummonAction | [G] D2Game.dll `0x6FCAB290` (`NET_SendPacket7A_SummonChange_6FCAB290`) @ `0x6FCAB2DA`, `0x6FCB6810` (`PETS_SendPacket7A_UnsummonPet_6FCB6810`) @ `0x6FCB686E`; D2Client `0x6FB5C720`. |
| `0x7B` | reachable | 8 | AssignSkillHotkey | [uncovered] D2Game.dll `0x6FCAA980` @ `0x6FCAA9B1`; D2Client `0x6FB5C6D0`. |
| `0x7C` | reachable | 6 | UseSpecialItem | [G] D2Game.dll `0x6FCAC3B0` (`S2C_QueueByteDwordPacket6_6FCAC3B0`) @ `0x6FCAC3C9`; 10 live callers incl. `0x6FCCD1ED` (`0x6FCCD0F0`), `0x6FCCF57D` (`0x6FCCF450`), `0x6FCF9D82` (`0x6FCF9BF0`), `0x6FCFA1BA` (`0x6FCF9FB0`, `al=0x7C`); D2Client `0x6FB5D2A0`. |
| `0x7D` | reachable | 18 | SetItemState | [G+T] D2Game.dll `0x6FCAADE0` (`NET_SendPacket7D_SetItemFlags_6FCAADE0`) @ `0x6FCAAE47`; D2Client `0x6FB5E1F0`. |
| `0x7E` | reachable | 5 | CMNCof | [uncovered] D2Game.dll `0x6FC6B500` @ `0x6FC6B61F` (`0x6FC6B61A: mov byte ptr [esp+0x20], 0x7E`, 5B; live via Export `#10040` `0x6FC4E460` -> `0x6FCEAF30` C2S `0x6B` -> `0x6FC4E360` -> `0x6FC6B500`); D2Client `0x6FB5D240`. |
| `0x7F` | reachable | 10 | PartyMemberState | [G] D2Game.dll `0x6FCAE2A0` (`NET_SendPacket7F_PartyMemberLifeAndLevel_6FCAE2A0`) @ `0x6FCAE340`; D2Client `0x6FB5D820`. |
| `0x80` | unframeable (size 0) | 0 | Unused80 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x00000000` (`cli_sz=4`). |
| `0x81` | reachable | 20 | AssignMerc | [G] D2Game.dll `0x6FCAB220` (`NET_SendPacket81_AssignMerc_6FCAB220`) @ `0x6FCAB276`; D2Client `0x6FB5EBA0`. |
| `0x82` | reachable | 29 | PortalOwnership | [G] D2Game.dll `0x6FCAD040` (`NET_SendPacket82_PortalOwnerInfo_6FCAD040`) @ `0x6FCAD107`; D2Client `0x6FB5D160`. |
| `0x83` | unframeable (size 0) | 0 | Unused83_DeadBuilder | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). Also dead 0-ref builder `0x6FCAA8E0` (`0x6FCAA947`, `sendsites.py` dead-code hit). |
| `0x84` | unframeable (size 0) | 0 | Unused84_DeadBuilder | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). Also dead 0-ref builder `0x6FCAA890` (`0x6FCAA8CD`, `sendsites.py` dead-code hit). |
| `0x85` | unframeable (size 0) | 0 | Unused85 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x86` | unframeable (size 0) | 0 | Unused86 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x87` | unframeable (size 0) | 0 | Unused87 | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0x88` | unframeable (size 0) | 0 | Unused88_DeadBuilder | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). Also dead 0-ref builder `0x6FCAA810` (`0x6FCAA877`, `sendsites.py` dead-code hit). |
| `0x89` | reachable | 2 | SpecialQuestEvent | [G] D2Game.dll `0x6FC55090` @ `0x6FC55491`, `0x6FC559C0` (`QUESTS_SyncPlayerQuestLogAndPacket89_6FC559C0`) @ `0x6FC559FA`, +1 more; D2Client `0x6FB5BFA0`. |
| `0x8A` | reachable | 6 | NPCWantsInteract | [G] D2Game.dll `0x6FCAA770` (`D2NET_SendPacket0x06BytesToClient`) @ `0x6FCAA78D`; 3 live callers: `0x6FC54FE2`/`0x6FC54FFC` (`0x6FC54EA0`) and `0x6FCC7BFB` (`0x6FCC7A10`); D2Client `0x6FB5DB30`. |
| `0x8B` | mp-only | 6 | PlayerPartyRelation | [uncovered] D2Game.dll `0x6FD10130` (`D2GAME_PARTY_Send0x8BPartyRelationStatus`) @ `0x6FD101C1`; D2Client `0x6FB5D800`. |
| `0x8C` | mp-only | 11 | RelationshipUpdate | [uncovered] D2Game.dll `0x6FCAC690` (`S2C_Send11BytePacketToPlayerUnit_6FCAC690`) @ `0x6FCAC6AC`, `0x6FCAC690` (`S2C_Send11BytePacketToPlayerUnit_6FCAC690`) @ `0x6FCAC6BD`, `0x6FD10480` (`D2GAME_PARTY_SyncAllPlayerRelationsOnJoin`) @ `0x6FD1058C`; cb `0x6FCAC690` loaded into ebx at `0x6FCAD01D`, `0x6FD10613`, `0x6FD106BA`; D2Client `0x6FB5D7B0`. |
| `0x8D` | reachable | 7 | AssignPlayerToParty | [G] D2Game.dll `0x6FCAC570` (`D2GAME_PACKET_SendPlayerPartyRelationship`) @ `0x6FCAC5C9`, `0x6FCAC570` (`D2GAME_PACKET_SendPlayerPartyRelationship`) @ `0x6FCAC5DB`, `0x6FCAC5F0` (`S2C_Send7BytePacketToPlayerUnit_6FCAC5F0`) @ `0x6FCAC60C`, +1 more; cb `0x6FCAC5F0` loaded into ebx at `0x6FCACFF6`; D2Client `0x6FB5D780`. |
| `0x8E` | reachable | 10 | CorpseAssign | [G] D2Game.dll `0x6FC4C120` (`GAME_SyncNewClientWithExistingPlayers`) @ `0x6FC4C260`, `0x6FCAC530` (`S2C_Send10BytePacketToPlayerUnit_6FCAC530`) @ `0x6FCAC54C`, +1 more; cb `0x6FCAC530` loaded into ebx at `0x6FC57C60`, `0x6FC752BF`, `0x6FC996DF`, `0x6FC999BC`, `0x6FCACF91`; D2Client `0x6FB5D130`. |
| `0x8F` | reachable | 33 | Pong | [uncovered] D2Game.dll `0x6FC6A780` @ `0x6FC6A8D7`, `0x6FCAA730` @ `0x6FCAA765`; D2Client `0x6FB5BF40`. |
| `0x90` | mp-only | 13 | PartyMemberMapPos | [uncovered] D2Game.dll `0x6FCAE2A0` (`NET_SendPacket7F_PartyMemberLifeAndLevel_6FCAE2A0`) @ `0x6FCAE39D`; D2Client `0x6FB5D220`. |
| `0x91` | reachable | 26 | SetNPCTalk | [uncovered] D2Game.dll `0x6FC55B60` (`QUESTS_SendNpcIntroPacket91_6FC55B60`) @ `0x6FC55BF0`; D2Client `0x6FB5C750`. |
| `0x92` | mp-only | 6 | RemoveObjectTrade | [uncovered] D2Game.dll `0x6FC90C90` (`PLRTRADE_BroadcastClearMercUnitCallback113c_6FC90C90`) @ `0x6FC90CD6`, `0x6FC916D0` (`PLRTRADE_RollbackPlayerItemsToSnapshot_6FC916D0`) @ `0x6FC9170E`; D2Client `0x6FB5E230`. |
| `0x93` | excluded (no live send-site) | 8 | Unknown0x93 | Dead code only in D2Game.dll: sole builder `0x6FCAB540` (`0x6FCAB551: mov byte ptr [esp], 0x93`, call sites `0x6FCAB572` / `0x6FCAB58D`) has 0 incoming E8/E9/reloc/export refs (rebuts `sendsites.py` hit `0x6FCAB572`); D2Client.dll `0x6FB5D3D0`. |
| `0x94` | reachable | -1 (var) | BaseSkillLevels | [uncovered] D2Game.dll `0x6FCAB5A0` @ `0x6FCAB6E0` (`0x6FCAB666: mov byte ptr [ebp], 0x94`, heap buffer); D2Client `0x6FB5C880`. |
| `0x95` | reachable | 13 | HPMPPotUpdate | [T-only] D2Game.dll `0x6FCAB7F0` (`NET_SendPacket95_LifeManaStamina_6FCAB7F0`) @ `0x6FCAB8A7` (`0x6FCAB806: push 0x95; call Fog_BitWrite 0x6FC2A2CE`); D2Client `0x6FB5EBE0`. |
| `0x96` | reachable | 9 | WalkVerify | [T-only] D2Game.dll `0x6FCAB750` (`NET_SendPacket96_WalkVerify_6FCAB750`) @ `0x6FCAB7E3` (`0x6FCAB766: push 0x96; call Fog_BitWrite 0x6FC2A2CE`); D2Client `0x6FB5D950`. |
| `0x97` | reachable | 1 | WeaponSwitch | [G] D2Game.dll `0x6FCAA670` @ `0x6FCAA681`, `0x6FCF8EA0` (`ITEMS_SwitchWeaponSlots_6FCF8EA0`) @ `0x6FCF9243`, `0x6FD0CC90` @ `0x6FD0CF21`; D2Client `0x6FB5BF50`. |
| `0x98` | reachable | 7 | EvilHut | [G] D2Game.dll `0x6FCAA6C0` (`NET_SendPacket98_UnitWordValue_6FCAA6C0`) @ `0x6FCAA6EA`; D2Client `0x6FB5D4F0`. |
| `0x99` | reachable | 16 | SkillTriggeredOnTarget | [G] D2Game.dll `0x6FCAD210` (`NET_SendUnitTargetedSkillAction`) @ `0x6FCAD2A7`, `0x6FCAD3BF` (dynamic `0x4C`/`0x99` via `sete/dec/and 0x4D/add 0x4C`); D2Client `0x6FB5F0F0`. |
| `0x9A` | reachable | 17 | SkillTriggeredOnLocation | [G] D2Game.dll `0x6FC9ADF0` @ `0x6FC9AEAF`, `0x6FCAD210` @ `0x6FCAD35F` (dynamic `0x4D`/`0x9A`); D2Client `0x6FB5F090`. |
| `0x9B` | reachable | 7 | MercReviveCost | [G] D2Game.dll `0x6FCAA690` (`NET_SendPacket9B_MercReviveInfo_6FCAA690`) @ `0x6FCAA6AC`, `0x6FCB7420` (`PETS_CleanupOrMarkDeadPetSlot_6FCB7420`) @ `0x6FCB75B2`; D2Client `0x6FB5E1E0`. |
| `0x9C` | reachable | -1 (var) | ItemActionWorld | [G+T] D2Game.dll `0x6FCAD3D0` (`S2C_SendPacket9C_ItemActionWorld113c`) @ `0x6FCAD4E5`; D2Client `0x6FB5E080`. |
| `0x9D` | reachable | -1 (var) | ItemActionOwned | [G+T] D2Game.dll `0x6FCAB0F0` (`NET_SendPacket9D_ItemActionOwned_6FCAB0F0`) @ `0x6FCAB1C7`; D2Client `0x6FB5E870`. |
| `0x9E` | reachable | 7 | MercAttributeByte | [G+T] D2Game.dll `0x6FCABC20` (`NET_SendPacket9E9FA0_StatValue_6FCABC20`) @ `0x6FCABC89`; D2Client `0x6FB5EA40`. |
| `0x9F` | reachable | 8 | MercAttributeWord | [G+T] D2Game.dll `0x6FCABC20` (`NET_SendPacket9E9FA0_StatValue_6FCABC20`) @ `0x6FCABCC1`; D2Client `0x6FB5EA40`. |
| `0xA0` | reachable | 10 | MercAttributeDword | [G+T] D2Game.dll `0x6FCABB10` (`NET_SendPacketA0A1A2_StatDelta_6FCABB10`) @ `0x6FCABC06`, `0x6FCABC20` (`NET_SendPacket9E9FA0_StatValue_6FCABC20`) @ `0x6FCABCF3`; D2Client `0x6FB5EA40`. |
| `0xA1` | reachable | 7 | MercExpByte | [G+T] D2Game.dll `0x6FCABB10` (`NET_SendPacketA0A1A2_StatDelta_6FCABB10`) @ `0x6FCABB71`, `0x6FCABB10` (`NET_SendPacketA0A1A2_StatDelta_6FCABB10`) @ `0x6FCABB8F`; D2Client `0x6FB5EA40`. |
| `0xA2` | reachable | 8 | MercExpWord | [G+T] D2Game.dll `0x6FCABB10` (`NET_SendPacketA0A1A2_StatDelta_6FCABB10`) @ `0x6FCABBBB`, `0x6FCABB10` (`NET_SendPacketA0A1A2_StatDelta_6FCABB10`) @ `0x6FCABBDA`; D2Client `0x6FB5EA40`. |
| `0xA3` | reachable | 24 | AuraStatSkill | [G+T] D2Game.dll `0x6FCABA90` (`NET_SendPacketA3_AuraTargetSkill_6FCABA90`) @ `0x6FCABAFF`; D2Client `0x6FB5EFB0`. |
| `0xA4` | reachable | 3 | MonsterSpecialSkill | [G] D2Game.dll `0x6FC9ADF0` (`UNIT_FlushEventNotifyQueueToClient`) @ `0x6FC9AF05`; D2Client `0x6FB5D760`. |
| `0xA5` | reachable | 8 | StateSkillEffect | [G] D2Game.dll `0x6FCABA10` (`NET_SendPacketA5_StateSkill_6FCABA10`) @ `0x6FCABA3E`; D2Client `0x6FB5F7F0`. |
| `0xA6` | excluded (no live send-site) | -1 (var) | SpecialMessageA6 | Dead code only in D2Game.dll: sole builder `0x6FCAA5D0` (`0x6FCAA5F1: mov byte ptr [esp+8], 0xA6`, call site `0x6FCAA63F`) has 0 incoming E8/E9/reloc/export refs (rebuts `sendsites.py` hit `0x6FCAA63F`); D2Client.dll `0x6FB5BF20`. |
| `0xA7` | reachable | 7 | DelayedState | [G+T] D2Game.dll `0x6FC9A5E0` (`UNIT_SendGfxStatesBitstreamToClient`) @ `0x6FC9A8A0`; D2Client `0x6FB5DEB0`. |
| `0xA8` | reachable | -1 (var) | SetState | [G+T] D2Game.dll `0x6FC9A5E0` (`UNIT_SendGfxStatesBitstreamToClient`) @ `0x6FC9A86F`; D2Client `0x6FB5DD70`. |
| `0xA9` | reachable | 7 | EndState | [G+T] D2Game.dll `0x6FC9A5E0` (`UNIT_SendGfxStatesBitstreamToClient`) @ `0x6FC9A8EC`; D2Client `0x6FB5DD30`. |
| `0xAA` | reachable | -1 (var) | AddUnitState | [G+T] D2Game.dll `0x6FC9A940` (`UNIT_SendAllStatesBitstreamToClient`) @ `0x6FC9AC3D`; D2Client `0x6FB5DB90`. |
| `0xAB` | reachable | 7 | NPCHeal | [G+T] D2Game.dll `0x6FCABA50` (`NET_SendPacket0xAB_UnitHeal113c_6FCABA50`) @ `0x6FCABA81`; D2Client `0x6FB5D0B0`. |
| `0xAC` | reachable | -1 (var) | AssignNPC | [G] D2Game.dll `0x6FCACA20` (`D2GAME_PACKET_SendMonsterAssign`) @ `0x6FCACF62`; D2Client `0x6FB5E420`. |
| `0xAD` | unframeable (size 0) | 0 | UnusedAD | D2Net.dll `0x6FBFA900` (file offset `0xA900`) entry = `0` (unframeable slot); D2Client `0x6FB5C520` (`cli_sz=0`). |
| `0xAE` | excluded (no live send-site) | -1 (var) | WardenRequest | Dead code only in stock 1.13c D2Game.dll: sole builder `0x6FCAA4F0` (`0x6FCAA517: mov byte ptr [esp+8], 0xAE`, call site `0x6FCAA535`) has 0 incoming E8/E9/reloc/export refs (rebuts `sendsites.py` hit `0x6FCAA535`); Battle.net external Warden anti-cheat only (`D2Client.dll` `0x6FB5D630` gates on BNet mode `[0x6FBCC394] == 2|3`). |
| `0xAF` | reachable | -1 (var) | CompressionInfo | [T-only] D2Net.dll transport layer (emitted directly via `D2Net.#10002` `0x6FBF63E0` from `0x6FBF6560` @ `0x6FBF6575`, `0x6FBF6540` @ `0x6FBF6556`, and `0x6FBF7540` `D2Net.#10034` @ `0x6FBF75B0`); D2Client `0x6FB5D450`. |

## Uncovered Reachable Opcodes (`LIST - G`, 32 Opcodes)

Every remaining uncovered reachable opcode (`LIST - G`) falls into one of four verified structural categories:

- **Category 1 — `D2Game.#10024` (`SendUpdates`) out-of-window & direct-buffer bypass (`8` opcodes — closed for play traces in `#2098`)**: `0x16`, `0x18`, `0x19`, `0x1A`, `0x1B`, `0x1C`, `0x95`, `0x96`.
  - `0x18`, `0x19`, `0x1A`, `0x1B`, `0x1C`, `0x95`, `0x96` (all 7 D2TV-backed in `T`) are emitted inside `D2Game.#10024` (`SendUpdates` -> `0x6FC4D500` -> `0x6FC4BE20` -> `0x6FCEC030`) after `p_UpdateGames(1)` returns. Legacy K1–K6 `.oracle.ndjson.gz` goldens (`G`) keep `"s2c"` strictly in-frame, while `#2098` extends `d2oracle.c` + `d2host-113c.c` (`"s2cOutOfFrame": true`, `"s2cPost"`) so all 7 opcodes + out-of-frame gold `0x1D..0x1F` are captured and strictly verified with zero dropped packets across all `158` committed `.dll-trace.ndjson.gz` play traces (`27,511` F3+ packets; see `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md`).
  - `0x16` (`GroundUnitBatch` / `AddUnitBatch`) is flushed inside `NET_FlushPacket16_GroundUnitBatch_6FCAA2A0` directly into `[pClient + 0x1B8]` inside `0x6FC4D500` when `[0x6FD31C38]` (`"Diablo II"\"PlayerPos"`) is non-zero; `#2098` hooks `0x6FCAA2A0` (`pkt16_wrap`) in `d2oracle-oof.dll` to capture `0x16` into `"s2cPost"` (verified by 36 authentic captures in `tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz`) and compares all `9*nCount+13` bytes strictly without masking because `0x6FCAA442..0x6FCAA44B` zero-fills client chunks on acquisition.
- **Category 2 — Pre-Frame-1 handshake, session-join/load, Queue-0 ping, and disconnect (`12` opcodes)**: `0x00`, `0x01`, `0x02`, `0x06`, `0x0B`, `0x5E`, `0x5F`, `0x7B`, `0x7E`, `0x8F`, `0x94`, `0xAF`.
  - `0xAF` (D2TV-backed in `T`) is sent by `D2Net.dll` during initial client handshake (`d2host-113c.c`) before `d2oracle.dll` attaches.
  - `0x00`, `0x01`, `0x02`, `0x06` are emitted during pre-F1 handshake (`0x6FC4AC60`, `0x6FC4C2D0`) or session disconnect (`0x6FC4DC70` / `D2Net.#10002`); Step-11 `C2S 0x6B` join packets (`0x0B`, `0x5E`, `0x5F`, `0x7B`, `0x7E`, `0x94`, `0x95`, etc.) are captured in Frame 2's `"s2cPre"` on `"s2cOutOfFrame": true` traces (`#2098`; `0x6FCEC030` join sync group strictly compared 158/158, while the 7 `#2097`-domain F2 `s2cPre` classes remain explicitly documented as OPEN in `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md` §9).
  - `0x8F` (`Pong`) is emitted inside Queue-0 C2S `0x6D` (`Ping`) handler `0x6FCEAF30 -> 0x6FC6A780` (`0x6FC6A8D7`) and is captured in `"s2cPre"` via `d2host-113c-oof.exe`'s `q0 <frame> <hex>` Queue-0 directive (verified end-to-end against the live TS kernel by `tests/fixtures/oracle/play/probes/q0-ping-town-walk.{d2play.json,dll-trace.ndjson.gz}`).
- **Category 3 — Multiplayer-only (`8` opcodes, retained in `LIST`)**: `0x10`, `0x5C`, `0x78`, `0x79`, `0x8B`, `0x8C`, `0x90`, `0x92`.
  - Require a second live client in the game session (`0x10` explicitly skips the moving player's own client at `0x6FCEE1C2`; `0x5C` player-leave; `0x78`/`0x79` trade; `0x8B`/`0x8C` party/hostility relation; `0x90` party map ping; `0x92` remove unit from other client).
- **Category 4 — Remaining single-player in-frame edge cases (`4` opcodes)**: `0x62`, `0x6A`, `0x73`, `0x91`.
  - `0x62` (`CloseActiveInteract`): requires leaving town or triggering a quest-NPC despawn (`ACT2Q6` Jerhyn, `ACT5Q3` Frozen Anya, `ACT1Q4` Cain) while an NPC interaction node remains open (`MONSTER_CloseAllNpcInteractionsAndNotify_6FC68410`).
  - `0x6A` (`NPCAction`): requires a monster entering `MONMODE_KNOCKBACK` (`animMode == 6`) while retaining a non-null path target unit (`D2GAME_MONSTER_SendMonsterMovementSync_6FD135C0`).
  - `0x73` (`CreateMissile`): requires syncing an active `ClientSend == 1` missile (`pMissilesTxt + 0x04` bit 5, `pMissile + 0xC8` bit 10) into a newly entered room while the room remains active (`MISSILE_SendSyncPacket73_6FC8F740`).
  - `0x91` (`SetNPCTalk`): requires re-entering a town act with non-zero `pQuestIntroBits` (`w4 + 28`, `QUESTS_SendNpcIntroPacket91_6FC55B60`).

## Legacy Pre-S2C Zero-S2C Oracle Recordings (16 Files)

The following **16** legacy `.oracle.ndjson.gz` fixtures were recorded before `d2oracle.dll` S2C capture (`s2c: true`) was enabled and are intentionally preserved untouched because existing regression tests (`trace-diff.test.ts`, `headless-host.test.ts`) and 16 corresponding `.divergence.json` snapshots under `docs/oracle/k{1,3,4}-replay/` pin their exact legacy frames:

- `a1-town-walk`
- `a1c-bloodmoor-fallen`
- `p52-amazon-defense`
- `p52-amazon-valkyrie`
- `p52-barbarian-warcries`
- `p52-necromancer-curses`
- `p52-necromancer-poison-golem`
- `p52-paladin-auras`
- `p52-paladin-merc-aura`
- `p52-sorceress-elemental`
- `p52-sorceress-fire-dot`
- `k4-act1-quest`
- `k4-act2-quest`
- `k4-act3-quest`
- `k4-act4-quest`
- `k4-act5-quest`
