# D2Client.dll v1.13c — Quest FX, Shake & 3D Trajectory Parity (Cluster E, `#2199`)

Ground-truth disassembly notes from `D2Client.dll`, `D2Common.dll`, `Fog.dll`, and retail MPQ tables
(`d2data.mpq` `string.tbl`, `Sounds.txt`, `MonStats.txt`, `Missiles.txt`) covering the 11 Cluster E
findings of issue `#2199`.

## 1. Endgame Countdown & Diablo Death Deferral (`0x6FB021A0`, `0x6FB02420`, `0x6FB02600`, `0x6FB02D90`)

- **`D2Client:0x6FB021A0`** (arm endgame countdown once):
  - Checks `durationSec (esi) <= 0` or `DWORD [0x6FBCC2E8] != 0`; if neither, calls `Fog.#10055`
    (`0x6FF6C9E0`, Unix epoch seconds from cached `time(NULL) + GetTickCount()/1000`) and stores
    `now + durationSec` into `DWORD [0x6FBCC2E8]`.
  - Called from `S2C 0x5D` (`0x6FACE407..0x6FACE42B`) with `max(1, s16)`.
  - `[0x6FBCC2E8]` has 7 xrefs in `D2Client.dll` (init `0x6FAF45BA`, reset `0x6FB021E8`,
    `0x6FB021A0` r/w, `0x6FB02420` w, `0x6FB02D90` r/r); reaching `0` stops drawing the banner and
    does **not** force a local client disconnect (the server closes the game).
  - Prior wave provenance: `QuestLogState.apply5D` once-only arming, `endgameCountdownDeadlineSec`,
    and `HudManager.syncEndgameQuestState113c` were introduced prior to base `501f3cc8`. Cluster E
    extracts `armEndgameCountdownOnce113c`, fixes the `CanGoToAct` sync typo in
    `session-event-processor.ts` (which passed `endgameCountdownDeadlineSec` into `countdownSec`),
    and wires the exact `0x6FB02D90` banner formatting.
- **`D2Client:0x6FB02420`** (SpecialQuestEvent `13`, Diablo killed):
  - Unconditionally calls `Fog.#10055()`, adds `0x5A` (`90` s, `0x6FB02425: add eax, 0x5a`), stores
    into `DWORD [0x6FBCC2E8]` (overwriting any existing shorter deadline), then clears
    `g_nAct4RedCountdown` (`[0x6FBA2130] = 0`, `0x6FB0242D`).
  - Wired via `QuestFxLight.onSpecialQuestEvent(13)` -> `ctx.armEndgameCountdown(90)` ->
    `QuestLogState.setEndgameCountdownUnconditional113c` and `syncHostEndgameQuestState113c`.
- **`D2Client:0x6FB02600`** (Diablo MonUMod-22 `mode == 0` death handler):
  - Stores `[pUnit+0x0C]` (`dwUnitId`, or `-1` if null) into `DWORD [0x6FBA2134]` (reset to `-1` at
    `0x6FAF457F` and `0x6FB021CC`). Spawns no missile and starts no screen shake.
  - Wired via `dispatchMonUniqueQuestComplete0x6FAD0FB0` (`bossSpec.bossKey === 'diablo'`) ->
    `QuestLogState.recordDiabloDeathUnitId113c(unit.id)`.
- **`D2Client:0x6FB02D90..0x6FB02EA4`** (countdown banner draw):
  - Reads `[0x6FBA2134]`, looks up the server monster in table `0x6FBBA808` (excluding client-only
    units with `flags & 0x200000`); if found with `mode != 0x0C` (`MONMODE_DEAD = 12`) and
    `deadline - 70 > now` (`0x6FB02E08: add edx, 0xffffffba; jg`), defers drawing.
  - Formats `d2data.mpq` `string.tbl[0x13E9]` (`5097`) = `"%d Seconds Until Game Ends"`
    (`resolveTblKey('string#5097', lang)` with verified fallback), using `D2Win.#10184` font `0x0D`
    (`fontingamechat`), `D2Win.#10150` color `0x09` (`yellow`), centered horizontally at `y = 0x177`
    (`375`).
  - `hud-world-sync.ts` tracks live Diablo `mode` transitions (`0 -> 12` or unit removal) and syncs
    `diabloDeathUnitId` / `diabloStillDying` into `HudManager.endgameQuestState113c` only on change.

## 2. Compelling Orb, Diablo Spawn & Horadric Staff (`0x6FB030D0`, `0x6FB033F0`, `0x6FB03450`)

