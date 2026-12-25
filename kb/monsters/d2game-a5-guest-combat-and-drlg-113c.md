# Act 5 Nightmare & Hell Guest Monster Sweep (`#2105` / `K9-A5NMH`): Pool Proof & 1.13c Kernel Parity Fixes

This document records the authoritative Diablo II v1.13c binary & compiled MPQ evidence produced during `#2105` (`[K9-11]`): the exact 150-monster Act 5 Nightmare & Hell guest pool (`143` spawnable `nmon` + `7` guest minions) and all four real 1.13c kernel divergences discovered across the 37 `K9-A5NMH` OOF real-DLL traces (`37/37` zero-divergence).

---

## 1. Authoritative Act 5 NM/Hell Guest Monster Pool (`Levels.txt` / `levels.bin` / `MonStats.txt`)

Across Act 5 (`L109..L132`), 4 levels do not randomly populate `nmon1..10`:
- `L109` Harrogath (town, `MonDen=0`)
- `L120` Arreat Summit (scripted Ancients; `nmon1..3 = [540:ancientbarb1, 541:ancientbarb2, 542:ancientbarb3]`, all `isSpawn=0`, `MonDen=0`)
- `L121` Nihlathak's Temple (`MonDen=0`, preset Pindleskin + garden)
- `L132` The Worldstone Chamber (`MonDen=0`, scripted Baal)

The remaining **20 active random-population levels** (`L110..L119`, `L122..L131`) have positive `MonDen(N)` and `MonDen(H)` and non-empty `nmon1..10`.

### Duplicate `MonStats.txt` Id `"cr_lancer8"` (`617` vs `723`)
- `MonStats.txt` defines two rows with `Id = "cr_lancer8"`: `hcIdx = 617` (first occurrence) and `hcIdx = 723` (trailing duplicate).
- Compiled `Patch_D2.mpq:data\global\excel\levels.bin` resolves `"cr_lancer8"` via Blizzard's first-match TXT linker to **`hcIdx = 617`** (never `723`).
- `extractAct5GuestMonsterPool()` in `tools/oracle/extract-act-catalog-data.ts` uses first-match insertion, matching `levels.bin` exactly.

### Exact Pool Breakdown (`150` required classes)
- **Raw non-NPC Act 5 `nmon1..10`**: `146` distinct `hcIdx` values (`L109..L132`).
- **Excluded `isSpawn=0` Ancients**: `3` (`540:ancientbarb1`, `541:ancientbarb2`, `542:ancientbarb3`).
- **Spawnable Act 5 `nmon1..10`**: **`143`** distinct classes, including all 3 Normal-unspawnable `L110` classes (`575:sk_archer6`, `580:bighead6`, `605:quillrat6`; see `kb/monsters/a5-l110-normal-monden0-113c.md`) and `617:cr_lancer8`.
- **7 Guest-Monster Minions (`MonStats.txt` `minion1`/`minion2`)** outside both Normal `L1..L132` `mon ∪ umon` and Act 5 `nmon`:
  - `642:fallen6` (parent `645:fallenshaman6` in `L112, L118`)
  - `643:fallen7` (parent `646:fallenshaman7` in `L122`)
  - `644:fallen8` (parent `647:fallenshaman8` in `L125`)
  - `671:zealot4` (parent `673:cantor5` in `L123`)
  - `672:zealot5` (parent `674:cantor6` in `L128`)
  - `699:dkfig1` (parent `701:dkmag1` in `L127`)
  - `700:dkfig2` (parent `702:dkmag2` in `L130, L131`)
- **Total required Act 5 NM/Hell guest pool**: `143 + 7 =` **`150`** classes (`37` catalog cells: `19` Nightmare `d=1`, `18` Hell `d=2`, `20/20` active levels).

---

## 2. RC1 — `SUNITDMG_ApplyDamage` Pre-Damage Event Dispatch Masked Frozen Armor & Other `event=1` / `event=2` Callbacks

