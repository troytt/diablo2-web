/**
 * `@file tests/oracle/k8a/lvltypes-dt1-collision-113c.test.ts`
 * Regression suite for `kb/world/d2common-lvltypes-stride-and-dt1-loading-113c.md`:
 *
 * Verifies that `LVL_TYPES_STRIDE_113C === 0x788` (`36 * 0x788 = 69,408` bytes, matching
 * `D2Common.dll` `0x6FDBD89A` `DATATBLS_LoadLvlTypesTxt` and `0x6FDB8443` `DRLGROOM_LoadDt1Files`),
 * sweeps all 9 DRLG tables' allocation sizes against `drlg-datatbls-113c.img.gz`, checks all 230
 * unique DT1 paths across all 36 `LvlTypes` records against `drlg-bundle.json`, and verifies
 * Act 3 (`L75` Kurast Docks) and Act 5 (`L109` Harrogath) DT1 loading, collision grid stamping,
 * and Larzuk placement `(5145, 5031)`.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { COLLISION_GetMaskAt113c } from '../../../src/d2kern-113c/common/collision.ts'
import { UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  LEVEL_DEFS_COUNT_113C,
  LEVEL_DEFS_PTR_VA_113C,
  LEVEL_DEFS_STRIDE_113C,
  LVL_MAZE_COUNT_113C,
  LVL_MAZE_PTR_VA_113C,
  LVL_MAZE_STRIDE_113C,
  LVL_PREST_COUNT_113C,
  LVL_PREST_PTR_VA_113C,
  LVL_PREST_STRIDE_113C,
  LVL_SUB_COUNT_113C,
  LVL_SUB_INDEX_COUNT_113C,
  LVL_SUB_INDEX_PTR_VA_113C,
  LVL_SUB_PTR_VA_113C,
  LVL_SUB_STRIDE_113C,
  LVL_TYPES_COUNT_113C,
  LVL_TYPES_COUNT_VA_113C,
  LVL_TYPES_PTR_VA_113C,
  LVL_TYPES_STRIDE_113C,
  LVL_WARP_COUNT_113C,
  LVL_WARP_PTR_VA_113C,
  LVL_WARP_STRIDE_113C,
  MON_PRESET_ACT_COUNTS_113C,
  MON_PRESET_BASE_PTR_VA_113C,
  PORTAL_LEVEL_IDS_COUNT_113C,
  PORTAL_LEVEL_IDS_PTR_VA_113C,
  getDecodedDrlgDataTables113c,
  hydrateDrlgDataTablesIntoMemory113c,
} from '../../../src/d2kern-113c/tables/drlg-datatbls-113c.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { readActiveUnits } from '../../../tools/oracle/bot/kernel-observer.ts'
import { CopyOnWritePageMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const DRLG_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/vectors/drlg-datatbls-113c.img.gz')
const D2GAME_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const DRLG_BUNDLE_JSON_PATH = join(REPO_ROOT, 'public/act-packs/tiles/drlg-bundle.json')
const TILES_PACK_DIR = join(REPO_ROOT, 'public/act-packs/tiles')

function readCStringFromBytes(buf: Uint8Array, offset: number, maxLen: number): string {
  let out = ''
  for (let i = 0; i < maxLen; i++) {
    const b = buf[offset + i]!
    if (b === 0) break
    out += String.fromCharCode(b)
  }
  return out
}

describe('[K8a-1] D2Common LvlTypes.bin stride 0x788 & multi-Act DT1 collision parity', () => {
  it('hydrates all 36 LvlTypes records (stride 0x788 = 69,408 B) with 0-byte diff vs both real 1.13c page images', () => {
    expect(LVL_TYPES_COUNT_113C).toBe(36)
    expect(LVL_TYPES_STRIDE_113C).toBe(0x788)

    const decoded = getDecodedDrlgDataTables113c()
    expect(decoded.lvlTypes.byteLength).toBe(36 * 0x788)

    const fresh = new SparseMemory113c()
    hydrateDrlgDataTablesIntoMemory113c(fresh)
    const pFresh = fresh.u32(LVL_TYPES_PTR_VA_113C) >>> 0
    expect(pFresh).not.toBe(0)
    expect(fresh.u32(LVL_TYPES_COUNT_VA_113C)).toBe(36)

    for (const [label, imgPath] of [
      ['drlg-datatbls', DRLG_IMG_PATH],
      ['d2game-datatbls', D2GAME_IMG_PATH],
    ] as const) {
      const ref = new CopyOnWritePageMemory113c()
      ref.loadBaseImageFile(imgPath)
      const pRef = ref.u32(LVL_TYPES_PTR_VA_113C) >>> 0
      expect(ref.u32(LVL_TYPES_COUNT_VA_113C), `${label} LvlTypes count`).toBe(36)
      for (let i = 0; i < 36 * 0x788; i++) {
        if (fresh.u8((pFresh + i) >>> 0) !== ref.u8((pRef + i) >>> 0)) {
          throw new Error(`${label} LvlTypes mismatch at byte offset ${i}`)
        }
      }
    }
  })

  it('sweeps all 9 DRLG tables against drlg-datatbls-113c.img.gz 0xCAFEBABE allocation headers', () => {
    const ref = new CopyOnWritePageMemory113c()
    ref.loadBaseImageFile(DRLG_IMG_PATH)
    const monPresetBytes = MON_PRESET_ACT_COUNTS_113C.reduce((a, b) => a + b, 0) * 4

    const tables: ReadonlyArray<readonly [string, number, number, boolean]> = [
      ['LevelDefs', LEVEL_DEFS_PTR_VA_113C, LEVEL_DEFS_COUNT_113C * LEVEL_DEFS_STRIDE_113C, true],
      ['LvlPrest', LVL_PREST_PTR_VA_113C, LVL_PREST_COUNT_113C * LVL_PREST_STRIDE_113C, true],
      ['LvlTypes', LVL_TYPES_PTR_VA_113C, LVL_TYPES_COUNT_113C * LVL_TYPES_STRIDE_113C, true],
      ['PortalLevelIds', PORTAL_LEVEL_IDS_PTR_VA_113C, PORTAL_LEVEL_IDS_COUNT_113C * 4, false],
      ['LvlWarp', LVL_WARP_PTR_VA_113C, LVL_WARP_COUNT_113C * LVL_WARP_STRIDE_113C, true],
      ['LvlMaze', LVL_MAZE_PTR_VA_113C, LVL_MAZE_COUNT_113C * LVL_MAZE_STRIDE_113C, true],
      ['LvlSub', LVL_SUB_PTR_VA_113C, LVL_SUB_COUNT_113C * LVL_SUB_STRIDE_113C, true],
      ['LvlSubIndex', LVL_SUB_INDEX_PTR_VA_113C, LVL_SUB_INDEX_COUNT_113C * 4, false],
      ['MonPreset', MON_PRESET_BASE_PTR_VA_113C, monPresetBytes, true],
    ]

    for (const [label, ptrVa, tsBytes, hasCompileTxtSlack] of tables) {
      const ptr = ref.u32(ptrVa) >>> 0
      expect(ptr, `${label} ptr`).not.toBe(0)
      let realDataSize = -1
      if ((ref.u32((ptr - 8) >>> 0) >>> 0) === 0xcafebabe) {
        realDataSize = ref.u32((ptr - 4) >>> 0) >>> 0
      } else if ((ref.u32((ptr - 12) >>> 0) >>> 0) === 0xcafebabe) {
        realDataSize = ((ref.u32((ptr - 8) >>> 0) >>> 0) - 4) - (hasCompileTxtSlack ? 800 : 0)
      }
      expect(tsBytes, `${label} byte size vs D2Common allocation header`).toBe(realDataSize)
    }
  })

  it('resolves every DT1 path across all 36 LvlTypes records (Acts 1-5) in drlg-bundle.json', () => {
    const manifest = JSON.parse(readFileSync(DRLG_BUNDLE_JSON_PATH, 'utf8')) as {
      dt1HeaderFiles: Record<string, unknown>
    }
    const bundleKeys = new Set(
      Object.keys(manifest.dt1HeaderFiles).map((k) => k.replace(/[\\/]+/g, '\\').toLowerCase()),
    )
    const lvlTypes = getDecodedDrlgDataTables113c().lvlTypes
    const uniqueDt1s = new Set<string>()
    const missing: string[] = []

    for (let rec = 0; rec < LVL_TYPES_COUNT_113C; rec++) {
      const recOff = rec * LVL_TYPES_STRIDE_113C
      for (let slot = 0; slot < 32; slot++) {
        const s = readCStringFromBytes(lvlTypes, recOff + slot * 0x3c, 0x3c).trim()
        if (s.length === 0 || s === '0' || s.toLowerCase() === 'none') continue
        expect(s.toUpperCase().startsWith('DATA\\GLOBAL\\TILES\\')).toBe(true)
        const key = s.replace(/[\\/]+/g, '\\').toLowerCase()
        uniqueDt1s.add(key)
        if (!bundleKeys.has(key)) {
          missing.push(`rec[${rec}] slot[${slot}]: ${s}`)
        }
      }
    }

    expect(uniqueDt1s.size).toBe(230)
    expect(missing).toEqual([])
  })

  it('loads Act 3 (L75 Kurast Docks) and Act 5 (L109 Harrogath) DT1s with exact wall/water collision and Larzuk placement', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    const tables = getDefault113cItemDataTables()

    // Act 3: Kurast Docks (drlgType = 20 -> 10 town DT1s + 3 universal = 13 hashes)
    {
      const d2s = new Uint8Array(readFileSync(join(REPO_ROOT, 'tests/fixtures/oracle/saves/k4-act3-quest.d2s')))
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: 'Oracle',
        d2s,
        difficulty: 0,
        mapSeed: 12345,
        playersX: 1,
        resolveAreaBootstrap,
        tables,
      })
      adapter.bridge.stepFrame()
      const m = adapter.bridge.m
      const pPlayer = SUNIT_GetServerUnit113c(m, adapter.bridge.pGame, 0, 1)
      const pRoom = UNITS_GetRoom113c(m, pPlayer)
      const pRoomEx = m.u32((pRoom + 0x10) >>> 0) >>> 0
      let loadedHashes = 0
      for (let s = 0; s < 32; s++) {
        if (m.u32((pRoomEx + 0x68 + s * 4) >>> 0) !== 0) loadedHashes++
      }
      expect(loadedHashes).toBe(13)
      // Dock railing/water north of spawn at y=5160 and river water at y=5155..5158
      expect(COLLISION_GetMaskAt113c(m, pRoom, 5122, 5160, 0xffff)).toBe(0x0001)
      expect(COLLISION_GetMaskAt113c(m, pRoom, 5125, 5160, 0xffff)).toBe(0x0007)
      expect(COLLISION_GetMaskAt113c(m, pRoom, 5120, 5155, 0xffff)).toBe(0x0001)
    }

    // Act 5: Harrogath (drlgType = 29 -> 20 town DT1s + 3 universal = 23 hashes)
    {
      const d2s = new Uint8Array(readFileSync(join(REPO_ROOT, 'tests/fixtures/oracle/saves/k4-act5-quest.d2s')))
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: 'Oracle',
        d2s,
        difficulty: 0,
        mapSeed: 12345,
        playersX: 1,
        resolveAreaBootstrap,
        tables,
      })
      adapter.bridge.stepFrame()
      const m = adapter.bridge.m
      const pPlayer = SUNIT_GetServerUnit113c(m, adapter.bridge.pGame, 0, 1)
      const pRoom = UNITS_GetRoom113c(m, pPlayer)
      const pRoomEx = m.u32((pRoom + 0x10) >>> 0) >>> 0
      let loadedHashes = 0
      for (let s = 0; s < 32; s++) {
        if (m.u32((pRoomEx + 0x68 + s * 4) >>> 0) !== 0) loadedHashes++
      }
      expect(loadedHashes).toBe(23)
      // Harrogath plaza steps wall at (5105..5114, 5026..5029) and Larzuk's forge wall at (5143, 5026)
      expect(COLLISION_GetMaskAt113c(m, pRoom, 5106, 5027, 0xffff)).toBe(0x0001)
      expect(COLLISION_GetMaskAt113c(m, pRoom, 5143, 5026, 0xffff)).toBe(0x0005)
      // Larzuk (class 511) must be pushed out of the forge wall to exact real-DLL coords (5145, 5031)
      const units = readActiveUnits(adapter)
      const larzuk = units.monsters.find((mo) => mo.classId === 511)
      expect(larzuk).toBeDefined()
      expect([larzuk!.x, larzuk!.y]).toEqual([5145, 5031])
    }
  }, 60_000)
})
