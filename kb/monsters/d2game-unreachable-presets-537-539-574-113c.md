# Strictly Unreachable DS1-Placed Presets: `574:worldstoneeffect` & `537..539:ancientstatue1..3` / `MonAI 132:AncientStatue` (v1.13c)

> Authoritative disassembly, MPQ, and exhaustive 2,077-DS1 reachability proof for **Gitea `#2123`** (`[T2][Monsters-B]`: `574:worldstoneeffect`) and **Gitea `#2125`** (`[T2][MonAI]`: `132:AncientStatue` via NPC rows `537..539:ancientstatue1..3`).
> Companion ledger: [`d2game-deprecated-unreachable-monsters-113c.md`](./d2game-deprecated-unreachable-monsters-113c.md).
> Native binaries verified (unmodified LoD v1.13c):
> - `D2Game.dll` — SHA-1 `b452c203b00f48bbb95cb5cda6419e4f2466cdea` (image base `0x6FC20000`)
> - `D2Common.dll` — SHA-1 `7221fc21acfc81a5cbcf7f80ce6b1c0106e8bf0c` (image base `0x6FD50000`)
> - MPQ priority stack: `Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq`

## 1. Executive Summary

| Entity | `MonStats` Flags | `MonAI` | Sole DS1 Placement (of 2,077 DS1s) | Why Strictly Unreachable on v1.13c Server |
|---|---|---|---|---|
| **`574:worldstoneeffect`** (`#2123`, `0x23E`) | `enabled=1`, `npc=0`, `isSpawn=1` | `Idle` | `Expansion\baalLair\wstone01.ds1` (`Def=1087`, `L132`), `id=47`, `(137, 135)`, **`dwFlags = 1`** | `D2Common:0x6FD5B989..0x6FD5B9FF` ORs DS1 `dwFlags` (`1`) into `pPreset+0x1C`; `D2Common:0x6FD59F00..0x6FD59F03` copies `+0x1C` verbatim; 0 sites in `D2Common`/`D2Game` clear bit 0; `D2Game:0x6FD0147C` (Pass 1) and `0x6FD0153C` (Pass 2) unconditionally skip every preset with `([pPreset+0x1C] & 1) != 0`. |
| **`537:ancientstatue1`** (`0x219`), **`538:ancientstatue2`** (`0x21A`), **`539:ancientstatue3`** (`0x21B`) & **`MonAI 132:AncientStatue`** (`#2125`) | `enabled=1`, **`npc=1`**, `isSpawn=0`, `spawn=ancientbarb1..3` | **`132:AncientStatue`** (`D2Game:0x6FCC4F40`, sole referencers!) | `Expansion\mountaintop\MtnTop.ds1` (`Def=1089`, `L120`, `act0=4`), `id=24..26`, `(48,67)`, `(37,77)`, `(58,77)`, `dwFlags = 0` | `D2Common:0x6FD5B8C7` + `0x6FD5B929..0x6FD5B96B` unconditionally remap `nAct == 4` `type=1` presets in `[0x219..0x21B]` to **`UNIT_OBJECT` (`2`)** with class **`0x3F5 - edi`** (`537 → Obj#476`, `538 → Obj#475`, `539 → Obj#474`) and `nMode = 0` at DS1 parse time. Zero `D2Game.dll` spawn sites for `537..539` or direct calls to `0x6FCC4F40`. |

*(Companion reachable Group-B items captured in zero-divergence real-DLL OOF recordings by `tools/oracle/record-k9-t2-monsters-b.ts`: `234:flyingscimitar` + `MonAI 47:FlyingScimitar` [`0x6FC9F370`] in `k9-t2-flyingscimitar-l133`; `392:window1` + `393:window2` in `k9-t2-a4-windows-l106`.)*

---

## 2. Exhaustive MPQ Excel & 2,077-DS1 Corpus Audit

### 2.1 MPQ Excel Cross-Table References

Scanned across unmodified v1.13c `Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq` for `{574:worldstoneeffect, 537:ancientstatue1, 538:ancientstatue2, 539:ancientstatue3}`:

- **`MonStats.txt` rows**:
  - `537:ancientstatue1` — `BaseId=ancientstatue1`, `NextInClass=ancientstatue2`, `AI=AncientStatue`, `enabled=1`, `npc=1`, `isSpawn=`, `spawn=ancientbarb1`, `Skill1=MinionSpawner` (`#302`)
  - `538:ancientstatue2` — `BaseId=ancientstatue1`, `NextInClass=ancientstatue3`, `AI=AncientStatue`, `enabled=1`, `npc=1`, `isSpawn=`, `spawn=ancientbarb2`, `Skill1=MinionSpawner` (`#302`)
  - `539:ancientstatue3` — `BaseId=ancientstatue1`, `NextInClass=`, `AI=AncientStatue`, `enabled=1`, `npc=1`, `isSpawn=`, `spawn=ancientbarb3`, `Skill1=MinionSpawner` (`#302`)
  - `574:worldstoneeffect` — `BaseId=worldstoneeffect`, `NextInClass=`, `AI=Idle`, `enabled=1`, `npc=`, `isSpawn=1`, `spawn=`, `Skill1=Baal Taunt`
- **`MonAI.txt` row `132`**: `AI=AncientStatue`, table slot `D2Game_MonsterAiTable[132]` @ `0x6FD2EFC8` (`0x6FD2E788 + 132 * 0x10`) = `{ 0x0, 0x0, 0x6FCC4F40, 0x0 }`. **Sole referencing rows across all of `MonStats.txt`**: `537:ancientstatue1`, `538:ancientstatue2`, `539:ancientstatue3` (0 other rows).
- **`Levels.txt`** (all columns including `mon1..10`, `nmon1..10`, `umon1..10`, `cmon1..4`, `smon1..4`): **0 hits**.
- **`SuperUniques.txt`** (`Class`): **0 hits**.
- **`Skills.txt`** (`summon`): **0 hits**.
- **`Hireling.txt`** (`Class`): **0 hits**.
- **`UniqueItems.txt` / `Runes.txt` / `SetItems.txt`** (`reanimate`): **0 hits**.
- **`MonStats.txt`** (`spawn`, `minion1`, `minion2`): **0 hits** (`NextInClass` has only the self-contained chain `537 → 538 → 539`).
- **`MonPreset.txt`** (only active table references):
  - `Act=5` (`act0=4`), index **`24`** = `ancientstatue1` (`537 = 0x219`)
  - `Act=5` (`act0=4`), index **`25`** = `ancientstatue2` (`538 = 0x21A`)
  - `Act=5` (`act0=4`), index **`26`** = `ancientstatue3` (`539 = 0x21B`)
  - `Act=5` (`act0=4`), index **`33`** = `baalcrab` (`544 = 0x220`) *(control row in `wstone01.ds1`)*
  - `Act=5` (`act0=4`), index **`47`** = `worldstoneeffect` (`574 = 0x23E`)
