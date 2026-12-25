# `D2Game.dll` `SUNITDMG_ApplySideEffectsAndKill` (`0x6FCFCF20`) — `UNIT_PLAYER` Death Dispatch (`0x6FCFD346` -> `0x6FC98430` -> `0x6FC99E40`)

## Summary

Authoritative Diablo II: Lord of Destruction v1.13c disassembly of player death dispatch inside `SUNITDMG_ApplySideEffectsAndKill` (`D2Game.dll:0x6FCFCF20`), `PLAYER_StartModeOnUnit` (`0x6FC98430`), `PLAYER_ProcessPlayerDeathAndPenalties` (`0x6FC99E40`), `PLAYER_Event3_RegenTick` (`0x6FC99B10`), and `PLAYER_FinishModeAndResetToNeutral` (`0x6FC99850`).

When a lethal hit (melee, missile, or radial AoE) reduces a `UNIT_PLAYER` defender's `STAT_HITPOINTS (6)` to `0` (`RESULTFLAG_DEATH = 0x02`), `D2Game.dll` does **not** route `UNIT_PLAYER` through `SUNITDMG_KillUnit` (`0x6FCFEEE0`, whose mode-change block at `0x6FCFEFAF` is `UNIT_MONSTER`-only). Instead, `0x6FCFD346..0x6FCFD3A3` invokes `PLAYER_StartModeOnUnit` (`0x6FC98430`) with `nPlrMode = 0` (`PLRMODE_DEATH`), which dispatches `0x6FD1A3FC[0]` = `PLAYER_ProcessPlayerDeathAndPenalties` (`0x6FC99E40`).

## Authoritative 1.13c Disassembly (`D2Game.dll`)

### 1. `SUNITDMG_ApplySideEffectsAndKill` (`0x6FCFCF20`) — `UNIT_PLAYER` Dispatch Order (`0x6FCFD1CE..0x6FCFD449`)

- `0x6FCFCFAD..0x6FCFCFD4`: If `STATES_CheckState(pDefender, 0x36)` (`STATE_UNINTERRUPTABLE`) is non-zero and `wResultFlags & 0x02`, toggles `STATE_DEATH_DELAY (0x5C)` and returns early.
- `0x6FCFCFE5`: Branches to `0x6FCFD1CE` when `pDefender->dwUnitType == UNIT_PLAYER (0)`.
- `0x6FCFD1CE..0x6FCFD345`: Evaluates avoidance & block flags first:
  - `0x0080` (`RESULTFLAG_DODGE`) / `0x0100` (`RESULTFLAG_AVOID`) -> `0x6FC98430(..., mode=13)`
  - `0x0200` (`RESULTFLAG_EVADE`) -> `0x6FCFFFD0(..., 0x0C)`
  - `0x8010` (`RESULTFLAG_BLOCK`) -> `0x6FC98550(..., mode=9)`
- **`0x6FCFD346..0x6FCFD3A3` (`RESULTFLAG_DEATH = 0x02`)**:

```asm
6fcfd346: test   al, 0x2                  ; wResultFlags & RESULTFLAG_DEATH (0x02)
6fcfd348: je     0x6fcfd3a6               ; -> knockback (0x08) / gethit (0x04) / 0x4000
6fcfd34a: test   edi, edi                 ; pDefender (UNIT_PLAYER)
6fcfd34c: je     0x6fcfd442
6fcfd352: mov    eax, DWORD PTR [edi+0x10]; pDefender->dwAnimMode
6fcfd355: test   eax, eax                 ; PLRMODE_DEATH (0)?
6fcfd357: je     0x6fcfd442
6fcfd35d: cmp    eax, 0x11                ; PLRMODE_DEAD (17)?
6fcfd360: je     0x6fcfd442
6fcfd366: test   ebx, ebx                 ; pAttacker != NULL?
6fcfd368: jne    0x6fcfd388
; pAttacker == NULL:
6fcfd36a: push   ebx                      ; bForce = 0
6fcfd36b: or     ecx, 0xffffffff          ; dwTargetId = -1
6fcfd36e: push   ecx
6fcfd36f: mov    eax, 0x6                 ; dwTargetType = UNIT_NONE (6)
6fcfd374: push   eax
6fcfd375: push   ebx                      ; nPlrMode = PLRMODE_DEATH (0)
6fcfd376: push   ebx                      ; pSkill = NULL
6fcfd377: mov    eax, esi                 ; eax = pGame
6fcfd379: call   0x6fc98430               ; PLAYER_StartModeOnUnit
...
; pAttacker != NULL:
6fcfd388: mov    ecx, DWORD PTR [ebx+0xc] ; dwTargetId = pAttacker->dwUnitId
6fcfd38b: mov    eax, DWORD PTR [ebx]     ; dwTargetType = pAttacker->dwUnitType
6fcfd38d: push   0x0                      ; bForce = 0
6fcfd38f: push   ecx                      ; dwTargetId
6fcfd390: push   eax                      ; dwTargetType
6fcfd391: push   0x0                      ; nPlrMode = PLRMODE_DEATH (0)
6fcfd393: push   0x0                      ; pSkill = NULL
6fcfd395: mov    eax, esi                 ; eax = pGame
6fcfd397: call   0x6fc98430               ; PLAYER_StartModeOnUnit
```

- `0x6FCFD3A6..0x6FCFD441`: Subsequent checks handle `0x08` (`PLRMODE_KNOCKBACK = 0x13` via `0x6FC98430`), `0x04` (`PLRMODE_GETHIT = 4` via `0x6FC98550`), and `0x4000` (`UNITROOM_RefreshUnit` + `dwFlags |= 0x8000`).

### 2. `PLAYER_StartModeOnUnit` (`0x6FC98430`) -> `0x6FD1A3FC[0]` (`0x6FC99E40`)

- `0x6FC9845B..0x6FC98470`: Calls `SUNIT_GetServerUnit(pGame, dwTargetType, dwTargetId)` (`0x6FD003A0`). If `NULL`, logs and returns early.
- `0x6FC9849B`: Gates via `AITHINK_CanPlayerSwitchToMode(pPlayer, nPlrMode)` (`0x6FC98340`) — returns `1` unconditionally for `nPlrMode == 0` (`PLRMODE_DEATH`).
- `0x6FC984BA`: Gates via `AITHINK_CanPlayerStartSkillOrCast(pPlayer, nPlrMode, 1, pSkill)` (`0x6FC97FA0`) — returns `1` for `nPlrMode == 0` unless `STATE_UNINTERRUPTABLE (0x36)` or already in mode `0`/`0x11`.
- `0x6FC984EB..0x6FC9853C`: Dispatches `0x6FD1A3FC[nPlrMode * 2]`. For `mode 0`, `0x6FD1A3FC[0] == 0x6FC99E40` (`PLAYER_ProcessPlayerDeathAndPenalties`).

### 3. `PLAYER_ProcessPlayerDeathAndPenalties` (`0x6FC99E40`)

