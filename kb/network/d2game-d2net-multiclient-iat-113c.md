# `D2Game.dll` Multi-Client `D2Net.dll` IAT Router & `gameType=2` Join Protocol (Diablo II: LoD v1.13c)

## Scope & Binary Provenance

Authoritative disassembly specification for deterministic multi-client (`2..8` players) headless execution against Blizzard's Diablo II: LoD v1.13c server DLLs without TCP sockets or background network threads (`tools/oracle/headless/d2host-113c.c`, `tools/oracle/hook/d2oracle.c`, `src/server/net/d2gs-kernel-bridge-113c.ts`).

- **`samples/d2/D2Game.dll` v1.13c**: PE32 ImageBase `0x6FC20000`, `IMAGE_IMPORT_DESCRIPTOR` for `D2Net.dll` (`ILT 0x6FD1E0B0..0x6FD1E0D8`, `IAT 0x6FD18B48..0x6FD18B70`, 11 slots terminated at `0x6FD18B74`).
- **`samples/d2/D2Net.dll` v1.13c**: PE32 ImageBase `0x6FBF0000`.
- Cross-reference: `kb/network/d2game-d2net-iat-113c.md` (single-slot `Fog.dll` / `QServer` internals).

---

## 1. Complete 11-Slot `D2Net.dll` IAT Table (`0x6FD18B48..0x6FD18B70`)

Every server-side network call in `D2Game.dll` passes through these exact 11 IAT entries. Hooking all 11 entries on `D2Game.dll` before `D2Game.#10038` (`GAME_InitGameData`) replaces `D2Net.dll` + `Fog.dll` `QServer` completely with a deterministic, single-threaded, zero-socket virtual router supporting `dwClientId = 1..8`.

| Slot | `D2Game` IAT VA | `D2Game` Thunk VA | `D2Net` Ordinal | Calling Convention & Signature | Virtual Multi-Client Router Contract (`d2host-113c.c`) |
|---:|---|---|---|---|---|
| 0 | `0x6FD18B48` | `0x6FC2A388` | `#10003` | `int __stdcall GetLastError(void)` (`ret`) | Return `0` (no Winsock error). Called at `0x6FC4D5F0` only if `#10002` returns `<= 0`. |
| 1 | `0x6FD18B4C` | `0x6FC2A382` | `#10017` | `int __stdcall GetClientIp(uint32_t dwClientId, char *szOut, uint32_t nBufLen)` (`ret 0xC`) | If `dwClientId` active and `nBufLen > 0`: write `"127.0.0.1"` (NUL-terminated); else write `szOut[0] = '\0'`. Return `0`. |
| 2 | `0x6FD18B50` | `0x6FC2A37C` | `#10000` | `int __stdcall DisconnectClient(uint32_t dwClientId)` (`ret 0x4`) | Look up `dwClientId`; if absent return `0`; if already closing return `1`; else mark closing, clear gameTag, return `1`. |
| 3 | `0x6FD18B54` | `0x6FC2A376` | `#10016` | `int __stdcall DequeueQ1(uint8_t *pOutBuf, uint32_t nMaxLen)` (`ret 0x8`) | Queue `1` (gameplay C2S `0x01..0x66`). Return `-1` if empty; else write `[u32 dwClientId, u8 pkt[pktLen]]` (clamped to `min(nMaxLen, 0x5B4)`) and return `pktLen`. |
| 4 | `0x6FD18B58` | `0x6FC2A370` | `#10035` | `int __stdcall DequeueQ0(uint8_t *pOutBuf, uint32_t nMaxLen)` (`ret 0x8`) | Queue `0` (system/handshake C2S `0x67..0x70`). Return `-1` if empty; else write `[u32 dwClientId, u8 pkt[pktLen]]` and return `pktLen`. |
| 5 | `0x6FD18B5C` | `0x6FC2A36A` | `#10014` | `int __stdcall DequeueQ2(uint8_t *pOutBuf, uint32_t nMaxLen)` (`ret 0x8`) | Queue `2` (admin/control). Always return `-1` (empty). |
| 6 | `0x6FD18B60` | `0x6FC2A364` | `#10015` | `uint32_t __stdcall GetClientGameId(uint32_t dwClientId)` (`ret 0x4`) | Return stored `dwGameTag` for `dwClientId`, or `0` if absent. |
| 7 | `0x6FD18B64` | `0x6FC2A35E` | `#10002` | `uint32_t __stdcall SendToClient(uint32_t nQueue, uint32_t dwClientId, const uint8_t *pBuf, uint32_t nLen)` (`ret 0x10`) | If `dwClientId` active and not closing: accept outbound S2C batch (capturing error codes `0xB0`/`0xB4` for diagnostics) and return `nLen`; else return `0`. |
| 8 | `0x6FD18B68` | `0x6FC2A358` | `#10001` | `void __stdcall DropClientSource(uint32_t dwClientId, const char *szFile, uint32_t nLine)` (`ret 0xC`) | Log drop reason `(dwClientId, szFile, nLine)` and mark `dwClientId` closing/disconnected. |
| 9 | `0x6FD18B6C` | `0x6FC2A394` | `#10009` | `uint32_t __stdcall SetCloseCallback(uint32_t pfnCallback)` (`ret 0x4`) | Store `pfnCallback` (`D2Game:0x6FC4D2F0` registered at `0x6FC4D4EA`) and return `pfnCallback`. |
| 10 | `0x6FD18B70` | `0x6FC2A38E` | `#10021` | `void __stdcall SetClientGameId(uint32_t dwClientId, uint32_t dwGameTag)` (`ret 0x8`) | If `dwClientId` exists, store `dwGameTag` (`gameHashKey`) for `#10015`; silent no-op if absent. |

