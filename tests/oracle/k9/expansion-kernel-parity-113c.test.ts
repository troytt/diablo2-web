/**
 * `#2100` (`[K9-6]`) — Targeted Kernel Parity Regression Tests for the 4 Disassembly-Proven
 * Expansion Class Fixes:
 *
 * 1. `D2Game:0x6FC65CE0` (`0x6FC65E97`) & `D2Game:0x6FCBE8E0` (Event 5 `States.txt` `srvactivefunc`):
 *    - `0x6FCBE8E0` dispatches `0x6FC65850` (Armageddon Event `5`) directly rather than returning
 *      the raw function pointer.
 *    - Casting Armageddon (`249`) while Hurricane (`250`) has a scheduled Event `5` cancels only
 *      prior Event `5` nodes matching `arg14 === 249` (preserving Hurricane's `arg14 === 250`).
 * 2. `D2Game:0x6FCFD0D4..0x6FCFD0E9` (`SUNITDMG_ExecuteEvents` Monster Block `mode 6`):
 *    - `wResultFlags & 0x10` (`MONMODE_BLOCK = 6`) starts mode `6` with `pTarget = 0` (yielding
 *      `S2C 0x69` `0000 ffff`), whereas Knockback (`0x08`, `mode 13`) passes `pTarget = pAttacker`.
 * 3. `D2Game:0x6FCFD450` (`SUNITDMG_FillDamageValues` hydrated `UNIT_MONSTER` parity):
 *    - Hydrated `UNIT_MONSTER` callers (e.g. Shadow Master `418` Blade Shield radial pulse
 *      `0x6FCB3040`) execute the DLL-ABI path even without explicit `dllAbi = true`, preserving
 *      pre-filled skill `dwPhysDamage` and applying the authentic `0x6FCFD8FE` `+0x13C >> 7 = 2`
 *      `dwBurnDamage` roll.
 * 4. `D2Game:0x6FCD1C90` (`AI_FindNearestPlayerOrAlly` / `0x6FCD20F2` `D2Common.#10345` melee check):
 *    - Spirit Wolf (`420`: `SizeX=2, MeleeRng=1`) vs Zombie (`5`: `SizeX=2`) at `dx=2, dy=4`
 *      evaluates `inMeleeRange = 0` via `UNITS_CanUnitMeleeAttackTarget113c` rather than an
 *      approximate `bestDist <= row.meleeRng + 1` check.
 */

