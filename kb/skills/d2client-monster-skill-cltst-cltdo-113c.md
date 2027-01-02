# D2Client v1.13c Monster Skill `CltSt` / `CltDo` (`0x6FB066E0..0x6FB07200`)

Disassembly-verified notes from `D2Client.dll` (tables `SkillCltStFunc` at `0x6FB8E928`, `SkillCltDoFunc` at `0x6FB8EA48`),
`D2Common.dll`, `Skills.txt`, `MonStats.txt`, and `MonStats2.txt`.

## Dispatch table summary

| Slot | VA | Skills (`Skills.txt`) | Key behavior |
|---|---|---|---|
| `CltSt[32]` | `0x6FB07200` | `#161 MagottUp` | `D2Common.#10595` anim init; `dwFlags |= 0x0E`; spawn `cltmissileb` (`sand pile`, #76) if caster room act is Act 2 (`#10331 -> #10826 -> #10459 == 1`, levels `40..74`) else `cltmissilea` (`dirt pile`, #322) before relocation; `#10589` unit collision size + `#10509` (`0x6FD9D140`, mask `0x1C09`, radius `50`) free cell; `#10075` relocate path; `#10565(room, x, y, pattern=1, mask=0x1000)`. |
| `CltSt[33]` | `0x6FB06BB0` | `#162 MagottDown` | `dwFlags &= ~0x0E` (`0xFFFFFFF1`); `#11073(#10331(unit), x, y, pattern=5, mask=0x1000)`. |
| `CltSt[34]` | `0x6FB07120` | `#164 AndrialSpray` | `0x6FADA0B0` + `#10392` target unit (`NULL` -> return `0` without writing `Param1`/`Param2`); `#10511` active skill; `Param1 = targetX`, `Param2 = targetY`. |
| `CltSt[35]` | `0x6FB07060` | `#166 Swarm Move` | `0x6FADA0B0` + `#10392` target unit; `#10511` active skill; `pPath` non-NULL; `#10168(pPath, 5)` (`PATH_SetNewDistance`); `#10647(pPath, 2)` + `#10334(pPath, unit, 0)`; if `#10800(pPath) <= 0`, retry `#10647(pPath, 1)` + `#10334`, returning `0` if still `<= 0`; `#10137(pSkill, 1)`. |
| `CltSt[36]` | `0x6FB06A60` | `#167 Nest`, `#320 EvilHutSpawner` | Calls `D2Common.#11086(unit, 1, skillId, slvl, &mode, &x, &y)` (`0x6FD6A3D0`): for monsters reads `MonStats.txt` `spawn` (`+0x20`, `< 0` -> return `0`), `x = unitX + spawnx`, `y = unitY + spawny`, `mode = spawnmode`. Stores `Param2 = x` (`#10554`), `Param3 = y` (`#10748`), calls `0x6FAB1400`, calls `#10565(room, x, y, pattern=1, mask=0x100)`, returns `1`. |
| `CltSt[37]` | `0x6FB069C0` | `#176 Submerge` | `if (unit) unit->dwFlags &= ~0x0E; return 1`. |
| `CltSt[38]` | `0x6FB069A0` | `#180 Emerge`, `#293 Self-resurrect` | `if (unit) unit->dwFlags |= 0x0E; return 1`. |
| `CltSt[39]` | `0x6FB07000` | `#181 Resurrect`, `#327 Resurrect2` | `0x6FADA0B0` + `#10392` target unit (`NULL` -> return `0`); `unit->dwFlagsEx &= ~0x40000` (`UNITFLAGEX_NODRAW`) on caster; returns `1`. |
| `CltSt[41]` | `0x6FB066E0` | `#198 DiabRun` | `#10511(unit)` (`NULL` -> `0`); `#10137(pSkill, 0)`; returns `1`. |
| `CltSt[42]` | `0x6FB06EE0` | `#206 Mosquito` | `0x6FADA0B0` + `#10392` target unit (`NULL` -> `0`); local stack seed `#10936` + `#10614(casterGUID + targetGUID)`; `count = max(1, calc1 + rand(calc2 - calc1))` (`calc1=4, calc2=7` -> `4..6`); stores **`Param1 = count`**, **`Param2 = target->dwUnitId`**, **`Param3 = target->dwUnitType`**. |
| `CltDo[46]` | `0x6FB06780` | `#159 MaggotEgg` | `unit->dwSeqSpeed (+0x3C) = 0` unconditionally (does not touch `bActionFrame +0x4E`); returns `1`. |
| `CltDo[47]` | `0x6FB06740` | `#162 MagottDown` | Byte-for-byte identical to `CltDo[52]` (`0x6FB06700`). |
| `CltDo[49]` | `0x6FB06B20` | `#166 Swarm Move` | If `#10397(pSkill) & 0x2`, calls `#10137(pSkill, 0)` and evaluates `calc2` (`+0x13C` = `19`); else evaluates `calc1` (`+0x138` = `11`); calls `#10542(unit, frame)` (`dwSeqFrame = (dwSeqFrame & 0xFF) + (frame << 8)`). |
| `CltDo[50]` | `0x6FB069E0` | `#167 Nest`, `#320 EvilHutSpawner` | Reads `x = Param2`, `y = Param3`; if `x == 0 || y == 0` returns `0`; zeroes `Param2 = 0`, `Param3 = 0`; `room = 0x6FAB1400(#10331(unit), x, y)` (`NULL` -> `0`); `#11073(room, x, y, pattern=1, mask=0x100)`. |
| `CltDo[52]` | `0x6FB06700` | `#176 Submerge` | `#10569(unit, &curFrame, &frameCount)` (`[+0x44] >> 8`, `[+0x48] >> 8`); `unit->bActionFrame (+0x4E) = 0` unconditionally; if `curFrame <= 0`, `unit->dwSeqSpeed (+0x3C) = 0`; returns `1`. |
| `CltDo[62]` | `0x6FB06C40` | `#206 Mosquito` | Reads `targetType = Param3` (`#10179`), `targetId = Param2` (`#10649`), looks up unit via `0x6FB54E20`. If `NULL`: sets `Param1 = 0`, returns `0`. Calls `D2Common.#11138(caster, target, 0)`: if `0`, returns `0` **without** clearing `Param1`. Computes `rem = Param1 - 1`: if `rem <= 0`, returns `0` **without** writing `Param1`. Otherwise writes `Param1 = rem`, calls `#10542(caster, Skills.txt Param1)` (`12`), and aligns `[caster+0x48] = ([caster+0x48] & ~0xFF) + 0x100`. |

## Key `D2Common` details (corrections over wave audit summaries)

- **`D2Common.#11086` (`0x6FD6A3D0`)**: `UNITS_GetSpawnedMonsterOrSkillSummonInfo`, NOT a free-coordinate search. For `bIsMonsterSpawn = 1` it reads `MonStats.txt` `spawn`, `spawnx`, `spawny`, `spawnmode` (e.g. `crownest1` `hcIdx=206` -> `(0, 3)`, `evilhut` `hcIdx=528` -> `(2, 5)`, `suckernest1` `hcIdx=334` -> `(-2, -2)`, `sarcophagus` `hcIdx=228` -> `(0, 2)`).
- **`D2Common.#10589` vs `#10509` in `CltSt[32]`**: `#10589` (`0x6FD80F80`) returns the unit's collision size (`MonStats2.SizeX`); `#10509` (`0x6FD9D840` -> `0x6FD9D140`) runs the spiral free-coordinate search with mask `0x1C09` and `nMaxDistance = 50`.
- **`D2Common.#10565` / `#11073` patterns**: pattern `1` applies `mask` to the 5-cell `+` cross and `COLLIDE_NO_PATH` (`0x1000`) to the center when `mask != 0`; pattern `5` applies `mask` to the 5-cell `+` cross only. `StateRemFunc[7]` (`0x6FB22290`) also uses pattern `1` for skill `0xA7` (`167`).
- **`CltSt[42]` / `CltDo[62]` parameter slots**: `Param2` (`+0x1C`) holds `target->dwUnitId` and `Param3` (`+0x20`) holds `target->dwUnitType` (not swapped). `CltDo[62]` only clears `Param1` when the target unit lookup returns `NULL`.
- **`D2UnitStrc` `+0x3C`**: `dwSeqSpeed` (initialized to `0x100` in `0x6FD8285A`); `UNITS_Animate` (`0x6FD82460`) adds `dwSeqSpeed` to `dwSeqFrame` (`+0x38`) and subtracts it from `dwFrameRemain` (`+0x48`), so zeroing `+0x3C` freezes sequence progression until a subsequent mode change runs `#10595`.
- **Monster `dwFlags` `0x0E` init (`0x6FAFD396..0x6FAFD3FA`)**: living monsters set `0x02` (`isSel`), `0x04` (`isAtt`), and `0x08` (`UNITFLAG_ISVALIDTARGET`) on `unit+0xC4` (`NpcMotionUnit.dwFlags`, mirrored to `ClientUnit.unitTargetFlags` so `ClientUnit.flags` continues to hold `pMonsterData->fTypeFlag`).
