# D2Game.dll `0x6FC9ACB0` (`SUNIT_SendHoverMsgOrClearPacketToClient`) `S2C 0x26` Type `0x05` Uninitialized Bytes `+8..+9` & 12-Byte Minimum Proof (v1.13c)

## Summary

`D2Game.dll` `0x6FC9ACB0` is the sole builder of `S2C 0x26` with chat type `nChatType = 0x05`
(overhead / hover unit text) in v1.13c. It allocates an uninitialized `0x12C`-byte stack frame
containing a `D2GSPacketSrv26` struct, populates bytes `+0..+7`, `+0xA = 0x00` (empty `szNick`),
and `+0x1A..+0x119` (`szMessage`), and never writes struct bytes `+8..+9` (`bChatColor` /
`bPad9`). It then passes that struct to `0x6FCAB470` (`NET_SendPacket26_Chat`), which copies
`struct[+0..+9]` verbatim into the wire header, writes `szNick` (`0x00` at wire `+10`), writes the
NUL-terminated `szMessage` starting at wire `+11`, and queues `12 + strlen(szMessage)` bytes
(proving a minimum valid wire length of **12 bytes = `24` hex characters**, never `22`). On the
client side, `D2Client.dll` `0x6FB5F9F0 -> 0x6FB2F780` ignores bytes `+8..+9` on the
`nChatType == 0x05` branch (`0x6FB2FB3A..0x6FB2FB5E`).

## Disassembly Proof — Builder (`samples/d2/D2Game.dll`)

Arguments to `0x6FC9ACB0`: `eax = pUnit`, `[ebp+0x8] = pClient`. When `pUnit->pHoverText`
(`[ebx+0xA4]`) is non-null, `0x6FC9ACB0` builds the `D2GSPacketSrv26` struct at `[esp+0x18]`
(after `sub esp, 0x12c` + `push ebx; push esi; push edi`, shifting to `[esp+0x1c]` whenever 1
dword is pushed for a call):

```asm
; D2Game.dll:0x6FC9ACB0 (SUNIT_SendHoverMsgOrClearPacketToClient)
6fc9acb0: push   ebp
6fc9acb1: mov    ebp, esp
6fc9acb3: and    esp, 0xfffffff8
6fc9acb6: sub    esp, 0x12c               ; uninitialized stack frame (struct base = [esp+0x18] after 3 pushes)
6fc9acbc: push   ebx
6fc9acbd: mov    ebx, eax                 ; pUnit
...
6fc9acc9: mov    eax, DWORD PTR [ebx+0xa4] ; pHoverText
6fc9acd1: mov    DWORD PTR [esp+0x10], eax
...
6fc9ad37: mov    eax, DWORD PTR [ebx+0xc]  ; dwUnitId
6fc9ad3a: mov    ecx, DWORD PTR [esp+0x10] ; pHoverText
6fc9ad3e: mov    ebx, DWORD PTR [ebx]      ; dwUnitType
6fc9ad40: push   ecx                       ; (struct base now [esp+0x1c])
6fc9ad41: mov    BYTE PTR [esp+0x1c], 0x26 ; struct[+0x00] = 0x26 (opcode)
6fc9ad46: mov    DWORD PTR [esp+0x20], eax ; struct[+0x04..+0x07] = dwUnitId
6fc9ad4a: mov    BYTE PTR [esp+0x1f], bl   ; struct[+0x03] = bUnitType
6fc9ad4e: mov    BYTE PTR [esp+0x26], 0x0  ; struct[+0x0A] = 0x00 (empty szNick[0])
6fc9ad53: mov    BYTE PTR [esp+0x1d], 0x5  ; struct[+0x01] = 0x05 (nChatType = overhead)
6fc9ad58: call   0x6fc2b006                ; jmp [0x6fd18a98] -> D2Common.#10271 (pops 4; struct base [esp+0x18])
6fc9ad5d: mov    BYTE PTR [esp+0x1a], al   ; struct[+0x02] = bLang (0x1A - 0x18 = +2)
6fc9ad61: xor    eax, eax
6fc9ad63: mov    ecx, 0x40
6fc9ad68: lea    edi, [esp+0x32]           ; &struct[+0x1A] (0x32 - 0x18 = +0x1A)
6fc9ad6c: lea    edx, [esp+0x32]
6fc9ad70: rep stos DWORD PTR es:[edi], eax ; zero-fill szMessage[256]
6fc9ad72: mov    eax, DWORD PTR [esp+0x10] ; pHoverText
6fc9ad76: push   edx                       ; &szMessage[0]
6fc9ad77: push   eax                       ; pHoverText
6fc9ad78: call   0x6fc2affa                ; jmp [0x6fd18a90] -> D2Common.#10834 (copy hover text)
6fc9ad7d: mov    ecx, DWORD PTR [ebp+0x8]  ; pClient
6fc9ad80: push   ecx                       ; (struct base now [esp+0x1c])
6fc9ad81: lea    eax, [esp+0x1c]           ; &struct[0]
6fc9ad85: call   0x6fcab470                ; NET_SendPacket26_Chat(struct, pClient)
```