- **`Objects.txt`** remap targets:
  - `Obj#474`: `Name=Ancient Statue 3`, `InitFn=63` (`0x6FC78EA0` @ `0x6FD2E14C`), `OperateFn=62` (`0x6FC79B00`)
  - `Obj#475`: `Name=Ancient Statue 1`, `InitFn=64` (`0x6FC78E50` @ `0x6FD2E150`), `OperateFn=63` (`0x6FC79AB0`)
  - `Obj#476`: `Name=Ancient Statue 2`, `InitFn=65` (`0x6FC78EF0` @ `0x6FD2E154`), `OperateFn=64` (`0x6FC79A60`)

### 2.2 Exhaustive 2,077-DS1 Decode (`LvlPrest.txt` ∪ `LvlSub.txt`)

Every unique DS1 path referenced by `LvlPrest.txt` (`File1..6`) and `LvlSub.txt` (`File`) was decoded from the v1.13c MPQ stack using `mountNodeArchives(DEFAULT_NODE_MPQ_DIR)` + `decodeDs1`:

- `LvlPrest.txt` unique DS1 files: **`2,043`**
- `LvlSub.txt` unique DS1 files: **`34`** (all 34 disjoint from `LvlPrest.txt`)
- Union total decoded: **`2,077 / 2,077`** (`2,077 ok`, `0 missing`, `0 errors`)
- **`LvlSub.txt` `type=1` presets across all 34 files (`1` total, `0` target hits)**:
  - `Expansion\Siege\treesandrocksSmall.ds1` (`ver=18, act0=4`): `id=50 (evilhut)` at `(15, 5)`, `dwFlags=0`
- **All `574:worldstoneeffect` placements across 2,077 DS1s (`1` total)**:
  - `Expansion\baalLair\wstone01.ds1` (`LvlPrest Def=1087 File1`, `Act 5 - WorldStone`, `ver=18, act0=4`): `type=1, id=47, x=137, y=135, dwFlags=0x1`
  - Notably, across all 2,077 DS1 files, this entry is the **single `type=1` monster preset in the entire game with `(dwFlags & 1) != 0`**.
- **All `537..539:ancientstatue1..3` placements across 2,077 DS1s (`3` total, all in `act0=4`)**:
  - `Expansion\mountaintop\MtnTop.ds1` (`LvlPrest Def=1089 File1`, `Act 5 - Baal Entrance`, `ver=18, act0=4`):
    - `type=1, id=25 (ancientstatue2), x=37, y=77, dwFlags=0x0`
    - `type=1, id=24 (ancientstatue1), x=48, y=67, dwFlags=0x0`
    - `type=1, id=26 (ancientstatue3), x=58, y=77, dwFlags=0x0`
- Direct-ID hits (`type=1` with `o.id ∈ {537, 538, 539, 574}` in any act): **`0`**.

Reproducible check command (uses portable `DEFAULT_NODE_MPQ_DIR` / `D2_DATA_DIR`):

```bash
npx tsx --input-type=module - <<'EOF'
import { mountNodeArchives, DEFAULT_NODE_MPQ_DIR } from './src/baker/mpq-archive-source.ts'
import { decodeDs1 } from './src/common/formats/ds1.ts'
import { parseTable, textCell, numberCell } from './src/common/items/tables.ts'
const a = mountNodeArchives(DEFAULT_NODE_MPQ_DIR)
const lp = parseTable(a.readText('data\\global\\excel\\LvlPrest.txt')).rows
const ls = parseTable(a.readText('data\\global\\excel\\LvlSub.txt')).rows
const mp = parseTable(a.readText('data\\global\\excel\\MonPreset.txt')).rows
const byAct = new Map<number, string[]>()
for (const r of mp) { const act = numberCell(r, 'Act') ?? 0; (byAct.get(act) ?? byAct.set(act, []).get(act)!).push(textCell(r, 'Place')) }
const files = new Map<string, string>()
for (const r of lp) for (let k = 1; k <= 6; k++) { const f = textCell(r, `File${k}`).trim(); if (f && f !== '0') files.set(f.replace(/\\/g, '/').toLowerCase(), f.replace(/\//g, '\\')) }
for (const r of ls) { const f = textCell(r, 'File').trim(); if (f && f !== '0') files.set(f.replace(/\\/g, '/').toLowerCase(), f.replace(/\//g, '\\')) }
const hits: string[] = []
const targets = new Set(['worldstoneeffect', 'ancientstatue1', 'ancientstatue2', 'ancientstatue3'])
for (const rel of files.values()) {
  const raw = a.readFile('data\\global\\tiles\\' + rel)!
  const act0 = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getInt32(12, true)
  const ds1 = decodeDs1(raw)
  for (const o of ds1.objects) {
    if (o.type === 1 && targets.has(byAct.get(act0 + 1)?.[o.id] ?? '')) {
      hits.push(`${rel} act0=${act0} id=${o.id}(${byAct.get(act0 + 1)![o.id]}) (${o.x},${o.y}) flags=${o.flags}`)
    }
  }
}
console.log(`scanned=${files.size}`, hits)
EOF
```

### 2.3 Raw DS1 Binary Object-Table Dumps

Each DS1 v18 object record is 20 bytes little-endian: `<u32 type, u32 id, u32 x, u32 y, u32 dwFlags>`.

**`data\global\tiles\Expansion\baalLair\wstone01.ds1`** (`114,130` bytes, `ver=18`, `56×56` tiles, `act0=4`, `nObjects=43` at offset `0x1BA26`):

```text
[15] @0x1bb56: 01 00 00 00  2f 00 00 00  89 00 00 00  87 00 00 00  01 00 00 00
               type=1       id=47(0x2f)  x=137(0x89)  y=135(0x87)  dwFlags=1  <-- worldstoneeffect (574)
[16] @0x1bb6a: 01 00 00 00  21 00 00 00  87 00 00 00  a0 00 00 00  00 00 00 00
               type=1       id=33(0x21)  x=135(0x87)  y=160(0xa0)  dwFlags=0  <-- baalcrab (544)
```

*(All other 41 records in `wstone01.ds1` are `type=2` objects with `dwFlags=0`.)*

