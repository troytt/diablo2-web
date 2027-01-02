# Unreachable Dynamic Monster Variants: `467:suicideminion7`, `551:painworm1`, `553:painworm3`, `566:baaltentacle5` (v1.13c)

> Authoritative disassembly, MPQ, and exhaustive DS1 proof for Group **H** (`H_unreachable_dynamic_transforms`) in `tools/oracle/report-parity-metrics.ts` (`#2122`, `[T2][Monsters-A]`).
>
> Companion exclusion ledger: [`d2game-deprecated-unreachable-monsters-113c.md`](./d2game-deprecated-unreachable-monsters-113c.md).

## 1. Executive Summary & Binary Ground Truth

Verified directly against unmodified Diablo II: Lord of Destruction v1.13c shipped archives (`Patch_D2.mpq` > `d2exp.mpq` > `d2data.mpq`) and native binaries:
- `D2Game.dll` SHA-1: `b452c203b00f48bbb95cb5cda6419e4f2466cdea`
- `D2Common.dll` SHA-1: `7221fc21acfc81a5cbcf7f80ce6b1c0106e8bf0c`
- `monstats.bin`: `734` rows × `0x1A8` bytes; `levels.bin`: `137` rows (`L0..L136`) × `0x220` bytes.
- Exhaustive DS1 decode (`LvlPrest.txt` `File1..6` = `2,043` unique DS1s ∪ `LvlSub.txt` `File` = `34` additional unique DS1s = **`2,077` unique DS1 files**): **`2,077` decoded, `0` missing, `0` errors, `2,268` `type=1` monster presets, `0` hits** for any of `{467, 551, 553, 566}` (and `0` hits for `459:minion7`, `overseer*`, or `putriddefiler*`).