- **DLL Ground Truth**: `D2Game.dll:0x6FCFE1A5..0x6FCFE1F2` (next instruction `0x6FCFE1F7`, `SUNITDMG_ApplyDamage`), `D2Game.dll:0x6FC57030` (`SUNIT_DispatchItemEventCallbacks`), `D2Game.dll:0x6FC62C70` (`SKILLS_SrvEvent02_ApplyCalcFreezeAndState`, `gpfnSkillEventFunc[2]` for Frozen Armor `skillId=40`, `auraevent1=1`).
- **Affected `K9-A5NMH` cells (7)**: `hell-glacial-drifter-s1` (F361), `hell-pain-vaught-s1` (F325), `hell-wsk2-wsk1-s1` (F316), `hell-wsk2-wsk3-s1` (F317), `nm-vaught-s1` (F276), `nm-wsk3-throne-s1` (F198), `nm-throne-s1` (F283).

### Disassembly (`D2Game.dll:0x6FCFE1A5..0x6FCFE1F2`, next `0x6FCFE1F7`)
```asm
6fcfe1a5: mov  ax, WORD PTR [ebp+0x4]      ; pDmg->wResultFlags
6fcfe1a9: test al, 0x20                    ; RESULTFLAG_NOEVENTS (e.g. Frozen Armor counter-dmg)
6fcfe1ab: jne  0x6fcfe1fb
6fcfe1ad: test al, 0x01                    ; RESULTFLAG_HIT
6fcfe1af: je   0x6fcfe1fb
6fcfe1b1: mov  eax, DWORD PTR [esp+0x20]   ; bApplyResists
6fcfe1b5: test eax, eax
6fcfe1b7: je   0x6fcfe1db                  ; melee path
; Missile path (bApplyResists != 0):
6fcfe1b9: mov  eax, DWORD PTR [ebp+0x0]    ; pDmg->dwHitFlags
6fcfe1bc: test al, 0x20
6fcfe1be: je   0x6fcfe1fb
6fcfe1c0: test al, al                      ; bit 0x80 suppresses attacker event 6
6fcfe1c2: js   0x6fcfe1d4
6fcfe1c6: push 0x06                        ; attacker event 6 (domissiledamage)
6fcfe1cb: call 0x6fc57030
6fcfe1d6: push 0x02                        ; defender event 2 (damagedbymissile)
6fcfe1d9: jmp  0x6fcfe1f0
; Melee path (bApplyResists == 0):
6fcfe1dd: push 0x05                        ; attacker event 5 (domeleedamage)
6fcfe1e2: call 0x6fc57030
6fcfe1ed: push 0x01                        ; defender event 1 (damagedinmelee)
6fcfe1f0: mov  ebx, esi                    ; pDefender
6fcfe1f2: call 0x6fc57030
```

`0x6FC62C70` (`SKILLS_SrvEvent02_ApplyCalcFreezeAndState`): checks `pDamage == 0 || pDamage->dwPhysDamage > 0`, allocates zeroed `0x70`-byte `D2DamageStrc`, sets `wResultFlags |= 0x20`, evaluates `SkillsTxt.dwCalc1 (+0x138)` into `dwFrzLen (+0x34)`, calls `0x6FCFE0C0(pGame, pUnit, pTarget, bApplyResists=1, &dmg)` (emitting `dmg` `rf=0x20, fLen=...` and applying `STATE_FREEZE=1` / `S2C 0xA7`), and calls `D2Common.#10689` (`0x6FD82C10`) with the `SkillsTxt` overlay field at `+0x110` (`[pDataTables+0xbc0]`, overlay `42 = 0x2A`, emitting `S2C 0x11`).

