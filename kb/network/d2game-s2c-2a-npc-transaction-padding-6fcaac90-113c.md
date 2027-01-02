# D2Game.dll `0x6FCAAC90` (`NET_SendPacket2A_NpcTransaction`) Uninitialized Padding Bytes `+3..+6` (v1.13c)

## Summary

`D2Game.dll` `0x6FCAAC90` builds the 15-byte (`0x0F`) `S2C 0x2A` (`NpcTransaction`) packet on an
uninitialized `sub esp, 0x10` stack buffer. It writes bytes `+0`, `+1`, `+2`, `+7..+0xA`, and
`+0xB..+0xE`, and never writes bytes `+3..+6`, so the real 1.13c DLL transmits four bytes of
x86 stack residue there. All 29 direct callers of `0x6FCAAC90` and all 11 inline `0x2A` build sites
(sharing 10 direct `0x6FCAA3E0` sends) share this exact defect. On the client side,
`D2Client.dll` `0x6FB5F9B0 -> 0x6FAFBC80` copies the 15-byte packet into global `0x6FBC977F..0x6FBC978D`,
and downstream consumers read only `+2` (`0x6FBC9781`, `bResult`) and `+7..+0xA` (`0x6FBC9786`,
`dwParam7`); bytes `+3..+6` (`0x6FBC9782..0x6FBC9785`) are never read anywhere in `D2Client.dll`.

## Disassembly Proof — Builder (`samples/d2/D2Game.dll`)

Register arguments: `al = opcode (0x2A)`, `cl = bResult`, `edx = dwGold`; stack arguments
(before `sub esp, 0x10`): `[esp+0x4] = pClient`, `[esp+0x8] = dwParam7`, `[esp+0xC] = bTradeType`.
After `sub esp, 0x10`, the 15-byte packet buffer is `[esp+0x0 .. esp+0xE]`.

```asm
6fcaac90: sub    esp, 0x10                 ; 16-byte uninitialized stack buffer ([esp+0x0..+0xF])
6fcaac93: mov    BYTE PTR [esp], al        ; packet[+0]        = 0x2A (opcode)
6fcaac96: mov    eax, DWORD PTR [esp+0x18] ; dwParam7 (item GUID or 0xFFFFFFFF)
6fcaac9a: mov    DWORD PTR [esp+0xb], edx  ; packet[+0xB..+0xE] = dwGold
6fcaac9e: mov    BYTE PTR [esp+0x2], cl    ; packet[+2]        = bResult
6fcaaca2: mov    cl, BYTE PTR [esp+0x1c]   ; bTradeType
6fcaaca6: push   0xf                       ; len = 15          (buffer now at [esp+0x4])
6fcaaca8: lea    edx, [esp+0x4]            ; &packet[0]
6fcaacac: mov    DWORD PTR [esp+0xb], eax  ; packet[+7..+0xA]  = dwParam7 (0xB - 0x4 = +7)
6fcaacb0: mov    eax, DWORD PTR [esp+0x18] ; pClient           (0x18 - 0x4 = original [esp+0x14])
6fcaacb4: push   edx                       ; &packet[0]        (buffer now at [esp+0x8])
6fcaacb5: mov    BYTE PTR [esp+0x9], cl    ; packet[+1]        = bTradeType (0x9 - 0x8 = +1)
6fcaacb9: call   0x6fcaa3e0                ; D2GAME_NET_SendPacket(pClient, pkt, 15)
6fcaacbe: add    esp, 0x10
6fcaacc1: ret    0xc
```

No instruction writes `packet[+3..+6]` (`[esp+0x3..+0x6]` prior to pushes).

## Exhaustive Caller & Inline-Builder Sweep (`samples/d2/D2Game.dll`)

An exhaustive scan of `D2Game.dll` `.text` for every call to `0x6FCAAC90` and every inline
`mov BYTE PTR [esp+...], 0x2a` store proves every `S2C 0x2A` path in v1.13c leaves `+3..+6`
uninitialized:

- **29 direct callers of `0x6FCAAC90`**: `0x6FCDD773`, `0x6FCDD7BB`, `0x6FCDD7F3`, `0x6FCDDC09`,
  `0x6FCDDC82`, `0x6FCDDD2B`, `0x6FCDDF74`, `0x6FCDDF9C`, `0x6FCDE0C5`, `0x6FCDE1E6`, `0x6FCDE232`,
  `0x6FCDE841`, `0x6FCDE924`, `0x6FCDEA91`, `0x6FCDECBB`, `0x6FCDECFC`, `0x6FCDED27`, `0x6FCDEDD4`,
  `0x6FCDFA90`, `0x6FCDFC1A`, `0x6FCDFEB7`, `0x6FCDFF2A`, `0x6FCE0E93`, `0x6FCE0F49`, `0x6FCE0FDC`,
  `0x6FCE16A6`, `0x6FCE1724`, `0x6FCE1799`, `0x6FCE1832`.
