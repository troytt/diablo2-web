# D2Game.dll `0x6FD02240` (`MONSTER_SetUninterruptable` / `MONSTER_RefreshAiEvent`) & `STATE_DEATH_DELAY` (`0x5C`)

Verified directly against Diablo II: Lord of Destruction v1.13c `D2Game.dll` (`samples/d2/D2Game.dll`, image base `0x6FC20000`).

## 1. Overview

Monsters performing uninterruptible skill actions (e.g., Foul Crow Nest `crownest1` hatching via `SKILLS_SrvSt61` `0x6FCD5FB0` / `SKILLS_SrvDo139` `0x6FCD5E50`, submerged/emerge summons, leap/charge/teleport actions) hold `STATE_UNINTERRUPTABLE` (`0x36 = 54`).

When a unit holding state `0x36` receives lethal damage (`wResultFlags & 0x02`) inside `SUNITDMG_ExecuteDamageResult` (`0x6FCFCF20`), `D2Game.dll` does **not** start its death animation immediately. Instead:
1. `SUNITDMG_ApplyDamage` (`0x6FCFE0C0` -> `0x6FCFE18F`) has already recorded the attacker via `D2Common.#10009` (`UNITS_SetOwner(pDefender, pAttacker)`), writing `dwOwnerType` (`+0x9C`), `dwOwnerId` (`+0xA0`), and setting `dwFlags2 (+0xC8) |= 0x20000`.
2. `SUNITDMG_ExecuteDamageResult` (`0x6FCFCF20` at `0x6FCFCFAD..0x6FCFCFD4`) detects `STATES_CheckState(pDefender, 0x36) != 0`, sets `STATE_DEATH_DELAY` (`0x5C = 92`) via `D2Common.#10945` (`STATES_ToggleGfxStateFlag(pDefender, 0x5C, 1)`), and returns immediately.
3. When the uninterruptible action ends and clears state `0x36` by calling `D2Game:0x6FD02240(pUnit, 0)` (`MONSTER_SetUninterruptable` / `MONSTER_RefreshAiEvent`), `0x6FD02240` detects `STATE_DEATH_DELAY` (`0x5C`), clears `0x5C`, looks up the saved killer via `0x6FD009D0` (`SUNIT_GetLastAttacker`), and executes the deferred kill:
   - **`pKiller != 0`** (`0x6FD022A7..0x6FD022C7`): zeroes a `0x70`-byte stack `D2DamageStrc`, sets `wResultFlags (+0x04) |= 0x02`, and calls `0x6FCFCF20(pDefender=pUnit, pGame, pAttacker=pKiller, &dmg)`.
   - **`pKiller == 0`** (`0x6FD022C9..0x6FD022D1`): calls `0x6FCFEEE0(ecx=pGame, edx=pUnit, [esp+4]=0, [esp+8]=1)` (`bUpdatePetKill = 1`; per `0x6FCFEFAF..0x6FCFF05E`, this is a no-op for `UNIT_PLAYER` when `pAttacker == 0` and only transitions living killable `UNIT_MONSTER` units to death mode).
4. Finally, if `pUnit->dwUnitType == 1` (`UNIT_MONSTER`), `0x6FD02240` walks `pUnit->pEventFirst` (`+0xDC`) and frees all `nType == 2` (`MON_EVENT_AI_THINK`) timer nodes via `0x6FCAE6F0` (`EVENT_FreeNode`).

## 2. Disassembly Evidence

### `D2Game.dll:0x6FCFCF20` (`0x6FCFCFAD..0x6FCFCFD4`) — Deferring Lethal Damage Under State `0x36`

```asm
6fcfcfad: push   0x36                      ; STATE_UNINTERRUPTABLE
6fcfcfaf: push   edi                       ; pDefender
6fcfcfb0: call   0x6fc2a68e                ; D2Common.#10494 STATES_CheckState
6fcfcfb5: test   eax,eax
6fcfcfb7: je     0x6fcfcfd7
6fcfcfb9: test   BYTE PTR [ebp+0x4],0x2    ; dmg->wResultFlags & RESULTFLAG_KILL
6fcfcfbd: je     0x6fcfd442
6fcfcfc3: push   0x1
6fcfcfc5: push   0x5c                      ; STATE_DEATH_DELAY (92)
6fcfcfc7: push   edi
6fcfcfc8: call   0x6fc2a3ca                ; D2Common.#10945 STATES_ToggleGfxStateFlag
6fcfcfcd: pop    edi / pop esi / pop ebp / pop ebx / add esp,0x20 / ret 0xc
```

### `D2Game.dll:0x6FD009D0` (`SUNIT_GetLastAttacker`)

```asm
6fd009f3: test   DWORD PTR [eax+0xc8],0x20000  ; pUnit->dwFlags2 & UNITFLAG2_HAS_OWNER
6fd009fd: je     0x6fd00a17                    ; return NULL
6fd009ff: mov    edx,DWORD PTR [eax+0xa0]      ; dwOwnerId
6fd00a05: mov    eax,DWORD PTR [eax+0x9c]      ; dwOwnerType
6fd00a0b: mov    ecx,DWORD PTR [esp+0x4]       ; pGame
6fd00a0f: call   0x6fd003a0                    ; SUNIT_GetServerUnit(pGame, type, id)
6fd00a14: ret    0x4
```

