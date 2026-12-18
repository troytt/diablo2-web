# S2C `0x62` (`EndNpcInteract`) Byte `+6` Uninitialized Stack Padding (`D2Game:0x6FC68410` / `0x6FCAAD10` / `0x6FC58A6F`, v1.13c)

## Summary

Every single `S2C 0x62` (`7`-byte fixed-length) packet emitter in v1.13c `D2Game.dll` allocates an
uninitialized stack buffer, writes only bytes `+0..+5` (`opcode = 0x62`, `bUnitType`, `dwUnitId`),
and transmits `7` bytes (`push 0x7`) into `CLIENTS_QueuePacket` (`0x6FCAA3E0`), leaving **byte `+6`
uninitialized** with raw x86 stack residue. On the client side (`D2Client.dll:0x6FB8E2F8` ->
`0x6FB5DFD0`), the handler reads only bytes `+1` and `+2..+5`, never touching byte `+6`.

Empirical real-DLL observation (`k9-t2-s2c-0x62-npc-close`, frame `418`, `ACT2Q4` Jerhyn `uid=2`
close via `0x6FCE92F3 -> 0x6FC68410`):
- Real `D2Game.dll`: `62 01 02 00 00 00 22` (byte `+6 = 0x22`, uninitialized stack residue)
- TS kernel (`src/server/game/k2-laneL-0x6fc6-w1-113c.ts:542`): `62 01 02 00 00 00 00`

All addresses below are verified directly via `objdump -d -M intel` against `samples/d2/D2Game.dll`
(`0x6FC20000`) and `samples/d2/D2Client.dll` (`0x6FAB0000`).

---

## 1. Exhaustive `D2Game.dll` Emitter Sweep (All 3 Builders, All 8 Sites)

Scanning all `mov ..., 0x62` writes across `D2Game.dll` (and confirming `0` occurrences in
`0x6FCAA000..0x6FCAE000` packet builders other than the generic helper `0x6FCAAD10`) yields
exactly **3** emitter paths covering **8** opcode write sites, all leaving byte `+6` unwritten:

| # | Emitter VA | Opcode Sites | Callers | Bytes Written | Byte `+6` |
| --- | --- | --- | --- | --- | --- |
| 1 | `0x6FC68410` (`MONSTER_CloseAllNpcInteractionsAndNotify`) | `0x6FC6847E` (`bUnitType=0x01`) | 6 (`0x6FC7DD39`, `0x6FC7DEB7`, `0x6FC7ED35`, `0x6FC88213`, `0x6FCE90A0`, `0x6FCE92F3`) | `[esp+0x18..0x1D]` (`+0..+5`) | **UNWRITTEN** (`[esp+0x1E]`) |
| 2 | `0x6FCAAD10` (helper called solely by `0x6FC58930`) | `0x6FC5898C/A0` (`0x01`), `0x6FC589D1/E5` (`0x02`), `0x6FC58A39/4D` (`0x04`) | 6 sites inside `0x6FC58930` (sole caller `0x6FCDBCE9`) | `[esp+0x08..0x0D]` (`+0..+5` after pushes) | **UNWRITTEN** (`[esp+0x0E]`) |
| 3 | `0x6FC58A6F` (fallback tail in `0x6FC58930`) | `0x6FC58A76` (`bUnitType=0x06`, `dwUnitId=0`) | `0x6FC58940/53/5C` (inside `0x6FC58930`) | `[esp+0x10..0x15]` (`+0..+5`) | **UNWRITTEN** (`[esp+0x16]`) |

### 1.1 Emitter 1: `D2Game.dll@0x6FC68410` (`MONSTER_CloseAllNpcInteractionsAndNotify`)

`0x6FC68414` reserves `0x0C` bytes without zeroing (`[esp]` holds `pInteract`; `[esp+0x04..0x0A]`
is the 7-byte packet buffer — after pushing `esi`, `ebp`, `edi`, `0x7`, `ecx` = `-0x14`, the
buffer starts at `[esp+0x18]`):

```asm
6fc68414: 83 ec 0c             sub    esp,0xc
...
6fc68477: 6a 07                push   0x7                      ; cbSize = 7
6fc68479: 8d 4c 24 14          lea    ecx,[esp+0x14]           ; &pkt[0]
6fc6847d: 51                   push   ecx                      ; shifts esp by -4 -> &pkt[0] = [esp+0x18]
6fc6847e: c6 44 24 18 62       mov    BYTE PTR [esp+0x18],0x62 ; pkt[+0] = 0x62
6fc68483: c6 44 24 19 01       mov    BYTE PTR [esp+0x19],0x1  ; pkt[+1] = UNIT_MONSTER (1)
6fc68488: 89 7c 24 1a          mov    DWORD PTR [esp+0x1a],edi ; pkt[+2..+5] = dwMonsterGuid
                                                               ; pkt[+6] = [esp+0x1e] NEVER WRITTEN!
6fc6848c: e8 4f 1f 04 00       call   0x6fcaa3e0               ; CLIENTS_QueuePacket
```