### TS Bug & Fix
- `k2-real-s2c-combat-113c.ts`: `if (effHooks?.onDamagedInMeleeEvents !== undefined)` bypassed the `(resFlags & 0x20) === 0` guard, did not reload `dwHitFlags` (`combatFlags`) after `0x6FCFC0B0` (`0x6FCFE1B9`), and did not forward `bApplyResists` or `combatFlags`.
- `replay-kernel-113c.ts` (`buildSliceMeleeCombatHooks113c`, installed as the default `SUnitDmgHooks113c`): called `SUNIT_DispatchItemEventCallbacks113c(mem, 0, pg, 1, pAtt, dmgPtr)` with `pUnit = 0` and walked `pDef + 0x90` manually for ONLY 3 VAs (`0x6fccdce0`, `0x6fcccda0`, `0x6fccd910`), silently dropping `0x6FC62C70` (Frozen Armor), `0x6FC62B40` (Shiver Armor), `0x6FC634E0` (Chilling Armor), `0x6FC6F090` (Iron Maiden/Thorns), `0x6FCCD6C0/7B0/860` (ATD/Fire/Ltng), and every other registered `event=1` / `event=2` / `event=6` callback.
- **Fix (class-of-bug)**: Reload `combatFlags = m.get(dmg, D2DamageStrc.dwHitFlags) >>> 0` after `0x6FCFC0B0`, enforce `(resFlags & 0x01) !== 0 && (resFlags & 0x20) === 0` before `onDamagedInMeleeEvents`, pass `(bApplyResists, combatFlags)`, route `bApplyResists !== 0 && (combatFlags & 0x20) !== 0` to `event=6` (when `!(combatFlags & 0x80)`) / `event=2`, and route melee `bApplyResists === 0` to attacker `event=5` + full defender `SUNIT_DispatchItemEventCallbacks113c(mem, pDef, pg, 1, pAtt, dmgPtr)` covering all 33 registered `invokeUnitItemEventCallback113c` callbacks.

---

## 3. RC2 — `SUNITDMG_ApplyResistancesAndAbsorb` (`dllAbi=false`) Shared/Clamped MDR & Clamped Negative Elemental Totals

- **DLL Ground Truth**: `D2Game.dll:0x6FCFC0B0` (`SUNITDMG_ApplyResistancesAndAbsorb`), `0x6FCFBD00` (`SUNITDMG_ApplySingleChannelResistance`), `0x6FCFAD00` (`SUNITDMG_ApplyElementalAbsorb`), `0x6FCFB570..0x6FCFB58E` (`SUNITDMG_AddLeechedLifeToUnit`), `0x6FCFE237..0x6FCFE264` & `0x6FCFE2D0..0x6FCFE33C` (`SUNITDMG_ApplyDamage`).
- **Affected `K9-A5NMH` cells (4)**: `nm-frigid-foothills-s1` (F395: `ltng=-144,-954`), `nm-pain-anguish-s1` (F307: `ltng=-331, pois=55 -> ret=-276`), `nm-throne-s1` (F283: `phys=13556, fire=1078, cold=-208 -> ret=14426`), `nm-wsk2-wsk1-s1` (F382: `fire=-169 -> ret=-169`).