- **`D2Client:0x6FB030D0`** (Compelling Orb `MonStats 366` / `0x16E` death show):
  - Resolves `Objects.txt 386` (`0x182`, Durance stairs) via IAT thunk `0x6FABC334` =
    `D2Common.#10754` (`0x6FD622B0`, room/near-room unit lookup; note the raw audit text referenced
    `#10617`).
  - Only when `stairs != NULL`, calls `StartSongOverride` (`0x6FAF5570`) with `ebx = 0`
    (`resumeBlock = false`), `Sounds.txt 4687` (`0x124F` `music_quest_compelling`), delay `0`,
    duration `0x15E` (`350` ticks at 25 Hz) **before** spawning missile `0x170` (`368` `orbmist`,
    `maxTicks = 400` from `Missiles.txt`).
  - After spawning `orbmist`, when `stairs != NULL` and `!mist.aborted`, calls IAT thunk
    `0x6FABC448` = `D2Common.#10637` (`0x6FDB9FB0`), writing `stairs.dwUnitId` into
    `[pMissileData+0x28]` (`TargetX` / `mist.cltCountdown`).
- **`D2Client:0x6FB033F0`** (SpecialQuestEvent `12`, Diablo spawns):
  - Sets `DWORD [0x6FBCC2E4] = 1` (Act 4 red tint). When player level is `0x6C` (`108`, Chaos
    Sanctuary), spawns `diablo appears` (`372`) and calls `0x6FB1A0C0(0xF3, 1)`
    (`0x6FB0343E..0x6FB03445`) to preload `MonStats.txt 243` (`diablo`).
- **`D2Client:0x6FB03450`** (SpecialQuestEvent `3`, Horadric Staff at orifice `Objects.txt 152`):
  - Calls `0x6FAF5570` (`0x6FB03487..0x6FB0349E`) with `ebx = 1` (`resumeBlock = true`),
    `Sounds.txt 4690` (`0x1252` `music_quest_horadric`), delay `0`, duration `0x2D5` (`725` ticks)
    **before** spawning `horadricstaff` (`338`) and attaching `Overlay.txt 181` (`light_jet`).
  - Calls `0x6FB1A0C0(0xD3, 1)` (`0x6FB03531..0x6FB03538`) to preload `MonStats.txt 211` (`duriel`).
  - `ClientWorld.reset()` clears pending `_monsterPreloadRequests`.
- **Preload sweep (`0x6FB1A0C0`, 12 callers in `D2Client.dll`)**:
  - `0x6FB03445` (`0xF3`, wired here), `0x6FB03538` (`0xD3`, wired here), `0x6FACE19F` (`0xD3` via
    `S2C 0x5D` `flags&1, q=13`, already wired), `0x6FB5D776` (`S2C 0xA4`, already wired); remaining
    8 are quest-state/level-load preload sites (`0x219..0x21B` Ancients at `0x6FACE028/34/40` and
    `0x6FAD4CA3/AF/BB`, plus `0xD3` at `0x6FACE068` and `0x6FAD4C73`).

## 3. Den of Evil Sunbeams (`0x6FB03550`)

- **`D2Client:0x6FB03550`** (`SpawnDenOfEvilLightsInRoom`):
  - Loops up to `25` attempts to spawn up to `3` `denofevillight` (`287`) missiles.
  - Draws `dx = RAND(roomSubW)` and `dy = RAND(roomSubH)` from `gpPlayer->pSeed` (`[gpPlayer+0x20/24]`,
    64-bit LCG multiplier `0x6AC690C5`) twice per attempt (`0x6FB035C8..0x6FB03647`), falling back
    to `_questFxSeed` only when no local player unit exists (`selfId === 0`). `missileSeed` remains
    on `_questFxSeed` so `selfPlayer.seed` advances strictly twice per attempt.
  - Tests sub-tile `(x, y)` via `D2Common.#10482` (`0x6FD9C9D0`, `COLLISION_CheckMask`) with mask
    `0x05` (`COLLIDE_WALL | COLLIDE_MISSILE_BARRIER`, `0x6FB03654..0x6FB03668`). Added
    `ClientWorld.checkCollisionMask0x6FD9C9D0(subX, subY, maskBits)` so missile-only `0x04` tiles
    are rejected without over-blocking on unrelated bits (e.g. `0x0008`, `0x0800`) when a raw
    collision mask checker is installed. Existing `isSubTileCollisionMaskBlocked` (used by sound
    LOS at mask `0x0002`) is left unchanged.

## 4. Camera Shake Sound Slew (`0x6FB3AFD0`)

- **`D2Client:0x6FB3AFD0`** (`UpdateScreenShake`):
  - When the visual shake is inactive or expired (`0x6FB3B003`), unconditionally invokes
    `0x6FB3AD30(0)` (`updateScreenShakeSound113c(0, false)`) to drive the `-6/frame` decay of
    `Sounds.txt 0x1C4` (`452`) until it reaches `0` and stops (no-op when no shake loop is active).
  - When active (`0x6FB3B0A7..0x6FB3B0AE`), passes raw `amp` (`ebx`, including `0` during ramp-up)
    to `0x6FB3AD30`; removed the synthetic `soundAmp = 1` ramp-up override that prevented an
    existing shake loop from decaying toward `0` while a new shake's ramp-up amplitude was still `0`.
  - Prior wave provenance: the `-6/frame` decay helper (`updateScreenShakeSound113c`) was added
    prior to base `501f3cc8` (`00bb18e3`).

