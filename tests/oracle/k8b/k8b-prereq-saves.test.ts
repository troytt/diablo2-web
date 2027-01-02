/**
 * `#2078` (`[K8b-1]`) — Regression & Real-1.13c-DLL Parity Suite for all 8 `[K8b]`
 * (Acts 4–5 Normal + `L39` Cow Level) prerequisite `.d2s` saves under
 * `tests/fixtures/oracle/saves/k8/`.
 *
 * Verifies:
 * 1. Strict schema & `SPEC.md` §4.2 contract compliance of `k8b-prereq-specs.json`
 *    (and guarantees `k8b-cow-ready.d2s` is never used as a `baseSave`).
 * 2. Post-writeback `.d2s` binary integrity (magic, version, file size, rotating checksum,
 *    non-zero `Game.exe` timestamp, Expansion status flag `0x20`, `progression=5` on
 *    `k8b-cow-ready.d2s`, clean `'Oracle'` name padding, zeroed `npcIntro`, exact `WS`
 *    waypoints, exact normalized `Woo!` quest words, non-overlapping inventory grid, and
 *    expected quest/socketable items: `mss`, white `cap` ilvl 25, `box + leg + tbk(qty=1)`).
 * 3. Live TS kernel join `S2C 0x9C`/`0x9D` item emission and F3+ `S2C 0x28`/`0x52`/`0x63`
 *    parity for all 8 saves.
 * 4. Live Cow Portal transmute (`box + leg + tbk -> Obj 60 -> L39`) and portal entry on
 *    `k8b-cow-ready.d2s`.
 * 5. Live Anya (`0x200 = 512`) spawn and Red Portal (`0x4EA9 -> Obj 60 -> L121`) creation
 *    and portal entry on `k8b-a5-q3-done-wp-halls.d2s`.
 * 6. Real 1.13c `D2Game.dll` + `D2Common.dll` (`d2host-113c.exe`) zero-divergence verification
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
import { readActiveUnits } from '../../../tools/oracle/bot/kernel-observer.ts'
import {
  interactWithNpcService,
  transmuteInCube,
  useRedOrSpecialPortal,
} from '../../../tools/oracle/bot/primitives.ts'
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
const K8B_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-prereq-specs.json')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SH = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')

interface ExpectedK8bContract {
  readonly outPath: string
  readonly act: 0 | 3 | 4
  readonly townAreaId: 1 | 103 | 109
  readonly expectedProgression: 0 | 5
  readonly unlockWaypointAreaIds: readonly number[]
  readonly questWords: Readonly<Record<number, number>>
  readonly expectedItemCodes: readonly string[]
}

const EXPECTED_K8B_CONTRACTS: readonly ExpectedK8bContract[] = [
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a4-fresh.d2s',
    act: 3,
    townAreaId: 103,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 106, 107],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1 },
    expectedItemCodes: ['mss'],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a4-wp-river.d2s',
    act: 3,
    townAreaId: 103,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 106, 107],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 25: 1, 26: 0, 27: 1, 28: 0 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a5-fresh.d2s',
    act: 4,
    townAreaId: 109,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109, 111, 112],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1 },
    expectedItemCodes: ['cap'],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-crystalline-glacial.d2s',
    act: 4,
    townAreaId: 109,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109, 111, 112, 113, 115, 117],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 37: 0 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a5-q3-done-wp-halls.d2s',
    act: 4,
    townAreaId: 109,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109, 111, 112, 113, 115, 123],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 37: 1, 38: 0 },
    expectedItemCodes: ['cap'],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-ancients.d2s',
    act: 4,
    townAreaId: 109,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109, 111, 112, 113, 115, 117, 118],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 37: 1, 39: 0 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-wsk2.d2s',
    act: 4,
    townAreaId: 109,
    expectedProgression: 0,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109, 111, 112, 113, 115, 117, 118, 129],
    questWords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 39: 1, 40: 0 },
    expectedItemCodes: [],
  },
  {
    outPath: 'tests/fixtures/oracle/saves/k8/k8b-cow-ready.d2s',
    act: 0,
    townAreaId: 1,
    expectedProgression: 5,
    unlockWaypointAreaIds: [1, 40, 75, 103, 109],
    questWords: {
      4: 0,
      6: 1,
      7: 1,
      14: 1,
      15: 1,
      22: 1,
      23: 1,
      26: 1,
      28: 1,
      40: 1025,
    },
    expectedItemCodes: ['box', 'leg', 'tbk'],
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

function assertCleanOracleSaveHeaderBytes(raw: Uint8Array, label: string): void {
  const expectedName = Buffer.from('Oracle', 'ascii')
  for (let i = 0; i < expectedName.length; i++) {
    expect(raw[0x14 + i], `${label} charName[${i}]`).toBe(expectedName[i])
  }
  for (let off = 0x14 + expectedName.length; off < 0x24; off++) {
    expect(raw[off], `${label} charName padding @ 0x${off.toString(16)}`).toBe(0)
  }
  // Ensure no unexpected printable ASCII runs (>= 6 chars) leak into the binary save.
  const printableRuns: string[] = []
  let run = ''
  for (let i = 0; i < raw.byteLength; i++) {
    const b = raw[i]!
    if (b >= 0x20 && b <= 0x7e) {
      run += String.fromCharCode(b)
    } else {
      if (run.length >= 6) printableRuns.push(run)
      run = ''
    }
  }
  if (run.length >= 6) printableRuns.push(run)
  expect(printableRuns, `${label} unexpected ASCII runs in .d2s`).toEqual(['Oracle'])
}

const HAS_ORACLE_DLL_TOOLCHAIN =
  isOracleToolchainAvailable113c() && existsSync(RUN_HEADLESS_SH)

describe('[#2078] [K8b-1] Acts 4–5 Normal + L39 Cow prerequisite .d2s saves', () => {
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

  it('validates k8b-prereq-specs.json strictly against SPEC §4.2 contracts', () => {
    expect(existsSync(K8B_SPECS_PATH), 'missing k8b-prereq-specs.json').toBe(true)
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8B_SPECS_PATH, 'utf8')))
    expect(specs).toHaveLength(EXPECTED_K8B_CONTRACTS.length)

    for (let i = 0; i < EXPECTED_K8B_CONTRACTS.length; i++) {
      const spec = specs[i]!
      const contract = EXPECTED_K8B_CONTRACTS[i]!
      expect(spec.outPath).toBe(contract.outPath)
      // Must always derive from canonical L40 base save (never k8b-cow-ready.d2s with progression=5).
      expect(spec.baseSave).toBe('tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
      expect(spec.charClass).toBe(1)
      expect(spec.difficulty).toBe(0)
      expect(spec.act).toBe(contract.act)
      expect(spec.unlockWaypointAreaIds).toEqual(contract.unlockWaypointAreaIds)
      expect(spec.questWords).toEqual(contract.questWords)
      expect((spec.items ?? []).map((it) => it.code.trim())).toEqual(contract.expectedItemCodes)
    }

    // Verify specific item metadata contracts (Larzuk white cap ilvl 25 & Cow tbk quantity 1).
    const a5FreshCap = specs[2]!.items![0]!
    expect(a5FreshCap).toEqual({ code: 'cap', quality: 2, ilvl: 25 })
    const a5Q3DoneCap = specs[4]!.items![0]!
    expect(a5Q3DoneCap).toEqual({ code: 'cap', quality: 2, ilvl: 25 })
    const cowTbk = specs[7]!.items![2]!
    expect(cowTbk).toEqual({ code: 'tbk', quantity: 1 })
  })

  it(
    'verifies post-writeback byte integrity, Expansion/progression flags, S2C 0x9C items, and live TS kernel F3+ parity for all 8 K8b saves',
    async () => {
      const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8B_SPECS_PATH, 'utf8')))
      const resolveAreaBootstrap = await getSharedResolver()

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const contract = EXPECTED_K8B_CONTRACTS[i]!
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
        // Expansion flag (0x20) must be set on all LoD saves.
        expect(raw[0x24]! & 0x20, `${spec.outPath} Expansion status flag`).toBe(0x20)
        assertCleanOracleSaveHeaderBytes(raw, spec.outPath)

        const parsed = readD2sSave113c(raw, tables)
        expect(parsed.progression, `${spec.outPath} progression`).toBe(contract.expectedProgression)

        const expectedWpIndices = buildExpectedWaypointIndices(spec.unlockWaypointAreaIds)
        const expectedQuestWordsNormalized = buildExpectedNormalizedQuestWords(spec)

        assertSaveMatchesSpecPostWriteback(parsed, spec, {
          expectedWaypointIndices: expectedWpIndices,
          expectedQuestWordsNormalized,
        })
        expect(readUnlockedWaypointIndices113c(parsed, spec.difficulty)).toEqual(expectedWpIndices)
        assertInventoryGridHasNoOverlaps(parsed.items, tables, spec.outPath)

        // Verify white socketable cap for Larzuk A5Q1 / Anya A5Q4 personalize saves.
        if (contract.expectedItemCodes.includes('cap')) {
          const cap = parsed.items.find(
            (it) => it.container === 'inventory' && it.code.trim() === 'cap',
          )
          expect(cap, `${spec.outPath} inventory cap`).toBeDefined()
          expect(cap!.quality).toBe(2)
          expect(cap!.ilvl).toBe(25)
          expect(cap!.socketed).toBe(false)
          expect(cap!.compact).toBe(false)
        }
        // Verify Cow Portal tome quantity on k8b-cow-ready.d2s.
        if (contract.expectedItemCodes.includes('tbk')) {
          const tbk = parsed.items.find(
            (it) => it.container === 'inventory' && it.code.trim() === 'tbk',
          )
          expect(tbk, `${spec.outPath} inventory tbk`).toBeDefined()
          expect(tbk!.quantity).toBe(1)
        }

        // Ensure npcIntro payload bytes (offsets 4..51) remain zeroed.
        for (let off = 4; off < 52; off++) {
          expect(parsed.npcIntro[off], `${spec.outPath} npcIntro[${off}]`).toBe(0)
        }

        const rec = buildHeadlessVerificationRecording(raw, {
          name: `verify-k8b-${String(i)}`,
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
    'allows k8b-cow-ready.d2s to transmute box + leg + tbk into Obj 60 Secret Cow Portal (L39) and enter L39',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const cowPath = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-cow-ready.d2s')
      const raw = new Uint8Array(readFileSync(cowPath))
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
      const driver = new BotDriver(adapter, { maxFrames: 300 })
      driver.stepFrames(5)
      expect(driver.currentAreaId).toBe(1)

      const res = transmuteInCube(driver, ['leg', 'tbk'], { extractOutputsToInventory: false })
      driver.stepFrames(15)

      expect(res.ok).toBe(true)
      const owned = adapter.bridge.getPlayerOwnedItems(adapter.handle.clientId)
      expect(owned.some((it) => it.code.trim() === 'box')).toBe(true)
      expect(owned.some((it) => it.code.trim() === 'leg')).toBe(false)
      expect(owned.some((it) => it.code.trim() === 'tbk')).toBe(false)

      const active = readActiveUnits(adapter)
      const townCowPortal = active.objects.find(
        (o) => o.classId === 60 && o.levelId === 1 && o.isPortal && o.portalDestLevelId === 39,
      )
      expect(townCowPortal, 'Obj 60 Secret Cow Portal in L1').toBeDefined()
      const destCowPortal = active.objects.find(
        (o) => o.classId === 60 && o.levelId === 39 && o.isPortal && o.portalDestLevelId === 1,
      )
      expect(destCowPortal, 'Linked Obj 60 return portal in L39').toBeDefined()

      const enterRes = useRedOrSpecialPortal(driver, 60, 39, { maxFrames: 150 })
      expect(enterRes.ok).toBe(true)
      expect(driver.currentAreaId).toBe(39)
    },
    60_000,
  )

  it(
    'spawns Anya (0x200) in L109 on k8b-a5-q3-done-wp-halls.d2s and opens Obj 60 Red Portal to L121 via scroll 0x4EA9',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const hallsPath = resolve(
        REPO_ROOT,
        'tests/fixtures/oracle/saves/k8/k8b-a5-q3-done-wp-halls.d2s',
      )
      const raw = new Uint8Array(readFileSync(hallsPath))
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
      const driver = new BotDriver(adapter, { maxFrames: 750 })
      driver.stepFrames(5)
      expect(driver.currentAreaId).toBe(109)

      // With w37=1 (A5Q3 done) and w38=0 (A5Q4 active), Anya (0x200 = 512) spawns in L109 and
      // opens Obj 60 Red Portal to L121 (Nihlathak's Temple) upon scroll 0x4EA9 (even with L123 WP).
      const talkRes = interactWithNpcService(driver, 512, { scrollIds: [0x4ea9], maxFrames: 450 })
      driver.stepFrames(20)
      expect(talkRes.ok).toBe(true)
      expect(talkRes.npcUnitId).not.toBeNull()

      const active = readActiveUnits(adapter)
      const anya = active.monsters.find((m) => m.classId === 512 && m.levelId === 109)
      expect(anya, 'Anya (512) in L109').toBeDefined()

      const redPortal = active.objects.find(
        (o) => o.classId === 60 && o.levelId === 109 && o.isPortal && o.portalDestLevelId === 121,
      )
      expect(redPortal, 'Anya Obj 60 Red Portal -> L121 in L109').toBeDefined()
      const returnPortal = active.objects.find(
        (o) => o.classId === 60 && o.levelId === 121 && o.isPortal && o.portalDestLevelId === 109,
      )
      expect(returnPortal, 'Linked Obj 60 return portal in L121').toBeDefined()

      const enterRes = useRedOrSpecialPortal(driver, 60, 121, { maxFrames: 180 })
      expect(enterRes.ok).toBe(true)
      expect(driver.currentAreaId).toBe(121)
    },
    60_000,
  )

  it.skipIf(!HAS_ORACLE_DLL_TOOLCHAIN)(
    'passes real 1.13c D2Game.dll + D2Common.dll (--verify-only) with zero packet and unit-state divergence for all 8 K8b saves',
    async () => {
      const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K8B_SPECS_PATH, 'utf8')))
      const resolveAreaBootstrap = await getSharedResolver()

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!
        const contract = EXPECTED_K8B_CONTRACTS[i]!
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
