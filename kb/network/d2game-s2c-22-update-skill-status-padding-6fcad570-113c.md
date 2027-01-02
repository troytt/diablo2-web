# D2Game.dll `0x6FCAD570` (`NET_SendPacket22_UnitSkillAmmoCount`) Uninitialized Bytes `+2` and `+0xA` (v1.13c)

## Summary

`D2Game.dll` `0x6FCAD570` is the sole builder of the 12-byte (`0x0C`) `S2C 0x22`
(`UpdateSkillStatus` / skill quantity) packet in v1.13c. It allocates an uninitialized 12-byte
stack buffer via `sub esp, 0xc`, writes bytes `+0`, `+1`, `+3..+6`, `+7..+8`, `+9`, and `+0xB`,
and never writes bytes `+2` or `+0xA`, causing the real DLL to transmit stack residue in those two
bytes. `D2Client.dll` `0x6FB5C800` (the `0x22` receive handler) reads only `+0xB`, `+3..+6`,
`+7..+8`, and `+9`; it reads neither `+2` nor `+0xA`.

## Disassembly Proof — Builder (`samples/d2/D2Game.dll`)

Register arguments: `esi = pClient`, `al = bUnitType`, `edx = dwUnitId`, `cx = wSkillId`; stack
argument `[esp+0x10]` (after `sub esp, 0xc`) = `bQuantity`. The 12-byte packet buffer is
`[esp+0x0 .. esp+0xB]`.

```asm
6fcad570: sub    esp, 0xc                 ; 12-byte uninitialized stack buffer ([esp+0x0..+0xB])
6fcad573: test   esi, esi                 ; pClient
6fcad575: mov    WORD PTR [esp+0x7], cx   ; packet[+7..+8]  = wSkillId
6fcad57a: mov    cl, BYTE PTR [esp+0x10]  ; bQuantity
6fcad57e: mov    BYTE PTR [esp], 0x22     ; packet[+0]      = 0x22 (opcode)
6fcad582: mov    BYTE PTR [esp+0x1], al   ; packet[+1]      = bUnitType
6fcad586: mov    DWORD PTR [esp+0x3], edx ; packet[+3..+6]  = dwUnitId
6fcad58a: mov    BYTE PTR [esp+0x9], cl   ; packet[+9]      = bQuantity
6fcad58e: jne    0x6fcad5af               ; assert pClient != NULL
...
6fcad5af: mov    ecx, DWORD PTR [esi+0x1a8] ; pClient->pGame
6fcad5b5: movzx  eax, al                  ; dwUnitType
6fcad5b8: call   0x6fd003a0               ; SUNIT_GetServerUnit(pGame, dwUnitType, dwUnitId)
6fcad5bd: test   eax, eax
6fcad5bf: je     0x6fcad5d2
6fcad5c1: push   0x7                      ; STATE_SHRINE_SKILL (7)
6fcad5c3: push   eax                      ; pUnit
6fcad5c4: call   0x6fc2a68e               ; jmp [0x6fd18448] -> D2Common.#10494 STATES_CheckState
6fcad5c9: test   eax, eax
6fcad5cb: mov    BYTE PTR [esp+0xb], 0x1  ; packet[+0xB]    = 1 (unit has state 7)
6fcad5d0: jne    0x6fcad5d7
6fcad5d2: mov    BYTE PTR [esp+0xb], 0x0  ; packet[+0xB]    = 0
6fcad5d7: push   0xc                      ; len = 12        (buffer now at [esp+0x4])
6fcad5d9: lea    edx, [esp+0x4]           ; &packet[0]
6fcad5dd: push   edx
6fcad5de: mov    eax, esi                 ; pClient
6fcad5e0: call   0x6fcaa3e0               ; D2GAME_NET_SendPacket(pClient, pkt, 12)
6fcad5e5: add    esp, 0xc
6fcad5e8: ret    0x4
```

No instruction stores to `packet[+2]` (`[esp+0x2]`) or `packet[+0xA]` (`[esp+0xA]`).

## Exhaustive Caller Sweep (`samples/d2/D2Game.dll`)

An exhaustive scan of `D2Game.dll` `.text` confirms `0x6FCAD57E` (inside `0x6FCAD570`) is the only
store of immediate `0x22` into a stack packet buffer; all **10** `S2C 0x22` send sites call
`0x6FCAD570` directly:

- `0x6FCDF954`, `0x6FCDF97E`, `0x6FCF2C37`, `0x6FCF2C63`, `0x6FCF3261`, `0x6FCF44BF`, `0x6FCF8DA9`,
  `0x6FCF8E3D`, `0x6FCF8E67`, `0x6FCF9E30`.

## Disassembly Proof — Reader (`samples/d2/D2Client.dll`)

