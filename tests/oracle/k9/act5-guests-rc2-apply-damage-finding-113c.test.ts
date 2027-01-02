/**
 * `#2105` (`[K9-11]`) Gate 2 Challenger Red Finding Test — two reproducible `D2Game.dll`
 * parity bugs directly in `#2105` RC2's `SUNITDMG_ApplyDamage113c` changes
 * (`src/server/game/k2-real-s2c-combat-113c.ts`):
 *
 * - **F1 (`D2Game:0x6FCFE2D0..0x6FCFE33C`, line 4014)**:
 *   ```asm
 *   6fcfe2d0: mov  eax, DWORD PTR [ebp+0x4c] ; signed pDmg->dwDmgTotal
 *   6fcfe2d3: and  BYTE PTR [ebp+0x4], 0xfd  ; clear RESULTFLAG_DEATH
 *   6fcfe2d7: test eax, eax
 *   6fcfe2d9: je   0x6fcfe342                ; skips ONLY when == 0; negative STILL runs!
 *   6fcfe2db: cmp  DWORD PTR [esp+0x10], 0x1 ; UNIT_MONSTER (incl. hirelings/mercenaries!)
 *   ```
 *   RC2 introduced negative `dwDmgTotal` from DR/MDR overflow and mapped `presetTotal < 0` to
 *   `hitTotal = 0` at lines 3890-3897, but line 4014 still checks `if (hitTotal !== 0 && ...)`
 *   instead of `(m.get(dmg, D2DamageStrc.dwDmgTotal) | 0) !== 0`. As a result, a `UNIT_MONSTER`
 *   (e.g. a mercenary wearing MDR/DR armor) taking an MDR-overflowed hit (`dwDmgTotal < 0`) fails
 *   to reschedule `Event 3` HP regen (`dwGameFrame + 1`) and fails to invoke
 *   `STATES_ClearCurseStatesOnUnit113c` (`0x6FCB0F30`).
 *
 * - **F2 (`D2Game:0x6FCFE237..0x6FCFE23D -> 0x6FCFB570..0x6FCFB58E`, line 3947)**:
 *   ```asm
 *   6fcfb575: test ebx, ebx ; jle ret0
 *   6fcfb57b: call 0x6fcffa90                 ; SUNIT_IsDeadOrDying(pDefender) != 0 -> ret 0
 *   6fcfb584: push 0x5c; push edi; call ...   ; STATES_CheckState(pDefender, 0x5c death_delay) -> ret 0
 *   ```
 *   RC2 moved live `dwAbsorbLife` healing from `0x6FCFC0B0` to line 3947 (after pre-damage
 *   `event=1/2/5/6` callbacks) using `SUNITDMG_AddLeechedLifeToUnit113c(..., false)` (default
 *   `dllAbi = false`), omitting both `SUNIT_IsDeadOrDying` and `STATE_DEATH_DELAY (0x5c)` guards
 *   that `0x6FCFB570` (`dllAbi = true`, lines 7299-7310) enforces. This erroneously heals a unit
 *   in `STATE_DEATH_DELAY` and resurrects a defender killed during a pre-damage `event=1/2/5/6`
 *   callback (`mode=12 MONMODE_DEAD, hp=0` -> `hp=dwAbsorbLife`).
 *
 * Expected fixes in `src/server/game/k2-real-s2c-combat-113c.ts`:
 * - Line 4014: check `(m.get(dmg, D2DamageStrc.dwDmgTotal) | 0) !== 0` instead of `hitTotal !== 0`.
 * - Line 3947: guard with `SUNIT_IsDeadOrDying113c(m, def) === 0 && STATES_CheckState113c(m, def, 0x5c) === 0`
 *   (or call `SUNITDMG_AddLeechedLifeToUnit113c(m, def, 6, 7, absorbLifeInDmg, true)` like line 7442).
 * (See also non-blocking 1-line minors in `CHALLENGE_2105.md`: F3 reload `combatFlags` after
 * `0x6FCFC0B0` at line 3838 per `0x6FCFE1B9`; F4 return `dmgVal` early when `absPctStatId < 0`
 * in `SUNITDMG_ApplyElementalAbsorb113c` per `0x6FCFAD07..0x6FCFAD0C`.)
 */

import { beforeAll, describe, expect, it } from 'vitest'

import {
  STATES_ToggleState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  SUNITDMG_AddLeechedLifeToUnit113c,
  SUNITDMG_ApplyDamage113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SUNIT_IsDeadOrDying113c } from '../../../src/server/game/monster-events.ts'
