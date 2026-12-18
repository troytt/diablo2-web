# Classic Act 4 Completion, Hardcore Permadeath (`C2S 0x41`), Weapon Swap (`C2S 0x60`) & HC Loot Consent (`C2S 0x5D`) — `D2Game.dll` v1.13c

> Ground-truth disassembly for Gitea Issue `#2109` (`[K9-15]`), covering both Phase A (single-player Classic & Hardcore)
> and Phase B (2-client Hardcore party loot-corpse consent via `C2S 0x5D`).
> All assembly below is verbatim from `objdump -d -M intel samples/d2/D2Game.dll` (image base `0x6FC20000`).

## 1. Hardcore Party Loot-Corpse Consent (`C2S 0x5D` action `1`, `0x6FD10F40`)

### 1.1 Wire Format (`C2S 0x5D`, 7 bytes)

`[0x5D, u8 bAction (0..10), u8 bEnable (0|1), u32 dwTargetPlayerUnitId (LE)]`

`C2S_Dispatch` (`0x6FCEC550`) reads `0x6FD1A078[0x5D] = 0x6FCEC8E0`:

```asm
; D2Game:0x6FCEC8E0 (C2S 0x5D handler)
6fcec8e0: 83 7c 24 08 07          cmp    DWORD PTR [esp+0x8],0x7
6fcec8e5: 74 08                   je     0x6fcec8ef
6fcec8e7: b8 03 00 00 00          mov    eax,0x3
6fcec8ec: c2 08 00                ret    0x8
...
6fcec928: 8b 74 24 08             mov    esi,DWORD PTR [esp+0x8]
6fcec92c: 8b 46 03                mov    eax,DWORD PTR [esi+0x3]   ; dwTargetPlayerUnitId
6fcec92f: 53                      push   ebx
6fcec930: 8a 5e 01                mov    bl,BYTE PTR [esi+0x1]     ; bAction
6fcec933: 80 fb 0a                cmp    bl,0xa
6fcec936: 76 0a                   jbe    0x6fcec942
6fcec938: 5b                      pop    ebx
6fcec939: b8 02 00 00 00          mov    eax,0x2
6fcec93e: 5e                      pop    esi
6fcec93f: c2 08 00                ret    0x8
6fcec942: 0f b6 76 02             movzx  esi,BYTE PTR [esi+0x2]    ; bEnable (0|1)
6fcec946: 57                      push   edi
6fcec947: 56                      push   esi
6fcec948: 0f b6 db                movzx  ebx,bl
6fcec94b: 52                      push   edx                       ; pSourcePlayer
6fcec94c: 8b f9                   mov    edi,ecx                   ; pGame
6fcec94e: e8 1d 41 02 00          call   0x6fd10a70                ; PARTY_DispatchRelationAction
```

### 1.2 Relation Action Table (`0x6FD1A3B0[0..10]`)

| `bAction` | Handler VA | Meaning | Relation Bit Mask |
|---:|---|---|---|
| `1` | `0x6FD10F40` | **Hardcore Loot-Corpse Consent** (requires `*(u8*)(pClient+0x0A) & 0x04`) | **`0x01`** (`LOOT`) |
| `2` | `0x6FD10EE0` | Mute / Ignore whispers | `0x02` (`MUTE`) |
| `3` | `0x6FD10E80` | Squelch | `0x04` (`SQUELCH`) |
| `4` | `0x6FD11130` | Hostility (checks town + both players `level >= 9`) | `0x08` (`HOSTILE`) |
| `6` | `0x6FD10870` | Party invite | — |
| `7` | `0x6FD10900` | Party cancel invite | — |
| `8` | `0x6FD10D50` | Party accept invite | — |
| `9` | `0x6FD110F0` | Party leave | — |

### 1.3 `PARTY_ToggleLootPermission` (`0x6FD10F40`) & `PLAYER_CanLootCorpse` (`0x6FC97E70`)

`0x6FD10F40` (`k2-w7b4-113c.ts:2903`) verifies Hardcore (`[pClient+0x0A] & 0x04`), calls `0x6FD10C60(pTarget, pGame, pSource, mask=1, bEnable)` (updates relation bit `0x01` and syncs `S2C 0x8C` via `0x6FCAD120`), then calls `0x6FD10720` to send `S2C 0x5A` event `0x07` (color `0x04` on grant via jump table `0x6FD107F4` -> `0x6FD10776` `mov BYTE PTR [esp+0x6],0x4`, or color `0x09` on revoke) to the target player:
- Female source (`dwClassId <= 1 || dwClassId == 6`: Ama/Sorc/Asn): `bEnable != 0` -> subtype `0x02` (`(-1 & 0xFFFFFFF7) + 0x0B = 0x02`), `bEnable == 0` -> subtype `0x0B` (11).
- Male source (`Nec/Pal/Bar/Dru`): `bEnable != 0` -> subtype `0x01` (`(-1 & 0xFFFFFFF7) + 0x0A = 0x01`), `bEnable == 0` -> subtype `0x0A` (10).

```asm
; D2Game:0x6FD10F5F..0x6FD10FA4
6fd10f5f: f6 40 0a 04             test   BYTE PTR [eax+0xa],0x4   ; Hardcore check
6fd10f63: 74 7d                   je     0x6fd10fe2               ; ignore if softcore
6fd10f65: 53                      push   ebx
6fd10f66: 8b 5c 24 10             mov    ebx,DWORD PTR [esp+0x10] ; pTargetPlayer
6fd10f6a: 56                      push   esi
6fd10f6b: 8b 74 24 18             mov    esi,DWORD PTR [esp+0x18] ; bEnable
6fd10f6f: 56                      push   esi
6fd10f70: 6a 01                   push   0x1                      ; relation bit 0x01 = LOOT
6fd10f72: 8b c3                   mov    eax,ebx
6fd10f74: 8b cf                   mov    ecx,edi                  ; pSourcePlayer
6fd10f76: 8b d5                   mov    edx,ebp                  ; pGame
6fd10f78: e8 e3 fc ff ff          call   0x6fd10c60               ; PARTY_UpdateRelationFlagAndSyncRoster
6fd10f81: 8b 47 04                mov    eax,DWORD PTR [edi+0x4]  ; dwClassId
6fd10f84: 83 f8 01                cmp    eax,0x1
6fd10f87: 76 05                   jbe    0x6fd10f8e
6fd10f89: 83 f8 06                cmp    eax,0x6
6fd10f8c: 75 0c                   jne    0x6fd10f9a
6fd10f8e: f7 de                   neg    esi
6fd10f90: 1b f6                   sbb    esi,esi
6fd10f92: 83 e6 f7                and    esi,0xfffffff7
6fd10f95: 83 c6 0b                add    esi,0xb                  ; female: enable->2, disable->11
6fd10f98: eb 0a                   jmp    0x6fd10fa4
6fd10f9a: f7 de                   neg    esi
6fd10f9c: 1b f6                   sbb    esi,esi
6fd10f9e: 83 e6 f7                and    esi,0xfffffff7
6fd10fa1: 83 c6 0a                add    esi,0xa                  ; male: enable->1, disable->10
```

