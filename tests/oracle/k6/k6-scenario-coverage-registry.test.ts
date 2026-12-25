import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { checkPlayCoverageDirectory } from '../../../tools/oracle/k6/collect-play-coverage.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

const MANIFEST_D2GAME_TOTAL = 3331
const MANIFEST_D2COMMON_TOTAL = 1479
const MANIFEST_COMBINED_TOTAL = 4810

const EXPECTED_D2GAME_SCENARIO_EXECUTED = 3026
const EXPECTED_D2COMMON_SCENARIO_EXECUTED = 1399
const EXPECTED_D2GAME_UNREACHED_REGISTERED = 305
const EXPECTED_D2COMMON_UNREACHED_REGISTERED = 80
const EXPECTED_TOTAL_UNREACHED_REGISTERED = 385
const EXPECTED_STRUCTURAL_COUNT = 385
const EXPECTED_SP_REACHABLE_COUNT = 0
const EXPECTED_K6_S4_SCENARIO_COUNT = 8
const EXPECTED_K9_COVERAGE_FILE_COUNT = 384
// Ratcheted Tier 3 floor after closing #2126 SP-reachable tail to 0: ceil(4810 * 0.918) = 4416 (91.81%)
const TIER3_COVERAGE_FLOOR_EXECUTED = 4416
const TIER3_COVERAGE_FLOOR_PCT = 91.8

const VALID_STRUCTURAL_CATEGORIES = new Set([
  'noop_or_const_return_stub',
  'outside_game_update_frame_cover_window',
  'post_frame_disconnect_save_teardown',
  'pre_frame1_game_create_init',
  'multiplayer_party_hostility_trade_chat',
  'debug_logging_or_realm_event',
  'deprecated_or_dead_unreferenced_113c',
])

const VALID_SP_CATEGORIES = new Set([
  'sp_unreached_quest_or_act_event',
  'sp_unreached_monster_ai_or_umod',
  'sp_unreached_skill_or_missile',
  'sp_unreached_object_or_item_or_npc',
  'sp_unreached_drlg_collision_or_path',
  'sp_unreached_d2common_items_or_inventory',
  'sp_unreached_d2common_units_skills_or_chat',
  'sp_unreached_d2common_datatables',
])

const fmtVa = (va: number): string => '0x' + va.toString(16).toUpperCase().padStart(8, '0')

const EXPECTED_K6_FILE_HITS: Readonly<Record<string, number>> = {
  'k6-act3-consumables-quest': 726,
  'k6-assassin-skills': 1327,
  'k6-bloodmoor-consumables-auras-combat': 1096,
  'k6-druid-skills': 1248,
  'k6-items-potions-belt-combat': 1284,
  'k6-nightmare-bloodmoor-combat': 1070,
  'k6-town-npc-gamble-waypoint': 991,
  'k6s2-act2-sewers-cube-merc': 1452,
  'k6s2-act4-hell-chaos-shrines': 1655,
  'k6s2-act5-harrogath-shenk-anya': 1588,
  'k6s2-amazon-skills': 1360,
  'k6s2-barbarian-skills': 1366,
  'k6s2-necromancer-skills': 1426,
  'k6s2-paladin-skills': 1316,
  'k6s2-sorceress-skills': 1365,
  'k6s2c-act1-repair-merc-intro': 1448,
  'k6s2c-act5-evilhut': 999,
  'k6s2c-nm-merc-expword': 1145,
  'k6s3-act1-bosses-cowlevel-imbue': 1801,
  'k6s3-act2-bosses-staff-duriel': 1856,
  'k6s3-act3-council-mephisto-quests': 1816,
  'k6s3-act4-izual-hellforge-diablo': 1810,
  'k6s3-act5-shenk-anya-ancients-baal': 1934,
  'k6s3-assassin-full-30-skills': 1605,
  'k6s3-crafting-runewords-c2s-monai': 1687,
  'k6s3-druid-full-30-skills': 1609,
  'k6s4-act1-forgotten-tower-crawl': 1342,
  'k6s4-act3-ruined-temple-crawl': 1253,
  'k6s4-act5-frigid-highlands-combat': 1134,
  'k6s4-barb-corpses-throw-procs': 1294,
  'k6s4-combat-procs-necro-events': 1345,
  'k6s4-death-corpse-c2s-tomes-craft': 1446,
  'k6s4-world-act12-drlg-eclipse': 1047,
  'k6s4-world-act35-drlg-quests': 1191,
}

