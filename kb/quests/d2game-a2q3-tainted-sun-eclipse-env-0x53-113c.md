# Diablo II v1.13c Environment Cycle Broadcast (`D2Game:0x6FC4CA20`) & Act 2 Quest 3 (`a2q3`) Tainted Sun Eclipse (`S2C 0x53`)

## Authoritative Binary Sources
- `D2Game.dll` (v1.13c, image base `0x6FC20000`):
  - `0x6FC4CA20..0x6FC4CB58` (`GAME_StepActEnvironmentCycles`, `__stdcall(pGame)`, `ret 4`): steps environment cycles for all 5 acts (`pGame->pAct[0..4]` at `pGame + 0xBC`) and sends per-act `S2C 0x53` updates to matching clients.
  - `0x6FCBD610` (`CLIENT_SendLoadActAndEnvStatePackets`): sends `S2C 0x03` (`LoadAct`) followed by `S2C 0x53` built from `ENV_GetCycleState(pGame->pAct[pClient->nAct])`.
  - `0x6FCE5100` (`ACT2Q3_SendEclipseStartEnvPacket`) & `0x6FCE5190` (`ACT2Q3_SendEclipseEndEnvPacket`): activate/clear `pAct[1]` eclipse via `ENV_InitEclipseEnvironment` (`D2Common:0x6FD87CA0`) / `ENV_ResetDefaultEnvironment` (`D2Common:0x6FD87C20`) and broadcast `S2C 0x53` to all clients with `pClient->nAct (+0x1AC) == 1`.
  - `0x6FCE6A30` (`ACT2Q3_Callback02_ChangedLevel`): triggers eclipse (`bEclipse = 1`, `Word 11 |= 0x0004`) when entering `L44` (`Lost City`) with `a2q3` open.
  - `0x6FCE5E90` (`ACT2Q3_OperateObj149_TaintedSunAltar`): shatters `Objects.txt 149` in `L61` (`Claw Viper Temple Level 2`), drops `vip ` (Viper Amulet), sets `Word 11 |= 0x2002`, and ends the eclipse (`bEclipse = 0`).
  - `0x6FCE6B30` (`ACT2Q3_Callback01_NpcDeactivate`) & `.data` dialog table `0x6FD241F8`:
    - Group `0` (`0x15C`, Drognan intro/mid-quest) does not complete `a2q3`.
    - Group `3` (`0x16A..0x174`, including `0x173`, Drognan completion) sets `Word 11 |= 0x0001` (`QFLAG_REWARDGRANTED`) and chains into `a2q4` (`Word 12`).
- `D2Common.dll` (v1.13c, image base `0x6FD50000`):
  - `0x6FD873B0` (`#11062` `ENV_GetCycleState`): reads `pEnv = pAct->pEnvironment (+0x04)` and outputs `dwCycleIndex (+0x00)`, `dwTicks (+0x08)`, and `bEclipse (+0x30)`.
  - `0x6FD87660` (`#11045` `ENV_StepCycle`): advances `pEnv` via `0x6FD87570` (`ENVIRONMENT_ApplyCycleColors`) and returns `1` whenever `(dwTicks / dwCyclePeriod)` moved by `> 16` degrees from `nPrevDegrees (+0x34)` or `dwCycleIndex`/`nTimeOfDay` changed.
  - `0x6FD87CA0` (`#11063` `ENV_InitEclipseEnvironment`) & `0x6FD87C20` (`#11061` `ENV_ResetDefaultEnvironment`): set/clear `pEnv->bEclipse (+0x30)` and reset cycle parameters.

## Exact `D2Game.dll@0x6FC4CA20` Control Flow

For each `nAct` in `0..4` (`edi = pGame + 0xBC + nAct * 4`):

1. Load `pAct = [edi]`. If `pAct == 0`, skip to next act (`0x6FC4CB38`).
2. Call `D2Common.ENV_StepCycle(pAct, nAct)` (`0x6FC2B2FA`). If it returns `0`, skip to next act.
3. Call `D2Common.ENV_GetCycleState(pAct, &nCycleIdx, &dwTicks, &bEclipse)` (`0x6FC2AEFE`) on **this act's `pAct`** (not `pAct[0]`).
4. Build the 10-byte `S2C 0x53` payload directly from that `ENV_GetCycleState` output:
   - `[0] = 0x53`
   - `[1..4] = nCycleIdx` (`u32 LE`)
   - `[5..8] = dwTicks` (`u32 LE`)
   - `[9] = bEclipse` (`u8`)
5. Walk `pClient = pGame->pClientList (+0x88)` via `pClient->pNext (+0x4A8)`:
   - Resolve `pUnit`: if `(pClient->dwFlags (+0x3D4) & 1) != 0`, `pUnit = [pClient + 0x174]`; else if `[pClient + 0x174] != 0`, call `SUNIT_GetServerUnit([pClient + 0x1A8], [pClient + 0x16C], [pClient + 0x170])` (`0x6FD003A0`) and zero `[pClient + 0x174]` if `0`.
   - If `pUnit == 0`, skip to next client (`0x6FC4CB26`).
   - Call `D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats(pGame, pUnit, 0)` (`0x6FCF51A0`) and `D2Common.UNITS_SetUnitUpdateFlags(pUnit, 1)` (`0x6FC2A9A6`).
   - Check `pClient->dwClientState (+0x04) == 4` AND `pClient->nAct (+0x1AC) == nAct`.
   - If both hold, queue the 10-byte `S2C 0x53` packet via `NET_QueuePacketToClientBuffer` (`0x6FCAA3E0`).

## Defects Fixed & Class-of-Bug Sweep

Prior `GAME_StepActEnvironmentCycles113c` in `src/d2kern-113c/game/boot-init-gap-a-113c.ts` had four mismatches against `0x6FC4CA20`:

1. Overwrote `(nCycleIdx, dwTicks, bEclipse)` with `pGame->pAct[0]` outside the `nAct` loop instead of sending each stepped act's own `ENV_GetCycleState(pAct)`.
2. Read `pClient + 0x16D` (a byte inside `nUnitType`) instead of `pClient + 0x1AC` (`pClient->nAct`).
3. Computed byte `9` from an optional `checkAct2EclipseQuest` callback (never supplied by the replay loop, so always `0`) instead of `bEclipse` from `ENV_GetCycleState(pAct)`.
4. Broadcast outside the per-act loop to every in-game client regardless of `pClient->nAct`, causing `S2C 0x53` byte `9` (`0x00` vs real-DLL `0x01`) to diverge whenever Act 2's eclipse ticked in `L44`/`L45`/`L58`/`L61`/`L65`.

### Sibling Sweep (`src/d2kern-113c/`)
- Audited all `0x16d` occurrences across `src/d2kern-113c/`: all remaining references are `D2ObjectsTxt + 0x16D` or line numbers; `boot-init-gap-a-113c.ts` was the sole `pClient + 0x16D` bug.
- Verified all sibling `S2C 0x53` emitters (`0x6FCBD610` in `k2-w4b6-113c.ts`, `0x6FCE5100` & `0x6FCE5190` in `k2-w5b5-113c.ts`) and `D2Common` `ENV_*` helpers (`src/d2kern-113c/common/env.ts`, `src/d2kern-113c/common/drlg/drlg.ts`) already read `pClient + 0x1AC` and `pEnv->bEclipse (+0x30)` directly.
