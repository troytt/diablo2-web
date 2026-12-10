# D2Game.dll v1.13c Parity Notes — Monster Melee Swing (`0x6FC97790`), BatDemon Flee (`0x6FCA0450`), and `g_apfnMonUModInit` Dispatch (`0x6FC432B0` / `0x6FD2E550`)

Verified via `objdump -d -M intel` against `samples/d2/D2Game.dll` (image base `0x6FC20000`, LoD v1.13c) during the Act 2 Group `A2G2` real-DLL lockstep parity sweep (`#2070`).

---

## 1. `MONSTER_ExecuteMeleeSwing` (`D2Game:0x6FC97790`, 92 B)

Called from monster melee animation contact (`0x6FC95CE0`) and from `PLRMODE_ExecuteMonsterMeleeSkillHit` (`0x6FC479C0`, used by `SKILLS_SrvSt03_WhirlwindStart` / `SrvStFunc 40` `0x6FC47F30` for Sand Leaper `Skill 132` Leap).

### Disassembly Summary (`0x6FC97790..0x6FC977EC`)
1. `0x6FC9779D`: calls `SUNIT_ValidatePathTargetUnit` (`0x6FD007A0`, `eax = pAttacker`, `ecx = pGame`).
2. `0x6FC977A6`: calls `PATH_GetTargetUnit` (`D2Common.#10178`) on `pAttacker->pPath (+0x2C)`.
3. `0x6FC977AD..0x6FC977B3`: returns early if `pDefender == pAttacker || pDefender == NULL`.
4. `0x6FC977B6..0x6FC977C3`: zeroes a `0x70`-byte stack `D2DamageStrc` (`rep stosd`, `ecx = 0x1C`).
5. `0x6FC977CA`: calls `SUNITDMG_RollMeleeToHitAndBlock` (`0x6FCFE5A0`, `edi = pAttacker`, `eax = pDefender`, stack `pGame, 0, 0`). This advances `pAttacker->tSeed` (`+0x20`) on the to-hit roll.
6. `0x6FC977D0`: `mov word ptr [esp+0x14], ax` — stores the returned 16-bit hit/block flags at `pDamage->wResultFlags` (`+0x04`, because `push ebx` shifts `esp` by `-4` relative to `D2DamageStrc` at `[esp+0x10]`).
7. `0x6FC977DE`: calls `SUNITDMG_AllocCombat` (`0x6FCFDDE0`, `eax = pAttacker`, `edi = pDamage`, `cl = 0x80` `srcDam`, stack `pGame, pDefender`).

### Kernel Defect Fixed
`MONSTER_ExecuteMeleeSwing113c` (`src/d2kern-113c/game/ai-fallen-113c.ts`) previously ran only when `hooks?.onExecuteMeleeDamage` or `world` was supplied, silently no-oping on pure-memory callers such as `PLRMODE_ExecuteMonsterMeleeSkillHit_6FC479C0_113c`. When neither hook nor `FallenSliceWorld113c` is passed, it now runs `0x6FCFE5A0`, stores `wResultFlags` at `pDmg + 0x04`, and calls `0x6FCFDDE0(..., 0x80)` directly.

---

## 2. `AI_RegeneratingMultiStateMonster` (`D2Game:0x6FCA0450`, BatDemon AI)

In `0x6FCA0450`, `AI_FleeFrom` (`0x6FD12D80`, memory-mode signature `(m, pGame, pMonster, pFrom, distSteps, bClearThinkOnFail)`) is called in three places:
- `nState == 2`, `lifePct < aip1[diff]`: `distSteps = 0x0F`, `bClear = 0` -> transitions to `nState = 4`.
- `nState == 3`, `lifePct < aip1[diff]`: `distSteps = 0x0F`, `bClear = 0` -> transitions to `nState = 4`.
- `nState == 3`, `MONSTER_HasAlwaysChaseFlag != 0` and `roll(100) < aip2[diff]`: `distSteps = 0x0C`, `bClear = 0` -> transitions to `nState = 2`.

### Kernel Defect & Sweep Fixed
All three calls in `AI_RegeneratingMultiStateMonster_6FCA0450_113c` (`src/d2kern-113c/game/k2-w3b8-113c.ts`) previously swapped `(pGame, pUnit, pTarget)` into `(pTarget, pGame, pUnit)`, causing `AI_FleeFrom113c` to fail and Bat Demons (`136:batdemon1` and siblings across Acts 2–5) to attack instead of fleeing when low on life. All other `AI_FleeFrom113c` callsites across `src/d2kern-113c/game/` were audited and verified to pass `(m, pGame, pUnit, pFrom, dist, bClear)`.

---

## 3. `MONUMOD_AssignSpecificUModAndInit` (`D2Game:0x6FC432B0`) & `g_apfnMonUModInit` (`0x6FD2E550`) Dispatch Sweep

