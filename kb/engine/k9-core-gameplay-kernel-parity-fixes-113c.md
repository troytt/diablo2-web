# K9-7 Core Gameplay & Economy Kernel Parity Fixes (v1.13c)

## Overview

Recording and lockstep-verifying the 7 `#2101` (`[K9-7]`) `K9-CORE` real-DLL play traces (bringing live accepted functional C2S coverage to **79 / 82** = `96.34%` and **100%** of SP-acceptable functional C2S handlers, across `165 / 165` zero-divergence traces with `#2098` `s2cOutOfFrame: true`) exposed **6** real TS kernel/bridge parity defects. Every fix below was verified against `samples/d2/D2Game.dll` (`0x6FC20000`) and `samples/d2/D2Common.dll` (`0x6FD50000`) disassembly and applied across the full sibling class.

---

## Fix 1: Frame-2 Join Sync Mercenary/Pet Broadcast (`0x6FC4C120 -> 0x6FCAE170 -> 0x6FCB6920`)

- **Trigger**: `k9-core-merc-a5-and-reload` (first committed recording loading a `.d2s` save with a pre-hired equipped mercenary).
- **Real-DLL Proof (`D2Game.dll`)**:
  - `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4D9B0` -> `0x6FC4DB0A`) invokes `GAME_SyncNewClientWithExistingPlayers` (`0x6FC4C120`).
  - `0x6FC4C120` invokes `0x6FCAE170` (`S2C 0x5B PlayerInGame` followed by `0x6FCB6920` `PETS_SendAllActivePetsToClient`, which emits `S2C 0x81 AssignMerc` for pet bucket `7` and `S2C 0x7A` for non-merc pets), then `0x6FCD2D40` (`S2C 0x65 PlayerKillCount`).
- **Root Cause**:
  - `src/server/net/d2gs-kernel-bridge-113c.ts` passed a `callees` object containing `onPostClientJoinSync` into `GAME_StepClientJoinStatesAndTimeouts113c` (`src/d2kern-113c/game/boot-init-gap-a-113c.ts`).
  - `GAME_SyncNewClientWithExistingPlayers113c` takes a legacy hook-override branch whenever `callees !== undefined`, bypassing the authentic `0x6FCAE170 -> 0x6FCB6920` merc/pet sync path.
- **Fix & Sweep**:
  - `src/d2kern-113c/game/boot-init-gap-a-113c.ts`: in `GAME_StepClientJoinStatesAndTimeouts113c`, only forward `callees` to `GAME_SyncNewClientWithExistingPlayers113c` when legacy join-sync overrides are actually specified; otherwise pass `undefined` so the native `0x6FC4C120 -> 0x6FCAE170 -> 0x6FCB6920 -> 0x6FCD2D40` sequence runs verbatim.
  - `src/server/net/d2gs-kernel-bridge-113c.ts`: removed the redundant `onPostClientJoinSync` bridge override.

---

## Fix 2: `C2S 0x13` Player Corpse Recovery Swapped Arguments (`0x6FCF01D0 -> 0x6FC99910`)

- **Trigger**: `k9-core-death-corpse` (player dies in Blood Moor, respawns in Rogue Encampment via `C2S 0x41`, walks back, and clicks own corpse via `C2S 0x13`).
- **Real-DLL Proof (`D2Game.dll`)**:
  - `PLAYER_InteractWithUnit_6FCF01D0` (`case 0: UNIT_PLAYER`) invokes `PLAYER_LootPlayerCorpseUnit_6FC99910(pGame, pPlayerUnit, pCorpseUnit)` to transfer equipped gear and re-equip slots from the corpse back to the living player.
- **Root Cause**:
  - `src/d2kern-113c/game/k2-w12b1-113c.ts` (`D2Game_6FCF01D0_113c`, `case 0`) called `PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pPlayerUnit, pGame, pTarget)` with `(pPlayerUnit, pGame)` swapped, causing `PLAYER_LootPlayerCorpseUnit_6FC99910_113c` to read `pPlayer` as `pGame` and abort without looting any equipment.
