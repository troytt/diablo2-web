# S2C `0x58` (`OpenUiBox`) Byte `+6` Uninitialized Stack Padding (`D2Game:0x6FCAAB20`, v1.13c)

## Summary

`D2Game.dll:0x6FCAAB20` (`NET_SendPacketBuffer7B_6FCAAB20`) is the sole `S2C 0x58` (7-byte) packet
builder in v1.13c `D2Game.dll`. Across all 11 call sites in 4 caller functions (`0x6FC8A7A0`,
`0x6FCE6240`, `0x6FC8E680`, `0x6FCE00C0`):

- **`uiType` (`pkt[5]`) ∈ `{0x00, 0x01, 0x04, 0x06, 0x07}`** (10 of 11 call sites): the caller
  writes only `pkt[0] = 0x58`, `pkt[1..4] = dwUnitId`, and `pkt[5] = uiType`, leaving **`pkt[6]`
  uninitialized** on the MSVC stack. On the client side (`D2Client.dll:0x6FB5F980 -> 0x6FB50250`),
  none of those jump-table handlers ever read `pkt[6]`.
- **`uiType == 0x05`** (1 of 11 call sites, `0x6FC8E820`): `D2Game.dll` explicitly writes
  `pkt[6] = bl` at `0x6FC8E81C` and `D2Client.dll:0x6FB5029E` explicitly reads `[esi+0x6]` at
  `0x6FB502B0`. **`uiType == 0x05` has NO padding bytes and MUST remain strictly unmasked.**

All addresses below are verified directly via `objdump -d -M intel` against `samples/d2/D2Game.dll`
(`0x6FC20000`) and `samples/d2/D2Client.dll` (`0x6FAB0000`).

---

## 1. Builder Proof (`samples/d2/D2Game.dll@0x6FCAAB20`)

`0x6FCAAB20` copies all 7 bytes (`+0..+6`) verbatim from the caller's stack buffer `eax` into
`CLIENTS_QueuePacket` (`0x6FCAA3E0`):

```asm
6fcaab20: 83 ec 08             sub    esp,0x8
6fcaab23: 8b 08                mov    ecx,DWORD PTR [eax]
6fcaab25: 66 8b 50 04          mov    dx,WORD PTR [eax+0x4]
6fcaab29: 8a 40 06             mov    al,BYTE PTR [eax+0x6]   ; copies caller pkt[+6] verbatim
6fcaab2c: 89 0c 24             mov    DWORD PTR [esp],ecx
6fcaab2f: 6a 07                push   0x7
6fcaab31: 8d 4c 24 04          lea    ecx,[esp+0x4]
6fcaab35: 88 44 24 0a          mov    BYTE PTR [esp+0xa],al
6fcaab39: 8b 44 24 10          mov    eax,DWORD PTR [esp+0x10]
6fcaab3d: 51                   push   ecx
6fcaab3e: 66 89 54 24 0c       mov    WORD PTR [esp+0xc],dx
6fcaab43: e8 98 f8 ff ff       call   0x6fcaa3e0
6fcaab48: 83 c4 08             add    esp,0x8
6fcaab4b: c2 04 00             ret    0x4
```

### Complete Sweep of All 11 Call Sites in `D2Game.dll`

| Caller Function | Call Site VA | `pkt[+5]` (`uiType`) | Writes `pkt[+6]`? | Notes |
| --- | --- | --- | --- | --- |
| `0x6FC8A7A0` | `0x6FC8A8CE` | `0x00` (`0x6FC8A8C9`) | **No** | Object UI open (`[esp+0x10..0x15]` only) |
| `0x6FCE6240` | `0x6FCE6373` | `0x00` (`0x6FCE636E`) | **No** | Horadric Orifice UI open (`[esp+0x14..0x19]` only; stack residue e.g. `0x87` / `0x8D`) |
| `0x6FC8E680` | `0x6FC8E8CE` | `0x01` (`0x6FC8E8C9`) | **No** | Close UI (`[esp+0x18..0x1D]` before push -> `[esp+0x1C..0x21]`) |
| `0x6FC8E680` | `0x6FC8E7B1` | `0x04` (`0x6FC8E7A7`) | **No** | Error/reject item insert |
| `0x6FC8E680` | `0x6FC8E8BF` -> `0x6FC8E7B1` | `0x04` (`0x6FC8E8B9`) | **No** | Error/reject item insert (shared tail) |
| `0x6FC8E680` | `0x6FC8E820` | **`0x05`** (`0x6FC8E7F6`) | **YES** (`0x6FC8E81C: mov [esp+0x22], bl`) | Semantic param (`1` for Horadric Staff or `0x6FC89E50`) |
| `0x6FCE00C0` | `0x6FCE0955` | `0x06` (`0x6FCE0950`) | **No** | Quest reward UI success (`[esp+0x18..0x1D]` only) |
| `0x6FCE00C0` | `0x6FCE043F` | `0x07` (`0x6FCE043A`) | **No** | Quest reward UI reject (`[esp+0x18..0x1D]` only) |
| `0x6FCE00C0` | `0x6FCE0832` | `0x07` (`0x6FCE082D`) | **No** | Quest reward UI reject |
| `0x6FCE00C0` | `0x6FCE0871` | `0x07` (`0x6FCE086C`) | **No** | Quest reward UI reject |
| `0x6FCE00C0` | `0x6FCE0977` | `0x07` (`0x6FCE0972`) | **No** | Quest reward UI reject |

