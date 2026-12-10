/**
 * `#2070` (`[K8a-4]`) regression tests for the three real-1.13c-DLL parity fixes uncovered
 * during the Act 2 Group `A2G2` sweep (`kb/monsters/d2game-a2g2-melee-swing-flee-monumod-init-113c.md`):
 *
 * 1. `D2Game:0x6FC97790` (`MONSTER_ExecuteMeleeSwing113c`): pure-memory default (no `hooks`,
 *    no `world`, as invoked from `PLRMODE_ExecuteMonsterMeleeSkillHit_6FC479C0_113c` during
 *    Sand Leaper `Skill 132` Leap) runs `0x6FCFE5A0`, writes `wResultFlags` at `pDmg + 0x04`,
 *    and allocates a combat node via `0x6FCFDDE0(..., 0x80)`.
 * 2. `D2Game:0x6FCA0450` (`AI_RegeneratingMultiStateMonster_6FCA0450_113c`): Bat Demon flee
 *    calls `AI_FleeFrom113c` with `(m, pGame, pUnit, pTarget, dist, 0)` (not swapped) across
 *    `nState == 2` and `nState == 3` so low-HP Bat Demons flee into `nState = 4`.
 * 3. `D2Game:0x6FC432B0` (`MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c`) & sibling
 *    `0x6FD2E550` dispatchers (`0x6FC41840`, `k2-w4b5`, `k2-w10b1`): natively dispatch all 21
 *    real `g_apfnMonUModInit` callbacks when `hooks?.onMonUMod` is absent, reproducing Coldworm
 *    the Burrower's (`284:maggotqueen1`, `SuperUnique #15`) Normal resistances (`PoisonRes=150`,
 *    `ColdRes=115`, `FireRes=0`, `LightRes=0`) under the 2-immunity cap in `0x6FC41BE0`.
 */

import { describe, expect, it } from 'vitest'

import { PATH_SetTargetUnit113c } from '../../../src/d2kern-113c/common/path.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import { MONSTER_ExecuteMeleeSwing113c } from '../../../src/d2kern-113c/game/ai-fallen-113c.ts'
import { MONUMOD_ApplyToMinionCallback113c } from '../../../src/d2kern-113c/game/k2-items-tc-w1-113c.ts'
import { MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c } from '../../../src/d2kern-113c/game/k2-w2b1-113c.ts'
import { AI_RegeneratingMultiStateMonster_6FCA0450_113c } from '../../../src/d2kern-113c/game/k2-w3b8-113c.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c.ts'
import { MONSTATS_GetRecordPtr113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'

const CLASS_SANDLEAPER2 = 79
const CLASS_BATDEMON1 = 136
const CLASS_MAGGOTQUEEN1 = 284
const SUPERUNIQUE_COLDWORM = 15

function createBloodMoorTestWorld(): {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly pPlayer: number
} {
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'TestSorc',
    charClass: 1,
    areaId: 2,
    x: 5560,
    y: 5920,
    mapSeed: 12345,
  })
  const pPlayer = adapter.handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  return { adapter, pPlayer }
}