```asm
; D2Client.dll:0x6FB5C800 (S2C 0x22 handler, ecx = pPacket)
6fb5c800: push   esi
6fb5c801: mov    esi, ecx
6fb5c803: mov    al, BYTE PTR [esi+0xb]   ; bShrineSkillState (abort if non-zero)
6fb5c806: test   al, al
6fb5c808: jne    0x6fb5c873
6fb5c80a: mov    eax, DWORD PTR [esi+0x3] ; dwUnitId
6fb5c80d: mov    dx, WORD PTR [esi+0x7]   ; wSkillId
6fb5c811: mov    ecx, eax
6fb5c813: and    ecx, 0x7f
6fb5c816: mov    ecx, DWORD PTR [ecx*4+0x6fbba608] ; player unit hash table
...
6fb5c83b: movzx  edx, dx                  ; wSkillId
6fb5c83e: push   0xffffffff
6fb5c840: call   0x6fabc4ea               ; jmp [0x6fb7e690] -> D2Common.#10708 SKILLS_GetSkillById
...
6fb5c868: movzx  edx, BYTE PTR [esi+0x9]  ; bQuantity
6fb5c86c: push   edx
6fb5c86d: push   eax                      ; pSkill
6fb5c86e: call   0x6fabc4e4               ; jmp [0x6fb7e68c] -> D2Common.#10252 SKILLS_SetQuantity
6fb5c873: pop    esi
6fb5c874: ret
```

`0x6FB5C800` reads `+3..+6`, `+7..+8`, `+9`, and `+0xB` only; it never reads `+1`, `+2`, or `+0xA`.

## Wire Layout (`12` bytes)

| Offset | Size | Field | Written by `0x6FCAD570`? | Read by `0x6FB5C800`? |
| --- | ---: | --- | --- | --- |
| `+0` | 1 | `0x22` opcode | yes (`0x6FCAD57E`) | dispatch |
| `+1` | 1 | `bUnitType` | yes (`0x6FCAD582`) | no |
| `+2` | 1 | — | **never written** (stack residue) | **never read** |
| `+3..+6` | 4 | `dwUnitId` | yes (`0x6FCAD586`) | yes (`0x6FB5C80A`) |
| `+7..+8` | 2 | `wSkillId` | yes (`0x6FCAD575`) | yes (`0x6FB5C80D`) |
| `+9` | 1 | `bQuantity` | yes (`0x6FCAD58A`) | yes (`0x6FB5C868`) |
| `+0xA` | 1 | — | **never written** (stack residue) | **never read** |
| `+0xB` | 1 | `bHasState7` | yes (`0x6FCAD5CB`/`0x6FCAD5D2`) | yes (`0x6FB5C803`) |

## Observed Residue In Real-DLL Traces

Across all committed real-DLL play traces in `tests/fixtures/oracle/play/`, `85` `S2C 0x22` packets
are emitted; `56/85` carry non-zero stack residue at `+2` and `85/85` carry non-zero stack residue
at `+0xA`:

- `a2g1-a2q1-radament` F2492: `2200[8e]01000000db0000[8e]00`
- `a2g3-a2q3-tainted-sun` F2844: `2200[8e]01000000db0000[8e]00`
- `a2g5-a2q2-a2q6-true-tomb-duriel-act3` F11: `2200[8b]01000000db0000[8e]00`, `2200[8b]01000000d90000[8e]00`, `2200[00]01000000db0001[8e]00`

## Sibling Sweep (`0x6FCAD570..0x6FCAD700` skill packet builders)

- `0x6FCAD570` (`S2C 0x22`, this document): never writes `+2` and `+0xA`.
- `0x6FCAD5F0` (`S2C 0x21`, see `d2game-s2c-21-update-skill-padding-6fcad5f0-113c.md`): never writes `+0xB`.
- `0x6FCAD670` (14-byte builder, `sub esp, 0x10`): writes every byte `+0..+0xD`, no residue.

## Oracle Lockstep Comparison Consequence

In `tools/oracle/lib/s2c-normalizer.ts` (`normalizeS2cPacket113c`, shared by
`tools/oracle/import-play-recording.ts`, `tools/oracle/lib/trace-diff.ts`, and
`tools/oracle/kern-replay/replay-113c.ts`), for 12-byte (`24`-hex-char) `S2C 0x22` packets only
bytes `+2` (hex chars `4..5`) and `+0xA` (hex chars `20..21`) are zeroed symmetrically on both
sides before strict comparison. All deterministically written bytes (`+0`, `+1`, `+3..+6`, `+7..+8`,
`+9`, `+0xB`) remain compared byte-for-byte. Regression tests:
`tests/oracle/k9/s2c-normalizer-and-lockstep-113c.test.ts` and
`tests/oracle/k8b/a5g2-parity-113c.test.ts`.
