/**
 * @file tests/oracle/k5/bridge-item-datatbls-and-jm-kernel.test.ts
 * `[K5 / #2031]` Phase 2C-1 verification suite:
 * 1. Byte-for-byte parity of all 16 browser-safe packed 1.13c item/drop binary tables
 *    (`UniqueItems`, `SetItems`, `Sets` with 224/224 live dynamic `pSetItem[6]` pointer relocation,
 *    `Runes`, `Gems`, `Inventory`, `Belts`, compiled `Gamble` + `nLevelBuckets[100]`, `pItemsCode`,
 *    `ArmType`, `Composit`, `MonItemPercent`, `UniqueTitle/Prefix/Suffix/Appellation`,
 *    `ItemGfxDefTable` 2,268B), Classic-filtered `ItemIndexTable` (`0x6FDEFBB4`), `sgpt+0xC6C/+0xC70`,
 *    45 Chest TC pointers (`0x6FDF089C..0x6FDF094F`), `0x6FDF09B4` (`nSuperUniques`), `gdwInvBitMasks`
 *    (`0x6FDD9078` & `0x6FD18BAC` -> `0x6FD41080`), and all 13 `MUST_2C` + 3 `OPT_2C_OR_2D` static
 *    PE/`.bss` spans vs `d2game-datatbls-113c.img.gz`, `D2Common.dll`, and `D2Game.dll`.
 * 2. Fresh `D2gsKernelBridge113c` gating predicates (`isSgptDataTablesLoaded113c`,
 *    `isItemRatioTableLoaded113c`, `isAffixTablesLoaded113c`, `hasHydratedCoreItemTables113c` true;
 *    `0x6FDD908C` untouched so `hasHydratedItemTables113c` stays false).
 * 3. Strict `{ writes: 0, allocs: 0, overlayPages: 0 }` snapshot invariance on
 *    `d2game-datatbls-113c.img.gz` and all 14/14 real booted snapshots, plus partial-hydration
 *    self-heal proofs covering zero-boundary and `.bss` edge cases.
 * 4. Disassembly-verified `ITEMS_ReadItemBitstream113c` (`D2Common.dll:0x6FD7A600`) fixes B1–B6.
 * 5. End-to-end `0x6FC74810` <-> `0x6FC737D0` <-> `0x6FCBBB10` kernel `.d2s` `"JM"` roundtrip
 *    across all 7 starter classes and real-DLL oracle `.d2s` saves.
 * 6. Live kernel `D2GAME_CreateItemEx_6FC31490_113c` forced qualities `q=1..7` and live boss drops
 *    (`MONSTER_DropDeathItems_6FC95900_113c` on Andariel, Hell Mephisto, Hephasto) verified via
 *    `0x6FCAD3D0` + `decodeD2gsItemPacket`.
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATABLES_OFF_113C,
} from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
  ITEMS_SetItemFormat113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import {
  ITEMS_AllocItemData113c,
  ITEMS_GetBaseCode113c,
  ITEMS_GetBodyLocation113c,
  ITEMS_GetCommandFlags113c,
  ITEMS_GetItemCell113c,
  ITEMS_GetItemDropSound113c,
  ITEMS_GetItemQuality113c,
  ITEMS_GetMagicPrefix113c,
  ITEMS_GetMagicSuffix113c,
  ITEMS_SerializeItemBitstream113c,
  ITEMS_SerializeItemToBuffer113c,
  ITEMS_SetItemLevel113c,
  ITEMS_SetItemQuality113c,
  ITEMS_SetMagicPrefix113c,
  ITEMS_SetMagicSuffix113c,
  ITEMS_SetOrClearCommandFlags113c,
} from '../../../src/d2kern-113c/common/items.ts'
import {
  ITEMS_LoadStatsFromBitstream113c,
  ITEMS_ReadItemBitstream113c,
  ITEMS_SetItemCell113c,
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNIT_ITEM, UNITS_AllocStaticPath113c, UNITS_Create113c, UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import { GAME_AllocGameStrc113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  D2GAME_CreateItemEx_6FC31490_113c,
  MONSTER_DropDeathItems_6FC95900_113c,
  buildGroundItemPacket9C_6FCAD3D0_113c,
  isAffixTablesLoaded113c,
  isItemRatioTableLoaded113c,
  isSgptDataTablesLoaded113c,
} from '../../../src/d2kern-113c/game/k2-real-itemdrop-113c.ts'
import { ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c.ts'
import { PLAYERSAVE_WriteInventoryAndCursorItems_6FC737D0_113c } from '../../../src/d2kern-113c/game/k2-w3b5-113c.ts'
import { ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c.ts'
import {
  D2GAME_GDW_INV_BITMASKS_DATA_VA_113C,
  D2GAME_IAT_GDW_INV_BITMASKS_VA_113C,
  hydrateD2GameItemStaticTables113c,
  initD2GameGlobalsInMem113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { ITEMS_CheckItemTypeId113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { ROOM_SpawnMonsterPreset113c } from '../../../src/d2kern-113c/game/room-presets-113c.ts'
import {
  ensureD2CommonPathGlobals113c,
  hydrateD2CommonItemStaticTables113c,
  hydrateD2GameItemTablesIntoMemory113c,
} from '../../../src/d2kern-113c/game/tables-bootstrap-113c.ts'
import {
  D2ActiveRoomStrc,
  D2DrlgLevelStrc,
  D2RoomExStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { drainClientS2CPackets113c } from '../../../src/d2kern-113c/net/packet-sink.ts'
import {
  ARMTYPE_TXT_COUNT_113C,
  BELTS_TXT_COUNT_113C,
  CHAR_INV_REC_TABLE_VA_113C,
  CHEST_TC_COUNT_113C,
  CHEST_TC_FIRST_ROW_113C,
  CHEST_TC_TABLE_VA_113C,
  COMPOSIT_TXT_COUNT_113C,
  GAMBLE_ITEMS_COUNT_113C,
  GAMBLE_LEVEL_BUCKETS_COUNT_113C,
  GEMS_TXT_COUNT_113C,
  GRID0_INFO_VA_113C,
  GRID1_INFO_VA_113C,
  INVENTORY_TXT_COUNT_113C,
  ITEMS_CODE_SIZE_113C,
  ITEM_CALC_CB_TABLE_VA_113C,
  ITEM_GFX_DEF_TABLE_SIZE_113C,
  ITEM_GFX_DEF_TABLE_VA_113C,
  ITEM_GFX_INIT_FLAG_VA_113C,
  ITEM_GRAPHIC_CELL_TABLE_VA_113C,
  MONITEMPERCENT_TXT_COUNT_113C,
  RUNES_TXT_COUNT_113C,
  SETITEMS_TXT_COUNT_113C,
  SETS_TXT_COUNT_113C,
  STACKABLE_POTION_GROUPS_VA_113C,
  UNIQUEAPPELLATION_TXT_COUNT_113C,
  UNIQUEITEMS_TXT_COUNT_113C,
  UNIQUEPREFIX_TXT_COUNT_113C,
  UNIQUESUFFIX_TXT_COUNT_113C,
  UNIQUETITLE_TXT_COUNT_113C,
} from '../../../src/d2kern-113c/tables/item-datatbls-113c.ts'
import { D2COMMON_SGPT_DATATABLES_STATIC_VA_113C } from '../../../src/d2kern-113c/tables/monster-datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import { decodeD2gsItemPacket } from '../../../src/netproto/d2gs/items/item-bitstream.ts'
import { encodeC2sGameLogon, type CharClassId } from '../../../src/netproto/index.ts'
import { LocalLobbyProvider, getServerItemDataTables } from '../../../src/server/index.ts'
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
const ITEM_TABLES = getServerItemDataTables()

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

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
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
      const rel = rva - vaddr
      if (rel + size <= rsize) {
        return new Uint8Array(pe.subarray(rptr + rel, rptr + rel + size))
      }
      const out = new Uint8Array(size)
      const avail = Math.max(0, rsize - rel)
      if (avail > 0) out.set(pe.subarray(rptr + rel, rptr + rel + avail), 0)
      return out
    }
  }
  throw new Error(`VA 0x${va.toString(16)} not found in ${dllPath}`)
}

function makeCountingSpy(base: Memory113c): {
  readonly spy: Memory113c
  readonly getCounts: () => { readonly writes: number; readonly allocs: number }
} {
  let writes = 0
  let allocs = 0
  const spy: Memory113c = {
    u8: (va) => base.u8(va),
    u16: (va) => base.u16(va),
    u32: (va) => base.u32(va),
    get: (b, f, i) => base.get(b, f, i),
    setU8: (va, v) => {
      writes++
      base.setU8(va, v)
    },
    setU16: (va, v) => {
      writes++
      base.setU16(va, v)
    },
    setU32: (va, v) => {
      writes++
      base.setU32(va, v)
    },
    set: (b, f, v, i) => {
      writes++
      base.set(b, f, v, i)
    },
    alloc: (size) => {
      allocs++
      return base.alloc(size)
    },
    fill: (va, len, byte) => {
      writes++
      base.fill(va, len, byte)
    },
  }
  return { spy, getCounts: () => ({ writes, allocs }) }
}

function bootFreshPlayer(
  bridge: D2gsKernelBridge113c,
  clientId: number,
  charClass: CharClassId,
  charName: string,
): { readonly pPlayer: number; readonly pClient: number; readonly pInv: number } {
  const handle = bridge.registerHeadlessClient(clientId, {
    defaultCharName: charName,
    defaultCharClass: charClass,
  })
  bridge.feedC2SPacket(
    clientId,
    encodeC2sGameLogon({
      gameHash: 0,
      gameToken: clientId,
      charClass,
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
  const pInv = bridge.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  expect(pClient).not.toBe(0)
  expect(pInv).not.toBe(0)
  bridge.drainUncompressedS2CPackets(clientId)
  drainClientS2CPackets113c(bridge.m, pClient)
  return { pPlayer, pClient, pInv }
}

function createBareKernelItem(
  m: SparseMemory113c,
  classId: number,
  unitId: number,
  quality: number,
  cmdFlags: number,
): number {
  const pItem = UNITS_Create113c(m, UNIT_ITEM, classId, unitId, 0) >>> 0
  UNITS_AllocStaticPath113c(m, pItem)
  ITEMS_AllocItemData113c(m, 0, pItem)
  m.set(pItem, D2UnitStrc.dwAnimMode, 0)
  STATLIST_CreateEx113c(m, pItem, 0x80000000, 0)
  ITEMS_SetItemFormat113c(m, pItem, 101)
  ITEMS_SetItemLevel113c(m, pItem, 30)
  ITEMS_SetItemQuality113c(m, pItem, quality)
  if (cmdFlags !== 0) {
    ITEMS_SetOrClearCommandFlags113c(m, pItem, cmdFlags, 1)
  }
  return pItem
}

function serializeAndDecodeItem(
  m: SparseMemory113c,
  pSrcItem: number,
  bHasVersionCoords: number,
  nSaveVersion = 0x60,
): { readonly pDstItem: number; readonly written: number; readonly bytesRead: number } {
  const pBuf = m.alloc(0x200) >>> 0
  m.fill(pBuf, 0x200, 0)
  const written = ITEMS_SerializeItemToBuffer113c(
    m,
    pSrcItem,
    pBuf,
    0x200,
    bHasVersionCoords,
    1,
    0,
  ) | 0
  expect(written).toBeGreaterThan(0)

  const classId = m.get(pSrcItem, D2UnitStrc.dwClassId) | 0
  const pDstItem = createBareKernelItem(m, classId, 9000 + classId, 2, 0)
  const pOutSock = m.alloc(4) >>> 0
  const pOutFail = m.alloc(4) >>> 0
  m.setU32(pOutSock, 0)
  m.setU32(pOutFail, 0)
  const bytesRead = ITEMS_LoadStatsFromBitstream113c(
    m,
    pDstItem,
    pBuf,
    written,
    bHasVersionCoords,
    pOutSock,
    nSaveVersion,
    pOutFail,
  ) | 0
  expect(m.u32(pOutFail)).toBe(0)
  return { pDstItem, written, bytesRead }
}

function extractJmSectionFromD2s(d2s: Uint8Array): Uint8Array {
  for (let i = 700; i < d2s.length - 4; i++) {
    if (d2s[i] === 0x69 && d2s[i + 1] === 0x66) {
      const jmOff = i + 32
      if (jmOff + 4 <= d2s.length && d2s[jmOff] === 0x4a && d2s[jmOff + 1] === 0x4d) {
        return d2s.subarray(jmOff)
      }
    }
  }
  throw new Error(`Could not locate 'if'+32 -> 'JM' section in .d2s (len=${d2s.length})`)
}

interface KernelInvItemSummary {
  readonly code: string
  readonly mode: number
  readonly bodyLoc: number
  readonly quality: number
  readonly qty: number
  readonly sockets: number
  readonly def: number
  readonly skill107FireBolt: number
}

function summarizeKernelInventory(m: SparseMemory113c, pInv: number): KernelInvItemSummary[] {
  const out: KernelInvItemSummary[] = []
  let cur = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
  while (cur !== 0) {
    const codeU32 = ITEMS_GetBaseCode113c(m, cur) >>> 0
    const code = String.fromCharCode(
      codeU32 & 0xff,
      (codeU32 >>> 8) & 0xff,
      (codeU32 >>> 16) & 0xff,
      (codeU32 >>> 24) & 0xff,
    ).trim()
    out.push({
      code,
      mode: m.get(cur, D2UnitStrc.dwAnimMode) | 0,
      bodyLoc: ITEMS_GetBodyLocation113c(m, cur) | 0,
      quality: ITEMS_GetItemQuality113c(m, cur) | 0,
      qty: STATLIST_GetUnitStat113c(m, cur, 0x46, 0) | 0,
      sockets: STATLIST_GetUnitStat113c(m, cur, 0xc2, 0) | 0,
      def: STATLIST_GetUnitStat113c(m, cur, 0x1f, 0) | 0,
      skill107FireBolt: STATLIST_GetUnitStat113c(m, cur, 107, 36) | 0,
    })
    cur = INVENTORY_GetNextItem113c(m, cur) >>> 0
  }
  return out
}

describe('[K5 / #2031] Phase 2C-1: 1.13c Item/Drop Tables, PE/BSS Statics, Bitstream Fixes B1–B6 & Kernel JM Roundtrip', () => {
  it('hydrates all 16 item binary tables, 224/224 live Sets links, Classic ItemIndexTable, 45 Chest TCs, gdwInvBitMasks, and 16 static PE/BSS spans byte-exact vs 1.13c ground truth', () => {
    const realMem = loadRealDatatblsImage()
    const bridge = new D2gsKernelBridge113c({ areaId: 1 })
    const m = bridge.m
    const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const realSgpt = realMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    expect(sgpt).toBe(D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
    expect(realSgpt).toBe(D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)

    // 1. Fresh bridge gating predicates & DO-NOT-HYDRATE 0x6FDD908C invariant
    expect(isSgptDataTablesLoaded113c(m)).toBe(true)
    expect(isItemRatioTableLoaded113c(m)).toBe(true)
    expect(isAffixTablesLoaded113c(m)).toBe(true)
    expect(hasLoadedU32_113c(m, 0x6fdd908c)).toBe(false)
    // Confirm hasHydratedCoreItemTables113c is active via VA-trace on D2Common:0x6FD74430
    const pTestAxe = UNITS_Create113c(m, UNIT_ITEM, 0, 777, 0)
    beginVaTrace113c()
    let isWeap = 0
    let hits: Set<string>
    try {
      isWeap = ITEMS_CheckItemTypeId113c(m, pTestAxe, 45)
    } finally {
      hits = endVaTrace113c()
    }
    expect(isWeap).toBe(1)
    expect(hits.has('D2Common:0x6FD74430')).toBe(true)

    // 2. Binary item tables byte-for-byte vs realImg
    expect(m.u32((sgpt + DATATABLES_OFF_113C.nUniqueItemsTxtRecordCount) >>> 0)).toBe(UNIQUEITEMS_TXT_COUNT_113C)
    expect(readBytes(m, m.u32((sgpt + DATATABLES_OFF_113C.pUniqueItemsTxt) >>> 0), UNIQUEITEMS_TXT_COUNT_113C * 0x14c)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + DATATABLES_OFF_113C.pUniqueItemsTxt) >>> 0), UNIQUEITEMS_TXT_COUNT_113C * 0x14c),
    )

    const pSetItems = m.u32((sgpt + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0) >>> 0
    const pRealSetItems = realMem.u32((realSgpt + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0) >>> 0
    expect(m.u32((sgpt + DATATABLES_OFF_113C.nSetItemsTxtRecordCount) >>> 0)).toBe(SETITEMS_TXT_COUNT_113C)
    expect(readBytes(m, pSetItems, SETITEMS_TXT_COUNT_113C * 0x1b8)).toEqual(
      readBytes(realMem, pRealSetItems, SETITEMS_TXT_COUNT_113C * 0x1b8),
    )

    // Sets: verify all 32 rows (non-pointer bytes + 32*(1+6)=224/224 live relocated pSetItem[6] pointers!)
    const pSets = m.u32((sgpt + DATATABLES_OFF_113C.pSetsTxt) >>> 0) >>> 0
    const pRealSets = realMem.u32((realSgpt + DATATABLES_OFF_113C.pSetsTxt) >>> 0) >>> 0
    expect(m.u32((sgpt + DATATABLES_OFF_113C.nSetsTxtRecordCount) >>> 0)).toBe(SETS_TXT_COUNT_113C)
    let linkedChecks = 0
    for (let s = 0; s < SETS_TXT_COUNT_113C; s++) {
      const rec = (pSets + s * 0x128) >>> 0
      const realRec = (pRealSets + s * 0x128) >>> 0
      const nItems = m.u32((rec + 0x0c) >>> 0) >>> 0
      const realNItems = realMem.u32((realRec + 0x0c) >>> 0) >>> 0
      expect(nItems).toBe(realNItems)
      linkedChecks++
      for (let j = 0; j < 6; j++) {
        const ptr = m.u32((rec + 0x110 + j * 4) >>> 0) >>> 0
        const realPtr = realMem.u32((realRec + 0x110 + j * 4) >>> 0) >>> 0
        if (realPtr === 0) {
          expect(ptr).toBe(0)
        } else {
          expect(((ptr - pSetItems) >>> 0)).toBe(((realPtr - pRealSetItems) >>> 0))
          expect(ptr).not.toBe(realPtr) // live relocated, never stale 0x201deda4 heap pointer
        }
        linkedChecks++
      }
      // Non-pointer prefix bytes [0..0x10F] match byte-exact
      expect(readBytes(m, rec, 0x110)).toEqual(readBytes(realMem, realRec, 0x110))
    }
    expect(linkedChecks).toBe(224)

    // Runes, Gems, Inventory, Belts, Gamble, pItemsCode, ArmType, Composit, MonItemPercent, UniqueTitle..Appellation
    expect(m.u32(0x6fdefbd4)).toBe(RUNES_TXT_COUNT_113C)
    expect(readBytes(m, m.u32(0x6fdefbd8), RUNES_TXT_COUNT_113C * 0x120)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdefbd8), RUNES_TXT_COUNT_113C * 0x120),
    )
    expect(m.u32(0x6fdefbcc)).toBe(GEMS_TXT_COUNT_113C)
    expect(readBytes(m, m.u32(0x6fdefbd0), GEMS_TXT_COUNT_113C * 0xc0)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdefbd0), GEMS_TXT_COUNT_113C * 0xc0),
    )
    expect(m.u32(0x6fdefa58)).toBe(INVENTORY_TXT_COUNT_113C)
    expect(readBytes(m, m.u32(0x6fdefa5c), INVENTORY_TXT_COUNT_113C * 0xf0)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdefa5c), INVENTORY_TXT_COUNT_113C * 0xf0),
    )
    expect(readBytes(m, m.u32(0x6fdf13dc), BELTS_TXT_COUNT_113C * 0x108)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdf13dc), BELTS_TXT_COUNT_113C * 0x108),
    )
    expect(m.u32(0x6fdefbf0)).toBe(GAMBLE_ITEMS_COUNT_113C)
    expect(readBytes(m, m.u32(0x6fdefbf4), GAMBLE_ITEMS_COUNT_113C * 4)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdefbf4), GAMBLE_ITEMS_COUNT_113C * 4),
    )
    expect(readBytes(m, 0x6fdefbf8, GAMBLE_LEVEL_BUCKETS_COUNT_113C * 4)).toEqual(
      readBytes(realMem, 0x6fdefbf8, GAMBLE_LEVEL_BUCKETS_COUNT_113C * 4),
    )
    expect(m.u32((sgpt + 0x9c) >>> 0)).toBe(ITEMS_CODE_SIZE_113C)
    expect(m.u32((sgpt + 0xa0) >>> 0)).toBe(ITEMS_CODE_SIZE_113C)
    expect(readBytes(m, m.u32((sgpt + 0x98) >>> 0), ITEMS_CODE_SIZE_113C)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0x98) >>> 0), ITEMS_CODE_SIZE_113C),
    )
    expect(readBytes(m, m.u32(0x6fdf13d4), ARMTYPE_TXT_COUNT_113C * 0x34)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdf13d4), ARMTYPE_TXT_COUNT_113C * 0x34),
    )
    expect(readBytes(m, m.u32(0x6fdf13d8), COMPOSIT_TXT_COUNT_113C * 0x34)).toEqual(
      readBytes(realMem, realMem.u32(0x6fdf13d8), COMPOSIT_TXT_COUNT_113C * 0x34),
    )
    expect(m.u32((sgpt + 0xc84) >>> 0)).toBe(MONITEMPERCENT_TXT_COUNT_113C)
    expect(readBytes(m, m.u32((sgpt + 0xc88) >>> 0), MONITEMPERCENT_TXT_COUNT_113C * 4)).toEqual(
      readBytes(realMem, realMem.u32((realSgpt + 0xc88) >>> 0), MONITEMPERCENT_TXT_COUNT_113C * 4),
    )
    const uniqueNameTables: readonly [number, number, number][] = [
      [0xc8c, 0xc9c, UNIQUETITLE_TXT_COUNT_113C],
      [0xc90, 0xca0, UNIQUEPREFIX_TXT_COUNT_113C],
      [0xc94, 0xca4, UNIQUESUFFIX_TXT_COUNT_113C],
      [0xc98, 0xca8, UNIQUEAPPELLATION_TXT_COUNT_113C],
    ]
    for (const [pOff, cOff, cnt] of uniqueNameTables) {
      expect(m.u32((sgpt + cOff) >>> 0)).toBe(cnt)
      expect(readBytes(m, m.u32((sgpt + pOff) >>> 0), cnt * 2)).toEqual(
        readBytes(realMem, realMem.u32((realSgpt + pOff) >>> 0), cnt * 2),
      )
    }

    // 3. E3-B3 ItemIndexTable exact SHA256 (Classic +0xF6===0 -> 361 rows)
    const itemIdxBytes = readBytes(m, m.u32(0x6fdefbb4), 659 * 2)
    expect(sha256Hex(itemIdxBytes)).toBe(
      '735e8347683f78da874d3d1a8fd553e7955781584024d89adb3c301b1c3a92ca',
    )
    expect(itemIdxBytes).toEqual(readBytes(realMem, realMem.u32(0x6fdefbb4), 659 * 2))

    // 4. E3-B4 sgpt+0xC6C=6 & sgpt+0xC70=0x3F
    expect(m.u32((sgpt + 0xc6c) >>> 0)).toBe(6)
    expect(m.u32((sgpt + 0xc70) >>> 0)).toBe(0x3f)

    // 5. All 45 Chest TC pointers & E3-B5 nSuperUniques at 0x6FDF09B4 (never 0x6FDF094C)
    const pTcEx = m.u32((sgpt + 0x9bc) >>> 0) >>> 0
    for (let i = 0; i < CHEST_TC_COUNT_113C; i++) {
      expect(m.u32((CHEST_TC_TABLE_VA_113C + i * 4) >>> 0)).toBe(
        (pTcEx + (CHEST_TC_FIRST_ROW_113C + i) * 44) >>> 0,
      )
    }
    expect(m.u32(0x6fdf09b4)).toBe(66)
    expect(m.u32(0x6fdf094c)).toBe((pTcEx + 429 * 44) >>> 0)

    // 6. E3-B1 Fog!gdwInvBitMasks (`0x6FDD9078` & `0x6FD18BAC` -> `0x6FD41080`, `~(1<<i)`)
    expect(m.u32(0x6fdd9078)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
    expect(m.u32(D2GAME_IAT_GDW_INV_BITMASKS_VA_113C)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
    for (let i = 0; i < 32; i++) {
      expect(m.u32((D2GAME_GDW_INV_BITMASKS_DATA_VA_113C + i * 4) >>> 0)).toBe((~(1 << i)) >>> 0)
    }

    // 7. All 13 MUST_2C + 3 OPT_2C_OR_2D static PE/.bss spans byte-exact vs DLLs
    const peChecks: readonly [string, string, number, number][] = [
      ['RareAffixCountTable', D2GAME_DLL_PATH, 0x6fd1d058, 32],
      ['QuestItemCompleteTable', D2GAME_DLL_PATH, 0x6fd22cc0, 32],
      ['BssGoldClassId', D2GAME_DLL_PATH, 0x6fd31f94, 4],
      ['BssGoldIdInit', D2GAME_DLL_PATH, 0x6fd39fa0, 8],
      ['BssSaveUnchangedCount', D2GAME_DLL_PATH, 0x6fd31f84, 4],
      ['CubeQuestValidateCbTable', D2GAME_DLL_PATH, 0x6fd1a5e8, 16],
      ['StrCracked', D2GAME_DLL_PATH, 0x6fd1b39c, 8],
      ['BssCubeGambleCache', D2GAME_DLL_PATH, 0x6fd31f74, 16],
      ['ItemCalcCallbackTable', D2COMMON_DLL_PATH, ITEM_CALC_CB_TABLE_VA_113C, 36],
      ['Grid0Info', D2COMMON_DLL_PATH, GRID0_INFO_VA_113C, 24],
      ['Grid1Info', D2COMMON_DLL_PATH, GRID1_INFO_VA_113C, 24],
      ['ItemGfxDefTable', D2COMMON_DLL_PATH, ITEM_GFX_DEF_TABLE_VA_113C, ITEM_GFX_DEF_TABLE_SIZE_113C],
      ['ItemGraphicCellCount', D2COMMON_DLL_PATH, ITEM_GRAPHIC_CELL_TABLE_VA_113C, 28],
      ['CharInvRecCount', D2COMMON_DLL_PATH, CHAR_INV_REC_TABLE_VA_113C, 60],
      ['StackablePotionGroups', D2COMMON_DLL_PATH, STACKABLE_POTION_GROUPS_VA_113C, 60],
      ['BssItemGfxInitFlag', D2COMMON_DLL_PATH, ITEM_GFX_INIT_FLAG_VA_113C, 4],
    ]
    for (const [label, dllPath, va, size] of peChecks) {
      expect(readBytes(m, va, size), label).toEqual(readPeSectionVa(dllPath, va, size))
    }

    // 8. D2GameStrc.wItemFormat (`pGame + 0x78`) matches D2Game.dll:0x6FC4C3F8..0x6FC4C40F
    //    (0x65 = 101 for LoD expansion, 2 for Classic) on both bridge and standalone GAME_AllocGameStrc113c
    expect(m.u16((bridge.pGame + 0x78) >>> 0)).toBe(0x65)
    const classicBridge = new D2gsKernelBridge113c({ areaId: 1, expansion: false })
    expect(classicBridge.m.u16((classicBridge.pGame + 0x78) >>> 0)).toBe(2)
    {
      const allocMem = new SparseMemory113c()
      const pExpGame = GAME_AllocGameStrc113c(allocMem, { expansion: true, initTimerQueue: false })
      const pClsGame = GAME_AllocGameStrc113c(allocMem, { expansion: false, initTimerQueue: false })
      expect(allocMem.u16((pExpGame + 0x78) >>> 0)).toBe(0x65)
      expect(allocMem.u16((pClsGame + 0x78) >>> 0)).toBe(2)
    }

    // 9. Isolated bare-memory gating predicates (unmasked by Gamble/Runes hydration)
    // 9a. `isItemRatioTableLoaded113c` must check `0x6FDEFD8C` (`pItemRatio`), NOT `0x6FDEFD84` (`Gamble.nLevelBuckets[99]`)
    {
      const ratioOk = new SparseMemory113c()
      ratioOk.setU32(0x6fdefd88, 6)
      ratioOk.setU32(0x6fdefd8c, 0x20001000)
      expect(hasLoadedU32_113c(ratioOk, 0x6fdefd84)).toBe(false)
      expect(isItemRatioTableLoaded113c(ratioOk)).toBe(true)

      const ratioMissing = new SparseMemory113c()
      ratioMissing.setU32(0x6fdefd88, 6)
      ratioMissing.setU32(0x6fdefd84, 125)
      ratioMissing.setU32(0x6fdefd8c, 0)
      expect(isItemRatioTableLoaded113c(ratioMissing)).toBe(false)
    }
    // 9b. `isAffixTablesLoaded113c` must check `MagicAffix`/`RareAffix` (`0x6FDEFBB8/BBC/BDC/BE0`),
    //     NOT `Runes`/`RareSuffix`/`Gamble` (`0x6FDEFBD8/BE8/BF8`)
    {
      const affixOk = new SparseMemory113c()
      affixOk.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
      affixOk.setU32(0x6fdefb94, 659)
      affixOk.setU32(0x6fdefb98, 0x20001000)
      affixOk.setU32(0x6fdefbb8, 100)
      affixOk.setU32(0x6fdefbbc, 0x20002000)
      affixOk.setU32(0x6fdefbdc, 100)
      affixOk.setU32(0x6fdefbe0, 0x20003000)
      expect(hasLoadedU32_113c(affixOk, 0x6fdefbd8)).toBe(false)
      expect(hasLoadedU32_113c(affixOk, 0x6fdefbe8)).toBe(false)
      expect(hasLoadedU32_113c(affixOk, 0x6fdefbf8)).toBe(false)
      expect(isAffixTablesLoaded113c(affixOk)).toBe(true)

      const affixMissing = new SparseMemory113c()
      affixMissing.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
      affixMissing.setU32(0x6fdefb94, 659)
      affixMissing.setU32(0x6fdefb98, 0x20001000)
      affixMissing.setU32(0x6fdefbd8, 0x20004000)
      affixMissing.setU32(0x6fdefbe8, 0x20005000)
      affixMissing.setU32(0x6fdefbf8, 2)
      affixMissing.setU32(0x6fdefbb8, 0)
      affixMissing.setU32(0x6fdefbbc, 0)
      affixMissing.setU32(0x6fdefbdc, 0)
      affixMissing.setU32(0x6fdefbe0, 0)
      expect(isAffixTablesLoaded113c(affixMissing)).toBe(false)
    }

    // 10. `ROOM_SpawnMonsterPreset113c` reads `pTables + 0xADC` (`nSuperUniques`), never `pTables + 0xA74`
    //     (`gChestTcTable[44]`), on BOTH the unloaded-global fallback (`:674`) AND `nType === 0` (`:656`)
    {
      // 10a. Unloaded `0x6FDF09B4` fallback (`pTables + 0xADC` = 5 vs `pTables + 0xA74` = 0)
      const pm1 = new SparseMemory113c()
      const pTbl1 = pm1.alloc(0xc00) >>> 0
      pm1.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pTbl1)
      pm1.setU32((pTbl1 + 0xa80) >>> 0, 10) // nMonStats = 10
      pm1.setU32((pTbl1 + 0xadc) >>> 0, 5) // nSuperUniques = 5
      pm1.setU32((pTbl1 + 0xa74) >>> 0, 0) // gChestTcTable[44] != nSuperUniques
      expect(hasLoadedU32_113c(pm1, 0x6fdf09b4)).toBe(false)
      let seenSuId = -1
      const suRet = ROOM_SpawnMonsterPreset113c(
        pm1,
        0,
        13, // nMonStats (10) + suOffset (3) < 10 + 5
        0,
        100,
        100,
        1,
        () => 0,
        undefined,
        (_mem, _g, _r, _x, _y, suId) => {
          seenSuId = suId
          return 0x50000003
        },
      )
      expect(suRet).toBe(0x50000003)
      expect(seenSuId).toBe(3)

      // 10b. `nType === 0` special preset offset (`pTables + 0xADC` = 5 vs `pTables + 0xA74` = 100)
      const pm2 = new SparseMemory113c()
      const pTbl2 = pm2.alloc(0xd00) >>> 0
      const pLvls = pm2.alloc(0x600) >>> 0
      pm2.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pTbl2)
      pm2.setU32((pTbl2 + 0xbb8) >>> 0, pLvls)
      pm2.setU32((pTbl2 + 0xa80) >>> 0, 10)
      pm2.setU32((pTbl2 + 0xadc) >>> 0, 5)
      pm2.setU32((pTbl2 + 0xa74) >>> 0, 100)
      pm2.setU32(0x6fdf09b4, 5) // global loaded so `:674` uses global while `:656` reads `pTables + 0xADC`
      const pRoom2 = pm2.alloc(0x80) >>> 0
      const pRoomEx2 = pm2.alloc(0x100) >>> 0
      const pLevel2 = pm2.alloc(0x200) >>> 0
      pm2.set(pRoom2, D2ActiveRoomStrc.pRoomEx, pRoomEx2)
      pm2.set(pRoomEx2, D2RoomExStrc.pLevel, pLevel2)
      pm2.set(pLevel2, D2DrlgLevelStrc.nLevelId, 1)
      let spawnedSpecialCid = -1
      const spRet = ROOM_SpawnMonsterPreset113c(
        pm2,
        pRoom2,
        0,
        0,
        100,
        100,
        1,
        (_mem, cid) => {
          spawnedSpecialCid = cid
          return 0x5000010a
        },
        (mem, _act, _placeId, pOutType) => {
          mem.setU8(pOutType, 0)
          return 4 // specialId 4 -> Sarcophagus (cid 0x10a)
        },
      )
      expect(spRet).toBe(0x5000010a)
      expect(spawnedSpecialCid).toBe(0x10a)
    }
  })

  it('enforces zero-write / zero-alloc snapshot invariance across realImg (SparseMemory & CopyOnWritePageMemory) and all 14/14 real booted snapshots, and self-heals partial hydration', () => {
    // 1a. realImg invariance on SparseMemory113c
    const realImg = loadRealDatatblsImage()
    const realSgpt = realImg.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    {
      const { spy, getCounts } = makeCountingSpy(realImg)
      hydrateD2GameItemTablesIntoMemory113c(spy, realSgpt)
      hydrateD2CommonItemStaticTables113c(spy)
      hydrateD2GameItemStaticTables113c(spy)
      expect(getCounts()).toEqual({ writes: 0, allocs: 0 })
    }

    // 1b. realImg invariance on CopyOnWritePageMemory113c (non-faulting zero-page memory)
    {
      const cow = new CopyOnWritePageMemory113c()
      cow.loadBaseImageFile(DATATBLS_IMG_PATH)
      const cowSgpt = cow.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      const { spy, getCounts } = makeCountingSpy(cow)
      hydrateD2GameItemTablesIntoMemory113c(spy, cowSgpt)
      hydrateD2CommonItemStaticTables113c(spy)
      hydrateD2GameItemStaticTables113c(spy)
      expect(getCounts()).toEqual({ writes: 0, allocs: 0 })
    }

    // 2. All 14/14 real booted snapshots (5 k1/replay + 9 k3/replay)
    const snapDirs = [
      join(REPO_ROOT, 'tests/fixtures/oracle/k1/replay'),
      join(REPO_ROOT, 'tests/fixtures/oracle/k3/replay'),
    ]
    const snapFiles: string[] = []
    for (const d of snapDirs) {
      for (const f of readdirSync(d).sort()) {
        if (f.endsWith('.snap-f002.ndjson.gz')) snapFiles.push(join(d, f))
      }
    }
    expect(snapFiles.length).toBe(14)

    for (const snapPath of snapFiles) {
      const snap = loadSnapshotFile113c(snapPath)
      const booted = loadHydratedSnapshotMemory113c(snap)
      const bm = booted.m
      // Booted snapshot must preserve valid ~(1<<i) on BOTH 0x6fdd9078 & 0x6fd18bac and never clobber 0x6fdf094c
      expect(bm.u32(bm.u32(0x6fdd9078)), snapPath).toBe(0xfffffffe)
      expect(bm.u32((bm.u32(0x6fdd9078) + 31 * 4) >>> 0), snapPath).toBe(0x7fffffff)
      expect(bm.u32(bm.u32(D2GAME_IAT_GDW_INV_BITMASKS_VA_113C)), snapPath).toBe(0xfffffffe)
      expect(bm.u32(0x6fdf094c), snapPath).not.toBe(0x42)

      const { spy, getCounts } = makeCountingSpy(bm)
      const bSgpt = bm.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      hydrateD2GameItemTablesIntoMemory113c(spy, bSgpt)
      hydrateD2CommonItemStaticTables113c(spy)
      hydrateD2GameItemStaticTables113c(spy)
      expect(getCounts(), snapPath).toEqual({ writes: 0, allocs: 0 })
    }

    // 3. Partial-hydration self-heal proofs (zero-boundary traps + .bss preservation)
    // 3a. ItemGfxDefTable: 0x6fded888=0 loaded, 0x6fded88c unloaded -> heals all 2,268B
    const partGfx = new SparseMemory113c()
    partGfx.setU32(ITEM_GFX_DEF_TABLE_VA_113C, 0)
    hydrateD2CommonItemStaticTables113c(partGfx)
    expect(partGfx.u32(0x6fded88c)).toBe(1)
    expect(partGfx.u32(0x6fdee160)).toBe(0x11b)
    // Re-running on healed memory does 0 writes (proving 0x6fded888===0 does NOT retrigger!)
    {
      const { spy, getCounts } = makeCountingSpy(partGfx)
      hydrateD2CommonItemStaticTables113c(spy)
      expect(getCounts()).toEqual({ writes: 0, allocs: 0 })
    }

    // 3b. Truncated 16B Grid0Info (0x6fded378) & Grid1Info (0x6fded390) -> extends to 24B
    const partGrid = new SparseMemory113c()
    partGrid.fill(GRID0_INFO_VA_113C, 16, 0)
    partGrid.setU8(GRID0_INFO_VA_113C, 13)
    partGrid.setU8((GRID0_INFO_VA_113C + 1) >>> 0, 1)
    partGrid.fill(GRID1_INFO_VA_113C, 16, 0)
    partGrid.setU8(GRID1_INFO_VA_113C, 16)
    partGrid.setU8((GRID1_INFO_VA_113C + 1) >>> 0, 1)
    expect(hasLoadedU32_113c(partGrid, 0x6fded38c)).toBe(false)
    expect(hasLoadedU32_113c(partGrid, 0x6fded3a4)).toBe(false)
    hydrateD2CommonItemStaticTables113c(partGrid)
    expect(hasLoadedU32_113c(partGrid, 0x6fded38c)).toBe(true)
    expect(partGrid.u32(0x6fded38c)).toBe(0)
    expect(hasLoadedU32_113c(partGrid, 0x6fded3a4)).toBe(true)
    expect(partGrid.u32(0x6fded3a4)).toBe(0)

    // 3c. Zero-start 0x6FD1A5E8 (CubeQuestValidateCbTable) & .bss preservation
    const partGame = new SparseMemory113c()
    partGame.setU32(0x6fd1a5e8, 0)
    partGame.setU32(0x6fd1a5ec, 0)
    partGame.setU32(0x6fd31f94, 523) // cached gold classId must NOT be overwritten
    hydrateD2GameItemStaticTables113c(partGame)
    expect(partGame.u32(0x6fd1a5ec)).toBe(0x6fc92210)
    expect(partGame.u32(0x6fd1a5f4)).toBe(0x6fc90170)
    expect(partGame.u32(0x6fd31f94)).toBe(523)
    expect(partGame.u32(0x6fd39fa0)).toBe(0)
    expect(partGame.u32(0x6fd39fa4)).toBe(0)
    expect(partGame.u32(0x6fd31f84)).toBe(0)
    // Re-running when .bss cells are loaded 0 -> 0 writes!
    {
      const { spy, getCounts } = makeCountingSpy(partGame)
      hydrateD2GameItemStaticTables113c(spy)
      expect(getCounts()).toEqual({ writes: 0, allocs: 0 })
    }

    // 3d. Standalone ensureD2CommonPathGlobals113c hydrates unloaded/corrupted/unrelocated 0x6FDD9078
    //     to 0x6FD41080 (`~(1<<i)`) while preserving valid custom invBitMasks tables
    {
      // Unloaded 0x6FDD9078 (standalone ensureD2CommonPathGlobals113c without initD2GameGlobalsInMem113c)
      const freshInvMem = new SparseMemory113c()
      expect(hasLoadedU32_113c(freshInvMem, 0x6fdd9078)).toBe(false)
      ensureD2CommonPathGlobals113c(freshInvMem)
      expect(freshInvMem.u32(0x6fdd9078)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
      for (let i = 0; i < 32; i++) {
        expect(freshInvMem.u32((D2GAME_GDW_INV_BITMASKS_DATA_VA_113C + i * 4) >>> 0)).toBe((~(1 << i)) >>> 0)
      }

      // Corrupted 0x6FDD9078 = 0x6FD41000 (`1 << i` non-inverted table) -> healed
      const corruptInvMem = new SparseMemory113c()
      for (let i = 0; i < 32; i++) corruptInvMem.setU32((0x6fd41000 + i * 4) >>> 0, (1 << i) >>> 0)
      corruptInvMem.setU32(0x6fdd9078, 0x6fd41000)
      ensureD2CommonPathGlobals113c(corruptInvMem)
      expect(corruptInvMem.u32(0x6fdd9078)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
      expect(corruptInvMem.u32(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)).toBe(0xfffffffe)
      expect(corruptInvMem.u32((D2GAME_GDW_INV_BITMASKS_DATA_VA_113C + 31 * 4) >>> 0)).toBe(0x7fffffff)

      // Unrelocated PE import pointer 0x6FDD9078 = 0x000FE850 -> healed
      const unrelocInvMem = new SparseMemory113c()
      unrelocInvMem.setU32(0x6fdd9078, 0x000fe850)
      ensureD2CommonPathGlobals113c(unrelocInvMem)
      expect(unrelocInvMem.u32(0x6fdd9078)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)
      expect(unrelocInvMem.u32(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)).toBe(0xfffffffe)
    }
    const customInvMem = new SparseMemory113c()
    const customMaskVa = customInvMem.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) customInvMem.setU32((customMaskVa + i * 4) >>> 0, (~(1 << i)) >>> 0)
    customInvMem.setU32(0x6fdd9078, customMaskVa)
    ensureD2CommonPathGlobals113c(customInvMem)
    const customSgpt = customInvMem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    initD2GameGlobalsInMem113c(customInvMem, customSgpt)
    expect(customInvMem.u32(0x6fdd9078)).toBe(customMaskVa)
    expect(customInvMem.u32(D2GAME_IAT_GDW_INV_BITMASKS_VA_113C)).toBe(D2GAME_GDW_INV_BITMASKS_DATA_VA_113C)

    // 3e. `Sets` dynamic relink self-heal (raw unlinked Sets, SetItems reallocation, and partial nSetItems bound)
    {
      const setMem = new SparseMemory113c()
      const sgptVa = D2COMMON_SGPT_DATATABLES_STATIC_VA_113C
      setMem.fill(sgptVa, 0xd00, 0)
      hydrateD2GameItemTablesIntoMemory113c(setMem, sgptVa)
      const pSetItems1 = setMem.u32((sgptVa + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0) >>> 0
      const pSets1 = setMem.u32((sgptVa + DATATABLES_OFF_113C.pSetsTxt) >>> 0) >>> 0
      expect(setMem.u32((pSets1 + 0x0c) >>> 0)).toBe(3)

      // Raw unlinked Sets (nSetItems=0, pSetItem[0..5]=0) -> relinks in place
      for (let s = 0; s < SETS_TXT_COUNT_113C; s++) {
        const rec = (pSets1 + s * 0x128) >>> 0
        setMem.setU32((rec + 0x0c) >>> 0, 0)
        for (let j = 0; j < 6; j++) setMem.setU32((rec + 0x110 + j * 4) >>> 0, 0)
      }
      hydrateD2GameItemTablesIntoMemory113c(setMem, sgptVa)
      expect(setMem.u32((pSets1 + 0x0c) >>> 0)).toBe(3)
      expect(setMem.u32((pSets1 + 0x110) >>> 0)).toBe(pSetItems1)
      // Idempotent after relink (0 writes, 0 allocs)
      {
        const { spy, getCounts } = makeCountingSpy(setMem)
        hydrateD2GameItemTablesIntoMemory113c(spy, sgptVa)
        expect(getCounts()).toEqual({ writes: 0, allocs: 0 })
      }

      // Zero sgpt+pSetItemsTxt while pSetsTxt stays non-zero -> reallocates SetItems & relinks Sets to new range
      setMem.setU32((sgptVa + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0, 0)
      hydrateD2GameItemTablesIntoMemory113c(setMem, sgptVa)
      const pSetItems2 = setMem.u32((sgptVa + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0) >>> 0
      expect(pSetItems2).not.toBe(pSetItems1)
      expect(setMem.u32((pSets1 + 0x0c) >>> 0)).toBe(3)
      const relinkedPtr0 = setMem.u32((pSets1 + 0x110) >>> 0) >>> 0
      expect(relinkedPtr0).toBeGreaterThanOrEqual(pSetItems2)
      expect(relinkedPtr0).toBeLessThan((pSetItems2 + SETITEMS_TXT_COUNT_113C * 0x1b8) >>> 0)

      // Partial synthetic SetItems (3 rows < 127) with pSets = 0 -> bounded by nSetItemsEffective (no OOB read)
      const partialSetMem = new SparseMemory113c()
      partialSetMem.fill(sgptVa, 0xd00, 0)
      const pShortSetItems = partialSetMem.alloc(3 * 0x1b8) >>> 0
      for (let i = 0; i < 3; i++) {
        partialSetMem.setU16((pShortSetItems + i * 0x1b8 + 0x2c) >>> 0, 0)
      }
      partialSetMem.setU32((sgptVa + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0, pShortSetItems)
      partialSetMem.setU32((sgptVa + DATATABLES_OFF_113C.nSetItemsTxtRecordCount) >>> 0, 3)
      hydrateD2GameItemTablesIntoMemory113c(partialSetMem, sgptVa)
      const pShortSets = partialSetMem.u32((sgptVa + DATATABLES_OFF_113C.pSetsTxt) >>> 0) >>> 0
      expect(partialSetMem.u32((pShortSets + 0x0c) >>> 0)).toBe(3)
      expect(partialSetMem.u32((pShortSets + 0x110) >>> 0)).toBe(pShortSetItems)
    }
  }, 60_000)

  it('verifies all 6 ITEMS_ReadItemBitstream113c (D2Common.dll:0x6FD7A600) disassembly fixes B1–B6', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 1 })
    const m = bridge.m

    // B1: Stackable non-compact Amazon Javelin (`jav`, classId=47) & Tome (`tbk`, classId=518)
    //     read 9-bit STAT_QUANTITY (0x46) for ver=0x60 AND 8-bit for ver=0x50
    const pJav = createBareKernelItem(m, 47, 1001, 2, 0x10) // normal identified javelin
    STATLIST_SetUnitStat113c(m, pJav, 0x49, 0, 0) // maxDur=0 (throwing weapon)
    STATLIST_SetUnitStat113c(m, pJav, 0x46, 60, 0) // qty=60
    const javRt = serializeAndDecodeItem(m, pJav, 1, 0x60)
    expect(javRt.bytesRead).toBe(javRt.written)
    expect(STATLIST_GetUnitStat113c(m, javRt.pDstItem, 0x46, 0)).toBe(60)

    const pTbk = createBareKernelItem(m, 518, 1002, 2, 0x10) // Tome of Town Portal
    ITEMS_SetMagicSuffix113c(m, pTbk, 19, 0) // 5-bit suffix (also exercises B2 scroll/book!)
    STATLIST_SetUnitStat113c(m, pTbk, 0x46, 17, 0) // qty=17
    const tbkRt = serializeAndDecodeItem(m, pTbk, 1, 0x60)
    expect(tbkRt.bytesRead).toBe(tbkRt.written)
    expect(ITEMS_GetMagicSuffix113c(m, tbkRt.pDstItem, 0)).toBe(19)
    expect(STATLIST_GetUnitStat113c(m, tbkRt.pDstItem, 0x46, 0)).toBe(17)

    // B1 ver > 0x50 (9-bit quantity): verify value 300 (>255) roundtrips cleanly at ver=0x60
    const pJavBig = createBareKernelItem(m, 47, 1003, 2, 0x10)
    STATLIST_SetUnitStat113c(m, pJavBig, 0x49, 0, 0)
    STATLIST_SetUnitStat113c(m, pJavBig, 0x46, 300, 0)
    const javBigRt = serializeAndDecodeItem(m, pJavBig, 1, 0x60)
    expect(javBigRt.bytesRead).toBe(javBigRt.written)
    expect(STATLIST_GetUnitStat113c(m, javBigRt.pDstItem, 0x46, 0)).toBe(300)

    // B1 ver <= 0x50 (8-bit quantity) vs ver = 0x51 / 0x60 (9-bit quantity) directly via ITEMS_ReadItemBitstream113c
    {
      const pAqv = createBareKernelItem(m, 526, 1030, 2, 0x10) // Arrows (stackable, non-weapon/armor/gold)
      STATLIST_SetUnitStat113c(m, pAqv, 0x46, 173, 0)
      const pBuf60 = m.alloc(0x80) >>> 0
      const pWriteBs = m.alloc(0x14) >>> 0
      const pReadBs = m.alloc(0x14) >>> 0
      const pOutSock = m.alloc(4) >>> 0
      m.fill(pBuf60, 0x80, 0)
      m.setU32(pWriteBs, pBuf60)
      m.setU32((pWriteBs + 0x04) >>> 0, 0x80 << 3)
      m.setU32((pWriteBs + 0x08) >>> 0, 0)
      m.setU32((pWriteBs + 0x0c) >>> 0, 0)
      m.setU32((pWriteBs + 0x10) >>> 0, 0)
      ITEMS_SerializeItemBitstream113c(m, pAqv, pWriteBs, 0, 0)
      const bits60 = ((m.u32((pWriteBs + 0x08) >>> 0) << 3) + m.u32((pWriteBs + 0x0c) >>> 0)) | 0
      expect(bits60).toBeGreaterThan(18)

      for (const ver9 of [0x51, 0x60] as const) {
        m.setU32(pReadBs, pBuf60)
        m.setU32((pReadBs + 0x04) >>> 0, 0x80 << 3)
        m.setU32((pReadBs + 0x08) >>> 0, 0)
        m.setU32((pReadBs + 0x0c) >>> 0, 0)
        m.setU32((pReadBs + 0x10) >>> 0, 0)
        m.setU32(pOutSock, 0)
        const pDst9 = createBareKernelItem(m, 526, 9526 + ver9, 2, 0x10)
        expect(ITEMS_ReadItemBitstream113c(m, pDst9, pReadBs, 0, 0, pOutSock, ver9)).toBe(1)
        const consumed9 = ((m.u32((pReadBs + 0x08) >>> 0) << 3) + m.u32((pReadBs + 0x0c) >>> 0)) | 0
        expect(consumed9, `ver=0x${ver9.toString(16)}`).toBe(bits60)
        expect(STATLIST_GetUnitStat113c(m, pDst9, 0x46, 0), `ver=0x${ver9.toString(16)}`).toBe(173)
      }

      // Build exact ver=0x50 bitstream: copy prefix [0 .. bits60 - 18), then write 8-bit qty=173 + 9-bit 0x1FF
      const pBuf50 = m.alloc(0x80) >>> 0
      m.fill(pBuf50, 0x80, 0)
      const prefixBits = bits60 - 18
      const setBit = (base: number, bitIdx: number, bitVal: number) => {
        if (bitVal === 0) return
        const addr = (base + (bitIdx >>> 3)) >>> 0
        m.setU8(addr, m.u8(addr) | (1 << (bitIdx & 7)))
      }
      for (let b = 0; b < prefixBits; b++) {
        const bitVal = (m.u8((pBuf60 + (b >>> 3)) >>> 0) >>> (b & 7)) & 1
        setBit(pBuf50, b, bitVal)
      }
      for (let b = 0; b < 8; b++) setBit(pBuf50, prefixBits + b, (173 >>> b) & 1)
      for (let b = 0; b < 9; b++) setBit(pBuf50, prefixBits + 8 + b, (0x1ff >>> b) & 1)

      m.setU32(pReadBs, pBuf50)
      m.setU32((pReadBs + 0x04) >>> 0, 0x80 << 3)
      m.setU32((pReadBs + 0x08) >>> 0, 0)
      m.setU32((pReadBs + 0x0c) >>> 0, 0)
      m.setU32((pReadBs + 0x10) >>> 0, 0)
      m.setU32(pOutSock, 0)
      const pDst50 = createBareKernelItem(m, 526, 9550, 2, 0x10)
      expect(ITEMS_ReadItemBitstream113c(m, pDst50, pReadBs, 0, 0, pOutSock, 0x50)).toBe(1)
      const consumed50 = ((m.u32((pReadBs + 0x08) >>> 0) << 3) + m.u32((pReadBs + 0x0c) >>> 0)) | 0
      expect(consumed50).toBe(bits60 - 1)
      expect(STATLIST_GetUnitStat113c(m, pDst50, 0x46, 0)).toBe(173)
    }

    // B2: Normal (quality == 2) post-extras:
    // (a) Charm (`cm1`, classId=603, type 0x0D): prefix bit=1, suffix bit=0, AND unidentified wire guard (`bHasVersionCoords=0, cmdFlags=0`)
    const pCharmPre = createBareKernelItem(m, 603, 1004, 2, 0x10)
    ITEMS_SetMagicPrefix113c(m, pCharmPre, 747 + 12, 0)
    const charmPreRt = serializeAndDecodeItem(m, pCharmPre, 1, 0x60)
    expect(charmPreRt.bytesRead).toBe(charmPreRt.written)
    expect(ITEMS_GetMagicPrefix113c(m, charmPreRt.pDstItem, 0)).toBe(747 + 12)

    const pCharmSuf = createBareKernelItem(m, 603, 1005, 2, 0x10)
    ITEMS_SetMagicSuffix113c(m, pCharmSuf, 42, 0)
    const charmSufRt = serializeAndDecodeItem(m, pCharmSuf, 1, 0x60)
    expect(charmSufRt.bytesRead).toBe(charmSufRt.written)
    expect(ITEMS_GetMagicSuffix113c(m, charmSufRt.pDstItem, 0)).toBe(42)

    // Unidentified wire Normal charm (`bHasVersionCoords = 0`, `cmdFlags = 0` -> bit `0x10` clear):
    // must skip the 12-bit affix field cleanly (exact bytes & bit cursor match, prefix=0, suffix=0)
    {
      const pUnidCharm = createBareKernelItem(m, 603, 1031, 2, 0)
      const unidCharmRt = serializeAndDecodeItem(m, pUnidCharm, 0, 0x60)
      expect(unidCharmRt.bytesRead).toBe(unidCharmRt.written)
      expect(ITEMS_GetMagicPrefix113c(m, unidCharmRt.pDstItem, 0)).toBe(0)
      expect(ITEMS_GetMagicSuffix113c(m, unidCharmRt.pDstItem, 0)).toBe(0)

      const pCharmBuf = m.alloc(0x80) >>> 0
      const pWriteBs = m.alloc(0x14) >>> 0
      const pReadBs = m.alloc(0x14) >>> 0
      const pOutSock = m.alloc(4) >>> 0
      m.fill(pCharmBuf, 0x80, 0)
      m.setU32(pWriteBs, pCharmBuf)
      m.setU32((pWriteBs + 0x04) >>> 0, 0x80 << 3)
      m.setU32((pWriteBs + 0x08) >>> 0, 0)
      m.setU32((pWriteBs + 0x0c) >>> 0, 0)
      m.setU32((pWriteBs + 0x10) >>> 0, 0)
      ITEMS_SerializeItemBitstream113c(m, pUnidCharm, pWriteBs, 0, 0)
      const writeBits = ((m.u32((pWriteBs + 0x08) >>> 0) << 3) + m.u32((pWriteBs + 0x0c) >>> 0)) | 0

      m.setU32(pReadBs, pCharmBuf)
      m.setU32((pReadBs + 0x04) >>> 0, 0x80 << 3)
      m.setU32((pReadBs + 0x08) >>> 0, 0)
      m.setU32((pReadBs + 0x0c) >>> 0, 0)
      m.setU32((pReadBs + 0x10) >>> 0, 0)
      m.setU32(pOutSock, 0)
      const pUnidCharmDst = createBareKernelItem(m, 603, 9603, 2, 0)
      expect(ITEMS_ReadItemBitstream113c(m, pUnidCharmDst, pReadBs, 0, 0, pOutSock, 0x60)).toBe(1)
      const readBits = ((m.u32((pReadBs + 0x08) >>> 0) << 3) + m.u32((pReadBs + 0x0c) >>> 0)) | 0
      expect(readBits).toBe(writeBits)
      expect(ITEMS_GetMagicPrefix113c(m, pUnidCharmDst, 0)).toBe(0)
      expect(ITEMS_GetMagicSuffix113c(m, pUnidCharmDst, 0)).toBe(0)
    }

    // (b) Body Part (`hrt`, classId=531, type 0x28 && !0x07): 10-bit monId
    const pBodyPart = createBareKernelItem(m, 531, 1006, 2, 0x10)
    ITEMS_SetItemCell113c(m, pBodyPart, 242) // Mephisto monId
    const bodyPartRt = serializeAndDecodeItem(m, pBodyPart, 1, 0x60)
    expect(bodyPartRt.bytesRead).toBe(bodyPartRt.written)
    expect(ITEMS_GetItemCell113c(m, bodyPartRt.pDstItem)).toBe(242)

    // (c) Scroll (`0x16`) & Book (`0x12`): 5-bit suffix
    //     1. Non-compact Scroll (`0x16`): direct `ITEMS_SerializeItemBitstream113c` +
    //        `ITEMS_ReadItemBitstream113c` (`bIsSimple = 0`) on `tsc` (`529`), PLUS full
    //        roundtrip on `0sc` (`645`, Scroll of Knowledge, real 1.13c `compactsave = 0`).
    {
      const pTscDirect = createBareKernelItem(m, 529, 1007, 2, 0x10)
      ITEMS_SetMagicSuffix113c(m, pTscDirect, 23, 0)
      const pRawBuf = m.alloc(0x100) >>> 0
      const pWriteBs = m.alloc(0x14) >>> 0
      const pReadBs = m.alloc(0x14) >>> 0
      const pOutSock = m.alloc(4) >>> 0
      m.fill(pRawBuf, 0x100, 0)
      m.setU32(pWriteBs, pRawBuf)
      m.setU32((pWriteBs + 0x04) >>> 0, 0x100 << 3)
      m.setU32((pWriteBs + 0x08) >>> 0, 0)
      m.setU32((pWriteBs + 0x0c) >>> 0, 0)
      m.setU32((pWriteBs + 0x10) >>> 0, 0)
      ITEMS_SerializeItemBitstream113c(m, pTscDirect, pWriteBs, 1, 0)
      m.setU32(pReadBs, pRawBuf)
      m.setU32((pReadBs + 0x04) >>> 0, 0x100 << 3)
      m.setU32((pReadBs + 0x08) >>> 0, 0)
      m.setU32((pReadBs + 0x0c) >>> 0, 0)
      m.setU32((pReadBs + 0x10) >>> 0, 0)
      m.setU32(pOutSock, 0)
      const pTscDst = createBareKernelItem(m, 529, 9529, 2, 0x10)
      expect(ITEMS_ReadItemBitstream113c(m, pTscDst, pReadBs, 1, 0, pOutSock, 0x60)).toBe(1)
      expect(ITEMS_GetMagicSuffix113c(m, pTscDst, 0)).toBe(23)

      const pScroll0sc = createBareKernelItem(m, 645, 1015, 2, 0x10)
      expect(ITEMS_GetItemDropSound113c(m, pScroll0sc)).toBe(0) // 1.13c Misc.txt compactsave=0
      ITEMS_SetMagicSuffix113c(m, pScroll0sc, 23, 0)
      const scroll0scRt = serializeAndDecodeItem(m, pScroll0sc, 1, 0x60)
      expect(scroll0scRt.bytesRead).toBe(scroll0scRt.written)
      expect(ITEMS_GetCommandFlags113c(m, scroll0scRt.pDstItem) & 0x200000).toBe(0)
      expect(ITEMS_GetMagicSuffix113c(m, scroll0scRt.pDstItem, 0)).toBe(23)
    }

    //     2. Non-compact Book (`0x12`): `ibk` (`519`, Tome of Identify; `tbk` `518` already verified above)
    {
      const pIbk = createBareKernelItem(m, 519, 1016, 2, 0x10)
      expect(ITEMS_GetItemDropSound113c(m, pIbk)).toBe(0) // 1.13c Misc.txt compactsave=0
      ITEMS_SetMagicSuffix113c(m, pIbk, 27, 0)
      STATLIST_SetUnitStat113c(m, pIbk, 0x46, 12, 0)
      const ibkRt = serializeAndDecodeItem(m, pIbk, 1, 0x60)
      expect(ibkRt.bytesRead).toBe(ibkRt.written)
      expect(ITEMS_GetCommandFlags113c(m, ibkRt.pDstItem) & 0x200000).toBe(0)
      expect(ITEMS_GetMagicSuffix113c(m, ibkRt.pDstItem, 0)).toBe(27)
      expect(STATLIST_GetUnitStat113c(m, ibkRt.pDstItem, 0x46, 0)).toBe(12)
    }

    //     3. Compact Scroll (`tsc`, classId=529): 1.13c Misc.txt has `compactsave=1` (`pItemsTxt[+0x143]`),
    //        so full `ITEMS_SerializeItemToBuffer113c` forces `0x200000` (compact path, D2Common:0x6FD78DA6).
    {
      const pTscCompact = createBareKernelItem(m, 529, 1017, 2, 0x10)
      expect(ITEMS_GetItemDropSound113c(m, pTscCompact)).toBe(1) // 1.13c Misc.txt compactsave=1
      ITEMS_SetMagicSuffix113c(m, pTscCompact, 23, 0)
      const tscCompactRt = serializeAndDecodeItem(m, pTscCompact, 1, 0x60)
      expect(tscCompactRt.bytesRead).toBe(tscCompactRt.written)
      expect((ITEMS_GetCommandFlags113c(m, tscCompactRt.pDstItem) & 0x200000) !== 0).toBe(true)
      expect(ITEMS_GetMagicSuffix113c(m, tscCompactRt.pDstItem, 0)).toBe(0)
    }

    // B3: Gold (`gld`, classId=523, itemType=4) 1-bit bBigGold: small (12-bit) & big (32-bit)
    //     1. Compact path via `serializeAndDecodeItem` (`gld` has `compactsave = 1` in 1.13c Misc.txt)
    const pSmallGold = createBareKernelItem(m, 523, 1008, 2, 0x10)
    expect(ITEMS_GetItemDropSound113c(m, pSmallGold)).toBe(1) // 1.13c Misc.txt compactsave=1
    STATLIST_SetUnitStat113c(m, pSmallGold, 0x0e, 1234, 0)
    STATLIST_SetUnitStat113c(m, pSmallGold, 0x46, 1, 0)
    const smallGoldRt = serializeAndDecodeItem(m, pSmallGold, 1, 0x60)
    expect(smallGoldRt.bytesRead).toBe(smallGoldRt.written)
    expect(STATLIST_GetUnitStat113c(m, smallGoldRt.pDstItem, 0x0e, 0)).toBe(1234)

    const pBigGold = createBareKernelItem(m, 523, 1009, 2, 0x10)
    STATLIST_SetUnitStat113c(m, pBigGold, 0x0e, 150000, 0)
    STATLIST_SetUnitStat113c(m, pBigGold, 0x46, 1, 0)
    const bigGoldRt = serializeAndDecodeItem(m, pBigGold, 1, 0x60)
    expect(bigGoldRt.bytesRead).toBe(bigGoldRt.written)
    expect(STATLIST_GetUnitStat113c(m, bigGoldRt.pDstItem, 0x0e, 0)).toBe(150000)

    //     2. Direct non-compact `ITEMS_SerializeItemBitstream113c` + `ITEMS_ReadItemBitstream113c`
    //        (`bIsSimple = 0`, `cmdFlags = 0x10` with bit `0x20000000` explicitly CLEAR) proving
    //        `D2Common:0x6FD7A600` executes the 1-bit `bBigGold` branch for both 12-bit & 32-bit gold!
    for (const [goldVal, unitOffset] of [
      [1234, 0],
      [150000, 1],
    ] as const) {
      const pGoldSrc = createBareKernelItem(m, 523, 1040 + unitOffset, 2, 0x10)
      expect(ITEMS_GetCommandFlags113c(m, pGoldSrc) & 0x20000000).toBe(0)
      STATLIST_SetUnitStat113c(m, pGoldSrc, 0x0e, goldVal, 0)
      STATLIST_SetUnitStat113c(m, pGoldSrc, 0x46, 1, 0)
      const pGoldBuf = m.alloc(0x100) >>> 0
      const pWriteBs = m.alloc(0x14) >>> 0
      const pReadBs = m.alloc(0x14) >>> 0
      const pOutSock = m.alloc(4) >>> 0
      m.fill(pGoldBuf, 0x100, 0)
      m.setU32(pWriteBs, pGoldBuf)
      m.setU32((pWriteBs + 0x04) >>> 0, 0x100 << 3)
      m.setU32((pWriteBs + 0x08) >>> 0, 0)
      m.setU32((pWriteBs + 0x0c) >>> 0, 0)
      m.setU32((pWriteBs + 0x10) >>> 0, 0)
      ITEMS_SerializeItemBitstream113c(m, pGoldSrc, pWriteBs, 1, 0)
      const goldWriteBits = ((m.u32((pWriteBs + 0x08) >>> 0) << 3) + m.u32((pWriteBs + 0x0c) >>> 0)) | 0

      m.setU32(pReadBs, pGoldBuf)
      m.setU32((pReadBs + 0x04) >>> 0, 0x100 << 3)
      m.setU32((pReadBs + 0x08) >>> 0, 0)
      m.setU32((pReadBs + 0x0c) >>> 0, 0)
      m.setU32((pReadBs + 0x10) >>> 0, 0)
      m.setU32(pOutSock, 0)
      const pGoldDst = createBareKernelItem(m, 523, 9540 + unitOffset, 2, 0x10)
      expect(ITEMS_GetCommandFlags113c(m, pGoldDst) & 0x20000000).toBe(0)

      beginVaTrace113c()
      let rc = 0
      let goldHits: Set<string>
      try {
        rc = ITEMS_ReadItemBitstream113c(m, pGoldDst, pReadBs, 1, 0, pOutSock, 0x60) | 0
      } finally {
        goldHits = endVaTrace113c()
      }
      expect(rc, `gold=${goldVal}`).toBe(1)
      expect(goldHits.has('D2Common:0x6FD7A600'), `gold=${goldVal}`).toBe(true)
      const goldReadBits = ((m.u32((pReadBs + 0x08) >>> 0) << 3) + m.u32((pReadBs + 0x0c) >>> 0)) | 0
      expect(goldReadBits, `gold=${goldVal}`).toBe(goldWriteBits)
      expect(STATLIST_GetUnitStat113c(m, pGoldDst, 0x0e, 0), `gold=${goldVal}`).toBe(goldVal)
    }

    // B4: Unidentified wire (`bHasVersionCoords=0`, `(flags & 0x10)===0`) Low (`q=1`) & Superior (`q=3`)
    //     unconditional 3-bit ITEMS_SetItemCell read
    const pUnidLow = createBareKernelItem(m, 306, 1010, 1, 0) // unidentified low cap
    ITEMS_SetItemCell113c(m, pUnidLow, 2) // Damaged
    STATLIST_SetUnitStat113c(m, pUnidLow, 0x1f, 3, 0)
    STATLIST_SetUnitStat113c(m, pUnidLow, 0x49, 12, 0)
    STATLIST_SetUnitStat113c(m, pUnidLow, 0x48, 12, 0)
    const unidLowRt = serializeAndDecodeItem(m, pUnidLow, 0, 0x60)
    expect(unidLowRt.bytesRead).toBe(unidLowRt.written)
    expect(ITEMS_GetItemCell113c(m, unidLowRt.pDstItem)).toBe(2)

    const pUnidSup = createBareKernelItem(m, 306, 1011, 3, 0) // unidentified superior cap
    ITEMS_SetItemCell113c(m, pUnidSup, 5)
    STATLIST_SetUnitStat113c(m, pUnidSup, 0x1f, 5, 0)
    STATLIST_SetUnitStat113c(m, pUnidSup, 0x49, 12, 0)
    STATLIST_SetUnitStat113c(m, pUnidSup, 0x48, 12, 0)
    const unidSupRt = serializeAndDecodeItem(m, pUnidSup, 0, 0x60)
    expect(unidSupRt.bytesRead).toBe(unidSupRt.written)
    expect(ITEMS_GetItemCell113c(m, unidSupRt.pDstItem)).toBe(5)

    // B5: Low-quality (`dwQuality == 1`) 2H weapon (`clm`, classId=34: 1H=[5,12], 2H=[13,30], rangeadder=2)
    //     and throwing weapon (`jav`, classId=47: 1H=[1,5], mis=[6,14], rangeadder=2)
    const pLowClm = createBareKernelItem(m, 34, 1012, 1, 0x10)
    ITEMS_SetItemCell113c(m, pLowClm, 1) // Cracked
    STATLIST_SetUnitStat113c(m, pLowClm, 0x49, 50, 0)
    STATLIST_SetUnitStat113c(m, pLowClm, 0x48, 50, 0)
    const lowClmRt = serializeAndDecodeItem(m, pLowClm, 1, 0x60)
    expect(lowClmRt.bytesRead).toBe(lowClmRt.written)
    expect(STATLIST_GetUnitStat113c(m, lowClmRt.pDstItem, 0x15, 0)).toBe(3) // floor(5*3/4) = 3
    expect(STATLIST_GetUnitStat113c(m, lowClmRt.pDstItem, 0x16, 0)).toBe(9) // floor(12*3/4) = 9
    expect(STATLIST_GetUnitStat113c(m, lowClmRt.pDstItem, 0x17, 0)).toBe(9) // floor(13*3/4) = 9 (NOT 22!)
    expect(STATLIST_GetUnitStat113c(m, lowClmRt.pDstItem, 0x18, 0)).toBe(22) // floor(30*3/4) = 22 (NOT 2 from rangeadder!)

    const pLowJav = createBareKernelItem(m, 47, 1013, 1, 0x10)
    ITEMS_SetItemCell113c(m, pLowJav, 0) // Low Quality
    STATLIST_SetUnitStat113c(m, pLowJav, 0x49, 0, 0)
    STATLIST_SetUnitStat113c(m, pLowJav, 0x46, 30, 0)
    const lowJavRt = serializeAndDecodeItem(m, pLowJav, 1, 0x60)
    expect(lowJavRt.bytesRead).toBe(lowJavRt.written)
    expect(STATLIST_GetUnitStat113c(m, lowJavRt.pDstItem, 0x9f, 0)).toBe(4) // floor(6*3/4) = 4 (from +0x100)
    expect(STATLIST_GetUnitStat113c(m, lowJavRt.pDstItem, 0xa0, 0)).toBe(10) // floor(14*3/4) = 10 (from +0x101)
    expect(STATLIST_GetUnitStat113c(m, lowJavRt.pDstItem, 0x46, 0)).toBe(30)

    // B6: Invalid quality (0 and 10) rejected (`ITEMS_ReadItemBitstream113c` returns -1 -> `bFailed = 1`)
    const pValidCap = createBareKernelItem(m, 306, 1014, 2, 0x10)
    STATLIST_SetUnitStat113c(m, pValidCap, 0x1f, 4, 0)
    STATLIST_SetUnitStat113c(m, pValidCap, 0x49, 12, 0)
    STATLIST_SetUnitStat113c(m, pValidCap, 0x48, 12, 0)
    const pCapBuf = m.alloc(0x100) >>> 0
    m.fill(pCapBuf, 0x100, 0)
    const capWritten = ITEMS_SerializeItemToBuffer113c(m, pValidCap, pCapBuf, 0x100, 1, 1, 0) | 0
    expect(capWritten).toBeGreaterThan(10)

    // Patch the 4-bit quality field inside the serialized buffer (bit offset after 'JM' header:
    // 16B header? No, ITEMS_SerializeItemToBuffer writes raw 'JM' + 32b flags + 10b ver + 3b mode +
    // 4b bodyLoc + 4b gx + 4b gy + 3b page + 32b code + 3b nSock + 32b guid + 7b ilvl = bit 150!)
    for (const badQuality of [0, 10] as const) {
      const pBadBuf = m.alloc(0x100) >>> 0
      for (let i = 0; i < capWritten; i++) m.setU8((pBadBuf + i) >>> 0, m.u8((pCapBuf + i) >>> 0))
      // Locate quality=2 at bit 150 (16 header bits 'JM' skipped by fogInitBitStream at pBadBuf+6):
      // Wait: ITEMS_SerializeItemToBuffer writes: 2B 'JM' + 4B flags + bitstream starting at +6!
      // Bitstream offset inside +6: 10(ver)+3(mode)+4(bodyLoc)+4(gx)+4(gy)+3(page)+32(code)+3(nSock)+32(guid)+7(ilvl) = 102 bits!
      const bitPos = 102
      for (let b = 0; b < 4; b++) {
        const bp = bitPos + b
        const addr = (pBadBuf + 6 + (bp >>> 3)) >>> 0
        const bit = (badQuality >>> b) & 1
        const cur = m.u8(addr)
        m.setU8(addr, bit !== 0 ? (cur | (1 << (bp & 7))) : (cur & ~(1 << (bp & 7))))
      }
      const pOutSock = m.alloc(4) >>> 0
      const pOutFail = m.alloc(4) >>> 0
      m.setU32(pOutSock, 0)
      m.setU32(pOutFail, 0)
      const pTarget = createBareKernelItem(m, 306, 1020 + badQuality, 2, 0x10)
      ITEMS_LoadStatsFromBitstream113c(m, pTarget, pBadBuf, capWritten, 1, pOutSock, 0x60, pOutFail)
      expect(m.u32(pOutFail), `badQuality=${badQuality}`).toBe(1)
    }
  })

  it('proves lossless 0x6FC74810 <-> 0x6FC737D0 <-> 0x6FCBBB10 kernel .d2s roundtrip across all 7 starter classes and real-DLL oracle .d2s saves', async () => {
    const assertJmRoundtrip = (label: string, d2sBytes: Uint8Array, charClass: CharClassId) => {
      const jm = extractJmSectionFromD2s(d2sBytes)
      const br1 = new D2gsKernelBridge113c({ areaId: 1 })
      const m1 = br1.m
      const { pPlayer: p1, pClient: c1, pInv: inv1 } = bootFreshPlayer(br1, 1, charClass, `Jm${charClass}A`)

      const pJm1 = m1.alloc(jm.byteLength + 16) >>> 0
      for (let i = 0; i < jm.byteLength; i++) m1.setU8((pJm1 + i) >>> 0, jm[i]!)
      const pRead1 = m1.alloc(4) >>> 0
      m1.setU32(pRead1, 0)

      const rc1 = ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
        m1,
        pJm1,
        br1.pGame,
        p1,
        0x60,
        jm.byteLength,
        0,
        pRead1,
      )
      expect(rc1, `${label} rc1`).toBe(0)
      const bytesRead1 = m1.u32(pRead1) | 0
      expect(bytesRead1, `${label} bytesRead1`).toBeGreaterThan(4)
      const items1 = summarizeKernelInventory(m1, inv1)
      expect(items1.length, `${label} items1`).toBeGreaterThan(0)

      // Broadcast via 0x6FCBBB10 -> decode every emitted 0x9C/0x9D via decodeD2gsItemPacket
      ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c(m1, 0, br1.pGame, p1, c1)
      const hexPkts = drainClientS2CPackets113c(m1, c1)
      const itemPkts = hexPkts
        .map((h) => Uint8Array.from(Buffer.from(h, 'hex')))
        .filter((b) => b[0] === 0x9c || b[0] === 0x9d)
      expect(itemPkts.length, `${label} 0x9C/0x9D count`).toBe(items1.length)
      for (const pkt of itemPkts) {
        const decoded = decodeD2gsItemPacket(pkt, ITEM_TABLES)
        expect(decoded.code.trim().length, `${label} decoded code`).toBeGreaterThan(0)
      }

      // Re-serialize via 0x6FC737D0
      const pOut = m1.alloc(0x4000) >>> 0
      m1.fill(pOut, 0x4000, 0)
      const written = PLAYERSAVE_WriteInventoryAndCursorItems_6FC737D0_113c(
        m1,
        pOut,
        inv1,
        0,
        0,
        0x4000,
        0,
        0,
        0,
      )
      expect(written, `${label} written === bytesRead1`).toBe(bytesRead1)

      // Re-deserialize into a second fresh bridge & compare every item's state
      const br2 = new D2gsKernelBridge113c({ areaId: 1 })
      const m2 = br2.m
      const { pPlayer: p2, pInv: inv2 } = bootFreshPlayer(br2, 2, charClass, `Jm${charClass}B`)
      const reJm = readBytes(m1, pOut, written)
      const pJm2 = m2.alloc(reJm.byteLength + 16) >>> 0
      for (let i = 0; i < reJm.byteLength; i++) m2.setU8((pJm2 + i) >>> 0, reJm[i]!)
      const pRead2 = m2.alloc(4) >>> 0
      const rc2 = ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
        m2,
        pJm2,
        br2.pGame,
        p2,
        0x60,
        reJm.byteLength,
        0,
        pRead2,
      )
      expect(rc2, `${label} rc2`).toBe(0)
      expect(m2.u32(pRead2) | 0, `${label} bytesRead2`).toBe(written)
      const items2 = summarizeKernelInventory(m2, inv2)
      expect(items2.length, `${label} item count`).toBe(items1.length)
      const sortKey = (x: KernelInvItemSummary) => `${x.mode}:${x.bodyLoc}:${x.code}:${x.quality}:${x.qty}`
      expect([...items2].sort((a, b) => sortKey(a).localeCompare(sortKey(b)))).toEqual(
        [...items1].sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
      )
      return { items1, items2 }
    }

    // 1. All 7 starter classes
    const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x22334455, backend: 'd2kern-113c' })
    const allClasses: readonly CharClassId[] = [0, 1, 2, 3, 4, 5, 6]
    for (const cls of allClasses) {
      const name = `StartCls${cls}`
      await lobby.createCharacter({
        name,
        classId: cls,
        expansion: true,
        hardcore: false,
        ladder: false,
      })
      const raw = await lobby.exportCharacterD2s(name)
      expect(raw).toBeDefined()
      const { items1 } = assertJmRoundtrip(`StarterClass${cls}`, raw!, cls)
      if (cls === 0) {
        // Amazon starter stackable Javelin (`jav`, qty=60)
        const jav = items1.find((it) => it.code === 'jav')
        expect(jav).toBeDefined()
        expect(jav!.qty).toBe(60)
      } else if (cls === 1) {
        // Sorceress starter Short Staff (`sst`, +1 Fire Bolt)
        const sst = items1.find((it) => it.code === 'sst')
        expect(sst).toBeDefined()
        expect(sst!.skill107FireBolt).toBe(1)
      } else if (cls === 2) {
        // Necromancer starter Wand (`wnd`)
        expect(items1.some((it) => it.code === 'wnd')).toBe(true)
      }
    }

    // 2. Real-DLL oracle .d2s saves (incl. paladin-item-defense, k6s2-act2-sewers-cube-merc,
    //    k6s3-crafting-runewords-c2s-monai, k6-bloodmoor-consumables-auras-combat, a1-amazon-l1)
    const oracleSaves: readonly [string, string, CharClassId, number][] = [
      ['paladin-item-defense', 'tests/fixtures/oracle/saves/paladin-item-defense.d2s', 3, 12],
      ['k6s2-act2-sewers-cube-merc', 'tests/fixtures/oracle/k6-s2/saves/k6s2-act2-sewers-cube-merc.d2s', 3, 18],
      ['k6s3-crafting-runewords', 'tests/fixtures/oracle/k6-s3/saves/k6s3-crafting-runewords-c2s-monai.d2s', 1, 28],
      ['k6-bloodmoor-consumables', 'tests/fixtures/oracle/k6/saves/k6-bloodmoor-consumables-auras-combat.d2s', 3, 11],
      ['a1-amazon-l1', 'tests/fixtures/oracle/saves/a1-amazon-l1.d2s', 0, 8],
    ]
    for (const [label, relPath, charClass, expectedCount] of oracleSaves) {
      const buf = readFileSync(join(REPO_ROOT, relPath))
      const { items1 } = assertJmRoundtrip(
        label,
        new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        charClass,
      )
      expect(items1.length, label).toBe(expectedCount)
    }

    // 3. Also verify 335-byte new-char header save (`k6-items-potions-belt-combat.d2s`, no 'JM' section)
    //    cleanly returns 0x0E if passed directly to 0x6FC74810 (invalid 'JM' magic guard)
    const headerOnly = readFileSync(join(REPO_ROOT, 'tests/fixtures/oracle/k6/saves/k6-items-potions-belt-combat.d2s'))
    expect(headerOnly.byteLength).toBe(335)
    const brErr = new D2gsKernelBridge113c({ areaId: 1 })
    const { pPlayer: pErr } = bootFreshPlayer(brErr, 9, 4, 'HdrOnly')
    const pBadJm = brErr.m.alloc(headerOnly.byteLength) >>> 0
    for (let i = 0; i < headerOnly.byteLength; i++) brErr.m.setU8((pBadJm + i) >>> 0, headerOnly[i]!)
    expect(
      ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
        brErr.m,
        pBadJm,
        brErr.pGame,
        pErr,
        0x60,
        headerOnly.byteLength,
        0,
        0,
      ),
    ).toBe(0x0e)
  })

  it('runs D2GAME_CreateItemEx_6FC31490_113c forced qualities q=1..7 and live boss drops on fresh bridge with clean 0x9C decode', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const { pPlayer } = bootFreshPlayer(bridge, 1, 1, 'DropVerify')
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(pRoom).not.toBe(0)
    const pDrop = m.alloc(0x88) >>> 0

    // 1. Forced qualities q=1..7 on `cap` (classId=306)
    for (let q = 1; q <= 7; q++) {
      m.fill(pDrop, 0x88, 0)
      m.setU32((pDrop + 0x00) >>> 0, pPlayer)
      m.setU32((pDrop + 0x08) >>> 0, bridge.pGame)
      m.setU32((pDrop + 0x0c) >>> 0, 30) // ilvl 30
      m.setU32((pDrop + 0x10) >>> 0, 0x0004)
      m.setU32((pDrop + 0x14) >>> 0, 306) // cap
      m.setU32((pDrop + 0x18) >>> 0, 3) // IMODE_ONGROUND
      m.setU32((pDrop + 0x1c) >>> 0, 5561)
      m.setU32((pDrop + 0x20) >>> 0, 5920)
      m.setU32((pDrop + 0x24) >>> 0, pRoom)
      m.setU16((pDrop + 0x28) >>> 0, 1)
      m.setU16((pDrop + 0x2a) >>> 0, 0x65)
      m.setU32((pDrop + 0x30) >>> 0, q)
      const pItem = D2GAME_CreateItemEx_6FC31490_113c(m, bridge.pGame, pDrop, 0) >>> 0
      expect(pItem, `q=${q}`).not.toBe(0)
      expect(ITEMS_GetItemQuality113c(m, pItem), `q=${q} kernel quality`).toBe(q)
      if (q === 5) {
        // Set Cap -> Sander's Paragon (`fileIndex = 123`)
        expect(ITEMS_GetItemCell113c(m, pItem)).toBe(123)
      } else if (q === 7) {
        // Unique Cap -> Biggin's Bonnet (`fileIndex = 71`)
        expect(ITEMS_GetItemCell113c(m, pItem)).toBe(71)
      }
      const pkt = buildGroundItemPacket9C_6FCAD3D0_113c(m, bridge.pGame, pItem)
      const dec = decodeD2gsItemPacket(pkt, ITEM_TABLES)
      expect(dec.code.trim()).toBe('cap')
      expect(dec.quality).toBe(q)
    }

    // 2. Live boss drops via MONSTER_DropDeathItems_6FC95900_113c (300% MF)
    STATLIST_SetUnitStat113c(m, pPlayer, 80, 300, 0)
    const seen = new Set<number>()
    const collectNewGroundItems = () => {
      const items: Array<{ readonly code: string; readonly quality: number }> = []
      let u = m.u32((pRoom + 0x74) >>> 0) >>> 0
      while (u !== 0) {
        if (m.get(u, D2UnitStrc.dwUnitType) === UNIT_ITEM && !seen.has(u)) {
          seen.add(u)
          const pkt = buildGroundItemPacket9C_6FCAD3D0_113c(m, bridge.pGame, u)
          const dec = decodeD2gsItemPacket(pkt, ITEM_TABLES)
          items.push({ code: dec.code.trim(), quality: dec.quality ?? 0 })
        }
        u = m.u32((u + 0xe8) >>> 0) >>> 0
      }
      return items
    }
    collectNewGroundItems()

    let totalBossDrops = 0
    const seenQualities = new Set<number>()
    for (const [cid, diff] of [
      [156, 0], // Andariel Normal
      [242, 2], // Mephisto Hell
      [409, 0], // Hephasto Normal
    ] as const) {
      m.setU8((bridge.pGame + 0x6d) >>> 0, diff)
      const mon = bridge.createKernelMonsterInRoom({ classId: cid, x: 5562, y: 5920, hp: 100, maxHp: 100 })
      MONSTER_DropDeathItems_6FC95900_113c(m, bridge.pGame, mon.pMonster, pPlayer)
      const drops = collectNewGroundItems()
      expect(drops.length, `boss cid=${cid} dropped items`).toBeGreaterThan(0)
      for (const d of drops) {
        totalBossDrops++
        if (d.quality > 0) seenQualities.add(d.quality)
      }
    }
    expect(totalBossDrops).toBeGreaterThanOrEqual(10)
    // Must produce non-Normal qualities (Magic/Rare/Set/Unique — proves B2 & RareAffixCountTable active!)
    expect(seenQualities.has(4)).toBe(true)
    expect(seenQualities.has(6) || seenQualities.has(5) || seenQualities.has(7)).toBe(true)
  })
})