- **Fix & Sweep**:
  - Corrected the call to `PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pGame, pPlayerUnit, pTarget)` and audited all sibling callers of `PLAYER_LootPlayerCorpseUnit_6FC99910_113c` across `src/d2kern-113c/`.

---

## Fix 3: Combat/Missile/DoT Mercenary & Pet Death Notification (`0x6FCFEF35..0x6FCFEF55 -> 0x6FCB8120`)

- **Trigger**: `k9-core-merc-a2-lifecycle` (Act 2 hired mercenary killed by monsters in River of Flame; missing `S2C 0x9B` revive-cost packet and pet-node dead flag, blocking Greiz `C2S 0x62` revive).
- **Real-DLL Proof (`D2Game.dll:0x6FCFEEE0` `SUNITDMG_KillUnit`)**:
  - At `0x6FCFEF35..0x6FCFEF55`, whenever `bUpdatePetKill != 0` and the killed monster has a player pack leader (`AIGENERAL_GetPackLeaderUnit(pMonster)` returns `UNIT_PLAYER`), `SUNITDMG_KillUnit` calls `PETS_OnPetOrMercKilled` (`0x6FCB8120`), which marks merc pet-node flag `0x01`, sends `S2C 0x9B` (`MercReviveCost`), or unsummons non-merc pets and broadcasts `S2C 0x7A`.
  - When a death is deferred via `SUNITDMG_KillUnit(..., bAwardExp=0)` (death-delay callback), `bUpdatePetKill` is `0` so `0x6FCB8120` is never double-fired.
- **Root Cause**:
  - Live combat/missile kill paths (`killMonsterWithQuestAfterDeath113c` in `src/d2kern-113c/game/replay-kernel-113c.ts`, `SUNITDMG_DistributeExperience113c` in `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`, and `killUnit0x6FCFEEE0` in `src/d2kern-113c/game/k2-gap-melee-dot-113c.ts`) called `AIGENERAL_GetPackLeaderUnit113c` or skipped it without calling `PETS_OnPetOrMercKilled_6FCB8120_113c`.
- **Fix & Sweep**:
  - Exported `notifyPetOrMercKilledIfPlayerOwned113c` from `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` and wired it consistently across all kill paths (`k2-real-s2c-combat-113c.ts`, `k2-gap-melee-dot-113c.ts`, `replay-kernel-113c.ts`, and `monsterSeqMode14Hooks113c` in `boot-init-gap-a-113c.ts`), delegating `pAttacker === 0` into `dllAbi = true` before firing so `0x6FCB8120` never double-fires, gating non-`dllAbi` calls on `!bSuppressS2c`, and propagating `bUpdatePetKill` through `onKillUnit` / `MISSILE_BuildK3Hooks113c` so deferred death-delay callbacks pass `0`.

---

## Fix 4: Removal of Non-1.13c Synthetic Bridge Intercepts for `C2S 0x51` and Normal `C2S 0x15`

- **Trigger**: `k9-core-stats-walk-shift-misc` (Frame 12 `C2S 0x51 SetSkillHotkey` emitted spurious `S2C 0x7B`; Frame 18 `C2S 0x15 ChatMessage` emitted hardcoded `0x01` at byte `+0x09` instead of real sender level).
- **Real-DLL Proof (`D2Game.dll`)**:
  - `PACKET_Srv3C_SetSkillHotkey` (`0x6FCEBC70 -> 0x6FC57890`) writes the hotkey slot at `pClient + 0x3DC + slot * 8` and queues **zero** S2C packets (`S2C 0x7B` is only sent on subsequent character rejoin via `0x6FC6BE51 -> 0x6FCAA980`).
  - `PACKET_ProcessChatOrWhisperMessage` (`0x6FCEDBB0`) validates and broadcasts `S2C 0x26` with authentic sender attributes (including character level byte at `+0x09` and whisper routing).
