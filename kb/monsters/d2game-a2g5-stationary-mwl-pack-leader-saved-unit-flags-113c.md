# D2Game v1.13c A2G5 Parity Fixes: Stationary `mWL` Idle-Wander Gate, Multi-Death Pack Leader Reassignment, and Saved-Unit `0x03000000` Restoration Flags

Ground-truth disassembly notes for the three `D2Game.dll` v1.13c parity divergences uncovered and fixed during the Act 2 Group `A2G5` (`L66..L73` Tal Rasha's Tombs + Duriel + Act 2 -> Act 3 transition) real-DLL lockstep sweep.

---

## 1. Stationary Monster `mWL` Idle-Wander Gate (`D2Game:0x6FD13220` / `0x6FC21560`)

### Ground-Truth Disassembly (`D2Game.dll`)
In `AI_GeneralFindTargetOrThrottle` (`D2Game:0x6FD13220`), before dispatching `AI_IdleWander` (`D2Game:0x6FD11B10`), the engine checks whether the monster class supports `MONMODE_WALK` (`mode = 2`) via `MONSTATS2_CheckModeBit` (`D2Game:0x6FC21560`, reading `D2MonStats2Txt.dwModeFlags` at `+0xF0` bit `2` = `mWL`):

- `0x6FD1325C..0x6FD1326B`: `push 2; mov eax, [esi+0x04]; call 0x6FC21560; test eax, eax; je ...` (no-target idle wander path)
- `0x6FD132E8..0x6FD132F7`: `push 2; mov eax, [esi+0x04]; call 0x6FC21560; test eax, eax; je ...` (out-of-range target throttle path)

If `mWL == 0`, `AI_IdleWander` is skipped and the monster stalls (`AI_Stall` `0x6FD122C0`) instead of walking and emitting `S2C 0x67` (`NPCMove`).

### Root Cause & Class-of-Bug Sweep
In `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` (the `isMonsterSliceWorldK2` branch of `AI_GeneralFindTargetOrThrottle`), both sites checked `row.modeFrames[2] > 0` instead of `MONSTATS2_CheckModeBit113c(m, cls, 2) !== 0`. In v1.13c MPQ `MonStats2.bin`, **135 stationary monster classes** have non-zero animation frame counts (`modeFrames[2] = 8`) while their `mWL` mode-enable bit (`+0xF0` bit 2) is `0` — including `228:sarcophagus` (Tal Rasha's Tomb spawners, first diverged at `F1454`), `284:maggotqueen1`, `251:tyrael`, `434:prisondoor`, `435:barricadetower`, nests, traps, and eggs.

**Sweep**: Audited all `modeFrames[2]` checks across `src/d2kern-113c/`; these two sites were the only remaining instances. Both now gate on `MONSTATS2_CheckModeBit113c(m, clsNoTgt, 2) !== 0` whenever `sgptDataTables` and `gdwBitMasks` are hydrated.

---

## 2. Multi-Death Pack Leader Reassignment (`D2Game:0x6FC410D0` / `0x6FC40CF0` / `0x6FC9539C`)

### Ground-Truth Disassembly (`D2Game.dll`)
When a monster enters death in `MONSTER_SetDeathPathAndAnim` (`D2Game:0x6FC9539C..0x6FC953B8`):

```asm
6fc9539c: mov  cx, [eax+0x08]        ; pAiGen->wFlags
6fc953a0: test cl, 0x01              ; SetBoss
6fc953a3: je   0x6fc953b8
6fc953a5: test cl, 0x02              ; BossXfer
6fc953a8: je   0x6fc953b3            ; dissolve (0x6FC41040)
6fc953aa: mov  ecx, esi              ; pOldBossUnit
6fc953ac: call 0x6fc410d0            ; AIGENERAL_ReassignPackOnBossDeath(pAiGen, pUnit)
```

Inside `AIGENERAL_ReassignPackOnBossDeath` (`D2Game:0x6FC410D0..0x6FC41206`):
1. Walks `pOrigHead = pBossAiGen->pMinionList (+0x34)` and picks the **first** node whose `dwUnitId` still exists in `pGame->pUnitHash[1]` (`0x1320`) — **with no alive/dead check**, so a corpse (`mode == 0` / `12`) can be promoted.
2. Sets `pNewBoss->pAiGen->wFlags |= 3`, `dwLeaderId = newBossGuid`, `dwLeaderType = 1`, `pGroup = pGame` (`0x6FC4115E..0x6FC41168`).
3. Updates `pOldBossUnit->pAiGen->dwLeaderId = newBossGuid` (`0x6FC41186`) and prepends `pOldBossUnit` onto `pNewBoss->pMinionList` via `AIGENERAL_LinkMinionToLeader` (`0x6FC40CF0`, called at `0x6FC41192`).
4. Walks `pOrigHead` (`0x6FC41197..0x6FC411FF`), updates each remaining `pMember != pNewBoss` to `dwLeaderId = newBossGuid`, and prepends each onto `pNewBoss->pMinionList` (`0x6FC411ED`).

Because `0x6FC40CF0` prepends (LIFO) and `pOldBossUnit` is linked first (`0x6FC41192`), after two boss deaths in a pack (e.g., `94:scarab4` pack `165..170`: initial list `170->169->168->167->166`; `165` dies -> `170` gets `166->167->168->169->165`; `170` dies -> `166` gets `165->169->168->167->170`), the dead original boss `165` sits at the **head** of `166`'s `pMinionList`. When `166` dies, `0x6FC410D0` promotes `165` (still in `pUnitHash[1]`) as leader, so surviving member `168` has `pLeaderUnit = 165 != 168` and does **not** run the boss-only command roll in `AI_ThinkPackLeaderCommand1Melee` (`0x6FCA2166`).

### Root Cause & Fix
`promotePackLeaderOnDeath113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) previously ran `AIGENERAL_ReassignPackOnBossDeath113c` (`0x6FC410D0`), but then dropped `selfId` (`pOldBossUnit`) from `world.minionIdsByLeaderId`. On the third boss death (`F1564`), `minions.includes(kernelLeaderId)` returned `false` for `165`, causing the wrapper to fall back to a synthetic living-minion scan that promoted `168` and overwrote `dwLeaderId = 168`, producing a 1-step RNG divergence on `m168` at `F1571`.

**Fix & Sweep**: Audited all callers of `AIGENERAL_ReassignPackOnBossDeath113c` across `src/d2kern-113c/`. `MONSTER_SetDeathPathAndAnim113c` calls `0x6FC410D0` directly; `promotePackLeaderOnDeath113c` was the sole wrapper overriding it. When `pAiGen->pMinionList (+0x34) !== 0`, `promotePackLeaderOnDeath113c` now treats `0x6FC410D0` as authoritative, preserves `selfId` when syncing `world.minionIdsByLeaderId`, and never overwrites `dwLeaderId` with the synthetic fallback.

---

## 3. Restored Room-Unit `0x03000000` Flags (`D2Game:0x6FC401D2` -> `0x6FD012D0` -> `0x6FD0139B` & `0x6FC409B0`)

### Ground-Truth Disassembly (`D2Game.dll`)
In `ROOM_RefreshUnitsAndLoadSaved` (`D2Game:0x6FC400E0`), step 4 recreates every non-relocated saved unit (`(flags1C & 0x0100) == 0`, `unitType != 1`) by calling `SUNIT_CreatePresetUnit` (`D2Game:0x6FD012D0`) at `0x6FC401D2`:

```asm
6fc401d2: call 0x6fd012d0            ; SUNIT_CreatePresetUnit / SUNIT_AllocAndPlaceUnit
...
6fd01397: test eax, eax
6fd01399: je   0x6fd013a5
6fd0139b: or   dword ptr [eax+0xc4], 0x03000000
```

When a room later unloads in `ROOM_DeactivateAnyUnitInRoom` (`D2Game:0x6FC409B0`), town levels (`L1, L40, L75, L103, L109`, where `DRLG_GetLevelDefField94 == 0`) set `bSave = 1` **only if** `(pUnit->dwFlags & 0x02000000) !== 0` (`0x6FC409E7`).

### Root Cause & Fix
1. `allocAndPlaceSavedUnit113c` (`src/d2kern-113c/game/act-rooms-113c.ts`, the port of `0x6FC401D2 -> 0x6FD012D0`) omitted `pUnit->dwFlags |= 0x03000000`.
2. A legacy post-hoc workaround `flushPendingRestoredRoomUnits113c` in `src/d2kern-113c/game/boot-init-gap-a-113c.ts` tried to backfill `0x03000000` by walking `pRoom->pUnitFirst` and slicing the last `freshCount` newly added nodes (`startIdx = added.length - maxStep4`). Whenever a restored object's `nInitFn` spawned a side-effect unit into the same room — e.g., `Obj 122` (`0x7A`, `JerhynPlaceHolder` in Lut Gholein `L40`) invoking `nInitFn = 19` (`0x6FC56C20 -> 0x6FCE9B70`) to spawn `Kaelan` (`331` / `0x14B`) — `added.length` grew by `freshCount + 1`. The tail slice skipped `added[0]` (`Obj 122` itself, leaving `dwFlags = 0x0`) and mis-tagged `Kaelan 331` with `0x03000000`. On the second unload of `L40`, `Obj 122` failed the `0x02000000` town-save check (`0x6FC409E7`) and was permanently deleted, causing both `Obj 122` and `Kaelan 331` to vanish on the third town visit (`F4230`, shifting object unit IDs and `pGame->pSeed` draws).

**Fix & Sweep**:
- Added the exact `0x6FD0139B` flag write (`m.setU32((pUnit + 0xc4) >>> 0, (m.u32((pUnit + 0xc4) >>> 0) | 0x03000000) >>> 0)`) directly inside `allocAndPlaceSavedUnit113c` (`src/d2kern-113c/game/act-rooms-113c.ts`), matching `SUNIT_CreatePresetUnit113c` (`src/d2kern-113c/game/room-presets-113c.ts:448`).
- Removed the broken count-based `flushPendingRestoredRoomUnits113c` / `stagedStep4*` workaround from `src/d2kern-113c/game/boot-init-gap-a-113c.ts`, eliminating the entire class of `nInitFn`-spawned unit mis-tagging across all towns and quest rooms.