---

## 2. `D2Game.#10040` (`0x6FC4E460`) — Main Inbound Packet Pump

```asm
6fc4e460: sub  esp, 0x200
; --- Drain Queue 0 (D2Net.#10035 -> 0x6FCEAF30) ---
6fc4e466: push 0x200
6fc4e46b: lea  eax, [esp+0x4]
6fc4e46f: push eax
6fc4e470: call 0x6fc2a370        ; IAT 0x6FD18B58 (D2Net.#10035)
6fc4e475: cmp  eax, -1
6fc4e478: je   0x6fc4e485
6fc4e47a: lea  ecx, [esp]        ; [u32 dwClientId, u8 pkt...]
6fc4e47d: push ecx
6fc4e47e: call 0x6fceaf30        ; Queue 0 handler (stdcall, ret 4)
6fc4e483: jmp  0x6fc4e466
; --- Drain Queue 1 (D2Net.#10016 -> 0x6FCEAE80) ---
6fc4e485: push 0x200
6fc4e48a: lea  edx, [esp+0x4]
6fc4e48e: push edx
6fc4e48f: call 0x6fc2a376        ; IAT 0x6FD18B54 (D2Net.#10016)
6fc4e494: cmp  eax, -1
6fc4e497: je   0x6fc4e4a5
6fc4e499: push eax               ; nPacketLen
6fc4e49a: lea  eax, [esp+0x4]    ; eax = [u32 dwClientId, u8 pkt...]
6fc4e49e: call 0x6fceae80        ; Queue 1 handler (eax = buf, stack: nLen, ret 4)
6fc4e4a3: jmp  0x6fc4e485
; --- Drain Queue 2 (D2Net.#10014 -> 0x6FC49CB0) ---
6fc4e4a5: push 0x200
6fc4e4aa: lea  eax, [esp+0x4]
6fc4e4ae: push eax
6fc4e4af: call 0x6fc2a36a        ; IAT 0x6FD18B5C (D2Net.#10014)
6fc4e4b4: cmp  eax, -1
6fc4e4b7: je   0x6fc4e4c3
6fc4e4b9: lea  eax, [esp]
6fc4e4bc: call 0x6fc49cb0        ; Queue 2 admin handler (eax = buf)
6fc4e4c1: jmp  0x6fc4e4a5
6fc4e4c3: add  esp, 0x200
6fc4e4c9: ret
```

