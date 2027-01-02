# D2Game.dll Out-of-Frame S2C Emission & SendUpdates Architecture (v1.13c)

## Summary

In Diablo II: Lord of Destruction v1.13c, the server frame driver executes three distinct stages per
25 fps tick (`D2Game.#10040` -> `D2Game.#10008` -> `D2Game.#10024`), matching both `Game.exe` and
`tools/oracle/headless/d2host-113c.c`:

1. **Pre-Frame Queue-0 Receive (`D2Game.#10040` `0x6FC4E460` -> `0x6FCEAF30`)**: dispatches
   system control packets (`C2S 0x67..0x70`), including `C2S 0x6B` (`EnterGame` join burst) and
   `C2S 0x6D` (`Ping` -> 33-byte `S2C 0x8F Pong` via `0x6FC6A780` -> `0x6FCAA3E0`).
2. **In-Frame Simulation (`D2Game.#10008` `0x6FC4E1E0` -> `GAME_UpdateGameFrame` `0x6FC4E050`)**:
   advances `dwGameFrame`, runs gameplay Queue-1 C2S inputs, event wheel timers, AI, combat, and
   `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4D9B0` -> `0x6FC6B400`, which increments
   `pClient + 0x1B0`).
3. **Post-Frame Flush (`D2Game.#10024` `0x6FC4DF10` -> `0x6FC4D980` -> `0x6FC4D500`)**: for every
   client with `dwClientState == 4`, optionally calls `0x6FC4C060` -> `0x6FCAA2A0` (writing
   `S2C 0x16` directly into `[pClient + 0x1B8]`, bypassing `0x6FCAA3E0`), then calls `0x6FC4BE20` ->
   `0x6FCEC030` (queuing `0x95`, `0x96`, `0x18`, `0x19`, `0x1A..0x1C`, and gold `0x1D..0x1F` via
   `0x6FCAA3E0`), and finally drains `[pClient + 0x1B8]` through `D2Net.#10002` (`0x6FC2A35E`).

Previously, `tools/oracle/hook/d2oracle.c` armed its `0x6FCAA3E0` hook solely during
`[on_pre_frame .. on_frame]` (stage 2) and did not hook `0x6FCAA2A0`, leaving all stage-1 and
stage-3 S2C packets invisible to real-DLL traces. Extending `d2oracle.c` with phased capture
(`OFF`/`PRE`/`IN_FRAME`/`POST`), hooking `0x6FCAA2A0`, and adding `d2oracle_finish_frame()` plus
Queue-0 `q0` injection in `d2host-113c.c` captures every out-of-frame S2C packet under `"s2cPre"`
and `"s2cPost"` while preserving `"s2c"` unchanged for K1–K6 golden compatibility.

All addresses below are verified directly against `samples/d2/D2Game.dll` (image base `0x6FC20000`),
`samples/d2/D2Client.dll` (`0x6FAB0000`), `samples/d2/D2Net.dll` (`0x6FBF0000`), and
`samples/d2/Fog.dll` (`0x6FF50000`).

---

## 1. `CLIENTS_QueuePacket` (`D2Game:0x6FCAA3E0`)

Calling convention: `eax = pClient`, stack `[esp+4] = pPacket`, `[esp+8] = nPacketLen`, `ret 8`.
6-byte prologue: `53 55 8B 6C 24 10` (`push ebx; push ebp; mov ebp, [esp+0x10]`).

```asm
6fcaa3e0: 53                   push   ebx
6fcaa3e1: 55                   push   ebp
6fcaa3e2: 8b 6c 24 10          mov    ebp,DWORD PTR [esp+0x10] ; nPacketLen
6fcaa3e6: 56                   push   esi
6fcaa3e7: 8b f0                mov    esi,eax                  ; pClient
6fcaa3e9: 33 db                xor    ebx,ebx
6fcaa3eb: 85 f6                test   esi,esi
6fcaa3ed: 0f 84 99 00 00 00    je     0x6fcaa48c
6fcaa3f3: 8b 96 bc 01 00 00    mov    edx,DWORD PTR [esi+0x1bc] ; pTailChunk
6fcaa3f9: 85 d2                test   edx,edx
6fcaa3fb: 74 02                je     0x6fcaa3ff
6fcaa3fd: 8b 1a                mov    ebx,DWORD PTR [edx]      ; oldLen
6fcaa3ff: 8d 04 2b             lea    eax,[ebx+ebp*1]
6fcaa402: 3d 00 02 00 00       cmp    eax,0x200                ; chunk data cap = 512B
6fcaa407: 57                   push   edi
6fcaa408: 7f 04                jg     0x6fcaa40e               ; overflow -> new chunk
6fcaa40a: 85 d2                test   edx,edx
6fcaa40c: 75 63                jne    0x6fcaa471
; Pop from freelist [pClient+0x1C0] or allocate 0x208 bytes via Fog_AllocServerMemory
6fcaa40e: 8b 96 c0 01 00 00    mov    edx,DWORD PTR [esi+0x1c0]
...
6fcaa442: 33 c0                xor    eax,eax
6fcaa444: b9 82 00 00 00       mov    ecx,0x82                 ; 0x82 * 4 = 0x208 bytes
6fcaa449: 8b fa                mov    edi,edx
6fcaa44b: f3 ab                rep stos DWORD PTR es:[edi],eax ; zero-initializes whole chunk
6fcaa44d: 89 82 04 02 00 00    mov    DWORD PTR [edx+0x204],eax ; pNext = NULL
6fcaa453: 8b 86 bc 01 00 00    mov    eax,DWORD PTR [esi+0x1bc]
6fcaa459: 85 c0                test   eax,eax
6fcaa45b: 75 08                jne    0x6fcaa465
6fcaa45d: 89 96 b8 01 00 00    mov    DWORD PTR [esi+0x1b8],edx ; pHeadChunk = edx
6fcaa463: eb 06                jmp    0x6fcaa46b
6fcaa465: 89 90 04 02 00 00    mov    DWORD PTR [eax+0x204],edx ; pOldTail->pNext = edx
6fcaa46b: 89 96 bc 01 00 00    mov    DWORD PTR [esi+0x1bc],edx ; pTailChunk = edx
; Append nPacketLen bytes to [edx + 4 + oldLen] and advance [edx] += nPacketLen
6fcaa471: 8b 74 24 14          mov    esi,DWORD PTR [esp+0x14] ; pPacket
...
6fcaa489: 01 2a                add    DWORD PTR [edx],ebp
6fcaa48f: c2 08 00             ret    0x8
```

Chunk layout (`D2ClientPacketBufferStrc`, `0x208` bytes):
- `+0x00`: `uint32_t dwUsedBytes` (`0..0x200`)
- `+0x04..+0x203`: `uint8_t aData[0x200]`
- `+0x204`: `D2ClientPacketBufferStrc *pNext`

Client fields:
- `pClient + 0x1B8`: `pHeadChunk`
- `pClient + 0x1BC`: `pTailChunk`
- `pClient + 0x1C0`: `pFreeChunkList`

A sweep of all 22 direct callers of `D2Net.#10002` (`0x6FC2A35E`) in `D2Game.dll` confirms that
gameplay, join, keepalive, and sync S2C packets route exclusively through `0x6FCAA3E0`, with one
sole exception: `S2C 0x16` (`NET_FlushPacket16_GroundUnitBatch`, `0x6FCAA2A0`).

---

## 2. `NET_FlushPacket16_GroundUnitBatch` (`D2Game:0x6FCAA2A0`) & 9 Unwritten Tail Bytes

### 2.1 Caller Chain & Registry Gate (`0x6FC4D4B0` -> `0x6FC4D500` -> `0x6FC4C060` -> `0x6FCAA2A0`)

`0x6FCAA2A0` has **exactly one** caller in `D2Game.dll`: tail-jump `0x6FC4C0DD: jmp 0x6fcaa2a0` at
the end of `CLIENTS_CollectAndFlushNearbyPlayerPositions` (`0x6FC4C060`), which is called solely
from `0x6FC4D54F` inside `CLIENTS_FlushPositionsSaveAndPacketQueue` (`0x6FC4D500`):

