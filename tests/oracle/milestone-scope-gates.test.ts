/**
 * Milestone M5 (#2035) Unified Scope-Asserting Gate Suite (Box 9 / Box 10).
 *
 * 里程碑范围断言门禁 — verifies exact numeric scope invariants across K2–K6 artifacts:
 *   1. K2 / K3 / K5 D2TV & level matrix scope (136 levels / 125 spawning, 408 instances, TreasureClass/TCDROP, 3,600 ITEMGEN, 210 x 60 = 12,600)
 *   2. K6 #2028 scenario-only real-DLL coverage (scenarioCovered) + unreachable reason registry (3,331 / 1,479 / 4,810)
 *   3. K4 #2034 server-reachable S2C opcodes (176 slots = 122 reachable + 54 excluded) & golden S2C coverage
 *   4. K6 #2030 frozen 105-row depth list & deepened real-DLL vector ledger (JSON + Markdown + live mem_delta)
 *   5. K6 #2029 scenario horizon inventory, full-AST VA-trace instrumentation gate & frozen pre-boot exemptions
 *   6. #2035 doc-vs-artifact consistency for docs/oracle/function-map.md and docs/oracle/k6-coverage/README.md
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { checkPlayCoverageDirectory } from '../../tools/oracle/k6/collect-play-coverage.ts'
import {
  K6_PREBOOT_EXEMPTIONS_FREEZE_113C,
  K6_PREBOOT_EXEMPTIONS_PATH_113C,
  verifyK6PrebootExemptionsFreeze113c,
} from '../../tools/oracle/k6/k6-runtime-exec-exemptions.ts'
import { parseDrlgDigestFile } from '../../tools/oracle/vectors/drlg-vector.ts'
import { ITEMGEN_RECORD_SIZE, parseItemGenVectors } from '../../tools/oracle/vectors/itemgen-vector.ts'
import { MONSPAWN_RECORD_SIZE, parseMonSpawnVectors } from '../../tools/oracle/vectors/monspawn-vector.ts'
import {
  K_ALL_SRV_CALC_SLOT_OFFS,
  parseSkillCalcVectors,
  SKILLCALC_RECORD_SIZE,
} from '../../tools/oracle/vectors/skillcalc-vector.ts'
import { parseTcDropVectors } from '../../tools/oracle/vectors/tcdrop-vector.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const ORACLE_FIXTURES_DIR = join(REPO_ROOT, 'tests/fixtures/oracle')
const MANIFEST_PATH = join(REPO_ROOT, 'tools/oracle/callgraph/manifest-113c.json')
const REGISTRY_PATH = join(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json')
const KB_OPCODE_PATH = join(REPO_ROOT, 'kb/network/d2gs-s2c-reachable-opcodes-113c.md')
const D2NET_DLL_PATH = join(REPO_ROOT, 'samples/d2/D2Net.dll')
const DEPTH_LEDGER_JSON_PATH = join(REPO_ROOT, 'docs/oracle/k6-depth/depth-2030-ledger.json')
const DEPTH_LEDGER_MD_PATH = join(REPO_ROOT, 'docs/oracle/k6-depth/depth-2030-ledger.md')
const FUNCTION_MAP_PATH = join(REPO_ROOT, 'docs/oracle/function-map.md')
const K6_README_PATH = join(REPO_ROOT, 'docs/oracle/k6-coverage/README.md')

type Mod = 'D2Game' | 'D2Common'

interface ManifestFn {
  module: Mod
  va: string
  name: string
  size: number
  status: string
  callees?: string[]
}

interface ManifestDoc {
  functions: ManifestFn[]
  summary: {
    totalReachable: number
    d2GameReachable: number
    d2CommonReachable: number
    sccCount: number
    maxTopoLevel: number
    statusBreakdown: Record<string, number>
  }
}

interface RegistryEntry {
  module: Mod
  va: string
  name: string
  size: number
  subsystem: string
  category: string
  structural: boolean
  reason: string
  evidence: string
}

interface RegistryDoc {
  schema: string
  manifestD2GameTotal: number
  manifestD2CommonTotal: number
  d2GameScenarioExecuted: number
  d2GameUncoveredRegistered: number
  d2CommonScenarioExecuted: number
  d2CommonUncoveredRegistered: number
  totalUnreachedRegistered: number
  structuralCount: number
  spReachableCount: number
  entries: RegistryEntry[]
}

interface DepthRowJson {
  va: string
  name: string
  size: number
  subsystem: string
  cases_base: number
  cases_now: number
  distinct_ok_base: number
  distinct_ok_now: number
  distinct_out_ok_base: number
  distinct_out_ok_now: number
  asserted_base: number
  asserted_now: number
  flags_base: string[]
  flags_now: string[]
  deepened: boolean
  suites: string[]
}

interface DepthLedgerDoc {
  schema_version: string
  issue: string
  phase: string
  base_commit_sha: string
  manifest_d2game_total: number
  manifest_d2common_total: number
  d2game_105_total: number
  deepened_count: number
  ge1000_total: number
  ge1000_deepened_count: number
  flagged_count: number
  k6_vector_suite_count: number
  d2game_105: DepthRowJson[]
}

function fmtVa(va: number): string {
  return `0x${(va >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
}

function walkFilesBySuffix(dir: string, suffix: string): string[] {
  const results: string[] = []
  const visit = (cur: string): void => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name)
      if (entry.isDirectory()) {
        visit(full)
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        results.push(full)
      }
    }
  }
  visit(dir)
  return results.sort()
}

function findScenarioJsonFilesByStem(): Map<string, string[]> {
  const byStem = new Map<string, string[]>()
  const scanRoots = [join(ORACLE_FIXTURES_DIR, 'scenarios')]
  const toolsOracleDir = join(REPO_ROOT, 'tools/oracle')
  for (const entry of readdirSync(toolsOracleDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const scnDir = join(toolsOracleDir, entry.name, 'scenarios')
      if (existsSync(scnDir) && statSync(scnDir).isDirectory()) {
        scanRoots.push(scnDir)
      }
    }
  }
  for (const root of scanRoots) {
    if (!existsSync(root)) continue
    for (const fname of readdirSync(root).sort()) {
      if (!fname.endsWith('.json')) continue
      const stem = basename(fname, '.json')
      const arr = byStem.get(stem) ?? []
      arr.push(join(root, fname))
      byStem.set(stem, arr)
    }
  }
  return byStem
}

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val)
  }
  if (Array.isArray(val)) {
    return `[${val.map((el) => canonicalJson(el)).join(',')}]`
  }
  const obj = val as Record<string, unknown>
  const parts: string[] = []
  for (const k of Object.keys(obj).sort()) {
    if (obj[k] !== undefined) {
      parts.push(`${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    }
  }
  return `{${parts.join(',')}}`
}

function sha1Hex(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

function parseMemBytes(regions: unknown): Map<number, number> {
  const out = new Map<number, number>()
  if (!regions) return out
  if (typeof regions === 'string') {
    const buf = Buffer.from(regions, 'hex')
    for (let i = 0; i < buf.length; i++) out.set(i, buf[i]!)
    return out
  }
  if (Array.isArray(regions)) {
    for (const item of regions) {
      if (!item || typeof item !== 'object') continue
      const rec = item as { addr?: string; hex?: string }
      const hx = rec.hex ?? ''
      if (hx.length === 0) continue
      const baseAddr = Number(rec.addr ?? '0') >>> 0
      const buf = Buffer.from(hx, 'hex')
      for (let i = 0; i < buf.length; i++) out.set((baseAddr + i) >>> 0, buf[i]!)
    }
    return out
  }
  if (typeof regions === 'object') {
    const rec = regions as Record<string, string>
    for (const k of Object.keys(rec)) {
      const hx = rec[k] ?? ''
      if (hx.length === 0) continue
      const baseAddr = Number(k) >>> 0
      const buf = Buffer.from(hx, 'hex')
      for (let i = 0; i < buf.length; i++) out.set((baseAddr + i) >>> 0, buf[i]!)
    }
  }
  return out
}

function computeMemDelta(pre: unknown, post: unknown): Array<[number, number]> {
  if (!post) return []
  const pm = parseMemBytes(pre)
  const qm = parseMemBytes(post)
  if (qm.size === 0) return []
  const addrs = new Set<number>([...pm.keys(), ...qm.keys()])
  const out: Array<[number, number]> = []
  for (const a of [...addrs].sort((x, y) => x - y)) {
    const pv = pm.get(a) ?? 0
    const qv = qm.get(a) ?? 0
    if (pv !== qv) out.push([a, qv])
  }
  return out
}

function stripJsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(?<!:)\/\/[^\n]*/g, ' ')
}

