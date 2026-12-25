# D2Game.dll 1.13c — `MONSTER_StepWalk` (`0x6FC97010`) Blaze & SpiderLay Trail Missiles

## Summary

On every `MONMODE_WALK (2)` animation step tick (`MON_EVENT_MODE_STEP`), `D2Game.dll` executes `MONSTER_StepWalk` (`0x6FC97010`), which checks two trail-spawning states **before** calling `MONSTER_StepPath` (`0x6FD01930`):

- **`STATE_BLAZE (0x0D)`**: Calls `SKILLS_SpawnBlazeTrailMissileOnStep` (`0x6FC639A0`), spawning the Blaze trail missile at the monster's current coordinates.
- **`STATE_SPIDERLAY (0x16)`**: Calls `SKILLS_FireDirectionalMissile143ForSkill173` (`0x6FCD4870`), firing directional missile `143` (`spidergoo`) which emits submissile `146` (`spidergoolay`) and advances `pGame->pSeed`.

By contrast, `MONSTER_StepRun` (`0x6FC96FE0`, `MONMODE_RUN = 15`) steps `MONSTER_StepPath` (`0x6FD01930`) directly without checking `0x0D` or `0x16`.

## Disassembly Evidence (`D2Game.dll` v1.13c)

### 1. `MONSTER_StepRun` (`D2Game.dll:0x6FC96FE0..0x6FC9700A`)

```asm
6fc96fe0: push esi
6fc96fe1: mov  esi, edx                 ; esi = pMonster
6fc96fe3: push edi
6fc96fe4: mov  edi, ecx                 ; edi = pGame
6fc96fe6: mov  eax, esi
6fc96fe8: call 0x6fd01930               ; MONSTER_StepPath(pMonster)
6fc96fed: cmp  eax, 0x2
6fc96ff0: jne  0x6fc97003
6fc96ff2: mov  edx, esi
6fc96ff4: mov  ecx, edi
6fc96ff6: call 0x6fc96bf0               ; MONSTER_EndToAiOrNeutral(pGame, pMonster)
6fc96ffb: pop  edi
6fc96ffc: mov  eax, 0x2
6fc97001: pop  esi
6fc97002: ret
```

### 2. `MONSTER_StepWalk` (`D2Game.dll:0x6FC97010..0x6FC9705E`)

```asm
6fc97010: push esi
6fc97011: push edi
6fc97012: mov  esi, edx                 ; esi = pMonster
6fc97014: push 0xd                      ; STATE_BLAZE (13)
6fc97016: push esi
6fc97017: mov  edi, ecx                 ; edi = pGame
6fc97019: call 0x6fc2a68e               ; D2Common.STATES_CheckState(pMonster, 0x0D)
6fc9701e: test eax, eax
6fc97020: je   0x6fc97028
6fc97022: push edi                      ; pGame
6fc97023: call 0x6fc639a0               ; SKILLS_SpawnBlazeTrailMissileOnStep(pMonster, pGame)
6fc97028: push 0x16                     ; STATE_SPIDERLAY (22)
6fc9702a: push esi
6fc9702b: call 0x6fc2a68e               ; D2Common.STATES_CheckState(pMonster, 0x16)
6fc97030: test eax, eax
6fc97032: je   0x6fc9703a
6fc97034: push edi                      ; pGame
6fc97035: call 0x6fcd4870               ; SKILLS_FireDirectionalMissile143ForSkill173(pMonster, pGame)
6fc9703a: mov  eax, esi
6fc9703c: call 0x6fd01930               ; MONSTER_StepPath(pMonster)
6fc97041: cmp  eax, 0x2
6fc97044: jne  0x6fc97057
6fc97046: mov  edx, esi
6fc97048: mov  ecx, edi
6fc9704a: call 0x6fc96bf0               ; MONSTER_EndToAiOrNeutral(pGame, pMonster)
6fc9704f: pop  edi
6fc97050: mov  eax, 0x2
6fc97055: pop  esi
6fc97056: ret
```

## Class-of-Bug Sweep Across All 734 `MonStats.txt` & 357 `Skills.txt` Rows (Acts 1–5)

| State | Triggering Skill (`Skills.txt`) | Affected Monster Classes (`MonStats.txt`) | Spawned Missile |
|---|---|---|---|
| `STATE_SPIDERLAY` (`0x16` = 22) | `173` `SpiderLay` (`srvdofunc = 23`, `aurastate = spiderlay`) | `122` `arach1`, `123` `arach2`, `124` `arach3`, `125` `arach4`, `126` `arach5`, `685` `arach6`, `717` `arach7` (Acts 1, 3, 5) | `143` `spidergoo` -> `146` `spidergoolay` via `0x6FCD4870` |
| `STATE_BLAZE` (`0x0D` = 13) | `46` `Blaze`, `187` `PrimeBlaze` (`srvdofunc = 23`, `aurastate = blaze`) | Any walking monster carrying `STATE_BLAZE` | Blaze trail fire missile via `0x6FC639A0` |

## Root Causes Fixed in `src/d2kern-113c/`

1. **`MONSTER_StepWalk113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`)**:
   - Previously, the `isMonsterSliceWorldK2` replay-engine branch and the non-`dllAbi` branch only set `dwFlags |= 1` when `STATE_BLAZE (0x0D)` or `STATE_SPIDERLAY (0x16)` was active, skipping both `SKILLS_SpawnBlazeTrailMissileOnStep_6FC639A0_113c` (`0x6FC639A0`) and `SKILLS_FireDirectionalMissile143ForSkill173_6FCD4870_113c` (`0x6FCD4870`).
   - Fixed both branches (when `pGame !== 0 && isSgptDataTablesLoaded113c(m)`) to invoke `0x6FC639A0` for `STATE_BLAZE (0x0D)` and `0x6FCD4870` for `STATE_SPIDERLAY (0x16)` before `MONSTER_StepPath113c`, matching `D2Game.dll:0x6FC97014..0x6FC97035`.
   - Eliminated a 2-step `pGame->pSeed` divergence triggered when `126:arach5` (`L94` Ruined Temple in `a3g3-a3q4-lam-esens-tome`) walked with `STATE_SPIDERLAY` active at F926 and F942.
2. **`replay-kernel-113c.ts` (`MONSTER_DispatchEvent113c` `VA_MONSTER_STEP_WALK_113C` hook)**:
   - Syncs newly spawned trail missiles into the slice world via `syncActRoomsAndUnitsIntoWorld113c(world)` whenever `hadTrailState` (`STATE_BLAZE` or `STATE_SPIDERLAY`) was active on the stepping monster, matching the player-walk `STATE_BLAZE` hook at `replay-kernel-113c.ts`.