```asm
; D2Game.#10038 (0x6FC4D4B0) loads [0x6FD31C38] from registry:
6fc4d4b1: push   0x6fd31c38            ; &g_bPlayerPos (defaults to 0 when key absent)
6fc4d4b6: push   0x0
6fc4d4b8: push   0x6fd1cdcc            ; "PlayerPos"
6fc4d4bd: push   0x6fd1cdc0            ; "Diablo II"
6fc4d4c2: call   0x6fc2a29e            ; Storm SRegLoadValue

; 0x6FC4D500:
6fc4d53f: cmp    DWORD PTR [esi+0x4],0x4 ; dwClientState == 4
6fc4d543: jne    0x6fc4d559
6fc4d545: cmp    DWORD PTR ds:0x6fd31c38,ebx ; g_bPlayerPos != 0?
6fc4d54b: je     0x6fc4d554
6fc4d54d: mov    eax,esi               ; pClient
6fc4d54f: call   0x6fc4c060            ; CLIENTS_CollectAndFlushNearbyPlayerPositions
6fc4d554: call   0x6fc4be20            ; PLAYER_CheckAndSendCharSaveToClient
```

Inside `0x6FC4C060`:
- Requires `[pClient + 0x1B8] != NULL` (`0x6FC4C06A`), a valid player unit (`0x6FC4C070`), and
  `[pClient + 0x1B0] >= 10` (`0x6FC4C079`).
- Computes `maxCount = (0x1F3 - *(u32*)pHeadChunk) / 9` (`0x6FC4C08E..0x6FC4C0A5`, where
  `0x1F3 = 499 = 512 - 13`, reserving space for the 4-byte header + 9 extra bytes so the packet
  fits inside the 512-byte chunk without reallocating).
- Calls `0x6FC6AD80(pClient, maxCount)` to populate up to `maxCount` 9-byte unit records at
  `pClient + 0x1CC` (`u8 type, u32 unitId, u16 x, u16 y`) and store `nCount` at `pClient + 0x3BC`.
- Sets `edx = pClient` (`0x6FC4C0DA: mov edx, esi`) and tail-jumps to `0x6FCAA2A0`.

### 2.2 Disassembly Proof — Builder (`samples/d2/D2Game.dll@0x6FCAA2A0`)

Calling convention: **`edx = pClient`** (NOT `eax`), 0 stack arguments, bare `ret`, clobbers
`eax`, `ecx`, `edx`.
7-byte prologue: `51 8B 82 BC 03 00 00` (`push ecx; mov eax, [edx+0x3bc]`).

```asm
6fcaa2a0: 51                   push   ecx
6fcaa2a1: 8b 82 bc 03 00 00    mov    eax,DWORD PTR [edx+0x3bc] ; nCount
6fcaa2a7: 85 c0                test   eax,eax
6fcaa2a9: 74 63                je     0x6fcaa30e                ; early return BEFORE reading [edx+0x1b8]!
6fcaa2ab: 56                   push   esi
6fcaa2ac: 8b b2 b8 01 00 00    mov    esi,DWORD PTR [edx+0x1b8] ; pBuf = pClient->pHeadChunk
6fcaa2b2: 8b 0e                mov    ecx,DWORD PTR [esi]       ; oldLen
6fcaa2b4: 8d 4c 31 04          lea    ecx,[ecx+esi*1+0x4]       ; dst = &pBuf->aData[oldLen]
6fcaa2b8: 57                   push   edi
6fcaa2b9: 8d 7c c0 0d          lea    edi,[eax+eax*8+0xd]       ; wLen = 9 * nCount + 13 (NOT 4 + 9 * nCount!)
6fcaa2bd: c6 01 16             mov    BYTE PTR [ecx],0x16       ; pkt[0] = 0x16
6fcaa2c0: 88 41 03             mov    BYTE PTR [ecx+0x3],al     ; pkt[3] = nCount
6fcaa2c3: 66 89 79 01          mov    WORD PTR [ecx+0x1],di     ; pkt[1..2] = wLen = 9 * nCount + 13
6fcaa2c7: 83 c1 04             add    ecx,0x4                   ; dst += 4
6fcaa2ca: 85 c0                test   eax,eax
6fcaa2cc: 89 7c 24 08          mov    DWORD PTR [esp+0x8],edi   ; save wLen
6fcaa2d0: 7e 31                jle    0x6fcaa303
6fcaa2d2: 53                   push   ebx
6fcaa2d3: 81 c2 cc 01 00 00    add    edx,0x1cc                 ; CLOBBERS edx -> &pClient->aUnitBatch[0]
6fcaa2d9: 8b f8                mov    edi,eax                   ; loop counter = nCount
6fcaa2db: 55                   push   ebp
6fcaa2e0: 8b c2                mov    eax,edx
6fcaa2e2: 8b 28                mov    ebp,DWORD PTR [eax]       ; copy 9-byte entry:
6fcaa2e4: 8b d9                mov    ebx,ecx
6fcaa2e6: 89 2b                mov    DWORD PTR [ebx],ebp       ;   +0..+3 (type + id[0..2])
6fcaa2e8: 8b 68 04             mov    ebp,DWORD PTR [eax+0x4]
6fcaa2eb: 89 6b 04             mov    DWORD PTR [ebx+0x4],ebp   ;   +4..+7 (id[3] + x + y[0])
6fcaa2ee: 8a 40 08             mov    al,BYTE PTR [eax+0x8]
6fcaa2f1: 83 c1 09             add    ecx,0x9
6fcaa2f4: 83 c2 09             add    edx,0x9                   ; CLOBBERS edx
6fcaa2f7: 4f                   dec    edi
6fcaa2f8: 88 43 08             mov    BYTE PTR [ebx+0x8],al     ;   +8 (y[1])
6fcaa2fb: 75 e3                jne    0x6fcaa2e0
6fcaa2fd: 8b 7c 24 10          mov    edi,DWORD PTR [esp+0x10]  ; restore wLen
6fcaa301: 5d                   pop    ebp
6fcaa302: 5b                   pop    ebx
6fcaa303: 8b 06                mov    eax,DWORD PTR [esi]
6fcaa305: 0f b7 cf             movzx  ecx,di
6fcaa308: 03 c1                add    eax,ecx
6fcaa30a: 5f                   pop    edi
6fcaa30b: 89 06                mov    DWORD PTR [esi],eax       ; pBuf->dwUsedBytes += 9 * nCount + 13
6fcaa30d: 5e                   pop    esi
6fcaa30e: 59                   pop    ecx
6fcaa30f: c3                   ret
```

### 2.3 Disassembly Proof — Reader (`samples/d2/D2Client.dll@0x6FB5D9D0`)

```asm
6fb5d9d0: sub    esp,0x8
6fb5d9d3: mov    al,BYTE PTR [ecx+0x3]          ; nCount = pkt[3] (never reads pkt[1..2]!)
6fb5d9d6: test   al,al
6fb5d9d8: mov    DWORD PTR [esp+0x4],ecx
6fb5d9dc: jne    0x6fb5d9fd                     ; assert(nCount != 0)
...
6fb5d9fd: test   al,al
6fb5d9ff: push   edi
6fb5da00: lea    edi,[ecx+0x4]                  ; pEntry = &pkt[4]
6fb5da03: mov    DWORD PTR [esp+0x4],0x0        ; i = 0
6fb5da0b: jbe    0x6fb5da71
6fb5da10: movzx  edx,BYTE PTR [edi]             ; bUnitType
6fb5da13: mov    ecx,DWORD PTR [edi+0x1]        ; dwUnitId
6fb5da16: mov    ax,WORD PTR [edi+0x5]          ; wPosX
6fb5da1a: mov    bx,WORD PTR [edi+0x7]          ; wPosY
...                                             ; hash lookup & position sync (0x6FADA1B0)
6fb5da62: add    edi,0x9
6fb5da65: inc    eax
6fb5da66: cmp    eax,edx                        ; i < nCount
6fb5da6c: jl     0x6fb5da10
6fb5da75: ret
```

