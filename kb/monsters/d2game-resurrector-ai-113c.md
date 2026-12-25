# 1.13c Corpse Resurrector AI (`D2Game.dll`)

Authoritative disassembly reference for monster corpse resurrection state machines in Diablo II: Lord of Destruction v1.13c (`D2Game.dll`, `MonStats.txt`, `MonAi.txt`, `Skills.txt`).

## 1. AI Dispatch & `MonStats.txt` Parameters

| `MonAi.txt` Row | `D2Game.dll` Think VA | Spatial Scan Callback VA | `MonStats.txt` Rows (`hcIdx`) | Resurrect Skill | `aip1` (`+0x56`) | `aip2` (`+0x5C`) | `aip3` (`+0x62`) | `aip4` (`+0x68`) | `aip5` (`+0x6E`) |
|---|---|---|---|---|---|---|---|---|---|
| `13 FallenShaman` | `0x6FCA90A0` | `0x6FC9BD50` | `fallenshaman1..5` (`58..62`), `fallenshaman6..8` (`645..647`) | `#181 Resurrect` | Resurrect / approach `%` (`45..90`) | `ShamanFire` `%` (`60..75`) | Melee `%` (`100..80`) | Corpse scan radius (`24..30`) | Ranged shoot distance (`15..20`) |
| `22 GreaterMummy` | `0x6FCA8380` | `0x6FC9B8E0` | `unraveler1..5` (`101..105`), `radament` (`229`), `unraveler6..9` (`667..670`) | `#327 Resurrect2` | Melee / poison breath `%` (`70..85`) | Resurrect `%` (`30..55`) | `#182 Bestow` heal `%` (`40..55`) | `#157 UnHolyBolt` `%` (`60..95`) | Scan radius (`24..31`, `+10` for `hcIdx 229`) |
| `53 FetishShaman` | `0x6FCA7BB0` | `0x6FC9BB90` | `fetishshaman1..5` (`278..282`), `fetishshaman6..8` (`662..664`) | `#327 Resurrect2` | Resurrect `%` (`40..45`) | LOS bypass tier (`0..3`, bypass when `>= 3`) | Max cast range before walking closer (`15..22`) | Idle/stalk `%` (`66`) | Corpse scan radius (`50`) |
| `59 BloodRaven` | `0x6FC39E70` | Cemetery / `#167 Nest` | `bloodraven` (`267`) | Cemetery zombie raise / `#167 Nest` (`zombie2` `#6`) | — | — | — | — | — |

## 2. Decision Order & Gates

### 2.1 `AITHINK_Fn022_GreaterMummy` (`0x6FCA8380..0x6FCA8705`)

1. **Melee (`0x6FCA8393..0x6FCA8438`)**: When `bInMeleeRange != 0`, rolls `rand(100) < aip1` (`+0x56` = `70..85%`) and executes melee `A1` (`mode 4`). Never heals or resurrects while engaged in melee.
2. **Close Poison Breath (`0x6FCA843A..0x6FCA84FB`)**: Else if `targetDist < 5` sub-tiles, rolls `rand(100) < aip1` (`+0x56`) to fire `A2` poison breath.
3. **Spatial Ally & Corpse Scan (`0x6FCA84FE..0x6FCA85A0`, callback `0x6FC9B8E0`)**:
   - Base scan radius is `aip5` (`+0x6E` = `24` Normal, `27` NM, `31` Hell).
   - **Radament (`hcIdx == 229` / `0xE5`)** receives **`+10` radius** (`0x6FCA8543..0x6FCA856E` -> `34 / 37 / 41`), sets `bypassLos = 1` (`0x6FCA8581`), and sets `allowUniqueUndead = 1` (`0x6FCA8587`).
   - Non-Radament Greater Mummies (`[esi+0x18] == 0`) enforce **`DUNGEON_CheckLos(pCaster, pCorpse, 0x8)`** (`0x6FC9B97D`) so solid dungeon walls and closed doors block through-wall resurrection, and exclude other `unraveler` / `GreaterMummy` corpses and unique corpses.
