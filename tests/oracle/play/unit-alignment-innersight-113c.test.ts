/**
 * `#2037`: `UNIT_GetAlignment113c` must follow `D2Common 0x6FD891F0` exactly: a monster's alignment
 * is the state `0x69` sub-list's stat `0xAC`, nothing else. Regression for the bogus
 * "state 17 => allied" shortcut: state 17 is `innersight`, so an Amazon casting Inner Sight turned
 * hostile monsters into "allies", unbalanced `pRoom->nAlliedCount (+0x28)` and tripped the
 * `Units.cpp:636` assertion when such a monster later walked into another room.
 */

import { describe, expect, it } from 'vitest'
import { STATES_CheckState113c, STATES_ToggleState113c } from '../../../src/d2kern-113c/common/statlist.ts'
import {
  UNITROOM_AddUnitToRoom113c,
  UNITROOM_RemoveUnitFromRoom113c,
  UNITS_GetRoom113c,
  UNIT_GetAlignment113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_SetMonsterAlignmentState113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/index.ts'

const STATE_INNERSIGHT = 17

describe('[#2037] UNIT_GetAlignment113c ignores STATE_INNERSIGHT (D2Common 0x6FD891F0)', () => {
  it('Inner Sight leaves a hostile monster hostile and the room allied count balanced', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const { pMonster } = bridge.createKernelMonsterInRoom({ classId: 5, x: 5565, y: 5920, hp: 200, maxHp: 200 })
    const pRoom = UNITS_GetRoom113c(m, pMonster) >>> 0
    expect(pRoom).not.toBe(0)
    expect(UNIT_GetAlignment113c(m, pMonster)).toBe(0)
    const alliedBefore = m.u32((pRoom + 0x28) >>> 0) | 0

    STATES_ToggleState113c(m, pMonster, STATE_INNERSIGHT, 1)
    expect(STATES_CheckState113c(m, pMonster, STATE_INNERSIGHT)).not.toBe(0)
    expect(UNIT_GetAlignment113c(m, pMonster)).toBe(0)

    // Leaving and re-entering the room with Inner Sight active must not touch the allied count.
    expect(() => UNITROOM_RemoveUnitFromRoom113c(m, pMonster)).not.toThrow()
    expect(m.u32((pRoom + 0x28) >>> 0) | 0).toBe(alliedBefore)
    UNITROOM_AddUnitToRoom113c(m, pMonster, pRoom)
    expect(m.u32((pRoom + 0x28) >>> 0) | 0).toBe(alliedBefore)
  })

  it('a real alignment change (state 0x69 / stat 0xAC) is what makes a monster allied', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const { pMonster } = bridge.createKernelMonsterInRoom({ classId: 5, x: 5565, y: 5920, hp: 200, maxHp: 200 })
    const pRoom = UNITS_GetRoom113c(m, pMonster) >>> 0
    const alliedBefore = m.u32((pRoom + 0x28) >>> 0) | 0

    SUNIT_SetMonsterAlignmentState113c(m, pMonster, 2, 0)
    expect(UNIT_GetAlignment113c(m, pMonster)).toBe(2)
    expect(m.u32((pRoom + 0x28) >>> 0) | 0).toBe(alliedBefore + 1)

    UNITROOM_RemoveUnitFromRoom113c(m, pMonster)
    expect(m.u32((pRoom + 0x28) >>> 0) | 0).toBe(alliedBefore)
  })
})