**Deterministic Order Invariant**: Within every `D2Game.#10040()` call, `D2Game.dll` drains Queue `0` completely (FIFO), then Queue `1` completely (FIFO), then Queue `2` completely (FIFO).

---

## 3. `0x6FCEAE80` — Queue 1 Per-Client Gameplay Dispatch

```asm
6fceae80: mov  esi, [eax]        ; esi = dwClientId
6fceae85: push esi
6fceae86: lea  ebx, [eax+0x4]    ; ebx = pPacket
6fceae89: call 0x6fc2a364        ; D2Net.#10015(dwClientId) -> dwGameHashKey
6fceae8e: push eax
6fceae8f: call 0x6fc4aae0        ; GAME_LockGameByHashKey(dwGameHashKey) -> edi = pGame
6fceae9e: mov  eax, [edi+0x88]   ; walk pGame->pClientList (+0x88), next [eax+0x4A8]
6fceaea8: cmp  [eax], esi        ; match *(u32*)(pClient + 0x00) == dwClientId
6fceaeaa: je   0x6fceaec3
...
6fceaec3: mov  ecx, esi
6fceaec5: mov  eax, edi
6fceaec7: call 0x6fc69fe0        ; CLIENTS_GetClientById(pGame, dwClientId) -> esi = pClient
6fceaef1: call [0x6fd18d10]      ; GetTickCount()
6fceaef9: mov  [esi+0x3d8], eax  ; pClient->dwLastRecvTick = now
6fceaeff: call 0x6fc6ad10        ; CLIENTS_GetPlayerUnit(pClient, 0) -> eax = pPlayer
6fceaf08: cmp  dword [eax], 0    ; verify pPlayer->dwUnitType == UNIT_PLAYER (0)
6fceaf11: push ecx               ; nPacketLen
6fceaf12: push edi               ; pGame
6fceaf13: mov  esi, eax          ; esi = pPlayer
6fceaf15: call 0x6fcec550        ; C2S_Dispatch(ebx=pPacket, esi=pPlayer, pGame, nPacketLen)
6fceaf1c: call 0x6fc49ba0        ; GAME_UnlockGame(pGame)
```

In `d2oracle.c`, `inc <frame> <clientId> <c2s_hex>` looks up the `pClient` in `pGame->pClientList (+0x88)` with `*(uint32_t *)(pClient + 0x00) == clientId`, resolves its `pPlayer` (`*(uint32_t *)(pClient + 0x174)`), and invokes `c2s_dispatch(game, pPlayer, pkt, len)` (`0x6FCEC550`) directly inside `on_pre_frame` — preserving the exact same in-frame `cover_arm` window and S2C capture timing as single-client `in <frame> <c2s_hex>`.

---

## 4. `0x6FCEAF30` — Queue 0 System Packet Dispatcher (`0x67..0x70`)

`0x6FCEAF30` reads `ebx = *(u32*)pBuf` (`dwClientId`), `ebp = pBuf + 4` (`pPacket`), subtracts `0x67` (`add eax, -0x67`), checks `<= 9`, and jumps through `0x6FCEB15C[opcode - 0x67]`:

| Opcode | Table VA | Handler VA | Description |
|---|---|---|---|
| `0x67` | `0x6FCEB15C` | `0x6FCEAF57` | `CS_CREATEGAME` (`46`B) -> `0x6FC4A850` validate -> `0x6FC4C2D0` create game & Client 1 |
| `0x68` | `0x6FCEB160` | `0x6FCEAFC2` | `CS_JOINGAME` (`37`B) -> `0x6FCEAD60` validate -> `0x6FC4A740` -> `0x6FC4BB10` attach client |
| `0x69` | `0x6FCEB164` | `0x6FCEB08A` | `CS_LEAVEGAME` (`1`B) -> `0x6FC69930(dwClientId, 4)` -> `0x6FC4DC70` |
| `0x6A` | `0x6FCEB168` | `0x6FCEB0AC` | `CS_KEEPALIVE` -> `0x6FC4BA10` |
| `0x6B` | `0x6FCEB16C` | `0x6FCEB0BA` | `CS_ENTER_GAME` (`1`B) -> `0x6FC69930(dwClientId, 1)` -> `0x6FC4E360` |
| `0x6C` | `0x6FCEB170` | `0x6FCEB0DB` | `CS_SAVE_CHUNK` (`6 + chunkLen`B) -> `0x6FC4AAC0` -> `0x6FC6A190` |
| `0x6D` | `0x6FCEB174` | `0x6FCEAFAA` | `CS_PING` (`9`B) -> `0x6FC6A780` -> `S2C 0x8F` Pong |
| `0x6E` | `0x6FCEB178` | `0x6FCEB114` | `CS_REQUEST_SAVE` -> `0x6FC4A6E0` -> `0x6FC4D7E0` |
| `0x6F` | `0x6FCEB17C` | `0x6FCEB151` | No-op |
| `0x70` | `0x6FCEB180` | `0x6FCEB131` | `CS_CLIENT_READY` -> `0x6FC6A0A0` -> `[pClient+0x504] = 1` |

### 4.1 `C2S 0x67` (`CS_CREATEGAME`, `0x2E = 46` bytes) & `gameType = 2`
- `pkt67[0x00] = 0x67`
- `pkt67[0x01..0x10]`: `szGameName` (NUL-terminated, `<= 15` chars)
- `pkt67[0x11]`: `nGameType` — **`0x02`** (TCP/IP Open Multiplayer) for `--clients >= 2` (stored at `pGame + 0x6A`; `0x03` remains Single Player when `--clients <= 1`)
- `pkt67[0x12]`: `bCharClass` (`0..6`)
- `pkt67[0x13]`: `bHardcore` (`0x04` if Hardcore else `0x00`)
- `pkt67[0x14]`: `nDifficulty` (`0..2`)
- `pkt67[0x15..0x24]`: `szCharName` (NUL-terminated, `<= 15` chars)
- `pkt67[0x25..0x26]`: `wGameToken` (`0`)
- `pkt67[0x27..0x2A]`: `dwArenaFlags` (`0x00100004` LoD / `0x00000004` Classic, `| 0x00000800` if Hardcore)
- `pkt67[0x2D]`: `bLocale` (`0x00` ENG)
- `0x6FC4C2D0` calls `0x6FC6A9B0` (creates `pClient`, links into `pGame->pClientList +0x88` and global hash `[0x6FD307B8]` / name hash `[0x6FD303B8]`), calls `D2Net.#10021(dwClientId, gameHashKey)` at `0x6FC4C478`, initializes subsystems (`0x6FCBBE40` party, `0x6FCEACC0` monreg, `0x6FC2B9A0` objects, `0x6FCAFBE0` NPCs, `0x6FC548A0` quests), stores `gameHashKey` at `[0x6FD30C08]` via `0x6FC4A2D0`, and calls `0x6FC4AC60` (`S2C 0x01` + `S2C 0x00`, `dwClientState = 1`).

