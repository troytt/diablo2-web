# D2Game.dll 1.13c Amazon Passive Dodge (13) / Avoid (18) / Evade (29), `PLRMODE_SPECIAL1` (`mode=13`), and S2C Sync

Authoritative reverse-engineering reference for Diablo II: Lord of Destruction v1.13c (`D2Game.dll` image base `0x6FC20000`, `D2Common.dll` image base `0x6FD50000`), compiled `Skills.bin` (357 rows, stride `0x23C`), `Missiles.bin` (684 rows, stride `0x1A4`), `AnimData.d2`, and `Patch_D2.mpq` `.txt` tables (`Skills.txt`, `Missiles.txt`, `MonStats.txt`, `States.txt`) under `samples/d2/`.

---

## 1. Avoidance & Shield Block Rolls

### 1.1 `D2Game:0x6FCFB030` (`SUNITDMG_RollDodgeAvoidEvadeBlock`)

Arguments: `eax = pDefender`, `edi = pAttacker`, `[esp+4] = bRanged`.

1. **Moving-unit Evade check**:
   - `UNIT_PLAYER` (`dwUnitType == 0`) with `dwAnimMode` in `{2 (WALK), 3 (RUN)}`: queries `STAT_PASSIVE_EVADE (0x154 = 340)`. If `> 0`, rolls `pDefender->tSeed % 100`. Both the moving-player (`0x6FCFB087`) and moving non-player (`0x6FCFB1BE`) Evade branches inline the `pAttacker != NULL` assertion (`line 0xA2A`) directly at `0x6FCFB1C6`, whereas Weapon Block (`0x6FCFB0EF`), Dodge (`0x6FCFB130`), and Avoid (`0x6FCFB167`) assert via `0x6FCFF780`. Returns `0x08` if `roll < evade`, else `0`. Weapon Block, Dodge, and Avoid are **not** checked while moving.
   - Non-player (`dwUnitType != 0`) with `dwAnimMode` in `{2 (WL), 15 (RN)}`: identical `STAT_PASSIVE_EVADE (340)` check (`0x6FCFB185`), returning `0x08` or `0`.
2. **Weapon Block check** (`0x6FCFB0B9`):
   - Calls `0x6FCFA540(pDefender)`, scanning up to `0x20` extended `STAT_PASSIVE_WEAPONBLOCK (0x15C = 348)` stats matching `BODYLOC_RARM (4)` or `BODYLOC_LARM (5)` item types via `D2Common!#10744`, taking the maximum value.
   - If `> 0` and `D2Common!#10431` (`0x6FD941E0`, `COMPOSIT_GetUnitWeaponClassCode`) outputs `0x0D` (`13`, dual-claw `HT2`), rolls `pDefender->tSeed % 100`; returns `0x10` if `roll < wb`.
3. **Stationary Dodge / Avoid check**:
   - If `bRanged == 0`: queries `STAT_PASSIVE_DODGE (0x152 = 338)`; if `> 0` and `roll < dodge`, returns `0x04`.
   - If `bRanged != 0`: queries `STAT_PASSIVE_AVOID (0x153 = 339)`; if `> 0` and `roll < avoid`, returns `0x02`.
4. Otherwise returns `0`. No RNG draw occurs when the queried stat is `<= 0`.

Exact callers (4): `0x6FCC10F0` (`bRanged = 1`), `0x6FCFB79F`, `0x6FCFB7C1`, `0x6FCFB845`.

### 1.2 `D2Game:0x6FCFB790` (Shield Block Before Passive Avoidance)

Arguments: `eax = bHasPhysDmg`, `ecx = pAttacker`, `esi = pDefender`, `[esp+4] = pGame`, `[esp+8] = bRanged`.

