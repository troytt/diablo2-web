/**
 * `#2091` (`[K9]`) `.d2s` corpse (`0x6FD0CF30`), mercenary (`0x6FD0D960`), `'jf'` mercenary items
 * (`0x6FD0CBD0`), merc stat packets (`0x6FC68950`), and `'kf'` Iron Golem (`0x6FD0D880`) load,
 * town-entry placement (`0x6FC6B624..0x6FC6B7DE`), live `.d2s` export round-trip, and real 1.13c
 * `D2Game.dll` lockstep verification (`kb/save/d2game-save-load-corpse-merc-golem-113c.md`).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  INVENTORY_GetCorpseUnitId113c,
  INVENTORY_GetFirstCorpse113c,
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetItemCount113c,
  INVENTORY_GetNextItem113c,
  INVENTORY_RemoveItemFromInventory113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import {
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetRoom113c, UNITS_GetX113c, UNITS_GetY113c } from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  PETS_FindPetArgByGuid_6FCB6570_113c,
  PETS_GetFirstPetUnitByType_6FCB6A40_113c,
} from '../../../src/d2kern-113c/game/k2-w4b5-113c.ts'
import { PETS_OnPetOrMercKilled_6FCB8120_113c } from '../../../src/d2kern-113c/game/k2-w8b2-113c.ts'
import { PETS_UnsummonPlayerPetByGuid_6FCB7B50_113c } from '../../../src/d2kern-113c/game/k2-w7b3-113c.ts'
import { SUNIT_IsDeadOrDying113c, UNITS_ChangeAnimMode113c } from '../../../src/d2kern-113c/game/monster-events.ts'
import {
  PLAYERSAVE_CORPSE_ERR_113C,
  PLAYERSAVE_IRON_GOLEM_ERR_113C,
  PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c,
  PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c,
  PLAYERSAVE_LoadHireling_6FD0D960_113c,
  PLAYERSAVE_LoadIronGolem_6FD0D880_113c,
  PLAYERSAVE_MERC_ITEMS_ERR_113C,
} from '../../../src/d2kern-113c/game/playersave-load-113c.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c } from '../../../src/d2kern-113c/tables/monster-tbls-113c.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type ItemData,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  replayPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SH = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HAS_ORACLE_DLL_TOOLCHAIN =
  isOracleToolchainAvailable113c() && existsSync(RUN_HEADLESS_SH) && existsSync(TILES_PACK_DIR)

const TABLES = getDefault113cItemDataTables()

let cachedResolverPromise: Promise<LocalAreaBootstrapResolver> | null = null
function getSharedResolver(): Promise<LocalAreaBootstrapResolver> {
  if (cachedResolverPromise === null) {
    cachedResolverPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedResolverPromise
}

function readFixtureSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_DIR, name)))
}

function makeItem(
  code: string,
  extra: Partial<ItemData> = {},
): ItemData {
  return {
    opcode: 0x9c,
    action: 0,
    category: 0,
    id: 0,
    itemId: 0,
    code,
    rawCode: code.padEnd(4, ' ').slice(0, 4),
    ownerType: 0,
    ownerId: 0,
    version: 101,
    location: 1,
    container: 'equipment',
    bodyLoc: 4,
    equippedSlot: 4,
    equipped: true,
    gridX: 0,
    gridY: 0,
    x: 0,
    y: 0,
    storePage: 0,
    storagePage: 0,
    invWidth: 1,
    invHeight: 3,
    flags: 0x10,
    rawFlags: 0x10,
    identified: true,
    compact: false,
    simple: false,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    ilvl: 20,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...extra,
  } as ItemData
}

function buildCorpseSaveBytes(): Uint8Array {
  const base = readD2sSave113c(readFixtureSave('paladin-item-defense.d2s'), TABLES)
  const equipped = base.items.filter((it) => it.location === 1)
  const remaining = base.items.filter((it) => it.location !== 1)
  expect(equipped.length).toBeGreaterThan(0)
  return writeD2sSave113c(
    {
      ...base,
      items: remaining,
      corpseItems: equipped,
      corpseX: 9999,
      corpseY: 8888,
    },
    TABLES,
  )
}

function buildMercSaveBytes(dead: boolean): Uint8Array {
  const base = readD2sSave113c(readFixtureSave('paladin-l40-merc-aura.d2s'), TABLES)
  const mercItems: ItemData[] = [
    makeItem('sbw', { bodyLoc: 4, equippedSlot: 4, invWidth: 2, invHeight: 3, ilvl: 35, durability: 20, maxDurability: 20 }),
    makeItem('qui', { bodyLoc: 3, equippedSlot: 3, invWidth: 2, invHeight: 3, ilvl: 35, defense: 10, durability: 20, maxDurability: 20 }),
    makeItem('cap', { bodyLoc: 1, equippedSlot: 1, invWidth: 2, invHeight: 2, ilvl: 35, defense: 5, durability: 12, maxDurability: 12 }),
  ]
  const merc = {
    dead,
    flags: dead ? 1 : 0,
    isDead: dead,
    seed: 0x12345678,
    guid: 0x12345678,
    nameId: 5,
    typeId: 1, // Act 1 Rogue Scout Fire (class 271)
    experience: 4630500, // Level 35
    items: mercItems,
  }
  return writeD2sSave113c(
    {
      ...base,
      merc,
      mercItems,
    },
    TABLES,
  )
}

function buildIronGolemSaveBytes(withSocketedGem = false): Uint8Array {
  const base = readD2sSave113c(readFixtureSave('necromancer-l40-poison-golem.d2s'), TABLES)
  // Necromancer classSkillBase = 66; Iron Golem = skill 90 (offset 24).
  const necSkills = new Uint8Array(base.skillLevels)
  necSkills[90 - 66] = 10
  const gemChild = makeItem('gcr', {
    location: 6,
    container: 'socket',
    bodyLoc: 0,
    equippedSlot: 0,
    equipped: false,
    inSocket: true,
    compact: true,
    simple: true,
    flags: 0x00200010,
    rawFlags: 0x00200010,
    invWidth: 1,
    invHeight: 1,
  })
  const golemItem = makeItem('ssd', {
    location: 1,
    bodyLoc: 4,
    equippedSlot: 4,
    ilvl: 25,
    durability: 24,
    maxDurability: 24,
    ...(withSocketedGem
      ? {
          socketed: true,
          flags: 0x810,
          rawFlags: 0x810,
          totalSockets: 2,
          usedSockets: 1,
          socketedChildCount: 1,
          socketedItems: [gemChild],
        }
      : {}),
  })
  return writeD2sSave113c(
    {
      ...base,
      skills: necSkills,
      skillLevels: necSkills,
      ironGolem: golemItem,
    },
    TABLES,
  )
}

interface OracleTraceRow {
  readonly frame: number
  readonly gs?: readonly [number, number]
  readonly t0?: readonly (readonly number[])[]
  readonly t1?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
  readonly st?: readonly (readonly number[])[]
  readonly s2c?: readonly string[]
}

function parseOracleRows(oracleText: string): Map<number, OracleTraceRow> {
  const rows = new Map<number, OracleTraceRow>()
  const lines = oracleText.trim().split('\n')
  for (let i = 1; i < lines.length; i++) {
    const row = JSON.parse(lines[i]!) as OracleTraceRow
    if (typeof row.frame === 'number') {
      rows.set(row.frame, row)
    }
  }
  return rows
}

describe('[K9] #2091 Direct loader invariants (0x6FD0CF30, 0x6FD0D960, 0x6FD0CBD0, 0x6FD0D880)', () => {
  it('enforces exact error codes & early-return boundaries for corpse, merc, jf, and kf loaders', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: readFixtureSave('paladin-item-defense.d2s'),
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    // 1. 0x6FD0CF30: bad magic, truncated length, nCorpses > 1 -> 0x15; nCorpses == 0 -> 0 with zero seed roll
    const seedLoBefore = m.u32((pGame + 0xd0) >>> 0) >>> 0
    const seedHiBefore = m.u32((pGame + 0xd4) >>> 0) >>> 0
    const pBuf = m.alloc(0x40) >>> 0
    const pCur = (pBuf + 0x20) >>> 0
    const pSubErr = (pBuf + 0x24) >>> 0

    // Truncated (<4B) -> subErr 0x66
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(m, pGame, pPlayer, pCur, (pBuf + 2) >>> 0, 0x60, pSubErr),
    ).toBe(PLAYERSAVE_CORPSE_ERR_113C)
    expect(m.u32(pSubErr)).toBe(0x66)

    // Bad magic -> subErr 0x67
    m.setU16(pBuf, 0x1234)
    m.setU16((pBuf + 2) >>> 0, 0)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(m, pGame, pPlayer, pCur, (pBuf + 4) >>> 0, 0x60, pSubErr),
    ).toBe(PLAYERSAVE_CORPSE_ERR_113C)
    expect(m.u32(pSubErr)).toBe(0x67)

    // nCorpses > 1 -> subErr 0x68
    m.setU16(pBuf, 0x4d4a)
    m.setU16((pBuf + 2) >>> 0, 2)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(m, pGame, pPlayer, pCur, (pBuf + 4) >>> 0, 0x60, pSubErr),
    ).toBe(PLAYERSAVE_CORPSE_ERR_113C)
    expect(m.u32(pSubErr)).toBe(0x68)

    // nCorpses == 1 with truncated 12B header -> subErr 0x69
    m.setU16(pBuf, 0x4d4a)
    m.setU16((pBuf + 2) >>> 0, 1)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(m, pGame, pPlayer, pCur, (pBuf + 10) >>> 0, 0x60, pSubErr),
    ).toBe(PLAYERSAVE_CORPSE_ERR_113C)
    expect(m.u32(pSubErr)).toBe(0x69)

    // nCorpses == 0 -> rc 0, advances +4, zero game-seed roll
    m.setU16(pBuf, 0x4d4a)
    m.setU16((pBuf + 2) >>> 0, 0)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(m, pGame, pPlayer, pCur, (pBuf + 4) >>> 0, 0x60, pSubErr),
    ).toBe(0)
    expect(m.u32(pCur)).toBe((pBuf + 4) >>> 0)
    expect(m.u32((pGame + 0xd0) >>> 0) >>> 0).toBe(seedLoBefore)
    expect(m.u32((pGame + 0xd4) >>> 0) >>> 0).toBe(seedHiBefore)

    // 2. 0x6FD0D960: early return ONLY when dwMercExp === 0 && dwMercSeed === 0 && wMercNameId === 0
    const pMercHdr = m.alloc(0x10) >>> 0
    m.fill(pMercHdr, 0x10, 0)
    m.setU16((pMercHdr + 0x0a) >>> 0, 1) // non-zero typeId alone still returns 0!
    expect(PLAYERSAVE_LoadHireling_6FD0D960_113c(m, pGame, pPlayer, pMercHdr)).toBe(0)
    expect(m.u32((pGame + 0xd0) >>> 0) >>> 0).toBe(seedLoBefore)

    // Non-zero wMercNameId alone (with dwMercExp === 0 && dwMercSeed === 0) MUST spawn & clamp wNameLast!
    const pHireTxt = DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, 1, 1, 1) >>> 0
    expect(pHireTxt).not.toBe(0)
    const wNameFirst = m.u16((pHireTxt + 0x114) >>> 0)
    m.fill(pMercHdr, 0x10, 0)
    m.setU16((pMercHdr + 0x08) >>> 0, 0x0fff) // exceeds wNameLast -> clamped back to wNameFirst
    m.setU16((pMercHdr + 0x0a) >>> 0, 1)
    const pMerc = PLAYERSAVE_LoadHireling_6FD0D960_113c(m, pGame, pPlayer, pMercHdr) >>> 0
    expect(pMerc).not.toBe(0)
    const pPetArg = PETS_FindPetArgByGuid_6FCB6570_113c(m, pPlayer, m.get(pMerc, D2UnitStrc.dwUnitId)) >>> 0
    expect(pPetArg).not.toBe(0)
    expect(m.u16((pPetArg + 4) >>> 0)).toBe(wNameFirst)

    // 3. 0x6FD0CBD0 ('jf'): bad magic -> 0x16 (subErr 0x65); Classic game returns 0 without advancing
    m.setU16(pBuf, 0x1122)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c(m, pGame, pMerc, pCur, (pBuf + 4) >>> 0, 0x60, pSubErr),
    ).toBe(PLAYERSAVE_MERC_ITEMS_ERR_113C)
    expect(m.u32(pSubErr)).toBe(0x65)

    // 4. 0x6FD0D880 ('kf'): bad magic -> 0x17; hasGolem == 0 -> 0; hasGolem == 1 without skill 0x5A -> 0x17
    m.setU16(pBuf, 0x1122)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadIronGolem_6FD0D880_113c(m, pGame, pPlayer, pCur, (pBuf + 3) >>> 0, 0x60),
    ).toBe(PLAYERSAVE_IRON_GOLEM_ERR_113C)

    m.setU16(pBuf, 0x666b)
    m.setU8((pBuf + 2) >>> 0, 0)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadIronGolem_6FD0D880_113c(m, pGame, pPlayer, pCur, (pBuf + 3) >>> 0, 0x60),
    ).toBe(0)
    expect(m.u32(pCur)).toBe((pBuf + 3) >>> 0)

    // Paladin lacks Iron Golem skill (0x5A) -> hasGolem = 1 MUST fail with 0x17
    m.setU16(pBuf, 0x666b)
    m.setU8((pBuf + 2) >>> 0, 1)
    m.setU32(pCur, pBuf)
    expect(
      PLAYERSAVE_LoadIronGolem_6FD0D880_113c(m, pGame, pPlayer, pCur, (pBuf + 16) >>> 0, 0x60),
    ).toBe(PLAYERSAVE_IRON_GOLEM_ERR_113C)

    // Classic game (pGame + 0x70 === 0): both jf and kf return 0 without reading tag
    const savedExp = m.u32((pGame + 0x70) >>> 0)
    m.setU32((pGame + 0x70) >>> 0, 0)
    m.setU16(pBuf, 0x0000)
    m.setU32(pCur, pBuf)
    expect(PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c(m, pGame, pMerc, pCur, (pBuf + 4) >>> 0, 0x60)).toBe(0)
    expect(PLAYERSAVE_LoadIronGolem_6FD0D880_113c(m, pGame, pPlayer, pCur, (pBuf + 4) >>> 0, 0x60)).toBe(0)
    m.setU32((pGame + 0x70) >>> 0, savedExp)
  })
})

describe('[K9] #2091 Bridge & Adapter load, live export round-trip, and adoptSnapshot protection', () => {
  it('loads saved corpse + items at town spawn, emits 0x8E, and live-exports round-trip + mutation', () => {
    const corpseD2s = buildCorpseSaveBytes()
    const inputParsed = readD2sSave113c(corpseD2s, TABLES)
    const adapter = new LocalKernelD2gsAdapter113c({ d2s: corpseD2s })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    // Corpse registered on pPlayer->pInventory and placed in town with PLRMODE_DEAD (17)
    const pPlayerInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
    const pCorpseRec = INVENTORY_GetFirstCorpse113c(m, pPlayerInv) >>> 0
    expect(pCorpseRec).not.toBe(0)
    const dwCorpseGuid = INVENTORY_GetCorpseUnitId113c(m, pCorpseRec) >>> 0
    expect(dwCorpseGuid).not.toBe(0)
    expect(dwCorpseGuid).not.toBe(adapter.playerUnitId)

    const pCorpse = SUNIT_GetServerUnit113c(m, pGame, 0, dwCorpseGuid) >>> 0
    expect(pCorpse).not.toBe(0)
    expect(m.get(pCorpse, D2UnitStrc.dwAnimMode)).toBe(17)
    const corpseX = UNITS_GetX113c(m, pCorpse)
    const corpseY = UNITS_GetY113c(m, pCorpse)
    expect(corpseX).not.toBe(9999)
    expect(corpseY).not.toBe(8888)
    expect(Math.abs(corpseX - UNITS_GetX113c(m, pPlayer))).toBeLessThanOrEqual(8)
    expect(Math.abs(corpseY - UNITS_GetY113c(m, pPlayer))).toBeLessThanOrEqual(8)

    const pCorpseInv = m.get(pCorpse, D2UnitStrc.pInventory) >>> 0
    expect(INVENTORY_GetItemCount113c(m, pCorpseInv)).toBe(inputParsed.corpseItems.length)

    // Export round-trip preserves all corpse items & live town coords
    const exported = adapter.exportD2s()
    const reparsed = readD2sSave113c(exported, TABLES)
    expect(reparsed.corpseItems.map((it) => it.code.trim()).sort()).toEqual(
      inputParsed.corpseItems.map((it) => it.code.trim()).sort(),
    )
    expect(reparsed.corpseX).toBe(corpseX)
    expect(reparsed.corpseY).toBe(corpseY)

    // Reload exported save into a fresh session
    const reloaded = new LocalKernelD2gsAdapter113c({ d2s: exported })
    const reloadCorpse = reloaded.bridge.getPlayerCorpseExportState(reloaded.handle.clientId)
    expect(reloadCorpse.items.map((it) => it.code.trim()).sort()).toEqual(
      inputParsed.corpseItems.map((it) => it.code.trim()).sort(),
    )

    // Live mutation: removing all items from corpse inventory drops corpse from exportD2s() (0x6FD0C260)
    let pIt = INVENTORY_GetFirstItem113c(m, pCorpseInv) >>> 0
    while (pIt !== 0) {
      const pNext = INVENTORY_GetNextItem113c(m, pIt) >>> 0
      INVENTORY_RemoveItemFromInventory113c(m, pCorpseInv, pIt)
      pIt = pNext
    }
    expect(INVENTORY_GetItemCount113c(m, pCorpseInv)).toBe(0)
    const afterRecovery = readD2sSave113c(adapter.exportD2s(), TABLES)
    expect(afterRecovery.corpseItems).toHaveLength(0)
  })

  it('loads alive & dead mercenary with jf items, emits 0x9E/0x9F/0xA0, and live-exports both merc.items & mercItems', () => {
    // 1. Alive mercenary
    const aliveD2s = buildMercSaveBytes(false)
    const aliveAdapter = new LocalKernelD2gsAdapter113c({ d2s: aliveD2s })
    const mAlive = aliveAdapter.bridge.m
    const pGameAlive = aliveAdapter.bridge.pGame
    const pPlrAlive = aliveAdapter.handle.getPlayerPtr()

    const pMercAlive = PETS_GetFirstPetUnitByType_6FCB6A40_113c(mAlive, pPlrAlive, 7, 1, pGameAlive) >>> 0
    expect(pMercAlive).not.toBe(0)
    expect(mAlive.get(pMercAlive, D2UnitStrc.dwClassId)).toBe(271)
    expect(SUNIT_IsDeadOrDying113c(mAlive, pMercAlive)).toBe(0)
    expect(UNITS_GetRoom113c(mAlive, pMercAlive)).not.toBe(0)
    expect(STATLIST_GetUnitStat113c(mAlive, pMercAlive, 12, 0)).toBe(35)
    expect(STATLIST_GetUnitStat113c(mAlive, pMercAlive, 13, 0) >>> 0).toBe(4630500)
    expect(STATLIST_GetUnitStat113c(mAlive, pMercAlive, 6, 0)).toBe(
      STATLIST_GetUnitStat113c(mAlive, pMercAlive, 7, 0),
    )

    const pMercInv = mAlive.get(pMercAlive, D2UnitStrc.pInventory) >>> 0
    expect(INVENTORY_GetItemCount113c(mAlive, pMercInv)).toBe(3)

    // Verify S2C 0x9E/0x9F/0xA0 merc stat packets were emitted on join
    const s2cOpcodes = aliveAdapter.bridge.drainUncompressedS2CPackets().map((p) => p.opcode)
    expect(s2cOpcodes.some((op) => op === 0x9e || op === 0x9f || op === 0xa0)).toBe(true)

    // Verify live export populates BOTH merc.items AND mercItems and round-trips through reload
    const liveMercExport = aliveAdapter.bridge.getPlayerMercExportState(aliveAdapter.handle.clientId)
    expect(liveMercExport.merc.dead).toBe(false)
    expect(liveMercExport.merc.seed).toBe(0x12345678)
    expect(liveMercExport.merc.nameId).toBe(5)
    expect(liveMercExport.merc.typeId).toBe(1)
    expect(liveMercExport.merc.experience).toBe(4630500)
    expect(liveMercExport.merc.items.map((it) => it.code.trim()).sort()).toEqual(['cap', 'qui', 'sbw'])
    expect(liveMercExport.mercItems.map((it) => it.code.trim()).sort()).toEqual(['cap', 'qui', 'sbw'])

    const exportedAlive = aliveAdapter.exportD2s()
    const reparsedAlive = readD2sSave113c(exportedAlive, TABLES)
    expect(reparsedAlive.merc.dead).toBe(false)
    expect(reparsedAlive.merc.seed).toBe(0x12345678)
    expect(reparsedAlive.merc.nameId).toBe(5)
    expect(reparsedAlive.merc.typeId).toBe(1)
    expect(reparsedAlive.merc.experience).toBe(4630500)
    expect(reparsedAlive.mercItems.map((it) => it.code.trim()).sort()).toEqual(['cap', 'qui', 'sbw'])

    // Live mutation: increase EXP, remove 1 merc item, and kill merc -> exportD2s() MUST reflect all 3!
    STATLIST_SetUnitStat113c(mAlive, pMercAlive, 13, 4700000, 0)
    const pFirstMercItem = INVENTORY_GetFirstItem113c(mAlive, pMercInv) >>> 0
    expect(pFirstMercItem).not.toBe(0)
    INVENTORY_RemoveItemFromInventory113c(mAlive, pMercInv, pFirstMercItem)
    PETS_OnPetOrMercKilled_6FCB8120_113c(mAlive, pGameAlive, pPlrAlive, pMercAlive)
    UNITS_ChangeAnimMode113c(mAlive, pMercAlive, 12)

    const mutatedReparsed = readD2sSave113c(aliveAdapter.exportD2s(), TABLES)
    expect(mutatedReparsed.merc.dead).toBe(true)
    expect(mutatedReparsed.merc.flags).toBe(1)
    expect(mutatedReparsed.merc.experience).toBe(4700000)
    expect(mutatedReparsed.mercItems).toHaveLength(2)
    expect(mutatedReparsed.merc.items).toHaveLength(2)

    // 2. Dead mercenary from .d2s (flags & 0x10000)
    const deadD2s = buildMercSaveBytes(true)
    const deadAdapter = new LocalKernelD2gsAdapter113c({ d2s: deadD2s })
    const mDead = deadAdapter.bridge.m
    const pGameDead = deadAdapter.bridge.pGame
    const pPlrDead = deadAdapter.handle.getPlayerPtr()

    const pMercDead = PETS_GetFirstPetUnitByType_6FCB6A40_113c(mDead, pPlrDead, 7, 1, pGameDead) >>> 0
    expect(pMercDead).not.toBe(0)
    expect(mDead.get(pMercDead, D2UnitStrc.dwClassId)).toBe(271)
    expect(mDead.get(pMercDead, D2UnitStrc.dwAnimMode)).toBe(12)
    expect(SUNIT_IsDeadOrDying113c(mDead, pMercDead)).not.toBe(0)
    expect(UNITS_GetRoom113c(mDead, pMercDead)).toBe(0)
    expect(UNITS_GetX113c(mDead, pMercDead)).toBe(0)
    expect(UNITS_GetY113c(mDead, pMercDead)).toBe(0)
    expect(INVENTORY_GetItemCount113c(mDead, mDead.get(pMercDead, D2UnitStrc.pInventory) >>> 0)).toBe(3)

    const exportedDead = readD2sSave113c(deadAdapter.exportD2s(), TABLES)
    expect(exportedDead.merc.dead).toBe(true)
    expect(exportedDead.merc.flags).toBe(1)
    expect(exportedDead.merc.seed).toBe(0x12345678)
    expect(exportedDead.mercItems.map((it) => it.code.trim()).sort()).toEqual(['cap', 'qui', 'sbw'])
  })

  it('loads Necromancer Iron Golem (plain and socketed metallic item), applies Thorns, and live-exports round-trip', () => {
    for (const withGem of [false, true]) {
      const golemD2s = buildIronGolemSaveBytes(withGem)
      const adapter = new LocalKernelD2gsAdapter113c({ d2s: golemD2s })
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      const pPlayer = adapter.handle.getPlayerPtr()

      // Pending pClient + 0x484 cleared to 0xFFFFFFFF after town-entry summon
      expect(m.u32((adapter.handle.pClient + 0x484) >>> 0)).toBe(0xffffffff)

      const pGolem = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 3, 1, pGame) >>> 0
      expect(pGolem, `withGem=${withGem}: Iron Golem unit`).not.toBe(0)
      expect(m.get(pGolem, D2UnitStrc.dwClassId)).toBe(291)
      expect(UNITS_GetRoom113c(m, pGolem)).not.toBe(0)
      // STATE_THORNS (36) active on Iron Golem
      expect(STATLIST_GetStatListFromUnitAndState113c(m, pGolem, 36)).not.toBe(0)

      const pGolemInv = m.get(pGolem, D2UnitStrc.pInventory) >>> 0
      expect(INVENTORY_GetItemCount113c(m, pGolemInv)).toBe(1)

      // Export & reload round-trip
      const exported = adapter.exportD2s()
      const reparsed = readD2sSave113c(exported, TABLES)
      expect(reparsed.ironGolem).not.toBeNull()
      expect(reparsed.ironGolem!.code.trim()).toBe('ssd')
      if (withGem) {
        expect(reparsed.ironGolem!.socketedItems?.length ?? 0).toBe(1)
        expect(reparsed.ironGolem!.socketedItems![0]!.code.trim()).toBe('gcr')
      }

      const reloaded = new LocalKernelD2gsAdapter113c({ d2s: exported })
      const pReloadGolem =
        PETS_GetFirstPetUnitByType_6FCB6A40_113c(
          reloaded.bridge.m,
          reloaded.handle.getPlayerPtr(),
          3,
          1,
          reloaded.bridge.pGame,
        ) >>> 0
      expect(pReloadGolem).not.toBe(0)
      expect(reloaded.bridge.m.get(pReloadGolem, D2UnitStrc.dwClassId)).toBe(291)

      // Live mutation: unsummon golem -> exportD2s() emits ironGolem === null
      PETS_UnsummonPlayerPetByGuid_6FCB7B50_113c(
        m,
        pGame,
        pPlayer,
        m.get(pGolem, D2UnitStrc.dwUnitId),
        0,
      )
      const afterUnsummon = readD2sSave113c(adapter.exportD2s(), TABLES)
      expect(afterUnsummon.ironGolem).toBeNull()
    }
  })

  it('never double-spawns companions when adoptSnapshot: true and preserves empty-save game seed', () => {
    const baseD2s = readFixtureSave('necromancer-l40-poison-golem.d2s')
    const parsedNec = readD2sSave113c(baseD2s, TABLES)
    const necSkills = new Uint8Array(parsedNec.skillLevels)
    necSkills[90 - 66] = 10
    const allCompanionsD2s = writeD2sSave113c(
      {
        ...parsedNec,
        skills: necSkills,
        skillLevels: necSkills,
        corpseItems: [makeItem('cap', { location: 1, bodyLoc: 1, equippedSlot: 1, defense: 4, durability: 12, maxDurability: 12 })],
        corpseX: 1111,
        corpseY: 2222,
        merc: {
          dead: false,
          flags: 0,
          isDead: false,
          seed: 0x22334455,
          guid: 0x22334455,
          nameId: 2,
          typeId: 1,
          experience: 4630500,
          items: [makeItem('sbw', { location: 1, bodyLoc: 4, equippedSlot: 4, durability: 20, maxDurability: 20 })],
        },
        mercItems: [makeItem('sbw', { location: 1, bodyLoc: 4, equippedSlot: 4, durability: 20, maxDurability: 20 })],
        ironGolem: makeItem('ssd', { location: 1, bodyLoc: 4, equippedSlot: 4, durability: 24, maxDurability: 24 }),
      },
      TABLES,
    )

    const adapter = new LocalKernelD2gsAdapter113c({ d2s: allCompanionsD2s })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const plrCounterBefore = m.u32((pGame + 0x90) >>> 0)
    const monCounterBefore = m.u32((pGame + 0x94) >>> 0)
    const itemCounterBefore = m.u32((pGame + 0xa0) >>> 0)
    const seedLoBefore = m.u32((pGame + 0xd0) >>> 0)
    const seedHiBefore = m.u32((pGame + 0xd4) >>> 0)

    const parsedAll = readD2sSave113c(allCompanionsD2s, TABLES)
    const adopted = new D2gsKernelBridge113c({
      memory: m,
      pGame,
      adoptSnapshot: true,
      initialCorpseItems: parsedAll.corpseItems,
      initialMerc: {
        flags: 0,
        dead: false,
        seed: parsedAll.merc.seed,
        nameId: parsedAll.merc.nameId,
        typeId: parsedAll.merc.typeId,
        experience: parsedAll.merc.experience,
      },
      initialMercItems: parsedAll.mercItems,
      initialIronGolem: parsedAll.ironGolem,
    })
    // Re-running a step on the adopted bridge must not allocate any duplicate corpse, merc, or golem.
    adopted.stepFrame()
    expect(m.u32((pGame + 0x90) >>> 0)).toBe(plrCounterBefore)
    expect(m.u32((pGame + 0x94) >>> 0)).toBe(monCounterBefore)
    expect(m.u32((pGame + 0xa0) >>> 0)).toBe(itemCounterBefore)
    expect(seedLoBefore).not.toBe(0)
    expect(seedHiBefore).not.toBe(0)

    // Non-regression: empty-companion save produces no corpse/merc/golem in live export
    const plainAdapter = new LocalKernelD2gsAdapter113c({ d2s: baseD2s })
    const plainCid = plainAdapter.handle.clientId
    expect(plainAdapter.bridge.getPlayerCorpseExportState(plainCid).items).toHaveLength(0)
    const plainMerc = plainAdapter.bridge.getPlayerMercExportState(plainCid).merc
    expect(plainMerc.seed).toBe(0)
    expect(plainMerc.experience).toBe(0)
    expect(plainMerc.nameId).toBe(0)
    expect(plainAdapter.bridge.getPlayerIronGolemExportItem(plainCid)).toBeNull()
  })

  it('round-trips dwMercSeed === 0 with non-zero exp or nameId + jf merc items + kf Iron Golem without dropping jf/kf', () => {
    const baseNec = readD2sSave113c(readFixtureSave('necromancer-l40-poison-golem.d2s'), TABLES)
    const necSkills = new Uint8Array(baseNec.skillLevels)
    necSkills[90 - 66] = 10

    const cases: ReadonlyArray<{
      readonly label: string
      readonly experience: number
      readonly nameId: number
      readonly expectedLevel: number
    }> = [
      { label: 'seed=0, exp>0, nameId=0', experience: 4630500, nameId: 0, expectedLevel: 35 },
      { label: 'seed=0, exp=0, nameId>0', experience: 0, nameId: 3, expectedLevel: 1 },
    ]

    for (const tc of cases) {
      const mercItems: ItemData[] = [
        makeItem('sbw', {
          bodyLoc: 4,
          equippedSlot: 4,
          invWidth: 2,
          invHeight: 3,
          ilvl: 35,
          durability: 20,
          maxDurability: 20,
        }),
        makeItem('cap', {
          bodyLoc: 1,
          equippedSlot: 1,
          invWidth: 2,
          invHeight: 2,
          ilvl: 35,
          defense: 5,
          durability: 12,
          maxDurability: 12,
        }),
      ]
      const golemItem = makeItem('ssd', {
        location: 1,
        bodyLoc: 4,
        equippedSlot: 4,
        ilvl: 25,
        durability: 24,
        maxDurability: 24,
      })
      const d2sBytes = writeD2sSave113c(
        {
          ...baseNec,
          skills: necSkills,
          skillLevels: necSkills,
          merc: {
            dead: false,
            flags: 0,
            isDead: false,
            seed: 0,
            guid: 0,
            nameId: tc.nameId,
            typeId: 1,
            experience: tc.experience,
            items: mercItems,
          },
          mercItems,
          ironGolem: golemItem,
        },
        TABLES,
      )

      // 1. readD2sSave113c MUST parse both 'jf' mercItems and trailing 'kf' ironGolem when mercSeed === 0
      const parsed = readD2sSave113c(d2sBytes, TABLES)
      expect(parsed.merc.seed, tc.label).toBe(0)
      expect(parsed.merc.nameId, tc.label).toBe(tc.nameId)
      expect(parsed.merc.experience, tc.label).toBe(tc.experience)
      expect(parsed.mercItems.map((it) => it.code.trim()).sort(), tc.label).toEqual(['cap', 'sbw'])
      expect(parsed.merc.items.map((it) => it.code.trim()).sort(), tc.label).toEqual(['cap', 'sbw'])
      expect(parsed.ironGolem?.code.trim(), tc.label).toBe('ssd')

      // 2. LocalKernelD2gsAdapter113c MUST spawn merc + equip jf items + summon Iron Golem
      const adapter = new LocalKernelD2gsAdapter113c({ d2s: d2sBytes })
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      const pPlayer = adapter.handle.getPlayerPtr()

      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 1, pGame) >>> 0
      expect(pMerc, `${tc.label}: pMerc`).not.toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pMerc, 12, 0), `${tc.label}: merc level`).toBe(
        tc.expectedLevel,
      )
      const pMercInv = m.get(pMerc, D2UnitStrc.pInventory) >>> 0
      expect(INVENTORY_GetItemCount113c(m, pMercInv), `${tc.label}: merc item count`).toBe(2)

      const pGolem = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 3, 1, pGame) >>> 0
      expect(pGolem, `${tc.label}: pGolem`).not.toBe(0)
      expect(m.get(pGolem, D2UnitStrc.dwClassId), `${tc.label}: golem class`).toBe(291)

      // 3. exportD2s() MUST emit 'jf' + 'JM' (NOT 'jf' + 'kf'), passing 0x6FD0CBD0 directly
      const exported = adapter.exportD2s()
      // Locate the trailing Expansion 'jf' section right before 'kf' (after corpse 'JM' 00 00)
      let jfOffset = -1
      for (let i = exported.byteLength - 4; i >= 0x300; i--) {
        if (
          exported[i] === 0x6a &&
          exported[i + 1] === 0x66 &&
          exported[i + 2] === 0x4a &&
          exported[i + 3] === 0x4d
        ) {
          jfOffset = i
          break
        }
      }
      expect(jfOffset, `${tc.label}: exported .d2s must have 'jf' followed by 'JM'`).toBeGreaterThan(0)

      // Verify raw exported 'jf' slice passes PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c cleanly on a fresh merc
      const freshAdapter = new LocalKernelD2gsAdapter113c({ d2s: exported })
      const fm = freshAdapter.bridge.m
      const fGame = freshAdapter.bridge.pGame
      const fPlayer = freshAdapter.handle.getPlayerPtr()
      const fMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(fm, fPlayer, 7, 1, fGame) >>> 0
      expect(fMerc, `${tc.label}: reloaded pMerc`).not.toBe(0)
      expect(
        INVENTORY_GetItemCount113c(fm, fm.get(fMerc, D2UnitStrc.pInventory) >>> 0),
        `${tc.label}: reloaded merc item count`,
      ).toBe(2)
      const fGolem = PETS_GetFirstPetUnitByType_6FCB6A40_113c(fm, fPlayer, 3, 1, fGame) >>> 0
      expect(fGolem, `${tc.label}: reloaded pGolem`).not.toBe(0)

      // Direct kernel 0x6FD0CBD0 check on exported 'jf' bytes (cleared merc inv)
      const fMercInv = fm.get(fMerc, D2UnitStrc.pInventory) >>> 0
      let pIt = INVENTORY_GetFirstItem113c(fm, fMercInv) >>> 0
      while (pIt !== 0) {
        const pNext = INVENTORY_GetNextItem113c(fm, pIt) >>> 0
        INVENTORY_RemoveItemFromInventory113c(fm, fMercInv, pIt)
        pIt = pNext
      }
      const jfTail = exported.subarray(jfOffset)
      const pBuf = fm.alloc(jfTail.byteLength + 16) >>> 0
      const pCur = (pBuf + jfTail.byteLength + 4) >>> 0
      const pSubErr = (pCur + 4) >>> 0
      for (let i = 0; i < jfTail.byteLength; i++) {
        fm.setU8((pBuf + i) >>> 0, jfTail[i]!)
      }
      fm.setU32(pCur, pBuf)
      fm.setU32(pSubErr, 0)
      const jfRc = PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c(
        fm,
        fGame,
        fMerc,
        pCur,
        (pBuf + jfTail.byteLength) >>> 0,
        0x60,
        pSubErr,
      )
      expect(jfRc, `${tc.label}: 0x6FD0CBD0 rc`).toBe(0)
      expect(INVENTORY_GetItemCount113c(fm, fMercInv), `${tc.label}: 0x6FD0CBD0 item count`).toBe(2)
      // Cursor after 0x6FD0CBD0 MUST land directly on 'kf' (0x666B)!
      expect(fm.u16(fm.u32(pCur)), `${tc.label}: cursor lands on 'kf'`).toBe(0x666b)
    }

    // All-zero unhired merc (seed=0, exp=0, nameId=0) MUST still omit 'JM' after 'jf' ('jf' immediately followed by 'kf')
    const unhiredBytes = writeD2sSave113c(
      {
        ...baseNec,
        merc: {
          dead: false,
          flags: 0,
          isDead: false,
          seed: 0,
          guid: 0,
          nameId: 0,
          typeId: 0,
          experience: 0,
          items: [],
        },
        mercItems: [],
        ironGolem: null,
      },
      TABLES,
    )
    const tail5 = unhiredBytes.subarray(unhiredBytes.byteLength - 5)
    expect(Array.from(tail5)).toEqual([0x6a, 0x66, 0x6b, 0x66, 0x00])
  })
})

describe('[K9] #2091 Real 1.13c D2Game.dll lockstep for corpse, alive merc, dead merc, and Iron Golem', () => {
  it.skipIf(!HAS_ORACLE_DLL_TOOLCHAIN)(
    'matches real 1.13c D2Game.dll gs seed, unit state, and F3+ S2C lockstep across all 4 companion saves',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const seed = 12345

      const runLockstepProbe = (
        label: string,
        d2s: Uint8Array,
        verifyExtra: (
          oracleRows: Map<number, OracleTraceRow>,
          adapter: LocalKernelD2gsAdapter113c,
        ) => void,
      ): void => {
        const parsed = readD2sSave113c(d2s, TABLES)
        const playRecorder = new PlayRecorder113c()
        const adapter = new LocalKernelD2gsAdapter113c({
          charName: parsed.name,
          d2s,
          difficulty: parsed.activeDifficulty,
          mapSeed: seed,
          playersX: 1,
          playRecorder,
          resolveAreaBootstrap,
          tables: TABLES,
        })

        // Capture Frame-2 gs right after join before stepping Frame 3+
        const f2KernelGs: readonly [number, number] = [
          adapter.bridge.m.u32((adapter.bridge.pGame + 0xd0) >>> 0) >>> 0,
          adapter.bridge.m.u32((adapter.bridge.pGame + 0xd4) >>> 0) >>> 0,
        ]

        // Step 25 frames (Frames 3..27: covers merc AI walk/re-think and Iron Golem spawn mode 8 -> 1 + AI)
        for (let i = 0; i < 25; i++) {
          adapter.tick(40)
        }

        const bundle = exportPlayRecording113c(adapter, { name: label })
        const workDir = mkdtempSync(join(tmpdir(), `k9-2091-${label}-`))
        try {
          const savePath = join(workDir, `${label}.d2s`)
          const scnPath = join(workDir, 'scenario.json')
          const tracePath = join(workDir, 'trace.ndjson')
          writeFileSync(savePath, d2s)
          writeFileSync(
            scnPath,
            JSON.stringify(buildOracleScenarioJson(bundle, label, savePath), null, 2) + '\n',
            'utf8',
          )
          const proc = spawnSync('bash', [RUN_HEADLESS_SH, scnPath, tracePath], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 180_000,
          })
          expect(
            proc.status,
            `${label} run-headless-oracle.sh failed:\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
          ).toBe(0)
          expect(existsSync(tracePath), `${label} trace.ndjson missing`).toBe(true)

          const oracleText = readFileSync(tracePath, 'utf8')
          const oracleRows = parseOracleRows(oracleText)
          const f2Oracle = oracleRows.get(2)
          expect(f2Oracle, `${label} missing Frame 2 in oracle trace`).toBeDefined()
          expect(f2KernelGs, `${label} Frame 2 game-seed (gs) mismatch vs real 1.13c DLL`).toEqual(
            f2Oracle!.gs,
          )

          const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
          expect(cmp.firstDivergence, `${label} F3+ S2C divergence`).toBeNull()

          const probe = createUnitStateProbe(oracleText)
          const replay = replayPlayRecording113c(bundle, {
            resolveAreaBootstrap,
            onBeforeReplay: probe.onBeforeReplay,
            onFrame: probe.onFrame,
            onAfterReplay: probe.onAfterReplay,
          })
          expect(replay.firstMismatch, `${label} TS replay mismatch`).toBeNull()
          expect(probe.finish(), `${label} F3+ full-snapshot unit-state divergence`).toBeNull()

          verifyExtra(oracleRows, adapter)
        } finally {
          rmSync(workDir, { recursive: true, force: true })
        }
      }

      // 1. Saved corpse + items
      runLockstepProbe('corpse', buildCorpseSaveBytes(), (oracleRows, adapter) => {
        const f3 = oracleRows.get(3)!
        const dllCorpse = (f3.t0 ?? []).find((r) => r[0] === 2)
        expect(dllCorpse, 'real DLL F3 must contain corpse unit id=2').toBeDefined()
        expect(dllCorpse![2]).toBe(17) // PLRMODE_DEAD
        const pCorpse = SUNIT_GetServerUnit113c(adapter.bridge.m, adapter.bridge.pGame, 0, 2) >>> 0
        expect(pCorpse).not.toBe(0)
        expect(UNITS_GetX113c(adapter.bridge.m, pCorpse)).toBe(dllCorpse![3])
        expect(UNITS_GetY113c(adapter.bridge.m, pCorpse)).toBe(dllCorpse![4])
        expect(adapter.bridge.m.u32((pCorpse + 0x20) >>> 0) >>> 0).toBe(dllCorpse![5])
        expect(adapter.bridge.m.u32((pCorpse + 0x24) >>> 0) >>> 0).toBe(dllCorpse![6])
        const dllCorpseItems = (f3.t4 ?? []).filter((r) => r[10] === 2)
        expect(dllCorpseItems.length).toBeGreaterThan(0)
      })

      // 2. Alive mercenary + jf items
      runLockstepProbe('merc-alive', buildMercSaveBytes(false), (oracleRows, adapter) => {
        const f3 = oracleRows.get(3)!
        const dllMerc = (f3.t1 ?? []).find((r) => r[0] === 1 && r[1] === 271)
        expect(dllMerc, 'real DLL F3 must contain alive merc id=1 class=271').toBeDefined()
        expect(dllMerc![2]).toBe(2) // AI starts walking on F3
        expect(f3.s2c?.some((hex) => hex.toLowerCase().startsWith('6701000000'))).toBe(true)
        const pMerc = SUNIT_GetServerUnit113c(adapter.bridge.m, adapter.bridge.pGame, 1, 1) >>> 0
        expect(pMerc).not.toBe(0)
        expect(STATLIST_GetUnitStat113c(adapter.bridge.m, pMerc, 12, 0)).toBe(35)
        expect(STATLIST_GetUnitStat113c(adapter.bridge.m, pMerc, 13, 0) >>> 0).toBe(4630500)
        expect(STATLIST_GetUnitStat113c(adapter.bridge.m, pMerc, 6, 0)).toBe(85248)
        expect(STATLIST_GetUnitStat113c(adapter.bridge.m, pMerc, 7, 0)).toBe(85248)
      })

      // 3. Dead mercenary (flags & 0x10000) + jf items
      runLockstepProbe('merc-dead', buildMercSaveBytes(true), (oracleRows, adapter) => {
        const f3 = oracleRows.get(3)!
        const dllMerc = (f3.t1 ?? []).find((r) => r[0] === 1 && r[1] === 271)
        expect(dllMerc, 'real DLL F3 must contain dead merc id=1 class=271').toBeDefined()
        expect(dllMerc![2]).toBe(12) // MONMODE_DEAD
        expect(dllMerc![3]).toBe(0)
        expect(dllMerc![4]).toBe(0)
        expect(dllMerc![7]).toBe(-1) // pRoom == NULL
        const pMerc = SUNIT_GetServerUnit113c(adapter.bridge.m, adapter.bridge.pGame, 1, 1) >>> 0
        expect(pMerc).not.toBe(0)
        expect(adapter.bridge.m.get(pMerc, D2UnitStrc.dwAnimMode)).toBe(12)
        expect(UNITS_GetRoom113c(adapter.bridge.m, pMerc)).toBe(0)
      })

      // 4. Necromancer Iron Golem (kf)
      runLockstepProbe('iron-golem', buildIronGolemSaveBytes(false), (oracleRows, adapter) => {
        const f3 = oracleRows.get(3)!
        const dllGolem = (f3.t1 ?? []).find((r) => r[0] === 1 && r[1] === 291)
        expect(dllGolem, 'real DLL F3 must contain Iron Golem id=1 class=291').toBeDefined()
        const pGolem = SUNIT_GetServerUnit113c(adapter.bridge.m, adapter.bridge.pGame, 1, 1) >>> 0
        expect(pGolem).not.toBe(0)
        expect(adapter.bridge.m.get(pGolem, D2UnitStrc.dwClassId)).toBe(291)
        expect(STATLIST_GetStatListFromUnitAndState113c(adapter.bridge.m, pGolem, 36)).not.toBe(0)
        const dllGolemItem = (f3.t4 ?? []).find((r) => r[0] === 8 && r[1] === 25)
        expect(dllGolemItem, 'real DLL F3 must contain golem item id=8 class=25 (ssd)').toBeDefined()
        expect(dllGolemItem![2]).toBe(1) // equipped mode
      })
    },
    240_000,
  )
})