### 4.2 `C2S 0x68` (`CS_JOINGAME`, `0x25 = 37` bytes) — `0x6FCEAD60` Validation Gates
When `g_pServerCallbacks` (`[0x6FD31C3C]`) is `NULL` (standalone Open TCP/IP), `0x6FCEAFC2` calls `0x6FCEAD60(eax = wGameToken, edi = szCharName, stack = dwVersion)`:
- **`0x6FCEAD63`**: `cmp eax, 1; je 0x6fcead71` — **`wGameToken` at `pkt68[+0x05..+0x06]` MUST be `1`** (else returns error `0x06` -> `S2C 0xB4` + `D2Net.#10001`).
- **`0x6FCEAD83`**: reads `gameHashKey = [0x6FD30C08]` and locks `pGame` via `0x6FC4AAE0`.
- **`0x6FCEADC4`**: `cmp dword [esp+0x10], 0x0d; je 0x6fceaddf` — **`dwVersion` at `pkt68[+0x08..+0x0B]` MUST be `0x0D` (`13` = v1.13c)** (else returns error `0x10`).
- **`0x6FCEADDF`**: `cmp dword [ebp+0x8c], 8; jl 0x6fceadfc` — rejects if `pGame->nClients >= 8` (error `0x0F`).
- **`0x6FCEADFC..0x6FCEAE60`**: requires `2 <= strlen(szCharName) <= 15` and scans `pGame->pClientList` (`[ebp+0x88]`, next `+0x4A8`) with case-insensitive `SStrCmpI` (`0x6FC2A286`) rejecting duplicate character names (error `0x06`).
- **`0x6FC4A740`**: validates `bLocale < 0x0D`, `dwClientId` not already in `[0x6FD307B8]` (`0x6FC698B0`), `szCharName` not already in `[0x6FD303B8]` (`0x6FC697C0`), `bCharClass < 7`, and character name characters (`0x6FC4A110`).
- **`0x6FC4BB10`**: resolves `gameHashKey = [0x6FD30C04 + wGameToken*4]` (`wGameToken == 1` -> `[0x6FD30C08]`), calls `D2Net.#10021(dwClientId, gameHashKey)` (`0x6FC4BB71`), creates `pClient` via `0x6FC6A9B0` (`0x6FC4BB8E`), and calls `0x6FC4AC60` (`S2C 0x01` + `S2C 0x00`, `dwClientState = 1`).

Wire layout (`37` bytes):
- `+0x00` (`u8`): `0x68`
- `+0x01` (`u32 LE`): `dwGameHash` (`0`)
- `+0x05` (`u16 LE`): `wGameToken` = `1`
- `+0x07` (`u8`): `bCharClass` (`0..6`)
- `+0x08` (`u32 LE`): `dwVersion` = `0x0000000D`
- `+0x0C..+0x13` (`8B`): `0`
- `+0x14` (`u8`): `bLocale` = `0`
- `+0x15..+0x24` (`16B`): `szCharName` (NUL-terminated ASCII, `2..15` chars, distinct per client)

### 4.3 `C2S 0x6C` (`CS_SAVE_CHUNK`) — `0x6FCEB0DB` -> `0x6FC4AAC0` -> `0x6FC6A190`
Wire layout (`6 + nChunkLen` bytes, `1 <= nChunkLen <= 255`):
- `+0x00` (`u8`): `0x6C`
- `+0x01` (`u8`): `nChunkLen`
- `+0x02` (`u32 LE`): `nTotalSize` (**asserted `< 0x2000`** at `0x6FCEB0DB: cmp dword [ebp+2], 0x2000; jb 0x6fceb103`)
- `+0x06..+(6 + nChunkLen - 1)`: raw `.d2s` slice