### Disassembly (`D2Game.dll:0x6FCFC125..0x6FCFC177`, `0x6FCFBD00..0x6FCFBD88`, `0x6FCFAD00..0x6FCFAD66`, `0x6FCFC4F7..0x6FCFC52D`)
```asm
; 0x6FCFC125..0x6FCFC177:
;   dr  = STAT(34) << 8;  if (dr  > 0 && pDmg->dwDmgPierce > 0) dr  = mulDiv(dwDmgPierce, dr,  0x400)
;   mdr = STAT(35) << 8;  if (mdr > 0 && pDmg->dwDmgPierce > 0) mdr = mulDiv(dwDmgPierce, mdr, 0x400)
;   stored in pCombat[+0x1c]=0, [+0x20]=dr, [+0x24]=mdr (read-only across all channels!)

; 0x6FCFBD13..0x6FCFBD88:
6fcfbd13: test esi, esi                    ; initial channel <= 0 -> write 0, return 0
6fcfbd15: jg   0x6fcfbd27
...
6fcfbd3e: mov  eax, DWORD PTR [ebx+0x18]   ; drIdx (0=none, 1=dr, 2=mdr)
6fcfbd41: sub  esi, DWORD PTR [edi+eax*4+0x1c] ; FULL independent subtract, NO clamp to 0!
6fcfbd45: test esi, esi                    ; skip % resist when post-DR/MDR <= 0
6fcfbd47: jle  0x6fcfbd6c
...
6fcfbd78: call 0x6fcfad00                  ; ApplyElementalAbsorb (NO negative clamp!)
6fcfbd80: mov  DWORD PTR [ebp+0x0], esi    ; store signed channel (can be negative!)

; 0x6FCFAD04..0x6FCFAD62 (ApplyElementalAbsorb):
6fcfad07: cmp  eax, 0xffffffff             ; absPctStatId == -1 -> return dmgVal immediately (skips flat!)
6fcfad0c: je   0x6fcfad62
...
6fcfad54: cmp  eax, edi                    ; signed compare: take = (flat < dmgVal) ? flat : dmgVal
6fcfad56: jl   0x6fcfad5a
6fcfad58: mov  eax, edi
6fcfad5d: add  DWORD PTR [esi+0x48], eax   ; pDmg->dwAbsorbLife += take (healed in 0x6FCFE23D!)
6fcfad60: sub  edi, eax

; 0x6FCFC4F7..0x6FCFC526:
;   total = (phys + fire + ltng + mag + cold + pois) | 0  ; signed, NO clamp to 0!
;   if (bAttNonHireMon != 0) total += pDmg->dwLifeDrain (+0x38) ; 0x6FCFC517..0x6FCFC523 (in dllAbi=true)
;   pDmg->dwDmgTotal = total;  return total

; 0x6FCFE237..0x6FCFE247 & 0x6FCFE2D0..0x6FCFE2E0 (SUNITDMG_ApplyDamage):
6fcfe23d: call 0x6fcfb570                  ; heal pDmg->dwAbsorbLife here (NOT in 0x6FCFC0B0);
                                           ; 0x6FCFB57B..0x6FCFB58E rejects IsDeadOrDying & STATE_DEATH_DELAY (0x5c)
6fcfe242: mov  edi, DWORD PTR [ebp+0x4c]   ; signed dwDmgTotal
6fcfe245: test edi, edi
6fcfe247: jle  0x6fcfe269                  ; skip HP subtraction when <= 0
...
6fcfe2d0: mov  eax, DWORD PTR [ebp+0x4c]   ; signed dwDmgTotal
6fcfe2d7: test eax, eax
6fcfe2d9: je   0x6fcfe342                  ; skips monster Event 3 regen & 0x6FCB0F30 ONLY on == 0 (neg still runs!)
```

### TS Bug & Fix (`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`)
1. Subtracted a shared decreasing `mdrPool` clamped to `0` instead of full independent `flatMdr` per channel (`fire`, `ltng`, `cold`, `mag`) and full `flatDr` on `phys`, with `dwDmgPierce (+0x54) / 0x400` scaling and `bSkipAbsorb` (`hitFlags & 0x100/0x200/0x400`) matching `0x6FCFC0B0`.
2. Clamped negative post-DR/MDR values to `0` in `SUNITDMG_ApplySingleChannelResistance113c` & `SUNITDMG_ApplyElementalAbsorb113c` (`dllAbi=false`); updated to skip `% resist` when `<= 0`, return immediately from `0x6FCFAD00` when `absPctStatId == -1` (`0x6FCFAD07..0x6FCFAD0C`, both ABIs), invoke `0x6FCFAD00` for every active non-skipped channel (`0x6FCFBD78`), and pass signed values through unmodified.
3. Clamped `dwDmgTotal` and return value to `>= 0` in `SUNITDMG_ApplyResistancesAndAbsorb113c` and healed `dwAbsorbLife` prematurely inside `0x6FCFC0B0`; updated to store/return signed `total`, move `dwAbsorbLife` heal to `SUNITDMG_ApplyDamage113c` (`0x6FCFE23D`), enforce `SUNIT_IsDeadOrDying113c == 0 && STATES_CheckState113c(0x5c) == 0` in `SUNITDMG_AddLeechedLifeToUnit113c` (`0x6FCFB57B..0x6FCFB58E`, `statId === 6`), preserve negative `presetTotal` without re-summing or subtracting HP, and gate monster `Event 3` regen + `0x6FCB0F30` on `(m.get(dmg, D2DamageStrc.dwDmgTotal) | 0) !== 0` (`0x6FCFE2D7`).