### Real-DLL Table (`D2Game.dll@0x6FD2E550`, 44 entries, 21 non-zero)
| UMod ID | Hex | Callback VA | Meaning |
|---:|---:|---|---|
| 1 | `0x01` | `0x6FC43020` | `RNDNAME` name seed roll |
| 2 | `0x02` | `0x6FC42FA0` | Extra Health bonus |
| 4 | `0x04` | `0x6FC41E80` | Boss Level & Exp bonus |
| 5 | `0x05` | `0x6FC42BC0` | Extra Strong |
| 6 | `0x06` | `0x6FC42880` | Extra Fast |
| 8 | `0x08` | `0x6FC41BE0` | Magic Resistant (`+40` Cold/Fire/Light with 2-immunity cap) |
| 9 | `0x09` | `0x6FC42740` | Fire Enchanted (`+75` FireRes via `0x6FC41BE0`) |
| 16 | `0x10` | `0x6FC42DA0` | Champion / Fanatic / Possessed |
| 17 | `0x11` | `0x6FC42600` | Lightning Enchanted (`+75` LightRes via `0x6FC41BE0`) |
| 18 | `0x12` | `0x6FC42490` | Cold Enchanted (`0x36/0x37/0x38` cold dmg/len + `+75` ColdRes via `0x6FC41BE0`) |
| 23 | `0x17` | `0x6FC42320` | Poison Enchanted (`0x39/0x3A/0x3B` poison dmg/len + `+75` PoisonRes via `0x6FC41BE0`) |
| 25 | `0x19` | `0x6FC421D0` | Mana Burn (`+20` MagicRes via `0x6FC41BE0`) |
| 26 | `0x1A` | `0x6FC441B0` | Teleport |
| 27 | `0x1B` | `0x6FC41BE0` | Spectral Hit |
| 28 | `0x1C` | `0x6FC41BE0` | Stone Skin |
| 30 | `0x1E` | `0x6FC44CD0` | Aura Enchanted |
| 36 | `0x24` | `0x6FC43850` | Ghostly Champion |
| 37 | `0x25` | `0x6FC43810` | Fanatic Champion |
| 38 | `0x26` | `0x6FC437C0` | Berserker Champion |
| 39 | `0x27` | `0x6FC42D00` | Ghostly |
| 41 | `0x29` | `0x6FC469F0` | UMod 41 timer event 7 |

### Disassembly Proof on Coldworm the Burrower (`284:maggotqueen1`, `SuperUnique #15`, Normal)
1. `MONUMOD_SpawnSuperUniqueMonsterPack` (`0x6FC451F0`) spawns `284:maggotqueen1` via `0x6FC44950` -> `MONSTER_PostSpawnQuestAndSpecialInit` (`0x6FD0E7B0`).
2. `0x6FD0E7B0` (`case 0x11C`) calls `MONUMOD_AssignSpecificUModAndInit` (`0x6FC432B0`) with `nUModId = 0x17` (`23`, Poison Enchanted, `bBoss = 1`) and `0x16` (`22`, `bBoss = 1`).
   - At `0x6FC432FA..0x6FC4330E`, `0x6FC432B0` **immediately invokes** `g_apfnMonUModInit[0x17]` = `0x6FC42320` -> calls `0x6FC41BE0(pColdworm, 0x17, 1)` -> **`PoisonRes` increases from `0` to `75`**.
3. Returning to `0x6FC451F0`, `SuperUniques[15]` appends `Mod1 = 18` (`0x12`, Cold Enchanted) and `Mod2 = 8` (`0x08`, Magic Resistant), producing `nMonUMod = [23, 22, 18, 8]`, and calls `MONUMOD_InitBossAndMinionPackUMods` (`0x6FC448A0`).
4. `0x6FC448A0` (`0x6FC44909..0x6FC4493F`) iterates `nMonUMod[0..8]` from index `0`:
   - `Mod 23` (`0x17`) runs a **second time** -> `0x6FC42320` -> `0x6FC41BE0(0x17)` -> **`PoisonRes` becomes `75 + 75 = 150` (`>= 100`, immunity #1)**.
   - `Mod 18` (`0x12`) runs -> `0x6FC42490` -> `0x6FC41BE0(0x12)` -> **`ColdRes` becomes `0 + 75 = 75`**.
   - `Mod 8` (`0x08`, Magic Resistant) runs -> `0x6FC41BE0(0x08)`:
     - Counts existing immunities (`0x6FC41C7A..0x6FC41CBA`): `nImmuneCount = 1` (Poison).
     - Adds `+40` to `ColdRes` (`75 -> 115 >= 100`) -> increments `nImmuneCount` to **`2`**.
     - `0x6FC41CEE..0x6FC41CF3`: `cmp nImmuneCount, 2; jge return` -> **returns before adding `+40` to `FireRes` (`0x27`) or `LightRes` (`0x29`)**.
   - Result on Normal Coldworm: `PoisonRes = 150`, `ColdRes = 115`, **`FireRes = 0`**, **`LightRes = 0`**.

### Kernel Defect & Class-of-Bug Sweep Fixed
Previously, `MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c` (`k2-w2b1-113c.ts`) and three sibling `0x6FD2E550` dispatch sites (`MONUMOD_ApplyToMinionCallback113c` in `k2-items-tc-w1-113c.ts`, `k2-w4b5-113c.ts`, and `k2-w10b1-113c.ts`) only natively dispatched `0x6FC43020` (or `0x6FC441B0`/`0x6FC44CD0`) when no host `onMonUMod` hook was passed, silently dropping all other `g_apfnMonUModInit` callbacks (affecting Coldworm, Blood Raven, Uber bosses Lilith/Duriel/Mephisto/Diablo/Izual/Baal, and summoned/innate-UMod monsters across Acts 1–5). All four sites now share `MONUMOD_DispatchInitByVa113c` (`monumod-init-dispatch-113c.ts`) covering all 21 real entries of `D2Game.dll@0x6FD2E550`.
