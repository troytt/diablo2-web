# D2Game `0x6FD13A40` (`D2GAME_MONSTER_SyncMonsterUnitToClient`) — Unconditional `dwFlags & 1` Movement Sync & `0x6FC9ADF0` Flush

## Evidence (`D2Game.dll` v1.13c, ImageBase `0x6FC20000`)

### 1. Dispatcher (`0x6FCBDCF9..0x6FCBDD56`)

When syncing a monster unit (`dwUnitType == 1`) to a client:

1. If `(pUnit->dwFlags & 0x10) != 0` (`UNITFLAG_INIT`):
   - Calls `0x6FC9B0A0` (`UNIT_FullSyncToClient`), which for `dwUnitType == 1` emits `S2C 0xAC` (AssignNPC), `0x21` (skills), `0xAA` (all states), `0x6FC9ADF0` (flush event notify queue), `0x6FD135C0` (1st `D2GAME_MONSTER_SendMonsterMovementSync` at `0x6FC9B464`), and `0x6FC57C90` (inventory sync for `0x5D` / `{0x123, 0x1A1, 0x1A2}` at `0x6FC9B490`).
   - Sets `bPreSynced = 1` (`mov ebp, 1` at `0x6FCBDD2D`).
2. Unconditionally calls `0x6FD13A40` (`D2GAME_MONSTER_SyncMonsterUnitToClient(pGame, pUnit, pClient, bPreSynced)` at `0x6FCBDD56`).

### 2. `0x6FD13A40` (`D2GAME_MONSTER_SyncMonsterUnitToClient`)

```asm
; Reassign sync (0x6FD13A55..0x6FD13B02):
mov  al, BYTE PTR [ebp+0xca]
and  eax, 0x1
je   0x6fd13b04
; ... emits S2C 0x15 + calls 0x6FD01610 (clear reassign flags)

; Movement sync (0x6FD13B08..0x6FD13B24):
mov  edx, DWORD PTR [ebp+0xc4]   ; pUnit->dwFlags
and  edx, 0x1                    ; UNITFLAG_DOUPDATE
je   0x6fd13b24                  ; NEVER checks bPreSynced ([esp+0x2c]) or dwAnimMode!
mov  eax, DWORD PTR [esp+0x20]   ; pGame
push edi                         ; pClient
push eax                         ; pGame
mov  eax, ebp                    ; pUnit
call 0x6fd135c0                  ; D2GAME_MONSTER_SendMonsterMovementSync
and  DWORD PTR [ebp+0xc4], 0xfff7ffff

; Event notify flush (0x6FD13B34..0x6FD13B36):
push edi                         ; pClient
push ebp                         ; pUnit
call 0x6fc9adf0                  ; UNIT_FlushEventNotifyQueueToClient (unconditional!)

; bPreSynced ([esp+0x2c]) is ONLY checked at 0x6FD13BF6 before 0x6FC9A5E0:
mov  eax, DWORD PTR [esp+0x2c]
test eax, eax
jne  0x6fd13c0f
push ebp
call 0x6fc2b03c                  ; STATES_HasAnyState?
test eax, eax
je   0x6fd13c0f
push edi
push ebp
call 0x6fc9a5e0                  ; UNIT_SendAllStatesBitstreamToClient
```

## Root Cause & Fix

Previously, `D2GAME_MONSTER_SyncMonsterUnitToClient113c` in `src/server/game/boot-init-gap-b-113c.ts` erroneously gated both `0x6FD135C0` and `0x6FC9ADF0` on `bPreSynced === 0`, and workaround layers in `replay-kernel-113c.ts` and `replay-final11-113c.ts` duplicated `0x6FD135C0` inside `onUnitFullSyncPostSwitch` with a bogus `dwAnimMode !== 1` guard.

When Izual's Spirit (`classId = 406 / 0x196`) spawns via `ACT4Q1_TimerSpawnIzualSpirit_6FCDA960` (`mode = 8`) and transitions to `mode = 1` (`MONMODE_NEUTRAL`) on its spawn frame with both `UNITFLAG_INIT (0x10)` and `UNITFLAG_DOUPDATE (0x01)` set (e.g., `mp-2p-act4-izual-diablo` F1841), `D2Game.dll` emits two `S2C 0x6D` (`NpcStop`) packets (once from `0x6FC9B464`, once from `0x6FD13B1F`).

Removing the spurious `bPreSynced === 0` guards in `boot-init-gap-b-113c.ts` and removing the redundant workarounds in `replay-kernel-113c.ts` and `replay-final11-113c.ts` restores exact 1:1 ordering with `D2Game.dll` across all callers (`0x6FC9B0A0`, `0x6FD13A40`, and `act-rooms-113c.ts`).
