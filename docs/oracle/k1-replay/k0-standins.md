# K1 replay: K0 stand-ins (bound or wired, but not 1:1)

These symbols drive the a1-town-walk / a1c-bloodmoor-fallen replays today but are **not** faithful
ports of the DLL function they name (or used to name). Each one is manifest debt: replace it with
the real port listed below. Once the real port is wired, delete the stand-in and its binding.

| TS symbol (`src/d2kern-113c/game/replay-kernel-113c.ts`) | Bound VA | Why it is not 1:1 | Replaced by |
|---|---|---|---|
| `AI_TownNpc113c` | `0x6FC3DB40` | AI state (home position, node-4/node-7 waypoints, retry counters) is kept in the JS map `TOWN_NPC_AI_BY_UNIT`, not in `pMonsterData->pAiControl` / `D2MapAIStrc` memory. Waypoints come from DRLG room preset `D2MapAIStrc` chains. | 1:1 port of `0x6FC3DB40` that reads and writes the in-memory AI control and map-AI structs. |
| `AI_FollowDs1NpcPath113c` | `0x6FC3BBC0` | Uses the same JS-side `TownNpcUnitState113c` instead of `pPresetUnit->pSaveChain` / `D2MapAIStrc` in memory. | 1:1 port of `0x6FC3BBC0` on the map-AI chain that `ROOM_SpawnPresetUnit113c` (`0x6FD013B0`) hands to `pMonsterData->pAi + 0x38`. |
| `AI_WarrivGreet113c` | `0x6FC39C20` | Thin wrapper over the stand-in town NPC state above. | 1:1 port of `0x6FC39C20`. |
| `GAME_UpdateGameFrame113c` → `stepFallenSliceFrame113c` | `0x6FC4E050` (registry) | K0 slice frame driver driving `GAME_UpdateActRooms113c` (`0x6FC4CBE0`), `EVENT_UpdateTimers113c` with TS-side event routing, and end-of-frame flag sweep. Some real `0x6FC4E050` callees are still being aligned. | 1:1 port of `0x6FC4E050` once all callees are ported. |

Retired stand-ins:
- `C2S_Dispatch113c` / `C2S_DispatchFromMem113c` (`0x6FCEC550`) — retired in favor of the table-driven 103-entry `0x6FD1A078` dispatcher (`src/d2kern-113c/game/c2s-dispatch-113c.ts`), dispatching all 91 non-null handlers by exact `D2Game.dll` VA with exact `0x6FCEC67C` jump-table gates and return-code propagation.
- `SLICE_StreamTownRoomWindow113c` (previously `0x6FC4CBE0`) & `SLICE_UpdateAllRooms113c` (previously `0x6FC6B400`) — permanently deleted from `src/d2kern-113c/game/replay-kernel-113c.ts` (along with `ACT1_TOWN_DS1_PRESETS_113C` in `tables-bootstrap-113c.ts`); replaced by `GAME_UpdateActRooms113c` (`0x6FC4CBE0`) + `CLIENTS_UpdatePlayerRoom113c` (`0x6FC6B400`) on real DRLG-generated rooms.

## Act room population: status

The real F150/F151 pipeline (a1c-bloodmoor-fallen `gs` divergence: 3 × 169 MonDen rolls + 2 object
seeds = 509 LCG steps) is ported on the D2Game side but not wired into the replay yet:

- `GAME_UpdateActRooms113c` `0x6FC4CBE0`, `ROOM_TickSeedAndAmbientSpawn113c` `0x6FC67950`,
  `REGPOP_RollAmbientSpawn113c` `0x6FC67820`, `REGPOP_SpawnAmbientPack113c` `0x6FC67660`
  (`game/act-rooms-113c.ts`).
- `ROOM_SpawnPresetUnits113c` `0x6FD01430`, `ROOM_SpawnPresetUnit113c` `0x6FD013B0`,
  `SUNIT_CreatePresetUnit113c` `0x6FD012D0`, `OBJECTS_InitPresetQuestObject113c` `0x6FC55E50`
  (`game/room-presets-113c.ts`).
- `OBJECTS_PopulateRoom113c` `0x6FC4F0D0`, `OBJECTS_CanPopulateRoom113c` `0x6FC4EEA0`
  (`game/objects-populate-113c.ts`; spawner table `0x6FD2E190`, entry 3 = Lane G `0x6FC52CE0`), and
  `OBJECTS_SpawnRandomObjectInRoom113c` `0x6FC51E20` (the per-object game-seed step: 2 of the 509 at F151).
- `REGPOP_PopulateRoomMonsters113c` `0x6FC67A20` (Lane G, rarity dispatch fixed in db0aefc1).

Still open: `0x6FC400E0`, `0x6FC4EAD0`, the other 8 object spawners of `0x6FD2E190`, object init / placement (`0x6FC4F300`, `0x6FD00F40`), monster/object creation
(`0x6FC67CF0`, `0x6FD01D90`, `MONSTER_Create` `0x6FD0EF10`), and the D2Common activation of the
`D2RoomExStrc`s that the F2 boot snapshot does not contain.