## 5. 3D Trajectory Helpers & Rendering (`0x6FB77C80`, `0x6FB77E30`, `0x6FB77F40`)

- **`D2Client:0x6FB77C80..0x6FB77CF3`** (ballistic lob initialization):
  - Added in-place `initBallisticLobTraj3d113c(traj, frames, height)` in `missile-lob-113c.ts`:
    clamps/truncates `n = max(1, trunc(frames) | 0)`, sets flag `0x02` (`ballisticCountdown = true`,
    `ballisticFrames = n`), zeroes `x, y, vx, vy`, sets `z = (trunc(height) | 0) << 11`, preserves
    any non-zero caller `az` (defaulting to `-0x1000` only when `az == 0`), preserves unrelated
    fields/flags (`bounce`, `bouncesRemaining`, `restitutionPct`, `ax`, `ay`, targets), and computes
    32-bit truncating `vz = (((-z - (((Math.imul(Math.imul(n, n), effAz)) / 2) | 0)) | 0) / n) | 0`.
  - `lobTraj3d` delegates to `createZeroTraj3d113c()` + `initBallisticLobTraj3d113c`.
  - Audited all 5 callers of `0x6FB77C80` in `D2Client.dll`: `0x6FB60D70` (cold explosion shard),
    `0x6FB635EF` (`spawnMissileByKey`, now accepts optional `lobAz`), `0x6FB65B45` (Molten Boulder
    bounce in `world-missile-stepper.ts`, now sets `bounce`/`bouncesRemaining`/`restitutionPct`
    before calling `initBallisticLobTraj3d113c`), `0x6FB6A7B1` (Izual lightning), and `0x6FB7668A`
    (Leap / Leap Attack).
- **`D2Client:0x6FB77E30`** (`UNIT_Set3DPosition`):
  - Added `createZeroTraj3d113c` (`0x6FB77B00`) and `setTraj3dPosition113c(t, x, y, z)` writing
    `x = (x | 0) << 11`, `y = (y | 0) << 11`, `z = (z | 0) << 11` without disturbing velocity,
    acceleration, targets, flags, or cached screen offsets (no-op on null/undefined).
  - Wired `initClientMonsterSpecialTrajectory0x6FB570C0` (`monster-overlays-113c.ts`) to populate
    `unit.traj3d` alongside the legacy `unit.trajectory3d` record for `boneprison1..4` (`340..343`:
    `(-32,-32)`, `(-32,+32)`, `(+32,+32)`, `(+32,-32)` with precomputed projected screen offsets),
    `izualghost` (`406`: `z = -55`, `vz = 0x800`, `targetZ = 0x32`, `rising = true`), and `tyrael3`
    (`521`: `z = 300`, `vz = -0x1000`, `targetZ = 5`, `rising = false`), without modifying
    `unit.flags` (`#2215`).
  - Unified `Imp Teleport` (`0x6FB75050`, `world-skill-missiles.ts`) and `ExplosionMissile` copy
    (`0x6FB61635`, `world-missile-stepper.ts`) onto `createZeroTraj3d113c` + `setTraj3dPosition113c`.
  - Stepped active non-missile `unit.traj3d` in `stepDiscreteSimulationTickImpl` (`0x6FADB2A5`),
    skipping active Leap / Leap Attack casts (`skills 132 / 143`) so their dedicated skill-block
    step is not doubled, and keeping `unit.trajectory3d` synced when present.
- **`D2Client:0x6FB77F20` / `0x6FB77F40` / `0x6FB77F60`** (cached screen-offset accessors):
  - `0x6FB77F20` returns `[traj+0x3C]` (`screenOffsetZ = -(z >> 11)`), `0x6FB77F40` returns
    `[traj+0x38]` (`screenOffsetY`), and `0x6FB77F60` returns `[traj+0x34]` (`screenOffsetX`),
    each returning `0` on null `pUnit`/`pGfx`/`pTraj`.
  - Added `getTraj3dScreenZ113c`, `getTraj3dScreenY113c`, `getTraj3dScreenX113c`, and
    `resolveTraj3dRenderOffset113c` in `quest-fx-horadric-113c.ts`.
  - `session-render-builder.ts` emits `trajScreenOffsetX/Y` for all unit kinds (self player,
    missiles excluding meteor 3D keys, monsters, remote players, and objects).
  - `unit-drawables.ts` applies `trajScreenOffsetX/Y` (when `!attachedActive`) to
    `SceneUnitDrawable.worldX/worldY` and all 5 unit overlay emission sites while keeping
    `sortY: worldY` un-offset; because `world-renderer.ts` derives sprite, shadow, and culling
    coordinates directly from `unit.worldX/worldY`, no double-offset occurs and `world-renderer.ts`
    remains untouched.
  - `ClientUnit.getHitBox()` shifts `left` by `screenOffsetX` and `top` by
    `screenOffsetY + screenOffsetZ` when `traj3d` is present (`0x6FB5687B..0x6FB568B5`), leaving
    `width` and `height` unchanged.
