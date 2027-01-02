/**
 * Regression suite for `D2Common:0x6FD97020` (`ITEMMODS_GetOrCreateStatList`)
 * `(pPrimary = ecx, pFallback = eax)` target selection across all 14 fixed callers
 * in `src/server/common/statlist.ts`:
 *
 * - Modern `PROPERTIESFUNCTIONS` (`0x6FDEB0C8`):
 *   - `[20] 0x6FD972E0` (`indestruct`, stat `0x98`) — Eternity / Oath / Death runewords
 *   - `[19] 0x6FD97420` (`charged`, stat `0xCC`) — all charged-skill runewords
 *   - `[18] 0x6FD97350` (by-time packed duration)
 * - Legacy `0x6FDEA928` (`wItemFormat == 0`):
 *   - `0x6FD97780`, `0x6FD978F0`, `0x6FD97980`, `0x6FD97A10`, `0x6FD97B20`,
 *     `0x6FD97C00`, `0x6FD97E20`, `0x6FD98BD0`, `0x6FD996F0`, `0x6FD99AF0`, `0x6FD99F30`
 *
 * Every test exercises TWO DISTINCT non-null units (`pPrimary !== pFallback`) to verify
 * stats attach exclusively to `pPrimary` (`edx`) and leave `pFallback` (`[esp+4]`) without
 * a created sublist, plus the `pPrimary === 0` fallback path to `pFallback`.
 * Also tests end-to-end dispatch through `ITEMMODS_ApplyPropertyById113c` (`0x6FD95990`),
 * `ITEMMODS_ApplyItemProperty113c` (`0x6FD95AA0`), and `ITEMS_ApplyRunewordProps113c` (`0x6FD96770`).
 */