Execution chain:
1. `0x6FC4AAC0`: unpacks `nTotalSize = *(u32*)(pkt+2)`, `nChunkLen = *(u8*)(pkt+1)`, `pData = pkt + 6`, and calls `0x6FC6A190(eax=dwClientId, pData, nChunkLen, nTotalSize, 0)`.
2. `0x6FC6A190` (`CLIENTS_AppendSaveDataChunk`): looks up `pClient` in global client ID hash `[0x6FD307B8 + (dwClientId & 0xFF) * 4]` (next `[pClient+0x4AC]`).
   - When `pClient->dwSaveSize (+0x180) == 0`, allocates `nTotalSize` bytes via `Fog.#10045` (`0x6FC2A2E6`) and stores the pointer in `pClient->pSaveBuffer (+0x17C)`.
   - Copies `nChunkLen` bytes to `pSaveBuffer + curLen` (asserting `curLen + nChunkLen <= nTotalSize` at `0x6FC6A22F`), updates `pClient->dwSaveSize (+0x180)` and `pClient->dwSaveArg (+0x178)`.
   - When `dwSaveSize == nTotalSize`: sets `pClient->dwFlags (+0x3D4) |= 0x08`, computes the `.d2s` checksum (`0x6FC73170`) into `pClient+0x18C`, and returns `1`.

### 4.4 `C2S 0x6B` (`CS_ENTER_GAME`) & `CLIENTS_LoadFromSaveBuffer` (`0x6FC76430` -> `0x6FC761A0` -> `0x6FC761D1`)
1. `0x6FCEB0BA`: calls `0x6FC69930(dwClientId, 1)` (verifies `dwClientState == 1`) -> `0x6FC4E360(eax = dwClientId)`.
2. `0x6FC4E360`: locks `pGame` via `D2Net.#10015` + `0x6FC4AAE0`, verifies `dwClientId` is in `pGame->pClientList`, calls `0x6FC6BCC0` (`CLIENTS_JoinPlayerToGame`).
   - Inside `0x6FC6BCC0` -> `0x6FC76430`:
     ```asm
     6fc76442: mov  al, [edi+0x6a]     ; pGame->nGameType
     6fc76445: cmp  al, 1              ; Open BNet
     6fc76447: je   0x6fc76471         ; -> CLIENTS_LoadFromSaveBuffer (0x6FC761A0)
     6fc76449: cmp  al, 2              ; TCP/IP Open Multiplayer
     6fc7644b: je   0x6fc76471         ; -> CLIENTS_LoadFromSaveBuffer (0x6FC761A0)
     ; gameType == 3 (Single Player) falls through to 0x6FC763C0 (loads Save\<Name>.d2s from disk)
     ```
   - Inside `0x6FC761A0` (`CLIENTS_LoadFromSaveBuffer`):
     ```asm
     6fc761d1: mov  eax, [ebp+0x180]   ; pClient->dwSaveSize
     6fc761d7: test eax, eax
     6fc761d9: mov  ecx, [ebp+0x17c]   ; pClient->pSaveBuffer
     6fc761df: jne  0x6fc761eb
     6fc761e2: mov  eax, 0xe           ; ERROR 0x0E -> 0x6FC4E3C0 sends S2C 0xB4 + drops client!
     ```
   - When `dwSaveSize > 0`, `0x6FC761A0` calls `0x6FC76140` -> `0x6FD0DB50` (`PLAYERSAVE_ReadPlayerSaveData`), clears the save buffer (`0x6FC69630` for `nGameType ∈ {1, 2}` at `0x6FC76220..0x6FC7622D`), and runs `QUESTS_OnClientJoinGame` (`0x6FC55090` at `0x6FC76238`).
   - `0x6FC6BCC0` then emits the pre-`0x03` stream (`0x0B`, `0x59`, `0x75`, `0x94`, `0x9C`/`0x9D`, `0x7B`, `0x23`, `0x6FCEC030` sync group, `0x6FCBB3B0`).
3. On `0x6FC6BCC0` success (`eax == 0`):
   - `0x6FC4E402` calls `0x6FC4BF90` (loads act if needed, emits `0x03 LoadAct` + `0x53 Env`, sets `dwClientState = 2`).
   - `0x6FC4E43E` calls `0x6FC6B500` (places player in town room, emits `0x07` + `0x15` + `0x7E`, places saved companions).
   - `0x6FC4E445` sets `pClient->dwClientState = 3`.
   - All S2C packets queued during Step 2–3 occur inside `p_RecvPackets()` (`S2C_PHASE_PRE`) and are captured in `s2cPreByClient[cid]` of the upcoming frame `F`!

