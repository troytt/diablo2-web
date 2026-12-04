/**
 * [K6] Depth Batch 1 — Real-DLL D2Game.dll Vector Deepening Suite (32 VAs).
 *
 * Replays every real-DLL vector emitted by tools/oracle/k6-depth1/k6-depth1-d2game-emitter.c
 * against the TypeScript v1.13c kernel in src/d2kern-113c/game/*, verifying bit-exact
 * agreement on return values, zero Fog.#10024 assertions, staged arena memory mutations,
 * extra D2Game global ranges, heap allocations, and va-trace-113c hits.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { SKILLS_ValidateSkillTargetAlignment113c } from '../../../src/d2kern-113c/game/a1c-post150-f786-f1040-113c'
import { bindK2KernelGlobals113c } from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c'
import {
  DUNGEON_ExecuteRoomTileWarpTransition_6FD01C00_113c,
  OBJ_OperateFn_CowAndSpecialPortal_6FC8BB60_113c,
} from '../../../src/d2kern-113c/game/k2-w11b1-113c'
import {
  PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00_113c,
  SKILLS_SrvDo_MonsterConvert_6FC71340_113c,
} from '../../../src/d2kern-113c/game/k2-w12b1-113c'
import {
  D2Game_6FC91E10_113c,
  D2Game_6FCE1030_113c,
} from '../../../src/d2kern-113c/game/k2-w13b1-113c'
import { ACT4Q2_InitQuestData_6FCDAD40_113c } from '../../../src/d2kern-113c/game/k2-w15b1-113c'
import { OBJ_RestoreUnitLifeAndManaToMax_6FC89C00_113c } from '../../../src/d2kern-113c/game/k2-w2b3-113c'
import {
  MONAI_ClearAiControlParam0_6FCC3980_113c,
  MONAI_InitAiControlDefaultParams_6FCC3990_113c,
} from '../../../src/d2kern-113c/game/k2-w2b5-113c'
import {
  AI_ThinkPatrolAndAttack_6FC36E30_113c,
  SKILLS_SrvDo139_ChanneledHoseTick_6FC2DE70_113c,
} from '../../../src/d2kern-113c/game/k2-w3b1-113c'
import { AI_StepTurnAndCastSkill4_6FC3C1E0_113c } from '../../../src/d2kern-113c/game/k2-w3b2-113c'
import { SKILLS_SrvDo_LightningStrikeBounce_6FC6CE10_113c } from '../../../src/d2kern-113c/game/k2-w3b4-113c'
import { AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c } from '../../../src/d2kern-113c/game/k2-w3b8-113c'
import { AI_ThinkPackIdlePatrol_6FC373D0_113c } from '../../../src/d2kern-113c/game/k2-w4b1-113c'
import { ACT4Q2_ProcessHellforgeSmashRewardWave_6FCDB6A0_113c } from '../../../src/d2kern-113c/game/k2-w4b8-113c'
import {
  SKILLS_SpawnScatteredProjectilesAtTarget_6FCB3990_113c,
  SKILLS_SrvDo_ApplyClawsOfThunderOrElementalCombo_6FCB8BA0_113c,
} from '../../../src/d2kern-113c/game/k2-w5b2-113c'
import {
  SKILLS_DoFeralRageOrHungerHit_6FCD3B20_113c,
  SKILLS_SrvDoInfernoChannelTick_6FCD6840_113c,
} from '../../../src/d2kern-113c/game/k2-w5b3-113c'
import { MONREG_SelectRegionMonsterTypes_6FCEA760_113c } from '../../../src/d2kern-113c/game/k2-w5b6-113c'
import { SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00_113c } from '../../../src/d2kern-113c/game/k2-w5b7-113c'
import { SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c } from '../../../src/d2kern-113c/game/k2-w6b1-113c'
import { ACT1Q3_SpawnCairnStonePortalLightning_6FC85E90_113c } from '../../../src/d2kern-113c/game/k2-w6b2-113c'
import { ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0_113c } from '../../../src/d2kern-113c/game/k2-w6b4-113c'
import { ITEMEVENT_ReanimateCorpseAsReturned_6FCCE200_113c } from '../../../src/d2kern-113c/game/k2-w6b5-113c'
import { ITEMS_AutoStackGroundScrollIntoInventoryTome_6FCF3A10_113c } from '../../../src/d2kern-113c/game/k2-w6b6-113c'
import { OBJECTS_LinkHellPortalToDestinationLevel_6FC8B930_113c } from '../../../src/d2kern-113c/game/k2-w7b2-113c'
import {
  ITEMS_EquipStoredItemToBodyLoc_6FCF57F0_113c,
  PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330_113c,
} from '../../../src/d2kern-113c/game/k2-w7b4-113c'
import type { FieldLayout113c } from '../../../src/d2kern-113c/mem/layout.generated'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c'
import { parseVectorHeader } from '../../../tools/oracle/vectors/vector-format'

type DispatchFn = (m: SparseMemory113c, a: readonly number[]) => unknown

const DISPATCH_BY_VA: Record<string, DispatchFn> = {
  // Group 1 — Zero-case 105-list VA (1 VA)
  '0x6FCEA760': (m, a) =>
    MONREG_SelectRegionMonsterTypes_6FCEA760_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),

  // Group 2 — 20 all-outputs-identical flagged VAs + 0x6FD00D00 (21 VAs)
  '0x6FC36E30': (m, a) => AI_ThinkPatrolAndAttack_6FC36E30_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC91E10': (m, a) => D2Game_6FC91E10_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC7B9B0': (m, a) => ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9E640': (m, a) =>
    AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC91B00': (m, a) =>
    PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC3C1E0': (m, a) => AI_StepTurnAndCastSkill4_6FC3C1E0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC373D0': (m, a) => AI_ThinkPackIdlePatrol_6FC373D0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCCE200': (m, a) =>
    ITEMEVENT_ReanimateCorpseAsReturned_6FCCE200_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!),
  '0x6FC91330': (m, a) =>
    PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC65850': (m, a) =>
    SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FCD3B20': (m, a) =>
    SKILLS_DoFeralRageOrHungerHit_6FCD3B20_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FC85E90': (m, a) => ACT1Q3_SpawnCairnStonePortalLightning_6FC85E90_113c(m, a[0]!, a[1]!),
  '0x6FC2DE70': (m, a) =>
    SKILLS_SrvDo139_ChanneledHoseTick_6FC2DE70_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FC6CE10': (m, a) =>
    SKILLS_SrvDo_LightningStrikeBounce_6FC6CE10_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FCF3A10': (m, a) =>
    ITEMS_AutoStackGroundScrollIntoInventoryTome_6FCF3A10_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCD6840': (m, a) =>
    SKILLS_SrvDoInfernoChannelTick_6FCD6840_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FCDB6A0': (m, a) => ACT4Q2_ProcessHellforgeSmashRewardWave_6FCDB6A0_113c(m, a[0]!, a[1]!),
  '0x6FCE1030': (m, a) => D2Game_6FCE1030_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCF57F0': (m, a) =>
    ITEMS_EquipStoredItemToBodyLoc_6FCF57F0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FC71340': (m, a) => SKILLS_SrvDo_MonsterConvert_6FC71340_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FD00D00': (m, a) =>
    SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!),

  // Group 3 — 3 #2030-named all-fog-assert VAs (3 VAs)
  '0x6FC8B930': (m, a) => OBJECTS_LinkHellPortalToDestinationLevel_6FC8B930_113c(m, a[0]!, a[1]!),
  '0x6FC8BB60': (m, a) => OBJ_OperateFn_CowAndSpecialPortal_6FC8BB60_113c(m, a[0]!),
  '0x6FD01C00': (m, a) =>
    DUNGEON_ExecuteRoomTileWarpTransition_6FD01C00_113c(m, a[0]!, a[1]!, a[2]!),

  // Group 4 — 7 #2030-named raw-identical VAs (7 VAs)
  '0x6FCB8BA0': (m, a) =>
    SKILLS_SrvDo_ApplyClawsOfThunderOrElementalCombo_6FCB8BA0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!),
  '0x6FCB3990': (m, a) =>
    SKILLS_SpawnScatteredProjectilesAtTarget_6FCB3990_113c(
      m,
      a[0]!,
      a[1]!,
      a[2]!,
      a[3]!,
      a[4]!,
      a[5]!,
      a[6]!,
      a[7]!,
    ),
  '0x6FCDAD40': (m, a) => ACT4Q2_InitQuestData_6FCDAD40_113c(m, a[0]!),
  '0x6FCBFC00': (m, a) => SKILLS_ValidateSkillTargetAlignment113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC89C00': (m, a) => OBJ_RestoreUnitLifeAndManaToMax_6FC89C00_113c(m, a[0]!),
  '0x6FCC3980': (m, a) => MONAI_ClearAiControlParam0_6FCC3980_113c(m, a[0]!),
  '0x6FCC3990': (m, a) => MONAI_InitAiControlDefaultParams_6FCC3990_113c(m, a[0]!),
}

interface MemRunRecord {
  addr: string
  hex: string
}

interface ExtraCapRecord {
  addr: string
  len: number
}

interface K6Depth1VectorRecord {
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

function loadVectors(): K6Depth1VectorRecord[] {
  const gzPath = resolve(
    import.meta.dirname,
    '../../fixtures/oracle/k6-depth1/k6-depth1-d2game-vectors.ndjson.gz',
  )
  const text = gunzipSync(readFileSync(gzPath)).toString('utf8')
  const rawLines = text.split('\n')
  const out: K6Depth1VectorRecord[] = []
  for (const ln of rawLines) {
    const trimmed = ln.trim()
    if (trimmed.length > 0) {
      out.push(JSON.parse(trimmed) as K6Depth1VectorRecord)
    }
  }
  return out
}

const ALL_VECTORS = loadVectors()
const VECTORS_BY_VA = new Map<string, K6Depth1VectorRecord[]>()
for (const v of ALL_VECTORS) {
  let list = VECTORS_BY_VA.get(v.va)
  if (list === undefined) {
    list = []
    VECTORS_BY_VA.set(v.va, list)
  }
  list.push(v)
}

describe('[K6] Depth Batch 1 real-DLL D2Game.dll vector deepening suite (32 VAs)', () => {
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

  it('covers all 32 Batch 1 target VAs with zero Fog assertions', () => {
    expect(VECTORS_BY_VA.size).toBe(32)
    expect(Object.keys(DISPATCH_BY_VA)).toHaveLength(32)
    expect(ALL_VECTORS).toHaveLength(128)
    for (const [va, cases] of VECTORS_BY_VA.entries()) {
      expect(DISPATCH_BY_VA[va]).toBeTypeOf('function')
      expect(cases.length).toBeGreaterThanOrEqual(3)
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
})
