# `D2Game.dll` v1.13c Multi-Client Parity Fixes (`#2107` / `K9-13`)

Every kernel, bridge, and normalizer change below was exposed by running the four 2-client (`gameType = 2`, `joinFrame = 4 >= 3`, `s2cOutOfFrame: true`) real-DLL parity recordings against `samples/d2/D2Game.dll` (`imagebase = 0x6FC20000`) and `samples/d2/D2Client.dll` (`imagebase = 0x6FAB0000`), and verified to **0 S2C diffs on both clients + 0 unit-state diffs across all 6,869 F3+ multiplayer frames**:

| Fixture (`group: 'K9-MP'`) | Clients (`joinFrame`) | F3+ Frames Compared | S2C & Unit-State Div | Verified Mechanics |
| --- | --- | ---: | --- | --- |
| `k9-mp-party-xp-loot-tp` | `MpSorc` (F2) + `MpPal` (F4) | `1,001 / 1,001` | `null / null` | `C2S 0x5E` invite/accept/leave (`S2C 0x8B/0x8C/0x8D/0x5A`), 4 shared kills with proximity XP, ground loot pickup (`C2S 0x16`), cross-player Town Portal (`Obj 59`, `S2C 0x60/0x82/0x90`) |
| `k9-mp-trade-window` | `MpSorc` (F2) + `MpPal` (F4) | `249 / 249` | `null / null` | `C2S 0x13` player trade invite + `C2S 0x4F` (`0x03/0x08/0x02/0x07/0x04`) + `C2S 0x19/0x18` page 2 (`S2C 0x77/0x78/0x79/0x92`), cancel rollback, >5s cooldown, uncheck, atomic `r01 <-> r02` + gold (`5000->4700` / `3000->3300`) swap |
| `k9-mp-hostile-pvp-ear` | `MpSorc` (F2) + `MpPal` (F4) | `287 / 287` | `null / null` | `C2S 0x5D` mute (2), squelch (3), hostile (4) (`S2C 0x8C/0x5A`), 17% PvP Fire Ball scaling, `ear` + PvP gold drop (`3000->2640`), `S2C 0x74/0x8E` corpse assign, 0 XP loss on PK, `C2S 0x41` respawn |
| `k9-mp-chat-whisper-quest-share` | `MpHost` (F2, A1Q2 done) + `MpPal` (F4) | `5,332 / 5,332` | `null / null` | `S2C 0x5E` A1Q2 creator-completed lockout (`byte[3] = 0x00` for joining `MpPal`), `C2S 0x15` public chat + whisper + unknown-target whisper (`S2C 0x26` types `0x01/0x02/0x06`, `S2C 0x5A` type `0x04`), shared A1Q1 Den of Evil clear (35 kills, `S2C 0x5D` `5..1` countdown + `S2C 0x28` `Q1 = 0x2012` on both) |

See also `kb/network/d2game-d2net-multiclient-iat-113c.md` for the `D2Net.dll` IAT hook table and `gameType = 2` virtual router handshake (`C2S 0x67/0x68 -> 0x6C -> 0x6B`).

---

## Fix 1 — `PARTY_DispatchRelationAction` (`D2Game:0x6FD10A70`, table `0x6FD1A3B0`)

- **File**: `src/d2kern-113c/game/k2-w5b9-113c.ts`
- **Binary evidence**: `D2Game:0x6FD10AF7` reads `pfn = *(uint32_t *)(0x6FD1A3B0 + actionIdx * 4)` and calls all 8 party/relation action handlers directly:
  - `0x6FD10F40` — Hardcore loot toggle (`C2S 0x5D` btn 1, flag `0x01`)
  - `0x6FD10EE0` — Mute (`C2S 0x5D` btn 2, flag `0x02`)
  - `0x6FD10E80` — Squelch (`C2S 0x5D` btn 3, flag `0x04`)
  - `0x6FD11130` — Hostile (`C2S 0x5D` btn 4, flag `0x08`)
  - `0x6FD10870` — Party invite (`C2S 0x5E` action `0x06`)
  - `0x6FD10900` — Cancel invite (`C2S 0x5E` action `0x07`)
  - `0x6FD10D50` — Accept invite (`C2S 0x5E` action `0x08`)
  - `0x6FD110F0` — Leave party (`C2S 0x5E` action `0x09`)