import { describe, expect, it } from 'vitest'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATABLES_OFF_113C,
} from '../../../src/server/common/inline-helpers.js'
import {
  ITEMMODS_ApplyItemProperty113c,
  ITEMMODS_ApplyPropertyById113c,
  ITEMS_ApplyRunewordProps113c,
  ITEMS_CanItemLoseDurability113c,
} from '../../../src/server/common/items.js'
import {
  ITEMMODS_ApplyAddDamageTripletPropStat113c,
  ITEMMODS_ApplyAddSingleSkillPropStat113c,
  ITEMMODS_ApplyAmazonSkillsPropStat113c,
  ITEMMODS_ApplyBaseStatOverridePropStat113c,
  ITEMMODS_ApplyCastSkillOnItemPropStat113c,
  ITEMMODS_ApplyCastSkillPropStat113c,
  ITEMMODS_ApplyClassSkillsPropStat113c,
  ITEMMODS_ApplyDmgToUndeadPropStat113c,
  ITEMMODS_ApplyItemModProperty113c,
  ITEMMODS_ApplyPackedDamageRangePropStat113c,
  ITEMMODS_ApplyPropertyIndestructible113c,
  ITEMMODS_ApplyPropertyPackedDuration113c,
  ITEMMODS_ApplyStateSkillTripletMod113c,
  ITEMMODS_GetOrCreateStatList113c,
  ITEMMODS_RemoveItemModProperty113c,
  STATLIST_CreateEx113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetStatValue113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.js'
import {
  D2InventoryStrc,
  D2InventoryStrc_SIZE,
  D2ItemDataStrc,
  D2ItemDataStrc_SIZE,
  D2ItemsTxt,
  D2ItemsTxt_SIZE,
  D2SkillsTxt_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../../src/server/mem/layout.generated.js'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.js'

const STATE_RUNEWORD = 0xab
const STATLIST_MAGIC_FLAG = 0x40
const ITEMS_TXT_COUNT_VA = 0x6fdefb94
const ITEMS_TXT_PTR_VA = 0x6fdefb98
const RUNES_TXT_COUNT_VA = 0x6fdefbd4
const RUNES_TXT_PTR_VA = 0x6fdefbd8
const D2RUNESTXT_SIZE = 0x120
const D2PROPSTXT_SIZE = 0x2e
const D2ISC_SIZE = 0x144
const SKILL_SHIFT = 6
const SKILL_MASK = 0x3f

interface TestEnv {
  m: SparseMemory113c
  pPropsTxt: number
  pItemsTxt: number
  allocItem: (unitId: number, opts?: { classId?: number; format?: number; quality?: number; ilvl?: number }) => number
  allocProp: (propId: number, param: number, min: number, max: number) => number
  writePropTxt: (propId: number, funcIdx: number, wStat: number, nSet?: number, wVal?: number) => void
}

function createEnv(): TestEnv {
  const m = new SparseMemory113c()

  // gdwBitMasks[0..31]
  const pBitMasks = m.alloc(32 * 4)
  for (let i = 0; i < 32; i++) {
    m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  }
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)

  // sgptDataTables
  const sgpt = m.alloc(0xd00)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, sgpt)

  // Properties.txt: 256 records (covers both modern custom IDs and legacy slots 0..243)
  const nProps = 256
  const pPropsTxt = m.alloc(nProps * D2PROPSTXT_SIZE)
  m.setU32((sgpt + 0xa4) >>> 0, pPropsTxt)
  m.setU32((sgpt + 0xac) >>> 0, nProps)

  // Skills.txt: 16 zero-initialized records (maxlvl = 20 at +0x1b4 not needed when prop.max > 0)
  const nSkills = 16
  const pSkillsTxt = m.alloc(nSkills * D2SkillsTxt_SIZE)
  m.setU32((sgpt + DATATABLES_OFF_113C.pSkillsTxt) >>> 0, pSkillsTxt)
  m.setU32((sgpt + DATATABLES_OFF_113C.nSkillsTxtRecordCount) >>> 0, nSkills)

  // ItemStatCost.txt: 360 records (covers 0x00..0x167 incl. 0x98, 0xC2, 0xCC, 0x10C, 0x146)
  const nIsc = 360
  const pIsc = m.alloc(nIsc * D2ISC_SIZE)
  m.setU32((sgpt + DATATABLES_OFF_113C.pItemStatCostTxt) >>> 0, pIsc)
  m.setU32((sgpt + DATATABLES_OFF_113C.nItemStatCostTxtRecordCount) >>> 0, nIsc)

  // ItemTypes.txt & equiv bitmap (type 1 matches type 1)
  const nTypes = 4
  const pTypes = m.alloc(nTypes * 0xe4)
  const pEquiv = m.alloc(nTypes * 4)
  for (let t = 0; t < nTypes; t++) {
    m.setU32((pEquiv + t * 4) >>> 0, (1 << t) >>> 0)
  }
  m.setU32((sgpt + DATATABLES_OFF_113C.pItemTypesTxt) >>> 0, pTypes)
  m.setU32((sgpt + DATATABLES_OFF_113C.nItemTypesTxtRecordCount) >>> 0, nTypes)
  m.setU32((sgpt + DATATABLES_OFF_113C.nItemTypesEquivDwords) >>> 0, 1)
  m.setU32((sgpt + DATATABLES_OFF_113C.pItemTypesEquiv) >>> 0, pEquiv)

  // Charged skill layer encoding shift/mask
  m.setU32((sgpt + 0xc6c) >>> 0, SKILL_SHIFT)
  m.setU16((sgpt + 0xc70) >>> 0, SKILL_MASK)

  // Items.txt: classId 0 = host weapon (wType1=1, nComponent=0, has durability), classId 1 = rune
  const pItemsTxt = m.alloc(2 * D2ItemsTxt_SIZE)
  m.setU32(ITEMS_TXT_COUNT_VA, 2)
  m.setU32(ITEMS_TXT_PTR_VA, pItemsTxt)
  m.set(pItemsTxt, D2ItemsTxt.wType1, 1)
  m.set(pItemsTxt, D2ItemsTxt.nComponent, 0)
  m.setU8((pItemsTxt + 0x112) >>> 0, 1) // has durability
  m.setU8((pItemsTxt + 0x113) >>> 0, 0) // not nodurability

  const allocItem = (
    unitId: number,
    opts?: { classId?: number; format?: number; quality?: number; ilvl?: number },
  ): number => {
    const pUnit = m.alloc(D2UnitStrc_SIZE)
    const pItemData = m.alloc(D2ItemDataStrc_SIZE)
    m.set(pUnit, D2UnitStrc.dwUnitType, 4)
    m.set(pUnit, D2UnitStrc.dwClassId, opts?.classId ?? 0)
    m.set(pUnit, D2UnitStrc.dwUnitId, unitId)
    m.set(pUnit, D2UnitStrc.pUnitData, pItemData)
    m.set(pUnit, D2UnitStrc.seedLo, 0x13572468 ^ unitId)
    m.set(pUnit, D2UnitStrc.seedHi, 0x29a)
    m.set(pItemData, D2ItemDataStrc.dwQuality, opts?.quality ?? 2)
    m.set(pItemData, D2ItemDataStrc.dwSeedLo, 0x12345678 ^ unitId)
    m.set(pItemData, D2ItemDataStrc.dwSeedHi, 0x29a)
    m.set(pItemData, D2ItemDataStrc.dwItemLevel, opts?.ilvl ?? 85)
    m.set(pItemData, D2ItemDataStrc.wItemFormat, opts?.format ?? 100)
    STATLIST_CreateEx113c(m, pUnit, 0, 0)
    return pUnit
  }

  const allocProp = (propId: number, param: number, min: number, max: number): number => {
    const p = m.alloc(0x10)
    m.setU32((p + 0x00) >>> 0, propId >>> 0)
    m.setU32((p + 0x04) >>> 0, param >>> 0)
    m.setU32((p + 0x08) >>> 0, min >>> 0)
    m.setU32((p + 0x0c) >>> 0, max >>> 0)
    return p
  }

  const writePropTxt = (propId: number, funcIdx: number, wStat: number, nSet = 0, wVal = 0): void => {
    const rec = (pPropsTxt + propId * D2PROPSTXT_SIZE) >>> 0
    m.setU8((rec + 0x02) >>> 0, nSet & 0xff)
    m.setU16((rec + 0x0a) >>> 0, wVal & 0xffff)
    m.setU8((rec + 0x18) >>> 0, funcIdx & 0xff)
    m.setU16((rec + 0x20) >>> 0, wStat & 0xffff)
    // Sentinel null func for slot 1
    m.setU8((rec + 0x19) >>> 0, 0)
  }

  return { m, pPropsTxt, pItemsTxt, allocItem, allocProp, writePropTxt }
}