When Player 2 clicks Player 1's corpse (`C2S 0x13` -> `0x6FC99934`), `PLAYER_CanLootCorpse` (`0x6FC97E70`, `k2-w3b8-113c.ts:188`) allows looting if `pPlayer->dwUnitId == dwOwnerGuid` OR `PARTY_TestPlayerRelationFlags(pOwner, pPlayer, 0x01) != 0`:

```asm
; D2Game:0x6FC97EA1..0x6FC97EFE
6fc97ea1: 39 46 0c                cmp    DWORD PTR [esi+0xc],eax
6fc97ea4: 75 08                   jne    0x6fc97eae
6fc97ea6: 5f                      pop    edi
6fc97ea7: b8 01 00 00 00          mov    eax,0x1
6fc97eac: 5e                      pop    esi
6fc97ead: c3                      ret
...
6fc97ef5: 6a 01                   push   0x1                      ; relation mask 0x01 = LOOT
6fc97ef7: e8 a4 83 07 00          call   0x6fd102a0               ; PARTY_TestPlayerRelationFlags
6fc97efc: 5f                      pop    edi
6fc97efd: 5e                      pop    esi
6fc97efe: c3                      ret
```

**Phase B recipe**: Player 1 (HC `0x24`) sends `5d 01 01 <p2_uid_le32>` to grant loot consent (`S2C 0x8C` + `S2C 0x5A` type `0x07` subtype `0x02` for Sorc or `0x01` for male), Player 1 exits town and dies (`mode=0 -> 17`, corpse spawned, `pClient+0x0A |= 0x08`), Player 2 sends `C2S 0x13` on Player 1's corpse (`0x6FC99934 -> 0x6FC97E70 -> 1`) to loot Player 1's equipped gear.

---

## 2. Hardcore `C2S 0x41` Respawn Refusal (`0x6FCF14B0` -> `0x6FC4D090`)

On player death (`0x6FC99E40` -> `PLRMODE_DEAD=0x11` finalizer), `*(u8*)(pClient + 0x0A) |= 0x08`, yielding `statusFlags = 0x2C` (`0x24 | 0x08`, `statusFlags & 0x0C == 0x0C`).
When a dead Hardcore player (`[pClient+0x0A] & 0x04`) sends `C2S 0x41`, `0x6FCF14B0` refuses respawn and invokes `CLIENT_NotifyAndDisconnectClient` (`0x6FC4D090(pClient, pGame, 3)`), broadcasting `S2C 0x5A` event `0x03`, unlinking/saving the client (`0x6FC6B7F0`), and sending `S2C 0xB0` + disconnect:

```asm
; D2Game:0x6FCF14D5..0x6FCF1509
6fcf14d5: 83 7b 10 11             cmp    DWORD PTR [ebx+0x10],0x11 ; PLRMODE_DEAD
6fcf14d9: 0f 85 62 01 00 00       jne    0x6fcf1641
...
6fcf14f5: f6 46 0a 04             test   BYTE PTR [esi+0xa],0x4    ; Hardcore flag
6fcf14f9: 74 11                   je     0x6fcf150c                ; Softcore -> respawn in town
6fcf14fb: 6a 03                   push   0x3
6fcf14fd: 57                      push   edi                       ; pGame
6fcf14fe: e8 8d bb f5 ff          call   0x6fc4d090                ; S2C 0x5A(3) + unlink + S2C 0xB0
6fcf1503: 5e                      pop    esi
6fcf1504: 5f                      pop    edi
6fcf1505: 33 c0                   xor    eax,eax
6fcf1507: 5b                      pop    ebx
6fcf1508: 59                      pop    ecx
6fcf1509: c2 08 00                ret    0x8
```

---

## 3. Classic (`pGame+0x70 == 0`) Ruleset: Weapon Swap, Stash & Act 4 Diablo Completion

### 3.1 Weapon Swap Disabled (`C2S 0x60` @ `0x6FCEF510`)

```asm
; D2Game:0x6FCEF510..0x6FCEF522 & 0x6FCEF556..0x6FCEF55D
6fcef51d: 8b 47 70                mov    eax,DWORD PTR [edi+0x70]  ; pGame->bExpansion
6fcef520: 85 c0                   test   eax,eax
6fcef522: 74 32                   je     0x6fcef556                ; Classic -> return 3 (no S2C 0x97)
...
6fcef556: 5f                      pop    edi
6fcef557: b8 03 00 00 00          mov    eax,0x3
6fcef55c: 5e                      pop    esi
6fcef55d: c2 08 00                ret    0x8
```

### 3.2 Classic Stash Dimensions (`Inventory.txt`)

- `Bank Page 1` (Classic, `bExpansion == 0`): `gridX = 6, gridY = 4` (rows `0..3` valid; rows `4..7` rejected).
- `Big Bank Page 1` (Expansion, `bExpansion == 1`): `gridX = 6, gridY = 8`.

### 3.3 Classic Act 4 Diablo Completion (`0x6FCDC342`, `0x6FCD9A30`, `0x6FCDB1FF`)

