/**
 * Issue #2224: Act 2 mercenary mid-Jab (`mode=14`) town-portal warp and stale `S2C 0x4D` / `0x4C`.
 *
 * Verified against Diablo II v1.13c `D2Game.dll` (`ImageBase=0x6FC20000`) and `D2Common.dll`
 * (`ImageBase=0x6FD50000`):
 * - `PETS_WarpPetUnitToRoomAndCoord` (`D2Game:0x6FCB71F0`) preserves `dwAnimMode=14`, `pUsedSkill`,
 *   and `EVENT_MODE_STEP` on town warp; on non-action frames `NET_SendMonsterSkillCastPacket4COr4D`
 *   (`D2Game:0x6FD134C0`) legitimately emits 17-byte `S2C 0x4D`.
 * - On an in-town or `NULL`-room abort of a non-`InTown` skill (`pSkillsTxt[+0x05] & 1 === 0`),
 *   `SKILLS_ExecuteSkillDoFunc` (`D2Game:0x6FCC19A0`, when `uType in {0, 1}`, `pUsedSkill != 0`,
 *   `(dwFlags & 1) === 0`) and `SKILLS_ExecuteSkillStart` (`D2Game:0x6FCBFD00`) must call
 *   `SKILLS_SetUsedSkill(pUnit, NULL)` (`D2Common:0x6FD803E0`) — plus
 *   `PLAYER_StartModeAtCoords(pGame, pUnit, 0, PLRMODE_TNEUTRAL=5, 0, 0, 1)` (`D2Game:0x6FC98550`)
 *   for `UNIT_PLAYER` only — while keeping `UNIT_MONSTER`'s `dwAnimMode` unchanged until anim end.
 * - `SKILLS_DoUsedSkillActionK3_113c` and `stepTargetedMissileKeyframeK3_113c` must not return
 *   early before delegating to `SKILLS_DoUsedSkillAction113c` (`D2Game:0x6FCC2060`), so cleanup
 *   and `SKILLS_SetSkillDelayTimer113c` (`D2Game:0x6FCBF3B0`) still execute while inline
 *   `wSrvMissile` spawning and `dwFlags |= 0x40` stay suppressed.
 */

import { describe, expect, it } from 'vitest'

