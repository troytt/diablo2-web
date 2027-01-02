# D2Game.dll Imp Mount / Dismount (`0x6FC2DBD0 -> 0x6FC2D040 / 0x6FC2DB00`) & Monster Event `5`/`6`/`9` Dispatch (`0x6FC969A0`)

**Source**: Diablo II: Lord of Destruction v1.13c `D2Game.dll` (`ImageBase = 0x6FC20000`)  
**Issue**: `#2081` (`K8b-4` Act 5 Group `A5G1` — Frigid Highlands `L111`, Arreat Plateau `L112`, Abaddon `L125`)

---

## 1. Imp Mount / Dismount Argument Order (`0x6FC2DBD0`)

### Disassembly Summary

`D2Game:0x6FC2DBD0` (`SKILLS_SrvDo_ImpTeleportOrMountSiegeBeast`, skill `330` `Imp Teleport`) uses register `esi` for the casting Imp unit (`wBaseId == 0x1EC`, `492..496` `imp1..imp5`):

1. **Dismount path (`pOwner != NULL`, `0x6FC2DC5C..0x6FC2DC90`)**:
   - Calls `0x6FC2DB00` (`SKILLS_DismountImpFromSiegeBeast`) with:
     - `esi = pUnit` (the mounted Imp, `wBaseId == 0x1EC`)
     - `eax = pOwner` (the Siege Beast `wBaseId == 0x1B9` or Barricade Tower `wBaseId == 0x1B3`)
     - `[esp+4] = pGame`, `[esp+8] = nSkillId`
2. **Mount path (`pOwner == NULL && pTarget != NULL`, `0x6FC2DCD7..0x6FC2DD28`)**:
   - Warps `esi` (Imp) to `pTarget`'s room and `(x, y)` via `0x6FD019C0`.
   - Calls `0x6FC2D040` (`SKILLS_MountImpOnSiegeBeast`) with:
     - `esi = pUnit` (the Imp, `wBaseId == 0x1EC`)
     - `ecx = pTarget` (the Barricade Tower `0x1B3` or Siege Beast `0x1B9`)
     - `eax = nSkillId`, `[esp+4] = pGame`, `[esp+8] = nSkillLevel`

Inside `0x6FC2D040` (`SKILLS_MountImpOnSiegeBeast`):
- Verifies `MONSTER_GetBaseIdFromUnit(esi) == 0x1EC` (Imp) and `MONSTER_GetBaseIdFromUnit(ecx) in {0x1B3, 0x1B9}` (Barricade Tower or Siege Beast).
- Sets GFX state `0x8F` (`STATE_Shatter`/mounted imp overlay, emitting `S2C 0xA7`) on `esi` (the Imp).
- Links state `98` (`0x62`, emitting `S2C 0xA8`) transform owner between `esi` and `ecx`.
- Links a **persistent `eventType = 5`** node (`fFlags |= 0x04`, `dwArg14 = nSkillId`, `dwArg18 = nSkillLevel`) into `pTimer->pPersistentHead[1]` (`pTimer + 0xA08`) on `esi` (the Imp).
- Clears `dwFlags & 0x0E` on the Imp and switches the Imp's special AI state to `0x10` (`16`).

### Defect Fixed

`SKILLS_SrvDo_ImpTeleportOrMountSiegeBeast_6FC2DBD0_113c` in `src/d2kern-113c/game/k2-w12b1-113c.ts` previously passed `(pOwner, pUnit)` and `(pTarget, pUnit)` in reversed order, causing the `baseId == 0x1EC` guard inside `0x6FC2D040`/`0x6FC2DB00` to silently early-return without setting states `0x62`/`0x8F` or scheduling persistent event `5`.

Callers audited across `D2Game.dll`: `0x6FC2DD23` is the sole caller of `0x6FC2D040`, and `0x6FC2DC8B` is the sole caller of `0x6FC2DB00`. Parameter names and JSDoc in `src/d2kern-113c/game/k2-w3b1-113c.ts` were clarified to `(pImpUnit, pMountUnit)` while preserving exact positional ABI.

---

## 2. Monster Event Dispatch Table (`0x6FC969A0`, `0x6FD1BC14[0..14]`)

### Disassembly Summary

`D2Game:0x6FC969A0` (`MONSTER_DispatchEvent`) indexes the 15-entry table at `0x6FD1BC14`:

| Index | Handler VA | Function | Bypass `STATE_FREEZE` (`1`) |
| --- | --- | --- | --- |
| `0` | `0x6FC952E0` | `MONSTER_Event0_ModeStep` | No |
| `1` | `0x6FC952A0` | `MONSTER_Event1_ModeEnd` | No |
| `2` | `0x6FCBD3B0` | `AI_RunMonsterAI` | No |
| `3` | `0x6FC96740` | `MONSTER_Event3_RegenAndPoisonTick` | Yes |
| `4` | `0x00000000` | `NULL` | Yes |
| `5` | `0x6FCBE8E0` | `SKILLS_DispatchStateOnSrvDoFuncForSkill` | Yes |
| `6` | `0x6FC96570` | `MONSTER_EventHoverMsgTimeout` | No |
| `7` | `0x6FC469B0` | `MONSTER_Event7_MonUModEvent2` | No |
| `8` | `0x6FCC1E80` | `SKILLS_Event08_AuraPulseTick` | Yes |
| `9` | `0x6FCC37D0` | `SKILLS_OnPeriodicItemAuraEvent9` | No |
| `10` | `0x6FC94E40` | `MONSTER_Event10_ClearMonsterFields34And38` | No |
| `11` | `0x00000000` | `NULL` | No |
| `12` | `0x6FC94870` | `MONSTER_Event12_ExpireTimedStats` | Yes |
| `13..14` | `0x00000000` | `NULL` | No |

When an Imp mounts a Siege Beast via `0x6FC2D040`, persistent event `5` fires every game tick on the Imp (`dwArg14 = 330`). `0x6FCBE8E0` looks up `Skills.txt[330].auraState = 143 (0x8F)` -> `States.txt[143].onFunc = 147` -> `gSkillSrvDoFuncTable[147] = 0x6FC2C170` (`SKILLS_SrvDo147_SyncOwnerPos`), which copies the Siege Beast's exact `(x, y)` and room onto the mounted Imp via `PATH_CopyPositionFromUnit` (`D2Common.#11121`).

### Class-of-Bug Sweep & Defect Fixed

In `src/d2kern-113c/game/replay-kernel-113c.ts`, monster `onOtherEvent` previously handled only `{7, 8, 10, 12}` and silently dropped `{5, 6, 9}`, leaving mounted Imps stationary at their mount coordinates while their Siege Beast walked away (diverging on unit state and subsequent S2C movement/attack packets across `L111` Frigid Highlands, `L112` Arreat Plateau, and `L125` Abaddon).

All three missing non-null monster event handlers (`5 -> 0x6FCBE8E0`, `6 -> 0x6FC96570`, `9 -> 0x6FCC37D0`) are now wired in `replay-kernel-113c.ts`, achieving 100% coverage of `0x6FD1BC14[0..14]`.
