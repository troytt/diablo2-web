# `D2Game:0x6FCEE150` (`SPLAYER_BroadcastUnitMovementToClient`) — `S2C 0x0F` Target Coord Import Parity (1.13c)

## Ground Truth Disassembly (`D2Game.dll` v1.13c, ImageBase `0x6FC20000`)

In `SPLAYER_BroadcastUnitMovementToClient` (`D2Game:0x6FCEE150`), when syncing a non-target-unit player's position and movement state (`S2C 0x0F`, 16 bytes) to another client (`pClient`), the tail at `0x6FCEE2A9..0x6FCEE300` reads the destination `(wTargetX, wTargetY)` via two `D2Common` IAT thunks:

```asm
6fcee2a9: push   ebx                  ; pPath
6fcee2aa: call   0x6fc2aad8           ; jmp [0x6fd18724] -> D2Common.#10764 (0x6FD84AA0 PATH_GetFirstPointY)
6fcee2af: push   ebx                  ; pPath
6fcee2b0: mov    edi, eax             ; edi = pPath->wTargetY (+0x12)
6fcee2b2: call   0x6fc2aac6           ; jmp [0x6fd18718] -> D2Common.#10983 (0x6FD84AB0 PATH_GetFirstPointX)
...
6fcee2ca: mov    WORD PTR [esp+0x1b], ax   ; pkt + 7 = wTargetX (D2Common.#10983)
6fcee2cf: push   0x10
6fcee2d1: lea    eax, [esp+0x18]           ; pkt
6fcee2d5: push   eax
...
6fcee2da: mov    BYTE PTR [esp+0x1c], 0x0f ; pkt + 0 = 0x0F
6fcee2df: mov    BYTE PTR [esp+0x1d], 0x00 ; pkt + 1 = 0x00 (UNIT_PLAYER)
6fcee2e4: mov    DWORD PTR [esp+0x1e], esi ; pkt + 2..5 = dwUnitId
6fcee2e8: mov    BYTE PTR [esp+0x22], cl   ; pkt + 6 = modeRow[0]
6fcee2ec: mov    WORD PTR [esp+0x25], di   ; pkt + 9..10 = wTargetY (D2Common.#10764)
6fcee2f1: mov    BYTE PTR [esp+0x27], 0x00 ; pkt + 11 = 0x00
6fcee2f6: mov    WORD PTR [esp+0x28], bp   ; pkt + 12..13 = wCurX
6fcee2fb: mov    WORD PTR [esp+0x2a], dx   ; pkt + 14..15 = wCurY
6fcee300: call   0x6fcaa3e0                ; NET_QueuePacketToClientBuffer
```

## Difference Between `PATH_GetFirstPointX/Y` vs `PATH_GetLastPointX/Y` (`D2Common.dll`)

- `D2Common.#10983` (`0x6FD84AB0` `PATH_GetFirstPointX`) and `D2Common.#10764` (`0x6FD84AA0` `PATH_GetFirstPointY`) unconditionally return `u16(pPath + 0x10)` (`wTargetX`) and `u16(pPath + 0x12)` (`wTargetY`), even when `pPath->dwPathPoints (+0x28) == 0`.
- `D2Common.#10976` (`0x6FD84A60` `PATH_GetLastPointX`) and `D2Common.#11001` (`0x6FD84A40` `PATH_GetLastPointY`) return `0` whenever `dwPathPoints == 0`.
- When a second player enters another player's active room view (e.g. returning to town via TP in `mp-2p-act3-council-mephisto` F1935) with `dwPathPoints == 0` and residual `(wTargetX, wTargetY)` in `D2DynamicPathStrc`, calling `PATH_GetLastPointX/Y` emitted `0000 0000` instead of `(wTargetX, wTargetY)`.

## Class-of-Bug Sweep

Audited every `PATH_GetLastPointX113c` / `PATH_GetLastPointY113c` caller in `src/server/game/` against `D2Game.dll`:
- `0x6FCEE150` (`town-runtime-gap-113c.ts`): **Bug fixed** — switched to `PATH_GetFirstPointY113c` / `PATH_GetFirstPointX113c` (`#10764` / `#10983`).
- `0x6FCEBA20` (`k2-combat-core-w1-113c.ts`): Already uses `PATH_GetFirstPointY113c` / `PATH_GetFirstPointX113c`.
- `0x6FCADB00` (`town-runtime-gap-113c.ts`), `0x6FD135C0` (`boot-init-gap-b-113c.ts`), `0x6FCED790` (`k2-w5b6-113c.ts`), `0x6FCAD5F0` (`k2-w4b5-113c.ts`): Verified against `D2Game.dll` to genuinely import `#10976` / `#11001` (`PATH_GetLastPointX/Y`).