Exact side-effect & S2C packet sequence verified on `0x6FC99E40..0x6FC99FA2`:
1. `0x6FC99E5B`: `D2Common.#10506` (`SKILLS_RemoveAllCurseAndDebuffStatesFromUnit`) — removes active debuff/buff states (emitting `S2C 0xA9` for poison `0x02`, shrine/potion/buff states such as `0x47`, `0x49`, `0x64` `STATE_HEALTHPOT`). If a transformed Druid drops out of shapeshift, returns to `PLRMODE_NEUTRAL (1)` instead of dying (`0x6FC99E64..0x6FC99ECA`).
2. `0x6FC99ED6`: `0x6FC583A0` (`PLAYER_ApplyDeathGoldAndExpPenalties`) — drops gold penalty & applies XP loss (`S2C 0x1D` stat updates).
3. `0x6FC99EDE`: `0x6FCFA750` (`SUNITDMG_FreeAttackerCombatList`).
4. `0x6FC99EE6`: `UNITS_ChangeAnimMode(pVictim, 0)` (`PLRMODE_DEATH`, queuing `S2C 0x0D` with `actionByte = 0x08`, `hitClass = pVictim+0xB0`, `lifePct = 0`).
5. `0x6FC99F04`: `pClient->dwFlags (+0x0A) |= 0x08`.
6. `0x6FC99F08`: `0x6FCFFF10` (`SUNIT_InitUnitAnimData`).
7. `0x6FC99F11`: `0x6FC98230` (`PLAYER_FinalizeDeathStateAndEvents`) — sets `STAT_HITPOINTS = 0`, expires orphan state sublists, refreshes gfx flags, clears `pClient+0x3D4 & ~2`, marks dead collision (`PATH_MarkUnitDeadCollision`), frees timer events `8` and `9`, clears mode events.
8. `0x6FC99F1A..0x6FC99F20`: Clears mode events (`0x6FD00750`) and schedules death animation `PLR_EVENT_MODE_END` (`0x6FCFF7B0`).
9. `0x6FC99F25..0x6FC99F3C`: Unless `STATE_SHRINE_STAMINA`/state `7`, clears `UNITFLAG_CANBEATTACKED (0x02)` in `pVictim->dwFlags (+0xC4)`.
10. `0x6FC99F40..0x6FC99F95` (when `pAttacker != NULL`):
    - Spawns PvP ear (`0x6FC32AF0`) if attacker is another player or player-owned pet.
    - Broadcasts `S2C 0x5A` (`EVENT_SLAIN = 6`, `nParam = 4`) via `0x6FCEC370` (`PLRMODES_BroadcastSlainPlayerPacket5A`).
    - Updates kill/death score via `0x6FCD2940` (`ARENA_ProcessKillScoreUpdate` -> `S2C 0x65`, see section 4 below).
11. `0x6FC99F99`: `0x6FC58AB0` (`PLAYER_ClearActiveInteractOnDeath`).

### 4. `S2C 0x65` (`6501000000ffff`) Player-Death Arena Score Path (`0x6FC99F8C` -> `0x6FCD2940` -> `0x6FCD2D90` -> `0x6FCD2760`)

```asm
; Inside PLAYER_ProcessPlayerDeathAndPenalties (0x6FC99E40):
6fc99f8c: push   esi                       ; pVictim (UNIT_PLAYER)
6fc99f8d: push   ebx                       ; pAttacker (UNIT_MONSTER)
6fc99f8e: mov    eax, ebp                  ; pGame
6fc99f90: call   0x6fcd2940                ; ARENA_ProcessKillScoreUpdate(pGame, pAttacker, pVictim)

; Inside ARENA_ProcessKillScoreUpdate (0x6FCD2940):
6fcd2948: mov    eax, DWORD PTR [esi+0x1d28] ; pArenaCtrl = pGame->pArenaCtrl (always non-NULL in real DLL)
6fcd294e: test   eax, eax
6fcd2950: je     0x6fcd2c16                ; early return if NULL
...
; attackerType == UNIT_MONSTER (1) && victimType == UNIT_PLAYER (0):
6fcd2986: call   0x6fc2a4c0                ; UNITS_GetPlayerData(pVictim)
6fcd298b: mov    edi, DWORD PTR [eax+0x34] ; pArenaUnit = pPlayerData->pArenaUnit
6fcd29a4: mov    ecx, DWORD PTR [eax+0x4]  ; nArenaId = pArenaCtrl->nArenaId (0 in normal games)
6fcd29a7: call   0x6fc2ad54                ; DATATBLS_GetArenaTxtRecord(nArenaId)
6fcd29ac: mov    eax, DWORD PTR [eax+0x18] ; delta = pArenaTxt->nMonsterDeath (col 6 = -1 = 0xFFFFFFFF)
6fcd29af: add    DWORD PTR [edi], eax      ; pArenaUnit->nScore += -1
6fcd29b1: mov    DWORD PTR [edi+0x4], 0x1  ; pArenaUnit->bUpdateScore = 1
6fcd29b8: mov    esi, DWORD PTR [esi+0x1d28]
6fcd29c9: or     DWORD PTR [esi+0x8], 0x400 ; pArenaCtrl->dwFlags |= 0x400 (ARENAFLAG_UPDATE)
6fcd29d5: call   0x6fc2a4de                ; UNITROOM_RefreshUnit(pAttacker)

; End of frame inside CLIENTS_UpdatePlayerRoom (0x6FC6B400) -> D2GAME_ARENA_SyncArenaJoinState (0x6FCD2D90):
6fcd2d93: mov    eax, DWORD PTR [ebx+0x1d28] ; pArenaCtrl
6fcd2d9d: mov    ecx, DWORD PTR [eax+0x8]
6fcd2da0: test   ch, 0x4                   ; (pArenaCtrl->dwFlags & 0x400) != 0?
6fcd2db3: call   0x6fcd23d0                ; ARENA_GetPlayerArenaFlags(pPlayer) -> pArenaUnit->bUpdateScore
6fcd2dbf: call   0x6fcd2760                ; D2GAME_PACKET_Send0x65PlayerKillCount -> [0x65, dwUnitId(4B LE), wScore(2B LE)]
```