### 2.4 Wire Layout (`9 * nCount + 13` bytes) & Hook Safety Contract

| Offset | Size | Field | Written by `0x6FCAA2A0`? | Read by `0x6FB5D9D0`? |
| --- | ---: | --- | --- | --- |
| `+0` | 1 | `0x16` opcode | yes (`0x6FCAA2BD`) | dispatch |
| `+1..+2` | 2 | `wLen = 9 * nCount + 13` (u16 LE) | yes (`0x6FCAA2C3`) | framing only |
| `+3` | 1 | `nCount` | yes (`0x6FCAA2C0`) | yes (`0x6FB5D9D3`) |
| `+4 .. +(3 + 9*nCount)` | `9 * nCount` | `nCount × { u8 type, u32 id, u16 x, u16 y }` | yes (`0x6FCAA2E0..FB`) | yes (`0x6FB5DA10..1A`) |
| `+(4 + 9*nCount) .. +(12 + 9*nCount)` | **9** | **trailing padding (`9*nCount+13` vs `4+9*nCount`)** | **never written** (zero-filled by `0x6FCAA44B` on fresh/popped chunk) | **no** |

**Why `S2C 0x16` is NOT masked in `tools/oracle/lib/s2c-normalizer.ts`**: although `0x6FCAA2A0`
never writes the final 9 bytes, it writes in place into the client packet chunk `[pClient + 0x1B8]`,
and `CLIENTS_QueuePacket` (`0x6FCAA3E0`) unconditionally executes `rep stos` (`0x6FCAA442..0x6FCAA44B`,
`0x82` dwords = `0x208` bytes) to zero-fill the entire chunk on **both** acquisition paths
(free-list pop at `0x6FCAA41A` and fresh allocation at `0x6FCAA43B`). The 9 trailing bytes are
therefore deterministically `0x00` — confirmed in 36/36 authentic real-DLL `S2C 0x16` packets in
`tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz` — and are compared
strictly without normalization.

**Multi-chunk ordering note for `#2107`**: `0x6FCAA2A0` writes into the **head** chunk
`[pClient + 0x1B8]`, whereas `0x6FCAA3E0` appends to the **tail** chunk `[pClient + 0x1BC]`. When a
frame has already queued more than `0x200` bytes so `pHeadChunk != pTailChunk` AND `PlayerPos = 1`
is enabled, `pkt16_wrap` captures `0x16` at its `0x6FC4D54F` call point (after the in-frame packets
in `s2c`), while `0x6FC4D580` drains `pHeadChunk` before subsequent chunks on the wire. This is
only reachable with the non-default `PlayerPos` registry flag and has zero effect on stock 1.13c
or single-chunk frames.

Critical hook invariants implemented in `tools/oracle/hook/d2oracle.c` (`pkt16_pre`, `pkt16_post`, `pkt16_wrap`):
1. `pClient` is read from **`edx`** and saved across the trampoline call (since `0x6FCAA2D3`/`0x6FCAA2F4` clobber `edx`).
2. `nCount = *(uint32_t *)(pClient + 0x3BC)` is checked **before** dereferencing `[pClient + 0x1B8]`; if `nCount == 0`, the wrapper skips buffer reads completely so `nCount == 0 && pBuf == NULL` can never fault.
3. On return from the trampoline, `pBufAfter = *(uint8_t **)(pClient + 0x1B8)` and `newLen = *(uint32_t *)pBufAfter` are reloaded; `startOff = (pBufAfter == pBufBefore) ? oldLen : 0` safely handles buffer reallocation, and `s2c_record(pClient, pBufAfter + 4 + startOff, newLen - startOff)` records the exact written `S2C 0x16` bytes into the active phase buffer (`s2cPost`).

---

## 3. `D2Game.#10024` (`0x6FC4DF10`) -> `0x6FC4D980` -> `CLIENTS_FlushPositionsSaveAndPacketQueue` (`0x6FC4D500`)

`D2Game.#10024` (`0x6FC4DF10`, `SendUpdates(bForce, bUnused)`) iterates all 1024 game slots
(`0x6FD30C08..0x6FD31C08`), locks each live `pGame`, and calls `0x6FC4D980(edi = pGame, stack bUnused)`:

```asm
6fc4d980: mov    eax,DWORD PTR [edi+0x88]       ; pGame->pClientList
6fc4d986: test   eax,eax
6fc4d988: je     0x6fc4d9a5
6fc4d990: mov    esi,DWORD PTR [eax+0x4a8]      ; pNextClient
6fc4d996: push   0x1                            ; bFlushPositions = 1
6fc4d998: push   edi                            ; pGame
6fc4d999: call   0x6fc4d500                     ; eax = pClient
6fc4d99e: test   esi,esi
6fc4d9a0: mov    eax,esi
6fc4d9a2: jne    0x6fc4d990
6fc4d9a5: ret    0x4
```

Inside `0x6FC4D500` (7-byte prologue `53 56 57 8B 7C 24 10`, `eax = pClient`, stack `pGame`, `bFlushPositions`, `ret 8`):
1. `0x6FC4D539..0x6FC4D559`: if `bFlushPositions != 0 && pClient->dwClientState (+0x04) == 4`:
   - If `[0x6FD31C38] != 0` (`PlayerPos` registry flag), calls `0x6FC4C060(pClient)` -> `0x6FCAA2A0` (`S2C 0x16`).
   - Calls `0x6FC4BE20(esi = pClient)` (`PLAYER_CheckAndSendCharSaveToClient`).
2. `0x6FC4D559..0x6FC4D56C`: if `pGame->bGameType (+0x6A)` is `1` or `2` (non-SP), calls `0x6FC4D140` (`0xB3` char-save chunks).
3. `0x6FC4D580..0x6FC4D643`: pops each `D2ClientPacketBufferStrc` from `pClient + 0x1B8`, sends `dwUsedBytes` bytes via `D2Net.#10002` (`0x6FC2A35E`), resets `dwUsedBytes = 0`, and pushes the chunk onto `pClient + 0x1C0`.

**Multi-Client Lifecycle Invariant (`#2107`)**: Because `0x6FC4D980` invokes `0x6FC4D500` **once per
connected client**, NDJSON frame line closure (`"s2cPost"` + `}\n`) MUST NOT occur inside
`0x6FC4D500`. Instead, `d2host-113c.c` invokes `d2oracle_finish_frame()` once after `p_SendUpdates(1, 0)`
(`D2Game.#10024`) returns for all clients.

---

## 4. `0x6FC4BE20` -> `0x6FCEC030` & `pClient + 0x1B0` Cadence Proof

### 4.1 Where `pClient + 0x1B0` Is Incremented and Reset

Full binary scan of `samples/d2/D2Game.dll` for `[reg + 0x1b0]` reveals **every** access to
`pClient + 0x1B0`:

| VA | Function | Operation |
| --- | --- | --- |
| `0x6FC6B485..0x6FC6B492` | `CLIENTS_UpdatePlayerRoom` (`0x6FC6B400`, called during `GAME_UpdateGameFrame` -> `0x6FC4D9B0` on Frames 2..N) | `*(u32*)(pClient + 0x1B0) += 1` |
| `0x6FC4C079` | `CLIENTS_CollectAndFlushNearbyPlayerPositions` (`0x6FC4C060`) | `if (*(i32*)(pClient + 0x1B0) < 10) return` |
| `0x6FC4BE6F` | `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20`) | `if (pHeadChunk != NULL && *(i32*)(pClient + 0x1B0) >= 10) bForce = 1` |
| `0x6FC4BE7D` | `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20`) | `if (*(i32*)(pClient + 0x1B0) >= 20) bForce = 1` |
| `0x6FC4BEBB` | `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20`) | `if (0x6FCEC030(pPlayer, pPlayer, bForce) != 0) *(u32*)(pClient + 0x1B0) = 0` |

