/**
 * `#2068` (`[K8a-2]`) — Regression & Real-1.13c-DLL Parity Suite for all 8 `[K8a]`
 * (Acts 2–3 Normal) prerequisite `.d2s` saves under `tests/fixtures/oracle/saves/k8/`.
 *
 * Verifies:
 * 1. Strict schema & `SPEC.md` §4.1 contract compliance of `k8a-prereq-specs.json`.
 * 2. Post-writeback `.d2s` binary integrity (magic, version, file size, rotating checksum,
 *    non-zero `Game.exe` timestamp, zeroed `npcIntro`, exact `WS` waypoints, exact normalized
 *    `Woo!` quest words, and non-overlapping inventory quest items).
 * 3. Live TS kernel join `S2C 0x9C`/`0x9D` item emission, F3+ `S2C 0x28`/`0x52`/`0x63`
 *    parity, and `box + msf + vip -> hst` Cube transmutability.
 * 4. Real 1.13c `D2Game.dll` + `D2Common.dll` (`d2host-113c.exe`) zero-divergence verification
 *    (`verifySaveOnHeadlessDll`, backing `--verify-only`) across all 8 saves when the Wine
 *    oracle toolchain is available.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  decodeD2gsItemPacket,
  getDefault113cItemDataTables,
  hexToBytes,
  parseD2CapJsonl,
  readD2sSave113c,
  verifyD2sChecksum,
  type ItemData,
} from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { BotDriver } from '../../../tools/oracle/bot/bot-driver.ts'
import { transmuteInCube } from '../../../tools/oracle/bot/primitives.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  buildHeadlessVerificationRecording,
  normalizeQuestWordForLoad113c,
  readUnlockedWaypointIndices113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
  verifySaveOnHeadlessDll,
  type PrereqSaveSpec,
} from '../../../tools/oracle/build-prereq-save.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const K8A_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-prereq-specs.json')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SH = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')

interface ExpectedK8aContract {
  readonly outPath: string
  readonly act: 1 | 2
  readonly townAreaId: 40 | 75
  readonly unlockWaypointAreaIds: readonly number[]
  readonly questWords: Readonly<Record<number, number>>
  readonly expectedItemCodes: readonly string[]
}

const EXPECTED_K8A_CONTRACTS: readonly ExpectedK8aContract[] = [
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a2-fresh.d2s',
    act: 1,
    townAreaId: 40,
    unlockWaypointAreaIds: [1, 40],
    questWords: { 6: 1, 7: 1 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-dryhills-oasis.d2s',
    act: 1,
    townAreaId: 40,
    unlockWaypointAreaIds: [1, 40, 48, 42, 57, 43],
    questWords: { 6: 1, 7: 1 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-lostcity-palace.d2s',
    act: 1,
    townAreaId: 40,
    unlockWaypointAreaIds: [1, 40, 48, 42, 57, 43, 44, 52],
    questWords: { 6: 1, 7: 1, 11: 0, 12: 0 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-arcane-canyon.d2s',
    act: 1,
    townAreaId: 40,
    unlockWaypointAreaIds: [1, 40, 48, 42, 57, 43, 44, 52, 74, 46],
    questWords: { 6: 1, 7: 1, 11: 1, 12: 0 },
    expectedItemCodes: ['box', 'msf', 'vip'],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a3-fresh.d2s',
    act: 2,
    townAreaId: 75,
    unlockWaypointAreaIds: [1, 40, 75],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-marsh-flayer.d2s',
    act: 2,
    townAreaId: 75,
    unlockWaypointAreaIds: [1, 40, 75, 76, 77, 78],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-kurast-trav.d2s',
    act: 2,
    townAreaId: 75,
    unlockWaypointAreaIds: [1, 40, 75, 76, 77, 78, 79, 80, 81, 83],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1 },
    expectedItemCodes: ['box', 'qey', 'qbr'],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-durance2.d2s',
    act: 2,
    townAreaId: 75,
    unlockWaypointAreaIds: [1, 40, 75, 76, 77, 78, 79, 80, 81, 83, 101],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 18: 1, 21: 1 },
    expectedItemCodes: [],
  },
]

function buildExpectedNormalizedQuestWords(spec: PrereqSaveSpec): Record<number, number> {
  const expected: Record<number, number> = {}
  for (let w = 0; w < 48; w++) {
    expected[w] = 0
  }
  for (const [rawKey, rawVal] of Object.entries(spec.questWords)) {
    const wIdx = Number(rawKey)
    expected[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(rawVal))
  }
  return expected
}

function buildExpectedWaypointIndices(areaIds: readonly number[]): number[] {
  return Array.from(new Set(areaIds.map((id) => requireWaypointIndexForAreaId113c(id)))).sort(
    (a, b) => a - b,
  )
}

function extractJoinItemsFromD2Cap(
  d2cap: string,
  tables: ReturnType<typeof getDefault113cItemDataTables>,
): { readonly s2c9c: readonly ItemData[]; readonly s2c9d: readonly ItemData[] } {
  const cap = parseD2CapJsonl(d2cap)
  const s2c9c: ItemData[] = []
  const s2c9d: ItemData[] = []
  for (let i = 0; i < cap.records.length; i++) {
    const rec = cap.records[i]!
    if (rec.conn !== 'game' || rec.dir !== 's2c') continue
    const pkt = hexToBytes(rec.hex)
    if (pkt[0] === 0x9c) {
      s2c9c.push(decodeD2gsItemPacket(pkt, tables))
    } else if (pkt[0] === 0x9d) {
      s2c9d.push(decodeD2gsItemPacket(pkt, tables))
    }
  }
  return { s2c9c, s2c9d }
}

function assertInventoryGridHasNoOverlaps(
  items: readonly ItemData[],
  tables: ReturnType<typeof getDefault113cItemDataTables>,
  label: string,
): void {
  const grid = new Uint8Array(10 * 4)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.container !== 'inventory') continue
    const meta = tables.getItemBaseMeta(it.code.trim())
    const w = it.invWidth ?? meta?.invWidth ?? 1
    const h = it.invHeight ?? meta?.invHeight ?? 1
    const gx = it.gridX ?? 0
    const gy = it.gridY ?? 0
    expect(gx, `${label} ${it.code} gridX`).toBeGreaterThanOrEqual(0)
    expect(gy, `${label} ${it.code} gridY`).toBeGreaterThanOrEqual(0)
    expect(gx + w, `${label} ${it.code} right edge`).toBeLessThanOrEqual(10)
    expect(gy + h, `${label} ${it.code} bottom edge`).toBeLessThanOrEqual(4)
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const idx = (gy + dy) * 10 + (gx + dx)
        expect(grid[idx], `${label} inventory cell (${gx + dx},${gy + dy}) collision`).toBe(0)
        grid[idx] = 1
      }
    }
  }
}

const HAS_ORACLE_DLL_TOOLCHAIN =
  isOracleToolchainAvailable113c() && existsSync(RUN_HEADLESS_SH)

describe('[#2068] [K8a-2] Acts 2–3 Normal prerequisite .d2s saves', () => {
  const tables = getDefault113cItemDataTables()
  let sharedResolverPromise: ReturnType<typeof createSharedResolver> | undefined

  async function createSharedResolver() {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    return createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }

  function getSharedResolver() {
    sharedResolverPromise ??= createSharedResolver()
    return sharedResolverPromise
  }

  it('validates k8a-prereq-specs.json strictly against SPEC §4.1 contracts', () => {
    expect(existsSync(K8A_SPECS_PATH), 'missing k8a-prereq-specs.json').toBe(true)
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8A_SPECS_PATH, 'utf8')))
    expect(specs).toHaveLength(EXPECTED_K8A_CONTRACTS.length)

    for (let i = 0; i < EXPECTED_K8A_CONTRACTS.length; i++) {
      const spec = specs[i]!
      const contract = EXPECTED_K8A_CONTRACTS[i]!
      expect(spec.outPath).toBe(contract.outPath)
      expect(spec.baseSave).toBe('tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
      expect(spec.charClass).toBe(1)
      expect(spec.difficulty).toBe(0)
      expect(spec.act).toBe(contract.act)
      expect(spec.unlockWaypointAreaIds).toEqual(contract.unlockWaypointAreaIds)
      expect(spec.questWords).toEqual(contract.questWords)
      expect((spec.items ?? []).map((it) => it.code.trim())).toEqual(contract.expectedItemCodes)
    }
  })

  it(
    'verifies post-writeback byte integrity, S2C 0x9C items, and live TS kernel F3+ parity for all 8 K8a saves',
    async () => {
      const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8A_SPECS_PATH, 'utf8')))
      const resolveAreaBootstrap = await getSharedResolver()

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const contract = EXPECTED_K8A_CONTRACTS[i]!
        const fullPath = resolve(REPO_ROOT, spec.outPath)
        expect(existsSync(fullPath), `missing pinned save ${spec.outPath}`).toBe(true)

        const raw = new Uint8Array(readFileSync(fullPath))
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
        expect(dv.getUint32(0x00, true)).toBe(0xaa55aa55)
        expect(dv.getUint32(0x04, true)).toBe(96)
        expect(dv.getUint32(0x08, true)).toBe(raw.byteLength)
        expect(verifyD2sChecksum(raw)).toBe(true)
        // Non-zero Unix timestamp written by real 1.13c Game.exe Save & Exit via author-save.py.
        expect(dv.getUint32(0x30, true)).toBeGreaterThan(0)

        const parsed = readD2sSave113c(raw, tables)
        const expectedWpIndices = buildExpectedWaypointIndices(spec.unlockWaypointAreaIds)
        const expectedQuestWordsNormalized = buildExpectedNormalizedQuestWords(spec)

        assertSaveMatchesSpecPostWriteback(parsed, spec, {
          expectedWaypointIndices: expectedWpIndices,
          expectedQuestWordsNormalized,
        })
        expect(readUnlockedWaypointIndices113c(parsed, spec.difficulty)).toEqual(expectedWpIndices)
        assertInventoryGridHasNoOverlaps(parsed.items, tables, spec.outPath)

        // Ensure npcIntro payload bytes (offsets 4..51) remain zeroed.
        for (let off = 4; off < 52; off++) {
          expect(parsed.npcIntro[off], `${spec.outPath} npcIntro[${off}]`).toBe(0)
        }

        const rec = buildHeadlessVerificationRecording(raw, {
          name: `verify-k8a-${String(i)}`,
          resolveAreaBootstrap,
          tables,
        })
        expect(rec.townAreaId).toBe(contract.townAreaId)
        expect(rec.ts52Seen).toBe(true)
        expect(rec.tsWaypointIndices).toEqual(expectedWpIndices)
        for (let w = 0; w < 48; w++) {
          expect(rec.tsQuestWords[w], `${spec.outPath} quest word ${w}`).toBe(
            expectedQuestWordsNormalized[w],
          )
        }

        const { s2c9c, s2c9d } = extractJoinItemsFromD2Cap(rec.bundle.d2cap, tables)
        expect(s2c9c.length + s2c9d.length).toBe(parsed.items.length)
        const s2c9cInvCodes = s2c9c
          .filter((it) => it.container === 'inventory')
          .map((it) => it.code.trim())
        for (const reqCode of contract.expectedItemCodes) {
          expect(
            s2c9cInvCodes,
            `${spec.outPath} join S2C 0x9C missing inventory item "${reqCode}"`,
          ).toContain(reqCode)
        }
      }
    },
    180_000,
  )

  it(
    'allows k8a-a2-wp-arcane-canyon.d2s to transmute box + msf + vip into Horadric Staff (hst)',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const arcanePath = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-arcane-canyon.d2s')
      const raw = new Uint8Array(readFileSync(arcanePath))
      const parsed = readD2sSave113c(raw, tables)

      const adapter = new LocalKernelD2gsAdapter113c({
        charName: parsed.name,
        d2s: raw,
        difficulty: parsed.activeDifficulty,
        mapSeed: 12345,
        playersX: 1,
        resolveAreaBootstrap,
        tables,
      })
      const driver = new BotDriver(adapter, { maxFrames: 200 })
      driver.stepFrames(5)

      const res = transmuteInCube(driver, ['msf', 'vip'], { expectedOutputCodes: ['hst'] })
      driver.stepFrames(5)

      expect(res.ok).toBe(true)
      expect(res.extractedOutputItems.map((it) => it.code.trim())).toEqual(['hst'])
      const owned = adapter.bridge.getPlayerOwnedItems(adapter.handle.clientId)
      const hst = owned.find((it) => it.code.trim() === 'hst')
      expect(hst).toBeDefined()
      expect(hst!.container).toBe('inventory')
      expect(owned.some((it) => it.code.trim() === 'msf')).toBe(false)
      expect(owned.some((it) => it.code.trim() === 'vip')).toBe(false)
    },
    60_000,
  )

  it.skipIf(!HAS_ORACLE_DLL_TOOLCHAIN)(
    'passes real 1.13c D2Game.dll + D2Common.dll (--verify-only) with zero packet and unit-state divergence for all 8 K8a saves',
    async () => {
      const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8A_SPECS_PATH, 'utf8')))
      const resolveAreaBootstrap = await getSharedResolver()

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const contract = EXPECTED_K8A_CONTRACTS[i]!
        const expectedWpIndices = buildExpectedWaypointIndices(spec.unlockWaypointAreaIds)
        const expectedQuestWordsNormalized = buildExpectedNormalizedQuestWords(spec)

        const report = await verifySaveOnHeadlessDll(spec.outPath, spec, {
          repoRoot: REPO_ROOT,
          resolveAreaBootstrap,
        })

        expect(report.dllFirstPacketDivergence, `${spec.outPath} packet divergence`).toBeNull()
        expect(report.dllFirstStateDivergence, `${spec.outPath} state divergence`).toBeNull()
        expect(report.s2c52Seen).toBe(true)
        expect(report.townWaypointActivatedByClick).toBe(false)
        expect(report.savedWaypointIndices).toEqual(expectedWpIndices)
        expect(report.s2c63WaypointIndices).toEqual(expectedWpIndices)
        for (let w = 0; w < 48; w++) {
          expect(report.s2c28QuestWords[w], `${spec.outPath} DLL S2C 0x28 word ${w}`).toBe(
            expectedQuestWordsNormalized[w],
          )
        }
        for (const reqCode of contract.expectedItemCodes) {
          expect(report.matchedItemCodes, `${spec.outPath} matched items`).toContain(reqCode)
        }
      }
    },
    240_000,
  )
})