- **Root Cause**:
  - `src/server/net/d2gs-kernel-bridge-113c.ts` intercepted `0x51` to synthesize an immediate `S2C 0x7B` echo, and intercepted normal `0x15` to build a hardcoded `S2C 0x26` with `s2c26[9] = 0x01`.
- **Fix & Sweep**:
  - Removed both non-1.13c bridge intercepts so `C2S 0x51` and non-`/players` `C2S 0x15` dispatch straight through `C2S_DispatchPacketMem113c` into authentic `0x6FCEBC70` and `0x6FCEDBB0` (retaining only the SP `/players N` client command in the bridge).
  - Updated `tests/oracle/k5/singleplayer-d2s-roundtrip-113c.test.ts` to verify hotkey persistence across save/reload using the authentic `0x51` -> save -> rejoin `S2C 0x7B` path.

---

## Fix 5: Player & Monster Overhead Hover Sync (`dwFlags & 0x100`), `EVENTTYPE_FREEHOVER` (`6`), and `dwFlags & 0x400` Sound Fallback

- **Trigger**: `k9-core-stats-walk-shift-misc` (`C2S 0x14 OverheadChat` missing `S2C 0x26` overhead text at Frame 16 and missing `S2C 0x76` hover clear after 164-frame expiration at Frame 180).
- **Real-DLL Proof (`D2Game.dll`)**:
  - `UNIT_SyncStateAndStatsToClient` (`0x6FC989E2..0x6FC989FC`): checks `dwFlags & 0x100` (`(dwFlags >>> 8) & 1`) and calls `SUNIT_SendHoverMsgOrClearPacketToClient` (`0x6FC9ACB0`), emitting `S2C 0x26` (overhead chat, `chatType = 5`) or `S2C 0x76` when cleared; also checks `dwFlags & 0x400` (`0x6FC9AC50`) for `S2C 0x2C` unit sound.
  - `EVENT_ProcessUnitEvents`: player event type `6` (`EVENTTYPE_FREEHOVER`) calls `EVENT_HandleFreeHoverMsg` (`0x6FC99AA0`), freeing `pUnit->pHoverText`, setting `dwFlags |= 0x100`, and triggering `S2C 0x76`; player event type `9` dispatches `SKILLS_OnPeriodicItemAuraEvent9` (`0x6FCC37D0`).
  - Monster room sync `dwFlags & 0x100` (bit 8, `onMonsterSyncFlag8` in `boot-init-gap-b-113c.ts`) likewise calls `0x6FC9ACB0`.
- **Fix & Sweep**:
  - `src/d2kern-113c/game/boot-init-gap-a-113c.ts`: added the missing `dwFlags & 0x100 -> SUNIT_SendHoverMsgOrClearPacketToClient_6FC9ACB0_113c` branch and default `dwFlags & 0x400 -> S2C 0x2C` (`pUnit + 0x6e` per `0x6FC9AC6C`) fallback in `UNIT_SyncStateAndStatsToClient113c`.
  - `src/d2kern-113c/game/replay-kernel-113c.ts`: wired player `evType === 6` (`EVENT_HandleFreeHoverMsg_6FC99AA0_113c`), `evType === 9` (`SKILLS_OnPeriodicItemAuraEvent9_6FCC37D0_113c`), and `onMonsterSyncFlag8` (`SUNIT_SendHoverMsgOrClearPacketToClient_6FC9ACB0_113c`).

---

## Fix 6: Saved Player Corpse Room Reactivation (`0x6FD00D00` `case 0` + `0x6FC401AA`)