describe('[#2070] A2G2 real-1.13c-DLL kernel parity fixes', () => {
  it('0x6FC97790 MONSTER_ExecuteMeleeSwing113c rolls 0x6FCFE5A0 and allocates 0x6FCFDDE0 combat in pure-memory mode', () => {
    const { adapter, pPlayer } = createBloodMoorTestWorld()
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame

    const { pMonster: pLeaper } = bridge.createKernelMonsterInRoom({
      classId: CLASS_SANDLEAPER2,
      x: 5562,
      y: 5920,
      hp: 100,
      maxHp: 100,
    })

    const pPath = m.get(pLeaper, D2UnitStrc.pPath) >>> 0
    expect(pPath).not.toBe(0)
    PATH_SetTargetUnit113c(m, pPath, pPlayer)

    const seedLoBefore = m.u32((pLeaper + 0x20) >>> 0) >>> 0
    const seedHiBefore = m.u32((pLeaper + 0x24) >>> 0) >>> 0
    const combatBefore = m.u32((pLeaper + 0xac) >>> 0) >>> 0

    // Pure-memory call (no world, no hooks — same path as PLRMODE_ExecuteMonsterMeleeSkillHit_6FC479C0_113c).
    MONSTER_ExecuteMeleeSwing113c(m, pLeaper, pGame)

    const seedLoAfter = m.u32((pLeaper + 0x20) >>> 0) >>> 0
    const seedHiAfter = m.u32((pLeaper + 0x24) >>> 0) >>> 0
    const combatAfter = m.u32((pLeaper + 0xac) >>> 0) >>> 0

    // SUNITDMG_RollMeleeToHitAndBlock (0x6FCFE5A0) must consume at least 1 RNG step on attacker seed
    // and SUNITDMG_AllocCombat (0x6FCFDDE0) must prepend a D2CombatStrc onto pAttacker->pCombat (+0xAC).
    expect(seedLoAfter !== seedLoBefore || seedHiAfter !== seedHiBefore).toBe(true)
    expect(combatAfter).not.toBe(combatBefore)
    expect(combatAfter).not.toBe(0)
  })

  it('0x6FCA0450 BatDemon AI flees via AI_FleeFrom113c with non-swapped args when lifePct < aip1', () => {
    const { adapter, pPlayer } = createBloodMoorTestWorld()
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame

    const { pMonster: pBat } = bridge.createKernelMonsterInRoom({
      classId: CLASS_BATDEMON1,
      x: 5563,
      y: 5920,
      hp: 20,
      maxHp: 100,
    })

    // Set HP to 20% (< batdemon1 Normal aip1 = 33) and put AI state machine in nState = 3.
    STATLIST_SetUnitStat113c(m, pBat, 7, 100 << 8, 0)
    STATLIST_SetUnitStat113c(m, pBat, 6, 20 << 8, 0)

    const pMonData = m.u32((pBat + 0x14) >>> 0) >>> 0
    const pAiControl = m.u32((pMonData + 0x2c) >>> 0) >>> 0
    const pMonStatsTxt = MONSTATS_GetRecordPtr113c(m, CLASS_BATDEMON1) >>> 0
    expect(pAiControl).not.toBe(0)
    expect(pMonStatsTxt).not.toBe(0)
    m.setU32((pAiControl + 0x14) >>> 0, 3)

    const pAiParam = m.alloc(0x24)
    m.setU32((pAiParam + 0x00) >>> 0, pAiControl)
    m.setU32((pAiParam + 0x08) >>> 0, pPlayer)
    m.setU32((pAiParam + 0x14) >>> 0, 3) // nDist = 3
    m.setU32((pAiParam + 0x18) >>> 0, 1) // bInMeleeRange = 1
    m.setU32((pAiParam + 0x1c) >>> 0, pMonStatsTxt)

    AI_RegeneratingMultiStateMonster_6FCA0450_113c(m, pGame, pBat, pAiParam)

    // With non-swapped (m, pGame, pUnit, pTarget, 0x0f, 0), AI_FleeFrom113c succeeds and sets nState = 4.
    expect(m.u32((pAiControl + 0x14) >>> 0)).toBe(4)
    expect(m.get(pBat, D2UnitStrc.dwAnimMode)).toBe(2) // MONMODE_WALK (fleeing, not attacking)
  })

  it('0x6FC432B0 & 0x6FC41840 natively dispatch all g_apfnMonUModInit callbacks and match Coldworm Normal resistances', () => {
    const { adapter, pPlayer } = createBloodMoorTestWorld()
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame

    // 1. Direct 0x6FC432B0 call without hooks: Poison Enchanted (0x17) -> 0x6FC42320 -> +75 PoisonRes.
    const { pMonster: pPlain } = bridge.createKernelMonsterInRoom({
      classId: CLASS_BATDEMON1,
      x: 5564,
      y: 5920,
      hp: 100,
      maxHp: 100,
    })
    const poisBefore = STATLIST_GetUnitStat113c(m, pPlain, 0x2d, 0) | 0
    MONUMOD_AssignSpecificUModAndInit_6FC432B0_113c(m, pPlain, 0x17, pGame, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlain, 0x2d, 0) | 0).toBe(poisBefore + 75)

    // 2. Sibling 0x6FC41840 call without hooks: Fire Enchanted (0x09) -> 0x6FC42740 -> +75 FireRes.
    const fireBefore = STATLIST_GetUnitStat113c(m, pPlain, 0x27, 0) | 0
    MONUMOD_ApplyToMinionCallback113c(m, pPlain, 0x09, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlain, 0x27, 0) | 0).toBe(fireBefore + 75)

    // 3. Full Coldworm the Burrower (SuperUnique #15, 284:maggotqueen1) spawn on Normal:
    //    0x6FD0E7B0 applies 0x17 (+75 PoisonRes), then 0x6FC451F0 -> 0x6FC448A0 re-runs 0x17
    //    (PoisonRes 75 -> 150, immune #1), 0x12 (ColdRes 0 -> 75), and 0x08 (ColdRes 75 -> 115,
    //    immune #2 -> 2-immunity cap blocks +40 FireRes and +40 LightRes).
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(pRoom).not.toBe(0)

    const pColdworm = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
      m,
      pGame,
      pRoom,
      5566,
      5922,
      SUPERUNIQUE_COLDWORM,
    )
    expect(pColdworm).not.toBe(0)
    expect(m.get(pColdworm, D2UnitStrc.dwClassId)).toBe(CLASS_MAGGOTQUEEN1)
    expect(STATLIST_GetUnitStat113c(m, pColdworm, 0x2d, 0) | 0).toBe(150) // PoisonRes
    expect(STATLIST_GetUnitStat113c(m, pColdworm, 0x2b, 0) | 0).toBe(115) // ColdRes
    expect(STATLIST_GetUnitStat113c(m, pColdworm, 0x27, 0) | 0).toBe(0) // FireRes (capped at 2 immunities)
    expect(STATLIST_GetUnitStat113c(m, pColdworm, 0x29, 0) | 0).toBe(0) // LightRes (capped at 2 immunities)
  })
})