---

## 4. RC3 — `DRLGROOMTILE_AddLinkedWarpTileData` (`D2Common:0x6FDB91C0`) Compared `nLayer` Instead of `baseStyle`

- **DLL Ground Truth**: `D2Common.dll:0x6FDB91C0..0x6FDB934E` (`DRLGROOMTILE_AddLinkedWarpTileData`) and `D2Common.dll:0x6FDB95D0..0x6FDB9655` (`DRLGROOMTILE_UpdateTileData`), confirmed with live 1.13c DLL memory snapshot (`snap_260`) and `D2Common:0x6FDB8B90` (`DRLGROOMTILE_GetTileCache`) detour trace.
- **Affected `K9-A5NMH` cell (1)**: `hell-anguish-s1` (F261: `L122` Halls of Anguish `tempNWdown.ds1`, `R3 [10240,14135]` `dwInitSeed=0x2373cd2f` had `nF=65` / `40` `pRoomEx->tSeed` steps in TS vs `nF=67` / `42` steps `0x912c0f5a` in DLL, shifting `OBJECTS_PopulateRoom` `pObjCtrl` in `R5` by 11 steps).

### Disassembly (`D2Common.dll:0x6FDB9253..0x6FDB933A`)
```asm
; After sub esp,0x10 + push ebp,esi,edi: [esp+0x18] is local slot, [esp+0x20]=pWarp, [esp+0x2c]=nLayer.
6fdb9253: mov   eax, edi                   ; dwFlags
6fdb9255: shr   eax, 0x8
6fdb9258: movzx edi, al                    ; baseStyle = (dwFlags >> 8) & 0xff  (21 = 0x15 for L122 stair)
6fdb925b: push  ebx                        ; esp -= 4
6fdb925e: mov   DWORD PTR [esp+0x1c], edi  ; store baseStyle in local slot
...
6fdb9309: pop   ebx                        ; esp += 4 -> baseStyle is at [esp+0x18]
6fdb9310: mov   ecx, DWORD PTR [esi+0x18]  ; pTileData->pTileEntry
6fdb9314: call  0x6fd59300                 ; D2CMP.#10045 GetTileIndex(pEntry)
6fdb9319: cmp   eax, DWORD PTR [esp+0x18]  ; compare against baseStyle (NOT nLayer!)
6fdb931d: jne   0x6fdb933a
6fdb931f: mov   edx, DWORD PTR [esi+0x18]
6fdb9323: call  0x6fd59312                 ; D2CMP.#10036 GetTileSubIndex(pEntry)
6fdb9328: cmp   eax, 0x4
6fdb932b: jae   0x6fdb933a
6fdb932d: mov   eax, DWORD PTR [esp+0x20]  ; pWarp
6fdb9331: mov   ecx, DWORD PTR [eax+0xc]   ; pWarp->pOpenTileList
6fdb9334: mov   DWORD PTR [esi+0x20], ecx  ; OVERWRITES pTileData->pNext (+0x20)!
6fdb9337: mov   DWORD PTR [eax+0xc], esi
```

