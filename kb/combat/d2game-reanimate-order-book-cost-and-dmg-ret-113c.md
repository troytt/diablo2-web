# `D2Game:0x6FC96040` / `D2Common:0x6FD78E80` / `D2Game:0x6FCFC0B0` — Reanimate Update-List Order, Book Transaction Cost & Monster Life-Drain `EAX` Return (1.13c)

All proofs below come strictly from x86 disassembly of authentic **Diablo II: Lord of Destruction v1.13c** binaries (`D2Game.dll` ImageBase `0x6FC20000`, `D2Common.dll` ImageBase `0x6FD50000`) and official 1.13c MPQ tables (`Misc.txt`, `Books.txt`, `Npc.txt`, Issue #2126).

---

## 1. `D2Game:0x6FC96040` (`MONSTER_EndDeath`) — LIFO `pRoom->pUpdateList` Order Before Event `0x0d`

### Disassembly (`D2Game.dll` + `D2Common.dll`)

```asm
; D2Game.dll @ 0x6FC96040 (MONSTER_EndDeath)
0x6FC9604F: push esi                   ; pGame
0x6FC96050: mov  edi, ebx              ; pMonster (dying corpse)
0x6FC96052: call 0x6fcfa750            ; SUNITDMG_FreeAttackerCombatList
0x6FC96057: push 0xc                   ; MONMODE_DEAD = 12
0x6FC96059: push ebx                   ; pMonster
0x6FC9605A: call D2Common.dll!#11090   ; UNITS_ChangeAnimMode(pMonster, 12)  <-- FIRST
0x6FC9605F: push 0
0x6FC96061: push 0
0x6FC96063: push 0xd                   ; UNITEVENT 0x0d (END_DEATH)
0x6FC96065: push esi                   ; pGame
0x6FC96066: call 0x6fc57030            ; SUNIT_DispatchItemEventCallbacks    <-- SECOND
```

Inside `D2Common.dll!#11090` (`0x6FD83920`, `UNITS_ChangeAnimMode`):

```asm
0x6FD8393C: push esi
0x6FD8393D: call D2Common.dll!#10158   ; 0x6FDB65C0 UNITROOM_RefreshUnit(pMonster)
0x6FD83942: mov  edx, [esi + 0xc4]
0x6FD83948: or   edx, 1                ; UNITFLAG_DOUPDATE
0x6FD8394C: mov  [esi + 0xc4], edx
0x6FD83952: mov  [esi + 0x10], edi     ; dwAnimMode = 12
```

- `UNITROOM_RefreshUnit` (`D2Common:0x6FDB65C0`) checks `if (pUnit->dwFlags & 0x2000) return;` (`UNITFLAG_ISUPDATE`) and otherwise sets `0x2000` and **prepends** `pUnit` onto the LIFO singly-linked list `pRoom->pUpdateList (+0x1C)`.
- Event `0x0d` (`ITEMEVENT_ReanimateCorpseAsReturned`, `D2Game:0x6FCCE200`, scheduled on kill by `0x6FCCF210`) spawns the Returned (`MONSTER_SpawnAtCoords`, `0x6FD0F650`) and calls `MONAI_SetAiGeneralTargetGuidAndType` (`0x6FCD0BA0`). Spawning calls `UNITROOM_RefreshUnit(pSpawned)`, pushing `pSpawned` **ahead** of the already-refreshed `pCorpse` -> `pUpdateList = [pSpawned -> pCorpse -> ...]`.
- At `0x6FCCE4B6`, `STATES_ToggleGfxStateFlag(pCorpse, 0xad, 1)` calls `UNITROOM_RefreshUnit(pCorpse)`, which is a **no-op** because `0x2000` is already set on `pCorpse`.
- Consequently, end-of-frame S2C flush emits `pSpawned` (`0xAC / 0xAA / 0x6D`) **before** `pCorpse` (`0x69 / 0xA7 0xAD`).

### TS Implementation (`src/server/game/k2-real-s2c-combat-113c.ts`)

- In `MONSTER_EndDeath113c` (`world` branch), refresh `pMonster` (`UNITROOM_RefreshUnit113c`), set `UNITFLAG_DOUPDATE (0x01)` and `dwAnimMode = 12`, and update `writeUnitAnimStateK2` **before** calling `SUNIT_DispatchItemEventCallbacks113c(m, pMonster, pGame, 0x0d, 0, 0)`, then resync `pu.dwFlags` afterward (matching `dllAbi` branch).
- Xref audit of `0x6FC57190` confirms `0x6FCCF2B9` (`ITEMEVENT_TryScheduleReanimateOnKill`) is the sole `0x0d` event registrant in `D2Game.dll`.

---

## 2. `D2Common:0x6FD78E80` (`ITEMS_ComputeTransactionCost`) — Book/Tome Base Cost (`itemType === 0x12`)

### Disassembly (`D2Common.dll`)

```asm
0x6FD7913E: push 0x12                   ; ITEMTYPE_BOOK (18)
0x6FD79140: push ebx                    ; pItem
0x6FD79141: call D2Common.dll!#10744    ; ITEMS_CheckItemTypeId(pItem, 0x12)
0x6FD79146: test eax, eax
0x6FD79148: je   0x6fd7917a
0x6FD7914A: push 0
0x6FD7914C: push ebx
0x6FD7914D: call D2Common.dll!#11028    ; ITEMS_GetMagicSuffix(pItem, 0) -> bookIdx
0x6FD79152: movzx edx, ax
0x6FD79155: push edx
0x6FD79156: call D2Common.dll!#11065    ; DATATBLS_GetBooksTxtRecord(bookIdx) -> pBooksTxt
0x6FD7915B: test eax, eax
0x6FD7915D: jne  0x6fd79169
0x6FD7915F: push 0xbbb
0x6FD79164: jmp  0x6fd799be             ; assert
0x6FD79169: mov  esi, [eax + 0x14]      ; esi = pBooksTxt->dwCostPerCharge (+0x14)
0x6FD7916C: mov  eax, [edi + 0xe0]      ; eax = pItemsTxt->dwCost (+0xe0)
0x6FD79172: imul esi, ebp               ; esi = dwCostPerCharge * nStack
0x6FD79175: jmp  0x6fd79001             ; jumps to add esi, eax
...
0x6FD79001: add  esi, eax               ; esi = dwCostPerCharge * nStack + pItemsTxt->dwCost
0x6FD79003: mov  [esp + 0x18], esi      ; buyCost  = esi
0x6FD79007: mov  [esp + 0x10], esi      ; sellCost = esi (repCost = 0)
```

### MPQ Ground Truth Verification

- `Misc.txt`: `tbk` `dwCost (+0xE0) = 250`, `ibk` `dwCost (+0xE0) = 200`.
- `Books.txt`: record `0` (`tbk`) `dwCostPerCharge (+0x14) = 50`.
- `Npc.txt`: Akara (`148`) `buyMult = 1024`, `sellMult = 512`.
- Full 20-charge `tbk`: base cost `50 * 20 + 250 = 1250`; Akara sell price `(1250 * 512) >> 10 = 625` (prior TS code omitted `+ pItemsTxt->dwCost`, yielding `500` — exact `125` gold deficit).
- Class-of-bug audit across all 5 initial cost branches (`0x6FD78FAB..0x6FD79205`: `ear`, `bodypart`, `book`, `shoots`, `default`) confirms the remaining 4 branches match 1:1.

### TS Implementation (`src/server/common/items.ts`, `src/server/game/k4-quest-replay-113c.ts`)

- In `ITEMS_ComputeTransactionCost113c` (`itemType === 0x12`), compute `c = (imul32(dwCostPerCharge, nStack) + pItemsTxt->dwCost) | 0`.
- Removed the obsolete K4 `C2S 0x32` `computeBookE0TxCostDelta113c` pre-deduction workaround from `src/server/game/k4-quest-replay-113c.ts` so both `C2S 0x32` buy and `C2S 0x33` sell route directly through `ITEMS_ComputeTransactionCost113c` without double-charging `+pItemsTxt->dwCost`.

---

## 3. `D2Game:0x6FCFC0B0` (`SUNITDMG_ApplyResistancesAndAbsorb`) — `void` Exit `EAX` vs `dwDmgTotal (+0x4C)`

### Disassembly (`D2Game.dll`)

`SUNITDMG_ApplyResistancesAndAbsorb` (`0x6FCFC0B0`) is `void __stdcall` (all 4 callers discard `EAX`):

```asm
0x6FCFC4F7: mov  eax, [ebp + 0x24]      ; dwColdDamage
0x6FCFC4FA: mov  edx, [ebp + 0x28]      ; dwPoisDamage
0x6FCFC4FD: mov  ebx, [ebp + 0x20]      ; dwMagDamage
0x6FCFC500: mov  edi, [ebp + 0x1c]      ; dwLtngDamage
0x6FCFC503: mov  esi, [ebp + 0x10]      ; dwFireDamage
0x6FCFC506: mov  ecx, [esp + 0x20]      ; bAttNonHireMon
0x6FCFC50A: add  edx, eax
0x6FCFC50C: mov  eax, [ebp + 0x08]      ; dwPhysDamage
0x6FCFC50F: add  edx, ebx
0x6FCFC511: add  edx, edi
0x6FCFC513: add  edx, esi
0x6FCFC515: add  eax, edx               ; EAX = baseTotal (6 channels, pre-life-drain)
0x6FCFC517: test ecx, ecx
0x6FCFC519: mov  [ebp + 0x4c], eax      ; pDmg->dwDmgTotal = baseTotal
0x6FCFC51C: je   0x6fcfc526
0x6FCFC51E: mov  ecx, [ebp + 0x38]      ; ECX = dwLifeLeech (+0x38)
0x6FCFC521: add  ecx, eax               ; ECX = baseTotal + dwLifeLeech (EAX unchanged!)
0x6FCFC523: mov  [ebp + 0x4c], ecx      ; pDmg->dwDmgTotal = total
0x6FCFC526: pop  edi; pop esi; pop ebp; pop ebx
0x6FCFC52A: add  esp, 0x28
0x6FCFC52D: ret  0x10                   ; returns leftover EAX = baseTotal
```

- When a non-hireling monster lands a hit with `dwLifeLeech (+0x38) > 0`, `pDmg->dwDmgTotal (+0x4C)` receives `total = baseTotal + dwLifeLeech` via `ECX`, while `EAX` retains `baseTotal`.
- `tools/oracle/hook/d2oracle.c` hooks `0x6FCFC0B0` as `int __stdcall` and logs raw `EAX` into `dmg[].ret`.

### TS Implementation (`src/server/game/k2-real-s2c-combat-113c.ts`)

- `SUNITDMG_ApplyResistancesAndAbsorb113c` passes `emitDmg(total, baseTotal)` on both `dllAbi` and non-`dllAbi` exits so `dmgObs` logs exact `0x6FCFC515` `EAX = baseTotal` while `pDmg->dwDmgTotal (+0x4C)` and the JS return value remain `total`.

---

## 4. `D2Game:0x6FC99D54 -> 0x6FC98430 -> D2Common:0x6FD62C00` — Unconditional Pending-Target Arrival Dispatch (`LOGGING_WriteLockedEntry`)

### Disassembly (`D2Game.dll` + `D2Common.dll`)

- Inside `PLAYER_StepModeWalkOrRun` (`D2Game:0x6FC99B90`), when a player completes a move toward a deferred skill-on-unit target (`pPlayerData+0x150 != 0`, `dwTargetType` at `+0x158`, `dwTargetId` at `+0x15C`), `0x6FC99D54` invokes `PLAYER_StartModeOnUnit` (`D2Game:0x6FC98430`) **unconditionally** without pre-filtering on `SUNIT_GetServerUnit(...) != NULL`.
- Inside `PLAYER_StartModeOnUnit` (`D2Game:0x6FC98430`), if `SUNIT_GetServerUnit(pGame, dwTargetType, dwTargetId)` returns `NULL` (for example, when a `UNIT_OBJECT` Town Portal targeted by a pending Kick `C2S 0x06` is freed mid-run by recasting Tome of Town Portal via `C2S 0x20`, which does not clear `pPlayerData+0x150`), `0x6FC98489` calls `D2Common.#10570` (`D2Common:0x6FD62C00`, `LOGGING_WriteLockedEntry`, `"StartModeID: Bad Target"`) and returns `0`.

### TS Implementation (`src/server/game/replay-kernel-113c.ts`)

- Removed the `if (pTarget !== 0)` guard around `PLAYER_StartModeOnUnit113c(...)` in the pending-target arrival branch of `PLAYER_StepModeWalkOrRun` (`src/server/game/replay-kernel-113c.ts:4752`), passing `(pTarget, ..., targetType, targetId)` unconditionally so `PLAYER_StartModeOnUnit113c` (`src/server/game/c2s-packet-113c.ts:615`) executes `LOGGING_WriteLockedEntry113c` (`0x6FD62C00`) and returns `0` cleanly, matching `D2Game.dll` 1:1.