### 1.2 Emitter 2: `D2Game.dll@0x6FCAAD10` (6 call sites, all in `0x6FC58930`)

`0x6FCAAD10` reserves `8` bytes without zeroing and writes only `+0` (`al = 0x62`), `+1` (`cl =
bUnitType ∈ {1, 2, 4}`), and `+2..+5` (`edx = dwUnitId`):

```asm
6fcaad10: 83 ec 08             sub    esp,0x8
6fcaad13: 88 04 24             mov    BYTE PTR [esp],al        ; pkt[+0] = 0x62
6fcaad16: 6a 07                push   0x7                      ; cbSize = 7
6fcaad18: 8d 44 24 04          lea    eax,[esp+0x4]            ; &pkt[0]
6fcaad1c: 50                   push   eax                      ; shifts esp by -8 total -> &pkt[0] = [esp+0x8]
6fcaad1d: 8b 44 24 14          mov    eax,DWORD PTR [esp+0x14] ; pClient
6fcaad21: 88 4c 24 09          mov    BYTE PTR [esp+0x9],cl    ; pkt[+1] = bUnitType
6fcaad25: 89 54 24 0a          mov    DWORD PTR [esp+0xa],edx  ; pkt[+2..+5] = dwUnitId
                                                               ; pkt[+6] = [esp+0xe] NEVER WRITTEN!
6fcaad29: e8 b2 f6 ff ff       call   0x6fcaa3e0               ; CLIENTS_QueuePacket
6fcaad2e: 83 c4 08             add    esp,0x8
6fcaad31: c2 04 00             ret    0x4
```

All 6 call sites in `D2Game.dll`: `0x6FC5898E`, `0x6FC589A2` (`cl=0x01`), `0x6FC589D3`,
`0x6FC589E7` (`cl=0x02`), `0x6FC58A3B`, `0x6FC58A4F` (`cl=0x04`).

### 1.3 Emitter 3: `D2Game.dll@0x6FC58A6F` (`PLAYER_CloseActiveInteractAndSendPacket62` fallback)

`0x6FC58936` reserves `8` bytes without zeroing; after pushing `ebp`, `edi`, `0x7`, `ecx`, the
buffer begins at `[esp+0x10]`:

```asm
6fc58a6f: 6a 07                push   0x7                      ; cbSize = 7
6fc58a71: 8d 4c 24 0c          lea    ecx,[esp+0xc]            ; &pkt[0]
6fc58a75: 51                   push   ecx                      ; &pkt[0] = [esp+0x10]
6fc58a76: c6 44 24 10 62       mov    BYTE PTR [esp+0x10],0x62 ; pkt[+0] = 0x62
6fc58a7b: c6 44 24 11 06       mov    BYTE PTR [esp+0x11],0x6  ; pkt[+1] = UNIT_INVALID (6)
6fc58a80: c7 44 24 12 00 00 00 mov    DWORD PTR [esp+0x12],0x0 ; pkt[+2..+5] = 0
          00                                                   ; pkt[+6] = [esp+0x16] NEVER WRITTEN!
6fc58a88: e8 53 19 05 00       call   0x6fcaa3e0               ; CLIENTS_QueuePacket
```

---

## 2. Client Reader Proof (`samples/d2/D2Client.dll@0x6FB5DFD0`)

In `D2Client.dll`'s stride-12 S2C dispatch table at `0x6FB8DE60`, entry `0x62` (`0x6FB8E2F8`,
file offset `0xDE2F8`) is `{ fn = 0x6FB5DFD0, size = 7, fn2 = 0x00000000 }`.

`0x6FB5DFD0` extracts only `pkt[+1]` (`bl`) and `pkt[+2..+5]` (`ecx`) and passes them by register
to `0x6FAF9370`; the packet pointer `eax` is discarded without ever reading `[eax+0x6]`:

```asm
6fb5dfd0: 8b c1                mov    eax,ecx
6fb5dfd2: 8b 48 02             mov    ecx,DWORD PTR [eax+0x2]  ; pkt[+2..+5] = dwUnitId
6fb5dfd5: 53                   push   ebx
6fb5dfd6: 8a 58 01             mov    bl,BYTE PTR [eax+0x1]    ; pkt[+1] = bUnitType
6fb5dfd9: e8 92 b3 f9 ff       call   0x6faf9370               ; [eax+0x6] NEVER READ
6fb5dfde: 5b                   pop    ebx
6fb5dfdf: c3                   ret
```

---

## 3. Normalizer Contract

In `tools/oracle/lib/s2c-normalizer.ts`:
- Match ONLY exact 7-byte (`14` hex char) `S2C 0x62` packets (`lower.length === 14 && lower.startsWith('62')`).
- Zero ONLY byte `+6` (`${lower.slice(0, 12)}00`).
- Keep semantic bytes `+0..+5` strictly sensitive and leave malformed lengths untouched.
- Sync `'62'` into `PADDING_MASKED_OPCODES` (`tests/oracle/k9/out-of-frame-s2c-challenger-113c.test.ts`)
  and `PADDED_OPCODES` (`tests/oracle/k9/out-of-frame-hook-neutrality-113c.test.ts`).