**`data\global\tiles\Expansion\mountaintop\MtnTop.ds1`** (`22,396` bytes, `ver=18`, `21×29` tiles, `act0=4`, `nObjects=6` at offset `0x056FC`):

```text
[0] @0x05700: 02 00 00 00  8e 00 00 00  39 00 00 00  7f 00 00 00  00 00 00 00  -> type=2 id=142 (57,127) dwFlags=0
[1] @0x05714: 02 00 00 00  80 00 00 00  30 00 00 00  19 00 00 00  00 00 00 00  -> type=2 id=128 (48,25)  dwFlags=0 (WSK1 gate)
[2] @0x05728: 02 00 00 00  7f 00 00 00  30 00 00 00  4e 00 00 00  00 00 00 00  -> type=2 id=127 (48,78)  dwFlags=0 (Altar #546)
[3] @0x0573c: 01 00 00 00  19 00 00 00  25 00 00 00  4d 00 00 00  00 00 00 00  -> type=1 id=25 (ancientstatue2=538) (37,77) dwFlags=0
[4] @0x05750: 01 00 00 00  18 00 00 00  30 00 00 00  43 00 00 00  00 00 00 00  -> type=1 id=24 (ancientstatue1=537) (48,67) dwFlags=0
[5] @0x05764: 01 00 00 00  1a 00 00 00  3a 00 00 00  4d 00 00 00  00 00 00 00  -> type=1 id=26 (ancientstatue3=539) (58,77) dwFlags=0
```

---

## 3. Proof A — `574:worldstoneeffect` (`#2123`, `STRICTLY_UNREACHABLE`)

### 3.1 DS1 Parse Reads `dwFlags = 1` Into `D2PresetUnitStrc.dwFlags (+0x1C)`

In `DRLGPRESET_ParseDS1File` (`D2Common:0x6FD5B560`, `..\Source\D2Common\DRLG\DrlgRoom.cpp`), `[esp+0x10]` holds the DS1 version (`18` for `wstone01.ds1`, loaded at `0x6FD5B57C`/`0x6FD5B59A`). Because `18 > 5`, `0x6FD5B989` reads `ebp = dwFlags = 1` from the record, allocates a zeroed `0x20`-byte `D2PresetUnitStrc`, links it onto `pMap->pPresetUnits (+0x54)`, and executes **`or DWORD PTR [eax+0x1c], ebp`** at `0x6FD5B9FF`:

```asm
; D2Common.dll — DRLGPRESET_ParseDS1File (0x6FD5B560) @ 0x6FD5B97E..0x6FD5BA06
6fd5b97e:  33 ed                 xor    ebp,ebp
6fd5b980:  83 f8 05              cmp    eax,0x5             ; eax = nVersion (18 for wstone01.ds1)
6fd5b983:  89 54 24 24           mov    DWORD PTR [esp+0x24],edx
6fd5b987:  7e 05                 jle    0x6fd5b98e
6fd5b989:  8b 2e                 mov    ebp,DWORD PTR [esi] ; ebp = dwFlags = 1 (from @0x1bb66)
6fd5b98b:  83 c6 04              add    esi,0x4
...
6fd5b99e:  6a 00                 push   0x0
6fd5b9a0:  68 b6 03 00 00        push   0x3b6               ; line 950 of DrlgRoom.cpp
6fd5b9a5:  68 40 33 de 6f        push   0x6fde3340          ; "..\Source\D2Common\DRLG\DrlgRoom.cpp"
6fd5b9aa:  ba 20 00 00 00        mov    edx,0x20            ; sizeof(D2PresetUnitStrc)
6fd5b9af:  33 c9                 xor    ecx,ecx
6fd5b9b1:  e8 6c d8 ff ff        call   0x6fd59222          ; Fog.dll.#10045 (AllocPool)
...
6fd5b9ce:  89 4a 1c              mov    DWORD PTR [edx+0x1c],ecx ; zero-init dwFlags
6fd5b9d1:  8b 4c 24 18           mov    ecx,DWORD PTR [esp+0x18] ; nUnitType (1 = MONSTER)
6fd5b9d5:  8b 54 24 30           mov    edx,DWORD PTR [esp+0x30] ; nMode (1)
6fd5b9d9:  89 48 14              mov    DWORD PTR [eax+0x14],ecx ; pPreset->nUnitType
6fd5b9dc:  8b 4c 24 24           mov    ecx,DWORD PTR [esp+0x24] ; nYpos (135)
6fd5b9e0:  89 48 18              mov    DWORD PTR [eax+0x18],ecx ; pPreset->nYpos
6fd5b9e3:  8b 4c 24 2c           mov    ecx,DWORD PTR [esp+0x2c] ; pDrlgFile
6fd5b9e7:  c7 40 0c 00 00 00 00  mov    DWORD PTR [eax+0xc],0x0
6fd5b9ee:  89 78 04              mov    DWORD PTR [eax+0x4],edi  ; pPreset->nTxtFileNo = 574 (0x23E)
6fd5b9f1:  89 10                 mov    DWORD PTR [eax],edx      ; pPreset->nMode = 1
6fd5b9f3:  89 58 08              mov    DWORD PTR [eax+0x8],ebx  ; pPreset->nXpos = 137
6fd5b9f6:  8b 51 54              mov    edx,DWORD PTR [ecx+0x54]
6fd5b9f9:  89 50 0c              mov    DWORD PTR [eax+0xc],edx
6fd5b9fc:  89 41 54              mov    DWORD PTR [ecx+0x54],eax
6fd5b9ff:  09 68 1c              or     DWORD PTR [eax+0x1c],ebp ; pPreset->dwFlags |= 1
```

### 3.2 `dwFlags` Bit 0 Is Copied Verbatim and Never Cleared

When `DRLGPRESET_CopyMapPresetUnitNode` (`D2Common:0x6FD59EA0`, sole caller `0x6FD5B482`) copies preset units from the parsed DS1 file onto each room preset list, `+0x1C` is copied verbatim:

```asm
; D2Common.dll — DRLGPRESET_CopyMapPresetUnitNode (0x6FD59EA0) @ 0x6FD59EE0..0x6FD59F06
6fd59ee0:  8b 57 14              mov    edx,DWORD PTR [edi+0x14] ; nUnitType
6fd59ee3:  89 56 14              mov    DWORD PTR [esi+0x14],edx
6fd59ee6:  8b 47 04              mov    eax,DWORD PTR [edi+0x4]  ; nTxtFileNo
6fd59ee9:  89 46 04              mov    DWORD PTR [esi+0x4],eax
6fd59eec:  8b 0f                 mov    ecx,DWORD PTR [edi]      ; nMode
6fd59eee:  89 0e                 mov    DWORD PTR [esi],ecx
6fd59ef0:  8b 57 08              mov    edx,DWORD PTR [edi+0x8]  ; nXpos + dx
6fd59ef3:  03 d5                 add    edx,ebp
6fd59ef5:  89 56 08              mov    DWORD PTR [esi+0x8],edx
6fd59ef8:  8b 47 18              mov    eax,DWORD PTR [edi+0x18] ; nYpos + dy
6fd59efb:  03 c3                 add    eax,ebx
6fd59efd:  89 46 18              mov    DWORD PTR [esi+0x18],eax
6fd59f00:  8b 4f 1c              mov    ecx,DWORD PTR [edi+0x1c] ; pSrc->dwFlags (= 1)
6fd59f03:  89 4e 1c              mov    DWORD PTR [esi+0x1c],ecx ; pDst->dwFlags = 1
```

- **Full-DLL bit-0 clear scan** (all `and [reg+0x1c], <even mask>` and `btr [reg+0x1c], *` across the entire `.text` of `D2Common.dll` and `D2Game.dll`):
  - **`0`** `and [reg+0x1c], 0xfe` / `0xfffffffe` or `btr` instructions in either DLL.
  - The only even-mask `and [reg+0x1c]` instructions across both binaries are `D2Common:0x6FD521E7` and `D2Game:0x6FC232A9` (`and DWORD PTR [esi+0x1c], 0x0`), which are identical statically linked MSVC CRT `_fclose_lk`/buffer-teardown helpers (`free(p->ptr)` followed by zeroing `+0x1C` and `+0x0C`), completely unrelated to `D2PresetUnitStrc`.
  - Within `D2Common` DRLG preset code (`0x6FD59900..0x6FD5D500`), the only other bit op on `+0x1C` is `0x6FD5B04E: or DWORD PTR [eax+0x1c], 0x1` (sets bit 0 on a newly allocated `UNIT_OBJECT`, never clears it).

### 3.3 `ROOM_SpawnPresetUnits` Unconditionally Skips Bit 0 in Both Passes

`D2Game:0x6FC2A664` (`D2Common.#10476 = 0x6FD8C020`, `DUNGEON_GetPresetUnitsFromRoom`) has **exactly 1 caller** in `D2Game.dll`: `ROOM_SpawnPresetUnits` (`D2Game:0x6FD01430`, called from `0x6FC4CB64`, `0x6FC4CB93`, `0x6FC4CCA3`). Both Pass 1 (non-monsters) and Pass 2 (`nUnitType == 1` monsters) explicitly skip every preset whose `dwFlags` bit 0 (`PRESETUNIT_FLAG_SPAWNED = 0x01`) is set:

```asm
; D2Game.dll — ROOM_SpawnPresetUnits (0x6FD01430)
; Fetch preset list:
6fd01443:  57                    push   edi
6fd01444:  e8 1b 92 f2 ff        call   0x6fc2a664          ; D2Common.dll.#10476=0x6FD8C020 (sole caller)
6fd01449:  8b f0                 mov    esi,eax
6fd0144b:  57                    push   edi
6fd0144c:  89 74 24 18           mov    DWORD PTR [esp+0x18],esi
6fd01450:  e8 01 91 f2 ff        call   0x6fc2a556          ; D2Common.dll.#10826=0x6FD8C000 (nLevelId)
6fd01455:  8b e8                 mov    ebp,eax
...
; Pass 1 (non-monster presets) @ 0x6FD01470..0x6FD01480:
6fd01470:  8b 46 14              mov    eax,DWORD PTR [esi+0x14]
6fd01473:  83 f8 01              cmp    eax,0x1             ; skip UNIT_MONSTER in Pass 1
6fd01476:  0f 84 9d 00 00 00     je     0x6fd01519
6fd0147c:  f6 46 1c 01           test   BYTE PTR [esi+0x1c],0x1 ; skip bit 0!
6fd01480:  0f 85 93 00 00 00     jne    0x6fd01519
...
; Pass 2 (monster presets, nUnitType == 1) @ 0x6FD01524..0x6FD01555:
6fd01524:  8b 44 24 14           mov    eax,DWORD PTR [esp+0x14]
6fd01528:  81 fd 88 00 00 00     cmp    ebp,0x88            ; skip L136 Uber Tristram
6fd0152e:  8b f0                 mov    esi,eax
6fd01530:  74 1c                 je     0x6fd0154e
6fd01532:  85 c0                 test   eax,eax
6fd01534:  74 18                 je     0x6fd0154e
6fd01536:  83 7e 14 01           cmp    DWORD PTR [esi+0x14],0x1 ; nUnitType == UNIT_MONSTER
6fd0153a:  75 0b                 jne    0x6fd01547
6fd0153c:  f6 46 1c 01           test   BYTE PTR [esi+0x1c],0x1  ; dwFlags & 1 != 0 -> SKIP!
6fd01540:  75 05                 jne    0x6fd01547
6fd01542:  e8 69 fe ff ff        call   0x6fd013b0          ; ROOM_SpawnSinglePresetUnit
6fd01547:  8b 76 0c              mov    esi,DWORD PTR [esi+0xc]
6fd0154a:  85 f6                 test   esi,esi
6fd0154c:  75 e8                 jne    0x6fd01536
```

Thus `wstone01.ds1` preset `[15]` (`574:worldstoneeffect`, `dwFlags=1`) takes `jne 0x6fd01547` on 100% of seeds and difficulties; `0x6FD013B0` is never called for it.

### 3.4 Exhaustive `D2Game.dll` Immediate Scan for `0x23E` (`574`) and `0x23D` (`573`)

Every single occurrence of immediate `0x23e` (`7` total) and `0x23d` (`4` total) in `D2Game.dll`:

| VA | Containing Function | Instruction | Verified Semantics (Not a Monster Spawn) |
|---|---|---|---|
| `0x6FC4E843` | `OBJECTS_DispatchPresetObjectSpawner` (`0x6FC4E830`, sole caller `0x6FD01305` on `nUnitType == 2` `UNIT_OBJECT` only!) | `lea edi, [esi-0x23e]` | Dispatches virtual preset **object** IDs `574..582` (`> 0x23D`, above `Objects.txt`) via 9-entry table `0x6FD2E1BC` (`[0..5] = 0x6FC525C0`, `[6] = 0x6FC531B0`, `[7] = 0x6FC522B0`, `[8] = 0x6FC52110`). |
| `0x6FC525C7` (`..0x6FC525DF`) | `OBJECTS_SpawnPresetShrineFromGroup` (`0x6FC525C0`, referenced solely by `0x6FD2E1BC[0..5]`) | `cmp eax, 0x23e` / `cmp eax, 0x243` | Maps virtual preset **object** IDs `0x23E..0x243` via 6×12B table `0x6FD1CCC0` to `Obj#0x88 (136:shrine)` with shrine effect ranges `(2..6, 7..7, 8..11, 12..12, 1..5, 14..14)`, allocating **`UNIT_OBJECT`** (`0x6FC52621: push 2; call D2Common.#11153; 0x6FC52637: mov DWORD PTR [ebp+0x0], 0x2`). |
| `0x6FC53CBB` | `0x6FC53C70` | `push 0x23e` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `574`. |
| `0x6FC544EC` | `0x6FC54480` | `push 0x23e` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `574`. |
| `0x6FC5457C` | `0x6FC54510` | `push 0x23e` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `574`. |
| `0x6FC5460C` | `0x6FC545A0` | `push 0x23e` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `574`. |
| `0x6FC5473C` | `0x6FC546D0` | `push 0x23e` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `574`. |
| `0x6FC4E830`, `0x6FC4E8D1`, `0x6FC4F3A0`, `0x6FD012F1` | Object spawner / init helpers | `cmp ..., 0x23d` | `Objects.txt` upper-bound check (`<= 573` vs virtual object `>= 574`); strictly `UNIT_OBJECT` (`0x6FD012E7: dec edx; je mon; dec edx; jne ...; cmp eax, 0x23d`). |

Verbatim excerpt for `0x6FC525C0` (confirming `UNIT_OBJECT` `0x88:shrine`, never `UNIT_MONSTER`) and one `Fog.#10265` assertion site:

```asm
; D2Game.dll — OBJECTS_SpawnPresetShrineFromGroup (0x6FC525C0)
6fc525c0:  83 ec 08              sub    esp,0x8
6fc525c3:  8b 44 24 0c           mov    eax,DWORD PTR [esp+0xc]
6fc525c7:  3d 3e 02 00 00        cmp    eax,0x23e           ; virtual preset object 574
6fc525d3:  0f 8c ac 01 00 00     jl     0x6fc52785
6fc525d9:  3d 43 02 00 00        cmp    eax,0x243           ; virtual preset object 579
6fc525de:  0f 8f a1 01 00 00     jg     0x6fc52785
6fc525e7:  8d bc 40 46 f9 ff ff  lea    edi,[eax+eax*2-0x6ba]
6fc525ee:  8d 3c bd c0 cc d1 6f  lea    edi,[edi*4+0x6fd1ccc0] ; all 6 rows have [0]=0x88 (Obj#136 shrine)
...
6fc5261f:  8b 37                 mov    esi,DWORD PTR [edi]    ; esi = 0x88
6fc52621:  6a 02                 push   0x2                    ; UNIT_OBJECT (NOT UNIT_MONSTER!)
6fc52628:  e8 8b 80 fd ff        call   0x6fc2a6b8             ; D2Common.dll.#11153=0x6FD7F370
6fc52637:  c7 45 00 02 00 00 00  mov    DWORD PTR [ebp+0x0],0x2
6fc5263e:  89 75 04              mov    DWORD PTR [ebp+0x4],esi

; Table @ D2Game:0x6FD1CCC0 (6 x { objClassId, minShrineType, maxShrineType }):
;   [0x23e]: (0x88, 0x2, 0x6)   [0x23f]: (0x88, 0x7, 0x7)   [0x240]: (0x88, 0x8, 0xb)
;   [0x241]: (0x88, 0xc, 0xc)   [0x242]: (0x88, 0x1, 0x5)   [0x243]: (0x88, 0xe, 0xe)

; Representative Fog assertion (identical pattern at 0x6FC53CBB, 0x6FC544EC, 0x6FC5457C, 0x6FC5460C, 0x6FC5473C):
6fc53cbb:  68 3e 02 00 00        push   0x23e               ; line 574
6fc53cc0:  e8 15 66 fd ff        call   0x6fc2a2da          ; Fog.dll.#10265
6fc53cc5:  50                    push   eax
6fc53cc6:  68 f9 9f d1 6f        push   0x6fd19ff9          ; ""
6fc53ccb:  e8 f2 65 fd ff        call   0x6fc2a2c2          ; Fog.dll.#10024
```

### 3.5 Empirical Confirmation from Real-DLL Trace (`a5g5-a5q6-baal-endgame`)

In committed zero-divergence real-DLL trace `tests/fixtures/oracle/play/bot-recordings/a5g5-a5q6-baal-endgame.dll-trace.ndjson.gz` (`2,069` F3+ frames in `L132` Worldstone Chamber):
- Control preset `[16]` (`544:baalcrab`, `dwFlags=0`, DS1 `(135, 160)`) spawns at world coordinate **`(15135, 5920)`** on Frame `10289` (`wstone01` origin `(15000, 5760)`), present in both `t1` and `S2C 0xAC` (`uid=222`).
- Preset `[15]` (`574:worldstoneeffect`, `dwFlags=1`, DS1 `(137, 135)`) maps to world coordinate **`(15137, 5895)`**. The player walks directly onto **`(15137, 5895)`** (distance **`0.0`**) on Frame `11458`, yet `classId=574` has **`0` occurrences in `t1` and `0` occurrences in `S2C 0xAC`**.

---

## 4. Proof B — `537..539:ancientstatue1..3` (`npc=1`) & `MonAI 132:AncientStatue` (`#2125`, `STRICTLY_UNREACHABLE`)

### 4.1 Unconditional DS1 Parse-Time Remap to `UNIT_OBJECT` `476..474`

In `DRLGPRESET_ParseDS1File` (`D2Common:0x6FD5B560`), for every DS1 object record:
1. `0x6FD5B72C` zeroes **`ebp = 0`**; `[esp+0x18]` = `nUnitType = 1`; `0x6FD5B852` sets default monster `[esp+0x30] = nMode = 1`.
2. `0x6FD5B860` loads `ebx = [esp+0x1c] = nAct` (`4` for `MtnTop.ds1`, clamped to `[0..4]` at `0x6FD5B5A3..0x6FD5B5B8`), and `0x6FD5B875..0x6FD5B89C` resolves `MonPreset` Act 5 indices `24, 25, 26` to `edi = 0x219 (537), 0x21A (538), 0x21B (539)`.
3. **`0x6FD5B8C7`** unconditionally loads **`edx = 2` (`UNIT_OBJECT`)**, and **`0x6FD5B929..0x6FD5B96B`** unconditionally rewrites `edi ∈ [0x219, 0x21B]` (`537..539`) in `nAct == 4` to **`UNIT_OBJECT` with `nTxtFileNo = 0x3F5 - edi`** and `nMode = 0`:

```asm
; D2Common.dll — DRLGPRESET_ParseDS1File (0x6FD5B560) @ 0x6FD5B84E..0x6FD5B96F
6fd5b84e:  39 4c 24 10           cmp    DWORD PTR [esp+0x10],ecx ; ver > 4
6fd5b852:  c7 44 24 30 01 00 00  mov    DWORD PTR [esp+0x30],0x1 ; default nMode = 1 (monster)
6fd5b860:  8b 5c 24 1c           mov    ebx,DWORD PTR [esp+0x1c] ; ebx = act0 (4 for MtnTop.ds1)
...
6fd5b88b:  8a 4c b8 01           mov    cl,BYTE PTR [eax+edi*4+0x1]  ; MonPreset kind (1=MonStats)
6fd5b88f:  0f b7 7c b8 02        movzx  edi,WORD PTR [eax+edi*4+0x2] ; edi = 537/538/539
...
6fd5b8c7:  ba 02 00 00 00        mov    edx,0x2                  ; edx = UNIT_OBJECT (2)
6fd5b8cc:  3b da                 cmp    ebx,edx                  ; Act 3 remap? (no for act0=4)
6fd5b8ce:  75 59                 jne    0x6fd5b929
...
6fd5b929:  83 fb 04              cmp    ebx,0x4                  ; Act 5 (0-based 4)?
6fd5b92c:  75 41                 jne    0x6fd5b96f
6fd5b92e:  a1 1c 9e de 6f        mov    eax,ds:0x6fde9e1c        ; sgptDataTables
6fd5b933:  3b b8 80 0a 00 00     cmp    edi,DWORD PTR [eax+0xa80]; < nMonStatsTxtRecordCount
6fd5b939:  7d 34                 jge    0x6fd5b96f
6fd5b93b:  3b fd                 cmp    edi,ebp                  ; >= 0 (ebp == 0 from 0x6FD5B72C)
6fd5b93d:  7c 30                 jl     0x6fd5b96f
6fd5b93f:  81 ff 02 02 00 00     cmp    edi,0x202                ; 514:nihlathak -> Obj#461 (0x1CD)
6fd5b945:  74 1b                 je     0x6fd5b962
6fd5b947:  81 ff 18 02 00 00     cmp    edi,0x218                ; <= 536 -> keep monster
6fd5b94d:  7e 20                 jle    0x6fd5b96f
6fd5b94f:  81 ff 1b 02 00 00     cmp    edi,0x21b                ; > 539 -> keep monster
6fd5b955:  7f 18                 jg     0x6fd5b96f
6fd5b957:  b9 f5 03 00 00        mov    ecx,0x3f5                ; 1013
6fd5b95c:  2b cf                 sub    ecx,edi                  ; 1013 - {537,538,539} = {476,475,474}
6fd5b95e:  8b f9                 mov    edi,ecx
6fd5b960:  eb 05                 jmp    0x6fd5b967
6fd5b962:  bf cd 01 00 00        mov    edi,0x1cd                ; Obj#461 dummy
6fd5b967:  89 54 24 18           mov    DWORD PTR [esp+0x18],edx ; nUnitType = 2 (UNIT_OBJECT)
6fd5b96b:  89 6c 24 30           mov    DWORD PTR [esp+0x30],ebp ; nMode = 0 (dwFlags read at +0x6FD5B989 = 0)
6fd5b96f:  8b 1e                 mov    ebx,DWORD PTR [esi]      ; read x, y, dwFlags (= 0)
```

Exact remap produced for all 3 `MtnTop.ds1` entries (with `nUnitType = 2`, `nMode = 0`, `dwFlags = 0`):

| DS1 Record | `MonPreset:A5` | Original Monster (`type=1`) | `0x3F5 - edi` | Remapped Object (`type=2`) | `InitFn` (`D2Game`) | `OperateFn` (`D2Game`) |
|---|---|---|---|---|---|---|
| `[4]` `(48, 67)` | `id=24` | `537:ancientstatue1` (`0x219`) | `1013 - 537 = 476` | **`Obj#476`** (`Ancient Statue 2`) | `65` (`0x6FC78EF0`) | `64` (`0x6FC79A60`) |
| `[3]` `(37, 77)` | `id=25` | `538:ancientstatue2` (`0x21A`) | `1013 - 538 = 475` | **`Obj#475`** (`Ancient Statue 1`) | `64` (`0x6FC78E50`) | `63` (`0x6FC79AB0`) |
| `[5]` `(58, 77)` | `id=26` | `539:ancientstatue3` (`0x21B`) | `1013 - 539 = 474` | **`Obj#474`** (`Ancient Statue 3`) | `63` (`0x6FC78EA0`) | `62` (`0x6FC79B00`) |

When the player activates the Ancients' Altar (`Obj#546`), `ACT5Q5` spawns `540..542:ancientbarb1..3` (`AI = Ancient`) directly from the object coordinates of `Obj#474..476`; monsters `537..539` are never instantiated.

### 4.2 Exhaustive `D2Game.dll` Immediate Scan for `0x219..0x21B` (`537..539`)

Every single occurrence of `0x219`, `0x21a`, `0x21b` across all of `D2Game.dll` (`9` instructions, **`0`** monster spawns):

