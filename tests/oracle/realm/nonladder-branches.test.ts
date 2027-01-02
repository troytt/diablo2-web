/**
 * Phase 2 Real-DLL Oracle Parity Suite: All 45 `bGameType` Sites, 19 Non-Ladder Realm Branches
 * (`bGameType == 0 && bLadder == 0`) and 2 Realm-Only Branches (`0x6FCEFE75`, `0x6FC579BC`).
 *
 * Fixture recorded on unmodified 1.13c `d2server.dll` + `D2Game.dll` + `D2Common.dll`
 * (NO `d2server.ini`, native Hell Expansion SC NL closed-realm game `0x00102004`) via
 * `tools/oracle/realm-probe/nonladder_probe.inc.c` + `d2gsprobe.c`.
 *
 * Replays every single recorded site against a live `D2gsKernelBridge113c.createEmptyRealmGame(...)`
 * instance with full hydrated 1.13c `sgptDataTables` and asserts:
 * 1. Pinned SHA-256 fixture integrity & 45/45 audit-ledger completeness in `docs/oracle/realm-bgametype-audit.md`;
 * 2. Exact `MonLvl.bin` row 85 + 111-row NL-vs-Ladder diff-count parity;
 * 3. Exact output parity vs real 1.13c DLL for BOTH `nl` (bGameType=0, bLadder=0) and `control`
 *    (bGameType=0, bLadder=1; or bGameType=3 for realm-only sites), plus `sentinelNl`/`sentinelControl`
 *    column-sensitivity checks for stock-identical `DM`/`TH` columns;
 * 4. Strict VA-trace hit (`beginVaTrace113c`/`endVaTrace113c`) on every single target function VA;
 * 5. Direct regression coverage for the Phase 2 `0x6FC972B7` (`|| dwExpansion !== 0`) bug fix.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { writeD2sChecksum } from '../../../src/netproto/index.ts'
import { D2gsKernelBridge113c, type D2gsRealmHost113c } from '../../../src/server-host/index.ts'
import { DATATBLS_GetCubemainTxtRecord113c, DATATBLS_GetCubemainTxtRecordCount113c } from '../../../src/server/common/drlg/drlg-ver.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
  INVENTORY_PlaceItemInGridCell113c,
  ITEMS_SetItemFormat113c,
} from '../../../src/server/common/inventory.ts'
import { ITEMS_GetInvPage113c, ITEMS_SetInvPage113c, ITEMS_SetItemLevel113c } from '../../../src/server/common/items.ts'
import { DATATBLS_GetItemsTxtRecordMemPort113c } from '../../../src/server/common/k0-d2common-memports.ts'
import { PATH_SetTargetUnit113c } from '../../../src/server/common/path.ts'
import {
  ITEMS_SetItemCell113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_ClearBaseStats113c,
  STATLIST_GetStatListFromUnitAndFlag113c,
  STATLIST_GetStatValue113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { MONSTER_ApplyElementalDamageAndResistStats113c } from '../../../src/server/game/boot-init-gap-a-113c.ts'
import { SKILLS_ApplySummonLevelAcAndToHit_6FC6E2A0_113c } from '../../../src/server/game/k2-laneL-0x6fc6-w1-113c.ts'
import { D2GAME_CreateItemEx_6FC31490_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import { PLAYER_TeleportToCoordsWithRateLimitDelay_6FCEFE40_113c } from '../../../src/server/game/k2-w11b1-113c.ts'
import { SKILLS_SrvDo_MonsterConvert_6FC71340_113c } from '../../../src/server/game/k2-w12b1-113c.ts'
import { CUBE_TransmuteHoradricCubeItems_6FC92FC0_113c } from '../../../src/server/game/k2-w14b1-113c.ts'
import { MONSTER_SpawnAtCoords_6FD0F450_113c } from '../../../src/server/game/k2-w2b8-113c.ts'
import { MONUMOD_ApplyElementalDamageBonus_6FC41FE0_113c } from '../../../src/server/game/k2-w3b2-113c.ts'
import { SKILLS_SrvDo_CorpseExplosion_6FC6F4D0_113c } from '../../../src/server/game/k2-w3b4-113c.ts'
import {
  ITEMS_SelectAndApplyUniqueItemMods_6FC2F370_113c,
  MONUMOD_ApplyChampionGhostlyStats_6FC43850_113c,
  MONUMOD_ApplyColdDamageAndLengthStats_6FC42490_113c,
  MONUMOD_ApplyColdEnchantedStats_6FC42320_113c,
  MONUMOD_ApplyFireEnchantedStats_6FC42740_113c,
  MONUMOD_ApplyLightningEnchantedStats_6FC42600_113c,
  MONUMOD_ApplyPoisonEnchantedStats_6FC421D0_113c,
} from '../../../src/server/game/k2-w4b1-113c.ts'
import { SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c } from '../../../src/server/game/k2-w5b7-113c.ts'
import {
  MONSTER_OnDeathCorpseExplosionScaledByMonLvl_6FC466B0_113c,
  MONSTER_OnDeathSuicideMinionExplosion_6FC457D0_113c,
} from '../../../src/server/game/k2-w7b1-113c.ts'
import { MONSTER_StartNeutral113c, UNITS_ChangeAnimMode113c } from '../../../src/server/game/monster-events.ts'
import {
  GAME_GetEffectivePlayerCount113c,
  MONSTER_InitStats113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import type { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  hydratePhase2dBinTablesIntoMemory113c,
  hydratePhase2dStaticTablesAndBss113c,
} from '../../../src/server/tables/phase2d-datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const FIXTURE_PATH = resolve(HERE, '../../fixtures/oracle/realm/nonladder-branches.json')
const SAVE_PATH = resolve(HERE, '../../fixtures/oracle/realm/saves/RealmHero.d2s')
const AUDIT_DOC_PATH = resolve(REPO_ROOT, 'docs/oracle/realm-bgametype-audit.md')
const PINNED_SHA256 = 'b01f0b4a030cd9d4509952bc908a5300be3ab1854e9e2aadc4ca8ba68aa83540'

/** All 45 `bGameType` (`pGame + 0x6A`) instructions in unmodified 1.13c `D2Game.dll`. */
const ALL_45_BGAMETYPE_SITE_VAS: readonly string[] = [
  // A. 19 Non-Ladder Realm Branches
  '0x6FC2F4B0', '0x6FC2F582', '0x6FC42054', '0x6FC4220F', '0x6FC42369',
  '0x6FC424D9', '0x6FC4263F', '0x6FC4277F', '0x6FC438BE', '0x6FC45822',
  '0x6FC46755', '0x6FC6E33B', '0x6FC6F584', '0x6FC713F2', '0x6FC93059',
  '0x6FC94ED3', '0x6FC972B7', '0x6FCCFFFB', '0x6FCFBE41',
  // B. 3 Realm-Only Branches
  '0x6FC4DCE8', '0x6FC579BC', '0x6FCEFE75',
  // C. 9 Open-Multiplayer-Only Save Transport
  '0x6FC4C47D', '0x6FC4D559', '0x6FC4D62F', '0x6FC4D790', '0x6FC4DE07',
  '0x6FC4DE33', '0x6FC7437A', '0x6FC76220', '0x6FC76442',
  // D. 13 Single-Player-Only Branches
  '0x6FC55F09', '0x6FC5822E', '0x6FC75621', '0x6FC7A168', '0x6FC7F9A5',
  '0x6FC7F9B7', '0x6FCB0566', '0x6FCE19D4', '0x6FD03DDE', '0x6FD04644',
  '0x6FD0680A', '0x6FD06F0D', '0x6FD0D3AC',
  // E. 1 Write Site
  '0x6FC4C3BD',
]