- **Trigger**: `k9-core-death-corpse` (when the respawned player walked back into the Blood Moor room where the player corpse had been deactivated on town respawn, Frames `2559`/`2611`/`2633`/`2646`/`2648` diverged on corpse path/collision/animation-flag sync).
- **Real-DLL Proof (`D2Game.dll`)**:
  - `SUNIT_RelocateSavedUnitToRoom` (`0x6FD00D00`, `case 0: UNIT_PLAYER` at `0x6FD00D6A..0x6FD00E2F`, epilogue `0x6FD00EE0..0x6FD00EF8`): sets `bActNo`/`pAct`, clears `dwFlags2 & ~0x100`, frees any old dynamic path via `PATH_FreeDynamicPath`, allocates a fresh dynamic path via `PATH_AllocDynamicPath` (linking the corpse into `pRoom`), invokes `PLAYER_InitPlacedModesAndEvents_6FC57E20`, and when `dwAnimMode` is `0` or `0x11` removes living collision (`PATH_RemoveUnitCollisionFootprint(pUnit, 1)` + `PATH_SetUnitCollisionPattern(pUnit, 5)` + `PATH_SetCollisionMask(pPath, 0x8000)`), followed by `UNITROOM_RefreshUnit` and `D2Common.#10067` (`UNITS_SetPathRoomRefreshFlag(pUnit, 1)`).
  - `ROOM_RefreshUnitsAndLoadSaved` (`0x6FC401A7..0x6FC401AA`): calls `D2Common.#11090 UNITS_ChangeAnimMode(pExisting, 0x11)` (`0x6FD83920`; setting `dwAnimMode = 0x11` AND `dwFlags |= 0x01`), NOT bare `UNITS_SetUnitAnimMode`.
- **Root Cause**:
  - `src/d2kern-113c/game/act-rooms-113c.ts`: `relocateSavedUnitToRoom113c` treated `uType === 0` with a raw `m.alloc(0x200)` path stub instead of `PATH_FreeDynamicPath113c` + `PATH_AllocDynamicPath113c` + `PLAYER_InitPlacedModesAndEvents_6FC57E20_113c` + dead-mode collision removal; and `ROOM_RefreshUnitsAndLoadSaved113c` called `UNITS_SetUnitAnimMode113c` instead of `UNITS_ChangeAnimMode113c`.
- **Fix & Sweep**:
  - Implemented the exact `0x6FD00D6A..0x6FD00E2F` `uType === 0` reactivation sequence (including `D2Common.#10067` `UNITS_SetPathRoomRefreshFlag113c(m, pUnit, 1)` at `0x6FD00EF3`) and switched `0x6FC401AA` to `UNITS_ChangeAnimMode113c(m, pExisting, 0x11)`.

---

## Fix 7: Experience Distribution Before Monster Death Room-Refresh (`0x6FCFEF81` vs `0x6FCFF002`)

- **Trigger**: `k9-core-merc-a2-lifecycle` Frame `4176` (Act 2 mercenary combat level-up from Lv2 -> Lv3 on a monster kill): real `D2Game.dll` emitted the killed monster's `S2C 0x69` (`69a6...`) BEFORE the leveling merc's `S2C 0x9E/0x9F` stat burst and `S2C 0x2C` sound (`0x5B`), whereas TS emitted `0x9E/0x9F + 0x2C` before `0x69`.
- **Real-DLL Proof (`D2Game.dll` & `D2Common.dll`)**:
  - `SUNITDMG_KillUnit` (`0x6FCFEEE0`): invokes `0x6FC977F0` (`MONSTER_ExecuteEventsWrapper` -> `0x6FCFEA00` `SUNITDMG_DistributeExperience` -> `0x6FCFDCB0` `HIRELING_GrantSharedExpAndCheckLevelUp` -> `0x6FC68950` `MONSTER_SendMercStatPackets9EForPlayer` -> `0x6FC9A3A0` -> `D2Common.#10158 UNITROOM_RefreshUnit(pMerc)`) at `0x6FCFEF81` **BEFORE** invoking `0x6FC95E10` (`MONSTER_StartMode(MONMODE_DEATH = 0)` -> `0x6FC96270` `UNITROOM_RefreshUnit(pMonster)`) at `0x6FCFF002`.
  - `D2Common.#10158` (`0x6FDB65C0` `UNITROOM_RefreshUnit`) prepends dirty units onto `pRoom->pUpdateList` (`+0x1C`) in **LIFO** order (`0x6FDB6621..0x6FDB6629`). Refreshing `pMerc` first and `pMonster` second places `pMonster` ahead of `pMerc`, so `GAME_SendClientUpdates` flushes `pMonster`'s `S2C 0x69` before `pMerc`'s deferred `0x9E/0x9F + 0x2C` list (`[pMerc+0xEC]`).
