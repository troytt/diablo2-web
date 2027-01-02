# D2Game.dll Quest Timer Callbacks — All 21 `QUESTS_AppendQuestTimer` (`0x6FC53AF0`) Immediates (v1.13c)

## Summary

`QUESTS_AppendQuestTimer` (`0x6FC53AF0`, `ebx = nPeriodTicks`, `[esp+4] = pQuestData`,
`[esp+8] = pfnTimer`) appends a node `{ pfnTimer, pQuestData, fireTick = curTick + period, period }`
to `pQuestControl->pTimerList (+0x10)`. `QUESTS_StepQuestTimers` (`0x6FC53B70`, every 20th game
frame, see `kb/engine/d2game-update-progress-env-quest-timers-113c.md`) calls the stored pointer
for every node with `fireTick < curTick` (compare at `0x6FC53BC7`, `jae` skip at `0x6FC53BD1`)
with no per-callback filtering: after an `IsBadCodePtr`-style guard on the pointer
(`0x6FC53BD6`) it executes `0x6FC53BE5: call DWORD PTR [esi]`
(`__fastcall(ecx = pGame, edx = pQuestData)`, returns `al`): `al == 1` frees the node, anything
else re-arms it with `fireTick = curTick + period`.

`D2Game.dll` contains 25 call sites of `0x6FC53AF0` carrying **21 distinct callback immediates**.
A kernel dispatcher that does not know one of them silently drops the callback and re-arms the
node forever.

## Full Callback Table (Swept From `samples/d2/D2Game.dll`)

Sweep method: every `call 0x6fc53af0`, with the nearest preceding `push 0x6FCxxxxx/0x6FDxxxxx`
(callback) and `mov ebx, imm` (period in 20-frame ticks; `—` = period loaded from a register).

| Callback VA | Call site(s) | Period | Kernel symbol |
| --- | --- | ---: | --- |
| `0x6FC79CD0` | `0x6FC7B786` | 8 | `ACT5Q4_TimerPromoteState4_6FC79CD0_113c` |
| `0x6FC7C480` | `0x6FC7CF25` | 1 | `ACT5Q4_AdvanceObjectToMonsterSpawn_6FC7C480_113c` |
| `0x6FC7E660` | `0x6FC7EF19` | 2 | `ACT5Q5_ActivateAncientStatueObjects_6FC7E660_113c` |
| `0x6FC83210` | `0x6FC88CD1` | 7 | `ACT1Q5_TimerPromoteState0D_6FC83210_113c` |
| `0x6FC83A80` | `0x6FC856FB` | 15 | `ACT1Q2_TimerPromoteState3_6FC83A80_113c` |
| `0x6FC83B50` | `0x6FC858E2` | 8 | `ACT1Q1_TimerPromoteState5_6FC83B50_113c` |
| `0x6FC83D20` | `0x6FC8542A` | 20 | `ACT1Q3_ActivateQuestState1_6FC83D20_113c` |
| `0x6FC87A90` | `0x6FC87DDD` | 1 | `ACT1Q4_SpawnTristramPortalAtCairnStones_6FC87A90_113c` |
| `0x6FC87C60` | `0x6FC87FEE` | 1 | `ACT1Q6_TimerTickAndarielDeathSequence_6FC87C60_113c` |
| `0x6FC88250` | `0x6FC88357` | 1 | `ACT1Q4_TimerRefreshCainMonsterState_6FC88250_113c` |
| `0x6FCDA960` | `0x6FCDAD23` | 3 | `ACT4Q1_TimerSpawnIzualSpirit_6FCDA960_113c` |
| `0x6FCDBDC0` | `0x6FCDC029`, `0x6FCDC2AC`, `0x6FCDC337`, `0x6FCDC3CC` | 1 / — | `ACT4Q3_TimerCallback_CheckDiabloSpawnAndEndgame_6FCDBDC0_113c` |
| `0x6FCE58B0` | `0x6FCE983E` | 8 | `ACT2Q6_TimerSendQuest14Alert_6FCE58B0_113c` |
| `0x6FCE5BE0` | `0x6FCE6734` | 3 | `ACT2Q5_TimerSummonerTauntAndAlert_6FCE5BE0_113c` |
| `0x6FCE5E30` | `0x6FCE7B1A` | 10 | `ACT2Q3_TimerSendQuest11Alert_6FCE5E30_113c` |
| `0x6FCE6010` | `0x6FCE765B` | 12 | `ACT2Q1_TimerSendQuest9Alert_6FCE6010_113c` |
| `0x6FCE6AF0` | `0x6FCE728B` | — | `ACT2Q3_TimerActivateTaintedSunAndSyncPlayers_6FCE6AF0_113c` |
| `0x6FCE94E0` | `0x6FCE9E09`, `0x6FCE9F30` | — | `A5Q4_OpenTemplePortalObject_6FCE94E0_113c` |
| `0x6FD057D0` | `0x6FD067B0` | 2 | `ACT3Q0_OnWandererSeenSpawnFleshBeasts_6FD057D0_113c` |
| `0x6FD068B0` | `0x6FD09B4D` | 12 | `ACT3Q7_SendMephistoQuestState4Timer_6FD068B0_113c` |
| `0x6FD08F30` | `0x6FD09D9D` | 7 | `D2Game_6FD08F30_113c` |