4. **Heal `#182 Bestow` (`0x6FCA85A1..0x6FCA8615`)**: Evaluated before resurrection (`rand(100) < aip3` = `40..55%`).
5. **Resurrect `#327 Resurrect2` (`0x6FCA8618..0x6FCA8690`)**:
   - Requires `rand(100) < aip2` (`+0x5C` = `30%` on `unraveler1`, `45%` on `radament` in Normal) at `0x6FCA864A`.
   - Calls `SKILLS_CanUnitCorpseBeResurrected` (`0x6FD13E30`) to verify the corpse is unconsumed (`!state 104`, `!shattered`) and its sub-tile is walkable.
   - Uses standard AI/action cooldown, never `aip1` (`70..85`).
6. **Ranged `#157 UnHolyBolt` / `#354 UnHolyBoltEx` (`0x6FCA8693..0x6FCA86FF`)**: Else rolls `rand(100) < aip4` (`+0x68` = `60..95%`).

### 2.2 `AITHINK_Fn013_FallenShaman` (`0x6FCA90A0..0x6FCA9350`)

1. **Melee (`0x6FCA90B3..0x6FCA917F`)**: When `bInMeleeRange != 0`, rolls `rand(100) < aip3` (`+0x62` = `100 / 90 / 80%`) for melee `A1`.
2. **Spatial Scan (`0x6FCA9182..0x6FCA91E4`, callback `0x6FC9BD50`)**: Scans `aip4` (`+0x68` = `24..30`) for the nearest unconsumed `fallen` corpse passing `DUNGEON_CheckLos(pCaster, pCorpse, 0xC)` (`0x6FC9BDE1`).
3. **Approach & Resurrect `#181 Resurrect` (`0x6FCA91E5..0x6FCA92A0`)**: Evaluates `0x6FCA91E5` approach roll and `0x6FCA9263` `rand(100) < aip1` (`+0x56` = `45..90%`) + `0x6FD13E30` before casting `#181 Resurrect`.

### 2.3 `AITHINK_Fn053_FetishShaman` (`0x6FCA7BB0..0x6FCA7DA5`)

1. **Close `#188 FetishInferno` (`0x6FCA7BC6..0x6FCA7C89`)**: Prioritizes `#188 FetishInferno` when a hostile is within close range (`<= 5` sub-tiles).
2. **Spatial Scan (`0x6FCA7C8A..0x6FCA7CE6`, callback `0x6FC9BB90`)**: Scans `aip5` (`+0x6E` = `50`) for the nearest `fetish` corpse. At `0x6FC9BC17..0x6FC9BC28`, calls `DUNGEON_CheckLos(pCaster, pCorpse, 0xC)` whenever `aip2 < 3` (only Hell tier 4–5 rows with `aip2 >= 3` bypass wall LOS).
3. **Probability & Walk-Closer Gate (`0x6FCA7CE7..0x6FCA7D98`)**:
   - Rolls `rand(100) < aip1` (`+0x56` = `40..45%`) at `0x6FCA7D0D` and checks `0x6FD13E30`.
   - Compares `corpseDist` against `aip3` (`+0x62` = `15..22` sub-tiles) at `0x6FCA7D5F..0x6FCA7D8C`: if `corpseDist > aip3`, walks toward the corpse instead of casting from 50 sub-tiles away; once `corpseDist <= aip3`, casts `#327 Resurrect2`.

## 3. `SKILLS_SrvDo_MonResurrectCorpse` (`0x6FCD5BD0`) & `MONSTER_StartMode` (`0x6FC95E10`) `bClearUsedSkill` Contract

When `#181 Resurrect` or `#327 Resurrect2` executes `SKILLS_SrvDo_MonResurrectCorpse` (`D2Game.dll@0x6FCD5BD0`), the resurrected corpse transitions via `AI_SelectMonsterResurrectSkillAndMode` (`0x6FD13CB0`), `MONSTER_InitModeChangeStrc` (`0x6FC95070`), and `MONSTER_StartMode` (`0x6FC95E10`):