- **Root Cause**: `MONSTER_StartDeath113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) called `UNITROOM_RefreshUnit113c(m, pMonster)` near the top and deferred `MONSTER_ExecuteEventsWrapper113c` to the bottom, reversing LIFO flush order whenever a kill triggered merc or player level-up.
- **Fix & Sweep**: Moved `MONSTER_ExecuteEventsWrapper113c` in `MONSTER_StartDeath113c` before `UNITROOM_RefreshUnit113c(m, pMonster)` to match `0x6FCFEF81` before `0x6FCFF002`.

---

## Fix 8: Zero-Durability Already-Broken Armor Fall-Through (`0x6FC32FD8..0x6FC33177`)

- **Trigger**: `k9-core-merc-a2-lifecycle` Frame `4607` (already-broken `lbl` Sash taking another durability loss roll during L42 Dry Hills combat): real `D2Game.dll` emitted `S2C 0x3E(stat 0x48=0)` + `S2C 0x3E(stat 0x46=0)`, whereas TS re-invoked `ITEMS_BreakEquippedItemAtZeroDurability_6FCF5740` and emitted spurious `S2C 0x7D + 0x47 + 0x48 + 0x2C`.
- **Real-DLL Proof (`D2Game.dll`)**:
  - `ITEMS_ApplyItemDurabilityLoss` (`0x6FC32EE0`): at `0x6FC32FD8..0x6FC3300A`, tests `isWeapon` (`[esp+8]`, `ITEMS_CheckItemTypeId(item, 0x2D)` -> `jne 0x6FC3300C`) AND `D2Common.#10202 ITEMS_CheckItemFlag(item, 0x100)` (`ITEMFLAG_BROKEN` -> `jne 0x6FC3300C`). `0x6FCF5740` (`ITEMS_BreakEquippedItemAtZeroDurability`) runs **only** when `isWeapon == 0 && (itemFlags & 0x100) == 0`.
  - When `isWeapon != 0` or `ITEMFLAG_BROKEN` is already set (`0x6FC3300C..0x6FC33174`), `D2Common.#10718` (`0x6FD721C0`, `wItemFormat >= 1`) checks `stat 0x46` (`curQty`): if `curQty <= 1` (`0x6FC330B4..0x6FC33120`), sets `stat 0x48 = 0` + sends `S2C 0x3E(0x48, 0)`, sets `stat 0x46 = 0` + sends `S2C 0x3E(0x46, curQty)`, calls `PLAYER_ConsumeDualHandWeaponQuantity_6FC99100`, and if `D2Common.#10463 ITEMS_GetTotalMaxStack(item) > 0` schedules `0x6FC2EA70`. If `wItemFormat < 1` (`0x6FC33141..0x6FC33174`), sets `stat 0x48 = 0` + sends `S2C 0x3E(0x48, 0)`.
- **Root Cause**: `ITEMS_ApplyItemDurabilityLoss_6FC32EE0_113c` (`src/d2kern-113c/game/k2-real-itemdrop-113c.ts`) had `isWeapon === 0 || ITEMS_CheckCommandFlags113c(m, item, 0x100) === 0` (`||` instead of `&&`) and omitted the `0x6FC330B4..0x6FC33174` `curQty <= 1` / `itemFormat < 1` `S2C 0x3E` + `0x6FC99100` + replenish tail.
- **Fix & Sweep**: Replaced `||` with `&&`, implemented the exact `0x6FC3300C..0x6FC33174` branch, and wired `PLAYER_ConsumeDualHandWeaponQuantity_6FC99100_113c` cleanly via `setItemDropConsumeDualHandWeaponHook113c` without introducing circular module dependencies.