## `0x6FC79CD0` — A5Q4 "Betrayal of Harrogath" State-4 Promotion

Armed once by the Nihlathak death callback (`pQuestDataEx + 0x85` latch):

```asm
6fc7b741: mov    BYTE PTR [ebp+0xc], 0x4       ; pQuestData->bState (+0x0C) = 4
...
6fc7b766: mov    eax, DWORD PTR [esp+0x10]     ; pQuestDataEx
6fc7b76a: mov    cl, BYTE PTR [eax+0x85]
6fc7b770: test   cl, cl
6fc7b772: jne    0x6fc7b78b                    ; already armed
6fc7b774: push   0x6fc79cd0                    ; pfnTimer
6fc7b779: push   ebp                           ; pQuestData
6fc7b77a: mov    ebx, 0x8                      ; period = 8 ticks (160 frames)
6fc7b77f: mov    BYTE PTR [eax+0x85], 0x1
6fc7b786: call   0x6fc53af0
```

Callback body (`edx = pQuestData`):

```asm
6fc79cd0: mov    cl, BYTE PTR [edx+0xb]        ; pQuestData->bQState
6fc79cd3: mov    al, 0x4
6fc79cd5: cmp    cl, al
6fc79cd8: mov    esi, DWORD PTR [edx+0x18]     ; pQuestDataEx
6fc79cdb: je     0x6fc79d02
6fc79cdd: mov    BYTE PTR [edx+0xb], al        ; bQState = 4
6fc79ce7: mov    BYTE PTR [edx+0x14], 0x0
6fc79cef: mov    edi, DWORD PTR [edx+0x4]      ; pGame
6fc79cf2: push   0x0
6fc79cf4: mov    ebx, 0x6fc790c0               ; per-player alert callback
6fc79cfb: call   0x6fcffcc0                    ; iterate players -> S2C 0x5D (quest 0x22)
6fc79d02: mov    BYTE PTR [esi+0x85], 0x0      ; clear latch
6fc79d09: mov    al, 0x1                       ; remove timer
6fc79d0c: ret
```

Real-DLL evidence (`a5g3-a5q4-nihlathak-personalize`, seed `99999`): Nihlathak enters death mode
at frame `4442` (`curTick = 222`, `fireTick = 230`); the callback fires on the first step where
`curTick = 231`, i.e. frame `4620`, emitting `5d 22 00 04 00 00`.

## `0x6FC83D20` — A1Q3 Quest State-1 Activation

Armed at `0x6FC8541F..0x6FC8542A` (period `0x14`) when `pQuestData->bState (+0x0C) == 0` and
`pQuestData->bActive (+0x09) == 1`. The callback sets `pQuestData + 0x0C = 1` when it is `0`
(plus a debug-only chat line gated by `[0x6FD31C20]`) and returns `1`.

## Kernel Parity Bug (Fixed In `#2083`) And Sweep Result

`dispatchK4QuestTimer113c` (`src/d2kern-113c/game/k4-quest-replay-113c.ts`) handled 19 of the 21
callbacks and returned `0` (keep and re-arm) for any other VA. The two missing ones were
`0x6FC79CD0` and `0x6FC83D20`; both functions were already ported but never wired to the timer
dispatcher. Symptom: the kernel never sent the frame-`4620` `S2C 0x5D` after Nihlathak's death
(single packet divergence, `4781 / 4782` frames).

Fix: both callbacks are dispatched, and an unknown callback VA now throws instead of returning `0`,
matching the DLL's unconditional indirect call. All 21 immediates of the table above are covered.

## Regression Test

`tests/oracle/k8b/a5g3-kernel-parity-113c.test.ts`: (1) the dispatcher source carries exactly the
21 callback VAs of this table, (2) an unknown VA throws, (3) the real A5Q4 recording emits
`5d 22 00 04 00 00` on the DLL's frame.
