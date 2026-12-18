# Diablo II v1.13c Pandemonium Event & World Event — Binary Ground Truth

Reverse-engineering audit of the shipped Diablo II: Lord of Destruction v1.13c client binaries
and MPQ tables for the **Hell Pandemonium Event** (`L133..L136`, 6 Uber Bosses, Hellfire Torch,
Standard of Heroes) and **World Event** (SoJ counter, `S2C 0x5A` events `0x11`/`0x12`, Diablo Clone
`333`, Annihilus).

**Verified Binaries & Archives**:
- `samples/d2/D2Game.dll` (ImageBase `0x6FC20000`, size `1,138,688` B, SHA-256 prefix `24b293b86f95bea0`)
- `samples/d2/D2Client.dll` (ImageBase `0x6FAB0000`, size `1,093,632` B, SHA-256 prefix `dd8bc6025de92121`)
- `samples/d2/Patch_D2.mpq` (compiled `levels.bin`, `monstats.bin`, `uniqueitems.bin`, `cubemain.bin`, `patchstring.tbl`, and `.txt` sources)

All disassembly listings below are verbatim `objdump -d -M intel` output from the shipped DLLs.

---

## 1. Executive Summary: Live vs. Blizzard-Stripped Boundary

Blizzard intentionally shipped the Pandemonium Event and World Event split across the public
client-side `D2Game.dll` (also used by single-player and local TCP/IP) and private Battle.net
realm-server `D2Game.dll` builds. Consequently, strict 1.13c client-DLL parity preserves the
stripped stubs by default and exercises the live client-DLL systems directly; full Battle.net
rules are strictly opt-in (`enableBattleNetEvents: true`, default `false`).