- **11 inline `0x2A` build sites** (`10` direct `call 0x6FCAA3E0` sends at `0x6FCDD711`,
  `0x6FCDDD69`, `0x6FCDE276`, `0x6FCDEE11`, `0x6FCDF2C5`, `0x6FCDFF7F`, `0x6FCE0EFD`, `0x6FCE101B`,
  `0x6FCE187F`, `0x6FCE194B`, plus `0x6FCE15B6` tail-jumping to `0x6FCE1870 -> 0x6FCE187F`): each
  writes only `+0` (`0x2A`), `+1` (`0x00`), `+2` (`0x07`/`0x09`/`0x0B`/`0x0E`), `+7..+0xA`
  (`0xFFFFFFFF` or `edi`), and `+0xB..+0xE` (`D2Common.#10973` gold stat `0x0E`), leaving `+3..+6`
  uninitialized. Representative inline builder (`0x6FCDD6E3..0x6FCDD711`):

```asm
6fcdd6e3: push   0x0
6fcdd6e5: push   0xe
6fcdd6e7: push   esi                       ; pPlayer
6fcdd6e8: mov    BYTE PTR [esp+0x1c], 0x2a ; packet[+0]        = 0x2A (buf = [esp+0x10] after pop-12)
6fcdd6ed: mov    BYTE PTR [esp+0x1e], 0xe  ; packet[+2]        = 0x0E (bResult)
6fcdd6f2: call   0x6fc2a42a                ; D2Common.#10973 STATLIST_GetUnitStat(pPlayer, 14, 0)
6fcdd6f7: push   0xf                       ; len = 15          (buf now at [esp+0x14])
6fcdd6f9: lea    ecx, [esp+0x14]           ; &packet[0]
6fcdd6fd: mov    DWORD PTR [esp+0x1f], eax ; packet[+0xB..+0xE] = dwGold (0x1F - 0x14 = +0xB)
6fcdd701: push   ecx                       ; &packet[0]        (buf now at [esp+0x18])
6fcdd702: mov    eax, edi                  ; pClient
6fcdd704: mov    DWORD PTR [esp+0x1f], -1  ; packet[+7..+0xA]  = 0xFFFFFFFF (0x1F - 0x18 = +7)
6fcdd70c: mov    BYTE PTR [esp+0x19], 0x0  ; packet[+1]        = 0x00 (0x19 - 0x18 = +1)
6fcdd711: call   0x6fcaa3e0                ; D2GAME_NET_SendPacket(pClient, pkt, 15)
```

## Disassembly Proof — Reader (`samples/d2/D2Client.dll`)

`D2Client.dll` `0x6FB5F9B0` copies the 15-byte packet to a stack local and calls `0x6FAFBC80`:

```asm
; D2Client.dll:0x6FB5F9B0 (S2C 0x2A handler)
6fb5f9b0: sub    esp, 0x10
6fb5f9b3: mov    eax, DWORD PTR [ecx]
6fb5f9b5: mov    edx, DWORD PTR [ecx+0x4]
6fb5f9b8: mov    DWORD PTR [esp], eax
6fb5f9bb: mov    eax, DWORD PTR [ecx+0x8]
6fb5f9be: mov    DWORD PTR [esp+0x4], edx
6fb5f9c2: mov    dx, WORD PTR [ecx+0xc]
6fb5f9c6: mov    DWORD PTR [esp+0x8], eax
6fb5f9ca: mov    al, BYTE PTR [ecx+0xe]
6fb5f9cd: push   esi
6fb5f9ce: lea    esi, [esp+0x4]
6fb5f9d2: mov    WORD PTR [esp+0x10], dx
6fb5f9d7: mov    BYTE PTR [esp+0x12], al
6fb5f9db: call   0x6fafbc80
6fb5f9e0: pop    esi
6fb5f9e1: add    esp, 0x10
6fb5f9e4: ret

; D2Client.dll:0x6FAFBC80
6fafbc80: mov    eax, esi
6fafbc82: mov    ecx, DWORD PTR [eax]       ; copy 15 bytes -> global 0x6FBC977F..0x6FBC978D
6fafbc84: mov    DWORD PTR ds:0x6fbc977f, ecx
6fafbc8a: mov    edx, DWORD PTR [eax+0x4]
6fafbc8d: mov    DWORD PTR ds:0x6fbc9783, edx
6fafbc93: mov    ecx, DWORD PTR [eax+0x8]
6fafbc96: mov    DWORD PTR ds:0x6fbc9787, ecx
6fafbc9c: mov    dx, WORD PTR [eax+0xc]
6fafbca8: mov    WORD PTR ds:0x6fbc978b, dx
6fafbcaf: mov    al, BYTE PTR [eax+0xe]
6fafbcb5: mov    ds:0x6fbc978d, al
6fafbcba: call   0x6fabc1c6                 ; D2Common.#10973 STATLIST_GetUnitStat(pPlayer, 14, 0)
6fafbcbf: mov    ds:0x6fbc966b, eax         ; caches live player gold
6fafbcc4: mov    eax, ds:0x6fbc9663         ; active UI mode
6fafbcc9: cmp    eax, 0x5                   ; -> jmp 0x6FAFB5D0 (reads 0x6FBC9781 & 0x6FBC9786 only)
6fafbcd3: cmp    eax, 0xa                   ; -> jmp 0x6FAFB420 (reads 0x6FBC9781 only)
6fafbcdd: cmp    BYTE PTR [esi+0x2], 0x1    ; plays sound 0xDD when bResult == 1
```

