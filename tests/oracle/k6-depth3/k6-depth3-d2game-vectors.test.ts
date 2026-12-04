/**
 * [K6] Depth Batch 3 — Real-DLL D2Game.dll Vector Deepening Suite (41 VAs:
 * 27 MonAI + 8 Items/Cube/Trade + 6 Skills).
 *
 * Replays every real-DLL vector emitted by tools/oracle/k6-depth3/k6-depth3-d2game-emitter.c
 * against the TypeScript v1.13c kernel in src/d2kern-113c/game/*, verifying bit-exact
 * agreement on return values, zero Fog.#10024 assertions, staged arena memory mutations,
 * extra D2Game global ranges, heap allocations, and va-trace-113c hits.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { AI_Skeleton113c } from '../../../src/d2kern-113c/game/ai-fallen-113c'
import { bindK2KernelGlobals113c } from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c'
import {
  AI_Think_SandMaggot_6FCA9870_113c,
  ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c,
} from '../../../src/d2kern-113c/game/k2-w12b1-113c'
import {
  ITEMS_AddStaffModSkillsByTier_6FC335E0_113c,
  ITEMS_ApplyLowQualityItemMods_6FC337F0_113c,
  ITEMS_RollAutoMagicAffixId_6FC348A0_113c,
} from '../../../src/d2kern-113c/game/k2-w3b1-113c'
import {
  SKILLS_AbsorbDamageByManaShield_6FC61FB0_113c,
  SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c,
  SKILLS_SrvDo_ChargedStrikeBolts_6FC6D040_113c,
} from '../../../src/d2kern-113c/game/k2-w3b4-113c'
import {
  AI_CardinalBeamTurret_6FC9C910_113c,
  AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c,
  AI_ComboMeleeAndDualSkill_6FC9F760_113c,
  AI_MeleeStrafeOrStepApproach_6FC9F370_113c,
  AI_PackBroadcastOrMeleeApproach_6FC9D910_113c,
  AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c,
} from '../../../src/d2kern-113c/game/k2-w3b8-113c'
import {
  ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c,
  ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c,
} from '../../../src/d2kern-113c/game/k2-w4b1-113c'
import { PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c } from '../../../src/d2kern-113c/game/k2-w4b3-113c'
import {
  AI_ThinkBurrowerSpawner_6FCA77B0_113c,
  AI_ThinkChargerRunOrAttack_6FCA2EC0_113c,
  AI_ThinkPackFollowerMelee_6FCA4800_113c,
} from '../../../src/d2kern-113c/game/k2-w4b4-113c'
import { AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c } from '../../../src/d2kern-113c/game/k2-w4b6-113c'
import {
  AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c,
  AI_Thinker_PutridDefiler_6FC38730_113c,
} from '../../../src/d2kern-113c/game/k2-w5b1-113c'
import {
  AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c,
  SKILLS_DoChargeOrSmiteKnockbackStart_6FCD6380_113c,
  SKILLS_DoTeethOrMultipleShotFan_6FCD4DE0_113c,
} from '../../../src/d2kern-113c/game/k2-w5b3-113c'
import {
  ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c,
  MONAI_FetishShamanOrCasterThink_6FCA8D80_113c,
  MONAI_SandMaggotThink_6FCA1C80_113c,
  MONAI_SiegeRunnerThink_6FCC66E0_113c,
  MONAI_SuccubusThink_6FCA8A70_113c,
  SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c,
} from '../../../src/d2kern-113c/game/k2-w5b6-113c'
import { AI_ThinkCurseCaster_6FC3AF80_113c } from '../../../src/d2kern-113c/game/k2-w6b1-113c'
import {
  AI_ThinkBloodLord_6FCA8810_113c,
  AI_ThinkFetishShaman_6FCA7BB0_113c,
  AI_ThinkImpregnatedMonster_6FC366D0_113c,
  AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c,
  AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c,
  AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c,
} from '../../../src/d2kern-113c/game/k2-w6b3-113c'
import { MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c'
import { ensureK3SkillsSrvStRegistered113c } from '../../../src/d2kern-113c/game/k3-p52-sorc-handlers-113c'
import type { FieldLayout113c } from '../../../src/d2kern-113c/mem/layout.generated'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c'
import { parseVectorHeader } from '../../../tools/oracle/vectors/vector-format'

type DispatchFn = (m: SparseMemory113c, a: readonly number[]) => unknown

const DISPATCH_BY_VA: Record<string, DispatchFn> = {
  // Group A — 27 un-deepened MonAI thinkers
  '0x6FC366D0': (m, a) => AI_ThinkImpregnatedMonster_6FC366D0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC38730': (m, a) => AI_Thinker_PutridDefiler_6FC38730_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC38A90': (m, a) => AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC3AF80': (m, a) => AI_ThinkCurseCaster_6FC3AF80_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9C910': (m, a) => AI_CardinalBeamTurret_6FC9C910_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9D910': (m, a) => AI_PackBroadcastOrMeleeApproach_6FC9D910_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9DB70': (m, a) => AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9F370': (m, a) => AI_MeleeStrafeOrStepApproach_6FC9F370_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9F760': (m, a) => AI_ComboMeleeAndDualSkill_6FC9F760_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC9FB30': (m, a) => AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA00C0': (m, a) => AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA08A0': (m, a) => AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA1C80': (m, a) => MONAI_SandMaggotThink_6FCA1C80_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA20D0': (m, a) => AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA2EC0': (m, a) => AI_ThinkChargerRunOrAttack_6FCA2EC0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA3550': (m, a) => AI_Skeleton113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA4800': (m, a) => AI_ThinkPackFollowerMelee_6FCA4800_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA77B0': (m, a) => AI_ThinkBurrowerSpawner_6FCA77B0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA7BB0': (m, a) => AI_ThinkFetishShaman_6FCA7BB0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA8810': (m, a) => AI_ThinkBloodLord_6FCA8810_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA8A70': (m, a) => MONAI_SuccubusThink_6FCA8A70_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA8D80': (m, a) => MONAI_FetishShamanOrCasterThink_6FCA8D80_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCA9870': (m, a) => AI_Think_SandMaggot_6FCA9870_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCC4FD0': (m, a) => AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCC5350': (m, a) => AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCC66E0': (m, a) => MONAI_SiegeRunnerThink_6FCC66E0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FCC7A10': (m, a) => MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c(m, a[0]!, a[1]!, a[2]!),

  // Group B — 8 un-deepened Items / Cube / Trade functions
  '0x6FC335E0': (m, a) => ITEMS_AddStaffModSkillsByTier_6FC335E0_113c(m, a[0]!, a[1]!, a[2]!),
  '0x6FC337F0': (m, a) => ITEMS_ApplyLowQualityItemMods_6FC337F0_113c(m, a[0]!) >>> 0,
  '0x6FC348A0': (m, a) =>
    ITEMS_RollAutoMagicAffixId_6FC348A0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!) & 0xffff,
  '0x6FC34BF0': (m, a) => ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c(m, a[0]!, a[1]!) >>> 0,
  '0x6FC34F20': (m, a) =>
    ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c(m, a[0]!, a[1]!) >>> 0,
  '0x6FC74810': (m, a) =>
    ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
      m,
      a[0]!,
      a[1]!,
      a[2]!,
      a[3]!,
      a[4]!,
      a[5]!,
      a[6]!,
    ) >>> 0,
  '0x6FC90D90': (m, a) =>
    PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(m, a[0]!, a[1]!, a[2]!, {
      onGetTickCount: () => a[3]! >>> 0,
    }),
  '0x6FCCEA40': (m, a) =>
    ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!, a[6]!) >>> 0,

  // Group C — 6 un-deepened Skills functions
  '0x6FC61FB0': (m, a) =>
    SKILLS_AbsorbDamageByManaShield_6FC61FB0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!, a[4]!) >>> 0,
  '0x6FC6D040': (m, a) =>
    SKILLS_SrvDo_ChargedStrikeBolts_6FC6D040_113c(m, a[0]!, a[1]!, a[2]!, a[3]!) >>> 0,
  '0x6FC6F090': (m, a) =>
    SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c(
      m,
      a[0]!,
      a[1]!,
      a[2]!,
      a[3]!,
      a[4]!,
      a[5]!,
      a[6]!,
    ) >>> 0,
  '0x6FCD4DE0': (m, a) =>
    SKILLS_DoTeethOrMultipleShotFan_6FCD4DE0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!) >>> 0,
  '0x6FCD60C0': (m, a) =>
    SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c(m, a[0]!, a[1]!, a[2]!, a[3]!) >>> 0,
  '0x6FCD6380': (m, a) =>
    SKILLS_DoChargeOrSmiteKnockbackStart_6FCD6380_113c(m, a[0]!, a[1]!, a[2]!, a[3]!) >>> 0,
}

interface MemRunRecord {
  addr: string
  hex: string
}

interface ExtraCapRecord {
  addr: string
  len: number
}

interface K6Depth3VectorRecord {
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

function loadVectors(): K6Depth3VectorRecord[] {
  const gzPath = resolve(
    import.meta.dirname,
    '../../fixtures/oracle/k6-depth3/k6-depth3-d2game-vectors.ndjson.gz',
  )
  const text = gunzipSync(readFileSync(gzPath)).toString('utf8')
  const rawLines = text.split('\n')
  const out: K6Depth3VectorRecord[] = []
  for (const ln of rawLines) {
    const trimmed = ln.trim()
    if (trimmed.length > 0) {
      out.push(JSON.parse(trimmed) as K6Depth3VectorRecord)
    }
  }
  return out
}

const ALL_VECTORS = loadVectors()
const VECTORS_BY_VA = new Map<string, K6Depth3VectorRecord[]>()
for (const v of ALL_VECTORS) {
  let list = VECTORS_BY_VA.get(v.va)
  if (list === undefined) {
    list = []
    VECTORS_BY_VA.set(v.va, list)
  }
  list.push(v)
}

function stageVectorIntoMemory(mem: CoWSparseMemory113c, vec: K6Depth3VectorRecord): number {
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

describe('[K6] Depth Batch 3 real-DLL D2Game.dll vector deepening suite (41 VAs)', () => {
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

  it('covers all 41 Batch 3 target VAs with zero Fog assertions', () => {
    expect(VECTORS_BY_VA.size).toBe(41)
    expect(Object.keys(DISPATCH_BY_VA)).toHaveLength(41)
    expect(ALL_VECTORS).toHaveLength(164)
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

  it('BUG-1 regression: 0x6FC38730 invokes 0x6FC35B00 callback and binds unbound 0x1EC host', () => {
    const cases = VECTORS_BY_VA.get('0x6FC38730')
    expect(cases).toBeDefined()
    const vec = cases![0]!
    const setupTop = stageVectorIntoMemory(mem, vec)

    const pDefiler = vec.tsArgs[1]! >>> 0
    const pAiArgs = vec.tsArgs[2]! >>> 0
    const defilerId = mem.u32((pDefiler + 0x0c) >>> 0) >>> 0
    const pTarget = mem.u32((pAiArgs + 0x08) >>> 0) >>> 0
    const pHost = mem.u32((pTarget + 0xe8) >>> 0) >>> 0
    const pHostData = mem.u32((pHost + 0x14) >>> 0) >>> 0
    const pHostAiGen = mem.u32((pHostData + 0x28) >>> 0) >>> 0
    expect(mem.u32((pHostAiGen + 0x14) >>> 0)).toBe(0xffffffff)

    beginVaTrace113c()
    AI_Thinker_PutridDefiler_6FC38730_113c(mem, vec.tsArgs[0]!, vec.tsArgs[1]!, vec.tsArgs[2]!)
    const hits = endVaTrace113c()

    expect(hits.has('D2Game:0x6FC38730')).toBe(true)
    expect(hits.has('D2Game:0x6FC35B00')).toBe(true)
    expect(hits.has('D2Game:0x6FC358F0')).toBe(true)
    // Bound host AiGen+0x14 must record the Putrid Defiler dwUnitId identically to 1.13c DLL
    expect(mem.u32((pHostAiGen + 0x14) >>> 0)).toBe(defilerId)
    expect(extractStageRuns(mem, setupTop, vec.extraCaps)).toEqual(vec.postMem)
  })
})
