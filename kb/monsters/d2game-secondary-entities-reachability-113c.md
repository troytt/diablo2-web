# Secondary Entities Reachability Audit (`D2Game.dll` v1.13c + MPQ/DS1)

> Authoritative ground truth for Gitea Issue `#2109` (`[K9-15]`).
> Every claim below is verified directly against shipped v1.13c MPQ tables (`Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq`),
> an exhaustive decode of all **`2,077` unique DS1 files** referenced by `LvlPrest.txt` and `LvlSub.txt` (`0` missing, `0` decode errors),
> and exact `objdump -d -M intel` disassembly of `samples/d2/D2Game.dll` (image base `0x6FC20000`) and `samples/d2/D2Common.dll`.

## 1. Summary Table (All 21 Target `MonStats.txt` Secondary Entities)

All 21 IDs have `enabled=1` and `npc=0` in `MonStats.txt`. None of the 21 were observed in committed F3+ play recordings prior to `#2109`.

| `hcIdx` | Hex | `MonStats.Id` | `AI` | `isSpawn` | `Levels.txt` | `MonPreset.txt` | DS1 Count (of 2,077) | Dynamic / Code Spawn | Verdict |
|---:|---:|---|---|---:|---|---|---:|---|---|
| `340` | `0x154` | `boneprison1` | `Idle` | `0` | — | — | `0` | `Skill 199:DiabPrison` (`SrvDoFunc 104`, `0x6FCD4410 -> 0x6FD0FB80 -> 0x6FD0F940`) | **REACHABLE** |
| `341` | `0x155` | `boneprison2` | `Idle` | `0` | — | — | `0` | Same `0x6FD0F940` loop (`inc ebp` at `0x6FD0FB3A`, `flags=1`) | **REACHABLE** |
| `342` | `0x156` | `boneprison3` | `Idle` | `0` | — | — | `0` | Same `0x6FD0F940` loop (`ebp = 0x156`) | **REACHABLE** |
| `343` | `0x157` | `boneprison4` | `Idle` | `0` | — | — | `0` | Same `0x6FD0F940` loop (`ebp = 0x157`) | **REACHABLE** |
| `329` | `0x149` | `trap-poisoncloud` | `Trap-Poison` | `0` | — | — | `0` | Trapped chest `bTrapIndex=3` (`0x6FD27B8C[3] = 0x6FC8B870 -> 0x6FC8B7A0`) | **REACHABLE** |
| `330` | `0x14A` | `trap-lightning` | `Trap-Missile` | `0` | — | — | `0` | Trapped chest `bTrapIndex=1` (`0x6FD27B8C[1] = 0x6FC8B890 -> 0x6FC8B7A0`) | **REACHABLE** |
| `369` | `0x171` | `trap-nova` | `Trap-Nova` | `0` | — | — | `0` | Trapped chest `bTrapIndex=4` (`0x6FD27B8C[4] = 0x6FC8B860 -> 0x6FC8B7A0`) | **REACHABLE** |
| `321` | `0x141` | `evilhole1` | `EvilHole` | `0` | — | — | `0` | None (`0` spawn refs in `D2Game.dll`/`D2Common.dll`; `BaseId` for Uber `711:demonhole`) | **UNPLACED / CUT** |
| `484` | `0x1E4` | `minionspawner1` | `MinionSpawner` | `0` | — | — | `0` | None (`0x6FC85792` `push 0x1e4` is a `FogAssert` line number; `BaseId` for Uber `710:demonspawner`) | **UNPLACED / CUT** |
| `485` | `0x1E5` | `minionspawner2` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `486` | `0x1E6` | `minionspawner3` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `487` | `0x1E7` | `minionspawner4` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `488` | `0x1E8` | `minionspawner5` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `489` | `0x1E9` | `minionspawner6` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `490` | `0x1EA` | `minionspawner7` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `491` | `0x1EB` | `minionspawner8` | `MinionSpawner` | `0` | — | — | `0` | None (`NextInClass` chain from unplaced `484`) | **UNPLACED / CUT** |
| `354` | `0x162` | `trap-melee` | `Trap-Melee` | `1` | — | Act 3 `[23]` | `0` | None (`0` Act 3 DS1 `type=1, id=23` objects; `0` spawn refs in `D2Game.dll`) | **UNPLACED / CUT** |
| `358` | `0x166` | `act2guard3` | `Idle` | `0` | — | — | `0` | None (`MonPlace` `15:place_talkingguard` / `16:place_dumbguard` hit default `return 0`) | **UNPLACED / CUT** |
| `523` | `0x20B` | `act5barb2` | `NpcBarb` | `1` | — | — | `0` | None (`522:act5barb1` has empty `NextInClass`; `0` spawn refs in `D2Game.dll`) | **UNPLACED / CUT** |
| `535` | `0x217` | `act5barb3` | `Npc` | `1` | — | Act 5 `[22]` | `0` | None (`0` Act 5 DS1 `type=1, id=22` objects; `0` spawn refs in `D2Game.dll`) | **UNPLACED / CUT** |
| `536` | `0x218` | `act5barb4` | `Npc` | `1` | — | — | `0` | None (`NextInClass` from unplaced `535`) | **UNPLACED / CUT** |

