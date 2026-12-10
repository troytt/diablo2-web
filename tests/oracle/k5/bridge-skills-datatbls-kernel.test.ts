/**
 * @file tests/oracle/k5/bridge-skills-datatbls-kernel.test.ts
 * `[K5 / #2031]` Phase 2B-2a verification suite:
 * 1. Byte-for-byte parity of hydrated 1.13c `Skills.bin`, `SkillDesc.bin`, `Missiles.bin`,
 *    `pSkillCode`, `pSkillDescCode`, `pMissileCode`, `ClassSkillCount`/`Stride`/`ClassSkillList`,
 *    `Passive/AuraSkills`, `Overlay` count (`+0xBC0`), `States` derived arrays (`+0x16C..+0x190`),
 *    `MonSeqTxt`/`MonSeqTable` (`0x6FDF0A5C`/`0x6FDF0A60`), and `PLR_TO_MON_MODE` (`0x6FDE3088`)
 *    against real 1.13c `d2game-datatbls-113c.img.gz` and `D2Common.dll`.
 * 2. Byte-for-byte parity of all 5 D2Game `.data` skill & missile dispatch tables (`0x6FD27338`,
 *    `0x6FD274A8`, `0x6FD2D970` + `0x6FD2DA44=53`, `0x6FD2DA48` + `0x6FD2DB64=71`,
 *    `0x6FD2DB68` + `0x6FD2DBE4=31`) against `D2Game.dll`, and verification that `0x6FDF1474`
 *    (`D2COMMON_LOG_ENABLED_VA_113C`) is not corrupted.
 * 3. `SKILLS_EvalCalcByOffset113c` parity against real 1.13c snapshot memory.
 * 4. Snapshot preservation guard (`hydrateD2GameSkillTablesIntoMemory113c` performs zero writes
 *    and zero allocations over pre-loaded snapshot buffers).
 * 5. Fresh bridge `pGame+0x1D24` (`pNpcControl`) init + `PLAYER_LevelUp_6FD0B090_113c` execution
 *    + `STATLIST_FreeModStats113c` preventing repeated `0x1D/1E/1F` leaks across subsequent frames
 *    for both single-client and multi-client (`pClient+0x4a8`) worlds.
 * 6. `PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c` `curLife===0 && prevLife!==0`
 *    guard & non-vacuous `findItemInInventoryByBodyLocK2` (`0x6fded378`, `+0x44/+0x45`, empty-slot
 *    safety, `nGrids===0` fallback) via `SUNITDMG_GetWeaponBlockChance_6FCFA540_113c`.
 * 7. `hasHydratedCoreItemTables113c` guards on `0x6fdd90b0` (`gdwBitMasks`) & `sgpt+0xc00`
 *    (`dwItemTypeEquivStride`) across `SparseMemory113c` and `CopyOnWritePageMemory113c`.
 * 8. Partial-table hardening (`MonSeqTxt` preservation, `ptr=0/cnt>0` recovery, 20-dword
 *    `PLR_TO_MON_MODE`) and signed `0x6fdf0b58` (`DifficultyLevels`) count guard.
 * 9. Boot-hydration `pClient+0x1b8/1bc/1c0` residue clearing on `p52-dot-ticks` &
 *    `p52-sorceress-elemental` snapshot adoption.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import { INVENTORY_GetItemFromBodyLocMemPort113c } from '../../../src/d2kern-113c/common/k0-d2common-memports.ts'
import { D2COMMON_LOG_ENABLED_VA_113C } from '../../../src/d2kern-113c/common/logging.ts'
import {
  PLR_TO_MON_MODE_TABLE_VA_113C,
  SKILLS_AddSkillToUnit113c,
  SKILLS_AllocSkillList113c,
  SKILLS_EvalCalcByOffset113c,
  SKILLS_SetSkillLevelOnUnit113c,
} from '../../../src/d2kern-113c/common/skills.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNIT_ITEM, UNIT_MONSTER, UNIT_PLAYER, UNITS_Create113c } from '../../../src/d2kern-113c/common/unit.ts'
import {
  SUNITDMG_GetPvpOrPetDamageMultiplier113c,
  SUNITDMG_GetWeaponBlockChance_6FCFA540_113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import { PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c } from '../../../src/d2kern-113c/game/k2-w6b3-113c.ts'
import { PLAYER_LevelUp_6FD0B090_113c } from '../../../src/d2kern-113c/game/k2-w6b6-113c.ts'
import {
  D2GAME_MISSILE_SRVDMG_COUNT_VA_113C,
  D2GAME_MISSILE_SRVDMG_TABLE_VA_113C,
  D2GAME_MISSILE_SRVDO_COUNT_VA_113C,
  D2GAME_MISSILE_SRVDO_TABLE_VA_113C,
  D2GAME_MISSILE_SRVHIT_COUNT_VA_113C,
  D2GAME_MISSILE_SRVHIT_TABLE_VA_113C,
  D2GAME_SKILL_SRVDO_TABLE_VA_113C,
  D2GAME_SKILL_SRVSTART_TABLE_VA_113C,
  SKILLS_GetRecordPtrFast113c,
  hydrateD2GameSkillDispatchTables113c,
  initD2GameGlobalsInMem113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { ITEMS_CheckItemTypeId113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import {
  D2StatListExStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  D2COMMON_SGPT_DATATABLES_STATIC_VA_113C,
  hydrateD2GameMonsterTablesIntoMemory113c,
} from '../../../src/d2kern-113c/tables/monster-datatbls-113c.ts'
import {
  MISSILES_TXT_COUNT_113C,
  MISSILE_CODE_SIZE_113C,
  MONSEQ_TABLE_COUNT_113C,
  MONSEQ_TXT_COUNT_113C,
  OVERLAY_TXT_COUNT_113C,
  SKILLDESC_CODE_SIZE_113C,
  SKILLDESC_TXT_COUNT_113C,
  SKILLS_TXT_COUNT_113C,
  SKILL_CODE_SIZE_113C,
  hydrateD2GameSkillTablesIntoMemory113c,
} from '../../../src/d2kern-113c/tables/skills-datatbls-113c.ts'
import { encodeC2sGameLogon } from '../../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import {
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'
import { CopyOnWritePageMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')
const DATATBLS_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const D2COMMON_DLL_PATH = join(REPO_ROOT, 'samples/d2/D2Common.dll')
const D2GAME_DLL_PATH = join(REPO_ROOT, 'samples/d2/D2Game.dll')

function loadRealDatatblsImage(): SparseMemory113c {
  const raw = gunzipSync(readFileSync(DATATBLS_IMG_PATH))
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const stride = dv.getUint32(16, true)
  const npages = dv.getUint32(20, true)
  const mem = new SparseMemory113c()
  let off = 32
  for (let i = 0; i < npages; i++) {
    const pageVa = dv.getUint32(off, true) >>> 0
    mem.loadBlock(pageVa, raw.subarray(off + 4, off + 4 + 4096))
    off += stride
  }
  return mem
}

function readBytes(m: Memory113c, va: number, len: number): Uint8Array {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = m.u8((va + i) >>> 0)
  }
  return out
}

function readPeSectionVa(dllPath: string, va: number, size: number): Uint8Array {
  const pe = readFileSync(dllPath)
  const dv = new DataView(pe.buffer, pe.byteOffset, pe.byteLength)
  const peOff = dv.getUint32(0x3c, true)
  const nSec = dv.getUint16(peOff + 6, true)
  const optSz = dv.getUint16(peOff + 20, true)
  const imgBase = dv.getUint32(peOff + 24 + 28, true) >>> 0
  const secOff = peOff + 24 + optSz
  const rva = (va - imgBase) >>> 0
  for (let i = 0; i < nSec; i++) {
    const so = secOff + i * 40
    const vsize = dv.getUint32(so + 8, true)
    const vaddr = dv.getUint32(so + 12, true)
    const rsize = dv.getUint32(so + 16, true)
    const rptr = dv.getUint32(so + 20, true)
    if (rva >= vaddr && rva < vaddr + Math.max(vsize, rsize)) {
      const foff = rptr + (rva - vaddr)
      return new Uint8Array(pe.subarray(foff, foff + size))
    }
  }
  throw new Error(`VA 0x${va.toString(16)} not found in ${dllPath}`)
}

function bootFreshBridgePlayer(
  bridge: D2gsKernelBridge113c,
  clientId = 1,
  charName = 'Hero',
): {
  readonly clientId: number
  readonly pPlayer: number
  readonly pClient: number
} {
  const handle = bridge.registerHeadlessClient(clientId, {
    defaultCharName: charName,
    defaultCharClass: 1,
  })
  bridge.feedC2SPacket(
    clientId,
    encodeC2sGameLogon({
      gameHash: 0,
      gameToken: clientId,
      charClass: 1,
      versionByte: 0x0d,
      charName,
    }),
  )
  bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
  bridge.stepFrame()
  const pPlayer = handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  const pPlrData = bridge.m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
  const pClient = bridge.m.u32((pPlrData + 0x9c) >>> 0) >>> 0
  expect(pClient).not.toBe(0)
  bridge.drainUncompressedS2CPackets(clientId)
  return { clientId, pPlayer, pClient }
}

describe('[K5 / #2031] Phase 2B-2a: Authentic 1.13c Skill/Missile/Calc Binary Tables & Runtime Fixes', () => {
  it('hydrates Skills, SkillDesc, Missiles, Calc blobs, Class/Passive/States derived arrays, MonSeq, and PLR_TO_MON_MODE byte-for-byte vs real 1.13c image & D2Common.dll', () => {
    const realMem = loadRealDatatblsImage()
    const bridge = new D2gsKernelBridge113c({ areaId: 1 })
    const m = bridge.m
    const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const realSgpt = realMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    expect(sgpt).toBe(D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
    expect(realSgpt).toBe(D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)

    // Verify counts and raw binary payloads byte-for-byte
    expect(m.u32((sgpt + 0xba0) >>> 0)).toBe(SKILLS_TXT_COUNT_113C)
    expect(readBytes(m, m.u32((sgpt + 0xb98) >>> 0), SKILLS_TXT_COUNT_113C * 0x23c)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xb98) >>> 0), SKILLS_TXT_COUNT_113C * 0x23c),
    )

    expect(m.u32((sgpt + 0xb94) >>> 0)).toBe(SKILLDESC_TXT_COUNT_113C)
    expect(readBytes(m, m.u32((sgpt + 0xb8c) >>> 0), SKILLDESC_TXT_COUNT_113C * 0x120)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xb8c) >>> 0), SKILLDESC_TXT_COUNT_113C * 0x120),
    )

    expect(m.u32((sgpt + 0xb6c) >>> 0)).toBe(MISSILES_TXT_COUNT_113C)
    expect(m.u32(0x6fdf0a44)).toBe(MISSILES_TXT_COUNT_113C)
    expect(readBytes(m, m.u32(0x6fdf0a3c), MISSILES_TXT_COUNT_113C * 0x1a4)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdf0a3c), MISSILES_TXT_COUNT_113C * 0x1a4),
    )

    // Calc bytecode blobs: pSkillCode, pSkillDescCode, pMissileCode
    expect(m.u32((sgpt + 0x044) >>> 0)).toBe(SKILL_CODE_SIZE_113C)
    expect(m.u32((sgpt + 0x048) >>> 0)).toBe(SKILL_CODE_SIZE_113C)
    expect(readBytes(m, m.u32((sgpt + 0x040) >>> 0), SKILL_CODE_SIZE_113C)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0x040) >>> 0), SKILL_CODE_SIZE_113C),
    )

    expect(m.u32((sgpt + 0x050) >>> 0)).toBe(SKILLDESC_CODE_SIZE_113C)
    expect(m.u32((sgpt + 0x054) >>> 0)).toBe(SKILLDESC_CODE_SIZE_113C)
    expect(readBytes(m, m.u32((sgpt + 0x04c) >>> 0), SKILLDESC_CODE_SIZE_113C)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0x04c) >>> 0), SKILLDESC_CODE_SIZE_113C),
    )

    expect(m.u32((sgpt + 0x064) >>> 0)).toBe(MISSILE_CODE_SIZE_113C)
    expect(m.u32((sgpt + 0x068) >>> 0)).toBe(MISSILE_CODE_SIZE_113C)
    expect(readBytes(m, m.u32((sgpt + 0x060) >>> 0), MISSILE_CODE_SIZE_113C)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0x060) >>> 0), MISSILE_CODE_SIZE_113C),
    )

    // Derived class skills, passive/aura skills, overlay count (+0xBC0)
    expect(m.u32((sgpt + 0xba8) >>> 0)).toBe(30)
    expect(readBytes(m, m.u32((sgpt + 0xba4) >>> 0), 7 * 4)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xba4) >>> 0), 7 * 4),
    )
    expect(readBytes(m, m.u32((sgpt + 0xbac) >>> 0), 7 * 30 * 2)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xbac) >>> 0), 7 * 30 * 2),
    )
    expect(m.u32((sgpt + 0xbb0) >>> 0)).toBe(29)
    expect(readBytes(m, m.u32((sgpt + 0xbb4) >>> 0), 29 * 2)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xbb4) >>> 0), 29 * 2),
    )
    expect(m.u32((sgpt + 0xbc0) >>> 0)).toBe(OVERLAY_TXT_COUNT_113C)

    // Derived States.bin arrays (+0x16C..+0x190)
    const statePairs: readonly [number, number, number][] = [
      [0x16c, 0x170, 6],
      [0x174, 0x178, 26],
      [0x17c, 0x180, 7],
      [0x184, 0x188, 6],
      [0x18c, 0x190, 2],
    ]
    for (const [pOff, cOff, cnt] of statePairs) {
      expect(m.u32((sgpt + cOff) >>> 0)).toBe(cnt)
      expect(readBytes(m, m.u32((sgpt + pOff) >>> 0), cnt * 2)).toEqual(
        readBytes(realMem, realMem.u32((realSgpt + pOff) >>> 0), cnt * 2),
      )
    }

    // MonSeqTxt (+0xB78/+0xB80) & rebased MonSeqTable (+0xB84/+0xB88 = 0x6FDF0A5C/0x6FDF0A60)
    expect(m.u32((sgpt + 0xb80) >>> 0)).toBe(MONSEQ_TXT_COUNT_113C)
    expect(m.u32(0x6fdf0a60)).toBe(MONSEQ_TABLE_COUNT_113C)
    const pMonSeqTxt = m.u32((sgpt + 0xb78) >>> 0) >>> 0
    const pRealMonSeqTxt = realMem.u32((realSgpt + 0xb78) >>> 0) >>> 0
    expect(readBytes(m, pMonSeqTxt, MONSEQ_TXT_COUNT_113C * 6)).toEqual(
      readBytes(realMem, pRealMonSeqTxt, MONSEQ_TXT_COUNT_113C * 6),
    )
    const pMonSeqTbl = m.u32(0x6fdf0a5c) >>> 0
    const pRealMonSeqTbl = realMem.u32(0x6fdf0a5c) >>> 0
    for (let i = 0; i < MONSEQ_TABLE_COUNT_113C; i++) {
      const relActual = ((m.u32((pMonSeqTbl + i * 12) >>> 0) >>> 0) - pMonSeqTxt) >>> 0
      const relReal = ((realMem.u32((pRealMonSeqTbl + i * 12) >>> 0) >>> 0) - pRealMonSeqTxt) >>> 0
      expect(relActual).toBe(relReal)
      expect(m.u32((pMonSeqTbl + i * 12 + 4) >>> 0)).toBe(realMem.u32((pRealMonSeqTbl + i * 12 + 4) >>> 0))
      expect(m.u32((pMonSeqTbl + i * 12 + 8) >>> 0)).toBe(realMem.u32((pRealMonSeqTbl + i * 12 + 8) >>> 0))
    }

    // D2Common.dll .rdata PLR_TO_MON_MODE at 0x6FDE3088 (20 dwords)
    const dllPlrToMon = readPeSectionVa(D2COMMON_DLL_PATH, PLR_TO_MON_MODE_TABLE_VA_113C, 20 * 4)
    expect(readBytes(m, PLR_TO_MON_MODE_TABLE_VA_113C, 20 * 4)).toEqual(dllPlrToMon)
    expect(readBytes(realMem, PLR_TO_MON_MODE_TABLE_VA_113C, 20 * 4)).toEqual(dllPlrToMon)
  })

  it('hydrates all 5 D2Game .data skill & missile dispatch tables byte-exact vs D2Game.dll and leaves 0x6FDF1474 uncorrupted', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 1 })
    const m = bridge.m

    const checks: readonly [string, number, number][] = [
      ['gpSkillSrvStartFnTable', D2GAME_SKILL_SRVSTART_TABLE_VA_113C, 91 * 4],
      ['gpSkillSrvDoFnTable', D2GAME_SKILL_SRVDO_TABLE_VA_113C, 191 * 4],
      ['gMissileSrvDoFuncTable', D2GAME_MISSILE_SRVDO_TABLE_VA_113C, 53 * 4],
      ['gMissileSrvDoCount', D2GAME_MISSILE_SRVDO_COUNT_VA_113C, 4],
      ['gpMissileSrvHitFnTable', D2GAME_MISSILE_SRVHIT_TABLE_VA_113C, 71 * 4],
      ['gMissileSrvHitCount', D2GAME_MISSILE_SRVHIT_COUNT_VA_113C, 4],
      ['gpMissileSrvDmgFnTable', D2GAME_MISSILE_SRVDMG_TABLE_VA_113C, 31 * 4],
      ['gMissileSrvDmgCount', D2GAME_MISSILE_SRVDMG_COUNT_VA_113C, 4],
    ]
    for (const [label, va, size] of checks) {
      expect(readBytes(m, va, size), label).toEqual(readPeSectionVa(D2GAME_DLL_PATH, va, size))
    }
    expect(m.u32(D2GAME_MISSILE_SRVDO_COUNT_VA_113C)).toBe(53)
    expect(m.u32(D2GAME_MISSILE_SRVHIT_COUNT_VA_113C)).toBe(71)
    expect(m.u32(D2GAME_MISSILE_SRVDMG_COUNT_VA_113C)).toBe(31)

    // Verify hydrateD2GameSkillDispatchTables113c performs zero heap allocations
    const allocBefore = m.alloc(4) >>> 0
    hydrateD2GameSkillDispatchTables113c(m)
    const allocAfter = m.alloc(4) >>> 0
    expect(allocAfter).toBe((allocBefore + 4) >>> 0)

    // Verify removed bogus write: D2COMMON_LOG_ENABLED_VA_113C (0x6FDF1474) must NOT hold 0x6FDF1480
    const logEnabled = hasLoadedU32_113c(m, D2COMMON_LOG_ENABLED_VA_113C)
      ? (m.u32(D2COMMON_LOG_ENABLED_VA_113C) >>> 0)
      : 0
    expect(logEnabled).toBe(0)
  })

  it('SKILLS_EvalCalcByOffset113c evaluates real 1.13c calc bytecode identically to real snapshot memory', () => {
    const snap = loadSnapshotFile113c(
      join(REPO_ROOT, 'tests/fixtures/oracle/k1/replay/a1-bloodmoor-melee.snap-f002.ndjson.gz'),
    )
    const realMem = loadHydratedSnapshotMemory113c(snap).m
    const bridge = new D2gsKernelBridge113c({ areaId: 2 })
    const freshMem = bridge.m

    const setupSorceress = (m: Memory113c): number => {
      const pPlr = UNITS_Create113c(m, UNIT_PLAYER, 1, 1, 0)
      STATLIST_CreateEx113c(m, pPlr, 0x80000000, 0)
      STATLIST_SetUnitStat113c(m, pPlr, 12, 20, 0) // clvl = 20
      const pSkills = SKILLS_AllocSkillList113c(m, 0)
      m.set(pPlr, D2UnitStrc.pSkills, pSkills)
      // Give synergy ranks: Fire Bolt (36) lv5, Fire Ball (47) lv5, Meteor (56) lv3, Warmth (37) lv4, Charged Bolt (38) lv6
      for (const [skId, lvl] of [
        [36, 5],
        [37, 4],
        [38, 6],
        [47, 5],
        [54, 3],
        [56, 3],
      ] as const) {
        SKILLS_AddSkillToUnit113c(m, pPlr, skId)
        SKILLS_SetSkillLevelOnUnit113c(m, pPlr, skId, lvl, 0, 0, 0)
      }
      return pPlr
    }

    const pFresh = setupSorceress(freshMem)
    const pReal = setupSorceress(realMem)

    // Check synergy calc (+0x210 dwEDamSymPerCalc), calc1 (+0x138 dwCalc[0]), and Attack (#0)
    const calcChecks: readonly [number, number, number, number][] = [
      [36, 5, 0x210, 128], // Fire Bolt synergy from Fire Ball (5) + Meteor (3): (5 + 3) * 16 = 128%
      [47, 5, 0x210, 112], // Fire Ball synergy from Fire Bolt (5) + Meteor (3): (5 + 3) * 14 = 112%
      [38, 6, 0x138, 8], // Charged Bolt calc1 (+0x138): min(slvl + 2, 24) = 8 bolts at slvl 6
      [54, 3, 0x138, 0], // Teleport calc1 (unused = 0)
      [0, 1, 0x138, 0], // Attack calc1 (= 0)
    ]

    for (const [skillId, slvl, fieldOff, expectedVal] of calcChecks) {
      const pSkFresh = SKILLS_GetRecordPtrFast113c(freshMem, skillId)
      const pSkReal = SKILLS_GetRecordPtrFast113c(realMem, skillId)
      expect(pSkFresh).not.toBe(0)
      expect(pSkReal).not.toBe(0)
      const calcOffFresh = freshMem.u32((pSkFresh + fieldOff) >>> 0) >>> 0
      const calcOffReal = realMem.u32((pSkReal + fieldOff) >>> 0) >>> 0
      expect(calcOffFresh).toBe(calcOffReal)
      const valFresh = SKILLS_EvalCalcByOffset113c(freshMem, pFresh, calcOffFresh, skillId, slvl)
      const valReal = SKILLS_EvalCalcByOffset113c(realMem, pReal, calcOffReal, skillId, slvl)
      expect(valFresh).toBe(valReal)
      expect(valFresh).toBe(expectedVal)
    }
  })

  it('preserves existing snapshot buffers when hydrating over a real 1.13c snapshot', () => {
    const snapMem = loadRealDatatblsImage()
    const sgpt = snapMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const trackedSlots = [
      0x040, 0x044, 0x04c, 0x050, 0x060, 0x064,
      0x16c, 0x170, 0x174, 0x178, 0x17c, 0x180, 0x184, 0x188, 0x18c, 0x190,
      0xb64, 0xb6c, 0xb78, 0xb80, 0xb84, 0xb88, 0xb8c, 0xb94, 0xb98, 0xba0,
      0xba4, 0xba8, 0xbac, 0xbb0, 0xbb4, 0xbc0,
    ]
    const before = trackedSlots.map((off) => snapMem.u32((sgpt + off) >>> 0) >>> 0)
    const allocProbeBefore = snapMem.alloc(4) >>> 0

    let skillHydrateWrites = 0
    let skillHydrateAllocs = 0
    const spyMem: Memory113c = {
      u8: (va) => snapMem.u8(va),
      u16: (va) => snapMem.u16(va),
      u32: (va) => snapMem.u32(va),
      get: (base, field, index) => snapMem.get(base, field, index),
      setU8: (va, v) => {
        skillHydrateWrites++
        snapMem.setU8(va, v)
      },
      setU16: (va, v) => {
        skillHydrateWrites++
        snapMem.setU16(va, v)
      },
      setU32: (va, v) => {
        skillHydrateWrites++
        snapMem.setU32(va, v)
      },
      set: (base, field, val, index) => {
        skillHydrateWrites++
        snapMem.set(base, field, val, index)
      },
      alloc: (size) => {
        skillHydrateAllocs++
        return snapMem.alloc(size)
      },
      fill: (va, len, byte) => {
        skillHydrateWrites++
        snapMem.fill(va, len, byte)
      },
    }

    hydrateD2GameSkillTablesIntoMemory113c(spyMem, sgpt)
    hydrateD2GameMonsterTablesIntoMemory113c(snapMem)

    const after = trackedSlots.map((off) => snapMem.u32((sgpt + off) >>> 0) >>> 0)
    const allocProbeAfter = snapMem.alloc(4) >>> 0
    expect(after).toEqual(before)
    expect(allocProbeAfter).toBe((allocProbeBefore + 4) >>> 0)
    expect(skillHydrateWrites).toBe(0)
    expect(skillHydrateAllocs).toBe(0)
  })

  it('initializes pGame+0x1D24 (pNpcControl), runs PLAYER_LevelUp_6FD0B090_113c cleanly, and frees pModStat so 0x1D/1E/1F never leaks across subsequent ticks', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m

    // 1. pGame+0x1D24 (pNpcControl) initialized in fresh world
    const pNpcCtrl = m.u32((bridge.pGame + 0x1d24) >>> 0) >>> 0
    expect(pNpcCtrl).not.toBe(0)
    expect(m.u32((pNpcCtrl + 0x04) >>> 0)).not.toBe(0)
    expect(m.u32(pNpcCtrl)).toBeGreaterThan(0)

    const { clientId, pPlayer } = bootFreshBridgePlayer(bridge)
    const statPtsBefore = STATLIST_GetUnitStat113c(m, pPlayer, 4, 0)
    const skillPtsBefore = STATLIST_GetUnitStat113c(m, pPlayer, 5, 0)

    // 2. Grant XP for Level 2 (500 XP) and call authentic PLAYER_LevelUp_6FD0B090_113c
    STATLIST_SetUnitStat113c(m, pPlayer, 13, 500, 0)
    expect(() => PLAYER_LevelUp_6FD0B090_113c(m, pPlayer, bridge.pGame)).not.toThrow()
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 12, 0)).toBe(2)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 4, 0)).toBe(statPtsBefore + 5)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 5, 0)).toBe(skillPtsBefore + 1)

    const pListEx = m.get(pPlayer, D2UnitStrc.pStatListEx) >>> 0
    expect(pListEx).not.toBe(0)
    expect(m.get(pListEx, D2StatListExStrc.wModStatCount)).toBeGreaterThan(0)

    // 3. Frame 1 emits 0x1D/1E/1F stat updates and STATLIST_FreeModStats113c clears wModStatCount -> 0
    bridge.stepFrame()
    const frame1StatPkts = bridge
      .drainUncompressedS2CPackets(clientId)
      .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
    expect(frame1StatPkts.length).toBeGreaterThan(0)
    expect(m.get(pListEx, D2StatListExStrc.wModStatCount)).toBe(0)

    // 4. Subsequent frames must NOT re-emit stale level-up 0x1D/1E/1F stat updates
    bridge.stepFrame()
    bridge.stepFrame()
    const subsequentStatPkts = bridge
      .drainUncompressedS2CPackets(clientId)
      .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
    expect(subsequentStatPkts).toEqual([])
  })

  it('enforces authentic 0x6FCEC030 curLife===0 && prevLife!==0 guard and fixes findItemInInventoryByBodyLocK2 empty-slot / +0x44/+0x45 lookup', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const { pPlayer, pClient } = bootFreshBridgePlayer(bridge)

    // Part A: 0x6FCEC030 guard (`D2Game.dll:0x6FCEC0CA..0x6FCEC0D3`)
    // Prime sync shadow state (`pClient+0x48C`) with bForceSync = 1
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 100 << 8, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 100 << 8, 0)
    expect(PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, pPlayer, pPlayer, 1)).toBe(1)

    // With bForceSync = 0, curLife === 0 and prevLife === 100 (!== 0): authentic DLL returns 0
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 0, 0)
    expect(PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, pPlayer, pPlayer, 0)).toBe(0)

    // With bForceSync = 0, curLife === 50 (> 0) and prevLife === 100 (pctDiff = 50 >= 10): returns 1
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 50 << 8, 0)
    expect(PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, pPlayer, pPlayer, 0)).toBe(1)

    // Part B: non-vacuous findItemInInventoryByBodyLocK2 (`0x6fded378`, `+0x44/+0x45`, empty-slot safety)
    // Use SUNITDMG_GetWeaponBlockChance_6FCFA540_113c with STAT_PASSIVE_WEAPON_BLOCK (0x15c) layer 45 (ITYPE_WEAPON) = 55
    STATLIST_SetUnitStat113c(m, pPlayer, 0x15c, 55, 45)
    const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    expect(pInv).not.toBe(0)
    // Lazily initialize grid 0 via authentic D2Common.#11139 (`0x6FD6E670`, reads `0x6fded378`)
    expect(INVENTORY_GetItemFromBodyLocMemPort113c(m, pInv, 1)).toBe(0)
    const pGrids = m.u32((pInv + 0x14) >>> 0) >>> 0
    expect(pGrids).not.toBe(0)
    const ppItems = m.u32((pGrids + 0x0c) >>> 0) >>> 0
    expect(ppItems).not.toBe(0)

    // Hand Axe (dwClassId = 0, ITYPE_WEAPON = 45)
    const pWeapon = UNITS_Create113c(m, UNIT_ITEM, 0, 9901, bridge.pGame)
    const pItemData = m.alloc(0x74) >>> 0
    m.set(pWeapon, D2UnitStrc.pUnitData, pItemData)
    m.setU32((pInv + 0x0c) >>> 0, pWeapon)
    m.setU32((ppItems + 4 * 4) >>> 0, 0) // RARM empty
    m.setU32((ppItems + 5 * 4) >>> 0, 0) // LARM empty

    // Negative trap 1 (valid grid-0, empty RARM/LARM, pFirstItem has swapped HEAD=1 / nInvPage=4) -> must return 0
    m.setU8((pItemData + 0x44) >>> 0, 1)
    m.setU8((pItemData + 0x45) >>> 0, 4)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    // Negative trap 2 (valid grid-0, empty RARM/LARM, pFirstItem has RARM=4 / nInvPage=0xff) -> must NOT fall through
    m.setU8((pItemData + 0x44) >>> 0, 4)
    m.setU8((pItemData + 0x45) >>> 0, 0xff)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    // Positive controls (valid grid-0 with RARM or LARM occupied) -> must return 55
    m.setU32((ppItems + 4 * 4) >>> 0, pWeapon)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(55)
    m.setU32((ppItems + 4 * 4) >>> 0, 0)
    m.setU32((ppItems + 5 * 4) >>> 0, pWeapon)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(55)
    m.setU32((ppItems + 5 * 4) >>> 0, 0)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    // Linked-list fallback when nGrids === 0: reject swapped (+0x44=0xff,+0x45=4) and bag (+0x44=4,+0x45=0); accept (+0x44=4|5,+0x45=0xff)
    m.setU32((pInv + 0x18) >>> 0, 0)
    m.setU8((pItemData + 0x44) >>> 0, 0xff)
    m.setU8((pItemData + 0x45) >>> 0, 4)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    m.setU8((pItemData + 0x44) >>> 0, 4)
    m.setU8((pItemData + 0x45) >>> 0, 0)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    m.setU8((pItemData + 0x44) >>> 0, 4)
    m.setU8((pItemData + 0x45) >>> 0, 1)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(0)

    m.setU8((pItemData + 0x44) >>> 0, 4)
    m.setU8((pItemData + 0x45) >>> 0, 0xff)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(55)

    m.setU8((pItemData + 0x44) >>> 0, 5)
    m.setU8((pItemData + 0x45) >>> 0, 0xff)
    expect(SUNITDMG_GetWeaponBlockChance_6FCFA540_113c(m, pPlayer)).toBe(55)

    expect(m.u8(0x6fded378)).toBe(13)
    expect(pClient).not.toBe(0)
  })

  it('guards 0x6fdd90b0 (gdwBitMasks), target pointers, and signed sgpt+0xc00 in hasHydratedCoreItemTables113c with VA-trace non-vacuity proof', () => {
    const traceCheckItemTypeId = (
      mem: Memory113c,
      pItem: number,
      itemTypeId: number,
    ): { result: number; memPortHit: boolean } => {
      beginVaTrace113c()
      let result = -1
      let hits: Set<string>
      try {
        result = ITEMS_CheckItemTypeId113c(mem, pItem, itemTypeId)
      } finally {
        hits = endVaTrace113c()
      }
      return { result, memPortHit: hits.has('D2Common:0x6FD74430') }
    }

    // Positive control A: standalone hydrateD2GameMonsterTablesIntoMemory113c + initD2GameGlobalsInMem113c
    // hydrates authentic 16-byte 0x6fded378 (`0x0000010d`) + bitmasks and hits canonical D2Common:0x6FD74430.
    const standalone = new SparseMemory113c()
    hydrateD2GameMonsterTablesIntoMemory113c(standalone)
    const standaloneSgpt = standalone.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    initD2GameGlobalsInMem113c(standalone, standaloneSgpt)
    expect(hasLoadedU32_113c(standalone, 0x6fded378)).toBe(true)
    expect(standalone.u32(0x6fded378) >>> 0).toBe(0x0000010d)
    const pStandaloneAxe = UNITS_Create113c(standalone, UNIT_ITEM, 0, 499, 0)
    expect(traceCheckItemTypeId(standalone, pStandaloneAxe, 45)).toEqual({ result: 1, memPortHit: true })
    expect(traceCheckItemTypeId(standalone, pStandaloneAxe, 2)).toEqual({ result: 0, memPortHit: true })

    // Case 1: SparseMemory113c with core tables + full 16B 0x6fded378 hydrated, but 0x6fdd90b0 unloaded -> clean fallback (no memport hit, no throw)
    const sparse = new SparseMemory113c()
    hydrateD2GameMonsterTablesIntoMemory113c(sparse)
    sparse.fill(0x6fded378, 16, 0)
    sparse.setU8(0x6fded378, 13)
    sparse.setU8(0x6fded379, 1)
    expect(hasLoadedU32_113c(sparse, 0x6fded378)).toBe(true)
    const pSparseAxe = UNITS_Create113c(sparse, UNIT_ITEM, 0, 500, 0)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false }) // ITYPE_WEAPON
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: false }) // ITYPE_SHIELD

    // Case 2: CopyOnWritePageMemory113c with 0x6fdd90b0 zero-filled -> must NOT hit memport or silently return 0
    const cow = new CopyOnWritePageMemory113c()
    hydrateD2GameMonsterTablesIntoMemory113c(cow)
    cow.fill(0x6fded378, 16, 0)
    cow.setU8(0x6fded378, 13)
    cow.setU8(0x6fded379, 1)
    const pCowAxe = UNITS_Create113c(cow, UNIT_ITEM, 0, 501, 0)
    expect(traceCheckItemTypeId(cow, pCowAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(cow, pCowAxe, 2)).toEqual({ result: 0, memPortHit: false })

    // Positive control B: populate authentic 32-dword bitmask table -> MUST hit D2Common:0x6FD74430
    const bitMasksVa = sparse.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) {
      sparse.setU32((bitMasksVa + i * 4) >>> 0, (1 << i) >>> 0)
    }
    sparse.setU32(0x6fdd90b0, bitMasksVa)
    const sgpt = sparse.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: true })
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: true })

    // Case 3: sgpt+0xc00 === 0 AND sgpt+0xc00 === 0xffffffff (-1) -> clean fallback (no memport hit, no silent 0)
    const origStride = sparse.u32((sgpt + 0xc00) >>> 0) >>> 0
    sparse.setU32((sgpt + 0xc00) >>> 0, 0)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: false })
    sparse.setU32((sgpt + 0xc00) >>> 0, 0xffffffff)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: false })
    sparse.setU32((sgpt + 0xc00) >>> 0, origStride)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: true })

    // Case 4a: dangling 0x6fdd90b0 = 0xdead0000 and zeroed 128B bitmask buffer -> clean fallback
    sparse.setU32(0x6fdd90b0, 0xdead0000)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: false })

    const zeroMasksVa = sparse.alloc(32 * 4) >>> 0
    sparse.fill(zeroMasksVa, 32 * 4, 0)
    sparse.setU32(0x6fdd90b0, zeroMasksVa)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 2)).toEqual({ result: 0, memPortHit: false })
    sparse.setU32(0x6fdd90b0, bitMasksVa)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: true })

    // Case 4b: dangling 0x6fdefb98 (pItemsTxt) and dangling sgpt+0xc04 (pEquivTable) -> clean fallback
    const origItemsTxt = sparse.u32(0x6fdefb98) >>> 0
    sparse.setU32(0x6fdefb98, 0xdead0000)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    sparse.setU32(0x6fdefb98, origItemsTxt)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: true })

    const origEquiv = sparse.u32((sgpt + 0xc04) >>> 0) >>> 0
    sparse.setU32((sgpt + 0xc04) >>> 0, 0xdead0000)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    sparse.setU32((sgpt + 0xc04) >>> 0, origEquiv)
    expect(traceCheckItemTypeId(sparse, pSparseAxe, 45)).toEqual({ result: 1, memPortHit: true })

    // Case 4c: real checked-in d2game-datatbls-113c.img.gz (where [0x6fdd90b0] = 0x97840 is uncaptured)
    // must NOT throw on SparseMemory113c and must NOT silently return 0 on CopyOnWritePageMemory113c.
    const imgSparse = loadRealDatatblsImage()
    const pImgSparseAxe = UNITS_Create113c(imgSparse, UNIT_ITEM, 0, 502, 0)
    expect(traceCheckItemTypeId(imgSparse, pImgSparseAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(imgSparse, pImgSparseAxe, 2)).toEqual({ result: 0, memPortHit: false })

    const imgCow = new CopyOnWritePageMemory113c()
    imgCow.loadBaseImageFile(DATATBLS_IMG_PATH)
    const pImgCowAxe = UNITS_Create113c(imgCow, UNIT_ITEM, 0, 503, 0)
    expect(traceCheckItemTypeId(imgCow, pImgCowAxe, 45)).toEqual({ result: 1, memPortHit: false })
    expect(traceCheckItemTypeId(imgCow, pImgCowAxe, 2)).toEqual({ result: 0, memPortHit: false })
  })

  it('walks all clients along pClient+0x4a8 before STATLIST_FreeModStats113c so non-head and head clients both emit 0x1D/1E/1F once on level-up', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const c1 = bootFreshBridgePlayer(bridge, 1, 'Hero1')
    const c2 = bootFreshBridgePlayer(bridge, 2, 'Hero2')
    bridge.drainUncompressedS2CPackets(c1.clientId)
    bridge.drainUncompressedS2CPackets(c2.clientId)

    // Confirm linked-list order: head = Client 2, next (+0x4a8) = Client 1 (non-head)
    expect(m.u32((bridge.pGame + 0x88) >>> 0) >>> 0).toBe(c2.pClient)
    expect(m.u32((c2.pClient + 0x4a8) >>> 0) >>> 0).toBe(c1.pClient)

    // Level up NON-HEAD Client 1: must receive 0x1D/1E/1F on tick 1 (wModStatCount -> 0) and 0 on ticks 2..6
    const pListEx1 = m.get(c1.pPlayer, D2UnitStrc.pStatListEx) >>> 0
    STATLIST_SetUnitStat113c(m, c1.pPlayer, 13, 500, 0)
    PLAYER_LevelUp_6FD0B090_113c(m, c1.pPlayer, bridge.pGame)
    expect(m.get(pListEx1, D2StatListExStrc.wModStatCount)).toBeGreaterThan(0)

    bridge.stepFrame()
    const c1Tick1 = bridge
      .drainUncompressedS2CPackets(c1.clientId)
      .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
    bridge.drainUncompressedS2CPackets(c2.clientId)
    expect(c1Tick1.length).toBeGreaterThan(0)
    expect(m.get(pListEx1, D2StatListExStrc.wModStatCount)).toBe(0)

    for (let t = 2; t <= 6; t++) {
      bridge.stepFrame()
      const c1Later = bridge
        .drainUncompressedS2CPackets(c1.clientId)
        .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
      bridge.drainUncompressedS2CPackets(c2.clientId)
      expect(c1Later, `Client 1 tick ${t}`).toEqual([])
    }

    // Level up HEAD Client 2: must also emit 0x1D/1E/1F once on tick 1 and 0 on ticks 2..6
    const pListEx2 = m.get(c2.pPlayer, D2UnitStrc.pStatListEx) >>> 0
    STATLIST_SetUnitStat113c(m, c2.pPlayer, 13, 500, 0)
    PLAYER_LevelUp_6FD0B090_113c(m, c2.pPlayer, bridge.pGame)
    expect(m.get(pListEx2, D2StatListExStrc.wModStatCount)).toBeGreaterThan(0)

    bridge.stepFrame()
    const c2Tick1 = bridge
      .drainUncompressedS2CPackets(c2.clientId)
      .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
    bridge.drainUncompressedS2CPackets(c1.clientId)
    expect(c2Tick1.length).toBeGreaterThan(0)
    expect(m.get(pListEx2, D2StatListExStrc.wModStatCount)).toBe(0)

    for (let t = 2; t <= 6; t++) {
      bridge.stepFrame()
      const c2Later = bridge
        .drainUncompressedS2CPackets(c2.clientId)
        .filter((p) => p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)
      bridge.drainUncompressedS2CPackets(c1.clientId)
      expect(c2Later, `Client 2 tick ${t}`).toEqual([])
    }
  })

  it('guards unloaded client pointers / partial sparse clients in multi-client walk and clears pArenaUnit flags at end of frame', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const c1 = bootFreshBridgePlayer(bridge, 1, 'ArenaGuardHero')
    bridge.drainUncompressedS2CPackets(c1.clientId)

    // 1. Populated pArenaUnit on !hasHydratedItemTables113c emits 0x65 once on tick 1, clears pArenaUnit+4 -> 0, and emits 0 on tick 2
    const pPlrData = m.get(c1.pPlayer, D2UnitStrc.pUnitData) >>> 0
    expect(pPlrData).not.toBe(0)
    const pArenaCtrl = m.u32((bridge.pGame + 0x1d28) >>> 0) >>> 0
    expect(pArenaCtrl).not.toBe(0)
    const pArenaUnit = m.alloc(8) >>> 0
    m.fill(pArenaUnit, 8, 0)
    m.setU32((pPlrData + 0x34) >>> 0, pArenaUnit)
    m.setU16(pArenaUnit, 5)
    m.setU32((pArenaUnit + 4) >>> 0, 1)
    m.setU32((pArenaCtrl + 8) >>> 0, (m.u32((pArenaCtrl + 8) >>> 0) | 0x400) >>> 0)

    bridge.stepFrame()
    const tick1Kills = bridge
      .drainUncompressedS2CPackets(c1.clientId)
      .filter((p) => p.opcode === 0x65)
    expect(tick1Kills.length).toBe(1)
    expect(m.u32((pArenaUnit + 4) >>> 0)).toBe(0)

    bridge.stepFrame()
    const tick2Kills = bridge
      .drainUncompressedS2CPackets(c1.clientId)
      .filter((p) => p.opcode === 0x65)
    expect(tick2Kills).toEqual([])

    // 2. Partial sparse client with +0x174=0, +0x1b4=0, +0x4a8=0 and unloaded +0x1a8/+0x3d4 must NOT throw
    const pPartialClient = 0x55000000
    m.setU32((pPartialClient + 0x174) >>> 0, 0)
    m.setU32((pPartialClient + 0x1b4) >>> 0, 0)
    m.setU32((pPartialClient + 0x4a8) >>> 0, 0)
    m.setU32((c1.pClient + 0x4a8) >>> 0, pPartialClient)
    expect(() => bridge.stepFrame()).not.toThrow()

    // 3. Dangling pClient+0x4a8 = 0xdead0000 on SparseMemory113c must NOT throw
    m.setU32((c1.pClient + 0x4a8) >>> 0, 0xdead0000)
    expect(() => bridge.stepFrame()).not.toThrow()

    // 4. Dangling pGame+0x88 = 0xdead0000 on SparseMemory113c must NOT throw
    m.setU32((bridge.pGame + 0x88) >>> 0, 0xdead0000)
    expect(() => bridge.stepFrame()).not.toThrow()
  })

  it('hardens partial-table guards (MonSeqTxt preservation, undersized MonSeqTxt replacement, ptr=0/cnt>0 recovery, 20-dword PLR_TO_MON_MODE) and signed DifficultyLevels count check', () => {
    // Part A & B: partial sgpt & partial PLR_TO_MON_MODE hardening
    const mem = new SparseMemory113c()
    const sgpt = mem.alloc(0xce0) >>> 0
    const sentinelMonSeqTxt = mem.alloc(MONSEQ_TXT_COUNT_113C * 6) >>> 0
    mem.setU32((sgpt + 0xb78) >>> 0, sentinelMonSeqTxt)
    mem.setU32((sgpt + 0xb80) >>> 0, MONSEQ_TXT_COUNT_113C)
    // Corrupt count-without-pointer slots (ptr=0, cnt>0)
    mem.setU32((sgpt + 0x16c) >>> 0, 0)
    mem.setU32((sgpt + 0x170) >>> 0, 6)
    mem.setU32((sgpt + 0xb98) >>> 0, 0)
    mem.setU32((sgpt + 0xba0) >>> 0, 10)
    // Partial PLR_TO_MON_MODE: only indices 0..1 loaded, 2..19 unloaded
    mem.setU32(PLR_TO_MON_MODE_TABLE_VA_113C, 0)
    mem.setU32((PLR_TO_MON_MODE_TABLE_VA_113C + 4) >>> 0, 1)

    hydrateD2GameSkillTablesIntoMemory113c(mem, sgpt)

    // Existing valid MonSeqTxt preserved and MonSeqTable rebased against it
    expect(mem.u32((sgpt + 0xb78) >>> 0) >>> 0).toBe(sentinelMonSeqTxt)
    expect(mem.u32((sgpt + 0xb88) >>> 0)).toBe(MONSEQ_TABLE_COUNT_113C)
    const pMonSeqTbl = mem.u32((sgpt + 0xb84) >>> 0) >>> 0
    expect(mem.u32(pMonSeqTbl) >>> 0).toBe(sentinelMonSeqTxt)

    // Undersized nMonSeqTxt (< MONSEQ_TXT_COUNT_113C = 1010) with unset MonSeqTable is replaced so rec59 never reads OOB
    const memSmall = new SparseMemory113c()
    const sgptSmall = memSmall.alloc(0xce0) >>> 0
    const smallMonSeqTxt = memSmall.alloc(500 * 6) >>> 0
    memSmall.setU32((sgptSmall + 0xb78) >>> 0, smallMonSeqTxt)
    memSmall.setU32((sgptSmall + 0xb80) >>> 0, 500)
    hydrateD2GameSkillTablesIntoMemory113c(memSmall, sgptSmall)
    const repairedMonSeqTxt = memSmall.u32((sgptSmall + 0xb78) >>> 0) >>> 0
    expect(repairedMonSeqTxt).not.toBe(smallMonSeqTxt)
    expect(memSmall.u32((sgptSmall + 0xb80) >>> 0)).toBe(MONSEQ_TXT_COUNT_113C)
    const pSmallTbl = memSmall.u32((sgptSmall + 0xb84) >>> 0) >>> 0
    const rec59Base = memSmall.u32((pSmallTbl + 59 * 12) >>> 0) >>> 0
    const rec59Frames = memSmall.u32((pSmallTbl + 59 * 12 + 4) >>> 0) >>> 0
    expect(rec59Frames).toBeGreaterThan(0)
    expect(() => memSmall.u8((rec59Base + rec59Frames * 6 - 1) >>> 0)).not.toThrow()

    // ptr=0/cnt>0 slots repaired
    expect(mem.u32((sgpt + 0x16c) >>> 0) >>> 0).not.toBe(0)
    expect(mem.u32((sgpt + 0xb98) >>> 0) >>> 0).not.toBe(0)
    expect(mem.u32((sgpt + 0xba0) >>> 0)).toBe(SKILLS_TXT_COUNT_113C)

    // All 20 dwords of PLR_TO_MON_MODE hydrated byte-exact vs D2Common.dll
    const dllPlrToMon = readPeSectionVa(D2COMMON_DLL_PATH, PLR_TO_MON_MODE_TABLE_VA_113C, 20 * 4)
    expect(readBytes(mem, PLR_TO_MON_MODE_TABLE_VA_113C, 20 * 4)).toEqual(dllPlrToMon)

    // Part C: signed DifficultyLevels count check (`0x6fdf0b58 = -1` must NOT cause negative-index OOB read)
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const bm = bridge.m
    const pMerc = UNITS_Create113c(bm, UNIT_MONSTER, 271, 7001, bridge.pGame) // Rogue Scout
    const pBoss = UNITS_Create113c(bm, UNIT_MONSTER, 156, 7002, bridge.pGame) // Andariel
    bm.setU32((pMerc + 0x80) >>> 0, bridge.pGame)
    bm.setU32((pBoss + 0x80) >>> 0, bridge.pGame)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(bm, pMerc, pBoss)).toBe(500)
    bm.setU32(0x6fdf0b58, 0xffffffff)
    expect(SUNITDMG_GetPvpOrPetDamageMultiplier113c(bm, pMerc, pBoss)).toBe(500)
  })

  it('clears boot-hydration pClient+0x1b8/1bc/1c0 residue on p52-dot-ticks and p52-sorceress-elemental snapshot adoption', () => {
    const snapshots = [
      join(REPO_ROOT, 'tests/fixtures/oracle/k1/replay/p52-dot-ticks.snap-f002.ndjson.gz'),
      join(REPO_ROOT, 'tests/fixtures/oracle/k3/replay/p52-sorceress-elemental.snap-f002.ndjson.gz'),
    ]
    for (const snapFile of snapshots) {
      const snap = loadSnapshotFile113c(snapFile)
      const booted = loadHydratedSnapshotMemory113c(snap)
      const bridge = new D2gsKernelBridge113c({
        adoptSnapshot: true,
        memory: booted.m,
        pGame: booted.pGame,
      })
      const adoptedIds = bridge.getAdoptedClientIds()
      expect(adoptedIds.length).toBeGreaterThan(0)
      let pClient = booted.m.u32((booted.pGame + 0x88) >>> 0) >>> 0
      let checkedClients = 0
      while (pClient !== 0 && checkedClients < 64) {
        checkedClients++
        expect(booted.m.u32((pClient + 0x1b8) >>> 0), `${snapFile} pClient+0x1b8`).toBe(0)
        expect(booted.m.u32((pClient + 0x1bc) >>> 0), `${snapFile} pClient+0x1bc`).toBe(0)
        expect(booted.m.u32((pClient + 0x1c0) >>> 0), `${snapFile} pClient+0x1c0`).toBe(0)
        pClient = booted.m.u32((pClient + 0x4a8) >>> 0) >>> 0
      }
      expect(checkedClients).toBeGreaterThan(0)
    }
  })
})
