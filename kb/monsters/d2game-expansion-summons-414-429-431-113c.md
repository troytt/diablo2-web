# D2Game.dll 1.13c Audit — Expansion Summon/Trap Reachability (`hcIdx 410..431` & `MonAI 101..112`)

> Reverse-engineered from Diablo II: Lord of Destruction v1.13c `D2Game.dll` (image base `0x6FC20000`, `.text` `0x6FC21000..0x6FD179B4`, `.data` `0x6FD1F000..0x6FD3B35C`) and canonical 1.13c MPQ tables (`MonStats.txt`, `MonAI.txt`, `Skills.txt`, `States.txt`, `Levels.txt`, `MonPreset.txt`, `SuperUniques.txt`).

## 1. Summary Verdict

Across the expansion summon/trap monster block `hcIdx 410..431` (`22` rows) and expansion pet/trap `MonAI` block `101..112` (`12` entries):

- **Reachable via genuine 1.13c player skills (`18` monster classes, `11` `MonAI` entries)**:
  - **Assassin Traps & Shadows (`8` classes, `4` `MonAI`s)**:
    - `410:wakeofdestruction`, `411:chargeboltsentry`, `412:lightningsentry`, `415:infernosentry` -> `MonAI 101:AssassinSentry` (`init=0x6FCC39B0`, `think=0x6FCC7DC0`)
    - `413:bladecreeper` -> `MonAI 102:BladeCreeper` (`init=0x6FCC3990`, `think=0x6FCC6B70`)
    - `416:deathsentry` -> `MonAI 104:DeathSentry` (`init=0x6FCC39B0`, `think=0x6FCC7C20`)
    - `417:shadowwarrior` -> `MonAI 105:ShadowWarrior` (`init=0x6FCC4450`, `think=0x6FCCC410`)
    - `418:shadowmaster` -> `MonAI 106:ShadowMaster` (`init=0x6FCC4320`, `think=0x6FCCB580`)
  - **Druid Summons (`10` classes, `6` `MonAI`s)**:
    - `419:druidhawk` -> `MonAI 107:Raven` (`init=0x6FCC3C30`, `think=0x6FCCA1D0`)
    - `420:spiritwolf`, `421:fenris` -> `MonAI 108:DruidWolf` (`init=NULL`, `think=0x6FCCC8E0`)
    - `422:spiritofbarbs`, `423:heartofwolverine`, `424:oaksage` -> `MonAI 109:Totem` (`init=NULL`, `think=0x6FCCA4D0`)
    - `425:plaguepoppy` -> `MonAI 110:Vines` (`init=0x6FCC3980`, `think=0x6FCCB360`)
    - `426:cycleoflife`, `427:vinecreature` -> `MonAI 111:CycleOfLife` (`init=0x6FCC3980`, `think=0x6FCCB070`)
    - `428:druidbear` -> `MonAI 112:DruidBear` (`init=NULL`, `think=0x6FCC9E80`)
- **Unreachable as spawned `UNIT_MONSTER` (`t1`) instances in unmodded 1.13c (`4` monster rows, `1` `MonAI` entry)**:
  - **`414:invisopet`** (`MonAI 103:InvisoPet`, `think=0x6FCC5350`): cut-content pet; zero spawners in MPQ tables or `D2Game.dll`.
  - **`429:eagle`** (`MonAI 1:Idle`): cut-content polymorph/pet stub; zero references in `States.txt`, `Skills.txt`, level pools, or `D2Game.dll`.
  - **`430:wolf`** (`MonAI 67:NecroPet`) and **`431:bear`** (`MonAI 67:NecroPet`): **player shapeshift polymorph graphic targets only** (`States.txt` `gfxtype=1, gfxclass=430/431`), never spawned as `UNIT_MONSTER` units.

---

## 2. `gpMonsterAiFunctionTable` Ground Truth (`D2Game.dll@0x6FD2E788`)

Stride `0x10` bytes (`{ dwAiFlag, pfnAiInit, pfnAiThink, pfnAiExtra }`):

