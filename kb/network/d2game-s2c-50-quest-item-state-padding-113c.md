# D2Game.dll `S2C 0x50` (`QuestItemState`) Uninitialized Stack Padding (`0x6FCE1030`, `0x6FC847B0`, `0x6FCE4B10`, `0x6FCDBD20`, `0x6FC78A40`, v1.13c)

## Summary

The 15-byte (`0x0F`) `S2C 0x50` (`QuestItemState`, `D2GSPacketSrv50`) packet carries a 3-byte header
(`u8 opcode = 0x50`, `u16LE wQuestId`) followed by 12 bytes of quest-specific payload (`+3..+14`).
An exhaustive scan of every `S2C 0x50` builder in `D2Game.dll` v1.13c (`6` total builders across
Acts 1–5) shows that only `0x6FC55640` (`wQuestId = 0x0001`) initializes all 15 bytes; the other 5
builders allocate a 15-byte struct on an uninitialized C stack frame and populate only their active
payload fields, transmitting raw x86 stack residue in the trailing bytes:

| `wQuestId` (`+1..+2`) | `D2Game.dll` Builder VA | Bytes Written | Uninitialized Stack Tail | `D2Client.dll:0x6FB12E60` Consumer |
| --- | --- | --- | --- | --- |
| `0x0001` (`1`) | `0x6FC55640` (`QUESTS_SendQuestLogPackets50And52`) @ `0x6FC55832` | `+0..+14` (all 15 bytes) | None | `0x6FB12E97 -> 0x6FACC740` |
| `0x0002` (`2`) | `0x6FCE1030` (`HIRELING_GrantFreeQuestMercenary`, Kashya/Asheara) @ `0x6FCE119D` | `+0` (`0x50`), `+1..+2` (`0x0002`), `+3..+4` (`wHireId`) | **`+5..+14` (10 bytes)** | `0x6FB12E8D`: reads only `WORD PTR [esi+0x3]` (`+3..+4`) |
| `0x0004` (`4`) | `0x6FC847B0` (`ACT1Q4_SendScrollOfInifussOrderPacket50`) @ `0x6FC847FA` | `+0` (`0x50`), `+1..+2` (`0x0004`), `+3..+12` (`5 × u16` stone indices) | **`+13..+14` (2 bytes)** | `0x6FB12EA6 -> 0x6FB2ACC0` (reads 5 stone indices `+3..+12`) |
| `0x000D` (`13`) | `0x6FCE4B10` (`ACT2Q6_SendTrueTombPacket50`) @ `0x6FCE4B38` | `+0` (`0x50`), `+1..+2` (`0x000D`), `+3..+4` (`wTombOffset`) | **`+5..+14` (10 bytes)** | `0x6FB12EA6 -> 0x6FB2ACC0` (does not read `+5..+14`) |
| `0x0017` (`23`) | `0x6FCDBD20` (`ACT4Q3_SendDiabloSealsPacket50`) @ `0x6FCDBD56` | `+0` (`0x50`), `+1..+2` (`0x0017`) | **`+3..+14` (12 bytes)** | `0x6FB12EAE`: calls `0x6FAC4660`, ignores `+3..+14` |
| `0x0024` (`36`) | `0x6FC78A40` (`ACT5Q6_SendPacket50Quest24WordA4`) @ `0x6FC78A68` | `+0` (`0x50`), `+1..+2` (`0x0024`), `+3..+4` (`wA4`) | **`+5..+14` (10 bytes)** | `0x6FB12E7B`: reads only `WORD PTR [esi+0x3]` (`+3..+4`) |

## Disassembly Proof (`samples/d2/D2Game.dll` & `samples/d2/D2Client.dll`)

```asm
; D2Game.dll:0x6FCE119D..0x6FCE11D1 (HIRELING_GrantFreeQuestMercenary, A1Q2 Kashya & A3Q2 Asheara)
; Stack buffer begins at [esp+0x18] (from `sub esp, 0x18` + 4 pushes):
6fce119d: mov    BYTE PTR [esp+0x18], 0x50     ; pkt[+0]     = 0x50
6fce11a2: mov    WORD PTR [esp+0x19], 0x2      ; pkt[+1..+2] = 0x0002
6fce11a9: mov    WORD PTR [esp+0x1b], dx       ; pkt[+3..+4] = wHireId
; pkt[+5..+14] (10 bytes) are NEVER written on the stack!
6fce11cc: push   eax                           ; pClient
6fce11cd: lea    eax, [esp+0x1c]               ; &pkt[0]
6fce11d1: call   0x6fcaabf0                    ; NET_SendPacketBuffer15B(pkt, pClient)
```

```asm
; D2Client.dll:0x6FB12E60..0x6FB12ECE (S2C 0x50 dispatch via 0x6FB5D4B0)
6fb12e63: movzx  eax, WORD PTR [esi+0x1]       ; wQuestId
...
; Case wQuestId == 0x0002 (Free Quest Mercenary):
6fb12e8d: mov    cx, WORD PTR [esi+0x3]        ; reads ONLY pkt[+3..+4] (wHireId)
6fb12e91: pop    esi
6fb12e92: jmp    0x6faf5e50
; Case wQuestId == 0x0017 (Act 4 Q3):
6fb12eae: call   0x6fac4660                    ; ignores pkt[+3..+14]
; Case wQuestId == 0x0024 (Act 5 Q6):
6fb12e7b: movzx  eax, WORD PTR [esi+0x3]       ; reads ONLY pkt[+3..+4] (wA4)
```

## Oracle Lockstep Comparison Consequence

In `tools/oracle/import-play-recording.ts` (`normalizeLockstepPacket`), for 15-byte `S2C 0x50` packets,
only the disassembly-proven uninitialized trailing stack bytes for `wQuestId` `0x0002` (`+5..+14`),
`0x0004` (`+13..+14`), `0x000D` (`+5..+14`), `0x0017` (`+3..+14`), and `0x0024` (`+5..+14`) are
zeroed on both sides before strict byte-for-byte comparison. `wQuestId = 0x0001` and all semantic
fields of every `0x50` packet remain compared byte-for-byte.
