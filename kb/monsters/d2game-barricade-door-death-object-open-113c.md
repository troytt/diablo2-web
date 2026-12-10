# D2Game.dll Barricade Door Death -> Co-Located Object Open (`0x6FCFEEE0 -> 0x6FCFAB00`)

**Source**: Diablo II: Lord of Destruction v1.13c `D2Game.dll` (`ImageBase = 0x6FC20000`)  
**Issue**: `#2081` (`K8b-4` Act 5 Group `A5G1` — Arreat Plateau `L112`, Frigid Highlands `L111`, Bloody Foothills `L110`)

---

## 1. Disassembly (`0x6FCFF007..0x6FCFF05E` inside `0x6FCFEEE0` `SUNITDMG_DistributeExperience`)

Immediately after transitioning a killed monster (`ebx = pDefender`) into death mode (`0x6FCFF002: call 0x6FC95E10`) and invoking `QUESTS_OnMonsterKill` (`0x6FCFF019: call 0x6FC55EF0` when `(dwFlags >>> 31) == 0`), `0x6FCFEEE0` unconditionally checks:

```asm
6fcff01e: mov    esi, DWORD PTR [ebx+0x4]     ; dwClassId
6fcff021: mov    edx, 0x12                    ; MonStats2 flag bit 0x12
6fcff026: mov    eax, esi
6fcff028: call   0x6fc213b0                   ; MONSTATS2_CheckFlagBit(cid, 0x12)
6fcff02d: test   eax, eax
6fcff02f: je     0x6fcff05e
6fcff031: cmp    esi, 0x1b0                   ; 432: barricadedoor1
6fcff037: jne    0x6fcff04c
6fcff039: push   0x23b                        ; Obj 571: Barricade Door 1 collision object
6fcff03e: call   0x6fcfab00                   ; SUNITDMG_OpenMatchingObjectAtUnitPos(ebx, 0x23b)
...
6fcff04c: cmp    esi, 0x1b1                   ; 433: barricadedoor2
6fcff052: jne    0x6fcff05e
6fcff054: push   0x23c                        ; Obj 572: Barricade Door 2 collision object
6fcff059: call   0x6fcfab00                   ; SUNITDMG_OpenMatchingObjectAtUnitPos(ebx, 0x23c)
```

Notice the control flow at `0x6FCFF012`: `dwFlags & 0x80000000` skips ONLY `QUESTS_OnMonsterKill`, never `0x6FCFF01E`.

---

## 2. Disassembly of `0x6FCFAB00` (`SUNITDMG_OpenMatchingObjectAtUnitPos`)

`0x6FCFAB00` (`ebx = pMonsterUnit`, `[esp+4] = dwObjectClassId`, `ret 4`):
1. Calls `D2Common.#10331` (`UNITS_GetRoom(ebx)`), walks `pRoom->pUnitFirst (+0x74)` via `pUnit->pRoomNext (+0xE8)`.
2. Matches the first `UNIT_OBJECT (2)` with `dwClassId == dwObjectClassId` and identical `(x, y)` coordinates (`D2Common.#10141` `PATH_GetTargetTypeAndPosition`).
3. Calls `D2Common.#11090` (`UNITS_ChangeAnimMode(pObj, 2)` — transitions object to `OBJMODE_OPENED`, calls `UNITROOM_RefreshUnit`, and sets `dwFlags |= 0x01`, which broadcasts `S2C 0x0E` at end-of-frame).
4. Calls `D2Common.#10408` (`UNITS_SetTargetUnitForDynamicUnitEx(pObj)` — clears the object's collision footprint from the room collision grid via `COLLISION_ResetMaskWithSizeXY`).

This mirrors spawn-time pairing in `D2Game:0x6FC66AE0` (`boot-init-gap-a-113c.ts:2354-2366`), where spawning `432:barricadedoor1` (`0x1B0`) allocates co-located `Obj 571` (`0x23B`) and spawning `433:barricadedoor2` (`0x1B1`) allocates co-located `Obj 572` (`0x23C`).

---

## 3. Defect Fixed & Class-of-Bug Sweep

- `SUNITDMG_DistributeExperience113c(..., dllAbi = true)` already invoked `SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c` for `0x1B0 -> 0x23B` and `0x1B1 -> 0x23C`.
- Both `killMonsterWithQuestAfterDeath113c` (`src/d2kern-113c/game/replay-kernel-113c.ts`) and the non-`dllAbi` kill fallback in `SUNITDMG_ApplySideEffectsAndKill113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) omitted the `0x6FCFF01E..0x6FCFF05D` hook. On `L112` Arreat Plateau (`a5g1-arreat-plateau-thresh` F716), killing `432:barricadedoor1` omitted `S2C 0x0E` (`mode=2`) for `Obj 571` and left the doorway's collision mask permanently blocking later pathfinding.
- Both monster death paths now invoke `SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c` for `0x1B0 -> 0x23B` and `0x1B1 -> 0x23C` matching `0x6FCFF01E..0x6FCFF05D` unconditionally after `MONSTER_StartDeath113c` (with `dwFlags >>> 31` guarding only `QUESTS_OnMonsterKill113c`).