- **Defect & fix**: When `onDispatchAction` hook was omitted (the live kernel path), `PARTY_DispatchRelationAction_6FD10A70_113c` returned without dispatching any handler. Wired all 8 already-ported handlers in a default `switch (pfnHandler >>> 0)` (preserving optional hook override for unit tests).

---

## Fix 2 — `PLRTRADE_TryInitiatePlayerTrade` (`D2Game:0x6FC90D90`) & `PLAYERLIST_SetHostileDelayTick` (`D2Game:0x6FD10090`) `GetTickCount` IAT (`0x6FD18D10`)

- **Files**: `src/d2kern-113c/game/k2-w4b3-113c.ts`, `src/d2kern-113c/game/k2-w2b8-113c.ts`
- **Binary evidence**:
  - `D2Game:0x6FC90DDC`: `call DWORD PTR ds:0x6FD18D10` (`KERNEL32.GetTickCount`) compared against `pPlayerData + 0x54` (warn throttle) and `pPlayerData + 0x58` (`0x1388` ms post-cancel trade cooldown).
  - `D2Game:0x6FD100D0`: `call DWORD PTR ds:0x6FD18D10` written to `pPlayerData + 0x160` for hostile/trade cooldown delay.
- **Defect & fix**:
  - `0x6FC90D90` defaulted `ebpTick` to `0` when `hooks?.onGetTickCount` was omitted, rejecting trade re-initiation after cancel cooldown. Now reads the virtual clock tick directly from `0x6FD18D10` when mapped.
  - `0x6FD10090` previously dereferenced `m.u32(m.u32(0x6FD18D10))` instead of reading the virtual clock scalar directly like all other `0x6FD18D10` sites in `src/d2kern-113c/game/`. Changed to direct scalar read `m.u32(0x6FD18D10) >>> 0` (matching all 30 sibling sites and migrating the two K2 unit tests `w2b8.test.ts` and `k2-disasm-verified-wave4.test.ts` to scalar ticks; `hooks.getTickCount` remains supported).

---

## Fix 3 — `D2Game` Party Control Allocation, Canonical `C2S 0x6C` Save Upload & Peer Player Spawn Flags (`0x6FC4C48C`, `0x6FD01EA3`, `0x6FC6BEFE`, `0x6FC6B5E4`)

- **File**: `src/server/net/d2gs-kernel-bridge-113c.ts`
- **Binary evidence**:
  - `D2Game:0x6FC4C48C`: game creation allocates `pPartyControl` (`PARTY_AllocPartyControl`, `0x6FCBBE40`) into `pGame + 0x1D2C` alongside `pArena` (`0x6FC4C427 -> 0x6FCD2560`, `+0x1D28`).
  - `D2Game:0x6FD01EA3` (`SUNIT_AllocUnitData`): newly allocated player units carry `UNITFLAG_ISNEW` (`0x10`) in `pUnit + 0xC4` (`dwFlags |= 0x1E`), causing room sync to call `0x6FC9B0A0` full spawn (`59 75 20×5 9d×2 aa 0d 76`) for existing peer clients in the spawn room and pass `bPreSynced = 1` to `UNIT_SyncStateAndStatsToClient` (`0x6FC988B0`, skipping redundant incremental `0x47/0x48`).
  - `D2Game:0x6FC6BEFE -> 0x6FCBB3CD` (`D2Common.#10201`): clears `dwFlags2 (+0xC8) & 1` after join sync, and full-DRLG placement (`0x6FC6B5E4 -> 0x6FD00F40 -> 0x6FC57E20 -> 0x6FC982F0`) sets `dwFlags (+0xC4) |= 0x01` (`UNITFLAG_DOUPDATE`), so peers receive the post-spawn mode-sync `0x0D` while self is filtered by `0x6FCED190`.
  - `D2Game:0x6FCEB0DB -> 0x6FC4AAC0 -> 0x6FC6A190`: canonical `C2S 0x6C` wire header is 6 bytes `[0x6C, u8 nChunkLen, u32 LE nTotalSize, u8 data[nChunkLen]]` with `0 < nTotalSize < 0x2000` (`dwSaveArg178 = 0` is pushed by `0x6FC4AAC7`, never sent on the wire). Under `gameType ∈ {1, 2}`, `CLIENTS_LoadFromSaveBuffer` (`0x6FC761D1..0x6FC761E2`) returns error `0x0E` (5-byte Queue-0 `S2C 0xB4 [0x0E, 0, 0, 0]` via `0x6FC4E3C0`) if `pClient->dwSaveSize (+0x180) == 0`, and frees the assembled buffer via `CLIENTS_FreeSaveDataBuffer` (`0x6FC69630` at `0x6FC7622D`) after loading.
