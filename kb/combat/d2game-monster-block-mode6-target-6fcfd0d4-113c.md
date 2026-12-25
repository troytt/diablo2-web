# `D2Game.dll` v1.13c — Monster Block (`MONMODE_BLOCK = 6`) Leaves `D2ModeChangeStrc.pTargetUnit = 0` (`0x6FCFD0D4`)

## Ground Truth & Disassembly Evidence

In `SUNITDMG_ExecuteEvents` (`D2Game:0x6FCFCF50`), monster reaction modes initialize a stack `D2ModeChangeStrc` via `MONSTER_InitModeChangeStrc` (`0x6FC95070`), which zeroes all 32 bytes including `pTargetUnit (+0x08)`, and then commit the mode transition via `MONSTER_StartMode` (`0x6FC95E10`).

Exact `objdump -d -M intel` disassembly of `D2Game.dll` v1.13c:

### Knockback (`wResultFlags & 0x08`, `MONMODE_KNOCKBACK = 13`) — `0x6FCFD062..0x6FCFD088`

```asm
6fcfd062: a8 08                test   al,0x8
6fcfd064: 74 2c                je     0x6fcfd092
6fcfd066: 6a 0d                push   0xd                       ; MONMODE_KNOCKBACK
6fcfd068: 8d 74 24 14          lea    esi,[esp+0x14]
6fcfd06c: e8 ff 7f f9 ff       call   0x6fc95070                ; MONSTER_InitModeChangeStrc (zeroes D2ModeChangeStrc)
6fcfd071: 8b 44 24 34          mov    eax,DWORD PTR [esp+0x34]  ; pGame
6fcfd075: 8b 4c 24 38          mov    ecx,DWORD PTR [esp+0x38]  ; pAttacker
6fcfd079: 6a 01                push   0x1
6fcfd07b: 8b d6                mov    edx,esi
6fcfd07d: 52                   push   edx
6fcfd07e: 50                   push   eax
6fcfd07f: 89 4c 24 24          mov    DWORD PTR [esp+0x24],ecx  ; pModeChange.pTargetUnit = pAttacker
6fcfd083: e8 88 8d f9 ff       call   0x6fc95e10                ; MONSTER_StartMode
```

### Block (`wResultFlags & 0x10`, `MONMODE_BLOCK = 6`) — `0x6FCFD0D4..0x6FCFD0EE`

```asm
6fcfd0d4: 6a 06                push   0x6                       ; MONMODE_BLOCK
6fcfd0d6: 8d 74 24 14          lea    esi,[esp+0x14]
6fcfd0da: e8 91 7f f9 ff       call   0x6fc95070                ; MONSTER_InitModeChangeStrc (zeroes pTargetUnit = 0)
6fcfd0df: 8b 54 24 34          mov    edx,DWORD PTR [esp+0x34]  ; pGame
6fcfd0e3: 6a 01                push   0x1
6fcfd0e5: 8b ce                mov    ecx,esi
6fcfd0e7: 51                   push   ecx
6fcfd0e8: 52                   push   edx
6fcfd0e9: e8 22 8d f9 ff       call   0x6fc95e10                ; MONSTER_StartMode (pTargetUnit NOT written)
```

### S2C Wire Impact (`D2GAME_MONSTER_SendMonsterMovementSync`, `0x6FD135C0`)

For `MONMODE_BLOCK` (`mode 6`, switch index `2`), `0x6FD135C0` checks `pTargetUnit`:

- `pTargetUnit === 0` (authentic 1.13c): sets `nPosOrTypeX = 0`, `nPosOrGuidY = 0xFFFFFFFF` and emits **`S2C 0x69`** (`69 <guid:u32> 12 0000 ffff 00 00`).
- `pTargetUnit !== 0` (incorrectly passing `pAttacker`): emits **`S2C 0x6A`** targeting the attacker.

## Kernel Fixes Applied

- `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`: Pass `0` (instead of `att`) as `pTarget` for `mode = 6` (`MONMODE_BLOCK`) in both the hooked and direct `MONSTER_StartMode113c` paths inside `SUNITDMG_ExecuteEvents113c`.
- `src/d2kern-113c/game/k2-gap-melee-dot-113c.ts`: Restrict `onMonsterStartMode` target forwarding to `mode === 13` (`MONMODE_KNOCKBACK`) rather than `mode === 6 || mode === 13`.
