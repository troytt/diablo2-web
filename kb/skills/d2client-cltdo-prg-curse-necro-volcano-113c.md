# D2Client.dll v1.13c — S2C 0xA3 Dispatch, Martial Arts Scatter/Meteor, Curses, Necromancer & Volcano (Wave C3d Cluster F)

Verified directly against v1.13c `D2Client.dll` (image base `0x6FAB0000`), `D2Common.dll`, `Skills.txt`, and `Missiles.txt`.

## S2C `0xA3` Dispatchers (`0x6FB5EFB0`)

- **Non-progressive `0x6FB51B10`**:
  - Saves `[caster+0x28]` (`0x6FB51B52`), target coords (`0x6FB51340` at `0x6FB51B66`), and synced target unit (`0x6FADA0B0` + `D2Common.#10392` at `0x6FB51B71..0x6FB51BA2`).
  - If `target != NULL`: sets path target unit (`#11129`) and writes `[caster+0x28] = flag & 0xff` (`0x6FB51BB5..0x6FB51BC2`).
  - Else if `x != 0 && y != 0`: sets path target `(x, y)` (`#10286`, clearing target unit) and writes `[caster+0x28] = flag & 0xff` (`0x6FB51BD7..0x6FB51BE7`).
  - Else if `x != 0 && y == 0`: leaves path target unchanged and falls through to `0x6FB51BEA`.
  - Else (`target == NULL && x == 0`): jumps directly to `0x6FB51BF5` leaving path target and `[caster+0x28]` untouched.
  - At `0x6FB51BEA..0x6FB51BF2`: if `x != 0 && y == 0`, overwrites `[caster+0x28] = x` (full 32-bit value, e.g. Volcano RNG seed).
  - Calls `SkillCltDoFunc[cltprgfunc1](caster, skillId, level)`; on non-zero return runs `dosound` (caster), `tgtsound` (`0x6FB55F70`), and `tgtoverlay` (`0x6FB55F70`, `0x6FB1B300(..., 2)`). Restores target unit, target coords, and `[caster+0x28]` afterward (`0x6FB51CA5..0x6FB51CE1`).
- **Progressive `0x6FB52950`** (`#254/#259/#265/#269/#274/#280`):
  - Requires valid `aurastate` (`+0x80`) and `aurastat1` (`+0x54`).
  - If `D2Common.#10871(caster, aurastate)` returns `NULL` (`0x6FB529D0..0x6FB52A21`), allocates/attaches a state statlist (`#11013`/`#10785`/`#10807`) and writes `aurastat1 = flag` (`#10188`); when already present (`0x6FB529DB`), skips `#10188` unless `prgstack` runs.
  - Saves target and `[caster+0x28]`; swaps target unit or non-zero `(x, y)`; writes `[caster+0x28] = x` **only** when `x != 0 && y == 0` (`0x6FB52A70..0x6FB52A8A`, never `flag`).
  - With `prgstack` (`0x6FB52A97`): for `i = 0 .. charge - 2` where `cltprgfunc[i] != 0`, sets `aurastat1 = i + 1` and invokes `cltprgfunc[i]`, then sets `aurastat1 = charge` (`0x6FB52AF4..0x6FB52B02`).
  - Null final slot sets `caster.flags |= 0x40` (`0x6FB52C3A`) and skips the tail.
  - Finisher cast start (`0x6FB51CF0`) does **not** release charges or strip states `122..127`; releases run strictly on S2C `0xA3` and state removal on S2C `0xA9`.

## Martial Arts Release & Disk Scatter

- **`CltDo[14]` (`0x6FAF0880`, `#280 Royal Strike` tier 1)**: resolves `cltmissilea` (`royalstrikemeteorcenter` `#564`) via `0x6FAF0550`, resolves coords via `0x6FB51340`, calls `0x6FB51540` (`x != 0 && y != 0 && D2Common.#10769(cx, cy, tx, ty) <= 0x2710` -> `0x6FB5FF10` stationary `dwFlags = 1` with `nSkillLevel = slvl`), and returns `1` unconditionally even when `0x6FB51540` returns `NULL` (`0x6FAF08F6`).
- **Disk scatter (`0x6FAF1100`, called solely by `CltDo[9]` `0x6FAF1780` at `0x6FAF1878` with `edx = targetX`)**: seeds a local `D2SeedStrc` via `D2Common.#10614(&seed, targetX)` (`hi = 0x29A`, never advancing `caster.seed`), performs `nRange^2` trials of `dx = nRange - RAND(2*nRange)`, `dy = nRange - RAND(2*nRange)`, keeps `dx^2 + dy^2 <= nRange^2`, checks `0x6FAB1400(pRoom, tx+dx, ty+dy) != NULL` (`0x6FAF124E`), and spawns stationary (`dwFlags = 1`) missiles (`#259` `Param1=4, Param2=4`; `#274` `Param1=6, Param2=3`).

## Curses, Necromancer & Boss/Druid