- **Defect & fix**: Allocated `pGame + 0x1D2C` via `PARTY_AllocPartyControl_6FCBBE40_113c` (eliminating `Party.cpp:127` assert on party creation), set `dwFlags |= 0x1E` on spawn, cleared `dwFlags2 & 1` before placement, set `dwFlags |= 0x01` in full-DRLG placement, and forwarded `bPreSynced` through `syncPlayerUnitToClient` in `replay-kernel-113c.ts`. Added canonical 6-byte `C2S 0x6C` (`CS_SAVE_CHUNK`) assembly in `handleSystemQueue0Packet` (wiring `CLIENTS_AppendSaveDataChunk_6FC6A190_113c` with `totalSize < 0x2000`, `dwSaveArg178 = 0`, `6 + chunkLen <= pktLen`), parsed each joining client's assembled `.d2s` via `parseAssembledClientSave113c` (`readD2sSave113c` + ported sub-loaders `0x6FD0B440`, `0x6FC74810`, `0x6FD0CF30`, `0x6FD0D960`, `0x6FD0CBD0`, `0x6FD0D880`, `0x6FD0CC90`, matching `LocalKernelD2gsAdapter113c`), rejected missing `C2S 0x6C` on `C2S 0x6B` under `gameType ∈ {1, 2}` (`deferJoinTick`) with Queue-0 `S2C 0xB4 [0x0E, 0, 0, 0]` + disconnect, and freed the save buffer via `CLIENTS_FreeSaveDataBuffer_6FC69630_113c`.

---

## Fix 4 — Missing `UNIT_PLAYER` Event Table Entry `0x0D` (`D2Game:0x6FD1BB74[13] -> 0x6FC93570`)

- **File**: `src/d2kern-113c/game/replay-kernel-113c.ts`
- **Binary evidence**: Full dump of `D2Game.dll@0x6FD1BB74[0..13]` (`UNIT_PLAYER` event dispatch table) shows slot `13` (`0x0D`) is `PLRTRADE_Event0D_StepTradeState` (`0x6FC93570`), which transitions green-button trade lock (`tradeState = 7`) and executes the delayed trade button unlock/commit timer.
- **Class-of-bug sweep**: Audited all 14 entries `0x6FD1BB74[0..13]`; slot `13` was the sole missing non-null entry in the player event dispatcher.
- **Fix**: Wired `evType === 13` -> `D2Game_6FC93570_113c(m, pGame, pUnit, arg14, arg18)`.

---

## Fix 5 — Targeted Unit Event Sound Filter (`D2Game:0x6FC9AC50`)

- **File**: `src/d2kern-113c/game/boot-init-gap-b-113c.ts`
- **Binary evidence**: `D2Game:0x6FC9AC50(edi = pUnit, eax = pClient)` (`0x6FC9AC54..0x6FC9AC67`) checks `pOwner = *(uint32_t *)(pUnit + 0x70)` and skips queuing `S2C 0x2C` if `pOwner != NULL && CLIENTS_GetPlayerUnit(pClient) != pOwner`.
- **Defect & fix**: `D2GAME_MONSTER_SyncMonsterUnitToClient113c` invoked `MONSTER_BroadcastEventSoundToClients113c(mem, pUnit, mem.u16(pUnit + 0x6e), pClient)` (4-arg legacy positional mismatch, dropping `pClient` out of slot 3 so `pUnit + 0x70` filtering was bypassed and targeted NPC greetings leaked to peers — observed on `k9-mp-hostile-pvp-ear` F66). Fixed to `MONSTER_BroadcastEventSoundToClients113c(mem, pUnit, pClient)` matching the 3-parameter contract (`0x6FC9AC50`).