Verbatim proof for `0x6FCE6240` (`a2g5-a2q2-a2q6-true-tomb-duriel-act3` F2310):

```asm
6fce6356: c6 44 24 10 58       mov    BYTE PTR [esp+0x10],0x58 ; pkt[+0]
6fce6365: 55                   push   ebp                      ; shifts esp by -4
6fce6366: 8d 44 24 14          lea    eax,[esp+0x14]           ; &pkt[0]
6fce636a: 89 7c 24 15          mov    DWORD PTR [esp+0x15],edi ; pkt[+1..+4]
6fce636e: c6 44 24 19 00       mov    BYTE PTR [esp+0x19],0x0  ; pkt[+5] = 0x00; [esp+0x1a] UNWRITTEN
6fce6373: e8 a8 47 fc ff       call   0x6fcaab20
```

---

## 2. Client Reader Proof (`samples/d2/D2Client.dll@0x6FB5F980 -> 0x6FB50250`)

`0x6FB50250` dispatches on `uiType = BYTE PTR [esi+0x5]` (`0..7`) via the jump table at `0x6FB50300`:

```asm
6fb50250: 0f b6 46 05          movzx  eax,BYTE PTR [esi+0x5]
6fb50254: 83 f8 07             cmp    eax,0x7
6fb50257: 0f 87 81 00 00 00    ja     0x6fb502de               ; assert failure
6fb5025d: ff 24 85 00 03 b5 6f jmp    DWORD PTR [eax*4+0x6fb50300]
```

Jump table entries (`0x6FB50300..0x6FB5031F`):

| `uiType` | Handler VA | Reads `[esi+0x6]`? | Behavior |
| --- | --- | --- | --- |
| `0x00` | `0x6FB50264` | **No** | Stores `[esi+1..4]` (`dwUnitId`) -> `jmp 0x6FB4FF70` |
| `0x01` | `0x6FB502CF` | **No** | `jmp 0x6FB4F9E0` (close UI) |
| `0x02` | `0x6FB502DE` | N/A | Assert failure (`unmasked`) |
| `0x03` | `0x6FB502DE` | N/A | Assert failure (`unmasked`) |
| `0x04` | `0x6FB5027B` | **No** | Sets `0x6FBBB214 = 2`, optional `call 0x6FB53D20` |
| **`0x05`** | **`0x6FB5029E`** | **YES (`0x6FB502B0: mov al, BYTE PTR [esi+0x6]`)** | Selects `ebx = (pkt[6] != 0) ? 5 : 3` -> `call 0x6FB38A70` (`unmasked`) |
| `0x06` | `0x6FB502D4` | **No** | `call 0x6FB4F9E0` -> `jmp 0x6FAF8150` |
| `0x07` | `0x6FB502D4` | **No** | `call 0x6FB4F9E0` -> `jmp 0x6FAF8150` |

---

## 3. Normalizer Contract

In `tools/oracle/lib/s2c-normalizer.ts`:
- Match ONLY exact 7-byte (`14` hex char) `S2C 0x58` packets whose `uiType` (`lower.slice(10, 12)`)
  is in `{'00', '01', '04', '06', '07'}`.
- Zero ONLY byte `+6` (`lower.slice(0, 12) + '00'`).
- Keep `uiType == '05'` (semantic byte `+6`) and all invalid/unproven `uiType` values (`02`, `03`,
  `>= 08`) strictly unmasked.
