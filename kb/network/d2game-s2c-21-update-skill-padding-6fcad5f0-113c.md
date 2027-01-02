# D2Game.dll `0x6FCAD5F0` (`NET_SendPacket21_UpdateUnitSkill`) Uninitialized Trailing Byte `+0xB` (v1.13c)

## Summary

`D2Game.dll` `0x6FCAD5F0` builds the 12-byte (`0x0C`) `S2C 0x21` (`UpdateSkill`) packet on an
uninitialized `sub esp, 0xc` stack buffer. It writes bytes `+0..+0xA` and never writes the last
byte `+0xB`, so the real DLL sends whatever the stack held there. `D2Client.dll` `0x6FB5C910`
(the `0x21` receive handler) reads `+1`, `+2`, `+3..+6`, `+7..+8` and `+9` only; it reads neither
`+0xA` nor `+0xB`.

## Disassembly Proof — Builder (`samples/d2/D2Game.dll`)

Register arguments: `esi = pUnit`, `eax = pClient` (or `0` to resolve the owner's client),
`bx = wSkillId`; stack arguments `[esp+0x14] = nBaseLevel`, `[esp+0x18] = bFlag` (after
`sub esp,0xc` + `push edi`). The packet buffer is `[esp+0x4 .. esp+0xF]` right after `push edi`.

```asm
6fcad5f0: sub    esp, 0xc                 ; 12-byte uninitialized packet buffer
6fcad5f3: test   esi, esi
6fcad5f5: push   edi                      ; buffer = [esp+0x4 .. esp+0xf]
6fcad5f6: mov    edi, eax                 ; pClient
...
6fcad623: mov    eax, DWORD PTR [esi]     ; pUnit->dwUnitType
6fcad625: mov    ecx, DWORD PTR [esi+0xc] ; pUnit->dwUnitId
6fcad628: mov    dl, BYTE PTR [esp+0x14]  ; nBaseLevel
6fcad62c: mov    BYTE PTR [esp+0x5], al   ; packet[1] = unit type
6fcad630: mov    al, BYTE PTR [esp+0x18]  ; bFlag
6fcad634: mov    BYTE PTR [esp+0x6], al   ; packet[2] = bFlag
6fcad638: movzx  eax, bx
6fcad63b: push   eax                      ; wSkillId          (buffer now at [esp+0x8])
6fcad63c: push   esi                      ; pUnit             (buffer now at [esp+0xc])
6fcad63d: mov    BYTE PTR [esp+0xc], 0x21 ; packet[0] = 0x21
6fcad642: mov    DWORD PTR [esp+0xf], ecx ; packet[3..6] = dwUnitId
6fcad646: mov    WORD PTR [esp+0x13], bx  ; packet[7..8] = wSkillId
6fcad64b: mov    BYTE PTR [esp+0x15], dl  ; packet[9] = nBaseLevel
6fcad64f: call   0x6fc2afca               ; jmp [0x6fd18a70] D2Common skill-bonus getter (pUnit, wSkillId), pops 8
6fcad654: push   0xc                      ; len = 12          (buffer now at [esp+0x8])
6fcad656: lea    ecx, [esp+0x8]           ; &packet[0]
6fcad65a: mov    BYTE PTR [esp+0x12], al  ; packet[0xA] = bonus level
6fcad65e: push   ecx
6fcad65f: mov    eax, edi
6fcad661: call   0x6fcaa3e0               ; D2GAME_NET_SendPacket(pClient, pkt, 12)
6fcad666: pop    edi
6fcad667: add    esp, 0xc
6fcad66a: ret    0x8
```

No instruction stores to `packet[0xB]` (`[esp+0xf]` before the two pushes, `[esp+0x17]` between
them, `[esp+0x13]` after `push 0xc`): the stores above cover `+0`, `+1`, `+2`, `+3..+6`, `+7..+8`,
`+9`, `+0xA` and nothing else. All seven call sites (`0x6FC9B30A`, `0x6FCBFBCB`, `0x6FCC12FF`,
`0x6FCEDA70`, `0x6FCEDA88`, `0x6FCEDADD`, `0x6FCF97D8`) go through this single builder.

## Disassembly Proof — Reader (`samples/d2/D2Client.dll`)

```asm
6fb5c910: push   esi
6fb5c911: mov    esi, ecx                 ; pPacket
6fb5c913: movzx  edx, BYTE PTR [esi+0x1]  ; unit type
6fb5c917: mov    ecx, DWORD PTR [esi+0x3] ; dwUnitId
6fb5c91b: mov    di, WORD PTR [esi+0x7]   ; wSkillId
...
6fb5c92e: call   0x6fb54e20               ; find client unit
6fb5c937: movzx  ecx, BYTE PTR [esi+0x2]  ; bFlag
6fb5c93b: movzx  edx, BYTE PTR [esi+0x9]  ; nBaseLevel
...
6fb5c950: call   0x6fabc550               ; D2Common skill setter (pUnit, wSkillId, nBaseLevel, bFlag, file, line)
6fb5c955: mov    DWORD PTR ds:0x6fbcbfb8, 0x0
6fb5c961: ret
```

## Wire Layout (`12` bytes)

| Offset | Size | Field | Written by `0x6FCAD5F0`? | Read by `0x6FB5C910`? |
| --- | ---: | --- | --- | --- |
| `+0` | 1 | `0x21` opcode | yes (`0x6FCAD63D`) | dispatch |
| `+1` | 1 | unit type | yes (`0x6FCAD62C`) | yes |
| `+2` | 1 | `bFlag` | yes (`0x6FCAD634`) | yes |
| `+3..+6` | 4 | `dwUnitId` | yes (`0x6FCAD642`) | yes |
| `+7..+8` | 2 | `wSkillId` | yes (`0x6FCAD646`) | yes |
| `+9` | 1 | base level | yes (`0x6FCAD64B`) | yes |
| `+0xA` | 1 | bonus level | yes (`0x6FCAD65A`) | no |
| `+0xB` | 1 | — | **never written** (stack residue) | no |

## Observed Residue In Real-DLL Traces

Across all real-DLL play traces in `tests/fixtures/oracle/play/`, `+0xB` is `0x00` in 76 packets
(`nec-curse`, `nec-pb`, `nec-sommon`: skill-level refreshes) and `0x01` in both the 4 packets of
`a5g3-a5q4-nihlathak-personalize` (frames 6, 8, 10, 12: `C2S 0x3B` spending four skill points on
Static Field, call site `0x6FCEDA70`/`0x6FCEDA88`/`0x6FCEDADD`) and the 3 packets of
`a5g2-a5q3-prison-of-ice` (frames 7, 9, 11: `C2S 0x3B` spending skill points on Telekinesis `0x2B`,
Teleport `0x36`, and Frozen Armor `0x28`). The value depends only on what earlier calls left on the
stack, not on any game state carried by the packet.

## Sibling Sweep (`0x6FCAD570..0x6FCAD700` skill packet builders)

- `0x6FCAD570` (`S2C 0x22`, `sub esp, 0xc`): writes `+0`, `+1`, `+3..+6`, `+7..+8`, `+9`, `+0xB`;
  never writes `+2` and `+0xA` (already normalized in `normalizeLockstepPacket`).
- `0x6FCAD5F0` (`S2C 0x21`, this document): never writes `+0xB`.
- `0x6FCAD670` (14-byte builder, `sub esp, 0x10`): stores `+0`, `+1`, `+2..+5`, `+6..+7`, `+8..+9`,
  `+0xA..+0xB`, `+0xC`, `+0xD` (`0x6FCAD6BF..0x6FCAD6F3`) — every byte is written, no residue.

## Oracle Lockstep Comparison Consequence

In `tools/oracle/import-play-recording.ts` (`normalizeLockstepPacket`), for 12-byte `S2C 0x21`
packets the single byte `+0xB` is zeroed on both sides before strict comparison. Bytes `+0..+0xA`
(including the unread-by-client but deterministically written bonus level `+0xA`) remain compared
byte-for-byte. Regression tests: `tests/oracle/k8b/a5g3-kernel-parity-113c.test.ts` and
`tests/oracle/k8b/a5g2-parity-113c.test.ts`.