No instruction in `0x6FC9ACB0` writes `struct[+0x08]` (`[esp+0x20]` / `[esp+0x24]` pushed) or
`struct[+0x09]` (`[esp+0x21]` / `[esp+0x25]` pushed).

### Wire Packing & 12-Byte Minimum Proof (`0x6FCAB470`)

`0x6FCAB470` (`NET_SendPacket26_Chat`, `eax = &struct[0]`, `[esp+0x128] = pClient`) packs the
variable-length wire packet into `[esp+0x8..]` (after `sub esp, 0x11c; push esi; push edi`):

```asm
6fcab4c1: mov    cl, BYTE PTR [eax]        ; wire[+0]      = struct[+0] (0x26)
6fcab4c3: mov    dl, BYTE PTR [eax+0x1]    ; wire[+1]      = struct[+1] (0x05)
6fcab4c6: mov    BYTE PTR [esp+0x8], cl
6fcab4ca: mov    cl, BYTE PTR [eax+0x2]    ; wire[+2]      = struct[+2] (bLang)
6fcab4cd: mov    BYTE PTR [esp+0x9], dl
6fcab4d1: mov    dl, BYTE PTR [eax+0x3]    ; wire[+3]      = struct[+3] (bUnitType)
6fcab4d4: mov    BYTE PTR [esp+0xa], cl
6fcab4d8: mov    ecx, DWORD PTR [eax+0x4]  ; wire[+4..+7]  = struct[+4..+7] (dwUnitId)
6fcab4db: mov    BYTE PTR [esp+0xb], dl
6fcab4df: mov    dl, BYTE PTR [eax+0x8]    ; wire[+8]      = struct[+8] (UNINIT for 0x05!)
6fcab4e2: mov    DWORD PTR [esp+0xc], ecx
6fcab4e6: mov    cl, BYTE PTR [eax+0x9]    ; wire[+9]      = struct[+9] (UNINIT for 0x05!)
6fcab4e9: push   0x10                      ; max = 16      (wire base now [esp+0xC])
6fcab4eb: add    eax, 0xa                  ; &struct[+0xA] (szNick)
6fcab4ee: mov    BYTE PTR [esp+0x14], dl   ; wire[+8]      (0x14 - 0xC = +8)
6fcab4f2: push   eax
6fcab4f3: lea    edx, [esp+0x1a]           ; &wire[+10]    (0x1A - 0x10 = +10)
6fcab4f7: push   edx                       ; (wire base now [esp+0x14])
6fcab4f8: mov    BYTE PTR [esp+0x1d], cl   ; wire[+9]      (0x1D - 0x14 = +9)
6fcab4fc: call   0x6fc2a280                ; Storm.#501 SStrCopy -> writes NUL at wire[+10], returns eax = strlen(szNick) = 0
6fcab501: push   0x100                     ; max = 256     (wire base now [esp+0xC])
6fcab506: lea    esi, [esp+eax*1+0x17]     ; &wire[+10 + strlen(szNick) + 1] = &wire[+11] (0x17 - 0xC = +11)
6fcab50a: push   edi                       ; &struct[+0x1A] (szMessage)
6fcab50b: push   esi
6fcab50c: call   0x6fc2a280                ; Storm.#501 SStrCopy -> writes szMessage + NUL, returns eax = strlen(szMessage)
6fcab511: lea    ecx, [esp+0x8]            ; &wire[0]
6fcab515: sub    esi, ecx                  ; esi = 11 + strlen(szNick) (= 11 for empty szNick)
6fcab517: lea    eax, [eax+esi*1+0x1]      ; wireLen = strlen(szMessage) + 11 + 1 = 12 + strlen(szMessage) >= 12
6fcab51b: push   eax                       ; len >= 12 (24 hex chars)
6fcab51c: mov    eax, DWORD PTR [esp+0x12c]; pClient
6fcab523: mov    edx, ecx
6fcab525: push   edx
6fcab526: call   0x6fcaa3e0                ; D2GAME_NET_SendPacket(pClient, wire, wireLen)
```

