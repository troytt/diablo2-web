/**
 * @file tests/oracle/k5/phase2d-foundation-kernel.test.ts
 * `[K5 / #2031]` Phase 2D-1 Foundation Verification Suite:
 * 1. Strict `{ writes: 0, allocs: 0, overlayPages: 0 }` snapshot invariance across all 42/42 real
 *    booted 1.13c snapshots + `d2game-datatbls-113c.img.gz` for all Phase 2D `.bin` tables,
 *    `D2Game.dll` PE static tables, `.bss` ranges, and `D2Common` time IATs.
 * 2. Fresh `SparseMemory113c` & fresh `D2gsKernelBridge113c` 0-byte-diff parity vs PE/`realImg`,
 *    sparse `Objects.bin` stub upgrade proof, idempotency (`0` writes on 2nd call), `.bss`
 *    non-clobber proof, and sentinel unloading (`0x6FDD908C === false`, `0x6FDE3D00 === false`).
 * 3. End-to-end Feature 9 kernel proofs (`0x6FC74810 -> 0x6FCBBB10 -> stepFrame()` node cleanup &
 *    zero frame-2 re-broadcast -> `0x6FC737D0`, `0x20 isc + 0x27` Identify, `0x22` stub `rc=3`,
 *    `0x24`/`0x63` belt column shift, `0x60` weapon swap + `0x6FCF9470`, `0x26` `hp1`/`mp1`
 *    250-frame regen + `0x6FCBF7A0` expiry, `bShiftMerc=1` merc potion heal).
 * 4. End-to-end Feature 10 kernel proofs (Akara `0x13/0x2F/0x38/0x32/0x33/0x30`, Gheed Gamble
 *    `0x13/0x38(2)` flushing 14x `0x9C` + `0x32 (dwBufferType=2)` Gamble Buy, Charsi Single +
 *    Repair-All + Low-Gold Partial Repair `0x35`, Cain `265` Paid 100g & Free Q4b0 `0x34` +
 *    Tristram Cain `146` rejection).
 * 5. End-to-end Feature 11 kernel proofs (Socket + Runewords `0x28`: `Stealth` `0x509e`,
 *    `Delirium` `0x2a9e`, Ladder-gated `Spirit`; Cube `0x20 box -> 0x4F 0x18 3x gcr->gfr -> 0x4F 0x17`;
 *    Stash `0x13 #267 -> 0x4F 0x14/0x13/0x12`; Drop Gold `0x50`).
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import {
  INVENTORY_AppendItemGuidNode113c,
  INVENTORY_FreeAllNodes113c,
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetFirstNode113c,
  INVENTORY_GetNextItem113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import {
  ITEMS_CheckCommandFlags113c,
  ITEMS_GetBaseCode113c,
  ITEMS_GetMagicSuffix113c,
  ITEMS_SetItemFlag113c,
} from '../../../src/d2kern-113c/common/items.ts'
import { QUESTRECORD_SetQuestState113c } from '../../../src/d2kern-113c/common/quest-record.ts'
import { SKILLS_GetSkillById113c, SKILLS_GetSkillLevel113c } from '../../../src/d2kern-113c/common/skills.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  DATATBLS_GetObjectsTxtRecord113c,
  UNITS_SetUnitUpdateFlags113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import { C2S_DispatchRawMem113c } from '../../../src/d2kern-113c/game/c2s-dispatch-113c.ts'
import { D2GAME_ARENA_FindPlayerSlotByUnit113c } from '../../../src/d2kern-113c/game/boot-init-gap-b-113c.ts'
import { ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c.ts'
import { CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c } from '../../../src/d2kern-113c/game/k2-w16b1-113c.ts'
import { PLAYERSAVE_WriteInventoryAndCursorItems_6FC737D0_113c } from '../../../src/d2kern-113c/game/k2-w3b5-113c.ts'
import { ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c.ts'
import { installK4QuestReplay113c } from '../../../src/d2kern-113c/game/k4-quest-replay-113c.ts'
import {
  CLIENTS_UpdatePlayerRoom113c,
  collectPendingEndOfFrameFlag1Items113c,
  destroyUnitInventoryNodesIfAny113c,
} from '../../../src/d2kern-113c/game/replay-final11-113c.ts'
import {
  getK4ReplayKernelBridge113c,
  getOrHydrateSliceWorld113c,
  hasHydratedItemTables113c,
  stepFallenSliceFrame113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { EVENT_SetEventFull113c } from '../../../src/d2kern-113c/game/timer-wheel.ts'
import {
  ensureD2CommonPathGlobals113c,
  ensureObjectsTxtTable113c,
} from '../../../src/d2kern-113c/game/tables-bootstrap-113c.ts'
import { D2GameStrc, D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { seedInit, seedNext } from '../../../src/d2kern-113c/prng.ts'
import {
  CHARTEMPLATE_TXT_COUNT_113C,
  CHARTEMPLATE_TXT_COUNT_VA_113C,
  CHARTEMPLATE_TXT_PTR_VA_113C,
  CHARTEMPLATE_TXT_STRIDE_113C,
  CUBEMAIN_TXT_COUNT_113C,
  CUBEMAIN_TXT_COUNT_VA_113C,
  CUBEMAIN_TXT_PTR_VA_113C,
  CUBEMAIN_TXT_STRIDE_113C,
  D2COMMON_TIME_IAT_1_VA_113C,
  D2COMMON_TIME_IAT_2_VA_113C,
  D2COMMON_TIME_IAT_SENTINEL_113C,
  D2GAME_ACT_CHEST_LEVEL_RANGE_SIZE_113C,
  D2GAME_ACT_CHEST_LEVEL_RANGE_VA_113C,
  D2GAME_ACT_NPC_INTRO_IDS_SIZE_113C,
  D2GAME_ACT_NPC_INTRO_IDS_VA_113C,
  D2GAME_ITEM_SPELL_TABLE_SIZE_113C,
  D2GAME_ITEM_SPELL_TABLE_VA_113C,
  D2GAME_NPC_STATIC_FLAGS_SIZE_113C,
  D2GAME_NPC_STATIC_FLAGS_VA_113C,
  D2GAME_OBJ_OPERATE_TABLE_SIZE_113C,
  D2GAME_OBJ_OPERATE_TABLE_VA_113C,
  D2GAME_OBJ_TRAP_TABLE_SIZE_113C,
  D2GAME_OBJ_TRAP_TABLE_VA_113C,
  D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_SIZE_113C,
  D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_VA_113C,
  D2GAME_QUEST_NPC_SPEECH_DATA_SIZE_113C,
  D2GAME_QUEST_NPC_SPEECH_DATA_VA_113C,
  D2GAME_SHRINE_EFFECT_TABLE_SIZE_113C,
  D2GAME_SHRINE_EFFECT_TABLE_VA_113C,
  D2GAME_SHRINE_RDATA_TABLE_SIZE_113C,
  D2GAME_SHRINE_RDATA_TABLE_VA_113C,
  HIRELING_TXT_COUNT_113C,
  HIRELING_TXT_COUNT_VA_113C,
  HIRELING_TXT_PTR_VA_113C,
  HIRELING_TXT_STRIDE_113C,
  NPC_TXT_COUNT_113C,
  NPC_TXT_COUNT_VA_113C,
  NPC_TXT_PTR_VA_113C,
  NPC_TXT_STRIDE_113C,
  OBJECTS_TXT_COUNT_113C,
  OBJECTS_TXT_COUNT_VA_113C,
  OBJECTS_TXT_PTR_VA_113C,
  OBJECTS_TXT_STRIDE_113C,
  OBJGROUP_TXT_COUNT_113C,
  OBJGROUP_TXT_COUNT_VA_113C,
  OBJGROUP_TXT_PTR_VA_113C,
  OBJGROUP_TXT_STRIDE_113C,
  SHRINES_TXT_COUNT_113C,
  SHRINES_TXT_COUNT_VA_113C,
  SHRINES_TXT_PTR_VA_113C,
  SHRINES_TXT_STRIDE_113C,
  hydratePhase2dBinTablesIntoMemory113c,
  hydratePhase2dStaticTablesAndBss113c,
} from '../../../src/d2kern-113c/tables/phase2d-datatbls-113c.ts'
import {
  decodeD2gsItemPacket,
  decodeItemBitstream,
  encodeItemBitstream,
} from '../../../src/netproto/d2gs/items/item-bitstream.ts'
import type { ItemData } from '../../../src/netproto/domain/ids.ts'
import { encodeC2sGameLogon, type CharClassId } from '../../../src/netproto/index.ts'
import { getServerItemDataTables } from '../../../src/server/index.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { readItemListSection } from '../../../src/server/save/d2s-reader.ts'
import { writeItemListSection } from '../../../src/server/save/d2s-writer.ts'
import {
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'
import { CopyOnWritePageMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')
const DATATBLS_IMG_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/k1/d2game-datatbls-113c.img.gz')
const D2GAME_DLL_PATH = join(REPO_ROOT, 'samples/d2/D2Game.dll')
const ITEM_TABLES = getServerItemDataTables()

const SCRATCH_PKT_VA = 0x7e400000
const SCRATCH_JM_VA = 0x7e402000
const SCRATCH_OUT_VA = 0x7e406000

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

function sha256Prefix16(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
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
  bridge.drainUncompressedS2CPackets(clientId)
  const pPlayer = handle.getPlayerPtr() >>> 0
  const pClient = handle.pClient >>> 0
  const pInv = bridge.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  return { pPlayer, pClient, pInv }
}

function dispatchKernelC2S(
  bridge: D2gsKernelBridge113c,
  pPlayer: number,
  pkt: Uint8Array,
): number {
  for (let i = 0; i < pkt.length; i++) {
    bridge.m.setU8((SCRATCH_PKT_VA + i) >>> 0, pkt[i]!)
  }
  return C2S_DispatchRawMem113c(bridge.m, bridge.pGame, pPlayer, SCRATCH_PKT_VA, pkt.length) | 0
}

function makeItemData(
  code: string,
  overrides: Partial<ItemData> = {},
): ItemData {
  const padded = code.padEnd(4, ' ')
  const loc = overrides.location ?? 0
  const bodyLoc = overrides.bodyLoc ?? overrides.equippedSlot ?? 0
  const gridX = overrides.gridX ?? overrides.x ?? 0
  const gridY = overrides.gridY ?? overrides.y ?? 0
  const storePage = overrides.storePage ?? overrides.storagePage ?? (loc === 0 ? 1 : 0)
  const compact = overrides.compact ?? false
  return {
    id: 0,
    itemId: 0,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags: 0,
    rawFlags: 0,
    version: 101,
    location: loc,
    container: loc === 1 ? 'equipment' : loc === 2 ? 'belt' : 'inventory',
    bodyLoc,
    equippedSlot: bodyLoc,
    gridX,
    gridY,
    storePage,
    storagePage: storePage,
    worldX: 0,
    worldY: 0,
    x: gridX,
    y: gridY,
    code: code.trim(),
    rawCode: padded,
    compact,
    simple: compact,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: loc === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    ilvl: 20,
    quality: 2,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    socketedItems: [],
    ...overrides,
  }
}

function loadItemsViaJm6FC74810(
  bridge: D2gsKernelBridge113c,
  pPlayer: number,
  items: readonly ItemData[],
): number[] {
  const jm = writeItemListSection(items, ITEM_TABLES)
  for (let i = 0; i < jm.length; i++) {
    bridge.m.setU8((SCRATCH_JM_VA + i) >>> 0, jm[i]!)
  }
  bridge.m.setU32(SCRATCH_OUT_VA, 0)
  const rc = ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
    bridge.m,
    SCRATCH_JM_VA,
    bridge.pGame,
    pPlayer,
    0x60,
    jm.length,
    0,
    SCRATCH_OUT_VA,
  )
  expect(rc).toBe(0)
  const pInv = bridge.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  const ptrs: number[] = []
  let pCur = INVENTORY_GetFirstItem113c(bridge.m, pInv) >>> 0
  while (pCur !== 0) {
    ptrs.push(pCur)
    pCur = INVENTORY_GetNextItem113c(bridge.m, pCur) >>> 0
  }
  return ptrs
}

function findPlayerInvItemByCode(
  bridge: D2gsKernelBridge113c,
  pPlayer: number,
  code4: string,
  predicate?: (pItem: number) => boolean,
): number {
  const target = code4.padEnd(4, ' ')
  const want =
    (target.charCodeAt(0) |
      (target.charCodeAt(1) << 8) |
      (target.charCodeAt(2) << 16) |
      (target.charCodeAt(3) << 24)) >>>
    0
  const pInv = bridge.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  let pCur = INVENTORY_GetFirstItem113c(bridge.m, pInv) >>> 0
  while (pCur !== 0) {
    if ((ITEMS_GetBaseCode113c(bridge.m, pCur) >>> 0) === want) {
      if (predicate === undefined || predicate(pCur)) return pCur
    }
    pCur = INVENTORY_GetNextItem113c(bridge.m, pCur) >>> 0
  }
  return 0
}

function countUnitEventsByType(m: Memory113c, pUnit: number, eventType: number): number {
  let count = 0
  let pEvent = m.u32((pUnit + 0xdc) >>> 0) >>> 0
  let guard = 0
  while (pEvent !== 0 && guard < 128) {
    if (m.u8(pEvent) === (eventType & 0xff)) count++
    pEvent = m.u32((pEvent + 0x24) >>> 0) >>> 0
    guard++
  }
  return count
}

function findServerItemInGameHash(m: Memory113c, pGame: number, dwItemGuid: number): number {
  const guid = dwItemGuid >>> 0
  let pItem = m.u32((pGame + 0x1720 + (guid & 0x7f) * 4) >>> 0) >>> 0
  let guard = 0
  while (pItem !== 0 && guard < 1024) {
    if ((m.u32((pItem + 0x0c) >>> 0) >>> 0) === guid) return pItem
    pItem = m.u32((pItem + 0xe4) >>> 0) >>> 0
    guard++
  }
  return 0
}

function u32le(v: number): [number, number, number, number] {
  const u = v >>> 0
  return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff]
}

function u16le(v: number): [number, number] {
  const u = v & 0xffff
  return [u & 0xff, (u >>> 8) & 0xff]
}

function mkPkt13(unitType: number, unitId: number): Uint8Array {
  return new Uint8Array([0x13, ...u32le(unitType), ...u32le(unitId)])
}

function mkPkt17(itemId: number): Uint8Array {
  return new Uint8Array([0x17, ...u32le(itemId)])
}

function mkPkt19(itemId: number): Uint8Array {
  return new Uint8Array([0x19, ...u32le(itemId)])
}

function mkPkt20(itemId: number, x: number, y: number): Uint8Array {
  return new Uint8Array([0x20, ...u32le(itemId), ...u32le(x), ...u32le(y)])
}

function mkPkt22(itemId: number): Uint8Array {
  return new Uint8Array([0x22, ...u32le(itemId)])
}

function mkPkt24(itemId: number): Uint8Array {
  return new Uint8Array([0x24, ...u32le(itemId)])
}

function mkPkt26(itemId: number, bShiftMerc = 0): Uint8Array {
  return new Uint8Array([0x26, ...u32le(itemId), ...u32le(bShiftMerc), 0, 0, 0, 0])
}

function mkPkt27(targetId: number, scrollId: number): Uint8Array {
  return new Uint8Array([0x27, ...u32le(targetId), ...u32le(scrollId)])
}

function mkPkt28(fillerId: number, targetId: number): Uint8Array {
  return new Uint8Array([0x28, ...u32le(fillerId), ...u32le(targetId)])
}

function mkPkt2F(unitType: number, npcGuid: number): Uint8Array {
  return new Uint8Array([0x2f, ...u32le(unitType), ...u32le(npcGuid)])
}

function mkPkt30(unitType: number, npcGuid: number): Uint8Array {
  return new Uint8Array([0x30, ...u32le(unitType), ...u32le(npcGuid)])
}

function mkPkt32(npcGuid: number, itemGuid: number, dwBufferType: number, cost = 0): Uint8Array {
  return new Uint8Array([
    0x32,
    ...u32le(npcGuid),
    ...u32le(itemGuid),
    ...u32le(dwBufferType),
    ...u32le(cost),
  ])
}

function mkPkt33(npcGuid: number, itemGuid: number, animMode: number, cost = 0): Uint8Array {
  return new Uint8Array([
    0x33,
    ...u32le(npcGuid),
    ...u32le(itemGuid),
    ...u16le(animMode),
    0,
    0,
    ...u32le(cost),
  ])
}

function mkPkt34(npcGuid: number): Uint8Array {
  return new Uint8Array([0x34, ...u32le(npcGuid)])
}

function mkPkt35(npcGuid: number, itemGuid: number, tab: number, flags: number): Uint8Array {
  return new Uint8Array([
    0x35,
    ...u32le(npcGuid),
    ...u32le(itemGuid),
    ...u32le(tab),
    ...u32le(flags),
  ])
}

function mkPkt37(itemGuid: number): Uint8Array {
  return new Uint8Array([0x37, ...u32le(itemGuid)])
}

function mkPkt38(menuOpt: number, npcGuid: number, itemGuid = 0): Uint8Array {
  return new Uint8Array([0x38, ...u32le(menuOpt), ...u32le(npcGuid), ...u32le(itemGuid)])
}

function mkPkt4F(button: number, amount = 0): Uint8Array {
  const hi = (amount >>> 16) & 0xffff
  const lo = amount & 0xffff
  return new Uint8Array([0x4f, ...u16le(button), ...u16le(hi), ...u16le(lo)])
}

function mkPkt50(playerGuid: number, amount: number): Uint8Array {
  return new Uint8Array([0x50, ...u32le(playerGuid), ...u32le(amount)])
}

function mkPkt63(itemId: number): Uint8Array {
  return new Uint8Array([0x63, ...u32le(itemId)])
}

describe('[K5 / #2031] Phase 2D-1 Foundation: Tables, PE Statics, Kernel Fixes & E2E Proofs', () => {
  it('M12a: queued entity interact via C2S_ExecuteEntityInteractionOrRunToTarget_6FCF01D0_113c restores pGame+0x1d28 in finally (normal, thrown, and pre-existing ptr)', () => {
    expect(getK4ReplayKernelBridge113c()).toBeNull()
    const setupQueuedInteract = (
      allocatePreExistingArena: boolean,
      throwOnFirstReadAfterTmpArena: boolean,
    ): {
      readonly bridge: D2gsKernelBridge113c
      readonly arenaField: number
      readonly preExistingPtr: number
      readonly arenaWrites: number[]
      readonly runFrame: () => void
    } => {
      const bridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        expansion: true,
      })
      const { pPlayer } = bootFreshPlayer(bridge, 1, 1, 'ArenaGuard')
      const baseMem = bridge.m
      const pGame = bridge.pGame
      const arenaField = (pGame + 0x1d28) >>> 0
      const preExistingPtr = allocatePreExistingArena ? (baseMem.alloc(0x10) >>> 0) : 0
      if (preExistingPtr !== 0) {
        baseMem.fill(preExistingPtr, 0x10, 0)
      }
      baseMem.setU32(arenaField, preExistingPtr >>> 0)

      // Place player in PLRMODE_TOWN_WALK (6) with 0 remaining path points so PATH_Step113c
      // returns 0 and immediately enters the k4ReplayBridge===null queued interact branch
      // (replay-kernel-113c.ts:4232-4259).
      const pPath = baseMem.get(pPlayer, D2UnitStrc.pPath) >>> 0
      const pPlayerData = baseMem.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
      baseMem.set(pPlayer, D2UnitStrc.dwAnimMode, 6)
      baseMem.setU16((pPath + 0x26) >>> 0, 0)
      baseMem.setU32((pPath + 0x28) >>> 0, 0)
      baseMem.setU32((pPlayerData + 0x150) >>> 0, 1)
      baseMem.setU32((pPlayerData + 0x154) >>> 0, (-1) >>> 0)
      baseMem.setU32((pPlayerData + 0x158) >>> 0, 2)
      baseMem.setU32((pPlayerData + 0x15c) >>> 0, 0x9999)
      const nextFrame = ((baseMem.get(pGame, D2GameStrc.dwGameFrame) >>> 0) + 1) >>> 0
      EVENT_SetEventFull113c(baseMem, pGame, pPlayer, 0, nextFrame)

      const world = getOrHydrateSliceWorld113c(baseMem, pGame)
      const arenaWrites: number[] = []
      let armedFault = false
      const spyMem: Memory113c & { readonly inner: Memory113c } = {
        inner: baseMem,
        alloc: (size) => baseMem.alloc(size),
        u8: (p) => baseMem.u8(p),
        u16: (p) => baseMem.u16(p),
        u32: (p) => {
          if (armedFault) {
            armedFault = false
            throw new Error('injected-tmp-arena-interact-fault')
          }
          return baseMem.u32(p)
        },
        setU8: (p, v) => baseMem.setU8(p, v),
        setU16: (p, v) => baseMem.setU16(p, v),
        setU32: (p, v) => {
          if ((p >>> 0) === arenaField) {
            arenaWrites.push(v >>> 0)
            if (throwOnFirstReadAfterTmpArena && (v >>> 0) !== 0) {
              armedFault = true
            }
          }
          baseMem.setU32(p, v)
        },
        get: (b, f, idx) => baseMem.get(b, f, idx),
        set: (b, f, v, idx) => baseMem.set(b, f, v, idx),
        fill: (p, len, v) => baseMem.fill(p, len, v),
      }
      const wrappedWorld = { ...world, m: spyMem }
      return {
        bridge,
        arenaField,
        preExistingPtr,
        arenaWrites,
        runFrame: () => {
          stepFallenSliceFrame113c(wrappedWorld, [])
        },
      }
    }

    // 1. Normal completion: sets tmp arena (0x7e1ff000) then restores pGame+0x1d28 to 0 in finally
    const normalCase = setupQueuedInteract(false, false)
    expect(() => normalCase.runFrame()).not.toThrow()
    expect(normalCase.arenaWrites).toEqual([0x7e1ff000, 0])
    expect(normalCase.bridge.m.u32(normalCase.arenaField) >>> 0).toBe(0)

    // 2. Thrown error mid-interact: finally STILL restores pGame+0x1d28 back to 0
    const throwCase = setupQueuedInteract(false, true)
    expect(() => throwCase.runFrame()).toThrow('injected-tmp-arena-interact-fault')
    expect(throwCase.arenaWrites).toEqual([0x7e1ff000, 0])
    expect(throwCase.bridge.m.u32(throwCase.arenaField) >>> 0).toBe(0)

    // 3. Pre-existing non-zero pointer: untouched and preserved across interaction
    const preserveCase = setupQueuedInteract(true, false)
    expect(preserveCase.preExistingPtr).not.toBe(0)
    expect(() => preserveCase.runFrame()).not.toThrow()
    expect(preserveCase.arenaWrites).toEqual([])
    expect(preserveCase.bridge.m.u32(preserveCase.arenaField) >>> 0).toBe(preserveCase.preExistingPtr)
  })

  it('verifies strict { writes: 0, allocs: 0, overlayPages: 0 } invariance on realImg and all 42/42 real booted snapshots', () => {
    // 1a. d2game-datatbls-113c.img.gz on SparseMemory113c
    const realImg = loadRealDatatblsImage()
    {
      const imgSpy = makeCountingSpy(realImg)
      hydratePhase2dBinTablesIntoMemory113c(imgSpy.spy)
      hydratePhase2dStaticTablesAndBss113c(imgSpy.spy)
      ensureObjectsTxtTable113c(imgSpy.spy)
      expect(imgSpy.getCounts()).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }

    // 1b. d2game-datatbls-113c.img.gz on CopyOnWritePageMemory113c (non-faulting zero-page memory)
    {
      const cowImg = new CopyOnWritePageMemory113c()
      cowImg.loadBaseImageFile(DATATBLS_IMG_PATH)
      const imgSpy = makeCountingSpy(cowImg)
      hydratePhase2dBinTablesIntoMemory113c(imgSpy.spy)
      hydratePhase2dStaticTablesAndBss113c(imgSpy.spy)
      ensureObjectsTxtTable113c(imgSpy.spy)
      expect(imgSpy.getCounts()).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }

    // 2. All 42/42 real booted snapshots across tests/fixtures/oracle/** (both Sparse & CoW)
    const snapFiles = collectAllOracleSnapshots()
    expect(snapFiles.length).toBe(42)

    const cowSnap = new CopyOnWritePageMemory113c()
    cowSnap.loadBaseImageFile(DATATBLS_IMG_PATH)
    for (const snapPath of snapFiles) {
      const snap = loadSnapshotFile113c(snapPath)
      const booted = loadHydratedSnapshotMemory113c(snap)
      const { spy, getCounts } = makeCountingSpy(booted.m)
      hydratePhase2dBinTablesIntoMemory113c(spy)
      hydratePhase2dStaticTablesAndBss113c(spy)
      ensureObjectsTxtTable113c(spy)
      expect(getCounts(), `${snapPath} (Sparse)`).toEqual({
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
      const cowSpy = makeCountingSpy(cowSnap)
      hydratePhase2dBinTablesIntoMemory113c(cowSpy.spy)
      hydratePhase2dStaticTablesAndBss113c(cowSpy.spy)
      ensureObjectsTxtTable113c(cowSpy.spy)
      expect(cowSpy.getCounts(), `${snapPath} (CoW)`).toEqual({
        writes: 0,
        allocs: 0,
        overlayPages: 0,
      })
    }
  }, 60_000)

  it('hydrates all 7 .bin tables + 10 PE static tables + 10 .bss ranges + 2 time IATs with 0 byte diffs, idempotency, stub upgrade, and sentinel protection', () => {
    const realImg = loadRealDatatblsImage()

    // 1. Fresh SparseMemory113c parity & idempotency
    const fresh = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(fresh)
    hydratePhase2dStaticTablesAndBss113c(fresh)

    const binChecks: ReadonlyArray<{
      readonly name: string
      readonly ptrVa: number
      readonly cntVa: number
      readonly count: number
      readonly stride: number
      readonly sha16: string
    }> = [
      {
        name: 'CubeMain.bin',
        ptrVa: CUBEMAIN_TXT_PTR_VA_113C,
        cntVa: CUBEMAIN_TXT_COUNT_VA_113C,
        count: CUBEMAIN_TXT_COUNT_113C,
        stride: CUBEMAIN_TXT_STRIDE_113C,
        sha16: '91c71ab7087db93a',
      },
      {
        name: 'Npc.bin',
        ptrVa: NPC_TXT_PTR_VA_113C,
        cntVa: NPC_TXT_COUNT_VA_113C,
        count: NPC_TXT_COUNT_113C,
        stride: NPC_TXT_STRIDE_113C,
        sha16: 'c2c50836270b6e82',
      },
      {
        name: 'Objects.bin',
        ptrVa: OBJECTS_TXT_PTR_VA_113C,
        cntVa: OBJECTS_TXT_COUNT_VA_113C,
        count: OBJECTS_TXT_COUNT_113C,
        stride: OBJECTS_TXT_STRIDE_113C,
        sha16: '2812f9c706223e2c',
      },
      {
        name: 'Hireling.bin',
        ptrVa: HIRELING_TXT_PTR_VA_113C,
        cntVa: HIRELING_TXT_COUNT_VA_113C,
        count: HIRELING_TXT_COUNT_113C,
        stride: HIRELING_TXT_STRIDE_113C,
        sha16: '08bd1ae70ada103b',
      },
      {
        name: 'Shrines.bin',
        ptrVa: SHRINES_TXT_PTR_VA_113C,
        cntVa: SHRINES_TXT_COUNT_VA_113C,
        count: SHRINES_TXT_COUNT_113C,
        stride: SHRINES_TXT_STRIDE_113C,
        sha16: '849add8054fe4351',
      },
      {
        name: 'ObjGroup.bin',
        ptrVa: OBJGROUP_TXT_PTR_VA_113C,
        cntVa: OBJGROUP_TXT_COUNT_VA_113C,
        count: OBJGROUP_TXT_COUNT_113C,
        stride: OBJGROUP_TXT_STRIDE_113C,
        sha16: 'ee677d468c23911f',
      },
      {
        name: 'CharTemplate.bin',
        ptrVa: CHARTEMPLATE_TXT_PTR_VA_113C,
        cntVa: CHARTEMPLATE_TXT_COUNT_VA_113C,
        count: CHARTEMPLATE_TXT_COUNT_113C,
        stride: CHARTEMPLATE_TXT_STRIDE_113C,
        sha16: '1ea6a791f68053a9',
      },
    ]

    for (const c of binChecks) {
      const fPtr = fresh.u32(c.ptrVa) >>> 0
      const fCnt = fresh.u32(c.cntVa) >>> 0
      const rPtr = realImg.u32(c.ptrVa) >>> 0
      const rCnt = realImg.u32(c.cntVa) >>> 0
      expect(fCnt, c.name).toBe(c.count)
      expect(rCnt, c.name).toBe(c.count)
      const fBytes = readBytes(fresh, fPtr, c.count * c.stride)
      const rBytes = readBytes(realImg, rPtr, c.count * c.stride)
      expect(sha256Prefix16(fBytes), c.name).toBe(c.sha16)
      expect(Buffer.compare(fBytes, rBytes), c.name).toBe(0)
    }

    // Key Objects.bin bOperateFn (+0x1B3) spot checks
    const pObjs = fresh.u32(OBJECTS_TXT_PTR_VA_113C) >>> 0
    expect(fresh.u8((pObjs + 267 * 0x1c0 + 0x1b3) >>> 0)).toBe(32) // Stash
    expect(fresh.u8((pObjs + 119 * 0x1c0 + 0x1b3) >>> 0)).toBe(23) // Waypoint
    expect(fresh.u8((pObjs + 59 * 0x1c0 + 0x1b3) >>> 0)).toBe(15) // Town Portal
    expect(fresh.u8((pObjs + 5 * 0x1c0 + 0x1b3) >>> 0)).toBe(4) // Chest

    // All 10 PE static tables: 0 byte diffs vs D2Game.dll PE (and realImg for quest speech lower)
    const peChecks: ReadonlyArray<readonly [string, number, number]> = [
      ['gItemSpellTable', D2GAME_ITEM_SPELL_TABLE_VA_113C, D2GAME_ITEM_SPELL_TABLE_SIZE_113C],
      ['gObjOperateTable', D2GAME_OBJ_OPERATE_TABLE_VA_113C, D2GAME_OBJ_OPERATE_TABLE_SIZE_113C],
      ['gNpcStaticFlags', D2GAME_NPC_STATIC_FLAGS_VA_113C, D2GAME_NPC_STATIC_FLAGS_SIZE_113C],
      ['gObjTrapTable', D2GAME_OBJ_TRAP_TABLE_VA_113C, D2GAME_OBJ_TRAP_TABLE_SIZE_113C],
      ['gShrineRdataTable', D2GAME_SHRINE_RDATA_TABLE_VA_113C, D2GAME_SHRINE_RDATA_TABLE_SIZE_113C],
      ['gShrineEffectTable', D2GAME_SHRINE_EFFECT_TABLE_VA_113C, D2GAME_SHRINE_EFFECT_TABLE_SIZE_113C],
      ['gActChestLevelRange', D2GAME_ACT_CHEST_LEVEL_RANGE_VA_113C, D2GAME_ACT_CHEST_LEVEL_RANGE_SIZE_113C],
      ['gActNpcIntroIds', D2GAME_ACT_NPC_INTRO_IDS_VA_113C, D2GAME_ACT_NPC_INTRO_IDS_SIZE_113C],
      ['gQuestNpcSpeechData', D2GAME_QUEST_NPC_SPEECH_DATA_VA_113C, D2GAME_QUEST_NPC_SPEECH_DATA_SIZE_113C],
      [
        'gQuestNpcSpeechDataLower',
        D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_VA_113C,
        D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_SIZE_113C,
      ],
    ]
    for (const [name, va, len] of peChecks) {
      const fBytes = readBytes(fresh, va, len)
      const peBytes = readPeSectionVa(D2GAME_DLL_PATH, va, len)
      expect(Buffer.compare(fBytes, peBytes), name).toBe(0)
      const imgBytes = readBytes(realImg, va, len)
      expect(Buffer.compare(fBytes, imgBytes), `${name} vs realImg`).toBe(0)
    }
    expect(
      sha256Prefix16(
        readBytes(fresh, D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_VA_113C, D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_SIZE_113C),
      ),
    ).toBe('8949c35cd8f61bd0')

    // 10 .bss ranges (every single dword in 128-dw & 512-dw arrays!) + 2 time IATs loaded and sentinels strictly UNLOADED
    for (const va of [
      0x6fd31c00, 0x6fd31c08, 0x6fd31c14, 0x6fd31c18, 0x6fd31c24, 0x6fd31c38, 0x6fd31f98,
      0x6fdf1478,
    ]) {
      expect(hasLoadedU32_113c(fresh, va), `0x${va.toString(16)}`).toBe(true)
    }
    for (let va = 0x6fd31fa0; va < 0x6fd321a0; va = (va + 4) >>> 0) {
      expect(hasLoadedU32_113c(fresh, va), `0x${va.toString(16)}`).toBe(true)
    }
    for (let va = 0x6fd303b8; va < 0x6fd30bb8; va = (va + 4) >>> 0) {
      expect(hasLoadedU32_113c(fresh, va), `0x${va.toString(16)}`).toBe(true)
    }
    expect(fresh.u32(D2COMMON_TIME_IAT_1_VA_113C)).toBe(D2COMMON_TIME_IAT_SENTINEL_113C)
    expect(fresh.u32(D2COMMON_TIME_IAT_2_VA_113C)).toBe(D2COMMON_TIME_IAT_SENTINEL_113C)
    expect(hasLoadedU32_113c(fresh, 0x6fdd908c)).toBe(false)
    expect(hasLoadedU32_113c(fresh, 0x6fde3d00)).toBe(false)

    // 2. Idempotency: 2nd call performs strictly 0 writes and 0 allocs
    const idemSpy = makeCountingSpy(fresh)
    hydratePhase2dBinTablesIntoMemory113c(idemSpy.spy)
    hydratePhase2dStaticTablesAndBss113c(idemSpy.spy)
    ensureObjectsTxtTable113c(idemSpy.spy)
    expect(idemSpy.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })

    // 3. .bss guard preserves pre-existing non-zero values
    fresh.setU32(0x6fd31c14, 1)
    fresh.setU32(0x6fd31fa0, 0x12345678)
    hydratePhase2dStaticTablesAndBss113c(fresh)
    expect(fresh.u32(0x6fd31c14)).toBe(1)
    expect(fresh.u32(0x6fd31fa0)).toBe(0x12345678)

    // 4. Sparse 7-field Objects.bin stub auto-upgrades cleanly
    const stubMem = new SparseMemory113c()
    const pStub = stubMem.alloc(573 * 0x1c0) >>> 0
    stubMem.setU32(OBJECTS_TXT_PTR_VA_113C, pStub)
    stubMem.setU32(OBJECTS_TXT_COUNT_VA_113C, 573)
    expect(stubMem.u8((pStub + 267 * 0x1c0 + 0x1b3) >>> 0)).toBe(0)
    const pUpgraded = ensureObjectsTxtTable113c(stubMem)
    expect(pUpgraded).not.toBe(pStub)
    expect(stubMem.u8((pUpgraded + 267 * 0x1c0 + 0x1b3) >>> 0)).toBe(32)

    // 5. Fresh D2gsKernelBridge113c boot structs, seed preservation, 0x68 class override, EVENT 3 count=1 & sentinel protection
    const bridge = new D2gsKernelBridge113c({ areaId: 1, spawnX: 5560, spawnY: 5920, initSeed: 0x12345678 })
    // Pin pGame+0xD0..+0xD4 preservation around OBJRGN_AllocObjectControl_6FC2B9A0_113c (exact 2 LCG rolls post-boot)
    const refSeed = seedInit(0x12345678, 0x29a)
    seedNext(refSeed)
    seedNext(refSeed)
    expect(bridge.m.u32((bridge.pGame + 0xd0) >>> 0) >>> 0).toBe(refSeed.lo)
    expect(bridge.m.u32((bridge.pGame + 0xd4) >>> 0) >>> 0).toBe(refSeed.hi)

    const { pPlayer: pBootPlr, pClient } = bootFreshPlayer(bridge, 1, 1, 'BootSorc')
    expect(bridge.m.u8((pClient + 0x08) >>> 0)).toBe(1)
    expect(bridge.m.u32((bridge.pGame + 0x10f0) >>> 0)).not.toBe(0)
    expect(hasLoadedU32_113c(bridge.m, 0x6fdd908c)).toBe(false)
    expect(hasLoadedU32_113c(bridge.m, 0x6fde3d00)).toBe(false)
    // Exact 1 EVENT 3 regen node on fresh player boot (never 0, never double-scheduled 2!)
    expect(countUnitEventsByType(bridge.m, pBootPlr, 3)).toBe(1)

    // 0x68 logon class override updates pClient+0x08 even when defaultCharClass differs (0 -> 1)
    const overrideHandle = bridge.registerHeadlessClient(2, {
      defaultCharName: 'OverrideSorc',
      defaultCharClass: 0,
    })
    expect(bridge.m.u8((overrideHandle.pClient + 0x08) >>> 0)).toBe(0)
    bridge.feedC2SPacket(
      2,
      encodeC2sGameLogon({
        gameHash: 0,
        gameToken: 2,
        charClass: 1,
        versionByte: 0x0d,
        charName: 'OverrideSorc',
      }),
    )
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(2)
    expect(bridge.m.u8((overrideHandle.pClient + 0x08) >>> 0)).toBe(1)

    const stash = bridge.spawnObjectInRoom({ classId: 267, x: 5562, y: 5920 })
    const pObjData = bridge.m.get(stash.pObject, D2UnitStrc.pUnitData) >>> 0
    expect(bridge.m.u32(pObjData) >>> 0).toBe(DATATBLS_GetObjectsTxtRecord113c(bridge.m, 267) >>> 0)

    const akara = bridge.createKernelMonsterInRoom({ classId: 148, x: 5564, y: 5920 })
    const pAkaraSlot = D2GAME_ARENA_FindPlayerSlotByUnit113c(bridge.m, SCRATCH_OUT_VA, bridge.pGame, 148) >>> 0
    expect(pAkaraSlot).not.toBe(0)
    const pAkaraInv = bridge.m.u32((pAkaraSlot + 0x04) >>> 0) >>> 0
    expect(pAkaraInv).not.toBe(0)
    expect(bridge.m.u32((akara.pMonster + 0x60) >>> 0) >>> 0).toBe(pAkaraInv)
  })

  it('proves Feature 9 end-to-end on fresh bridge (JM sync cleanup, 0x20 isc + 0x27 Identify, 0x22=3, 0x24/0x63 belt shift, 0x60 swap + 0x6FCF9470, 0x26 hp1/mp1 250f regen + expiry, merc shift-potion)', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 1,
      spawnX: 5560,
      spawnY: 5920,
      expansion: true,
      initialPlayerStats: {
        0: 100, // STR
        1: 100, // ENE
        2: 100, // DEX
        3: 100, // VIT
        6: 10 << 8,
        7: 100 << 8,
        8: 5 << 8,
        9: 100 << 8,
        12: 20,
      },
    })
    const { pPlayer, pClient, pInv } = bootFreshPlayer(bridge, 1, 1, 'Feat9Sorc')

    // Enable 0x6FCF9470 fpStatChanged on this kernel-only player to verify stat 107/97 skill creation
    const pStatListEx = bridge.m.get(pPlayer, D2UnitStrc.pStatListEx) >>> 0
    bridge.m.setU32((pStatListEx + 0x5c) >>> 0, 0x6fcf9470)

    // Load items via 0x6FC74810:
    // - compact isc (Identify Scroll)
    // - non-compact ibk (Identify Tome WITHOUT explicit tomeData -> default tomeData=1!)
    // - unidentified magic ring
    // - plated belt (hbl, 4 rows) + hp1 in belt slot 0 + hp1 in belt slot 4 + mp1 in belt slot 1 + hp1 in inv
    // - weapon-swap short sword on alt slot 11 with +15 STR + +2 Teleport (oskill 97) + +3 Fireball (stat 107)
    loadItemsViaJm6FC74810(bridge, pPlayer, [
      makeItemData('isc', { compact: true, gridX: 0, gridY: 0, storagePage: 1 }),
      makeItemData('ibk', { compact: false, gridX: 1, gridY: 0, storagePage: 1, quantity: 3 }),
      makeItemData('rin', {
        quality: 4,
        identified: false,
        magicPrefixId: 1,
        gridX: 2,
        gridY: 0,
        storagePage: 1,
      }),
      makeItemData('rin', {
        quality: 4,
        identified: false,
        magicPrefixId: 1,
        gridX: 3,
        gridY: 0,
        storagePage: 1,
      }),
      makeItemData('hbl', { location: 1, equippedSlot: 8, storagePage: 0, quality: 2 }),
      makeItemData('hp1', { compact: true, location: 2, gridX: 0, gridY: 0, storagePage: 0 }),
      makeItemData('hp1', { compact: true, location: 2, gridX: 4, gridY: 0, storagePage: 0 }),
      makeItemData('mp1', { compact: true, location: 2, gridX: 1, gridY: 0, storagePage: 0 }),
      makeItemData('hp1', { compact: true, location: 0, gridX: 4, gridY: 0, storagePage: 1 }),
      makeItemData('ssd', {
        location: 1,
        equippedSlot: 11,
        storagePage: 0,
        quality: 4,
        magicPrefixId: 1,
        stats: [
          { statId: 0, param: 0, value: 15 },
          { statId: 97, param: 54, value: 2 },
          { statId: 107, param: 47, value: 3 },
        ],
      }),
    ])

    // 1. Verify 0x6FCBBB10 -> stepFrame() end-of-frame cleanup (pFirstNode === 0 & ZERO frame-2 re-broadcast!)
    ITEMS_BroadcastUnitInventoryCommandFlags_6FCBBB10_113c(bridge.m, 0, bridge.pGame, pPlayer, pClient)
    bridge.stepFrame()
    const frame1ItemPkts = bridge.drainUncompressedS2CPackets(1).filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
    expect(frame1ItemPkts.length).toBeGreaterThan(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pInv)).toBe(0)

    bridge.stepFrame()
    const frame2ItemPkts = bridge.drainUncompressedS2CPackets(1).filter((p) => p.opcode === 0x9c || p.opcode === 0x9d)
    expect(frame2ItemPkts.length).toBe(0)

    // 2. Save roundtrip via 0x6FC737D0
    const saveLen = PLAYERSAVE_WriteInventoryAndCursorItems_6FC737D0_113c(
      bridge.m,
      SCRATCH_JM_VA,
      pInv,
      0,
      0,
      4096,
    )
    expect(saveLen).toBeGreaterThan(20)
    const parsedSave = readItemListSection(readBytes(bridge.m, SCRATCH_JM_VA, saveLen), 0, ITEM_TABLES)
    expect(parsedSave.items.length).toBe(10)

    // 3. E1 Defect #5: compact isc & non-compact ibk both have wMagicSuffix[0] === 1 (Identify),
    //    and C2S 0x20 + C2S 0x27 identifies both rings cleanly with ZERO 0x7C failure!
    const pIsc = findPlayerInvItemByCode(bridge, pPlayer, 'isc ')
    const pIbk = findPlayerInvItemByCode(bridge, pPlayer, 'ibk ')
    const pRin1 = findPlayerInvItemByCode(bridge, pPlayer, 'rin ', (p) => ITEMS_CheckCommandFlags113c(bridge.m, p, 0x10) === 0)
    expect(pIsc).not.toBe(0)
    expect(pIbk).not.toBe(0)
    expect(pRin1).not.toBe(0)
    expect(ITEMS_GetMagicSuffix113c(bridge.m, pIsc, 0)).toBe(1)
    expect(ITEMS_GetMagicSuffix113c(bridge.m, pIbk, 0)).toBe(1)

    const iscId = bridge.m.get(pIsc, D2UnitStrc.dwUnitId) >>> 0
    const ibkId = bridge.m.get(pIbk, D2UnitStrc.dwUnitId) >>> 0
    const rin1Id = bridge.m.get(pRin1, D2UnitStrc.dwUnitId) >>> 0
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt20(iscId, 5560, 5920))).toBe(0)
    bridge.stepFrame()
    const pkts20 = bridge.drainUncompressedS2CPackets(1)
    expect(pkts20.some((p) => p.opcode === 0x3f)).toBe(true)
    expect(pkts20.some((p) => p.opcode === 0x7c)).toBe(false)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt27(rin1Id, iscId))).toBe(0)
    bridge.stepFrame()
    const pkts27 = bridge.drainUncompressedS2CPackets(1)
    expect(pkts27.some((p) => p.opcode === 0x7c)).toBe(false)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pRin1, 0x10)).not.toBe(0)

    // Also identify 2nd ring with ibk (non-compact tome)
    const pRin2 = findPlayerInvItemByCode(bridge, pPlayer, 'rin ', (p) => ITEMS_CheckCommandFlags113c(bridge.m, p, 0x10) === 0)
    expect(pRin2).not.toBe(0)
    const rin2Id = bridge.m.get(pRin2, D2UnitStrc.dwUnitId) >>> 0
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt20(ibkId, 5560, 5920))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt27(rin2Id, ibkId))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pRin2, 0x10)).not.toBe(0)

    // 4. C2S 0x22 unimplemented 1.13c stub ALWAYS returns 3
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt22(rin1Id))).toBe(3)

    // 5. C2S 0x63 shift-move inv hp1 to belt & C2S 0x24 remove belt slot 0 -> shifts slot 4 down to 0
    const pInvHp = findPlayerInvItemByCode(bridge, pPlayer, 'hp1 ', (p) => bridge.m.get(p, D2UnitStrc.dwAnimMode) === 0)
    expect(pInvHp).not.toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt63(bridge.m.get(pInvHp, D2UnitStrc.dwUnitId) >>> 0))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(bridge.m.get(pInvHp, D2UnitStrc.dwAnimMode)).toBe(2)

    const pBelt0 = findPlayerInvItemByCode(
      bridge,
      pPlayer,
      'hp1 ',
      (p) => bridge.m.get(p, D2UnitStrc.dwAnimMode) === 2 && bridge.m.u32((bridge.m.get(p, D2UnitStrc.pPath) + 0x0c) >>> 0) === 0,
    )
    const pBelt4 = findPlayerInvItemByCode(
      bridge,
      pPlayer,
      'hp1 ',
      (p) => bridge.m.get(p, D2UnitStrc.dwAnimMode) === 2 && bridge.m.u32((bridge.m.get(p, D2UnitStrc.pPath) + 0x0c) >>> 0) === 4,
    )
    expect(pBelt0).not.toBe(0)
    expect(pBelt4).not.toBe(0)
    const belt0Id = bridge.m.get(pBelt0, D2UnitStrc.dwUnitId) >>> 0
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt24(belt0Id))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(bridge.m.u32((bridge.m.get(pBelt4, D2UnitStrc.pPath) + 0x0c) >>> 0)).toBe(0)
    // Drop cursor potion so cursor is empty before Step 7 `0x26` belt-drink (real 1.13c `0x6FCF8BA0`
    // rejects belt potion use while cursor is occupied).
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt17(belt0Id))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)

    // 6. C2S 0x60 weapon swap + 0x6FCF9470 skill-node sync
    expect(bridge.m.u8((pClient + 0x45c) >>> 0)).toBe(0)
    const strBeforeSwap = STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, new Uint8Array([0x60]))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(bridge.m.u8((pClient + 0x45c) >>> 0)).toBe(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0, 0)).toBe(strBeforeSwap + 15)
    const pTeleSk = SKILLS_GetSkillById113c(bridge.m, pPlayer, 54, -1)
    const pFbSk = SKILLS_GetSkillById113c(bridge.m, pPlayer, 47, -1)
    expect(pTeleSk).not.toBe(0)
    expect(pFbSk).not.toBe(0)
    expect(SKILLS_GetSkillLevel113c(bridge.m, pPlayer, pTeleSk, 1)).toBe(2)
    expect(SKILLS_GetSkillLevel113c(bridge.m, pPlayer, pFbSk, 1)).toBe(3)
    expect(dispatchKernelC2S(bridge, pPlayer, new Uint8Array([0x60]))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(bridge.m.u8((pClient + 0x45c) >>> 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0, 0)).toBe(strBeforeSwap)

    // 7. C2S 0x26 belt hp1 & mp1 -> 250-frame EVENT 3 regen + 0x6FCBF7A0 clean expiry
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 6, 5 << 8, 0)
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 8, 2 << 8, 0)
    const hpId = bridge.m.get(pBelt4, D2UnitStrc.dwUnitId) >>> 0
    const pMpBelt = findPlayerInvItemByCode(bridge, pPlayer, 'mp1 ', (p) => bridge.m.get(p, D2UnitStrc.dwAnimMode) === 2)
    expect(pMpBelt).not.toBe(0)
    const mpId = bridge.m.get(pMpBelt, D2UnitStrc.dwUnitId) >>> 0
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt26(hpId, 0))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt26(mpId, 0))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0x4a, 0)).toBeGreaterThan(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0x1a, 0)).toBeGreaterThan(0)
    for (let f = 0; f < 250; f++) {
      bridge.stepFrame()
    }
    bridge.drainUncompressedS2CPackets(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 6, 0) >> 8).toBeGreaterThan(25)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 8, 0) >> 8).toBeGreaterThan(20)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0x4a, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 0x1a, 0)).toBe(0)

    // 8. C2S 0x26 bShiftMerc=1 -> feeds belt hp1 directly to player's hired mercenary!
    const merc = bridge.createKernelMonsterInRoom({ classId: 271, x: 5562, y: 5920, hp: 20, maxHp: 200 })
    const pPlrData = bridge.m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
    const pPetBase = bridge.m.u32(bridge.m.u32((pPlrData + 0x44) >>> 0) >>> 0) >>> 0
    const pMercNode = bridge.m.alloc(0x20) >>> 0
    bridge.m.setU8(pMercNode, 0)
    bridge.m.setU32((pMercNode + 0x04) >>> 0, merc.unitId >>> 0)
    bridge.m.setU32((pPetBase + 0x54) >>> 0, pMercNode)

    const pMercPot = findPlayerInvItemByCode(bridge, pPlayer, 'hp1 ', (p) => bridge.m.get(p, D2UnitStrc.dwAnimMode) === 2)
    expect(pMercPot).not.toBe(0)
    const mercHpBefore = STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 6, 0) >> 8
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt26(bridge.m.get(pMercPot, D2UnitStrc.dwUnitId) >>> 0, 1))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 0x4a, 0)).toBeGreaterThan(0)
    for (let f = 0; f < 100; f++) {
      bridge.stepFrame()
    }
    bridge.drainUncompressedS2CPackets(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 6, 0) >> 8).toBeGreaterThan(mercHpBefore)
  })

  it('proves Feature 10 end-to-end on fresh bridge (Akara Trade/Buy/Sell, Gheed Gamble 14x 0x9C + 0x32 Buy, Charsi Single/All/Partial Repair, Cain 265 Paid/Free + 146 reject)', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 1,
      spawnX: 5560,
      spawnY: 5920,
      expansion: true,
      initialPlayerStats: {
        6: 10 << 8,
        7: 200 << 8,
        12: 20,
        14: 100000,
        15: 0,
      },
    })
    const { pPlayer, pInv } = bootFreshPlayer(bridge, 1, 1, 'Feat10Sorc')

    // 1. Akara (148): 0x13 -> 0x2F heal -> 0x38 Trade(1) -> 0x32 Buy -> 0x33 Sell -> 0x30 Cancel
    const akara = bridge.createKernelMonsterInRoom({ classId: 148, x: 5563, y: 5920 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(1, akara.unitId))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt2F(1, akara.unitId))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 6, 0) >> 8).toBe(200)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt38(1, akara.unitId))).toBe(0)
    // E2 Defect D6 proof (IMMEDIATELY after 0x38 and BEFORE stepFrame() wipes update nodes!):
    // shop item GUIDs MUST be queued on pAkara->pInventory->pFirstNode, NEVER on pPlayer->pInventory!
    const pAkaraInv = bridge.m.u32((akara.pMonster + 0x60) >>> 0) >>> 0
    expect(pAkaraInv).not.toBe(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pInv)).toBe(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pAkaraInv)).not.toBe(0)
    bridge.stepFrame()
    const tradePkts = bridge.drainUncompressedS2CPackets(1)
    const shop9c = tradePkts.filter((p) => p.opcode === 0x9c)
    expect(shop9c.length).toBeGreaterThan(10)
    // After stepFrame(), both player and vendor update node lists are cleanly freed.
    expect(INVENTORY_GetFirstNode113c(bridge.m, pInv)).toBe(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pAkaraInv)).toBe(0)

    // Pick a cheap 1x1 misc/potion or small item from Akara's inventory to buy & sell back
    let pBuyItem = INVENTORY_GetFirstItem113c(bridge.m, pAkaraInv) >>> 0
    let chosenItemId = 0
    while (pBuyItem !== 0) {
      const code = ITEMS_GetBaseCode113c(bridge.m, pBuyItem) >>> 0
      if (code === 0x20637374 || code === 0x20637369 || code === 0x20317068 || code === 0x20327068) {
        chosenItemId = bridge.m.get(pBuyItem, D2UnitStrc.dwUnitId) >>> 0
        break
      }
      pBuyItem = INVENTORY_GetNextItem113c(bridge.m, pBuyItem) >>> 0
    }
    if (chosenItemId === 0) {
      pBuyItem = INVENTORY_GetFirstItem113c(bridge.m, pAkaraInv) >>> 0
      chosenItemId = bridge.m.get(pBuyItem, D2UnitStrc.dwUnitId) >>> 0
    }
    const goldBeforeBuy = STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt32(akara.unitId, chosenItemId, 0, 0))).toBe(0)
    bridge.stepFrame()
    const buyPkts = bridge.drainUncompressedS2CPackets(1)
    const buy2a = buyPkts.find((p) => p.opcode === 0x2a)
    expect(buy2a).toBeDefined()
    expect(buy2a!.bytes[1]).toBe(4) // txType=4 buyOk
    expect(buy2a!.bytes[2]).toBe(0) // result=0 ok
    const goldAfterBuy = STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)
    expect(goldAfterBuy).toBeLessThan(goldBeforeBuy)

    // Sell bought item back to Akara
    const pBought = INVENTORY_GetFirstItem113c(bridge.m, pInv) >>> 0
    expect(pBought).not.toBe(0)
    const boughtId = bridge.m.get(pBought, D2UnitStrc.dwUnitId) >>> 0
    const boughtMode = bridge.m.get(pBought, D2UnitStrc.dwAnimMode) & 0xffff
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt33(akara.unitId, boughtId, boughtMode, 0))).toBe(0)
    bridge.stepFrame()
    const sellPkts = bridge.drainUncompressedS2CPackets(1)
    const sell2a = sellPkts.find((p) => p.opcode === 0x2a)
    expect(sell2a).toBeDefined()
    expect(sell2a!.bytes[1]).toBe(3) // txType=3 sellOk
    expect(sell2a!.bytes[2]).toBe(1) // result=1 ok
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBeGreaterThan(goldAfterBuy)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt30(1, akara.unitId))).toBe(0)

    // 2. Gheed (147): 0x13 -> 0x2F -> 0x38 Gamble(2) -> stepFrame() emits 14x 0x9C (D6 fix!) -> 0x32 (dwBufferType=2) Buy!
    const gheed = bridge.createKernelMonsterInRoom({ classId: 147, x: 5565, y: 5920 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(1, gheed.unitId))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt2F(1, gheed.unitId))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt38(2, gheed.unitId))).toBe(0)
    // E2 Defect D6 proof for Gamble branch (BEFORE stepFrame()): nodes on pGheed->pInventory, NOT pPlayer!
    const pGheedInv = bridge.m.u32((gheed.pMonster + 0x60) >>> 0) >>> 0
    expect(pGheedInv).not.toBe(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pInv)).toBe(0)
    expect(INVENTORY_GetFirstNode113c(bridge.m, pGheedInv)).not.toBe(0)
    bridge.stepFrame()
    const gamblePkts = bridge.drainUncompressedS2CPackets(1)
    const gamble9c = gamblePkts.filter((p) => p.opcode === 0x9c)
    expect(gamble9c.length).toBe(14)
    const firstGambleItem = decodeD2gsItemPacket(gamble9c[0]!.bytes, ITEM_TABLES)
    expect(firstGambleItem).not.toBeNull()
    const goldBeforeGamble = STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt32(gheed.unitId, firstGambleItem!.itemId, 2, 0))).toBe(0)
    bridge.stepFrame()
    const gBuyPkts = bridge.drainUncompressedS2CPackets(1)
    const gBuy2a = gBuyPkts.find((p) => p.opcode === 0x2a)
    expect(gBuy2a).toBeDefined()
    expect(gBuy2a!.bytes[1]).toBe(4)
    expect(gBuy2a!.bytes[2]).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBeLessThan(goldBeforeGamble)
    // Authentic 1.13c gamble buy stores the bought item GUID at `pPlayerData+0x6C` so client `C2S 0x37`
    // (`0x6FCEEFE0` -> `0x6FCDDA90`) reveals/identifies the gambled item.
    const pGambled = INVENTORY_GetFirstItem113c(bridge.m, pInv) >>> 0
    expect(pGambled).not.toBe(0)
    const gambledGuid = bridge.m.get(pGambled, D2UnitStrc.dwUnitId) >>> 0
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pGambled, 0x10)).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt37(gambledGuid))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pGambled, 0x10)).not.toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt30(1, gheed.unitId))).toBe(0)

    // 3. Charsi (154): Single Repair, Repair-All (0x80000000), and Low-Gold Partial Durability Repair
    loadItemsViaJm6FC74810(bridge, pPlayer, [
      makeItemData('qui', {
        location: 1,
        equippedSlot: 3,
        storagePage: 0,
        quality: 2,
        durability: 2,
        maxDurability: 20,
      }),
      makeItemData('ssd', {
        location: 0,
        gridX: 0,
        gridY: 0,
        storagePage: 1,
        quality: 2,
        durability: 10,
        maxDurability: 24,
      }),
      makeItemData('9bs', {
        location: 0,
        gridX: 2,
        gridY: 0,
        storagePage: 1,
        quality: 4,
        magicPrefixId: 1,
        durability: 1,
        maxDurability: 32,
      }),
    ])
    const pQui = findPlayerInvItemByCode(bridge, pPlayer, 'qui ')
    const pSsd = findPlayerInvItemByCode(bridge, pPlayer, 'ssd ')
    const p9bs = findPlayerInvItemByCode(bridge, pPlayer, '9bs ')
    expect(pQui).not.toBe(0)
    expect(pSsd).not.toBe(0)
    expect(p9bs).not.toBe(0)

    const charsi = bridge.createKernelMonsterInRoom({ classId: 154, x: 5563, y: 5922 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(1, charsi.unitId))).toBe(0)

    // 3a. Single repair
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 14, 50000, 0)
    expect(
      dispatchKernelC2S(bridge, pPlayer, mkPkt35(charsi.unitId, bridge.m.get(pSsd, D2UnitStrc.dwUnitId) >>> 0, 0, 0)),
    ).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pSsd, 72, 0)).toBe(24)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBeLessThan(50000)

    // 3b. Repair All (flags = 0x80000000)
    const goldBeforeAll = STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt35(charsi.unitId, 0, 0, 0x80000000))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pQui, 72, 0)).toBe(20)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBeLessThan(goldBeforeAll)

    // 3c. Low-Gold Partial Durability Repair
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 14, 100, 0)
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 15, 0, 0)
    expect(
      dispatchKernelC2S(bridge, pPlayer, mkPkt35(charsi.unitId, bridge.m.get(p9bs, D2UnitStrc.dwUnitId) >>> 0, 0, 0)),
    ).toBe(0)
    const durAfterPartial = STATLIST_GetUnitStat113c(bridge.m, p9bs, 72, 0)
    expect(durAfterPartial).toBeGreaterThan(1)
    expect(durAfterPartial).toBeLessThan(32)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt30(1, charsi.unitId))).toBe(0)

    // 4. Deckard Cain: 265 Paid 100g & Free Q4b0 + Tristram Cain 146 rejected!
    loadItemsViaJm6FC74810(bridge, pPlayer, [
      makeItemData('rin', { quality: 4, identified: false, magicPrefixId: 1, gridX: 4, gridY: 0, storagePage: 1 }),
      makeItemData('amu', { quality: 4, identified: false, magicPrefixId: 1, gridX: 5, gridY: 0, storagePage: 1 }),
    ])
    const pUnidRin = findPlayerInvItemByCode(bridge, pPlayer, 'rin ', (p) => ITEMS_CheckCommandFlags113c(bridge.m, p, 0x10) === 0)
    const pUnidAmu = findPlayerInvItemByCode(bridge, pPlayer, 'amu ', (p) => ITEMS_CheckCommandFlags113c(bridge.m, p, 0x10) === 0)
    expect(pUnidRin).not.toBe(0)
    expect(pUnidAmu).not.toBe(0)

    // 4a. Tristram Cain (146) MUST be silently rejected (`0x6FCDDBB0 -> 0x6FCDDD6E`: no 0x2A, 0 gold charged, items remain unid)
    const badCain = bridge.createKernelMonsterInRoom({ classId: 146, x: 5562, y: 5923 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    STATLIST_SetUnitStat113c(bridge.m, pPlayer, 14, 50000, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(1, badCain.unitId))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt34(badCain.unitId))).toBe(0)
    bridge.stepFrame()
    const badCain2a = bridge.drainUncompressedS2CPackets(1).find((p) => p.opcode === 0x2a)
    expect(badCain2a).toBeUndefined()
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(50000)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pUnidRin, 0x10)).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt30(1, badCain.unitId))).toBe(0)

    // 4b. Town Cain (265): Paid 200g (2 unid items)
    const townCain = bridge.createKernelMonsterInRoom({ classId: 265, x: 5564, y: 5923 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(1, townCain.unitId))).toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt34(townCain.unitId))).toBe(0)
    bridge.stepFrame()
    const paidCain2a = bridge.drainUncompressedS2CPackets(1).find((p) => p.opcode === 0x2a)
    expect(paidCain2a).toBeDefined()
    expect(paidCain2a!.bytes[2]).toBe(3)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(49800)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pUnidRin, 0x10)).not.toBe(0)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pUnidAmu, 0x10)).not.toBe(0)

    // 4c. Town Cain (265): Free when Quest 4 bit 0 set
    loadItemsViaJm6FC74810(bridge, pPlayer, [
      makeItemData('rin', { quality: 4, identified: false, magicPrefixId: 1, gridX: 6, gridY: 0, storagePage: 1 }),
    ])
    const pUnidRinFree = findPlayerInvItemByCode(bridge, pPlayer, 'rin ', (p) => ITEMS_CheckCommandFlags113c(bridge.m, p, 0x10) === 0)
    const pPlrData = bridge.m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
    const pQRec = bridge.m.u32((pPlrData + 0x10) >>> 0) >>> 0
    QUESTRECORD_SetQuestState113c(bridge.m, pQRec, 4, 0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt34(townCain.unitId))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(49800)
    expect(ITEMS_CheckCommandFlags113c(bridge.m, pUnidRinFree, 0x10)).not.toBe(0)
  })

  it('proves Feature 11 end-to-end on fresh bridge (0x28 Stealth/Delirium/Ladder-Spirit, Cube 0x20+0x4F 3xgcr->gfr, Stash 0x13+0x4F, Drop Gold 0x50)', () => {
    const runSocketRuneword = (
      ladder: boolean,
      baseCode: string,
      maxSockets: number,
      runeCodes: readonly string[],
    ): { readonly isRw: boolean; readonly rwId: number | undefined } => {
      const b = new D2gsKernelBridge113c({ areaId: 1, spawnX: 5560, spawnY: 5920, expansion: true, ladder })
      const { pPlayer } = bootFreshPlayer(b, 1, 1, 'RwSorc')
      const items: ItemData[] = [
        makeItemData(baseCode, {
          location: 0,
          gridX: 0,
          gridY: 0,
          storagePage: 1,
          quality: 2,
          ilvl: 45,
          socketed: true,
          totalSockets: maxSockets,
        }),
      ]
      runeCodes.forEach((rc, idx) => {
        items.push(makeItemData(rc, { compact: true, location: 0, gridX: 4 + idx, gridY: 0, storagePage: 1 }))
      })
      loadItemsViaJm6FC74810(b, pPlayer, items)
      const pBase = findPlayerInvItemByCode(b, pPlayer, baseCode)
      expect(pBase).not.toBe(0)
      const baseGuid = b.m.get(pBase, D2UnitStrc.dwUnitId) >>> 0
      b.stepFrame()
      b.drainUncompressedS2CPackets(1)

      let lastRwId: number | undefined
      for (const rc of runeCodes) {
        const pRune = findPlayerInvItemByCode(b, pPlayer, rc)
        expect(pRune).not.toBe(0)
        const runeGuid = b.m.get(pRune, D2UnitStrc.dwUnitId) >>> 0
        expect(dispatchKernelC2S(b, pPlayer, mkPkt19(runeGuid))).toBe(0)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt28(runeGuid, baseGuid))).toBe(0)
        b.stepFrame()
        for (const pkt of b.drainUncompressedS2CPackets(1)) {
          if (pkt.opcode === 0x9c) {
            const dec = decodeD2gsItemPacket(pkt.bytes, ITEM_TABLES)
            if (dec !== null && dec.itemId === baseGuid && dec.runeword && dec.runewordData !== undefined) {
              lastRwId = dec.runewordData & 0xfff
            }
          }
        }
      }
      const isRw = ITEMS_CheckCommandFlags113c(b.m, pBase, 0x04000000) !== 0
      // Also verify via 0x6FC737D0 save stream
      if (isRw && lastRwId === undefined) {
        const pInv = b.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
        const len = PLAYERSAVE_WriteInventoryAndCursorItems_6FC737D0_113c(b.m, SCRATCH_JM_VA, pInv, 0, 0, 4096)
        const parsed = readItemListSection(readBytes(b.m, SCRATCH_JM_VA, len), 0, ITEM_TABLES)
        const savedBase = parsed.items.find((it) => it.code.trim() === baseCode.trim())
        lastRwId = savedBase?.runewordData !== undefined ? (savedBase.runewordData & 0xfff) : undefined
      }
      return { isRw, rwId: lastRwId }
    }

    // 1. Runewords: Stealth (0x509e -> id=0x9e=158 / param=5), Delirium (0x2a9e -> id=0xa9e=2718 / param=2), Ladder Spirit
    const stealth = runSocketRuneword(false, 'lea', 2, ['r07', 'r05'])
    expect(stealth.isRw).toBe(true)
    expect(stealth.rwId).toBe(0x9e)

    const delirium = runSocketRuneword(false, 'crn', 3, ['r20', 'r24', 'r16'])
    expect(delirium.isRw).toBe(true)
    expect(delirium.rwId).toBe(0xa9e)

    const spiritNonLadder = runSocketRuneword(false, 'crs', 4, ['r07', 'r10', 'r09', 'r11'])
    expect(spiritNonLadder.isRw).toBe(false)
    const spiritLadder = runSocketRuneword(true, 'crs', 4, ['r07', 'r10', 'r09', 'r11'])
    expect(spiritLadder.isRw).toBe(true)

    // 2. Horadric Cube (0x20 box -> 0x4F 0x18 3x gcr -> gfr -> 0x4F 0x17) + Stash + Drop Gold
    const bridge = new D2gsKernelBridge113c({
      areaId: 1,
      spawnX: 5560,
      spawnY: 5920,
      expansion: true,
      initialPlayerStats: { 12: 20, 14: 100000, 15: 50000 },
    })
    const { pPlayer } = bootFreshPlayer(bridge, 1, 1, 'Feat11Sorc')
    loadItemsViaJm6FC74810(bridge, pPlayer, [
      makeItemData('box', { compact: true, location: 0, gridX: 0, gridY: 0, storagePage: 1 }),
      makeItemData('gcr', { compact: true, location: 0, gridX: 0, gridY: 0, storagePage: 4 }),
      makeItemData('gcr', { compact: true, location: 0, gridX: 1, gridY: 0, storagePage: 4 }),
      makeItemData('gcr', { compact: true, location: 0, gridX: 2, gridY: 0, storagePage: 4 }),
    ])
    const pBox = findPlayerInvItemByCode(bridge, pPlayer, 'box ')
    expect(pBox).not.toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt20(bridge.m.get(pBox, D2UnitStrc.dwUnitId) >>> 0, 5560, 5920))).toBe(0)
    bridge.stepFrame()
    expect(bridge.drainUncompressedS2CPackets(1).some((p) => p.opcode === 0x77)).toBe(true)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt4F(0x18, 0))).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(findPlayerInvItemByCode(bridge, pPlayer, 'gcr ')).toBe(0)
    expect(findPlayerInvItemByCode(bridge, pPlayer, 'gfr ')).not.toBe(0)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt4F(0x17, 0))).toBe(0)

    // 3. Stash (0x13 #267 -> 0x4F 0x14 Deposit -> 0x4F 0x13 Withdraw -> 0x4F 0x12 Close)
    const stash = bridge.spawnObjectInRoom({ classId: 267, x: 5562, y: 5920 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt13(2, stash.unitId))).toBe(0)
    bridge.stepFrame()
    expect(bridge.drainUncompressedS2CPackets(1).some((p) => p.opcode === 0x77 && p.bytes[1] === 0x10)).toBe(true)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt4F(0x14, 12345))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(87655)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 15, 0)).toBe(62345)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt4F(0x13, 5000))).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(92655)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 15, 0)).toBe(57345)

    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt4F(0x12, 0))).toBe(0)

    // 4. Drop Gold (0x50): valid 777g succeeds + over-balance rejected
    const pPlayerGuid = bridge.m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt50(pPlayerGuid, 777))).toBe(0)
    bridge.stepFrame()
    const goldDropPkts = bridge.drainUncompressedS2CPackets(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(91878)
    expect(goldDropPkts.some((p) => p.opcode === 0x9c)).toBe(true)
    expect(dispatchKernelC2S(bridge, pPlayer, mkPkt50(pPlayerGuid, 999999999))).toBe(3)
    expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 14, 0)).toBe(91878)
  })

  it('proves all 34/34 town NPCs across Acts 1-5, Acts 2-4 Vendor/Healer/Gamble/Repair/Cain flows, and kernel regressions (M9a/M9c/M10b/M12/M15a)', () => {
    installK4QuestReplay113c()
    // 1. All 34/34 town NPCs across Acts 1-5 pass C2S 0x13 -> 0x2F -> 0x30 on fresh bridges
    //    (proving `questNpcSpeechDataLower` 0x6FD1FBE8..0x6FD27237 + `gQuestNpcSpeechData` 0x6FD27E50..0x6FD2DBEF).
    const townActs: ReadonlyArray<{
      readonly areaId: number
      readonly npcs: readonly number[]
    }> = [
      { areaId: 1, npcs: [148, 147, 154, 155, 150, 265] },
      { areaId: 40, npcs: [177, 199, 178, 202, 198, 175, 210, 200, 176, 201, 244] },
      { areaId: 75, npcs: [255, 254, 252, 264, 297, 253, 245] },
      { areaId: 103, npcs: [405, 257, 367, 246] },
      { areaId: 109, npcs: [513, 512, 511, 515, 514, 520] },
    ]
    let checkedNpcs = 0
    for (const actCfg of townActs) {
      const b = new D2gsKernelBridge113c({
        areaId: actCfg.areaId,
        spawnX: 5560,
        spawnY: 5920,
        expansion: true,
        initialPlayerStats: { 6: 50 << 8, 7: 200 << 8, 12: 20, 14: 100000 },
      })
      const { pPlayer } = bootFreshPlayer(b, 1, 1, `Act${actCfg.areaId}Sorc`)
      for (let i = 0; i < actCfg.npcs.length; i++) {
        const classId = actCfg.npcs[i]!
        const npc = b.createKernelMonsterInRoom({ classId, x: 5562 + (i % 4), y: 5920 + Math.floor(i / 4) })
        b.stepFrame()
        b.drainUncompressedS2CPackets(1)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt13(1, npc.unitId)), `0x13 area=${actCfg.areaId} cid=${classId}`).toBe(0)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt2F(1, npc.unitId)), `0x2F area=${actCfg.areaId} cid=${classId}`).toBe(0)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt30(1, npc.unitId)), `0x30 area=${actCfg.areaId} cid=${classId}`).toBe(0)
        checkedNpcs++
      }
    }
    expect(checkedNpcs).toBe(34)

    // 2. Live Acts 2-4 Healer / Gamble / Repair / Cain end-to-end flows on fresh bridges
    const actFlows: ReadonlyArray<{
      readonly areaId: number
      readonly healerIds: readonly number[]
      readonly gamblerId: number
      readonly repairId: number
      readonly cainId: number
    }> = [
      { areaId: 40, healerIds: [176, 178], gamblerId: 199, repairId: 178, cainId: 244 },
      { areaId: 75, healerIds: [255], gamblerId: 254, repairId: 253, cainId: 245 },
      { areaId: 103, healerIds: [405], gamblerId: 405, repairId: 257, cainId: 246 },
    ]
    for (const flow of actFlows) {
      const b = new D2gsKernelBridge113c({
        areaId: flow.areaId,
        spawnX: 5560,
        spawnY: 5920,
        expansion: true,
        initialPlayerStats: { 6: 20 << 8, 7: 200 << 8, 12: 20, 14: 100000 },
      })
      const { pPlayer, pInv } = bootFreshPlayer(b, 1, 1, `Flow${flow.areaId}`)

      // Healers
      for (const hCid of flow.healerIds) {
        STATLIST_SetUnitStat113c(b.m, pPlayer, 6, 15 << 8, 0)
        const healer = b.createKernelMonsterInRoom({ classId: hCid, x: 5562, y: 5920 })
        b.stepFrame()
        b.drainUncompressedS2CPackets(1)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt13(1, healer.unitId))).toBe(0)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt2F(1, healer.unitId))).toBe(0)
        expect(STATLIST_GetUnitStat113c(b.m, pPlayer, 6, 0) >> 8, `heal area=${flow.areaId} cid=${hCid}`).toBe(200)
        expect(dispatchKernelC2S(b, pPlayer, mkPkt30(1, healer.unitId))).toBe(0)
      }

      // Gambler (14x 0x9C + D6 pNpc node ownership before stepFrame)
      const gambler = b.createKernelMonsterInRoom({ classId: flow.gamblerId, x: 5563, y: 5920 })
      b.stepFrame()
      b.drainUncompressedS2CPackets(1)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt13(1, gambler.unitId))).toBe(0)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt2F(1, gambler.unitId))).toBe(0)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt38(2, gambler.unitId))).toBe(0)
      const pGamblerInv = b.m.u32((gambler.pMonster + 0x60) >>> 0) >>> 0
      expect(INVENTORY_GetFirstNode113c(b.m, pInv)).toBe(0)
      expect(INVENTORY_GetFirstNode113c(b.m, pGamblerInv)).not.toBe(0)
      b.stepFrame()
      const gPkts = b.drainUncompressedS2CPackets(1).filter((p) => p.opcode === 0x9c)
      expect(gPkts.length, `gamble area=${flow.areaId} cid=${flow.gamblerId}`).toBe(14)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt30(1, gambler.unitId))).toBe(0)

      // Repair + Cain
      loadItemsViaJm6FC74810(b, pPlayer, [
        makeItemData('ssd', {
          location: 0,
          gridX: 0,
          gridY: 0,
          storagePage: 1,
          quality: 2,
          durability: 5,
          maxDurability: 24,
        }),
        makeItemData('rin', {
          quality: 4,
          identified: false,
          magicPrefixId: 1,
          gridX: 2,
          gridY: 0,
          storagePage: 1,
        }),
      ])
      const pSsd = findPlayerInvItemByCode(b, pPlayer, 'ssd ')
      const pRin = findPlayerInvItemByCode(b, pPlayer, 'rin ', (p) => ITEMS_CheckCommandFlags113c(b.m, p, 0x10) === 0)
      expect(pSsd).not.toBe(0)
      expect(pRin).not.toBe(0)

      const smith = b.createKernelMonsterInRoom({ classId: flow.repairId, x: 5564, y: 5920 })
      b.stepFrame()
      b.drainUncompressedS2CPackets(1)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt13(1, smith.unitId))).toBe(0)
      expect(
        dispatchKernelC2S(b, pPlayer, mkPkt35(smith.unitId, b.m.get(pSsd, D2UnitStrc.dwUnitId) >>> 0, 0, 0)),
      ).toBe(0)
      expect(STATLIST_GetUnitStat113c(b.m, pSsd, 72, 0)).toBe(24)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt30(1, smith.unitId))).toBe(0)

      const cain = b.createKernelMonsterInRoom({ classId: flow.cainId, x: 5565, y: 5920 })
      b.stepFrame()
      b.drainUncompressedS2CPackets(1)
      const goldBeforeCain = STATLIST_GetUnitStat113c(b.m, pPlayer, 14, 0)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt13(1, cain.unitId))).toBe(0)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt34(cain.unitId))).toBe(0)
      b.stepFrame()
      b.drainUncompressedS2CPackets(1)
      expect(ITEMS_CheckCommandFlags113c(b.m, pRin, 0x10)).not.toBe(0)
      expect(STATLIST_GetUnitStat113c(b.m, pPlayer, 14, 0)).toBe(goldBeforeCain - 100)
      expect(dispatchKernelC2S(b, pPlayer, mkPkt30(1, cain.unitId))).toBe(0)
    }

    // 3. M12 regression: CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c without 4th arg uses
    //    fallback key 0, NEVER reads 0x6FD27D98 (gShrineEffectTable)!
    {
      // 3a. Fresh memory with 0x6FD27D98 unloaded must not throw unloaded read
      const mUnloaded = new SparseMemory113c()
      mUnloaded.setU32(0x6fd31c24, 0)
      expect(hasLoadedU32_113c(mUnloaded, 0x6fd27d98)).toBe(false)
      expect(() => CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c(mUnloaded, 77, 0)).not.toThrow()

      // 3b. With gShrineEffectTable hydrated and a game registered at key m.u16(0x6fd27d98),
      //     omitting 4th arg MUST NOT match or disconnect that game!
      const mShrine = new SparseMemory113c()
      hydratePhase2dStaticTablesAndBss113c(mShrine)
      const shrineKey = mShrine.u16(0x6fd27d98) & 0xffff
      expect(shrineKey).not.toBe(0)
      const pGame = mShrine.alloc(0x1e00) >>> 0
      const pClient = mShrine.alloc(0x4b0) >>> 0
      mShrine.setU32(pClient, 77)
      mShrine.setU32((pClient + 0x04) >>> 0, 4)
      mShrine.setU32((pClient + 0x1a8) >>> 0, pGame)
      mShrine.setU32((pClient + 0x1b8) >>> 0, 0)
      mShrine.setU32((pClient + 0x3d4) >>> 0, 0)
      mShrine.setU32((pGame + 0x88) >>> 0, pClient)
      const pHashTbl = mShrine.alloc(0x30) >>> 0
      const pBuckets = mShrine.alloc(128 * 12) >>> 0
      mShrine.setU32(pGame, shrineKey)
      mShrine.setU32((pGame + 0x28) >>> 0, shrineKey)
      mShrine.setU16((pGame + 0x2c) >>> 0, shrineKey)
      mShrine.setU32((pHashTbl + 0x1c) >>> 0, pBuckets)
      mShrine.setU32((pHashTbl + 0x24) >>> 0, 0x7f)
      mShrine.setU32((pBuckets + (shrineKey & 0x7f) * 12 + 0x08) >>> 0, pGame)
      mShrine.setU32(0x6fd31c24, pHashTbl)
      CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c(mShrine, 77, 0)
      expect(mShrine.u32((pClient + 0x1b8) >>> 0)).toBe(0)
      expect(mShrine.u32((pGame + 0x88) >>> 0)).toBe(pClient)
    }

    // 4. M15a regression: adoptSnapshot: true MUST NOT schedule or modify player EVENT 3 nodes
    {
      const snapPath = join(REPO_ROOT, 'tests/fixtures/oracle/k1/replay/a1-town-walk.snap-f002.ndjson.gz')
      const booted = loadHydratedSnapshotMemory113c(loadSnapshotFile113c(snapPath))
      const pSnapClient = booted.m.u32((booted.pGame + 0x88) >>> 0) >>> 0
      const pSnapPlr = booted.m.u32((pSnapClient + 0x174) >>> 0) >>> 0
      expect(pSnapPlr).not.toBe(0)
      const eventFirstBefore = booted.m.u32((pSnapPlr + 0xdc) >>> 0) >>> 0
      const event3Before = countUnitEventsByType(booted.m, pSnapPlr, 3)
      const adopted = new D2gsKernelBridge113c({
        adoptSnapshot: true,
        memory: booted.m,
        pGame: booted.pGame,
      })
      expect(adopted.pGame).toBe(booted.pGame)
      expect(booted.m.u32((pSnapPlr + 0xdc) >>> 0) >>> 0).toBe(eventFirstBefore)
      expect(countUnitEventsByType(booted.m, pSnapPlr, 3)).toBe(event3Before)
    }

    // 5. M9a regression: on a hydrated snapshot world (`hasHydratedItemTables113c === true`),
    //    `GAME_ClearAllActRoomUpdateLists113c` (`0x6FCBD850`) MUST run BEFORE `UNITROOM_ClearUpdateQueue113c`
    //    so `0x6FCBB3B0` sees update-list units in `pRoom+0x1C` and frees `flag 1` items from `pGame+0x1720`
    //    and unlinks them from `pPlayer->pInventory`.
    {
      const snapPath = join(REPO_ROOT, 'tests/fixtures/oracle/k1/replay/a1-town-walk.snap-f002.ndjson.gz')
      const booted = loadHydratedSnapshotMemory113c(loadSnapshotFile113c(snapPath))
      expect(hasHydratedItemTables113c(booted.m)).toBe(true)
      const world = getOrHydrateSliceWorld113c(booted.m, booted.pGame)
      const pSnapClient = booted.m.u32((booted.pGame + 0x88) >>> 0) >>> 0
      const pSnapPlr = booted.m.u32((pSnapClient + 0x174) >>> 0) >>> 0
      const pSnapInv = booted.m.get(pSnapPlr, D2UnitStrc.pInventory) >>> 0
      const pTargetItem = INVENTORY_GetFirstItem113c(booted.m, pSnapInv) >>> 0
      expect(pTargetItem).not.toBe(0)
      const itemGuid = booted.m.get(pTargetItem, D2UnitStrc.dwUnitId) >>> 0
      expect(findServerItemInGameHash(booted.m, booted.pGame, itemGuid)).toBe(pTargetItem)
      const invItemCountBefore = (() => {
        let count = 0
        let cur = INVENTORY_GetFirstItem113c(booted.m, pSnapInv) >>> 0
        while (cur !== 0 && count < 256) {
          count++
          cur = INVENTORY_GetNextItem113c(booted.m, cur) >>> 0
        }
        return count
      })()
      // Detach client list so `CLIENTS_UpdatePlayerRoom113c` cannot pre-collect into `pendingEndOfFrameFlag1Items`;
      // freeing the `flag 1` item now depends exclusively on `0x6FCBD850` running before `UNITROOM_ClearUpdateQueue113c`!
      booted.m.setU32((booted.pGame + 0x88) >>> 0, 0)
      ITEMS_SetItemFlag113c(booted.m, pTargetItem, 1, 1)
      INVENTORY_AppendItemGuidNode113c(booted.m, pSnapInv, pTargetItem)
      UNITS_SetUnitUpdateFlags113c(booted.m, pSnapPlr, 1)
      expect(INVENTORY_GetFirstNode113c(booted.m, pSnapInv)).not.toBe(0)
      stepFallenSliceFrame113c(world, [])
      expect(INVENTORY_GetFirstNode113c(booted.m, pSnapInv)).toBe(0)
      expect(findServerItemInGameHash(booted.m, booted.pGame, itemGuid)).toBe(0)
      const invItemCountAfter = (() => {
        let count = 0
        let cur = INVENTORY_GetFirstItem113c(booted.m, pSnapInv) >>> 0
        while (cur !== 0 && count < 256) {
          expect(cur).not.toBe(pTargetItem)
          count++
          cur = INVENTORY_GetNextItem113c(booted.m, cur) >>> 0
        }
        return count
      })()
      expect(invItemCountAfter).toBe(invItemCountBefore - 1)
    }

    // 6. M9c regression: on a fresh bridge (`hasHydratedItemTables113c === false`),
    //    `flushPendingEndOfFrameFlag1Items113c` deletes deferred `flag 1` items collected by
    //    `CLIENTS_UpdatePlayerRoom113c` even if `pInventory->pFirstNode` was already cleared before `stepFrame()`.
    {
      const fb = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        expansion: true,
        initialPlayerStats: { 6: 50 << 8, 7: 100 << 8, 12: 20 },
      })
      expect(hasHydratedItemTables113c(fb.m)).toBe(false)
      const { pPlayer, pClient, pInv } = bootFreshPlayer(fb, 1, 1, 'Flag1Flush')
      loadItemsViaJm6FC74810(fb, pPlayer, [
        makeItemData('hp1', { compact: true, location: 0, gridX: 0, gridY: 0, storagePage: 1 }),
      ])
      fb.stepFrame()
      fb.drainUncompressedS2CPackets(1)
      const pHp = findPlayerInvItemByCode(fb, pPlayer, 'hp1 ')
      expect(pHp).not.toBe(0)
      const hpGuid = fb.m.get(pHp, D2UnitStrc.dwUnitId) >>> 0
      // Mark `pHp` with `ITEMFLAG_DELETE` (`flag 1`), append to `pInv->pFirstNode`, mark `pPlayer`
      // dirty (`*pAct = 1`, `pRoom+0x1C`), and collect via `CLIENTS_UpdatePlayerRoom113c`; then clear
      // `pFirstNode` so only `flushPendingEndOfFrameFlag1Items113c` at end of `stepFrame()` can free `pHp`.
      ITEMS_SetItemFlag113c(fb.m, pHp, 1, 1)
      INVENTORY_AppendItemGuidNode113c(fb.m, pInv, pHp)
      UNITS_SetUnitUpdateFlags113c(fb.m, pPlayer, 1)
      CLIENTS_UpdatePlayerRoom113c(fb.m, pClient, fb.pGame, {
        skipRefreshUnit: true,
        skipCopyListStats: true,
      })
      INVENTORY_FreeAllNodes113c(fb.m, pInv)
      expect(INVENTORY_GetFirstNode113c(fb.m, pInv)).toBe(0)
      expect(findServerItemInGameHash(fb.m, fb.pGame, hpGuid)).toBe(pHp)
      fb.stepFrame()
      fb.drainUncompressedS2CPackets(1)
      expect(findServerItemInGameHash(fb.m, fb.pGame, hpGuid)).toBe(0)
    }

    // 7. M10b regression: non-compact `encodeItemBitstream` defaults `tomeData` to `1` for BOTH
    //    `isc` and `ibk`, and `0` for `tsc` and `tbk`, when `tomeData` is undefined.
    for (const [code, expectedTome] of [
      ['isc', 1],
      ['ibk', 1],
      ['tsc', 0],
      ['tbk', 0],
    ] as const) {
      const bits = encodeItemBitstream(
        makeItemData(code, { compact: false, simple: false, tomeData: undefined }),
        ITEM_TABLES,
      )
      const decoded = decodeItemBitstream(bits, ITEM_TABLES)
      expect(decoded.tomeData, `non-compact ${code} default tomeData`).toBe(expectedTome)
    }
  }, 60_000)

  it('guards destroyUnitInventoryNodesIfAny113c on sparse memory with unloaded pInventory or unloaded +0x2c (0 throws, 0 writes)', () => {
    const pUnit = 0x10000000

    // (a) pUnit + 0x60 (pInventory) = 0x12340000 (completely unloaded page)
    const memA = new SparseMemory113c()
    memA.setU32((pUnit + 0x60) >>> 0, 0x12340000)
    expect(hasLoadedU32_113c(memA, 0x12340000)).toBe(false)
    const spyA = makeCountingSpy(memA)
    expect(() => destroyUnitInventoryNodesIfAny113c(spyA.spy, pUnit, 0)).not.toThrow()
    expect(spyA.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })
    expect(hasLoadedU32_113c(memA, 0x12340000)).toBe(false)

    // (b) pUnit + 0x60 = 0x20000000 with +0x00 = 0x01020304 loaded and +0x2c unloaded
    const memB = new SparseMemory113c()
    memB.setU32((pUnit + 0x60) >>> 0, 0x20000000)
    memB.setU32(0x20000000, 0x01020304)
    expect(hasLoadedU32_113c(memB, 0x20000000)).toBe(true)
    expect(hasLoadedU32_113c(memB, 0x2000002c)).toBe(false)
    const spyB = makeCountingSpy(memB)
    expect(() => destroyUnitInventoryNodesIfAny113c(spyB.spy, pUnit, 0)).not.toThrow()
    expect(spyB.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })
    expect(hasLoadedU32_113c(memB, 0x2000002c)).toBe(false)

    // (c) M6a boundary: pInventory spans page edge (`0x20000FE0`) so `+0x2c` (`0x2000100C`) IS loaded
    //     while `+0x00` (`0x20000FE0`) is UNLOADED -> 0 throws, 0 writes, `+0x00` stays unloaded
    const memC = new SparseMemory113c()
    const pInvCross = 0x20000fe0
    memC.setU32((pUnit + 0x60) >>> 0, pInvCross)
    memC.setU32((pInvCross + 0x2c) >>> 0, 0x12345678)
    expect(hasLoadedU32_113c(memC, pInvCross)).toBe(false)
    expect(hasLoadedU32_113c(memC, (pInvCross + 0x2c) >>> 0)).toBe(true)
    const spyC = makeCountingSpy(memC)
    expect(() => destroyUnitInventoryNodesIfAny113c(spyC.spy, pUnit, 0)).not.toThrow()
    expect(spyC.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })
    expect(hasLoadedU32_113c(memC, pInvCross)).toBe(false)
  })

  it('R1 F3 Part A: collectPendingEndOfFrameFlag1Items113c uses explicit hasLoadedU32_113c guards on sparse memory (0 throws, 0 writes)', () => {
    const pGame = 0x10000000

    // (a) Unloaded pGame act slots
    const memEmpty = new SparseMemory113c()
    const spyEmpty = makeCountingSpy(memEmpty)
    expect(() => collectPendingEndOfFrameFlag1Items113c(spyEmpty.spy, pGame)).not.toThrow()
    expect(spyEmpty.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })

    // (b) Loaded act slot pointing to unloaded pAct, and loaded pAct/pRoom pointing to unloaded pUnit/pInv/pNode
    const memPartial = new SparseMemory113c()
    const pAct0 = 0x21000000 // completely unloaded page
    const pAct1 = 0x22000000
    const pRoom1 = 0x23000000
    const pUnit1 = 0x24000000
    const pInv1 = 0x25000000
    const pNode1 = 0x26000000 // completely unloaded node page
    memPartial.setU32((pGame + 0xbc) >>> 0, pAct0)
    memPartial.setU32((pGame + 0xc0) >>> 0, pAct1)
    memPartial.setU32(pAct1, 1)
    memPartial.setU32((pAct1 + 0x10) >>> 0, pRoom1)
    memPartial.setU32((pRoom1 + 0x1c) >>> 0, pUnit1)
    memPartial.setU32((pUnit1 + 0x60) >>> 0, pInv1)
    memPartial.setU32(pInv1, 0x01020304)
    memPartial.setU32((pInv1 + 0x2c) >>> 0, pNode1)
    expect(hasLoadedU32_113c(memPartial, pAct0)).toBe(false)
    expect(hasLoadedU32_113c(memPartial, pNode1)).toBe(false)

    const spyPartial = makeCountingSpy(memPartial)
    expect(() => collectPendingEndOfFrameFlag1Items113c(spyPartial.spy, pGame)).not.toThrow()
    expect(spyPartial.getCounts()).toEqual({ writes: 0, allocs: 0, overlayPages: 0 })
    expect(hasLoadedU32_113c(memPartial, pAct0)).toBe(false)
    expect(hasLoadedU32_113c(memPartial, pNode1)).toBe(false)
  })
})
