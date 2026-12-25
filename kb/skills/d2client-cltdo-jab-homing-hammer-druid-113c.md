# D2Client v1.13c — CltDo[16] Jab, CltDo[18] Homing, CltDo[35] Blessed Hammer, and CltDo[67..69] Druid Elemental

Disassembly verified directly against `D2Client.dll`, `D2Common.dll`, `Fog.dll`, and `Patch_D2.mpq` (`Skills.txt`, `Missiles.txt`, `MonStats.txt`).

## 1. `SkillCltDoFunc[16]` — `#10 Jab` (`D2Client:0x6FAC4F40`)
- Player (`0x6FACC22F..0x6FACC258`) and monster (`0x6FAFF36B..0x6FAFF3A3`) animation tick dispatchers call `0x6FB53000` -> `SKILLS_ClientDo` (`0x6FB52C90`) on every frame whose `bActionFlag` (`[unit+0x4E]`) is `1`, `2`, or `3` while `(dwFlags & 0x40) == 0` (plus `4` for monsters).
- `0x6FAC4F43`: `cmp byte ptr [esi+0x4e], 0x3; jne 0x6fac4fb8` — returns `1` immediately with no sound on any `flag !== 3`, and never sets `dwFlags |= 0x40` so it runs on every thrust event in the sequence.
- When `flag === 3`: validates `skillId`, then plays `SkillsTxt+0x102` (`dosound a` = `286` `weapon_1ht_1`) for players (`[esi] == 0`, `0x6FAC4F76`) or `SkillsTxt+0x104` (`dosound b` = `292` `weapon_2ht_1`) for monsters (`[esi] == 1`, `0x6FAC4F97`) via `0x6FB38A70`. Other unit types play nothing.
- `Skills.txt` row 10 has empty `dosound` and `weaponsnd`; `0x6FAD461C[18] = 6` skips `0x6FAD42B0` weapon swing sounds for `PLRMODE_SEQUENCE` (`18`).
- `PLAYER_SEQUENCES_113C[1]` `event === 3` frames: `1ht` -> `[1, 7, 13]` (len 18), `2ht` -> `[1, 8, 15]` (len 21), `hth` -> none (len 13).
- Monster `Jab` sequences (`monseq.txt`): `seq_durieljab` (`211`/`708`) -> `[1, 7]`; `seq_scarabjab`, `seq_act2guardjab`, `seq_crlancerjab` -> none.
- Only `#10 Jab` uses `cltDoFunc = 16` across all 357 skills. The only other `cmp byte [reg+0x4e], 3` in `D2Client.dll` is `CltDo[37]` (`0x6FADB75B`, `#107 Charge` / `#352 SerpentCharge`), which calls `0x6FAD42B0` and returns `0`.

## 2. `SkillCltDoFunc[18]` — `#22 Guided Arrow`, `#93 Bone Spirit`, `#211 MonBoneSpirit` (`D2Client:0x6FAC5C40`)
- `0x6FAC5C80`: `or dword ptr [esi+0xc4], 0x40` (`UNITFLAG_SKSRVDOFUNC`).
- `0x6FAC5C94`: resolves `(tx, ty)` via `0x6FB51340`; `0x6FAC5CC9`: resolves explicit target `pTarget` via `0x6FB55F70` (no dead check here; `MissCltDo[7]` `0x6FB62EB0` validates liveness/hostility per tick).
- `0x6FAC5CF6..0x6FAC5D28`: calls `0x6FB630F0` with `flags = 0x20` when `pTarget != NULL`, or `flags = 0x420` when `pTarget == NULL`.
  - When `pTarget != NULL && pTarget != pOwner` and shares the same integer sub-tile (`0x6FB63330..0x6FB63375`), `0x6FB630F0` clears the missile path's target and aims via `0x6FB50B30`, while `0x6FAC5D1E` / `0x6FAC5D3C` still test the original non-NULL `pTarget` (`flags = 0x20`, `TargetX = 1`).
  - Flag `0x400` (`0x6FB6359C..0x6FB635D5`): calls `D2Common.#10080` (`0x6FDCF5E0`, octagonal distance, clamped `0 -> 1`), computes `frames = trunc((dist << 16) / (dwVelocity << 4))` when `dwVelocity > 0`, and writes remaining/total frames (`#10970`/`#10558`) without altering velocity.
