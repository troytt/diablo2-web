/**
 * `#2080` (`[K8b-3]` Act 4 Group `A4G2`) real-execution regression tests for the three
 * Diablo II v1.13c parity fixes uncovered during Act 4 Chaos Sanctuary / Diablo / Act 5 portal
 * verification:
 *
 * 1. `D2Common.dll:0x6FDA9BD0` (`DATATBLS_LoadSuperUniquesTxt`): `hydrateD2GameMonsterTablesIntoMemory113c`
 *    populates `sgptDataTables->nSuperUniqueIds[66]` (`sgpt+0xAE0..+0xB63` = `0x6FDF09B8..0x6FDF0A3B`)
 *    byte-exact against `d2game-datatbls-113c.img.gz`, fixing Chaos Sanctuary seal boss lookups
 *    (`+0xB28=36` Infector of Souls, `+0xB2A=37` Lord De Seis, `+0xB2C=38` Grand Vizier of Chaos)
 *    and Act 5 quest SuperUniques while preserving zero-write snapshot invariance.
 * 2. `D2Common.dll:0x6FD6E920` (`INVENTORY_InitItemGfxCodeTable`): `hydrateD2CommonItemStaticTables113c`
 *    zero-initializes `.bss` sentinel `0x6FDF13A0` (`ITEM_GFX_CACHE_COUNT_VA_113C`) when unloaded,
 *    preventing `SparseMemory113c: read of unloaded byte 0x6fdf13a0` during
 *    `PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c` while preserving zero-write invariance
 *    on already-hydrated snapshots.
 * 3. `D2Game.dll:0x6FCFE0C0` (`SUNITDMG_ApplyDamage` at `0x6FCFE211`): removes the spurious inline
 *    `STATE_LIFETAP (58)` leech & `STATES_SetMonsterSkillIconOnUnit(att, 0x97, 0)` block from the
 *    hydrated `dllAbi` path (Life Tap is dispatched solely via registered `D2UnitEventStrc` callbacks
 *    `0x6FC57030` -> `0x6FC6E760`), preventing spurious `S2C 0x11` (`0x97`) packets and room-list
 *    reordering on frames `F3124`/`F3158`/`F6205`/`F9438`.
 *
 * Binary evidence: `kb/quests/a4q3-chaos-sanctuary-parity-113c.md`.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import {
  D2COMMON_ITEM_GFX_CACHE_COUNT_VA_113C,
  INVENTORY_InitItemGfxCodeTable113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import {
  STATES_ToggleState113c,
  STATLIST_CheckUnitStatListFlag100113c,
  STATLIST_GetStatListFromUnitAndFlag113c,
  STATLIST_GetTotalStatValueLayer0_113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { SUNITDMG_ApplyDamage113c } from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import { PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c } from '../../../src/d2kern-113c/game/k2-w8b1-113c.ts'
import { D2DamageStrc, D2DamageStrc_SIZE } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  ITEM_GFX_CACHE_COUNT_VA_113C,
  hydrateD2CommonItemStaticTables113c,
} from '../../../src/d2kern-113c/tables/item-datatbls-113c.ts'
import { hydrateD2GameMonsterTablesIntoMemory113c } from '../../../src/d2kern-113c/tables/monster-datatbls-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { BotDriver } from '../../../tools/oracle/bot/bot-driver.ts'
import { CopyOnWritePageMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const DATATBLS_IMG_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const PREREQ_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-a4-wp-river.d2s')

describe('[K8b-3 / #2080] Act 4 A4G2 Chaos Sanctuary & Diablo 1.13c Kernel Parity Fixes', () => {
  it('populates sgptDataTables->nSuperUniqueIds[66] (0x6FDF09B8..0x6FDF0A3B) byte-exact vs real 1.13c datatbls and preserves snapshot invariance', () => {
    const realImg = new CopyOnWritePageMemory113c()
    realImg.loadBaseImageFile(DATATBLS_IMG_PATH)
    const realSgpt = realImg.u32(0x6fde9e1c) >>> 0

    const bridge = new D2gsKernelBridge113c({ areaId: 103, initSeed: 22222, expansion: true })
    const m = bridge.m
    const sgpt = m.u32(0x6fde9e1c) >>> 0
    expect(sgpt).toBe(realSgpt)

    // Verify all 66 uint16 entries (`sgpt+0xAE0..0xB63`) byte-exact against real 1.13c `D2Common.dll`.
    for (let i = 0; i < 66; i++) {
      const va = (sgpt + 0xae0 + i * 2) >>> 0
      expect(m.u16(va), `nSuperUniqueIds[${String(i)}] at 0x${va.toString(16)}`).toBe(realImg.u16(va))
    }

    // Explicitly pin the 3 Chaos Sanctuary seal boss SuperUnique slots read by 0x6FCDBC00:
    expect(m.u16((sgpt + 0xb28) >>> 0)).toBe(36) // Infector of Souls
    expect(m.u16((sgpt + 0xb2a) >>> 0)).toBe(37) // Lord De Seis
    expect(m.u16((sgpt + 0xb2c) >>> 0)).toBe(38) // Grand Vizier of Chaos

    // Zero-write invariance on already-hydrated real 1.13c image.
    let writes = 0
    let allocs = 0
    const spy: Memory113c = {
      u8: (va) => realImg.u8(va),
      u16: (va) => realImg.u16(va),
      u32: (va) => realImg.u32(va),
      get: (b, f, i) => realImg.get(b, f, i),
      setU8: (va, v) => {
        writes++
        realImg.setU8(va, v)
      },
      setU16: (va, v) => {
        writes++
        realImg.setU16(va, v)
      },
      setU32: (va, v) => {
        writes++
        realImg.setU32(va, v)
      },
      set: (b, f, v, i) => {
        writes++
        realImg.set(b, f, v, i)
      },
      alloc: (size) => {
        allocs++
        return realImg.alloc(size)
      },
      fill: (va, len, byte) => {
        writes++
        realImg.fill(va, len, byte)
      },
    }
    hydrateD2GameMonsterTablesIntoMemory113c(spy)
    expect({ writes, allocs }).toEqual({ writes: 0, allocs: 0 })
  })

  it('hydrates D2Common .bss sentinel 0x6FDF13A0 so INVENTORY_InitItemGfxCodeTable and PLAYERSAVE succeed without sparse-memory faults', async () => {
    const freshMem = new SparseMemory113c()
    expect(hasLoadedU32_113c(freshMem, ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(false)
    hydrateD2CommonItemStaticTables113c(freshMem)
    expect(hasLoadedU32_113c(freshMem, ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(true)
    expect(freshMem.u32(ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(0)

    // Preserve non-zero cached count (0xFF) if already initialized.
    freshMem.setU32(ITEM_GFX_CACHE_COUNT_VA_113C, 0xff)
    hydrateD2CommonItemStaticTables113c(freshMem)
    expect(freshMem.u32(ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(0xff)

    // Real-execution test on booted Act 4 prereq save: INVENTORY_InitItemGfxCodeTable113c and
    // PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c complete cleanly with 0 faults.
    const d2s = new Uint8Array(readFileSync(PREREQ_SAVE_PATH))
    const resolver = await getSharedBootstrapResolver()
    const driver = BotDriver.create({
      d2s,
      mapSeed: 22222,
      difficulty: 0,
      resolveAreaBootstrap: resolver,
      maxFrames: 120,
    })
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame
    const pPlayer = driver.adapter.handle.getPlayerPtr()

    expect(hasLoadedU32_113c(m, D2COMMON_ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(true)
    expect(() => INVENTORY_InitItemGfxCodeTable113c(m)).not.toThrow()
    expect(m.u32(D2COMMON_ITEM_GFX_CACHE_COUNT_VA_113C)).toBe(0xff)
    expect(() =>
      PLAYERSAVE_SaveSinglePlayerCharFileToDisk_6FC73F10_113c(m, pGame, pPlayer, 0, 1, 1),
    ).not.toThrow()
  })

  it('does not spuriously emit overlay 0x97 (S2C 0x11) or heal inline on STATE_LIFETAP (58) in hydrated SUNITDMG_ApplyDamage (0x6FCFE211)', async () => {
    const d2s = new Uint8Array(readFileSync(PREREQ_SAVE_PATH))
    const resolver = await getSharedBootstrapResolver()
    const driver = BotDriver.create({
      d2s,
      mapSeed: 22222,
      difficulty: 0,
      resolveAreaBootstrap: resolver,
      maxFrames: 160,
    })
    // Jump to L107 River of Flame where live hostile monsters exist in hydrated rooms.
    driver.useWaypoint(107, { maxFrames: 120 })
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame
    const pPlayer = driver.adapter.handle.getPlayerPtr()
    expect(pPlayer).not.toBe(0)

    // Locate any living monster in pGame's monster hash table (`pGame + 0x1328`, 128 buckets).
    let pMonster = 0
    for (let bucket = 0; bucket < 128 && pMonster === 0; bucket++) {
      let cur = m.u32((pGame + 0x1328 + bucket * 4) >>> 0) >>> 0
      while (cur !== 0) {
        const mode = m.u32((cur + 0x10) >>> 0) | 0
        if (mode !== 0 && mode !== 12) {
          pMonster = cur
          break
        }
        cur = m.u32((cur + 0xe4) >>> 0) >>> 0
      }
    }
    expect(pMonster).not.toBe(0)

    // Set STATE_LIFETAP (58) on player WITHOUT registering a D2UnitEventStrc 0x6FC6E760 node,
    // mirroring the Oblivion Knight curse / non-matching-event scenario on F3124/F3158/F6205/F9438.
    STATES_ToggleState113c(m, pPlayer, 58, 1)
    expect(STATLIST_CheckUnitStatListFlag100113c(m, pMonster)).toBe(0)

    const pDmg = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x0001) // RESULTFLAG_HIT
    m.set(pDmg, D2DamageStrc.dwPhysDamage, 20 << 8)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, 20 << 8)

    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmg, 0)

    // Real D2Game.dll:0x6FCFE211 must NOT set flag 0x100 or stat 0xB2 = 0x97 on pMonster inline.
    expect(STATLIST_CheckUnitStatListFlag100113c(m, pMonster)).toBe(0)
    const pFlag80 = STATLIST_GetStatListFromUnitAndFlag113c(m, pMonster, 0x80) >>> 0
    if (pFlag80 !== 0) {
      expect(STATLIST_GetTotalStatValueLayer0_113c(m, pFlag80, 0xb2)).not.toBe(0x97)
    }
  })
})
