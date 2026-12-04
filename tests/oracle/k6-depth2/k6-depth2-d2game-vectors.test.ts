/**
 * [K6] Depth Batch 2 — Real-DLL D2Game.dll Vector Deepening Suite (19 VAs).
 *
 * Replays every real-DLL vector emitted by tools/oracle/k6-depth2/k6-depth2-d2game-emitter.c
 * against the TypeScript v1.13c kernel in src/d2kern-113c/game/*, verifying bit-exact
 * agreement on return values, zero Fog.#10024 assertions, staged arena memory mutations,
 * extra D2Game global ranges, heap allocations, and va-trace-113c hits.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  SKILLS_GetUsedSkillMemPort113c,
  SKILLS_SetUsedSkillMemPort113c,
} from '../../../src/d2kern-113c/common/k0-d2common-memports'
import {
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
} from '../../../src/d2kern-113c/common/skills'
import {
  SKILLS_StartUsedSkill113c,
  registerSkillsSrvStDispatcher113c,
} from '../../../src/d2kern-113c/game/a1c-post150-f786-f1040-113c'
import { MONSTER_StartAttackOrCast113c } from '../../../src/d2kern-113c/game/ai-fallen-113c'
import { bindK2KernelGlobals113c } from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c'
import {
  MONSTER_StartMode113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c'
import { SKILLS_SrvSt32_EnsureWeaponOrQuiverOrStartCast_6FC6C840_113c } from '../../../src/d2kern-113c/game/k2-w5b1-113c'
import {
  dispatchSkillSrvStK3_113c,
  ensureK3SkillsSrvStRegistered113c,
} from '../../../src/d2kern-113c/game/k3-p52-sorc-handlers-113c'
import { SKILLS_GetRecordPtrFast113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c'
import { AI_Think_BurrowingScarabOrFrog_6FCA9C30_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c'
import {
  CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c,
  PLRTRADE_ExecutePlayerTradeSwap_6FC93D90_113c,
} from '../../../src/d2kern-113c/game/k2-w14b1-113c'
import { ACT1Q4_Callback02_OnCairnStoneActivate_6FC864F0_113c } from '../../../src/d2kern-113c/game/k2-w15b1-113c'
import {
  OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c,
  OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c,
  OBJECTS_PopulateRoomEdgeObjects_6FC4FA90_113c,
} from '../../../src/d2kern-113c/game/k2-w3b2-113c'
import {
  MONAI_GloamPackLightningDanceThink_6FCA0F20_113c,
  NPCS_InitGameNpcControl_6FCAFBE0_113c,
  SKILLS_SpawnNovaRingOfGuidedProjectiles_6FCB4370_113c,
} from '../../../src/d2kern-113c/game/k2-w5b6-113c'
import {
  AI_ThinkHomeLeashedCaster_6FC39E70_113c,
  AI_ThinkMinionCommandSkirmisher_6FC3B2F0_113c,
  AI_ThinkPutridDefiler_6FC3A550_113c,
  AI_ThinkRegenBoostRetreatMelee_6FCA2990_113c,
} from '../../../src/d2kern-113c/game/k2-w6b3-113c'
import { ITEMS_AutoStackGroundItemIntoBeltOrInventory_6FCF3CB0_113c } from '../../../src/d2kern-113c/game/k2-w6b6-113c'
import { MONAI_NihlathakThink_6FCC7580_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c'
import { OBJ_OperateChestAndSparkyChest_6FC8F040_113c } from '../../../src/d2kern-113c/game/k2-w8b2-113c'
import {
  ACT2Q3_OperateTaintedSunAltar_6FCE76B0_113c,
  ITEMS_TransferCorpseItemsToPlayer_6FCF6760_113c,
} from '../../../src/d2kern-113c/game/k2-w8b3-113c'
import type { FieldLayout113c } from '../../../src/d2kern-113c/mem/layout.generated'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c'
import { parseVectorHeader } from '../../../tools/oracle/vectors/vector-format'

type DispatchFn = (m: SparseMemory113c, a: readonly number[]) => unknown

const DISPATCH_BY_VA: Record<string, DispatchFn> = {
  // Group A — 7 large MonAI thinkers (>= 1,000B)
  '0x6FCA0F20': (m, a) =>
    MONAI_GloamPackLightningDanceThink_6FCA0F20_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC39E70': (m, a) => AI_ThinkHomeLeashedCaster_6FC39E70_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA9C30': (m, a) => AI_Think_BurrowingScarabOrFrog_6FCA9C30_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA2990': (m, a) => AI_ThinkRegenBoostRetreatMelee_6FCA2990_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC3A550': (m, a) => AI_ThinkPutridDefiler_6FC3A550_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC3B2F0': (m, a) => AI_ThinkMinionCommandSkirmisher_6FC3B2F0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCC7580': (m, a) => MONAI_NihlathakThink_6FCC7580_113c(m, a[0]!, a[1]!, a[2]!),

  // Group B — 3 large room object populators (>= 1,000B)
  '0x6FC50150': (m, a) =>
    OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!) | 0,
  '0x6FC50800': (m, a) =>
    OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!) | 0,
  '0x6FC4FA90': (m, a) =>
    OBJECTS_PopulateRoomEdgeObjects_6FC4FA90_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),

  // Group C — 3 large object / quest operate handlers (>= 1,000B)
  '0x6FC8F040': (m, a) => OBJ_OperateChestAndSparkyChest_6FC8F040_113c(m, a[0]!) | 0,
  '0x6FCE76B0': (m, a) => ACT2Q3_OperateTaintedSunAltar_6FCE76B0_113c(m, a[0]!),
  '0x6FC864F0': (m, a) => ACT1Q4_Callback02_OnCairnStoneActivate_6FC864F0_113c(m, a[0]!),

  // Group D — 6 large skills / client / trade / items / NPC handlers (>= 1,000B)
  '0x6FCB4370': (m, a) =>
    SKILLS_SpawnNovaRingOfGuidedProjectiles_6FCB4370_113c(
      m,
      a[0]!,
      a[1]!,
      a[2]!,
      a[3]!,
      a[4]!,
      a[5]!,
      a[6]!,
      a[7]!,
      a[8]!,
    ),
  '0x6FC6B7F0': (m, a) =>
    CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC93D90': (m, a) =>
    PLRTRADE_ExecutePlayerTradeSwap_6FC93D90_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!),
  '0x6FCF6760': (m, a) =>
    ITEMS_TransferCorpseItemsToPlayer_6FCF6760_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCAFBE0': (m, a) => NPCS_InitGameNpcControl_6FCAFBE0_113c(m, a[0]!),
  '0x6FCF3CB0': (m, a) =>
    ITEMS_AutoStackGroundItemIntoBeltOrInventory_6FCF3CB0_113c(m, a[0]!, a[1]!, a[2]!),
}

interface MemRunRecord {
  addr: string
  hex: string
}

interface ExtraCapRecord {
  addr: string
  len: number
}

interface K6Depth2VectorRecord {
  va: string
  name: string
  caseIdx: number
  label: string
  tsArgs: number[]
  extraCaps: ExtraCapRecord[]
  retMask: string
  asserted: boolean
  assertLine: number
  ret: string
  setupTop: string
  preMem: MemRunRecord[]
  postMem: MemRunRecord[]
  heapTop: string
  heapHex: string
}

const STAGE_BASE = 0x30000000
const STAGE_FIXED_SIZE = 0x00009000
const STAGE_SETUP_BASE = 0x30020000
const STAGE_CS_GAME = 0x30078000
const HEAP_BASE = 0x40000000
const PAGE_BITS = 12
const PAGE_SIZE = 1 << PAGE_BITS

class CoWSparseMemory113c extends SparseMemory113c {
  private readonly basePages = new Map<number, Uint8Array>()
  private readonly baseKnown = new Map<number, Uint8Array>()
  private readonly overlayPages = new Map<number, Uint8Array>()
  private readonly overlayKnown = new Map<number, Uint8Array>()
  private heapCursor = HEAP_BASE

  commitOverlayToBase(): void {
    for (const [pg, data] of this.overlayPages.entries()) {
      this.basePages.set(pg, data)
      this.baseKnown.set(pg, this.overlayKnown.get(pg)!)
    }
    this.overlayPages.clear()
    this.overlayKnown.clear()
    this.heapCursor = HEAP_BASE
  }

  resetOverlay(): void {
    this.overlayPages.clear()
    this.overlayKnown.clear()
    this.heapCursor = HEAP_BASE
  }

  getHeapTop(): number {
    return this.heapCursor >>> 0
  }

  override alloc(size: number): number {
    const sz = size === 0 ? 4 : size
    const p = ((this.heapCursor + 3) & ~3) >>> 0
    this.fill(p, sz, 0)
    this.heapCursor = (p + sz) >>> 0
    return p
  }

  override loadBlock(addr: number, data: Uint8Array): void {
    for (let i = 0; i < data.length; i++) {
      this.setU8((addr + i) >>> 0, data[i]!)
    }
  }

  override readBytes(addr: number, len: number): Uint8Array {
    const out = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
      out[i] = this.u8((addr + i) >>> 0)
    }
    return out
  }

  override u8(p: number): number {
    const addr = p >>> 0
    const pg = addr >>> PAGE_BITS
    const off = addr & (PAGE_SIZE - 1)
    const ok = this.overlayKnown.get(pg)
    if (ok !== undefined && ok[off] !== 0) {
      return this.overlayPages.get(pg)![off]!
    }
    const bk = this.baseKnown.get(pg)
    if (bk !== undefined && bk[off] !== 0) {
      return this.basePages.get(pg)![off]!
    }
    throw new Error(`CoWSparseMemory113c: read of unloaded byte 0x${addr.toString(16)}`)
  }

  override u16(p: number): number {
    return this.u8(p) | (this.u8((p + 1) >>> 0) << 8)
  }

  override u32(p: number): number {
    return (this.u16(p) | (this.u16((p + 2) >>> 0) << 16)) >>> 0
  }

  override setU8(p: number, v: number): void {
    const addr = p >>> 0
    const pg = addr >>> PAGE_BITS
    const off = addr & (PAGE_SIZE - 1)
    let od = this.overlayPages.get(pg)
    let ok = this.overlayKnown.get(pg)
    if (od === undefined || ok === undefined) {
      const bd = this.basePages.get(pg)
      const bk = this.baseKnown.get(pg)
      od = bd !== undefined ? new Uint8Array(bd) : new Uint8Array(PAGE_SIZE)
      ok = bk !== undefined ? new Uint8Array(bk) : new Uint8Array(PAGE_SIZE)
      this.overlayPages.set(pg, od)
      this.overlayKnown.set(pg, ok)
    }
    od[off] = v & 0xff
    ok[off] = 1
  }

  override setU16(p: number, v: number): void {
    this.setU8(p, v & 0xff)
    this.setU8((p + 1) >>> 0, (v >>> 8) & 0xff)
  }

  override setU32(p: number, v: number): void {
    this.setU16(p, v & 0xffff)
    this.setU16((p + 2) >>> 0, (v >>> 16) & 0xffff)
  }

  override fill(p: number, len: number, v: number): void {
    const byte = v & 0xff
    for (let i = 0; i < len; i++) {
      this.setU8((p + i) >>> 0, byte)
    }
  }

  override get(base: number, f: FieldLayout113c, index = 0): number {
    if (base === 0) throw new Error('CoWSparseMemory113c: NULL base')
    if (index < 0 || index >= f.count) {
      throw new Error(`CoWSparseMemory113c: index ${index} outside 0..${f.count - 1}`)
    }
    const width = f.type === 'u8' ? 1 : f.type === 'u16' ? 2 : 4
    const p = (base + f.off + index * width) >>> 0
    return width === 1 ? this.u8(p) : width === 2 ? this.u16(p) : this.u32(p)
  }

  override set(base: number, f: FieldLayout113c, v: number, index = 0): void {
    if (base === 0) throw new Error('CoWSparseMemory113c: NULL base')
    if (index < 0 || index >= f.count) {
      throw new Error(`CoWSparseMemory113c: index ${index} outside 0..${f.count - 1}`)
    }
    const width = f.type === 'u8' ? 1 : f.type === 'u16' ? 2 : 4
    const p = (base + f.off + index * width) >>> 0
    if (width === 1) this.setU8(p, v)
    else if (width === 2) this.setU16(p, v)
    else this.setU32(p, v)
  }
}

const HEX_CHARS = '0123456789abcdef'

function hexToBytes(hex: string): Uint8Array {
  const n = hex.length >>> 1
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    out[i] = Number.parseInt(hex.substring(i * 2, i * 2 + 2), 16)
  }
  return out
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!
    out += HEX_CHARS[(b >>> 4) & 0x0f]! + HEX_CHARS[b & 0x0f]!
  }
  return out
}

function canonicalizeStackPtrsInHeap(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes)
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  for (let off = 0; off + 4 <= copy.length; off += 4) {
    const v = dv.getUint32(off, true) >>> 0
    if (v >= 0x7e000000 && v < 0x7f000000) {
      dv.setUint32(off, 0x7e000000, true)
    }
  }
  return copy
}

function extractMemRunsRange(
  mem: CoWSparseMemory113c,
  startAddr: number,
  endAddr: number,
  out: MemRunRecord[],
): void {
  let a = startAddr >>> 0
  const end = endAddr >>> 0
  while (a < end) {
    const chunkEnd = a + 16 <= end ? a + 16 : end
    let nz = false
    for (let k = a; k < chunkEnd; k++) {
      if (mem.u8(k) !== 0) {
        nz = true
        break
      }
    }
    if (!nz) {
      a = chunkEnd
      continue
    }
    const runStart = a
    let runEnd = chunkEnd
    while (runEnd < end && runEnd - runStart < 512) {
      const nextEnd = runEnd + 16 <= end ? runEnd + 16 : end
      let nextNz = false
      for (let k = runEnd; k < nextEnd; k++) {
        if (mem.u8(k) !== 0) {
          nextNz = true
          break
        }
      }
      if (!nextNz) break
      runEnd = nextEnd
    }
    const addrHex = `0x${runStart.toString(16).toUpperCase().padStart(8, '0')}`
    const hex = bytesToHex(mem.readBytes(runStart, runEnd - runStart))
    out.push({ addr: addrHex, hex })
    a = runEnd
  }
}

function extractStageRuns(
  mem: CoWSparseMemory113c,
  setupTop: number,
  extraCaps: readonly ExtraCapRecord[],
): MemRunRecord[] {
  const out: MemRunRecord[] = []
  extractMemRunsRange(mem, STAGE_BASE, STAGE_BASE + STAGE_FIXED_SIZE, out)
  if (setupTop > STAGE_SETUP_BASE) {
    extractMemRunsRange(mem, STAGE_SETUP_BASE, setupTop, out)
  }
  for (const cap of extraCaps) {
    const start = Number.parseInt(cap.addr, 16) >>> 0
    extractMemRunsRange(mem, start, (start + cap.len) >>> 0, out)
  }
  return out
}

function loadVectors(): K6Depth2VectorRecord[] {
  const gzPath = resolve(
    import.meta.dirname,
    '../../fixtures/oracle/k6-depth2/k6-depth2-d2game-vectors.ndjson.gz',
  )
  const text = gunzipSync(readFileSync(gzPath)).toString('utf8')
  const rawLines = text.split('\n')
  const out: K6Depth2VectorRecord[] = []
  for (const ln of rawLines) {
    const trimmed = ln.trim()
    if (trimmed.length > 0) {
      out.push(JSON.parse(trimmed) as K6Depth2VectorRecord)
    }
  }
  return out
}

const ALL_VECTORS = loadVectors()
const VECTORS_BY_VA = new Map<string, K6Depth2VectorRecord[]>()
for (const v of ALL_VECTORS) {
  let list = VECTORS_BY_VA.get(v.va)
  if (list === undefined) {
    list = []
    VECTORS_BY_VA.set(v.va, list)
  }
  list.push(v)
}

describe('[K6] Depth Batch 2 real-DLL D2Game.dll vector deepening suite (19 VAs)', () => {
  let mem: CoWSparseMemory113c

  beforeAll(() => {
    const imgPath = resolve(
      import.meta.dirname,
      '../../fixtures/oracle/k1/d2game-datatbls-113c.img.gz',
    )
    const raw = gunzipSync(readFileSync(imgPath))
    const hdr = parseVectorHeader(raw)
    expect(hdr.kind).toBe('PAGEIMG')
    expect(hdr.recordSize).toBe(4100)

    mem = new CoWSparseMemory113c()
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    let off = 32
    for (let i = 0; i < hdr.recordCount; i++) {
      const va = view.getUint32(off, true) >>> 0
      mem.loadBlock(va, raw.subarray(off + 4, off + 4 + 4096))
      off += 4100
    }
    bindK2KernelGlobals113c(mem)
    ensureK3SkillsSrvStRegistered113c()
    const nItems = mem.u32(0x6fdefb94) >>> 0
    const pItems = mem.u32(0x6fdefb98) >>> 0
    if (nItems > 0 && nItems < 4096 && pItems !== 0) {
      const nodes: Array<{ code: number; row: number }> = []
      for (let r = 0; r < nItems; r++) {
        const code = mem.u32((pItems + r * 0x1a8 + 0x80) >>> 0) >>> 0
        nodes.push({ code, row: r })
      }
      nodes.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.row - b.row))
      const hdrVa = 0x20fe0000
      const nodesVa = 0x20fe0010
      mem.setU32(hdrVa, nItems)
      mem.setU32((hdrVa + 4) >>> 0, 0)
      mem.setU32((hdrVa + 8) >>> 0, nodesVa)
      for (let i = 0; i < nodes.length; i++) {
        mem.setU32((nodesVa + i * 8) >>> 0, nodes[i]!.code)
        mem.setU32((nodesVa + i * 8 + 4) >>> 0, nodes[i]!.row >>> 0)
      }
      mem.setU32(0x6fdeff6c, hdrVa)
    }
    mem.fill(STAGE_BASE, STAGE_FIXED_SIZE, 0)
    mem.fill(STAGE_CS_GAME, 0x20, 0)
    mem.fill(0x6fd18d10, 4, 0)
    mem.fill(0x6fd2e350, 8, 0)
    mem.fill(0x6fd30200, 0x140, 0)
    mem.fill(0x6fd30398, 0x20, 0)
    mem.fill(0x6fd303b8, 0x800, 0)
    mem.fill(0x6fd30c04, 0x1008, 0)
    mem.fill(0x6fd31c0c, 0x38, 0)
    mem.fill(0x6fd39fa0, 8, 0)
    mem.commitOverlayToBase()
  })

  it('covers all 19 Batch 2 target VAs with zero Fog assertions', () => {
    expect(VECTORS_BY_VA.size).toBe(19)
    expect(Object.keys(DISPATCH_BY_VA)).toHaveLength(19)
    expect(ALL_VECTORS).toHaveLength(92)
    for (const [va, cases] of VECTORS_BY_VA.entries()) {
      expect(DISPATCH_BY_VA[va]).toBeTypeOf('function')
      expect(cases.length).toBeGreaterThanOrEqual(4)
      for (const vec of cases) {
        expect(vec.asserted).toBe(false)
      }
    }
  })

  for (const [va, cases] of VECTORS_BY_VA.entries()) {
    const fnName = cases[0]!.name
    it(`${va} ${fnName} (${cases.length} real-DLL cases)`, () => {
      const fn = DISPATCH_BY_VA[va]
      expect(fn).toBeDefined()

      for (const vec of cases) {
        expect(vec.asserted).toBe(false)
        mem.resetOverlay()
        const setupTop = Number.parseInt(vec.setupTop, 16) >>> 0
        if (setupTop > STAGE_SETUP_BASE) {
          mem.fill(STAGE_SETUP_BASE, setupTop - STAGE_SETUP_BASE, 0)
        }
        for (const cap of vec.extraCaps) {
          const capAddr = Number.parseInt(cap.addr, 16) >>> 0
          mem.fill(capAddr, cap.len, 0)
        }
        for (const blk of vec.preMem) {
          const addr = Number.parseInt(blk.addr, 16) >>> 0
          mem.loadBlock(addr, hexToBytes(blk.hex))
        }

        beginVaTrace113c()
        let retVal: unknown = 0
        let caughtErr: unknown = null
        try {
          retVal = fn!(mem, vec.tsArgs)
        } catch (err) {
          caughtErr = err
        }
        const hits = endVaTrace113c()
        expect(
          hits.has(`D2Game:${va}`),
          `${va} case ${vec.caseIdx} (${vec.label}) missing va-trace hit D2Game:${va}`,
        ).toBe(true)

        if (caughtErr !== null) {
          throw new Error(
            `${va} case ${vec.caseIdx} (${vec.label}) threw unexpected error: ${String(caughtErr)}`,
          )
        }

        const retMask = Number.parseInt(vec.retMask, 16) >>> 0
        if (retMask !== 0) {
          const actualMasked = ((Number(retVal) | 0) & retMask) >>> 0
          const expectedMasked = Number.parseInt(vec.ret, 16) >>> 0
          expect(
            actualMasked,
            `${va} case ${vec.caseIdx} (${vec.label}) return mismatch: got 0x${actualMasked.toString(16)} expected 0x${expectedMasked.toString(16)}`,
          ).toBe(expectedMasked)
        }

        const actualPostMem = extractStageRuns(mem, setupTop, vec.extraCaps)
        expect(
          actualPostMem,
          `${va} case ${vec.caseIdx} (${vec.label}) staged arena memory mismatch`,
        ).toEqual(vec.postMem)

        if (vec.heapHex.length > 0) {
          const expectedHeapTop = Number.parseInt(vec.heapTop, 16) >>> 0
          expect(
            mem.getHeapTop(),
            `${va} case ${vec.caseIdx} (${vec.label}) heapTop mismatch`,
          ).toBe(expectedHeapTop)
          const actualHeapBytes = canonicalizeStackPtrsInHeap(
            mem.readBytes(HEAP_BASE, expectedHeapTop - HEAP_BASE),
          )
          const actualHeapHex = bytesToHex(actualHeapBytes)
          expect(
            actualHeapHex,
            `${va} case ${vec.caseIdx} (${vec.label}) heap contents mismatch`,
          ).toBe(vec.heapHex)
        } else {
          expect(
            mem.getHeapTop(),
            `${va} case ${vec.caseIdx} (${vec.label}) unexpected heap allocation`,
          ).toBe(HEAP_BASE)
        }
      }
    })
  }

  it('executes SKILLS_StartUsedSkill113c and wSrvStFunc strictly once at new animMode on hydrated MonsterSliceWorldLike113c (0x6FC95510)', () => {
    const cases = VECTORS_BY_VA.get('0x6FC39E70')
    expect(cases).toBeDefined()
    const vec = cases![1]!
    mem.resetOverlay()
    const setupTop = Number.parseInt(vec.setupTop, 16) >>> 0
    if (setupTop > STAGE_SETUP_BASE) {
      mem.fill(STAGE_SETUP_BASE, setupTop - STAGE_SETUP_BASE, 0)
    }
    for (const cap of vec.extraCaps) {
      const capAddr = Number.parseInt(cap.addr, 16) >>> 0
      mem.fill(capAddr, cap.len, 0)
    }
    for (const blk of vec.preMem) {
      const addr = Number.parseInt(blk.addr, 16) >>> 0
      mem.loadBlock(addr, hexToBytes(blk.hex))
    }

    const pGame = vec.tsArgs[0]! >>> 0
    const pMon = vec.tsArgs[1]! >>> 0
    const pTarget = mem.u32((pMon + 0xe8) >>> 0) >>> 0
    const pSkill167 = SKILLS_GetSkillById113c(mem, pMon, 167, 0xffffffff) >>> 0
    expect(mem.u32((pMon + 0x04) >>> 0)).toBe(267)
    expect(pTarget).not.toBe(0)
    expect(pSkill167).not.toBe(0)
    SKILLS_SetUsedSkillMemPort113c(mem, pMon, pSkill167)

    let onMonsterStartSkillModeCalls = 0
    let srvStCalls = 0
    const observedAnimModes: number[] = []
    const observedSkillIds: number[] = []
    const observedSrvStFuncs: number[] = []

    const world: MonsterSliceWorldLike113c = {
      m: mem,
      pGame,
      hasFullDrlg: true,
      monsterById: new Map(),
      playerById: new Map(),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
      minionIdsByLeaderId: new Map(),
      onMonsterStartSkillMode: (mCb, pgCb, pMonCb) => {
        onMonsterStartSkillModeCalls++
        const pUsed = SKILLS_GetUsedSkillMemPort113c(mCb, pMonCb) >>> 0
        if (pUsed === 0) return
        bindK2KernelGlobals113c(mCb)
        MONSTER_StartAttackOrCast113c(
          mCb,
          pgCb,
          pMonCb,
          {
            onSkillDoStart(m2, pUnit, g2) {
              const used = SKILLS_GetUsedSkillMemPort113c(m2, pUnit) >>> 0
              if (used === 0) return 0
              const skId = SKILLS_GetSkillIdFromSkill113c(m2, used, 0, 0) | 0
              const pSkTxt = skId >= 0 ? SKILLS_GetRecordPtrFast113c(m2, skId) : 0
              const wSrvSt = pSkTxt !== 0 ? (m2.u16((pSkTxt + 0x2c) >>> 0) << 16) >> 16 : 0
              if (wSrvSt === 4 || wSrvSt === 32) {
                SKILLS_SrvSt32_EnsureWeaponOrQuiverOrStartCast_6FC6C840_113c(m2, g2, pUnit)
              }
              return SKILLS_StartUsedSkill113c(m2, pUnit, g2)
            },
          },
          true,
        )
      },
    }

    let started = false
    registerSkillsSrvStDispatcher113c((mSt, stIdx, pgSt, puSt, skId, skLvl) => {
      srvStCalls++
      observedAnimModes.push(mSt.u32((puSt + 0x10) >>> 0) >>> 0)
      observedSkillIds.push(skId | 0)
      observedSrvStFuncs.push(stIdx | 0)
      return dispatchSkillSrvStK3_113c(mSt, stIdx, pgSt, puSt, skId, skLvl)
    })
    try {
      started = MONSTER_StartMode113c(world, pMon, 7, pTarget, 0, 0)
    } finally {
      registerSkillsSrvStDispatcher113c(dispatchSkillSrvStK3_113c)
    }

    expect(started).toBe(true)
    expect(srvStCalls).toBe(1)
    expect(observedAnimModes).toEqual([7])
    expect(observedSkillIds).toEqual([167])
    expect(observedSrvStFuncs).toEqual([49])
    expect(onMonsterStartSkillModeCalls).toBe(0)
    expect(mem.u32((pMon + 0x10) >>> 0)).toBe(7)
  })
})