| VA | Containing Function | Instruction | Verified Semantics (Not a Monster Spawn) |
|---|---|---|---|
| `0x6FC76EF3`, `0x6FC76EFD` | `ACT5Q6_ActiveFilter` (`0x6FC76EF0`, quest flag `0x28`, installed at `0x6FC8012A`, calls `0x6FC76640` checking quest `0x23`) | `cmp edi, 0x219` / `cmp edi, 0x21b` | Legacy read-only NPC status-filter check (`npcClassId ∈ [537..539] → return 1`); never spawns any unit. |
| `0x6FC7702B`, `0x6FC77036` | `ACT5Q6_Callback00_NpcActivate` (`0x6FC77000`, installed at `0x6FC8009C`) | `cmp ebp, 0x219` / `cmp ebp, 0x21b` | Legacy read-only NPC-interaction dialogue comparison against `pNpc->dwClassId`; never spawns any unit. |
| `0x6FC776C7`, `0x6FC776CF` | `ACT5Q5_Callback00_NpcActivate` (`0x6FC775F0`, quest flag `0x27`, installed at `0x6FC7FB6C`) | `cmp ebx, 0x219` / `cmp ebx, 0x21b` | Legacy read-only NPC-dialogue dispatch (`call 0x6FC53EB0` setting scroll state `4`); never spawns any unit. |
| `0x6FC7459E` | `ITEMS_PlaceLoadedPlayerOrMercItem` (`0x6FC74420`) | `mov edx, 0x219` | Source line number `537` paired with `0x6FC745A3: mov ecx, 0x6fd1c138` (`"..\Source\D2Game\PLAYER\PlrSave.cpp"`) passed to `0x6FCF76A0` (item placement helper). |
| `0x6FD02EC0` | `QUESTS_ChainStatusFilterPromoteState1B` (`0x6FD02E80`) | `push 0x21b` | `Fog.dll.#10265` / `Fog.dll.#10024` assertion line number `539`. |
| `0x6FD08D13` | `ACT3Q1_OnNpcSpeechComplete` (`0x6FD08B60`, Quest `0x14 = 20`, The Golden Bird) | `cmp ax, 0x21a` | Compares `wMessageId = WORD [pQuestArg+0x18]` (loaded at `0x6FD08B69`) for NPC `si == 0xFE` (`254:alkor`, checked at `0x6FD08C5A`, sibling of `0x216` Jade Figurine `'g34 '` hand-in at `0x6FD08C69..0x6FD08C78`). Updates quest `0x14` flags via `D2Common.#10174/#10593/#10003` — not a monster ID. |

*(Off-by-one check: `0x218` appears in `D2Game.dll` only as stack-frame displacements `[esp+0x218]`.)*

Verbatim excerpt for `0x6FD08D13` (`ACT3Q1_OnNpcSpeechComplete`), `0x6FC7459E`, and `0x6FD02EC0`:

```asm
; D2Game.dll — ACT3Q1_OnNpcSpeechComplete (0x6FD08B60)
6fd08b69:  66 8b 47 18           mov    ax,WORD PTR [edi+0x18] ; wMessageId (speech scroll ID)
6fd08b6d:  66 8b 77 14           mov    si,WORD PTR [edi+0x14] ; wNpcClassId
6fd08b73:  66 89 44 24 14        mov    WORD PTR [esp+0x14],ax
...
6fd08c5a:  66 81 fe fe 00        cmp    si,0xfe                ; 254:alkor
6fd08c65:  8b 44 24 14           mov    eax,DWORD PTR [esp+0x14]
6fd08c69:  66 3d 16 02           cmp    ax,0x216               ; Jade Figurine ('g34 ') speech
6fd08c6d:  0f 85 a0 00 00 00     jne    0x6fd08d13
...
6fd08d13:  66 3d 1a 02           cmp    ax,0x21a               ; Alkor reward speech ID 538 (NOT monster!)
6fd08d17:  0f 85 83 01 00 00     jne    0x6fd08ea0
6fd08d1d:  6a 00                 push   0x0
6fd08d1f:  6a 14                 push   0x14                   ; Quest 20 = ACT3Q1 (Golden Bird)
6fd08d22:  e8 41 18 f2 ff        call   0x6fc2a568             ; D2Common.dll.#10174 (GetQuestFlag)

; D2Game.dll — ITEMS_PlaceLoadedPlayerOrMercItem (0x6FC74420) @ 0x6FC7459E:
6fc7459e:  ba 19 02 00 00        mov    edx,0x219              ; line 537
6fc745a3:  b9 38 c1 d1 6f        mov    ecx,0x6fd1c138         ; "..\Source\D2Game\PLAYER\PlrSave.cpp"
6fc745a8:  e8 f3 30 08 00        call   0x6fcf76a0

; D2Game.dll — QUESTS_ChainStatusFilterPromoteState1B (0x6FD02E80) @ 0x6FD02EC0:
6fd02ec0:  68 1b 02 00 00        push   0x21b                  ; line 539
6fd02ec5:  e8 10 74 f2 ff        call   0x6fc2a2da             ; Fog.dll.#10265
6fd02eca:  50                    push   eax
6fd02ecb:  68 f9 9f d1 6f        push   0x6fd19ff9             ; ""
6fd02ed0:  e8 ed 73 f2 ff        call   0x6fc2a2c2             ; Fog.dll.#10024
```

### 4.3 `MonAI 132:AncientStatue` (`D2Game:0x6FCC4F40`) & `D2Common.#10751` (`0x6FD6AA00`)

`D2Game:0x6FCC4F40` has **0 direct `call` callers** and **1 data reference** in `D2Game.dll` (file offset `0x10EFD0` = `D2Game_MonsterAiTable[132].pfnAiThink` @ `0x6FD2EFD0`). It is the abandoned prototype AI where a statue monster checks Quest `0x23` (`ACT5Q5`, `[pQuestData+0x11] != 0`, `0x6FC766D0 == 0`, `!hasState(0x92)`) and casts Skill `#302` (`0x12E = MinionSpawner`) to awaken itself:

```asm
; D2Game.dll — MonAI[132] AncientStatue pfnAiThink (0x6FCC4F40..0x6FCC4FC6)
6fcc4f40:  53                    push   ebx
6fcc4f41:  8b d9                 mov    ebx,ecx                ; pGame
6fcc4f43:  8b 83 f4 10 00 00     mov    eax,DWORD PTR [ebx+0x10f4] ; pQuestControl
...
6fcc4f56:  83 38 23              cmp    DWORD PTR [eax],0x23   ; QUEST_A5Q5_ANCIENTS (35)
6fcc4f59:  74 18                 je     0x6fcc4f73
...
6fcc4f65:  6a 19                 push   0x19                   ; idle stall 25 frames
6fcc4f69:  e8 52 d3 04 00        call   0x6fd122c0             ; AI_Stall
...
6fcc4f73:  8b 40 18              mov    eax,DWORD PTR [eax+0x18]
6fcc4f76:  8a 48 11              mov    cl,BYTE PTR [eax+0x11]
6fcc4f79:  84 c9                 test   cl,cl
6fcc4f7b:  74 e8                 je     0x6fcc4f65
6fcc4f7d:  8b c3                 mov    eax,ebx
6fcc4f7f:  e8 4c 17 fb ff        call   0x6fc766d0             ; returns pQuestData->+0x0C
6fcc4f84:  85 c0                 test   eax,eax
6fcc4f86:  75 dd                 jne    0x6fcc4f65
6fcc4f88:  68 92 00 00 00        push   0x92
6fcc4f8d:  56                    push   esi
6fcc4f8e:  e8 fb 56 f6 ff        call   0x6fc2a68e             ; D2Common.dll.#10494 (CheckState)
6fcc4f93:  85 c0                 test   eax,eax
6fcc4f95:  75 ce                 jne    0x6fcc4f65
...
6fcc4fb6:  68 2e 01 00 00        push   0x12e                  ; Skill #302 MinionSpawner
6fcc4fbb:  b0 04                 mov    al,0x4                 ; MONMODE_ATTACK1
6fcc4fbd:  8b ce                 mov    ecx,esi
6fcc4fbf:  e8 bc d3 04 00        call   0x6fd12380             ; AI_UseSkill
6fcc4fc6:  c2 04 00              ret    0x4
```