An exhaustive reference scan of `D2Client.dll` `.text` across `0x6FBC977F..0x6FBC978D` confirms that
only `0x6FBC9781` (`pkt[+2]`, 12 sites) and `0x6FBC9786` (`pkt[+7..+0xA]`, 11 sites) are ever read
outside the `0x6FAFBC80` copy; `0x6FBC9782..0x6FBC9785` (`pkt[+3..+6]`) are never read.

## Wire Layout (`15` bytes)

| Offset | Size | Field | Written by `0x6FCAAC90` / inline senders? | Read by `D2Client.dll`? |
| --- | ---: | --- | --- | --- |
| `+0` | 1 | `0x2A` opcode | yes (`0x6FCAAC93`) | dispatch |
| `+1` | 1 | `bTradeType` | yes (`0x6FCAACb5`) | no (copied to `0x6FBC9780`) |
| `+2` | 1 | `bResult` | yes (`0x6FCAAC9E`) | yes (`0x6FBC9781`, `[esi+0x2]`) |
| `+3..+6` | 4 | — | **never written** (stack residue) | **never read** |
| `+7..+0xA` | 4 | `dwParam7` (item GUID / `-1`) | yes (`0x6FCAACAC`) | yes (`0x6FBC9786`) |
| `+0xB..+0xE` | 4 | `dwGold` | yes (`0x6FCAAC9A`) | no (copied to `0x6FBC978A`) |

## Observed Residue In Real-DLL Traces

Across all committed real-DLL play traces in `tests/fixtures/oracle/play/`, all `8/8` `S2C 0x2A`
packets contain non-zero stack residue in `+3..+6`:

- `g3-a1q3-search-for-cain` F2895: `2a0009[01000000]ffffffff00000000` (inline `0x00`/`0x09`)
- `bar-combat-1` F255: `2a0301[020070fc]0800000075060000` (`0x6FCAAC90`, sell)
- `bar-combat-1` F272: `2a0301[020070fc]0d00000055080000` (`0x6FCAAC90`, sell)
- `bar-combat-1` F278/F288/F296: `2a0009[010c0000]ffffffff55080000`, `2a0009[010a0000]...`, `2a0009[010b0000]...` (inline `0x00`/`0x09`)
- `bar-combat-1` F377: `2a0301[02510000]0700000056080000` (`0x6FCAAC90`, sell)
- `bar-combat-1` F406: `2a0400[00010000]520000001e080000` (`0x6FCAAC90`, buy)

## Oracle Lockstep Comparison Consequence

In `tools/oracle/lib/s2c-normalizer.ts` (`normalizeS2cPacket113c`, shared by
`tools/oracle/import-play-recording.ts`, `tools/oracle/lib/trace-diff.ts`, and
`tools/oracle/kern-replay/replay-113c.ts`), for 15-byte (`30`-hex-char) `S2C 0x2A` packets only
bytes `+3..+6` (hex chars `6..13`) are zeroed symmetrically on both sides before strict comparison.
All deterministically written fields (`+0`, `+1`, `+2`, `+7..+0xA`, `+0xB..+0xE`) remain compared
byte-for-byte. Regression tests: `tests/oracle/k9/s2c-normalizer-and-lockstep-113c.test.ts`.
