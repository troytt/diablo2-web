/**
 * [K6] Depth Batch 4 — Real-DLL D2Game.dll Vector Deepening Suite (23 VAs:
 * 7 Party/Player/Client + 7 DRLG/Room/SUnit + 6 Quests + 2 Missiles + 1 Combat/SUnitDmg).
 *
 * Replays every real-DLL vector emitted by tools/oracle/k6-depth4/k6-depth4-d2game-emitter.c
 * against the TypeScript v1.13c kernel in src/server/game/*, verifying bit-exact
 * agreement on return values, zero Fog.#10024 assertions, staged arena memory mutations,
 * extra D2Game global ranges, heap allocations, and va-trace-113c hits.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { bindK2KernelGlobals113c } from '../../../src/server/game/k2-d2tv-evaluators-113c'
import { D2Game_6FC93570_113c } from '../../../src/server/game/k2-w13b1-113c'
import { ACT5Q3_Callback02_OnFrozenAnyaObjectActivate_6FC7CD50_113c } from '../../../src/server/game/k2-w15b1-113c'
import { OBJRGN_AllocObjectControl_6FC2B9A0_113c } from '../../../src/server/game/k2-w3b1-113c'
import {
  MONUMOD_EventReviveOrCorpseCheck_6FC43E20_113c,
  OBJECTS_PopulateGridObjectsInRect_6FC4FEC0_113c,
} from '../../../src/server/game/k2-w3b2-113c'
import { QUESTS_AllocAndInitGameQuests_6FC548A0_113c } from '../../../src/server/game/k2-w3b3-113c'
import {
  CLIENTS_BuildPlayerPortraitDescString_6FC6AE90_113c,
  MISSILE_SrvDo_ScatterSubMissile_6FC60070_113c,
  REGPOP_SpawnMonsterFormation_6FC671E0_113c,
} from '../../../src/server/game/k2-w3b4-113c'
import {
  OBJ_ShrineEffectExplodingPotionsAndMissiles_6FC8C580_113c,
  OBJ_ShrineEffectFireNovaAndHpDamage_6FC8C900_113c,
  OBJ_ShrineEffectPoisonPotionsAndClouds_6FC8C200_113c,
  OBJ_SpawnCompanionObjectsA2AndA0_6FC8BF00_113c,
} from '../../../src/server/game/k2-w3b7-113c'
import { PARTY_DistributeGoldPickupAndReturnRemainder_6FCBC270_113c } from '../../../src/server/game/k2-w4b5-113c'
import { MISSILES_SrvDo_StashGoldFountain_6FC608D0_113c } from '../../../src/server/game/k2-w5b1-113c'
import { ACT3Q3_OnKhalimRelicPickedUp_6FD06190_113c } from '../../../src/server/game/k2-w5b8-113c'
import { PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c } from '../../../src/server/game/k2-w6b3-113c'
import { ACT5Q2_Callback02_MonsterKilled_6FC7A310_113c } from '../../../src/server/game/k2-w6b4-113c'
import { registerStormHashTableInternalNew113c } from '../../../src/server/game/k2-w7b1-113c'
import {
  GAME_CreateMultiClientGame_6FC4C570_113c,
  GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c,
  PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000_113c,
} from '../../../src/server/game/k2-w8b1-113c'
import { ACT1Q1_OnMonsterKilled_6FC85760_113c } from '../../../src/server/game/k2-w8b2-113c'
import { ACT1Q4_OperateInifussTree_6FC85B40_113c } from '../../../src/server/game/k2-w9b1-113c'
import { ensureK3SkillsSrvStRegistered113c } from '../../../src/server/game/k3-p52-sorc-handlers-113c'
import type { FieldLayout113c } from '../../../src/server/mem/layout.generated'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c'
import { parseVectorHeader } from '../../../tools/oracle/vectors/vector-format'

type DispatchFn = (m: SparseMemory113c, a: readonly number[]) => unknown

const DISPATCH_BY_VA: Record<string, DispatchFn> = {
  // Group 1 — 7 Party / Player / Client functions
  '0x6FC4C2D0': (m, a) =>
    GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c(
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
      a[9]!,
      a[10]!,
      a[11]!,
    ),
  '0x6FC4C570': (m, a) =>
    GAME_CreateMultiClientGame_6FC4C570_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!, a[6]!, a[7]!) >>> 0,
  '0x6FC6AE90': (m, a) => {
    CLIENTS_BuildPlayerPortraitDescString_6FC6AE90_113c(m, a[0]!, a[1]!)
    return 0
  },
  '0x6FC74000': (m, a) =>
    PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000_113c(
      m,
      a[0]!,
      a[1]!,
      a[2]!,
      a[3]!,
      a[4]!,
      a[5]!,
      a[6]!,
      a[7]!,
    ) >>> 0,
  '0x6FC93570': (m, a) => {
    D2Game_6FC93570_113c(m, a[0]!, a[1]!, a[2]!, a[3]!)
    return 0
  },
  '0x6FCBC270': (m, a) =>
    PARTY_DistributeGoldPickupAndReturnRemainder_6FCBC270_113c(m, a[0]!, a[1]!, a[2]!) >>> 0,
  '0x6FCEC030': (m, a) =>
    PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, a[0]!, a[1]!, a[2]!) >>> 0,

  // Group 2 — 7 DRLG / Room / SUnit functions
  '0x6FC2B9A0': (m, a) => OBJRGN_AllocObjectControl_6FC2B9A0_113c(m, a[0]!) >>> 0,
  '0x6FC4FEC0': (m, a) => OBJECTS_PopulateGridObjectsInRect_6FC4FEC0_113c(m, a[0]!, a[1]!, a[2]!) >>> 0,
  '0x6FC671E0': (m, a) =>
    REGPOP_SpawnMonsterFormation_6FC671E0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!, a[6]!) >>> 0,
  '0x6FC8BF00': (m, a) => OBJ_SpawnCompanionObjectsA2AndA0_6FC8BF00_113c(m, a[0]!, a[1]!),
  '0x6FC8C200': (m, a) => OBJ_ShrineEffectPoisonPotionsAndClouds_6FC8C200_113c(m, a[0]!, a[1]!),
  '0x6FC8C580': (m, a) => OBJ_ShrineEffectExplodingPotionsAndMissiles_6FC8C580_113c(m, a[0]!, a[1]!),
  '0x6FC8C900': (m, a) => OBJ_ShrineEffectFireNovaAndHpDamage_6FC8C900_113c(m, a[0]!, a[1]!),

  // Group 3 — 6 Quests functions
  '0x6FC548A0': (m, a) => QUESTS_AllocAndInitGameQuests_6FC548A0_113c(m, a[0]!),
  '0x6FC7A310': (m, a) => {
    ACT5Q2_Callback02_MonsterKilled_6FC7A310_113c(m, a[0]!, a[1]!)
    return 0
  },
  '0x6FC7CD50': (m, a) => {
    ACT5Q3_Callback02_OnFrozenAnyaObjectActivate_6FC7CD50_113c(m, a[0]!)
    return 0
  },
  '0x6FC85760': (m, a) => {
    ACT1Q1_OnMonsterKilled_6FC85760_113c(m, a[0]!, a[1]!)
    return 0
  },
  '0x6FC85B40': (m, a) => ACT1Q4_OperateInifussTree_6FC85B40_113c(m, a[0]!) >>> 0,
  '0x6FD06190': (m, a) => {
    ACT3Q3_OnKhalimRelicPickedUp_6FD06190_113c(m, a[0]!, a[1]!)
    return 0
  },

  // Group 4 — 2 Missiles + 1 Combat/SUnitDmg functions
  '0x6FC60070': (m, a) => MISSILE_SrvDo_ScatterSubMissile_6FC60070_113c(m, a[0]!, a[1]!) >>> 0,
  '0x6FC608D0': (m, a) => MISSILES_SrvDo_StashGoldFountain_6FC608D0_113c(m, a[0]!, a[1]!) >>> 0,
  '0x6FC43E20': (m, a) => {
    MONUMOD_EventReviveOrCorpseCheck_6FC43E20_113c(m, a[0]!, a[1]!)
    return 0
  },
}

interface MemRunRecord {
  addr: string
  hex: string
}

interface ExtraCapRecord {
  addr: string
  len: number
}

interface K6Depth4VectorRecord {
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
    if (p > this.heapCursor) {
      this.fill(this.heapCursor, p - this.heapCursor, 0)
    }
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

function loadVectors(): K6Depth4VectorRecord[] {
  const gzPath = resolve(
    import.meta.dirname,
    '../../fixtures/oracle/k6-depth4/k6-depth4-d2game-vectors.ndjson.gz',
  )
  const text = gunzipSync(readFileSync(gzPath)).toString('utf8')
  const rawLines = text.split('\n')
  const out: K6Depth4VectorRecord[] = []
  for (const ln of rawLines) {
    const trimmed = ln.trim()
    if (trimmed.length > 0) {
      out.push(JSON.parse(trimmed) as K6Depth4VectorRecord)
    }
  }
  return out
}

const ALL_VECTORS = loadVectors()
const VECTORS_BY_VA = new Map<string, K6Depth4VectorRecord[]>()
for (const v of ALL_VECTORS) {
  let list = VECTORS_BY_VA.get(v.va)
  if (list === undefined) {
    list = []
    VECTORS_BY_VA.set(v.va, list)
  }
  list.push(v)
}

function stageVectorIntoMemory(mem: CoWSparseMemory113c, vec: K6Depth4VectorRecord): number {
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
  return setupTop
}

describe('[K6] Depth Batch 4 real-DLL D2Game.dll vector deepening suite (23 VAs)', () => {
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
    mem.fill(0x28000000, 0x10, 0)
    mem.setU32(0x28000004, 1)
    // Mirror tools/oracle/k6-depth4/k6-depth4-d2game-emitter.c game_hash_alloc_node at HASH_VTABLE_ADDR+0x04
    registerStormHashTableInternalNew113c(mem, (m, _pTable, pBucketHead, nExtra) => {
      const allocBytes = (0x1df4 + (nExtra >>> 0)) >>> 0
      const pNode = m.alloc(allocBytes) >>> 0
      m.fill(pNode, allocBytes, 0)
      const headAddr = (pBucketHead + 0x04) >>> 0
      const prevPtr = m.u32(headAddr) >>> 0
      const linkOff = m.u32(pBucketHead) | 0
      const prevNextField =
        prevPtr === headAddr
          ? ((pBucketHead + 0x08) >>> 0)
          : ((prevPtr + linkOff + 0x04) >>> 0)
      m.setU32((pNode + 0x04) >>> 0, prevPtr)
      m.setU32((pNode + 0x08) >>> 0, m.u32(prevNextField) >>> 0)
      m.setU32(prevNextField, pNode)
      m.setU32(headAddr, pNode)
      return pNode
    })
    mem.fill(0x6fd18d10, 4, 0)
    mem.fill(0x6fd2d8bc, 4, 0)
    mem.fill(0x6fd2e350, 8, 0)
    mem.fill(0x6fd30200, 0x140, 0)
    mem.fill(0x6fd30398, 0x20, 0)
    mem.fill(0x6fd303b8, 0x800, 0)
    mem.fill(0x6fd30c04, 0x1008, 0)
    mem.fill(0x6fd31c0c, 0x40, 0)
    mem.fill(0x6fd31f84, 4, 0)
    mem.fill(0x6fd39fa0, 8, 0)
    mem.commitOverlayToBase()
  })

  it('covers all 23 Batch 4 target VAs with zero Fog assertions', () => {
    expect(VECTORS_BY_VA.size).toBe(23)
    expect(Object.keys(DISPATCH_BY_VA)).toHaveLength(23)
    expect(ALL_VECTORS).toHaveLength(94)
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
        const setupTop = stageVectorIntoMemory(mem, vec)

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
          const expectedHeapHex = vec.heapHex.replace(/ /g, '')
          const actualHeapHex = bytesToHex(mem.readBytes(HEAP_BASE, expectedHeapTop - HEAP_BASE))
          expect(
            actualHeapHex,
            `${va} case ${vec.caseIdx} (${vec.label}) heap contents mismatch`,
          ).toBe(expectedHeapHex)
        } else {
          expect(
            mem.getHeapTop(),
            `${va} case ${vec.caseIdx} (${vec.label}) unexpected heap allocation`,
          ).toBe(HEAP_BASE)
        }
      }
    })
  }
})
