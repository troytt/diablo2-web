# D2Game.dll `GAME_UpdateProgress` (`0x6FC4E050`) Environment Cycles, Frame-1 Logon Order, and Quest Timers (v1.13c)

## Summary

Every simulation frame inside `D2Game.dll@0x6FC4E050` (`GAME_UpdateProgress`) executes act environment ticks, tick-rate metrics, and periodic quest timers in a fixed phase order:

1. **Per-frame act environment cycles** (`0x6FC4CA20`, `GAME_StepActEnvironmentCycles`) and tick-rate metrics (`0x6FC49BE0`, `GAME_UpdateTickRateMetrics`) run on every active act (`pGame->pAct[0..4] != NULL`). On Act 1 fresh single-player logon (`d2host-113c.c` steps 10–12):
   - **Step 10 (Frame 1)**: executes **before** `C2S 0x6B` allocates `pAct[0]`, so `pEnv->dwTicks` stays `0`.
   - **Step 11 (`C2S 0x6B`)**: allocates `pAct[0]` and calls `CLIENT_SendLoadActAndEnvStatePackets` (`0x6FCBD610`), sending logon `S2C 0x03` + `S2C 0x53` with `dwTicks == 0`.
   - **Step 12 (Frame 2)**: `GAME_StepActEnvironmentCycles` steps `pEnv->dwTicks` (`0 -> 1` in Act 1), so Frame `2177` hits the first environment-cycle boundary `0x880` (`2176` ticks) and emits `S2C 0x53` (`Darkness`), `S2C 0x47`, and `S2C 0x48`.
2. **Every-20-frame quest timers** (`0x6FC4E0EE..0x6FC4E101` -> `0x6FC53B70`, `QUESTS_StepQuestTimers`) run **after** `ACT_FreeAllActRoomPortalLists` (`0x6FCBD5B0`) whenever `pGame->dwGameFrame % 20 == 0`.

## Disassembly Proof (`samples/d2/D2Game.dll`)

In `GAME_UpdateProgress` (`0x6FC4E050`):
- `0x6FC4E0C4`: `call 0x6fc4ca20` (`GAME_StepActEnvironmentCycles`) — increments `pEnv->dwTicks` for every non-null `pGame->pAct[i]`.
- `0x6FC4E0C9`: `call 0x6fc49be0` (`GAME_UpdateTickRateMetrics`).
- `0x6FC4E0E9`: `call 0x6fcbd5b0` (`ACT_FreeAllActRoomPortalLists`).
- `0x6FC4E0EE..0x6FC4E101`: checks `dwGameFrame % 20 == 0` -> `call 0x6fc53b70` (`QUESTS_StepQuestTimers`), which increments `pQuestControl->dwTimerTick (+0x14)` and invokes any timer node whose `fireTick < curTick` (`0x6FC53BC5`).

For Act 1 Quest 1 (`Den of Evil`), clearing the Den (`ACT1Q1_OnMonsterKilled_6FC85760`) appends a timer (`QUESTS_AppendQuestTimer_6FC53AF0(m, 8, pQuestData, 0x6FC83B50)`):
- `fireTick = curTick + 8` (`curTick = floor(clearFrame / 20)`).
- Because `QUESTS_StepQuestTimers` checks strict inequality `fireTick < curTick`, `ACT1Q1_TimerPromoteState5_6FC83B50` fires on the 9th subsequent 20-frame boundary (e.g., cleared at F4682 with `curTick = 234`, `fireTick = 242` -> fires at F4860 when `curTick` increments to `243`), emitting `S2C 0x5D` (`5d 01 00 05 00 00`).

## Class-of-Bug Sweep

1. Enabled `GAME_StepActEnvironmentCycles113c` and `GAME_UpdateTickRateMetrics113c` in `GAME_UpdateGameFrame113c` when `world.hasFullDrlg === true` (not only snapshot-hydrated worlds).
2. In `src/server/net/d2gs-kernel-bridge-113c.ts` (`resolveFreshDrlgSpawn` & `handleJoinGame`), masked `pGame->pAct[this.actIdx]` during Frame 1, captured the pre-Frame-2 `D2EnvironmentStrc` tuple `(dwCycleIndex, dwTicks, bEclipse)` before stepping Frame 2, and temporarily restored that pre-Frame-2 tuple around initial logon `CLIENT_SendLoadActAndEnvStatePackets_6FCBD610_113c` (`0x6FCBD610`). This reproduces exact real SP logon order across all 5 Acts: logon `S2C 0x53` emits `dwTicks == 0`, while Frame 3+ continues from post-Frame-2 state (`F2177` `S2C 0x53`/`0x47`/`0x48` in Act 1).
3. Disarmed `armedSliceQuestTimerDefer` (via `flushDeferredSliceQuestTimers113c`) before invoking `QUESTS_StepQuestTimers113c` on `nextFrame % 20 === 0` in full-DRLG worlds (`src/d2kern-113c/game/replay-kernel-113c.ts`), enabling the 19 Act 1–5 quest timer callbacks dispatched at that time (`ACT1Q1`, `ACT1Q2`, `ACT1Q4`, `ACT1Q5`, `ACT1Q6`, and Acts 2–5). `D2Game.dll` has 21 such callbacks; the two that were missing (`0x6FC79CD0` A5Q4, `0x6FC83D20` A1Q3) and the full sweep are in `kb/quests/d2game-quest-timer-callbacks-113c.md`.