| `MonAI` idx | Name | Table VA | `dwAiFlag` | `pfnAiInit` | `pfnAiThink` | `pfnAiExtra` | `MonStats.txt` rows |
|---:|---|---|---:|---|---|---|---|
| `101` | `AssassinSentry` | `0x6FD2EDD8` | `0` | `0x6FCC39B0` | `0x6FCC7DC0` | `NULL` | `410, 411, 412, 415` |
| `102` | `BladeCreeper` | `0x6FD2EDE8` | `0` | `0x6FCC3990` | `0x6FCC6B70` | `NULL` | `413` |
| `103` | `InvisoPet` | `0x6FD2EDF8` | `0` | `NULL` | `0x6FCC5350` | `NULL` | `414` *(unreachable)* |
| `104` | `DeathSentry` | `0x6FD2EE08` | `0` | `0x6FCC39B0` | `0x6FCC7C20` | `NULL` | `416` |
| `105` | `ShadowWarrior` | `0x6FD2EE18` | `2` | `0x6FCC4450` | `0x6FCCC410` | `NULL` | `417` |
| `106` | `ShadowMaster` | `0x6FD2EE28` | `2` | `0x6FCC4320` | `0x6FCCB580` | `NULL` | `418` |
| `107` | `Raven` | `0x6FD2EE38` | `2` | `0x6FCC3C30` | `0x6FCCA1D0` | `NULL` | `419` |
| `108` | `DruidWolf` | `0x6FD2EE48` | `0` | `NULL` | `0x6FCCC8E0` | `NULL` | `420, 421` |
| `109` | `Totem` | `0x6FD2EE58` | `0` | `NULL` | `0x6FCCA4D0` | `NULL` | `422, 423, 424` |
| `110` | `Vines` | `0x6FD2EE68` | `2` | `0x6FCC3980` | `0x6FCCB360` | `NULL` | `425` |
| `111` | `CycleOfLife` | `0x6FD2EE78` | `2` | `0x6FCC3980` | `0x6FCCB070` | `NULL` | `426, 427` |
| `112` | `DruidBear` | `0x6FD2EE88` | `0` | `NULL` | `0x6FCC9E80` | `NULL` | `428` |

---

## 3. Binary Proof: `hcIdx 414:invisopet` & `MonAI 103:InvisoPet` (`0x6FCC5350`)

1. **MPQ Tables**:
   - `MonStats.txt` row `414`: `Id=invisopet`, `BaseId=invisopet`, `AI=InvisoPet`, `enabled=1`, `npc=""`, `killable=""`, `inTown=1`, `Code=k9`, `Skill1=""`. It is the **sole** `MonStats.txt` row referencing `AI=InvisoPet`.
   - `Skills.txt` (`summon` column across all rows): **zero** skills summon `invisopet`. All 18 expansion summon skills map 1:1 to `410..413` and `415..428`.
   - `Levels.txt`, `MonPreset.txt`, `SuperUniques.txt`: **zero** references to `invisopet` / `414`.
2. **`D2Game.dll` `.text` Disassembly Scan**:
   - Exhaustive search of `.text` (`0x6FC21000..0x6FD179B4`) finds **zero** instructions using immediate `0x19E` (`414`).
   - The single range check spanning `410..416` (`0x19A..0x1A0`) is inside `AI_ScanRoomTargetAndCountAlliesCallback` (`D2Game:0x6FCC5230`):
     ```asm
     6fcc528a: add    eax, 0xfffffe66         ; eax = nBaseId - 0x19A (410)
     6fcc528f: cmp    eax, 0x6                ; 410..416
     6fcc5292: ja     0x6fcc52b5
     6fcc5294: movzx  eax, BYTE PTR [eax+0x6fcc5340]
     6fcc529b: jmp    DWORD PTR [eax*4+0x6fcc5338]
     ```
     - Jump table `0x6FCC5338`: `[0x6FCC52A2 (increment ally trap count), 0x6FCC52B5 (skip)]`.
     - Byte index table `0x6FCC5340` (`7` bytes for `410..416`): `[0, 0, 0, 0, 1, 0, 0]`.
     - Offset `4` (`hcIdx 414 = invisopet`) explicitly branches to `0x6FCC52B5` (skipping the trap counter), while `410..413` and `415..416` branch to `0x6FCC52A2`.
   - Pointer `0x6FCC5350` (`InvisoPet` `pfnAiThink`) appears **only once** in the entire `D2Game.dll` binary: at `0x6FD2EE00` (`gpMonsterAiFunctionTable[103].pfnAiThink`). Inside `0x6FCC5350..0x6FCC5572`, the function resolves the pet's owner (`0x6FD003A0`), checks owner mode `3` (`PLRMODE_RUN`) to halve scatter radius `MonStatsTxt+0x56+diff*2`, and teleports around the owner via `0x6FD12380` casting skill `0x124` (`292:Teleport 2`). No code path in `D2Game.dll` ever spawns a monster with `hcIdx 414` or assigns `MonAI 103` to any other class.