/** Verify `pPrimary` received `stateId` sublist (and `pFallback` did NOT), and check stats. */
function assertAttachedToPrimaryOnly(
  m: SparseMemory113c,
  pPrimary: number,
  pFallback: number,
  stateId: number,
  check: (pSubList: number) => void,
): void {
  const pSubPrimary = STATLIST_GetStatListFromUnitAndState113c(m, pPrimary, stateId)
  const pSubFallback = STATLIST_GetStatListFromUnitAndState113c(m, pFallback, stateId)
  expect(pSubPrimary).not.toBe(0)
  expect(pSubFallback).toBe(0)
  check(pSubPrimary)
}

/** Verify `pFallback` receives `stateId` sublist when `pPrimary === 0`. */
function assertFallbackWhenPrimaryNull(
  m: SparseMemory113c,
  pFallback: number,
  stateId: number,
  check: (pSubList: number) => void,
): void {
  const pSubFallback = STATLIST_GetStatListFromUnitAndState113c(m, pFallback, stateId)
  expect(pSubFallback).not.toBe(0)
  check(pSubFallback)
}

describe('D2Common:0x6FD97020 (ITEMMODS_GetOrCreateStatList) primary/fallback target contract', () => {
  it('0x6FD97020 itself selects pPrimary (ecx) when non-null, else pFallback (eax)', () => {
    const env = createEnv()
    const pPrimary = env.allocItem(1)
    const pFallback = env.allocItem(2)

    const pList1 = ITEMMODS_GetOrCreateStatList113c(env.m, pPrimary, pFallback, STATE_RUNEWORD, STATLIST_MAGIC_FLAG)
    expect(pList1).not.toBe(0)
    expect(STATLIST_GetStatListFromUnitAndState113c(env.m, pPrimary, STATE_RUNEWORD)).toBe(pList1)
    expect(STATLIST_GetStatListFromUnitAndState113c(env.m, pFallback, STATE_RUNEWORD)).toBe(0)

    const pList2 = ITEMMODS_GetOrCreateStatList113c(env.m, 0, pFallback, STATE_RUNEWORD, STATLIST_MAGIC_FLAG)
    expect(pList2).not.toBe(0)
    expect(STATLIST_GetStatListFromUnitAndState113c(env.m, pFallback, STATE_RUNEWORD)).toBe(pList2)
  })

  describe('Modern PROPERTIESFUNCTIONS (0x6FDEB0C8) [18, 19, 20]', () => {
    it('[20] 0x6FD972E0 (indestruct): writes stat 0x98 to pPrimary (edx), not pFallback ([esp+4])', () => {
      const env = createEnv()
      const pHost = env.allocItem(10)
      const pFiller = env.allocItem(11)
      const pProp = env.allocProp(1, 0, 1, 1)

      const ok = ITEMMODS_ApplyPropertyIndestructible113c(
        env.m, 6, pHost, pFiller, pProp, 0, 0x98, 0, 0, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      expect(ok).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pHost, pFiller, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x98, 0)).toBe(1)
      })

      // Fallback when pPrimary === 0
      const pSelf = env.allocItem(12)
      const ok2 = ITEMMODS_ApplyPropertyIndestructible113c(
        env.m, 0, 0, pSelf, pProp, 0, 0x98, 0, 0, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      expect(ok2).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x98, 0)).toBe(1)
      })
    })

    it('[19] 0x6FD97420 (charged): writes stat 0xCC to pPrimary (edx), not pFallback ([esp+4])', () => {
      const env = createEnv()
      const pHost = env.allocItem(20)
      const pFiller = env.allocItem(21)
      const skillId = 5
      const maxCharges = 25
      const slvl = 4
      const expectedLayer = (skillId << SKILL_SHIFT) | slvl
      const pProp = env.allocProp(2, skillId, maxCharges, slvl)

      const ret = ITEMMODS_ApplyCastSkillPropStat113c(
        env.m, pHost, pFiller, pProp, 0xcc, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      expect(ret).toBe(maxCharges)
      assertAttachedToPrimaryOnly(env.m, pHost, pFiller, STATE_RUNEWORD, (sl) => {
        const val = STATLIST_GetStatValue113c(env.m, sl, 0xcc, expectedLayer)
        expect((val >>> 8) & 0xff).toBe(maxCharges)
        expect(val & 0xff).toBeGreaterThanOrEqual(1)
        expect(val & 0xff).toBeLessThanOrEqual(maxCharges)
      })

      // Fallback when pPrimary === 0
      const pSelf = env.allocItem(22)
      const ret2 = ITEMMODS_ApplyCastSkillPropStat113c(
        env.m, 0, pSelf, pProp, 0xcc, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      expect(ret2).toBe(maxCharges)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_RUNEWORD, (sl) => {
        expect((STATLIST_GetStatValue113c(env.m, sl, 0xcc, expectedLayer) >>> 8) & 0xff).toBe(maxCharges)
      })
    })

    it('[18] 0x6FD97350 (*/time): writes packed duration stat to pPrimary (edx), not pFallback ([esp+4])', () => {
      const env = createEnv()
      const pHost = env.allocItem(30)
      const pFiller = env.allocItem(31)
      const pProp = env.allocProp(3, 2, 12, 48)
      const expectedPacked = ((((0x100 + 48) << 10) + (0x100 + 12)) * 4) + 2

      const ret = ITEMMODS_ApplyPropertyPackedDuration113c(
        env.m, 6, pHost, pFiller, pProp, 0, 0x10c, 0, 0, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      expect(ret).toBe(0x100 + 48)
      assertAttachedToPrimaryOnly(env.m, pHost, pFiller, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x10c, 0)).toBe(expectedPacked)
      })

      // Fallback when pPrimary === 0
      const pSelf = env.allocItem(32)
      ITEMMODS_ApplyPropertyPackedDuration113c(
        env.m, 0, 0, pSelf, pProp, 0, 0x10c, 0, 0, STATE_RUNEWORD, STATLIST_MAGIC_FLAG,
      )
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x10c, 0)).toBe(expectedPacked)
      })
    })
  })

  describe('Legacy 0x6FDEA928 handlers (all 11 fixed VAs)', () => {
    const STATE_SET = 0xa5

    it('0x6FD97780 (class skills): targets pPrimary (edx), falls back when null, negates on pPrimary', () => {
      const env = createEnv()
      const pOwner = env.allocItem(100, { format: 0 })
      const pItem = env.allocItem(101, { format: 0 })
      const pProp = env.allocProp(68, 0, 2, 2)

      // nStatId 0x54 maps to classId 1 via CLASS_SKILL_STAT_INDEX_6FD97880
      expect(ITEMMODS_ApplyClassSkillsPropStat113c(env.m, pOwner, pItem, pProp, 0x54, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x53, 1)).toBe(2)
      })

      // bNegate = 1 removes from pOwner, leaving pItem untouched
      expect(ITEMMODS_ApplyClassSkillsPropStat113c(env.m, pOwner, pItem, pProp, 0x54, 1, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x53, 1)).toBe(0)
      })

      const pSelf = env.allocItem(102, { format: 0 })
      expect(ITEMMODS_ApplyClassSkillsPropStat113c(env.m, 0, pSelf, pProp, 0x54, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x53, 1)).toBe(2)
      })
    })

    it('0x6FD978F0 (slot 103, stat 0x7E layer 1): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(110, { format: 0 })
      const pItem = env.allocItem(111, { format: 0 })
      const pProp = env.allocProp(103, 0, 3, 3)

      expect(ITEMMODS_ApplyAmazonSkillsPropStat113c(env.m, pOwner, pItem, pProp, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x7e, 1)).toBe(3)
      })

      const pSelf = env.allocItem(112, { format: 0 })
      expect(ITEMMODS_ApplyAmazonSkillsPropStat113c(env.m, 0, pSelf, pProp, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x7e, 1)).toBe(3)
      })
    })

    it('0x6FD97980 (slot 123, single skill 0x6B): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(120, { format: 0 })
      const pItem = env.allocItem(121, { format: 0 })
      const pProp = env.allocProp(123, 7, 2, 2)

      expect(ITEMMODS_ApplyAddSingleSkillPropStat113c(env.m, pOwner, pItem, pProp, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x6b, 7)).toBe(2)
      })

      const pSelf = env.allocItem(122, { format: 0 })
      expect(ITEMMODS_ApplyAddSingleSkillPropStat113c(env.m, 0, pSelf, pProp, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x6b, 7)).toBe(2)
      })
    })

    it('0x6FD97A10 (slots 137/138, damage triplet): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(130, { format: 0 })
      const pItem = env.allocItem(131, { format: 0 })
      const pProp = env.allocProp(137, 50, 10, 20)

      expect(ITEMMODS_ApplyAddDamageTripletPropStat113c(env.m, pOwner, pItem, pProp, 0x36, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x36, 0)).toBe(10)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x37, 0)).toBe(20)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x38, 0)).toBe(50)
      })

      const pSelf = env.allocItem(132, { format: 0 })
      expect(ITEMMODS_ApplyAddDamageTripletPropStat113c(env.m, 0, pSelf, pProp, 0x36, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x36, 0)).toBe(10)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x37, 0)).toBe(20)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x38, 0)).toBe(50)
      })
    })

    it('0x6FD97B20 (slots 195..230, packed by-time): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(140, { format: 0 })
      const pItem = env.allocItem(141, { format: 0 })
      const pProp = env.allocProp(195, 1, 5, 15)
      const expected = ((((0x100 + 15) << 10) + (0x100 + 5)) * 4) + 1

      expect(ITEMMODS_ApplyPackedDamageRangePropStat113c(env.m, pOwner, pItem, pProp, 0x10d, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x10d, 0)).toBe(expected)
      })

      const pSelf = env.allocItem(142, { format: 0 })
      expect(ITEMMODS_ApplyPackedDamageRangePropStat113c(env.m, 0, pSelf, pProp, 0x10d, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x10d, 0)).toBe(expected)
      })
    })

    it('0x6FD97C00 (slot 243, legacy charged): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(150, { format: 0 })
      const pItem = env.allocItem(151, { format: 0 })
      const pProp = env.allocProp(243, 6, 20, 3)
      const layer = (6 << SKILL_SHIFT) | 3

      expect(ITEMMODS_ApplyCastSkillOnItemPropStat113c(env.m, pOwner, pItem, pProp, 0xcc, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        const val = STATLIST_GetStatValue113c(env.m, sl, 0xcc, layer)
        expect((val >>> 8) & 0xff).toBe(20)
        expect(val & 0xff).toBeGreaterThanOrEqual(1)
      })

      const pSelf = env.allocItem(152, { format: 0 })
      expect(ITEMMODS_ApplyCastSkillOnItemPropStat113c(env.m, 0, pSelf, pProp, 0xcc, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect((STATLIST_GetStatValue113c(env.m, sl, 0xcc, layer) >>> 8) & 0xff).toBe(20)
      })
    })

    it('0x6FD97E20 (slots 141..180, base stat override): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(160, { format: 0 })
      const pItem = env.allocItem(161, { format: 0 })
      const pProp = env.allocProp(141, 16, 0, 0)

      expect(ITEMMODS_ApplyBaseStatOverridePropStat113c(env.m, 0, pOwner, pItem, pProp, 0xd6, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0xd6, 0)).toBe(16)
      })

      const pSelf = env.allocItem(162, { format: 0 })
      expect(ITEMMODS_ApplyBaseStatOverridePropStat113c(env.m, 0, 0, pSelf, pProp, 0xd6, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0xd6, 0)).toBe(16)
      })
    })

    it('0x6FD996F0 (slot 104, stat 0x7F allskills): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(170, { format: 0 })
      const pItem = env.allocItem(171, { format: 0 })
      const pProp = env.allocProp(104, 0, 1, 1)

      expect(ITEMMODS_ApplyDmgToUndeadPropStat113c(env.m, 0, pOwner, pItem, pProp, 127, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(127)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x7f, 0)).toBe(1)
      })

      const pSelf = env.allocItem(172, { format: 0 })
      expect(ITEMMODS_ApplyDmgToUndeadPropStat113c(env.m, 0, 0, pSelf, pProp, 127, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(127)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x7f, 0)).toBe(1)
      })
    })

    it('0x6FD98BD0 (slots 134..136/139/140, elemental min/max): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(180, { format: 0 })
      const pItem = env.allocItem(181, { format: 0 })
      const pProp = env.allocProp(134, 0, 15, 35)

      expect(ITEMMODS_ApplyStateSkillTripletMod113c(env.m, 0, pOwner, pItem, pProp, 0x30, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x30, 0)).toBe(15)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x31, 0)).toBe(35)
      })

      const pSelf = env.allocItem(182, { format: 0 })
      expect(ITEMMODS_ApplyStateSkillTripletMod113c(env.m, 0, 0, pSelf, pProp, 0x30, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x30, 0)).toBe(15)
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x31, 0)).toBe(35)
      })
    })

    it('0x6FD99AF0 (slot 42, max resists, wItemFormat=0): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(190, { format: 0 })
      const pItem = env.allocItem(191, { format: 0 })
      const pProp = env.allocProp(42, 0, 5, 5)

      expect(ITEMMODS_ApplyItemModProperty113c(env.m, 0, pOwner, pItem, pProp, 1, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        for (const statId of [0x28, 0x2a, 0x2c, 0x2e]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, statId, 0)).toBe(5)
        }
      })

      const pSelf = env.allocItem(192, { format: 0 })
      expect(ITEMMODS_ApplyItemModProperty113c(env.m, 0, 0, pSelf, pProp, 1, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        for (const statId of [0x28, 0x2a, 0x2c, 0x2e]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, statId, 0)).toBe(5)
        }
      })
    })

    it('0x6FD99F30 (slot 41, all resists, wItemFormat=0): targets pPrimary, falls back when null', () => {
      const env = createEnv()
      const pOwner = env.allocItem(200, { format: 0 })
      const pItem = env.allocItem(201, { format: 0 })
      const pProp = env.allocProp(41, 0, 15, 15)

      expect(ITEMMODS_RemoveItemModProperty113c(env.m, 0, pOwner, pItem, pProp, 1, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, STATE_SET, (sl) => {
        for (const statId of [0x27, 0x29, 0x2b, 0x2d]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, statId, 0)).toBe(15)
        }
      })

      const pSelf = env.allocItem(202, { format: 0 })
      expect(ITEMMODS_RemoveItemModProperty113c(env.m, 0, 0, pSelf, pProp, 1, 0, STATE_SET, STATLIST_MAGIC_FLAG)).toBe(1)
      assertFallbackWhenPrimaryNull(env.m, pSelf, STATE_SET, (sl) => {
        for (const statId of [0x27, 0x29, 0x2b, 0x2d]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, statId, 0)).toBe(15)
        }
      })
    })
  })

  describe('End-to-end dispatchers (0x6FD95990, 0x6FD95AA0, 0x6FD96770)', () => {
    it('0x6FD95990 + 0x6FD96770 (ITEMS_ApplyRunewordProps): attaches indestruct, charged, and */time to host item (not rune)', () => {
      const env = createEnv()
      const { m } = env

      // Properties.txt rows for indestruct (func 20), charged (func 19), */time (func 18)
      env.writePropTxt(1, 20, 0x98)
      env.writePropTxt(2, 19, 0xcc)
      env.writePropTxt(3, 18, 0x10c)

      // Host weapon (classId=0, 1 socket, maxdur=40) containing socketed rune (classId=1)
      const pHost = env.allocItem(300, { classId: 0, format: 100, quality: 2 })
      const pRune = env.allocItem(301, { classId: 1, format: 100, quality: 2 })
      STATLIST_SetUnitStat113c(m, pHost, 0xc2, 1, 0) // item_numsockets = 1
      STATLIST_SetUnitStat113c(m, pHost, 0x49, 40, 0) // maxdurability = 40

      const pInv = m.alloc(D2InventoryStrc_SIZE)
      m.set(pInv, D2InventoryStrc.dwSignature, 0x01020304)
      m.set(pInv, D2InventoryStrc.pOwner, pHost)
      m.set(pInv, D2InventoryStrc.pFirstItem, pRune)
      m.set(pHost, D2UnitStrc.pInventory, pInv)

      // Runes.txt single matching entry: complete=1, itype1=1, rune1=1, props=[indestruct, charged, */time]
      const pRunesTxt = m.alloc(D2RUNESTXT_SIZE)
      m.setU32(RUNES_TXT_COUNT_VA, 1)
      m.setU32(RUNES_TXT_PTR_VA, pRunesTxt)
      m.setU8((pRunesTxt + 0x80) >>> 0, 1) // complete
      m.setU16((pRunesTxt + 0x86) >>> 0, 1) // itype1
      m.setU32((pRunesTxt + 0x98) >>> 0, 1) // rune1 = classId 1

      // Prop 0: indestruct
      m.setU32((pRunesTxt + 0xb0) >>> 0, 1)
      m.setU32((pRunesTxt + 0xb8) >>> 0, 1)
      m.setU32((pRunesTxt + 0xbc) >>> 0, 1)
      // Prop 1: charged (skill=5, charges=25, slvl=4)
      m.setU32((pRunesTxt + 0xc0) >>> 0, 2)
      m.setU32((pRunesTxt + 0xc4) >>> 0, 5)
      m.setU32((pRunesTxt + 0xc8) >>> 0, 25)
      m.setU32((pRunesTxt + 0xcc) >>> 0, 4)
      // Prop 2: */time (param=1, min=10, max=40)
      m.setU32((pRunesTxt + 0xd0) >>> 0, 3)
      m.setU32((pRunesTxt + 0xd4) >>> 0, 1)
      m.setU32((pRunesTxt + 0xd8) >>> 0, 10)
      m.setU32((pRunesTxt + 0xdc) >>> 0, 40)
      // Prop 3: sentinel -1
      m.setU32((pRunesTxt + 0xe0) >>> 0, 0xffffffff)

      // Before runeword: host can lose durability
      expect(ITEMS_CanItemLoseDurability113c(m, pHost)).toBe(1)

      // Apply runeword (D2Common:0x6FD96770 passes edx=pHost, [esp+4]=pRune, state=0xAB, flags=0x40)
      const applied = ITEMS_ApplyRunewordProps113c(m, pHost, pRune, 0)
      expect(applied).toBe(1)

      const chargedLayer = (5 << SKILL_SHIFT) | 4
      const expectedTime = ((((0x100 + 40) << 10) + (0x100 + 10)) * 4) + 1
      assertAttachedToPrimaryOnly(m, pHost, pRune, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(m, sl, 0x98, 0)).toBe(1)
        const cval = STATLIST_GetStatValue113c(m, sl, 0xcc, chargedLayer)
        expect((cval >>> 8) & 0xff).toBe(25)
        expect(cval & 0xff).toBeGreaterThanOrEqual(1)
        expect(STATLIST_GetStatValue113c(m, sl, 0x10c, 0)).toBe(expectedTime)
      })

      // Direct 0x6FD95990 sanity check with a second distinct host/filler pair
      const pHost2 = env.allocItem(302)
      const pFiller2 = env.allocItem(303)
      const pPropInd = env.allocProp(1, 0, 1, 1)
      const pPropChg = env.allocProp(2, 9, 30, 6)
      ITEMMODS_ApplyPropertyById113c(m, 6, pHost2, pFiller2, 0, 0, 0, pPropInd, STATE_RUNEWORD, STATLIST_MAGIC_FLAG, 0)
      ITEMMODS_ApplyPropertyById113c(m, 6, pHost2, pFiller2, 0, 1, 0, pPropChg, STATE_RUNEWORD, STATLIST_MAGIC_FLAG, 0)
      assertAttachedToPrimaryOnly(m, pHost2, pFiller2, STATE_RUNEWORD, (sl) => {
        expect(STATLIST_GetStatValue113c(m, sl, 0x98, 0)).toBe(1)
        expect((STATLIST_GetStatValue113c(m, sl, 0xcc, (9 << SKILL_SHIFT) | 6) >>> 8) & 0xff).toBe(30)
      })
    })

    it('0x6FD95AA0 (wItemFormat=0 legacy dispatch): attaches slot 41/42/104/243 stats to s2 (pPrimary), not pItem', () => {
      const env = createEnv()
      const pOwner = env.allocItem(400, { format: 0 })
      const pItem = env.allocItem(401, { format: 0 })
      const stateId = 0xa6

      const pAllRes = env.allocProp(41, 0, 12, 12)
      const pMaxRes = env.allocProp(42, 0, 4, 4)
      const pAllSkills = env.allocProp(104, 0, 2, 2)
      const pCharged = env.allocProp(243, 8, 15, 2)

      for (const pProp of [pAllRes, pMaxRes, pAllSkills, pCharged]) {
        ITEMMODS_ApplyItemProperty113c(env.m, pItem, STATLIST_MAGIC_FLAG, stateId, pProp, 0, pOwner, 0, 0, 0, 0, 0)
      }

      assertAttachedToPrimaryOnly(env.m, pOwner, pItem, stateId, (sl) => {
        for (const s of [0x27, 0x29, 0x2b, 0x2d]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, s, 0)).toBe(12)
        }
        for (const s of [0x28, 0x2a, 0x2c, 0x2e]) {
          expect(STATLIST_GetStatValue113c(env.m, sl, s, 0)).toBe(4)
        }
        expect(STATLIST_GetStatValue113c(env.m, sl, 0x7f, 0)).toBe(2)
        expect((STATLIST_GetStatValue113c(env.m, sl, 0xcc, (8 << SKILL_SHIFT) | 2) >>> 8) & 0xff).toBe(15)
      })
    })
  })
})