**Totals**: **`7 / 21` genuinely reachable** in shipped v1.13c (`340, 341, 342, 343, 329, 330, 369`); **`14 / 21` structurally unplaced / cut content** (`321, 354, 358, 484..491, 523, 535, 536`).

Related active sibling entities in shipped 1.13c:
- **Traps**: `326:trap-firebolt` (`bTrapIndex=2,6`), `327:trap-horzmissile` (`174` DS1 placements), `328:trap-vertmissile` (`221` DS1 placements), `273:gargoyletrap` (Act 1 Jail DS1s).
- **Act 5 Spawner Huts**: `528:evilhut` (`AI=GenericSpawner`, `spawn=imp1`, `MonPreset` Act 5 `[50]`, placed in `LvlSub` `Sub10:Expansion/Siege/treesandrocksSmall.ds1@(15,5)`).
- **Allied Guards**: `203:act2guard1` (`npc=1`, Act 2 town DS1s), `377/378:act2guard4/5` (`npc=1`), `522:act5barb1` (`AI=NpcBarb`, `MonPreset` Act 5 `[17]`, `34` DS1 placements across Act 5 Siege strips `striptownsiege.ds1`, `strip01.ds1`, etc.), `534:act5pow` (Act 5 Q2 rescued soldiers).

---

## 2. Exact Binary Proofs — Reachable Entities (`7 / 21`)

### 2.1 Diablo Bone Prisons (`340..343`: `boneprison1..4`)

- `Skills.txt` row `199` (`0xC7`, `DiabPrison`): `summon = boneprison1 (340)`, `srvdofunc = 104`.
- `MonStats.txt` row `243` (`diablo`): `Skill7 = DiabPrison (S3/1)`, `AI = Diablo`.
- `D2Game:0x6FCD4410` (`SKILLS_SrvDo104_DiabPrison`) resolves `summon = 0x154` and calls `0x6FD0FB80` (`MONSTER_SpawnDiabloBonePrison`) at `0x6FCD450D`.
- `0x6FD0FB80` passes static ring descriptor `0x6FD2F3C0` (`count=4, unused=0, flags=1`, followed by 4 entries `(1,1,1)`, `(1,-1,3)`, `(-1,-1,3)`, `(-1,1,3)`) to `0x6FD0F940` with starting class `ebp = 0x154` (`340`).

```asm
; D2Game:0x6FD0FB80 (objdump -d -M intel samples/d2/D2Game.dll)
6fd0fb85: 81 f9 54 01 00 00       cmp    ecx,0x154
6fd0fb8b: 0f 85 88 00 00 00       jne    0x6fd0fc19
...
6fd0fbfa: 68 54 01 00 00          push   0x154
6fd0fbff: 6a 00                   push   0x0
6fd0fc01: 50                      push   eax
6fd0fc02: 8b 44 24 24             mov    eax,DWORD PTR [esp+0x24]
6fd0fc06: 57                      push   edi
6fd0fc07: 50                      push   eax
6fd0fc08: b8 c0 f3 d2 6f          mov    eax,0x6fd2f3c0
6fd0fc0d: bb 08 00 00 00          mov    ebx,0x8
6fd0fc12: e8 29 fd ff ff          call   0x6fd0f940
```

