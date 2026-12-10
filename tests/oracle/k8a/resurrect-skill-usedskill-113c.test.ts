/**
 * `#2069` (`[K8a-3]`) regression tests for `MONSTER_StartMode` (`0x6FC95E10`) `bClearUsedSkill`
 * preservation across `SKILLS_SrvDo_MonResurrectCorpse` (`0x6FCD5BD0`) and its sibling callsite
 * `MONAI_SiegeMinionThinkC` (`0x6FCC62D0`) (`kb/monsters/d2game-resurrector-ai-113c.md` §3).
 *
 * In 1.13c `D2Game.dll`:
 * - `0x6FCD5CF4..0x6FCD5CFF` passes `bClearUsedSkill = (nResMode != 0x0E ? 1 : 0)` to
 *   `MONSTER_StartMode`. When a skeleton / skeleton mage (`MonStats2.ResurrectMode == 14`,
 *   `ResurrectSkill == 158` `SkeletonRaise`) is resurrected by Radament (`229`) or an Unraveler,
 *   `bClearUsedSkill == 0` keeps `pUsedSkill` armed through end-of-frame `MONSTER_SyncUpdateToClient`
 *   (`0x6FD135C0 -> 0x6FD134C0`), emitting the 17-byte `S2C 0x4D` (`skillId = 0x9E`, `lvl = 1`).
 * - `0x6FCC64EA..0x6FCC6503` (`MONAI_SiegeMinionThinkC`) likewise passes `push 0x0`
 *   (`bPathType = 0x64`, `bClearUsedSkill = 0`) so armed `MonStats.Skill1` survives mode start.
 */

import { describe, expect, it } from 'vitest'