1. If `bHasPhysDmg == 0`: immediately delegates to `0x6FCFB030(pDefender, pAttacker, bRanged)` (no shield block roll).
2. Computes `blockChance = D2Common!#10212(pDefender, pGame->bExpansion [+0x70])`. If `blockChance <= 0`: delegates to `0x6FCFB030(...)`.
3. For players where `D2Common!#10143(pDefender) != 0` and `dwAnimMode != 2`: divides `blockChance = trunc(blockChance / 3)`.
4. Rolls `pDefender->tSeed % 100` (asserting `pAttacker != NULL` at `0x6FCFB819`). Returns `0x01` if `roll < blockChance`.
5. Otherwise delegates to `0x6FCFB030(pDefender, pAttacker, bRanged)`.

Shield block always executes **before** passive avoidance (`0x6FCFB030`). Every early exit with no shield / zero block chance and every missed shield roll falls through to `0x6FCFB030`.

Exact callers (2): `0x6FC5AF04` (missile `0x6FC5AE10`, `bRanged = 1`) and `0x6FCFE660` (melee `0x6FCFE5A0`, `bRanged = 0`).

### 1.3 `wResultFlags` Mapping Across All Avoidance Callers

| Return bit (`0x6FCFB030` / `0x6FCFB790`) | Meaning | Melee `0x6FCFE665` | Missile `0x6FC5AF3E` (`GetHit \|\| KB > 0`) | Missile `0x6FC5AF09` (`GetHit == 0 && KB == 0`) | Radial Skill `0x6FCC10F5` |
|---|---|---|---|---|---|
| `0x01` | Shield Block | `\|= 0x0010`, `&= ~1` | `\|= 0x0010`, `&= ~1` | `\|= 0x4000`, `&= ~1` | `\|= 0x0010`, `&= ~1` |
| `0x02` | Avoid (`339`) | `\|= 0x0100`, `&= ~1` | `\|= 0x0100`, `&= ~1` | `\|= 0x4000`, `&= ~1` | `\|= 0x0100`, `&= ~1` |
| `0x04` | Dodge (`338`) | `\|= 0x0080`, `&= ~1` | *(n/a, `bRanged = 1`)* | `\|= 0x4000`, `&= ~1` | `\|= 0x0080`, `&= ~1` |
| `0x08` | Evade (`340`) | **none**, `&= ~1` | **`\|= 0x0200`**, `&= ~1` | `\|= 0x4000`, `&= ~1` | **none**, `&= ~1` |
| `0x10` | Weapon Block (`348`) | `\|= 0x8000`, `&= ~1` | `\|= 0x0010`, `&= ~1` | `\|= 0x4000`, `&= ~1` | `\|= 0x8000`, `&= ~1` |

Only missile damage (`0x6FC5AF42`) sets `RESULTFLAG_EVADE` (`0x0200`). Melee (`0x6FCFE665`) and radial skill (`0x6FCC10F5`) clear `RESULTFLAG_HIT` (`0x0001`) on `0x08` without setting `0x0200` or `0x0010`.

---

## 2. Post-Damage Execution (`D2Game:0x6FCFCF20`, `SUNITDMG_ExecuteEvents`)

After the town check (`D2Common!#10057`), `dwHitClass` update on `0x01`, and `STATE_UNINTERRUPTABLE (0x36 = 54)` short-circuit (`0x6FCFCFAD`):

### 2.1 `UNIT_PLAYER` (`0x6FCFD1CE..0x6FCFD442`)