Because `BYTE PTR [0x6FD2F3C0 + 8] == 1` (`test al, 0x1` at `0x6FD0F953` sets `[esp+0x14] = 1`), the loop tail increments `ebp` after each spawned segment, emitting all four classes **`0x154 (340), 0x155 (341), 0x156 (342), 0x157 (343)`** in a single `DiabPrison` cast:

```asm
; D2Game:0x6FD0F94C..0x6FD0F96E & 0x6FD0FB32..0x6FD0FB4A
6fd0f94c: 8a 47 08                mov    al,BYTE PTR [edi+0x8]
6fd0f953: a8 01                   test   al,0x1
6fd0f965: 74 08                   je     0x6fd0f96f
6fd0f967: c7 44 24 14 01 00 00 00 mov    DWORD PTR [esp+0x14],0x1
...
6fd0fb32: 8b 44 24 14             mov    eax,DWORD PTR [esp+0x14]
6fd0fb36: 85 c0                   test   eax,eax
6fd0fb38: 74 01                   je     0x6fd0fb3b
6fd0fb3a: 45                      inc    ebp
6fd0fb3b: 8b 44 24 18             mov    eax,DWORD PTR [esp+0x18]
6fd0fb3f: 8b 4c 24 1c             mov    ecx,DWORD PTR [esp+0x1c]
6fd0fb43: 40                      inc    eax
6fd0fb44: 3b c1                   cmp    eax,ecx
6fd0fb46: 89 44 24 18             mov    DWORD PTR [esp+0x18],eax
6fd0fb4a: 0f 8c 4f fe ff ff       jl     0x6fd0f99f
```