import { describe, expect, it } from 'vitest'
import { D2gsKernelBridge113c } from '../../../src/server/index.ts'
import {
  D2CombatStrc_SIZE_113C,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2UnitStrc,
  EVENT_SetEventFull113c,
  SUNITDMG_ExecuteEvents113c,
  SUNITDMG_FillDamageValues113c,
  SUNITDMG_PrependCombatNode113c,
  UNIT_MONSTER,
  UNIT_PLAYER,
} from '../../../src/d2kern-113c/index.ts'
import { PATH_SetPrecisionPosAndRecacheRoom113c } from '../../../src/d2kern-113c/common/path.ts'
import { SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c } from '../../../src/d2kern-113c/common/skills.ts'
import { SKILLS_SetUsedSkillMemPort113c } from '../../../src/d2kern-113c/common/k0-d2common-memports.ts'
import { UNITS_CanUnitMeleeAttackTarget113c, UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import { SKILLS_SrvDo_DruidShapeShift_6FC65CE0_113c } from '../../../src/d2kern-113c/game/k2-w3b4-113c.ts'
import { SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c } from '../../../src/d2kern-113c/game/k2-w4b6-113c.ts'
import {
  SUNIT_AllocUnitData113c,
  UNIT_GetPosX113c,
  UNIT_GetPosY113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'

function createHydratedBridge(
  areaId = 2,
  initialSkillLevels?: Readonly<Record<number, number>>,
): {
  bridge: D2gsKernelBridge113c
  pGame: number
  pPlayer: number
} {
  const bridge = new D2gsKernelBridge113c({
    areaId,
    initSeed: 12345,
    ...(initialSkillLevels !== undefined ? { initialSkillLevels } : {}),
  })
  const conn = bridge.connectD2gsAdapter({
    defaultCharName: 'Oracle',
    defaultCharClass: 5,
  })
  for (let i = 0; i < 4; i++) bridge.stepFrame()
  bridge.drainUncompressedS2CPackets()
  return {
    bridge,
    pGame: bridge.pGame >>> 0,
    pPlayer: conn.handle.getPlayerPtr() >>> 0,
  }
}

describe('[#2100] K9-6 Expansion kernel parity regressions', () => {
  it('1. 0x6FCBE8E0 dispatches both Armageddon (0x6FC65850) and Hurricane (0x6FC65AF0) Event 5 directly and cancels stale Event 5 nodes', () => {
    const { bridge, pGame, pPlayer } = createHydratedBridge(2, { 249: 1, 250: 1 })
    const m = bridge.m
    const curFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0

    const countEvent5ByArg14 = (skillId: number): number => {
      let count = 0
      let ev = m.u32((pPlayer + 0xdc) >>> 0) >>> 0
      while (ev !== 0) {
        if (m.u8(ev) === 5 && (m.u32((ev + 0x14) >>> 0) | 0) === skillId) count++
        ev = m.u32((ev + 0x24) >>> 0) >>> 0
      }
      return count
    }

    EVENT_SetEventFull113c(m, pGame, pPlayer, 5, (curFrame + 20) >>> 0, 0, 249, 1)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 5, (curFrame + 25) >>> 0, 0, 250, 1)
    expect(countEvent5ByArg14(249)).toBe(1)
    expect(countEvent5ByArg14(250)).toBe(1)

    // With nSkillLevel = 0, 0x6FC65850 (Armageddon) cancels Event 5 arg14=249 and returns 0 (NOT raw pfn)
    const rcArmageddon = SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(
      m,
      pGame,
      pPlayer,
      249,
      0,
    )
    expect(rcArmageddon).toBe(0)
    expect(countEvent5ByArg14(249)).toBe(0)
    expect(countEvent5ByArg14(250)).toBe(1)

    // With nSkillLevel = 0, 0x6FC65AF0 (Hurricane) cancels Event 5 arg14=250 and returns 0 (NOT raw pfn)
    const rcHurricane = SKILLS_DispatchStateOnSrvDoFuncForSkill_6FCBE8E0_113c(
      m,
      pGame,
      pPlayer,
      250,
      0,
    )
    expect(rcHurricane).toBe(0)
    expect(countEvent5ByArg14(250)).toBe(0)
  })

  it('2. 0x6FCFD0D4 Monster Block (mode 6) passes pTarget=0 while Knockback (mode 13) passes pAttacker', () => {
    const { bridge, pGame, pPlayer } = createHydratedBridge(2)
    const m = bridge.m
    const px = UNIT_GetPosX113c(m, pPlayer) | 0
    const py = UNIT_GetPosY113c(m, pPlayer) | 0
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    const pFallen = SUNIT_AllocUnitData113c(m, UNIT_MONSTER, 19, (px + 2) | 0, py, pGame, pRoom, 1, 0, 0) >>> 0
    expect(pFallen).toBeGreaterThan(0)
    m.set(pFallen, D2UnitStrc.dwAnimMode, 1) // MONMODE_NEUTRAL (alive)
    const attId = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
    const defId = m.get(pFallen, D2UnitStrc.dwUnitId) >>> 0

    const runFlags = (wResultFlags: number): Array<{ mode: number; target: number }> => {
      const pCombat = m.alloc(D2CombatStrc_SIZE_113C)
      m.fill(pCombat, D2CombatStrc_SIZE_113C, 0)
      m.setU32(pCombat + 0x00, pGame)
      m.setU32(pCombat + 0x04, UNIT_PLAYER)
      m.setU32(pCombat + 0x08, attId)
      m.setU32(pCombat + 0x0c, UNIT_MONSTER)
      m.setU32(pCombat + 0x10, defId)
      const pDmg = pCombat + 0x14
      m.set(pDmg, D2DamageStrc.wResultFlags, wResultFlags)
      SUNITDMG_PrependCombatNode113c(m, pPlayer, pCombat)
      const calls: Array<{ mode: number; target: number }> = []
      SUNITDMG_ExecuteEvents113c(m, pGame, pPlayer, pFallen, 1, 0, {
        onMonsterStartMode: (_mem, _pg, _def, mode, target) => {
          calls.push({ mode, target: target ?? 0 })
        },
      })
      return calls
    }

    // Block (0x10): mode 6 MUST receive pTarget = 0 (D2Game:0x6FCFD0D4..0x6FCFD0E9)
    expect(runFlags(0x10)).toEqual([{ mode: 6, target: 0 }])
    // Knockback (0x08): mode 13 MUST receive pTarget = pPlayer (D2Game:0x6FCFD07F)
    expect(runFlags(0x08)).toEqual([{ mode: 13, target: pPlayer }])
  })

  it('3. 0x6FC65CE0 cancels Event 5 by nSkillId (preserving Hurricane 250 when Armageddon 249 is cast)', () => {
    const { bridge, pGame, pPlayer } = createHydratedBridge(2, { 249: 1, 250: 1 })
    const m = bridge.m

    const curFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
    EVENT_SetEventFull113c(m, pGame, pPlayer, 5, (curFrame + 20) >>> 0, 0, 250, 1)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 5, (curFrame + 25) >>> 0, 0, 249, 1)

    const pArmageddonSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(m, pPlayer, 249) >>> 0
    expect(pArmageddonSkill).toBeGreaterThan(0)
    SKILLS_SetUsedSkillMemPort113c(m, pPlayer, pArmageddonSkill)

    const countEvent5ByArg14 = (skillId: number): number => {
      let count = 0
      let ev = m.u32((pPlayer + 0xdc) >>> 0) >>> 0
      while (ev !== 0) {
        if (m.u8(ev) === 5 && (m.u32((ev + 0x14) >>> 0) | 0) === skillId) count++
        ev = m.u32((ev + 0x24) >>> 0) >>> 0
      }
      return count
    }

    // Cast Armageddon (249) via 0x6FC65CE0: must replace Armageddon's Event 5 while preserving Hurricane (250)
    const rc = SKILLS_SrvDo_DruidShapeShift_6FC65CE0_113c(m, pGame, pPlayer, 249, 1)
    expect(rc).toBe(1)
    expect(countEvent5ByArg14(249)).toBe(1)
    expect(countEvent5ByArg14(250)).toBe(1)
  })

  it('4. 0x6FCFD450 runs hydrated DLL-ABI for UNIT_MONSTER attackers and 0x6FCD20F2 melee range rejects Spirit Wolf at dx=2, dy=4', () => {
    const { bridge, pGame, pPlayer } = createHydratedBridge(2)
    const m = bridge.m
    const px = UNIT_GetPosX113c(m, pPlayer) | 0
    const py = UNIT_GetPosY113c(m, pPlayer) | 0
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0

    // Spawn a Spirit Wolf (420) and a Zombie (5) at dx=2, dy=4
    const pWolf = SUNIT_AllocUnitData113c(m, UNIT_MONSTER, 420, px, py, pGame, pRoom, 1, 0, 0) >>> 0
    const pZombie = SUNIT_AllocUnitData113c(m, UNIT_MONSTER, 5, (px + 2) | 0, (py + 4) | 0, pGame, pRoom, 1, 0, 0) >>> 0
    expect(pWolf).toBeGreaterThan(0)
    expect(pZombie).toBeGreaterThan(0)
    PATH_SetPrecisionPosAndRecacheRoom113c(
      m,
      m.get(pWolf, D2UnitStrc.pPath),
      (px << 16) >>> 0,
      (py << 16) >>> 0,
      pRoom,
    )
    PATH_SetPrecisionPosAndRecacheRoom113c(
      m,
      m.get(pZombie, D2UnitStrc.pPath),
      (((px + 2) | 0) << 16) >>> 0,
      (((py + 4) | 0) << 16) >>> 0,
      pRoom,
    )

    // 4a. D2Common.#10345 (called at D2Game:0x6FCD20F2 inside 0x6FCD1C90): dx=2, dy=4 is NOT in melee range
    expect(UNITS_CanUnitMeleeAttackTarget113c(m, pWolf, pZombie, 0)).toBe(0)

    // 4b. 0x6FCFD450 hydrated DLL-ABI parity for UNIT_MONSTER attackers without explicit dllAbi=true
    const pDmg = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwHitFlags, 0x02) // Blade Shield template bit 0x02
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x25) // HIT | GETHIT | ResultFlags=32
    m.set(pDmg, D2DamageStrc.dwPhysDamage, 0x0500) // Pre-filled skill physical damage

    SUNITDMG_FillDamageValues113c(m, pGame, pWolf, pZombie, pDmg, 0, 32)
    // Authentic 1.13c 0x6FCFD8FE quirk yields dwBurnDamage === 2 (legacy fallback wrote 0)
    expect(m.get(pDmg, D2DamageStrc.dwBurnDamage) | 0).toBe(2)
    expect((m.get(pDmg, D2DamageStrc.dwHitFlags) & 0x20) !== 0).toBe(true)
    expect(m.get(pDmg, D2DamageStrc.dwPhysDamage) | 0).toBeGreaterThan(0)
  })
})
