/**
 * Regression tests for 1.13c parity fixes discovered in `manual-a3-nm-27min` (#2230):
 * - `#2237`: `SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c` (`D2Game:0x6FCFB790`) uses the
 *   return value of `UNITS_GetBlockChance113c` (`D2Common:0x6FD81D20` -> `0x6FD81680`) in the
 *   `UNIT_MONSTER` branch instead of discarding it, so Iron Wolf (`classId=359`) cannot block or
 *   consume RNG rolls even when `STAT_TOBLOCK > 0`.
 * - `#2238`: `SKILLS_ExecuteSkillStart113c` (`D2Game:0x6FCBFD00`, `0x6FCBFE9A..0x6FCBFEB9`) walks
 *   `pUnit->pSrvTimerList` (`+0xDC`) via `pUnitEventNext` (`+0x24`, not `+0x1C`) and checks
 *   1-byte `nEventType` (`u8`, not `u32`); `SKILLS_SetSkillDelayTimer113c` (`D2Game:0x6FCBF3B0`,
 *   `0x6FCBF46F..0x6FCBF475`) deletes any existing type-8 timer for `nSkillId` before inserting
 *   when `bResetExisting === 0`.
 * - `#2239`: `stepFallenSliceFrame113c` runs `GAME_ExpireItemsAndMinionListsPeriodic113c`
 *   (`D2Game:0x6FC4C0F0`) at the very end of the frame (`D2Game:0x6FC4E154`), after client room
 *   sync, so ground-item removal `S2C 0x0A` packets queued on `dwGameFrame % 1500 === 0` flush on
 *   the following frame.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { getDefault113cItemDataTables } from '../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/index.ts'
import { STATLIST_SetUnitStat113c } from '../../src/server/common/statlist.ts'
import { UNITS_GetBlockChance113c } from '../../src/server/common/unit.ts'
import {
  SKILLS_ExecuteSkillStart113c,
  SKILLS_SetSkillDelayTimer113c,
} from '../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c } from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import { EVENT_FreeNode113c, EVENT_SetEventFull113c } from '../../src/server/game/timer-wheel.ts'
import {
  D2DynamicPathStrc,
  D2EventStrc,
  D2GameStrc,
  D2UnitStrc,
} from '../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../src/server/mem/sparse-memory.ts'
import { drainClientS2CPackets113c } from '../../src/server/net/packet-sink.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ASS_SHADOW_D2S = new Uint8Array(
  readFileSync(resolve(HERE, '../fixtures/oracle/saves/t3/b2-ass-shadow.d2s')),
)
const ITEM_TABLES = getDefault113cItemDataTables()

const STAT_TOBLOCK = 20
const MON_DIABLO = 243
const MON_IRONWOLF = 359
const MON_QUILLRAT1 = 63
const SKILL_BLADE_SHIELD = 277

function bootAssassin(areaId = 2) {
  const adapter = new LocalKernelD2gsAdapter113c({
    captureOutboxes: true,
    d2s: ASS_SHADOW_D2S,
    areaId,
    difficulty: 0,
    mapSeed: 12345,
    tables: ITEM_TABLES,
  })
  adapter.stepFrame()
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame >>> 0
  const pPlayer = adapter.handle.getPlayerPtr() >>> 0
  const pClient = adapter.handle.pClient >>> 0
  const pPath = m.get(pPlayer, D2UnitStrc.pPath) >>> 0
  const px = m.get(pPath, D2DynamicPathStrc.wPosX)
  const py = m.get(pPath, D2DynamicPathStrc.wPosY)
  drainClientS2CPackets113c(m, pClient)
  adapter.bridge.drainUncompressedS2CPackets()
  return { adapter, m, pGame, pPlayer, pClient, px, py }
}

function clearAllUnitEvents(m: Memory113c, pGame: number, pUnit: number): void {
  let ev = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  let guard = 0
  while (ev !== 0 && guard++ < 128) {
    const next = m.get(ev, D2EventStrc.pUnitNext) >>> 0
    EVENT_FreeNode113c(m, pGame, ev)
    ev = next
  }
}

function listEvents(m: Memory113c, pUnit: number) {
  const out: Array<{ ptr: number; type: number; frame: number; arg14: number; arg18: number }> = []
  let ev = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  const seen = new Set<number>()
  while (ev !== 0 && !seen.has(ev)) {
    seen.add(ev)
    out.push({
      ptr: ev,
      type: m.u8(ev),
      frame: m.u32((ev + 0x04) >>> 0) >>> 0,
      arg14: m.u32((ev + 0x14) >>> 0) | 0,
      arg18: m.u32((ev + 0x18) >>> 0) | 0,
    })
    ev = m.u32((ev + 0x24) >>> 0) >>> 0
  }
  return out
}

describe('1.13c parity fixes from manual-a3-nm-27min (#2237, #2238, #2239)', () => {
  it('[#2237] Iron Wolf (classId=359) cannot block or roll RNG in 0x6FCFB790 even with STAT_TOBLOCK > 0', () => {
    const ctx = bootAssassin()
    const { m, pGame, px, py } = ctx
    const { pMonster: pAtt } = ctx.adapter.bridge.createKernelMonsterInRoom({
      classId: MON_QUILLRAT1,
      x: px + 2,
      y: py,
      hp: 500,
      maxHp: 500,
    })
    const { pMonster: pIronWolf } = ctx.adapter.bridge.createKernelMonsterInRoom({
      classId: MON_IRONWOLF,
      x: px + 1,
      y: py,
      hp: 1000,
      maxHp: 1000,
    })
    STATLIST_SetUnitStat113c(m, pIronWolf, STAT_TOBLOCK, 50, 0)
    expect(UNITS_GetBlockChance113c(m, pIronWolf, 0)).toBe(0)

    const seedLoBefore = 0x3d0ee795
    const seedHiBefore = 0x04efe2fe
    m.set(pIronWolf, D2UnitStrc.seedLo, seedLoBefore)
    m.set(pIronWolf, D2UnitStrc.seedHi, seedHiBefore)

    expect(
      SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(m, pIronWolf, pGame, 1, 0, pAtt, 1),
    ).toBe(0)
    expect(m.get(pIronWolf, D2UnitStrc.seedLo) >>> 0).toBe(seedLoBefore)
    expect(m.get(pIronWolf, D2UnitStrc.seedHi) >>> 0).toBe(seedHiBefore)

    // Control: Diablo (classId=243) is whitelisted to return 1 in D2Common:0x6FD81680 and rolls once.
    const { pMonster: pDiablo } = ctx.adapter.bridge.createKernelMonsterInRoom({
      classId: MON_DIABLO,
      x: px + 3,
      y: py,
      hp: 10000,
      maxHp: 10000,
    })
    STATLIST_SetUnitStat113c(m, pDiablo, STAT_TOBLOCK, 75, 0)
    expect(UNITS_GetBlockChance113c(m, pDiablo, 0)).toBe(75)
    m.set(pDiablo, D2UnitStrc.seedLo, seedLoBefore)
    m.set(pDiablo, D2UnitStrc.seedHi, seedHiBefore)
    SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(m, pDiablo, pGame, 1, 0, pAtt, 1)
    expect(m.get(pDiablo, D2UnitStrc.seedLo) >>> 0).not.toBe(seedLoBefore)

    // Unhydrated fallback path (gdwBitMasks IAT cleared) also enforces the 359 / 243 switch.
    const savedBitMasks = m.u32(0x6fdd90b0)
    try {
      m.setU32(0x6fdd90b0, 0)
      m.set(pIronWolf, D2UnitStrc.seedLo, seedLoBefore)
      m.set(pIronWolf, D2UnitStrc.seedHi, seedHiBefore)
      expect(
        SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(m, pIronWolf, pGame, 1, 0, pAtt, 1),
      ).toBe(0)
      expect(m.get(pIronWolf, D2UnitStrc.seedLo) >>> 0).toBe(seedLoBefore)
    } finally {
      m.setU32(0x6fdd90b0, savedBitMasks)
    }
  })

  it('[#2238] SKILLS_ExecuteSkillStart113c clears non-head type-8 events via +0x24 and u8 type, and SKILLS_SetSkillDelayTimer113c dedupes same skillId', () => {
    const ctx = bootAssassin()
    const { m, pGame, pPlayer } = ctx
    clearAllUnitEvents(m, pGame, pPlayer)

    // Chain: head (type 12) -> middle (type 8, arg14=277, with non-zero byte +0x01) -> tail (type 12)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 12, 9000, 0, 1, 0)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 8, 8776, 0, SKILL_BLADE_SHIELD, 12)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 12, 9500, 0, 2, 0)
    const before = listEvents(m, pPlayer)
    const ev8 = before.find((e) => e.type === 8)
    expect(ev8).toBeDefined()
    // Set non-zero bFlags byte at +0x01 (proving u32(pEv) !== 8 while u8(pEv) === 8).
    m.setU8((ev8!.ptr + 0x01) >>> 0, 0x01)

    const res = SKILLS_ExecuteSkillStart113c(m, SKILL_BLADE_SHIELD, pGame, pPlayer, 12, 1, () => 1)
    expect(res).toBe(1)

    const afterStart = listEvents(m, pPlayer)
    expect(afterStart.filter((e) => e.type === 8)).toEqual([])
    expect(afterStart.filter((e) => e.type === 12).map((e) => e.arg14).sort()).toEqual([1, 2])

    // SKILLS_SetSkillDelayTimer113c(..., bResetExisting=0) deduplicates type-8 timer for same skillId.
    m.set(pGame, D2GameStrc.dwGameFrame, 8782)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 8, 8801, 0, SKILL_BLADE_SHIELD, 12)
    EVENT_SetEventFull113c(m, pGame, pPlayer, 8, 8801, 0, 99, 5)
    expect(SKILLS_SetSkillDelayTimer113c(m, SKILL_BLADE_SHIELD, pGame, pPlayer, 12, 0)).toBe(1)
    const afterDelay = listEvents(m, pPlayer).filter((e) => e.type === 8)
    expect(afterDelay.filter((e) => e.arg14 === SKILL_BLADE_SHIELD)).toHaveLength(1)
    expect(afterDelay.filter((e) => e.arg14 === 99)).toHaveLength(1)
  })

  it('[#2239] ground-item expiry on dwGameFrame % 1500 === 0 queues S2C 0x0A for the following frame', () => {
    const ctx = bootAssassin()
    const { m, pGame, pClient, px, py } = ctx
    const spawned = ctx.adapter.bridge.spawnGroundItemInRoom({ code: 'hp1' }, px, py, 'groundSpawn')
    const itemId = spawned.id >>> 0
    const pItem = SUNIT_GetServerUnit113c(m, pGame, 4, itemId) >>> 0
    expect(pItem).not.toBe(0)
    const pItemData = m.u32((pItem + 0x14) >>> 0) >>> 0
    m.setU32((pItemData + 0x24) >>> 0, 1500)

    // Step once to let the spawn settle, then jump to F1499 and drain packets.
    ctx.adapter.stepFrame()
    drainClientS2CPackets113c(m, pClient)
    ctx.adapter.bridge.drainUncompressedS2CPackets()
    m.set(pGame, D2GameStrc.dwGameFrame, 1499)

    const hasRemoveItem = (pkts: ReadonlyArray<Uint8Array>): boolean =>
      pkts.some((p) => {
        if (p.length < 6 || p[0] !== 0x0a || p[1] !== 0x04) return false
        const id = (p[2]! | (p[3]! << 8) | (p[4]! << 16) | (p[5]! << 24)) >>> 0
        return id === itemId
      })

    // F1500: expiry runs at end of frame, AFTER client room sync -> item freed, no S2C 0x0A yet.
    ctx.adapter.stepFrame()
    expect(SUNIT_GetServerUnit113c(m, pGame, 4, itemId) >>> 0).toBe(0)
    const pkts1500 = ctx.adapter.bridge.drainUncompressedS2CPackets().map((r) => r.bytes)
    expect(hasRemoveItem(pkts1500)).toBe(false)
    expect(drainClientS2CPackets113c(m, pClient)).toEqual([])

    // F1501: client room sync flushes the queued S2C 0x0A removal packet.
    ctx.adapter.stepFrame()
    const pkts1501 = ctx.adapter.bridge.drainUncompressedS2CPackets().map((r) => r.bytes)
    expect(hasRemoveItem(pkts1501)).toBe(true)
  })
})