import { D2CommonAssertError } from '../../../src/server/common/inline-helpers.ts'
import {
  DUNGEON_CheckRoomIsTownMemPort113c,
  SKILLS_GetUsedSkillMemPort113c,
  SKILLS_SetUsedSkillMemPort113c,
} from '../../../src/server/common/k0-d2common-memports.ts'
import { STATLIST_SetUnitStat113c } from '../../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_SetUnitAnimMode113c,
} from '../../../src/server/common/unit.ts'
import {
  SKILLS_DoUsedSkillAction113c,
  SKILLS_ExecuteSkillDoFunc113c,
  SKILLS_ExecuteSkillStart113c,
} from '../../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../../src/server/game/game-strc.ts'
import type { K2GapMeleeDotHooks113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import { MONSTER_StepSkillCastAnim_6FC96F20_113c } from '../../../src/server/game/k2-w3b7-113c.ts'
import { PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import { NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c } from '../../../src/server/game/k2-w5b10-113c.ts'
import { SKILLS_DoUsedSkillActionK3_113c } from '../../../src/server/game/k3-p52-sorc-handlers-113c.ts'
import { SKILLS_GetRecordPtrFast113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { bindRoomCollisionGrid113c } from '../../../src/server/game/tables-bootstrap-113c.ts'
import {
  EVENT_GetNextEventFrame113c,
  EVENT_SetEventFull113c,
} from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DynamicPathStrc,
  D2GameStrc,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'

const LEVEL_LUT_GHOLEIN = 40
const LEVEL_ROCKY_WASTE = 41

const CLASS_ROGUE_HIRE = 271
const CLASS_ACT2_HIRE = 338
const CLASS_ACT3_HIRE = 359
const CLASS_DRUID_BEAR = 428
const CLASS_ACT5_HIRE = 560

const SKILL_FIRE_ARROW = 7
const SKILL_JAB = 10
const SKILL_TELEKINESIS = 43
const SKILL_FIRE_BALL = 47
const SKILL_THUNDER_STORM = 57
const SKILL_BASH = 126
const SKILL_FIRE_BLAST = 251
const SKILL_BEAR_SMITE = 326

const PLRMODE_TNEUTRAL = 5
const PLRMODE_CAST = 10
const MONMODE_DEATH = 0
const MONMODE_NEUTRAL = 1
const MONMODE_ATTACK1 = 4
const MONMODE_ATTACK2 = 5
const MONMODE_CAST = 7
const MONMODE_DEAD = 12
const MONMODE_SEQUENCE = 14

const UNITFLAG_SKILLMODE = 0x40
const EVENT_MODE_STEP = 0
const EVENT_AI = 2
const EVENT_PERIODIC_SKILL = 8

const EMPTY_K3_HOOKS: K2GapMeleeDotHooks113c = {}

interface KernelFixture {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly m: Memory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pRoom: number
}

function createFixture(areaId: number, x = 5163, y = 5061): KernelFixture {
  const adapter = new LocalKernelD2gsAdapter113c({ areaId, x, y, classId: 1 })
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame
  const pPlayer = adapter.handle.getPlayerPtr()
  const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
  // Provide ample mana (256ths) so non-town / start checks do not abort on mana exhaustion.
  STATLIST_SetUnitStat113c(m, pPlayer, 8, 500 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 9, 500 << 8, 0)
  return { adapter, m, pGame, pPlayer, pRoom }
}

function spawnUnit(
  fix: KernelFixture,
  classId: number,
  x: number,
  y: number,
  unitId?: number,
): { readonly pUnit: number; readonly pPath: number } {
  const opts =
    unitId !== undefined
      ? { classId, x, y, hp: 500, maxHp: 500, unitId }
      : { classId, x, y, hp: 500, maxHp: 500 }
  const spawned = fix.adapter.bridge.createKernelMonsterInRoom(opts)
  const pUnit = spawned.pMonster >>> 0
  const pPath = fix.m.get(pUnit, D2UnitStrc.pPath) >>> 0
  return { pUnit, pPath }
}

function bindUsedSkill(
  m: Memory113c,
  pUnit: number,
  skillId: number,
  level: number,
  flags = 0,
): number {
  if ((m.u32((pUnit + 0xa8) >>> 0) >>> 0) === 0) {
    const pSkillList = m.alloc(0x20) >>> 0
    m.fill(pSkillList, 0x20, 0)
    m.setU32((pUnit + 0xa8) >>> 0, pSkillList)
  }
  const pTxt = SKILLS_GetRecordPtrFast113c(m, skillId) >>> 0
  expect(pTxt).not.toBe(0)
  const pSkill = m.alloc(0x40) >>> 0
  m.fill(pSkill, 0x40, 0)
  m.setU32(pSkill, pTxt)
  m.setU32((pSkill + 0x0c) >>> 0, flags >>> 0)
  m.setU32((pSkill + 0x28) >>> 0, level >>> 0)
  m.setU32((pSkill + 0x34) >>> 0, 0xffffffff)
  SKILLS_SetUsedSkillMemPort113c(m, pUnit, pSkill)
  return pSkill
}

function allocPeerRoom(
  fix: KernelFixture,
  levelId: number,
  subX: number,
  subY: number,
  subW = 80,
  subH = 80,
): number {
  const m = fix.m
  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
  m.fill(pRoom, D2ActiveRoomStrc_SIZE, 0)
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
  m.fill(pRoomEx, D2RoomExStrc_SIZE, 0)
  const pLevel = m.alloc(0x230) >>> 0
  m.fill(pLevel, 0x230, 0)

  // Preserve pDrlg pointer from the fixture's existing level if present.
  const pBaseRoomEx = m.get(fix.pRoom, D2ActiveRoomStrc.pRoomEx) >>> 0
  const pBaseLevel = pBaseRoomEx !== 0 ? (m.get(pBaseRoomEx, D2RoomExStrc.pLevel) >>> 0) : 0
  if (pBaseLevel !== 0) {
    m.setU32((pLevel + 0x14) >>> 0, m.u32((pBaseLevel + 0x14) >>> 0))
  }
  m.setU32((pLevel + 0x1d0) >>> 0, levelId >>> 0)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)

  const ppNear = m.alloc(4) >>> 0
  m.setU32(ppNear, pRoom)
  m.set(pRoom, D2ActiveRoomStrc.ppRoomsNear, ppNear)
  m.set(pRoom, D2ActiveRoomStrc.nRoomsNear, 1)

  const pAct = m.get(fix.pRoom, D2ActiveRoomStrc.pAct) >>> 0
  m.set(pRoom, D2ActiveRoomStrc.pAct, pAct)

  const pCoords = m.alloc(0x40) >>> 0
  m.fill(pCoords, 0x40, 0)
  m.setU32((pCoords + 0x00) >>> 0, subX >>> 0)
  m.setU32((pCoords + 0x04) >>> 0, subY >>> 0)
  m.setU32((pCoords + 0x08) >>> 0, subW >>> 0)
  m.setU32((pCoords + 0x0c) >>> 0, subH >>> 0)
  m.setU32((pCoords + 0x10) >>> 0, Math.trunc(subX / 5) >>> 0)
  m.setU32((pCoords + 0x14) >>> 0, Math.trunc(subY / 5) >>> 0)
  m.setU32((pCoords + 0x18) >>> 0, Math.trunc(subW / 5) >>> 0)
  m.setU32((pCoords + 0x1c) >>> 0, Math.trunc(subH / 5) >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)

  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, subX >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, subY >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, subW >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, subH >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nTileX, Math.trunc(subX / 5) >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nTileY, Math.trunc(subY / 5) >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nTileWidth, Math.trunc(subW / 5) >>> 0)
  m.set(pRoom, D2ActiveRoomStrc.nTileHeight, Math.trunc(subH / 5) >>> 0)

  bindRoomCollisionGrid113c(m, pRoom, subX, subY, subW, subH, () => 0)
  return pRoom
}

function allocClientQueue(m: Memory113c, pGame: number): { readonly pClient: number; readonly pQueue: number } {
  const pClient = m.alloc(0x200) >>> 0
  m.fill(pClient, 0x200, 0)
  const pQueue = m.alloc(0x40c) >>> 0
  m.fill(pQueue, 0x40c, 0)
  m.setU32((pClient + 0x1a8) >>> 0, pGame >>> 0)
  m.setU32((pClient + 0x1bc) >>> 0, pQueue >>> 0)
  return { pClient, pQueue }
}

function attachClientToRoom(m: Memory113c, pRoom: number, pClient: number): void {
  const ppClients = m.alloc(4) >>> 0
  m.setU32(ppClients, pClient >>> 0)
  m.setU32((pRoom + 0x48) >>> 0, ppClients)
  m.setU32((pRoom + 0x78) >>> 0, 1)
}

function countActiveMissiles(m: Memory113c, pGame: number): number {
  // D2Game:0x6FD1B014[3] = 0x1920 (UNIT_MISSILE; slot 3 of pUnitHash at 0x1720 is UNIT_ITEM).
  const missileHashOff = SUNIT_HASH_OFFSET_BY_TYPE_113C[3]!
  let count = 0
  for (let b = 0; b < 128; b++) {
    let cur = m.u32((pGame + missileHashOff + b * 4) >>> 0) >>> 0
    let guard = 0
    while (cur !== 0 && guard++ < 512) {
      count++
      cur = m.get(cur, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  return count
}

function clearSkillModeFlag(m: Memory113c, pUnit: number): void {
  const flags = m.get(pUnit, D2UnitStrc.dwFlags) >>> 0
  m.set(pUnit, D2UnitStrc.dwFlags, (flags & ~UNITFLAG_SKILLMODE) >>> 0)
}

function runWithVaTrace<T>(fn: () => T): { readonly result: T; readonly vas: Set<string> } {
  let result!: T
  let vas!: Set<string>
  beginVaTrace113c()
  try {
    result = fn()
  } finally {
    vas = endVaTrace113c()
  }
  return { result, vas }
}

describe('Issue #2224: in-town skill abort clears pUsedSkill and preserves merc mode=14', () => {
  it.each([
    {
      label: 'SKILLS_ExecuteSkillDoFunc113c',
      invoke: (m: Memory113c, pMerc: number, pGame: number) =>
        SKILLS_ExecuteSkillDoFunc113c(m, pMerc, pGame, SKILL_JAB, 22, 1, 0, 0),
    },
    {
      label: 'SKILLS_DoUsedSkillActionK3_113c',
      invoke: (m: Memory113c, pMerc: number, pGame: number) =>
        SKILLS_DoUsedSkillActionK3_113c(m, pMerc, pGame, EMPTY_K3_HOOKS),
    },
  ])(
    'T1 ($label): Act 2 merc mid-Jab in L40 clears pUsedSkill, keeps mode=14, and suppresses stale 0x4D/0x4C',
    ({ invoke }) => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061, 29)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetX, 7577)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetY, 5047)
      bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

      const rc = invoke(fix.m, merc.pUnit, fix.pGame)
      expect(rc).toBe(0)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
      expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_SEQUENCE)

      const client = allocClientQueue(fix.m, fix.pGame)
      NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c(fix.m, merc.pUnit, client.pClient, 0)
      expect(fix.m.u32(client.pQueue)).toBe(0)

      attachClientToRoom(fix.m, fix.pRoom, client.pClient)
      NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c(
        fix.m,
        merc.pUnit,
        client.pClient,
        fix.pPlayer,
      )
      expect(fix.m.u32(client.pQueue)).toBe(0)
    },
  )

  it('T2: PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c into L40 preserves mode=14, pUsedSkill, EVENT_MODE_STEP, and emits 17-byte S2C 0x4D on non-action frames', () => {
    const fix = createFixture(LEVEL_ROCKY_WASTE, 7560, 5040)
    const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 7562, 5042, 29)
    fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
    fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetX, 7577)
    fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetY, 5047)
    const pSkill = bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

    const curFrame = fix.m.get(fix.pGame, D2GameStrc.dwGameFrame) >>> 0
    EVENT_SetEventFull113c(fix.m, fix.pGame, merc.pUnit, EVENT_MODE_STEP, (curFrame + 3) >>> 0, 0, 0, 0)

    const pTownRoom = allocPeerRoom(fix, LEVEL_LUT_GHOLEIN, 5120, 5020)
    expect(DUNGEON_CheckRoomIsTownMemPort113c(fix.m, pTownRoom)).toBe(1)

    PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c(fix.m, merc.pUnit, pTownRoom, fix.pGame, 5163, 5061)

    expect(UNITS_GetRoom113c(fix.m, merc.pUnit) >>> 0).toBe(pTownRoom)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_SEQUENCE)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(pSkill)
    expect(EVENT_GetNextEventFrame113c(fix.m, merc.pUnit, EVENT_MODE_STEP)).toBe((curFrame + 3) >>> 0)
    expect(EVENT_GetNextEventFrame113c(fix.m, merc.pUnit, EVENT_AI)).toBe(0)

    const client = allocClientQueue(fix.m, fix.pGame)
    NET_SendMonsterSkillCastPacket4COr4D_6FD134C0_113c(fix.m, merc.pUnit, client.pClient, 0)
    expect(fix.m.u32(client.pQueue)).toBe(17)
    const pkt = (client.pQueue + 4) >>> 0
    expect(fix.m.u8(pkt)).toBe(0x4d)
    expect(fix.m.u8((pkt + 1) >>> 0)).toBe(1)
    expect(fix.m.u32((pkt + 2) >>> 0)).toBe(29)
    expect(fix.m.u32((pkt + 6) >>> 0)).toBe(SKILL_JAB)
    expect(fix.m.u8((pkt + 10) >>> 0)).toBe(22)
  })

  it('T3: MONSTER_StepSkillCastAnim_6FC96F20_113c clears pUsedSkill on town action frame and transitions to mode=1 on anim finish', () => {
    const fix = createFixture(LEVEL_LUT_GHOLEIN)
    const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061, 29)
    fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
    fix.m.set(merc.pUnit, D2UnitStrc.pAnimSeq, 0)
    fix.m.set(merc.pUnit, D2UnitStrc.dwFramePrecise, 0)
    fix.m.set(merc.pUnit, D2UnitStrc.wAnimSpeed, 0x100)
    fix.m.set(merc.pUnit, D2UnitStrc.dwFrameCountPrecise, 0x400)
    clearSkillModeFlag(fix.m, merc.pUnit)
    fix.m.setU8((merc.pUnit + 0x4e) >>> 0, 1)
    bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

    const onAction = (mem: Memory113c, mon: number, pg: number): void => {
      SKILLS_DoUsedSkillActionK3_113c(mem, mon, pg, EMPTY_K3_HOOKS)
    }

    const rcAction = MONSTER_StepSkillCastAnim_6FC96F20_113c(fix.m, fix.pGame, merc.pUnit, undefined, {
      onDoUsedSkillAction: onAction,
    })
    expect(rcAction).toBe(1)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_SEQUENCE)

    fix.m.setU8((merc.pUnit + 0x4e) >>> 0, 0)
    let finishedRc = 0
    for (let i = 0; i < 16; i++) {
      finishedRc = MONSTER_StepSkillCastAnim_6FC96F20_113c(fix.m, fix.pGame, merc.pUnit, undefined, {
        onDoUsedSkillAction: onAction,
      })
      if (finishedRc === 2) break
    }
    expect(finishedRc).toBe(2)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_NEUTRAL)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
  })

  it('T4: round-trip to L41 after in-town thrust #1 abort does not execute ghost thrust #2 or mutate tSeed', () => {
    const fix = createFixture(LEVEL_ROCKY_WASTE, 7560, 5040)
    const pFieldRoom = fix.pRoom
    const pTownRoom = allocPeerRoom(fix, LEVEL_LUT_GHOLEIN, 5120, 5020)
    const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 7562, 5042, 29)
    const target = spawnUnit(fix, 19, 7563, 5042, 49)

    fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
    fix.m.set(merc.pPath, D2DynamicPathStrc.pTargetUnit, target.pUnit)
    fix.m.set(merc.pPath, D2DynamicPathStrc.dwTargetType, 1)
    fix.m.set(merc.pPath, D2DynamicPathStrc.dwTargetId, 49)
    bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

    PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c(fix.m, merc.pUnit, pTownRoom, fix.pGame, 5163, 5061)
    expect(SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS)).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)

    PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c(fix.m, merc.pUnit, pFieldRoom, fix.pGame, 7562, 5042)
    fix.m.set(merc.pPath, D2DynamicPathStrc.pTargetUnit, target.pUnit)
    const seedLoBefore = fix.m.get(merc.pUnit, D2UnitStrc.seedLo) >>> 0
    const seedHiBefore = fix.m.get(merc.pUnit, D2UnitStrc.seedHi) >>> 0

    const traced = runWithVaTrace(() =>
      SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS),
    )
    expect(traced.result).toBe(0)
    expect(traced.vas.has('D2Game:0x6FCC19A0')).toBe(false)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.seedLo) >>> 0).toBe(seedLoBefore)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.seedHi) >>> 0).toBe(seedHiBefore)
  })

  it('T5: Act 3 merc Fire Ball (47) aborted in L40 suppresses inline wSrvMissile and dwFlags 0x40, clears pUsedSkill, keeps mode=7', () => {
    const fix = createFixture(LEVEL_LUT_GHOLEIN)
    const merc = spawnUnit(fix, CLASS_ACT3_HIRE, 5163, 5061, 31)
    fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_CAST)
    fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetX, 5170)
    fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetY, 5065)
    clearSkillModeFlag(fix.m, merc.pUnit)
    bindUsedSkill(fix.m, merc.pUnit, SKILL_FIRE_BALL, 12)

    const missilesBefore = countActiveMissiles(fix.m, fix.pGame)
    const traced = runWithVaTrace(() =>
      SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS),
    )
    expect(traced.result).toBe(0)
    expect(countActiveMissiles(fix.m, fix.pGame)).toBe(missilesBefore)
    expect(traced.vas.has('D2Game:0x6FCC28F0')).toBe(false)
    expect(traced.vas.has('D2Game:0x6FCC1880')).toBe(false)
    expect(traced.vas.has('D2Game:0x6FC8F930')).toBe(false)
    expect((fix.m.get(merc.pUnit, D2UnitStrc.dwFlags) & UNITFLAG_SKILLMODE) >>> 0).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_CAST)
  })

  it.each([
    {
      label: 'SKILLS_ExecuteSkillDoFunc113c',
      invoke: (m: Memory113c, pPlayer: number, pGame: number) =>
        SKILLS_ExecuteSkillDoFunc113c(m, pPlayer, pGame, SKILL_JAB, 1, 1, 0, 0),
    },
    {
      label: 'SKILLS_DoUsedSkillActionK3_113c',
      invoke: (m: Memory113c, pPlayer: number, pGame: number) =>
        SKILLS_DoUsedSkillActionK3_113c(m, pPlayer, pGame, EMPTY_K3_HOOKS),
    },
  ])(
    'T6 ($label): UNIT_PLAYER town abort clears pUsedSkill and transitions to PLRMODE_TNEUTRAL (5)',
    ({ invoke }) => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
      clearSkillModeFlag(fix.m, fix.pPlayer)
      bindUsedSkill(fix.m, fix.pPlayer, SKILL_JAB, 1)

      const rc = invoke(fix.m, fix.pPlayer, fix.pGame)
      expect(rc).toBe(0)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer)).toBe(0)
      expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_TNEUTRAL)
    },
  )

  describe('T7: pRoom === 0, InTown === 1, dwFlags & 1, and pUsedSkill === 0 gate rules', () => {
    it.each([
      {
        label: 'SKILLS_ExecuteSkillDoFunc113c',
        invoke: (m: Memory113c, pUnit: number, pGame: number) =>
          SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, SKILL_JAB, 22, 1, 0, 0),
      },
      {
        label: 'SKILLS_DoUsedSkillActionK3_113c',
        invoke: (m: Memory113c, pUnit: number, pGame: number) =>
          SKILLS_DoUsedSkillActionK3_113c(m, pUnit, pGame, EMPTY_K3_HOOKS),
      },
    ])('$label: non-InTown skill with pRoom === 0 aborts and clears pUsedSkill', ({ invoke }) => {
      const fix = createFixture(LEVEL_ROCKY_WASTE)
      const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      fix.m.set(merc.pPath, D2DynamicPathStrc.pRoom, 0)
      bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

      expect(invoke(fix.m, merc.pUnit, fix.pGame)).toBe(0)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
      expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_SEQUENCE)
    })

    it.each([
      {
        label: 'InTown=0, dwFlags&1=1, town room',
        skillId: SKILL_JAB,
        skillFlags: 1,
        nullRoom: false,
        clearUsed: false,
      },
      {
        label: 'InTown=1, town room',
        skillId: SKILL_TELEKINESIS,
        skillFlags: 0,
        nullRoom: false,
        clearUsed: false,
      },
      {
        label: 'InTown=1, pRoom === 0',
        skillId: SKILL_TELEKINESIS,
        skillFlags: 0,
        nullRoom: true,
        clearUsed: false,
      },
      {
        label: 'InTown=0, pUsedSkill === 0, town room',
        skillId: SKILL_JAB,
        skillFlags: 0,
        nullRoom: false,
        clearUsed: true,
      },
    ])(
      'SKILLS_ExecuteSkillDoFunc113c skips town gate when $label',
      ({ skillId, skillFlags, nullRoom, clearUsed }) => {
        const fix = createFixture(LEVEL_LUT_GHOLEIN)
        const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061)
        fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
        const pSkill = bindUsedSkill(fix.m, merc.pUnit, skillId, 5, skillFlags)
        if (clearUsed) {
          SKILLS_SetUsedSkillMemPort113c(fix.m, merc.pUnit, 0)
        }
        if (nullRoom) {
          fix.m.set(merc.pPath, D2DynamicPathStrc.pRoom, 0)
        }

        let called = 0
        const rc = SKILLS_ExecuteSkillDoFunc113c(
          fix.m,
          merc.pUnit,
          fix.pGame,
          skillId,
          5,
          1,
          0,
          0,
          () => {
            called++
            return 1
          },
        )
        expect(rc).toBe(1)
        expect(called).toBe(1)
        expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(clearUsed ? 0 : pSkill)
      },
    )

    it('SKILLS_DoUsedSkillActionK3_113c delegates instead of returning early when dwFlags & 1 === 1 in town', () => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      const pSkill = bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22, 1)

      const traced = runWithVaTrace(() =>
        SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS),
      )
      expect(traced.vas.has('D2Game:0x6FCC2060')).toBe(true)
      expect(traced.vas.has('D2Game:0x6FCC19A0')).toBe(true)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(pSkill)
    })
  })

  it('T8: SKILLS_ExecuteSkillStart113c (0x6FCBFD00) clears pUsedSkill in town (keeping monster mode, resetting player to 5) and preserves pUsedSkill on pRoom === 0 or InTown === 1', () => {
    const fix = createFixture(LEVEL_LUT_GHOLEIN)
    const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061)
    fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
    bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

    expect(SKILLS_ExecuteSkillStart113c(fix.m, SKILL_JAB, fix.pGame, merc.pUnit, 22, 1)).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit)).toBe(0)
    expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(MONMODE_SEQUENCE)

    fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
    bindUsedSkill(fix.m, fix.pPlayer, SKILL_JAB, 1)
    expect(SKILLS_ExecuteSkillStart113c(fix.m, SKILL_JAB, fix.pGame, fix.pPlayer, 1, 1)).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer)).toBe(0)
    expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_TNEUTRAL)

    // Control: InTown=1 succeeds and keeps pUsedSkill.
    const pTk = bindUsedSkill(fix.m, merc.pUnit, SKILL_TELEKINESIS, 1)
    let stCalled = 0
    expect(
      SKILLS_ExecuteSkillStart113c(fix.m, SKILL_TELEKINESIS, fix.pGame, merc.pUnit, 1, 1, () => {
        stCalled++
        return 1
      }),
    ).toBe(1)
    expect(stCalled).toBe(1)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(pTk)

    // Control (D2Game:0x6FCBFD23): pRoom === 0 returns 0 early without clearing pUsedSkill.
    const pJab = bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)
    fix.m.set(merc.pPath, D2DynamicPathStrc.pRoom, 0)
    expect(SKILLS_ExecuteSkillStart113c(fix.m, SKILL_JAB, fix.pGame, merc.pUnit, 22, 1)).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(pJab)
  })

  describe('T9: non-town control, dead/dying warp, and sibling pets/mercs in town', () => {
    it('non-town L41 keeps pUsedSkill and runs SrvDo', () => {
      const fix = createFixture(LEVEL_ROCKY_WASTE)
      const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      const pSkill = bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

      let called = 0
      const rc = SKILLS_ExecuteSkillDoFunc113c(
        fix.m,
        merc.pUnit,
        fix.pGame,
        SKILL_JAB,
        22,
        1,
        0,
        0,
        () => {
          called++
          return 1
        },
      )
      expect(rc).toBe(1)
      expect(called).toBe(1)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, merc.pUnit) >>> 0).toBe(pSkill)
    })

    it('non-town L41 Fire Ball (47) spawns a missile counted by countActiveMissiles', () => {
      const fix = createFixture(LEVEL_ROCKY_WASTE)
      const merc = spawnUnit(fix, CLASS_ACT3_HIRE, 5163, 5061)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_CAST)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetX, 5170)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetY, 5065)
      clearSkillModeFlag(fix.m, merc.pUnit)
      bindUsedSkill(fix.m, merc.pUnit, SKILL_FIRE_BALL, 12)

      const before = countActiveMissiles(fix.m, fix.pGame)
      expect(SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS)).toBe(1)
      expect(countActiveMissiles(fix.m, fix.pGame)).toBeGreaterThanOrEqual(before + 1)
    })

    it.each([MONMODE_DEATH, MONMODE_DEAD])(
      'dead/dying merc (mode=%i) warped via 0x6FCB71F0 into L40 schedules no EVENT_AI',
      (deadMode) => {
        const fix = createFixture(LEVEL_ROCKY_WASTE, 7560, 5040)
        const pTownRoom = allocPeerRoom(fix, LEVEL_LUT_GHOLEIN, 5120, 5020)
        const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 7562, 5042)
        fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, deadMode)
        if (deadMode === MONMODE_DEAD) {
          fix.m.set(merc.pUnit, D2UnitStrc.dwFlags, (fix.m.get(merc.pUnit, D2UnitStrc.dwFlags) | 0x10000) >>> 0)
        }
        PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c(
          fix.m,
          merc.pUnit,
          pTownRoom,
          fix.pGame,
          5163,
          5061,
        )
        expect(fix.m.get(merc.pUnit, D2UnitStrc.dwAnimMode)).toBe(deadMode)
        expect(EVENT_GetNextEventFrame113c(fix.m, merc.pUnit, EVENT_AI)).toBe(0)
      },
    )

    it.each([
      { label: 'Druid Bear (428) BearSmite', classId: CLASS_DRUID_BEAR, skillId: SKILL_BEAR_SMITE, mode: MONMODE_SEQUENCE },
      { label: 'Act 5 Barb (560) Bash', classId: CLASS_ACT5_HIRE, skillId: SKILL_BASH, mode: MONMODE_ATTACK2 },
      { label: 'Act 1 Rogue (271) Fire Arrow', classId: CLASS_ROGUE_HIRE, skillId: SKILL_FIRE_ARROW, mode: MONMODE_ATTACK1 },
    ])('$label aborted in L40 clears pUsedSkill and preserves mode=$mode', ({ classId, skillId, mode }) => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      const pet = spawnUnit(fix, classId, 5163, 5061)
      fix.m.set(pet.pUnit, D2UnitStrc.dwAnimMode, mode)
      fix.m.set(pet.pPath, D2DynamicPathStrc.wTargetX, 5170)
      fix.m.set(pet.pPath, D2DynamicPathStrc.wTargetY, 5065)
      clearSkillModeFlag(fix.m, pet.pUnit)
      bindUsedSkill(fix.m, pet.pUnit, skillId, 10)

      const missilesBefore = countActiveMissiles(fix.m, fix.pGame)
      expect(SKILLS_DoUsedSkillActionK3_113c(fix.m, pet.pUnit, fix.pGame, EMPTY_K3_HOOKS)).toBe(0)
      expect(SKILLS_GetUsedSkillMemPort113c(fix.m, pet.pUnit)).toBe(0)
      expect(fix.m.get(pet.pUnit, D2UnitStrc.dwAnimMode)).toBe(mode)
      expect((fix.m.get(pet.pUnit, D2UnitStrc.dwFlags) & UNITFLAG_SKILLMODE) >>> 0).toBe(0)
      expect(countActiveMissiles(fix.m, fix.pGame)).toBe(missilesBefore)
    })
  })

  it('T10: Thunder Storm (57) aborted in L40 still schedules periodic timer event type 8 (no prior event 8)', () => {
    const fix = createFixture(LEVEL_LUT_GHOLEIN)
    expect(EVENT_GetNextEventFrame113c(fix.m, fix.pPlayer, EVENT_PERIODIC_SKILL)).toBe(0)
    const curFrame = fix.m.get(fix.pGame, D2GameStrc.dwGameFrame) >>> 0

    fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
    clearSkillModeFlag(fix.m, fix.pPlayer)
    bindUsedSkill(fix.m, fix.pPlayer, SKILL_THUNDER_STORM, 5)

    const rc = SKILLS_DoUsedSkillActionK3_113c(fix.m, fix.pPlayer, fix.pGame, EMPTY_K3_HOOKS)
    expect(rc).toBe(0)
    expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer)).toBe(0)
    expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_TNEUTRAL)
    expect(EVENT_GetNextEventFrame113c(fix.m, fix.pPlayer, EVENT_PERIODIC_SKILL)).toBeGreaterThan(
      curFrame,
    )
  })

  describe('T11: null/zero pointer guards and D2Common.#10511 assert contract', () => {
    it('pGame === 0 returns 0 cleanly without throwing or spawning wSrvMissile', () => {
      const fix = createFixture(LEVEL_ROCKY_WASTE)
      const merc = spawnUnit(fix, CLASS_ACT3_HIRE, 5163, 5061)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_CAST)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetX, 5170)
      fix.m.set(merc.pPath, D2DynamicPathStrc.wTargetY, 5065)
      clearSkillModeFlag(fix.m, merc.pUnit)
      bindUsedSkill(fix.m, merc.pUnit, SKILL_FIRE_BALL, 12)

      expect(SKILLS_ExecuteSkillStart113c(fix.m, SKILL_FIRE_BALL, 0, merc.pUnit, 12, 1)).toBe(0)
      expect(SKILLS_ExecuteSkillDoFunc113c(fix.m, merc.pUnit, 0, SKILL_FIRE_BALL, 12, 1, 0, 0)).toBe(0)

      const traced = runWithVaTrace(() =>
        SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, 0, EMPTY_K3_HOOKS),
      )
      expect(traced.result).toBe(0)
      expect((fix.m.get(merc.pUnit, D2UnitStrc.dwFlags) & UNITFLAG_SKILLMODE) >>> 0).toBe(0)
      expect(traced.vas.has('D2Game:0x6FCC28F0')).toBe(false)
      expect(traced.vas.has('D2Game:0x6FC8F930')).toBe(false)
    })

    it('pUnit === 0 returns 0 on SKILLS_ExecuteSkill* and throws D2CommonAssertError on SKILLS_DoUsedSkillAction*', () => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      expect(SKILLS_ExecuteSkillStart113c(fix.m, SKILL_JAB, fix.pGame, 0, 22, 1)).toBe(0)
      expect(SKILLS_ExecuteSkillDoFunc113c(fix.m, 0, fix.pGame, SKILL_JAB, 22, 1, 0, 0)).toBe(0)

      for (const call of [
        () => SKILLS_DoUsedSkillAction113c(fix.m, 0, fix.pGame),
        () => SKILLS_DoUsedSkillActionK3_113c(fix.m, 0, fix.pGame, EMPTY_K3_HOOKS),
      ]) {
        let caught: unknown
        try {
          call()
        } catch (err) {
          caught = err
        }
        expect(caught).toBeInstanceOf(D2CommonAssertError)
        const assertErr = caught as D2CommonAssertError
        expect(assertErr.file).toBe('Skills.cpp')
        expect(assertErr.line).toBe(0x65c)
      }
      // Note: direct pGame === 0 / pPlayer === 0 calls to stepTargetedMissileKeyframeK3_113c
      // require exporting it from src/server/game/replay-kernel-113c.ts (stepFallenSliceFrame113c
      // requires non-zero world.pGame and skips pUnit === 0).
    })

    it.each([357, 9999])(
      'out-of-range nSkillId=%i with loaded sgptDataTables returns 0 without clearing pUsedSkill or resetting player mode=10 in town',
      (badId) => {
        const fix = createFixture(LEVEL_LUT_GHOLEIN)

        fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
        const pJabDo = bindUsedSkill(fix.m, fix.pPlayer, SKILL_JAB, 1)
        expect(
          SKILLS_ExecuteSkillDoFunc113c(fix.m, fix.pPlayer, fix.pGame, badId, 5, 1, 0, 0),
        ).toBe(0)
        expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer) >>> 0).toBe(pJabDo)
        expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_CAST)

        fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
        const pJabStart = bindUsedSkill(fix.m, fix.pPlayer, SKILL_JAB, 1)
        expect(SKILLS_ExecuteSkillStart113c(fix.m, badId, fix.pGame, fix.pPlayer, 5, 1)).toBe(0)
        expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer) >>> 0).toBe(pJabStart)
        expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_CAST)
      },
    )
  })

  describe('T12: stepTargetedMissileKeyframeK3_113c, UNITS_SetUnitAnimMode113c dwSeqSpeed, and VA traces', () => {
    it.each([
      { label: 'town L40', areaId: LEVEL_LUT_GHOLEIN, nullRoom: false },
      { label: 'pRoom === 0 in L41', areaId: LEVEL_ROCKY_WASTE, nullRoom: true },
    ])(
      'lobbed Fire Blast (251) via PLR_EVENT_MODE_STEP in $label skips flag 0x40/spawn, clears pUsedSkill, and resets player to mode=5',
      ({ areaId, nullRoom }) => {
        const fix = createFixture(areaId)
        const pPath = fix.m.get(fix.pPlayer, D2UnitStrc.pPath) >>> 0
        fix.m.set(pPath, D2DynamicPathStrc.wTargetX, 5170)
        fix.m.set(pPath, D2DynamicPathStrc.wTargetY, 5065)
        if (nullRoom) {
          fix.m.set(pPath, D2DynamicPathStrc.pRoom, 0)
        }
        fix.m.set(fix.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
        clearSkillModeFlag(fix.m, fix.pPlayer)
        bindUsedSkill(fix.m, fix.pPlayer, SKILL_FIRE_BLAST, 1, 0)

        const nextFrame = ((fix.m.get(fix.pGame, D2GameStrc.dwGameFrame) >>> 0) + 1) >>> 0
        EVENT_SetEventFull113c(fix.m, fix.pGame, fix.pPlayer, EVENT_MODE_STEP, nextFrame, 0, 1, 0)

        const missilesBefore = countActiveMissiles(fix.m, fix.pGame)
        const traced = runWithVaTrace(() => fix.adapter.bridge.stepFrame())

        expect(traced.vas.has('D2Game:0x6FC99170')).toBe(true)
        expect(traced.vas.has('D2Game:0x6FCC1880')).toBe(false)
        expect(traced.vas.has('D2Game:0x6FC8F930')).toBe(false)
        expect(countActiveMissiles(fix.m, fix.pGame)).toBe(missilesBefore)
        expect((fix.m.get(fix.pPlayer, D2UnitStrc.dwFlags) & UNITFLAG_SKILLMODE) >>> 0).toBe(0)
        expect(SKILLS_GetUsedSkillMemPort113c(fix.m, fix.pPlayer)).toBe(0)
        expect(fix.m.get(fix.pPlayer, D2UnitStrc.dwAnimMode)).toBe(PLRMODE_TNEUTRAL)
        expect(traced.vas.has('D2Game:0x6FCC2060')).toBe(true)
        expect(traced.vas.has('D2Game:0x6FCC19A0')).toBe(true)
        expect(traced.vas.has('D2Game:0x6FCBF3B0')).toBe(true)
        expect(traced.vas.has('D2Common:0x6FD803E0')).toBe(true)
        expect(traced.vas.has('D2Game:0x6FC98550')).toBe(true)
      },
    )

    it('UNITS_SetUnitAnimMode113c leaves pUnit + 0x3C (dwSeqSpeed) unchanged on mode=14 after in-town pUsedSkill clear', () => {
      const fix = createFixture(LEVEL_LUT_GHOLEIN)
      const merc = spawnUnit(fix, CLASS_ACT2_HIRE, 5163, 5061, 29)
      fix.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      bindUsedSkill(fix.m, merc.pUnit, SKILL_JAB, 22)

      // Control: while pUsedSkill is still non-null, Jab (UseAttackRate=1) causes dwSeqSpeed rewrite.
      const sentinelSpeed = 0x7b
      fix.m.setU32((merc.pUnit + 0x3c) >>> 0, sentinelSpeed)
      UNITS_SetUnitAnimMode113c(fix.m, merc.pUnit, 0, 0)
      expect(fix.m.u32((merc.pUnit + 0x3c) >>> 0)).not.toBe(sentinelSpeed)

      // After in-town abort clears pUsedSkill, UNITS_IsAttackAnimMode returns 0 and preserves +0x3C.
      expect(SKILLS_DoUsedSkillActionK3_113c(fix.m, merc.pUnit, fix.pGame, EMPTY_K3_HOOKS)).toBe(0)
      fix.m.setU32((merc.pUnit + 0x3c) >>> 0, sentinelSpeed)
      UNITS_SetUnitAnimMode113c(fix.m, merc.pUnit, 0, 0)
      expect(fix.m.u32((merc.pUnit + 0x3c) >>> 0)).toBe(sentinelSpeed)
    })

    it('town-abort VA traces hit 0x6FCC2060/0x6FCC19A0/0x6FCBF3B0/0x6FD803E0/0x6FCBFD00 with 0x6FC98550 player-only', () => {
      const fixMon = createFixture(LEVEL_LUT_GHOLEIN)
      const merc = spawnUnit(fixMon, CLASS_ACT2_HIRE, 5163, 5061, 29)
      fixMon.m.set(merc.pUnit, D2UnitStrc.dwAnimMode, MONMODE_SEQUENCE)
      bindUsedSkill(fixMon.m, merc.pUnit, SKILL_JAB, 22)

      const monDo = runWithVaTrace(() =>
        SKILLS_DoUsedSkillActionK3_113c(fixMon.m, merc.pUnit, fixMon.pGame, EMPTY_K3_HOOKS),
      )
      expect(monDo.vas.has('D2Game:0x6FCC2060')).toBe(true)
      expect(monDo.vas.has('D2Game:0x6FCC19A0')).toBe(true)
      expect(monDo.vas.has('D2Game:0x6FCBF3B0')).toBe(true)
      expect(monDo.vas.has('D2Common:0x6FD803E0')).toBe(true)
      expect(monDo.vas.has('D2Game:0x6FC98550')).toBe(false)

      bindUsedSkill(fixMon.m, merc.pUnit, SKILL_JAB, 22)
      const monStart = runWithVaTrace(() =>
        SKILLS_ExecuteSkillStart113c(fixMon.m, SKILL_JAB, fixMon.pGame, merc.pUnit, 22, 1),
      )
      expect(monStart.vas.has('D2Game:0x6FCBFD00')).toBe(true)
      expect(monStart.vas.has('D2Common:0x6FD803E0')).toBe(true)
      expect(monStart.vas.has('D2Game:0x6FC98550')).toBe(false)

      const fixPlr = createFixture(LEVEL_LUT_GHOLEIN)
      fixPlr.m.set(fixPlr.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
      bindUsedSkill(fixPlr.m, fixPlr.pPlayer, SKILL_JAB, 1)

      const plrDo = runWithVaTrace(() =>
        SKILLS_DoUsedSkillActionK3_113c(fixPlr.m, fixPlr.pPlayer, fixPlr.pGame, EMPTY_K3_HOOKS),
      )
      expect(plrDo.vas.has('D2Game:0x6FCC2060')).toBe(true)
      expect(plrDo.vas.has('D2Game:0x6FCC19A0')).toBe(true)
      expect(plrDo.vas.has('D2Game:0x6FCBF3B0')).toBe(true)
      expect(plrDo.vas.has('D2Common:0x6FD803E0')).toBe(true)
      expect(plrDo.vas.has('D2Game:0x6FC98550')).toBe(true)

      fixPlr.m.set(fixPlr.pPlayer, D2UnitStrc.dwAnimMode, PLRMODE_CAST)
      bindUsedSkill(fixPlr.m, fixPlr.pPlayer, SKILL_JAB, 1)
      const plrStart = runWithVaTrace(() =>
        SKILLS_ExecuteSkillStart113c(fixPlr.m, SKILL_JAB, fixPlr.pGame, fixPlr.pPlayer, 1, 1),
      )
      expect(plrStart.vas.has('D2Game:0x6FCBFD00')).toBe(true)
      expect(plrStart.vas.has('D2Common:0x6FD803E0')).toBe(true)
      expect(plrStart.vas.has('D2Game:0x6FC98550')).toBe(true)
    })
  })
})