function stripShComments(src: string): string {
  return src
    .split('\n')
    .map((ln) => ln.replace(/(?:^|\s)#[^\n]*/g, ' '))
    .join('\n')
}

function recomputeTarjanTopo(functions: readonly ManifestFn[]): {
  sccCount: number
  layers: number
  maxTopoLevel: number
} {
  const normKey = (mod: string, va: string): string => {
    const upper = va.trim().toUpperCase()
    return `${mod}:${upper.startsWith('0X') ? upper.slice(2) : upper}`
  }
  const idByKey = new Map<string, number>()
  for (let i = 0; i < functions.length; i++) {
    const f = functions[i]!
    idByKey.set(normKey(f.module, f.va), i)
  }
  const adj: number[][] = functions.map((f) => {
    const row: number[] = []
    for (const c of f.callees ?? []) {
      const sep = c.indexOf(':')
      if (sep < 0) continue
      const idx = idByKey.get(normKey(c.slice(0, sep), c.slice(sep + 1)))
      if (idx !== undefined) row.push(idx)
    }
    return row
  })

  const n = functions.length
  const index = new Int32Array(n).fill(-1)
  const low = new Int32Array(n)
  const onStack = new Uint8Array(n)
  const comp = new Int32Array(n).fill(-1)
  const stack: number[] = []
  let curIdx = 0
  let sccCount = 0

  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue
    const work: Array<[number, number]> = [[root, 0]]
    while (work.length > 0) {
      const [v, pi] = work.pop()!
      if (pi === 0) {
        index[v] = curIdx
        low[v] = curIdx
        curIdx++
        stack.push(v)
        onStack[v] = 1
      }
      let recursed = false
      const edges = adj[v]!
      for (let j = pi; j < edges.length; j++) {
        const w = edges[j]!
        if (index[w] === -1) {
          work.push([v, j + 1])
          work.push([w, 0])
          recursed = true
          break
        }
        if (onStack[w] === 1 && index[w]! < low[v]!) {
          low[v] = index[w]!
        }
      }
      if (recursed) continue
      if (low[v] === index[v]) {
        while (true) {
          const w = stack.pop()!
          onStack[w] = 0
          comp[w] = sccCount
          if (w === v) break
        }
        sccCount++
      }
      if (work.length > 0) {
        const parent = work[work.length - 1]![0]
        if (low[v]! < low[parent]!) low[parent] = low[v]!
      }
    }
  }

  const cadj: Set<number>[] = Array.from({ length: sccCount }, () => new Set<number>())
  for (let v = 0; v < n; v++) {
    const cv = comp[v]!
    for (const w of adj[v]!) {
      const cw = comp[w]!
      if (cv !== cw) cadj[cv]!.add(cw)
    }
  }
  const lvl = new Int32Array(sccCount)
  let maxTopoLevel = 0
  for (let c = 0; c < sccCount; c++) {
    let best = -1
    for (const d of cadj[c]!) {
      if (lvl[d]! > best) best = lvl[d]!
    }
    lvl[c] = best + 1
    if (lvl[c]! > maxTopoLevel) maxTopoLevel = lvl[c]!
  }
  return { sccCount, layers: sccCount > 0 ? maxTopoLevel + 1 : 0, maxTopoLevel }
}

describe('Milestone M5 (#2035) Scope Gates (里程碑范围断言: K2–K6)', () => {
  it('Block 1 (K2/K3/K5): enforces 136-level MONSPAWN/DRLG (125 spawning levels, full-sequence digests), 408 difficulty instances, 1,200 TreasureClass/TCDROP, 3,600 ITEMGEN (0x6FC31490 + TreasureClass, Set/Unique, #10987), and 210x60=12,600 SKILLCALC scope', () => {
    const monSpawnRaw = gunzipSync(readFileSync(join(ORACLE_FIXTURES_DIR, 'k2/monspawn-113c.d2tv.gz')))
    const { header: monSpawnHeader, records: monSpawnRecords } = parseMonSpawnVectors(monSpawnRaw)
    const distinctMonSpawnLevels = new Set<number>()
    for (const r of monSpawnRecords) distinctMonSpawnLevels.add(r.levelId)
    expect(distinctMonSpawnLevels.size).toBe(136)
    expect(monSpawnRecords.length).toBe(2448)

    // MONSPAWN post-#2032 scope: 96 B unhooked 0x6FC67A20 full-sequence records.
    expect(MONSPAWN_RECORD_SIZE).toBe(96)
    expect(monSpawnHeader.recordSize).toBe(96)
    expect(monSpawnHeader.recordCount).toBe(2448)
    const emptySeqSha256 = createHash('sha256').update(new Uint8Array(0)).digest('hex')
    const monSpawnByLevel = new Map<number, { perDiff: [number, number, number]; spawning: number }>()
    const monSpawnSeqDigests = new Set<string>()
    let monSpawnSpawningRecords = 0
    let monSpawnUnits = 0
    let monSpawnUniqueBosses = 0
    let monSpawnChampions = 0
    let monSpawnBadRecords = 0
    for (const r of monSpawnRecords) {
      let lvl = monSpawnByLevel.get(r.levelId)
      if (!lvl) {
        lvl = { perDiff: [0, 0, 0], spawning: 0 }
        monSpawnByLevel.set(r.levelId, lvl)
      }
      if (r.difficulty >= 0 && r.difficulty <= 2) lvl.perDiff[r.difficulty as 0 | 1 | 2]++
      else monSpawnBadRecords++
      const categorySum = r.normalPackMembers + r.partyMinions + r.uniqueBosses + r.bossMinions + r.champions
      if (r.spawnedTotal !== categorySum) monSpawnBadRecords++
      if (!/^[0-9a-f]{64}$/.test(r.seqSha256)) monSpawnBadRecords++
      // A record spawns units iff it carries a non-empty unit-sequence digest.
      if ((r.spawnedTotal > 0) !== (r.seqSha256 !== emptySeqSha256)) monSpawnBadRecords++
      if (r.spawnedTotal > 0) {
        lvl.spawning++
        monSpawnSpawningRecords++
        monSpawnUnits += r.spawnedTotal
        monSpawnSeqDigests.add(r.seqSha256)
      }
      monSpawnUniqueBosses += r.uniqueBosses
      monSpawnChampions += r.champions
    }
    expect(monSpawnBadRecords).toBe(0)
    // 18 records per level: 3 difficulties x 6 cases.
    for (let levelId = 1; levelId <= 136; levelId++) {
      expect(monSpawnByLevel.get(levelId)?.perDiff, `MONSPAWN level ${levelId} records per difficulty`).toEqual([
        6, 6, 6,
      ])
    }
    const monSpawnNonSpawningLevels = [...monSpawnByLevel.entries()]
      .filter(([, lvl]) => lvl.spawning === 0)
      .map(([levelId]) => levelId)
      .sort((a, b) => a - b)
    expect(monSpawnNonSpawningLevels).toEqual([1, 20, 40, 50, 75, 103, 109, 120, 121, 132, 136])
    expect(monSpawnByLevel.size - monSpawnNonSpawningLevels.length).toBe(125)
    // Act 1 wilderness / dungeon levels 2..39: 37 of 38 spawn (only level 20 is empty).
    let monSpawnAct1SpawningLevels = 0
    for (let levelId = 2; levelId <= 39; levelId++) {
      if ((monSpawnByLevel.get(levelId)?.spawning ?? 0) > 0) monSpawnAct1SpawningLevels++
    }
    expect(monSpawnAct1SpawningLevels).toBe(37)
    expect(monSpawnSpawningRecords).toBe(1736)
    expect(monSpawnSeqDigests.size).toBe(1736)
    expect(monSpawnUnits).toBe(16156)
    expect(monSpawnUniqueBosses).toBe(950)
    expect(monSpawnChampions).toBe(799)

    const drlgRaw = gunzipSync(readFileSync(join(ORACLE_FIXTURES_DIR, 'vectors/drlg-digest-113c.d2tv.gz')))
    const { records: drlgRecords } = parseDrlgDigestFile(drlgRaw)
    const drlgSeed12345Levels = new Set<number>()
    const drlgSeed12345Instances = new Set<string>()
    for (const r of drlgRecords) {
      if (r.seed === 12345) {
        drlgSeed12345Levels.add(r.levelId)
        drlgSeed12345Instances.add(`${r.diff}:${r.levelId}`)
      }
    }
    expect(drlgSeed12345Levels.size).toBe(136)
    expect(drlgSeed12345Instances.size).toBe(408)

    const tcDropRaw = gunzipSync(readFileSync(join(ORACLE_FIXTURES_DIR, 'k2/tcdrop-113c.d2tv.gz')))
    const { records: tcDropRecords } = parseTcDropVectors(tcDropRaw)
    expect(tcDropRecords.length).toBe(1200)

    // ITEMGEN post-#2032 scope: 200 B records = 2,600 top-level D2GAME_CreateItemEx (0x6FC31490)
    // + 1,000 TreasureClass (0x6FC32380) cases, each created item carrying a #10987 bitstream digest.
    const itemGenRaw = gunzipSync(readFileSync(join(ORACLE_FIXTURES_DIR, 'k2/itemgen-113c.d2tv.gz')))
    const { header: itemGenHeader, records: itemGenRecords } = parseItemGenVectors(itemGenRaw)
    expect(ITEMGEN_RECORD_SIZE).toBe(200)
    expect(itemGenHeader.recordSize).toBe(200)
    expect(itemGenRecords.length).toBe(3600)
    const zeroSha256 = '0'.repeat(64)
    const itemGenModeCount = [0, 0]
    const itemGenCreated = [0, 0]
    const itemGenSetFinal = [0, 0]
    const itemGenUniqueFinal = [0, 0]
    const itemGenFinalQualities = [new Set<number>(), new Set<number>()]
    const itemGenCreateExQualityIlvl = new Set<string>()
    const itemGenTcTargets = new Set<number>()
    const itemGenCreateExBitstreams = new Set<string>()
    let itemGenBadRecords = 0
    for (const r of itemGenRecords) {
      if (r.mode !== 0 && r.mode !== 1) {
        itemGenBadRecords++
        continue
      }
      itemGenModeCount[r.mode]!++
      if (!/^[0-9a-f]{64}$/.test(r.dropSeqSha256)) itemGenBadRecords++
      // A record created an item iff it carries a non-zero #10987 bitstream digest.
      if ((r.createdCount > 0) !== (r.bitstreamSha256 !== zeroSha256)) itemGenBadRecords++
      if ((r.createdCount > 0) !== (r.bitstreamBytes > 0)) itemGenBadRecords++
      if (r.createdCount > 0) {
        itemGenCreated[r.mode]!++
        itemGenFinalQualities[r.mode]!.add(r.finalQuality)
        if (r.finalQuality === 5) itemGenSetFinal[r.mode]!++
        if (r.finalQuality === 7) itemGenUniqueFinal[r.mode]!++
        if (r.mode === 0) itemGenCreateExBitstreams.add(r.bitstreamSha256)
      }
      if (r.mode === 0) {
        if (r.quality >= 1 && r.quality <= 8 && r.ilvl >= 1 && r.ilvl <= 99) {
          itemGenCreateExQualityIlvl.add(`${r.quality}:${r.ilvl}`)
        }
      } else {
        itemGenTcTargets.add(r.targetId)
      }
    }
    expect(itemGenBadRecords).toBe(0)
    expect(itemGenModeCount).toEqual([2600, 1000])
    expect(itemGenCreated).toEqual([2584, 970])
    // Top-level CreateItemEx: all 8 requested qualities x ilvl 1..99, all 8 final qualities incl. Set / Unique.
    expect(itemGenCreateExQualityIlvl.size).toBe(8 * 99)
    expect([...itemGenFinalQualities[0]!].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(itemGenCreateExBitstreams.size).toBe(2584)
    // TreasureClass drops reach Set and Unique items too.
    expect([...itemGenFinalQualities[1]!].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(itemGenTcTargets.size).toBe(128)
    expect(itemGenSetFinal).toEqual([280, 14])
    expect(itemGenUniqueFinal).toEqual([280, 56])

    const skillCalcRaw = gunzipSync(readFileSync(join(ORACLE_FIXTURES_DIR, 'k3/skillcalc-113c.d2tv.gz')))
    const { header: skillCalcHeader, records: skillCalcRecords } = parseSkillCalcVectors(skillCalcRaw)
    expect(SKILLCALC_RECORD_SIZE).toBe(80)
    expect(skillCalcHeader.recordSize).toBe(80)
    const effSlvlsBySkill = new Map<number, Set<number>>()
    const calcSlotsSeen = new Set<number>()
    const auraLenSkills = new Set<number>()
    const auraRangePosSkills = new Set<number>()
    let auraLenPosCount = 0
    let auraRangePosCount = 0
    let poisonExplosionRangeZeroCount = 0
    let bonusSlvlPosCount = 0
    let badEffInvariants = 0
    const allSrvHashes = new Set<string>()
    for (const r of skillCalcRecords) {
      let s = effSlvlsBySkill.get(r.skillId)
      if (!s) {
        s = new Set<number>()
        effSlvlsBySkill.set(r.skillId, s)
      }
      s.add(r.effSlvl)
      if (r.baseSlvl < 1 || r.effSlvl !== r.baseSlvl + r.bonusSlvl) badEffInvariants++
      if (r.bonusSlvl > 0) bonusSlvlPosCount++
      calcSlotsSeen.add(r.calcSlotOff)
      if (r.auraLen > 0) {
        auraLenPosCount++
        auraLenSkills.add(r.skillId)
      }
      if (r.auraRange > 0) {
        auraRangePosCount++
        auraRangePosSkills.add(r.skillId)
      } else if (r.skillId === 83 && r.auraRange === 0) {
        poisonExplosionRangeZeroCount++
      }
      if (/^[0-9a-f]{16}$/.test(r.allSrvCalcsHash)) allSrvHashes.add(r.allSrvCalcsHash)
    }
    let badSkillSlvlCount = 0
    for (const slvls of effSlvlsBySkill.values()) {
      if (slvls.size !== 60) {
        badSkillSlvlCount++
        continue
      }
      for (let lv = 1; lv <= 60; lv++) {
        if (!slvls.has(lv)) {
          badSkillSlvlCount++
          break
        }
      }
    }
    expect(effSlvlsBySkill.size).toBe(210)
    expect(skillCalcRecords.length).toBe(12600)
    expect(badSkillSlvlCount).toBe(0)
    expect(badEffInvariants).toBe(0)
    expect(bonusSlvlPosCount).toBeGreaterThan(10000)
    expect([...calcSlotsSeen].sort((a, b) => a - b)).toEqual([...K_ALL_SRV_CALC_SLOT_OFFS])
    expect(auraLenSkills.size).toBe(46)
    expect(auraLenPosCount).toBe(2760)
    expect(auraRangePosSkills.size).toBe(59)
    expect(auraRangePosCount).toBe(3540)
    expect(poisonExplosionRangeZeroCount).toBe(60)
    expect(allSrvHashes.size).toBeGreaterThan(5000)
  })

  it('Block 2 (K6 #2028): enforces scenario-only coverage (scenarioCovered), per-file hit sum, and disjoint unreachable registry across 3,331 D2Game + 1,479 D2Common = 4,810', () => {
    const manifestDoc = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as ManifestDoc
    const manifestD2Game = new Set<number>()
    const manifestD2Common = new Set<number>()
    for (const fn of manifestDoc.functions) {
      const va = Number.parseInt(fn.va, 16) >>> 0
      if (fn.module === 'D2Game') manifestD2Game.add(va)
      else if (fn.module === 'D2Common') manifestD2Common.add(va)
    }
    const allManifestVas = new Set<number>([...manifestD2Game, ...manifestD2Common])

    expect(manifestD2Game.size).toBe(3331)
    expect(manifestD2Common.size).toBe(1479)
    expect(manifestD2Game.size + manifestD2Common.size).toBe(4810)

    const allCoverageFiles = walkFilesBySuffix(ORACLE_FIXTURES_DIR, '.coverage.ndjson.gz')
    const coverageFiles = allCoverageFiles.filter(
      (p) => relative(REPO_ROOT, dirname(p)) !== 'tests/fixtures/oracle/k9-coverage',
    )
    const k9CoverageFiles = allCoverageFiles.filter(
      (p) => relative(REPO_ROOT, dirname(p)) === 'tests/fixtures/oracle/k9-coverage',
    )
    const scenarioJsonsByStem = findScenarioJsonFilesByStem()
    const d2GameScenarioCovered = new Set<number>()
    const d2CommonScenarioCovered = new Set<number>()
    const provenanceProblems: string[] = []
    let totalPerFileHitRows = 0

    for (const covPath of coverageFiles) {
      const rel = relative(REPO_ROOT, covPath)
      const stem = basename(covPath, '.coverage.ndjson.gz')
      const sameDirOracle = covPath.replace(/\.coverage\.ndjson\.gz$/, '.oracle.ndjson.gz')
      const legacyOracle = join(ORACLE_FIXTURES_DIR, 'golden', `${stem}.oracle.ndjson.gz`)
      const relDir = relative(REPO_ROOT, dirname(covPath))
      const hasLegacyOracle =
        (relDir === 'tests/fixtures/oracle/k1/replay' || relDir === 'tests/fixtures/oracle/k3/replay') &&
        existsSync(legacyOracle)
      if (!existsSync(sameDirOracle) && !hasLegacyOracle) {
        provenanceProblems.push(`${rel}:missing-oracle`)
      }
      const scns = scenarioJsonsByStem.get(stem) ?? []
      if (scns.length !== 1) {
        provenanceProblems.push(`${rel}:scenario-json-count=${scns.length}`)
      }

      const lines = gunzipSync(readFileSync(covPath))
        .toString('utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      let hdrHit = -1
      let hdrEntries = -1
      let hdrOtherThreads = -1
      let vaRowCount = 0
      for (const line of lines) {
        const obj = JSON.parse(line) as {
          k?: string
          m?: string
          va?: string
          hit?: number
          entries?: number
          otherThreadHits?: number
        }
        if (obj.k === 'hdr') {
          hdrHit = obj.hit ?? -1
          hdrEntries = obj.entries ?? -1
          hdrOtherThreads = obj.otherThreadHits ?? 0
          continue
        }
        vaRowCount++
        totalPerFileHitRows++
        if (obj.m === 'D2Game' && obj.va) {
          const va = Number.parseInt(obj.va, 16) >>> 0
          if (manifestD2Game.has(va)) d2GameScenarioCovered.add(va)
        } else if (obj.m === 'D2Common' && obj.va) {
          const va = Number.parseInt(obj.va, 16) >>> 0
          if (manifestD2Common.has(va)) d2CommonScenarioCovered.add(va)
        }
      }
      if (hdrHit !== vaRowCount) provenanceProblems.push(`${rel}:hdr.hit(${hdrHit})!=rows(${vaRowCount})`)
      if (hdrEntries !== 4810) provenanceProblems.push(`${rel}:hdr.entries(${hdrEntries})!=4810`)
      if (hdrOtherThreads !== 0) provenanceProblems.push(`${rel}:otherThreadHits=${hdrOtherThreads}`)
    }

    expect(provenanceProblems).toEqual([])
    expect(coverageFiles.length).toBe(53)
    expect(totalPerFileHitRows).toBe(64709)
    expect(d2GameScenarioCovered.size).toBe(2194)
    expect(d2CommonScenarioCovered.size).toBe(1322)

    // Fold Tier 3 INT3 coverage from manifest-verified zero-divergence K9 play recordings (#2108 / #2126).
    const k9Check = checkPlayCoverageDirectory({})
    expect(k9Check.errors).toEqual([])
    expect(k9Check.ok).toBe(true)
    expect(k9CoverageFiles.length).toBe(384)
    let k9PerFileHitRows = 0
    for (const covPath of k9CoverageFiles) {
      const lines = gunzipSync(readFileSync(covPath))
        .toString('utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      for (const line of lines) {
        const obj = JSON.parse(line) as { k?: string; m?: string; va?: string }
        if (obj.k === 'hdr') continue
        k9PerFileHitRows++
        if (obj.m === 'D2Game' && obj.va) {
          const va = Number.parseInt(obj.va, 16) >>> 0
          if (manifestD2Game.has(va)) d2GameScenarioCovered.add(va)
        } else if (obj.m === 'D2Common' && obj.va) {
          const va = Number.parseInt(obj.va, 16) >>> 0
          if (manifestD2Common.has(va)) d2CommonScenarioCovered.add(va)
        }
      }
    }
    expect(k9PerFileHitRows).toBe(513517)
    expect(d2GameScenarioCovered.size).toBe(3026)
    expect(d2CommonScenarioCovered.size).toBe(1399)
    // Ratcheted Tier 3 coverage floor after closing #2126 SP-reachable tail to 0: strictly >= 4,416 / 4,810 (>= 91.80%)
    expect(d2GameScenarioCovered.size + d2CommonScenarioCovered.size).toBeGreaterThanOrEqual(4416)
    expect(((d2GameScenarioCovered.size + d2CommonScenarioCovered.size) * 100) / 4810).toBeGreaterThanOrEqual(91.8)

    const registryDoc = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')) as RegistryDoc
    expect(registryDoc.schema).toBe('d2w-k6-scenario-unreached-v1')
    expect(registryDoc.manifestD2GameTotal).toBe(3331)
    expect(registryDoc.manifestD2CommonTotal).toBe(1479)
    expect(registryDoc.d2GameScenarioExecuted).toBe(3026)
    expect(registryDoc.d2GameUncoveredRegistered).toBe(305)
    expect(registryDoc.d2CommonScenarioExecuted).toBe(1399)
    expect(registryDoc.d2CommonUncoveredRegistered).toBe(80)
    expect(registryDoc.totalUnreachedRegistered).toBe(385)
    expect(registryDoc.structuralCount).toBe(385)
    expect(registryDoc.spReachableCount).toBe(0)
    expect(registryDoc.entries.length).toBe(385)

    const todoRe =
      /\b(?:TODO|TBD|WIP|FIXME|XXX|not\s+yet|planned|later|deferred|unrecorded|future|no\s+time|out\s+of\s+time)\b|尚未|待补|暂未|暂不|后续|未录|没时间|以后再/i
    const kbPathRe = /(?<![A-Za-z0-9_/-])(kb\/[A-Za-z0-9_./-]+\.md)\b/g
    const vaTokenRe = /0x6F[0-9A-Fa-f]{6}/gi
    const ordTblOpRe =
      /(?:(?<![A-Za-z0-9_])ordinal\s+#?|#)\d{5}(?![0-9A-Za-z_])|(?:table|vtable|dispatch|jump)(?:\[\d+\])?\s*(?:@|at)?\s*0x6F[89A-Fa-f][0-9A-Fa-f]{5}(?![0-9A-Za-z_])|(?:C2S|S2C|packet|opcode)\s+0x[0-9A-Fa-f]{2}(?![0-9A-Za-z_])/i

    const d2GameRegistered = new Set<number>()
    const d2CommonRegistered = new Set<number>()
    const unknownRegistryVas: string[] = []
    const duplicateRegistryEntries: string[] = []
    let shortReasonCount = 0
    let todoReasonCount = 0
    let missingCitationCount = 0

    for (const entry of registryDoc.entries) {
      const va = Number.parseInt(entry.va, 16) >>> 0
      const targetSet = entry.module === 'D2Game' ? manifestD2Game : manifestD2Common
      const regSet = entry.module === 'D2Game' ? d2GameRegistered : d2CommonRegistered
      if (!targetSet.has(va)) unknownRegistryVas.push(`${entry.module}:${entry.va}`)
      if (regSet.has(va)) duplicateRegistryEntries.push(`${entry.module}:${entry.va}`)
      regSet.add(va)

      const reason = entry.reason.trim()
      const combined = `${entry.reason} ${entry.evidence}`
      if (reason.length < 30 && Buffer.byteLength(reason, 'utf8') < 45) shortReasonCount++
      if (todoRe.test(combined)) todoReasonCount++

      const kbRefs = [...combined.matchAll(kbPathRe)].map((m) => m[1]!)
      const hasValidKb = kbRefs.some((p) => existsSync(join(REPO_ROOT, p)))
      const hasOtherVa = [...combined.matchAll(vaTokenRe)]
        .map((m) => Number.parseInt(m[0], 16) >>> 0)
        .some((v) => v !== va && allManifestVas.has(v))
      const strippedSelf = combined.replace(new RegExp(`(?:0x)?${va.toString(16).padStart(8, '0')}`, 'gi'), '<SELF>')
      if (!hasValidKb && !hasOtherVa && !ordTblOpRe.test(strippedSelf)) {
        missingCitationCount++
      }
    }

    const d2GameMissing = [...manifestD2Game].filter((v) => !d2GameScenarioCovered.has(v) && !d2GameRegistered.has(v))
    const d2GameStale = [...d2GameRegistered].filter((v) => d2GameScenarioCovered.has(v))
    const d2CommonMissing = [...manifestD2Common].filter(
      (v) => !d2CommonScenarioCovered.has(v) && !d2CommonRegistered.has(v),
    )
    const d2CommonStale = [...d2CommonRegistered].filter((v) => d2CommonScenarioCovered.has(v))

    expect(d2GameRegistered.size).toBe(305)
    expect(d2CommonRegistered.size).toBe(80)
    expect(d2GameScenarioCovered.size + d2GameRegistered.size).toBe(3331)
    expect(d2CommonScenarioCovered.size + d2CommonRegistered.size).toBe(1479)
    expect(
      d2GameScenarioCovered.size + d2GameRegistered.size + d2CommonScenarioCovered.size + d2CommonRegistered.size,
    ).toBe(4810)
    expect(d2GameMissing.length).toBe(0)
    expect(d2GameStale.length).toBe(0)
    expect(d2CommonMissing.length).toBe(0)
    expect(d2CommonStale.length).toBe(0)
    expect(unknownRegistryVas.length).toBe(0)
    expect(duplicateRegistryEntries.length).toBe(0)
    expect(shortReasonCount).toBe(0)
    expect(todoReasonCount).toBe(0)
    expect(missingCitationCount).toBe(0)
  })

  it('Block 3 (K4 #2034): enforces server-reachable S2C opcodes (176 = 122 reachable + 54 excluded) and golden S2C coverage (90 / 122)', () => {
    const stripMd = (s: string): string => s.replace(/[*`_~]+/g, '').trim()
    const splitRow = (ln: string): string[] => {
      let s = ln.trim()
      if (s.startsWith('|')) s = s.slice(1)
      if (s.endsWith('|')) s = s.slice(0, -1)
      return s.split('|').map(stripMd)
    }

    const opHdrRe = /op(?:code)?|操作码|包号|包类型|hex|byte/i
    const statusHdrRe = /status|reach|状态|可达|分类|归类|verdict|state|in.?list|server/i
    const iconPfx = '(?:[\\u2705\\u274c\\u26a0\\u{1f7e1}\\u{1f7e2}\\u{1f534}]\\ufe0f?\\s*)?'
    const reachRe = new RegExp(
      `^${iconPfx}(?:(?:服务端可达|单机可达|可达|多人可达|仅多人)|(?:reachable|server[- ]?reachable|sp[- ]?reachable|mp[- ]?reachable|yes|in[- ]?list|included|mp[- ]?only|multiplayer[- ]?only)\\b)`,
      'iu',
    )
    const exclRe = new RegExp(
      `^${iconPfx}(?:(?:服务端不可达|不可达|排除|仅客户端|无发包点|未实现|空槽|保留)|(?:unreachable|not[- ]?reachable|server[- ]?unreachable|excluded|no|unused|reserved|unframeable|size\\s*0|client[- ]?only|no[- ]?send[- ]?site|n\\/?a)\\b)`,
      'iu',
    )
    const sepRe = /^\|\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/
    const vaRe = /0x6F[89A-Fa-f][0-9A-Fa-f]{5}(?![0-9A-Za-z_])/i
    const kbRefRe = /(?<![A-Za-z0-9_/-])(kb\/[A-Za-z0-9_./-]+\.md)\b/g
    const exclEvidRe =
      /D2Game\.dll|D2Net\.dll|D2Client\.dll|0xA900|size.?table|no send.?site|无发包|0x6FCAA3E0|MCP|BNet|Realm|client.?only|仅客户端|未实现|无发送/i
    const listEvidRe = /D2Game|D2Net|0x6FCAA3E0|send|发包|queue/i

    const lines = readFileSync(KB_OPCODE_PATH, 'utf8').split(/\r?\n/)
    const reachableOpcodes = new Set<number>()
    const excludedOpcodes = new Set<number>()
    const rowsEvidence = new Map<number, Array<{ cls: 'LIST' | 'EXCL'; text: string }>>()
    const outOfRange: string[] = []
    const ambiguousRows: string[] = []
    let curHeadingCls: 'LIST' | 'EXCL' | null = null

    let i = 0
    while (i < lines.length) {
      const ln = lines[i]!.trim()
      if (ln.startsWith('#')) {
        const ht = stripMd(ln.replace(/^#+/, '').trim())
        if (/不可达|排除|unreachable|excluded/i.test(ht)) curHeadingCls = 'EXCL'
        else if (/可达|reachable/i.test(ht)) curHeadingCls = 'LIST'
        else curHeadingCls = null
        i++
        continue
      }
      if (ln.startsWith('|') && i + 1 < lines.length && sepRe.test(lines[i + 1]!.trim())) {
        const hdrs = splitRow(ln)
        let opCol = hdrs.findIndex((h) => opHdrRe.test(h))
        const statusCol = hdrs.findIndex((h) => statusHdrRe.test(h))
        i += 2
        const bodyRows: string[][] = []
        while (i < lines.length && lines[i]!.trim().startsWith('|')) {
          bodyRows.push(splitRow(lines[i]!))
          i++
        }
        if (statusCol < 0 && curHeadingCls === null) continue
        const explicitOpHdr = opCol >= 0
        if (opCol < 0) {
          for (const r of bodyRows) {
            for (let ci = 0; ci < Math.min(2, r.length); ci++) {
              if (/^0[xX][0-9A-Fa-f]{2}$/.test(r[ci]!)) {
                opCol = ci
                break
              }
            }
            if (opCol >= 0) break
          }
        }
        if (opCol < 0) continue

        for (const r of bodyRows) {
          if (opCol >= r.length) continue
          const cell = r[opCol]!
          let mHex = /^0[xX]([0-9A-Fa-f]{2,4})$/.exec(cell)
          if (!mHex && explicitOpHdr) mHex = /^([0-9A-Fa-f]{2})$/.exec(cell)
          if (!mHex) continue
          const op = Number.parseInt(mHex[1]!, 16)
          if (op < 0 || op >= 176) {
            outOfRange.push(cell)
            continue
          }
          let cls: 'LIST' | 'EXCL'
          if (statusCol >= 0) {
            const sc = r[statusCol] ?? ''
            if (reachRe.test(sc)) cls = 'LIST'
            else if (exclRe.test(sc)) cls = 'EXCL'
            else {
              ambiguousRows.push(`0x${op.toString(16).toUpperCase().padStart(2, '0')}:${sc}`)
              continue
            }
          } else {
            cls = curHeadingCls!
          }
          const otherText = r.filter((_, ci) => ci !== opCol && ci !== statusCol).join(' | ')
          if (cls === 'LIST') reachableOpcodes.add(op)
          else excludedOpcodes.add(op)
          const arr = rowsEvidence.get(op) ?? []
          arr.push({ cls, text: otherText })
          rowsEvidence.set(op, arr)
        }
      } else {
        i++
      }
    }

    const overlap: number[] = []
    const missing: number[] = []
    for (let op = 0; op < 176; op++) {
      if (reachableOpcodes.has(op) && excludedOpcodes.has(op)) overlap.push(op)
      if (!reachableOpcodes.has(op) && !excludedOpcodes.has(op)) missing.push(op)
    }

    const d2NetBuf = readFileSync(D2NET_DLL_PATH)
    const sizeZero = new Set<number>()
    for (let op = 0; op < 176; op++) {
      if (d2NetBuf.readInt32LE(0xa900 + op * 4) === 0) sizeZero.add(op)
    }
    const sizeZeroNotExcluded = [...sizeZero].filter((op) => !excludedOpcodes.has(op))

    const hasValidKb = (t: string): boolean => [...t.matchAll(kbRefRe)].some((m) => existsSync(join(REPO_ROOT, m[1]!)))
    const exclMissingEvidence: number[] = []
    for (const op of excludedOpcodes) {
      if (sizeZero.has(op)) continue
      const texts = (rowsEvidence.get(op) ?? [])
        .filter((e) => e.cls === 'EXCL')
        .map((e) => e.text)
        .join(' ')
      const ok = vaRe.test(texts) || hasValidKb(texts) || (exclEvidRe.test(texts) && texts.trim().length >= 15)
      if (!ok) exclMissingEvidence.push(op)
    }
    const listMissingEvidence: number[] = []
    for (const op of reachableOpcodes) {
      const texts = (rowsEvidence.get(op) ?? [])
        .filter((e) => e.cls === 'LIST')
        .map((e) => e.text)
        .join(' ')
      const ok = vaRe.test(texts) || hasValidKb(texts) || (listEvidRe.test(texts) && texts.trim().length >= 10)
      if (!ok) listMissingEvidence.push(op)
    }

    const goldenFiles = walkFilesBySuffix(ORACLE_FIXTURES_DIR, '.oracle.ndjson.gz')
    const goldenOpcodes = new Set<number>()
    for (const gf of goldenFiles) {
      const glines = gunzipSync(readFileSync(gf))
        .toString('utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      for (let gi = 1; gi < glines.length; gi++) {
        const row = JSON.parse(glines[gi]!) as { s2c?: string[] }
        for (const hex of row.s2c ?? []) {
          if (hex.length >= 2) goldenOpcodes.add(Number.parseInt(hex.slice(0, 2), 16))
        }
      }
    }
    const goldenNotInReachable = [...goldenOpcodes].filter((op) => !reachableOpcodes.has(op))
    const goldenCoveredInList = new Set<number>([...goldenOpcodes].filter((op) => reachableOpcodes.has(op)))
    const uncoveredReachableCount = [...reachableOpcodes].filter((op) => !goldenOpcodes.has(op)).length

    expect(reachableOpcodes.size + excludedOpcodes.size).toBe(176)
    expect(reachableOpcodes.size).toBe(122)
    expect(excludedOpcodes.size).toBe(54)
    expect(sizeZero.size).toBe(37)
    expect(sizeZeroNotExcluded.length).toBe(0)
    expect(overlap.length).toBe(0)
    expect(missing.length).toBe(0)
    expect(outOfRange.length).toBe(0)
    expect(ambiguousRows.length).toBe(0)
    expect(exclMissingEvidence.length).toBe(0)
    expect(listMissingEvidence.length).toBe(0)
    expect(goldenFiles.length).toBe(53)
    expect(goldenNotInReachable.length).toBe(0)
    expect(goldenCoveredInList.size).toBe(90)
    expect(uncoveredReachableCount).toBe(32)
  })

  it('Block 4 (K6 #2030): enforces frozen 105-row depth list across both JSON & Markdown ledgers plus live dual-wired mem_delta deepened audit', () => {
    const manifestDoc = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as ManifestDoc
    const manifestD2Game = new Map<string, number>()
    for (const fn of manifestDoc.functions) {
      if (fn.module === 'D2Game') {
        manifestD2Game.set(fmtVa(Number.parseInt(fn.va, 16)), fn.size)
      }
    }

    const depthLedger = JSON.parse(readFileSync(DEPTH_LEDGER_JSON_PATH, 'utf8')) as DepthLedgerDoc
    const jsonRows = depthLedger.d2game_105
    const jsonDistinctVas = new Set<string>()
    let jsonLarge1000Count = 0
    let nonManifestOrSmallCount = 0
    const jsonRowByVa = new Map<string, DepthRowJson>()
    for (const row of jsonRows) {
      const va = fmtVa(Number.parseInt(row.va, 16))
      jsonDistinctVas.add(va)
      jsonRowByVa.set(va, row)
      const mfSize = manifestD2Game.get(va)
      if (mfSize === undefined || mfSize < 500 || mfSize !== row.size) {
        nonManifestOrSmallCount++
      }
      if (row.size >= 1000) jsonLarge1000Count++
    }

    // Also parse docs/oracle/k6-depth/depth-2030-ledger.md Table 3 so mut-scope.py depth fails on EITHER file
    const mdLines = readFileSync(DEPTH_LEDGER_MD_PATH, 'utf8').split(/\r?\n/)
    let inTable3 = false
    const mdTable3Rows: Array<{ va: string; size: number; casesBase: number; casesNow: number; deepened: string }> = []
    for (const line of mdLines) {
      const trimmed = line.trim()
      if (trimmed.startsWith('## Table 3')) {
        inTable3 = true
        continue
      }
      if (inTable3 && trimmed.startsWith('## ')) {
        inTable3 = false
        continue
      }
      if (!inTable3 || !trimmed.startsWith('|')) continue
      const cells = trimmed
        .slice(1, trimmed.endsWith('|') ? -1 : undefined)
        .split('|')
        .map((c) => c.trim().replace(/^`+|`+$/g, '').trim())
      if (cells.length >= 8 && /^0x6F[CD][0-9A-F]{5}$/.test(cells[0]!)) {
        const bef = cells[4]!.split('/').map((x) => Number.parseInt(x.trim(), 10))
        const aft = cells[5]!.split('/').map((x) => Number.parseInt(x.trim(), 10))
        mdTable3Rows.push({
          va: cells[0]!,
          size: Number.parseInt(cells[2]!, 10),
          casesBase: bef[0]!,
          casesNow: aft[0]!,
          deepened: cells[7]!,
        })
      }
    }
    const mdDistinctVas = new Set<string>(mdTable3Rows.map((r) => r.va))
    let mdLarge1000Count = 0
    const jsonVsMdMismatches: string[] = []
    for (const mr of mdTable3Rows) {
      if (mr.size >= 1000) mdLarge1000Count++
      const jr = jsonRowByVa.get(mr.va)
      if (!jr) {
        jsonVsMdMismatches.push(`md-only:${mr.va}`)
      } else if (
        jr.size !== mr.size ||
        jr.cases_base !== mr.casesBase ||
        jr.cases_now !== mr.casesNow ||
        (jr.deepened ? 'yes' : 'no') !== mr.deepened
      ) {
        jsonVsMdMismatches.push(`mismatch:${mr.va}`)
      }
    }

    // Dual-wiring check across tests/oracle/k6* and tools/oracle/k6*
    const k6VectorFiles: string[] = []
    for (const entry of readdirSync(ORACLE_FIXTURES_DIR).sort()) {
      if (!entry.startsWith('k6')) continue
      const dir = join(ORACLE_FIXTURES_DIR, entry)
      if (!statSync(dir).isDirectory()) continue
      for (const fname of readdirSync(dir).sort()) {
        if (fname.includes('vectors') && fname.endsWith('.ndjson.gz')) {
          k6VectorFiles.push(join(dir, fname))
        }
      }
    }
    const testBlobs: string[] = []
    const testsOracleDir = join(REPO_ROOT, 'tests/oracle')
    for (const entry of readdirSync(testsOracleDir).sort()) {
      if (!entry.startsWith('k6')) continue
      const dir = join(testsOracleDir, entry)
      if (!statSync(dir).isDirectory()) continue
      for (const fname of readdirSync(dir).sort()) {
        if (fname.endsWith('.test.ts')) testBlobs.push(stripJsComments(readFileSync(join(dir, fname), 'utf8')))
      }
    }
    const testText = testBlobs.join('\n')

    const emitBlobs: string[] = []
    const toolsOracleDir = join(REPO_ROOT, 'tools/oracle')
    for (const entry of readdirSync(toolsOracleDir).sort()) {
      if (!entry.startsWith('k6') && entry !== 'vectors') continue
      const dir = join(toolsOracleDir, entry)
      if (!statSync(dir).isDirectory()) continue
      for (const fname of readdirSync(dir).sort()) {
        if (!fname.endsWith('.sh')) continue
        if (entry === 'vectors' && (!fname.startsWith('run-') || !fname.endsWith('-emitter.sh'))) continue
        emitBlobs.push(stripShComments(readFileSync(join(dir, fname), 'utf8')))
      }
    }
    const emitText = emitBlobs.join('\n')

    const unwiredK6VectorFiles: string[] = []
    for (const vf of k6VectorFiles) {
      const bn = basename(vf)
      const stem = bn.slice(0, -'.ndjson.gz'.length)
      const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pat = new RegExp(`(?<![A-Za-z0-9_.-])(?:${esc(bn)}|${esc(stem)})(?![A-Za-z0-9_.-])`)
      if (!pat.test(testText) || !pat.test(emitText)) {
        unwiredK6VectorFiles.push(relative(REPO_ROOT, vf))
      }
    }

    // Live mem_delta recomputation matching acc.py --mode b08
    const liveByVa = new Map<string, Array<{ hi: string; hu: string; asserted: boolean }>>()
    for (const vf of k6VectorFiles) {
      const lines = gunzipSync(readFileSync(vf)).toString('utf8').split('\n')
      for (const ln of lines) {
        const trimmed = ln.trim()
        if (!trimmed) continue
        const o = JSON.parse(trimmed) as Record<string, unknown>
        if (typeof o.va !== 'string') continue
        let iObj: unknown
        let uObj: unknown
        let asserted = false
        if ('caseIdx' in o) {
          iObj = [o.tsArgs ?? null, o.extraCaps ?? null, o.preMem ?? null]
          asserted = Boolean(o.asserted)
          uObj = [
            o.ret ?? null,
            computeMemDelta(o.preMem, o.postMem),
            (o.heapHex as string | undefined) ?? '',
            asserted,
            (o.assertLine as number | undefined) ?? 0,
          ]
        } else {
          const ins = (o.inputs as Record<string, unknown> | undefined) ?? {}
          const outs = (o.outputs as Record<string, unknown> | undefined) ?? {}
          asserted = Boolean(outs.asserted) || Boolean(o.expectedAssert)
          const extraOuts: Record<string, unknown> = {}
          for (const k of Object.keys(outs)) {
            if (k !== 'workHex') extraOuts[k] = outs[k]
          }
          iObj = ins
          uObj = [extraOuts, computeMemDelta(ins.workHex, outs.workHex), asserted, o.expectedAssert ?? null]
        }
        const va = fmtVa(Number.parseInt(o.va, 16))
        const arr = liveByVa.get(va) ?? []
        arr.push({
          hi: sha1Hex(canonicalJson(iObj)),
          hu: sha1Hex(canonicalJson(uObj)),
          asserted,
        })
        liveByVa.set(va, arr)
      }
    }

    let verifiedDeepenedCount = 0
    let flaggedDeepenedCount = 0
    const liveVsLedgerMismatches: string[] = []
    for (const row of jsonRows) {
      const va = fmtVa(Number.parseInt(row.va, 16))
      const live = liveByVa.get(va) ?? []
      const okIn = new Set<string>()
      const okOut = new Set<string>()
      const allIn = new Set<string>()
      let okTotal = 0
      let assTotal = 0
      for (const c of live) {
        allIn.add(c.hi)
        if (c.asserted) {
          assTotal++
        } else {
          okTotal++
          okIn.add(c.hi)
          okOut.add(c.hu)
        }
      }
      const flags: string[] = []
      if (live.length > 0 && allIn.size < live.length) flags.push('dup-inputs')
      if (live.length === 0) flags.push('zero-cases')
      if (live.length > 0 && okTotal === 0) flags.push('all-fog-assert')
      if (assTotal > row.asserted_base) flags.push('new-fog-assert')
      if (okTotal > 1 && okOut.size === 1) flags.push('all-outputs-identical')
      if (row.distinct_ok_base === 0 && okIn.size < 2) flags.push('too-few-non-assert-cases')

      if (flags.length > 0) flaggedDeepenedCount++
      if (okIn.size > row.distinct_ok_base && okIn.size >= 2 && flags.length === 0) {
        verifiedDeepenedCount++
      }
      if (live.length !== row.cases_now || okIn.size !== row.distinct_ok_now || okOut.size !== row.distinct_out_ok_now) {
        liveVsLedgerMismatches.push(`${va}:live(${live.length}/${okIn.size}/${okOut.size})`)
      }
    }

    expect(jsonRows.length).toBe(105)
    expect(jsonDistinctVas.size).toBe(105)
    expect(jsonLarge1000Count).toBe(22)
    expect(mdTable3Rows.length).toBe(105)
    expect(mdDistinctVas.size).toBe(105)
    expect(mdLarge1000Count).toBe(22)
    expect(nonManifestOrSmallCount).toBe(0)
    expect(jsonVsMdMismatches).toEqual([])
    expect(k6VectorFiles.length).toBe(38)
    expect(unwiredK6VectorFiles.length).toBe(0)
    expect(verifiedDeepenedCount).toBe(105)
    expect(flaggedDeepenedCount).toBe(0)
    expect(liveVsLedgerMismatches).toEqual([])
  })

  it(
    'Block 5 (K6 #2029 / K9 #2108): verifies K6 scenario horizon inventory (all 34/34 K6 recordings, 37,930 frames), full-AST VA-trace gate, and frozen pre-boot exemptions',
    () => {
      const horizonDirs = ['k6', 'k6-s2', 'k6-s2c', 'k6-s3', 'k6-s4']
      let horizonScenarioCount = 0
      let horizonTotalFrames = 0
      const horizonMismatches: string[] = []

      for (const sub of horizonDirs) {
        const dir = join(ORACLE_FIXTURES_DIR, sub)
        const horizons = JSON.parse(readFileSync(join(dir, 'horizons.json'), 'utf8')) as Record<
          string,
          { bootFrame: number; strict: number; pos: number }
        >
        for (const [stem, h] of Object.entries(horizons)) {
          horizonScenarioCount++
          const gLines = gunzipSync(readFileSync(join(dir, `${stem}.oracle.ndjson.gz`)))
            .toString('utf8')
            .split('\n')
            .filter((l) => l.trim().length > 0)
          const lastRow = JSON.parse(gLines[gLines.length - 1]!) as { frame?: number; f?: number }
          const goldenLastFrame = lastRow.frame ?? lastRow.f ?? gLines.length - 1
          horizonTotalFrames += gLines.length - 1
          if (h.bootFrame !== 2 || h.strict !== goldenLastFrame || h.pos !== goldenLastFrame) {
            horizonMismatches.push(`${sub}/${stem}:boot=${h.bootFrame},strict=${h.strict},pos=${h.pos},last=${goldenLastFrame}`)
          }
        }
      }

      const allK6Dirs = ['k6', 'k6-s2', 'k6-s2c', 'k6-s3', 'k6-s4']
      let k6TotalRecordings = 0
      let k6TotalFrames = 0
      const k6HeaderProblems: string[] = []
      for (const sub of allK6Dirs) {
        const dir = join(ORACLE_FIXTURES_DIR, sub)
        for (const fname of readdirSync(dir).sort()) {
          if (!fname.endsWith('.oracle.ndjson.gz')) continue
          k6TotalRecordings++
          const gLines = gunzipSync(readFileSync(join(dir, fname)))
            .toString('utf8')
            .split('\n')
            .filter((l) => l.trim().length > 0)
          const hdr = JSON.parse(gLines[0]!) as { source?: string; s2c?: boolean }
          if (hdr.source !== 'oracle' || hdr.s2c !== true) {
            k6HeaderProblems.push(`${sub}/${fname}:source=${String(hdr.source)},s2c=${String(hdr.s2c)}`)
          }
          k6TotalFrames += gLines.length - 1
        }
      }

      const vaTraceRes = spawnSync(
        'python3',
        ['-B', 'tools/oracle/callgraph/instrument-va-trace.py', '--check', '--json'],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      )
      expect(vaTraceRes.status, vaTraceRes.stderr).toBe(0)
      const vaTraceReport = JSON.parse(vaTraceRes.stdout) as {
        ok: boolean
        expectedBoundSymbols: number
        expectedBoundVas: number
        instrumentedSymbols: number
        legitimateHits: number
        uniqueLegitVas: number
        dirtyPass1Files: number
        auditedFiles: number
        violations: unknown[]
      }

      const freezeReport = verifyK6PrebootExemptionsFreeze113c(
        readFileSync(K6_PREBOOT_EXEMPTIONS_PATH_113C, 'utf8'),
      )

      expect(horizonScenarioCount).toBe(34)
      expect(horizonTotalFrames).toBe(37930)
      expect(horizonMismatches).toEqual([])
      expect(k6TotalRecordings).toBe(34)
      expect(k6TotalFrames).toBe(37930)
      expect(k6HeaderProblems).toEqual([])
      expect(vaTraceReport.ok).toBe(true)
      expect(vaTraceReport.expectedBoundSymbols).toBe(4804)
      expect(vaTraceReport.expectedBoundVas).toBe(4810)
      expect(vaTraceReport.instrumentedSymbols).toBe(4804)
      expect(vaTraceReport.legitimateHits).toBe(4810)
      expect(vaTraceReport.uniqueLegitVas).toBe(4810)
      expect(vaTraceReport.dirtyPass1Files).toBe(0)
      // The gate audits the whole repository: exactly the source files git knows about (tracked or
      // untracked-and-not-ignored), minus the gate script itself.
      const repoSources = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
      expect(repoSources.status, repoSources.stderr).toBe(0)
      const expectedAuditedFiles = repoSources.stdout
        .split('\0')
        .filter((f) => /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f))
        .filter((f) => f !== 'tools/oracle/callgraph/audit-va-trace-ast.mjs').length
      expect(vaTraceReport.auditedFiles).toBe(expectedAuditedFiles)
      expect(vaTraceReport.violations).toEqual([])
      expect(freezeReport).toEqual(K6_PREBOOT_EXEMPTIONS_FREEZE_113C)
    },
    240_000,
  )

  it('Block 6 (#2035): enforces doc-vs-artifact consistency on docs/oracle/function-map.md and non-union headline on docs/oracle/k6-coverage/README.md', () => {
    const manifestDoc = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as ManifestDoc
    const { sccCount, layers, maxTopoLevel } = recomputeTarjanTopo(manifestDoc.functions)
    const goldenCount = walkFilesBySuffix(ORACLE_FIXTURES_DIR, '.oracle.ndjson.gz').length
    const d2GameCount = manifestDoc.functions.filter((f) => f.module === 'D2Game').length
    const d2CommonCount = manifestDoc.functions.filter((f) => f.module === 'D2Common').length
    const unportedCount = manifestDoc.functions.filter((f) => f.status === 'unported').length
    const portedCount = manifestDoc.functions.filter((f) => f.status === 'ported').length
    const diffVerifiedCount = manifestDoc.functions.filter((f) => f.status === 'diff-verified').length

    expect(sccCount).toBe(4285)
    expect(layers).toBe(37)
    expect(maxTopoLevel).toBe(36)
    expect(goldenCount).toBe(53)

    const doc = readFileSync(FUNCTION_MAP_PATH, 'utf8')
    const flat = doc.replace(/\n>\s?/g, ' ')
    const nRaw = '[*`]*(?<![A-Za-z0-9])(\\d[\\d,]*)'
    const nTok = `${nRaw}[*\`]*`
    const tbl = '^\\|\\s*(?:\\d+\\s*\\|\\s*)?'

    const familyPats: Record<string, RegExp[]> = {
      sccs: [
        new RegExp(`${nTok}\\s+(?:Tarjan\\s+)?SCCs?\\b`, 'gim'),
        new RegExp(`${tbl}[*\`]*(?:Tarjan\\s+)?SCCs?[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      layers: [
        new RegExp(`${nTok}\\s+(?:topological\\s+)?layers?\\b`, 'gim'),
        new RegExp(`${tbl}[*\`]*(?:Topological\\s+)?Layers?[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      layer_range_hi: [
        new RegExp(`layers?\\s+[*\`]*0\\.\\.(\\d+)[*\`]*`, 'gim'),
        new RegExp(`${tbl}[*\`]*Max\\s+Topo(?:logical)?\\s+Level[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      unported: [
        new RegExp(`${nTok}\\s+\`?unported\`?\\b`, 'gim'),
        new RegExp(`\\(${nTok}\\s+closure functions\\)\\s+remain`, 'gim'),
        new RegExp(`${tbl}[*\`]*unported[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      ported: [
        new RegExp(`${nTok}\\s+\`?ported\`?\\b`, 'gim'),
        new RegExp(`${tbl}[*\`]*ported[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      'diff-verified': [
        new RegExp(`${nTok}\\s+\`?diff-verified\`?\\b`, 'gim'),
        new RegExp(`${tbl}[*\`]*diff-verified[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      D2Game: [
        new RegExp(`\`?D2Game(?:\\.dll)?\`?\\s*\\(\\s*${nTok}\\s*\\)`, 'gim'),
        new RegExp(`D2Game(?:\\.dll)?\\s*[:：]\\s*${nTok}`, 'gim'),
        new RegExp(
          `[*\\\`]*D2Game\\.dll\\b[*\\\`]*\\s+${nRaw}(?![0-9A-Za-z_,])(?!\\.\\d)(?![*\`]*\\s*(?:\\+[^)\\n]*)?outside\\s+closure)[*\`]*`,
          'gim',
        ),
        new RegExp(
          `${nTok}\\s+[*\`]*D2Game(?:\\.dll)?\\b(?!\\.dll)(?![*\`]*\\s*(?:\\+[^)\\n]*)?outside\\s+closure)`,
          'gim',
        ),
        new RegExp(`${tbl}[*\`]*D2Game(?:\\.dll)?[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      D2Common: [
        new RegExp(`\`?D2Common(?:\\.dll)?\`?\\s*\\(\\s*${nTok}\\s*\\)`, 'gim'),
        new RegExp(`D2Common(?:\\.dll)?\\s*[:：]\\s*${nTok}`, 'gim'),
        new RegExp(
          `[*\\\`]*D2Common\\.dll\\b[*\\\`]*\\s+${nRaw}(?![0-9A-Za-z_,])(?!\\.\\d)(?![*\`]*\\s*(?:\\+[^)\\n]*)?outside\\s+closure)[*\`]*`,
          'gim',
        ),
        new RegExp(
          `${nTok}\\s+[*\`]*D2Common(?:\\.dll)?\\b(?!\\.dll)(?![*\`]*\\s*(?:\\+[^)\\n]*)?outside\\s+closure)`,
          'gim',
        ),
        new RegExp(`${tbl}[*\`]*D2Common(?:\\.dll)?[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      total: [
        new RegExp(`${nTok}\\s+reachable\\b`, 'gim'),
        new RegExp(`${tbl}[*\`]*(?:Total|Reachable(?:\\s+functions)?)[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
      golden_scenarios: [
        new RegExp(`Golden\\s+(?:scenarios|recordings)\\s*[:：]\\s*${nTok}`, 'gim'),
        new RegExp(`${tbl}[*\`]*Golden\\s+(?:scenarios|recordings)[*\`]*\\s*\\|\\s*${nTok}\\s*\\|`, 'gim'),
      ],
    }

    const parseIntVal = (s: string): number => Number.parseInt(s.replace(/,/g, ''), 10)
    const claims = new Map<string, number[]>()
    for (const [key, regexes] of Object.entries(familyPats)) {
      const seenSpans = new Set<string>()
      const vals: number[] = []
      for (const re of regexes) {
        for (const m of flat.matchAll(re)) {
          const spanKey = `${m.index}:${m[0].length}`
          if (seenSpans.has(spanKey)) continue
          seenSpans.add(spanKey)
          vals.push(parseIntVal(m[1]!))
        }
      }
      claims.set(key, vals)
    }

    const truthMap: Record<string, number> = {
      sccs: sccCount,
      layers,
      layer_range_hi: maxTopoLevel,
      unported: unportedCount,
      ported: portedCount,
      'diff-verified': diffVerifiedCount,
      D2Game: d2GameCount,
      D2Common: d2CommonCount,
      total: manifestDoc.functions.length,
      golden_scenarios: goldenCount,
    }

    const docContradictions: string[] = []
    for (const [key, want] of Object.entries(truthMap)) {
      const vals = claims.get(key) ?? []
      const uniq = [...new Set(vals)]
      if (uniq.length > 1) docContradictions.push(`${key}:disagree:${uniq.join(',')}`)
      for (const v of vals) {
        if (v !== want) docContradictions.push(`${key}:doc=${v},truth=${want}`)
      }
    }

    const topProse = doc.split('\n## ')[0] ?? doc
    const allScnRe = new RegExp(`(?:all|for the)\\s+${nTok}\\s+(?:golden\\s+)?scenarios\\b`, 'gi')
    for (const m of topProse.matchAll(allScnRe)) {
      const v = parseIntVal(m[1]!)
      if (v !== goldenCount) docContradictions.push(`top-all-scenarios:${v}!=${goldenCount}`)
    }
    for (const m of flat.matchAll(allScnRe)) {
      const v = parseIntVal(m[1]!)
      if (v > goldenCount) docContradictions.push(`body-all-scenarios:${v}>${goldenCount}`)
    }

    const requiredFamilies = ['sccs', 'layers', 'unported', 'D2Game', 'D2Common', 'total', 'golden_scenarios']
    for (const req of requiredFamilies) {
      if ((claims.get(req) ?? []).length === 0) docContradictions.push(`missing-family:${req}`)
    }

    const hasDraftTitle = /^#\s+.*\(\s*draft\s*\)/im.test(doc)
    const docSccs = claims.get('sccs')?.[0] ?? -1
    const docLayers = claims.get('layers')?.[0] ?? -1
    const docMaxTopoLevel = claims.get('layer_range_hi')?.[0] ?? -1
    const docTotal = claims.get('total')?.[0] ?? -1
    const docD2Game = claims.get('D2Game')?.[0] ?? -1
    const docD2Common = claims.get('D2Common')?.[0] ?? -1
    const docUnported = claims.get('unported')?.[0] ?? -1
    const docPorted = claims.get('ported')?.[0] ?? -1
    const docDiffVerified = claims.get('diff-verified')?.[0] ?? -1
    const docGoldenRecordings = claims.get('golden_scenarios')?.[0] ?? -1

    expect(hasDraftTitle).toBe(false)
    expect(docContradictions).toEqual([])
    expect(docSccs).toBe(4285)
    expect(docLayers).toBe(37)
    expect(docMaxTopoLevel).toBe(36)
    expect(docTotal).toBe(4810)
    expect(docD2Game).toBe(3331)
    expect(docD2Common).toBe(1479)
    expect(docUnported).toBe(0)
    expect(docPorted).toBe(0)
    expect(docDiffVerified).toBe(4810)
    expect(docGoldenRecordings).toBe(53)

    const k6ReadmeLines = readFileSync(K6_README_PATH, 'utf8').split(/\r?\n/)
    const k6Head25 = k6ReadmeLines.slice(0, 25).join('\n')
    const k6ReadmeHasUnionHeadline = /4,?810\s*\/\s*4,?810|100(?:\.0+)?\s*%/i.test(k6Head25)
    const k6ReadmeUnionHits = k6ReadmeLines.filter((ln) => /∪|\bunion\b|并集|100(?:\.0+)?\s*%/i.test(ln))
    expect(k6ReadmeHasUnionHeadline).toBe(false)
    expect(k6ReadmeUnionHits).toEqual([])
  })
})
