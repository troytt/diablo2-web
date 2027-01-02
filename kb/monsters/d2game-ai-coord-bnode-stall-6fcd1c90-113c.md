# `D2Game:0x6FCD1C90` (`AI_FindNearestPlayerOrAlly`) Shared Pack `pCoordNode->bNode` Toggle & `AI_Stall(25)` Guard (v1.13c)

## Binary Evidence (`D2Game.dll` v1.13c)

- **`AI_FindNearestPlayerOrAlly` (`D2Game:0x6FCD1C90`)**:
  - `0x6FCD1E70..0x6FCD1ED8`: When `pAiGen->wFlags & 0x40 == 0` and `DUNGEON_CheckLOSDraw(pRoom) == 0`:
    - `losCheck = ((pAiGen->wFlags >> 3) & 1) == 0 ? 1 : 0`.
    - For `UNIT_MONSTER`, loads `pCoordNode = pMonData->+0x50` (`D2RoomCoordListStrc*`).
    - When `losCheck != 0 && pCoordNode != 0`: reads `savedCacheVal = u32[pCoordNode + 0x24]` (`[esp+0x34]`) and sets `losCheck = (savedCacheVal == 0) ? 1 : 0`. Thus if an earlier pack member sharing `pCoordNode` already acquired a target and set `bNode = 1`, the next pack member skips the `0x04` LOS raycast on this tick.
  - `0x6FCD20C5..0x6FCD20EE`: Executed **only** when a non-null `pTarget` (`esi != 0`) is acquired and `UNIT_GetAlignment(pMonster) != 2`:
    - `or byte ptr [ebp+0x08], 0x08` (`pAiGen->wFlags |= 0x08`).
    - When `pCoordNode != 0`: writes `u32[pCoordNode + 0x24] = (savedCacheVal == 0) ? 1 : 0` (toggling `0 -> 1` on the first pack member and `1 -> 0` on the second).
  - `0x6FCD1FE9..0x6FCD2002`: Executed when `pTarget == 0`: does **not** touch `pAiGen->wFlags` or `pCoordNode + 0x24`; writes closest raw pre-LOS player distance (`[esp+0x30]`) into `*pOutDistance`.
- **`AI_GeneralFindTargetOrThrottle` (`D2Game:0x6FD13220`)**:
  - `0x6FD13309..0x6FD13347`: When `0x6FCD1C90` returns `0`, stalls for `25` (`minDist >= 35`), `10` (`minDist < 25`), or `minDist - 10` (`25 <= minDist < 35`).
- **`MONAI_PutridDefilerThink` (`D2Game:0x6FCC7290`)**:
  - `0x6FCC73EF..0x6FCC73F3`: Even when `pTarget != 0`, if `!bInMelee`, no impregnatable monster is within `0x19` (`25`), and `dist >= aip1` (`15`), the thinker itself calls `AI_Stall(pGame, pUnit, 0x19)` (`25` frames) without touching `pSeed` or changing `MONMODE_NEUTRAL (1)`.

## Kernel Fix (`src/server/game/replay-kernel-113c.ts`)

`fixMonsterNoTargetStallDelay113c` previously attempted to detect legacy no-target `+25` stalls by restoring only `pAiGen->wFlags = pre.wFlagsBefore` and re-probing `AI_FindNearestPlayerOrAlly113c`. When two same-pack monsters (e.g. `549:putriddefiler4` units `251` and `252` in Worldstone Keep Level 3 `L130`) ran on the same frame:

1. Unit `251` had clear LOS to the player, acquired the target, set `wFlags |= 0x08`, set shared `pCoordNode+0x24 = 1`, and called `AI_Stall(25)`.
2. Unit `252` (blocked by a wall) ran immediately after, observed `pCoordNode+0x24 == 1` (`losCheck = 0`), legitimately acquired the player, set `wFlags |= 0x08`, toggled `pCoordNode+0x24` back to `0`, and ran `MONAI_PutridDefilerThink` (`AI_Stall(25)` -> `F8066 + 25 = F8091`).
3. `fixMonsterNoTargetStallDelay113c` then restored `wFlags = 0` without restoring `pCoordNode+0x24 = 1`, got a false-negative `pTarget = 0` from the re-probe, and overwrote `AI_Stall(25)` with `AI_Stall(31 - 10 = 21)` (`F8087`), causing a 4-frame early `S2C 0x68` divergence.

**Fix**:
1. `snapshotMonsterAiPreState113c` snapshots `bNodeBefore = u32[pCoordNode + 0x24]` alongside `wFlagsBefore`.
2. `fixMonsterNoTargetStallDelay113c` immediately returns when `(curWFlags & 0x08) !== 0 && (pre.wFlagsBefore & 0x08) === 0` (proving `0x6FCD20D4..0x6FCD20D8` acquired a target on this tick), and restores `pCoordNode+0x24 = pre.bNodeBefore` around any remaining re-probe.