**`D2Common.#10751` (`0x6FD6AA00`) verification**: In its upper switch (`0x6FD6AD98: add edx, -0x1e4; cmp edx, 0x3c`, byte table `0x6FD6B184`, jump table `0x6FD6B170`), `baseId == 537 (0x219)` is an **input-only** case (`slot 2 -> 0x6FD6AE97`) corresponding to that abandoned Skill `#302` flow: `0x6FD6AE97..0x6FD6AEB4` reads `ebx = BYTE [monstats[classId] + 0x4B]` (subclass index `0..2`), and **`0x6FD6AEBA..0x6FD6AEC9` sets the output base class to `0x21C` (`540:ancientbarb1`)** — it spawns `540..542`, **never** `537..539` (note: `0x6FD6AE6A..0x6FD6AE92` above `0x6FD6AE97` is only a `push 0x1fc` Fog assert; `0x6FD6AE97` itself is the `monstats+0x4B` read, while the actual `0x21C = 540` spawn base is at **`0x6FD6AEBA..0x6FD6AEC9`**):

```asm
; D2Common.dll — #10751 (0x6FD6AA00) @ 0x6FD6AD98..0x6FD6ADAE & 0x6FD6AE97..0x6FD6AED9
; Upper switch byte table @ 0x6FD6B184 (baseId = 0x1E4 + i):
;   484(0x1E4)->slot0(0x6FD6ADB5), 526/528->slot1(0x6FD6AE27),
;   537(0x219)->slot2(0x6FD6AE97), 544(0x220)->slot3(0x6FD6AFA8)
6fd6ae97:  85 c0                 test   eax,eax
6fd6ae99:  7c 1b                 jl     0x6fd6aeb6
6fd6ae9b:  3b 05 58 09 df 6f     cmp    eax,DWORD PTR ds:0x6fdf0958
6fd6aea1:  7d 13                 jge    0x6fd6aeb6
6fd6aea3:  8b 15 50 09 df 6f     mov    edx,DWORD PTR ds:0x6fdf0950
6fd6aea9:  69 c0 a8 01 00 00     imul   eax,eax,0x1a8
6fd6aeaf:  0f b6 5c 10 4b        movzx  ebx,BYTE PTR [eax+edx*1+0x4b] ; subIdx (0,1,2)
6fd6aeb4:  eb 02                 jmp    0x6fd6aeb8
6fd6aeb6:  33 db                 xor    ebx,ebx
6fd6aeb8:  33 c0                 xor    eax,eax
6fd6aeba:  81 f9 1c 02 00 00     cmp    ecx,0x21c               ; 540:ancientbarb1 (NOT 537..539!)
6fd6aec0:  0f 9f c0              setg   al
6fd6aec3:  48                    dec    eax
6fd6aec4:  25 e3 fd ff ff        and    eax,0xfffffde3
6fd6aec9:  05 1c 02 00 00        add    eax,0x21c               ; base = 540:ancientbarb1
6fd6aece:  8b c8                 mov    ecx,eax
6fd6aed0:  e8 5b 6a fe ff        call   0x6fd51930              ; AdvanceNextInClass(540, subIdx) -> 540..542
6fd6aed5:  8b 4c 24 18           mov    ecx,DWORD PTR [esp+0x18]
6fd6aed9:  89 01                 mov    DWORD PTR [ecx],eax
```

Because `537..539` can never be spawned on the server, `MonAI 132:AncientStatue` (`0x6FCC4F40`) is **strictly unreachable**.

### 4.4 Empirical Confirmation from Real-DLL Trace (`a5g4-a5q5-rite-of-passage`)

In committed zero-divergence real-DLL trace `tests/fixtures/oracle/play/bot-recordings/a5g4-a5q5-rite-of-passage.dll-trace.ndjson.gz` (`2,291` F3+ frames in `L120` Arreat Summit, `MtnTop.ds1` origin `(10000, 12540)`):
- **`S2C 0x51` (`AssignObject`, `type=2`) on Frame `6765`** emits the exact 3 remapped objects at the exact `MtnTop.ds1` coordinates of `id=24..26`:
  - `Obj#476` (`Ancient Statue 2`, `uid=134`) at **`(10048, 12607)`** = `(10000, 12540) + (48, 67)` (`MtnTop.ds1 [4] id=24 → 537 → 1013-537=476`)
  - `Obj#475` (`Ancient Statue 1`, `uid=136`) at **`(10037, 12617)`** = `(10000, 12540) + (37, 77)` (`MtnTop.ds1 [3] id=25 → 538 → 1013-538=475`)
  - `Obj#474` (`Ancient Statue 3`, `uid=133`) at **`(10058, 12617)`** = `(10000, 12540) + (58, 77)` (`MtnTop.ds1 [5] id=26 → 539 → 1013-539=474`)
  - *(Control objects: `Obj#546` altar `uid=135` at `(10048, 12618)` = `+(48, 78)`; `Obj#547` WSK1 gate `uid=137` at `(10048, 12565)` = `+(48, 25)`.)*
- **`t1` monsters**: `537`, `538`, `539` have **`0` occurrences**; upon activating the altar, awakened `540:ancientbarb1`, `541:ancientbarb2`, `542:ancientbarb3` spawn directly.

---

## 5. Metrics Exclusion Mapping (`tools/oracle/report-parity-metrics.ts`)

- **`DEPRECATED_NON_NPC_MONSTER_GROUPS_113C`** — add group `I_disabled_ds1_preset_flag1`: `ids: [574]`, `proof: 'kb/monsters/d2game-unreachable-presets-537-539-574-113c.md'`.
- **`DEPRECATED_NPC_MONSTER_CLASS_IDS_113C`** — append `537, 538, 539` (fail-closed if ever observed).
- **`DEPRECATED_MONAI_IDS_113C`** — append `132` (`AncientStatue`, automatically derived once `537..539` are excluded; fail-closed if ever observed).