### 4.2 Disassembly Proof — `0x6FC4BE20` & `0x6FCEC030`

```asm
; 0x6FC4BE20 (esi = pClient):
6fc4be27: mov    ebx,DWORD PTR [esi+0x1b8]      ; pHeadChunk (non-NULL iff S2C queued this frame)
6fc4be2e: xor    edi,edi                        ; bForce = 0
...                                             ; resolve pPlayer -> eax
6fc4be6b: test   ebx,ebx
6fc4be6d: je     0x6fc4be7d
6fc4be6f: cmp    DWORD PTR [esi+0x1b0],0xa      ; >= 10 frames with pending S2C?
6fc4be76: jl     0x6fc4be7d
6fc4be78: mov    edi,0x1
6fc4be7d: cmp    DWORD PTR [esi+0x1b0],0x14     ; >= 20 frames idle?
6fc4be84: jl     0x6fc4be8b
6fc4be86: mov    edi,0x1
6fc4beaf: push   edi                            ; bForce
6fc4beb0: mov    ecx,eax                        ; pUnit = pPlayer
6fc4beb2: call   0x6fcec030                     ; PLAYER_SyncClientLifeManaStaminaGoldAndCoords
6fc4beb7: test   eax,eax
6fc4beb9: je     0x6fc4bec5
6fc4bebb: mov    DWORD PTR [esi+0x1b0],0x0      ; reset cadence counter on sync
```

Inside `0x6FCEC030` (called both from `0x6FC4BEB2` post-frame AND from `0x6FC6BEF2` with `bForce=1`
during Step-11 `C2S 0x6B` character load):
1. Gate (`0x6FCEC0AA..0x6FCEC0DC`): if `bForce == 0`, returns `0` unless `abs(prevLife - curLife) * 100 / maxLife >= 10` (and not `(curLife == 0 && prevLife != 0)`).
2. Vitals/position branch (`0x6FCEC172..0x6FCEC27C`), mutually exclusive:
   - `0x6FCEC247 -> 0x6FCAB8C0` (**`S2C 0x18`** `HPMPUpdate`, 15B) if healing-potion (`0x6FCEB840`) or mana-regen (`0x6FCEB720`) percent changed.
   - `0x6FCEC216 -> 0x6FCAB7F0` (**`S2C 0x95`** `HPMPPotUpdate`, 13B) if `curLife` or `curMana` changed.
   - `0x6FCEC1F3 -> 0x6FCAB750` (**`S2C 0x96`** `WalkVerify`, 9B) if `curStamina` changed, or (`pSyncState->dwTickCounter > 3` and `|dx| >= 2 || |dy| >= 2`); otherwise increments `pSyncState->dwTickCounter`.
3. Gold delta (`0x6FCEC27D..0x6FCEC297`): if `curGold != prevGold`, calls `0x6FCABE10` -> **`S2C 0x19`** (2B, `+1..+255` delta) or **`S2C 0x1D`/`0x1E`/`0x1F`** (stat `0x0E`).
4. Exp delta (`0x6FCEC298..0x6FCEC2B2`): if `curExp != prevExp`, calls `0x6FCABDA0` -> **`S2C 0x1A`** (2B), **`S2C 0x1B`** (3B), or **`S2C 0x1C`** (5B).
5. Updates `pSyncState` (`pClient + 0x48C`) and returns `1` (causing `0x6FC4BEBB` to reset `pClient + 0x1B0 = 0`).

### 4.3 Frame-2 Cadence Verification