Because `D2DrlgTileDataStrc` has only a single intrusive `pNext` pointer at `+0x20`, when `R0 (10240,14175)` populates its `y=0` border floors into `pMapLinks` (`(8,0)->...->(4,0)->(3,0)->(2,0)->(1,0)`) and then runs `0x6FDB91C0` for its warp stair (`baseStyle = 21`), relinking `(3,0)` (`21:0`) onto `pWarp+0x0C` writes `(3,0)->pNext = NULL` — severing `(2,0)` and `(1,0)` from `R0->pMapLinks`! Consequently, when `R3 (10240,14135)` subsequently populates its south border `y=8`, `DRLGROOMTILE_FindAdjacentRoomTileGrid` misses `(1,8)` (`1:0`, rarity sum 10) and `(2,8)` (`1:2`, rarity sum 7), producing `F[65]` and `F[66]` (`nF=67`) and 2 extra `0x6FDB8B90` `pRoomEx->tSeed` rolls (`#40: d6d4a526->9cdda461`, `#41: 9cdda461->09a6bcfb`, then `0x6FD7E1F0` `#42 -> 0x912c0f5a`).

### TS Bug, Fix & Sibling Sweep (`src/d2kern-113c/common/drlg/room-tile.ts`)
- Fixed `DRLGROOMTILE_AddLinkedWarpTileData113c`: compare `D2CMP_10045_GetTileIndex113c(m, pEntry) >>> 0 === baseStyle >>> 0` (was erroneously `nLayer >>> 0`, so `21 !== 10/11` never matched!).
- **Sibling sweep**: Checked `DRLGROOMTILE_LinkWarpTileToDoorPreset113c` (`0x6FDB9360`, exact match) and `DRLGROOMTILE_UpdateTileData113c` (`0x6FDB95D0`), finding and fixing a De Morgan inversion at `D2Common:0x6FDB9624..0x6FDB9642` where `curType === 8 || curType === 9` must return early when `x === adjX || y === adjY` (was `x !== adjX && y !== adjY`).

---

## 5. RC4 — Duplicate `MONUMOD_DispatchOnKillEvent5` (`D2Game:0x6FC41880`) Call Outside `0x6FC8F930`

- **DLL Ground Truth**: Full `.text` `E8/E9` xref scan of `samples/d2/D2Game.dll` for `0x6FC41880` (`MONUMOD_DispatchOnKillEvent5`, matrix column `5` = `onMissileCreate`) finds **exactly ONE call site** in the entire binary: `0x6FC8FE97` inside `0x6FC8F930` (`MISSILE_CreateServerProjectile`).
  - `D2Game.dll:0x6FCC1C03..0x6FCC1C3D` (`SKILLS_DoUsedSkill`) calls `0x6FCC1880` / `0x6FCC28F0` and jumps straight to `0x6FCC1C4B` with **zero** call to `0x6FC41880`.
- **Affected `K9-A5NMH` cell (1)**: `hell-frigid-abaddon-s1` (F268: Spectral Hit `cr_archer6` class `613` firing `firearrow` class `12`; `pMissile->tSeed.lo` stepped twice `-> 3120789091` instead of once `-> 2330555811`).

### TS Bug & Full Caller Sweep (`src/d2kern-113c/game/k3-p52-sorc-handlers-113c.ts`)
- `MISSILE_CreateServerProjectile113c` (`k2-gap-melee-dot-113c.ts:2677`) already invokes `MONUMOD_DispatchOnKillEvent5_113c(m, ebxMissile, pOwner, game)` matching `0x6FC8FE97`.
- `k3-p52-sorc-handlers-113c.ts:1439` invoked `MONUMOD_DispatchOnKillEvent5_113c(m, pMis, pUnit, pGame)` a second time after `0x6FCC1880`/`0x6FCC28F0`, double-stepping `pMissile->tSeed` on Spectral Hit monsters.
- **Full repo caller sweep**: Found and removed 8 additional spurious calls in `dispatchSkillSrvDoByIdxK3_113c` (`doIdx` 17, 18, 19, 23, 24, 26, 68, 110) calling `MONUMOD_DispatchOnKillEvent5_113c(m, pUnit, pUnit, pGame)` with `pTarget = pUnit` (not a missile!), leaving `k2-gap-melee-dot-113c.ts:2677` (`0x6FC8FE97`) as the sole call site matching `D2Game.dll` 1:1.
