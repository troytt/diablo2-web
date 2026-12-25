# `D2Game.dll` v1.13c — Event 5 `States.txt` `srvactivefunc` Dispatch (`0x6FCBE8E0`) & Hurricane/Armageddon Coexistence (`0x6FC65CE0`)

## Ground Truth & Disassembly Evidence

### 1. `SKILLS_DispatchStateOnSrvDoFuncForSkill` (`D2Game:0x6FCBE8E0`)

Event type `5` (`UNIT_EVENT_5` / per-state active timer) for both players and monsters dispatches via `D2Game:0x6FCBE8E0`:

- Validates `nSkillId` against `sgptDataTables->nSkillsTxtRecordCount (+0xBA0)` and reads `pSkillsTxt->wAuraState (+0x80)`.
- Resolves `D2StatesTxt` (`0x6FC21AE0`) and reads `wSrvActiveFunc (+0x36)`.
- Indexes `gpSkillSrvDoFuncTable` (`0x6FD274A8`) by `wSrvActiveFunc` and calls `pfn(pGame, pUnit, nSkillId, nSkillLevel)`.

Exhaustive audit of all `184` rows in 1.13c `States.txt` (`srvactivefunc` non-empty):

| State ID | State Name | `srvactivefunc` | `gpSkillSrvDoFuncTable[idx]` VA | 1.13c Behavior |
|---:|---|---:|---|---|
| `143` | `attached` | `147` | `0x6FC2C170` | Act 5 Demon Imp mount position sync (`SKILLS_SrvDo147_SyncOwnerPos`) |
| `144` | `hurricane` | `145` | `0x6FC65AF0` | Druid Hurricane radial cold pulse + reschedules Event `5` (`Param4`) |
| `145` | `armageddon` | `146` | `0x6FC65850` | Druid Armageddon random LOS-clear meteor (`577`) spawn (`0x6FCC0000`) + `S2C 0xA3` (`0x6FC9A190`) + reschedules Event `5` (`Param4`) |

No other row in `States.txt` defines a `srvactivefunc`. All three VAs MUST be wired in Event `5` dispatch (both player and monster timer paths, plus `0x6FCBE8E0` itself).

### 2. `0x6FC65CE0` (`SrvDo` for Hurricane `250` and Armageddon `249`) Event `5` Cancellation

Disassembly of `D2Game:0x6FC65CE0` at `0x6FC65E7C..0x6FC65EB0`:

```asm
; ebx = nSkillId (loaded at 0x6FC65CE4: mov ebx, dword ptr [esp+0x14])
; edi = pUnit
; ebp = pGame
6fc65e7c: mov  eax, ebx
6fc65e7e: call 0x6fc21c20      ; SKILLS_GetParam4Fast(nSkillId)
6fc65e83: mov  ebp, [esp+0x10] ; pGame
6fc65e87: mov  edx, [ebp+0xa8] ; pGame->dwGameFrame
6fc65e8d: mov  esi, eax
6fc65e8f: push 0x5             ; nEventType = 5
6fc65e91: mov  eax, edi        ; pUnit
6fc65e93: mov  ecx, ebp        ; pGame
6fc65e95: add  esi, edx        ; nextFrame = dwGameFrame + Param4
6fc65e97: call 0x6fcae900      ; EVENT_DeleteEventByArg14(pGame, pUnit, 5, ebx=nSkillId)
6fc65e9c: mov  edx, [esp+0x24] ; nSkillLevel
6fc65ea0: push edx
6fc65ea1: push ebx             ; arg14 = nSkillId
6fc65ea2: push 0x0
6fc65ea4: push esi             ; nextFrame
6fc65ea5: push 0x5
6fc65ea7: mov  edx, edi
6fc65ea9: mov  ecx, ebp
6fc65eab: call 0x6fcaea80      ; EVENT_SetEventFull(pGame, pUnit, 5, nextFrame, 0, nSkillId, nSkillLevel)
```

In `EVENT_DeleteEventByArg14` (`D2Game:0x6FCAE900`):

```asm
6fcae921: test ebx, ebx
6fcae923: je   0x6fcae92a       ; ebx == 0 deletes ALL events of type ebp
6fcae925: cmp  [eax+0x14], ebx  ; ebx != 0 deletes ONLY events matching arg14 == ebx
6fcae928: jne  0x6fcae92f
```

Because `0x6FC65E97` passes `ebx = nSkillId` (not `0`), casting Armageddon (`249`) while Hurricane (`250`) is active cancels only prior Armageddon Event `5` nodes and preserves Hurricane's Event `5` timer (and vice versa).

## Kernel Fixes Applied

- `src/d2kern-113c/game/k2-w3b4-113c.ts`: Pass `nSkillId` (instead of `0`) to `EVENT_DeleteEventByArg14_113c(m, pGame, pUnit, 5, nSkillId)` inside `SKILLS_SrvDo_DruidShapeShift_6FC65CE0_113c` (`0x6FC65CE0`).
- `src/d2kern-113c/game/k2-w4b6-113c.ts`: Wire both `case 0x6fc65af0` (Hurricane) and `case 0x6fc65850` (Armageddon) alongside `case 0x6fc2c170` (Imp mount sync) in `SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c`.
- `src/d2kern-113c/game/replay-kernel-113c.ts`: Wire `0x6fc65850` alongside `0x6fc65af0` in both player Event `5` and monster Event `5` dispatch, calling `syncActRoomsAndUnitsIntoWorld113c(world)` after meteor missile creation.
- `src/d2kern-113c/game/boot-init-gap-a-113c.ts`: Wire both `0x6fc65af0` and `0x6fc65850` in default player Event `5` dispatch.