Even for an empty `szMessage` (`strlen == 0`), `wireLen = 10 (header) + 1 (szNick NUL) + 1 (szMessage NUL) = 12`
bytes (`24` hex characters). No valid `S2C 0x26` packet can ever be 11 bytes (`22` hex characters).

## Exhaustive Caller Sweep (`samples/d2/D2Game.dll`)

- **4 callers of `0x6FC9ACB0`** (all overhead-text / hover-sync sites checking `pUnit->dwFlags & 0x100`):
  `0x6FC8B253`, `0x6FC989F7`, `0x6FC9B44D`, `0x6FD13B58`.
- **All 7 callers of `0x6FCAB470`** (every `S2C 0x26` sender in `D2Game.dll`):
  - `0x6FC9AD85` (inside `0x6FC9ACB0`): `nChatType = 0x05` (overhead text — the ONLY `0x05` builder).
  - `0x6FC834FE` & broadcast callback `0x6FCEB583` (`0x6FC834D6`, `0x6FCEBE52`, `0x6FCEBEB7`): `nChatType = 0x01` or `0x04`.
  - `0x6FC2BBE3` (`0x6FC2BC2D`): `nChatType = 0x01`.
  - `0x6FCECAFA`, `0x6FCED61B` (from `0x6FCEDD2F`): `nChatType = 0x01` or `0x02`.
  - `0x6FCEDF11`: `nChatType = 0x06` (whisper echo).

Because non-`0x05` chat types (`0x01`, `0x02`, `0x04`, `0x06`, `0x07`) carry semantic color/flag data
in byte `+8`, masking `+8..+9` is strictly scoped to `2605` (`nChatType == 0x05`) only.

## Disassembly Proof — Reader (`samples/d2/D2Client.dll`)

`D2Client.dll` `0x6FB5F9F0` unpacks wire bytes `+0..+9`, copies NUL-terminated `szNick` via
`Storm.#501` (`0x6FABBE96`) + `Storm.#506` (`0x6FABBE90`) and `szMessage` into a stack
`D2GSPacketSrv26` struct, and calls `0x6FB2F780(pStruct)`:

```asm
; D2Client.dll:0x6FB2F780 (ebp = pStruct)
6fb2f78e: mov    al, BYTE PTR [ebp+0x3]    ; bUnitType
6fb2f795: mov    edx, DWORD PTR [ebp+0x4]  ; dwUnitId (player mute check when bUnitType == 0)
...
6fb2f7ce: movzx  edi, BYTE PTR [ebp+0x2]   ; bLang
6fb2f7d2: lea    edx, [ebp+0x1a]           ; szMessage
6fb2f7dd: call   0x6fb2b4f0                ; decode message string (reads bLang + szMessage only)
6fb2f7ea: cmp    BYTE PTR [ebp+0x1], 0x4   ; nChatType != 4
...
6fb2f816: movzx  edx, BYTE PTR [ebp+0x3]   ; bUnitType
6fb2f81a: mov    ecx, DWORD PTR [ebp+0x4]  ; dwUnitId
6fb2f82d: call   0x6fb54e20                ; edi = find client unit
...
6fb2fb3a: cmp    al, 0x5                   ; case nChatType == 0x05 (overhead text)
6fb2fb3c: jne    0x6fb2fb61
6fb2fb3e: test   edi, edi
6fb2fb40: je     0x6fb2fbda
6fb2fb46: movzx  eax, BYTE PTR [ebp+0x2]   ; bLang
6fb2fb4a: mov    edx, DWORD PTR [esp+0x10] ; &szMessage
6fb2fb4e: push   eax
6fb2fb4f: call   0x6fb2b470                ; attach overhead message to client unit edi
6fb2fb5e: ret    0x4
```

On the `nChatType == 0x05` path, `0x6FB2F780` never reads `[ebp+0x8]` or `[ebp+0x9]`.

## Wire Layout (`>= 12` bytes)

| Offset | Size | Field | Written by `0x6FC9ACB0 -> 0x6FCAB470`? | Read by `0x6FB5F9F0 -> 0x6FB2F780` (`nType=5`)? |
| --- | ---: | --- | --- | --- |
| `+0` | 1 | `0x26` opcode | yes (`0x6FC9AD41`) | dispatch |
| `+1` | 1 | `nChatType` (`0x05`) | yes (`0x6FC9AD53`) | yes (`0x6FB2FB3A`) |
| `+2` | 1 | `bLang` | yes (`0x6FC9AD5D`) | yes (`0x6FB2F7CE`, `0x6FB2FB46`) |
| `+3` | 1 | `bUnitType` | yes (`0x6FC9AD4A`) | yes (`0x6FB2F78E`, `0x6FB2F816`) |
| `+4..+7` | 4 | `dwUnitId` | yes (`0x6FC9AD46`) | yes (`0x6FB2F795`, `0x6FB2F81A`) |
| `+8..+9` | 2 | `bChatColor`/`bPad9` | **never written** (stack residue) | **never read** on `nType=5` |
| `+10` | 1 | `szNick` (`0x00`) | yes (`0x6FC9AD4E` -> `0x6FCAB4FC`) | skipped (`strlen == 0`) |
| `+11..` | `>= 1` | `szMessage` + NUL | yes (`0x6FC9AD78` -> `0x6FCAB50C`) | yes (`0x6FB2F7DD`, `0x6FB2FB4F`) |

## Observed Residue In Real-DLL Traces

Across all committed real-DLL play traces in `tests/fixtures/oracle/play/`, both `2/2` `S2C 0x2605`
packets (shrine overhead text) carry non-zero stack residue in `+8..+9`:

- `ama-bow` F628: `260500021b000000[308a]003336393800` (`16` bytes = `32` hex chars, `+8..+9 = 0x308A`, message `"3698"`)
- `sor-ice` F1574: `2605000220000000[30e3]003336393600` (`16` bytes = `32` hex chars, `+8..+9 = 0x30E3`, message `"3696"`)

## Oracle Lockstep Comparison Consequence

In `tools/oracle/lib/s2c-normalizer.ts` (`normalizeS2cPacket113c`, shared by
`tools/oracle/import-play-recording.ts`, `tools/oracle/lib/trace-diff.ts`, and
`tools/oracle/kern-replay/replay-113c.ts`), for `S2C 0x2605` packets with even hex length `>= 24`
(minimum `12` bytes), only bytes `+8..+9` (hex chars `16..19`) are zeroed symmetrically on both
sides before strict comparison. Malformed/truncated `< 24`-char or odd-length payloads, non-`0x05`
`0x26` packets, and all written bytes (`+0..+7`, `+10..`) remain compared byte-for-byte. Regression
tests: `tests/oracle/k9/s2c-normalizer-and-lockstep-113c.test.ts`.
