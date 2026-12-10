# D2Game.dll `SUNITDMG_KillMonster` (`0x6FCFEEE0`) & `MONSTER_StartDeath` (`0x6FC96270`) Kill Score, `UNITFLAG_NOEXP`, and `pMonReg->dwKills` (v1.13c)

## Summary

Two distinct monster-death invariants in `D2Game.dll` govern kill accounting across resurrected monsters and quest clear counters (such as Act 1 Quest 1 Den of Evil):

1. **`UNITFLAG_NOEXP` (`0x04000000`) gates ONLY experience distribution (`0x6FCFEA00`), NEVER `ARENA_ProcessKillScoreUpdate` (`0x6FCD2940`, `S2C 0x65`) or quest kill notifications.**
2. **`MONSTER_StartDeath` (`0x6FC96270`) increments `pMonReg[spawnLevelId]->dwKills` (`+0x2D0`) on every hostile monster death** (unless `pMonData->bFlags (+0x5C) & 2` or `UNIT_GetAlignment(mon) != 0`), balancing Fallen Shaman resurrections (`0x6FC983B0`, which decrement `pMonReg+0x2D0`) and driving `ACT1Q1_OnMonsterKilled` (`0x6FC85760`) remaining-monster counts (`spawned (+0x2CC) - killed (+0x2D0)`).

## Disassembly Proof (`samples/d2/D2Game.dll`)

### 1. `SUNITDMG_KillMonster` (`0x6FCFEEE0`) -> `MONSTER_ExecuteEventsWrapper` (`0x6FC977F0`) -> `ARENA_ProcessKillScoreUpdate` (`0x6FCD2940`)

In `0x6FC977F0` (`MONSTER_ExecuteEventsWrapper`):
- Checks `test DWORD PTR [pVictim+0xC4], 0x04000000` (`UNITFLAG_NOEXP`, set on Fallen resurrected by a Fallen Shaman, Blood Raven summons, etc.).
- When set, skips ONLY `SUNITDMG_DistributeExperience` (`0x6FCFEA00`).

Immediately after `0x6FC977F0` returns inside `SUNITDMG_KillMonster` (`0x6FCFEEE0`):
- Calls `ARENA_ProcessKillScoreUpdate` (`0x6FCD2940`) unconditionally, emitting `S2C 0x65` (`PlayerKillCount`) even when the victim carried `UNITFLAG_NOEXP`.
- Dispatches `QUESTS_OnMonsterKill` when the monster is not flagged `UNITFLAG_SUMMON_NO_QUEST` (`0x80000000`).

### 2. `MONSTER_StartDeath` (`0x6FC96270`, `0x6FC962AC..0x6FC962EE`)

```asm
; Inside MONSTER_StartDeath (0x6FC96270):
; If monster is UNIT_MONSTER (1) and (pMonData->bFlags (+0x5C) & 2) == 0:
;   nLevelId = pMonData->dwSpawnLevelId (+0x58)
;   pMonReg  = pGame->pMonReg[nLevelId] ([pGame + 0xF0 + nLevelId * 4])
;   if (pMonReg != NULL && UNIT_GetAlignment(pMonster) == 0):
;     pMonReg->dwKills (+0x2D0) += 1
```

## Class-of-Bug Sweep

1. Split `onMonsterArenaKillScore` out of `onMonsterAwardKillExp` across `MonsterSliceWorldLike113c`, `FallenSliceWorld113c`, `MONSTER_StartDeath113c`, and `attachSliceWorldCallbacks113c` so `ARENA_ProcessKillScoreUpdate113c` (and non-deferred `QUESTS_OnMonsterKill113c`) runs unconditionally on every killed monster regardless of `UNITFLAG_NOEXP`.
2. Added the missing `pMonReg[lvlId]->dwKills (+0x2D0)` increment to the `isMonsterSliceWorldK2` branch of `MONSTER_StartDeath113c` in `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`, matching the existing `dllAbi` branch and `D2Game.dll@0x6FC962AC..0x6FC962EE`.