**Important 1.13c binary truth regarding `S2C 0x61`**: Exhaustive scanning of `D2Game.dll` proves `S2C 0x61` (`NET_SendPacket61` `0x6FCAAAC0` + inline emitters) is emitted at ONLY 6 sites — `0x6FC56989` (Tyrael LoD A4->A5, `0x05`), `0x6FC56A3C` (A2->A3, `0x03`), `0x6FC56808` (A3->A4, `0x04`), `0x6FC56AA3` (A1->A2, `0x02`), `0x6FCDB66A` (Harrogath portal `Obj 566`, `0x05`), and `0x6FC7FDF3` (Baal Destruction's End portal, `0x07`). **Classic Act 4 Diablo completion does NOT emit `S2C 0x61` in v1.13c `D2Game.dll`!** Instead, `pGame+0x70 == 0` executes three Classic-exclusive completion paths:

1. **Immediate Classic Endgame Event `S2C 0x89 0x0D`** (`ACT4Q3_OnDiabloKilled` @ `0x6FCDC342..0x6FCDC365` -> `0x6FC559C0` `QUESTS_SyncAndPkt89`):
   ```asm
   ; D2Game:0x6FCDC342..0x6FCDC365
   6fcdc342: 8b 4e 04                mov    ecx,DWORD PTR [esi+0x4]   ; pGame
   6fcdc345: 8b 41 70                mov    eax,DWORD PTR [ecx+0x70]  ; bExpansion
   6fcdc348: 85 c0                   test   eax,eax
   6fcdc34a: 75 1e                   jne    0x6fcdc36a                ; LoD skips 0x89 0x0D!
   6fcdc34c: 8b 81 f4 10 00 00       mov    eax,DWORD PTR [ecx+0x10f4]
   6fcdc352: c6 40 20 0d             mov    BYTE PTR [eax+0x20],0xd   ; S2C 0x89 0x0D (Classic victory countdown)
   6fcdc356: 6a 00                   push   0x0
   6fcdc358: bb c0 59 c5 6f          mov    ebx,0x6fc559c0
   6fcdc35d: 33 c0                   xor    eax,eax
   6fcdc35f: 8b f9                   mov    edi,ecx
   6fcdc361: e8 5a 39 02 00          call   0x6fcffcc0
   ```
   followed by `0x6FCD9B00` emitting `S2C 0x5D 0x17 0x02 0x00 0x00 0x00` and `0x6FCD9A30` updating `pClient+0x0A` with `actsPerDiff = (((wFlags & 0x20) | 0x80) >> 5) = 4` -> **`progression = 4`** (`4/8/12` in Classic Normal/NM/Hell, preserving `statusFlags & 0x20 == 0`):
   ```asm
   ; D2Game:0x6FCD9A8C..0x6FCD9AC6
   6fcd9a8c: 66 8b 4e 0a             mov    cx,WORD PTR [esi+0xa]
   6fcd9a90: 0f b6 c1                movzx  eax,cl
   6fcd9a93: 83 e0 20                and    eax,0x20
   6fcd9a96: 0d 80 00 00 00          or     eax,0x80
   6fcd9a9b: c1 e8 05                shr    eax,0x5                   ; 4 (Classic) vs 5 (LoD)
   6fcd9a9e: 8b f8                   mov    edi,eax
   6fcd9aa0: 0f af fa                imul   edi,edx                   ; nDiff * 4
   6fcd9aa9: 83 c7 04                add    edi,0x4                   ; 4 / 8 / 12
   ...
   6fcd9ac6: 66 89 56 0a             mov    WORD PTR [esi+0xa],dx
   ```
2. **Harrogath Portal `Obj 566` Suppressed on Tyrael Talk** (`ACT4Q3_OnTyraelTalkOpenHarrogathPortal` @ `0x6FCDB1FF..0x6FCDB21E`):
   ```asm
   6fcdb1ff: 8b 4e 04                mov    ecx,DWORD PTR [esi+0x4]
   6fcdb202: 8b 41 70                mov    eax,DWORD PTR [ecx+0x70]
   6fcdb205: 85 c0                   test   eax,eax
   6fcdb207: 74 16                   je     0x6fcdb21f                ; Classic: never spawns Obj 566
   ```
3. **90-Second Classic Endgame Timer (`0x6FCDBDC0` -> `0x6FCDBCE0`)**: at `GetTickCount - killTick > 0x15F90` (90,000 ms), Classic warps the player back to `L103` (`0x67`) and sends `S2C 0x5D 0x17 0x01 0x00 0x00 0x00` (if `w26` bit `0x0D` set) or `S2C 0x50 0x17 0x00 ...` (otherwise), then disconnects at `+0x17318` (95,000 ms). *(No `S2C 0x61` is emitted in any branch.)*

---

## 4. Hardcore `C2S 0x41` Disconnect & Player-Corpse Cleanup (`#2109` Kernel Fixes)

Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Game.dll`:

### 4.1 `CLIENT_NotifyAndDisconnectClient` (`D2Game:0x6FC4D090`)
When a dead Hardcore player (`[pClient+0x0A] & 0x04`, `dwAnimMode == 17`) sends `C2S 0x41`, `0x6FCF14B0` invokes `0x6FC4D090(pClient, pGame, 3)`, which broadcasts a 40-byte `S2C 0x5A` event (`5a 03 04 00 00 00 00 00 <charName[16]> <acctName[16]>`) via `0x6FCEBDB0`, removes and frees the client & player unit via `0x6FC6B7F0`, sends `S2C 0xB0`, and closes the D2Net connection (`0x6FC2A37C`):

```asm
6fc4d0e0: c6 44 24 14 5a          mov    BYTE PTR [esp+0x14],0x5a
6fc4d0e5: 88 4c 24 15             mov    BYTE PTR [esp+0x15],cl
6fc4d0e9: c6 44 24 16 04          mov    BYTE PTR [esp+0x16],0x4
...
6fc4d10d: e8 9e ec 09 00          call   0x6fcebdb0
6fc4d112: 8b 06                   mov    eax,DWORD PTR [esi]
6fc4d114: 6a 01                   push   0x1
6fc4d116: 55                      push   ebp
6fc4d117: e8 d4 e6 01 00          call   0x6fc6b7f0
6fc4d126: c6 44 24 44 b0          mov    BYTE PTR [esp+0x44],0xb0
6fc4d12b: e8 2e d2 fd ff          call   0x6fc2a35e
6fc4d130: 57                      push   edi
6fc4d131: e8 46 d2 fd ff          call   0x6fc2a37c
```

### 4.2 `CLIENTS_RemoveClientFromGameAndFree` (`D2Game:0x6FC6B7F0`) -> `SUNIT_FreeUnit` (`0x6FD020A0`) -> `PLAYER_DestroyPlayerUnitResources` (`0x6FC587E0`)
`0x6FC6BAE5` calls `SUNIT_FreeUnit(pGame, pPlayer)` (`0x6FD020A0`), whose `UNIT_PLAYER (0)` switch arm at `0x6FD02104` calls `0x6FC587E0`, which frees all player-owned corpse units via `PLAYER_FreePlayerCorpses` (`0x6FC579E0`) BEFORE clearing/freeing `pPlayer->pInventory`:

```asm
; D2Game:0x6FC6BADD..0x6FC6BC20 (inside 0x6FC6B7F0)
6fc6badd: 8b 8e a8 01 00 00       mov    ecx,DWORD PTR [esi+0x1a8]
6fc6bae3: 8b d7                   mov    edx,edi
6fc6bae5: e8 b6 65 09 00          call   0x6fd020a0
...
6fc6bc14: 8b d6                   mov    edx,esi
6fc6bc16: e8 d1 e6 fb ff          call   0x6fc2a2ec
6fc6bc1b: ff 8d 8c 00 00 00       dec    DWORD PTR [ebp+0x8c]

; D2Game:0x6FD02104..0x6FD02124 (SUNIT_FreeUnit case UNIT_PLAYER)
6fd02104: 8b c6                   mov    eax,esi
6fd02106: e8 35 dc 00 00          call   0x6fd0fd40
6fd0210b: 8b c6                   mov    eax,esi
6fd0210d: 8b df                   mov    ebx,edi
6fd0210f: e8 dc 65 f5 ff          call   0x6fc586f0
6fd02114: 57                      push   edi
6fd02115: 8b c6                   mov    eax,esi
6fd02117: e8 24 a7 fb ff          call   0x6fcbc840
6fd0211c: 8b c6                   mov    eax,esi
6fd0211e: 8b cf                   mov    ecx,edi
6fd02120: e8 bb 66 f5 ff          call   0x6fc587e0

; D2Game:0x6FC587FE..0x6FC5881A (PLAYER_DestroyPlayerUnitResources)
6fc587fe: 53                      push   ebx
6fc587ff: e8 4c 1f 0a 00          call   0x6fcfa750
6fc58804: 8b c7                   mov    eax,edi
6fc58806: e8 d5 f1 ff ff          call   0x6fc579e0   ; PLAYER_FreePlayerCorpses
6fc5880b: 57                      push   edi
6fc5880c: 53                      push   ebx
6fc5880d: e8 fe 88 0a 00          call   0x6fd01110   ; SUNIT_ClearUnitInventoryItems
6fc58812: 8b 47 60                mov    eax,DWORD PTR [edi+0x60]
6fc58815: 50                      push   eax
6fc58816: e8 7b 25 fd ff          call   0x6fc2ad96   ; INVENTORY_FreeInventory
```

**TS Fixes Applied (`#2109`)**:
1. `src/d2kern-113c/game/replay-final11-113c.ts` (`SUNIT_FreeUnit113c`, `case 0`) + `src/d2kern-113c/game/k2-laneK-0x6fc5-w1-113c.ts` (`PLAYER_FreePlayerCorpses_6FC579E0_113c`): routes player-unit teardown through the canonical `@va 0x6FC579E0` corpse-free loop (registered via `registerFreePlayerCorpses113c` in `k2-w14b1-113c.ts`) before `SUNIT_ClearUnitInventoryItems113c`, with self-guard `pCorpseUnit !== player`, so player corpses are freed alongside the player unit (`t0 = []` matching real `D2Game.dll`).
2. `src/server/net/d2gs-kernel-bridge-113c.ts` (`isClientLinkedInGame`, matching `D2Game:0x6FC4D980` below) & `src/server/net/local-kernel-d2gs-adapter-113c.ts` (`exportD2s`): `CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c` does **not** overwrite `[pClient+0x04]` or `[pClient+0x174]` before `Fog.#10046` (verified by K6 real-DLL vectors `0x6FC6B7F0`, `0x6FCF14B0`, `0x6FC4D090`, `0x6FC4DC70`, `0x6FC4E160`); instead it unlinks `pClient` from `pGame->pClientList (+0x88)` (next `+0x4A8`) and decrements `pGame+0x8C`, and `D2Game:0x6FC4D980` iterates strictly over `pGame+0x88`:

```asm
6fc4d980:	8b 87 88 00 00 00    	mov    eax,DWORD PTR [edi+0x88]
6fc4d986:	85 c0                	test   eax,eax
6fc4d988:	74 1b                	je     0x6fc4d9a5
6fc4d98a:	56                   	push   esi
6fc4d98b:	eb 03                	jmp    0x6fc4d990
6fc4d98d:	8d 49 00             	lea    ecx,[ecx+0x0]
6fc4d990:	8b b0 a8 04 00 00    	mov    esi,DWORD PTR [eax+0x4a8]
6fc4d996:	6a 01                	push   0x1
6fc4d998:	57                   	push   edi
6fc4d999:	e8 62 fb ff ff       	call   0x6fc4d500
6fc4d99e:	85 f6                	test   esi,esi
6fc4d9a0:	8b c6                	mov    eax,esi
6fc4d9a2:	75 ec                	jne    0x6fc4d990
6fc4d9a4:	5e                   	pop    esi
6fc4d9a5:	c2 04 00             	ret    0x4
```

Both `D2gsKernelBridge113c` (`stepFrame` / `syncLivePlayerRoomAndAreaState`) and `LocalKernelD2gsAdapter113c.exportD2s()` therefore test `pGame+0x88` membership so post-disconnect frames skip `0x6FC4BE20` and `exportD2s()` avoids dereferencing the freed `pPlayer` while still exporting `pClient+0x0A` (`statusFlags = 0x2C`).

---

## 5. Classic Item Bitstream `wItemFormat = 2` vs `dwSaveVersion = 0x60` (`#2109` Fix)

Real 1.13c Classic (`pGame+0x70 == 0`) assigns 10-bit `wItemFormat = 2` (`pItemData+0x30`) to newly generated items (vs `101` in LoD 1.10–1.13c). `D2Common.dll` (`#11145` @ `0x6FD7C470`) passes the outer `dwSaveVersion` (`0x60` = 96, pushed at `0x6FD7CF92`/`0x6FD7CFF4`) separately from the 10-bit `wItemFormat` read from the bitstream. Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Common.dll`:

```asm
; D2Common:0x6FD7C0C0 (compact decoder) — reads 10-bit wItemFormat into [pItemData+0x30],
; then compares outer dwSaveVersion ([esp+0x14] / ebx = 0x60), NOT wItemFormat:
6fd7c0c1: 6a 0a                   push   0xa
6fd7c0c3: 57                      push   edi
6fd7c0c6: e8 ff d1 fd ff          call   0x6fd592ca
...
6fd7c10e: 66 89 41 30             mov    WORD PTR [ecx+0x30],ax
...
6fd7c2d7: 83 7c 24 14 5c          cmp    DWORD PTR [esp+0x14],0x5c
6fd7c3ef: 83 fb 56                cmp    ebx,0x56
6fd7c424: 83 fb 5d                cmp    ebx,0x5d

; D2Common:0x6FD7A600 (non-compact decoder) — compares outer dwSaveVersion ([esp+0x4c] = 0x60):
6fd7ace7: 83 7c 24 4c 56          cmp    DWORD PTR [esp+0x4c],0x56   ; realm-data bit
6fd7ad0e: 83 7c 24 4c 5d          cmp    DWORD PTR [esp+0x4c],0x5d   ; 3rd realm dword
6fd7ad35: 83 f8 5d                cmp    eax,0x5d                    ; SaveBits vs SaveBits109
6fd7ae42: 83 7c 24 4c 5f          cmp    DWORD PTR [esp+0x4c],0x5f   ; stat72.saveBits (9) vs 8
6fd7b1e9: 83 7c 24 4c 50          cmp    DWORD PTR [esp+0x4c],0x50   ; 9-bit vs 8-bit quantity
6fd7b27f: 83 f8 54                cmp    eax,0x54                    ; 5-bit setBonusMask

; D2Common:0x6FD7C5CA..0x6FD7C5FE (D2Common.#11145 forwards [esp+0x3c] = dwSaveVersion = 0x60)
6fd7cf92: 6a 60                   push   0x60
6fd7cff4: 6a 60                   push   0x60
```

**Bug & Class-of-Bug Sweep**: `src/netproto/d2gs/items/item-bitstream.ts` previously compared the 10-bit `wItemFormat` (`version = 2` on Classic) against `0x50/0x54/0x56/0x5c/0x5d/0x5f` at all 18 decode & encode sites, skipping the 1-bit realm-data flag and reading 8-bit instead of 9-bit `curDurability` (shifting the 9-bit `0x1FF` stat terminator to `0x1FC = 508` -> `Missing ItemStatCost entry for statId=508`). Fixed across all 18 decode/encode sites via `resolveItemSaveVersion(wItemFormat, options?.saveVersion)` (defaulting Classic `wItemFormat <= 2` to `0x60` and honoring explicit `saveVersion`). Verified against all 7 real-DLL Classic Normal Uniques (`wItemFormat = 2`) in `k9-long-classic-a4-diablo.d2s` and 28/28 existing bitstream unit tests.

## 6. Classic Shield Block Chance (`D2Game:0x6FCFB790 -> D2Common.#10212 0x6FD81D20`)

In `k9-long-classic-a4-diablo` (Lv65 Classic Sorceress equipped with `gts` The Ward, `stat 20 = 26`, `CharStats[1].BlockFactor = 20`, `Dex = 55`, `pGame+0x6A = 3` SP, `pGame+0x70 = 0` Classic, `pGame+0x74 = 0`), real `D2Game.dll` blocked at F901 (`S2C 0x0D` action `0x12`, `hitClass 0x3d`) while TS took a get-hit (`0x13`, `0x2d`). Root cause: `SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c` (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`) checked `u32(pGame+0x70) !== 0 || u8(pGame+0x6a) !== 0 || u32(pGame+0x74) !== 0`, conflating `pGame+0x6A` (`nGameType = 3` for single-player, used for `MonLvl.txt` ladder/SP tables) with `pGame+0x70` (`bExpansion = 0` in Classic). Because `0x6A == 3`, TS passed `bApplyDexFormula = 1` -> `floor(46 * (55 - 15) / (65 * 2)) = 14%` instead of Classic's flat `46%`!

Exact `/usr/bin/objdump -d -M intel` proof from `samples/d2/D2Game.dll` (`0x6FCFB7A9..0x6FCFB7F4`) — reads **only** `DWORD PTR [pGame+0x70]`:

```asm
6fcfb7a9:	8b 44 24 0c          	mov    eax,DWORD PTR [esp+0xc]
6fcfb7ad:	8b 48 70             	mov    ecx,DWORD PTR [eax+0x70]
6fcfb7b0:	53                   	push   ebx
6fcfb7b1:	51                   	push   ecx
6fcfb7b2:	56                   	push   esi
6fcfb7b3:	e8 26 f0 f2 ff       	call   0x6fc2a7de
6fcfb7b8:	8b d8                	mov    ebx,eax
6fcfb7ba:	85 db                	test   ebx,ebx
6fcfb7bc:	7f 0e                	jg     0x6fcfb7cc
```

And `samples/d2/D2Common.dll` (`0x6FD81E41..0x6FD81E89`, `D2Common.#10212` `UNITS_GetBlockChance(pUnit, bApplyDexFormula)`): skips the `(dex - 15) * block / (2 * max(lvl, 1))` expansion scaling whenever `bApplyDexFormula == 0`, capping directly at `0x4B` (75%):

```asm
6fd81e41:	0f b6 48 49          	movzx  ecx,BYTE PTR [eax+0x49]
6fd81e45:	8b 44 24 18          	mov    eax,DWORD PTR [esp+0x18]
6fd81e49:	03 f9                	add    edi,ecx
6fd81e4b:	85 c0                	test   eax,eax
6fd81e4d:	5d                   	pop    ebp
6fd81e4e:	74 2f                	je     0x6fd81e7f
6fd81e50:	6a 00                	push   0x0
6fd81e52:	6a 02                	push   0x2
6fd81e54:	56                   	push   esi
6fd81e55:	e8 16 6d 00 00       	call   0x6fd88b70
6fd81e5a:	6a 00                	push   0x0
6fd81e5c:	6a 0c                	push   0xc
6fd81e5e:	56                   	push   esi
6fd81e5f:	8b d8                	mov    ebx,eax
6fd81e61:	e8 0a 6d 00 00       	call   0x6fd88b70
6fd81e66:	8b c8                	mov    ecx,eax
6fd81e68:	83 f9 01             	cmp    ecx,0x1
6fd81e6b:	7f 05                	jg     0x6fd81e72
6fd81e6d:	b9 01 00 00 00       	mov    ecx,0x1
6fd81e72:	8d 43 f1             	lea    eax,[ebx-0xf]
6fd81e75:	0f af c7             	imul   eax,edi
6fd81e78:	99                   	cdq
6fd81e79:	03 c9                	add    ecx,ecx
6fd81e7b:	f7 f9                	idiv   ecx
6fd81e7d:	8b f8                	mov    edi,eax
6fd81e7f:	83 ff 4b             	cmp    edi,0x4b
6fd81e82:	7d 08                	jge    0x6fd81e8c
6fd81e84:	8b c7                	mov    eax,edi
```

Sibling sweep across `src/d2kern-113c/game/`: all other `u8(pGame+0x6a) !== 0 || u32(pGame+0x74) !== 0` sites are `MonLvl.txt` / AI-delay single-player-or-ladder checks matching `D2Game.dll` (`cmp byte [pGame+0x6A], 0; jnz; cmp dword [pGame+0x74], 0`, e.g. `0x6FC94ED3`), while `0x6FCFB790` (`k2-real-s2c-combat-113c.ts`) was the sole `UNITS_GetBlockChance` site mistakenly ORing `+0x6A` and `+0x74` into `bExpansion`.

---

## 7. Phase B — 2-Client Hardcore Party Loot-Corpse Consent & `D2Game:0x6FCBBEB0` / `D2Common.#11134` Corpse Party-ID Fix (`k9-long-hardcore-party-loot`)

Recording `k9-long-hardcore-party-loot` (2-client Hardcore `statusFlags = 0x24`, `gameType = 2`, `seed = 12345`, Client 1 `Oracle` Lv1 Sorceress equipped with `cap@1, sst@4, lbl@8, lbt@9, lgl@10`, Client 2 `HcAlly` Lv20 Sorceress joining at `joinFrame = 4` with `sst@4` equipped and 36 free inventory cells) matched `1,815 / 1,818` frames on the first run and exposed one exact 1.13c defect causing all 3 differing frames (`F1383` cid=1 `S2C 0x75 03000000 0300...` vs `ffff...`, `F1633` cid=1 corpse 250-frame `0x6FCBC620` `S2C 0x90 + 0x7F`, and `F1672` cid=2 `S2C 0x75 03000000 0300...` vs `ffff...`):

### 7.1 Exact Verbatim Disassembly Proof

`D2Game:0x6FCBBEB0` (`PARTY_GetPartyIdForUnit`) initializes `eax = [pUnit+0x0C]`, then if `pUnit->pInventory (+0x60) != NULL`, calls `0x6FC2AF34` (IAT `0x6FD18A0C` -> `D2Common.dll` ordinal **`#11134`** @ `0x6FD6DE50`, which returns `[pInventory+0x24]` when `[pInventory] == 0x01020304`, else `-1`). In `D2Common:#10387` (`0x6FD6E710`, RVA `0x1e710`, `INVENTORY_AllocInventory`), field `+0x24` (historically named `dwLeftItemGuid` in `D2InventoryStrc` layout metadata, actually **`dwOwnerId`**) is unconditionally initialized to `[pOwnerUnit+0x0C]`, and on player corpse creation (`k2-w15b1-113c.ts:1564`, `playersave-load-113c.ts:425`) `D2Common.#10268` (`0x6FD6DE70`) sets `[pCorpseInv+0x24] = dwOwnerPlayerGuid`. Because `0x6FCBBEC7` overwrites `eax`, a corpse unit (`uid = 3`, `pInv+0x24 = 1`) resolves its owning player's party ID (`0x0003`) instead of `0xFFFF`!

Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Game.dll` (`0x6FCBBEB0..0x6FCBBF33`):

```asm
6fcbbeb0:	56                   	push   esi
6fcbbeb1:	8b f0                	mov    esi,eax
6fcbbeb3:	85 f6                	test   esi,esi
6fcbbeb5:	75 05                	jne    0x6fcbbebc
6fcbbeb7:	83 c8 ff             	or     eax,0xffffffff
6fcbbeba:	eb 03                	jmp    0x6fcbbebf
6fcbbebc:	8b 46 0c             	mov    eax,DWORD PTR [esi+0xc]
6fcbbebf:	8b 4e 60             	mov    ecx,DWORD PTR [esi+0x60]
6fcbbec2:	85 c9                	test   ecx,ecx
6fcbbec4:	74 06                	je     0x6fcbbecc
6fcbbec6:	51                   	push   ecx
6fcbbec7:	e8 68 f0 f6 ff       	call   0x6fc2af34
6fcbbecc:	83 3e 00             	cmp    DWORD PTR [esi],0x0
6fcbbecf:	74 07                	je     0x6fcbbed8
6fcbbed1:	68 7b 02 00 00       	push   0x27b
6fcbbed6:	eb 09                	jmp    0x6fcbbee1
6fcbbed8:	85 ff                	test   edi,edi
6fcbbeda:	75 1f                	jne    0x6fcbbefb
6fcbbedc:	68 7c 02 00 00       	push   0x27c
6fcbbee1:	e8 f4 e3 f6 ff       	call   0x6fc2a2da
6fcbbee6:	50                   	push   eax
6fcbbee7:	68 f9 9f d1 6f       	push   0x6fd19ff9
6fcbbeec:	e8 d1 e3 f6 ff       	call   0x6fc2a2c2
6fcbbef1:	83 c4 0c             	add    esp,0xc
6fcbbef4:	6a ff                	push   0xffffffff
6fcbbef6:	e8 41 6b f6 ff       	call   0x6fc22a3c
6fcbbefb:	8b 8f 2c 1d 00 00    	mov    ecx,DWORD PTR [edi+0x1d2c]
6fcbbf01:	85 c9                	test   ecx,ecx
6fcbbf03:	74 24                	je     0x6fcbbf29
6fcbbf05:	8b 51 04             	mov    edx,DWORD PTR [ecx+0x4]
6fcbbf08:	85 d2                	test   edx,edx
6fcbbf0a:	74 1d                	je     0x6fcbbf29
6fcbbf0c:	8d 64 24 00          	lea    esp,[esp+0x0]
6fcbbf10:	8b 4a 04             	mov    ecx,DWORD PTR [edx+0x4]
6fcbbf13:	85 c9                	test   ecx,ecx
6fcbbf15:	74 0b                	je     0x6fcbbf22
6fcbbf17:	39 01                	cmp    DWORD PTR [ecx],eax
6fcbbf19:	74 14                	je     0x6fcbbf2f
6fcbbf1b:	8b 49 04             	mov    ecx,DWORD PTR [ecx+0x4]
6fcbbf1e:	85 c9                	test   ecx,ecx
6fcbbf20:	75 f5                	jne    0x6fcbbf17
6fcbbf22:	8b 52 08             	mov    edx,DWORD PTR [edx+0x8]
6fcbbf25:	85 d2                	test   edx,edx
6fcbbf27:	75 e7                	jne    0x6fcbbf10
6fcbbf29:	66 0d ff ff          	or     ax,0xffff
6fcbbf2d:	5e                   	pop    esi
6fcbbf2e:	c3                   	ret
6fcbbf2f:	66 8b 02             	mov    ax,WORD PTR [edx]
6fcbbf32:	5e                   	pop    esi
6fcbbf33:	c3                   	ret
```

Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Common.dll` (`#11134` @ `0x6FD6DE50` & `#10387` @ `0x6FD6E710`):

```asm
; D2Common.#11134 (0x6FD6DE50): returns pInventory->dwOwnerId (+0x24) or -1
6fd6de50:	8b 44 24 04          	mov    eax,DWORD PTR [esp+0x4]
6fd6de54:	85 c0                	test   eax,eax
6fd6de56:	74 08                	je     0x6fd6de60
6fd6de58:	81 38 04 03 02 01    	cmp    DWORD PTR [eax],0x1020304
6fd6de5e:	74 06                	je     0x6fd6de66
6fd6de60:	83 c8 ff             	or     eax,0xffffffff
6fd6de63:	c2 04 00             	ret    0x4
6fd6de66:	8b 40 24             	mov    eax,DWORD PTR [eax+0x24]
6fd6de69:	c2 04 00             	ret    0x4

; D2Common.#10387 (0x6FD6E751..0x6FD6E76D): initializes [pInv+0x24] = [pOwner+0x0c]
6fd6e751:	c7 02 04 03 02 01    	mov    DWORD PTR [edx],0x1020304
6fd6e757:	89 5a 04             	mov    DWORD PTR [edx+0x4],ebx
6fd6e75a:	89 72 08             	mov    DWORD PTR [edx+0x8],esi
6fd6e75d:	5f                   	pop    edi
6fd6e75e:	74 09                	je     0x6fd6e769
6fd6e760:	89 56 60             	mov    DWORD PTR [esi+0x60],edx
6fd6e763:	8b 76 0c             	mov    esi,DWORD PTR [esi+0xc]
6fd6e766:	89 72 24             	mov    DWORD PTR [edx+0x24],esi
6fd6e769:	8b c2                	mov    eax,edx
6fd6e76b:	5e                   	pop    esi
6fd6e76c:	5b                   	pop    ebx
6fd6e76d:	c2 08 00             	ret    0x8
```

This single fix also explains `F1633` (`1383 + 250`, corpse 250-frame timer invoking `D2Game:0x6FCBC620` -> `0x6FCBBEB0` -> `0x6FCAE2A0`, where `pMemberUnit !== pCorpse` holds for both `uid=2` -> `S2C 0x90` and `uid=1` -> `S2C 0x7F`) and `F1383`/`F1672` (`D2Game:0x6FCAD120` `NET_SendPacket75` calling `0x6FCBBEB0` at `0x6FCAD18C`):

```asm
; D2Game:0x6FCAD17B..0x6FCAD199 (NET_SendPacket75 -> 0x6FCBBEB0 -> wPartyId at pkt+5)
6fcad17b:	8b be 80 00 00 00    	mov    edi,DWORD PTR [esi+0x80]
6fcad181:	85 ff                	test   edi,edi
6fcad183:	74 0e                	je     0x6fcad193
6fcad185:	83 3e 00             	cmp    DWORD PTR [esi],0x0
6fcad188:	75 09                	jne    0x6fcad193
6fcad18a:	8b c6                	mov    eax,esi
6fcad18c:	e8 1f ed 00 00       	call   0x6fcbbeb0
6fcad191:	eb 05                	jmp    0x6fcad198
6fcad193:	b8 ff ff 00 00       	mov    eax,0xffff
6fcad198:	53                   	push   ebx
6fcad199:	66 89 44 24 15       	mov    WORD PTR [esp+0x15],ax

; D2Game:0x6FCBC65C..0x6FCBC6B3 (corpse 250f periodic party sync -> 0x6FCBBEB0 -> 0x6FCAE2A0)
6fcbc65c:	8b c3                	mov    eax,ebx
6fcbc65e:	e8 4d f8 ff ff       	call   0x6fcbbeb0
6fcbc663:	66 3d ff ff          	cmp    ax,0xffff
6fcbc667:	74 53                	je     0x6fcbc6bc
...
6fcbc6a7:	3b fb                	cmp    edi,ebx
6fcbc6a9:	74 09                	je     0x6fcbc6b4
6fcbc6ab:	8b 44 24 10          	mov    eax,DWORD PTR [esp+0x10]
6fcbc6af:	e8 ec 1b ff ff       	call   0x6fcae2a0
```

### 7.2 `D2Game:0x6FC99910` (`PLAYER_LootPlayerCorpseUnit`) Corpse-Loot Verification

Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Game.dll` (`0x6FC9991A..0x6FC999E6`):

```asm
6fc9991a:	6a 07                	push   0x7
6fc9991c:	55                   	push   ebp
6fc9991d:	8b f0                	mov    esi,eax
6fc9991f:	8b f9                	mov    edi,ecx
6fc99921:	e8 68 0d f9 ff       	call   0x6fc2a68e
6fc99926:	85 c0                	test   eax,eax
6fc99928:	0f 84 d0 00 00 00    	je     0x6fc999fe
6fc9992e:	8b c5                	mov    eax,ebp
6fc99930:	8b ce                	mov    ecx,esi
6fc99932:	8b d7                	mov    edx,edi
6fc99934:	e8 37 e5 ff ff       	call   0x6fc97e70
6fc99939:	85 c0                	test   eax,eax
6fc9993b:	0f 84 bd 00 00 00    	je     0x6fc999fe
6fc99941:	8b 45 60             	mov    eax,DWORD PTR [ebp+0x60]
6fc99944:	50                   	push   eax
6fc99945:	e8 ea 15 f9 ff       	call   0x6fc2af34
...
6fc9997d:	56                   	push   esi
6fc9997e:	57                   	push   edi
6fc9997f:	8b c5                	mov    eax,ebp
6fc99981:	e8 da cd 05 00       	call   0x6fcf6760
...
6fc999c1:	c6 44 24 14 8e       	mov    BYTE PTR [esp+0x14],0x8e
6fc999c6:	89 44 24 1a          	mov    DWORD PTR [esp+0x1a],eax
6fc999ca:	c6 44 24 15 00       	mov    BYTE PTR [esp+0x15],0x0
6fc999cf:	e8 3c 62 06 00       	call   0x6fcffc10
...
6fc999de:	e8 bd 86 06 00       	call   0x6fd020a0
6fc999e3:	56                   	push   esi
6fc999e4:	6a 5d                	push   0x5d
6fc999e6:	e8 e5 65 06 00       	call   0x6fcfffd0
```

### 7.3 Class-of-Bug Sweep & TS Fixes Applied

1. **All 5 `D2Game.dll` callers of `0x6FC2AF34` (`D2Common.#11134`) audited**: `0x6FC57C49` (`playersave-load-113c.ts:1107`), `0x6FC97E9C` (`k2-w3b8-113c.ts:177`), `0x6FC99945` (`k2-w9b1-113c.ts:1335`), `0x6FC9B3BB` (`boot-init-gap-a-113c.ts:3803/4100/4137`) all used the return value; `0x6FCBBEC7` (`src/d2kern-113c/game/boot-init-gap-b-113c.ts:1104`, `D2GAME_PARTY_GetPartyIdForUnit113c`) was the **sole** caller discarding `eax`. Fixed to `dwUnitId = INVENTORY_GetLeftItemGuid113c(mem, pInventory) >>> 0` (strictly exact, no fallback).
2. **All hand-allocated `D2InventoryStrc` (`dwSignature = 0x01020304`) sites in `src/` audited**:
   - `src/server/net/d2gs-kernel-bridge-113c.ts:6351` (player creation): added `m.set(pInventory, D2InventoryStrc.dwLeftItemGuid, unitId)` (matching `D2Common:0x6FD6E763..0x6FD6E766`).
   - `src/d2kern-113c/game/k3-merc-hireable-replay-113c.ts:272,338` (merc hydration / temp inv): populated `+0x24 = m.u32(pMon + 0x0c)` (and `+0x08 = pMon`).
   - `src/d2kern-113c/game/k4-s2c-d2tv-evaluators-113c.ts:262` (socketed item inv): populated `+0x24 = itemGuid >>> 0`.
   - `src/d2kern-113c/common/inventory.ts:1095` (`INVENTORY_AllocInventory113c`) already populates `+0x24`; `:3528/:3535` (`0x6FD71C50`) have `pOwner = 0` matching `0x6FD6E75E`.
3. **Synthetic mock `pInv` setups updated** (only 3 legacy K1/K2 tests omitted `+0x24` or had `0x10203040` typo / pre-`unitId` `AllocInventory`): `tests/oracle/k1/laneJ3-f1-f2-b.test.ts`, `tests/oracle/k2/w5b8.test.ts`, `tests/oracle/k2/k2-disasm-verified-wave4.test.ts`.
4. **Frozen real-DLL 2-client proof (`k9-long-hardcore-party-loot`)**: **`1,818 / 1,818`** F3+ frames, **`1,384 / 1,384`** compared S2C packets (`cid=1: 878/878` [`770` raw F3+ trace packets = `708` in-frame + `62` post-join, plus `4×27` expanded trailing-zero bytes from four 34B `0x3E` packets at F617/F819/F849/F1194], `cid=2: 506/506` [`503` raw F3+ trace packets = `476` in-frame + `27` post-join], `89` total `s2cPostByClient`, `0` dropped, `0` strict violations, `joinSyncMatches: true`):
   - `F6->F7` & `F10->F11`: `C2S 0x5E` party invite/accept -> both in party `0x0003` (`S2C 0x8D ... 0300`).
   - `F14->F15`: `C2S 0x5D 01 01 02000000` (grant loot) -> `S2C 0x8C 01000000 02000000 0100`, `S2C 0x75`, and on cid=2 `S2C 0x5A 07 04 01000000 02...` (female Sorc loot-granted notice).
   - `F18->F19`: `C2S 0x5D 01 00 02000000` (revoke loot) -> `S2C 0x8C ... 0000` + cid=2 `S2C 0x5A 07 09 01000000 0b...` (loot-revoked notice).
   - `F22->F23`: `C2S 0x5D 01 01 02000000` (re-grant loot) -> `S2C 0x8C ... 0100` + cid=2 `S2C 0x5A 07 04 01000000 02...`.
   - `F1359`: Client 1 dies to Fallen (`0x13`) -> BOTH clients receive `S2C 0x5A 06 04 13000000 01 Oracle...`.
   - `F1383`: `PLRMODE_DEAD (17)` + corpse `uid = 3` at `(5704, 5756)`, `S2C 0x8E 01 01000000 03000000`, `S2C 0x75 03000000 0300...` (owner's party ID `0x0003`!), 5 items moved to corpse.
   - `F1633`: Corpse 250-frame `0x6FCBC620` -> cid=1 `S2C 0x90 02000000 ...` + `S2C 0x7F 010000 01000000 0200`.
   - `F1672`: Client 2 enters sight of corpse `3` -> `S2C 0x59 03...`, `S2C 0x75 03000000 0300...`, `S2C 0x74 00 01000000 03000000`.
   - `F1790->F1791`: Client 2 `C2S 0x13 00000000 03000000` -> BOTH clients receive `S2C 0x8E 00 02000000 03000000`, `S2C 0x0A 00 03000000` (corpse freed), 4× `S2C 0x9D 06` (`cap@1, lbl@8, lbt@9, lgl@10`) + `0x47`/`0x48`, and Client 2 receives `S2C 0x9C 04` (`sst` -> inventory, since Client 2 already has `sst@4` equipped!) + `S2C 0x2C ... 5d00`. Client 1 live `exportD2s()[0x24] === 0x2C` (`statusFlags & 0x0C === 0x0C`).

### 7.4 Post-`0x6FC6B7F0` Client-List Guards & Pre-Free Character Save (`0x6FCEAE9E`, `0x6FC4DC8F`, `0x6FC6B835`)

After Hardcore `C2S 0x41` (`0x6FCF14B0 -> 0x6FC4D090 -> 0x6FC6B7F0`), `D2Game.dll` (1) saves the live player character BEFORE unlinking `pClient` or freeing `pPlayer` (`0x6FC4D114: push 0x1` -> `0x6FC6B835..0x6FC6B847 -> 0x6FC4C910`), and (2) rejects any subsequent Queue 0 (`C2S 0x69` @ `0x6FC4DC8F..0x6FC4DCBA`) or Queue 1 (`0x6FCEAE9E..0x6FCEAEC0`) packets whose `dwClientId` is no longer linked in `pGame->pClientList (+0x88, next +0x4A8)`. `SUNIT_FreeUnit` (`0x6FC587E0`) also calls `PLAYER_FreePlayerCorpses` (`0x6FC579E0`) unconditionally at `0x6FC58806`.

Verbatim `/usr/bin/objdump -d -M intel samples/d2/D2Game.dll`:

```asm
; Queue 1 dispatch (0x6FCEAE9E..0x6FCEAEC0): drop if dwClientId absent from pGame+0x88
6fceae9e:	8b 87 88 00 00 00    	mov    eax,DWORD PTR [edi+0x88]
6fceaea4:	85 c0                	test   eax,eax
6fceaea6:	74 72                	je     0x6fceaf1a
6fceaea8:	39 30                	cmp    DWORD PTR [eax],esi
6fceaeaa:	74 17                	je     0x6fceaec3
6fceaeac:	8b 80 a8 04 00 00    	mov    eax,DWORD PTR [eax+0x4a8]
6fceaeb2:	85 c0                	test   eax,eax
6fceaeb4:	75 f2                	jne    0x6fceaea8
6fceaeb6:	8b c7                	mov    eax,edi
6fceaeb8:	e8 e3 ec f5 ff       	call   0x6fc49ba0
6fceaebd:	5f                   	pop    edi
6fceaebe:	5e                   	pop    esi
6fceaebf:	5b                   	pop    ebx
6fceaec0:	c2 04 00             	ret    0x4

; Queue 0 C2S 0x69 LeaveGame (0x6FC4DC8F..0x6FC4DCBA): no-op if dwClientId absent from pGame+0x88
6fc4dc8f:	8b 87 88 00 00 00    	mov    eax,DWORD PTR [edi+0x88]
6fc4dc95:	85 c0                	test   eax,eax
6fc4dc97:	74 15                	je     0x6fc4dcae
6fc4dc99:	8d a4 24 00 00 00 00 	lea    esp,[esp+0x0]
6fc4dca0:	39 28                	cmp    DWORD PTR [eax],ebp
6fc4dca2:	74 19                	je     0x6fc4dcbd
6fc4dca4:	8b 80 a8 04 00 00    	mov    eax,DWORD PTR [eax+0x4a8]
6fc4dcaa:	85 c0                	test   eax,eax
6fc4dcac:	75 f2                	jne    0x6fc4dca0
6fc4dcae:	8b c7                	mov    eax,edi
6fc4dcb0:	e8 eb be ff ff       	call   0x6fc49ba0
6fc4dcb5:	5f                   	pop    edi
6fc4dcb6:	5d                   	pop    ebp
6fc4dcb7:	83 c4 28             	add    esp,0x28
6fc4dcba:	c2 08 00             	ret    0x8

; 0x6FC4D090 -> 0x6FC6B7F0 (bSendSave = 1) -> 0x6FC4C910 save BEFORE unlink/SUNIT_FreeUnit
6fc4d112:	8b 06                	mov    eax,DWORD PTR [esi]
6fc4d114:	6a 01                	push   0x1
6fc4d116:	55                   	push   ebp
6fc4d117:	e8 d4 e6 01 00       	call   0x6fc6b7f0

6fc6b835:	83 7c 24 2c 01       	cmp    DWORD PTR [esp+0x2c],0x1
6fc6b83a:	75 10                	jne    0x6fc6b84c
6fc6b83c:	55                   	push   ebp
6fc6b83d:	8b cb                	mov    ecx,ebx
6fc6b83f:	8b c5                	mov    eax,ebp
6fc6b841:	e8 9a e7 ff ff       	call   0x6fc69fe0
6fc6b846:	50                   	push   eax
6fc6b847:	e8 c4 10 fe ff       	call   0x6fc4c910

; 0x6FC587E0 -> unconditional 0x6FC579E0 (PLAYER_FreePlayerCorpses)
6fc58804:	8b c7                	mov    eax,edi
6fc58806:	e8 d5 f1 ff ff       	call   0x6fc579e0
```

- **TS alignment**: `D2gsKernelBridge113c.isClientLinkedInGame(pClient)` (now public, sparse-memory-guarded with `hasLoadedU32_113c` and reused by `LocalKernelD2gsAdapter113c.exportD2s()`) and `hasLivePlayerUnit(entry)` guard Queue 0 (`handleSystemQueue0Packet`, incl. `C2S 0x69`), Queue 1 (`handleGameplayQueue1Packet`), all 8 `getPlayer*` accessors, and all active-client broadcast/mutation helpers (while keeping `flushAllClientQueuesToSink()` draining queued disconnect packets such as `S2C 0x5A 0x03 0x04`). `registerBeforeClientFreeSaveHook113c` (`WeakMap<SparseMemory113c, Map<pGame, hook>>` in `k2-w14b1-113c.ts`, zero writes to `SparseMemory113c`) fires at `bSendSave === 1` so `LocalKernelD2gsAdapter113c` snapshots the live pre-free `.d2s` (preserving Lv20 `gf` attributes and post-loot inventory without resurrecting looted items). `SUNIT_FreeUnit113c` (`replay-final11-113c.ts`) directly imports and calls canonical `PLAYER_FreePlayerCorpses_6FC579E0_113c` unconditionally in `case 0` (matching `D2Game:0x6FC58806` and the existing `k2-laneI`/`k2-laneJ` direct runtime imports, with zero module-init registry side effects).
