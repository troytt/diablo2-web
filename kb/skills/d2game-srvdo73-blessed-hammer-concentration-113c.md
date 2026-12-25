# D2Game.dll `SKILLS_SrvDo073` (`0x6FCB94C0`) Blessed Hammer Concentration Scaling (v1.13c)

## Summary

`SKILLS_SrvDo073_BlessedHammer` (`D2Game:0x6FCB94C0`, `gpSkillSrvDoFnTable[73]` @ `0x6FD275CC`, sole skill `#112` Blessed Hammer) scales the spawned missile's `STAT_MAGICMINDAM (0x34)` and `STAT_MAGICMAXDAM (0x35)` at **spawn time** using `D2Common.#10037` (`0x6FD9FE80`).

At `D2Game:0x6FCB95AC`, `0x6FCB94C0` reloads **`nSkillId`** from `[esp+0x7c]` — **not** `nSkillLevel` from `[esp+0x80]` — and passes `(pCaster, nSkillId)` to `D2Common.#10037`. Passing `nSkillLevel` instead caused `#10037` to read `Skills.bin[nSkillLevel].Param1` rather than `Skills.bin[112].Param1` (`4`, i.e., `4/8 = 50%` of Concentration's `STAT_DAMAGEPERCENT`).

In the TypeScript kernel, `SKILLS_SrvDo_SpawnLeapOrChargeProjectile_6FCB94C0_113c` (`src/server/game/k2-w5b2-113c.ts`, export name pinned by `tests/oracle/k2/k2-disasm-verified-wave4.test.ts`) passed `skillLevel` instead of `skillId` to `SKILLS_ScaleValueByMasteryAndSkillParam1113c`, while `D2Common.#10037` (`src/server/common/skills.ts`) and the `mulDiv113c` scaling block (`0x6FCB95B7..0x6FCB9604`) were already bit-exact.

## Disassembly Proof (`samples/d2/`)

ImageBases: `D2Game.dll` `0x6FC20000`, `D2Common.dll` `0x6FD50000`, `D2Client.dll` `0x6FAB0000`.

### `SKILLS_SrvDo073` — `D2Game:0x6FCB94C0` (338 bytes)

Calling convention: `__fastcall(ecx = pGame, edx = pCaster)`, stack args `[esp+0x04] = nSkillId`, `[esp+0x08] = nSkillLevel`, `ret 8`.

- Prologue (`0x6FCB94C0..0x6FCB94CB`): `sub esp, 0x6c; push ebp; push esi; mov esi, [esp+0x78]; push edi`.
  - After `push esi` (`esp -= 0x74`): `[esp+0x78]` is `nSkillId`, loaded into `esi`.
  - After `push edi` (`esp -= 0x78`): **`[esp+0x7c]` is `nSkillId`**, **`[esp+0x80]` is `nSkillLevel`**.
- Validates `0 <= nSkillId < sgptDataTables->nSkillsTxt (+0xba0)` and non-null `Skills.bin` record (stride `0x23c` from `+0xb98`).
- Resolves missile ID via `0x6FCB1340` (`<= 0` returns `0`) and target coordinates via `0x6FCBFA30` (`0` returns `0`).
- Sets `pCaster->dwFlags (+0xc4) |= 0x40` when `pCaster != 0`.
- Zero-fills the `0x5c`-byte missile packet (`+0x2c = nSkillId`, `+0x30 = [esp+0x80] = nSkillLevel`) and calls `0x6FC8F930` (`MISSILE_CreateServerProjectile`) into `esi` (overwriting the cached `nSkillId`).
- Sets path type `0x0e` (`D2Common.#10647` @ `0x6FD84F80`) and computes the spiral path (`D2Common.#10334` @ `0x6FD86230`).
- Reloads `nSkillId` from `[esp+0x7c]` and applies Concentration scaling (`0x6FCB95AC..0x6FCB9604`):

```asm
6fcb95ac: mov eax, dword ptr [esp + 0x7c]   ; reload nSkillId (not [esp+0x80] nSkillLevel)
6fcb95b0: push eax                          ; arg2 = nSkillId
6fcb95b1: push ebp                          ; arg1 = pCaster
6fcb95b2: call 0x6fc2af76                   ; jmp [0x6fd18a38] -> D2Common.#10037 (0x6FD9FE80)
6fcb95b7: test eax, eax
6fcb95b9: je 0x6fcb9604                     ; skip scaling writes when bonus == 0
6fcb95bb: push 0                            ; nLayer = 0
6fcb95bd: push 0x34                         ; STAT_MAGICMINDAM (52)
6fcb95bf: push esi                          ; pMissile
6fcb95c0: lea edi, [eax + 0x64]             ; nFactor = bonus + 100
6fcb95c3: call 0x6fc2a3e2                   ; D2Common.#10587 STATLIST_GetUnitBaseStat
6fcb95c8: mov edx, eax                      ; value = nBase34
6fcb95ca: mov ecx, 0x64                     ; divisor = 100
6fcb95cf: mov eax, edi                      ; factor = nFactor
6fcb95d1: call 0x6fc214d0                   ; mulDiv113c(nFactor, nBase34, 100)
6fcb95d6: push 0                            ; nLayer = 0
6fcb95d8: push eax                          ; nValue = nScaled34
6fcb95d9: push 0x34                         ; STAT_MAGICMINDAM (52)
6fcb95db: push esi                          ; pMissile
6fcb95dc: call 0x6fc2a472                   ; D2Common.#10887 STATLIST_SetUnitStat
; 0x6fcb95e1..0x6fcb95ff: identical read / mulDiv113c / write for STAT_MAGICMAXDAM (0x35 = 53)
6fcb9606: mov eax, 1                        ; returns 1; ret 8
```

### `D2Common.#10037` — `D2Common:0x6FD9FE80`

Calling convention: `__stdcall(pUnit, nSkillId)`, `ret 8`.

```asm
6fd9fe86: test esi, esi ; je ret0             ; null pUnit -> 0
6fd9fe8b: mov eax, [esi]                      ; dwUnitType in {0, 1, 3} (player, monster, missile); else 0
6fd9fe9b: mov ebp, [0x6fde9e1c]               ; sgptDataTables
6fd9fea7: mov edi, 0x2a                       ; STATE_CONCENTRATION = 42
6fd9feac: cmp [ebp+0xc4], edi ; jle ret0      ; nStatesTxt <= 42 -> 0
6fd9feb4: call 0x6fd87db0                     ; fast state-mask check; requires (pStatListEx->dwFlags & 0x80000000) != 0
6fd9febd: mov esi, [esi+0x5c]                 ; pStatListEx (null or non-extended -> 0)
; 6fd9fecb..6fd9fef4: walks pMyLastList (+0x3c) then pMyStats (+0x40) via pPrevLink (+0x2c)
;                     matching dwStateNo (+0x14) == 0x2a; returns 0 if absent
6fd9ff03: cmp [ebp+0xbd4], 0x19 ; jle zero    ; nItemStatCostTxt <= 25 -> baseStat = 0
6fd9ff12: add ecx, 0x1fa4                     ; pItemStatCostTxt[25] (25 * 0x144 = 0x1fa4, STAT_DAMAGEPERCENT)
6fd9ff20: mov edi, 0x190000                   ; (statId = 25 << 16) | layer = 0
6fd9ff27: call 0x6fd88b00                     ; reads base stat array [pSubList+0x24] only (with fMin clamp if extended)
6fd9ff2d: mov ecx, [esp+0x14]                 ; nSkillId
; 6fd9ff31..6fd9ff4d: 0 <= nSkillId < nSkillsTxt (+0xba0) -> pSkillsTxt, else param1 = 0
6fd9ff63: mov ecx, [ecx+0x148]                ; param1 = pSkillsTxt->dwParam[0]
6fd9ff69: imul eax, ecx                       ; prod = imul32(baseStat, param1)
6fd9ff6c: cdq
6fd9ff6e: and edx, 7
6fd9ff71: add eax, edx
6fd9ff74: sar eax, 3                          ; signed 32-bit division by 8 truncating toward zero
6fd9ff78: ret 8
```

### Related Helpers (`D2Game.dll`)

- **`0x6FC214D0` (`mulDiv113c(factor=eax, value=edx, divisor=ecx)`)**:
  - `ecx == 0` -> `0`.
  - `edx > 0x100000` (`1,048,576`): `ecx > (edx >> 4) ? low32((int64)edx * eax / ecx) : imul32(trunc(edx / ecx), eax)`.
  - `eax > 0x10000`: `ecx > (eax >> 4) ? low32((int64)edx * eax / ecx) : imul32(trunc(eax / ecx), edx)`.
  - Otherwise `trunc(imul32(edx, eax) / ecx)`.
  - Matches `mulDiv113c` in `src/server/common/int-math.ts`.
- **`0x6FC5A790` (`pSrvDmgFunc = 5`, `blessedhammer` `#92`, hit-time)**:
  - Calls `0x6FC5A280` -> `0x6FC59B40(pMissile, 0x34, 0x35, 0x165)` reading `0x34`/`0x35` via `D2Common.#10973` (`0x6FD88B70`), rolling uniformly in `[min, max]`, storing `baseElem` at `pDamage + 0x20`.
  - If `dParam1 (+0x78) > 0` (`50`) and undead (`D2Common.#10239` @ `0x6FD6A5B0`, `lUndead | hUndead`, bits 3/4 of `MonStatsTxt+0x0D`): adds `mulDiv113c(dParam1, baseElem, 100)`.
  - If `dParam2 (+0x7c) > 0` (`50`) and demon (`D2Common.#10255` @ `0x6FD6A610`, `demon`, bit 5 of `MonStatsTxt+0x0D`): adds `mulDiv113c(dParam2, baseElem, 100)`.
  - Matches `MISSILES_ApplyDemonUndeadElemBonus_6FC5A790_113c` in `src/server/game/k2-w4b2-113c.ts`.
- **`0x6FC5AAA0` (`pSrvDmgFunc = 13`, `blessedhammerex` `#640`)**:
  - Scales `pDamage + 0x08` (physical) by owner `STAT_DAMAGEPERCENT (0x19)` when `dwFlags2` at `pMissile + 0xc8` has bit 10 set (`(dwFlags2 >> 10) & 1`, not `dwFlags` at `+0xc4`) and the target is a monster, then delegates to `0x6FC5A790`. Unused (zero producers in 1.13c MPQ/DLL); matches `src/server/game/k2-w4b3-113c.ts`.

## MPQ `.bin` / `.txt` Data (`Patch_D2.mpq`)

- **`skills.bin`** (`357` records, stride `0x23c`, `204,208` bytes):
  - **`[112]` `Blessed Hammer`**: `srvdofunc (+0x2e) = 73` (sole skill with `73`), `srvmissilea (+0x48) = 92`, `Param1 (+0x148) = 4` (`"Concentration influence in 8ths"`), `Param8 (+0x164) = 14`, `HitShift = 8`, `EType = mag`, `EMin = 12` (`+8/10/12/13/14`), `EMax = 16` (`+8/10/12/13/14`), `EDmgSymPerCalc = (skill('Vigor'.blvl)+skill('Blessed Aim'.blvl))*par8`.
  - **`[113]` `Concentration`**: `srvdofunc (+0x2e) = 65`, `aura = 1`, `perdelay = 50`, `aurafilter (+0x50) = 0x12003` (allied players + allied monsters/mercs/pets, skips town rooms), `aurastate (+0x80) = 42`, `auratargetstate (+0x82) = 42`, `aurastat1 (+0x54) = 25` (`damagepercent`), `aurastatcalc1 = ln34 = 60 + 15 * (slvl - 1)`, `aurastat2 (+0x56) = 164` (`skill_concentration`), `aurastatcalc2 = par5 = 20`.
  - **Rows accidentally indexed by the `skillLevel` bug**:
    - `[19]` `Impale`: `Param1 = 300` (`37.5x` Concentration ED).
    - `[25]` `Plague Javelin`: `Param1 = 0` (drops Concentration completely).
    - `[27]` `Immolation Arrow`: `Param1 = 3` (`3/8 = 37.5%` instead of `4/8 = 50%`).
    - `[28]` `Dopplezon`: `Param1 = 250` (`31.25x` Concentration ED).
- **`missiles.bin`** (`684` records, stride `0x1a4`, `287,284` bytes):
  - **`[92]` `blessedhammer`**: `pSrvDmgFunc (+0x10) = 5` (sole missile), `dParam1 (+0x78) = 50`, `dParam2 (+0x7c) = 50`, `EType = mag`, `Holy = 0`, `Pierce = 1`, `Range = 120`, `Vel = 18`, `MaxVel = 30`, `Accel = 250`.
  - **`[640]` `blessedhammerex`**: `pSrvDmgFunc (+0x10) = 13` (sole missile), `dParam1 = 50`, `dParam2 = 0`, unused.
- **`states.bin`** (`185` records, stride `0x3c`, `11,104` bytes):
  - **`[42]` `concentration`** (`0x2a`): `aura = 1`, `immed = 1`, `damblue = 1`, `stat = damagepercent`, `overlay1 = concentrationfront`, `overlay2 = concentrationback` (distinct from `[15]` `concentrate`, the Barbarian combat skill buff).
- **`itemstatcost.bin`** (`359` records, stride `0x144`, `116,320` bytes):
  - `[25]` (`+0x1fa4`, `flags = 0x6`): `damagepercent` (`0x19`).
  - `[52]` (`+0x41d0`, `flags = 0x6`): `magicmindam` (`0x34`).
  - `[53]` (`+0x4314`, `flags = 0x6`): `magicmaxdam` (`0x35`).
  - `[164]` (`+0xcf90`, `flags = 0x2`): `skill_concentration` (`0xa4`).
- **`MonStats.txt` reference targets**:
  - `hcIdx = 206` (`crownest1`): `lUndead = 0`, `hUndead = 0`, `demon = 0`, `ResMa = 0/0/0`.
  - `hcIdx = 440` (`reanimatedhorde5`): `lUndead = 1`, `hUndead = 0`, `demon = 0`, `ResMa = 50/50/50`.

## Exact Semantics & Edge Cases

- **Truncation toward zero**: `#10037` executes `cdq; and edx, 7; add eax, edx; sar eax, 3` on `imul32(concED, param1)`. With `Param1 = 4`: `0 -> 0`, `1 -> 0` (skips the `SetUnitStat` block), `2 -> 1`, `3 -> 1`, `-1 -> 0` (not `-1`), `-2 -> -1`, `-3 -> -1` (not `-2`), `60 (slvl 1) -> 30`, `75 (slvl 2) -> 37`, `375 (slvl 22) -> 187`, `390 (slvl 23) -> 195`, `405 (slvl 24) -> 202`, `420 (slvl 25) -> 210`.
- **Large-value `mulDiv113c` branch**: When `baseStat > 0x100000` and `100 <= (baseStat >> 4)`, `0x6FC214D0` computes `imul32(trunc(baseStat / 100), factor)` (e.g., `mulDiv113c(295, 1_048_613, 100) = 3_093_370`, not `3_093_408`).
- **Spawn-time snapshot & ordering**:
  1. Base `EMin`/`EMax << 8` (spawn).
  2. Synergy `+ trunc(base * synergyPct / 100)` (spawn).
  3. Concentration `mulDiv113c(100 + bonus, val, 100)` stored into `pMissile` stats `0x34`/`0x35` when `bonus != 0` (spawn; toggling the aura afterward does not alter in-flight hammers).
  4. Uniform roll `baseElem` in `[0x34, 0x35]` (hit).
  5. `+ mulDiv113c(50, baseElem, 100)` for undead and `+ mulDiv113c(50, baseElem, 100)` for demon (hit). Truncation at step 3 precedes step 5 (e.g., `base = 112_717`, `factor = 295`, undead: `332_515 + 166_257 = 498_772`, vs undead-first `498_771`).
- **State isolation & party sharing**: Reads only `STAT_DAMAGEPERCENT (25)` from the `dwStateNo == 42` sub-list base array (`+0x24`). Off-weapon item `%ED`, `STATE_MIGHT (33)`, and `STATE_FANATICISM (49)` are ignored. Party-shared Concentration (ally Paladin or mercenary/Iron Golem aura) is applied via `SrvDoFunc_065_AuraRadialStatBuff113c` (`0x6FCBA8D0`) using `aurafilter = 0x12003`, populating the same `dwStateNo == 42` sub-list on the caster.
- **Invalid inputs**: `pUnit == 0`, `dwUnitType` outside `{0, 1, 3}`, null or non-extended `pStatListEx` (`dwFlags >= 0`), missing `dwStateNo == 42` state bit or sub-list, `nSkillId < 0`, `nSkillId >= nSkillsTxt`, or `Param1 == 0` all yield `0` from `#10037`.

## Class-of-Bug Sweep

### Axis A — `D2Common.#10037` & Aura-State Statlist Lookups

- **`D2Common.#10037` (`0x6FD9FE80`) xrefs**:
  - `D2Game.dll`: **1** caller — `0x6FCB95B2` (inside `0x6FCB94C0`, `SrvDoFunc[73]`).
  - `D2Common.dll`: **0** internal callers.
  - `D2Client.dll`: **1** caller — `D2Client:0x6FAE04F3` inside `0x6FAE04A0` (`descdam[12]` table slot `0x6FBA5240`, character-sheet damage, passing `movsx eax, word ptr [edi]` = `nSkillId`). By contrast, skill-tree `descline = 48` (`0x6FAE0270`) omits Concentration.
- **28 hardcoded aura/warcry state IDs** (`3, 4, 5, 8, 26, 28, 32..37, 40..51, 101, 161..163`) scanned across every `D2Common.#10494` (`STATES_CheckState`) and `D2Common.#10871` (`STATLIST_GetStatListFromUnitAndState`, 95 total sites) in `D2Game.dll`, plus `#10195`/`#10307`/`#10790`/`#10872` and `D2Common` `0x6FD90000..0x6FDC0000`:
  - `state = 42` (`concentration`): `D2Game:0x6FC98036` / `0x6FC98042` (uninterruptible cast roll reading stat `0xa4` = `164`) — exact in `src/server/game/town-runtime-gap-113c.ts`.
  - `state = 47` (`sanctuary`): `D2Game:0x6FCFB48C` (zeroes undead physical resist stat `0x24` when attacker has state `0x2f`) — exact in `src/server/game/k2-real-s2c-combat-113c.ts`.
  - `state = 101` (`holyshield`): `D2Game:0x6FCB90E0` / `0x6FCB90EC` (Smite `0x6FCB9000` shield min/max damage) — exact in `src/server/game/k2-w5b2-113c.ts`.
  - `state = 87` (`slowmissiles`, `0x57`): `D2Game:0x6FC8FA62` / `0x6FC8FA71` in `MISSILE_CreateServerProjectile` (velocity scaling, unrelated).
  - No other hardcoded aura-state statlist lookups exist in `D2Game.dll` or `D2Common.dll` skills/missiles; all other auras and warcries merge generically via `SrvDoFunc_065` / `066` / `081`.
- **Duplicate `SrvDo[73]` handlers**: None (`src/server/game/k3-p52-sorc-handlers-113c.ts` is the sole dispatcher).

### Axis B — `skillId` / `skillLevel` / `stateId` / `statId` / `missileId` Argument-Swap Sweep

Audited all `803` functions with skill/level parameters in `src/server/game/` and `src/server/common/`, all 15 skill/missile/aura functions in `src/server/game/k2-w5b2-113c.ts` (141 `skillId`/`skillLevel` references), all `pMissPkt +0x2c/+0x30` writes, reverse-order `SKILLS_EvalParam(12|34|56)DimReturns113c(m, nLevel, nSkillId)` and `SKILLS_GetParam[1-7]Fast*` callers, and every remaining callee of `0x6FCB94C0`:

- **1 true bug**: `src/server/game/k2-w5b2-113c.ts:3562` (`skillLevel` -> `skillId`). Zero sibling swaps.
- **2 benign parameter-naming mismatches (no bug, left unchanged)**:
  - `STATES_SetMonsterSkillIconOnUnit113c` (`src/server/common/statlist.ts`, `D2Common.#10689` @ `0x6FD82C10`): sets stat `0xb2` (`178`, `unit_dooverlay`, bounded by `sgpt+0xbc0` `nOverlayTxt`); its TS parameter is misnamed `nSkillId`. Across `src/` there are **39** call sites (`38` in `src/server/`, `1` in `src/server-host/d2gs-kernel-bridge-113c.ts` passing `action.skillIconParam` for overlay `0xCA` per `D2Game:0x6FCA77B0`); only **5** pass state-named local variables (`k2-laneH-0x6fc2-w1-113c.ts`, `k2-laneL-0x6fc6-w1-113c.ts`, `k2-w4b8-113c.ts`, `k2-w5b3-113c.ts`, `k2-w8b2-113c.ts`), and none pass a `skillId`.
  - `UNITMSG_QueuePacketA3AuraTargetFx_6FC9A190_113c` (`src/server/game/k2-w3b8-113c.ts`, `D2Game:0x6FC9A190`): its TS parameters `wAuraState`/`wSkillId` are misnamed. Of its **5** callers, **4** pass `(skillId, skillLevel)` (`a1c-post150-f786-f1040-113c.ts`, `k2-w6b1-113c.ts` x2, `k2-w7b1-113c.ts`), and **1** (`k2-w4b1-113c.ts`) passes `(skillId, 1)` matching `D2Game:0x6FC2D261: push 1`.

## Verification Note

Note that `kb/skills/player/skills-pal-offensive-auras.md` previously referenced `skill_concentration` as `#168` (actual compiled ID in `itemstatcost.bin` is `#164`, `0xa4`) and `kb/combat/d2game-sunitdmg-rng-rolls-113c.md` referenced `STATE_CONCENTRATION` as `#113` (actual compiled ID in `states.bin` is `#42`, `0x2a`, checked at `D2Game:0x6FC98036..0x6FC98042`). Those pre-existing notes are superseded by the compiled 1.13c `.bin` values above.