const ALLOWED_SCENARIO_TOP_KEYS = new Set([
  'captures',
  'description',
  'difficulty',
  'frames',
  'inputs',
  'name',
  'oracleEquip',
  'oracleSetExp',
  'oracleSetGold',
  'oracleSnapshot',
  'save',
  'seed',
  'statIds',
])
const ALLOWED_INPUT_KEYS = new Set(['c2s', 'frame', 'note'])

const TODO_TOKEN_RE =
  /\b(?:TODO|TBD|WIP|FIXME|XXX|not\s+yet|planned|later|deferred|unrecorded|future|no\s+time|out\s+of\s+time)\b|尚未|待补|暂未|暂不|后续|未录|没时间|以后再/i
const KB_PATH_RE = /(?<![A-Za-z0-9_/-])(kb\/[A-Za-z0-9_./-]+\.md)\b/g
const VA_TOKEN_RE = /0x6F[0-9A-Fa-f]{6}/gi
const ORD_TBL_OP_RE =
  /(?:(?<![A-Za-z0-9_])ordinal\s+#?|#)\d{5}(?![0-9A-Za-z_])|(?:table|vtable|dispatch|jump)(?:\[\d+\])?\s*(?:@|at)?\s*0x6F[89A-Fa-f][0-9A-Fa-f]{5}(?![0-9A-Za-z_])|(?:C2S|S2C|packet|opcode)\s+0x[0-9A-Fa-f]{2}(?![0-9A-Za-z_])/i

type Mod = 'D2Game' | 'D2Common'

interface ManifestFn {
  module: Mod
  va: string
  name: string
  size: number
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

interface UnreachedRegistryDoc {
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
  [key: string]: unknown
}

function loadManifestSets(): Record<Mod, Set<number>> {
  const raw = JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'tools/oracle/callgraph/manifest-113c.json'), 'utf8'),
  ) as { functions: ManifestFn[] }
  const out: Record<Mod, Set<number>> = { D2Game: new Set(), D2Common: new Set() }
  for (const fn of raw.functions) {
    out[fn.module].add(Number.parseInt(fn.va, 16) >>> 0)
  }
  return out
}

function collectScenarioCoverage(inventory: Record<Mod, Set<number>>): {
  covered: Record<Mod, Set<number>>
  coverageFiles: string[]
  perFileHits: Map<string, { entries: number; hit: number; lines: number; otherThreadHits: number }>
} {
  const covered: Record<Mod, Set<number>> = { D2Game: new Set(), D2Common: new Set() }
  const coverageFiles: string[] = []
  const perFileHits = new Map<string, { entries: number; hit: number; lines: number; otherThreadHits: number }>()

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const abs = join(dir, entry)
      if (statSync(abs).isDirectory()) {
        walk(abs)
      } else if (entry.endsWith('.coverage.ndjson.gz')) {
        coverageFiles.push(abs)
        const lines = gunzipSync(readFileSync(abs)).toString('utf8').split('\n').filter((l) => l.trim().length > 0)
        let hdrEntries = 0
        let hdrHit = -1
        let otherThreadHits = -1
        let dataLines = 0
        for (const line of lines) {
          const obj = JSON.parse(line) as {
            k?: string
            m?: string
            va?: string
            entries?: number
            hit?: number
            otherThreadHits?: number
          }
          if (obj.k === 'hdr') {
            hdrEntries = obj.entries ?? 0
            hdrHit = obj.hit ?? -1
            otherThreadHits = obj.otherThreadHits ?? 0
            continue
          }
          dataLines++
          if (obj.m === 'D2Game' || obj.m === 'D2Common') {
            const va = Number.parseInt(obj.va ?? '', 16) >>> 0
            if (inventory[obj.m].has(va)) {
              covered[obj.m].add(va)
            }
          }
        }
        perFileHits.set(entry.replace(/\.coverage\.ndjson\.gz$/, ''), {
          entries: hdrEntries,
          hit: hdrHit,
          lines: dataLines,
          otherThreadHits,
        })
      }
    }
  }

  const fxRoot = resolve(REPO_ROOT, 'tests/fixtures/oracle')
  for (const sub of readdirSync(fxRoot).sort()) {
    if (sub === 'k1' || sub === 'k3' || sub === 'k4' || sub.startsWith('k6') || sub === 'k9-coverage') {
      const subDir = join(fxRoot, sub)
      if (statSync(subDir).isDirectory()) walk(subDir)
    }
  }

  return { covered, coverageFiles, perFileHits }
}