- For a fresh player (`dwUnitId = 1`, `nScore = 0`) slain by a monster (`Arena.txt` row 0 `nMonsterDeath = -1`), `0x6FCD2760` emits the exact 7-byte packet `6501000000ffff` (`playerId = 1`, `wScore = -1 = 0xFFFF`).
- `GAME_ClearAllActRoomUpdateLists` (`0x6FCBD850`) then clears `pArenaCtrl->dwFlags &= ~0x400`, and `SUNIT_DeactivateUnitStatesAndEvents` (`0x6FD00860`) -> `D2GAME_ARENA_ClearPlayerArenaFlags` (`0x6FCD27D0`) resets `pArenaUnit->bUpdateScore = 0`.
- In real `D2Game.dll` (and live `D2gsKernelBridge113c`), `pGame->pArenaCtrl (+0x1D28)` is always allocated at game creation (`0x6FCD2560`, `dwFlags = 0x04`). In F2 sparse-snapshot replays (`hydrateSnapshotKernelTables113c` zeroes `pGame + 0x1D00..0x1DF4`), `prepareArenaForPlayerDeath113c` (`src/d2kern-113c/game/boot-init-gap-a-113c.ts`) provisions `TEMP_DEATH_ARENA_CTRL_VA_113C` (`dwFlags = 0x04`) and `pArenaUnit` before `PLAYER_StartModeOnUnit(..., 0)` (restoring `pGame + 0x1D28 = 0` immediately if `0x400` was not set, or at end-of-frame in `ACT_FreeAllActRoomPortalLists113c` after `0x65` has been flushed).

### 5. `PLAYER_Event3_RegenTick` (`0x6FC99B10`) & `PLAYER_FinishModeAndResetToNeutral` (`0x6FC99850`)

- `0x6FC99B5F..0x6FC99B69`: For `UNIT_PLAYER`, `PLAYER_Event3_RegenTick` checks `dwAnimMode == 0 || dwAnimMode == 0x11` and returns before calling `0x6FC97CB0` (`PLAYER_UpdateHpRegen`, which clamps `nextHp < 0x100 -> 0x100`).
- When `PLR_EVENT_MODE_END` (`Event 1`, `0x6FD1BB74[1] = 0x6FC99850`) fires at the end of `PLRMODE_DEATH (0)`, `PLAYER_FinishModeAndResetToNeutral` calls `0x6FC99730` (`PLAYER_HandleDeathCorpseAndSave`), creating the player corpse, cleaning up pets, saving character state, and entering `PLRMODE_DEAD (0x11)`.

## Defect Class Discovered & Fixed (Group G6 Verification)