import { getOrHydrateSliceWorld113c } from '../../../src/server/game/replay-kernel-113c.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2EventStrc,
  D2GameStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'

function findUnitEvent3Frame(m: SparseMemory113c, pUnit: number): number | null {
  let ev = m.u32((pUnit + 0xdc) >>> 0) >>> 0
  while (ev !== 0) {
    if ((m.get(ev, D2EventStrc.nType) & 0xff) === 3) {
      return m.get(ev, D2EventStrc.dwFrame) >>> 0
    }
    ev = m.get(ev, D2EventStrc.pUnitNext) >>> 0
  }
  return null
}

describe('[#2105] Gate 2 Challenger findings: RC2 SUNITDMG_ApplyDamage113c (0x6FCFE23D & 0x6FCFE2D7)', () => {
  let adapter: LocalKernelD2gsAdapter113c
  let m: SparseMemory113c
  let pGame: number
  let pPlayer: number
  let pDmg: number

  beforeAll(() => {
    adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    m = adapter.bridge.m as SparseMemory113c
    pGame = adapter.bridge.pGame
    getOrHydrateSliceWorld113c(m, pGame)
    pPlayer = adapter.handle.getPlayerPtr()
    pDmg = m.alloc(D2DamageStrc_SIZE)
  })

  function spawnMon(x: number, hp = 50000, maxHp = 50000): number {
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0,
      x,
      y: 4500,
      hp,
      maxHp,
    })
    return pMonster
  }

  it('F1 (D2Game:0x6FCFE2D0..0x6FCFE33C): UNIT_MONSTER with hpregen>0 and negative MDR-overflow dwDmgTotal must still reschedule Event 3 at dwGameFrame+1', () => {
    const gameFrame = m.get(pGame, D2GameStrc.dwGameFrame) | 0
    const expectedNext = (gameFrame + 1) >>> 0

    // Positive control: dwDmgTotal = 1000 - 256 = +744 -> Event 3 scheduled.
    const monPos = spawnMon(4502)
    m.setU32((monPos + 0xdc) >>> 0, 0)
    STATLIST_SetUnitStat113c(m, monPos, 74, 10, 0) // STAT_HPREGEN
    STATLIST_SetUnitStat113c(m, monPos, 35, 1, 0) // MDR = 1 (256)
    STATLIST_SetUnitStat113c(m, monPos, 39, 0, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 1000)
    SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, monPos, pDmg, 1, {}, 1)
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(744)
    expect(findUnitEvent3Frame(m, monPos)).toBe(expectedNext)

    // Zero control: dwDmgTotal = 1024 - 1024 = 0 -> Event 3 NOT scheduled (`je 0x6fcfe342`).
    const monZero = spawnMon(4503)
    m.setU32((monZero + 0xdc) >>> 0, 0)
    STATLIST_SetUnitStat113c(m, monZero, 74, 10, 0)
    STATLIST_SetUnitStat113c(m, monZero, 35, 4, 0) // MDR = 4 (1024)
    STATLIST_SetUnitStat113c(m, monZero, 39, 0, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 1024)
    SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, monZero, pDmg, 1, {}, 1)
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(0)
    expect(findUnitEvent3Frame(m, monZero)).toBeNull()

    // Failing case (bApplyResists=1): dwDmgTotal = 1000 - 2560 = -1560 (!== 0).
    // 0x6FCFE247 (`jle`) skips HP loss, while 0x6FCFE2D7 (`test eax, eax; je`) STILL runs Event 3.
    const monNeg = spawnMon(4504)
    const negHpBefore = STATLIST_GetUnitStat113c(m, monNeg, 6, 0) | 0
    m.setU32((monNeg + 0xdc) >>> 0, 0)
    STATLIST_SetUnitStat113c(m, monNeg, 74, 10, 0)
    STATLIST_SetUnitStat113c(m, monNeg, 35, 10, 0) // MDR = 10 (2560)
    STATLIST_SetUnitStat113c(m, monNeg, 39, 0, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 1000)
    SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, monNeg, pDmg, 1, {}, 1)
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(-1560)
    expect(STATLIST_GetUnitStat113c(m, monNeg, 6, 0) | 0).toBe(negHpBefore)
    expect(findUnitEvent3Frame(m, monNeg)).toBe(expectedNext)

    // Same for pre-computed negative dwDmgTotal with bApplyResists=0 (melee path).
    const monNegMelee = spawnMon(4505)
    const negMeleeHpBefore = STATLIST_GetUnitStat113c(m, monNegMelee, 6, 0) | 0
    m.setU32((monNegMelee + 0xdc) >>> 0, 0)
    STATLIST_SetUnitStat113c(m, monNegMelee, 74, 10, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, (-1560) >>> 0)
    SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, monNegMelee, pDmg, 0, {}, 1)
    expect(STATLIST_GetUnitStat113c(m, monNegMelee, 6, 0) | 0).toBe(negMeleeHpBefore)
    expect(findUnitEvent3Frame(m, monNegMelee)).toBe(expectedNext)
  })

  it('F2-A (D2Game:0x6FCFE23D -> 0x6FCFB584): defender with STATE_DEATH_DELAY (0x5c) must not receive dwAbsorbLife healing', () => {
    const att = spawnMon(4506)
    try {
      STATLIST_SetUnitStat113c(m, pPlayer, 7, 100000, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 35, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 39, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 114, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 142, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 143, 0, 0)

      // Control: dllAbi=true exact 0x6FCFB570 refuses to heal under STATE_DEATH_DELAY (0x5c).
      STATLIST_SetUnitStat113c(m, pPlayer, 6, 50000, 0)
      STATES_ToggleState113c(m, pPlayer, 0x5c, 1)
      expect(SUNITDMG_AddLeechedLifeToUnit113c(m, pPlayer, 6, 7, 5000, true)).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(50000)

      // Direct bApplyResists=0: pre-populated dwAbsorbLife=5000, dwDmgTotal=0 must leave HP at 50000.
      m.fill(pDmg, D2DamageStrc_SIZE, 0)
      m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
      m.set(pDmg, D2DamageStrc.dwAbsorbLife, 5000)
      m.set(pDmg, D2DamageStrc.dwDmgTotal, 0)
      SUNITDMG_ApplyDamage113c(m, pGame, att, pPlayer, pDmg, 0, {}, 1)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(50000)

      // End-to-end bApplyResists=1: fire=1000, fireAbsorb%=20 -> absorbLife=200, total=800 -> HP=49200 (not 49400).
      STATLIST_SetUnitStat113c(m, pPlayer, 6, 50000, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 142, 20, 0)
      m.fill(pDmg, D2DamageStrc_SIZE, 0)
      m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
      m.set(pDmg, D2DamageStrc.dwFireDamage, 1000)
      SUNITDMG_ApplyDamage113c(m, pGame, att, pPlayer, pDmg, 1, {}, 1)
      expect(m.get(pDmg, D2DamageStrc.dwAbsorbLife) | 0).toBe(200)
      expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(800)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(49200)
    } finally {
      STATES_ToggleState113c(m, pPlayer, 0x5c, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 142, 0, 0)
    }
  })

  it('F2-B (D2Game:0x6FCFE23D -> 0x6FCFB57B): defender killed during pre-damage event=1/2/5/6 must not be healed or resurrected by dwAbsorbLife', () => {
    const defDead = spawnMon(4507, 10000, 50000)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwAbsorbLife, 5000)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, 0)
    SUNITDMG_ApplyDamage113c(
      m,
      pGame,
      pPlayer,
      defDead,
      pDmg,
      0,
      {
        onDamagedInMeleeEvents: (mem, _pg, _pa, pd) => {
          mem.setU32((pd + 0x10) >>> 0, 12) // MONMODE_DEAD
          STATLIST_SetUnitStat113c(mem, pd, 6, 0, 0)
        },
      },
      1,
    )
    expect(SUNIT_IsDeadOrDying113c(m, defDead)).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, defDead, 6, 0) | 0).toBe(0)

    // Also verify MONMODE_DEATH (0) with residual HP is never healed.
    const defDying = spawnMon(4508, 10000, 50000)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwAbsorbLife, 5000)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, 0)
    SUNITDMG_ApplyDamage113c(
      m,
      pGame,
      pPlayer,
      defDying,
      pDmg,
      0,
      {
        onDamagedInMeleeEvents: (mem, _pg, _pa, pd) => {
          mem.setU32((pd + 0x10) >>> 0, 0) // MONMODE_DEATH
          STATLIST_SetUnitStat113c(mem, pd, 6, 2000, 0)
        },
      },
      1,
    )
    expect(SUNIT_IsDeadOrDying113c(m, defDying)).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, defDying, 6, 0) | 0).toBe(2000)
  })
})
