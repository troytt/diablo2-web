/**
 * `#2242` regression tests for `MISSILE_BuildK3Hooks113c().srvDmgMissile` `case 3`
 * (`D2Game:0x6FD2DB68[3]` = `0x6FC59670`, `MISSILES_SrvHit_RollKnockbackResult`, 96B).
 *
 * `D2Game:0x6FC59670..0x6FC596D0` only advances `pMissile->pSeed` (`+0x20`), compares
 * `lo & 0x7f < pMissilesTxt[dwClassId][+0x78]`, and sets `pDamage->wResultFlags |= 0x4000`
 * (`or byte ptr [eax+5], 0x40`). It makes zero calls to `0x6FCFB790` (block), `0x6FCFB030`
 * (dodge/avoid/evade), or `0x6FCCF710` (`MONSTER_SetLastHitModeField54`).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { DATATABLES_OFF_113C } from '../../../src/server/common/inline-helpers.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { initD2GameGlobalsInMem113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import '../../../src/server/game/k2-w2b4-113c.ts'
import { MISSILE_BuildK3Hooks113c } from '../../../src/server/game/k3-p52-sorc-handlers-113c.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'

function createMinimalMissileWorld() {
  const m = new SparseMemory113c()
  const pDataTables = m.alloc(0x1200)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(0x6fdd90b0, m.u32(0x6fd18be0))

  const missilesCount = 64
  const pMissilesTxt = m.alloc(missilesCount * 0x1a4)
  m.setU32(pDataTables + 0xb64, pMissilesTxt)
  m.setU32(pDataTables + 0xb6c, missilesCount)

  const iscCount = 400
  const pIscTxt = m.alloc(iscCount * 0x144)
  m.setU32(pDataTables + DATATABLES_OFF_113C.pItemStatCostTxt, pIscTxt)
  m.setU32(pDataTables + DATATABLES_OFF_113C.nItemStatCostTxtRecordCount, iscCount)

  const pGame = m.alloc(0x200)
  const pMissile = m.alloc(0x100)
  m.setU32(pMissile, 3) // UNIT_MISSILE
  m.setU32(pMissile + 0x04, 10)
  m.setU32(pMissile + 0x20, 0x12345678)
  m.setU32(pMissile + 0x24, 0x9abcdef0)

  const pDmg = m.alloc(0x70)
  return { m, pMissilesTxt, pGame, pMissile, pDmg }
}

describe('[#2242] srvDmgMissile case 3 (D2Game:0x6FC59670) has no spurious block/avoid/field+0x54 calls', () => {
  it('preserves pMonsterData+0x54 (0x13 and 4) and target RNG seed while setting pDamage+5 bit 0x40 on threshold hit', () => {
    const { m, pMissilesTxt, pGame, pMissile, pDmg } = createMinimalMissileWorld()
    const hooks = MISSILE_BuildK3Hooks113c(() => {})

    // Guarantee hit: threshold 128 > any (lo & 0x7f)
    m.setU32(pMissilesTxt + 10 * 0x1a4 + 0x78, 128)

    for (const initialField54 of [0x13, 4, 8, 0] as const) {
      const pTarget = m.alloc(0x100)
      const pMonData = m.alloc(0x80)
      m.setU32(pTarget, 1) // UNIT_MONSTER
      m.setU32(pTarget + 0x14, pMonData)
      m.setU32(pTarget + 0x20, 0xdeadbeef)
      m.setU32(pTarget + 0x24, 0xcafebabe)
      m.setU32(pMonData + 0x54, initialField54)
      m.setU32(pDmg + 0x04, 0)

      hooks.srvDmgMissile?.(m, 3, 0x6fc59670, pGame, pMissile, pTarget, pDmg)

      expect(m.u32(pMonData + 0x54)).toBe(initialField54)
      expect(m.u32(pTarget + 0x20)).toBe(0xdeadbeef)
      expect(m.u32(pTarget + 0x24)).toBe(0xcafebabe)
      expect((m.u8(pDmg + 0x05) & 0x40) !== 0).toBe(true)
    }

    // Threshold 0 never sets bit 0x40
    m.setU32(pMissilesTxt + 10 * 0x1a4 + 0x78, 0)
    m.setU32(pDmg + 0x04, 0)
    hooks.srvDmgMissile?.(m, 3, 0x6fc59670, pGame, pMissile, 0, pDmg)
    expect((m.u8(pDmg + 0x05) & 0x40) !== 0).toBe(false)
  })

  it('does not roll passive Dodge/Avoid/Evade or consume target RNG seed on player target', () => {
    const { m, pMissilesTxt, pGame, pMissile, pDmg } = createMinimalMissileWorld()
    const hooks = MISSILE_BuildK3Hooks113c(() => {})
    m.setU32(pMissilesTxt + 10 * 0x1a4 + 0x78, 0)

    const pPlayer = m.alloc(0x100)
    m.set(pPlayer, D2UnitStrc.dwUnitType, 0) // UNIT_PLAYER
    m.set(pPlayer, D2UnitStrc.dwUnitId, 1)
    m.setU32(pPlayer + 0x20, 0x11223344)
    m.setU32(pPlayer + 0x24, 0x55667788)
    const pStatEx = STATLIST_CreateEx113c(m, pPlayer, 0, 0)
    m.set(pPlayer, D2UnitStrc.pStatListEx, pStatEx)
    // STAT_PASSIVE_DODGE (338) = 100%, STAT_PASSIVE_AVOID (339) = 100%, STAT_PASSIVE_EVADE (340) = 100%
    STATLIST_SetUnitStat113c(m, pPlayer, 338, 100, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 339, 100, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 340, 100, 0)

    hooks.srvDmgMissile?.(m, 3, 0x6fc59670, pGame, pMissile, pPlayer, pDmg)

    expect(m.u32(pPlayer + 0x20)).toBe(0x11223344)
    expect(m.u32(pPlayer + 0x24)).toBe(0x55667788)
  })

  it('source guard: k3-p52-sorc-handlers-113c.ts does not call spurious block/avoid/field+0x54 helpers', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/server/game/k3-p52-sorc-handlers-113c.ts'),
      'utf8',
    )
    expect(src).not.toContain('MONSTER_SetLastHitModeField54_113c')
    expect(src).not.toContain('SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c')
    expect(src).not.toContain('SUNITDMG_RollDodgeAvoidEvadeBlock113c')
  })
})
