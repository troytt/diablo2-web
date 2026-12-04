/**
 * @file tests/oracle/k5/phase2e-drlg-foundation.test.ts
 * `[K5 / #2031]` Phase 2E-1 Foundation Verification Suite:
 * 1. Browser-isomorphic kernel DRLG hydration (`hydrateDrlgDataTablesIntoMemory113c` +
 *    `registerDrlgBundleHooks113c` via per-`Memory113c` `WeakMap` hooks, ZERO `globalThis`,
 *    ZERO `drlg-datatbls-113c.img.gz` at runtime) booting all 5 Acts (`DUNGEON_AllocAct113c`),
 *    activating rooms, verifying outdoor levels (`2, 3, 48, 107, 111`), spawn coordinates,
 *    and `0x0B` town portal pads directly from `public/act-packs/tiles/drlg-bundle.{json,bin}`.
 * 2. Strict `{ writes: 0, allocs: 0, overlayPages: 0 }` snapshot invariance (`makeCountingSpy`)
 *    over ALL 42/42 real booted 1.13c snapshots, `d2game-datatbls-113c.img.gz`, AND
 *    `drlg-datatbls-113c.img.gz` (Sparse & CoW), plus 0-byte-diff parity of all 9 DRLG tables
 *    and sentinel protection (`0x6FDD908C === false`, `0x6FDE3D00 === false`).
 * 3. `D2NET_C2S_PACKET_SIZES_6FBFABD8_113C` `113/113` parity vs `C2S_PACKET_SIZES` (`netproto`)
 *    and `samples/d2/D2Net.dll:0x6FBFABD8`.
 * 4. Static deletion proofs (retired town-window / all-rooms K0 stand-ins,
 *    `ACT1_TOWN_DS1_PRESETS_113C`, `TREASURE_CLASS_NAME_BY_ID_113C`, unconditional `0x58` `0x87`).
 * 5. Compiled `CharStats.bin` and `Objects.bin` waypoint helper verification.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { COLLISION_CheckMaskWithPattern1_113c } from '../../../src/d2kern-113c/common/collision.ts'
import {
  DRLGROOM_EnsureRoomAndGetRoom1_113c,
  DRLG_InitLevelRooms113c,
} from '../../../src/d2kern-113c/common/drlg/drlg-room.ts'
import { DRLG_AllocAndInitLevel113c } from '../../../src/d2kern-113c/common/drlg/drlg.ts'
import {
  getDrlgMemoryHooks113c,
  registerDrlgMemoryHooks113c,
  unregisterDrlgMemoryHooks113c,
} from '../../../src/d2kern-113c/common/drlg/drlg-hooks.ts'
import {
  DUNGEON_AllocAct113c,
  DUNGEON_FindFreeSpawnPositionInLevel113c,
} from '../../../src/d2kern-113c/common/dungeon.ts'
import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import { D2NET_C2S_PACKET_SIZES_6FBFABD8_113C } from '../../../src/d2kern-113c/game/c2s-packet-113c.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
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
  LVL_TYPES_PTR_VA_113C,
  LVL_TYPES_STRIDE_113C,
  LVL_WARP_COUNT_113C,
  LVL_WARP_PTR_VA_113C,
  LVL_WARP_STRIDE_113C,
  MON_PRESET_ACT_COUNTS_113C,
  MON_PRESET_BASE_PTR_VA_113C,
  PORTAL_LEVEL_IDS_COUNT_113C,
  PORTAL_LEVEL_IDS_PTR_VA_113C,
  createDrlgBundleLookup113c,
  createKernelDt1HashLoader113c,
  hydrateDrlgDataTablesIntoMemory113c,
  registerDrlgBundleHooks113c,
  type DrlgBundleData113c,
} from '../../../src/d2kern-113c/tables/drlg-datatbls-113c.ts'
import {
  CHAR_CLASS_CODES_113C,
  D2COMMON_SGPT_DATATABLES_STATIC_VA_113C,
  getCharClassNameFromBin113c,
  getCharStatsBaseFromBin113c,
  hydrateD2GameMonsterTablesIntoMemory113c,
} from '../../../src/d2kern-113c/tables/monster-datatbls-113c.ts'
import {
  ensureFullObjectsTxtTable113c,
  isWaypointObjectClassId113c,
  isWaypointObjectClassIdInMem113c,
} from '../../../src/d2kern-113c/tables/phase2d-datatbls-113c.ts'
import { C2S_PACKET_SIZES } from '../../../src/netproto/index.ts'
import {
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'
import { CopyOnWritePageMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')
const D2GAME_DATATBLS_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const DRLG_DATATBLS_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/vectors/drlg-datatbls-113c.img.gz')
const DRLG_BUNDLE_JSON_PATH = join(REPO_ROOT, 'public/act-packs/tiles/drlg-bundle.json')
const DRLG_BUNDLE_BIN_PATH = join(REPO_ROOT, 'public/act-packs/tiles/drlg-bundle.bin')
const D2NET_DLL_PATH = join(REPO_ROOT, 'samples/d2/D2Net.dll')

function loadPageImg(path: string): SparseMemory113c {
  const raw = gunzipSync(readFileSync(path))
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

function collectAllOracleSnapshots(): string[] {
  const root = join(REPO_ROOT, 'tests/fixtures/oracle')
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (name.endsWith('.snap-f002.ndjson.gz')) out.push(full)
    }
  }
  walk(root)
  return out
}

function makeCountingSpy(base: Memory113c): {
  readonly spy: Memory113c
  readonly getCounts: () => { readonly writes: number; readonly allocs: number; readonly overlayPages: number }
} {
  let writes = 0
  let allocs = 0
  const touchedPages = new Set<number>()
  const markRange = (va: number, len: number): void => {
    const start = va >>> 0
    const end = (start + Math.max(1, len) - 1) >>> 0
    for (let p = start >>> 12; p <= end >>> 12; p++) touchedPages.add(p)
  }
  const spy: Memory113c = {
    u8: (va) => base.u8(va),
    u16: (va) => base.u16(va),
    u32: (va) => base.u32(va),
    get: (b, f, i) => base.get(b, f, i),
    setU8: (va, v) => {
      writes++
      markRange(va, 1)
      base.setU8(va, v)
    },
    setU16: (va, v) => {
      writes++
      markRange(va, 2)
      base.setU16(va, v)
    },
    setU32: (va, v) => {
      writes++
      markRange(va, 4)
      base.setU32(va, v)
    },
    set: (b, f, v, i) => {
      writes++
      const w = f.type === 'u8' ? 1 : f.type === 'u16' ? 2 : 4
      markRange(((b >>> 0) + f.off + (i ?? 0) * w) >>> 0, w)
      base.set(b, f, v, i)
    },
    alloc: (size) => {
      allocs++
      const ptr = base.alloc(size)
      markRange(ptr, size)
      return ptr
    },
    fill: (va, len, byte) => {
      writes++
      markRange(va, len)
      base.fill(va, len, byte)
    },
  }
  return { spy, getCounts: () => ({ writes, allocs, overlayPages: touchedPages.size }) }
}

describe('[K5 / #2031] Phase 2E-1: Browser-Isomorphic DRLG Foundation, SLICE Deletion & Kernel Parity', () => {
  it('hydrates all 9 DRLG tables with 0-byte diff vs drlg-datatbls-113c.img.gz, 0 writes on all 42/42 real snapshots + both pageimgs (Sparse & CoW), and leaves sentinels unloaded', () => {
    const drlgImg = loadPageImg(DRLG_DATATBLS_IMG_PATH)
    const d2gameImg = loadPageImg(D2GAME_DATATBLS_IMG_PATH)

    // 1. Fresh memory hydration + 0-byte diff parity + idempotency + sentinel protection
    const fresh = new SparseMemory113c()
    hydrateDrlgDataTablesIntoMemory113c(fresh)
    expect(hasLoadedU32_113c(fresh, 0x6fdd908c)).toBe(false)
    expect(hasLoadedU32_113c(fresh, 0x6fde3d00)).toBe(false)

    const monPresetBytes = MON_PRESET_ACT_COUNTS_113C.reduce((acc, n) => acc + n, 0) * 4
    const tableChecks: ReadonlyArray<readonly [string, number, number]> = [
      ['LevelDefs', LEVEL_DEFS_PTR_VA_113C, LEVEL_DEFS_COUNT_113C * LEVEL_DEFS_STRIDE_113C],
      ['LvlPrest', LVL_PREST_PTR_VA_113C, LVL_PREST_COUNT_113C * LVL_PREST_STRIDE_113C],
      ['LvlTypes', LVL_TYPES_PTR_VA_113C, LVL_TYPES_COUNT_113C * LVL_TYPES_STRIDE_113C],
      ['PortalLevelIds', PORTAL_LEVEL_IDS_PTR_VA_113C, PORTAL_LEVEL_IDS_COUNT_113C * 4],
      ['LvlWarp', LVL_WARP_PTR_VA_113C, LVL_WARP_COUNT_113C * LVL_WARP_STRIDE_113C],
      ['LvlMaze', LVL_MAZE_PTR_VA_113C, LVL_MAZE_COUNT_113C * LVL_MAZE_STRIDE_113C],
      ['LvlSub', LVL_SUB_PTR_VA_113C, LVL_SUB_COUNT_113C * LVL_SUB_STRIDE_113C],
      ['LvlSubIndex', LVL_SUB_INDEX_PTR_VA_113C, LVL_SUB_INDEX_COUNT_113C * 4],
      ['MonPreset', MON_PRESET_BASE_PTR_VA_113C, monPresetBytes],
    ]
    for (const [label, ptrVa, byteLen] of tableChecks) {
      const pFresh = fresh.u32(ptrVa) >>> 0
      const pRef = drlgImg.u32(ptrVa) >>> 0
      expect(pFresh, `${label} fresh ptr must be non-zero`).not.toBe(0)
      expect(readBytes(fresh, pFresh, byteLen), `${label} must match drlg-datatbls byte-for-byte`).toEqual(
        readBytes(drlgImg, pRef, byteLen),
      )
    }

    // Idempotency: 2nd hydration on fresh memory performs strictly 0 writes/allocs
    const idemSpy = makeCountingSpy(fresh)
    hydrateDrlgDataTablesIntoMemory113c(idemSpy.spy)
    expect(idemSpy.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })

    // 2. Strictly 0 writes/allocs on BOTH drlg-datatbls-113c.img.gz AND d2game-datatbls-113c.img.gz (Sparse & CoW)
    for (const [label, img, imgPath] of [
      ['drlg-datatbls', drlgImg, DRLG_DATATBLS_IMG_PATH],
      ['d2game-datatbls', d2gameImg, D2GAME_DATATBLS_IMG_PATH],
    ] as const) {
      const sparseSpy = makeCountingSpy(img)
      hydrateDrlgDataTablesIntoMemory113c(sparseSpy.spy)
      expect(sparseSpy.getCounts(), `${label} Sparse must perform 0 writes`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })

      const cow = new CopyOnWritePageMemory113c()
      cow.loadBaseImageFile(imgPath)
      const cowSpy = makeCountingSpy(cow)
      hydrateDrlgDataTablesIntoMemory113c(cowSpy.spy)
      expect(cowSpy.getCounts(), `${label} CoW must perform 0 writes`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }
    {
      const monSparseSpy = makeCountingSpy(d2gameImg)
      hydrateD2GameMonsterTablesIntoMemory113c(monSparseSpy.spy)
      expect(monSparseSpy.getCounts(), 'd2game-datatbls Sparse monster hydration must perform 0 writes').toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
      const monCow = new CopyOnWritePageMemory113c()
      monCow.loadBaseImageFile(D2GAME_DATATBLS_IMG_PATH)
      const monCowSpy = makeCountingSpy(monCow)
      hydrateD2GameMonsterTablesIntoMemory113c(monCowSpy.spy)
      expect(monCowSpy.getCounts(), 'd2game-datatbls CoW monster hydration must perform 0 writes').toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }

    // 3. Strictly 0 writes/allocs across ALL 42/42 real booted 1.13c snapshots (Sparse & CoW)
    const snapshots = collectAllOracleSnapshots()
    expect(snapshots.length).toBe(42)
    const cowSnap = new CopyOnWritePageMemory113c()
    cowSnap.loadBaseImageFile(D2GAME_DATATBLS_IMG_PATH)
    for (const snapPath of snapshots) {
      const snap = loadSnapshotFile113c(snapPath)
      const booted = loadHydratedSnapshotMemory113c(snap)
      const spyS = makeCountingSpy(booted.m)
      hydrateDrlgDataTablesIntoMemory113c(spyS.spy)
      hydrateD2GameMonsterTablesIntoMemory113c(spyS.spy)
      expect(spyS.getCounts(), `${snapPath} Sparse must perform 0 writes`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })

      cowSnap.resetOverlay()
      for (const rec of snap.records) {
        for (const blk of rec.blocks) {
          if (blk.h === null) continue
          const bytes = Uint8Array.from(Buffer.from(blk.h, 'hex'))
          for (let i = 0; i < bytes.length; i++) {
            cowSnap.setU8((blk.a + i) >>> 0, bytes[i]!)
          }
        }
      }
      const spyC = makeCountingSpy(cowSnap)
      hydrateDrlgDataTablesIntoMemory113c(spyC.spy)
      hydrateD2GameMonsterTablesIntoMemory113c(spyC.spy)
      expect(spyC.getCounts(), `${snapPath} CoW must perform 0 writes`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }
  }, 60_000)

  it('runs browser-isomorphic 5-Act DUNGEON_AllocAct113c + outdoor levels (2, 3, 48, 107, 111) + spawn & 0x0B TP pad via drlg-bundle and per-Memory WeakMap hooks (ZERO globalThis)', () => {
    const bundle: DrlgBundleData113c = {
      manifestJson: readFileSync(DRLG_BUNDLE_JSON_PATH, 'utf8'),
      binData: new Uint8Array(readFileSync(DRLG_BUNDLE_BIN_PATH)),
    }
    const g = globalThis as unknown as {
      __d2LoadMpqDs1?: unknown
      __d2LoadMpqDt1Hash?: unknown
    }
    const prevDs1 = g.__d2LoadMpqDs1
    const prevDt1 = g.__d2LoadMpqDt1Hash
    g.__d2LoadMpqDs1 = undefined
    g.__d2LoadMpqDt1Hash = undefined

    const m = new SparseMemory113c()
    try {
      hydrateDrlgDataTablesIntoMemory113c(m)
      const lookup = registerDrlgBundleHooks113c(m, bundle)
      expect(lookup.ds1Count).toBeGreaterThan(2000)
      expect(lookup.dt1Count).toBeGreaterThan(200)
      expect(getDrlgMemoryHooks113c(m)).toBeDefined()
      expect(g.__d2LoadMpqDs1).toBeUndefined()
      expect(g.__d2LoadMpqDt1Hash).toBeUndefined()

      const pGame = m.alloc(0x1e00) >>> 0
      const pOutX = m.alloc(16) >>> 0
      const pOutY = (pOutX + 4) >>> 0
      const pTpX = (pOutX + 8) >>> 0
      const pTpY = (pOutX + 12) >>> 0
      const seed = 12345
      const actCases: ReadonlyArray<{
        readonly act: number
        readonly townLevelId: number
        readonly outdoorLevelIds: readonly number[]
      }> = [
        { act: 0, townLevelId: 1, outdoorLevelIds: [2, 3] },
        { act: 1, townLevelId: 40, outdoorLevelIds: [48] },
        { act: 2, townLevelId: 75, outdoorLevelIds: [] },
        { act: 3, townLevelId: 103, outdoorLevelIds: [107] },
        { act: 4, townLevelId: 109, outdoorLevelIds: [111] },
      ]

      for (const tc of actCases) {
        const pAct = DUNGEON_AllocAct113c(m, tc.act, seed, 0, pGame, 0, 0, tc.townLevelId, 0, 0) >>> 0
        expect(pAct, `Act ${tc.act + 1} pAct must be non-zero`).not.toBe(0)
        const pDrlg = m.u32((pAct + 0x48) >>> 0) >>> 0
        expect(pDrlg, `Act ${tc.act + 1} pDrlg must be non-zero`).not.toBe(0)

        const levelsToCheck = [tc.townLevelId, ...tc.outdoorLevelIds]
        for (const lvlId of levelsToCheck) {
          let pLevel = m.u32((pDrlg + 0x47c) >>> 0) >>> 0
          while (pLevel !== 0 && (m.u32((pLevel + 0x1d0) >>> 0) | 0) !== lvlId) {
            pLevel = m.u32((pLevel + 0x1ac) >>> 0) >>> 0
          }
          if (pLevel === 0) {
            pLevel = DRLG_AllocAndInitLevel113c(m, pDrlg, lvlId) >>> 0
          }
          expect(pLevel, `Level ${lvlId} pLevel must be non-zero`).not.toBe(0)
          if ((m.u32((pLevel + 0x10) >>> 0) >>> 0) === 0) {
            DRLG_InitLevelRooms113c(m, pLevel)
          }
          let roomCount = 0
          let activeCount = 0
          for (let r = m.u32((pLevel + 0x10) >>> 0) >>> 0; r !== 0; r = m.u32((r + 0x24) >>> 0) >>> 0) {
            roomCount++
            const pActive = DRLGROOM_EnsureRoomAndGetRoom1_113c(m, r) >>> 0
            if (pActive !== 0) activeCount++
          }
          expect(roomCount, `Level ${lvlId} must generate rooms`).toBeGreaterThan(0)
          expect(activeCount, `Level ${lvlId} must activate all rooms`).toBe(roomCount)

          const spawnRoom =
            DUNGEON_FindFreeSpawnPositionInLevel113c(m, pAct, lvlId, 0, pOutX, pOutY, 2) >>> 0
          expect(spawnRoom, `Level ${lvlId} must resolve valid spawn room`).not.toBe(0)
          const sx = m.u32(pOutX) | 0
          const sy = m.u32(pOutY) | 0
          expect(sx).toBeGreaterThan(0)
          expect(sy).toBeGreaterThan(0)
          expect(
            COLLISION_CheckMaskWithPattern1_113c(m, spawnRoom, sx, sy, 2, 0x1c09) & 0xffff,
            `Level ${lvlId} spawn (${sx},${sy}) must be walkable`,
          ).toBe(0)
        }

        // Verify 0x0B town portal pad resolves on each Act town
        const tpRoom =
          DUNGEON_FindFreeSpawnPositionInLevel113c(m, pAct, tc.townLevelId, 0x0b, pTpX, pTpY, 2) >>> 0
        expect(tpRoom, `Act ${tc.act + 1} town ${tc.townLevelId} 0x0B TP pad room must be non-zero`).not.toBe(0)
        const tx = m.u32(pTpX) | 0
        const ty = m.u32(pTpY) | 0
        expect(
          COLLISION_CheckMaskWithPattern1_113c(m, tpRoom, tx, ty, 2, 0x1c09) & 0xffff,
          `Act ${tc.act + 1} TP pad (${tx},${ty}) must be walkable`,
        ).toBe(0)
      }
    } finally {
      unregisterDrlgMemoryHooks113c(m)
      expect(getDrlgMemoryHooks113c(m)).toBeUndefined()
      g.__d2LoadMpqDs1 = prevDs1
      g.__d2LoadMpqDt1Hash = prevDt1
    }
  }, 60_000)

  it('verifies D2NET_C2S_PACKET_SIZES_6FBFABD8_113C 113/113 parity vs C2S_PACKET_SIZES and D2Net.dll:0x6FBFABD8', () => {
    expect(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C.length).toBe(113)
    expect(C2S_PACKET_SIZES.length).toBe(113)
    for (let op = 0; op < 113; op++) {
      expect(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[op], `opcode 0x${op.toString(16)}`).toBe(
        C2S_PACKET_SIZES[op],
      )
    }
    const pe = readFileSync(D2NET_DLL_PATH)
    const dv = new DataView(pe.buffer, pe.byteOffset, pe.byteLength)
    const peOff = dv.getUint32(0x3c, true)
    const nSec = dv.getUint16(peOff + 6, true)
    const optSz = dv.getUint16(peOff + 20, true)
    const imgBase = dv.getUint32(peOff + 24 + 28, true) >>> 0
    const rva = (0x6fbfabd8 - imgBase) >>> 0
    let fileOff = -1
    for (let i = 0; i < nSec; i++) {
      const so = peOff + 24 + optSz + i * 40
      const vsz = dv.getUint32(so + 8, true)
      const vaddr = dv.getUint32(so + 12, true)
      const rsz = dv.getUint32(so + 16, true)
      const rptr = dv.getUint32(so + 20, true)
      if (rva >= vaddr && rva < vaddr + Math.max(vsz, rsz)) {
        fileOff = rptr + (rva - vaddr)
        break
      }
    }
    expect(fileOff).toBeGreaterThan(0)
    for (let op = 0; op < 113; op++) {
      expect(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[op]).toBe(dv.getInt32(fileOff + op * 4, true))
    }
  })

  it('verifies compiled CharStats.bin & Objects.bin waypoint helpers and static absence of deleted SLICE_* / plaintext tables', () => {
    // 1. CharStats.bin (7 classes)
    expect(CHAR_CLASS_CODES_113C).toEqual(['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'])
    const expectedClasses: ReadonlyArray<readonly [number, string, number, number, number]> = [
      [0, 'Amazon', 20, 50, 15],
      [1, 'Sorceress', 10, 40, 35],
      [2, 'Necromancer', 15, 45, 25],
      [3, 'Paladin', 25, 55, 15],
      [4, 'Barbarian', 30, 55, 10],
      [5, 'Druid', 15, 55, 20],
      [6, 'Assassin', 20, 50, 25],
    ]
    for (const [id, name, str, baseLife, baseMana] of expectedClasses) {
      expect(getCharClassNameFromBin113c(id)).toBe(name)
      const cs = getCharStatsBaseFromBin113c(id)
      expect(cs.name).toBe(name)
      expect(cs.strength).toBe(str)
      expect(cs.baseLife).toBe(baseLife)
      expect(cs.baseMana).toBe(baseMana)
    }
    for (const bad of [-1, 7, 1.5, Number.NaN]) {
      expect(() => getCharClassNameFromBin113c(bad)).toThrow(RangeError)
      expect(() => getCharStatsBaseFromBin113c(bad)).toThrow(RangeError)
    }

    // 2. Objects.bin waypoint helpers (exact 16 official waypoint class IDs)
    const expectedWaypoints = [119, 145, 156, 157, 237, 238, 288, 323, 324, 398, 402, 429, 494, 496, 511, 539]
    const foundStatic: number[] = []
    for (let cid = 0; cid < 573; cid++) {
      if (isWaypointObjectClassId113c(cid)) foundStatic.push(cid)
    }
    expect(foundStatic).toEqual(expectedWaypoints)
    expect(isWaypointObjectClassId113c(-1)).toBe(false)
    expect(isWaypointObjectClassId113c(573)).toBe(false)

    const emptyMem = new SparseMemory113c()
    expect(() => isWaypointObjectClassIdInMem113c(emptyMem, 119)).toThrow(/Objects\.bin is not hydrated/)
    ensureFullObjectsTxtTable113c(emptyMem)
    const foundMem: number[] = []
    for (let cid = 0; cid < 573; cid++) {
      if (isWaypointObjectClassIdInMem113c(emptyMem, cid)) foundMem.push(cid)
    }
    expect(foundMem).toEqual(expectedWaypoints)

    // 3. Static absence of deleted SLICE_* stand-ins, ACT1_TOWN_DS1_PRESETS_113C, and plaintext TC table
    const replayKernelSrc = readFileSync(resolve(REPO_ROOT, 'src/d2kern-113c/game/replay-kernel-113c.ts'), 'utf8')
    const bridgeSrc = readFileSync(resolve(REPO_ROOT, 'src/server/net/d2gs-kernel-bridge-113c.ts'), 'utf8')
    const adapterSrc = readFileSync(
      resolve(REPO_ROOT, 'src/server/net/local-kernel-d2gs-adapter-113c.ts'),
      'utf8',
    )
    const tablesBootstrapSrc = readFileSync(
      resolve(REPO_ROOT, 'src/d2kern-113c/game/tables-bootstrap-113c.ts'),
      'utf8',
    )
    const monsterTablesSrc = readFileSync(
      resolve(REPO_ROOT, 'src/d2kern-113c/tables/monster-datatbls-113c.ts'),
      'utf8',
    )
    const k2W5b5Src = readFileSync(resolve(REPO_ROOT, 'src/d2kern-113c/game/k2-w5b5-113c.ts'), 'utf8')
    const sliceTownName = ['SLICE_', 'StreamTownRoomWindow', '113c'].join('')
    const sliceRoomsName = ['SLICE_', 'UpdateAllRooms', '113c'].join('')
    for (const [label, src] of [
      ['replay-kernel-113c.ts', replayKernelSrc],
      ['d2gs-kernel-bridge-113c.ts', bridgeSrc],
      ['local-kernel-d2gs-adapter-113c.ts', adapterSrc],
    ] as const) {
      expect(src, `${label} must not reference ${sliceTownName}`).not.toContain(sliceTownName)
      expect(src, `${label} must not reference ${sliceRoomsName}`).not.toContain(sliceRoomsName)
    }
    expect(replayKernelSrc).not.toContain('ACT1_TOWN_DS1_PRESETS_113C')
    expect(tablesBootstrapSrc).not.toContain('ACT1_TOWN_DS1_PRESETS_113C')
    expect(tablesBootstrapSrc).not.toContain('TownDs1Preset113c')
    expect(monsterTablesSrc).not.toContain('TREASURE_CLASS_NAME_BY_ID_113C')
    expect(monsterTablesSrc).not.toContain('Act 1 H2H A')
    expect(k2W5b5Src).not.toContain('isFrameS2CTraceActive113c')
  })

  it('lazy DUNGEON_FindFreeSpawnPositionInLevel113c resolves all 5 Act towns & uninitialized outdoor/dungeon levels via WeakMap hooks with 0 globalThis leakage and 23/23 inner wrappers', () => {
    // 1. AST sweep across ALL src/d2kern-113c/**/*.ts proving 0 Memory113c wrappers omit `inner:`
    const kernRoot = resolve(REPO_ROOT, 'src/d2kern-113c')
    const tsFiles: string[] = []
    const walkTs = (dir: string): void => {
      for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name)
        const st = statSync(full)
        if (st.isDirectory()) walkTs(full)
        else if (name.endsWith('.ts')) tsFiles.push(full)
      }
    }
    walkTs(kernRoot)
    let wrapperCount = 0
    const missingInnerWrappers: string[] = []
    for (const filePath of tsFiles) {
      const src = readFileSync(filePath, 'utf8')
      const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const props = new Set<string>()
          for (const prop of node.properties) {
            if (prop.name !== undefined && ts.isIdentifier(prop.name)) {
              props.add(prop.name.text)
            }
          }
          if (props.has('u8') && props.has('u32') && props.has('setU32') && props.has('alloc')) {
            wrapperCount++
            if (!props.has('inner')) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
              missingInnerWrappers.push(`${filePath}:${line + 1}`)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
    }
    expect(wrapperCount).toBeGreaterThanOrEqual(23)
    expect(missingInnerWrappers, 'Every Memory113c wrapper in src/d2kern-113c/ must expose inner').toEqual([])

    // 2. Direct lazy DUNGEON_FindFreeSpawnPositionInLevel113c (NO manual pre-init or pre-activation)
    //    tested under BOTH undefined globalThis hooks AND throwing poison globalThis traps.
    const bundle: DrlgBundleData113c = {
      manifestJson: readFileSync(DRLG_BUNDLE_JSON_PATH, 'utf8'),
      binData: new Uint8Array(readFileSync(DRLG_BUNDLE_BIN_PATH)),
    }
    const g = globalThis as unknown as {
      __d2LoadMpqDs1?: unknown
      __d2LoadMpqDt1Hash?: unknown
    }
    const prevDs1 = g.__d2LoadMpqDs1
    const prevDt1 = g.__d2LoadMpqDt1Hash

    const actCases: ReadonlyArray<{
      readonly act: number
      readonly townLevelId: number
      readonly lazyTargets: ReadonlyArray<readonly [levelId: number, portalType: number]>
    }> = [
      {
        act: 0,
        townLevelId: 1,
        lazyTargets: [
          [1, 0],
          [2, 0],
          [3, 0x0d],
          [8, 0],
        ],
      },
      {
        act: 1,
        townLevelId: 40,
        lazyTargets: [
          [40, 0],
          [48, 0x0d],
        ],
      },
      { act: 2, townLevelId: 75, lazyTargets: [[75, 0]] },
      { act: 3, townLevelId: 103, lazyTargets: [[103, 0]] },
      { act: 4, townLevelId: 109, lazyTargets: [[109, 0]] },
    ]

    try {
      for (const mode of ['undefined', 'poison'] as const) {
        let poisonHits = 0
        if (mode === 'undefined') {
          g.__d2LoadMpqDs1 = undefined
          g.__d2LoadMpqDt1Hash = undefined
        } else {
          g.__d2LoadMpqDs1 = (_mem: unknown, relPath: string) => {
            poisonHits++
            throw new Error(`Unexpected globalThis.__d2LoadMpqDs1 leak: ${relPath}`)
          }
          g.__d2LoadMpqDt1Hash = (_mem: unknown, relPath: string) => {
            poisonHits++
            throw new Error(`Unexpected globalThis.__d2LoadMpqDt1Hash leak: ${relPath}`)
          }
        }

        const m = new SparseMemory113c()
        let ds1Calls = 0
        let dt1Calls = 0
        try {
          hydrateDrlgDataTablesIntoMemory113c(m)
          const lookup = createDrlgBundleLookup113c(bundle)
          const dt1Loader = createKernelDt1HashLoader113c(m, (relPath) => lookup.readDt1(relPath))
          registerDrlgMemoryHooks113c(m, {
            loadMpqDs1: (_mem, relPath) => {
              ds1Calls++
              return lookup.readDs1(relPath)
            },
            loadMpqDt1Hash: (mem, relPath) => {
              dt1Calls++
              return dt1Loader(mem, relPath)
            },
          })

          const pGame = m.alloc(0x1e00) >>> 0
          const pOutX = m.alloc(8) >>> 0
          const pOutY = (pOutX + 4) >>> 0

          for (const tc of actCases) {
            const pAct = DUNGEON_AllocAct113c(m, tc.act, 12345, 0, pGame, 0, 0, tc.townLevelId, 0, 0) >>> 0
            expect(pAct, `[${mode}] Act ${tc.act + 1} pAct`).not.toBe(0)
            for (const [lvlId, portalType] of tc.lazyTargets) {
              const spawnRoom =
                DUNGEON_FindFreeSpawnPositionInLevel113c(m, pAct, lvlId, portalType, pOutX, pOutY, 2) >>> 0
              expect(spawnRoom, `[${mode}] lazy Level ${lvlId} (portal=${portalType}) spawnRoom`).not.toBe(0)
              const sx = m.u32(pOutX) | 0
              const sy = m.u32(pOutY) | 0
              expect(sx, `[${mode}] lazy Level ${lvlId} sx`).toBeGreaterThan(0)
              expect(sy, `[${mode}] lazy Level ${lvlId} sy`).toBeGreaterThan(0)
              expect(
                COLLISION_CheckMaskWithPattern1_113c(m, spawnRoom, sx, sy, 2, 0x1c09) & 0xffff,
                `[${mode}] lazy Level ${lvlId} (${sx},${sy}) must be walkable`,
              ).toBe(0)
            }
          }

          expect(ds1Calls, `[${mode}] bundle DS1 hook must be invoked`).toBeGreaterThan(0)
          expect(dt1Calls, `[${mode}] bundle DT1 hook must be invoked`).toBeGreaterThan(0)
          expect(poisonHits, `[${mode}] zero globalThis fallback leaks`).toBe(0)
        } finally {
          unregisterDrlgMemoryHooks113c(m)
        }
      }
    } finally {
      g.__d2LoadMpqDs1 = prevDs1
      g.__d2LoadMpqDt1Hash = prevDt1
    }
  }, 60_000)

  it('createKernelDt1HashLoader113c rejects truncated DT1 headers with 0 allocs, deduplicates canonical path spellings, and writes via base m', () => {
    // 1. Truncated 500-tile 0x120-byte DT1 & invalid headers allocate 0 bytes and return 0
    const truncMem = new SparseMemory113c()
    const truncSpy = makeCountingSpy(truncMem)
    const truncatedDt1 = new Uint8Array(0x120)
    const tdv = new DataView(truncatedDt1.buffer)
    tdv.setInt32(0x10c, 500, true)
    tdv.setUint32(0x110, 0x114, true)
    const negTilesDt1 = new Uint8Array(0x120)
    new DataView(negTilesDt1.buffer).setInt32(0x10c, -1, true)
    new DataView(negTilesDt1.buffer).setUint32(0x110, 0x114, true)
    const badOffDt1 = new Uint8Array(0x120)
    new DataView(badOffDt1.buffer).setInt32(0x10c, 1, true)
    new DataView(badOffDt1.buffer).setUint32(0x110, 0x100, true)

    const truncLoader = createKernelDt1HashLoader113c(truncSpy.spy, (relPath) => {
      if (relPath.endsWith('truncated.dt1')) return truncatedDt1
      if (relPath.endsWith('negtiles.dt1')) return negTilesDt1
      if (relPath.endsWith('badoff.dt1')) return badOffDt1
      return null
    })
    expect(truncLoader(truncSpy.spy, 'act1/town/truncated.dt1')).toBe(0)
    expect(truncLoader(truncSpy.spy, 'act1/town/negtiles.dt1')).toBe(0)
    expect(truncLoader(truncSpy.spy, 'act1/town/badoff.dt1')).toBe(0)
    expect(truncSpy.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })

    // 2. All 4 equivalent path spellings share 1 cached pHash pointer (0 duplicate allocations)
    const bundle: DrlgBundleData113c = {
      manifestJson: readFileSync(DRLG_BUNDLE_JSON_PATH, 'utf8'),
      binData: new Uint8Array(readFileSync(DRLG_BUNDLE_BIN_PATH)),
    }
    const lookup = createDrlgBundleLookup113c(bundle)
    const baseMem = new SparseMemory113c()
    const baseSpy = makeCountingSpy(baseMem)
    const loader = createKernelDt1HashLoader113c(baseSpy.spy, (relPath) => lookup.readDt1(relPath))

    const p1 = loader(baseSpy.spy, 'data\\global\\tiles\\act1\\town\\floor.dt1')
    expect(p1).not.toBe(0)
    const countsAfterFirst = baseSpy.getCounts()
    expect(countsAfterFirst.allocs).toBeGreaterThan(0)

    const p2 = loader(baseSpy.spy, '\\data\\global\\tiles\\act1\\town\\floor.dt1')
    const p3 = loader(baseSpy.spy, 'data//global//tiles//act1//town//floor.dt1')
    const p4 = loader(baseSpy.spy, 'act1/town/floor.dt1')
    expect(p2).toBe(p1)
    expect(p3).toBe(p1)
    expect(p4).toBe(p1)
    expect(baseSpy.getCounts()).toEqual(countsAfterFirst)

    // 3. Writes go through base m passed at construction rather than caller's wrapped mem argument
    const callerWrapperSpy = makeCountingSpy(baseMem)
    const pFence = loader(callerWrapperSpy.spy, 'act1/town/fence.dt1')
    expect(pFence).not.toBe(0)
    expect(callerWrapperSpy.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })
  })

  it('hydrateDrlgDataTablesIntoMemory113c and hydrateD2GameMonsterTablesIntoMemory113c commute cleanly in both call orders', () => {
    const assertCompleteAndIdempotent = (label: string, m: SparseMemory113c): void => {
      const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      expect(sgpt, `${label}: sgpt VA`).toBe(D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
      expect(m.u32(0x6fd1829c) >>> 0, `${label}: D2Game IAT sgpt`).toBe(D2COMMON_SGPT_DATATABLES_VA_113C)
      expect(hasLoadedU32_113c(m, (sgpt + 0xa78) >>> 0), `${label}: pMonStatsTxt loaded`).toBe(true)
      expect(m.u32((sgpt + 0xa78) >>> 0) >>> 0, `${label}: pMonStatsTxt non-zero`).not.toBe(0)
      expect(m.u32((sgpt + 0xa80) >>> 0) >>> 0, `${label}: nMonStats === 734`).toBe(734)
      expect(m.u32((sgpt + 0xadc) >>> 0) >>> 0, `${label}: nSuperUniques === 66`).toBe(66)
      expect(hasLoadedU32_113c(m, (sgpt + 0xb98) >>> 0), `${label}: pSkillsTxt loaded`).toBe(true)
      expect(m.u32((sgpt + 0xb98) >>> 0) >>> 0, `${label}: pSkillsTxt non-zero`).not.toBe(0)
      expect(m.u32(LEVEL_DEFS_PTR_VA_113C) >>> 0, `${label}: LevelDefs non-zero`).not.toBe(0)
      expect(m.u32(LVL_PREST_PTR_VA_113C) >>> 0, `${label}: LvlPrest non-zero`).not.toBe(0)
      expect(m.u32(MON_PRESET_BASE_PTR_VA_113C) >>> 0, `${label}: MonPreset non-zero`).not.toBe(0)
      expect(hasLoadedU32_113c(m, 0x6fdd908c), `${label}: sentinel 0x6FDD908C unloaded`).toBe(false)
      expect(hasLoadedU32_113c(m, 0x6fde3d00), `${label}: sentinel 0x6FDE3D00 unloaded`).toBe(false)

      const spy = makeCountingSpy(m)
      hydrateDrlgDataTablesIntoMemory113c(spy.spy)
      hydrateD2GameMonsterTablesIntoMemory113c(spy.spy)
      expect(spy.getCounts(), `${label}: both hydrators idempotent`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }

    // Order A: DRLG-then-Monster
    const mDrlgFirst = new SparseMemory113c()
    hydrateDrlgDataTablesIntoMemory113c(mDrlgFirst)
    hydrateD2GameMonsterTablesIntoMemory113c(mDrlgFirst)
    assertCompleteAndIdempotent('DRLG-then-Monster', mDrlgFirst)

    // Order B: Monster-then-DRLG
    const mMonsterFirst = new SparseMemory113c()
    hydrateD2GameMonsterTablesIntoMemory113c(mMonsterFirst)
    hydrateDrlgDataTablesIntoMemory113c(mMonsterFirst)
    assertCompleteAndIdempotent('Monster-then-DRLG', mMonsterFirst)
  })
})