### `D2Game.dll:0x6FD02240` (`MONSTER_SetUninterruptable` / `MONSTER_RefreshAiEvent`)

```asm
6fd02240: sub    esp,0x70
6fd02245: mov    edi,edx                   ; bSet
6fd02248: mov    esi,ecx                   ; pUnit
6fd0224a: push   0x36                      ; STATE_UNINTERRUPTABLE
6fd0224c: push   esi
6fd0224d: call   0x6fc2a3ca                ; STATES_ToggleGfxStateFlag(pUnit, 0x36, bSet)
...
6fd02276: mov    ebx,DWORD PTR [esi+0x80]  ; pGame
6fd0227c: test   ebx,ebx
6fd0227e: je     0x6fd022fa
6fd02280: test   edi,edi                   ; only when clearing (bSet == 0)
6fd02282: jne    0x6fd022d6
6fd02284: push   0x5c                      ; STATE_DEATH_DELAY
6fd02286: push   esi
6fd02287: call   0x6fc2a68e                ; STATES_CheckState(pUnit, 0x5C)
6fd0228c: test   eax,eax
6fd0228e: je     0x6fd022d6
6fd02290: push   edi                       ; 0
6fd02291: push   0x5c
6fd02293: push   esi
6fd02294: call   0x6fc2a3ca                ; STATES_ToggleGfxStateFlag(pUnit, 0x5C, 0)
6fd02299: push   ebx                       ; pGame
6fd0229a: mov    eax,esi                   ; pUnit
6fd0229c: call   0x6fd009d0                ; SUNIT_GetLastAttacker(pGame, pUnit)
6fd022a1: mov    edx,eax                   ; pKiller
6fd022a3: test   edx,edx
6fd022a5: je     0x6fd022c9
6fd022a7: xor    eax,eax
6fd022a9: mov    ecx,0x1c                  ; 0x70 bytes D2DamageStrc
6fd022ae: lea    edi,[esp+0xc]
6fd022b2: rep stos DWORD PTR es:[edi],eax
6fd022b4: or     BYTE PTR [esp+0x10],0x2   ; dmg.wResultFlags (+0x04) |= 0x02
6fd022b9: lea    eax,[esp+0xc]
6fd022bd: push   eax                       ; &dmg
6fd022be: push   edx                       ; pKiller
6fd022bf: push   ebx                       ; pGame
6fd022c0: mov    eax,esi                   ; pUnit (pDefender)
6fd022c2: call   0x6fcfcf20                ; SUNITDMG_ExecuteDamageResult
6fd022c7: jmp    0x6fd022d6
6fd022c9: push   0x1                       ; bUpdatePetKill = 1
6fd022cb: push   0x0                       ; pAttacker = NULL
6fd022cd: mov    edx,esi                   ; pDefender = pUnit
6fd022cf: mov    ecx,ebx                   ; pGame
6fd022d1: call   0x6fcfeee0                ; SUNITDMG_DistributeExperience / KillMonster (no-op for UNIT_PLAYER at 0x6FCFEFAF when pAttacker == 0)
6fd022d6: cmp    DWORD PTR [esi],0x1       ; UNIT_MONSTER
6fd022d9: jne    0x6fd022fa
; free all nType == 2 (MON_EVENT_AI_THINK) nodes on pUnit->pEventFirst (+0xDC)
```

## 3. Full Caller Sweep in `D2Game.dll` (`13` Call Sites)

All 13 callers of `0x6FD02240` in `D2Game.dll` (`8` clear `bSet = 0`, `5` set `bSet = 1`):
- `0x6FC4810E` (`bSet = 1`), `0x6FC48184` (`bSet = 0`)
- `0x6FC48454` (`bSet = 1`), `0x6FC486BE` (`bSet = 1`), `0x6FC488FC` (`bSet = 0`)
- `0x6FC7E05D` (`bSet = 0`)
- `0x6FC95E76` (`bSet = 0`, `MONSTER_StartMode` uninterruptible clear)
- `0x6FC96E99` (`bSet = 0`, `MONSTER_EndToAiOrNeutral` mode end clear)
- `0x6FCAEAE4` (`bSet = 0`, `EVENT_SetEvent` scheduling monster AI event type `2` while `0x36` set)
- `0x6FCD5ED7` (`bSet = 0`, `SKILLS_SrvDo139_EmergeSubmergedSummon` — Foul Crow Nest hatch / submerged emerge; note that `0x6FCD5E50` still proceeds to spawn the hatched monster after `0x6FD02240` returns!)
- `0x6FCD607E` (`bSet = 1`, `SKILLS_SrvSt61_PrepareSubmergedSummonParams`)
- `0x6FCD61B4` (`bSet = 0`)
- `0x6FCD65A2` (`bSet = 1`)

## 4. Kernel Fix Summary

Wiring `registerMonsterCorpseNoDrawKillHook113c(SUNITDMG_ExecuteDeferredDeathDelayKill113c)` in `ensureKernelRuntimeHooksRegistered113c()` (`src/d2kern-113c/game/replay-kernel-113c.ts`) resolves every `0x6FD02240(pUnit, 0)` call site globally (including `SKILLS_SrvDo139` `0x6FCD5E50`, `MONSTER_EndToAiOrNeutral` `0x6FC96BF0`, `EVENT_SetEventFull113c` `0x6FCAEA80`, and all `k2-w*` callers) without changing any `bridge-driver.ts` / `va-trace-harness-pins.json` import closure.