---

## Fix 6 — Unconditional Peer Delivery of `S2C 0x0D` in `D2Game:0x6FCEB950` (`0x6FD22CE0[4/9/17]`)

- **File**: `src/d2kern-113c/game/replay-kernel-113c.ts`
- **Binary evidence**: Disassembly of `D2Game:0x6FCEB950..0x6FCEBA15` shows no self-vs-peer client check; it reads `modeByte = *(uint32_t *)(0x6FD22CE4 + mode * 12)` (`0x06` GetHit, `0x12` Block, `0x09` Dead) and unconditionally queues 13-byte `S2C 0x0D` to `pClient` via `0x6FCAA3E0` (unlike `0x6FCED190` for modes `1/5`, which skips self).
- **Defect & fix**: `syncPlayerMode` in `buildClientRoomSyncCallees113c` had an erroneous `if (u3 === pPlr)` guard suppressing peer `S2C 0x0D` GetHit/Block notifications (observed on `k9-mp-hostile-pvp-ear` F231 PvP hit). Removed the guard so both self and peer clients in adjacent rooms receive `0x0D`.

---

## Fix 7 — Full 20-Mode Player Sync Table in `UNIT_SendFullUnitSyncToClient` (`D2Game:0x6FC9B43E -> 0x6FCEB8F0`, table `0x6FD22CE0[0..19]`)

- **File**: `src/d2kern-113c/game/boot-init-gap-a-113c.ts`
- **Binary evidence**: `D2Game:0x6FC9B43E` invokes `0x6FCEB8F0` (`D2GAME_PLRMODES_DispatchModeSyncToClient`) using the complete 20-entry table at `0x6FD22CE0..0x6FD22DCF` (12 bytes/entry: `{ pfn, pktMode, arg2 }`):

| Player Modes | Handler VA | `pktMode` | Ported TS Function |
| --- | --- | --- | --- |
| `0` (`DEATH`) | `0x6FCED2C0` | `0x08` | `PLRMODES_SendPlayerStop0DAndSyncStatAF_6FCED2C0_113c` |
| `1, 5` (`NEUTRAL`, `TOWNNEUTRAL`) | `0x6FCED190` | `0x07` | Direct inside `D2GAME_PLRMODES_DispatchModeSyncToClient113c` (`handlerKind === 2`) |
| `2, 3, 6` (`WALK`, `RUN`, `TOWNWALK`) | `0x6FCEE150` | `0x01 / 0x17 / 0x01` | `SPLAYER_BroadcastUnitMovementToClient113c` |
| `4, 9, 17` (`GETHIT`, `BLOCK`, `DEAD`) | `0x6FCEB950` | `0x06 / 0x12 / 0x09` | `SUNITDMG_TriggerBlockEvents113c(..., dllAbi = true)` |
| `7, 8, 10..16, 18` (attack/cast/seq) | `0x6FCEE310` | `0x15` | `C2S_BroadcastPlayerSkillOrAttackAction113c` |
| `19` (`KNOCKBACK`) | `0x6FCEBA20` | `0x14` | `NET_SendUnitMovePacket0F113c` |

- **Defect & fix**: Both branches of `UNIT_SendFullUnitSyncToClient113c` (default and custom-callee paths) previously passed a stub callback handling only modes `0` and `0x11`, dropping `S2C 0x0F` / `0x10` / `0x0D` / `0x4C` whenever a peer player entered another client's room visibility while moving, attacking, casting, hit, or blocking (observed on `k9-mp-chat-whisper-quest-share` F836 missing `0f000200000017fa157b1600fa157f16` between `0xAA` and `0x76`). Replaced both sites with `dispatchFullPlayerModeSyncHandler113c` covering all 20 modes of `0x6FD22CE0`.

