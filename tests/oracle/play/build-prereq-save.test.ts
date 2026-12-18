/**
 * `#2054` — Unit & live-kernel integration tests for `tools/oracle/build-prereq-save.ts`
 * and the 7 pinned Act 1 Normal prerequisite saves under `tests/fixtures/oracle/saves/k7/`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { ITEMS_CheckIfImbueable113c } from '../../../src/server/common/items.ts'
import { D2InventoryStrc, D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import {
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_PERSONALIZED,
  ITEM_FLAG_RUNEWORD,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sChecksum,
  writeD2sSave113c,
} from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  buildAndVerifyPrereqSave,
  buildHeadlessVerificationRecording,
  buildPrereqSaveBytes,
  computeExpectedWaypointMenuIndices113c,
  isExpansionOnlyItemCode113c,
  normalizeQuestWordForLoad113c,
  readLoadedWaypointIndices113c,
  readUnlockedWaypointIndices113c,
  requireWaypointIndexForAreaId113c,
  resolveCanonicalBaseSave,
  validateExpectedVerifySpec,
  validatePrereqSaveItemSpec,
  validatePrereqSaveSpec,
  validatePrereqSaveSpecFile,
  validateQuestWordsRecord,
  verifySaveOnHeadlessDll,
  type PrereqSaveSpec,
} from '../../../tools/oracle/build-prereq-save.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BASE_SORC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const K7_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-prereq-specs.json')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

const EXPECTED_K7_FILENAMES: readonly string[] = [
  'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-coldplains.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-stony-darkwood.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-blackmarsh.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-outercloister-jail.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-innercloister-cata2.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-q6-andariel-done.d2s',
]

describe('[#2054] prerequisite .d2s save builder & Act 1 waypoint/quest layout', () => {
  const baseBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  const tables = getDefault113cItemDataTables()

  it('encodes exact 1.13c Woo! quest and WS waypoint binary layouts and valid checksums', () => {
    const built = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        unlockWaypointAreaIds: [1, 3, 4, 5, 6, 27, 29, 32, 35],
        questWords: {
          1: 0x0001, // A1Q1 Den of Evil completed
          3: 0x0002, // A1Q5 Tools of the Trade (word 3) reward pending
          4: 0x0004, // A1Q3 Search for Cain (word 4) started
          5: 0x0001, // A1Q4 Forgotten Tower (word 5) completed
          6: 0x2001, // A1Q6 Andariel killed + Warriv east
          41: 0x0002, // Akara respec available
        },
      },
      tables,
    )

    expect(verifyD2sChecksum(built.bytes)).toBe(true)
    expect(built.parsed.name).toBe('Oracle')
    expect(built.parsed.activeDifficulty).toBe(0)
    expect(built.parsed.activeAct).toBe(0)
    expect(built.bytes[0xa8]).toBe(0x80)
    expect(built.bytes[0xa9]).toBe(0x00)
    expect(built.bytes[0xaa]).toBe(0x00)

    // Woo! header at 0x14F (version 6, size 298), Normal quest words at 0x159 + w*2
    const dv = new DataView(built.bytes.buffer, built.bytes.byteOffset, built.bytes.byteLength)
    expect(dv.getUint32(0x14f, true)).toBe(0x216f6f57)
    expect(dv.getUint32(0x153, true)).toBe(6)
    expect(dv.getUint16(0x157, true)).toBe(298)
    expect(dv.getUint16(0x159 + 1 * 2, true)).toBe(0x0001)
    expect(dv.getUint16(0x159 + 3 * 2, true)).toBe(0x0002)
    expect(dv.getUint16(0x159 + 4 * 2, true)).toBe(0x0004)
    expect(dv.getUint16(0x159 + 5 * 2, true)).toBe(0x0001)
    expect(dv.getUint16(0x159 + 6 * 2, true)).toBe(0x2001)
    expect(dv.getUint16(0x159 + 41 * 2, true)).toBe(0x0002)

    // WS header at 0x279 (version 1, size 80), Normal slot at 0x281: [0x02, 0x01, 0xFF, 0x01, ...]
    expect(dv.getUint16(0x279, true)).toBe(0x5357)
    expect(dv.getUint32(0x27b, true)).toBe(1)
    expect(dv.getUint16(0x27f, true)).toBe(80)
    expect(built.bytes[0x281]).toBe(0x02)
    expect(built.bytes[0x282]).toBe(0x01)
    expect(built.bytes[0x283]).toBe(0xff) // Act 1 WPs 0..7 (L1, L3, L4, L5, L6, L27, L29, L32)
    expect(built.bytes[0x284]).toBe(0x01) // Act 1 WP 8 (L35 Catacombs L2)
    for (let off = 0x285; off < 0x299; off++) {
      expect(built.bytes[off]).toBe(0x00)
    }

    expect(readUnlockedWaypointIndices113c(built.parsed, 0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(built.expectedQuestWordsNormalized[6]).toBe(0x0001)
    expect(built.expectedQuestWordsNormalized[3]).toBe(0x8002)
    expect(built.expectedQuestWordsNormalized[41]).toBe(0x8002)
  })

  it('implements D2Common:0x6FD7D140 load-time quest word normalization accurately', () => {
    expect(normalizeQuestWordForLoad113c(6, 0x2001)).toBe(0x0001)
    expect(normalizeQuestWordForLoad113c(1, 0x6001)).toBe(0x0001)
    expect(normalizeQuestWordForLoad113c(1, 0x2002)).toBe(0x8002)
    expect(normalizeQuestWordForLoad113c(41, 0x2002)).toBe(0x8002)
    // Words 42..47 are outside the 0..41 loop (< 0x2AE) and preserved verbatim.
    expect(normalizeQuestWordForLoad113c(42, 0x6002)).toBe(0x6002)
  })

  it('rejects invalid waypoint area IDs, quest indices/values, class mismatches, and unknown items', () => {
    expect(() => requireWaypointIndexForAreaId113c(2)).toThrow(/WAYPOINT_AREA_IDS_113C/)
    expect(() => requireWaypointIndexForAreaId113c(8)).toThrow(/WAYPOINT_AREA_IDS_113C/)
    expect(() => requireWaypointIndexForAreaId113c(39)).toThrow(/WAYPOINT_AREA_IDS_113C/)
    expect(() => requireWaypointIndexForAreaId113c(999)).toThrow(/WAYPOINT_AREA_IDS_113C/)

    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/non-empty array/)

    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1, 2],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/Invalid 1\.13c waypoint areaId 2/)

    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 3, // Paladin spec against Sorceress base save
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/does not match spec charClass/)

    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: { 48: 1 },
        },
        tables,
      ),
    ).toThrow(/questWords key "48"/)

    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'zzz', quality: 2 }],
        },
        tables,
      ),
    ).toThrow(/Unknown 1\.13c item code/)
  })

  it('strictly validates PrereqSaveSpec, wrapper objects, items, and numeric ranges with zero silent defaults', async () => {
    const validFullSpec: PrereqSaveSpec = {
      baseSave: 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s',
      charClass: 1,
      level: 40,
      exp: 17499999,
      skills: [[54, 1]],
      stats: [[0, 5]],
      difficulty: 0,
      act: 0,
      mapSeed: 12345,
      unlockWaypointAreaIds: [1, 3],
      questWords: { 1: 0x0001, 6: 0x2001 },
      items: [
        { code: 'cap', quality: 2, ilvl: 12 },
        { code: 'qui', bodyLoc: 3, quality: 2, ilvl: 12 },
      ],
      outPath: 'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s',
    }

    // Positive validation cases.
    expect(validatePrereqSaveSpec(validFullSpec).outPath).toBe(validFullSpec.outPath)
    expect(validatePrereqSaveSpecFile({ specs: [validFullSpec] })).toHaveLength(1)
    expect(validatePrereqSaveSpecFile(validFullSpec)).toHaveLength(1)
    expect(validatePrereqSaveItemSpec({ code: 'cap', bodyLoc: 1, quality: 2, ilvl: 12 })).toEqual({
      code: 'cap',
      bodyLoc: 1,
      quality: 2,
      ilvl: 12,
    })
    expect(validateQuestWordsRecord({ 0: 0, 47: 0xffff })).toEqual({ 0: 0, 47: 0xffff })
    expect(validateExpectedVerifySpec({ difficulty: 0, questWords: { 6: 0x0001 } })).toEqual({
      difficulty: 0,
      questWords: { 6: 0x0001 },
    })

    // Unknown keys rejected on PrereqSaveSpec, items[i], and { specs } wrapper.
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, unknownTopKey: 1 })).toThrow(
      /Unknown field "unknownTopKey"/,
    )
    expect(() =>
      validatePrereqSaveSpec({
        ...validFullSpec,
        items: [{ code: 'cap', extraItemKey: true }],
      }),
    ).toThrow(/Unknown field "extraItemKey"/)
    expect(() =>
      validatePrereqSaveSpecFile({ specs: [validFullSpec], unexpectedWrapperKey: 'x' }),
    ).toThrow(/Unknown field "unexpectedWrapperKey"/)
    expect(() =>
      buildPrereqSaveBytes(baseBytes, {
        ...validFullSpec,
        bogusKey: 123,
      } as unknown as PrereqSaveSpec, tables),
    ).toThrow(/Unknown field "bogusKey"/)
    await expect(
      buildAndVerifyPrereqSave({ ...validFullSpec, bogusKey: 123 } as unknown as PrereqSaveSpec),
    ).rejects.toThrow(/Unknown field "bogusKey"/)

    // Invalid bodyLoc (0 / negative / >12 / NaN) rejected rather than silently routed to inventory.
    for (const badBodyLoc of [0, -1, 13, 1.5, Number.NaN]) {
      expect(() =>
        buildPrereqSaveBytes(
          baseBytes,
          {
            charClass: 1,
            difficulty: 0,
            act: 0,
            unlockWaypointAreaIds: [1],
            questWords: {},
            items: [{ code: 'cap', bodyLoc: badBodyLoc, quality: 2, ilvl: 12 }],
          },
          tables,
        ),
      ).toThrow(/bodyLoc/)
    }

    // Invalid equipped item quality & ilvl rejected.
    for (const badQuality of [0, 9, 2.5]) {
      expect(() =>
        validatePrereqSaveItemSpec({ code: 'qui', bodyLoc: 3, quality: badQuality, ilvl: 12 }),
      ).toThrow(/quality/)
    }
    for (const badIlvl of [0, 100, 12.5]) {
      expect(() =>
        validatePrereqSaveItemSpec({ code: 'qui', bodyLoc: 3, quality: 2, ilvl: badIlvl }),
      ).toThrow(/ilvl/)
    }

    // Invalid exp, mapSeed, skills, stats, questWords, unlockWaypointAreaIds, outPath rejected.
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, exp: -1 })).toThrow(/\.exp/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, exp: 0x1_0000_0000 })).toThrow(/\.exp/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, exp: 12.5 })).toThrow(/\.exp/)

    expect(() => validatePrereqSaveSpec({ ...validFullSpec, mapSeed: 0 })).toThrow(/\.mapSeed/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, mapSeed: -5 })).toThrow(/\.mapSeed/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, mapSeed: 12.3 })).toThrow(/\.mapSeed/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, mapSeed: 0x1_0000_0000 })).toThrow(
      /\.mapSeed/,
    )

    expect(() =>
      validatePrereqSaveSpec({ ...validFullSpec, skills: [[54, 0]] }),
    ).toThrow(/skills\[0\]\[1\]/)
    expect(() =>
      validatePrereqSaveSpec({ ...validFullSpec, skills: [[-1, 1]] }),
    ).toThrow(/skills\[0\]\[0\]/)
    expect(() =>
      validatePrereqSaveSpec({ ...validFullSpec, stats: [[0, -2]] }),
    ).toThrow(/stats\[0\]\[1\]/)
    expect(() =>
      validatePrereqSaveSpec({ ...validFullSpec, stats: [[0, 1, 2]] as unknown as [number, number][] }),
    ).toThrow(/2-tuple/)

    expect(() => validateQuestWordsRecord([])).toThrow(/plain object/)
    expect(() => validateQuestWordsRecord(null)).toThrow(/plain object/)
    expect(() => validateQuestWordsRecord({ '-1': 1 })).toThrow(/questWords key/)
    expect(() => validateQuestWordsRecord({ 48: 1 })).toThrow(/questWords key/)
    expect(() => validateQuestWordsRecord({ 1: 0x10000 })).toThrow(/Invalid quest word value/)

    expect(() =>
      validatePrereqSaveSpec({
        ...validFullSpec,
        unlockWaypointAreaIds: '1' as unknown as number[],
      }),
    ).toThrow(/non-empty array/)
    expect(() => validatePrereqSaveSpec({ ...validFullSpec, outPath: '   ' })).toThrow(/\.outPath/)

    // verifySaveOnHeadlessDll enforces expectedSpec.difficulty, items (with multiplicity), questWords, and unknown keys before Wine.
    const freshSavePath = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s')
    await expect(
      verifySaveOnHeadlessDll(freshSavePath, { difficulty: 1 }),
    ).rejects.toThrow(/activeDifficulty=0 does not match expected difficulty=1/)
    await expect(
      verifySaveOnHeadlessDll(freshSavePath, { items: [{ code: 'cap', quality: 2 }] }),
    ).rejects.toThrow(/missing requested item\[0\] code="cap"/)
    const outerSavePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/saves/k7/k7-a1-wp-outercloister-jail.d2s',
    )
    await expect(
      verifySaveOnHeadlessDll(outerSavePath, {
        items: [
          { code: 'cap', quality: 2 },
          { code: 'cap', quality: 2 },
        ],
      }),
    ).rejects.toThrow(/missing requested item\[1\] code="cap"/)
    await expect(
      verifySaveOnHeadlessDll(freshSavePath, { questWords: { 48: 1 } }),
    ).rejects.toThrow(/questWords key "48"/)
    await expect(
      verifySaveOnHeadlessDll(
        freshSavePath,
        { difficulty: 0, unknownFlag: true } as unknown as Partial<PrereqSaveSpec>,
      ),
    ).rejects.toThrow(/Unknown field "unknownFlag"/)
  })

  it('resolves canonical base saves for L1, intermediate L2..39, L40+, and rejects header-only Barbarian L1', () => {
    expect(basename(resolveCanonicalBaseSave(1, 1, REPO_ROOT))).toBe('a1-sorceress-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(1, 15, REPO_ROOT))).toBe('a1-sorceress-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(1, 39, REPO_ROOT))).toBe('a1-sorceress-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(1, 40, REPO_ROOT))).toBe('sorceress-l40-elemental.d2s')
    expect(basename(resolveCanonicalBaseSave(1, undefined, REPO_ROOT))).toBe(
      'sorceress-l40-elemental.d2s',
    )

    // Verify resolved L1 base save is a full .d2s that parses cleanly.
    const l1SorcBytes = new Uint8Array(readFileSync(resolveCanonicalBaseSave(1, 15, REPO_ROOT)))
    expect(readD2sSave113c(l1SorcBytes, tables).level).toBe(1)

    // Barbarian L1 fixture (a1-barbarian-l1.d2s) is a 335B header-only file and must be omitted from L1 resolution.
    expect(() => resolveCanonicalBaseSave(4, 1, REPO_ROOT)).toThrow(/specify spec\.baseSave explicitly/)
    expect(() => resolveCanonicalBaseSave(4, 15, REPO_ROOT)).toThrow(/specify spec\.baseSave explicitly/)
    expect(basename(resolveCanonicalBaseSave(4, 40, REPO_ROOT))).toBe('barbarian-l40-warcries.d2s')

    // Expansion classes: Druid (5) & Assassin (6) canonical L1 and L40 full base saves (#2100).
    expect(basename(resolveCanonicalBaseSave(5, 1, REPO_ROOT))).toBe('a1-druid-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(5, 20, REPO_ROOT))).toBe('a1-druid-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(5, 40, REPO_ROOT))).toBe('druid-l40-base.d2s')
    expect(basename(resolveCanonicalBaseSave(5, undefined, REPO_ROOT))).toBe('druid-l40-base.d2s')
    expect(basename(resolveCanonicalBaseSave(6, 1, REPO_ROOT))).toBe('a1-assassin-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(6, 20, REPO_ROOT))).toBe('a1-assassin-l1.d2s')
    expect(basename(resolveCanonicalBaseSave(6, 40, REPO_ROOT))).toBe('assassin-l40-base.d2s')
    expect(basename(resolveCanonicalBaseSave(6, undefined, REPO_ROOT))).toBe('assassin-l40-base.d2s')

    for (const [charClass, targetLevel, expectedLevel] of [
      [5, 1, 1],
      [5, 40, 40],
      [6, 1, 1],
      [6, 40, 40],
    ] as const) {
      const saveBytes = new Uint8Array(
        readFileSync(resolveCanonicalBaseSave(charClass, targetLevel, REPO_ROOT)),
      )
      expect(saveBytes.byteLength).toBeGreaterThanOrEqual(400)
      expect(verifyD2sChecksum(saveBytes)).toBe(true)
      const parsed = readD2sSave113c(saveBytes, tables)
      expect(parsed.classId).toBe(charClass)
      expect(parsed.level).toBe(expectedLevel)
      expect(parsed.name).toBe('Oracle')
    }

    // Invalid levels rejected cleanly.
    expect(() => resolveCanonicalBaseSave(1, 0, REPO_ROOT)).toThrow(/Invalid targetLevel/)
    expect(() => resolveCanonicalBaseSave(1, 100, REPO_ROOT)).toThrow(/Invalid targetLevel/)
  })

  it('author-save.py rejects mismatched charName against base .d2s header before launching Wine', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'author-save-unit-'))
    try {
      const specPath = join(tmpDir, 'bad-charname.json')
      const outPath = join(tmpDir, 'out.d2s')
      writeFileSync(
        specPath,
        JSON.stringify({
          base: BASE_SORC_SAVE,
          charName: 'WrongName',
          difficulty: 0,
        }),
        'utf8',
      )
      const proc = spawnSync(
        'python3',
        ['-B', resolve(REPO_ROOT, 'tools/oracle/author-save.py'), specPath, outPath],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      expect(proc.status).not.toBe(0)
      expect(proc.stderr).toMatch(/charName mismatch/)
      expect(existsSync(outPath)).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('places inventory imbueable cap without colliding and routes equipped items to oracleEquip', () => {
    const built = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        unlockWaypointAreaIds: [1, 3, 4, 5, 6, 27, 29],
        questWords: {},
        items: [
          { code: 'cap', quality: 2, ilvl: 12 },
          { code: 'tsc' },
          { code: 'qui', bodyLoc: 3, quality: 2, ilvl: 12 },
        ],
      },
      tables,
    )

    expect(built.equipSpecs).toEqual([['qui', 3, 2, 12]])
    const cap = built.parsed.items.find((it) => it.code.trim() === 'cap')
    expect(cap).toBeDefined()
    expect(cap!.quality).toBe(2)
    expect(cap!.ilvl).toBe(12)
    expect(cap!.container).toBe('inventory')
    expect(cap!.gridX).toBe(0)
    expect(cap!.gridY).toBe(0)
    expect(built.parsed.items.filter((it) => it.code.trim() === 'tsc').length).toBe(2)
  })

  it('loads patched quests, waypoints, and imbueable cap cleanly into live TS kernel with F3+ S2C 0x28/0x52/0x63 parity', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )

    const built = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        unlockWaypointAreaIds: [1, 3, 4, 5, 6, 27, 29],
        questWords: { 6: 0x0001 },
        items: [{ code: 'cap', quality: 2, ilvl: 12 }],
      },
      tables,
    )

    const rec = buildHeadlessVerificationRecording(built.bytes, {
      name: 'unit-verify-outercloister',
      resolveAreaBootstrap,
      tables,
    })
    expect(rec.ts52Seen).toBe(true)
    expect(rec.tsWaypointIndices).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(rec.tsQuestWords[6]).toBe(0x0001)
    expect(rec.tsQuestWords[1]).toBe(0x0000)

    // Verify live kernel memory recognizes the inventory `cap` as Charsi-imbueable (`ITEMS_CheckIfImbueable === 1`).
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: built.bytes,
      seed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    adapter.bridge.stepFrame()
    const m = adapter.bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()
    const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    let pItem = m.get(pInv, D2InventoryStrc.pFirstItem) >>> 0
    let foundImbueableCap = false
    let guard = 0
    while (pItem !== 0 && guard++ < 128) {
      const owned = adapter.bridge.getPlayerOwnedItems(adapter.handle.clientId)
      const capRec = owned.find((it) => it.code.trim() === 'cap')
      if (capRec !== undefined && m.get(pItem, D2UnitStrc.dwUnitId) === capRec.id) {
        expect(ITEMS_CheckIfImbueable113c(m, pItem)).toBe(1)
        foundImbueableCap = true
      }
      const pItemData = m.get(pItem, D2UnitStrc.pUnitData) >>> 0
      pItem = pItemData !== 0 ? (m.u32((pItemData + 0x64) >>> 0) >>> 0) : 0
    }
    expect(foundImbueableCap).toBe(true)

    // Verify exportD2s() chaining preserves quests, waypoints, items, and valid checksum on reload.
    const exported = adapter.exportD2s()
    expect(verifyD2sChecksum(exported)).toBe(true)
    const exportedParsed = readD2sSave113c(exported, tables)
    expect(readUnlockedWaypointIndices113c(exportedParsed, 0)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(exportedParsed.quests[0][6]).toBe(0x0001)
    expect(exportedParsed.items.some((it) => it.code.trim() === 'cap' && it.quality === 2)).toBe(true)
    const chainedRec = buildHeadlessVerificationRecording(exported, {
      name: 'unit-verify-chained',
      resolveAreaBootstrap,
      tables,
    })
    expect(chainedRec.tsWaypointIndices).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(chainedRec.tsQuestWords[6]).toBe(0x0001)
  }, 60_000)

  it('commits all 7 pinned Act 1 prerequisite saves matching k7-prereq-specs.json', async () => {
    const validatedSpecs = validatePrereqSaveSpecFile(
      JSON.parse(readFileSync(K7_SPECS_PATH, 'utf8')),
    )
    expect(validatedSpecs.map((s) => s.outPath)).toEqual(EXPECTED_K7_FILENAMES)

    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )

    for (let i = 0; i < validatedSpecs.length; i++) {
      const spec = validatedSpecs[i]!
      const fullPath = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(fullPath), `missing pinned save ${spec.outPath}`).toBe(true)

      const raw = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(raw)).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)

      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) {
        expectedQuestWordsNormalized[w] = 0
      }
      for (const [k, v] of Object.entries(spec.questWords)) {
        const wIdx = Number(k)
        expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(v))
      }

      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })

      // Ensure npcIntro payload bytes are zeroed (matching D2gsKernelBridge113c fresh-join init).
      for (let off = 4; off < 52; off++) {
        expect(parsed.npcIntro[off]).toBe(0)
      }

      const rec = buildHeadlessVerificationRecording(raw, {
        name: `verify-k7-${String(i)}`,
        resolveAreaBootstrap,
        tables,
      })
      expect(rec.ts52Seen).toBe(true)
      expect(rec.tsWaypointIndices).toEqual(expectedWpIndices)
      for (let w = 0; w < 48; w++) {
        expect(rec.tsQuestWords[w]).toBe(expectedQuestWordsNormalized[w])
      }
    }
  }, 120_000)

  it('supports tbk/ibk tome quantity serialization, default stackable quantity=1, and strict validation', async () => {
    // Positive validation & defaults for stackable tomes (`tbk` & `ibk`).
    expect(validatePrereqSaveItemSpec({ code: 'tbk', quantity: 1 })).toEqual({
      code: 'tbk',
      quantity: 1,
    })
    expect(validatePrereqSaveItemSpec({ code: 'tbk', quantity: 20 })).toEqual({
      code: 'tbk',
      quantity: 20,
    })
    expect(validatePrereqSaveItemSpec({ code: 'ibk', quantity: 0 })).toEqual({
      code: 'ibk',
      quantity: 0,
    })

    // Reject out-of-range quantities, non-integer quantities, equipped quantity, and non-stackable quantity.
    for (const badQty of [-1, 512, 1.5, Number.NaN]) {
      expect(() => validatePrereqSaveItemSpec({ code: 'tbk', quantity: badQty })).toThrow(
        /quantity/,
      )
    }
    expect(() =>
      validatePrereqSaveItemSpec({ code: 'tbk', bodyLoc: 4, quantity: 1 }),
    ).toThrow(/bodyLoc/)
    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'cap', quality: 2, quantity: 3 }],
        },
        tables,
      ),
    ).toThrow(/non-stackable/)

    // Build Cow-ready inventory with `box`, `leg`, explicit `tbk` (quantity=1), and default-quantity `ibk` (defaults to 1).
    const built = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        unlockWaypointAreaIds: [1],
        questWords: { 4: 0x0000, 40: 0x0401 },
        items: [
          { code: 'box' },
          { code: 'leg', quality: 2, ilvl: 12 },
          { code: 'tbk', quantity: 7 },
          { code: 'ibk' },
        ],
      },
      tables,
    )

    expect(verifyD2sChecksum(built.bytes)).toBe(true)
    const tbkItem = built.parsed.items.find((it) => it.code.trim() === 'tbk')
    const ibkItem = built.parsed.items.find((it) => it.code.trim() === 'ibk')
    expect(tbkItem).toBeDefined()
    expect(tbkItem!.quantity).toBe(7)
    expect(tbkItem!.tomeData).toBe(0)
    expect(tbkItem!.container).toBe('inventory')
    expect(ibkItem).toBeDefined()
    expect(ibkItem!.quantity).toBe(1)
    expect(ibkItem!.tomeData).toBe(1)

    // Post-writeback assertion enforces exact quantity match when specified.
    assertSaveMatchesSpecPostWriteback(
      built.parsed,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        items: [
          { code: 'box' },
          { code: 'leg', quality: 2 },
          { code: 'tbk', quantity: 7 },
          { code: 'ibk', quantity: 1 },
        ],
      },
      built,
    )
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        built.parsed,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          items: [{ code: 'tbk', quantity: 20 }],
        },
        built,
      ),
    ).toThrow(/missing requested item\[0\] code="tbk".*quantity=20/)

    // Verify live TS kernel loads the patched save with `tbk` cleanly and replays byte-identically.
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const rec = buildHeadlessVerificationRecording(built.bytes, {
      name: 'unit-verify-cow-tbk',
      resolveAreaBootstrap,
      tables,
    })
    expect(rec.ts52Seen).toBe(true)
    expect(rec.tsWaypointIndices).toEqual([0])
  }, 60_000)

  it('discovers and walks to town waypoints across all 5 Acts (L40 Obj 156, L75 Obj 237, L103 Obj 398, L109 Obj 429)', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )

    const multiActSaves: readonly {
      readonly relPath: string
      readonly expectedAreaId: number
      readonly expectedTownWpIdx: number
    }[] = [
      { relPath: 'tests/fixtures/oracle/saves/k4-act2-quest.d2s', expectedAreaId: 40, expectedTownWpIdx: 9 },
      { relPath: 'tests/fixtures/oracle/saves/k4-act3-quest.d2s', expectedAreaId: 75, expectedTownWpIdx: 18 },
      { relPath: 'tests/fixtures/oracle/saves/k4-act4-quest.d2s', expectedAreaId: 103, expectedTownWpIdx: 27 },
      { relPath: 'tests/fixtures/oracle/saves/k4-act5-quest.d2s', expectedAreaId: 109, expectedTownWpIdx: 30 },
    ]

    for (let i = 0; i < multiActSaves.length; i++) {
      const entry = multiActSaves[i]!
      const fullPath = resolve(REPO_ROOT, entry.relPath)
      expect(existsSync(fullPath), `missing multi-Act save ${entry.relPath}`).toBe(true)

      const raw = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(raw)).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      const saveWpIndices = readUnlockedWaypointIndices113c(parsed, parsed.activeDifficulty)
      // Clicking the town waypoint activates that Act's town waypoint bit if not already set in the .d2s.
      const expectedAfterTownClick = Array.from(
        new Set([...saveWpIndices, entry.expectedTownWpIdx]),
      ).sort((a, b) => a - b)

      const rec = buildHeadlessVerificationRecording(raw, {
        name: `verify-multiact-L${String(entry.expectedAreaId)}`,
        resolveAreaBootstrap,
        tables,
      })
      expect(rec.wpUnitId).toBeGreaterThan(0)
      expect(rec.townAreaId).toBe(entry.expectedAreaId)
      expect(rec.ts52Seen).toBe(true)
      expect(rec.tsWaypointIndices).toEqual(expectedAfterTownClick)
      expect(rec.tsQuestWords).toHaveLength(48)
    }
  }, 120_000)
})

describe('[#2067] expected S2C 0x63 waypoint set of the headless verifier', () => {
  const tables = getDefault113cItemDataTables()
  const TOWNS = [
    { act: 1, areaId: 1, wpIdx: 0 },
    { act: 2, areaId: 40, wpIdx: 9 },
    { act: 3, areaId: 75, wpIdx: 18 },
    { act: 4, areaId: 103, wpIdx: 27 },
    { act: 5, areaId: 109, wpIdx: 30 },
  ] as const

  it('without a spec: waypoints held after load plus the town waypoint the click activates, for every Act', () => {
    for (const town of TOWNS) {
      expect(requireWaypointIndexForAreaId113c(town.areaId)).toBe(town.wpIdx)
      // A save that holds only the Rogue Encampment waypoint.
      expect(computeExpectedWaypointMenuIndices113c([0], town.wpIdx)).toEqual(
        town.wpIdx === 0 ? [0] : [0, town.wpIdx],
      )
      // A save that already holds its town waypoint and a later one: nothing is duplicated.
      expect(
        computeExpectedWaypointMenuIndices113c([0, town.wpIdx, 38], town.wpIdx),
      ).toEqual([...new Set([0, town.wpIdx, 38])].sort((a, b) => a - b))
    }

    // The committed multi-Act quest saves store index 0 only; their town bit comes from the click.
    for (const town of TOWNS.slice(1)) {
      const raw = new Uint8Array(
        readFileSync(resolve(REPO_ROOT, `tests/fixtures/oracle/saves/k4-act${String(town.act)}-quest.d2s`)),
      )
      const parsed = readD2sSave113c(raw, tables)
      const loaded = readLoadedWaypointIndices113c(parsed, parsed.activeDifficulty)
      expect(loaded).toEqual([0])
      expect(computeExpectedWaypointMenuIndices113c(loaded, town.wpIdx)).toEqual([0, town.wpIdx])
    }
  })

  it('with a spec: exactly the waypoints the spec lists', () => {
    expect(computeExpectedWaypointMenuIndices113c([0], 9, [1, 40])).toEqual([0, 9])
    expect(computeExpectedWaypointMenuIndices113c([0], 9, [40, 1, 40, 42])).toEqual([
      0,
      9,
      requireWaypointIndexForAreaId113c(42),
    ])
    // The spec is authoritative: the town is not added behind its back.
    expect(computeExpectedWaypointMenuIndices113c([0], 9, [1])).toEqual([0])
    expect(() => computeExpectedWaypointMenuIndices113c([0], 9, [2])).toThrow(RangeError)
  })

  it('applies the DLL waypoint-slot load rule: stale header drops the bits, index 0 is always set', () => {
    const raw = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k4-act2-quest.d2s')),
    )
    const parsed = readD2sSave113c(raw, tables)
    const diff = parsed.activeDifficulty
    const withSlot = (slot: Uint8Array): typeof parsed => {
      const waypoints = parsed.waypoints.map((w, i) => (i === diff ? slot : w))
      return { ...parsed, waypoints } as unknown as typeof parsed
    }
    const slot = (header: readonly [number, number], bits: readonly number[]): Uint8Array => {
      const out = new Uint8Array(parsed.waypoints[diff]!.byteLength)
      out[0] = header[0]
      out[1] = header[1]
      for (const wpIdx of bits) out[2 + (wpIdx >> 3)]! |= 1 << (wpIdx & 7)
      return out
    }
    // Current header 0x0102: stored bits are kept and index 0 is OR-ed in.
    expect(readLoadedWaypointIndices113c(withSlot(slot([0x02, 0x01], [3, 9])), diff)).toEqual([0, 3, 9])
    // Header 0x0101 or 0x0000: the stored bits are dropped, only index 0 remains.
    expect(readLoadedWaypointIndices113c(withSlot(slot([0x01, 0x01], [3, 9])), diff)).toEqual([0])
    expect(readLoadedWaypointIndices113c(withSlot(slot([0x00, 0x00], [3, 9])), diff)).toEqual([0])
    // The raw reader still reports exactly the stored bits.
    expect(readUnlockedWaypointIndices113c(withSlot(slot([0x02, 0x01], [3, 9])), diff)).toEqual([3, 9])
  })
})

describe('[#2099] K9 prereq save builder extensions (gold, unequip, c2s, identified, totalSockets, curDurability)', () => {
  const baseBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  const tables = getDefault113cItemDataTables()

  it('validates and preserves gold, unequip, and c2s fields while rejecting malformed values', () => {
    const spec = validatePrereqSaveSpec({
      charClass: 1,
      difficulty: 0,
      act: 0,
      gold: 50000,
      unequip: [4, 5],
      c2s: ['40', '1c 04 00'],
      unlockWaypointAreaIds: [1],
      questWords: {},
      outPath: 'tests/fixtures/oracle/saves/k9/sample.d2s',
    })
    expect(spec.gold).toBe(50000)
    expect(spec.unequip).toEqual([4, 5])
    expect(spec.c2s).toEqual(['40', '1c0400'])
    expect(
      validateExpectedVerifySpec({
        difficulty: 0,
        gold: 50000,
        unequip: [4, 5],
        c2s: ['40'],
      }),
    ).toEqual({ difficulty: 0 })

    expect(() => validatePrereqSaveSpec({ ...spec, gold: -1 })).toThrow(/\.gold/)
    expect(() => validatePrereqSaveSpec({ ...spec, gold: 0x1_0000_0000 })).toThrow(/\.gold/)
    expect(() => validatePrereqSaveSpec({ ...spec, gold: 1.5 })).toThrow(/\.gold/)
    expect(() => validatePrereqSaveSpec({ ...spec, unequip: [0] })).toThrow(/\.unequip/)
    expect(() => validatePrereqSaveSpec({ ...spec, unequip: [13] })).toThrow(/\.unequip/)
    expect(() => validatePrereqSaveSpec({ ...spec, c2s: [''] })).toThrow(/\.c2s/)
    expect(() => validatePrereqSaveSpec({ ...spec, c2s: ['abc'] })).toThrow(/\.c2s/)
    expect(() => validatePrereqSaveSpec({ ...spec, c2s: ['zz'] })).toThrow(/\.c2s/)

    // `unequip` removes equipped items at the requested bodyLoc slots from pre-writeback bytes
    // so occupied starter slots never swap onto the cursor during oracleEquip.
    const amaBase = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/a1-amazon-l1.d2s')),
    )
    const unequipped = buildPrereqSaveBytes(
      amaBase,
      {
        charClass: 0,
        difficulty: 0,
        act: 0,
        unequip: [4, 5],
        unlockWaypointAreaIds: [1],
        questWords: {},
        items: [
          { code: 'lbb', bodyLoc: 4, quality: 2, ilvl: 40 },
          { code: 'aqv', bodyLoc: 5, quality: 2, ilvl: 40 },
        ],
      },
      tables,
    )
    expect(unequipped.parsed.items.some((it) => it.bodyLoc === 4 || it.bodyLoc === 5)).toBe(false)
    expect(unequipped.equipSpecs).toEqual([
      ['lbb', 4, 2, 40],
      ['aqv', 5, 2, 40],
    ])
  })

  it('encodes unidentified magic, socketed armor, and damaged durability items in .d2s round-trip', () => {
    const built = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        unlockWaypointAreaIds: [1],
        questWords: {},
        items: [
          { code: 'cap', quality: 4, ilvl: 12, identified: false },
          { code: 'qui', quality: 2, ilvl: 12, totalSockets: 2 },
          { code: 'buc', quality: 2, ilvl: 12, curDurability: 3 },
          { code: 'hlm', quality: 2, ilvl: 12, curDurability: 99 },
        ],
      },
      tables,
    )

    expect(verifyD2sChecksum(built.bytes)).toBe(true)
    const unidCap = built.parsed.items.find((it) => it.code.trim() === 'cap')
    expect(unidCap).toBeDefined()
    expect(unidCap!.identified).toBe(false)
    expect(unidCap!.quality).toBe(4)

    const sockQui = built.parsed.items.find((it) => it.code.trim() === 'qui')
    expect(sockQui).toBeDefined()
    expect(sockQui!.socketed).toBe(true)
    expect(sockQui!.totalSockets).toBe(2)

    const dmgBuc = built.parsed.items.find((it) => it.code.trim() === 'buc')
    expect(dmgBuc).toBeDefined()
    expect(dmgBuc!.curDurability).toBe(3)
    expect(dmgBuc!.maxDurability).toBe(12)

    // curDurability > maxDurability is clamped cleanly to maxDurability (12).
    const clampedHlm = built.parsed.items.find((it) => it.code.trim() === 'hlm')
    expect(clampedHlm).toBeDefined()
    expect(clampedHlm!.curDurability).toBe(12)
    expect(clampedHlm!.maxDurability).toBe(12)

    // Post-writeback item matching verifies identified, totalSockets, and clamped curDurability.
    assertSaveMatchesSpecPostWriteback(
      built.parsed,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        items: [
          { code: 'cap', quality: 4, identified: false },
          { code: 'qui', quality: 2, totalSockets: 2 },
          { code: 'buc', quality: 2, curDurability: 3 },
          { code: 'hlm', quality: 2, curDurability: 99 },
        ],
      },
      built,
    )
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        built.parsed,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          items: [{ code: 'cap', quality: 4, identified: true }],
        },
        built,
      ),
    ).toThrow(/identified=true/)
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        built.parsed,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          items: [{ code: 'qui', quality: 2, totalSockets: 3 }],
        },
        built,
      ),
    ).toThrow(/totalSockets=3/)
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        built.parsed,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          items: [{ code: 'buc', quality: 2, curDurability: 7 }],
        },
        built,
      ),
    ).toThrow(/curDurability=7/)

    // Reject invalid combinations and ranges.
    expect(() =>
      validatePrereqSaveItemSpec({ code: 'cap', bodyLoc: 1, identified: false }),
    ).toThrow(/bodyLoc/)
    expect(() =>
      validatePrereqSaveItemSpec({ code: 'qui', bodyLoc: 3, totalSockets: 2 }),
    ).toThrow(/bodyLoc/)
    expect(() =>
      validatePrereqSaveItemSpec({ code: 'qui', bodyLoc: 3, curDurability: 3 }),
    ).toThrow(/bodyLoc/)
    expect(() => validatePrereqSaveItemSpec({ code: 'qui', totalSockets: 7 })).toThrow(
      /totalSockets/,
    )
    expect(() => validatePrereqSaveItemSpec({ code: 'qui', curDurability: -1 })).toThrow(
      /curDurability/,
    )
    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'rvl', identified: false }],
        },
        tables,
      ),
    ).toThrow(/compact item/)
    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'tbk', curDurability: 1 }],
        },
        tables,
      ),
    ).toThrow(/non-durability/)
  })

  it('validates and serializes mercItems on saves with a hired mercenary (#2101)', () => {
    const validMercSpec = validatePrereqSaveSpec({
      charClass: 3,
      difficulty: 0,
      act: 4,
      unlockWaypointAreaIds: [1, 109],
      questWords: {},
      mercItems: [
        { code: 'cap', bodyLoc: 1, quality: 2, ilvl: 20 },
        { code: 'qui', bodyLoc: 3, quality: 2, ilvl: 20 },
        { code: 'sbw', bodyLoc: 4, quality: 2, ilvl: 20 },
      ],
      outPath: 'tests/fixtures/oracle/saves/k9/sample-merc.d2s',
    })
    expect(validMercSpec.mercItems).toHaveLength(3)

    // Reject invalid merc bodyLoc, duplicate bodyLoc, and mercItems on a base save with no hired merc.
    expect(() =>
      validatePrereqSaveSpec({
        ...validMercSpec,
        mercItems: [{ code: 'cap', bodyLoc: 5, quality: 2 }],
      }),
    ).toThrow(/merc items require bodyLoc 1, 3, or 4/)
    expect(() =>
      validatePrereqSaveSpec({
        ...validMercSpec,
        mercItems: [
          { code: 'cap', bodyLoc: 1, quality: 2 },
          { code: 'hlm', bodyLoc: 1, quality: 2 },
        ],
      }),
    ).toThrow(/Duplicate .*mercItems bodyLoc=1/)
    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          mercItems: [{ code: 'cap', bodyLoc: 1, quality: 2 }],
        },
        tables,
      ),
    ).toThrow(/existing hired mercenary/)

    // Round-trip mercItems against a real pre-hired mercenary base save.
    const preHiredBase = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-merc-a5-prehired.d2s')),
    )
    const builtMerc = buildPrereqSaveBytes(
      preHiredBase,
      {
        charClass: 3,
        difficulty: 0,
        act: 4,
        unlockWaypointAreaIds: [1, 109],
        questWords: {},
        mercItems: [
          { code: 'hlm', bodyLoc: 1, quality: 2, ilvl: 25 },
          { code: 'hla', bodyLoc: 3, quality: 2, ilvl: 25 },
          { code: 'sbw', bodyLoc: 4, quality: 2, ilvl: 25 },
        ],
      },
      tables,
    )
    expect(verifyD2sChecksum(builtMerc.bytes)).toBe(true)
    expect(builtMerc.parsed.mercItems?.map((it) => `${it.code.trim()}@${String(it.bodyLoc)}`)).toEqual([
      'hlm@1',
      'hla@3',
      'sbw@4',
    ])
    assertSaveMatchesSpecPostWriteback(
      builtMerc.parsed,
      {
        charClass: 3,
        difficulty: 0,
        act: 4,
        mercItems: [
          { code: 'hlm', bodyLoc: 1, quality: 2 },
          { code: 'hla', bodyLoc: 3, quality: 2 },
          { code: 'sbw', bodyLoc: 4, quality: 2 },
        ],
      },
      builtMerc,
    )
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        builtMerc.parsed,
        {
          charClass: 3,
          difficulty: 0,
          act: 4,
          mercItems: [{ code: 'cap', bodyLoc: 1, quality: 2 }],
        },
        builtMerc,
      ),
    ).toThrow(/mercItems.*missing requested item/)
  })
})

describe('[#2103] progression, statusFlags (Classic / Hardcore), Classic scrubbing, and author-save.py gates', () => {
  const baseBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  const tables = getDefault113cItemDataTables()

  it('validates progression (0..15 LoD, 0..12 Classic) and statusFlags (0x00/0x04/0x20/0x24) and rejects invalid values', () => {
    for (const flags of [0x00, 0x04, 0x20, 0x24] as const) {
      const validProgs = (flags & 0x20) !== 0 ? ([0, 4, 5, 8, 10, 12, 15] as const) : ([0, 4, 5, 8, 10, 12] as const)
      for (const prog of validProgs) {
        const spec = validatePrereqSaveSpec({
          charClass: 1,
          difficulty: 0,
          act: 0,
          progression: prog,
          statusFlags: flags,
          unlockWaypointAreaIds: [1],
          questWords: {},
          outPath: 'tests/fixtures/oracle/saves/k9/tmp.d2s',
        })
        expect(spec.progression).toBe(prog)
        expect(spec.statusFlags).toBe(flags)
      }
    }

    expect(validateExpectedVerifySpec({ difficulty: 1, progression: 5, statusFlags: 0x24 })).toEqual({
      difficulty: 1,
      progression: 5,
      statusFlags: 0x24,
    })

    for (const badProg of [-1, 16, 1.5, Number.NaN]) {
      expect(() =>
        validatePrereqSaveSpec({
          charClass: 1,
          difficulty: 0,
          act: 0,
          progression: badProg,
          unlockWaypointAreaIds: [1],
          questWords: {},
          outPath: 'tmp.d2s',
        }),
      ).toThrow(/\.progression/)
    }

    for (const badFlags of [-1, 0x01, 0x08, 0x28, 0x40, 0xff]) {
      expect(() =>
        validatePrereqSaveSpec({
          charClass: 1,
          difficulty: 0,
          act: 0,
          statusFlags: badFlags,
          unlockWaypointAreaIds: [1],
          questWords: {},
          outPath: 'tmp.d2s',
        }),
      ).toThrow(/\.statusFlags/)
    }

    // Classic (0x00 / 0x04) rejects expansion classes, Act 5, Act 5 WPs, mercItems, and expansion items.
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 5,
        difficulty: 0,
        act: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/Classic statusFlags=0x0/)
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 0,
        act: 4,
        statusFlags: 0x04,
        unlockWaypointAreaIds: [1],
        questWords: {},
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/Act 5 requires Expansion/)
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 0,
        act: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1, 109],
        questWords: {},
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/Act 5 waypoints require Expansion/)
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 0,
        act: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
        mercItems: [{ code: 'cap', bodyLoc: 1, quality: 2 }],
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/Classic mercenaries cannot carry equipment/)
    expect(() =>
      buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          statusFlags: 0x00,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'r01' }],
        },
        tables,
      ),
    ).toThrow(/expansion-only item code "r01"/)
  })

  it('scrubs Act 5 quests/waypoints, merc, golem, expansion items, weapon switch, and LoD 6x8 stash when building Classic saves', () => {
    expect(isExpansionOnlyItemCode113c('r01')).toBe(true)
    expect(isExpansionOnlyItemCode113c('cm1')).toBe(true)
    expect(isExpansionOnlyItemCode113c('jew')).toBe(true)
    expect(isExpansionOnlyItemCode113c('uap')).toBe(true)
    expect(isExpansionOnlyItemCode113c('cap')).toBe(false)
    expect(isExpansionOnlyItemCode113c('qui')).toBe(false)
    expect(isExpansionOnlyItemCode113c('hp1')).toBe(false)

    // Construct a LoD intermediate save containing Act 5 quests/WPs, hired merc + mercItems,
    // expansion items (r01, jew), and a Classic item sitting in LoD stash row y=6 (outside 6x4).
    const preHiredLod = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-merc-a5-prehired.d2s')),
    )
    const lodParsed = readD2sSave113c(preHiredLod, tables)
    const pollutedLod = buildPrereqSaveBytes(
      preHiredLod,
      {
        charClass: 3,
        difficulty: 0,
        act: 4,
        progression: 5,
        statusFlags: 0x20,
        unlockWaypointAreaIds: [1, 40, 75, 103, 109, 129],
        questWords: { 6: 1, 26: 1, 28: 1, 35: 1, 40: 1 },
        items: [{ code: 'r01' }, { code: 'jew', quality: 4, ilvl: 30 }],
      },
      tables,
    )
    // Inject a stash item at y=6 (LoD-only stash row >= 4) and a weapon-switch item at bodyLoc=11.
    const withOverflowStash = readD2sSave113c(pollutedLod.bytes, tables)
    const capTemplate = withOverflowStash.items.find((it) => it.code.trim() === 'cap')!
    const overflowStashCap = {
      ...capTemplate,
      location: 0,
      container: 'stash' as const,
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      storePage: 5,
      storagePage: 5,
      gridX: 4,
      gridY: 6,
      x: 4,
      y: 6,
    }
    const swapWeapon = {
      ...withOverflowStash.items.find((it) => it.code.trim() === 'lsd')!,
      location: 1,
      container: 'equipment' as const,
      bodyLoc: 11,
      equippedSlot: 11,
      equipped: true,
      storePage: 0,
      storagePage: 0,
    }
    const pollutedBytes = writeD2sSave113c(
      {
        ...withOverflowStash,
        activeWeapon: 1,
        items: [...withOverflowStash.items, overflowStashCap, swapWeapon],
      },
      tables,
    )

    // Convert to Classic Hardcore (statusFlags=0x04, progression=4).
    const classicHc = buildPrereqSaveBytes(
      pollutedBytes,
      {
        charClass: 3,
        difficulty: 0,
        act: 3,
        progression: 4,
        statusFlags: 0x04,
        unlockWaypointAreaIds: [1, 40, 75, 103],
        questWords: { 6: 1, 26: 1 },
      },
      tables,
    )

    expect(verifyD2sChecksum(classicHc.bytes)).toBe(true)
    expect(classicHc.bytes[0x24]).toBe(0x04)
    expect(classicHc.bytes[0x25]).toBe(4)
    expect(classicHc.parsed.isExpansion).toBe(false)
    expect(classicHc.parsed.isHardcore).toBe(true)
    expect(classicHc.parsed.progression).toBe(4)
    expect(classicHc.parsed.activeWeapon).toBe(0)

    // Act 5 quests & waypoints scrubbed across all 3 difficulties.
    for (const d of [0, 1, 2] as const) {
      for (const w of [28, 34, 35, 36, 37, 38, 39, 40]) {
        expect(classicHc.parsed.quests[d][w]).toBe(0)
      }
      expect(readUnlockedWaypointIndices113c(classicHc.parsed, d).every((idx) => idx < 30)).toBe(true)
    }

    // Mercenary, mercItems, Iron Golem, expansion items, and weapon-switch slot 11 scrubbed.
    expect(lodParsed.merc.seed).not.toBe(0)
    expect(classicHc.parsed.merc.seed).toBe(0)
    expect(classicHc.parsed.merc.experience).toBe(0)
    expect(classicHc.parsed.mercItems).toEqual([])
    expect(classicHc.parsed.ironGolem).toBeNull()
    expect(classicHc.parsed.items.some((it) => isExpansionOnlyItemCode113c(it.code))).toBe(false)
    expect(classicHc.parsed.items.some((it) => it.bodyLoc === 11 || it.bodyLoc === 12)).toBe(false)

    // Surviving Classic stash item was relocated cleanly inside Classic 6x4 stash bounds (x in 0..5, y in 0..3).
    const stashItems = classicHc.parsed.items.filter((it) => it.container === 'stash')
    expect(stashItems.length).toBeGreaterThanOrEqual(1)
    for (const si of stashItems) {
      expect(si.gridX).toBeGreaterThanOrEqual(0)
      expect(si.gridY).toBeGreaterThanOrEqual(0)
      expect(si.gridX + si.invWidth).toBeLessThanOrEqual(6)
      expect(si.gridY + si.invHeight).toBeLessThanOrEqual(4)
    }

    // Binary tail must end directly after empty corpse section (no 'jf' or 'kf' tags).
    const tailStr = Buffer.from(classicHc.bytes.subarray(classicHc.bytes.byteLength - 6)).toString('latin1')
    expect(tailStr).not.toContain('jf')
    expect(tailStr).not.toContain('kf')
  })

  it('author-save.py rejects dead Hardcore and insufficient progression for Nightmare/Hell before launching Wine', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'author-save-diff-gate-'))
    try {
      // 1. LoD progression=0 attempting Nightmare (difficulty=1) -> rejected before Wine.
      const nmSpec = join(tmpDir, 'nm-low-prog.json')
      writeFileSync(nmSpec, JSON.stringify({ base: BASE_SORC_SAVE, difficulty: 1 }), 'utf8')
      const procNm = spawnSync(
        'python3',
        ['-B', resolve(REPO_ROOT, 'tools/oracle/author-save.py'), nmSpec, join(tmpDir, 'nm.d2s')],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      expect(procNm.status).not.toBe(0)
      expect(procNm.stderr).toMatch(/progression=0.*cannot enter difficulty=1.*requires progression >= 5/)

      // 2. Classic progression=4 attempting Hell (difficulty=2) -> requires progression >= 8.
      const classicProg4 = buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          progression: 4,
          statusFlags: 0x00,
          unlockWaypointAreaIds: [1],
          questWords: {},
        },
        tables,
      )
      const classicSavePath = join(tmpDir, 'classic-p4.d2s')
      writeFileSync(classicSavePath, classicProg4.bytes)
      const classicHellSpec = join(tmpDir, 'classic-hell.json')
      writeFileSync(classicHellSpec, JSON.stringify({ base: classicSavePath, difficulty: 2 }), 'utf8')
      const procClassicHell = spawnSync(
        'python3',
        ['-B', resolve(REPO_ROOT, 'tools/oracle/author-save.py'), classicHellSpec, join(tmpDir, 'ch.d2s')],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      expect(procClassicHell.status).not.toBe(0)
      expect(procClassicHell.stderr).toMatch(/progression=4 \(Classic.*requires progression >= 8/)

      // 3. Dead Hardcore save (0x2c) rejected before Wine.
      const deadHcBytes = new Uint8Array(baseBytes)
      deadHcBytes[0x24] = 0x2c
      writeD2sChecksum(deadHcBytes)
      const deadHcPath = join(tmpDir, 'dead-hc.d2s')
      writeFileSync(deadHcPath, deadHcBytes)
      const deadHcSpec = join(tmpDir, 'dead-hc.json')
      writeFileSync(deadHcSpec, JSON.stringify({ base: deadHcPath, difficulty: 0 }), 'utf8')
      const procDead = spawnSync(
        'python3',
        ['-B', resolve(REPO_ROOT, 'tools/oracle/author-save.py'), deadHcSpec, join(tmpDir, 'dead.d2s')],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      expect(procDead.status).not.toBe(0)
      expect(procDead.stderr).toMatch(/dead Hardcore/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects Classic progression > 12 (explicit & implicit), scrubs LoD-only item flags/crafted items, and validates questWordsByDifficulty', () => {
    // 1. Classic progression 13..15 rejected on explicit Classic statusFlags (0x00 and 0x04).
    for (const flags of [0x00, 0x04] as const) {
      for (const badProg of [13, 14, 15] as const) {
        expect(() =>
          validatePrereqSaveSpec({
            charClass: 1,
            difficulty: 2,
            act: 3,
            progression: badProg,
            statusFlags: flags,
            unlockWaypointAreaIds: [1],
            questWords: {},
            outPath: 'tmp.d2s',
          }),
        ).toThrow(/expected integer 0\.\.12/)
      }
      // Classic progression=12 (Baron/Baroness, 3 diffs * 4 acts) is valid.
      const okClassic = validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 2,
        act: 3,
        progression: 12,
        statusFlags: flags,
        unlockWaypointAreaIds: [1],
        questWords: {},
        outPath: 'tmp.d2s',
      })
      expect(okClassic.progression).toBe(12)
    }

    // Implicit Classic base save (statusFlags omitted) also rejects progression > 12.
    const classicBase = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    expect(() =>
      buildPrereqSaveBytes(
        classicBase.bytes,
        {
          charClass: 1,
          difficulty: 2,
          act: 3,
          progression: 13,
          unlockWaypointAreaIds: [1],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/cannot have progression=13/)

    // 2. Classic scrubbing clears ITEM_FLAG_RUNEWORD, ITEM_FLAG_PERSONALIZED, ITEM_FLAG_ETHEREAL
    //    and drops LoD Crafted (quality === 8) items cleanly.
    const withBaseArmor = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        statusFlags: 0x20,
        unlockWaypointAreaIds: [1],
        questWords: {},
        items: [
          { code: 'qui', quality: 2, ilvl: 20, totalSockets: 2 },
          { code: 'cap', quality: 2, ilvl: 20 },
        ],
      },
      tables,
    )
    const parsedLod = readD2sSave113c(withBaseArmor.bytes, tables)
    const cleanQui = parsedLod.items.find((it) => it.code.trim() === 'qui')!
    const cleanCap = parsedLod.items.find((it) => it.code.trim() === 'cap')!
    const dirtyQui = {
      ...cleanQui,
      runeword: true,
      runewordData: 0x504f,
      runewordStats: [{ statId: 105, param: 0, value: 25 }],
      personalized: true,
      personalizedName: 'Oracle',
      ethereal: true,
      flags: (cleanQui.flags | ITEM_FLAG_RUNEWORD | ITEM_FLAG_PERSONALIZED | ITEM_FLAG_ETHEREAL) >>> 0,
      rawFlags:
        (cleanQui.rawFlags | ITEM_FLAG_RUNEWORD | ITEM_FLAG_PERSONALIZED | ITEM_FLAG_ETHEREAL) >>> 0,
    }
    const craftedCap = {
      ...cleanCap,
      quality: 8 as const,
      rareName1: 1,
      rareName2: 2,
      affixPrefixes: [1],
      affixSuffixes: [],
    }
    const dirtyLodBytes = writeD2sSave113c(
      {
        ...parsedLod,
        items: [
          ...parsedLod.items.filter((it) => it.code.trim() !== 'qui' && it.code.trim() !== 'cap'),
          dirtyQui,
          craftedCap,
        ],
      },
      tables,
    )
    const scrubbedClassic = buildPrereqSaveBytes(
      dirtyLodBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    expect(verifyD2sChecksum(scrubbedClassic.bytes)).toBe(true)
    const outQui = scrubbedClassic.parsed.items.find((it) => it.code.trim() === 'qui')
    expect(outQui).toBeDefined()
    expect(outQui!.runeword).toBe(false)
    expect(outQui!.personalized).toBe(false)
    expect(outQui!.ethereal).toBe(false)
    expect((outQui!.flags & (ITEM_FLAG_RUNEWORD | ITEM_FLAG_PERSONALIZED | ITEM_FLAG_ETHEREAL)) >>> 0).toBe(0)
    expect(outQui!.runewordStats).toEqual([])
    expect(scrubbedClassic.parsed.items.some((it) => it.code.trim() === 'cap')).toBe(false)

    // 3. questWordsByDifficulty validates keys strictly and populates prior-difficulty quest blocks.
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 1,
        act: 0,
        unlockWaypointAreaIds: [1],
        questWords: {},
        questWordsByDifficulty: { 3: { 1: 1 } } as unknown as Record<0 | 1 | 2, Record<number, number>>,
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/questWordsByDifficulty difficulty key "3"/)
    expect(() =>
      validatePrereqSaveSpec({
        charClass: 1,
        difficulty: 1,
        act: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
        questWordsByDifficulty: { 0: { 40: 1025 } },
        outPath: 'tmp.d2s',
      }),
    ).toThrow(/Act 5 quest word 40/)

    const nmWithPrior = buildPrereqSaveBytes(
      baseBytes,
      {
        charClass: 1,
        difficulty: 1,
        act: 0,
        progression: 5,
        statusFlags: 0x20,
        unlockWaypointAreaIds: [1],
        questWords: { 6: 1, 7: 1 },
        questWordsByDifficulty: { 0: { 1: 1, 6: 1, 7: 1, 40: 0x0401 } },
      },
      tables,
    )
    expect(nmWithPrior.parsed.quests[0]![1]).toBe(1)
    expect(nmWithPrior.parsed.quests[0]![40]).toBe(0x0401)
    expect(nmWithPrior.parsed.quests[1]![6]).toBe(1)
    assertSaveMatchesSpecPostWriteback(
      nmWithPrior.parsed,
      {
        charClass: 1,
        difficulty: 1,
        act: 0,
        progression: 5,
        statusFlags: 0x20,
        questWordsByDifficulty: { 0: { 1: 1, 6: 1, 7: 1, 40: 0x0401 } },
      },
      nmWithPrior,
    )
    expect(() =>
      assertSaveMatchesSpecPostWriteback(
        nmWithPrior.parsed,
        {
          charClass: 1,
          difficulty: 1,
          act: 0,
          progression: 5,
          statusFlags: 0x20,
          questWordsByDifficulty: { 0: { 40: 0x0001 } },
        },
        nmWithPrior,
      ),
    ).toThrow(/difficulty=0 quest word 40 mismatch/)
  })
})