During G6 Catacombs Level 4 Andariel + Dark Shaman combat verification, a Dark Shaman (`class 61`, `fallenshaman4`) `cls=25` Fire Bolt struck a poisoned L40 Sorceress at `hpRaw = 500` on frame 2064:
1. `SUNITDMG_ApplyDamage113c` properly clamped `STAT_HITPOINTS` to `0` and set `RESULTFLAG_DEATH (0x02)`.
2. `SUNITDMG_ApplySideEffectsAndKill113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) routed `UNIT_PLAYER` death to `effHooks.onKillUnit` instead of `PLAYER_StartModeOnUnit113c(mode = 0)`.
3. In `src/d2kern-113c/game/replay-kernel-113c.ts`, the missile/DoT `k2MeleeDotHooksBase` `onKillUnit` callback only handled `UNIT_MONSTER` (silently ignoring `UNIT_PLAYER`), while `buildSliceMeleeCombatHooks113c().onKillUnit` only executed a 2-line `UNITS_ChangeAnimMode113c(0)` stub.
4. Because `dwAnimMode` stayed `10` (`PLRMODE_CAST`), `PLAYER_Event3_RegenTick113c` ran later on the same frame (`F2064`) and `PLAYER_UpdateHpRegen113c` clamped `0 + (-75) -> 0x100` (`256`), resurrecting the slain player with `1 HP` and omitting all 8 real-DLL death packets (`0x5A`, `0x0D`, `0x1D`, 4× `0xA9`, `0x65`).

### Fix & Class-of-Bug Sweep

1. `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` (`SUNITDMG_ApplySideEffectsAndKill113c`): aligned `UNIT_PLAYER` branch check order to `0x6FCFD1CE..0x6FCFD3A3` (`0x180` -> `0x8010` -> `0x02`) and dispatched `RESULTFLAG_DEATH (0x02)` directly through `PLAYER_StartModeOnUnit113c(..., nPlrMode = 0, ..., attType, attGuid)` whenever `pGame !== 0` and the player has a live `pClient` (preserving hook/stub fallback only for synthetic clientless unit tests). Covers all melee, missile, radial AoE, and item-event player kills uniformly.
2. `src/d2kern-113c/game/replay-kernel-113c.ts`: updated both `buildSliceMeleeCombatHooks113c().onKillUnit` and `k2MeleeDotHooksBase` `onKillUnit` to invoke `PLAYER_StartModeOnUnit113c(..., mode = 0)` (wrapped with `prepareArenaForPlayerDeath113c` / `cleanupUnusedTempDeathArena113c`) + sync `world.pathUnitByPtr`, synced `pu.dwAnimMode` in `onUnitFlagsUpdated`, preserved native `pArenaUnit` scores (`bUpdateScore != 0`) during end-of-frame kill-count sync, and synced `world.pathUnitByPtr` + `syncActRoomsAndUnitsIntoWorld113c` when `PLR_EVENT_MODE_END` finishes `curPlrMode === 0` (`PLRMODE_DEATH -> PLRMODE_DEAD` + corpse spawn).
3. `src/d2kern-113c/game/boot-init-gap-a-113c.ts`: extracted `prepareArenaForPlayerDeath113c` / `cleanupUnusedTempDeathArena113c` and applied them across all 5 `UNIT_PLAYER` `PLRMODE_DEATH (0)` dispatch paths (`SUNITDMG_ApplySideEffectsAndKill113c`, `buildSliceMeleeCombatHooks113c`, `k2MeleeDotHooksBase`, `monsterSeqMode14Hooks113c`, `finalizeStubbedPlayerDeaths113c`) so F2 sparse-snapshot replays (`k6s3-druid-full-30-skills` F1017, `k6s2-act4-hell-chaos-shrines` F1177) emit `S2C 0x65` (`6501000000ffff`) via `0x6FCD2940` -> `0x6FCD2D90` -> `0x6FCD2760` identically to real 1.13c `D2Game.dll`.

### Verification

- Headless real-DLL Catacombs L4 combat stress test (`seed=12345`, 2,816 frames including lethal Dark Shaman Fire Bolt on poisoned player at F2064, all 9 S2C packets `0x5A`/`0x0D`/`0x1D`/4×`0xA9`/`0x69`/`0x65`, death animation -> `PLRMODE_DEAD (17)` + corpse creation, and 752 post-death frames): **2,814 / 2,814 F3+ frames, zero S2C divergence, zero unit-state divergence**.
- Targeted unit/regression tests in `tests/oracle/k7/g6-kernel-parity-fixes.test.ts` covering both missile-kill and melee-kill `UNIT_PLAYER` paths, `PLRMODE_DEATH (0) -> PLRMODE_DEAD (17)` completion, and `PLAYER_Event3_RegenTick113c` non-resurrection invariant.
