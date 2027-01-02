# Act 5 Group A5G5 (`L128..L132`): `545:baaltaunt`, Throne Waves, `Obj 563`, and `A5Q6` Endgame (`1.13c`)

Binary- and MPQ-verified mechanics for Worldstone Keep L1–3 (`L128..L130`), Throne of Destruction (`L131`), and Worldstone Chamber (`L132`) in Diablo II: Lord of Destruction `1.13c`.

## 1. `545:baaltaunt` Reachability in Normal (`L128`, `L129`, `L130`)

Prior investigation (`kb/monsters/a5-nihlathak-halls-normal-umon-reachability-113c.md`) established that `545:baaltaunt` never spawns via `umon` in `L123` Normal. MPQ `LvlPrest.txt` and DS1 inspection shows where `545:baaltaunt` actually spawns in Normal:

- `LvlPrest.txt` rows `1074..1077` (`Act 5 - Baal Prev NEW/NSE/NSW/SEW`, the `Warp 81` stairs-up entrance rooms used by `L128`, `L129`, and `L130`) contain a direct DS1 monster preset (`type=1`, `id=29` in Act 5 `MonPreset.txt` = `baaltaunt`, `MonStats.txt` class `545`).
- All 8 `baal*up01.ds1` / `baal*up02.ds1` variants carry this preset unconditionally across seeds.
- `545:baaltaunt` has `MonStats.killable = 0` (`isKillable = false`, non-targetable atmospheric Baal taunt emitter triggered via `ACT5Q6_RollBaalTauntMonsterIdAndBroadcastPacket50_6FC7A820`), and appears in active unit list `t1` as soon as the `Warp 81` room activates on `L128`, `L129`, or `L130`.

## 2. Throne of Destruction (`L131`): 5 Waves, Baal Morph (`543 -> 559`), and `Obj 563`

Verified from `D2Game.dll` (`samples/d2/D2Game.dll`):

1. **Wave Orchestration (`MONAI_BaalThroneThink`, `0x6FCC8430`)**:
   - Scans radius `0x40` (64 subtiles) around `543:baalthrone` (`(15092, 5012)`). If all hostile monsters inside that 64-subtile radius are cleared (or lured out past `y > 5074`), Baal laughs (`0x11D`), stalls `0xFA` (250) frames, and spawns the next SuperUnique wave (`6FD1B688`: `SU#61..65` -> `62:fallenshaman5`, `105:unraveler5`, `557:baalhighpriest`, `558:venomlord`, `571:baalminion1`).
2. **Post-Wave-5 Morph (`0x6FCC854C..0x6FCC85DB`)**:
   - Once `waveIdx >= 5` and `aliveCount === 0`, Baal calls `MONSTER_MorphMonsterClassId(pUnit, pGame, 0x22F, 1)` (`0x6FCCFC50`), morphing `543` (`0x21F`) into `559` (`0x22F`, `baalthrone` walking form), re-initializes AI via `0x6FCBD230`, applies GFX state `0x8E`, and stalls `5` frames.
3. **Walking into `Obj 563` (`MONAI_WorldstoneMinionThink`, `0x6FCC7410`)**:
   - In `D2Game.dll`, `0x6FCC7410`'s AI dispatch row starts at base `0x6FD2F028` (`{ aiMode: 1, pfnInit: 0, pfnThink: 0x6FCC7410 [at +8 = 0x6FD2F030], pfnAltThink: 0 }`).
   - Because `aiMode == 1`, `AI_DispatchTargetByAiFlag` (`0x6FCBD160` -> `0x6FD13220`) requires a living player within aggro distance (`< 35` subtiles) before invoking `0x6FCC7410`; if the player stands far south (`y >= 5060`), Baal `559` stalls in `25`-frame (`0x19`) increments until a player walks north toward the Throne.
   - Once awakened, `0x6FCC7410` calls `AITARGET_ScanUnitsByModeTable(1, ..., 0x6FCC39E0)` (`0x6FD1B588[1] = { mode: 0, cb: 0 }`) to find `Obj 563` (`0x233`) within `0x19` subtiles, approaches it (`0x6FD12540`), and when `dist < aip1` (`4` in Normal), calls `ACT5Q6_OnWorldstoneChamberEntered` (`0x6FC798B0`, setting `pQuestDataEx[+0x86] = 1` and `bQState = 3`) and frees Baal `559` (`0x6FD020A0`).
4. **Entering `L132` via `Obj 563` (`D2Game_6FC7DF70`)**:
   - `Obj 563` remains in `animMode = 1` (it does not transition to `animMode = 2`). Its operate handler `0x6FC7DF70` checks `pQuestDataEx[+0x86] === 1` and calls `PLAYER_ChangeLevelOrActTransition` (`0x6FCBE170`) to warp the player into `L132` (`0x84`).

## 3. Worldstone Chamber (`L132`): Baal Death, Tyrael (`521`), and `Obj 565` Destruction's End

Verified from `D2Game.dll`:

- Killing `544:baalcrab` invokes `ACT5Q6_OnBaalKilledCompleteQuestAndSpawnPortal` (`0x6FC7FE30`), setting `Woo!` word 40 bits `0 + 13` (`0x2001`) and spawning `baaldeathcontrol` missile `0x271` (`625`, initial remaining frames `~650`).
- `MISSILE_SrvDo_LinearQuest24PortalTrigger` (`0x6FC5F670`) monitors remaining frames on `0x271`; when `remFrames <= 100` (`~550` frames after Baal's death), it invokes `0x6FC7C1F0` to spawn `521:tyrael3` (`0x209`) near Baal's death tile.
- Activating `521:tyrael3` (`C2S 0x13`) triggers `ACT5Q6_Callback00_NpcActivateTyraelSpawnPortal` (`0x6FC7D920` -> `0x6FC7D760`), spawning `Obj 565` (`0x235`, Destruction's End) and setting `pQuestState[+0x9C] = 2`.
- Activating `Obj 565` (`C2S 0x13` -> `ACT5Q6_OnTyraelPortalEnteredTriggerEndgame`, `0x6FC7FD00`) warps the player to `L109` (`0x6D`), sets `pPlayerData+0x4C = 1` (`bBusy`), queues **`S2C 0x61 0x07`**, and sets `Woo!` word 40 bit `10` (`0x0400`, final `w40 = 0x2401`). In Single Player (`bGameType == 3`, matching `d2host-113c.exe`), `CLIENTS_SaveAndDrainAllSinglePlayerClients` (`0x6FC4DE30`) is a no-op so the session stays open for `C2S 0x48` (`ClearPlayerIntro`) + `C2S 0x40` quest-log verification.