- **`CltSt[18]` (`0x6FB785C0`, all 13 curses `#66/#71/#72/#76/#77/#81/#82/#86/#87/#91/#212/#309/#310`)**: reads `Skills.txt cltmissilec` (`+0xEE`, `cursecast` `#147`, `Vel = 3`, `Range = 20`) and calls `0x6FB515C0` -> `0x6FB60450` (`dwFlags = 0x20`) aiming from caster toward `0x6FB51340(tx, ty)` when both integer coords are non-zero. Returns `1` for any valid skill row.
- **`CltDo[30]` (`0x6FB78B40`, all 13 curses)**: sets `caster.flags |= 0x40`, spawns `cursecenter` (`0xBF = 191`, `Light = 0`) stationary (`dwFlags = 1`), calls `0x6FB55420` (free prior light), unconditionally calls `0x6FB58C20(pMissile, type=1, radius=1, intensity=255, R=255, G=0, B=0)` (no light-quality gate unlike `0x6FB63647`), sets target radius `min(max(aurarangecalc - 3, 2), 18)` via `0x6FB58BE0`, and stores `pLight` at `[pMissile+0x64]`. Sibling `CltDo[8]` (`0x6FAF1290`, `#273 Mind Blast`) does **not** allocate a dynamic light.
- **`CltSt[19]` (`0x6FB78F50` -> `0x6FB78980`, `#67 Teeth`, `#84 Bone Spear`)**: computes `d = max(1, D2Common.#10080(caster, tx, ty))`, spawns `cltmissilec` (`bonecast` `#218`) at `(cx + trunc(2*dx/d), cy + trunc(2*dy/d))` with `dwFlags = 3` and relative target `(5*dx, 5*dy)` (`0x6FB78AED..0x6FB78AFB`), and sets missile direction via `D2Common.#10192` + `#10425` (`0x6FB78B1F..0x6FB78B29`).
- **`CltDo[31]` (`0x6FB788A0`, `#70 Raise Skeleton`, `#80 Raise Skeletal Mage`)**: requires active skill (`#10511`, else returns `0`), reads snapshotted `(Param1, Param2)` (`#10980`/`#10649`), spawns **only one** `cltmissilea` (`corpseexplosion` `#115`, `dwFlags = 0x2001`) at `(Param1, Param2)` (zero missiles when both are `0`, since `0x6FB630F0` drops `(0, 0)`), clears `Param1`/`Param2` to `0` (`#10243`/`#10554`), and returns `1`. Does not scan nearby corpses, add `STATE_CORPSE_NODRAW` (`104`), or spawn extra `bigblood1`/`bigblood2` missiles.
- **`CltDo[33]` (`0x6FB78C90` -> `0x6FB78710`, `#83 Poison Explosion`)**: reads snapshotted `Param1..3` (`x, y, monClassId`), validates `0 <= monClassId < numMonStats` and `x != 0 && y != 0`, sets `caster.flags |= 0x40`, spawns `cltmissilea` (`poisoncorpseexplosion`, `dwFlags = 0x2001`), spawns `cltmissilec` (`greenlightmissile` `#152`, `Range = 10, LevRange = 10`) with hardcoded **`skillLevel = 2`** (`0x6FB78816` -> `30` frames), spawns the 8-point `poisonexplosioncloud` ring via `0x6FB66BC0(step=2)`, and when `0x6FB55F70(caster) == NULL` plays `tgtsound` (`2458`) directly on the `poisoncorpseexplosion` missile (`0x6FB78852..0x6FB78877`).
- **`CltDo[82]` (`0x6FB745C0`, `#285 Baal Corpse Explode`)**: radius = `slvl <= 0 ? 0 : Param5 + (slvl - 1) * Param6` (`0x6FB745F9..0x6FB74614`, `40` in vanilla). Iterates monsters via `D2Common.#10591`/`#10052` (`flags = 0x3002`: `unitType == 1`, `mode == 12`, integer `dx^2 + dy^2 <= r^2`; note `0x6FD624E0` does not test `udead` states, while the TS client retains `hasUdeadState113c` + `corpseSuppressed` / state `104` to avoid re-exploding unpurged throne corpses). Spawns `baalcorpseexplodedelay` (`0x24B = 587`, `dwFlags = 1`) and sets both `totalFrames` (`#10558`) and `remainingFrames` (`#10970`) to `baseRange (#10534, 10) + RAND(20) - 10` (`0..19`, modulus `0x14 = 20`, `0x6FB747DD..0x6FB747F5`; 0-tick expires immediately on `0x6FB618D9..0x6FB618E9`).
- **`CltDo[91]` (`0x6FB794E0`, `#244 Volcano`, `cltdofunc` blank, `cltprgfunc1 = 91`)**: runs strictly via S2C `0xA3` (0 missiles on Do). Spawns `cltmissilea` (`volcano overlay fire`) then `cltmissileb` (`volcano`) stationary (`dwFlags = 1`) at target XY, then writes `MISSILE_SetTargetX(volcano, [caster+0x28])` via `D2Common.#10637` (`0x6FB795CC..0x6FB795D1`).