During Step 11 (`C2S 0x6B`), `0x6FC6BEF2` calls `0x6FCEC030(..., bForce=1)` (priming `pClient + 0x48C`
and emitting the initial `0x95` into Frame 2's `s2cPre`), and `0x6FC4E445` sets `dwClientState = 3`.
During Frame 2 (`GAME_UpdateGameFrame`), `0x6FC4D9B0` takes the `dwClientState == 3` branch
(`0x6FC4DAD7`), calls `0x6FC6B400` (incrementing `pClient + 0x1B0` from `0 -> 1`), and transitions
`dwClientState` `3 -> 4` (`0x6FC4DB16`). When `p_SendUpdates(1, 0)` runs at the end of Frame 2,
`dwClientState == 4`, so `0x6FC4BE20` **does execute on Frame 2** with `pClient + 0x1B0 == 1` and
`bForce = 0`; since `pClient + 0x48C` was just primed in Step 11, `0x6FCEC030` normally returns `0`
and `pClient + 0x1B0` remains `1`.

Empirical real-DLL `oracleMemDump` of `pClient` (`+0x04 dwClientState`, `+0x1B0 dwSyncFrameCount`)
on `play-town-walk` confirms the exact sequence:
- End of Frame 2: `(state=4, +0x1B0=1)`
- End of Frame 3: `(state=4, +0x1B0=2)`
- End of Frame 11: `(state=4, +0x1B0=10)` (idle, `[pClient+0x1B8] == NULL` -> does not fire)
- End of Frame 12: `(state=4, +0x1B0=11)`
- End of Frame 21: `(state=4, +0x1B0=20)` -> `SendUpdates` calls `0x6FC4BE20` with `bForce=1` -> `0x6FCEC030` returns `1` -> resets `pClient+0x1B0 = 0`
- End of Frame 22: `(state=4, +0x1B0=1)`

---

## 5. Queue-0 Receive Path (`D2Game.#10040` `0x6FC4E460` -> `0x6FCEAF30`)

`D2Game.#10040` (`0x6FC4E460`) drains Queue 0 (`D2Net.#10035`, `0x6FBF61B0`) in a loop and invokes
`0x6FCEAF30` (5-byte prologue `83 EC 48 53 55`) for each packet:

```asm
6fc4e466: push   0x200
6fc4e46b: lea    eax,[esp+0x4]
6fc4e46f: push   eax
6fc4e470: call   0x6fc2a370          ; D2Net.#10035 (dequeue Queue 0)
6fc4e475: cmp    eax,0xffffffff
6fc4e478: je     0x6fc4e485
6fc4e47a: lea    ecx,[esp]           ; [0..3]=dwClientId, [4..]=raw C2S bytes
6fc4e47d: push   ecx
6fc4e47e: call   0x6fceaf30          ; Queue-0 dispatcher
6fc4e483: jmp    0x6fc4e466
```

`0x6FCEAF30` switches on `opcode - 0x67` (`0..9`) via jump table `0x6FCEB15C` (`D2Net.dll`
`0x6FBFABD8` wire sizes shown):

| C2S Opcode | D2Net Size | Jump Target | Handler |
| --- | ---: | --- | --- |
| `0x67` | 46 | `0x6FCEAF57` | `0x6FC4C2D0` (`CreateGame`) |
| `0x68` | 37 | `0x6FCEAFC2` | `0x6FC4BB10` (`JoinGame`) |
| `0x69` | 1 | `0x6FCEB08A` | `0x6FC4DC70` (`LeaveGame`) |
| `0x6A` | 1 | `0x6FCEB0AC` | `0x6FC4BA10` |
| `0x6B` | 1 | `0x6FCEB0BA` | `0x6FC4E360` (`EnterGame` -> `0x6FC6BCC0`, `0x6FC4BF90`, `0x6FC6B500`, `dwClientState = 3`) |
| `0x6C` | var | `0x6FCEB0DB` | `0x6FC4AAC0` (`UploadSave`) |
| `0x6D` | **13** | `0x6FCEAFAA` | `0x6FC6A780` (`Ping` -> updates RTT + `pClient+0x3D8`, queues 33B **`S2C 0x8F`** via `0x6FCAA3E0` at `0x6FC6A8D7`) |
| `0x6E` | 1 | `0x6FCEB114` | `0x6FC4D7E0` |
| `0x6F` | 0 | `0x6FCEB151` | no-op |
| `0x70` | 1 | `0x6FCEB131` | sets `pClient+0x504 = 1` |

In local memory loopback mode (`protocol = 1`, used by `d2host-113c.c`), `D2Net.#10024`
(`0x6FBF7650`) calls `Fog.#10175` (`0x6FF5D360`), which synchronously runs `D2Net`'s classifier
(`0x6FBF6300`: `0x67..0x70 -> Queue 0`, `< 0x67 -> Queue 1`) and appends directly to the QServer
queue under its critical section. Thus `d2host-113c.c` injecting `q0 <frame> <hex>` via
`p_NetSend(len, 0, data)` immediately before `p_RecvPackets()` delivers `C2S 0x6D` synchronously on
exact frame `F`.

---

## 6. Dual-Build `d2oracle.c` & `d2host-113c.c` Capture Architecture & Fail-Loud Guarantees

Because real 1.13c `D2Game.dll` leaks x86 stack residue into uninitialized packet padding bytes,
even small stack-frame changes in `d2oracle.dll` can move padding bytes in K1–K6 golden scenarios.
`tools/oracle/hook/build.sh` and `tools/oracle/headless/build.sh` therefore compile **two** cleanly
separated binary pairs from the same C sources:

- **Default build (`d2oracle.dll` + `d2host-113c.exe`, no define)**: every `#ifndef D2ORACLE_S2C_OUT_OF_FRAME`
  branch is preprocessed byte-for-byte identically to the pre-`#2098` hook and host, preserving exact
  byte-for-byte / SHA-256 identity across all K1–K6 golden scenarios (including stack-residue-sensitive
  scenarios) and non-headless `Game.exe` runs (`run-oracle.sh`).
- **Out-of-frame capture build (`d2oracle-oof.dll` + `d2host-113c-oof.exe`, `-DD2ORACLE_S2C_OUT_OF_FRAME`)**:
  selected by `tools/oracle/run-headless-oracle.sh` exclusively when the scenario sets
  `"oracleS2cOutOfFrame": true` (always set by `buildOracleScenarioJson` for play recordings and by
  `tools/oracle/record-k9-out-of-frame-probes.ts`). Emits `"s2cOutOfFrame":true` in the header,
  replaces binary `g_s2c_active` with `g_s2c_phase` (`OFF=0`, `PRE=1`, `IN_FRAME=2`, `POST=3`) and
  three queues (`g_s2c_pre`: 2048 pkts / 128 KiB, `g_s2c_in`: 2048 pkts / 128 KiB, `g_s2c_post`:
  512 pkts / 64 KiB), hooks `0x6FCAA2A0` (`pkt16_wrap`), and exports `d2oracle_finish_frame()`,
  `d2oracle_log_queue0()`, and `d2oracle_s2c_dropped()`.

Fail-loud contracts enforced by `d2host-113c-oof.exe`, `d2oracle-oof.dll`, `run-headless-oracle.sh`,
and `tools/oracle/import-play-recording.ts`:
1. **Binary-pair check (`exit 5`)**: `d2host-113c-oof.exe` refuses any DLL lacking
   `d2oracle_finish_frame`, `d2oracle_log_queue0`, or `d2oracle_s2c_dropped`; `run-headless-oracle.sh`
   also verifies the emitted trace header's `"s2cOutOfFrame":true` matches `oracleS2cOutOfFrame`.
2. **Queue-0 input validation & delivery (`EXIT_Q0_SCENARIO = 15`, `EXIT_Q0_UNDELIVERED = 16`)**:
   both `run-headless-oracle.sh` and `d2host-113c-oof.exe` fail non-zero on unreadable/malformed
   `q0` directives, non-hex/odd/oversize payloads, `> 512` directives, frames outside `2..maxFrames`,
   log overflow, or any directive still uninjected when the loop ends. Every injected Queue-0 packet
   is logged under `"q0":[...]` on that frame's row (`Q0_LOG_CAP = 65536`), and
   `compareOracleWithRecording(..., { expectedQueue0 })` + `strictLockstepViolations()` verify the
   trace's `q0` log matches the scenario exactly.
3. **Queue overflow surfacing (`EXIT_S2C_DROPPED = 17`, `"s2cOverflow":true`)**: any packet dropped by
   `s2c_record` (queue cap or `len > 0x400`) stamps `"s2cOverflow":true` on the affected row,
   increments `g_s2c_dropped` so `d2host-113c-oof.exe` exits `17`, and causes
   `compareOracleWithRecording` to throw loudly.
4. **Fail-closed legacy mode & post-logon Queue-0 tick alignment**: `compareOracleWithRecording`
   throws on traces lacking `"s2cOutOfFrame": true` unless the caller explicitly passes
   `{ legacyInFrameOnlyTrace: true }` (synthetic unit tests only; never passed by tools), and throws
   if `legacyInFrameOnlyTrace: true` is passed on a flagged trace. On the TS side,
   `LocalKernelD2gsAdapter113c` calls `bridge.markClientLogonComplete(clientId)` after the
   `D2gsSession` logon handshake so in-game Queue-0 packets (`C2S 0x6D` Ping) wait for the next
   `stepFrame()` tick, matching `D2Game.#10040` (`s2cPre` of frame `n + 1`).

| Host Step (`d2host-113c-oof.exe`) | `g_s2c_phase` | Buffer & Line-Closure Behavior |
| --- | --- | --- |
| Step 9 (`C2S 0x67` pre-game `p_RecvPackets` + `p_SendUpdates`) | `OFF (0)` | Pre-game `0x01`/`0x00`/`0x02` discarded; Frame 1 untouched. |
| Step 10 (`Frame 1`: `p_UpdateGames(1)` -> `p_SendUpdates(1, 0)` -> `d2oracle_finish_frame()`) | `IN_FRAME (2)` -> `POST (3)` -> `PRE (1)` | `on_frame(1)` leaves line open; `d2oracle_finish_frame()` writes `"s2cPost"` (if non-empty) + `"s2cOverflow"` (if set) + `}\n`, then switches to `PRE (1)`. |
| Step 11 (`C2S 0x6B` EnterGame `p_RecvPackets` + `p_SendUpdates`) | `PRE (1)` | All join packets (`0x59`, `0xAA`, `0x76`, `0x94`, `0x22`, `0x5E`, `0x28`, `0x29`, `0x0B`, `0x5F`, `0x1D..0x1F`, `0x9C`/`0x9D`, `0x23`, `0x95`/`0x1C`/`0x19`, `0x03`, `0x53`, `0x07`×N, `0x15`, `0x7E`) buffer into Frame 2's `"s2cPre"`. |
| Step 12 (`Frames 2..N`: `q0` -> `p_RecvPackets()` -> `p_UpdateGames(1)` -> `p_SendUpdates(1, 0)` -> `d2oracle_finish_frame()`) | `PRE (1)` -> `IN_FRAME (2)` -> `POST (3)` -> `PRE (1)` | `on_pre_frame` switches `PRE -> IN_FRAME` (preserving `s2cPre`); `on_frame(F)` emits `"s2cPre"` (if non-empty), `"s2c"` (unchanged!), and `"q0"` (if non-empty), leaving the line open; `p_SendUpdates(1, 0)` captures into `s2cPost`; `d2oracle_finish_frame()` emits `"s2cPost"` (if non-empty) + `"s2cOverflow"` (if set) + `}\n` and handles deferred `g_max_frames` `fclose`/`out\done` cleanly. |
| Non-headless `Game.exe` (`run-oracle.sh`, default `d2oracle.dll`) | `g_s2c_active` (`0` / `1`) | Exact pre-`#2098` binary; closes `}\n` and writes `out\done` immediately in `on_frame(F)`. |

---

## 7. Empirical Real-DLL Verification Summary

Verified against real 1.13c DLLs via `tools/oracle/run-headless-oracle.sh`:

1. **`play-town-walk` (601 frames)**:
   - `"s2cOutOfFrame": true`; `0` diffs on `"s2c"` and `0` unit-state diffs vs committed trace.
   - Frame 2 `"s2cPre"`: `52` authentic Step-11 join packets (`59 aa 76 94 22 22 5e 28 29 0b 5f 1d.. 9d.. 9c.. 23 23 1d.. 95 03 53 07×10 15 7e`).
   - F3+ `"s2cPost"`: `5` `S2C 0x96` (`WalkVerify`) packets; `599/599` F3+ frames match TS `.d2cap` bit-for-bit across `s2cPre + s2c + s2cPost`.
2. **`bar-combat-1` (1,201 frames)**:
   - `"s2cOutOfFrame": true`; `0` unit-state diffs and `0` semantic `"s2c"` diffs vs committed trace.
   - F3+ `"s2cPost"`: `82` `0x95`, `1` `0x19` (F377 `1901`), and `3` out-of-frame gold `0x1E` (`1e0e7506` on F255, `1e0e5508` on F272, `1e0e1e08` on F406) — matching TS `.d2cap` bit-for-bit once `#2097`'s Frame-2 `EVENT 3` catchup landed.
3. **`a3g3-a3q4-lam-esens-tome` (1,261 frames)**:
   - F3+ `"s2cPost"`: `6` `0x18`, `15` `0x1A`, `1` `0x1B`, `54` `0x95`, `14` `0x96` — all `90` out-of-frame packets match TS `.d2cap` bit-for-bit (`1,259/1,259` frames with zero semantic diffs).
4. **Committed Real-DLL Queue-0 `C2S 0x6D` Ping Probe (`tests/fixtures/oracle/play/probes/q0-ping-town-walk.{d2play.json,dll-trace.ndjson.gz}`)**:
   - Recorded via `tools/oracle/record-k9-out-of-frame-probes.ts` by feeding 3 in-game Queue-0
     `C2S 0x6D` pings at kernel frames `11` (`6d00..00`), `67` (`6d78563412efcdab0000000000`), and
     `139` (`6d00..00`). `buildOracleScenarioJson` routes them to `oracleQueue0` at DLL frames
     `12`, `68`, and `140`; `d2host-113c-oof.exe` + `d2oracle-oof.dll` log them in `"q0"` and
     capture the 33-byte `S2C 0x8F` (`8f` + `32×0x00`) in `"s2cPre"` on exact frames `12`, `68`
     (coexisting with in-frame `0x8A`/`0x67` and post-frame `0x96` in exact wire order!), and `140`,
     achieving 0-divergence lockstep (`599/599` frames, `strictLockstepViolations === []`).
5. **Committed Real-DLL `0x6FCAA2A0` (`S2C 0x16`) Probe (`tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz`)**:
   - Recorded via `tools/oracle/record-k9-out-of-frame-probes.ts --only playerpos` with
     `"oraclePlayerPosRegistry": true` (setting `HKCU\Software\Blizzard Entertainment\Diablo II\PlayerPos = 1`
     in an ephemeral Wine prefix). Captures `36` authentic `S2C 0x16` packets in F3+ `"s2cPost"`
     (first at F11: `16160001000100000087174513000000000000000000`, all `36/36` length `22 = 9*1 + 13`
     with all-zero 9-byte tails from `0x6FCAA44B`), verifying `pkt16_wrap` end-to-end with zero faults.

---

## 8. Full 226-Single-Client-Recording Zero-Drop Cutover & Exposed TS Parity Fixes (`#2098` Phase B + `#2101` K9-CORE + `#2103` K9-DIFF + `#2104` K9-RULES + `#2105` K9-A5NMH + `#2109` K9-LONG + `#2106` K9-UBERS)

Re-recording all **158** `#2098` play traces (`play-town-walk` + 13 manual + 144 bot, including
`#2102`'s 5 quest edge-guard recordings) plus **7** `#2101` `K9-CORE` gameplay/economy bot
recordings plus **4** `#2103` `K9-DIFF` multi-difficulty & `/players 4/8` bot recordings plus **10**
`#2104` `K9-RULES` Nightmare/Hell ruleset parity bot recordings plus **37** `#2105` `K9-A5NMH` Act 5
Nightmare & Hell guest monster sweep bot recordings plus **5** `#2109` `K9-LONG` single-client
long-tail ruleset & secondary-entity bot recordings plus **5** `#2106` `K9-UBERS` Hell Pandemonium
(`L133..L136`, 6 Uber bosses) & Diablo Clone (`333`) bot recordings (**226** single-client total;
see §10 for the **5** multi-client traces: 4 `#2107` `K9-MP` + 1 `#2109`
`k9-long-hardcore-party-loot` -> **231 / 231** corpus total) with `"s2cOutOfFrame": true`
and removing the F3+ invisible-opcode / out-of-frame gold drop filters in
`tools/oracle/import-play-recording.ts` (deleting the dead `ORACLE_INVISIBLE_S2C_OPCODES` export and
gating legacy mode behind explicit `{ legacyInFrameOnlyTrace: true }`) validates **`31,558`**
real-DLL F3+ `s2cPost` packets (plus `1` Frame-2 `s2cPost` `0x95` on `bar-combat-2` and `514`
Frame-2 `s2cPre` `0x6FCEC030` join sync packets — covering all 10 stock `0x6FCEC030` opcodes
including `0x1F` gold dword) with **0 dropped packets**:

| Opcode | Name | Committed F3+ `s2cPost` Count (226 SP traces) |
| --- | --- | ---: |
| `0x95` | `HPMPPotUpdate` | `22,539` (+ `1` on `bar-combat-2` F2 `s2cPost`) |
| `0x96` | `WalkVerify` | `4,667` |
| `0x1A` | `AddExpByte` | `2,439` |
| `0x1B` | `AddExpWord` | `1,065` |
| `0x18` | `HPMPUpdate` | `814` |
| `0x1C` | `AddExpDword` | `14` |
| `0x1E` | Out-of-frame gold `BaseAttributeWord` (`stat 0x0E`) | `9` |
| `0x19` | `GoldToInvByte` | `5` |
| `0x1F` | Out-of-frame gold `BaseAttributeDword` (`stat 0x0E`) | `4` |
| `0x1D` | Out-of-frame gold `BaseAttributeByte` (`stat 0x0E`) | `2` |
| **Total** | | **`31,558`** |

Zero-drop F3+ lockstep immediately exposed and resolved three real TS parity bugs:
1. **`0x6FC6BEF2` join `0x6FCEC030(bForce=1)` emission, pre-placement path state & end-of-F2 `0x6FC4BE20` (`ama-jav` F67, `pal-deffensive` F21, `bar-combat-2` F2, plus all 226 Frame-2 join sync groups)**:
   - Real `D2Game:0x6FC6BEF2` calls `0x6FCEC030(pPlayer, pPlayer, bForce=1)` during Step-11 `C2S 0x6B` **after** `0x6FD0CC90` restores raw `.d2s` HP/Mana/Stam and **before** `0x6FC6B5E4` places the player on the map (`D2Common.#11003 PATH_AllocDynamicPath` is called only during placement at `0x6FD00FAA`, so `pUnit + 0x2C == NULL` at `0x6FC6BEF2`, `0x6FC21100`/`0x6FC21130` return `(0, 0)`, and `0x6FCEC030` skips `bDx/bDy` at `0x6FCEC0F3..0x6FCEC106`) and **before** Frame-2 `EVENT 3` regen.
   - `d2gs-kernel-bridge-113c.ts` calls the ported `PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, pPlayer, pPlayer, 1)` at `0x6FC6BEF2` (`runJoinClientSyncAt6FC6BEF2`; `#2111` deferred player placement to `0x6FC6B5E4` so `pUnit + 0x2C == 0` naturally and removed the `#2098` detach shim), emitting the exact join `0x95` + `0x1B`/`0x1C` / `0x19` / gold `0x1E`/`0x1F` sync group and priming `pClient + 0x48C` from real unit state, and runs `PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c` at the end of Frame 2.
2. **Post-frame `0x6FC4D53F` `dwClientState == 4` check on act transitions (`a3g4-a3q6-mephisto-and-act4` F3764)**:
   - Real `D2Game:0x6FC4D53F` checks `pClient->dwClientState == 4` **after** `GAME_UpdateGameFrame` (`0x6FC4D9B0` transitions act-loading clients `5 -> 4`). `d2gs-kernel-bridge-113c.ts:stepFrame()` previously gated `PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c` on `preStateByClient` (`dwClientState == 4` *before* `GAME_UpdateGameFrame113c`), skipping `0x6FC4BE20` on every act-change frame.
3. **`S2C 0x58` (`OpenUiBox`) uninitialized stack byte `+6` (`a2g5-a2q2-a2q6-true-tomb-duriel-act3` F2310)**:
   - Verified across all 11 callers of `D2Game:0x6FCAAB20` and `D2Client:0x6FB50250` (`0x6FB50300` jump table) and documented in `kb/network/d2game-s2c-58-open-ui-padding-6fcaab20-113c.md`; normalized symmetrically for `uiType ∈ {0x00, 0x01, 0x04, 0x06, 0x07}` while keeping semantic `uiType == 0x05` strictly unmasked.

---

## 9. Frame-2 `s2cPre` Join Sync Parity & Closure of All 7 Step-11 Classes (`#2111`)

Capturing Step-11 `C2S 0x6B` (`0x6FC4E360 -> 0x6FC6BCC0`, `0x6FC4BF90`, `0x6FC6B500`) in Frame-2
`"s2cPre"` (and mid-game `"s2cPreByClient"` for `cid >= 2`) initially surfaced **7** pre-Frame-2
divergence classes (Items **B–H**, left explicitly OPEN under K9 Option B while `#2098` closed
Item **A**). Issue **`#2111`** aligned the unified full-DRLG Step-11 join burst in
`src/server-host/d2gs-kernel-bridge-113c.ts` (SP, Open MP, and closed-realm) and enforced strict
packet-by-packet sequence equality across all **259** committed OOF pairs (`239` SP + `19` MP +
`probes/q0-ping-town-walk`) with **0** `s2cPre` / `s2cPreByClient` divergences.

### 9.1 Closed in `#2098` (Item A — `0x6FC6BEF2 -> 0x6FCEC030` Join Sync Group)

`compareOracleWithRecording` and `compareMultiClientOracleWithRecording` extract the `0x6FCEC030`
group (from the single vitals packet `0x95`/`0x18`/`0x96` up to, not including, `0x03 LoadAct`,
excluding any optional trailing 4-packet Anya Scroll of Resistance tail `1d27/1d29/1d2b/1d2d` from
`0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000`) and enforce packet-for-packet equality in
`strictLockstepViolations()`.

### 9.2 CLOSED in `#2111`: All 7 Step-11 `s2cPre` Join-Burst Classes (Items B–H)

Disassembly proofs from `samples/d2/D2Game.dll` (`0x6FC6BCC0..0x6FC6BF19`, `0x6FD0DB50..0x6FD0DCA6`,
`0x6FCAD7F0..0x6FCAD851`, `0x6FD0D9F0..0x6FD0DA38`, `0x6FCE14F1 -> 0x6FC68FC0 -> 0x6FCB7E20 -> 0x6FCFFC10`,
`0x6FCC19FC..0x6FCC1A7E`, `0x6FC7B0B0..0x6FC7B114`, `0x6FC7A000..0x6FC7A09B`, `0x6FC6B560..0x6FC6B62D`):

- **Deferred Player Placement (`0x6FC6B5E4 -> 0x6FD00F40`) & Pre-Placement Flag (`pClient + 0x3D4 & 1`)**:
  - `0x6FC6BD0A` sets `pClient->dwClientFlags (+0x3D4) |= 0x01` at entry to `CLIENTS_JoinPlayerToGame`
    so inline `resolveClientPlayerUnit` checks (`0x6FCAD7D4`, `0x6FCED109`, `0x6FCED1C1`) trust
    `pClient + 0x174` directly while `pPlayer` has `pUnit+0x2C == 0` and is NOT yet inserted into
    `pGame + 0x1120`.
  - **`0x75` suppression proof (`0x6FCAD819..0x6FCAD847`)**: `0x6FCAD710` (`0x59 AssignPlayer`) looks
    up `dwUnitId` in `pGame + 0x1120 + (dwUnitId & 0x7F) * 4` and ONLY calls `0x6FCAD120` (`0x75`)
    if found; because `pPlayer` is not hashed until `0x6FC6B5E4`, `0x6FC9B0A0` naturally emits
    `0x59(0,0)` with NO `0x75`, NO `0x20` (`0x6FCED0E0` sees `pClientPlayer == pPlayer`), and NO
    `0x0D` (`0x6FCED190` sees `pClientPlayer == pPlayer`).
  - **Pre-`'if'` `0xAA` timing proof (`0x6FD0DB81 -> 0x6FD0D250 -> 0x6FD0D654` vs `0x6FD0DC60 -> 0x6FD0CA60`)**:
    `0x6FC9B0A0` runs inside `0x6FD0D250` **before** `'if'` skill deserialization (`0x6FD0CA60`), so
    initial player `0xAA` carries only `STATE_ALIGNMENT (0x69)` (`aa00..0c6959f9ff1f`), with no
    learned passive-skill states yet.
  - **Merc `0x81` suppression proof (`0x6FD0DA00 -> 0x6FCE1250 -> 0x6FC68FC0 -> 0x6FCB7E20 -> 0x6FCFFC10`)**:
    `0x6FD0DA00` spawns the saved mercenary via `0x6FCE1250`, which registers the pet record and
    broadcasts `S2C 0x81` via `0x6FCE14F1 -> 0x6FC68FC0 -> 0x6FC69125 -> 0x6FCB7E20 -> 0x6FCB7F34 -> 0x6FCFFC10`
    (`SUNIT_IterateAllLivingPlayers` over `pGame + 0x1120`, callback `0x6FCB66E0 -> 0x6FCAB220`),
    while `0x6FD0DA33 -> 0x6FCB6680` only writes merc pet-node metadata `+0x08..+0x10`. Because
    the joining player is not yet hashed in `pGame + 0x1120`, self receives 0 premature `0x81` in
    `s2cPre` (while already-joined MP peers in `pGame + 0x1120` DO receive `0x81`), and self
    receives `0x81` on Frame 2 via `0x6FC4D9B0 -> 0x6FC4C120 -> 0x6FCAE170 -> 0x6FCB6920`.
  - **Deferred-placement aura activation proof (`D2Game:0x6FCC19FC..0x6FCC1A7E`, `SKILLS_ExecuteSkillDoFunc`)**:
    During Step-11 save load (`0x6FC74810 -> 0x6FCF9470 -> 0x6FCCDB30` for equipped `stat 151 item_aura`,
    and `0x6FD0CC90 -> 0x6FCC2100 -> 0x6FCC1D10` for saved right-hand immediate Paladin auras),
    `pPlayer` has `pPath === 0` (`UNITS_GetRoom(pPlayer) === 0`). Real `D2Game:0x6FCC19A0` does
    **NOT** check `UNITS_GetRoom` at function entry: it calls `UNITS_GetRoom` (`0x6FC2A478`)
    **strictly inside** the `pUsedSkill != 0 && (dwFlags & 1) == 0 && (Skills.txt+0x05 & 0x01) == 0`
    (non-`InTown`) branch (`0x6FCC1A3D..0x6FCC1A4E`). Consequently, all 10 immediate Paladin auras
    (`InTown = 1`) and equipped `item_aura` (`pUsedSkill == 0`) execute `SrvDoFunc_065`
    (`0x6FCBA8D0`) during Step 11, applying `selfAuraState` to `pPlayer` before
    `AURA_ForEachUnitInRadius` (`0x6FCC0C70`, which returns early on `pCenterRoom === 0` for other units).
  - **Placement & flag clear (`0x6FC6B5E4..0x6FC6B61F`)**: `0x6FC6B5E4` runs `0x6FD00F40` (allocating
    `D2DynamicPath` via `#11003`, stamping collision, inserting `pPlayer` into `pGame + 0x1120`,
    setting `dwFlags |= 0x01` + `UNITROOM_RefreshUnit`), `0x6FC6B5FA` clears `pClient+0x3D4 &= ~0x01`,
    `0x6FC6B60C` emits `0x15 ReassignPlayer (bFlash=1)`, and `0x6FC6B611..0x6FC6B61F` queues 5-byte
    `0x7E` (`7e 00 00 00 00`). Both the temporary `preQuestJoinRoom` shim and the `#2098`
    `runJoinClientSyncAt6FC6BEF2` `pUnit+0x2C` detach shim are deleted.
  - **Act 5 Q3 Anya Scroll of Resistance (`0x6FC6BF03..0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000`)**:
    when `pGame->bExpansion (+0x70) != 0`, sums `+10` per difficulty with quest `0x25` bit `7` set
    and, if `> 0`, creates the resist statlist (`0x27/0x29/0x2B/0x2D`) and emits 4× `0x1D` between
    `0x6FCEC030` and `0x03 LoadAct`.

| Item | Status | Real-DLL Site (`D2Game.dll`) | `#2111` Resolution & Strict Lockstep Parity (`259 / 259` OOF Pairs) |
| --- | --- | --- | --- |
| **B** | **CLOSED** | `0x6FC6BE15..1C` & `0x6FC6BEE0..E7`: two `D2Common.#10984` (`0x6FCEC2F0`) copy-list stat syncs | Both passes enabled on all full-DRLG joins (`0` missing `0x1D`/`0x1E`/`0x1F` across all `259` pairs) |
| **C** | **CLOSED** | `0x6FD0DC60 -> 0x6FD0CA60` (`0x94` before items); `0x6FC6BE00 -> 0x6FC6AB70` (`0x0B` after `0x29`) | Exact order unified on all full-DRLG joins (`0x94` immediately after `0x6FC9B0A0`, `0x0B` immediately after `0x29`) |
| **D** | **CLOSED** | `0x6FD0D654 -> 0x6FC9B0A0` (`0x59(0,0)` / `0xAA` / `0x76`; `0x6FCAD819..47` suppresses `0x75`; `0x6FD0DA00 -> 0x6FCE1250 -> 0x6FC68FC0 -> 0x6FCB7E20 -> 0x6FCFFC10` skips unhashed self for `0x81`; `0x6FCC19FC..7E` defers room check to non-`InTown` branch) | Canonical `UNIT_SendFullUnitSyncToClient113c` (`0x6FC9B0A0`) called before `'if'` skill load & before deferred `0x6FC6B5E4` placement (`0x59(0,0)`, alignment-only `0xAA`, `0x76`, `0` spurious `0x75`, `0` premature merc `0x81`, immediate right-hand & `stat 151` auras preserved) |
| **E** | **CLOSED** | `0x6FC6BE05..10 -> 0x6FCAC380` (`0x5F` from `D2Common.#10187`) | Emitted immediately after `0x0B` on all full-DRLG joins |
| **F** | **CLOSED** | `0x6FD0CE61..7C` & `0x6FD0CE96 -> 0x6FCC2100` inside `0x6FD0CC90` (early saved hand-skill `0x23`) | Enabled unconditionally on all full-DRLG joins |
| **G** | **CLOSED** | `0x6FC6B59B..B6 -> 0x6FCABF50` (leading spawn-room `0x07` before `0x6FC6B5CF`) | Emitted strictly before `CLIENTS_SetPlayerCurrentRoom113c` on all full-DRLG joins |
| **H** | **CLOSED** | `0x6FC6B611..1F` (5-byte `0x7E 00 00 00 00` immediately after `0x15`) | Emitted immediately after `0x15` on all full-DRLG joins |

Strict comparator contract (`tools/oracle/import-play-recording.ts` & `tools/oracle/multi-client-replay.ts`):
- **`cid === 1`**: strips ONLY a matched 4-packet leading Step-9 logon prefix `[0xAF, 0x01, 0x00, 0x02]`
  (`stripMatchedStep9LogonPrefix113c`; `d2host-113c-oof.exe` executes Client 1 Step 9 in `S2C_PHASE_OFF`),
  then enforces exact packet-by-packet sequence equality (`joinPreMatches === true`, normalized only
  via `normalizeS2cPacket113c`, i.e., `0x22` stack padding byte `+0xA`).
- **`cid >= 2`**: enforces **0-strip** exact sequence equality against `s2cPreByClient[cid]` on
  `joinFrame` (including `[0x01, 0x00, 0x02]`), wired directly into `firstDivergence`, `joinOk`, and
  `strictLockstepViolations()`.

---

## 10. Multi-Client (`2+` Players) Out-of-Frame S2C Capture (`#2107` `K9-MP` + `#2109` `k9-long-hardcore-party-loot`)

When `d2oracle.dll` runs with `--clients N` (`N >= 2`, `gameType = 2`), single-client mode (`g_nclients <= 1`) remains **100% byte-identical** (`s2cPre` / `s2c` / `s2cPost`), while multi-client traces emit per-client phase buckets (`s2cPreByClient`, `s2cByClient`, `s2cPostByClient`, keyed by `dwClientId` `"1".."N"`, plus `"clients": N` and `"s2cOutOfFrame": true` in the header) alongside a Client-1 mirror in `s2cPre` / `s2c` / `s2cPost` (matching `PlayRecordingBundle113c`'s `d2cap` + `d2capByClient` convention so single-client F3+ zero-drop auditors verify Client 1 seamlessly). Each joining peer client `k >= 2` executes `C2S 0x68 -> 0x6C -> 0x6B` at configurable `joinFrame >= 3` (all 5 committed multi-client traces use `joinFrame = 4`), so its pre-frame `0x6B` join sync lands cleanly in `s2cPreByClient[k]` on `joinFrame`, while its own post-join `SendUpdates` (`0x6FCEC030`) traffic is strictly compared with zero drops across `frame >= joinFrame + 1` (and Client 1 across `frame >= 3`).

Across all **5** committed 2-client traces (4 `#2107` `K9-MP`: `k9-mp-party-xp-loot-tp`, `k9-mp-trade-window`, `k9-mp-hostile-pvp-ear`, `k9-mp-chat-whisper-quest-share` + 1 `#2109` `K9-LONG`: `k9-long-hardcore-party-loot`), **8,687** F3+ frames (`6,869 + 1,818`) and **592** (`503 + 89`) real-DLL post-join `s2cPostByClient` packets match byte-for-byte on both clients with **0 dropped packets**, **0 strict lockstep violations**, and **0 unit-state divergences**:

| Opcode | Name | Committed Post-Join `s2cPostByClient` Count (5 multi-client traces) |
| --- | --- | ---: |
| `0x95` | `HPMPPotUpdate` | `283` |
| `0x96` | `WalkVerify` | `234` |
| `0x1A` | `AddExpByte` | `56` |
| `0x18` | `HPMPUpdate` | `15` |
| `0x19` | `GoldToInvByte` | `2` |
| `0x1D` | Out-of-frame gold `BaseAttributeByte` (`stat 0x0E`) | `1` |
| `0x1E` | Out-of-frame gold `BaseAttributeWord` (`stat 0x0E`) | `1` |
| **Total** | | **`592`** |

Together with the **226** single-client OOF & Frame-2 census pins in §8–§9 (169 through `#2103` + 10 `#2104` `K9-RULES` + 37 `#2105` `K9-A5NMH` + 5 `#2109` `K9-LONG` SP + 5 `#2106` `K9-UBERS`), the full committed OOF corpus totals **231 / 231** pairs (`tests/oracle/k9/out-of-frame-s2c-parity-113c.test.ts` audits the 226 single-client and 5 multi-client fixtures in disjoint pinned blocks). See `kb/network/d2game-d2net-multiclient-iat-113c.md`, `kb/network/d2game-multiclient-parity-fixes-113c.md`, and `kb/network/d2game-c2s-5d-hardcore-loot-113c.md` for full binary proofs.