- If `0x6FB630F0` returns `NULL` (`0x6FAC5D31`), skips `#10637`/`#10019` and returns `1`.
- `0x6FAC5D3C..0x6FAC5D47`: `D2Common.#10637(m, pTarget ? 1 : 2)` (`TargetX`).
- `0x6FAC5D4C..0x6FAC5D72`: `D2Common.#10019(m, ((s16)(ty - cy) << 16) + (s16)(tx - cx))` (`TargetY`). Uses `movsx; shl 16; add` (not `or`), so a negative `dx` subtracts `1` from the upper 16-bit word; `0x6FB603B0`/`0x6FB603DB` unpacks via `shr 16; movsx` and `movsx di`.

## 3. `SkillCltDoFunc[35]` — `#112 Blessed Hammer` (`D2Client:0x6FADBE30`)
- `0x6FADBE93`: `or dword ptr [ebx+0xc4], 0x40`; `0x6FADBEA4`: `0x6FB51340`; `0x6FADBEDA..0x6FADBEFA`: creates `blessedhammer` (`#92`, `Range=120`, `Vel=18`, `MaxVel=30`, `Accel=250`) with `flags = 0x20`. Returns `0` if creation fails.
- `0x6FADBF0C..0x6FADBF18`: calls `D2Common.#10647(pPath, 0x0E)` (`PATHTYPE_BLESSEDHAMMER`) and `D2Common.#10334(pPath, pMissile, 0)` -> `0x6FD857B1` -> `PATH_ComputePathBlessedHammer` (`D2Common:0x6FDB6920`).
- `0x6FDB6920` (cursor-angle independent): starting at center precision `(floor(x) << 16) + 0x8000`, loops until `0x4D` (77) distinct 16-bit sub-tile waypoints are emitted, incrementing `radius += 0x2580` and `angle += 0x10` (512 units/turn) and evaluating `orig + trunc(FogCos/FogSin(angle) * f32(radius))` (`Fog.dll #10083` / `#10084`, table `0x6FF7F470`).
- Stepping (`D2Common:0x6FD5E2D9` -> `0x6FD5CEB0` accel -> `0x6FD5D0A0` single-waypoint clamp -> `0x6FD5DC80` `PATH_Stop` on completion) applies to both `0x0A` and `0x0E`.
- Sweep: the only other `D2Client.dll` caller of `#10647(pPath, 0x0E)` is `MissCltDo[57]` (`0x6FB66F60`, `#553 blade shield attachment` -> `#552 blade shield missile` at `0x6FB6705C`).

## 4. `SkillCltDoFunc[67..69]` & Shared Helper `D2Client:0x6FB79A50`
- Wrappers validate `skillId` & `cltmissilea` (`0x6FAF0550`), OR `UNITFLAG_SKSRVDOFUNC` (`0x40`), evaluate `SkillsTxt.calc1` (`+0x138`) via `D2Common.#10786` (return `0` if `<= 0`), and call `0x6FB79A50(caster, count, missileId, skillId, slvl, animSpeed256, bCenter, bRandomDir)`:
  - `CltDo[67]` (`0x6FB79E30`, `#225 Firestorm`, `calc1 = ln12 = 3`, `firestormmaker` `Range=40`): `animSpeed=0x200`, `bCenter=1`, `bRandomDir=0`.
  - `CltDo[68]` (`0x6FB79D80`, `#240 Twister`, `calc1 = par1 = 3`, `twister` `Range=50`): `animSpeed=0x100`, `bCenter=0`, `bRandomDir=1`.
  - `CltDo[69]` (`0x6FB79CD0`, `#245 Tornado`, `calc1 = 1`, `tornado` `Range=75`): `animSpeed=0x200`, `bCenter=0`, `bRandomDir=1`.
- Note: parameter 7 is `bRandomDir` (not wall collision): it sets `flags = 0x2021` (bit `0x2000` rolls random 64-way initial direction at `0x6FB63570`) and calls `D2Common.#10520(pPath, 0)` (`0x6FD846F0`, sets `dwPathFlags |= 0x40` to lock `bDirection`).
- When `bCenter = 1` (`0x6FB79A84`), decrements `count` and spawns 1 straight center missile via `0x6FB515C0` -> `0x6FB60450` (`flags = 0x20`, no `0x6FB23B60`, returns `NULL` if `tx == 0 || ty == 0`), then spawns `count - 1` weaving missiles all aimed at the exact same `(tx, ty)` with `0x6FB23B60` (`i = 0..remaining-1`, clamping range `<= 0x4D = 77`, `PATHTYPE_CHARGEDBOLT` `0x0A`, `lowSeed = (#10983(pPath) & 0xFFFF) + i`, `hiSeed = 0x29A`).
- All spawned missiles receive `D2Common.#10441(missile, animSpeed256)` (`0x6FD80B40`, `wAnimSpeed` clamped to `[0, 0x7FFF]`; TS `animSpeed = animSpeed256 / 16`).
