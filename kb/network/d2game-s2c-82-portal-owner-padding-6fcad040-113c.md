# D2Game.dll `0x6FCAD040` (`NET_SendPacket82_PortalOwnerInfo`) Uninitialized `szName` Tail Padding (v1.13c)

## Summary

`D2Game.dll` `0x6FCAD040` builds the 29-byte (`0x1D`) `S2C 0x82` (`PortalOwnership`) packet directly on an uninitialized `sub esp, 0x20` stack frame and copies `pPlayerData->szName` into bytes `+5..+20` using `Storm.dll` ordinal `#501` (`SStrCopy`, IAT `0x6FD18D40`, thunk `0x6FC2A280`). Because `SStrCopy` stops immediately after writing the first NUL (`0x00`) terminator, bytes strictly after the NUL byte through offset `+20` (`[5 + strlen(szName) + 1 .. 20]`) retain uninitialized stack residue in the real 1.13c binary.

## Disassembly Proof (`samples/d2/D2Game.dll`)

```asm
6fcad040: sub    esp, 0x20                ; 32-byte uninitialized stack buffer ([esp+0x04..+0x23])
6fcad043: push   esi
6fcad048: mov    BYTE PTR [esp+0x4], 0x82 ; packet[0] = 0x82
...
6fcad093: mov    BYTE PTR [esp+0x9], 0x0  ; packet[5] = '\0' (only byte 0 of szName[16] cleared)
...
6fcad0d6: push   0x10                     ; dwMaxChars = 16
6fcad0d8: push   esi                      ; pPlayer
6fcad0d9: call   0x6fc2a4c0               ; D2Common.#10424 UNITS_GetPlayerData -> &szName[0]
6fcad0de: push   eax                      ; src
6fcad0df: lea    edx, [esp+0x11]          ; dst = &packet[5] (stack offset +0x09 + 8 bytes pushed)
6fcad0e3: push   edx
6fcad0e4: call   0x6fc2a280               ; jmp [0x6fd18d40] -> Storm.dll ordinal #501 (SStrCopy)
6fcad0e9: mov    eax, DWORD PTR [esi+0xc] ; dwOwnerGuid
6fcad0ec: mov    ecx, DWORD PTR [esp+0x2c]; dwRemotePortalGuid
6fcad0f0: push   0x1d                     ; len = 29 bytes
6fcad0f2: lea    edx, [esp+0x8]           ; &packet[0]
6fcad0f6: mov    DWORD PTR [esp+0x9], eax ; packet[1..4] = dwOwnerGuid
6fcad0fa: mov    eax, DWORD PTR [esp+0x2c]; pClient
6fcad0fe: push   edx
6fcad0ff: mov    DWORD PTR [esp+0x21], edi; packet[21..24] = dwLocalPortalGuid
6fcad103: mov    DWORD PTR [esp+0x25], ecx; packet[25..28] = dwRemotePortalGuid
6fcad107: call   0x6fcaa3e0               ; D2GAME_NET_SendPacket(pClient, pkt, 29)
```

## Wire Layout (`29` bytes)

| Offset | Size | Field | Written by `0x6FCAD040`? |
| --- | --- | --- | --- |
| `+0` | 1 | `0x82` opcode | Always written (`0x6FCAD048`) |
| `+1..+4` | 4 | `dwOwnerGuid` | Always written (`0x6FCAD0F6`) |
| `+5..+(5+strlen)` | `strlen+1` | `szName` + NUL terminator | Written by `Storm.#501 SStrCopy` (`0x6FCAD0E4`) |
| `+(5+strlen+1)..+20` | `15-strlen` | Unused `szName[16]` tail bytes | **Never initialized** (stack residue on Wine/Win32) |
| `+21..+24` | 4 | `dwLocalPortalGuid` | Always written (`0x6FCAD0FF`) |
| `+25..+28` | 4 | `dwRemotePortalGuid` | Always written (`0x6FCAD103`) |

## Oracle Lockstep Comparison Consequence

In `tools/oracle/import-play-recording.ts` (`normalizeLockstepPacket`), for 29-byte `S2C 0x82` packets, bytes strictly after the first `0x00` byte inside `[+5..+20]` are zeroed on both sides before strict comparison, while opcode (`+0`), `dwOwnerGuid` (`+1..+4`), `szName` through its NUL terminator, `dwLocalPortalGuid` (`+21..+24`), and `dwRemotePortalGuid` (`+25..+28`) remain compared byte-for-byte.