function loadRegistry(): UnreachedRegistryDoc {
  return JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json'), 'utf8'),
  ) as UnreachedRegistryDoc
}

describe('[K6 #2028] Honest Scenario-Only Real-DLL Coverage & Dual-Module Unreached Registry', () => {
  it('enforces exact manifest inventory, real-DLL scenario coverage, and complete disjoint registry partition', () => {
    const inventory = loadManifestSets()
    const { covered } = collectScenarioCoverage(inventory)
    const registry = loadRegistry()

    expect(inventory.D2Game.size).toBe(MANIFEST_D2GAME_TOTAL)
    expect(inventory.D2Common.size).toBe(MANIFEST_D2COMMON_TOTAL)
    expect(inventory.D2Game.size + inventory.D2Common.size).toBe(MANIFEST_COMBINED_TOTAL)

    const registered: Record<Mod, Set<number>> = { D2Game: new Set(), D2Common: new Set() }
    const duplicateVAs: string[] = []
    const unknownVAs: string[] = []
    const invalidCategories: string[] = []
    const structuralMismatches: string[] = []
    let structuralCount = 0
    let spReachableCount = 0

    for (const entry of registry.entries) {
      const va = Number.parseInt(entry.va, 16) >>> 0
      if (!inventory[entry.module].has(va)) {
        unknownVAs.push(`${entry.module}:${entry.va}`)
      }
      if (registered[entry.module].has(va)) {
        duplicateVAs.push(`${entry.module}:${entry.va}`)
      }
      registered[entry.module].add(va)

      const isValidStruct = VALID_STRUCTURAL_CATEGORIES.has(entry.category)
      const isValidSp = VALID_SP_CATEGORIES.has(entry.category)
      if (!isValidStruct && !isValidSp) {
        invalidCategories.push(`${entry.module}:${entry.va}:${entry.category}`)
      } else if (entry.structural !== isValidStruct) {
        structuralMismatches.push(`${entry.module}:${entry.va}:${entry.category}:${String(entry.structural)}`)
      }
      if (entry.structural) {
        structuralCount++
      } else {
        spReachableCount++
      }
    }

    // Assert exact hex missing/stale VA sets BEFORE count pins so any coverage/registry drift immediately names the offending VAs
    const missingD2Game = [...inventory.D2Game]
      .filter((va) => !covered.D2Game.has(va) && !registered.D2Game.has(va))
      .sort((a, b) => a - b)
      .map(fmtVa)
    const staleD2Game = [...registered.D2Game]
      .filter((va) => covered.D2Game.has(va))
      .sort((a, b) => a - b)
      .map(fmtVa)
    const missingD2Common = [...inventory.D2Common]
      .filter((va) => !covered.D2Common.has(va) && !registered.D2Common.has(va))
      .sort((a, b) => a - b)
      .map(fmtVa)
    const staleD2Common = [...registered.D2Common]
      .filter((va) => covered.D2Common.has(va))
      .sort((a, b) => a - b)
      .map(fmtVa)

    expect(duplicateVAs).toEqual([])
    expect(unknownVAs).toEqual([])
    expect(missingD2Game).toEqual([])
    expect(staleD2Game).toEqual([])
    expect(missingD2Common).toEqual([])
    expect(staleD2Common).toEqual([])

    expect(covered.D2Game.size).toBe(EXPECTED_D2GAME_SCENARIO_EXECUTED)
    expect(covered.D2Common.size).toBe(EXPECTED_D2COMMON_SCENARIO_EXECUTED)

    // Root schema check: scalar metadata keys + single "entries" array (no sibling object/array keys)
    const nonScalarRootKeys = Object.entries(registry)
      .filter(([k, v]) => k !== 'entries' && (typeof v === 'object' && v !== null))
      .map(([k]) => k)
    expect(nonScalarRootKeys).toEqual([])
    expect(registry.schema).toBe('d2w-k6-scenario-unreached-v1')
    expect(registry.manifestD2GameTotal).toBe(MANIFEST_D2GAME_TOTAL)
    expect(registry.manifestD2CommonTotal).toBe(MANIFEST_D2COMMON_TOTAL)
    expect(registry.d2GameScenarioExecuted).toBe(EXPECTED_D2GAME_SCENARIO_EXECUTED)
    expect(registry.d2GameUncoveredRegistered).toBe(EXPECTED_D2GAME_UNREACHED_REGISTERED)
    expect(registry.d2CommonScenarioExecuted).toBe(EXPECTED_D2COMMON_SCENARIO_EXECUTED)
    expect(registry.d2CommonUncoveredRegistered).toBe(EXPECTED_D2COMMON_UNREACHED_REGISTERED)
    expect(registry.totalUnreachedRegistered).toBe(EXPECTED_TOTAL_UNREACHED_REGISTERED)
    expect(registry.structuralCount).toBe(EXPECTED_STRUCTURAL_COUNT)
    expect(registry.spReachableCount).toBe(EXPECTED_SP_REACHABLE_COUNT)
    expect(registry.entries.length).toBe(EXPECTED_TOTAL_UNREACHED_REGISTERED)

    expect(invalidCategories).toEqual([])
    expect(structuralMismatches).toEqual([])
    expect(structuralCount).toBe(EXPECTED_STRUCTURAL_COUNT)
    expect(spReachableCount).toBe(EXPECTED_SP_REACHABLE_COUNT)

    expect(registered.D2Game.size).toBe(EXPECTED_D2GAME_UNREACHED_REGISTERED)
    expect(registered.D2Common.size).toBe(EXPECTED_D2COMMON_UNREACHED_REGISTERED)
    expect(covered.D2Game.size + registered.D2Game.size).toBe(MANIFEST_D2GAME_TOTAL)
    expect(covered.D2Common.size + registered.D2Common.size).toBe(MANIFEST_D2COMMON_TOTAL)
  })

  it('validates every unreached registry entry carries non-TODO binary/kb evidence', () => {
    const inventory = loadManifestSets()
    const allManifestVAs = new Set<number>([...inventory.D2Game, ...inventory.D2Common])
    const registry = loadRegistry()

    const shortReasons: string[] = []
    const todoEntries: string[] = []
    const missingKbRefs: string[] = []
    const unverifiedEntries: string[] = []

    for (const entry of registry.entries) {
      const va = Number.parseInt(entry.va, 16) >>> 0
      const combined = `${entry.reason} ${entry.evidence}`
      if (entry.reason.trim().length < 30) {
        shortReasons.push(entry.va)
      }
      if (TODO_TOKEN_RE.test(combined)) {
        todoEntries.push(entry.va)
      }

      const kbMatches = [...combined.matchAll(KB_PATH_RE)].map((m) => m[1])
      let hasExistingKb = false
      for (const kbRel of kbMatches) {
        if (existsSync(resolve(REPO_ROOT, kbRel))) {
          hasExistingKb = true
        } else {
          missingKbRefs.push(`${entry.va}:${kbRel}`)
        }
      }

      const otherManifestVAs = [...combined.matchAll(VA_TOKEN_RE)]
        .map((m) => Number.parseInt(m[0], 16) >>> 0)
        .filter((v) => v !== va && allManifestVAs.has(v))

      const strippedSelf = combined.replace(new RegExp(`(?:0x)?${va.toString(16).padStart(8, '0')}`, 'gi'), '<SELF>')
      const hasOrdTblOp = ORD_TBL_OP_RE.test(strippedSelf)

      if (otherManifestVAs.length === 0 && !hasExistingKb && !hasOrdTblOp) {
        unverifiedEntries.push(entry.va)
      }
    }

    expect(shortReasons).toEqual([])
    expect(todoEntries).toEqual([])
    expect(missingKbRefs).toEqual([])
    expect(unverifiedEntries).toEqual([])
  })

  it('verifies k6-s4 golden scenario provenance, per-file INT3 hits, and frozen scenario keys', () => {
    const inventory = loadManifestSets()
    const { perFileHits } = collectScenarioCoverage(inventory)
    const scnDir = resolve(REPO_ROOT, 'tools/oracle/k6-s4/scenarios')
    const fixDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/k6-s4')

    const scnFiles = readdirSync(scnDir).filter((f) => f.endsWith('.json')).sort()
    expect(scnFiles.length).toBe(EXPECTED_K6_S4_SCENARIO_COUNT)

    // Ensure zero C emitter files exist under tools/oracle/k6-s4
    const cFiles = readdirSync(resolve(REPO_ROOT, 'tools/oracle/k6-s4')).filter((f) => f.endsWith('.c'))
    expect(cFiles).toEqual([])

    for (const file of scnFiles) {
      const stem = file.replace(/\.json$/, '')
      const scn = JSON.parse(readFileSync(join(scnDir, file), 'utf8')) as {
        name: string
        save: string
        inputs: Record<string, unknown>[]
        [key: string]: unknown
      }

      const extraKeys = Object.keys(scn).filter((k) => !ALLOWED_SCENARIO_TOP_KEYS.has(k))
      expect(extraKeys, stem).toEqual([])
      for (const inp of scn.inputs) {
        const extraInKeys = Object.keys(inp).filter((k) => !ALLOWED_INPUT_KEYS.has(k))
        expect(extraInKeys, stem).toEqual([])
      }

      expect(existsSync(resolve(REPO_ROOT, scn.save)), `${stem} save`).toBe(true)

      const oraclePath = join(fixDir, `${stem}.oracle.ndjson.gz`)
      expect(existsSync(oraclePath), `${stem} oracle`).toBe(true)
      const firstLine = gunzipSync(readFileSync(oraclePath)).toString('utf8').split('\n')[0]
      const oracleHdr = JSON.parse(firstLine) as { source?: string; s2c?: boolean }
      expect(oracleHdr.source, `${stem} hdr.source`).toBe('oracle')
      expect(oracleHdr.s2c, `${stem} hdr.s2c`).toBe(true)

      const covStats = perFileHits.get(stem)
      expect(covStats?.entries, `${stem} cov entries`).toBe(MANIFEST_COMBINED_TOTAL)
      expect(covStats?.otherThreadHits, `${stem} cov otherThreadHits`).toBe(0)
      expect(covStats?.hit, `${stem} cov hit`).toBe(EXPECTED_K6_FILE_HITS[stem])
      expect(covStats?.lines, `${stem} cov lines`).toBe(EXPECTED_K6_FILE_HITS[stem])
    }

    for (const [stem, expectedHits] of Object.entries(EXPECTED_K6_FILE_HITS)) {
      const stats = perFileHits.get(stem)
      expect(stats?.entries, `${stem} entries`).toBe(MANIFEST_COMBINED_TOTAL)
      expect(stats?.otherThreadHits, `${stem} otherThreadHits`).toBe(0)
      expect(stats?.hit, `${stem} hit`).toBe(expectedHits)
      expect(stats?.lines, `${stem} lines`).toBe(expectedHits)
    }
  })

  it('enforces Zero-Divergence Coupling Invariant and deterministic gzip headers for all k9-coverage play files', () => {
    const report = checkPlayCoverageDirectory({})
    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.fileCount).toBe(EXPECTED_K9_COVERAGE_FILE_COUNT)
  })

  it('keeps tools/oracle/k6/audit-dll-coverage.py --json aligned with scenario-only truth and registry counts', () => {
    const res = spawnSync('python3', ['-B', 'tools/oracle/k6/audit-dll-coverage.py', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    expect(res.status).toBe(0)
    const audit = JSON.parse(res.stdout) as {
      d2Common: { total: number; scenarioExecuted: number; scenarioUncovered: number; registeredUnreached: number }
      d2Game: { total: number; scenarioExecuted: number; scenarioUncovered: number; registeredUnreached: number }
      breakdown: {
        k1ToK4: { files: number; d2Common: number; d2Game: number; total: number }
        k6: { files: number; d2Common: number; d2Game: number; total: number }
        k1ToK6: { files: number; d2Common: number; d2Game: number; total: number }
        k9Coverage: { files: number; d2Common: number; d2Game: number; total: number; netNewVsK1K6: { total: number } }
        combined: { files: number; d2Common: number; d2Game: number; total: number; pct: number }
      }
      floor: { executed: number; total: number; pct: number; actualExecuted: number; actualPct: number; passed: boolean }
    }

    expect(audit.d2Common.total).toBe(MANIFEST_D2COMMON_TOTAL)
    expect(audit.d2Common.scenarioExecuted).toBe(EXPECTED_D2COMMON_SCENARIO_EXECUTED)
    expect(audit.d2Common.scenarioUncovered).toBe(EXPECTED_D2COMMON_UNREACHED_REGISTERED)
    expect(audit.d2Common.registeredUnreached).toBe(EXPECTED_D2COMMON_UNREACHED_REGISTERED)

    expect(audit.d2Game.total).toBe(MANIFEST_D2GAME_TOTAL)
    expect(audit.d2Game.scenarioExecuted).toBe(EXPECTED_D2GAME_SCENARIO_EXECUTED)
    expect(audit.d2Game.scenarioUncovered).toBe(EXPECTED_D2GAME_UNREACHED_REGISTERED)
    expect(audit.d2Game.registeredUnreached).toBe(EXPECTED_D2GAME_UNREACHED_REGISTERED)

    expect(audit.breakdown.k1ToK4.files).toBe(19)
    expect(audit.breakdown.k6.files).toBe(34)
    expect(audit.breakdown.k1ToK6.total).toBe(3516)
    expect(audit.breakdown.k9Coverage.files).toBe(EXPECTED_K9_COVERAGE_FILE_COUNT)
    expect(audit.breakdown.k9Coverage.netNewVsK1K6.total).toBe(
      EXPECTED_D2COMMON_SCENARIO_EXECUTED + EXPECTED_D2GAME_SCENARIO_EXECUTED - 3516,
    )
    const combinedTotal = EXPECTED_D2COMMON_SCENARIO_EXECUTED + EXPECTED_D2GAME_SCENARIO_EXECUTED
    expect(audit.breakdown.combined.total).toBe(combinedTotal)
    expect(combinedTotal).toBeGreaterThanOrEqual(TIER3_COVERAGE_FLOOR_EXECUTED)
    expect((combinedTotal * 100) / MANIFEST_COMBINED_TOTAL).toBeGreaterThanOrEqual(TIER3_COVERAGE_FLOOR_PCT)
    expect(audit.floor.executed).toBe(TIER3_COVERAGE_FLOOR_EXECUTED)
    expect(audit.floor.pct).toBe(TIER3_COVERAGE_FLOOR_PCT)
    expect(audit.floor.actualExecuted).toBe(combinedTotal)
    expect(audit.floor.passed).toBe(true)
  })
})