---

## Fix 8 — Mid-Run Stamina Exhaustion Transition `PLRMODE_RUN (3) -> PLRMODE_WALK (2)` (`D2Game:0x6FC99BA8..0x6FC99BD5`)

- **File**: `src/d2kern-113c/game/replay-kernel-113c.ts`
- **Binary evidence** (`D2Game:0x6FC99B90`, `PLAYER_StepModeWalkOrRun`):

```asm
6fc99ba8: push   esi
6fc99ba9: call   0x6fc2a68e        ; STATES_CheckState(pPlayer, 0x0D = STATE_BLAZE)
6fc99bae: test   eax,eax
6fc99bb0: je     0x6fc99bb8
6fc99bb2: push   ebp
6fc99bb3: call   0x6fc639a0        ; SKILLS_SpawnBlazeTrailMissileOnStep
6fc99bbc: cmp    DWORD PTR [esi+0x10],0x3 ; PLRMODE_RUN
6fc99bc0: jne    0x6fc99bda
6fc99bc2: mov    edi,esi
6fc99bc4: call   0x6fc97bb0        ; PLAYER_DrainRunStamina -> 0 when clamped to 0
6fc99bc9: test   eax,eax
6fc99bcb: jne    0x6fc99bda
6fc99bcd: push   ebp               ; pGame
6fc99bce: mov    eax,0x2           ; PLRMODE_WALK
6fc99bd3: mov    ecx,esi           ; pPlayer
6fc99bd5: call   0x6fc98610        ; PLAYER_StartWalkOrRunMode(2, pPlayer, pGame)
```

- **Defect & fix**: The `PLR_EVENT_MODE_STEP` callback in `replay-kernel-113c.ts` discarded the return value of `PLAYER_DrainRunStamina113c(mem, plr)` (observed on `k9-mp-chat-whisper-quest-share` F4878 when `MpHost` ran out of stamina `0/35328` in Den of Evil: real DLL switched `mode 3 -> 2` and emitted `0f000100000001e11dc21300de1dc513` to `MpPal`, while TS stayed in `mode 3`). Ordered `STATE_BLAZE` before stamina drain and called the already-ported `PLAYER_StartWalkOrRunMode113c(mem, PLRMODE_WALK, plr, pg)` (with `pathUnitByPtr` sync) whenever `PLAYER_DrainRunStamina113c` returns `0`.

---

## Fix 9 — `S2C 0x26` Type `0x06` (`WhisperEcho`) Uninitialized Stack Byte `+9` (`D2Game:0x6FCEDE9B`, `D2Client:0x6FB2F780`)

- **File**: `tools/oracle/lib/s2c-normalizer.ts`
- **Binary evidence**:
  - **Writer (`D2Game:0x6FCEDE9B..0x6FCEDF11 -> 0x6FCAB470`)**: allocates `D2GSPacketSrv26` on the stack at `[esp+0x288]` without zero-initializing it, writes bytes `+0..+8` (`0x26`, `bChatType = 0x06`, `bLang`, `bUnitType`, `dwUnitId`, `bColor`) and the null-terminated recipient + message strings starting at `+10`, and **never writes byte `+9`** (`[esp+0x291]`), transmitting raw stack residue on `bChatType === 0x06` (`WhisperEcho`).
  - **Reader (`D2Client:0x6FB5F9F0 -> 0x6FB2F780`, `0x6FB2F885..0x6FB2F903`)**: on `nChatType == 6`, dispatches directly to the whisper-echo chat formatter (string `0xE4A`), reading `[ebp+0x0A..]` (`szName`/`szMessage`) and pushing hardcoded color `0x02` (green); neither `[ebp+0x08]` nor `[ebp+0x09]` is read.
- **Fix**: Narrow, symmetric mask in `normalizeS2cPacket113c` zeroing **only** byte `+9` when `lower.startsWith('2606') && lower.length >= 24 && (lower.length & 1) === 0`. All other `S2C 0x26` chat types (`0x01`, `0x02`, etc.) and all semantic bytes remain strictly unmasked.
