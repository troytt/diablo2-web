# D2Game.dll `S2C 0x27` (`NPCInfo`) Uninitialized Stack Padding (`0x6FC68BA0`, `0x6FC54B80`, v1.13c)

## Summary

The 40-byte (`0x28`) `S2C 0x27` (`NPCInfo`) packet carries a header (`unitType`, `dwUnitId`, `bCount`) followed by up to 8 four-byte `D2MessageStrc` entries (`{ u8 nMenu; u8 _pad; u16 wStringId; }`). Multiple `D2Game.dll` builders allocate the 40-byte packet on an uninitialized C stack buffer (`sub esp, 0x50`) and populate only the active fields without zero-filling padding or unused message slots:

- **`D2Game.dll:0x6FC68BA0`** (`HIRELING_LevelUpHirelingAndSyncSkills`, lines `0x6FC68CC9..0x6FC68D02`): writes only `+0` (`0x27`), `+1` (`0x01`), `+2..+5` (`pMerc->dwUnitId`), `+6` (`0x01` count), `+8` (`0x03` action), and `+10..+11` (`0x0D7C` speech ID), leaving **`+7`**, **`+9`**, and **`+12..+39` (28 bytes)** as uninitialized x86 stack residue (e.g., heap pointers and `D2Common.dll` return addresses).
- **`D2Game.dll:0x6FC54B80`** (`QUESTS_SendNpcMessagePacket27`, lines `0x6FC54BA2..0x6FC54BE4`): writes only `+0` (`0x27`), `+1` (`0x02`), `+2..+5` (`dwUnitId`), `+6` (`0x01` count), `+8` (`0x00`), and `+10..+11` (`wStringId`), likewise leaving **`+7`**, **`+9`**, and **`+12..+39`** uninitialized on the stack.

## Disassembly Proof (`samples/d2/D2Game.dll` & `samples/d2/D2Client.dll`)

```asm
; D2Game.dll:0x6FC68CC9..0x6FC68D02 (HIRELING_LevelUpHirelingAndSyncSkills)
; Stack buffer begins at [esp+0x14] after `push ebx; push 0x28`:
6fc68ccc: mov    DWORD PTR [esp+0xe], ecx     ; pkt[+2..+5] = pMerc->dwUnitId
6fc68cd0: push   ebx
6fc68cd1: mov    cl, 0x1
6fc68cd3: mov    BYTE PTR [esp+0x11], cl      ; pkt[+1]     = 0x01 (UNIT_MONSTER)
6fc68cd7: mov    BYTE PTR [esp+0x16], cl      ; pkt[+6]     = 0x01 (bCount = 1)
6fc68cdb: push   0x28                         ; len = 40 bytes
6fc68cee: mov    BYTE PTR [esp+0x14], 0x27    ; pkt[+0]     = 0x27
6fc68cf3: mov    BYTE PTR [esp+0x1c], 0x3     ; pkt[+8]     = 0x03 (slot 0 nMenu)
6fc68cf8: mov    WORD PTR [esp+0x1e], 0xd7c   ; pkt[+10..+11] = 0x0D7C (slot 0 wStringId)
; pkt[+7], pkt[+9], and pkt[+12..+39] are NEVER written before `rep movsd`!
6fc68d00: rep movs DWORD PTR es:[edi], DWORD PTR ds:[esi]
6fc68d02: call   0x6fcaa3e0                   ; D2GAME_NET_SendPacket(pClient, pkt, 0x28)
```

```asm
; D2Game.dll:0x6FC54BA2..0x6FC54BE4 (QUESTS_SendNpcMessagePacket27)
6fc54ba2: mov    BYTE PTR [esp+0x8], 0x27     ; pkt[+0]     = 0x27
6fc54bb1: mov    DWORD PTR [esp+0xa], ecx     ; pkt[+2..+5] = dwUnitId
6fc54bba: mov    WORD PTR [esp+0x12], cx      ; pkt[+10..+11] = wStringId
6fc54bbf: push   0x28
6fc54bd2: mov    BYTE PTR [esp+0xd], 0x2      ; pkt[+1]     = 0x02 (UNIT_OBJECT)
6fc54bd7: mov    BYTE PTR [esp+0x14], 0x0     ; pkt[+8]     = 0x00 (slot 0 nMenu)
6fc54bdc: mov    BYTE PTR [esp+0x12], 0x1     ; pkt[+6]     = 0x01 (bCount = 1)
; pkt[+7], pkt[+9], and pkt[+12..+39] are NEVER written!
6fc54be2: rep movs DWORD PTR es:[edi], DWORD PTR ds:[esi]
6fc54be4: call   0x6fcaa3e0
```

On the client side, `D2Client.dll:0x6FB5D680 -> 0x6FB2DE50` forwards the 40-byte packet to `D2Common.#10619` (`0x6FD8D060`) / `#10485` (`0x6FD8D380`), which clamps `count = min(pkt[6], 8)`, loops strictly `i = 0 .. count - 1`, and reads only `pkt[8 + 4*i]` (`nMenu`) and `pkt[10 + 4*i .. 11 + 4*i]` (`wStringId`); byte `+7`, per-slot alignment padding `+9 + 4*i`, and all unused slots `i >= count` (`+(8 + 4*count)..+39`) are never read.

## Wire Layout (`40` bytes)

| Offset | Size | Field | Written / Read? |
| --- | --- | --- | --- |
| `+0` | 1 | `0x27` opcode | Always written & read |
| `+1` | 1 | `unitType` (`1` monster/NPC, `2` object) | Always written & read |
| `+2..+5` | 4 | `dwUnitId` (`u32LE`) | Always written & read |
| `+6` | 1 | `bCount` (`0..8`) | Always written & read |
| `+7` | 1 | Struct alignment padding | **Never initialized** in `0x6FC68BA0` / `0x6FC54B80`; never read |
| `+8 + 4*i` (`i < bCount`) | 1 | `slot[i].nMenu` | Always written & read |
| `+9 + 4*i` (`i < bCount`) | 1 | `slot[i]` alignment padding | **Never initialized** in `0x6FC68BA0` / `0x6FC54B80`; never read |
| `+10 + 4*i .. +11 + 4*i` (`i < bCount`) | 2 | `slot[i].wStringId` (`u16LE`) | Always written & read |
| `+(8 + 4*bCount) .. +39` | `32 - 4*bCount` | Unused `D2MessageStrc` slots | **Never initialized** in `0x6FC68BA0` / `0x6FC54B80`; never read |

## Oracle Lockstep Comparison Consequence

In `tools/oracle/import-play-recording.ts` (`normalizeLockstepPacket`), for 40-byte `S2C 0x27` packets, only the disassembly-proven uninitialized padding bytes (`+7`, `+9 + 4*i` for `i < count`, and unused tail slots `+(8 + 4*count) .. +39`) are zeroed on both sides before strict comparison. Every semantic byte (`+0..+6` and every active slot's `nMenu` and `wStringId`) remains compared byte-for-byte.