Diablo AI selection (`D2Game:0x6FCC8E80`, `weights[9]` = prison player, `weights[15]` = prison player's Town Portal in `L108` when `dist(tp, tether) < 0x55`):

```asm
; D2Game:0x6FCC953B..0x6FCC9586 (exact Blizzard 1.13c logic for skill 0xC7)
6fcc954e: 68 c7 00 00 00          push   0xc7
6fcc9553: 57                      push   edi
6fcc9554: 33 c0                   xor    eax,eax
6fcc9556: e8 d5 a8 04 00          call   0x6fd13e30
6fcc955b: 85 c0                   test   eax,eax
6fcc955d: 74 04                   je     0x6fcc9563
6fcc955f: 89 6c 24 4c             mov    DWORD PTR [esp+0x4c],ebp  ; weights[9] = 0
6fcc9563: 39 6c 24 64             cmp    DWORD PTR [esp+0x64],ebp  ; weights[15] (Town Portal)
6fcc9567: 74 1e                   je     0x6fcc9587
6fcc9569: 8b 4c 24 1c             mov    ecx,DWORD PTR [esp+0x1c]  ; pPortalObj
6fcc956d: 3b cd                   cmp    ecx,ebp
6fcc956f: 74 16                   je     0x6fcc9587
6fcc9571: 55                      push   ebp
6fcc9572: 68 c7 00 00 00          push   0xc7
6fcc9577: 57                      push   edi
6fcc9578: 33 c0                   xor    eax,eax
6fcc957a: e8 b1 a8 04 00          call   0x6fd13e30
6fcc957f: 85 c0                   test   eax,eax
6fcc9581: 75 04                   jne    0x6fcc9587
6fcc9583: 89 6c 24 64             mov    DWORD PTR [esp+0x64],ebp  ; weights[15] = 0
```

Opening a Town Portal (`Obj 59`) inside `L108` Chaos Sanctuary sets `bNearPortal = 1` (`weights[15] = 0x14` in melee, `0x0F` at range), and `0x6FD13E30` @ `0x6FD13F04..0x6FD13F25` calls `0x6FD0FB80(..., dwSpawnFlags=1)` which executes the `0x6FD0FADB` placement path!

### 2.2 Dungeon Chest Traps (`329:trap-poisoncloud`, `330:trap-lightning`, `369:trap-nova`)

When chests/containers initialize via `OBJECTS_InitChestLockAndSeed` (`0x6FC4ECB0`), they call `OBJECTS_RollChestTrapType` (`0x6FC4EA40`):
- `threshold = (LevelsTxt.nMonLvl1 / 8) + 5` (out of 100);
- If `roll < threshold`, stores `bTrapIndex = rand_half_open(1, 9)` (`1..8`) into `pUnit->pObjectData->bChestFlags` (`+0x04`).

```asm
; D2Game:0x6FC4EA80..0x6FC4EAB4
6fc4ea80: 0f bf 47 10             movsx  eax,WORD PTR [edi+0x10]
6fc4ea84: 8b ca                   mov    ecx,edx
6fc4ea86: 99                      cdq
6fc4ea87: 83 e2 07                and    edx,0x7
6fc4ea8a: 03 c2                   add    eax,edx
6fc4ea8c: c1 f8 03                sar    eax,0x3
6fc4ea8f: 83 c0 05                add    eax,0x5
6fc4ea92: 0f b7 d0                movzx  edx,ax
6fc4ea95: 3b ca                   cmp    ecx,edx
6fc4ea97: 7d 21                   jge    0x6fc4eaba
6fc4ea99: 8b 4e 0c                mov    ecx,DWORD PTR [esi+0xc]
6fc4ea9c: b8 09 00 00 00          mov    eax,0x9
6fc4eaa1: bf 01 00 00 00          mov    edi,0x1
6fc4eaa6: e8 d5 2c fd ff          call   0x6fc21780
6fc4eaab: 8b 4e 04                mov    ecx,DWORD PTR [esi+0x4]
6fc4eaae: 8b 51 14                mov    edx,DWORD PTR [ecx+0x14]
6fc4eab4: 88 42 04                mov    BYTE PTR [edx+0x4],al
```

Opening the trapped container dispatches `bTrapIndex & 0x7F` through table `0x6FD27B8C` (`count = 10` at `0x6FD27BB4`):
- `[1] = 0x6FC8B890` -> `0x6FC8B7A0(0x14A)` = **`330:trap-lightning`**
- `[2] = 0x6FC8B880` -> `0x6FC8B7A0(0x146)` = `326:trap-firebolt`
- `[3] = 0x6FC8B870` -> `0x6FC8B7A0(0x149)` = **`329:trap-poisoncloud`**
- `[4] = 0x6FC8B860` -> `0x6FC8B7A0(0x171)` = **`369:trap-nova`**
- `[5] = 0x6FC8BF00`, `[6] = 0x6FC8B880`, `[7] = 0x6FC8BF00`, `[8] = 0x6FC8A4E0` (random level monster), `[9] = 0x6FC8A4E0`.

```asm
; D2Game:0x6FC8B860..0x6FC8B89F
6fc8b860: 56                      push   esi
6fc8b861: 68 71 01 00 00          push   0x171   ; 369 trap-nova
6fc8b866: 51                      push   ecx
6fc8b867: 8b f2                   mov    esi,edx
6fc8b869: e8 32 ff ff ff          call   0x6fc8b7a0
6fc8b86e: 5e                      pop    esi
6fc8b86f: c3                      ret
6fc8b870: 56                      push   esi
6fc8b871: 68 49 01 00 00          push   0x149   ; 329 trap-poisoncloud
6fc8b876: 51                      push   ecx
6fc8b877: 8b f2                   mov    esi,edx
6fc8b879: e8 22 ff ff ff          call   0x6fc8b7a0
6fc8b87e: 5e                      pop    esi
6fc8b87f: c3                      ret
6fc8b880: 56                      push   esi
6fc8b881: 68 46 01 00 00          push   0x146   ; 326 trap-firebolt
6fc8b886: 51                      push   ecx
6fc8b887: 8b f2                   mov    esi,edx
6fc8b889: e8 12 ff ff ff          call   0x6fc8b7a0
6fc8b88e: 5e                      pop    esi
6fc8b88f: c3                      ret
6fc8b890: 56                      push   esi
6fc8b891: 68 4a 01 00 00          push   0x14a   ; 330 trap-lightning
6fc8b896: 51                      push   ecx
6fc8b897: 8b f2                   mov    esi,edx
6fc8b899: e8 02 ff ff ff          call   0x6fc8b7a0
6fc8b89e: 5e                      pop    esi
6fc8b89f: c3                      ret
```

---

## 3. Exact Binary & MPQ Proofs — Unplaced / Cut Entities (`14 / 21`)

All 14 IDs below were checked across:
1. `Levels.txt` (all columns including `mon1..10`, `nmon1..10`, `umon1..10`, `cmon1..4`): **0 references**.
2. `SuperUniques.txt`, `Skills.txt` (`summon`), `Objects.txt`, `Missiles.txt`, `MonProp.txt`, `MonStats.txt` (`spawn`/`minion1`/`minion2`): **0 references**.
3. `MonPreset.txt` (all 5 acts) + all **`2,077` unique DS1 files** from `LvlPrest.txt` and `LvlSub.txt` (`v<=4` count = `0`, so every DS1 resolves `type=1` via `MonPreset.txt`):
   - `354:trap-melee` appears at `MonPreset` Act 3 index `23` (`20:place_group100, 21:compellingorb, 22:mephisto, 23:trap-melee, 24:mephistospirit`), but **`0`** Act 3 DS1 files contain `type=1, id=23`. *(Note: `Act4/Mesa/Chaos16x08_2.ds1` has `type=1, id=23` with 0-indexed `ds1.act=3`, which resolves to Act 4 `MonPreset[23] = trappedsoul2`, not Act 3 `trap-melee`.)*
   - `535:act5barb3` appears at `MonPreset` Act 5 index `22` (`17:act5barb1, 18:place_deadbarb, ..., 21:cain6, 22:act5barb3, 23:place_reanimateddead`), with `NextInClass = act5barb4 (536)`, but **`0`** Act 5 DS1 files contain `type=1, id=22`.
   - None of `321`, `358`, `484..491`, `523`, `536` appear in `MonPreset.txt` at all.
4. `ROOM_SpawnMonsterPreset` (`D2Game:0x6FC67CF0`) `MonPlace` switch index table `0x6FC68240` (`specialId = 2..32`, jump table `0x6FC6821C`):
   - `specialId = 12` (`place_fallennest`), `13` (`place_fetishnest`), `14` (`place_talkingrogue`), `15` (`place_talkingguard`), `16` (`place_dumbguard`) all map to `caseIdx = 8 -> 0x6FC68210` (`mov eax, ebp; ret 0x10`, returning `0` without spawning any unit).
   - `specialId = 31` (`place_deadbarb`) maps to `caseIdx = 6 -> 0x6FC680C0`: `mov eax, 0x20a` (`522:act5barb1`, never `523/535/536`).
   - `522:act5barb1` has empty `NextInClass`, so `DRLG_ResolveMonsterSubClassIdForRoom` never upgrades it to `523:act5barb2`.
5. `D2Game.dll` `.text` immediate scan (`push`/`mov`/`cmp` for `0x141`, `0x162`, `0x166`, `0x1E4..0x1EB`, `0x20B`, `0x217`, `0x218`):
   - **0 monster-spawn sites** for any of the 14 IDs.
   - The single non-filtered `push 0x1e4` at `0x6FC85792` is a `FogAssert` source line number (484):
     ```asm
     6fc85790: 75 0a                   jne    0x6fc8579c
     6fc85792: 68 e4 01 00 00          push   0x1e4
     6fc85797: e9 d9 01 00 00          jmp    0x6fc85975
     ```
   - `D2Game.dll` `.data` matches at `0x6FD21888/0x6FD21894`, `0x6FD23450`, `0x6FD243B4/0x6FD243F0` are 12-byte `{npcId, speechSoundId, menuFlag=2}` quest NPC dialogue rows (e.g. `0x000000fe, 0x00000216, 2; 0x000000ff, 0x00000217, 2`), not monster spawn tables.
   - `321:evilhole1` and `484:minionspawner1` are retained in `MonStats.txt` (`enabled=1, isSpawn=0`) because `711:demonhole` (`BaseId=evilhole1`) and `710:demonspawner` (`BaseId=minionspawner1`) inherit their base definitions for Hell Uber Tristram (`#2106`).
   - Actual Act 5 outdoor spawner huts (`k6s2c-act5-evilhut` / `a5g1`) are `528:evilhut` (`0x210`), not `484..491:minionspawner1..8`.