---

## 5. Multi-Client Join Completion (`0x6FC4D9B0` -> `0x6FC4C120`) & `cover_arm` Window

On the frame `F` (`dwGameFrame` advancing `F-1 -> F`) whose `p_RecvPackets()` processed Client `k`'s `0x68 -> 0x6C -> 0x6B` (setting `dwClientState = 3`), `GAME_UpdateGameFrame` (`0x6FC4E050`) runs `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4D9B0` at `0x6FC4DAD7..0x6FC4DC38`):

1. Walks `pGame->pClientList (+0x88)` (note: `0x6FC6A9B0` prepends each new client at the head of `pGame->pClientList`, so newly joined Client `k` is visited BEFORE Client `1`!).
2. For `dwClientState == 3` (`0x6FC4DAD7`):
   - Calls `0x6FC6B400` (`CLIENTS_UpdatePlayerRoom`: syncs adjacent rooms, units including existing players in town, self states/stats, `0x21`/`0x48`).
   - Emits `S2C 0x04 LoadDone` (`0x6FC4DB0F`) and transitions `dwClientState = 4` (`0x6FC4DB16`).
   - Calls `0x6FCF51A0(..., 1)` (`0x6FC4DB26`).
   - Calls `0x6FC4C120` (`GAME_SyncNewClientWithExistingPlayers`, `0x6FC4DB2D`):
     - For every other active client `edi != newClient`: sends existing player's `S2C 0x5B` (`0x6FCAE170`) to `newClient`, sends `newClient`'s `S2C 0x5B` to `edi`, and sends existing player's corpse `S2C 0x8E` (if any) to `newClient`.
     - Sends `newClient`'s own `S2C 0x5B` to `newClient` (`0x6FC4C288`) and arena scores `S2C 0x65` (`0x6FC4C293` -> `0x6FCD2D40`).
   - Broadcasts `S2C 0x8D` (`AssignPlayerToParty`, `0x6FC4DB4F` -> `0x6FCFFC10(..., 0x6FD10480)`).
   - Broadcasts `S2C 0x5A` (`EventMessage` subtype `0x02`, color `0x04`: `"<charName> joined our world"`, `0x6FC4DC2A` -> `0x6FCEBDB0`) to all clients.
3. For existing clients (`dwClientState == 4`, `0x6FC4DACA`):
   - Calls `0x6FC6B400` (`CLIENTS_UpdatePlayerRoom`), which syncs the newly placed player unit from `pRoom->pUpdateList` (`S2C 0x59 AssignPlayer` + `0x75` + equipment/states) directly to every existing client in adjacent rooms!

### `joinFrame >= 3` Rule for Tier 3 INT3 Coverage (`#2107` × `#2108`)
- Client 1 creates the game via `C2S 0x67 (gameType=2) -> C2S 0x6C -> Frame 1 -> C2S 0x6B` (joining on Frame 2, identical to single-player).
- Client `2..N` join at `joinFrame >= 3` (e.g., Frame 4 or 5): their `0x68/0x6C/0x6B` Queue-0 packets execute right before Frame `joinFrame`, so Frame `joinFrame`'s `GAME_UpdateGameFrame` (`0x6FC4D9B0`, `0x6FC4C120`, multi-client `0x6FC6B400` peer sync, `0x6FD10480`, `0x6FCEBDB0`) runs cleanly inside `d2oracle.c`'s `cover 3..lastFrame` INT3 coverage window (`#2108`).
- If a test overrides `joinFrame: 2`, `0x6FC4D9B0` executes on Frame 2 (outside `cover 3..lastFrame`), which is valid for unit tests but disallowed for K9-MP parity recordings.