// Virtual stack bases matching k2-w7b1-113c.ts & k2-w3b4-113c.ts to inspect exact D2DamageStrc
const K2_W7B1_SUICIDE_PDMG_VA = (0x7fd80000 - 0xb0 + 0x38) >>> 0
const K2_W7B1_ONDEATHCE_PDMG_VA = (0x7fd80000 - 0xc0) >>> 0
const K2_W3B4_CE_PSUBCTX_VA = (0x7ef10000 - 0xc0) >>> 0
const K2_W3B4_CE_PDMG_VA = (0x7ef10000 - 0xc0 + 0x48) >>> 0

interface DmgCap {
  readonly calls: number
  readonly radius: number
  readonly physRadSq: number
  readonly physDmg: number
  readonly fireDmg: number
  readonly ltngDmg: number
  readonly magDmg: number
  readonly coldDmg: number
  readonly poisDmg: number
  readonly coldLen: number
  readonly poisLen: number
  readonly rawDwords: readonly number[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBranch = Record<string, any>

interface NonLadderFixture {
  readonly schemaVersion: number
  readonly stock113c: boolean
  readonly d2serverIni: boolean
  readonly gameContext: {
    readonly origGameType: number
    readonly origDifficulty: number
    readonly origExpansion: number
    readonly origLadder: number
    readonly testDifficulty: number
    readonly testExpansion: number
    readonly testLevel: number
    readonly seedLo: number
    readonly seedHi: number
  }
  readonly monLvlRow85: {
    readonly count: number
    readonly dwords: readonly number[]
    readonly stockDiffRowCounts: Readonly<Record<'AC' | 'TH' | 'HP' | 'DM' | 'XP', readonly [number, number, number]>>
  }
  readonly branches: Readonly<Record<string, AnyBranch>>
}

function buildC2s68(token: number, gameId: number, classId: number, charName: string): Uint8Array {
  const buf = new Uint8Array(37)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x68
  dv.setUint32(1, token >>> 0, true)
  dv.setUint16(5, gameId & 0xffff, true)
  buf[7] = classId & 0xff
  dv.setUint32(8, 0x0d, true)
  buf[12] = 0x01
  buf[16] = 0x10
  for (let i = 0; i < charName.length && i < 15; i++) {
    buf[21 + i] = charName.charCodeAt(i) & 0x7f
  }
  return buf
}

function makeHellSave(): Uint8Array {
  const bytes = new Uint8Array(readFileSync(SAVE_PATH))
  bytes[0x24] = 0x20 // Expansion, Softcore, Non-Ladder
  bytes[0x25] = 0x0f // Hell unlocked
  writeD2sChecksum(bytes)
  return bytes
}

function hasVaHit(hits: ReadonlySet<string>, fnVaHex: string): boolean {
  if (!/^0x6F[CD][0-9A-F]{5}$/i.test(fnVaHex)) {
    throw new Error(`Invalid D2Game VA format: ${fnVaHex}`)
  }
  return hits.has(`D2Game:0x${fnVaHex.slice(2).toUpperCase()}`)
}

function traceVa<T>(fn: () => T): { result: T; hits: Set<string> } {
  beginVaTrace113c()
  let hits: Set<string> = new Set()
  try {
    const result = fn()
    hits = endVaTrace113c()
    return { result, hits }
  } catch (err) {
    endVaTrace113c()
    throw err
  }
}

function code4ToStr(code4: number): string {
  const chars = [
    String.fromCharCode(code4 & 0xff),
    String.fromCharCode((code4 >>> 8) & 0xff),
    String.fromCharCode((code4 >>> 16) & 0xff),
    String.fromCharCode((code4 >>> 24) & 0xff),
  ]
  return chars.join('').trimEnd()
}

function readMaxEventFrame(m: SparseMemory113c, pUnit: number, evType: number): number {
  let ev = m.u32((pUnit + 0xdc) >>> 0) >>> 0
  let best = -1
  let guard = 0
  while (ev !== 0 && guard++ < 128) {
    if (m.u8(ev) === (evType & 0xff)) {
      const f = m.u32((ev + 0x04) >>> 0) | 0
      if (f > best) best = f
    }
    ev = m.u32((ev + 0x24) >>> 0) >>> 0
  }
  return best
}

function readMinEventFrame(m: SparseMemory113c, pUnit: number, evType: number): number {
  let ev = m.u32((pUnit + 0xdc) >>> 0) >>> 0
  let best = -1
  let guard = 0
  while (ev !== 0 && guard++ < 128) {
    if (m.u8(ev) === (evType & 0xff)) {
      const f = m.u32((ev + 0x04) >>> 0) | 0
      if (best < 0 || f < best) best = f
    }
    ev = m.u32((ev + 0x24) >>> 0) >>> 0
  }
  return best
}

function readDmgDwords(m: SparseMemory113c, pDmg: number): number[] {
  const out: number[] = []
  for (let i = 0; i < 14; i++) {
    out.push(m.u32((pDmg + i * 4) >>> 0) >>> 0)
  }
  return out
}

describe('Phase 2: Real-DLL Non-Ladder Realm Branches (19 NL + 2 Realm-Only + 45-Site Ledger)', () => {
  let fixture: NonLadderFixture
  let bridge: D2gsKernelBridge113c
  let m: SparseMemory113c
  let pGame = 0
  let pClient = 0
  let pPlayer = 0
  let pRoom = 0
  let pPath = 0
  let pTables = 0
  let px = 0
  let py = 0
  let pDropScratch = 0
  let pSelDropScratch = 0

  function setMode(bGameType: number, bLadder: number, bExp = 1, nDiff = 2): void {
    m.setU8((pGame + 0x6a) >>> 0, bGameType & 0xff)
    m.setU8((pGame + 0x6d) >>> 0, nDiff & 0xff)
    m.setU32((pGame + 0x70) >>> 0, bExp >>> 0)
    m.setU32((pGame + 0x74) >>> 0, bLadder >>> 0)
  }

  function spawnMon(classId: number): number {
    const pMon = MONSTER_SpawnAtCoords_6FD0F450_113c(
      m,
      0xffffffff,
      classId,
      1,
      pGame,
      pRoom,
      px,
      py,
      24,
      0x40,
    ) >>> 0
    expect(pMon).toBeGreaterThan(0)
    return pMon
  }

  function createItem(itemClassId: number, ilvl: number, wFormat = 0x65): number {
    m.fill(pDropScratch, 0x84, 0)
    m.setU32((pDropScratch + 0x00) >>> 0, pPlayer >>> 0)
    m.setU32((pDropScratch + 0x04) >>> 0, (pPlayer + 0x20) >>> 0)
    m.setU32((pDropScratch + 0x08) >>> 0, pGame >>> 0)
    m.setU32((pDropScratch + 0x0c) >>> 0, ilvl >>> 0)
    m.setU32((pDropScratch + 0x14) >>> 0, itemClassId >>> 0)
    m.setU32((pDropScratch + 0x18) >>> 0, 4)
    m.setU32((pDropScratch + 0x1c) >>> 0, px >>> 0)
    m.setU32((pDropScratch + 0x20) >>> 0, py >>> 0)
    m.setU32((pDropScratch + 0x24) >>> 0, pRoom >>> 0)
    m.setU16((pDropScratch + 0x2a) >>> 0, wFormat & 0xffff)
    m.setU32((pDropScratch + 0x30) >>> 0, 2) // normal quality
    const pItem = D2GAME_CreateItemEx_6FC31490_113c(m, pGame, pDropScratch, 0) >>> 0
    expect(pItem).toBeGreaterThan(0)
    return pItem
  }

  function withMonLvlRow85Sentinel<T>(
    overrides: ReadonlyArray<readonly [number, number]>,
    fn: () => T,
  ): T {
    const mlBase = m.u32((pTables + 0xb70) >>> 0) >>> 0
    const rowAddr = (mlBase + 85 * 0x78) >>> 0
    const saved: Array<readonly [number, number]> = []
    for (const [col, val] of overrides) {
      const addr = (rowAddr + col * 4) >>> 0
      saved.push([addr, m.u32(addr) >>> 0])
      m.setU32(addr, val >>> 0)
    }
    try {
      return fn()
    } finally {
      for (const [addr, orig] of saved) {
        m.setU32(addr, orig >>> 0)
      }
    }
  }

  beforeAll(async () => {
    const raw = readFileSync(FIXTURE_PATH)
    expect(createHash('sha256').update(raw).digest('hex')).toBe(PINNED_SHA256)
    fixture = JSON.parse(raw.toString('utf8')) as NonLadderFixture

    const resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 2, mapSeed: 0x12345678 })
    const drlgBundleData = resolved?.drlgBundleData
    expect(drlgBundleData).toBeDefined()

    const hellSave = makeHellSave()
    const charClass = (hellSave[0x28] ?? 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6
    expect(charClass).toBeGreaterThanOrEqual(0)
    expect(charClass).toBeLessThanOrEqual(6)
    const host: D2gsRealmHost113c = {
      setGameData: () => 0x2002,
      findPlayerToken: () => ({ accountName: 'TestAcct', playerData: 0x50524f42 }),
      getDatabaseCharacter: () => {},
    }

    bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      gameId: 1,
      difficulty: 2,
      expansion: true,
      hardcore: false,
      ladder: false,
      initSeed: 0x12345678,
      objectSeed: 0x12345678,
      drlgBundleData,
      realmHost: host,
    })
    bridge.registerHeadlessClient(1, {
      defaultCharName: 'RealmHero',
      defaultCharClass: charClass,
      wireFormat: 'uncompressed',
      logonComplete: true,
    })
    bridge.feedC2SPacket(1, buildC2s68(0x11223344, 1, charClass, 'RealmHero'))
    bridge.stepFrame()
    expect(
      bridge.deliverRealmCharacter(1, {
        save: hellSave,
        playerData: 0x50524f42,
        playerInfo: { hi: 0x01d00000, lo: 0x4d41524b },
      }),
    ).toBe(hellSave.byteLength)
    bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
    bridge.stepFrame()

    m = bridge.m
    pGame = bridge.pGame >>> 0
    // Ensure CubeMain and any extra phase-2d static tables are hydrated if not already
    hydratePhase2dBinTablesIntoMemory113c(m)
    hydratePhase2dStaticTablesAndBss113c(m)
    // Ensure Cube date globals + debug flag initialized
    m.setU16(0x6fd31c00, 1)
    m.setU16(0x6fd31c02, 15)
    m.setU32(0x6fd31c14, 0)

    pClient = m.u32((pGame + 0x88) >>> 0) >>> 0
    pPlayer = m.u32((pClient + 0x174) >>> 0) >>> 0
    pPath = m.u32((pPlayer + 0x2c) >>> 0) >>> 0
    pRoom = m.u32((pPath + 0x1c) >>> 0) >>> 0
    px = m.u16((pPath + 0x02) >>> 0)
    py = m.u16((pPath + 0x06) >>> 0)
    pTables = m.u32(m.u32(0x6fd1829c) >>> 0) >>> 0

    expect(pClient).toBeGreaterThan(0)
    expect(pPlayer).toBeGreaterThan(0)
    expect(pRoom).toBeGreaterThan(0)
    expect(pTables).toBeGreaterThan(0)

    // Match probe player setup: level 85, 1000 HP
    STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, fixture.gameContext.testLevel, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 0x07, 1000 << 8, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 0x06, 1000 << 8, 0)

    pDropScratch = m.alloc(0x84) >>> 0
    pSelDropScratch = m.alloc(0x84) >>> 0
    m.fill(pSelDropScratch, 0x84, 0)
  })

  afterAll(() => {
    bridge?.endGame()
  })

  it('has complete 45/45 bGameType ledger, stock native-Hell metadata, and exact MonLvl.bin parity', () => {
    expect(ALL_45_BGAMETYPE_SITE_VAS).toHaveLength(45)
    expect(new Set(ALL_45_BGAMETYPE_SITE_VAS).size).toBe(45)
    const doc = readFileSync(AUDIT_DOC_PATH, 'utf8')
    for (const va of ALL_45_BGAMETYPE_SITE_VAS) {
      expect(doc, `missing ${va} in realm-bgametype-audit.md`).toContain(va)
    }

    expect(fixture.stock113c).toBe(true)
    expect(fixture.d2serverIni).toBe(false)
    expect(fixture.gameContext.origGameType).toBe(0)
    expect(fixture.gameContext.origDifficulty).toBe(2)
    expect(fixture.gameContext.origExpansion).toBe(1)
    expect(fixture.gameContext.origLadder).toBe(0)
    expect(Object.keys(fixture.branches)).toHaveLength(21)

    // Verify MonLvl.bin[85] and full 111-row diff counts match real DLL identically
    const mlBase = m.u32((pTables + 0xb70) >>> 0) >>> 0
    const mlCount = m.u32((pTables + 0xb74) >>> 0) | 0
    expect(mlCount).toBe(fixture.monLvlRow85.count)
    const row85: number[] = []
    for (let i = 0; i < 30; i++) {
      row85.push(m.u32((mlBase + 85 * 0x78 + i * 4) >>> 0) >>> 0)
    }
    expect(row85).toEqual(fixture.monLvlRow85.dwords)

    const groups = ['AC', 'TH', 'HP', 'DM', 'XP'] as const
    for (let g = 0; g < 5; g++) {
      const counts = [0, 0, 0]
      for (let r = 0; r < mlCount; r++) {
        for (let d = 0; d < 3; d++) {
          const base = m.u32((mlBase + r * 0x78 + (g * 6 + d) * 4) >>> 0) >>> 0
          const lad = m.u32((mlBase + r * 0x78 + (g * 6 + 3 + d) * 4) >>> 0) >>> 0
          if (base !== lad) counts[d]! += 1
        }
      }
      expect(counts, `MonLvl group ${groups[g]}`).toEqual(fixture.monLvlRow85.stockDiffRowCounts[groups[g]!])
    }
  })

  it('Sites #1 (0x6FC2F4B0) & #2 (0x6FC2F582): ITEMS_SelectAndApplyUniqueItemMods excludes ladder uniques in NL realm', () => {
    const b1 = fixture.branches['0x6FC2F4B0']!
    const b2 = fixture.branches['0x6FC2F582']!
    const uBase = m.u32((pTables + 0xc24) >>> 0) >>> 0
    const uRecAddr = (uBase + (b1.input.uniqueIdx as number) * 0x14c) >>> 0
    const origFlags = m.u8((uRecAddr + 0x2c) >>> 0)
    const clearUniqueBit = (idx: number) => {
      const addr = (pGame + 0x1b24 + (idx >> 5) * 4) >>> 0
      m.setU32(addr, (m.u32(addr) & ~(1 << (idx & 31))) >>> 0)
    }

    const runSelect = (itemClassId: number, uniqueIdx: number, wFormat: number, ilvl: number, bLadder: number) => {
      setMode(0, bLadder)
      const pItem = createItem(itemClassId, ilvl, 0x65)
      ITEMS_SetItemFormat113c(m, pItem, wFormat)
      ITEMS_SetItemLevel113c(m, pItem, ilvl)
      ITEMS_SetItemCell113c(m, pItem, -1)
      clearUniqueBit(uniqueIdx)
      m.setU32((pItem + 0x20) >>> 0, fixture.gameContext.seedLo >>> 0)
      m.setU32((pItem + 0x24) >>> 0, fixture.gameContext.seedHi >>> 0)
      m.fill(pSelDropScratch, 0x84, 0)
      const ret = ITEMS_SelectAndApplyUniqueItemMods_6FC2F370_113c(m, pGame, pItem, pSelDropScratch) | 0
      const pItemData = m.u32((pItem + 0x14) >>> 0) >>> 0
      const fileIndex = m.u32((pItemData + 0x28) >>> 0) | 0
      return { ret, fileIndex }
    }

    let site1Res!: { stockNl: { ret: number; fileIndex: number }; nl1: { ret: number; fileIndex: number }; ctrl1: { ret: number; fileIndex: number } }
    let site1Hits!: Set<string>
    try {
      const traced1 = traceVa(() => {
        // Site #1: wFormat = 0 stock unmodified, then with transient ladder bit (0x08)
        const stockNl = runSelect(b1.input.itemClassId, b1.input.uniqueIdx, 0, b1.input.ilvl, 0)
        if (b1.input.syntheticLadderBit === true) {
          m.setU8((uRecAddr + 0x2c) >>> 0, (origFlags | 0x08) & 0xff)
        }
        const nl1 = runSelect(b1.input.itemClassId, b1.input.uniqueIdx, 0, b1.input.ilvl, 0)
        const ctrl1 = runSelect(b1.input.itemClassId, b1.input.uniqueIdx, 0, b1.input.ilvl, 1)
        return { stockNl, nl1, ctrl1 }
      })
      site1Res = traced1.result
      site1Hits = traced1.hits
    } finally {
      // Restore Site #1 ladder bit immediately before running Site #2
      m.setU8((uRecAddr + 0x2c) >>> 0, origFlags)
      clearUniqueBit(b1.input.uniqueIdx)
      setMode(0, 0)
    }

    expect(hasVaHit(site1Hits, '0x6FC2F370')).toBe(true)
    expect(site1Res.stockNl).toEqual(b1.stockNl)
    expect(site1Res.nl1).toEqual(b1.nl)
    expect(site1Res.ctrl1).toEqual(b1.control)
    expect(site1Res.nl1).not.toEqual(site1Res.ctrl1)

    let site2Res!: { nl2: { ret: number; fileIndex: number }; ctrl2: { ret: number; fileIndex: number } }
    let site2Hits!: Set<string>
    try {
      const traced2 = traceVa(() => {
        // Site #2: wFormat = 0x65 (100% stock ladder-only unique)
        const nl2 = runSelect(b2.input.itemClassId, b2.input.uniqueIdx, 0x65, b2.input.ilvl, 0)
        const ctrl2 = runSelect(b2.input.itemClassId, b2.input.uniqueIdx, 0x65, b2.input.ilvl, 1)
        return { nl2, ctrl2 }
      })
      site2Res = traced2.result
      site2Hits = traced2.hits
    } finally {
      clearUniqueBit(b2.input.uniqueIdx)
      setMode(0, 0)
    }

    expect(hasVaHit(site2Hits, '0x6FC2F370')).toBe(true)
    expect(site2Res.nl2).toEqual(b2.nl)
    expect(site2Res.ctrl2).toEqual(b2.control)
    expect(site2Res.nl2).not.toEqual(site2Res.ctrl2)
  })

  it('Site #3 (0x6FC42054): MONUMOD_ApplyElementalDamageBonus selects DM vs L-DM column', () => {
    const b = fixture.branches['0x6FC42054']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      const pSl = STATLIST_GetStatListFromUnitAndFlag113c(m, pMon, 1) >>> 0
      expect(pSl).toBeGreaterThan(0)
      STATLIST_ClearBaseStats113c(m, pSl)
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
      STATLIST_SetUnitStat113c(m, pMon, b.input.lenStat, 0, 0)
      MONUMOD_ApplyElementalDamageBonus_6FC41FE0_113c(
        m,
        pGame,
        pMon,
        b.input.minStat,
        b.input.maxStat,
        b.input.lenStat,
      )
      return {
        min: STATLIST_GetStatValue113c(m, pSl, b.input.minStat, 0) | 0,
        max: STATLIST_GetStatValue113c(m, pSl, b.input.maxStat, 0) | 0,
        len: STATLIST_GetStatValue113c(m, pSl, b.input.lenStat, 0) | 0,
      }
    }

    const { result: [nl, ctrl, sNl, sCtrl], hits } = traceVa(() => {
      try {
        const n = run(0)
        const c = run(1)
        const [sn, sc] = withMonLvlRow85Sentinel([[23, b.input.sentinelLDmH]], () => [run(0), run(1)] as const)
        return [n, c, sn, sc] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual(b.nl)
    expect(ctrl).toEqual(b.control)
    expect(sNl).toEqual(b.sentinelNl)
    expect(sCtrl).toEqual(b.sentinelControl)
    expect(sNl).not.toEqual(sCtrl)
  })

  it('Sites #4..#8 (0x6FC4220F..0x6FC4277F): all 5 MONUMOD_Apply* elemental stats select DM vs L-DM', () => {
    const specs = [
      ['0x6FC4220F', MONUMOD_ApplyPoisonEnchantedStats_6FC421D0_113c],
      ['0x6FC42369', MONUMOD_ApplyColdEnchantedStats_6FC42320_113c],
      ['0x6FC424D9', MONUMOD_ApplyColdDamageAndLengthStats_6FC42490_113c],
      ['0x6FC4263F', MONUMOD_ApplyLightningEnchantedStats_6FC42600_113c],
      ['0x6FC4277F', MONUMOD_ApplyFireEnchantedStats_6FC42740_113c],
    ] as const

    for (const [siteVa, fn] of specs) {
      const b = fixture.branches[siteVa]!
      const [s0, s1, s2] = b.input.stats as [number, number, number]
      const run = (bLadder: number) => {
        setMode(0, bLadder)
        const pMon = spawnMon(b.input.classId)
        STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
        STATLIST_SetUnitStat113c(m, pMon, s0, 0, 0)
        STATLIST_SetUnitStat113c(m, pMon, s1, 0, 0)
        if (s2 >= 0) STATLIST_SetUnitStat113c(m, pMon, s2, 0, 0)
        fn(m, pMon, b.input.umodId, b.input.bChampion)
        return {
          s0: STATLIST_GetUnitStat113c(m, pMon, s0, 0) | 0,
          s1: STATLIST_GetUnitStat113c(m, pMon, s1, 0) | 0,
          s2: s2 >= 0 ? (STATLIST_GetUnitStat113c(m, pMon, s2, 0) | 0) : 0,
        }
      }

      const { result: [nl, ctrl, sNl, sCtrl], hits } = traceVa(() => {
        try {
          const n = run(0)
          const c = run(1)
          const [sn, sc] = withMonLvlRow85Sentinel([[23, b.input.sentinelLDmH]], () => [run(0), run(1)] as const)
          return [n, c, sn, sc] as const
        } finally {
          setMode(0, 0)
        }
      })

      expect(hasVaHit(hits, b.fnVa), `${siteVa} VA hit`).toBe(true)
      expect(nl, `${siteVa} stock nl`).toEqual(b.nl)
      expect(ctrl, `${siteVa} stock ctrl`).toEqual(b.control)
      expect(sNl, `${siteVa} sentinel nl`).toEqual(b.sentinelNl)
      expect(sCtrl, `${siteVa} sentinel ctrl`).toEqual(b.sentinelControl)
      expect(sNl, `${siteVa} sensitive`).not.toEqual(sCtrl)
    }
  })

  it('Site #9 (0x6FC438BE): MONUMOD_ApplyChampionGhostlyStats decrements mlvl (86->85) and selects DM vs L-DM', () => {
    const b = fixture.branches['0x6FC438BE']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x24, 0, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x36, 0, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x37, 0, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x38, 0, 0)
      MONUMOD_ApplyChampionGhostlyStats_6FC43850_113c(m, pMon, b.input.umodId, b.input.bBoss)
      return {
        physRes: STATLIST_GetUnitStat113c(m, pMon, 0x24, 0) | 0,
        coldMin: STATLIST_GetUnitStat113c(m, pMon, 0x36, 0) | 0,
        coldMax: STATLIST_GetUnitStat113c(m, pMon, 0x37, 0) | 0,
        coldLen: STATLIST_GetUnitStat113c(m, pMon, 0x38, 0) | 0,
        postMlvl: STATLIST_GetUnitStat113c(m, pMon, 0x0c, 0) | 0,
      }
    }

    const { result: [nl, ctrl, sNl, sCtrl], hits } = traceVa(() => {
      try {
        const n = run(0)
        const c = run(1)
        const [sn, sc] = withMonLvlRow85Sentinel([[23, b.input.sentinelLDmH]], () => [run(0), run(1)] as const)
        return [n, c, sn, sc] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual(b.nl)
    expect(ctrl).toEqual(b.control)
    expect(sNl).toEqual(b.sentinelNl)
    expect(sCtrl).toEqual(b.sentinelControl)
    expect(sNl).not.toEqual(sCtrl)
  })

  it('Site #10 (0x6FC45822): MONSTER_OnDeathSuicideMinionExplosion exact D2DamageStrc + seed parity', () => {
    const b = fixture.branches['0x6FC45822']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
      m.setU32((pMon + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pMon + 0x24) >>> 0, b.input.seedHi >>> 0)
      m.fill(K2_W7B1_SUICIDE_PDMG_VA, 0x38, 0)
      MONSTER_OnDeathSuicideMinionExplosion_6FC457D0_113c(m, pGame, pMon, 0, 0)
      return {
        rawDwords: readDmgDwords(m, K2_W7B1_SUICIDE_PDMG_VA),
        postSeed: [m.u32((pMon + 0x20) >>> 0) >>> 0, m.u32((pMon + 0x24) >>> 0) >>> 0],
      }
    }

    const { result: [nl, ctrl, sNl, sCtrl], hits } = traceVa(() => {
      try {
        const n = run(0)
        const c = run(1)
        const [sn, sc] = withMonLvlRow85Sentinel([[23, b.input.sentinelLDmH]], () => [run(0), run(1)] as const)
        return [n, c, sn, sc] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl.rawDwords).toEqual((b.nl.splash as DmgCap).rawDwords)
    expect(nl.postSeed).toEqual(b.nl.postSeed)
    expect(ctrl.rawDwords).toEqual((b.control.splash as DmgCap).rawDwords)
    expect(ctrl.postSeed).toEqual(b.control.postSeed)
    expect(sNl.rawDwords).toEqual((b.sentinelNl.splash as DmgCap).rawDwords)
    expect(sNl.postSeed).toEqual(b.sentinelNl.postSeed)
    expect(sCtrl.rawDwords).toEqual((b.sentinelControl.splash as DmgCap).rawDwords)
    expect(sCtrl.postSeed).toEqual(b.sentinelControl.postSeed)
    expect(sNl.rawDwords).not.toEqual(sCtrl.rawDwords)
  })

  it('Site #11 (0x6FC46755): MONSTER_OnDeathCorpseExplosionScaledByMonLvl stock Hell HP divergence', () => {
    const b = fixture.branches['0x6FC46755']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
      m.setU32((pMon + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pMon + 0x24) >>> 0, b.input.seedHi >>> 0)
      m.fill(K2_W7B1_ONDEATHCE_PDMG_VA, 0x38, 0)
      MONSTER_OnDeathCorpseExplosionScaledByMonLvl_6FC466B0_113c(m, pGame, pMon, 0, 0)
      return {
        rawDwords: readDmgDwords(m, K2_W7B1_ONDEATHCE_PDMG_VA),
        postSeed: [m.u32((pMon + 0x20) >>> 0) >>> 0, m.u32((pMon + 0x24) >>> 0) >>> 0],
      }
    }

    const { result: [nl, ctrl], hits } = traceVa(() => {
      try {
        return [run(0), run(1)] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl.rawDwords).toEqual((b.nl.splash as DmgCap).rawDwords)
    expect(nl.postSeed).toEqual(b.nl.postSeed)
    expect(ctrl.rawDwords).toEqual((b.control.splash as DmgCap).rawDwords)
    expect(ctrl.postSeed).toEqual(b.control.postSeed)
    expect(nl.rawDwords).not.toEqual(ctrl.rawDwords)
  })

  it('Site #12 (0x6FC6E33B): SKILLS_ApplySummonLevelAcAndToHit stock Hell AC divergence (1403 vs 1651)', () => {
    const b = fixture.branches['0x6FC6E33B']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pPet = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pPet, 0x0c, 1, 0)
      STATLIST_SetUnitStat113c(m, pPet, 0x1f, 0, 0)
      STATLIST_SetUnitStat113c(m, pPet, 0x13, 0, 0)
      const ret = SKILLS_ApplySummonLevelAcAndToHit_6FC6E2A0_113c(
        m,
        pPlayer,
        b.input.overrideLevel,
        pGame,
        pPet,
        b.input.levelBonus,
      ) | 0
      return {
        ret,
        level: STATLIST_GetUnitBaseStat113c(m, pPet, 0x0c, 0) | 0,
        ac: STATLIST_GetUnitBaseStat113c(m, pPet, 0x1f, 0) | 0,
        toHit: STATLIST_GetUnitBaseStat113c(m, pPet, 0x13, 0) | 0,
        fullAc: STATLIST_GetUnitStat113c(m, pPet, 0x1f, 0) | 0,
        fullToHit: STATLIST_GetUnitStat113c(m, pPet, 0x13, 0) | 0,
      }
    }

    const { result: [nl, ctrl], hits } = traceVa(() => {
      try {
        return [run(0), run(1)] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual(b.nl)
    expect(ctrl).toEqual(b.control)
    expect(nl.ac).not.toBe(ctrl.ac)
  })

  it('Site #13 (0x6FC6F584): SKILLS_SrvDo_CorpseExplosion stock Hell HP damage divergence', () => {
    const b = fixture.branches['0x6FC6F584']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pCorpse = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pCorpse, 0x0c, b.input.mlvl, 0)
      UNITS_ChangeAnimMode113c(m, pCorpse, 12)
      STATES_ToggleGfxStateFlag113c(m, pCorpse, 0x68, 0)
      m.setU32((pCorpse + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pCorpse + 0x24) >>> 0, b.input.seedHi >>> 0)
      PATH_SetTargetUnit113c(m, pPath, pCorpse)
      let ret = 0
      try {
        m.fill(K2_W3B4_CE_PDMG_VA, 0x38, 0)
        ret = SKILLS_SrvDo_CorpseExplosion_6FC6F4D0_113c(
          m,
          pGame,
          pPlayer,
          b.input.skillId,
          b.input.skillLevel,
        ) | 0
      } finally {
        PATH_SetTargetUnit113c(m, pPath, 0)
      }
      return {
        ret,
        physRadSq: m.u32((K2_W3B4_CE_PSUBCTX_VA + 0x0c) >>> 0) >>> 0,
        rawDwords: readDmgDwords(m, K2_W3B4_CE_PDMG_VA),
        postSeed: [m.u32((pCorpse + 0x20) >>> 0) >>> 0, m.u32((pCorpse + 0x24) >>> 0) >>> 0],
      }
    }

    const { result: [nl, ctrl], hits } = traceVa(() => {
      try {
        return [run(0), run(1)] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl.ret).toBe(b.nl.ret)
    expect(ctrl.ret).toBe(b.control.ret)
    expect(nl.physRadSq).toBe((b.nl.aura as DmgCap).physRadSq)
    expect(ctrl.physRadSq).toBe((b.control.aura as DmgCap).physRadSq)
    expect(nl.rawDwords).toEqual((b.nl.aura as DmgCap).rawDwords)
    expect(ctrl.rawDwords).toEqual((b.control.aura as DmgCap).rawDwords)
    expect(nl.postSeed).toEqual(b.nl.postSeed)
    expect(ctrl.postSeed).toEqual(b.control.postSeed)
    expect(nl.rawDwords).not.toEqual(ctrl.rawDwords)
  })

  it('Site #14 (0x6FC713F2): SKILLS_SrvDo_MonsterConvert (Revive) stock Hell HP divergence', () => {
    const b = fixture.branches['0x6FC713F2']!
    const run = (bLadder: number) => {
      setMode(0, bLadder)
      const pCorpse = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pCorpse, 0x0c, b.input.mlvl, 0)
      UNITS_ChangeAnimMode113c(m, pCorpse, 12)
      STATES_ToggleGfxStateFlag113c(m, pCorpse, 0x68, 0)
      m.setU32((pCorpse + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pCorpse + 0x24) >>> 0, b.input.seedHi >>> 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 0x06, 1000 << 8, 0)
      PATH_SetTargetUnit113c(m, pPath, pCorpse)
      let ret = 0
      try {
        ret = SKILLS_SrvDo_MonsterConvert_6FC71340_113c(
          m,
          pGame,
          pPlayer,
          b.input.skillId,
          b.input.skillLevel,
        ) | 0
      } finally {
        PATH_SetTargetUnit113c(m, pPath, 0)
      }
      return {
        ret,
        baseHp: STATLIST_GetUnitBaseStat113c(m, pCorpse, 6, 0) | 0,
        baseMaxHp: STATLIST_GetUnitBaseStat113c(m, pCorpse, 7, 0) | 0,
        fullHp: STATLIST_GetUnitStat113c(m, pCorpse, 6, 0) | 0,
        fullMaxHp: STATLIST_GetUnitStat113c(m, pCorpse, 7, 0) | 0,
      }
    }

    const { result: [nl, ctrl], hits } = traceVa(() => {
      try {
        return [run(0), run(1)] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual(b.nl)
    expect(ctrl).toEqual(b.control)
    expect(nl.baseMaxHp).not.toBe(ctrl.baseMaxHp)
  })

  it('Site #15 (0x6FC93059): CUBE_TransmuteHoradricCubeItems blocks 3x Dol + Chipped Emerald in NL, transmutes to Hel in Ladder', () => {
    const b = fixture.branches['0x6FC93059']!
    const pInv = m.u32((pPlayer + 0x60) >>> 0) >>> 0
    expect(pInv).toBeGreaterThan(0)

    const itemClassIds = b.input.itemClassIds as number[]
    for (let k = 0; k < itemClassIds.length; k++) {
      const pItem = createItem(itemClassIds[k]!, 50, 0x65)
      UNITS_ChangeAnimMode113c(m, pItem, 0)
      ITEMS_SetInvPage113c(m, pItem, 3)
      const placed = INVENTORY_PlaceItemInGridCell113c(m, pInv, pItem, k % 3, Math.floor(k / 3), 9, 0, 3)
      expect(placed).toBe(1)
    }

    const nRecipes = DATATBLS_GetCubemainTxtRecordCount113c(m) | 0
    const resolveRecipeIdx = (ptr: number): number => {
      for (let i = 0; i < nRecipes; i++) {
        if ((DATATBLS_GetCubemainTxtRecord113c(m, i) >>> 0) === (ptr >>> 0)) return i
      }
      return -1
    }

    const { result: { nlCalls, nlIdx, ladCalls, ladIdx }, hits } = traceVa(() => {
      try {
        // NL pass: must reject ladder-only recipe
        setMode(0, 0)
        let nCalls = 0
        let nIdx = -1
        CUBE_TransmuteHoradricCubeItems_6FC92FC0_113c(m, pGame, pPlayer, (_m, _g, _p, pRec) => {
          nCalls += 1
          nIdx = resolveRecipeIdx(pRec)
        })

        // Ladder pass (callback check first to verify exact recipe index)
        setMode(0, 1)
        let lCalls = 0
        let lIdx = -1
        CUBE_TransmuteHoradricCubeItems_6FC92FC0_113c(m, pGame, pPlayer, (_m, _g, _p, pRec) => {
          lCalls += 1
          lIdx = resolveRecipeIdx(pRec)
        })

        // Also run real end-to-end execution (D2Game_6FC92220_113c) to confirm Hel (r15) output!
        CUBE_TransmuteHoradricCubeItems_6FC92FC0_113c(m, pGame, pPlayer)
        return { nlCalls: nCalls, nlIdx: nIdx, ladCalls: lCalls, ladIdx: lIdx }
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect({ matchedCalls: nlCalls, recipeIdx: nlIdx }).toEqual(b.nl)
    expect(ladCalls).toBe(b.control.matchedCalls)
    expect(ladIdx).toBe(b.control.recipeIdx)

    // Verify real cube output item
    const cubeItems: Array<{ classId: number; code: string }> = []
    let cur = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
    while (cur !== 0) {
      if ((ITEMS_GetInvPage113c(m, cur) & 0xff) === 3) {
        const cid = m.u32((cur + 0x04) >>> 0) | 0
        const pTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, cid) >>> 0
        cubeItems.push({ classId: cid, code: pTxt !== 0 ? code4ToStr(m.u32((pTxt + 0x80) >>> 0)) : '' })
      }
      cur = INVENTORY_GetNextItem113c(m, cur) >>> 0
    }
    expect(cubeItems).toHaveLength(b.control.outputCubeCount)
    expect(cubeItems[0]!.classId).toBe(b.control.outputItemClassId)
    expect(cubeItems[0]!.code).toBe(b.control.outputItemCode)
  })

  it('Site #16 (0x6FC94ED3): MONSTER_StartNeutral uses aidel[0] in Hell NL (15) vs aidel[2] in Ladder (13)', () => {
    const b = fixture.branches['0x6FC94ED3']!
    const baseFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
    const run = (bLadder: number, offset: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      const f = (baseFrame + offset) >>> 0
      m.setU32((pGame + 0xa8) >>> 0, f)
      MONSTER_StartNeutral113c(m, pGame, pMon)
      return readMaxEventFrame(m, pMon, 2) - (f | 0)
    }

    const { result: [nlDelay, ctrlDelay], hits } = traceVa(() => {
      try {
        return [run(0, 1000), run(1, 2000)] as const
      } finally {
        m.setU32((pGame + 0xa8) >>> 0, baseFrame)
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nlDelay).toBe(b.nl.aiDelay)
    expect(ctrlDelay).toBe(b.control.aiDelay)
    expect(nlDelay).not.toBe(ctrlDelay)
  })

  it('Site #17 (0x6FC972B7): MONSTER_ApplyElementalDamageAndResistStats NEVER ORs bExpansion into NL MonLvl flag (bugfix regression)', () => {
    const b = fixture.branches['0x6FC972B7']!
    const statIds = b.input.statIds as number[]
    const run = (bLadder: number) => {
      // Explicitly keep bExpansion = 1 in NL (bGameType=0, bLadder=0, bExpansion=1)!
      setMode(0, bLadder, b.input.bExpansion, 2)
      const pMon = spawnMon(b.input.classId)
      const pSl = STATLIST_GetStatListFromUnitAndFlag113c(m, pMon, 1) >>> 0
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.mlvl, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x64, b.input.playerCount, 0)
      m.setU32((pMon + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pMon + 0x24) >>> 0, b.input.seedHi >>> 0)
      MONSTER_ApplyElementalDamageAndResistStats113c(m, pGame, pMon, b.input.mode)
      return statIds.map((sid) => STATLIST_GetStatValue113c(m, pSl, sid, 0) | 0)
    }

    const { result: [nl, ctrl, sNl, sCtrl], hits } = traceVa(() => {
      try {
        const n = run(0)
        const c = run(1)
        const [sn, sc] = withMonLvlRow85Sentinel(
          [
            [11, b.input.sentinelLThH],
            [23, b.input.sentinelLDmH],
          ],
          () => [run(0), run(1)] as const,
        )
        return [n, c, sn, sc] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual(b.nl.stats)
    expect(ctrl).toEqual(b.control.stats)
    expect(sNl).toEqual(b.sentinelNl.stats)
    expect(sCtrl).toEqual(b.sentinelControl.stats)
    expect(sNl).not.toEqual(sCtrl)
  })

  it('Site #18 (0x6FCCFFFB): MONSTER_InitStats stock Hell HP & AC divergence (NL vs Ladder)', () => {
    const b = fixture.branches['0x6FCCFFFB']!
    const run = (bLadder: number) => {
      setMode(0, bLadder, b.input.bExpansion, 2)
      const pMon = spawnMon(b.input.classId)
      STATLIST_SetUnitStat113c(m, pMon, 0x0c, b.input.initialMlvl, 0)
      STATLIST_SetUnitStat113c(m, pMon, 6, 0, 0)
      STATLIST_SetUnitStat113c(m, pMon, 7, 0, 0)
      STATLIST_SetUnitStat113c(m, pMon, 0x1f, 0, 0)
      m.setU32((pMon + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pMon + 0x24) >>> 0, b.input.seedHi >>> 0)
      MONSTER_InitStats113c(m, pGame, pMon, 0, 0)
      return {
        level: STATLIST_GetUnitBaseStat113c(m, pMon, 0x0c, 0) | 0,
        hp: STATLIST_GetUnitBaseStat113c(m, pMon, 6, 0) | 0,
        maxHp: STATLIST_GetUnitBaseStat113c(m, pMon, 7, 0) | 0,
        ac: STATLIST_GetUnitBaseStat113c(m, pMon, 0x1f, 0) | 0,
      }
    }

    const { result: [nl, ctrl], hits } = traceVa(() => {
      try {
        return [run(0), run(1)] as const
      } finally {
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nl).toEqual({ level: b.nl.level, hp: b.nl.hp, maxHp: b.nl.maxHp, ac: b.nl.ac })
    expect(ctrl).toEqual({ level: b.control.level, hp: b.control.hp, maxHp: b.control.maxHp, ac: b.control.ac })
    expect(nl.hp).not.toBe(ctrl.hp)
    expect(nl.ac).not.toBe(ctrl.ac)
  })

  it('Site #19 (0x6FCFBE41): SUNITDMG_OnStunOrFreezeEndNeutralCallback uses aidel[0] in Hell NL (15) vs aidel[2] in Ladder (13)', () => {
    const b = fixture.branches['0x6FCFBE41']!
    const baseFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
    const run = (bLadder: number, offset: number) => {
      setMode(0, bLadder)
      const pMon = spawnMon(b.input.classId)
      STATES_ToggleGfxStateFlag113c(m, pMon, b.input.state, 1)
      const f = (baseFrame + offset) >>> 0
      m.setU32((pGame + 0xa8) >>> 0, f)
      SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c(m, pMon, b.input.state, 0)
      return readMinEventFrame(m, pMon, 2) - (f | 0)
    }

    const { result: [nlDelay, ctrlDelay], hits } = traceVa(() => {
      try {
        return [run(0, 1000), run(1, 2000)] as const
      } finally {
        m.setU32((pGame + 0xa8) >>> 0, baseFrame)
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(nlDelay).toBe(b.nl.aiDelay)
    expect(ctrlDelay).toBe(b.control.aiDelay)
    expect(nlDelay).not.toBe(ctrlDelay)
  })

  it('Realm-Only R1 (0x6FCEFE75): PLAYER_TeleportToCoordsWithRateLimitDelay applies weighted delay in realm vs 125 in SP', () => {
    const b = fixture.branches['0x6FCEFE75']!
    const baseFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
    const savedRl: number[] = []
    for (let k = 0; k < 5; k++) savedRl.push(m.u32((pClient + 0x3c0 + k * 4) >>> 0) >>> 0)
    const savedSeedLo = m.u32((pPlayer + 0x20) >>> 0) >>> 0
    const savedSeedHi = m.u32((pPlayer + 0x24) >>> 0) >>> 0

    const run = (bGameType: number, frameOffset: number) => {
      const f = (baseFrame + frameOffset) >>> 0
      m.setU32((pGame + 0xa8) >>> 0, f)
      for (let k = 0; k < 5; k++) {
        m.setU32((pClient + 0x3c0 + k * 4) >>> 0, (f - 10) >>> 0)
      }
      m.setU32((pPlayer + 0x20) >>> 0, b.input.seedLo >>> 0)
      m.setU32((pPlayer + 0x24) >>> 0, b.input.seedHi >>> 0)
      setMode(bGameType, 0)
      const ret = PLAYER_TeleportToCoordsWithRateLimitDelay_6FCEFE40_113c(m, py, px, pPlayer, pGame) | 0
      return {
        ret,
        delayFrames: readMaxEventFrame(m, pPlayer, 0x0c) - (f | 0),
        postSeed: [m.u32((pPlayer + 0x20) >>> 0) >>> 0, m.u32((pPlayer + 0x24) >>> 0) >>> 0],
      }
    }

    const { result: [realm, sp], hits } = traceVa(() => {
      try {
        return [run(0, 5000), run(b.input.controlGameType, 20000)] as const
      } finally {
        for (let k = 0; k < 5; k++) m.setU32((pClient + 0x3c0 + k * 4) >>> 0, savedRl[k]! >>> 0)
        m.setU32((pPlayer + 0x20) >>> 0, savedSeedLo)
        m.setU32((pPlayer + 0x24) >>> 0, savedSeedHi)
        m.setU32((pGame + 0xa8) >>> 0, baseFrame)
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(realm).toEqual(b.nl)
    expect(sp).toEqual(b.control)
    expect(realm.delayFrames).not.toBe(sp.delayFrames)
  })

  it('Realm-Only R2 (0x6FC579BC): GAME_GetEffectivePlayerCount ignores /players 8 in realm (1) vs SP (8)', () => {
    const b = fixture.branches['0x6FC579BC']!
    const origPx = m.u32(0x6fd31c1c) >>> 0
    const { result: [realmCnt, spCnt], hits } = traceVa(() => {
      try {
        m.setU32(0x6fd31c1c, b.input.playersXGlobal >>> 0)
        setMode(0, 0)
        const r = GAME_GetEffectivePlayerCount113c(m, pGame) | 0
        setMode(b.input.controlGameType, 0)
        const s = GAME_GetEffectivePlayerCount113c(m, pGame) | 0
        return [r, s] as const
      } finally {
        m.setU32(0x6fd31c1c, origPx)
        setMode(0, 0)
      }
    })

    expect(hasVaHit(hits, b.fnVa)).toBe(true)
    expect(realmCnt).toBe(b.nl.effectivePlayers)
    expect(spCnt).toBe(b.control.effectivePlayers)
    expect(realmCnt).not.toBe(spCnt)
  })
})