1. **Dodge (`0x0080`) / Avoid (`0x0100`)** (`0x6FCFD1CE..0x6FCFD26A`, unconditional return on all paths — never falls through to Block/Death/GetHit):
   - Selects `stateId = 0x41 (65)` for `0x0080`, or `0x42 (66)` for `0x0100`.
   - `pStatList = D2Common!#10871(pDefender, stateId)`; return if `NULL`.
   - `nSkillId = D2Common!#10680(pStatList, 0x15E, 0)` (`STAT_SOURCE_SKILL = 350`).
   - `pSkill = D2Common!#10630(pDefender, nSkillId)` (`SKILLS_GetHighestLevelSkillFromUnitAndId`); return if `NULL`.
   - `D2Common!#10137(pSkill, D2Common!#10397(pSkill) | 4)` (sets `dwParam0C |= 4` so `0x6FCEE310` includes the player's own client when broadcasting `S2C 0x4C`).
   - Calls `0x6FC98430(pGame, pDefender, pSkill, 13, attType, attGuid, bForce = 0)` where `(attType, attGuid)` is `(pAttacker->dwUnitType, pAttacker->dwUnitId)` when `pAttacker != NULL`, else `(6, 0xFFFFFFFF)`.
   - Note: `0x6FC5AE10` passes the resolved missile owner (`SUNIT_GetServerUnit(pGame, pMissile+0x94, pMissile+0x98)`), not the missile unit (`type = 3`).
2. **Evade (`0x0200`)** (`0x6FCFD26C..0x6FCFD2CF`, unconditional return on all paths — never falls through):
   - `pStatList = D2Common!#10871(pDefender, 0x44 (68))`; return if `NULL`.
   - `nSkillId = D2Common!#10680(pStatList, 0x15E, 0)`.
   - `pSkill = D2Common!#10630(pDefender, nSkillId)`; return if `NULL`.
   - `pSkillsTxt = 0x6FC21420(nSkillId)`; return if `NULL`.
   - Reads **signed** 16-bit `*(int16_t*)(pSkillsTxt + 0xFC)` (`wStSound`; unset is `-1 = 0xFFFF`). If `> 0`, calls `0x6FCFFFD0(pDefender, 0x0C, pDefender)` (`SUNIT_SetUnitEventSound`: writes `wEventSound (+0x6E) = 12`, `pSourceUnit (+0x70) = pDefender`, calls `D2Common!#10158` `UNITROOM_RefreshUnit`, sets `dwFlags |= 0x400`). Does not change animation mode.
3. **Block / Weapon Block (`0x8010`)** (`0x6FCFD2D2`): skipped when `0x4000` is set; enters `PLRMODE_BLOCK (9)` via `0x6FC98550` when `curFrame - stat[0x5F] > trunc(fbr / 8) + 15`, then writes `stat[0x5F] = curFrame`.
4. Followed by `0x02` (death), `0x08` (knockback), `0x04` (gethit), and `0x4004` (`dwFlags |= 0x8000`).

### 2.2 `UNIT_MONSTER` (`0x6FCFCFF2..0x6FCFD1C0`)

Checks only `0x02`, `0x08`, `0x10`, `0x04`, `0x4000`, and `0x01`. It does **not** check `0x0080`, `0x0100`, `0x0200`, or `0x8000`. Summoned Valkyrie (`hcIdx = 357`, granted Dodge/Avoid/Evade via `Skills.txt` `sumskill1..3`) therefore negates incoming hits in `0x6FCFB030` without entering a dodge mode or emitting `S2C 0x4C` / `S2C 0x2C`.

---

## 3. Mode Entry (`0x6FC98430` -> `0x6FC987C0`)

### 3.1 `D2Game:0x6FC98430` (`PLAYER_StartModeOnUnit`)

1. `0x6FC98465`: Resolves `pTarget = 0x6FD003A0(pGame, attType, attGuid)` (`SUNIT_GetServerUnit`). If `NULL`, logs via `0x6FC2B05A` (`LOGGING_WriteLockedEntry` -> `D2Common:0x6FD62C00`) and returns without entering mode `13` (`D2Game:0x6FC98430` is `void`, `ret 0x14`; returning `0` on a null target is the TS wrapper contract).
2. `0x6FC9849B`: Calls `0x6FC98340(pPlayer, 13, pGame)` (`CanPlayerSwitchToMode`):
   - Rejects all modes except `{0, 17}` when a cursor item is held (`D2Common!#11017(pInv) != 0`).
   - Always allows `newMode` in `{0, 1, 5, 17}`.
   - Jump table `0x6FC98410[curMode]`:
     - `{0, 4, 9, 17}` -> reject (`0`).
     - `{1, 2, 3, 5, 6, 14, 16}` -> allow (`1`).
     - `{7, 8, 10, 11}` -> allow if `0x6FC97E00(pPlayer, pGame)` (`dwGameFrame <= nextEvent1Frame + 5`), else only `newMode` in `{4, 9}`.
     - `{12}` -> `0x6FC97E00 != 0`.
     - `{13}` (`0x6FC983B4`) -> `pPlayer->dwClassId != 0` (rejects Amazon re-entry or exit while in mode `13` except to `{0, 1, 5, 17}`).
     - `{15}` -> `pPlayer->dwClassId != 5` (Druid).
     - `{18}` -> `0x6FC98100` (`pSkillsTxt+0x16 > 0` or `0x6FC97E00 != 0`).
3. `0x6FC984BA`: When `bForce == 0`, calls `0x6FC97FA0(pPlayer, 13, 1, pSkill)` (`CanPlayerStartSkillOrCast`): rejects `STATE_UNINTERRUPTABLE (0x36)` or `curMode` in `{0, 17}`; evaluates `interrupt` (`SkillsTxt[+0x07] & 0x80`), including `STATE_CONCENTRATION (0x2A)` (`roll < stat[0xA4]`) and `STATE_CONCENTRATE (0x0F)` interruption resistance.
4. `0x6FC984D4..0x6FC984E5`: Zeroes `pPlayerData+0x154` and `pPlayerData+0x150`.
5. `0x6FC9852D`: Calls `D2Common!#11103(pPlayer, pSkill)` (`SKILLS_SetUsedSkill`).
6. `0x6FC9853C`: Dispatches `[ebp*8 + 0x6FD1A3FC]` (stride `8`; entry `13` at `+0x68`) = `0x6FC987C0` (`PLAYER_StartMode_SkillOnUnit`).

### 3.2 `D2Game:0x6FC987C0` (`PLAYER_StartMode_SkillOnUnit`)

`0x6FC987C0` **never** emits `S2C 0x4C` directly. It executes in exact order:

1. `0x6FCFA750` (`SUNITDMG_FreeAttackerCombatList`).
2. `D2Common!#11090` (`0x6FD83920`, `UNITS_ChangeAnimMode(pPlayer, 13)`): calls `0x6FDB65C0` (`UNITROOM_RefreshUnit`), sets `dwFlags |= 0x01` (`0x6FD83948`; also on same-mode re-entry at `0x6FD83979`), writes `dwAnimMode = 13`, expires mode-bound statlists (`0x6FD8AE60`), and updates the animation frame (`0x6FD835F0`).
3. `D2Common!#11129` (`0x6FD80E80`, `UNITS_SetTargetUnitForDynamicUnit(pPlayer, pTarget)`).
4. `0x6FCFFF10` (`SUNIT_InitUnitAnimData`: zeroes `+0x4E`, `+0x30`, `+0x44`; calls `D2Common!#10819`; sets `+0x48 = pAnimData->dwFrames << 8`).
5. `0x6FD00750` (`MONSTER_ClearModeEvents`: deletes all queued `Event 0` and `Event 1` nodes on `pUnit+0xDC`).
6. `0x6FCFF7B0` (`SUNIT_ScheduleModeAnimEvents`: queues `Event 0` keyframes `1..4` and `Event 1` mode-end).
7. Clears `UNITFLAG_IN_SKILL_ACTION` (`dwFlags &= 0xFFFFFFBF`, preserving bit `0x01`).
8. `0x6FCC0830` (`SKILLS_StartUsedSkill` -> `0x6FCBFC00` target/corpse alignment -> `InTown` check -> `0x6FCBFD00` `SKILLS_ExecuteSkillStart`, returning `1` when `wSrvStFunc == 0`).

If alignment fails, the unit is in town (`InTown == 0`), or `0x6FCBFD00` returns `0` (e.g. `pRoom == NULL`), `0x6FCC0830` calls `0x6FC98550(..., mode = 5, ..., bForce = 1)` (and clears `pUsedSkill = 0` on the town check), which via `0x6FC982F0` lands on `PLRMODE_TOWNNEUTRAL (5)` in town or when `pRoom == NULL` (`0x6FC98314`), and on `PLRMODE_NEUTRAL (1)` outside town (`0x6FC98308..0x6FC98311`). Callers syncing path mirrors must read live `dwAnimMode` and `dwFlags` after `0x6FC987C0` completes rather than hardcoding `13`.

---

## 4. Event Dispatch & End-of-Frame S2C Sync

- **`PLR_EVENT_TBL @ 0x6FD1BB74`**: `[0] = 0x6FC99A10` (`MODE_STEP`), `[1] = 0x6FC99850` (`MODE_END`), `[6] = 0x6FC99AA0` (free hover msg), `[7] = NULL`.
- **`PLR_MODE_STEP_TBL @ 0x6FD279D0`**: entries `[7, 8, 10, 11, 12, 13, 14, 15, 16, 18]` all point to `0x6FC99170` (no special exclusion for passive skills; `wSrvDoFunc = 0, wSrvMissile = -1` is a no-op).
- **`0x6FC99850` (`Event 1`)**: calls `0x6FC982F0(pGame, pUnit, 1)` (transitions to mode `5` in town else mode `1`, clears events `0/1`, clears combat list, calls `D2Common!#11090`, clears `pUsedSkill = 0`).
- **`PLR_MODE_SYNC_TBL @ 0x6FD22CE0`** (20 entries, stride 12):
  - `[0]`: `0x6FCED2C0` (`0x08`)
  - `[1, 5]`: `0x6FCED190` (`0x07`, skips self)
  - `[2, 6]`: `0x6FCEE150` (`0x01`/`0x00`), `[3]`: `0x6FCEE150` (`0x17`/`0x18`)
  - `[4]`: `0x6FCEB950` (`0x06`), `[9]`: `0x6FCEB950` (`0x12`), `[17]`: `0x6FCEB950` (`0x09`) — the **only** modes that send `S2C 0x0D` unconditionally.
  - `[7, 8, 10, 11, 12, 13, 14, 15, 16, 18]`: `0x6FCEE310` (`0x15`/`0x16`). Mode `13` **never** routes to `0x6FCEB950` (`S2C 0x0D`).
  - `[19]`: `0x6FCEBA20` (`0x14`)
- **`0x6FCEE310`**: reads `pSkill = D2Common!#10511(pPlayer)` (returns if `NULL`); skips self client iff `(pSkill->dwParam0C & 4) == 0`; if `pTarget != NULL && pTarget != pPlayer && 0x6FC69A50(pTarget, pClient) != 0`, emits `S2C 0x4C` via `0x6FCAD210` (`ebx = 0`), else emits `S2C 0x4D` (17 bytes).
- **Exact xrefs to `0x6FCAD210` in `D2Game.dll` (3)**: `0x6FC9AE5D` (event notify queue, `ebx = 1` -> `0x99`), `0x6FCEE3CC` (player mode sync, `ebx = 0` -> `0x4C`), `0x6FD135B1` (monster mode sync, `ebx = 0` -> `0x4C`).
- **End-of-frame sync order**: `0x6FC6B400` (`CLIENTS_UpdatePlayerRoom`) -> adjacent-room sync -> `0x6FCBDE10` (walks `pRoom + 0x1C` update list) -> `0x6FCBDCD0` -> `0x6FC988B0` (`dwFlags & 0x01` -> `0x6FCEB8F0`, `dwFlags & 0x400` -> `0x6FC9AC50`). Consequently `S2C 0x4C` is strictly ordered relative to sibling monster packets (`0x67`, `0x68`, `0x6C`, etc.) by `pRoom + 0x1C` order across adjacent rooms, never emitted mid-frame.

---

## 5. Wire Packet Formats

### 5.1 `S2C 0x4C` (`UnitUseSkillOnTarget`, 16 bytes — `D2Game:0x6FCAD210`)

| Offset | Size | Field | Notes |
|---|---|---|---|
| `0` | u8 | opcode | `0x4C` |
| `1` | u8 | `casterType` | `0x00` (`UNIT_PLAYER`) |
| `2..5` | u32 LE | `casterId` | Defender unit ID |
| `6..7` | u16 LE | `skillId` | `0x000D` (`13` Dodge) or `0x0012` (`18` Avoid) |
| `8` | u8 | `skillLevel` | Effective skill level |
| `9` | u8 | `targetType` | Attacker type (e.g. `0x01` `UNIT_MONSTER` missile owner, not missile `0x03`) |
| `10..13` | u32 LE | `targetId` | Attacker unit ID |
| `14..15` | u16 LE | `wExtra` | `0x0000` |

### 5.2 `S2C 0x0D` (`PlayerStop`, 13 bytes — `D2Game:0x6FCEB950` / `0x6FCED190`)

| Offset | Size | Field | Notes |
|---|---|---|---|
| `0` | u8 | opcode | `0x0D` |
| `1` | u8 | `unitType` | `0x00` (`UNIT_PLAYER`) |
| `2..5` | u32 LE | `unitId` | Player unit ID |
| `6` | u8 | `rawCode` | `0x06` (`mode 4` GetHit), `0x12` (`mode 9` Block), `0x09` (`mode 17` Dead) |
| `7..8` | u16 LE | `x` | Unit X |
| `9..10` | u16 LE | `y` | Unit Y |
| `11` | u8 | `hitClass` | `pUnit + 0xB0` |
| `12` | u8 | `lifePct` | `D2Common!#11027` |

### 5.3 `S2C 0x2C` (`UnitSound`, 8 bytes — `D2Game:0x6FC9AC50`)

`[0x2C, u8 unitType (0x00), u32 LE unitId, u16 LE wSound (0x000C)]` (e.g. `2c00010000000c00`). Emitted on `Evade (29)` missile trigger only to `pDefender`'s own client because `pSourceUnit (+0x70) = pDefender`.

---

## 6. Compiled 1.13c MPQ Tables & `AnimData.d2`

- **`Skills.bin` (357 rows, stride `0x23C`)**:
  - `13 Dodge`, `18 Avoid`, `29 Evade`: `flags[+4..+8] = 10 04 02 c0 00` (`passive = 1` at `+4 & 0x10`, `InTown = 0` at `+5 & 0x01`, `interrupt = 1` at `+7 & 0x80`, `corpse = 0`, `searchEnemy = 0`), `anim = 13` (`S1`), `wSrvStFunc (+0x2C) = 0`, `wSrvDoFunc (+0x2E) = 0`, `wSrvMissile (+0x46) = -1`, `wStSound (+0xFC) = 2236` (`amazon_dodge_1`), `bLineOfSight (+0x18F) = 0`, `mana = lvlmana = minmana = 0`.
  - Other `anim = 13` (`S1`) skills: `97 Smite` (`fl4 = 0x00, st = 0, do = 150, stSnd = 280`), `300 Impregnate` (`fl4 = 0x00, st = 0, do = 133`), `326 BearSmite` (`fl4 = 0x00, st = 32, do = 2, stSnd = 768`).
  - `263 Weapon Block`: `fl4 = 0x10, anim = 10 (SC), st = 0, do = 0, stSnd = 0`, `passivestate = weaponblock (155)`, `passivestat1 = passive_weaponblock (348)`, `passiveitype = h2h`.
  - `32 Valkyrie`: `sumskill1..3 = dodge / avoid / Evade`.
- **`Missiles.bin` (684 rows, stride `0x1A4`)**: `318` rows with `GetHit = 1` (`+0x04 & 0x40`), `6` rows with `GetHit = 0 && KnockBack > 0` (`+0xAE > 0`), `360` rows with `GetHit = 0 && KnockBack = 0` (e.g. `69 firewall`, `144 fetishinferno1`, `172 diablight`, `176 diabfire`, `675 megademoninferno` — negate damage to `0x4000` without triggering mode `13`/`9` or `0x4C`/`0x2C`). `7 spike1` has `CollideType = 3, ReturnFire = 1, GetHit = 1, pSrvDoFunc = 1`.
- **`States.txt`**: `1 freeze`, `15 concentrate`, `18 skill_move`, `21 stunned`, `42 concentration (0x2A)`, `54 uninterruptable (0x36)`, `65 dodge (0x41, nosend = 1)`, `66 avoid (0x42, nosend = 1)`, `68 evade (0x44, nosend = 1)`, `155 weaponblock`, `174 whirlwind`.
- **`AnimData.d2` (`AMS1*`)**: all 8 Amazon weapon classes have `frames = 9, speed = 256` (`9` frames total: enter `mode 13` at `F`, `Event 1` returns to `mode 1` at `F + 9`). `HTH/BOW/STF/2HS/2HT` have keyframe `[[2, 1]]` (`Event 0` at `F + 2`); `1HS/1HT/XBW` have no keyframes (`[]`).

---

## 7. Boundary, Zero, and Null Behavior

- **`slvl = 0` or stat `<= 0`**: `0x6FCFB030` returns `0` with zero RNG draws.
- **Missing state statlist or unowned source skill (`stat 0x15E`)**: `0x6FCFCF20` returns immediately without changing mode or emitting `0x4C`/`0x2C`; hit damage stays negated.
- **`pAttacker == NULL` or absent from unit hash**: `0x6FC98430` (`void`, `ret 0x14`) logs via `D2Common:0x6FD62C00` and returns early without entering mode `13` or emitting `0x4C` (the TS wrapper returns `0`).
- **Dead monster corpse (`type = 1, mode = 12`) or non-targetable (`dwFlags & 2 == 0`)**: enters mode `13`, `0x6FCBFC00` clears `pPath->pTargetUnit = 0`, end-of-frame `0x6FCEE310` sends `S2C 0x4D` (17 bytes).
- **Target outside `pClient`'s room `ppClients` (`0x6FC69A50 == 0`)**: `0x6FCEE310` sends `S2C 0x4D` (17 bytes).
- **Town**: `0x6FCFCF20` returns early unless attacker is a monster with `MonStatsTxt+0x0D & 0x04` (`inTown`, `Fog.dll!gdwBitMasks[2]`: `0x6FCFCF70..0x6FCFCF79` loads `ecx = [0x6fd18be0]` `gdwBitMasks` and tests `[ecx + 8]` against `[eax + 0x0d]`; note that existing `src/server/game/k2-real-s2c-combat-113c.ts` town checks currently test `& 0x01` as a pre-existing mismatch left out of scope here). If invoked directly in town, `0x6FCC0830` clears `pUsedSkill = 0` and resets to `mode 5` (`PLRMODE_TOWNNEUTRAL`).
- **Walking (`2`) / Running (`3`)**: only `Evade (340)` is rolled; never Weapon Block, Dodge, or Avoid.
- **Attacking / Casting (`7, 8, 10, 11`)**: interruptible iff `0x6FC98340` and `0x6FC97FA0` pass; prior `Event 0`/`Event 1` nodes are deleted by `0x6FD00750` before scheduling `mode 13`'s events.
- **Whirlwind (`151`, `mode 18`)**: gated via `0x6FC98100`; not in `{2, 3}`, so `0x6FCFB030` rolls Weapon Block/Dodge/Avoid rather than Evade.
- **GetHit (`4`) / Block (`9`) / Dead (`0, 17`) / `STATE_UNINTERRUPTABLE (54)` / cursor item held**: rejects mode `13` transition while keeping damage negated.
- **Stunned (`21`) / Frozen (`1`)**: do not suppress `0x6FCFB030`, `0x6FC98340`, or `0x6FC97FA0`.
- **Re-trigger while already in `mode 13`**: Amazon (`dwClassId == 0`) returns `0` in `0x6FC983B4` (hit stays negated; `dwParam0C |= 4` is still applied before `0x6FC98430`). Non-Amazon (`dwClassId != 0`) re-enters `mode 13` with `dwFlags |= 0x01`, restarting animation and rescheduling events.
- **Zero mana**: `Dodge`/`Avoid` have `mana = 0`, so mana checks pass at `0` mana.
- **Related `kb/` correction**: see `kb/combat/d2game-missile-gethit-damagerate-srvdo148-113c.md` §1.2 (`0x02 = Avoid`, `0x04 = Dodge`, `0x08 = Evade`; `RESULTFLAG_DODGE = 0x0080`, `RESULTFLAG_AVOID = 0x0100`, `RESULTFLAG_EVADE = 0x0200`).