import { SKILLS_GetUsedSkillMemPort113c } from '../../../src/d2kern-113c/common/k0-d2common-memports.ts'
import {
  PATH_RemoveUnitCollisionFootprint113c,
  PATH_SetTargetUnit113c,
} from '../../../src/d2kern-113c/common/path.ts'
import { SKILLS_GetSkillIdFromSkill113c } from '../../../src/d2kern-113c/common/skills.ts'
import { MONAI_SiegeMinionThinkC_6FCC62D0_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c.ts'
import { SKILLS_SrvDo_MonResurrectCorpse_6FCD5BD0_113c } from '../../../src/d2kern-113c/game/k2-w8b2-113c.ts'
import { MONSTATS_GetRecordPtr113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { D2gsKernelBridge113c } from '../../../src/server/index.ts'

const SKILL_RESURRECT2 = 327
const SKILL_SKELETON_RAISE = 158
const CLASS_RADAMENT = 229
const CLASS_SKMAGE_FIRE2 = 385
const CLASS_FALLEN1 = 19
const CLASS_BLOODLORD1 = 444

describe('[#2069] MONSTER_StartMode bClearUsedSkill contract (0x6FCD5BD0 & 0x6FCC62D0)', () => {
  it('preserves SkeletonRaise (#158) pUsedSkill on mode-14 corpse resurrection (skmage_fire2)', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const pGame = bridge.pGame

    const { pMonster: pCaster } = bridge.createKernelMonsterInRoom({
      classId: CLASS_RADAMENT,
      x: 5564,
      y: 5920,
      hp: 500,
      maxHp: 500,
    })
    const { pMonster: pCorpse } = bridge.createKernelMonsterInRoom({
      classId: CLASS_SKMAGE_FIRE2,
      x: 5568,
      y: 5920,
      hp: 0,
      maxHp: 100,
      animMode: 12,
    })
    PATH_RemoveUnitCollisionFootprint113c(m, pCorpse, 0)

    // Point caster's path target at the dead skeleton mage corpse (`dwAnimMode == 12`).
    const pCasterPath = m.get(pCaster, D2UnitStrc.pPath) >>> 0
    expect(pCasterPath).not.toBe(0)
    PATH_SetTargetUnit113c(m, pCasterPath, pCorpse)

    const ok = SKILLS_SrvDo_MonResurrectCorpse_6FCD5BD0_113c(
      m,
      pGame,
      pCaster,
      SKILL_RESURRECT2,
      1,
    )
    expect(ok).toBe(1)

    // Corresponds to `D2Game:0x6FCD5CF4..0x6FCD5CFF`: mode 14 -> `bClearUsedSkill = 0` -> pUsedSkill preserved.
    expect(m.get(pCorpse, D2UnitStrc.dwAnimMode)).toBe(14)
    const pUsedSkill = SKILLS_GetUsedSkillMemPort113c(m, pCorpse) >>> 0
    expect(pUsedSkill).not.toBe(0)
    expect(SKILLS_GetSkillIdFromSkill113c(m, pUsedSkill, 0, 0)).toBe(SKILL_SKELETON_RAISE)
  })

  it('clears pUsedSkill when resurrected monster uses non-14 ResurrectMode (fallen1 -> mode 8)', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const pGame = bridge.pGame

    const { pMonster: pCaster } = bridge.createKernelMonsterInRoom({
      classId: CLASS_RADAMENT,
      x: 5564,
      y: 5920,
      hp: 500,
      maxHp: 500,
    })
    const { pMonster: pCorpse } = bridge.createKernelMonsterInRoom({
      classId: CLASS_FALLEN1,
      x: 5568,
      y: 5920,
      hp: 0,
      maxHp: 100,
      animMode: 12,
    })
    PATH_RemoveUnitCollisionFootprint113c(m, pCorpse, 0)

    const pCasterPath = m.get(pCaster, D2UnitStrc.pPath) >>> 0
    PATH_SetTargetUnit113c(m, pCasterPath, pCorpse)

    const ok = SKILLS_SrvDo_MonResurrectCorpse_6FCD5BD0_113c(
      m,
      pGame,
      pCaster,
      SKILL_RESURRECT2,
      1,
    )
    expect(ok).toBe(1)
    expect(m.get(pCorpse, D2UnitStrc.dwAnimMode)).toBe(8)
    expect(SKILLS_GetUsedSkillMemPort113c(m, pCorpse)).toBe(0)
  })

  it('sibling callsite MONAI_SiegeMinionThinkC (0x6FCC62D0) keeps Skill1 armed across MONSTER_StartMode', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const pGame = bridge.pGame

    // Enable quest 0x23 active flag (`pQuestDataEx + 0x11 = 1`) required by `0x6FCC62D0`.
    const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
    let pQ35 = 0
    if (pQuestCtrl !== 0) {
      let cur = m.u32(pQuestCtrl) >>> 0
      while (cur !== 0) {
        if (m.u32(cur) === 0x23) {
          pQ35 = cur
          break
        }
        cur = m.u32((cur + 0xf4) >>> 0) >>> 0
      }
    }
    if (pQ35 === 0) {
      const pNode = m.alloc(0x100) >>> 0
      m.fill(pNode, 0x100, 0)
      const pEx = m.alloc(0x40) >>> 0
      m.fill(pEx, 0x40, 0)
      m.setU8((pEx + 0x11) >>> 0, 1)
      m.setU32(pNode, 0x23)
      m.setU32((pNode + 0x18) >>> 0, pEx)
      const pCtrl = pQuestCtrl !== 0 ? pQuestCtrl : (m.alloc(0x10) >>> 0)
      m.setU32((pNode + 0xf4) >>> 0, m.u32(pCtrl) >>> 0)
      m.setU32(pCtrl, pNode)
      m.setU32((pGame + 0x10f4) >>> 0, pCtrl)
    } else {
      const pEx = m.u32((pQ35 + 0x18) >>> 0) >>> 0
      m.setU8((pEx + 0x11) >>> 0, 1)
    }

    // Spawn a monster with MonStats.Skill1 = 301 (mode1 = 5, aip1 = 25, aip2 = 50) at mid-range.
    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: CLASS_BLOODLORD1,
      x: 5570,
      y: 5920,
      hp: 200,
      maxHp: 200,
    })
    const { pMonster: pTarget } = bridge.createKernelMonsterInRoom({
      classId: CLASS_FALLEN1,
      x: 5560,
      y: 5920,
      hp: 100,
      maxHp: 100,
    })

    const pMonStatsTxt = MONSTATS_GetRecordPtr113c(m, CLASS_BLOODLORD1) >>> 0
    expect(pMonStatsTxt).not.toBe(0)

    // Build D2AiParamStrc (+0x08 = pTarget, +0x1C = pMonStatsTxt) and trigger the Skill1 branch (roll < 50).
    const pAiParam = m.alloc(0x30) >>> 0
    m.fill(pAiParam, 0x30, 0)
    m.setU32((pAiParam + 0x08) >>> 0, pTarget >>> 0)
    m.setU32((pAiParam + 0x1c) >>> 0, pMonStatsTxt >>> 0)

    let triggered = false
    for (let seed = 1; seed <= 32; seed++) {
      m.setU32((pMonster + 0x20) >>> 0, seed >>> 0)
      m.setU32((pMonster + 0x24) >>> 0, 0x29a)
      m.set(pMonster, D2UnitStrc.dwAnimMode, 1)
      MONAI_SiegeMinionThinkC_6FCC62D0_113c(m, pAiParam, pMonster, pGame)
      if (m.get(pMonster, D2UnitStrc.dwAnimMode) === 5) {
        triggered = true
        break
      }
    }
    expect(triggered).toBe(true)

    // Corresponds to `D2Game:0x6FCC64EA: push 0x0; call 0x6FC95E10` — Skill1 (#301) must remain armed!
    const pUsedSkill = SKILLS_GetUsedSkillMemPort113c(m, pMonster) >>> 0
    expect(pUsedSkill).not.toBe(0)
    expect(SKILLS_GetSkillIdFromSkill113c(m, pUsedSkill, 0, 0)).toBe(301)
  })
})