---

## 4. Binary Proof: `hcIdx 429:eagle`, `430:wolf`, `431:bear`

1. **MPQ Tables (`MonStats.txt` & `States.txt`)**:
   - `MonStats.txt`:
     - `429:eagle` (`BaseId=eagle`, `AI=Idle`, `enabled=1`, `Code=eg`, `Skill1=""`)
     - `430:wolf` (`BaseId=wolf`, `AI=NecroPet`, `enabled=1`, `Code=40`, `Skill1=""`)
     - `431:bear` (`BaseId=bear`, `AI=NecroPet`, `enabled=1`, `Code=TG`, `Skill1=""`)
   - `States.txt`:
     - Row `139` (`state=wolf`): `gfxtype=1`, `gfxclass=430`, `setfunc=14`, `transform=1`
     - Row `140` (`state=bear`): `gfxtype=1`, `gfxclass=431`, `setfunc=14`, `transform=1`
     - Thus `430:wolf` and `431:bear` exist in `MonStats.txt` solely to provide the shapeshifted player polymorph sprite/animation/sound metrics (`Code=40` / `Code=TG`) when `STATE_WOLF` (`139`) or `STATE_BEAR` (`140`) is applied to a Druid player (`UNIT_PLAYER`, `t0`). Druid summoning skills `227` (`Summon Spirit Wolf`), `237` (`Summon Fenris`), and `247` (`Summon Grizzly`) summon `420:spiritwolf`, `421:fenris`, and `428:druidbear` respectively.
   - `429:eagle` has **zero** references in `States.txt`, `Skills.txt`, `Levels.txt`, `MonPreset.txt`, or `SuperUniques.txt` (remnant of a cut Druid bird polymorph/summon).
2. **`D2Game.dll` `.text` Exhaustive Immediate Scan**:
   - **`0x1AD` (`429`)** — `5` hits in `.text`, **none** are monster class IDs:
     - `0x6FC4E865` (`push 0x1ad; call 0x6fc2a2da`) and `0x6FC54A7A` (`push 0x1ad; call 0x6fc2a2da`): Fog assertion line number `429`.
     - `0x6FC69CA7` (`mov BYTE PTR [eax+0x1ad], cl`) and `0x6FC69CD3` (`mov al, BYTE PTR [eax+0x1ad]`): structure field byte offset `+0x1AD`.
     - `0x6FCE67F8` (`cmp ax, 0x1ad`): Act 2 NPC speech string ID check (`0x1A3..0x1AD`).
   - **`0x1AE` (`430`)** — `1` hit in `.text`, **not** a monster class ID:
     - `0x6FCE82A1` (`cmp cx, 0x1ae`): Act 2 NPC speech string ID check.
   - **`0x1AF` (`431`)** — `1` hit in `.text`, **not** a monster class ID:
     - `0x6FCBDFD4` (`push 0x1af; jmp 0x6fcbe0bc -> call 0x6fc2a2da`): Fog assertion line number `431`.

## 5. Gate Implication for `[K9-6]` (`#2100`)

The complete, 100%-reachable expansion summon/trap parity target in unmodded 1.13c is:
- **`18 / 18` monster classes**: `410, 411, 412, 413, 415, 416, 417, 418, 419, 420, 421, 422, 423, 424, 425, 426, 427, 428`.
- **`11 / 11` `MonAI` entries**: `101:AssassinSentry`, `102:BladeCreeper`, `104:DeathSentry`, `105:ShadowWarrior`, `106:ShadowMaster`, `107:Raven`, `108:DruidWolf`, `109:Totem`, `110:Vines`, `111:CycleOfLife`, `112:DruidBear`.