| `hcIdx` | `MonStats.Id` | `BaseId` | `NextInClass` Parent | Verdict | Root Cause in 1.13c `D2Game.dll` / `D2Common.dll` |
|---:|---|---:|---|---|---|
| `566` | `baaltentacle5` | `562` | `565:baaltentacle4` | **STRICTLY UNREACHABLE** | `D2Common.#10751` (`0x6FD6AFE9..0x6FD6B004`): `nSteps = rand(2) + arg6`. All 4 `D2Game` callers pass `arg6 = nDiff ∈ {0,1,2}` or `0` (max `nSteps = 3` → `565`); `566` requires `nSteps = 4` (`arg6 >= 3`). |
| `467` | `suicideminion7` | `461` | `466:suicideminion6` | **STRICTLY UNREACHABLE** | Sole morph `0x6FC2D850` (Skill #295 `Overseer Whip`) requires `459:minion7` (`subIdx=6`), which spawns/resolves ONLY in `L129` (`MonLvl1Ex=40`) where no Overseer/Nihlathak exists. Revived Overseers skip Skill #295 at `0x6FC38079..82` (`align == 2`); hostile casters reject Revived/Confused/Attracted `459` via `0x6FC35C99 -> 0x6FD00A60 -> 0x6FD00B25 -> D2Common:0x6FDD4D30` (`#10666`); Nihlathak has `boss=1` (`#11085` blocks Revive). |
| `551` | `painworm1` | `551` | *(base; `Skills[#300].summon`)* | **STRICTLY UNREACHABLE** | Both spawn sites pass `0x227` through `D2Common.#10581` (`0x6FD6A770`), which advances `NextInClass` while `Level <= Levels.bin[+0x16] (MonLvl1Ex) + 1` (no difficulty param). All 4 defiler levels (`L123/124/128/130`) have `MonLvl1Ex >= 34` → `>= 552`. Defilers `546..549` have `[+0x0C]=0x4B` (`boss=1`), `[+0x0E]=0x00` (cannot Revive via `#11085`); `0x6FC2C15A` rejects `align == 2` victims; death event `0x6FC42B50..55` sets state `0x68` (`corpse_nodraw`, `udead=1`). |
| `553` | `painworm3` | `551` | `552:painworm2` | **STRICTLY UNREACHABLE** | Same `D2Common.#10581` rule: `553` (`Level=36`, next `554` `Level=37`) requires `36 <= MonLvl1Ex + 1 < 37` ⇔ `MonLvl1Ex == 35`. **0 of 136 levels** have `MonLvl1Ex == 35` (or `MonLvl1 == 35`). |

### MPQ Table Cross-Check (All 4 IDs)

| Table / Columns | Hits for `{467, 551, 553, 566}` |
|---|---|
| `Levels.txt` (`mon1..10`, `nmon1..10`, `umon1..10`, `cmon1..4`, `smon1..4`) | **0** |
| `SuperUniques.txt` (`Class`) | **0** |
| `MonPreset.txt` (`Place`, Acts 1–5) | **0** |
| `MonStats.txt` (`spawn`, `minion1`, `minion2`) | **0** |
| `MonStats.txt` (`NextInClass`) | `466→467`, `552→553`, `565→566` (chain links only) |
| `Skills.txt` (`summon`) | **`#300:Impregnate` → `painworm1` (`551`) only** (`467/553/566`: **0**) |
| `Hireling.txt` (`Class`) | **0** |
| `UniqueItems.txt` / `Runes.txt` / `SetItems.txt` (`reanimate`) | **0** (only `Tomb Reaver` & `Runeword38` → `1:skeleton2`) |
| All `2,077` unique DS1s (`2,043` `LvlPrest` + `34` `LvlSub`, `2,268` `type=1`) | **0** |

### Verified `D2Game.dll` Import Thunks Cited Below

Confirmed directly from the `D2Game.dll` PE import table and `D2Common.dll` PE export table:

| `D2Game` Thunk | IAT VA | Target Export | Target VA |
|---|---|---|---|
| `0x6FC2A2EC` | — | `Fog.dll.#10046` (assert/log helper) | — |
| `0x6FC2A3CA` | `0x6FD1826C` | `D2Common.dll.#10945` (`STATES_ToggleState`) | `0x6FD84510` |
| `0x6FC2A478` | — | `D2Common.dll.#10331` (`UNITS_GetRoom`) | `0x6FD7FE10` |
| `0x6FC2A514` | `0x6FD1834C` | `D2Common.dll.#10830` (`UNITS_GetAlignment`) | `0x6FD891F0` |
| `0x6FC2A520` | — | `D2Common.dll.#10688` (`DATATBLS_GetObjectsTxtRecord`) | `0x6FD8E980` |
| `0x6FC2A688` | — | `D2Common.dll.#10648` (`UNITS_IsDeadOrUnusable` / mode check) | `0x6FD6A520` |
| `0x6FC2A68E` | — | `D2Common.dll.#10494` (`STATES_CheckState`) | `0x6FD83CD0` |
| `0x6FC2A6F4` | `0x6FD1848C` | `D2Common.dll.#10666` (`UNITS_AreUnitsAligned`, export RVA `0x84D30`) | `0x6FDD4D30` |
| `0x6FC2AC64` | `0x6FD1882C` | `D2Common.dll.#10751` (`UNITS_GetMonsterSplitSpawnParams`) | `0x6FD6AA00` |
| `0x6FC2ACBE` | — | `D2Common.dll.#10035` (`DATATBLS_GetMonsterChainInfo`) | `0x6FDA3850` |
| `0x6FC2AD5A` | `0x6FD188D0` | `D2Common.dll.#11085` (`MONSTERS_CanBeRevivedOrConverted`) | `0x6FD81200` |
| `0x6FC2ADC0` | — | `D2Common.dll.#10444` (`UNITS_IsCorpseUseable`) | `0x6FDA0150` |
| `0x6FC2ADFC` | `0x6FD1893C` | `D2Common.dll.#10581` (`DRLG_ResolveMonsterSubClassIdForRoom`) | `0x6FD6A770` |
| `0x6FC2AE62` | — | `D2Common.dll.#10555` (`STATLIST_GetSkillId`) | `0x6FD87D50` |
| `0x6FC2B204` | — | `D2Common.dll.#11025` (`DUNGEON_IsRoomInNonTownArea` / spawnable check) | `0x6FD8BFB0` |

*(Note: `D2Common.dll` export ordinal `#10665` is RVA `0x45990` = `0x6FD95990`; the thunk `0x6FC2A6F4` at IAT `0x6FD1848C` imports ordinal `#10666`, RVA `0x84D30` = `0x6FDD4D30`.)*

---

## 2. Proof for `566:baaltentacle5`

### 2.1 `MonStats` Chain & Skill #315 (`Baal Tentacle`)

- `NextInClass` chain (`BaseId = 562 = 0x232`): `562:baaltentacle1 (L34)` → `563:baaltentacle2 (L35)` → `564:baaltentacle3 (L36)` → `565:baaltentacle4 (L37)` → `566:baaltentacle5 (L42)` → `-1`.
- Only 3 `MonStats` rows carry `Skill #315 Baal Tentacle` (`srvdofunc = 140`, `D2Game:0x6FC2CB30`): `544:baalcrab`, `570:baalclone`, and `709:uberbaal` — all share `BaseId = 544 (0x220)`.

### 2.2 `D2Common.#10751` (`0x6FD6AA00`): Exact Stack Layout (`[esp+0x28]` = Arg 6)

`D2Common.#10751` is a 7-argument `__stdcall` (`ret 0x1c` at `0x6FD6B052` and `0x6FD6B0DA`):
`(arg1=pUnit, arg2=pOutClassId, arg3=pOutX, arg4=pOutY, arg5=pOutModeOrCount, arg6=nDiff, arg7=pCallbackOrZero)`.

The prologue pushes 4 registers (`ebx`, `ebp`, `esi`, `edi` = `0x10` bytes) plus the return address (`0x04`) = `0x14` bytes total:
- `[esp+0x14]` = `arg1` (`pUnit`)
- `[esp+0x18]` = `arg2` (`pOutClassId`)
- `[esp+0x1C]` = `arg3` (`pOutX`)
- `[esp+0x20]` = `arg4` (`pOutY`)
- `[esp+0x24]` = `arg5` (`pOutModeOrCount`)
- **`[esp+0x28]` = `arg6` (`nDiff` / difficulty offset)**
- `[esp+0x2C]` = `arg7`

```asm
; === D2Common.dll 0x6FD6AA00..0x6FD6AA10 (prologue: 4 pushes + retaddr = 0x14) ===
6fd6aa00:	53                   	push   ebx
6fd6aa01:	55                   	push   ebp
6fd6aa02:	56                   	push   esi
6fd6aa03:	8b 74 24 10          	mov    esi,DWORD PTR [esp+0x10]   ; arg1 = pUnit
6fd6aa07:	85 f6                	test   esi,esi
6fd6aa09:	57                   	push   edi

; === D2Common.dll 0x6FD6AFA8..0x6FD6B052 (case BaseId == 0x220 = 544) ===
6fd6afa8:	8b 54 24 18          	mov    edx,DWORD PTR [esp+0x18]   ; arg2 = pOutClassId
6fd6afac:	8b 1a                	mov    ebx,DWORD PTR [edx]        ; *pOutClassId
6fd6afae:	33 c0                	xor    eax,eax
6fd6afb0:	81 f9 3a 02 00 00    	cmp    ecx,0x23a                  ; nMonStats > 570
6fd6afb6:	0f 9f c0             	setg   al
6fd6afb9:	8d 7e 20             	lea    edi,[esi+0x20]             ; &pUnit->tSeed
6fd6afbc:	48                   	dec    eax
6fd6afbd:	25 c5 fd ff ff       	and    eax,0xfffffdc5
6fd6afc2:	05 3a 02 00 00       	add    eax,0x23a                  ; 570 (baalclone)
6fd6afc7:	3b d8                	cmp    ebx,eax
6fd6afc9:	0f 84 86 00 00 00    	je     0x6fd6b055                 ; BaalClone skips tentacle calc
6fd6afcf:	33 c0                	xor    eax,eax
6fd6afd1:	81 f9 32 02 00 00    	cmp    ecx,0x232                  ; nMonStats > 562
6fd6afd7:	0f 9f c0             	setg   al
6fd6afda:	8b cf                	mov    ecx,edi
6fd6afdc:	48                   	dec    eax
6fd6afdd:	25 cd fd ff ff       	and    eax,0xfffffdcd
6fd6afe2:	05 32 02 00 00       	add    eax,0x232                  ; ebp = 562 (baaltentacle1)
6fd6afe7:	8b e8                	mov    ebp,eax
6fd6afe9:	b8 02 00 00 00       	mov    eax,0x2
6fd6afee:	e8 bd 60 fe ff       	call   0x6fd510b0                 ; SEED_RollRandom(2) -> {0, 1}
6fd6aff3:	8b d8                	mov    ebx,eax
6fd6aff5:	03 5c 24 28          	add    ebx,DWORD PTR [esp+0x28]   ; ebx = rand(2) + arg6 (nDiff)
6fd6aff9:	8b cd                	mov    ecx,ebp                    ; 0x232 (562)
6fd6affb:	e8 30 69 fe ff       	call   0x6fd51930                 ; AdvanceNextInClass(562, ebx)
6fd6b000:	8b 4c 24 18          	mov    ecx,DWORD PTR [esp+0x18]
6fd6b004:	89 01                	mov    DWORD PTR [ecx],eax        ; *pOutClassId = 562 + ebx
...
6fd6b052:	c2 1c 00             	ret    0x1c                       ; 7 args * 4 = 0x1c
```

Therefore:
- `rand(2) ∈ {0, 1}` ⇒ `nSteps = rand(2) + arg6 ∈ {arg6, arg6 + 1}`.
- Reaching `566:baaltentacle5` requires `nSteps = 4`, i.e., **`arg6 >= 3`**.

### 2.3 Exhaustive Caller Audit of `D2Common.#10751` (`0` in `D2Common`, `4` in `D2Game`)

Scanning the full `objdump` disassembly of both binaries:
- **`D2Common.dll`** internal `call`/`jmp 0x6fd6aa00`: **0 callers**.
- **`D2Game.dll`** `call`/`jmp 0x6fc2ac64` (thunk for `D2Common.#10751`): **exactly 4 callers**:

1. **`0x6FC2CB91`** (inside `0x6FC2CB30`, Skill #315 `Baal Tentacle`):
   - `ebx = 0` (`xor ebx, ebx` at `0x6FC2CB38`), `edi = pGame`.
   - Pushes `arg7 = 0` (`push ebx`), **`arg6 = BYTE [pGame+0x6D]`** (`nDiff ∈ {0=Normal, 1=Nightmare, 2=Hell}`), called **once per cast** before the spawn loop at `0x6FC2CC6A` (`ebp = nDiff + rand(3) + 2`).
   - Resulting class IDs: Normal `{562, 563}`, Nightmare `{563, 564}`, Hell `{564, 565}` (**max `565`, never `566`**).
2. **`0x6FCA795D`** (inside `0x6FCA77B0`): `xor edi, edi` at `0x6FCA77CB`; `push edi; push edi` at `0x6FCA7941/0x6FCA7944` → **`arg6 = 0`**, `arg7 = 0` (max `563`).
3. **`0x6FCA7B22`** (inside `0x6FCA7A60`): `push 0x6fc40c60` (`arg7`) at `0x6FCA7B06`; `push 0x0` (`arg6`) at `0x6FCA7B0B` → **`arg6 = 0`** (max `563`).
4. **`0x6FCD7DF0`** (inside `0x6FCD7D30`, Baal Clone): `movzx edx, BYTE [edi+0x6d]` (`nDiff ∈ {0,1,2}` at `0x6FCD7DBE`, pushed as `arg6` at `0x6FCD7DCE`), and writes `*pOutClassId = 0x23A` (`570:baalclone`) at `0x6FCD7DC9..0x6FCD7DCF`, taking `je 0x6fd6b055` at `0x6FD6AFC9` (never enters tentacle branch).

```asm
; === Caller 1: D2Game.dll 0x6FC2CB72..0x6FC2CB91 (Skill #315 Baal Tentacle) ===
6fc2cb72:	0f b6 47 6d          	movzx  eax,BYTE PTR [edi+0x6d]    ; nDiff in {0, 1, 2}
6fc2cb76:	53                   	push   ebx                        ; arg7 = 0
6fc2cb77:	50                   	push   eax                        ; arg6 = nDiff
6fc2cb78:	8d 4c 24 20          	lea    ecx,[esp+0x20]
6fc2cb7c:	8d 6c 10 02          	lea    ebp,[eax+edx*1+0x2]        ; count = nDiff + rand(3) + 2
6fc2cb80:	8d 54 24 30          	lea    edx,[esp+0x30]
6fc2cb84:	52                   	push   edx                        ; arg5
6fc2cb85:	8d 44 24 28          	lea    eax,[esp+0x28]
6fc2cb89:	50                   	push   eax                        ; arg4
6fc2cb8a:	51                   	push   ecx                        ; arg3
6fc2cb8b:	8d 54 24 38          	lea    edx,[esp+0x38]
6fc2cb8f:	52                   	push   edx                        ; arg2 = &outClassId
6fc2cb90:	56                   	push   esi                        ; arg1 = pUnit
6fc2cb91:	e8 ce e0 ff ff       	call   0x6fc2ac64                 ; D2Common.#10751

; === Caller 2: D2Game.dll 0x6FCA77CB & 0x6FCA7941..0x6FCA795D ===
6fca77cb:	33 ff                	xor    edi,edi
...
6fca7941:	57                   	push   edi                        ; arg7 = 0
6fca7942:	03 ca                	add    ecx,edx
6fca7944:	57                   	push   edi                        ; arg6 = 0
...
6fca795d:	e8 02 33 f8 ff       	call   0x6fc2ac64                 ; D2Common.#10751

; === Caller 3: D2Game.dll 0x6FCA7B06..0x6FCA7B22 ===
6fca7b06:	68 60 0c c4 6f       	push   0x6fc40c60                 ; arg7
6fca7b0b:	6a 00                	push   0x0                        ; arg6 = 0
...
6fca7b22:	e8 3d 31 f8 ff       	call   0x6fc2ac64                 ; D2Common.#10751

; === Caller 4: D2Game.dll 0x6FCD7DBE..0x6FCD7DF0 (Baal Clone, *pClass = 0x23A) ===
6fcd7dbe:	0f b6 57 6d          	movzx  edx,BYTE PTR [edi+0x6d]    ; nDiff in {0, 1, 2}
6fcd7dc2:	55                   	push   ebp                        ; arg7
6fcd7dc3:	48                   	dec    eax
6fcd7dc4:	25 c5 fd ff ff       	and    eax,0xfffffdc5
6fcd7dc9:	05 3a 02 00 00       	add    eax,0x23a                  ; 570:baalclone
6fcd7dce:	52                   	push   edx                        ; arg6 = nDiff
6fcd7dcf:	89 44 24 2c          	mov    DWORD PTR [esp+0x2c],eax   ; *pOutClassId = 0x23A
...
6fcd7df0:	e8 6f 2e f5 ff       	call   0x6fc2ac64                 ; D2Common.#10751
```

### 2.4 Exhaustive `D2Game.dll` Direct Immediate Scan (`0x232..0x236`)

All 7 non-offset occurrences of `0x232..0x236` in `D2Game.dll` are non-monster IDs (`0` monster-spawn hits):

| VA | Instruction | Context |
|---|---|---|
| `0x6FC677BE` | `mov edx, 0x232` | Precedes `mov ecx, 0x2; call 0x6fd01d90` → `UNIT_OBJECT` `562` (`Dummy invisible base`) |
| `0x6FCC39EE` | `cmp DWORD PTR [esi+0x4], 0x233` | Follows `cmp DWORD PTR [esi], 0x2` → `UNIT_OBJECT` `563` (`baals portal`) |
| `0x6FD090A4` | `cmp bx, 0x234` | 16-bit item/quest ID comparison, not a monster spawn |
| `0x6FC7D7FD`, `0x6FC7D8B7` | `mov [ebp+0x4], 0x235` / `push 0x235` | Follows `mov [ebp+0x0], 0x2` (`UNIT_OBJECT` `565`, `last portal`) + `call 0x6fc2a520` (`D2Common.#10688` `GetObjectsTxtRecord`) |
| `0x6FCDB07B`, `0x6FCDB138` | `mov [ebp+0x4], 0x236` / `push 0x236` | Follows `mov [ebp+0x0], 0x2` (`UNIT_OBJECT` `566`, `last last portal`) + `call 0x6fc2a520` (`D2Common.#10688`) |

Since `564:baaltentacle3` and `565:baaltentacle4` ARE reachable and verified in Hell (`nDiff=2`), `566:baaltentacle5` is strictly unreachable across all vanilla v1.13c gameplay.

---

## 3. Proof for `467:suicideminion7`

### 3.1 Sole Morph Path & All 3 Callers of `MONSTER_MorphMonsterClassId` (`0x6FCCFC50`)

- Direct immediate scan for `0x1D3` (`467`) in `D2Game.dll`: **0 hits**.
- Exhaustive scan of `call`/`jmp 0x6fc2d850` (the suicide-minion class-morph helper): **1 caller** (`0x6FC2DADA`, inside Skill #295 `Overseer Whip` `srvdofunc=131`, `D2Game:0x6FC2D9C0`).
  - `0x6FC2DA66`: requires target `BaseId == 0x1C5` (`453:minion1`).
  - `0x6FC2DA7B..0x6FC2DADA`: evaluates `calc1 = par1 = 65`; rolls `rand(100)`; if `>= 65` (35% chance) and target lacks state `0x8D` (`bloodlust`), calls `0x6FC2D850`.
  - `0x6FC2D850`: resolves `Skills[#295].summon = 461 (suicideminion1)` via `0x6FCBEE50`, queries target chain offset `subIdx` via `D2Common.#10035` (`0x6FDA3850`), calls `0x6FC21D30(461, subIdx)` to walk `NextInClass`, and calls `0x6FCCFC50`.
- Exhaustive scan of `call`/`jmp 0x6fccfc50` (`MONSTER_MorphMonsterClassId`) in `D2Game.dll`: **exactly 3 callers**:
  1. **`0x6FC2D8EE`** (in `0x6FC2D850`): Skill #295 `Overseer Whip` morph (analyzed below).
  2. **`0x6FC960D6`** (in `0x6FC960C0`): gated by `BYTE [pMonStats+0x1A4] == 1` (`splEndDie=1`), reads `i16 [pMonStats+0x26]` = `MonStats.minion1`. Verified across all `734` `monstats.bin` rows: the only `8` rows with `[+0x1A4] == 1` are `278..282, 662..664:fetishshaman1..8 → 141..145, 656..658:fetish1..8`; **`0 / 734`** rows have `[+0x26] ∈ [461..468]`.
  3. **`0x6FCC855F`** (in `0x6FCC8430`, `MONAI_BaalThroneThink`): hardcoded `push 0x22f` (`559:baalcrabstairs`).

```asm
; === D2Game.dll 0x6FC2D8C7..0x6FC2D8F3 (sole morph helper 0x6FC2D850; sole caller 0x6FC2DADA) ===
6fc2d8c7:	8b 47 04             	mov    eax,DWORD PTR [edi+0x4]    ; target classId
6fc2d8ca:	53                   	push   ebx
6fc2d8cb:	8d 4c 24 40          	lea    ecx,[esp+0x40]             ; &outSubIdx
6fc2d8cf:	51                   	push   ecx
6fc2d8d0:	6a 00                	push   0x0
6fc2d8d2:	50                   	push   eax
6fc2d8d3:	e8 e6 d3 ff ff       	call   0x6fc2acbe                 ; D2Common.#10035 (0x6FDA3850)
6fc2d8d8:	8b 5c 24 40          	mov    ebx,DWORD PTR [esp+0x40]   ; subIdx
6fc2d8dc:	8b ce                	mov    ecx,esi                    ; 461 (suicideminion1)
6fc2d8de:	e8 4d 44 ff ff       	call   0x6fc21d30                 ; WalkNextInClass(461, subIdx)
6fc2d8e3:	8b 54 24 38          	mov    edx,DWORD PTR [esp+0x38]
6fc2d8e7:	8b d8                	mov    ebx,eax
6fc2d8e9:	52                   	push   edx
6fc2d8ea:	53                   	push   ebx
6fc2d8eb:	55                   	push   ebp
6fc2d8ec:	8b c7                	mov    eax,edi
6fc2d8ee:	e8 5d 23 0a 00       	call   0x6fccfc50                 ; MONSTER_MorphMonsterClassId

; === D2Game.dll 0x6FC21D5D..0x6FC21D87 (NextInClass walk; returns -1 on overflow past 468) ===
6fc21d5d:	0f bf 41 02          	movsx  eax,WORD PTR [ecx+0x2]
6fc21d61:	56                   	push   esi
6fc21d62:	33 f6                	xor    esi,esi
6fc21d64:	85 db                	test   ebx,ebx
6fc21d66:	7e 1d                	jle    0x6fc21d85
6fc21d68:	0f bf 41 04          	movsx  eax,WORD PTR [ecx+0x4]     ; NextInClass
6fc21d6c:	85 c0                	test   eax,eax
6fc21d6e:	7c 15                	jl     0x6fc21d85                 ; -1 exits immediately
6fc21d70:	3b c7                	cmp    eax,edi
6fc21d72:	7d 11                	jge    0x6fc21d85
6fc21d74:	8b c8                	mov    ecx,eax
6fc21d76:	69 c9 a8 01 00 00    	imul   ecx,ecx,0x1a8
6fc21d7c:	03 ca                	add    ecx,edx
6fc21d7e:	74 05                	je     0x6fc21d85
6fc21d80:	46                   	inc    esi
6fc21d81:	3b f3                	cmp    esi,ebx
6fc21d83:	7c e3                	jl     0x6fc21d68
6fc21d85:	5e                   	pop    esi
6fc21d86:	5f                   	pop    edi
6fc21d87:	c3                   	ret

; === Caller 2 of 0x6FCCFC50: D2Game.dll 0x6FC96096..0x6FC960D6 (MonStats.minion1 [+0x26]) ===
6fc96096:	0f b6 88 a4 01 00 00 	movzx  ecx,BYTE PTR [eax+0x1a4]   ; splEndDie
6fc9609d:	49                   	dec    ecx
6fc9609e:	74 20                	je     0x6fc960c0
...
6fc960c0:	66 8b 40 26          	mov    ax,WORD PTR [eax+0x26]     ; MonStats.minion1 (fetish1..8 only)
6fc960c4:	66 85 c0             	test   ax,ax
6fc960c7:	7c 19                	jl     0x6fc960e2
6fc960c9:	0f bf c0             	movsx  eax,ax
6fc960cc:	3b c2                	cmp    eax,edx
6fc960ce:	7f 12                	jg     0x6fc960e2
6fc960d0:	6a 01                	push   0x1
6fc960d2:	50                   	push   eax
6fc960d3:	56                   	push   esi
6fc960d4:	8b c3                	mov    eax,ebx
6fc960d6:	e8 75 9b 03 00       	call   0x6fccfc50

; === Caller 3 of 0x6FCCFC50: D2Game.dll 0x6FCC8555..0x6FCC855F (hardcoded 0x22F) ===
6fcc8555:	6a 01                	push   0x1
6fcc8557:	68 2f 02 00 00       	push   0x22f                      ; 559:baalcrabstairs
6fcc855c:	53                   	push   ebx
6fcc855d:	8b c6                	mov    eax,esi
6fcc855f:	e8 ec 76 00 00       	call   0x6fccfc50
```

In the `BaseId = 453` (`minion1`) chain (`monstats.bin` verified):

| `subIdx` | Source `minion*` (`lvlN`) | `0x6FC21D30(461, subIdx)` |
|---:|---|---|
| `0..5` | `453(31), 454(33), 455(35), 456(36), 457(37), 458(40)` | `461..466` (all reachable & covered) |
| **`6`** | **`459:minion7 (41)`** | **`467:suicideminion7`** |
| `7` | `460:minion8 (42)` *(excluded Group F)* | `468:suicideminion8` *(excluded Group F; `NextInClass=-1`)* |
| `8..10` | `682:minion9 (42), 683:minion10 (42), 684:minion11 (42)` | `-1` (exits at `0x6FC21D6E` on `NextInClass(468) = -1`) |

Thus **`467` can ONLY be produced by a Skill #295 `Overseer Whip` cast targeting `459:minion7`**.

### 3.2 Zero Natural Coexistence (Static `Levels.txt` + All Dynamic `#10581(453)` Spawners)

1. **Static `Levels.txt`**:
   - **`459:minion7`** appears ONLY in **`L129` (`Worldstone Keep Level 2`)**: `mon2=minion7`, `umon2=minion7` (`MonLvl1 = MonLvl1Ex = 40`), a stairs-separated dungeon with no outdoor walk-out.
   - All `MonStats` rows carrying Skill #295 `Overseer Whip`:
     - `479..483, 724` (`overseer1..6`, `Sk3`): `L110` (`mon3/nmon3`), `L111` (`nmon10`), `L112` (`mon1/nmon4/umon1`), `L125` (`umon1`), `L126` (`mon2/umon1`), `L127` (`mon2/nmon2/umon1`), `L130` (`nmon10`), `L135` (`mon1/nmon1/umon1`), plus SuperUniques `#42` (`Siege Boss` / Shenk, `overseer1`, `L110`) and `#56` (`Sharp Tooth Sayer`, `overseer3`, `L111`).
     - `526:nihlathakboss` (`Sk2`): SuperUnique `#60` (`Nihlathak Boss`, `L124` `Halls of Vaught`).
     - **Zero overlap with `L129`**.
2. **Dynamic `D2Common.#10581(pRoom, 0x1C5)` spawners** (complete 8-caller audit in §4.2 below):
   - **`D2Game:0x6FC4567D`** (inside `0x6FC451F0` `MONUMOD_SpawnSuperUniqueMonsterPack`, jump table `0x6FC45780 → 0x6FC4564A`, quest `0x22` Nihlathak pack): `push 0x1c5; call #10581`.
   - **`D2Game:0x6FCC792B`** (inside `0x6FCC7580` `MONAI_NihlathakThink`, `MinionSpawner` skill): `add eax, 0x1c5; push eax; call #10581`.
   - *(Also `MonPlace` preset spawners `0x6FC680D8` [via `0x6FC680A6: mov eax, 0x1c5`] and `0x6FC681F8` [via `0x6FC681D9: mov eax, 0x1c5`], calling the exact same `#10581`.)*
   - Exact runtime simulation of `D2Common.#10581(L, 453)` across **all 136 levels** (`monstats.bin` chain `453:31, 454:33, 455:35, 456:36, 457:37, 458:40, 459:41, 460:42, 682..684:42`): **`#10581(L, 453) == 459` holds ONLY on `L129` (`MonLvl1Ex == 40`, the sole level in `Levels.txt` with `MonLvl1Ex == 40`)**:
     - `L110 (ML1Ex=24)` → `453:minion1`; `L111 (25)` → `453:minion1`; `L112 (26)` → `454:minion2`
     - `L124 (36, mon1=minion6)` → `458:minion6` *(matched immediately in `#10581`'s `mon1..10` loop; even without `mon1`, `36+1=37` would give `457`, never `459`!)*
     - `L125..L128 (39)` → `458:minion6` (`40 <= 40 < 41`)
     - **`L129 (40)` → `459:minion7`** *(no Skill #295 caster)*
     - `L130 (42), L131 (43), L135 (50)` → `684:minion11` (`42 <= 43+`)

```asm
; === D2Game.dll 0x6FC45671..0x6FC4567D (SuperUnique pack #10581(0x1C5)) ===
6fc45671:	68 c5 01 00 00       	push   0x1c5                      ; 453:minion1
6fc45676:	55                   	push   ebp
6fc45677:	e8 fc 4d fe ff       	call   0x6fc2a478                 ; D2Common.#10331 GetRoom
6fc4567c:	50                   	push   eax
6fc4567d:	e8 7a 57 fe ff       	call   0x6fc2adfc                 ; D2Common.#10581

; === D2Game.dll 0x6FCC7915..0x6FCC792B (Nihlathak AI MinionSpawner #10581(0x1C5)) ===
6fcc7915:	0f 9f c0             	setg   al
6fcc7918:	48                   	dec    eax
6fcc7919:	25 3a fe ff ff       	and    eax,0xfffffe3a
6fcc791e:	05 c5 01 00 00       	add    eax,0x1c5                  ; 453:minion1
6fcc7923:	50                   	push   eax
6fcc7924:	56                   	push   esi
6fcc7925:	e8 4e 2b f6 ff       	call   0x6fc2a478                 ; D2Common.#10331 GetRoom
6fcc792a:	50                   	push   eax
6fcc792b:	e8 cc 34 f6 ff       	call   0x6fc2adfc                 ; D2Common.#10581
```

### 3.3 Cross-Level Coexistence Loopholes Closed (Revive / Confuse / Attract / Conversion / Mind Blast)

1. **Revived `479..483:overseer1..5` warped to `L129` (`PetType.revive.warp = 1`)**:
   - Normal `479..483:overseer1..5` *are* revivable (`monstats.bin[+0x0C] = 0x11` [`boss=0`, `SetBoss=1`], `[+0x0E] = 0x01`, `MonStats2.revive = 1, mWL = 1`), and retain `Overseer` AI (`0x6FC37CB0`).
   - However, Revive (`0x6FC70AD3..0x6FC70AE2` → `0x6FD00460`) sets the revived Overseer's alignment to **`2` (`MONALIGN_GOOD`)**.
   - At **`D2Game:0x6FC38079..0x6FC38082`**, the **sole** `Skill3` (`[esi+0x174] = 295 Overseer Whip`) cast site in all of `0x6FC37CB0..0x6FC3819F` calls `D2Common.#10830` (`0x6FD891F0`) and unconditionally branches past the cast (`je 0x6fc380b9`) whenever `align == 2`!
2. **Revived `459:minion7` (`align = 2`) warped to `L110/L124/L130` (or Confuse/Attract)**:
   - Both Overseer AI (`0x6FC37F60: push 0x6fc35c40`) and Nihlathak AI (`0x6FCC7844: push 0x6fc35c40`) share the sole target filter **`D2Game:0x6FC35C40`**.
   - At `0x6FC35C99`, `0x6FC35C40` calls `0x6FD00A60(pCaster, pTarget, pGame)` and rejects any candidate where `eax != 0` (`0x6FC35CA0`).
   - `0x6FD00A60` resolves pet owners (`0x6FD00A72..0x6FD00AF6`) and calls **`0x6FD00B25 → 0x6FC2A6F4` = `D2Common.#10666` (`0x6FDD4D30` `UNITS_AreUnitsAligned`)**, negating the boolean (`1 - aligned`).
   - `0x6FDD4D30` reads both alignments via `0x6FD891F0` (`#10830`) and returns `1` **if and only if** both are `0` (`MONALIGN_EVIL`) or both are `2` (`MONALIGN_GOOD`), returning `0` whenever `align(a)=0, align(b)=2` (Revive) or either alignment is `1` (`MONALIGN_NEUTRAL`, closing Confuse/Attract as well).
   - Revived pets expire by death (timer event `7`), never reverting to hostile alignment `0`.
3. **Reviving `526:nihlathakboss`**: impossible — `monstats.bin[+0x0C] = 0x42` (`boss=1`, bit 6 `0x40`) and `MonStats2.revive = 0`, rejected by BOTH `0x6FC6EC3F` (`MonStats2` bit 8) and `D2Common.#11085` (`0x6FD81241`).
4. **Paladin Conversion / Assassin Mind Blast**: neither registers a `warp=1` pet in `PetType.txt`, so affected monsters cannot cross stairs or waypoint boundaries between `L129` and any Overseer/Nihlathak level.

```asm
; === D2Game.dll 0x6FC38070..0x6FC380AA (Overseer AI: align==2 skips sole Skill3=295 cast) ===
6fc38070:	0f bf 4c 46 62       	movsx  ecx,WORD PTR [esi+eax*2+0x62]  ; aip3
6fc38075:	3b d1                	cmp    edx,ecx
6fc38077:	7d 40                	jge    0x6fc380b9
6fc38079:	53                   	push   ebx
6fc3807a:	e8 95 24 ff ff       	call   0x6fc2a514                     ; D2Common.#10830 GetAlignment
6fc3807f:	83 f8 02             	cmp    eax,0x2                        ; MONALIGN_GOOD (Revived!)
6fc38082:	74 35                	je     0x6fc380b9                     ; SKIP Skill #295!
6fc38084:	0f bf 96 74 01 00 00 	movsx  edx,WORD PTR [esi+0x174]       ; Skill3 = 295 (Overseer Whip)
6fc3808b:	8b c3                	mov    eax,ebx
6fc3808d:	e8 ae 87 09 00       	call   0x6fcd0840
6fc38092:	85 c0                	test   eax,eax
6fc38094:	74 23                	je     0x6fc380b9
...
6fc380aa:	e8 d1 a2 0d 00       	call   0x6fd12380                     ; AI_CastSkillWithMode

; === D2Game.dll 0x6FC35C83..0x6FC35CAF (target filter used at 0x6FC37F60 & 0x6FCC7844) ===
6fc35c83:	3d c5 01 00 00       	cmp    eax,0x1c5                      ; BaseId == 453 (minion1)
6fc35c88:	75 75                	jne    0x6fc35cff
6fc35c8a:	53                   	push   ebx
6fc35c8b:	e8 f8 49 ff ff       	call   0x6fc2a688                     ; D2Common.#10648
6fc35c90:	85 c0                	test   eax,eax
6fc35c92:	75 6b                	jne    0x6fc35cff
6fc35c94:	56                   	push   esi                            ; pGame
6fc35c95:	8b c3                	mov    eax,ebx                        ; pCandidate
6fc35c97:	8b cf                	mov    ecx,edi                        ; pCaster
6fc35c99:	e8 c2 ad 0c 00       	call   0x6fd00a60                     ; SUNIT_AreUnitsHostile
6fc35c9e:	85 c0                	test   eax,eax
6fc35ca0:	75 5d                	jne    0x6fc35cff                     ; reject hostile/unaligned!
6fc35ca2:	68 8d 00 00 00       	push   0x8d                           ; STATE_BLOODLUST
6fc35ca7:	53                   	push   ebx
6fc35ca8:	e8 e1 49 ff ff       	call   0x6fc2a68e                     ; D2Common.#10494 CheckState
6fc35cad:	85 c0                	test   eax,eax
6fc35caf:	75 4e                	jne    0x6fc35cff

; === D2Game.dll 0x6FD00B23..0x6FD00B32 -> D2Common.dll 0x6FDD4D4E..0x6FDD4D8B (#10666) ===
6fd00b23:	56                   	push   esi
6fd00b24:	57                   	push   edi
6fd00b25:	e8 ca 9b f2 ff       	call   0x6fc2a6f4                     ; D2Common.#10666 (0x6FDD4D30)
6fd00b2a:	f7 d8                	neg    eax
6fd00b2c:	1b c0                	sbb    eax,eax
6fd00b2e:	5f                   	pop    edi
6fd00b2f:	40                   	inc    eax                            ; return !aligned
6fd00b30:	5e                   	pop    esi
6fd00b31:	59                   	pop    ecx
6fd00b32:	c2 04 00             	ret    0x4

6fdd4d4f:	50                   	push   eax
6fdd4d50:	e8 9b 44 fb ff       	call   0x6fd891f0                     ; align(b)
6fdd4d55:	57                   	push   edi
6fdd4d56:	8b f0                	mov    esi,eax
6fdd4d58:	e8 93 44 fb ff       	call   0x6fd891f0                     ; align(a)
6fdd4d5d:	83 e8 00             	sub    eax,0x0
6fdd4d60:	74 1c                	je     0x6fdd4d7e                     ; a==0 -> 1 iff b==0
6fdd4d62:	48                   	dec    eax
6fdd4d63:	74 12                	je     0x6fdd4d77                     ; a==1 -> 0 (neutral/confused)
6fdd4d65:	48                   	dec    eax
6fdd4d66:	75 0f                	jne    0x6fdd4d77
6fdd4d68:	83 fe 02             	cmp    esi,0x2                        ; a==2 -> 1 iff b==2
6fdd4d6b:	75 0a                	jne    0x6fdd4d77
6fdd4d6d:	5e                   	pop    esi
6fdd4d6e:	b8 01 00 00 00       	mov    eax,0x1
6fdd4d73:	5f                   	pop    edi
6fdd4d74:	c2 08 00             	ret    0x8
6fdd4d77:	5e                   	pop    esi
6fdd4d78:	33 c0                	xor    eax,eax
6fdd4d7a:	5f                   	pop    edi
6fdd4d7b:	c2 08 00             	ret    0x8
6fdd4d7e:	83 fe 02             	cmp    esi,0x2
6fdd4d81:	74 f4                	je     0x6fdd4d77
6fdd4d83:	83 fe 01             	cmp    esi,0x1
6fdd4d86:	74 ef                	je     0x6fdd4d77
6fdd4d88:	85 f6                	test   esi,esi
6fdd4d8a:	eb df                	jmp    0x6fdd4d6b
```

---

## 4. Proof for `551:painworm1` & `553:painworm3`

### 4.1 `MonStats` Chain & Skill #300 (`Impregnate`)

- `NextInClass` chain (`BaseId = 551 = 0x227`, `monstats.bin[+0xAA]` = Normal `Level`):
  - `551:painworm1`: `Level = 34`
  - `552:painworm2`: `Level = 35`
  - `553:painworm3`: `Level = 36`
  - `554:painworm4`: `Level = 37`
  - `555:painworm5`: `Level = 42` (`NextInClass = -1`)
- Only `Skills.txt[#300] Impregnate` (`srvdofunc = 133`) has `summon = painworm1 (551)`, carried solely by `546..549:putriddefiler1..4` (plus excluded `550:putriddefiler5`, Group F).

### 4.2 Exhaustive Caller Audit of `D2Common.#10581` & Direct Immediates `0x227`/`0x229`

All `D2Game.dll` callers of `0x6FC2ADFC` (`D2Common.#10581`, **8 total**) + `D2Common.dll` internal callers (**1 total**):

| Call Site | Base Class Passed | Can Produce `551`/`553` or `459`? |
|---|---|---|
| `D2Game:0x6FC2C0C8` (`0x6FC2C000`, state `0x6E` `pregnant` `remfunc=10`, reg. `0x6FC2C688`) | Default `0x227`, or `Skills[300].summon = 551` (`[+0xBC]`) | **Painworm site #1** (always gated by `#10581`) |
| `D2Game:0x6FC42B3A` (`0x6FC42B10`, death event `241`) | Hardcoded `0x227` (`551`) | **Painworm site #2** (always gated by `#10581`) |
| `D2Game:0x6FC3BD70` (`Sarcophagus` / mummy generator) | `0x60` (`96:mummy1`) | No |
| `D2Game:0x6FC4567D` (`0x6FC451F0`, Nihlathak SuperUnique pack) | `0x1C5` (`453:minion1`) | `459` only at `L129`; `L124→458` |
| `D2Game:0x6FC680D8` (`ROOM_SpawnMonsterPreset`, `MonPlace`) | `{0x13, 0x3A, 0x8D, 0x116, 0x1C5, 0x1EC/0x211, 0x20A, 0x1B6}` | `459` only at `L129`; never `0x227` |
| `D2Game:0x6FC681F8` (`ROOM_SpawnMonsterPreset`, `MonPlace`) | `{0x1C5, 0x1EC/0x211}` | `459` only at `L129`; never `0x227` |
| `D2Game:0x6FCC792B` (`MONAI_NihlathakThink`, `MinionSpawner`) | `0x1C5` (`453:minion1`) | `459` only at `L129`; `L124→458` |
| `D2Game:0x6FD0DF3D` (`0x6FD0DF20`, called from `0x6FC8A09A/AE/C2`) | Caller `pObjRegion+0x1C` (8 undead bases or `0xEA`) | No |
| `D2Common:0x6FD6AB10` (inside `#10751`) | `0x60` (`96:mummy1`) | No |

All remaining `0x227`/`0x229` immediates in `D2Game.dll` are `Fog.#10046` assert/log source line numbers:
- `0x6FC6833A`: `push 0x229; push "..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp"; call 0x6fc2a2ec`
- `0x6FCB04B8`: `push 0x227; push "..\\Source\\D2Game\\UNIT\\sunitproxy.cpp"; call 0x6fc2a2ec`

Zero direct monster-spawn sites exist for `551` or `553` outside `#10581`.

### 4.3 `D2Common.#10581` (`0x6FD6A770`) & Verification that `Levels.bin[+0x16]` = `MonLvl1Ex`

`D2Common.#10581(pRoom, nClassId)` (`ret 0x8`) accepts **no difficulty parameter**:
1. Checks `BYTE [pLevelTxt+0x33] != 0` (`nNumMon`, populated at runtime by `D2Common:0x6FDBF9B8..0x6FDBFA00` from the count of non-`-1` Normal `mon1..10` entries; `nNumMon = 3` on all 4 defiler levels `L123, L124, L128, L130`).
2. Scans `i16 [pLevelTxt+0x36 + i*2]` (`mon1..10`) for a matching `BaseId` — `0` levels list any painworm.
3. Reads runtime chain length `BYTE [pMonStats+0x4A]` at `0x6FD6A89A`.
4. Loads **`i16 [pLevelTxt+0x16]`**, verified from the `Levels.txt` compiler table at `D2Common:0x6FDBE29F..0x6FDBE33C` to be **`MonLvl1Ex`** (NOT `MonLvl1`), increments by `1`, and advances `NextInClass` (`[ecx+0x04]`) while `i16 [pNextMonStats+0xAA] <= MonLvl1Ex + 1`.

```asm
; === D2Common.dll 0x6FDBE29F..0x6FDBE33C (Levels.txt bin-field schema table) ===
;   0x6FDDFEF0 = "MonLvl1"   -> offset +0x10 (0x6FDBE2B8)
;   0x6FDDFEE8 = "MonLvl2"   -> offset +0x12 (0x6FDBE2E3)
;   0x6FDDFEE0 = "MonLvl3"   -> offset +0x14 (ebx = 0x14, 0x6FDBE30E)
;   0x6FDDFED4 = "MonLvl1Ex" -> offset +0x16 (0x6FDBE335)
6fdbe31c:	c7 84 24 1c 01 00 00 	mov    DWORD PTR [esp+0x11c],0x6fddfed4  ; "MonLvl1Ex"
6fdbe323:	d4 fe dd 6f
6fdbe327:	89 94 24 20 01 00 00 	mov    DWORD PTR [esp+0x120],edx
6fdbe32e:	89 b4 24 24 01 00 00 	mov    DWORD PTR [esp+0x124],esi
6fdbe335:	c7 84 24 28 01 00 00 	mov    DWORD PTR [esp+0x128],0x16        ; offset +0x16
6fdbe33c:	16 00 00 00

; === D2Common.dll 0x6FD6A7B9..0x6FD6A7C9 & 0x6FD6A89A..0x6FD6A8F7 (#10581) ===
6fd6a7b9:	8a 45 33             	mov    al,BYTE PTR [ebp+0x33]            ; nNumMon (set at 0x6FDBF9EF)
6fd6a7bc:	84 c0                	test   al,al
6fd6a7be:	75 0c                	jne    0x6fd6a7cc
...
6fd6a89a:	0f b6 7c 08 4a       	movzx  edi,BYTE PTR [eax+ecx*1+0x4a]     ; runtime chain len
...
6fd6a8b5:	85 d2                	test   edx,edx
6fd6a8b7:	7c 35                	jl     0x6fd6a8ee
6fd6a8b9:	3b 54 24 14          	cmp    edx,DWORD PTR [esp+0x14]
6fd6a8bd:	7d 2f                	jge    0x6fd6a8ee
6fd6a8bf:	8b 44 24 18          	mov    eax,DWORD PTR [esp+0x18]
6fd6a8c3:	8b ca                	mov    ecx,edx
6fd6a8c5:	69 c9 a8 01 00 00    	imul   ecx,ecx,0x1a8
6fd6a8cb:	03 c8                	add    ecx,eax
6fd6a8cd:	74 1f                	je     0x6fd6a8ee
6fd6a8cf:	8b 44 24 20          	mov    eax,DWORD PTR [esp+0x20]          ; pLevelTxt
6fd6a8d3:	0f bf 40 16          	movsx  eax,WORD PTR [eax+0x16]           ; MonLvl1Ex (diff-independent!)
6fd6a8d7:	0f bf a9 aa 00 00 00 	movsx  ebp,WORD PTR [ecx+0xaa]           ; Next.Level (Normal)
6fd6a8de:	40                   	inc    eax                               ; MonLvl1Ex + 1
6fd6a8df:	3b e8                	cmp    ebp,eax
6fd6a8e1:	7f 0b                	jg     0x6fd6a8ee                        ; stop if Level > MonLvl1Ex + 1
6fd6a8e3:	46                   	inc    esi
6fd6a8e4:	3b f7                	cmp    esi,edi
6fd6a8e6:	8b da                	mov    ebx,edx                           ; accept Next
6fd6a8e8:	0f bf 51 04          	movsx  edx,WORD PTR [ecx+0x4]            ; Next = Next->NextInClass
6fd6a8ec:	7c c7                	jl     0x6fd6a8b5
6fd6a8ee:	5e                   	pop    esi
6fd6a8ef:	8b c3                	mov    eax,ebx
...
6fd6a8f7:	c2 08 00             	ret    0x8                               ; 2 args only (no nDiff!)
```

### 4.4 Arithmetic Gap Across All 136 Levels

- **`553:painworm3`** (`Level = 36`, next `554` has `Level = 37`): requires `36 <= MonLvl1Ex + 1 < 37` ⇔ **`MonLvl1Ex == 35`**. Scanning all `136` levels (`L1..L136`) in `levels.bin`: **`0` levels have `MonLvl1Ex == 35` and `0` levels have `MonLvl1 == 35`** (Act 5 jumps directly from `L123: 34` to `L124: 36`).
- **`551:painworm1`** (`Level = 34`, next `552` has `Level = 35`): requires `MonLvl1Ex + 1 < 35` ⇔ **`MonLvl1Ex <= 33`**. Every level spawning `546..549:putriddefiler1..4` is a stairs-separated dungeon with `MonLvl1Ex >= 34` (and `MonLvl1 == MonLvl1Ex`, `nNumMon = 3`):

| Level | Defiler Spawns (`Levels.txt`) | `nNumMon` (`+0x33`) | `MonLvl1Ex` (`+0x16`) | `MonLvl1Ex + 1` | `#10581(L, 551)` Result (All Diffs) |
|---|---|---:|---:|---:|---|
| `L123` Halls of Pain | `mon3=546:putriddefiler1` | `3` | `34` | `35` | **`552:painworm2`** (`L35 <= 35 < L36`) |
| `L124` Halls of Vaught | `mon3/nmon3=547`, `umon3=546` | `3` | `36` | `37` | **`554:painworm4`** (`L37 <= 37 < L42`) |
| `L128` WSK Level 1 | `mon3/nmon3=548`, `umon3=547` | `3` | `39` | `40` | **`554:painworm4`** (`L37 <= 40 < L42`) |
| `L130` WSK Level 3 | `mon3/nmon3=549`, `umon3=548` | `3` | `42` | `43` | **`555:painworm5`** (`L42 <= 43`) |

### 4.5 Cross-Level Loopholes Closed (`551:painworm1`)

1. **Defilers `546..549` CANNOT be Revived** (even though `MonStats2.revive = 1`):
   - In `monstats.bin`, all 4 rows (`546..549`, plus `550`) have **`[+0x0C] = 0x4B`** (bit 6 `0x40` = `boss=1` set!) and **`[+0x0E] = 0x00`** (bit 0 `0x01` clear!).
   - Necromancer Revive (`0x6FC713CB → 0x6FC6EC30 → 0x6FCBF120 → 0x6FCD0B20 → 0x6FCD0B40 → D2Common.#11085` at `0x6FD81200`) rejects BOTH `[+0x0C] & 0x40 != 0` (`gdwBitMasks[+0x18]`) and `[+0x0E] & 0x01 == 0` (`gdwBitMasks[+0x00]`), unconditionally returning `0`.
2. **Player pets / mercs / Revives (`align = 2`) CANNOT be Impregnated**:
   - Sole `Impregnate` target filter `D2Game:0x6FC2C110` (called at `0x6FC2C626` and `0x6FCC4188`) checks `D2Common.#10830(pTarget) != 2` at `0x6FC2C15A..0x6FC2C168` (`cmp eax, 2; setne cl`), so no `warp=1` pet can ever receive state `0x6E` (`pregnant`).
3. **Impregnated victim corpses cannot be Revived or transported**:
   - On death in `L123..L130`, death event `241` (`0x6FC42B10`) immediately hatches `552/554/555` via `#10581(0x227)` (`0x6FC42B34..0x6FC42B4B`), and **`0x6FC42B50..0x6FC42B55`** sets state **`0x68` (`104`)** via `D2Common.#10945` (`0x6FC2A3CA`). In `States.txt`, state `104 (0x68)` is `corpse_nodraw` (`monstaydeath=1, bossstaydeath=1, hide=1, udead=1` — distinct from `118 (0x76)` `corpse_noselect`, and carrying the same `udead=1` flag tested by `D2Common.#10444` at `0x6FDA0179..0x6FDA0188` inside Revive's `0x6FC6EC5B`, preventing corpse selection and Revive).
   - State `0x6E` (`pregnant`) also fires `0x6FC2C000` (`remfunc=10`) on death/expiry; Paladin Conversion / Assassin Mind Blast do not warp across stairs/WP boundaries.

```asm
; === D2Common.dll 0x6FD81239..0x6FD81254 (#11085: blocks Revive of 546..549 & 526) ===
6fd81239:	a1 b0 90 dd 6f       	mov    eax,ds:0x6fdd90b0              ; Fog.#gdwBitMasks
6fd8123e:	8a 4e 0c             	mov    cl,BYTE PTR [esi+0xc]          ; 546..549: 0x4B; 526: 0x42
6fd81241:	84 48 18             	test   BYTE PTR [eax+0x18],cl         ; bit 6 (0x40 = boss)
6fd81244:	75 e1                	jne    0x6fd81227                     ; -> return 0!
6fd81246:	8a 56 0e             	mov    dl,BYTE PTR [esi+0xe]          ; 546..549: 0x00
6fd81249:	22 10                	and    dl,BYTE PTR [eax]              ; bit 0 (0x01)
6fd8124b:	f6 da                	neg    dl
6fd8124d:	5e                   	pop    esi
6fd8124e:	1b d2                	sbb    edx,edx
6fd81250:	f7 da                	neg    edx
6fd81252:	8b c2                	mov    eax,edx                        ; -> return 0!
6fd81254:	c3                   	ret

; === D2Game.dll 0x6FC2C142..0x6FC2C16D (Impregnate target filter: rejects align==2) ===
6fc2c142:	2d 22 02 00 00       	sub    eax,0x222                      ; reject putriddefiler* (546)
6fc2c147:	74 22                	je     0x6fc2c16b
6fc2c149:	83 e8 05             	sub    eax,0x5                        ; reject painworm* (551)
6fc2c14c:	74 1d                	je     0x6fc2c16b
6fc2c14e:	6a 6e                	push   0x6e                           ; reject already pregnant
6fc2c150:	56                   	push   esi
6fc2c151:	e8 38 e5 ff ff       	call   0x6fc2a68e                     ; D2Common.#10494
6fc2c156:	85 c0                	test   eax,eax
6fc2c158:	75 11                	jne    0x6fc2c16b
6fc2c15a:	56                   	push   esi
6fc2c15b:	e8 b4 e3 ff ff       	call   0x6fc2a514                     ; D2Common.#10830 GetAlignment
6fc2c160:	33 c9                	xor    ecx,ecx
6fc2c162:	83 f8 02             	cmp    eax,0x2                        ; reject MONALIGN_GOOD!
6fc2c165:	0f 95 c1             	setne  cl
6fc2c168:	8b c1                	mov    eax,ecx
6fc2c16a:	c3                   	ret

; === D2Game.dll 0x6FC42B34..0x6FC42B5D (death event 241: #10581(0x227) + state 0x68) ===
6fc42b34:	68 27 02 00 00       	push   0x227                          ; 551:painworm1
6fc42b39:	57                   	push   edi                            ; pRoom
6fc42b3a:	e8 bd 82 fe ff       	call   0x6fc2adfc                     ; D2Common.#10581
6fc42b3f:	6a 00                	push   0x0
6fc42b41:	6a 01                	push   0x1
6fc42b43:	53                   	push   ebx                            ; pGame
6fc42b44:	b9 01 00 00 00       	mov    ecx,0x1
6fc42b49:	8b d6                	mov    edx,esi
6fc42b4b:	e8 60 b2 0c 00       	call   0x6fd0ddb0                     ; spawn resolved painworm
6fc42b50:	6a 01                	push   0x1
6fc42b52:	6a 68                	push   0x68                           ; state 104 (corpse_nodraw, udead=1)
6fc42b54:	56                   	push   esi
6fc42b55:	e8 70 78 fe ff       	call   0x6fc2a3ca                     ; D2Common.#10945 STATES_ToggleState
```