| Subsystem | VA / Table | Client `D2Game.dll` Status | TS Kernel Port |
| --- | --- | --- | --- |
| Cube op `[1]` Cow Portal (`leg+tbk`) | `0x6FD1A5EC -> 0x6FC92210 -> 0x6FC874A0` | **LIVE** | `k2-w13b1-113c.ts`, `k2-w7b2-113c.ts` |
| Cube op `[2]` Pandemonium Portal (`pk1+pk2+pk3`) | `0x6FD1A5F0 -> 0x6FC90180` | **STRIPPED** (`xor eax,eax; ret`) | `k2-combat-core-w1-113c.ts` |
| Cube op `[3]` Pandemonium Finale (`dhn+bey+mbr`) | `0x6FD1A5F4 -> 0x6FC90170` | **STRIPPED** (`xor eax,eax; ret`) | `k2-combat-core-w1-113c.ts` |
| World Event SoJ counter (`pGame+0x1DCC/+0x1DD0`) | `.text` exhaustive scan | **STRIPPED** (`0` `.text` refs) | Opt-in Layer 3 |
| Portal-opened flags (`pGame+0x1DD4..+0x1DE0`) | `GAME_Init` `0x6FC4C727..0x6FC4C739` | Zero-init only (`1` ref each) | Opt-in Layer 3 |
| `L133..L136` DRLG, `levels.bin`, `LvlMaze`, `LvlPrest` | `Patch_D2.mpq` | **LIVE** | `src/d2kern-113c/tables/`, `src/server/world/` |
| `ROOM_SpawnPresetUnits` `L133..L136` anchor filter + `pGame+0x1DE4` | `0x6FD01430..0x6FD01566` | **Filter LIVE**; boss spawn **STRIPPED** | `room-presets-113c.ts:518` |
| `PORTAL_SpawnLinkedPortalPair` (allows `0x85..0x88` in town for `Obj 60`) | `0x6FCC24C0..0x6FCC2668` | **LIVE** | `k2-w7b3-113c.ts:821` |
| `PORTAL_CreateLinkedDestinationPortal` + `PORTAL_ResolveAndWarp` | `0x6FCC22E0`, `0x6FD01570` | **LIVE** | `k2-w6b5-113c.ts:814`, `k2-w5b7-113c.ts:2273` |
| `Obj 60` OperateFn `15` (`OBJ_OperateFn_TownAndPermanentPortal`) | `0x6FD27BF4 -> 0x6FC8D0F0` | **LIVE** | `k2-w11b1-113c.ts:2186` |
| `Obj 100/377` OperateFn `43` (`OBJ_OperateFn_CowAndSpecialPortal`) | `0x6FD27C64 -> 0x6FC8BB60` | **LIVE** (Duriel's Lair / Guild Portal) | `k2-w11b1-113c.ts:2054` |
| `L136` Town Portal cast suppression | `0x6FCCF4AF..0x6FCCF4BA` | **LIVE** | `k2-w8b2-113c.ts:2000` |
| `L133..L136` warp type `0x0D` | `0x6FC8EA32..0x6FC8EA5B` | **LIVE** | `k2-w13b1-113c.ts:1944` |
| `MONSTER_Create` + `0x6FD0E260` + `0x6FD0E7B0` (all 6 Uber UMod sets) | `0x6FD0EF10`, `0x6FD0E300`, `0x6FD0E7B0` | **LIVE** | `regpop-spawn-113c.ts:4891,4995,5181` |
| UberMephisto (`704`) MonUMod `#30` Conviction `slvl=20` | `0x6FC44DB5..0x6FC44E04` | **LIVE** | `k2-w10b1-113c.ts:336` |
| `gpAiTable[144]` UberIzual `pfnThink` | `0x6FD2F088 -> 0x6FC9E640` | **LIVE** | `k2-w3b8-113c.ts:2427` |
| `gpAiTable[145]` UberBaal `pfnThink` / `pfnIdle` | `0x6FCD6C80` / `0x6FCD78A0` | `think` **STRIPPED** (`ret 4`); `idle` **LIVE** | `k4-quest-replay-113c.ts` |
| `gpAiTable[146]` UberMephisto `pfnThink` / `pfnIdle` | `0x6FC9B4E0` / `0x0` | `think` **STRIPPED** (`ret 4`) | `k4-quest-replay-113c.ts` |
| `gpAiTable[147]` UberDiablo `pfnThink` / `pfnIdle` | `0x6FCC39D0` / `0x6FCC59B0` | `think` **STRIPPED** (`ret 4`); `idle` **LIVE** | `k4-quest-replay-113c.ts` |
| Lilith (`707`, AI 34), UberDuriel (`708`, AI 44), DClone (`333`, AI 51) | `0x6FC9FE60`, `0x6FCA9430`, `0x6FCC9610` | **LIVE** | `k4-quest-replay-113c.ts` |
| `711:demonhole` (`EvilHole`, AI 76) `STATE_UBERMINION (0xB8)` | `0x6FCA79B9..0x6FCA79D7` | **LIVE** | `k2-w4b4-113c.ts:2340` |
| `710:demonspawner` (`MinionSpawner`, AI 121) | `init=0x6FC9B4F0`, `think=0x6FC37BC0` | **LIVE** | `regpop-spawn-113c.ts`, `k4-quest-replay-113c.ts` |
| MonUMod `#22` -> Torch (`cm2 #400`) + Recharge + `[pGame+0x8C]`×`std` | `0x6FC45E60 -> 0x6FD0AA30 -> 0x6FCF2380` | **LIVE** | `k2-w7b1-113c.ts:1275`, `k2-w6b6-113c.ts:2550`, `k2-w5b7-113c.ts:865` |
| Organ TCs (`707->dhn`, `708->bey`, `706->mbr`) & `333->ROP (H)` Annihilus | `TreasureClassEx.txt`, `UniqueItems.txt` | **LIVE** | `k2-real-itemdrop-113c.ts` |
| PMH (`stat 0x75`) exemption for `704..709` | `0x6FCFCE93..0x6FCFCEB0` | **LIVE** | `k2-real-s2c-combat-113c.ts:2979` |
| Block mode (`6`) exemption for `243, 333, 705` | `0x6FCFD0AE..0x6FCFD0C4` | **LIVE** | `k2-real-s2c-combat-113c.ts:9449` |
| Boss-death corruption exemption for `333` | `0x6FD0A880..0x6FD0A887` | **LIVE** | `k2-w6b6-113c.ts` |
| Remnant Uber minion counter (`704,705,709,711,712,731..733`) | `0x6FCD0C60..0x6FCD0CDC` | **LIVE** (unused helper) | Verified in `D2Game.dll` |
| `709` Baal direct-onto-target teleport branch | `0x6FCD814A..0x6FCD8152 -> 0x6FCD834C` | **LIVE** | Verified in `D2Game.dll` |
| `S2C 0x5A` events `0x11` & `0x12` (TBL `0x2AFC`/`0x2AFD`) | `D2Game:0x6FC90BF0`, `D2Client:0x6FB2E5BF` | **LIVE** (client renderer + sender) | `k2-w3b7-113c.ts:3157`, `s2c/chat.ts:61`, `chat-113c.ts:585` |

> **Pre-existing TS Bridge Bug Found During Audit (§10)**: `D2gsKernelBridge113c` links and unlinks
> clients in `pGame+0x88` without incrementing/decrementing `pGame+0x8C` (`nClients`, cf.
> `CLIENTS_AddClientToGame` `0x6FC6AB4A` and detach `0x6FC6BC1B`), causing `0x6FD0AA30` (`@0x6FD0AADF`)
> to drop `0` Standards of Heroes (`std`) unless `pGame+0x8C` is maintained.

---

## 2. Stripped Client-DLL Stubs & `pGame+0x1DCC..+0x1DF0` Scan

### 2.1 Horadric Cube Portal Op Table (`0x6FD1A5E8`)

`cubemain.bin` (`151` records, `0x148` bytes each) compiles special portal output strings into
`outDef.byte[+0x08]` (record offset `+0x54` for Output A, `pOutDef = pCubeTxt + 0x4C`):

- `bin[2]` (`leg + tbk` -> `"Cow Portal"`, `ver=0`, `numIn=2`): `byte@0x54 = 1`
- `bin[148]` (`pk1 + pk2 + pk3` -> `"Pandemonium Portal"`, `ver=100`, `numIn=3`): `byte@0x54 = 2`
- `bin[149]` (`dhn + bey + mbr` -> `"Pandemonium Finale Portal"`, `ver=100`, `numIn=3`): `byte@0x54 = 3`

Raw 4-dword table at `D2Game:0x6FD1A5E8`:
```text
[0] 0x6fd1a5e8 = 0x00000000
[1] 0x6fd1a5ec = 0x6fc92210  ; Cow Portal (LIVE -> calls 0x6fc874a0)
[2] 0x6fd1a5f0 = 0x6fc90180  ; Pandemonium Portal (STRIPPED)
[3] 0x6fd1a5f4 = 0x6fc90170  ; Pandemonium Finale Portal (STRIPPED)
```

Verbatim dispatch (`0x6FC9240C..0x6FC92437`, inside `0x6FC92220`) and targets:
```asm
6fc9240c:	8a 45 08             	mov    al,BYTE PTR [ebp+0x8]
6fc9240f:	84 c0                	test   al,al
6fc92411:	89 74 24 14          	mov    DWORD PTR [esp+0x14],esi
6fc92415:	74 26                	je     0x6fc9243d
6fc92417:	3c 04                	cmp    al,0x4
6fc92419:	73 22                	jae    0x6fc9243d
6fc9241b:	0f b6 c8             	movzx  ecx,al
6fc9241e:	8b 04 8d e8 a5 d1 6f 	mov    eax,DWORD PTR [ecx*4+0x6fd1a5e8]
6fc92425:	85 c0                	test   eax,eax
6fc92427:	74 14                	je     0x6fc9243d
6fc92429:	8b 94 24 2c 01 00 00 	mov    edx,DWORD PTR [esp+0x12c]
6fc92430:	8b 8c 24 28 01 00 00 	mov    ecx,DWORD PTR [esp+0x128]
6fc92437:	ff d0                	call   eax

; [1] Cow Portal (LIVE)
6fc92210:	52                   	push   edx
6fc92211:	51                   	push   ecx
6fc92212:	e8 89 52 ff ff       	call   0x6fc874a0
6fc92217:	c3                   	ret

; [3] Pandemonium Finale Portal (STRIPPED)
6fc90170:	33 c0                	xor    eax,eax
6fc90172:	c3                   	ret

; [2] Pandemonium Portal (STRIPPED)
6fc90180:	33 c0                	xor    eax,eax
6fc90182:	c3                   	ret
```

Because `0x6FC90180` and `0x6FC90170` immediately return `0` (`bHasOutput = 0`), transmuting
`pk1+pk2+pk3` or `dhn+bey+mbr` in the shipped client DLL is a clean no-op that never opens a portal.

### 2.2 Exhaustive `.text` Reference Scan for `pGame+0x1DCC..+0x1DF0`

Scanning the entire disassembled `.text` section of `D2Game.dll` for `\+0x1d(cc|d0|d4|d8|dc|e0|e4|e8|ec|f0)\b`
yields:

```text
+0x1DCC (World Event SoJ counter): 0 hit(s)
+0x1DD0 (World Event state):       0 hit(s)
+0x1DD4 (L133 opened flag):        1 hit(s) -> 0x6fc4c727 (GAME_Init zero-init only)
+0x1DD8 (L134 opened flag):        1 hit(s) -> 0x6fc4c72d (GAME_Init zero-init only)
+0x1DDC (L135 opened flag):        1 hit(s) -> 0x6fc4c733 (GAME_Init zero-init only)
+0x1DE0 (L136 opened flag):        1 hit(s) -> 0x6fc4c739 (GAME_Init zero-init only)
+0x1DE4 (L134 object counter):     3 hit(s) -> 0x6fc4c73f, 0x6fd014ef, 0x6fd014f8
+0x1DE8 (709 UberBaal killed):     3 hit(s) -> 0x6fc4c745, 0x6fd0aa6e, 0x6fd0aaa4
+0x1DEC (705 UberDiablo killed):   3 hit(s) -> 0x6fc4c74b, 0x6fd0aa7a, 0x6fd0aa9a
+0x1DF0 (704 UberMephisto killed): 3 hit(s) -> 0x6fc4c751, 0x6fd0aa86, 0x6fd0aa90
```

*(Note: raw-byte scanning for `e4 1d 00 00` also matches `e8 e4 1d 00 00` — a `call rel32` inside
`0x6FC23C90` — which is not a struct field offset.)*

Verbatim `GAME_Init` zero-initialization (`0x6FC4C727..0x6FC4C756`, `ebp = 0`, `esi = pGame`):
```asm
6fc4c727:	89 ae d4 1d 00 00    	mov    DWORD PTR [esi+0x1dd4],ebp
6fc4c72d:	89 ae d8 1d 00 00    	mov    DWORD PTR [esi+0x1dd8],ebp
6fc4c733:	89 ae dc 1d 00 00    	mov    DWORD PTR [esi+0x1ddc],ebp
6fc4c739:	89 ae e0 1d 00 00    	mov    DWORD PTR [esi+0x1de0],ebp
6fc4c73f:	89 ae e4 1d 00 00    	mov    DWORD PTR [esi+0x1de4],ebp
6fc4c745:	89 ae e8 1d 00 00    	mov    DWORD PTR [esi+0x1de8],ebp
6fc4c74b:	89 ae ec 1d 00 00    	mov    DWORD PTR [esi+0x1dec],ebp
6fc4c751:	89 ae f0 1d 00 00    	mov    DWORD PTR [esi+0x1df0],ebp
```

### 2.3 `ROOM_SpawnPresetUnits` (`0x6FD01430..0x6FD01566`)

Convention: `__usercall(eax = pRoom, ecx = pGame)`, plain `ret`.
`0x6fc2a664` = `D2Common.#10476` (`GetPresetUnits`), `0x6fc2a556` = `D2Common.#10826` (`GetLevelIdFromRoom`),
`0x6fd013b0` = spawn single preset unit (`esi = pPresetUnit`).

**Exact `L133..L136` rules**:
- **Pass 1** (`nType != 1`, `(flags & 1) == 0`):
  - **`L136 (0x88)`** (`0x6FD01486..0x6FD014BA`): suppresses `nType == 2` objects with `classId` in
    `{0x10C (268 wirt's body), 0x1A (26 Gibbet), 0x10D (269 dummy)}`. When `classId == 0x1A`, calls
    `D2Common.#10826(pRoom)` and discards the return value — the compiled remnant of the stripped
    Battle.net Uber Prime Evil spawn call.
  - **`L133 (0x85)`** (`0x6FD014BC..0x6FD014D7`) and **`L135 (0x87)`** (`0x6FD01556..0x6FD01562`,
    which jumps directly to `0x6FD014C4`): suppresses `nType == 2 && classId == 0x18D (397 sparklychest)`
    (Battle.net Lilith / Uber Izual spawn anchor).
  - **`L134 (0x86)`** (`0x6FD014D9..0x6FD01518`): suppresses `nType == 2 && classId == 0x192 (402 Waypoint)`.
    For every other `nType == 2` preset object, increments `u32 [pGame + 0x1DE4]` and suppresses the
    object whose post-increment index equals `((u32 [pGame + 0x7C]) % 3) + 3` (`div ebp`, unsigned —
    value in `{3, 4, 5}`, the Battle.net Uber Duriel spawn anchor).
- **Pass 2** (`0x6FD01528..0x6FD0154E`): if `nLevelId == 0x88 (136)`, skips **all** monster presets
  (`nType == 1`).

Verbatim disassembly (`0x6FD01486..0x6FD01566`):
```asm
6fd01486:	81 fd 88 00 00 00    	cmp    ebp,0x88
6fd0148c:	75 2e                	jne    0x6fd014bc
6fd0148e:	83 f8 02             	cmp    eax,0x2
6fd01491:	75 16                	jne    0x6fd014a9
6fd01493:	8b 46 04             	mov    eax,DWORD PTR [esi+0x4]
6fd01496:	3d 0c 01 00 00       	cmp    eax,0x10c
6fd0149b:	74 11                	je     0x6fd014ae
6fd0149d:	83 f8 1a             	cmp    eax,0x1a
6fd014a0:	74 0c                	je     0x6fd014ae
6fd014a2:	3d 0d 01 00 00       	cmp    eax,0x10d
6fd014a7:	74 05                	je     0x6fd014ae
6fd014a9:	e8 02 ff ff ff       	call   0x6fd013b0
6fd014ae:	83 7e 04 1a          	cmp    DWORD PTR [esi+0x4],0x1a
6fd014b2:	75 65                	jne    0x6fd01519
6fd014b4:	57                   	push   edi
6fd014b5:	e8 9c 90 f2 ff       	call   0x6fc2a556  ; D2Common.dll.#10826
6fd014ba:	eb 5d                	jmp    0x6fd01519
6fd014bc:	81 fd 85 00 00 00    	cmp    ebp,0x85
6fd014c2:	75 15                	jne    0x6fd014d9
6fd014c4:	83 f8 02             	cmp    eax,0x2
6fd014c7:	75 09                	jne    0x6fd014d2
6fd014c9:	81 7e 04 8d 01 00 00 	cmp    DWORD PTR [esi+0x4],0x18d
6fd014d0:	74 47                	je     0x6fd01519
6fd014d2:	e8 d9 fe ff ff       	call   0x6fd013b0
6fd014d7:	eb 40                	jmp    0x6fd01519
6fd014d9:	81 fd 86 00 00 00    	cmp    ebp,0x86
6fd014df:	75 75                	jne    0x6fd01556
6fd014e1:	83 f8 02             	cmp    eax,0x2
6fd014e4:	75 ec                	jne    0x6fd014d2
6fd014e6:	81 7e 04 92 01 00 00 	cmp    DWORD PTR [esi+0x4],0x192
6fd014ed:	74 2a                	je     0x6fd01519
6fd014ef:	8b 83 e4 1d 00 00    	mov    eax,DWORD PTR [ebx+0x1de4]
6fd014f5:	40                   	inc    eax
6fd014f6:	8b c8                	mov    ecx,eax
6fd014f8:	89 83 e4 1d 00 00    	mov    DWORD PTR [ebx+0x1de4],eax
6fd014fe:	8b 43 7c             	mov    eax,DWORD PTR [ebx+0x7c]
6fd01501:	33 d2                	xor    edx,edx
6fd01503:	bd 03 00 00 00       	mov    ebp,0x3
6fd01508:	f7 f5                	div    ebp
6fd0150a:	03 d5                	add    edx,ebp
6fd0150c:	3b ca                	cmp    ecx,edx
6fd0150e:	74 05                	je     0x6fd01515
6fd01510:	e8 9b fe ff ff       	call   0x6fd013b0
6fd01515:	8b 6c 24 10          	mov    ebp,DWORD PTR [esp+0x10]
...
6fd01528:	81 fd 88 00 00 00    	cmp    ebp,0x88
6fd0152e:	8b f0                	mov    esi,eax
6fd01530:	74 1c                	je     0x6fd0154e
...
6fd01556:	81 fd 87 00 00 00    	cmp    ebp,0x87
6fd0155c:	0f 85 70 ff ff ff    	jne    0x6fd014d2
6fd01562:	e9 5d ff ff ff       	jmp    0x6fd014c4
```

### 2.4 `gpAiTable` (`0x6FD2E788`, 16-Byte Stride `{bFlag, pfnInit, pfnThink, pfnIdle}`)

Raw entries read directly from `D2Game.dll` `.data` at `0x6FD2E788 + idx * 0x10`:

| `MonAI` | Table VA | Name / Bosses | `flag` | `pfnInit` | `pfnThink` | `pfnIdle` | Status |
| ---: | --- | --- | ---: | --- | --- | --- | --- |
| `34` | `0x6FD2E9A8` | `Andariel` (`707:uberandariel`) | `1` | `0x0` | `0x6FC9FE60` | `0x0` | **LIVE** |
| `44` | `0x6FD2EA48` | `Duriel` (`708:uberduriel`) | `1` | `0x0` | `0x6FCA9430` | `0x0` | **LIVE** |
| `50` | `0x6FD2EAA8` | `Mephisto` (Act 3) | `1` | `0x0` | `0x6FCA5B60` | `0x0` | **LIVE** |
| `51` | `0x6FD2EAB8` | `Diablo` (`333:diabloclone`) | `1` | `0x0` | `0x6FCC9610` | `0x6FCC59B0` | **LIVE** |
| `76` | `0x6FD2EC48` | `EvilHole` (`711:demonhole`) | `1` | `0x0` | `0x6FCA77B0` | `0x0` | **LIVE** |
| `121` | `0x6FD2EF18` | `MinionSpawner` (`710:demonspawner`) | `1` | `0x6FC9B4F0` | `0x6FC37BC0` | `0x0` | **LIVE** |
| `135` | `0x6FD2EFF8` | `BaalCrab` (Act 5) | `0` | `0x0` | `0x6FCD8610` | `0x6FCD78A0` | **LIVE** |
| `144` | `0x6FD2F088` | `UberIzual` (`706:uberizual`) | `1` | `0x0` | `0x6FC9E640` | `0x0` | **LIVE** |
| `145` | `0x6FD2F098` | `UberBaal` (`709:uberbaal`) | `1` | `0x0` | `0x6FCD6C80` | `0x6FCD78A0` | `think` **STRIPPED**; `idle` **LIVE** |
| `146` | `0x6FD2F0A8` | `UberMephisto` (`704:ubermephisto`) | `1` | `0x0` | `0x6FC9B4E0` | `0x0` | `think` **STRIPPED** |
| `147` | `0x6FD2F0B8` | `UberDiablo` (`705:uberdiablo`) | `1` | `0x0` | `0x6FCC39D0` | `0x6FCC59B0` | `think` **STRIPPED**; `idle` **LIVE** |

*(Correction vs. earlier notes that cited stale 1.10f VAs: in 1.13c, `Andariel` is `0x6FC9FE60`,
`Duriel` is `0x6FCA9430`, `Mephisto` is `0x6FCA5B60`, `Diablo` is `0x6FCC9610`, and `BaalCrab`
is `0x6FCD8610`.)*

Verbatim stripped `pfnThink` stubs and live `pfnIdle` prologues:
```asm
; gpAiTable[145] UberBaal pfnThink (STRIPPED)
6fcd6c80:	c2 04 00             	ret    0x4

; gpAiTable[146] UberMephisto pfnThink (STRIPPED)
6fc9b4e0:	c2 04 00             	ret    0x4

; gpAiTable[147] UberDiablo pfnThink (STRIPPED)
6fcc39d0:	c2 04 00             	ret    0x4

; gpAiTable[145] UberBaal / [135] BaalCrab pfnIdle (LIVE prologue)
6fcd78a0:	83 ec 20             	sub    esp,0x20
6fcd78a3:	53                   	push   ebx
6fcd78a4:	55                   	push   ebp
6fcd78a5:	56                   	push   esi
6fcd78a6:	8b f2                	mov    esi,edx
6fcd78a8:	33 d2                	xor    edx,edx
6fcd78aa:	3b f2                	cmp    esi,edx
6fcd78ac:	57                   	push   edi
6fcd78ad:	8b 7c 24 34          	mov    edi,DWORD PTR [esp+0x34]
6fcd78b1:	8b 1f                	mov    ebx,DWORD PTR [edi]
6fcd78b3:	8b e9                	mov    ebp,ecx

; gpAiTable[147] UberDiablo / [51] Diablo pfnIdle (LIVE prologue)
6fcc59b0:	83 ec 20             	sub    esp,0x20
6fcc59b3:	53                   	push   ebx
6fcc59b4:	55                   	push   ebp
6fcc59b5:	56                   	push   esi
6fcc59b6:	8b f2                	mov    esi,edx
6fcc59b8:	33 d2                	xor    edx,edx
6fcc59ba:	3b f2                	cmp    esi,edx
6fcc59bc:	57                   	push   edi
6fcc59bd:	8b 7c 24 34          	mov    edi,DWORD PTR [esp+0x34]
6fcc59c1:	8b 1f                	mov    ebx,DWORD PTR [edi]
6fcc59c3:	8b e9                	mov    ebp,ecx
```

Verbatim `gpAiTable[144]` **UberIzual `0x6FC9E640`** (LIVE — checks `Skill2` `Chilling Armor`
`aurastate` via `D2Common.#10494`, casts `Skill2` `[edi+0x172]` if absent; checks LoS mask `6`
via `D2Common.#10839`, casts `Skill3` `[edi+0x174]` `MonTeleport` onto target `(x,y)` if blocked;
then uses `Skill1` `Frost Nova` with `aip3..aip6` and melee `A1`/`A2`):
```asm
6fc9e714:	66 8b 80 80 00 00 00 	mov    ax,WORD PTR [eax+0x80]      ; SkillsTxt.wAuraState
6fc9e71b:	66 85 c0             	test   ax,ax
6fc9e71e:	7c 34                	jl     0x6fc9e754
6fc9e720:	0f bf c0             	movsx  eax,ax
6fc9e723:	50                   	push   eax
6fc9e724:	56                   	push   esi
6fc9e725:	e8 64 bf f8 ff       	call   0x6fc2a68e  ; D2Common.dll.#10494 (CheckState)
6fc9e72a:	85 c0                	test   eax,eax
6fc9e72c:	75 22                	jne    0x6fc9e750
6fc9e72e:	0f bf 8f 72 01 00 00 	movsx  ecx,WORD PTR [edi+0x172]    ; MonStats.Skill2 (Chilling Armor)
6fc9e735:	50                   	push   eax
6fc9e736:	50                   	push   eax
6fc9e737:	50                   	push   eax
6fc9e738:	8a 87 81 01 00 00    	mov    al,BYTE PTR [edi+0x181]     ; Sk2mode
6fc9e73e:	51                   	push   ecx
6fc9e73f:	8b ce                	mov    ecx,esi
6fc9e741:	e8 3a 3c 07 00       	call   0x6fd12380                  ; AI_CastSkillAtCoords
...
6fc9e754:	6a 06                	push   0x6                         ; LoS collision mask 6
6fc9e756:	51                   	push   ecx                         ; pTarget
6fc9e757:	56                   	push   esi                         ; pMonster
6fc9e758:	e8 1b c6 f8 ff       	call   0x6fc2ad78  ; D2Common.dll.#10839 (LineOfSight)
6fc9e75d:	85 c0                	test   eax,eax
6fc9e75f:	74 2b                	je     0x6fc9e78c
6fc9e761:	8b 54 24 10          	mov    edx,DWORD PTR [esp+0x10]    ; targetY
6fc9e765:	8b 44 24 14          	mov    eax,DWORD PTR [esp+0x14]    ; targetX
6fc9e769:	0f bf 8f 74 01 00 00 	movsx  ecx,WORD PTR [edi+0x174]    ; MonStats.Skill3 (MonTeleport)
6fc9e770:	52                   	push   edx
6fc9e771:	50                   	push   eax
6fc9e772:	8a 87 82 01 00 00    	mov    al,BYTE PTR [edi+0x182]     ; Sk3mode
6fc9e778:	6a 00                	push   0x0
6fc9e77a:	51                   	push   ecx
6fc9e77b:	8b ce                	mov    ecx,esi
6fc9e77d:	e8 fe 3b 07 00       	call   0x6fd12380                  ; AI_CastSkillAtCoords
```

---

## 3. Live Portal Creation & Traversal Systems

### 3.1 `PORTAL_SpawnLinkedPortalPair` (`D2Game:0x6FCC24C0`) — Exact `__usercall` ABI

Return: `eax = 1` on success, `0` on failure. Callee pops `0x20` bytes (`ret 0x20`). Preserves
`ebx, esi, edi, ebp`; clobbers `eax, ecx, edx`.

| Location (at entry) | After `sub esp,0xc; push ebp; push esi` (`+0x14`) | After `+push ebx; push edi` (`+0x1C`) | Parameter | Notes |
| --- | --- | --- | --- | --- |
| `EAX` | saved in `esi` | — | `D2UnitStrc *pOwnerUnit` | `pPlayer` or `NULL` |
| `[esp+0x04]` | `[esp+0x18]` | `[esp+0x20]` | arg1: `D2GameStrc *pGame` | `0x6fcc25e8: mov ebx,[esp+0x20]` |
| `[esp+0x08]` | `[esp+0x1C]` (`[esp+0x18]` before `push esi`) | `[esp+0x24]` | arg2: `D2RoomStrc *pSourceRoom` | **FogAssert `0xE42`** if `NULL` (`0x6fcc24cf`) |
| `[esp+0x0C]` | `[esp+0x20]` | `[esp+0x28]` | arg3: `int32_t nX` | Loaded at `0x6fcc258e` (`+0x18`: `[esp+0x24]`) |
| `[esp+0x10]` | `[esp+0x24]` | `[esp+0x2C]` | arg4: `int32_t nY` | Loaded at `0x6fcc2593` (`+0x1C`: `[esp+0x2C]`) |
| `[esp+0x14]` | `[esp+0x28]` | `[esp+0x30]` | arg5: `int32_t nDestLevelId` | Town allowlist: `{0x27, 0x85, 0x86, 0x87, 0x88}` |
| `[esp+0x18]` | `[esp+0x2C]` | `[esp+0x34]` | arg6: `D2UnitStrc **ppOutSourcePortal` | Nullable; zeroed at `0x6fcc24f6`, written at `0x6fcc260e` |
| `[esp+0x1C]` | `[esp+0x30]` | `[esp+0x38]` | arg7: `int32_t nPortalClassId` | `0x3C (60)` permanent red portal; `0x3B (59)` blue TP |
| `[esp+0x20]` | `[esp+0x34]` | `[esp+0x3C]` | arg8: `int32_t bDirectCoords` | `0` = `D2Common.#10654` radius `3`, `0x3E01`/`0x0C01` search; `1` = direct coords (loaded at `0x6fcc2588`, `+0x18`: `[esp+0x38]`) |

*(Note: verify stack depth at each load: `sub esp,0xc` (`+0x0C`), `push ebp` (`+0x10`, so `arg2` is
`[esp+0x18]`), `push esi` (`+0x14`, so `arg5=[esp+0x28], arg6=[esp+0x2c], arg7=[esp+0x30]`),
`push ebx` (`+0x18`, so `arg3=[esp+0x24], arg8=[esp+0x38]`), `push edi` (`+0x1C`, so `arg1=[esp+0x20],
arg2=[esp+0x24], arg4=[esp+0x2c], arg5=[esp+0x30], arg6=[esp+0x34], arg7=[esp+0x38]`). Confirmed
identically by both in-DLL callers `0x6FC5BE3C` and `0x6FCCF4C7` below.)*

**CRITICAL Act-Equality Assert (`0x6FCC2565`)**: `D2Common.#10459(nDestLevelId)` MUST equal
`D2Common.#10459(D2Common.#10826(pSourceRoom))`, otherwise `FogAssert` line `0xE5C` terminates the
process (`exit(-1)`). Because `L133..L136` are all `Act = 4` (Act 5), spawning them from town MUST
occur from `L109` (Harrogath, `Act = 4`).

**Town Guard (`0x6FCC24FC..0x6FCC2545`)**: When `pOwnerUnit != NULL` and `D2Common.#10057(pSourceRoom)`
is true (in town), only `nDestLevelId ∈ {0x27 (39 Cow), 0x85 (133), 0x86 (134), 0x87 (135), 0x88 (136)}`
with `nPortalClassId == 0x3C (60)` are permitted; all other requests emit sound `0x18` and return `0`.

Verbatim disassembly of `PORTAL_SpawnLinkedPortalPair` (`0x6FCC24C0..0x6FCC2668`):
```asm
6fcc24c0:	83 ec 0c             	sub    esp,0xc
6fcc24c3:	55                   	push   ebp
6fcc24c4:	8b 6c 24 18          	mov    ebp,DWORD PTR [esp+0x18]    ; arg2: pSourceRoom
6fcc24c8:	85 ed                	test   ebp,ebp
6fcc24ca:	56                   	push   esi
6fcc24cb:	8b f0                	mov    esi,eax                     ; EAX: pOwnerUnit
6fcc24cd:	75 1f                	jne    0x6fcc24ee
6fcc24cf:	68 42 0e 00 00       	push   0xe42                       ; FogAssert line 0xE42
6fcc24d4:	e8 01 7e f6 ff       	call   0x6fc2a2da  ; Fog.dll.#10265
6fcc24d9:	50                   	push   eax
6fcc24da:	68 f9 9f d1 6f       	push   0x6fd19ff9
6fcc24df:	e8 de 7d f6 ff       	call   0x6fc2a2c2  ; Fog.dll.#10024
6fcc24e4:	83 c4 0c             	add    esp,0xc
6fcc24e7:	6a ff                	push   0xffffffff
6fcc24e9:	e8 4e 05 f6 ff       	call   0x6fc22a3c
6fcc24ee:	8b 44 24 2c          	mov    eax,DWORD PTR [esp+0x2c]    ; arg6: ppOutSourcePortal
6fcc24f2:	85 c0                	test   eax,eax
6fcc24f4:	74 06                	je     0x6fcc24fc
6fcc24f6:	c7 00 00 00 00 00    	mov    DWORD PTR [eax],0x0
6fcc24fc:	85 f6                	test   esi,esi
6fcc24fe:	74 48                	je     0x6fcc2548
6fcc2500:	55                   	push   ebp
6fcc2501:	e8 02 83 f6 ff       	call   0x6fc2a808  ; D2Common.dll.#10057 (IsRoomInTown)
6fcc2506:	85 c0                	test   eax,eax
6fcc2508:	74 3e                	je     0x6fcc2548
6fcc250a:	8b 44 24 28          	mov    eax,DWORD PTR [esp+0x28]    ; arg5: nDestLevelId
6fcc250e:	83 f8 27             	cmp    eax,0x27                    ; L39 Secret Cow Level
6fcc2511:	74 1c                	je     0x6fcc252f
6fcc2513:	3d 88 00 00 00       	cmp    eax,0x88                    ; L136 Uber Tristram
6fcc2518:	74 15                	je     0x6fcc252f
6fcc251a:	3d 85 00 00 00       	cmp    eax,0x85                    ; L133 Matron's Den
6fcc251f:	74 0e                	je     0x6fcc252f
6fcc2521:	3d 86 00 00 00       	cmp    eax,0x86                    ; L134 Forgotten Sands
6fcc2526:	74 07                	je     0x6fcc252f
6fcc2528:	3d 87 00 00 00       	cmp    eax,0x87                    ; L135 Furnace of Pain
6fcc252d:	75 07                	jne    0x6fcc2536
6fcc252f:	83 7c 24 30 3c       	cmp    DWORD PTR [esp+0x30],0x3c   ; arg7 == Obj 60
6fcc2534:	74 16                	je     0x6fcc254c
6fcc2536:	56                   	push   esi
6fcc2537:	6a 18                	push   0x18
6fcc2539:	e8 92 da 03 00       	call   0x6fcfffd0
6fcc253e:	5e                   	pop    esi
6fcc253f:	33 c0                	xor    eax,eax
6fcc2541:	5d                   	pop    ebp
6fcc2542:	83 c4 0c             	add    esp,0xc
6fcc2545:	c2 20 00             	ret    0x20
6fcc2548:	8b 44 24 28          	mov    eax,DWORD PTR [esp+0x28]
6fcc254c:	53                   	push   ebx
6fcc254d:	50                   	push   eax
6fcc254e:	e8 1b 80 f6 ff       	call   0x6fc2a56e  ; D2Common.dll.#10459 (GetActNoFromLevelId)
6fcc2553:	55                   	push   ebp
6fcc2554:	8a d8                	mov    bl,al
6fcc2556:	e8 fb 7f f6 ff       	call   0x6fc2a556  ; D2Common.dll.#10826 (GetLevelIdFromRoom)
6fcc255b:	50                   	push   eax
6fcc255c:	89 44 24 10          	mov    DWORD PTR [esp+0x10],eax
6fcc2560:	e8 09 80 f6 ff       	call   0x6fc2a56e  ; D2Common.dll.#10459 (GetActNoFromLevelId)
6fcc2565:	3a d8                	cmp    bl,al                       ; Act-equality check!
6fcc2567:	74 1f                	je     0x6fcc2588
6fcc2569:	68 5c 0e 00 00       	push   0xe5c                       ; FogAssert line 0xE5C
...
6fcc2588:	8b 44 24 38          	mov    eax,DWORD PTR [esp+0x38]    ; arg8: bDirectCoords
6fcc258c:	85 c0                	test   eax,eax
6fcc258e:	8b 5c 24 24          	mov    ebx,DWORD PTR [esp+0x24]    ; arg3: nX
6fcc2592:	57                   	push   edi
6fcc2593:	8b 7c 24 2c          	mov    edi,DWORD PTR [esp+0x2c]    ; arg4: nY
6fcc2597:	89 5c 24 14          	mov    DWORD PTR [esp+0x14],ebx
6fcc259b:	89 7c 24 18          	mov    DWORD PTR [esp+0x18],edi
6fcc259f:	75 34                	jne    0x6fcc25d5
6fcc25a1:	6a 00                	push   0x0
6fcc25a3:	68 01 0c 00 00       	push   0xc01
6fcc25a8:	68 01 3e 00 00       	push   0x3e01
6fcc25ad:	6a 03                	push   0x3
6fcc25af:	8d 44 24 24          	lea    eax,[esp+0x24]
6fcc25b3:	50                   	push   eax
6fcc25b4:	8b c8                	mov    ecx,eax
6fcc25b6:	51                   	push   ecx
6fcc25b7:	55                   	push   ebp
6fcc25b8:	e8 db 88 f6 ff       	call   0x6fc2ae98  ; D2Common.dll.#10654 (FindFreeTile)
...
6fcc25e8:	8b 5c 24 20          	mov    ebx,DWORD PTR [esp+0x20]    ; arg1: pGame
6fcc25ec:	8b 54 24 38          	mov    edx,DWORD PTR [esp+0x38]    ; arg7: nPortalClassId
6fcc25f0:	6a 00                	push   0x0
6fcc25f2:	6a 01                	push   0x1
6fcc25f4:	6a 01                	push   0x1
6fcc25f6:	57                   	push   edi
6fcc25f7:	53                   	push   ebx
6fcc25f8:	55                   	push   ebp
6fcc25f9:	56                   	push   esi
6fcc25fa:	b9 02 00 00 00       	mov    ecx,0x2                     ; UNIT_OBJECT
6fcc25ff:	e8 8c f7 03 00       	call   0x6fd01d90                  ; SUNIT_AllocUnitData
6fcc2604:	8b f0                	mov    esi,eax
6fcc2606:	8b 44 24 34          	mov    eax,DWORD PTR [esp+0x34]    ; arg6: ppOutSourcePortal
6fcc260a:	85 c0                	test   eax,eax
6fcc260c:	74 02                	je     0x6fcc2610
6fcc260e:	89 30                	mov    DWORD PTR [eax],esi
6fcc2610:	6a 01                	push   0x1
6fcc2612:	56                   	push   esi
6fcc2613:	e8 8a 7e f6 ff       	call   0x6fc2a4a2  ; D2Common.dll.#11090 (ChangeAnimMode=1)
6fcc2618:	8b 54 24 10          	mov    edx,DWORD PTR [esp+0x10]    ; srcLevelId
6fcc261c:	8b 44 24 30          	mov    eax,DWORD PTR [esp+0x30]    ; arg5: nDestLevelId
6fcc2620:	52                   	push   edx
6fcc2621:	50                   	push   eax
6fcc2622:	56                   	push   esi
6fcc2623:	53                   	push   ebx
6fcc2624:	e8 b7 fc ff ff       	call   0x6fcc22e0                  ; PORTAL_CreateLinkedDestinationPortal (ret 0x10)
...
6fcc265f:	b8 01 00 00 00       	mov    eax,0x1
6fcc2664:	5d                   	pop    ebp
6fcc2665:	83 c4 0c             	add    esp,0xc
6fcc2668:	c2 20 00             	ret    0x20
```

Confirmed by two verbatim in-DLL callers (`0x6FC5BE3C` permanent red portal `0x3C` with `bDirectCoords=1`,
and `0x6FCCF4AF..0x6FCCF4ED` Town Portal skill showing both the **`L136` TP block** and `0x3B` call):
```asm
; Caller 1: red portal 0x3C, bDirectCoords=1
6fc5be3c:	6a 01                	push   0x1                         ; arg8: bDirectCoords
6fc5be3e:	6a 3c                	push   0x3c                        ; arg7: Obj 60
6fc5be40:	6a 00                	push   0x0                         ; arg6: ppOut=NULL
6fc5be42:	51                   	push   ecx                         ; arg5: nDestLevelId
6fc5be43:	57                   	push   edi                         ; arg4: nY
6fc5be44:	50                   	push   eax                         ; arg3: nX
6fc5be45:	56                   	push   esi
6fc5be46:	e8 2d e6 fc ff       	call   0x6fc2a478  ; D2Common.dll.#10331 (GetRoom)
6fc5be4b:	50                   	push   eax                         ; arg2: pSourceRoom
6fc5be4c:	55                   	push   ebp                         ; arg1: pGame
6fc5be4d:	8b c3                	mov    eax,ebx                     ; EAX: pOwnerUnit
6fc5be4f:	e8 6c 66 06 00       	call   0x6fcc24c0

; Caller 2 (0x6FCCF450): L136 TP cast block + blue TP 0x3B call
6fccf4af:	56                   	push   esi
6fccf4b0:	e8 a1 b0 f5 ff       	call   0x6fc2a556  ; D2Common.dll.#10826 (GetLevelIdFromRoom)
6fccf4b5:	3d 88 00 00 00       	cmp    eax,0x88                    ; L136 Uber Tristram
6fccf4ba:	0f 84 ec 00 00 00    	je     0x6fccf5ac                  ; refuse Town Portal!
6fccf4c0:	8b c7                	mov    eax,edi
6fccf4c2:	e8 29 92 f8 ff       	call   0x6fc586f0
6fccf4c7:	6a 00                	push   0x0                         ; arg8: bDirectCoords=0
6fccf4c9:	6a 3b                	push   0x3b                        ; arg7: Obj 59
6fccf4cb:	8d 4c 24 18          	lea    ecx,[esp+0x18]
6fccf4cf:	51                   	push   ecx                         ; arg6: &pOutPortal
6fccf4d0:	55                   	push   ebp                         ; arg5: townLevelId
...
6fccf4e0:	50                   	push   eax                         ; arg4: nY
...
6fccf4e8:	50                   	push   eax                         ; arg3: nX
6fccf4e9:	56                   	push   esi                         ; arg2: pSourceRoom
6fccf4ea:	53                   	push   ebx                         ; arg1: pGame
6fccf4eb:	8b c7                	mov    eax,edi                     ; EAX: pPlayer
6fccf4ed:	e8 ce 2f ff ff       	call   0x6fcc24c0
```

**Note on `pSrcPortal->pObjData+0x04`**: `Objects.txt` gives `Obj 60` `InitFn = 12`, which defaults
`pObjData+0x04` to `0x79 (121, Nihlathak's Temple)` when created in `L109`. `0x6FCC24C0` does **not**
overwrite `pSrcPortal->pObjData+0x04` (while `0x6FCC22E0` @ `0x6FCC2470` writes `srcLevel` to
`pDestPortal->pObjData+0x04`, then links the pair via `0x6FCFFDC0` setting `pObjData+0x18/+0x1C`
and `pUnit+0x94/+0x98`). When a player enters the portal, `PORTAL_ResolveAndWarp` (`0x6FD01570`)
only reads `pObjData+0x04` to look up `nAct = D2Common.#10459(...)` — both `121` and `133..136` are
Act `4` — and then locates the exact destination room/portal via `(pObjData+0x18, pObjData+0x1C)`
and `(pUnit+0x94, pUnit+0x98)`:
```asm
6fd01598:	8b 45 14             	mov    eax,DWORD PTR [ebp+0x14]    ; pObjData
6fd0159b:	0f b6 48 04          	movzx  ecx,BYTE PTR [eax+0x4]      ; byte portalLevelId
6fd015a2:	51                   	push   ecx
6fd015a3:	e8 c6 8f f2 ff       	call   0x6fc2a56e  ; D2Common.dll.#10459 (GetActNo)
...
6fd015b2:	8b 78 1c             	mov    edi,DWORD PTR [eax+0x1c]    ; destY
6fd015b5:	8b 58 18             	mov    ebx,DWORD PTR [eax+0x18]    ; destX
6fd015b8:	8b 84 b2 bc 00 00 00 	mov    eax,DWORD PTR [edx+esi*4+0xbc] ; pGame->pAct[nAct]
...
6fd015ed:	8b 95 98 00 00 00    	mov    edx,DWORD PTR [ebp+0x98]    ; partner GUID
6fd015f3:	8b 85 94 00 00 00    	mov    eax,DWORD PTR [ebp+0x94]    ; partner type
6fd015f9:	8b cf                	mov    ecx,edi
6fd015fb:	e8 a0 ed ff ff       	call   0x6fd003a0                  ; SUNIT_GetServerUnit
```
*(In Battle.net / Layer 3, setting `pSrcPortal->pObjData+0x04 = nDestLevelId` after `0x6FCC24C0`
gives the client hover tooltip the exact level name — `Matron's Den`, `Forgotten Sands`, `Furnace
of Pain`, `Tristram` — whereas raw `0x6FCC24C0` leaves it at `0x79` in both the real DLL and TS kernel.)*

### 3.2 Object OperateFn Table (`0x6FD27BB8`): `0x6FC8D0F0` (Op 15) vs. `0x6FC8BB60` (Op 43)

Raw table entries:
```text
[15] 0x6fd27bf4 = 0x6fc8d0f0  ; Obj 59 (Town portal) & Obj 60 (Permanent town portal)
[43] 0x6fd27c64 = 0x6fc8bb60  ; Obj 100 (Duriel's Lair) & Obj 377 (Guild Portal)
```

Pandemonium portals are `Obj 60` (`InitFn=12, OperateFn=15`), so clicking them invokes
**`0x6FC8D0F0`** (`OBJ_OperateFn_TownAndPermanentPortal`), NOT `0x6FC8BB60` (which is named
`OBJ_OperateFn_CowAndSpecialPortal` in older notes/code, but disassembles to `OperateFn = 43`
handling only `0x64 -> L0x49 (73 Duriel's Lair)` and `0x179 -> pObjData+0x04`):
```asm
; 0x6FC8BB60 (OperateFn 43 — Duriel's Lair / Guild Portal)
6fc8bbb8:	8b 48 04             	mov    ecx,DWORD PTR [eax+0x4]
6fc8bbbb:	83 f9 64             	cmp    ecx,0x64
6fc8bbbe:	74 11                	je     0x6fc8bbd1
6fc8bbc0:	81 f9 79 01 00 00    	cmp    ecx,0x179
6fc8bbc6:	75 0e                	jne    0x6fc8bbd6
6fc8bbc8:	8b 40 14             	mov    eax,DWORD PTR [eax+0x14]
6fc8bbcb:	0f b6 78 04          	movzx  edi,BYTE PTR [eax+0x4]
6fc8bbcf:	eb 05                	jmp    0x6fc8bbd6
6fc8bbd1:	bf 49 00 00 00       	mov    edi,0x49

; 0x6FC8D0F0 (OperateFn 15 — Obj 59 / Obj 60 entry checks: alive, empty cursor, no trade, hostility, 5000ms cooldown)
6fc8d0f0:	83 ec 10             	sub    esp,0x10
6fc8d0f3:	56                   	push   esi
6fc8d0f4:	57                   	push   edi
6fc8d0f5:	8b f9                	mov    edi,ecx                     ; pOperateArgs
6fc8d0f7:	8b 77 08             	mov    esi,DWORD PTR [edi+0x8]     ; pPlayerUnit
...
6fc8d1a9:	81 c6 88 13 00 00    	add    esi,0x1388                  ; 5000ms hostility/WP cooldown
```

---

## 4. Live `MONSTER_Create` (`D2Game:0x6FD0EF10`) — Exact `__fastcall` Layout

Signature: `D2UnitStrc * __fastcall MONSTER_Create(D2MonsterCreateStrc *ecx /* pArgs */)` (plain `ret`).
Returns allocated `D2UnitStrc *` (or `NULL` on failure; returns `(D2UnitStrc *)1` if probe-only `wFlags & 0x01`).

### 4.1 Byte-for-Byte `D2MonsterCreateStrc` (`0x28` = 40 bytes)

| Offset | Size | Type | Field | Verified Disassembly Reference |
| --- | ---: | --- | --- | --- |
| `+0x00` | 4 | `D2GameStrc *` | `pGame` | `0x6fd0f35b: mov edx,[esi]` |
| `+0x04` | 4 | `D2RoomStrc *` | `pRoom` | `0x6fd0ef77: mov ebp,[esi+0x4]` |
| `+0x08` | 4 | `D2RoomCoordListStrc *` | `pRoomCoordList` | `0x6fd0efae: mov eax,[esi+0x8]` (`NULL` -> `D2Common.#10561` room rect) |
| `+0x0C` | 4 | `int32_t` | `nClassId` | `0x6fd0ef1a: mov eax,[esi+0xc]` (`0..733`, bounds-checked against `sgptDataTables+0xA80`) |
| `+0x10` | 4 | `int32_t` | `nMode` | `0x6fd0f357: mov ecx,[esi+0x10]` (`1` = `MONMODE_NEUTRAL`) |
| `+0x14` | 4 | `int32_t` | `dwData` | `0x6fd0f354: mov edx,[esi+0x14]` (`0`) |
| `+0x18` | 4 | `int32_t` | `nX` | `0x6fd0f0d7: mov ebp,[esi+0x18]` (subtile X) |
| `+0x1C` | 4 | `int32_t` | `nY` | `0x6fd0f0da: mov ebx,[esi+0x1c]` (subtile Y) |
| `+0x20` | 4 | `int32_t` | `nMaxRadius` | `0x6fd0f04f..0x6fd0f06b`: **`< 0` => exact tile `r=0`; `>= 1` => `r = 3, 6, ..., 3*nMaxRadius`; `0` ALWAYS FAILS!** |
| `+0x24` | 2 | `uint16_t` | `wFlags` | `0x6fd0ef72: mov dx,WORD PTR [esi+0x24]` (bitfield below) |
| `+0x26` | 2 | `uint16_t` | `_pad` | `0` |

**`wFlags` bitfield**:
- `0x01` (`0x6fd0f342`): probe-only (returns `1` without allocating unit)
- `0x02` (`0x6fd0f3fe`): skip `0x6FD0E260` (`MONSTER_InitSpecialClassEvents`)
- `0x08` (`0x6fd0f38a`): skip `MONREG` active-count increment (`0x6FCEA5B0`)
- `0x20` (`0x6fd0f34a`): pass `allocFlags = 3` instead of `1` to `SUNIT_AllocUnitData` (`0x6FD01D90`)
- `0x40` (`0x6fd0f413`): skip `0x6FD0E480` (party minion spawn)
- `0x80` (`0x6fd0f2db: test cl,cl; js`): ignore collision mask check (`D2Common.#10573`)

**CRITICAL `nMaxRadius` pitfall** (`0x6FD0F04F..0x6FD0F0C3`): Passing `nMaxRadius = 0` takes `jge 0x6fd0f060`,
setting `rStart = 3` and `rMax = 3 * 0 = 0`, which immediately fails `cmp [esp+0x10], ecx; jg 0x6fd0f42d`
and returns `NULL`! Always pass `-1` (exact tile `r=0`) or `>= 1` (e.g. `4` -> search rings `3, 6, 9, 12`).

Verbatim disassembly (`0x6FD0F04F..0x6FD0F0C8` and `0x6FD0F3F0..0x6FD0F42C`):
```asm
6fd0f04f:	8b 46 20             	mov    eax,DWORD PTR [esi+0x20]    ; nMaxRadius
6fd0f052:	3b c3                	cmp    eax,ebx                     ; ebx = 0
6fd0f054:	7d 0a                	jge    0x6fd0f060
6fd0f056:	89 5c 24 10          	mov    DWORD PTR [esp+0x10],ebx    ; r = 0
6fd0f05a:	89 5c 24 38          	mov    DWORD PTR [esp+0x38],ebx    ; rMax = 0
6fd0f05e:	eb 0f                	jmp    0x6fd0f06f
6fd0f060:	8d 0c 40             	lea    ecx,[eax+eax*2]             ; rMax = 3 * nMaxRadius
6fd0f063:	c7 44 24 10 03 00 00 	mov    DWORD PTR [esp+0x10],0x3    ; r = 3
6fd0f06a:	00 
6fd0f06b:	89 4c 24 38          	mov    DWORD PTR [esp+0x38],ecx
...
6fd0f0bb:	8b 4c 24 38          	mov    ecx,DWORD PTR [esp+0x38]
6fd0f0bf:	39 4c 24 10          	cmp    DWORD PTR [esp+0x10],ecx
6fd0f0c3:	0f 8f 64 03 00 00    	jg     0x6fd0f42d                  ; return NULL!
...
; Post-allocation hooks (0x6FD0F3FA..0x6FD0F42C)
6fd0f3fa:	8a 5c 24 3c          	mov    bl,BYTE PTR [esp+0x3c]      ; low byte of wFlags
6fd0f3fe:	f6 c3 02             	test   bl,0x2
6fd0f401:	75 07                	jne    0x6fd0f40a
6fd0f403:	8b c6                	mov    eax,esi
6fd0f405:	e8 56 ee ff ff       	call   0x6fd0e260                  ; MONSTER_InitSpecialClassEvents
6fd0f40a:	8b cf                	mov    ecx,edi                     ; pMonster
6fd0f40c:	8b c6                	mov    eax,esi                     ; pArgs
6fd0f40e:	e8 9d f3 ff ff       	call   0x6fd0e7b0                  ; MONSTER_PostSpawnQuestAndSpecialInit
6fd0f413:	f6 c3 40             	test   bl,0x40
6fd0f416:	75 08                	jne    0x6fd0f420
6fd0f418:	57                   	push   edi
6fd0f419:	8b c6                	mov    eax,esi
6fd0f41b:	e8 60 f0 ff ff       	call   0x6fd0e480                  ; MONSTER_SpawnPartyMinions
6fd0f420:	5d                   	pop    ebp
6fd0f421:	8b c7                	mov    eax,edi                     ; return pMonster
6fd0f423:	5f                   	pop    edi
6fd0f424:	5e                   	pop    esi
6fd0f425:	5b                   	pop    ebx
6fd0f426:	81 c4 94 00 00 00    	add    esp,0x94
6fd0f42c:	c3                   	ret
```

---

## 5. Post-Spawn Boss UMods & UberMephisto Conviction (`0x6FD0E260`, `0x6FD0E7B0`, `0x6FC44CD0`)

Both `MONSTER_InitSpecialClassEvents` (`0x6FD0E260`) and `MONSTER_PostSpawnQuestAndSpecialInit`
(`0x6FD0E7B0`) switch on `MonStats.wBaseId` (`[pRec+0x02]`), then check exact `nClassId` (`ecx`),
and call `MONUMOD_ApplyMod` (`0x6FC432B0`, `ebx = umodId`, `esi = pGame`, `push pUnit; push bFlag`).

| ClassId | Id | `wBaseId` | From `0x6FD0E260` | From `0x6FD0E7B0` | Complete UMod List (in application order) |
| ---: | --- | ---: | --- | --- | --- |
| `704 (0x2C0)` | `ubermephisto` | `242 (0xF2)` | — | `0x6FD0E9A7 -> 0x6FD0EC84` | **`[22 (questcomplete), 30 (aura -> Conviction slvl 20), 17 (lightning), 8 (resist), 6 (fast)]`** |
| `705 (0x2C1)` | `uberdiablo` | `243 (0xF3)` | — | `0x6FD0E91F -> 0x6FD0EC89` | **`[22 (questcomplete), 8 (resist), 6 (fast)]`** |
| `706 (0x2C2)` | `uberizual` | `256 (0x100)` | — | `0x6FD0EA33 -> 0x6FD0EA81` | **`[6 (fast), 18 (cold)]`** |
| `707 (0x2C3)` | `uberandariel` | `156 (0x9C)` | — | `0x6FD0E9CD -> 0x6FD0EA08` | **`[23 (poisonhit), 6 (fast), 29 (multishot)]`** |
| `708 (0x2C4)` | `uberduriel` | `211 (0xD3)` | `0x6FD0E325`: `[11, 22]` | `0x6FD0E82B -> 0x6FD0E88A`: `[6, 18]` | **`[11 (durieldead), 22 (questcomplete), 6 (fast), 18 (cold)]`** |
| `709 (0x2C5)` | `uberbaal` | `544 (0x220)` | — | `0x6FD0EC13 -> 0x6FD0EC70` | **`[22 (questcomplete), 18 (cold), 8 (resist), 6 (fast)]`** |
| `333 (0x14D)` | `diabloclone` | `243 (0xF3)` | — | `0x6FD0E91F` (not `0x2C1`) | **`[22 (questcomplete)]`** + attaches quest `0x17` (A4Q3) |

Verbatim `0x6FD0E300..0x6FD0E341` (Duriel base `0xD3` adds `#11` and `#22` — note `708` shares base `0xD3`!):
```asm
6fd0e300:	3d d3 00 00 00       	cmp    eax,0xd3
6fd0e305:	74 1e                	je     0x6fd0e325
...
6fd0e325:	6a 00                	push   0x0
6fd0e327:	57                   	push   edi
6fd0e328:	bb 0b 00 00 00       	mov    ebx,0xb                     ; UMod 11 (durieldead)
6fd0e32d:	e8 7e 4f f3 ff       	call   0x6fc432b0
6fd0e332:	6a 01                	push   0x1
6fd0e334:	bb 16 00 00 00       	mov    ebx,0x16                    ; UMod 22 (questcomplete)
6fd0e339:	57                   	push   edi
6fd0e33a:	e8 71 4f f3 ff       	call   0x6fc432b0
```

Verbatim `0x6FD0E82B..0x6FD0ECAE` Uber branches:
```asm
; 708 (0x2C4) uberduriel: UMods 0x06, 0x12
6fd0e82b:	81 f9 c4 02 00 00    	cmp    ecx,0x2c4
6fd0e831:	74 57                	je     0x6fd0e88a
...
6fd0e88a:	6a 01                	push   0x1
6fd0e88c:	57                   	push   edi
6fd0e88d:	bb 06 00 00 00       	mov    ebx,0x6
6fd0e892:	8b f5                	mov    esi,ebp
6fd0e894:	e8 17 4a f3 ff       	call   0x6fc432b0
6fd0e899:	6a 01                	push   0x1
6fd0e89b:	bb 12 00 00 00       	mov    ebx,0x12
6fd0e8a0:	57                   	push   edi
6fd0e8a1:	e8 0a 4a f3 ff       	call   0x6fc432b0

; 705 (0x2C1) uberdiablo: UMod 0x16 then tail-jump to 0x6fd0ec89 (+ 0x08, 0x06)
6fd0e91f:	81 f9 c1 02 00 00    	cmp    ecx,0x2c1
6fd0e925:	6a 01                	push   0x1
6fd0e927:	8b f5                	mov    esi,ebp
6fd0e929:	bb 16 00 00 00       	mov    ebx,0x16
6fd0e92e:	57                   	push   edi
6fd0e92f:	0f 84 54 03 00 00    	je     0x6fd0ec89

; 704 (0x2C0) ubermephisto: UMods 0x16, 0x1E, 0x11 then tail-jump to 0x6fd0ec84 (+ 0x08, 0x06)
6fd0e968:	81 f9 c0 02 00 00    	cmp    ecx,0x2c0
6fd0e96e:	74 37                	je     0x6fd0e9a7
...
6fd0e9a7:	6a 01                	push   0x1
6fd0e9a9:	57                   	push   edi
6fd0e9aa:	bb 16 00 00 00       	mov    ebx,0x16
6fd0e9af:	8b f5                	mov    esi,ebp
6fd0e9b1:	e8 fa 48 f3 ff       	call   0x6fc432b0
6fd0e9b6:	6a 01                	push   0x1
6fd0e9b8:	57                   	push   edi
6fd0e9b9:	bb 1e 00 00 00       	mov    ebx,0x1e
6fd0e9be:	e8 ed 48 f3 ff       	call   0x6fc432b0
6fd0e9c3:	bb 11 00 00 00       	mov    ebx,0x11
6fd0e9c8:	e9 b7 02 00 00       	jmp    0x6fd0ec84

; 707 (0x2C3) uberandariel (Lilith): UMods 0x17, 0x06, 0x1D
6fd0e9cd:	81 f9 c3 02 00 00    	cmp    ecx,0x2c3
6fd0e9d3:	6a 01                	push   0x1
6fd0e9d5:	8b f5                	mov    esi,ebp
6fd0e9d7:	57                   	push   edi
6fd0e9d8:	74 2e                	je     0x6fd0ea08
...
6fd0ea08:	bb 17 00 00 00       	mov    ebx,0x17
6fd0ea0d:	e8 9e 48 f3 ff       	call   0x6fc432b0
6fd0ea12:	6a 01                	push   0x1
6fd0ea14:	57                   	push   edi
6fd0ea15:	bb 06 00 00 00       	mov    ebx,0x6
6fd0ea1a:	8b f5                	mov    esi,ebp
6fd0ea1c:	e8 8f 48 f3 ff       	call   0x6fc432b0
6fd0ea21:	6a 01                	push   0x1
6fd0ea23:	bb 1d 00 00 00       	mov    ebx,0x1d
6fd0ea28:	57                   	push   edi
6fd0ea29:	e8 82 48 f3 ff       	call   0x6fc432b0

; 706 (0x2C2) uberizual: UMods 0x06, 0x12
6fd0ea33:	81 f9 c2 02 00 00    	cmp    ecx,0x2c2
6fd0ea39:	6a 01                	push   0x1
6fd0ea3b:	8b f5                	mov    esi,ebp
6fd0ea3d:	57                   	push   edi
6fd0ea3e:	74 41                	je     0x6fd0ea81
...
6fd0ea81:	bb 06 00 00 00       	mov    ebx,0x6
6fd0ea86:	e8 25 48 f3 ff       	call   0x6fc432b0
6fd0ea8b:	6a 01                	push   0x1
6fd0ea8d:	bb 12 00 00 00       	mov    ebx,0x12
6fd0ea92:	8b f5                	mov    esi,ebp
6fd0ea94:	57                   	push   edi
6fd0ea95:	e8 16 48 f3 ff       	call   0x6fc432b0

; 709 (0x2C5) uberbaal: UMods 0x16, 0x12, 0x08, 0x06 (shared tail for 704 & 705)
6fd0ec13:	81 f9 c5 02 00 00    	cmp    ecx,0x2c5
6fd0ec19:	74 55                	je     0x6fd0ec70
...
6fd0ec70:	6a 01                	push   0x1
6fd0ec72:	57                   	push   edi
6fd0ec73:	bb 16 00 00 00       	mov    ebx,0x16
6fd0ec78:	8b f5                	mov    esi,ebp
6fd0ec7a:	e8 31 46 f3 ff       	call   0x6fc432b0
6fd0ec7f:	bb 12 00 00 00       	mov    ebx,0x12
6fd0ec84:	6a 01                	push   0x1
6fd0ec86:	57                   	push   edi
6fd0ec87:	8b f5                	mov    esi,ebp
6fd0ec89:	e8 22 46 f3 ff       	call   0x6fc432b0
6fd0ec8e:	6a 01                	push   0x1
6fd0ec90:	57                   	push   edi
6fd0ec91:	bb 08 00 00 00       	mov    ebx,0x8
6fd0ec96:	8b f5                	mov    esi,ebp
6fd0ec98:	e8 13 46 f3 ff       	call   0x6fc432b0
6fd0ec9d:	6a 01                	push   0x1
6fd0ec9f:	bb 06 00 00 00       	mov    ebx,0x6
6fd0eca4:	57                   	push   edi
6fd0eca5:	e8 06 46 f3 ff       	call   0x6fc432b0
```

Verbatim **MonUMod `#30` (`0x6FC44CD0` @ `0x6FC44DB5`)** forcing `Conviction (0x7B = 123)` `slvl = 0x14 (20)`
on `704 (0x2C0)` (`0x6fc2a9fa` = `D2Common.#10302` `AssignSkill`, `0x6fc2aeb6` = `D2Common.#10418`
`RefreshSkill`, `0x6fcc2100` = `SetRightSkill`):
```asm
6fc44db5:	81 7e 04 c0 02 00 00 	cmp    DWORD PTR [esi+0x4],0x2c0
6fc44dbc:	75 54                	jne    0x6fc44e12
...
6fc44dd8:	6a 01                	push   0x1
6fc44dda:	6a 14                	push   0x14                        ; slvl = 20 (-125% res)
6fc44ddc:	6a 7b                	push   0x7b                        ; skill 123 = Conviction
6fc44dde:	56                   	push   esi
6fc44ddf:	e8 16 5c fe ff       	call   0x6fc2a9fa  ; D2Common.dll.#10302
6fc44de4:	56                   	push   esi
6fc44de5:	e8 cc 60 fe ff       	call   0x6fc2aeb6  ; D2Common.dll.#10418
...
6fc44dfc:	6a ff                	push   0xffffffff
6fc44dfe:	6a 7b                	push   0x7b                        ; activate Conviction right skill
6fc44e00:	8b ce                	mov    ecx,esi
6fc44e02:	33 d2                	xor    edx,edx
6fc44e04:	e8 f7 d2 07 00       	call   0x6fcc2100
```

---

## 6. Live Hellfire Torch & Standard of Heroes Drop (`0x6FC45E60` -> `0x6FD0AA30` -> `0x6FCF2380`)

MonUMod `#22` (`questcomplete`) death callback **`0x6FC45E60`** uses jump table `0x6FC45F5C`
(`['0x6fc45f25', '0x6fc45f58', '0x6fc45f42', '0x6fc45f58']`) indexed by `byte[0x6FC45F6C + (cid - 0x1DF)]`.
Verified table entries: `0x2C0 (704) -> 2`, `0x2C1 (705) -> 2`, `0x2C5 (709) -> 2` -> **`0x6FC45F42`**
(while `706/707/708 -> 3 -> 0x6FC45F58` no-op). When `pBoss->dwAnimMode == 0` (`MONMODE_DEATH`),
`0x6FC45F52` calls `0x6FD0AA30(eax = pGame, esi = pBoss)`:

```asm
6fc45f42:	85 d2                	test   edx,edx
6fc45f44:	74 07                	je     0x6fc45f4d
6fc45f46:	8b 42 10             	mov    eax,DWORD PTR [edx+0x10]    ; MONMODE_DEATH == 0
6fc45f49:	85 c0                	test   eax,eax
6fc45f4b:	75 0b                	jne    0x6fc45f58
6fc45f4d:	56                   	push   esi
6fc45f4e:	8b f2                	mov    esi,edx
6fc45f50:	8b c1                	mov    eax,ecx
6fc45f52:	e8 d9 4a 0c 00       	call   0x6fd0aa30
6fc45f57:	5e                   	pop    esi
6fc45f58:	c2 08 00             	ret    0x8
```

Verbatim **`QUESTS_OnUberTristramBossKilledDropTorchAndStandards` (`0x6FD0AA30..0x6FD0AB09`)**:
- `704 (0x2C0)` -> `[pGame+0x1DF0] = 1`
- `705 (0x2C1)` -> `[pGame+0x1DEC] = 1`
- `709 (0x2C5)` -> `[pGame+0x1DE8] = 1`
- Any other `classId` -> `FogAssert` line `0xE6` (`0x6fd0aa4f`)
- Once all 3 flags are non-zero:
  1. Sets `[pBoss+0xB8] = 0x20326D63` (`'cm2 '`), calls `0x6FC31A70(pBoss, quality=7, ...)` ->
     drops Unique Large Charm `#400` (**Hellfire Torch**, `ilvl = 110`).
  2. Calls `0x6FCF2380` (`ITEMS_RechargeAllChargedSkillStatsOnItem`, reads stat `0xCC = 204`
     `item_charged_skill` via `D2Common.#10702`), filling Lv30 Hydra charges to `10/10`.
  3. Sets `[pBoss+0xB8] = 0x20647473` (`'std '`), reads `edi = *(int32_t *)(pGame + 0x8C)` (`nClients`),
     and if `edi > 0` loops `edi` times calling `0x6FC31A70(pBoss, quality=2, ...)` (promoted to
     quality `7` because `Misc.txt` `std.unique = 1`).

```asm
6fd0aa30:	51                   	push   ecx
6fd0aa31:	85 f6                	test   esi,esi
6fd0aa33:	53                   	push   ebx
6fd0aa34:	8b d8                	mov    ebx,eax
6fd0aa36:	75 05                	jne    0x6fd0aa3d
6fd0aa38:	83 c8 ff             	or     eax,0xffffffff
6fd0aa3b:	eb 03                	jmp    0x6fd0aa40
6fd0aa3d:	8b 46 04             	mov    eax,DWORD PTR [esi+0x4]
6fd0aa40:	2d c0 02 00 00       	sub    eax,0x2c0
6fd0aa45:	74 3f                	je     0x6fd0aa86                  ; 704 -> +0x1DF0
6fd0aa47:	48                   	dec    eax
6fd0aa48:	74 30                	je     0x6fd0aa7a                  ; 705 -> +0x1DEC
6fd0aa4a:	83 e8 04             	sub    eax,0x4
6fd0aa4d:	74 1f                	je     0x6fd0aa6e                  ; 709 -> +0x1DE8
6fd0aa4f:	68 e6 00 00 00       	push   0xe6                        ; FogAssert line 0xE6
...
6fd0aa6e:	c7 83 e8 1d 00 00 01 	mov    DWORD PTR [ebx+0x1de8],0x1
6fd0aa75:	00 00 00 
6fd0aa78:	eb 16                	jmp    0x6fd0aa90
6fd0aa7a:	c7 83 ec 1d 00 00 01 	mov    DWORD PTR [ebx+0x1dec],0x1
6fd0aa81:	00 00 00 
6fd0aa84:	eb 0a                	jmp    0x6fd0aa90
6fd0aa86:	c7 83 f0 1d 00 00 01 	mov    DWORD PTR [ebx+0x1df0],0x1
6fd0aa8d:	00 00 00 
6fd0aa90:	8b 83 f0 1d 00 00    	mov    eax,DWORD PTR [ebx+0x1df0]
6fd0aa96:	85 c0                	test   eax,eax
6fd0aa98:	74 6d                	je     0x6fd0ab07
6fd0aa9a:	8b 83 ec 1d 00 00    	mov    eax,DWORD PTR [ebx+0x1dec]
6fd0aaa0:	85 c0                	test   eax,eax
6fd0aaa2:	74 63                	je     0x6fd0ab07
6fd0aaa4:	8b 83 e8 1d 00 00    	mov    eax,DWORD PTR [ebx+0x1de8]
6fd0aaaa:	85 c0                	test   eax,eax
6fd0aaac:	74 59                	je     0x6fd0ab07
6fd0aaae:	6a 00                	push   0x0
6fd0aab0:	6a ff                	push   0xffffffff
6fd0aab2:	6a 00                	push   0x0
6fd0aab4:	8d 44 24 10          	lea    eax,[esp+0x10]
6fd0aab8:	50                   	push   eax
6fd0aab9:	6a 07                	push   0x7                         ; ITEMQUALITY_UNIQUE
6fd0aabb:	56                   	push   esi
6fd0aabc:	c7 86 b8 00 00 00 63 	mov    DWORD PTR [esi+0xb8],0x20326d63 ; 'cm2 '
6fd0aac3:	6d 32 20 
6fd0aac6:	e8 a5 6f f2 ff       	call   0x6fc31a70                  ; ITEMS_DropQuestItem
6fd0aacb:	50                   	push   eax
6fd0aacc:	33 c9                	xor    ecx,ecx
6fd0aace:	8b c3                	mov    eax,ebx
6fd0aad0:	e8 ab 78 fe ff       	call   0x6fcf2380                  ; ITEMS_RechargeAllChargedSkillStats
6fd0aad5:	c7 86 b8 00 00 00 73 	mov    DWORD PTR [esi+0xb8],0x20647473 ; 'std '
6fd0aadc:	74 64 20 
6fd0aadf:	8b 83 8c 00 00 00    	mov    eax,DWORD PTR [ebx+0x8c]    ; pGame->nClients
6fd0aae5:	85 c0                	test   eax,eax
6fd0aae7:	7e 1e                	jle    0x6fd0ab07
6fd0aae9:	57                   	push   edi
6fd0aaea:	8b f8                	mov    edi,eax
6fd0aaf0:	6a 00                	push   0x0
6fd0aaf2:	6a ff                	push   0xffffffff
6fd0aaf4:	6a 00                	push   0x0
6fd0aaf6:	8d 4c 24 14          	lea    ecx,[esp+0x14]
6fd0aafa:	51                   	push   ecx
6fd0aafb:	6a 02                	push   0x2                         ; ITEMQUALITY_NORMAL (std.unique=1 -> 7)
6fd0aafd:	56                   	push   esi
6fd0aafe:	e8 6d 6f f2 ff       	call   0x6fc31a70
6fd0ab03:	4f                   	dec    edi
6fd0ab04:	75 ea                	jne    0x6fd0aaf0
6fd0ab06:	5f                   	pop    edi
6fd0ab07:	5b                   	pop    ebx
6fd0ab08:	59                   	pop    ecx
6fd0ab09:	c3                   	ret
```

Client count maintenance in `D2Game.dll` (`CLIENTS_AddClientToGame` @ `0x6FC6AB4A` and detach @ `0x6FC6BC1B`):
```asm
6fc6ab4a:	8b 85 8c 00 00 00    	mov    eax,DWORD PTR [ebp+0x8c]
6fc6ab50:	40                   	inc    eax
6fc6ab51:	5f                   	pop    edi
6fc6ab52:	89 85 8c 00 00 00    	mov    DWORD PTR [ebp+0x8c],eax
...
6fc6bc1b:	ff 8d 8c 00 00 00    	dec    DWORD PTR [ebp+0x8c]
```

---

## 7. Other Live Uber / DClone `.text` References & `S2C 0x5A` Events

### 7.1 `D2Game.dll` Live Combat / AI / Warp Helpers

```asm
; 1) 711:demonhole (0x2C7) EvilHole AI — tag spawned Pit Lords with STATE_UBERMINION (0xB8=184) + icon 0xCA
6fca79b9:	81 7e 04 c7 02 00 00 	cmp    DWORD PTR [esi+0x4],0x2c7
6fca79c0:	75 1a                	jne    0x6fca79dc
6fca79c2:	6a 01                	push   0x1
6fca79c4:	68 b8 00 00 00       	push   0xb8
6fca79c9:	57                   	push   edi
6fca79ca:	e8 fb 29 f8 ff       	call   0x6fc2a3ca  ; D2Common.dll.#10945 (ToggleState)
6fca79cf:	6a 00                	push   0x0
6fca79d1:	68 ca 00 00 00       	push   0xca
6fca79d6:	57                   	push   edi
6fca79d7:	e8 62 2e f8 ff       	call   0x6fc2a83e  ; D2Common.dll.#10689 (SetMonsterSkillIcon)

; 2) Remnant Uber minion counter (0x6FCD0C40) — confirms canonical BNet summon IDs:
;    +0x00: 704 (0x2C0), +0x04: 705 (0x2C1), +0x08: 709 (0x2C5),
;    +0x14: 711 (0x2C7 demonhole), +0x1C: 712 (0x2C8 megademon6),
;    +0x18: 731/732/733 (0x2DB..0x2DD vampire9/wraith9/willowisp8), +0x10: other (725..730 skeletons)
6fcd0c6d:	81 ff c0 02 00 00    	cmp    edi,0x2c0
6fcd0c7b:	81 ff c1 02 00 00    	cmp    edi,0x2c1
6fcd0c8a:	81 ff c5 02 00 00    	cmp    edi,0x2c5
6fcd0c99:	81 ff c7 02 00 00    	cmp    edi,0x2c7
6fcd0ca8:	81 ff c8 02 00 00    	cmp    edi,0x2c8
6fcd0cb7:	81 ff dc 02 00 00    	cmp    edi,0x2dc
6fcd0cbf:	81 ff db 02 00 00    	cmp    edi,0x2db
6fcd0cc7:	81 ff dd 02 00 00    	cmp    edi,0x2dd

; 3) 709:uberbaal (0x2C5) direct-onto-target teleport (inside 0x6FCD8070)
6fcd814a:	8b 46 04             	mov    eax,DWORD PTR [esi+0x4]
6fcd814d:	3d c5 02 00 00       	cmp    eax,0x2c5
6fcd8152:	0f 84 f4 01 00 00    	je     0x6fcd834c

; 4) Prevent Monster Heal (stat 0x75 = 117) exempt for 704..709 (333 DClone is NOT exempt!)
6fcfce95:	6a 75                	push   0x75
6fcfce97:	57                   	push   edi
6fcfce98:	e8 65 d9 f2 ff       	call   0x6fc2a802
6fcfce9d:	85 c0                	test   eax,eax
6fcfce9f:	74 6d                	je     0x6fcfcf0e
6fcfcea1:	8b 46 04             	mov    eax,DWORD PTR [esi+0x4]
6fcfcea4:	3d c0 02 00 00       	cmp    eax,0x2c0
6fcfcea9:	7c 07                	jl     0x6fcfceb2
6fcfceab:	3d c5 02 00 00       	cmp    eax,0x2c5
6fcfceb0:	7e 5c                	jle    0x6fcfcf0e

; 5) Block mode (MONMODE_BLOCK = 6) exempt for 243 (diablo), 333 (diabloclone), 705 (uberdiablo)
6fcfd0ae:	8b 47 04             	mov    eax,DWORD PTR [edi+0x4]
6fcfd0b1:	3d f3 00 00 00       	cmp    eax,0xf3
6fcfd0b6:	74 e3                	je     0x6fcfd09b
6fcfd0b8:	3d 4d 01 00 00       	cmp    eax,0x14d
6fcfd0bd:	74 dc                	je     0x6fcfd09b
6fcfd0bf:	3d c1 02 00 00       	cmp    eax,0x2c1
6fcfd0c4:	74 d5                	je     0x6fcfd09b

; 6) 333:diabloclone exempt from boss-death monster sweep (0x6FD0A730)
6fd0a880:	81 7f 04 4d 01 00 00 	cmp    DWORD PTR [edi+0x4],0x14d
6fd0a887:	74 52                	je     0x6fd0a8db

; 7) L133..L136 use warp type 0x0D (0x6FC8E930)
6fc8ea32:	81 ff 85 00 00 00    	cmp    edi,0x85
6fc8ea38:	74 1c                	je     0x6fc8ea56
6fc8ea3a:	81 ff 86 00 00 00    	cmp    edi,0x86
6fc8ea40:	74 14                	je     0x6fc8ea56
6fc8ea42:	81 ff 87 00 00 00    	cmp    edi,0x87
6fc8ea48:	74 0c                	je     0x6fc8ea56
6fc8ea4a:	81 ff 88 00 00 00    	cmp    edi,0x88
6fc8ea50:	74 04                	je     0x6fc8ea56
6fc8ea52:	33 ed                	xor    ebp,ebp
6fc8ea54:	eb 05                	jmp    0x6fc8ea5b
6fc8ea56:	bd 0d 00 00 00       	mov    ebp,0xd
```

### 7.2 `S2C 0x5A` World Event Messages (`0x11` & `0x12`)

Wire layout (`40` bytes, matching `D2Game:0x6FC90BF0` and `D2Client:0x6FB2E5BF`):
`u8 0x5A | u8 eventType | u8 color (4=gold) | u32LE arg | u8 subType | char[16] name1 | char[16] name2`.

Verified `patchstring.tbl` entries (base `10000`):
- `0x2AFC (11004)` `key="SOJSold"` -> `"%d Stones of Jordan Sold to Merchants"`
- `0x2AFD (11005)` `key="DiabloWalksEarth"` -> `"Diablo Walks the Earth"`

Verbatim `D2Client.dll` handler (`0x6FB2E5BF..0x6FB2E67B`, `ebx = pPkt`):
```asm
; Event 0x11: SoJ counter announcement
6fb2e5bf:	8b 4b 03             	mov    ecx,DWORD PTR [ebx+0x3]     ; u32 SoJ count
6fb2e5c2:	51                   	push   ecx
6fb2e5c3:	b9 fc 2a 00 00       	mov    ecx,0x2afc                  ; "%d Stones of Jordan Sold to Merchants"
6fb2e5c8:	e8 1f ec f8 ff       	call   0x6fabd1ec                  ; D2Lang.GetLocaleText
...
6fb2e5e1:	e9 86 00 00 00       	jmp    0x6fb2e66c

; Event 0x12: Diablo Walks the Earth (+ screen shake 4000ms/0x2710 + sound 0x1220)
6fb2e5e6:	b9 fd 2a 00 00       	mov    ecx,0x2afd                  ; "Diablo Walks the Earth"
6fb2e5eb:	e8 fc eb f8 ff       	call   0x6fabd1ec
...
6fb2e634:	b8 a0 0f 00 00       	mov    eax,0xfa0                   ; 4000 ms shake duration
6fb2e63d:	bb 20 12 00 00       	mov    ebx,0x1220                  ; Diablo roar sound ID
6fb2e647:	c7 05 d4 b9 bb 6f 10 	mov    DWORD PTR ds:0x6fbbb9d4,0x2710
6fb2e64e:	27 00 00 
...
6fb2e66c:	33 d2                	xor    edx,edx
6fb2e66e:	8a 53 02             	mov    dl,BYTE PTR [ebx+0x2]       ; color byte (4 = gold)
6fb2e671:	8d 44 24 74          	lea    eax,[esp+0x74]
6fb2e675:	52                   	push   edx
6fb2e676:	50                   	push   eax
6fb2e677:	e8 d4 f1 ff ff       	call   0x6fb2d850                  ; display chat line
```

---

## 8. Compiled MPQ `levels.bin` / `monstats.bin` & Duplicate `cr_lancer8` Bug

`MonStats.txt` (`734` compiled rows, `monstats.bin` record size `0x1A8`) contains a **duplicate
`Id = "cr_lancer8"`** at both row **`617`** and row **`723`**. Blizzard's `.bin` compiler interns
`Id` strings to their first occurrence, so row `723` compiles with `wHcIdx = 617` and **every
subsequent row `724..733` shifts its `wHcIdx` down by 1**:

- `monstats.bin[617]` (`cr_lancer8`, `hp=80..115`): `wHcIdx = 617`
- `monstats.bin[723]` (`cr_lancer8`, `hp=400..500`): **`wHcIdx = 617`** (duplicate!)
- `monstats.bin[724]` (`overseer6`): **`wHcIdx = 723`**
- `monstats.bin[725..733]` (`skeleton8..willowisp8`): **`wHcIdx = 724..732`**

When `levels.bin` (`137` records, `0x220` bytes each, `wMon@+0x36`, `wNMon@+0x68`, `wUMon@+0x9A`)
is compiled against the same string-linker table, `nmon` names resolve to the shifted linker IDs:

| Level | `Name` / `LevelName` | Act | DRLG | Maze / Preset | `NumMon` | `MonDen(H)` | `UMin..Max(H)` | `MLvlEx` | `Levels.txt` `nmon` | Compiled `levels.bin` `mon/nmon/umon` |
| ---: | --- | ---: | ---: | --- | ---: | ---: | --- | --- | --- | --- |
| `128` | `Act 5 - Baal Temple 1` | 4 | 1 | Maze | 3 | 700 | 6..8 | 39/65/85 | `..., cr_lancer8, ...` | `[..., 617, ...]` (`617`, NOT `723`) |
| `133` | `Act 5 - Pandemonium 1` (Matron's Den) | 4 | 1 | `LvlMaze`: `12/24/36` × `8×8` | 3 | 1056 | 4..5 | 50/75/83 | `succubus8, succubuswitch9, corruptrogue6, cr_archer8, cr_lancer8` | **`[719, 720, 721, 722, 617]`** |
| `134` | `Act 5 - Pandemonium 2` (Forgotten Sands) | 4 | 3 | Preset + Outdoor | 3 | 880 | 7..9 | 50/75/83 | `swarm5, sandmaggot7, arach7, scarab8` | **`[715, 716, 717, 718]`** |
| `135` | `Act 5 - Pandemonium 3` (Furnace of Pain) | 4 | 1 | `LvlMaze`: `3/3/3` × `24×24` | 3 | 800 | 3..4 | 50/75/83 | `overseer6, dkmag3, megademon6, imp8` | **`[723, 713, 712, 714]`** |
| `136` | `Act 5 - Pandemonium Finale` (Uber Tristram) | 4 | 2 | `LvlPrest #1090` (`Tri_Town4.ds1`) | 0 | 0 | 3..3 | 50/75/83 | `[]` | **`[]`** |

**Consequence**:
- `L133` organically spawns row **`617`** (`cr_lancer8`, 80–115% HP), NOT row `723`.
- `L135`'s `"overseer6"` token compiles to **`723`**, so `L135` organically spawns row **`723`**
  (`cr_lancer8`, 400–500% HP) — and **`724:overseer6` can NEVER spawn via REGPOP** in vanilla 1.13c!
  Oracle recording of `724:overseer6` MUST use `MONSTER_Create` (`oracleSpawnMonster`) directly.
- Because `NumMon = 3` while `L133` has 5 pool IDs and `L134`/`L135` have 4, any single seed only
  rolls 3 organic types per level; hitting every class requires either multiple seeds or spawning
  the unrolled 1–2 classes via `oracleSpawnMonster`.

---

## 9. Complete 31-Class Monster Matrix, Skills, TCs & Items

### 9.1 All 31 Uber & Diablo Clone Classes (`MonLvl[110]` Hell: `HP=10000, DM=130, TH=6532, AC=2100, XP=160000`)

#### 7 Bosses (`Level(H)=110`, `boss=1`, HP = `MinHP..MaxHP × 10000 / 100`)

| Row | `Id` | `hc` | `BaseId` | `AI` | HP(H) | Reg | CE | Res `D/M/F/L/C/P` | `TC1(H)` | Skills (`MonStats.txt` base lvls; +4 in Hell for monsters) |
| ---: | --- | ---: | --- | --- | --- | ---: | ---: | --- | --- | --- |
| `333` | `diabloclone` | 333 | 243 (`diablo`) | `Diablo` (51) | `642,700` | 2 | -10 | `50/50/95/95/95/95` | `ROP (H)` | `DiabLight(193):2, DiabCold(194):2, DiabFire(195):4, DiabWall(197):2, DiabRun(198):5, PrimeFirewall(188):8, DiabPrison(199):1, Diablogeddon(349):5` |
| `704` | `ubermephisto` | 704 | 242 (`mephisto`) | `UberMephisto` (146) | `650k–660k` | 4 | -10 | `20/75/75/110/75/110` | — (`0x6FD0AA30`) | `PrimeLightning(185):6, PrimeBolt(186):20, PrimePoisonNova(192):7, MephistoMissile(334):5, MephFrostNova(346):1, Blizzard(59):5` + UMod#30 `Conviction(123):20` |
| `705` | `uberdiablo` | 705 | 243 (`diablo`) | `UberDiablo` (147) | `650k–660k` | 4 | -10 | `50/75/110/75/75/75` | — (`0x6FD0AA30`) | `DiabLight(193):2, DiabCold(194):2, DiabFire(195):4, DiabWall(197):2, DiabRun(198):5, PrimeFirewall(188):8, DiabPrison(199):1, Diablogeddon(349):5` |
| `706` | `uberizual` | 706 | 256 (`izual`) | `UberIzual` (144) | `650k–660k` | 4 | -25 | `30/75/75/75/110/75` | `Uber Izual` | `Frost Nova(44):8, Chilling Armor(60):20, MonTeleport(184):1`; `aip(H)=[50,50,66,100,0,4]` |
| `707` | `uberandariel` | 707 | 156 (`andariel`) | `Andariel` (34) | `650k–660k` | 4 | 0 | `66/75/75/75/75/110` | `Uber Andariel` | `AndrialSpray:1, AndyPoisonBolt:1`; `aip(H)=[35,6,34,60]` |
| `708` | `uberduriel` | 708 | 211 (`duriel`) | `Duriel` (44) | `650k–660k` | 4 | -20 | `50/75/75/75/75/75` | `Uber Duriel` | `Charge:5, Jab:15, Smite:7, Holy Freeze:1`; `aip(H)=[6,33,50]` |
| `709` | `uberbaal` | 709 | 544 (`baalcrab`) | `UberBaal` (145) | `650k–660k` | 4 | -15 | `50/75/75/75/110/75` | — (`0x6FD0AA30`) | `Baal Nova(316):1, Baal Inferno(317):1, Baal Tentacle(315):1, Baal Cold Missiles(318):1, Baal Teleport(329):1, Defense Curse(309):3, Blood Mana(310):3, Chilling Armor(60):30` |

*(Skill/state ID note: `Diablogeddon` is **`349`** in 1.13c `Skills.txt` [aurastate `armageddon`]; `Chilling Armor` is **`60`** [aurastate `chillingarmor` = State **`20 (0x14)`**]; `Conviction` is **`123`** [State **`28 (0x1C)`**]; `Defense Curse` is **`309`** [State `113`]; `Blood Mana` is **`310`** [State `114`]; `uberminion` is State **`184 (0xB8)`**.)*

#### 13 `L133..L135` Area Pool Classes & 11 Uber Tristram Summons

| Row | `Id` | `hc` | `AI` | `Lvl(H)` | `HP%(H)` | `Res D/M/F/L/C/P` | Role / Source |
| ---: | --- | ---: | --- | ---: | --- | --- | --- |
| `710` | `demonspawner` | 710 | `MinionSpawner` (121) | 82 | 400..500 | `0/0/0/0/0/0` | Pandemonium spawner |
| `711` | `demonhole` | 711 | `EvilHole` (76) | 67 | `0` (empty) | `0/0/0/0/0/0` | Uber Diablo Pit Lord spawner (`STATE_UBERMINION`) |
| `712` | `megademon6` | 712 | `Megademon` | 84 | 400..500 | `50/145/145/145/145/145` | `L135` pool & Uber Diablo Pit Lord summon |
| `713` | `dkmag3` | 713 | `OblivionKnight` | 85 | 400..500 | `33/0/60/60/145/75` | `L135` pool |
| `714` | `imp8` | 714 | `Imp` | 85 | 400..500 | `0/0/115/25/25/0` | `L135` pool |
| `715` | `swarm5` | 715 | `Swarm` | 81 | 400..500 | `100/0/0/70/0/0` | `L134` pool |
| `716` | `sandmaggot7` | 716 | `SandMaggot` | 85 | 400..500 | `40/0/25/100/25/105` | `L134` pool |
| `717` | `arach7` | 717 | `Arach` | 84 | 400..500 | `50/0/120/25/50/0` | `L134` pool |
| `718` | `scarab8` | 718 | `Scarab` | 85 | 400..500 | `50/0/0/100/0/0` | `L134` pool |
| `719` | `succubus8` | 719 | `Succubus` | 83 | 400..500 | `25/66/66/33/66/66` | `L133` pool |
| `720` | `succubuswitch9` | 720 | `SuccubusWitch` | 83 | 400..500 | `25/66/66/33/155/66` | `L133` pool |
| `721` | `corruptrogue6` | 721 | `CorruptRogue` | 84 | 400..500 | `40/20/33/33/150/20` | `L133` pool |
| `722` | `cr_archer8` | 722 | `CorruptArcher` | 82 | 400..500 | `15/0/50/50/140/15` | `L133` pool |
| `723` | `cr_lancer8` | **617** | `CorruptLancer` | 81 | 400..500 | `33/0/25/100/50/15` | `L135` pool (via `overseer6` token `723`!) |
| `724` | `overseer6` | **723** | `Overseer` | 81 | 400..500 | `40/0/33/20/160/0` | Unreachable via REGPOP (`oracleSpawnMonster` only) |
| `725` | `skeleton8` | 724 | `Skeleton` | 83 | 70..240 | `33/70/50/100/25/110` | Uber Mephisto summon |
| `726` | `sk_archer11` | 725 | `SkeletonBow` | 85 | 70..240 | `33/10/66/66/66/140` | Uber Mephisto summon |
| `727` | `skmage_fire7` | 726 | `SkeletonMage` | 81 | 55..200 | `33/0/130/0/50/110` | Uber Mephisto summon |
| `728` | `skmage_ltng7` | 727 | `SkeletonMage` | 81 | 55..200 | `33/50/0/130/0/110` | Uber Mephisto summon |
| `729` | `skmage_cold6` | 728 | `SkeletonMage` | 82 | 55..200 | `33/0/50/0/160/110` | Uber Mephisto summon |
| `730` | `skmage_pois7` | 729 | `SkeletonMage` | 78 | 55..200 | `33/0/0/0/0/75` | Uber Mephisto summon |
| `731` | `vampire9` | 730 | `Vampire` | 83 | 150..200 | `100/0/33/33/135/50` | Uber Baal summon (`rand % 2 == 1`) |
| `732` | `wraith9` | 731 | `Wraith` | 82 | 65..90 | `100/50/0/0/50/100` | Uber Baal summon (`rand % 2 == 0`) |
| `733` | `willowisp8` | 732 | `WillOWisp` | 83 | 45..85 | `90/50/0/100/33/115` | Counted at `0x6FCD0CC7` (never rolled by `rand % 2`) |

### 9.2 Treasure Classes, Misc Items, and Unique Items

**`TreasureClassEx.txt`**:
- `"Countess Item (H)"`: `Picks=5, NoDrop=19, [..., pk1:1]` (Key of Terror)
- `"Summoner (H)"`: `Picks=5, U=900, NoDrop=19, [..., pk2:1]` (Key of Hate)
- `"Nihlathak (H)"`: `Picks=5, U=900, NoDrop=19, [..., pk3:1]` (Key of Destruction)
- `"Uber Andariel"` (`707`): `Picks=1, U=1024, NoDrop=0, [dhn:1]` (Diablo's Horn)
- `"Uber Duriel"` (`708`): `Picks=1, U=1024, NoDrop=0, [bey:1]` (Baal's Eye)
- `"Uber Izual"` (`706`): `Picks=1, U=1024, NoDrop=0, [mbr:1]` (Mephisto's Brain)
- `"ROP (H)"` (`333`): `Picks=1, U=1024, NoDrop=0, [Annihilus:1]` (`"ROP"`: `Diablo:1`; `"ROP (N)"`: `Diablo (N):4, Annihilus:1`)

**`Misc.txt`** (all `compactsave=0`, `nodurability=1`, `type=ques` unless noted):
- `pk1` (`1×2`, `lvl=0`), `pk2` (`1×2`, `lvl=0`), `pk3` (`1×2`, `lvl=0`) — Pandemonium Keys 1–3
- `dhn` (`1×1`, `lvl=0`), `bey` (`1×1`, `lvl=0`), `mbr` (`1×1`, `lvl=0`) — Prime Evil Organs
- `std` (`1×1`, `lvl=90`, **`unique=1`**) — Standard of Heroes
- `box` (`2×2`, `quest=10`) — Horadric Cube; `cm1` (`1×1`, `scha`), `cm2` (`1×2`, `mcha`), `rin` (`1×1`, `ring`)

**`uniqueitems.bin`** (`402` records, `0x14C` bytes each):
- **`#122` "The Stone of Jordan"** (`rin`, `lvl=39`, `rlvl=29`, `carry1=0`): `mana(20)` [stat 9, `ValShift=8`], `mana%(25)` [stat 77], `ltng-min(1)` [stat 50], `allskills(1)` [stat 127], `ltng-max(12)` [stat 51]
- **`#381` "Annihilus"** (`cm1`, `lvl=110`, `rlvl=70`, `carry1=1`): `allskills(1)`, `all-stats(10..20)`, `res-all(10..20)`, `addxp(5..10)`
- **`#400` "Hellfire Torch"** (`cm2`, `lvl=110`, `rlvl=75`, `carry1=1`): `randclassskill(0..6)`, `all-stats(10..20)`, `res-all(10..20)`, `light(8)`, `hit-skill(197 DiabWall, 5%, slvl 10)`, `charged(Hydra #62, 10 charges, slvl 30)`

**`Objects.txt`** (key anchors & portals):
- `26 (0x1A)` `Gibbet` (`InitFn=7, OpFn=10`), `268 (0x10C)` `wirt's body` (`0, 33`), `269 (0x10D)` `dummy` (`28, 14`)
- `59 (0x3B)` `Portal` (`Town portal`, `11, 15`), `60 (0x3C)` `Portal` (`Permanent town portal`, `12, 15`)
- `100 (0x64)` `Duriel's Lair` (`0, 43`), `377 (0x179)` `Guild Portal` (`0, 43`)
- `397 (0x18D)` `chest` (`sparklychest`, `57, 4`), `402 (0x192)` `Waypoint` (`17, 23`)

---

## 10. TS Kernel Audit & Pre-Existing Defect Log

All live Pandemonium and Diablo Clone systems were audited against verbatim `objdump` and
verified live against `LocalKernelD2gsAdapter113c` at `difficulty = 2`:

- **Verified exact parity**: `0x6FD1A5E8` init (`regpop-spawn-113c.ts:631`), `0x6FC90170`/`0x6FC90180`
  (`k2-combat-core-w1-113c.ts:257-285`), `0x6FCC24C0` (`k2-w7b3-113c.ts:821`, incl. town allowlist &
  Act-equality assert `0xE5C`), `0x6FCC22E0` (`k2-w6b5-113c.ts:814`), `0x6FD01570` (`k2-w5b7-113c.ts:2273`),
  `0x6FC8D0F0` / `0x6FC8BB60` (`k2-w11b1-113c.ts:2054,2186`), `0x6FCCF450` (`k2-w8b2-113c.ts:2000`),
  `0x6FC8E930` (`k2-w13b1-113c.ts:1944`), `0x6FD01430` (`room-presets-113c.ts:518`), `0x6FD0EF10` /
  `0x6FD0E260` / `0x6FD0E7B0` (`regpop-spawn-113c.ts:4891,4995,5181`), `0x6FC44CD0` (`k2-w10b1-113c.ts:336`,
  `704` Conviction `slvl=20`), `0x6FC9E640` (`k2-w3b8-113c.ts:2427`), `0x6FCA77B0` (`k2-w4b4-113c.ts:2340`,
  `STATE_UBERMINION 0xB8`), `0x6FC45E60` (`k2-w7b1-113c.ts:1275`), `0x6FD0AA30` (`k2-w6b6-113c.ts:2550`),
  `0x6FCF2380` (`k2-w5b7-113c.ts:865`, Hydra `10/10` recharge), `0x6FCFCE70` / `0x6FCFD0AE`
  (`k2-real-s2c-combat-113c.ts:2979,9449`), `0x6FC95680` TC drops (`dhn`, `bey`, `mbr`, `Annihilus #381`).
- **Pre-existing Defect #1 — `pGame + 0x8C` (`nClients`) (RESOLVED in `#2107`)**:
  - Prior to `#2107`, `src/server/net/d2gs-kernel-bridge-113c.ts` linked/unlinked clients on
    `pGame+0x88` without maintaining `u32 [pGame+0x8C]`, causing `0x6FD0AA30` (`0x6FD0AADF`) to
    drop `0` Standards of Heroes (`std`).
  - `#2107` resolved this in `D2gsKernelBridge113c` (incrementing `pGame+0x8C` on client attach
    per `0x6FC6AB4A..0x6FC6AB52` and clamp-decrementing on unlink per `0x6FC6BC1B`), so
    `0x6FD0AA30` natively drops `1×std` in 1P and `N×std` in NP without any extra increment.
- **Opt-In Layer 3 Module**: Implemented in `src/d2kern-113c/game/pandemonium-world-event-113c.ts`
  (re-exported by `src/server/net/pandemonium-world-event-113c.ts`) and wired into
  `D2gsKernelBridge113c` strictly behind `enableBattleNetEvents === true` (default `false`),
  leaving all shipped client-DLL stubs intact during default lockstep replay.

---

## 11. Phase B Real-DLL Kernel Parity Fixes & `K9-UBERS` Trace Proofs (`#2106`)

Replaying the 5 Hell `K9-UBERS` real-combat recordings (`5,390` F3+ frames, zero HP/kill cheats)
against shipped `D2Game.dll` (`1.13c`) exposed and resolved 4 real kernel parity defects. Every
assembly snippet below is verbatim from `/usr/bin/objdump -d -M intel samples/d2/D2Game.dll`
(IAT ordinals resolved directly from `D2Game.dll` PE import directory):

### 11.1 RC1 — `UNIT_MONSTER` lookup fallback in `buildSliceC2SCallees113c.findServerUnit`

- **Symptom**: On all 4 portal scenarios (`L133..L136`), issuing `C2S 0x06` targeting a monster
  spawned immediately prior via `MONSTER_Create` (`0x6FD0EF10`) failed to resolve the unit
  (`findServerUnit` returned `0`, player stayed in mode `1` vs DLL mode `13`/`3`).
- **Root Cause**: `buildSliceC2SCallees113c.findServerUnit` in
  `src/d2kern-113c/game/replay-kernel-113c.ts` only checked `world.monsterById` for
  `UNIT_MONSTER` without falling back to `SUNIT_GetServerUnit113c` (`D2Game:0x6FD003A0`), unlike
  other unit types.
- **Fix**: Added `SUNIT_GetServerUnit113c` fallback for `UNIT_MONSTER` when
  `world.hasFullDrlg && world.pGame !== 0`, and invoked `syncAndPruneSliceWorld113c` after
  `spawnOraclePortal` / `spawnOracleMonster` in `src/server/net/d2gs-kernel-bridge-113c.ts`.

### 11.2 RC2 — `D2Game:0x6FCFCC20` (`SUNITDMG_ApplyStunEffect`): `fUnique` attacker RNG roll order & refresh expire

- **Symptom**: On every Paladin Smite (`skill 97`, `0x6FCB9000 -> 0x6FCFED30 -> 0x6FCFE0C0 ->
  0x6FCFE287 -> 0x6FCFCC20`) hit against a Unique/Uber/DClone boss (`pMonsterData+0x16 & 0x08`),
  the real DLL consumed `7` player RNG rolls while TS consumed `6` (missing the `0x6FCFCC49` roll).
- **Verbatim Disassembly (`0x6FCFCC20..0x6FCFCD6E`)**:
  ```asm
  6fcfcc35:	8b 07                	mov    eax,DWORD PTR [edi]           ; pDefender->dwUnitType
  6fcfcc37:	83 f8 01             	cmp    eax,0x1                       ; UNIT_MONSTER
  6fcfcc3a:	75 74                	jne    0x6fcfccb0
  6fcfcc3c:	8b 47 14             	mov    eax,DWORD PTR [edi+0x14]      ; pMonsterData
  6fcfcc3f:	85 c0                	test   eax,eax
  6fcfcc41:	74 31                	je     0x6fcfcc74
  6fcfcc43:	f6 40 16 08          	test   BYTE PTR [eax+0x16],0x8       ; fUnique (set on Ubers & DClone)
  6fcfcc47:	74 2b                	je     0x6fcfcc74
  6fcfcc49:	8b 43 20             	mov    eax,DWORD PTR [ebx+0x20]      ; pAttacker->dwSeed.dwLo
  6fcfcc4c:	b9 c5 90 c6 6a       	mov    ecx,0x6ac690c5
  6fcfcc51:	f7 e1                	mul    ecx
  6fcfcc53:	8b 4b 24             	mov    ecx,DWORD PTR [ebx+0x24]      ; pAttacker->dwSeed.dwHi
  6fcfcc56:	33 ed                	xor    ebp,ebp
  6fcfcc58:	03 c1                	add    eax,ecx
  6fcfcc5a:	13 d5                	adc    edx,ebp
  6fcfcc5c:	89 53 24             	mov    DWORD PTR [ebx+0x24],edx
  6fcfcc5f:	33 d2                	xor    edx,edx
  6fcfcc61:	b9 64 00 00 00       	mov    ecx,0x64
  6fcfcc66:	89 43 20             	mov    DWORD PTR [ebx+0x20],eax
  6fcfcc69:	f7 f1                	div    ecx
  6fcfcc6b:	83 fa 5a             	cmp    edx,0x5a                      ; 90% resist BEFORE boss check
  6fcfcc6e:	0f 8c f7 00 00 00    	jl     0x6fcfcd6b
  6fcfcc74:	57                   	push   edi
  6fcfcc75:	6a 00                	push   0x0
  6fcfcc77:	e8 04 d9 f2 ff       	call   0x6fc2a580                    ; D2Common.#10064 (boss bit 6)
  6fcfcc7c:	85 c0                	test   eax,eax
  6fcfcc7e:	0f 85 e7 00 00 00    	jne    0x6fcfcd6b
  6fcfcc84:	8b 47 04             	mov    eax,DWORD PTR [edi+0x4]
  6fcfcc87:	e8 94 45 f2 ff       	call   0x6fc21220                    ; MONSTATS_GetRecordPtr
  6fcfcc8c:	66 83 78 32 00       	cmp    WORD PTR [eax+0x32],0x0       ; MonStats.Velocity == 0
  6fcfcc91:	0f 84 d4 00 00 00    	je     0x6fcfcd6b
  6fcfcc97:	57                   	push   edi
  6fcfcc98:	e8 59 db f2 ff       	call   0x6fc2a7f6                    ; D2Common.#11104 (hireling check)
  6fcfcc9d:	85 c0                	test   eax,eax
  6fcfcc9f:	74 0f                	je     0x6fcfccb0
  6fcfcca1:	83 fe 0d             	cmp    esi,0xd                       ; hireling cap = 13f
  6fcfcca4:	7c 0a                	jl     0x6fcfccb0
  6fcfcca6:	c7 44 24 10 0d 00 00 00	mov    DWORD PTR [esp+0x10],0xd
  6fcfccae:	eb 10                	jmp    0x6fcfccc0
  6fcfccb0:	81 fe fa 00 00 00    	cmp    esi,0xfa                      ; non-hireling cap = 250f
  6fcfccb6:	7e 08                	jle    0x6fcfccc0
  6fcfccb8:	c7 44 24 10 fa 00 00 00	mov    DWORD PTR [esp+0x10],0xfa
  ...
  6fcfcd52:	56                   	push   esi                           ; unconditional refresh
  6fcfcd53:	50                   	push   eax
  6fcfcd54:	e8 1f da f2 ff       	call   0x6fc2a778                    ; D2Common.#10161 SetExpireFrame
  6fcfcd59:	6a 00                	push   0x0
  6fcfcd5b:	6a 00                	push   0x0
  6fcfcd5d:	6a 00                	push   0x0
  6fcfcd5f:	56                   	push   esi
  6fcfcd60:	6a 0c                	push   0xc                           ; Event 12
  6fcfcd62:	8b d7                	mov    edx,edi
  6fcfcd64:	8b cd                	mov    ecx,ebp
  6fcfcd66:	e8 15 1d fb ff       	call   0x6fcaea80                    ; EVENT_SetEvent
  ```
  Resolved IAT thunks: `0x6fc2a580 -> [0x6fd18394] D2Common.#10064`, `0x6fc2a7f6 -> [0x6fd18538]
  D2Common.#11104`, `0x6fc2a5d4 -> [0x6fd183cc] D2Common.#10871`, `0x6fc2a6a0 -> [0x6fd18454]
  D2Common.#11013`, `0x6fc2a5b6 -> [0x6fd183b8] D2Common.#10785`, `0x6fc2a75a -> [0x6fd184d0]
  D2Common.#10911`, `0x6fc2a60a -> [0x6fd183f0] D2Common.#10807`, `0x6fc2a3ca -> [0x6fd1826c]
  D2Common.#10945`, `0x6fc2a778 -> [0x6fd184e4] D2Common.#10161`.
- **Fix**: Aligned the `dllAbi = false` path of `SUNITDMG_ApplyStunEffect113c` in
  `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` to match `0x6FCFCC3C..0x6FCFCD6A` (and the
  existing `dllAbi = true` branch). Sibling `SUNITDMG_ApplyColdEffect113c` (`0x6FCFC780`) verified
  already aligned.

### 11.3 RC3 — `D2Game:0x6FD114F0` (`SKILLS_CastTriggeredSkillCore`) & `0x6FCC19A0` (`SKILLS_ExecuteSkillDoFunc`): CtC proc skills never consume mana or set skill delay

- **Symptom**: On `L133` F79, `L135` F79, and `L3` F179, when Dracul's Grasp (`uvg`) procced
  `5% Chance to Cast Level 10 Life Tap on Striking` (`0x6FCCDDC0` passing trailing arg `1` ->
  `0x6FD117E0` -> `0x6FD114F0` -> `0x6FCC19A0`, emitting `S2C 0x99 ... 5200 0a ... 0100`), TS
  deducted `9` mana (`2304` fixed-point: `34668 -> 32364` in `L133`/`L135`, `31468 -> 29164` in
  `L3`), whereas the real DLL deducted `0` mana for the triggered cast (only Smite's `2` mana = `512`).
- **Verbatim Disassembly (`0x6FD1169E..0x6FD116B9` & `0x6FCC1C4B..0x6FCC1C57`)**:
  ```asm
  ; D2Game:0x6FD114F0 -> 0x6FCC19A0 call site
  6fd1169e:	8b 44 24 44          	mov    eax,DWORD PTR [esp+0x44]      ; bUseItemEffect (0 or 1)
  6fd116a2:	8b 4c 24 28          	mov    ecx,DWORD PTR [esp+0x28]      ; nSkillLevel
  6fd116a6:	8b 54 24 20          	mov    edx,DWORD PTR [esp+0x20]      ; pGame
  6fd116aa:	50                   	push   eax                           ; arg6 = bUseItemEffect
  6fd116ab:	6a 01                	push   0x1                           ; arg5 = 1 (bItemCast)
  6fd116ad:	6a 00                	push   0x0                           ; arg4 = 0 (bConsumeMana!)
  6fd116af:	51                   	push   ecx                           ; arg3 = nSkillLevel
  6fd116b0:	55                   	push   ebp                           ; arg2 = nSkillId
  6fd116b1:	52                   	push   edx                           ; arg1 = pGame
  6fd116b2:	8b c6                	mov    eax,esi                       ; eax  = pCasterUnit
  6fd116b4:	e8 e7 02 fb ff       	call   0x6fcc19a0                    ; SKILLS_ExecuteSkillDoFunc
  ```
  ```asm
  ; D2Game:0x6FCC19A0 post-SrvDo mana & delay gate (arg4 = [esp+0x34])
  6fcc1c4b:	8b 44 24 34          	mov    eax,DWORD PTR [esp+0x34]      ; bConsumeMana
  6fcc1c4f:	85 c0                	test   eax,eax
  6fcc1c51:	0f 84 9e 00 00 00    	je     0x6fcc1cf5                    ; skips 0x6FCBF850 mana AND 0x6FCBFF70 delay
  ```
- **Fix**: Fixed `SKILLS_CastTriggeredSkillCore113c` (`src/d2kern-113c/game/k2-gap-itemdef-113c.ts`)
  to pass `(0, 1, bUseItemEffect)` instead of `(bConsumeMana, 1, 1)` to `SKILLS_ExecuteSkillDoFunc113c`,
  and guarded the skill-delay block in `SKILLS_ExecuteSkillDoFunc113c`
  (`src/d2kern-113c/game/a1c-post150-f786-f1040-113c.ts`) behind `if (bConsumeMana !== 0)`.
  Audited all 5 sibling callers of `SKILLS_ExecuteSkillDoFunc113c` — all already pass accurate args.

### 11.4 RC4 — `D2Game:0x6FCFE0C0` (`SUNITDMG_ApplyDamage`): Smite unblockable hit (`wResultFlags = 0x19 = HIT | KNOCKBACK | BLOCK`)

- **Symptom**: On `L134` F95 (`708:uberduriel`) and `L136` F131 (`704:ubermephisto`), when the boss's
  Hell block roll (`0x6FCFE5A0`) returned `RESULTFLAG_BLOCK (0x10)` and Paladin Smite executed
  `or eax, 1` (`0x6FCB91E2`) + OR'd `Skills.txt+0x12E` (`0x08` knockback) yielding `wResultFlags =
  0x19 (25)`, TS dropped the entire hit (only `3` player RNG rolls vs DLL `7`, missing Crushing
  Blow `S2C 0x11 ... 9300`, Open Wounds, Life Tap, HP damage, and Stun).
- **Verbatim Disassembly (`0x6FCB91DD..0x6FCB91E5` & `0x6FCFE194..0x6FCFE1B1`)**:
  ```asm
  ; D2Game:0x6FCB9000 (Smite player branch)
  6fcb91dd:	e8 be 53 04 00       	call   0x6fcfe5a0                    ; ToHit + Block -> may return 0x10
  6fcb91e2:	83 c8 01             	or     eax,0x1                       ; forces RESULTFLAG_HIT (0x01) -> 0x11 (|0x08 = 0x19)
  6fcb91e5:	eb 3a                	jmp    0x6fcb9221
  ```
  ```asm
  ; D2Game:0x6FCFE0C0 (SUNITDMG_ApplyDamage — ZERO check on RESULTFLAG_BLOCK 0x10)
  6fcfe194:	8b 44 24 20          	mov    eax,DWORD PTR [esp+0x20]      ; bApplyResists
  6fcfe198:	85 c0                	test   eax,eax
  6fcfe19a:	74 09                	je     0x6fcfe1a5
  6fcfe19c:	55                   	push   ebp
  6fcfe19d:	56                   	push   esi
  6fcfe19e:	57                   	push   edi
  6fcfe19f:	53                   	push   ebx
  6fcfe1a0:	e8 0b df ff ff       	call   0x6fcfc0b0                    ; SUNITDMG_ApplyResistancesAndAbsorb
  6fcfe1a5:	66 8b 45 04          	mov    ax,WORD PTR [ebp+0x4]         ; wResultFlags
  6fcfe1a9:	a8 20                	test   al,0x20                       ; RESULTFLAG_NO_EVENTS
  6fcfe1ab:	75 4e                	jne    0x6fcfe1fb
  6fcfe1ad:	a8 01                	test   al,0x1                        ; RESULTFLAG_HIT
  6fcfe1af:	74 4a                	je     0x6fcfe1fb
  ```
  `0x6FCFEDBC` (`SUNITDMG_ExecuteEvents`) also gates strictly on `test BYTE PTR [esp+0x14], 0x1`
  (normal blocked swings have bit `0` cleared, so they never enter `0x6FCFE0C0`).
- **Fix**: Removed the spurious `if ((resFlags & 0x10) !== 0 && bApplyResists === 0) return 0`
  early return in `SUNITDMG_ApplyDamage113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`).

### 11.5 Committed `K9-UBERS` Zero-Divergence OOF Recordings (5 / 5, `5,390 / 5,390` F3+ Frames)

All 5 recordings run on Hell (`difficulty = 2`, `playersX = 1`, `s2cOutOfFrame = true`, `0`
dropped F3+ S2C packets, `0` overflows, `0` unit-state divergences, deterministic gzip `FLG=0x00,
MTIME=0`, genuine Smite combat kills with zero HP/kill cheats):

| Recording | Levels (`t0[7]`) | F3+ Match | Uber/DClone Classes (`t1`) | Boss Kill(s) (DLL Frame, `uid`) | Verified Real-DLL Drop(s) (`t4` + `S2C 0x9C`) |
| --- | --- | ---: | --- | --- | --- |
| `k9-uber-l133-matrons-den` | `109, 133` | `1,140/1,140` | `707, 719..722` (5; org `720,722`) | `707` Lilith @ F1103 (`uid=22`) | `dhn` (`classId=650, q=2, ilvl=110, uid=28`) |
| `k9-uber-l134-forgotten-sands` | `109, 134` | `870/870` | `708, 715..718` (5; org `716..718`) | `708` Uber Duriel @ F833 (`uid=20`) | `bey` (`classId=651, q=2, ilvl=110, uid=28`) |
| `k9-uber-l135-furnace-of-pain` | `109, 135` | `606/606` | `706, 712..714, 723, 724` (6; org `723` `cr_lancer8`) | `706` Uber Izual (`MonAI[144]`) @ F567 (`uid=12`) | `mbr` (`classId=652, q=2, ilvl=110, uid=28`) |
| `k9-uber-l136-uber-tristram` | `109, 136` | `1,978/1,978` | `704, 705, 709, 710, 711, 725..733` (14; `initMon=0`, TP refused) | `704` @ F467 (`8`), `705` @ F1266 (`9`), `709` @ F1930 (`10`) | `cm2 #400` Hellfire Torch (`classId=604, q=7, ilvl=110, +3 Ama/+10/+20, 10/10 Lv30 Hydra`) + `1×std` (`classId=658, q=7, ilvl=110`) |
| `k9-uber-diabloclone-annihilus` | `1, 3` | `796/796` | `333` (1; carries `rin #122` SoJ) | `333` Diablo Clone (`MonAI[51]`) @ F773 (`uid=37`) | `cm1 #381` Annihilus (`classId=603, q=7, ilvl=110, +1/+18/+20/+5%xp`) |

Union: **`L133..L136` (`4/4` -> `136/136 = 100.00%` global levels)**, **`31/31` classes
(`{333, 704..733}`)**, **`MonAI[144..147]` (`4/4`)**, **`7/7` boss kills**, **`6/6` drops**.