```asm
; D2Game.dll@0x6FCD5CD7..0x6FCD5CFF
6fcd5cd7: call 0x6fd13cb0        ; ebx = AI_SelectMonsterResurrectSkillAndMode(pTarget, 1)
                                 ;       reads pMonStats2->wResurrectSkill (+0x10C, e.g. 0x9E SkeletonRaise)
                                 ;       returns pMonStats2->nResurrectMode (+0x10B, e.g. 0x0E MONMODE_SEQUENCE)
6fcd5cde: push ebx
6fcd5cdf: lea  esi, [esp+0x20]   ; D2ModeChangeStrc
6fcd5ce3: call 0x6fc95070        ; MONSTER_InitModeChangeStrc(pTarget, &modeStrc, ebx) — zeroes pUsedSkill
6fcd5ce8: mov  eax, 1
6fcd5ced: call 0x6fd13cb0        ; re-arms pUsedSkill = highest-level skill matching wResurrectSkill
6fcd5cf2: xor  eax, eax
6fcd5cf4: cmp  ebx, 0xe          ; nResMode == MONMODE_SEQUENCE (14)?
6fcd5cf7: setne al               ; bClearUsedSkill = (nResMode != 0x0E) ? 1 : 0
6fcd5cfa: mov  ecx, esi
6fcd5cfc: push eax               ; arg3 = bClearUsedSkill (0 for mode 14!)
6fcd5cfd: push ecx               ; arg2 = &modeStrc
6fcd5cfe: push ebp               ; arg1 = pGame
6fcd5cff: call 0x6fc95e10        ; MONSTER_StartMode(pGame, &modeStrc, bClearUsedSkill)
```

Inside `MONSTER_StartMode` (`D2Game.dll@0x6FC95FC4..0x6FC95FDD`):

```asm
6fc95fc4: mov  eax, DWORD PTR [esp+0x20]  ; bClearUsedSkill (arg3)
6fc95fc8: test eax, eax
6fc95fca: mov  edi, DWORD PTR [esi+0x10]  ; actualMode = pMonster->dwAnimMode
6fc95fcd: je   0x6fc95fdd                 ; preserve pUsedSkill when bClearUsedSkill == 0
6fc95fcf: cmp  DWORD PTR [esp+0x1c], edi  ; requestedMode == actualMode?
6fc95fd3: jne  0x6fc95fdd
6fc95fd5: push 0x0
6fc95fd7: push esi
6fc95fd8: call 0x6fc2a496                 ; SKILLS_SetUsedSkill(pMonster, NULL)
```

- When a skeleton / skeleton mage (`MonStats2.ResurrectMode == 14`, `ResurrectSkill == 158` `SkeletonRaise`) is resurrected by Radament or an Unraveler, `bClearUsedSkill` **must be `0`** so `pUsedSkill` stays armed with `SkeletonRaise` (`0x9E`) through end-of-frame `MONSTER_SyncUpdateToClient` (`0x6FD135C0`).
- At `0x6FD13683`, `animMode == 14` jumps to `0x6FD139F5 -> NET_SendMonsterSkillCastPacket4COr4D` (`0x6FD134C0`), which reads `SKILLS_GetUsedSkill(pMonster)` and emits the 17-byte **`S2C 0x4D`** (`CastSkillOnGround`, `skillId=0x9E`, `lvl=1`, `x=0, y=0`). If `bClearUsedSkill` defaulted to `1`, `MONSTER_StartMode` wiped `pUsedSkill` to `NULL` and `0x6FD134C0` silently returned without sending `0x4D`.

### Full `D2Game.dll` Callsite Sweep (`0x6FC95E10`, 150 total callsites)

A full `.text` scan of all 150 `call 0x6FC95E10` sites in `D2Game.dll` shows 145 pass `push 0x1` (`bClearUsedSkill = 1`) and exactly **5** pass `0` or a dynamic flag:

| Callsite VA | Enclosing Function (`@va`) | `bClearUsedSkill` | Purpose |
|---|---|---|---|
| `0x6FCC6503` | `MONAI_SiegeMinionThinkC` (`0x6FCC62D0`) | `push 0x0` (`0`, `bPathType=0x64`) | Keeps armed `MonStats.Skill1` across mode transition |
| `0x6FCCE49B` | `ITEMEVENT_ReanimateCorpseAsReturned` (`0x6FCCE200`) | `push 0x0` (`0`) | Keeps armed `0x9E SkeletonRaise` on mode `0x0E` reanimation |
| `0x6FCD5CFF` | `SKILLS_SrvDo_MonResurrectCorpse` (`0x6FCD5BD0`) | `setne al` (`nResMode != 0x0E`) | Keeps armed `wResurrectSkill` on mode `0x0E` corpse resurrection |
| `0x6FD121C5` | `AI_CastSkillMode14` (`0x6FD12120`) | `push 0x0` (`0`) | Generic monster sequence-cast helper |
| `0x6FD123EB` | `AI_CastSkillWithMode` (`0x6FD12380`) | `push 0x0` (`0`) | Generic monster explicit-mode skill cast helper |
