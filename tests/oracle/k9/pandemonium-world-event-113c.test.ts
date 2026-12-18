/**
 * [#2106] [K9-12] Hell Pandemonium Event (L133..L136, 6 Uber Bosses, Hellfire Torch)
 * & World Event (SoJ counter, S2C 0x5A 0x11/0x12, 333:diabloclone, Annihilus).
 *
 * Covers:
 *  - Layer 1/2: Live shipped 1.13c client-DLL TS kernel verification (compiled levels.bin &
 *    monstats.bin duplicate `cr_lancer8`, stripped stub neutrality, 0x6FCC24C0 red portals +
 *    Act-equality assert 0xE5C + 0x6FC8D0F0 traversal + 0x6FCCF450 L136 TP block, 0x6FD01430
 *    preset suppression & pGame+0x1DE4, 0x6FD0EF10 all 31/31 classes + UMods + 704 Conviction
 *    slvl=20, 0x6FC45E60 -> 0x6FD0AA30 -> 0x6FCF2380 Torch #400 + Hydra 10/10 + std×nClients,
 *    0x6FC95680 organ & ROP (H) Annihilus #381 TC drops, and real-DLL-authored k9-uber-*.d2s saves).
 *  - Layer 3: Strictly opt-in Battle.net Event ruleset (`enableBattleNetEvents === true`, default
 *    `false`): keyset/organ cube portals, preset-anchor boss spawn planner, Uber Prime Evil AI
 *    (704/705/709), and World Event SoJ -> S2C 0x5A 0x11/0x12 -> one-shot SuperUnique->333.
 *
 * Ground truth: `kb/quests/d2game-pandemonium-and-world-event-113c.md`.
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { formatEventPacket0x5A } from '../../../src/common/chat/chat-113c.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../../src/server/common/dungeon.ts'
import { DATATBLS_GetUniqueItemsTxtRecordInline113c } from '../../../src/server/common/inline-helpers.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
} from '../../../src/server/common/inventory.ts'
import {
  ITEMS_GetBaseCode113c,
  ITEMS_GetItemCell113c,
  ITEMS_GetItemQuality113c,
  ITEMS_SetInvPage113c,
} from '../../../src/server/common/items.ts'
import { DATATBLS_GetItemsTxtRecordMemPort113c } from '../../../src/server/common/k0-d2common-memports.ts'
import {
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_GetSkillLevel113c,
} from '../../../src/server/common/skills.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/server/common/unit.ts'
import {
  PLRTRADE_TradeButtonNoopAction2_113c,
  PLRTRADE_TradeButtonNoopAction3_113c,
} from '../../../src/server/game/k2-combat-core-w1-113c.ts'
import { SKILLS_CastTriggeredSkillCore113c } from '../../../src/server/game/k2-gap-itemdef-113c.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyStunEffect113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONSTER_DropTreasureOnDeath_6FC95680_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import { OBJ_OperateFn_TownAndPermanentPortal_6FC8D0F0_113c } from '../../../src/server/game/k2-w11b1-113c.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../../src/server/game/k2-w12b1-113c.ts'
import { SUNIT_EnsurePortalDestRoomPopulatedAndGetOwner_6FD01570_113c } from '../../../src/server/game/k2-w5b7-113c.ts'
import { QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c } from '../../../src/server/game/k2-w6b6-113c.ts'
import { MONSTER_OnDeathBossSpecialEffect_6FC45E60_113c } from '../../../src/server/game/k2-w7b1-113c.ts'
import { PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c } from '../../../src/server/game/k2-w7b3-113c.ts'
import { SKILLS_SrvDo_BookOrScrollOfTownPortal_6FCCF450_113c } from '../../../src/server/game/k2-w8b2-113c.ts'
import { MONSTER_Create113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { DATATBLS_GetLevelsTxtRecord113c } from '../../../src/server/tables/lvl-tbls-113c.ts'
import { decode0x5AEventMessage } from '../../../src/netproto/d2gs/s2c/chat.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type ItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import {
  ALL_UBER_AND_DCLONE_CLASS_IDS_113C,
  BattleNetEventsController113c,
  COMPILED_PANDEMONIUM_LEVEL_POOLS_113C,
  MAX_ORACLE_SPAWN_MONSTERS_113C,
  MAX_ORACLE_SPAWN_PORTALS_113C,
  PGAME_OFFSETS_PANDEMONIUM_113C,
  UBER_AI_CONSTANTS_113C,
  UBER_BAAL_SUMMON_POOL_113C,
  UBER_MEPHISTO_SUMMON_POOL_113C,
  UBER_SKILLS_AND_STATES_113C,
  WORLD_EVENT_CONSTANTS_113C,
  computeL134DurielAnchorIndex113c,
  countUberPrimeEvilsAndMinions113c,
  createPandemoniumAnchorTracker113c,
  createPandemoniumPortalState113c,
  createSeedRoller113c,
  createWorldEventState113c,
  decideUberPrimeEvilAiAction113c,
  encodeWorldEventS2c0x5A113c,
  evaluatePandemoniumCubeTransmute113c,
  getUberDiabloCombatWeights113c,
  isStoneOfJordanItem113c,
  planPandemoniumPresetBossSpawns113c,
  readPandemoniumPortalFlagsFromGameMem113c,
  readUberTristramKillState113c,
  recordSojSale113c,
  resolveSuperUniqueSpawnClassId113c,
  selectUberBaalCurseSkillId113c,
  shouldDespawnUberMinions113c,
  type PandemoniumGameMemory113c,
} from '../../../src/server-host/pandemonium-world-event-113c.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { validatePrereqSaveItemSpec } from '../../../tools/oracle/build-prereq-save.ts'
import { buildOracleScenarioJson } from '../../../tools/oracle/import-play-recording.ts'
import {
  REQUIRED_PANDEMONIUM_RECORDING_NAMES_113C,
  checkPandemoniumWorldEventGate,
  computePandemoniumWorldEventCoverage,
  extractTraceEvidence,
} from '../../../tools/oracle/report-parity-metrics.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function makeFakeGameMem(): PandemoniumGameMemory113c & { readonly store: Map<number, number> } {
  const store = new Map<number, number>()
  return {
    store,
    u32(addr: number): number {
      return (store.get(addr >>> 0) ?? 0) >>> 0
    },
    setU32(addr: number, value: number): void {
      store.set(addr >>> 0, value >>> 0)
    },
  }
}

function makeSequenceRoller(values: readonly number[]) {
  let cursor = 0
  return (max: number): number => {
    const v = values[cursor % values.length] ?? 0
    cursor++
    return ((v % max) + max) % max
  }
}

function readFourCc(dw: number): string {
  return String.fromCharCode(dw & 0xff, (dw >> 8) & 0xff, (dw >> 16) & 0xff, (dw >> 24) & 0xff).trim()
}

function readCString(u8: (addr: number) => number, addr: number, maxLen: number): string {
  let out = ''
  for (let i = 0; i < maxLen; i++) {
    const b = u8((addr + i) >>> 0)
    if (b === 0) break
    out += String.fromCharCode(b)
  }
  return out
}

// ─── Layer 1 / Layer 2: Live Shipped 1.13c Kernel Parity & Real-DLL Saves ───

describe('[#2106] Layer 1/2 — 1.13c Pandemonium & World Event live kernel & saves', () => {
  let tables: ItemDataTables
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let keysetSave: Uint8Array
  let organSave: Uint8Array
  let dcloneSave: Uint8Array

  beforeAll(async () => {
    tables = getDefault113cItemDataTables()
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    keysetSave = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s')),
    )
    organSave = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s')),
    )
    dcloneSave = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s')),
    )
  }, 60_000)

  it('validates all 3 real-DLL-authored Hell prerequisite saves (checksum, items, SoJ #122, difficulty=2 boot)', () => {
    const keyParsed = readD2sSave113c(keysetSave, tables)
    const orgParsed = readD2sSave113c(organSave, tables)
    const dcParsed = readD2sSave113c(dcloneSave, tables)

    for (const [label, raw, parsed, expectedAct] of [
      ['keysets', keysetSave, keyParsed, 4],
      ['organs', organSave, orgParsed, 4],
      ['dclone', dcloneSave, dcParsed, 0],
    ] as const) {
      expect(verifyD2sChecksum(raw), `${label} checksum`).toBe(true)
      expect(parsed.classId, `${label} Paladin`).toBe(3)
      expect(parsed.level, `${label} level 95`).toBe(95)
      expect(parsed.progression, `${label} Hell cleared prog=15`).toBe(15)
      expect(parsed.statusFlags, `${label} LoD SC 0x20`).toBe(0x20)
      expect(parsed.activeDifficulty, `${label} Hell diff=2`).toBe(2)
      expect(parsed.activeAct, `${label} act`).toBe(expectedAct)

      const equipped = new Map(
        parsed.items.filter((it) => it.location === 1).map((it) => [it.bodyLoc, it]),
      )
      expect(equipped.get(4)?.code.trim(), `${label} Astreon's 7ws`).toBe('7ws')
      expect(equipped.get(4)?.quality).toBe(7)
      expect(equipped.get(5)?.code.trim(), `${label} HoZ pa9`).toBe('pa9')
      expect(equipped.get(8)?.code.trim(), `${label} TGods zhb`).toBe('zhb')
      expect(equipped.get(9)?.code.trim(), `${label} Goblin Toe tbt`).toBe('tbt')
      expect(equipped.get(10)?.code.trim(), `${label} Dracul's uvg`).toBe('uvg')
      expect(equipped.get(3)?.code.trim(), `${label} Duriel's xrs`).toBe('xrs')
      expect(equipped.get(1)?.code.trim(), `${label} Kira's ci2`).toBe('ci2')
      expect(equipped.get(1)?.quality, `${label} Unique helm`).toBe(7)
      expect(equipped.get(1)?.uniqueItemId).toBe(357)
      expect(equipped.get(4)?.uniqueItemId).toBe(380)
      expect(equipped.get(8)?.uniqueItemId).toBe(246)
    }

    const invCodes = (p: ReturnType<typeof readD2sSave113c>) =>
      new Set(p.items.filter((it) => it.location === 0).map((it) => it.code.trim()))
    for (const c of ['box', 'pk1', 'pk2', 'pk3', 'tbk', 'ibk', 'rvl']) {
      expect(invCodes(keyParsed).has(c), `keysets has ${c}`).toBe(true)
    }
    for (const c of ['box', 'dhn', 'bey', 'mbr', 'tbk', 'ibk', 'rvl']) {
      expect(invCodes(orgParsed).has(c), `organs has ${c}`).toBe(true)
    }
    const soj = dcParsed.items.find((it) => it.location === 0 && isStoneOfJordanItem113c(it))
    expect(soj, 'dclone save carries Unique #122 Stone of Jordan').toBeDefined()
    const sojStatMap = new Map((soj?.stats ?? []).map((s) => [s.statId, s.value]))
    expect(sojStatMap.get(9)).toBe(20 << 8) // +20 max mana (ValShift=8)
    expect(sojStatMap.get(77)).toBe(25) // +25% max mana
    expect(sojStatMap.get(50)).toBe(1) // +1 min lightning dmg
    expect(sojStatMap.get(51)).toBe(12) // +12 max lightning dmg
    expect(sojStatMap.get(127)).toBe(1) // +1 all skills

    // Boot Act 1 dclone save at difficulty=2 cleanly (L1 Rogue Encampment)
    const dcAdapter = new LocalKernelD2gsAdapter113c({
      charName: dcParsed.name,
      d2s: dcloneSave,
      difficulty: 2,
      mapSeed: 12345,
      playersX: 1,
      resolveAreaBootstrap,
      tables,
    })
    dcAdapter.bridge.stepFrame()
    const dcLvl = DUNGEON_GetLevelIdFromRoom113c(
      dcAdapter.bridge.m,
      UNITS_GetRoom113c(dcAdapter.bridge.m, dcAdapter.handle.getPlayerPtr()) >>> 0,
    )
    expect(dcLvl).toBe(1)
    expect(STATLIST_GetUnitStat113c(dcAdapter.bridge.m, dcAdapter.handle.getPlayerPtr(), 7, 0) >> 8).toBeGreaterThan(
      1250,
    )
  }, 60_000)

  it('verifies compiled levels.bin / monstats.bin cr_lancer8 shift, stripped stubs, portals, 31/31 spawns, Torch/Std, and TC drops', () => {
    const parsed = readD2sSave113c(keysetSave, tables)
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: parsed.name,
      d2s: keysetSave,
      difficulty: 2,
      mapSeed: 1, // verified: L135 rolls [713, 723, 714], L134 skip index = (1 % 3) + 3 = 4
      playersX: 1,
      resolveAreaBootstrap,
      tables,
    })
    adapter.bridge.stepFrame()
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const pRoom109 = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(DUNGEON_GetLevelIdFromRoom113c(m, pRoom109)).toBe(109)

    // 1) Stripped client-DLL stubs & table neutrality
    expect([0, 1, 2, 3].map((i) => m.u32((0x6fd1a5e8 + i * 4) >>> 0) >>> 0)).toEqual([
      0, 0x6fc92210, 0x6fc90180, 0x6fc90170,
    ])
    expect(PLRTRADE_TradeButtonNoopAction2_113c(m, pGame, pPlayer)).toBe(0)
    expect(PLRTRADE_TradeButtonNoopAction3_113c(m, pGame, pPlayer)).toBe(0)

    const readAiRow = (idx: number) => {
      const a = (0x6fd2e788 + idx * 16) >>> 0
      return {
        flag: m.u32(a),
        init: m.u32(a + 4) >>> 0,
        think: m.u32(a + 8) >>> 0,
        idle: m.u32(a + 12) >>> 0,
      }
    }
    expect(readAiRow(144)).toEqual({ flag: 1, init: 0, think: 0x6fc9e640, idle: 0 })
    expect(readAiRow(145)).toEqual({ flag: 1, init: 0, think: 0x6fcd6c80, idle: 0x6fcd78a0 })
    expect(readAiRow(146)).toEqual({ flag: 1, init: 0, think: 0x6fc9b4e0, idle: 0 })
    expect(readAiRow(147)).toEqual({ flag: 1, init: 0, think: 0x6fcc39d0, idle: 0x6fcc59b0 })

    // pGame+0x1DD4..0x1DF0 zero-initialized
    for (const off of [0x1dd4, 0x1dd8, 0x1ddc, 0x1de0, 0x1de4, 0x1de8, 0x1dec, 0x1df0]) {
      expect(m.u32((pGame + off) >>> 0), `pGame+0x${off.toString(16)} init 0`).toBe(0)
    }

    // 2) Compiled monstats.bin duplicate cr_lancer8 shift & levels.bin pools & UniqueItems #122/#381/#400
    const pTables = m.u32(m.u32(0x6fd1829c)) >>> 0
    const pMs = m.u32((pTables + 0xa78) >>> 0) >>> 0
    expect(m.u32((pTables + 0xa80) >>> 0)).toBe(734)
    expect(m.u16((pMs + 617 * 0x1a8) >>> 0)).toBe(617)
    expect(m.u16((pMs + 723 * 0x1a8) >>> 0)).toBe(617) // duplicate "cr_lancer8"
    expect(m.u16((pMs + 724 * 0x1a8) >>> 0)).toBe(723) // shifted "overseer6"
    expect(m.u16((pMs + 733 * 0x1a8) >>> 0)).toBe(732) // shifted "willowisp8"

    for (const lid of [133, 134, 135, 136] as const) {
      const pLvl = DATATBLS_GetLevelsTxtRecord113c(m, lid) >>> 0
      const nmon: number[] = []
      for (let i = 0; i < 10; i++) {
        const v = m.u16((pLvl + 0x68 + i * 2) >>> 0)
        if (v !== 0xffff && v !== 0) nmon.push(v)
      }
      expect(nmon, `levels.bin L${lid} nmon`).toEqual([...COMPILED_PANDEMONIUM_LEVEL_POOLS_113C[lid]])
    }
    // Live MONREG roll for seed=1 in L135 organically includes row 723 (cr_lancer8 via overseer6 token)
    const pReg135 = m.u32((pGame + 0xf0 + 135 * 4) >>> 0) >>> 0
    const reg135Count = m.u8((pReg135 + 0x10) >>> 0)
    const reg135Ids = Array.from({ length: reg135Count }, (_, k) =>
      m.u16((pReg135 + 0x14 + k * 0x34) >>> 0),
    )
    expect(reg135Ids).toContain(723)
    expect(reg135Ids).not.toContain(724)

    for (const [uid, expectedName, expectedCode] of [
      [122, 'The Stone of Jordan', 'rin'],
      [381, 'Annihilus', 'cm1'],
      [400, 'Hellfire Torch', 'cm2'],
    ] as const) {
      const rec = DATATBLS_GetUniqueItemsTxtRecordInline113c(m, uid) >>> 0
      expect(readCString((a) => m.u8(a), rec + 2, 32)).toBe(expectedName)
      expect(readFourCc(m.u32((rec + 0x28) >>> 0))).toBe(expectedCode)
    }

    // 3) 0x6FCC24C0 portal spawning: reject blue TP (0x3B) in town, assert 0xE5C cross-act, open L133..L136
    const pPath = m.u32((pPlayer + 0x2c) >>> 0) >>> 0
    const pX = m.u16((pPath + 0x02) >>> 0)
    const pY = m.u16((pPath + 0x06) >>> 0)
    const pScratch = m.alloc(0x200)

    expect(
      PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c(m, pPlayer, pGame, pRoom109, pX, pY, 136, 0, 0x3b, 0),
    ).toBe(0)
    expect(() =>
      PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c(m, pPlayer, pGame, pRoom109, pX, pY, 39, 0, 0x3c, 0),
    ).toThrow(/3676|0xe5c/i)

    const srcPortals = new Map<number, number>()
    const destRooms = new Map<number, { readonly pRoom: number; readonly x: number; readonly y: number }>()
    for (const dest of [133, 134, 135, 136] as const) {
      m.setU32(pScratch, 0)
      const ok = PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c(
        m,
        pPlayer,
        pGame,
        pRoom109,
        pX + (dest - 134) * 3,
        pY + 2,
        dest,
        pScratch,
        0x3c,
        0,
      )
      expect(ok, `spawn portal L109->L${dest}`).toBe(1)
      const pSrc = m.u32(pScratch) >>> 0
      expect(pSrc).toBeGreaterThan(0)
      srcPortals.set(dest, pSrc)
      const pDest = SUNIT_EnsurePortalDestRoomPopulatedAndGetOwner_6FD01570_113c(m, pGame, pSrc) >>> 0
      expect(pDest, `linked dest portal in L${dest}`).toBeGreaterThan(0)
      const pDestRoom = UNITS_GetRoom113c(m, pDest) >>> 0
      expect(DUNGEON_GetLevelIdFromRoom113c(m, pDestRoom)).toBe(dest)
      const pDestPath = m.u32((pDest + 0x2c) >>> 0) >>> 0
      destRooms.set(dest, {
        pRoom: pDestRoom,
        x: m.u32((pDestPath + 0x0c) >>> 0),
        y: m.u32((pDestPath + 0x10) >>> 0),
      })
    }

    // 4) 0x6FD01430 ROOM_SpawnPresetUnits suppression: L134 increments pGame+0x1DE4 & L136 has 0 monsters + no 0x1A/0x10C/0x10D
    expect(m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.L134_OBJECT_COUNTER) >>> 0)).toBeGreaterThan(0)
    const l136Mons: number[] = []
    const l136Objs: number[] = []
    const l134Objs: number[] = []
    for (let h = 0; h < 128; h++) {
      let pm = m.u32((pGame + 0x1320 + h * 4) >>> 0) >>> 0
      while (pm) {
        const r = UNITS_GetRoom113c(m, pm) >>> 0
        if (r && DUNGEON_GetLevelIdFromRoom113c(m, r) === 136) l136Mons.push(m.u32(pm + 4))
        pm = m.u32((pm + 0xe4) >>> 0) >>> 0
      }
      let po = m.u32((pGame + 0x1520 + h * 4) >>> 0) >>> 0
      while (po) {
        const r = UNITS_GetRoom113c(m, po) >>> 0
        const lid = r ? DUNGEON_GetLevelIdFromRoom113c(m, r) : -1
        if (lid === 136) l136Objs.push(m.u32(po + 4))
        if (lid === 134) l134Objs.push(m.u32(po + 4))
        po = m.u32((po + 0xe4) >>> 0) >>> 0
      }
    }
    expect(l136Mons).toEqual([])
    expect(l136Objs).not.toContain(0x1a)
    expect(l136Objs).not.toContain(0x10c)
    expect(l136Objs).not.toContain(0x10d)
    expect(l134Objs).not.toContain(0x192)

    // 5) 0x6FD0EF10 MONSTER_Create: nMaxRadius=0 returns NULL; all 31/31 classes spawn cleanly with exact UMods
    const r136 = destRooms.get(136)!
    const pArgs = (pScratch + 0x40) >>> 0
    const spawnMon = (cid: number, maxRadius = 8): number => {
      for (let o = 0; o < 0x28; o += 4) m.setU32((pArgs + o) >>> 0, 0)
      m.setU32((pArgs + 0x00) >>> 0, pGame)
      m.setU32((pArgs + 0x04) >>> 0, r136.pRoom)
      m.setU32((pArgs + 0x0c) >>> 0, cid)
      m.setU32((pArgs + 0x10) >>> 0, 1)
      m.setU32((pArgs + 0x18) >>> 0, r136.x)
      m.setU32((pArgs + 0x1c) >>> 0, r136.y)
      m.setU32((pArgs + 0x20) >>> 0, maxRadius | 0)
      m.setU16((pArgs + 0x24) >>> 0, 0x40)
      return MONSTER_Create113c(m, pArgs) >>> 0
    }
    expect(spawnMon(704, 0), 'nMaxRadius=0 must fail per 0x6FD0F060..0x6FD0F0C3').toBe(0)

    const spawned = new Map<number, number>()
    for (const cid of ALL_UBER_AND_DCLONE_CLASS_IDS_113C) {
      const pu = spawnMon(cid, 8)
      expect(pu, `MONSTER_Create(${cid})`).toBeGreaterThan(0)
      spawned.set(cid, pu)
    }
    expect(spawned.size).toBe(31)

    const readUmods = (pUnit: number): number[] => {
      const pmd = m.u32((pUnit + 0x14) >>> 0) >>> 0
      const out: number[] = []
      for (let i = 0; i < 9; i++) {
        const v = m.u8((pmd + 0x1c + i) >>> 0)
        if (v !== 0) out.push(v)
      }
      return out
    }
    const expectedBossUmods: Readonly<Record<number, readonly number[]>> = {
      333: [22],
      704: [22, 30, 17, 8, 6],
      705: [22, 8, 6],
      706: [6, 18],
      707: [23, 6, 29],
      708: [11, 22, 6, 18],
      709: [22, 18, 8, 6],
    }
    for (const [cidStr, umods] of Object.entries(expectedBossUmods)) {
      const cid = Number(cidStr)
      const pu = spawned.get(cid)!
      expect(STATLIST_GetUnitStat113c(m, pu, 12, 0), `class ${cid} mlvl`).toBe(110)
      const maxHp = STATLIST_GetUnitStat113c(m, pu, 7, 0) >>> 8
      if (cid === 333) {
        expect(maxHp).toBe(642700)
      } else {
        expect(maxHp).toBeGreaterThanOrEqual(650000)
        expect(maxHp).toBeLessThanOrEqual(660000)
      }
      expect(readUmods(pu), `class ${cid} UMods`).toEqual([...umods])
    }

    // UberMephisto (704) MonUMod #30 forces Conviction (123) slvl=20 on right skill
    const p704 = spawned.get(704)!
    const pConv = SKILLS_GetSkillById113c(m, p704, 123, -1) >>> 0
    expect(pConv).toBeGreaterThan(0)
    expect(SKILLS_GetSkillLevel113c(m, p704, pConv, 1)).toBe(20)
    const pSkList704 = m.u32((p704 + 0xa8) >>> 0) >>> 0
    const pRight704 = m.u32((pSkList704 + 0x0c) >>> 0) >>> 0
    expect(SKILLS_GetSkillIdFromSkill113c(m, pRight704, 0, 0)).toBe(123)

    // 6) 0x6FC45E60 -> 0x6FD0AA30 -> 0x6FCF2380 Hellfire Torch #400 + Hydra 10/10 + std × nClients
    const listGroundItems = () => {
      const out: Array<{
        readonly id: number
        readonly code: string
        readonly quality: number
        readonly ilvl: number
        readonly fileIndex: number
        readonly pUnit: number
      }> = []
      for (let h = 0; h < 128; h++) {
        let p = m.u32((pGame + 0x1720 + h * 4) >>> 0) >>> 0
        while (p) {
          const mode = m.u32((p + 0x10) >>> 0)
          if (m.u32(p) === 4 && (mode === 3 || mode === 5)) {
            const cls = m.u32((p + 0x04) >>> 0)
            const pid = m.u32((p + 0x14) >>> 0) >>> 0
            const rec = DATATBLS_GetItemsTxtRecordMemPort113c(m, cls) >>> 0
            const code = rec ? readFourCc(m.u32((rec + 0x80) >>> 0)) : ''
            out.push({
              id: m.u32((p + 0x0c) >>> 0),
              code,
              quality: m.u32(pid),
              fileIndex: ITEMS_GetItemCell113c(m, p) | 0, // D2Common:0x6FD72640 (D2ItemDataStrc+0x28 dwFileIndex)
              ilvl: m.u32((pid + 0x2c) >>> 0),
              pUnit: p,
            })
          }
          p = m.u32((p + 0xe4) >>> 0) >>> 0
        }
      }
      return out
    }

    // Invalid classId -> assert 0xE6 (230)
    expect(() =>
      QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c(m, pGame, spawned.get(706)!),
    ).toThrow(/230|0xe6/i)

    // Verify pGame+0x8C (nClients) is natively maintained as 1 on single-client attach (no manual patch!).
    expect(m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.NUM_CLIENTS) >>> 0)).toBe(1)
    const beforeTorchIds = new Set(listGroundItems().map((x) => x.id))
    const p705 = spawned.get(705)!
    const p709 = spawned.get(709)!

    // First two kills set +0x1DF0 and +0x1DEC without dropping anything
    m.setU32((p704 + 0x10) >>> 0, 0)
    MONSTER_OnDeathBossSpecialEffect_6FC45E60_113c(m, pGame, p704, 0, 0)
    expect(readUberTristramKillState113c(m, pGame)).toEqual({
      killedMephisto: true,
      killedDiablo: false,
      killedBaal: false,
      allDead: false,
    })
    m.setU32((p705 + 0x10) >>> 0, 0)
    MONSTER_OnDeathBossSpecialEffect_6FC45E60_113c(m, pGame, p705, 0, 0)
    expect(listGroundItems().filter((x) => !beforeTorchIds.has(x.id))).toHaveLength(0)

    // Third kill (709) triggers Torch #400 (recharged 10/10 Lv30 Hydra) + 1× Standard of Heroes
    m.setU32((p709 + 0x10) >>> 0, 0)
    MONSTER_OnDeathBossSpecialEffect_6FC45E60_113c(m, pGame, p709, 0, 0)
    const killState = readUberTristramKillState113c(m, pGame)
    expect(killState.allDead).toBe(true)
    expect(shouldDespawnUberMinions113c(killState)).toBe(true)

    const uberDrops = listGroundItems().filter((x) => !beforeTorchIds.has(x.id))
    const torch = uberDrops.find((x) => x.code === 'cm2')
    const stds = uberDrops.filter((x) => x.code === 'std')
    expect(torch, 'Hellfire Torch dropped').toBeDefined()
    expect(torch!.quality).toBe(7)
    expect(torch!.fileIndex).toBe(400)
    expect(torch!.ilvl).toBe(110)
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 89, 0)).toBe(8) // +8 light radius
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 0, 0)).toBeGreaterThanOrEqual(10)
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 0, 0)).toBeLessThanOrEqual(20)
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 39, 0)).toBeGreaterThanOrEqual(10)
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 39, 0)).toBeLessThanOrEqual(20)
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 198, (197 << 6) | 10)).toBe(5) // 5% Lv10 DiabWall
    expect(STATLIST_GetUnitStat113c(m, torch!.pUnit, 204, (62 << 6) | 30)).toBe((10 << 8) | 10) // 10/10 Lv30 Hydra!
    const classSkills = Array.from({ length: 7 }, (_, c) => STATLIST_GetUnitStat113c(m, torch!.pUnit, 83, c)).filter(
      (v) => v > 0,
    )
    expect(classSkills).toEqual([3])
    expect(stds).toHaveLength(1)
    expect(stds[0]!.ilvl).toBe(110)
    expect(stds[0]!.quality).toBe(7)

    // Verify Standard of Heroes scales directly with pGame+0x8C (nClients = 3 -> 3× std)
    const beforeMpIds = new Set(listGroundItems().map((x) => x.id))
    m.setU32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.NUM_CLIENTS) >>> 0, 3)
    QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c(m, pGame, p709)
    expect(listGroundItems().filter((x) => !beforeMpIds.has(x.id) && x.code === 'std')).toHaveLength(3)

    // 7) 0x6FC95680 TC drops: 707->dhn, 708->bey, 706->mbr, 333->ROP (H) Annihilus #381
    for (const [cid, expectedCode] of [
      [707, 'dhn'],
      [708, 'bey'],
      [706, 'mbr'],
    ] as const) {
      const pre = new Set(listGroundItems().map((x) => x.id))
      MONSTER_DropTreasureOnDeath_6FC95680_113c(m, pGame, spawned.get(cid)!, pPlayer, 0)
      const dropped = listGroundItems().filter((x) => !pre.has(x.id))
      expect(dropped.some((x) => x.code === expectedCode), `class ${cid} drops ${expectedCode}`).toBe(true)
    }
    const preAnni = new Set(listGroundItems().map((x) => x.id))
    MONSTER_DropTreasureOnDeath_6FC95680_113c(m, pGame, spawned.get(333)!, pPlayer, 0)
    const anni = listGroundItems().find((x) => !preAnni.has(x.id) && x.code === 'cm1')
    expect(anni, '333 drops Annihilus cm1').toBeDefined()
    expect(anni!.quality).toBe(7)
    expect(anni!.fileIndex).toBe(381)
    expect(anni!.ilvl).toBe(110)
    expect(STATLIST_GetUnitStat113c(m, anni!.pUnit, 127, 0)).toBe(1) // +1 allskills
    expect(STATLIST_GetUnitStat113c(m, anni!.pUnit, 0, 0)).toBeGreaterThanOrEqual(10)
    expect(STATLIST_GetUnitStat113c(m, anni!.pUnit, 39, 0)).toBeGreaterThanOrEqual(10)
    expect(STATLIST_GetUnitStat113c(m, anni!.pUnit, 85, 0)).toBeGreaterThanOrEqual(5)
    expect(STATLIST_GetUnitStat113c(m, anni!.pUnit, 85, 0)).toBeLessThanOrEqual(10)

    // 8) 0x6FC8D0F0 portal traversal L109 -> L136 & 0x6FCCF450 Town Portal blocked in L136
    const pOpArg = (pScratch + 0x80) >>> 0
    m.setU32((pOpArg + 0x00) >>> 0, pGame)
    m.setU32((pOpArg + 0x04) >>> 0, srcPortals.get(136)!)
    m.setU32((pOpArg + 0x08) >>> 0, pPlayer)
    m.setU32((pOpArg + 0x0c) >>> 0, 1)
    m.setU32((pOpArg + 0x10) >>> 0, 60)
    OBJ_OperateFn_TownAndPermanentPortal_6FC8D0F0_113c(m, pOpArg)
    expect(DUNGEON_GetLevelIdFromRoom113c(m, UNITS_GetRoom113c(m, pPlayer) >>> 0)).toBe(136)
    expect(SKILLS_SrvDo_BookOrScrollOfTownPortal_6FCCF450_113c(m, pGame, pPlayer, 0)).toBe(0)
  }, 60_000)

  it('validates prereq save builder uniqueItemId & stats extensions strictly', () => {
    const valid = validatePrereqSaveItemSpec({
      code: 'rin',
      quality: 7,
      ilvl: 85,
      uniqueItemId: 122,
      stats: [
        [9, 5120],
        [50, 1, 0],
        [51, 12],
      ],
    })
    expect(valid.uniqueItemId).toBe(122)
    expect(valid.stats).toHaveLength(3)
    expect(() => validatePrereqSaveItemSpec({ code: 'rin', quality: 2, uniqueItemId: 122 })).toThrow(/quality=7/)
    expect(() =>
      validatePrereqSaveItemSpec({ code: 'rin', bodyLoc: 6, quality: 7, uniqueItemId: 122 }),
    ).toThrow(/bodyLoc/)
    expect(() => validatePrereqSaveItemSpec({ code: 'rin', quality: 7, uniqueItemId: 5000 })).toThrow(/0..4095/)
    expect(() => validatePrereqSaveItemSpec({ code: 'rin', stats: [[511, 1]] })).toThrow(/0..510/)
  })
})

// ─── Layer 3: Strictly Opt-In Battle.net Event Ruleset ───────────────────────

describe('[#2106] Layer 3 — Opt-in Battle.net Pandemonium & World Event ruleset', () => {
  const keyset = [
    { id: 1, code: 'pk1' },
    { id: 2, code: 'pk2 ' },
    { id: 3, code: 'pk3' },
  ]
  const organs = [
    { id: 10, code: 'dhn' },
    { id: 11, code: 'bey' },
    { id: 12, code: 'mbr' },
  ]

  it('is strictly disabled by default and leaves cube, anchors, AI, SoJ, and SuperUniques untouched', () => {
    const ctrl = new BattleNetEventsController113c({ difficulty: 2, gameInitSeed: 12345 })
    const mem = makeFakeGameMem()
    const pGame = 0x40000000

    expect(ctrl.enabled).toBe(false)
    expect(ctrl.tryCubeTransmute(109, keyset, mem, pGame)).toEqual({ ok: false, reason: 'events_disabled' })
    expect(ctrl.tryCubeTransmute(109, organs, mem, pGame)).toEqual({ ok: false, reason: 'events_disabled' })
    expect(readPandemoniumPortalFlagsFromGameMem113c(mem, pGame)).toEqual({
      openedL133: false,
      openedL134: false,
      openedL135: false,
      openedL136: false,
    })

    // Preset suppression still mirrors 0x6FD01430, but emits ZERO boss spawns
    expect(ctrl.onPresetUnit(133, { unitType: 2, classId: 0x18d, x: 50, y: 60 })).toEqual({
      suppressPreset: true,
      bossSpawns: [],
    })
    expect(ctrl.onPresetUnit(136, { unitType: 2, classId: 0x1a, x: 100, y: 100 })).toEqual({
      suppressPreset: true,
      bossSpawns: [],
    })

    // AI returns noop (ret 4)
    expect(
      ctrl.decidePrimeEvilAi({
        classId: 704,
        x: 10,
        y: 10,
        targetX: 15,
        targetY: 15,
        targetMaxLife: 1000,
        targetMaxMana: 200,
        inMeleeRange: false,
        hasLineOfSight: true,
        currentFrame: 100,
        hasSelfBuffOrAura: false,
        nearbyMonsters: [],
      }),
    ).toEqual({ kind: 'noop' })

    // SoJ sale & SuperUnique replacement no-op
    const sale = ctrl.onItemSoldToMerchant({ code: 'rin', quality: 7, uniqueItemId: 122 }, mem, pGame)
    expect(sale).toEqual({ accepted: false, sojCount: 0, triggeredWalk: false, packets: [] })
    expect(mem.u32(pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT)).toBe(0)
    expect(ctrl.resolveSuperUniqueSpawn(19, 0)).toEqual({ replaced: false, classId: 19 })
  })

  it('opens 3 unique non-duplicate mini-Uber portals from keysets, refuses 4th, opens L136 from organs once, and enforces Hell L109', () => {
    const mem = makeFakeGameMem()
    const pGame = 0x40000000
    const state = createPandemoniumPortalState113c()
    const roll = createSeedRoller113c({ low: 42, high: 0x29a })

    // Reject Normal/NM, non-Harrogath, incomplete, duplicate, and extra items without mutating state
    expect(
      evaluatePandemoniumCubeTransmute113c({ enabled: true, difficulty: 0, levelId: 109, cubeItems: keyset, state, rollLimited: roll }),
    ).toEqual({ ok: false, reason: 'requires_hell_difficulty', recipe: 'keyset' })
    expect(
      evaluatePandemoniumCubeTransmute113c({ enabled: true, difficulty: 1, levelId: 109, cubeItems: organs, state, rollLimited: roll }),
    ).toEqual({ ok: false, reason: 'requires_hell_difficulty', recipe: 'organs' })
    expect(
      evaluatePandemoniumCubeTransmute113c({ enabled: true, difficulty: 2, levelId: 1, cubeItems: keyset, state, rollLimited: roll }),
    ).toEqual({ ok: false, reason: 'requires_harrogath', recipe: 'keyset' })
    expect(
      evaluatePandemoniumCubeTransmute113c({ enabled: true, difficulty: 2, levelId: 109, cubeItems: keyset.slice(0, 2), state, rollLimited: roll }),
    ).toEqual({ ok: false, reason: 'not_pandemonium_recipe' })
    expect(
      evaluatePandemoniumCubeTransmute113c({
        enabled: true,
        difficulty: 2,
        levelId: 109,
        cubeItems: [...keyset, { id: 4, code: 'rvl' }],
        state,
        rollLimited: roll,
      }),
    ).toEqual({ ok: false, reason: 'not_pandemonium_recipe' })
    expect(
      evaluatePandemoniumCubeTransmute113c({
        enabled: true,
        difficulty: 2,
        levelId: 109,
        cubeItems: [
          { id: 1, code: 'pk1' },
          { id: 2, code: 'pk1' },
          { id: 3, code: 'pk2' },
        ],
        state,
        rollLimited: roll,
      }),
    ).toEqual({ ok: false, reason: 'not_pandemonium_recipe' })

    // 3 consecutive keysets in Hell L109 produce a permutation of {133, 134, 135}
    const opened: number[] = []
    for (let i = 0; i < 3; i++) {
      const r = evaluatePandemoniumCubeTransmute113c({
        enabled: true,
        difficulty: 2,
        levelId: 109,
        cubeItems: keyset,
        state,
        rollLimited: roll,
        memory: mem,
        pGame,
      })
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.recipe).toBe('keyset')
        expect(r.portalObjectClassId).toBe(0x3c)
        expect(r.consumedItemIds).toEqual([1, 2, 3])
        opened.push(r.destLevelId)
      }
    }
    expect([...opened].sort((a, b) => a - b)).toEqual([133, 134, 135])
    expect(readPandemoniumPortalFlagsFromGameMem113c(mem, pGame)).toEqual({
      openedL133: true,
      openedL134: true,
      openedL135: true,
      openedL136: false,
    })

    // 4th keyset refused
    expect(
      evaluatePandemoniumCubeTransmute113c({
        enabled: true,
        difficulty: 2,
        levelId: 109,
        cubeItems: keyset,
        state,
        rollLimited: roll,
      }),
    ).toEqual({ ok: false, reason: 'all_mini_uber_portals_open', recipe: 'keyset' })

    // Organ set opens L136 and refuses duplicate
    const org1 = evaluatePandemoniumCubeTransmute113c({
      enabled: true,
      difficulty: 2,
      levelId: 109,
      cubeItems: organs,
      state,
      rollLimited: roll,
      memory: mem,
      pGame,
    })
    expect(org1).toEqual({
      ok: true,
      recipe: 'organs',
      destLevelId: 136,
      portalObjectClassId: 0x3c,
      gameFlagOffset: PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136,
      consumedItemIds: [10, 11, 12],
    })
    expect(mem.u32(pGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136)).toBe(1)
    expect(
      evaluatePandemoniumCubeTransmute113c({
        enabled: true,
        difficulty: 2,
        levelId: 109,
        cubeItems: organs,
        state,
        rollLimited: roll,
      }),
    ).toEqual({ ok: false, reason: 'uber_tristram_portal_already_open', recipe: 'organs' })
  })

  it('plans one-shot Uber Boss spawns at L133/L134/L135/L136 anchors matching 0x6FD01430 (all seed % 3)', () => {
    // L133 sparklychest 0x18D -> 707 (once)
    const t133 = createPandemoniumAnchorTracker113c()
    const p133 = planPandemoniumPresetBossSpawns113c(
      133,
      [
        { unitType: 2, classId: 5, x: 10, y: 10 },
        { unitType: 2, classId: 0x18d, x: 50, y: 60 },
        { unitType: 2, classId: 0x18d, x: 70, y: 80 }, // second chest suppressed, no duplicate Lilith
        { unitType: 1, classId: 719, x: 20, y: 20 },
      ],
      12345,
      t133,
      true,
    )
    expect(p133.keptPresets.map((p) => p.classId)).toEqual([5, 719])
    expect(p133.bossSpawns).toEqual([{ levelId: 133, classId: 707, x: 50, y: 60, maxRadius: 4 }])

    // L134 Waypoint 0x192 skipped (not counted); ((seed >>> 0) % 3) + 3 th non-WP object -> 708
    for (const [seed, expectedIdx] of [
      [3, 3],
      [1, 4],
      [2, 5],
      [0xffffffff, 3], // unsigned div: 4294967295 % 3 === 0 -> 3!
    ] as const) {
      expect(computeL134DurielAnchorIndex113c(seed)).toBe(expectedIdx)
      const t134 = createPandemoniumAnchorTracker113c()
      const presets = [
        { unitType: 2, classId: 0x192, x: 0, y: 0 }, // WP skipped without incrementing counter
        { unitType: 2, classId: 101, x: 10, y: 1 },
        { unitType: 2, classId: 102, x: 20, y: 2 },
        { unitType: 2, classId: 103, x: 30, y: 3 },
        { unitType: 2, classId: 104, x: 40, y: 4 },
        { unitType: 2, classId: 105, x: 50, y: 5 },
      ]
      const r = planPandemoniumPresetBossSpawns113c(134, presets, seed, t134, true)
      expect(t134.l134ObjectCount).toBe(5)
      expect(r.bossSpawns).toEqual([
        { levelId: 134, classId: 708, x: expectedIdx * 10, y: expectedIdx, maxRadius: 4 },
      ])
      expect(r.keptPresets.map((p) => p.classId)).not.toContain(0x192)
      expect(r.keptPresets.map((p) => p.classId)).not.toContain(100 + expectedIdx)
      expect(r.keptPresets).toHaveLength(4)
    }

    // L135 sparklychest 0x18D -> 706
    const t135 = createPandemoniumAnchorTracker113c()
    const p135 = planPandemoniumPresetBossSpawns113c(
      135,
      [{ unitType: 2, classId: 0x18d, x: 90, y: 40 }],
      1,
      t135,
      true,
    )
    expect(p135.bossSpawns).toEqual([{ levelId: 135, classId: 706, x: 90, y: 40, maxRadius: 4 }])

    // L136 suppresses 0x1A, 0x10C, 0x10D, and ALL monsters; spawns 704, 705, 709 around Gibbet 0x1A
    const t136 = createPandemoniumAnchorTracker113c()
    const p136 = planPandemoniumPresetBossSpawns113c(
      136,
      [
        { unitType: 1, classId: 19, x: 1, y: 1 },
        { unitType: 2, classId: 0x10c, x: 2, y: 2 },
        { unitType: 2, classId: 0x10d, x: 3, y: 3 },
        { unitType: 2, classId: 0x1a, x: 200, y: 300 },
        { unitType: 2, classId: 17, x: 4, y: 4 },
      ],
      1,
      t136,
      true,
    )
    expect(p136.keptPresets.map((p) => p.classId)).toEqual([17])
    expect(p136.bossSpawns.map((b) => b.classId)).toEqual([704, 705, 709])
    for (const b of p136.bossSpawns) expect(b.maxRadius).toBeGreaterThan(0)
  })

  it('implements Uber Prime Evil AI (704/705/709): buffs, solo vs together caps, DiabLight=75, Diablogeddon=349, Baal 731/732 & direct teleport', () => {
    const S = UBER_SKILLS_AND_STATES_113C
    const C = UBER_AI_CONSTANTS_113C

    // 704 Mephisto: assigns Conviction lv20 first
    expect(
      decideUberPrimeEvilAiAction113c({
        enabled: true,
        classId: 704,
        difficulty: 2,
        x: 100,
        y: 100,
        targetX: 105,
        targetY: 105,
        targetMaxLife: 1400,
        targetMaxMana: 300,
        inMeleeRange: false,
        hasLineOfSight: true,
        currentFrame: 100,
        lastSummonFrame: 0,
        hasSelfBuffOrAura: false,
        nearbyMonsters: [{ classId: 704, x: 100, y: 100, alive: true }],
        rollLimited: makeSequenceRoller([0]),
      }),
    ).toEqual({ kind: 'assign_aura', skillId: 123, skillLevel: 20 })

    // 704 Mephisto: cap 30 alone vs 15 together (within radius 25); spawns 725..730 with STATE_UBERMINION
    const fifteenSkels = Array.from({ length: 15 }, (_, i) => ({
      classId: 725 + (i % 6),
      x: 102,
      y: 102,
      alive: true,
    }))
    const soloMeph = decideUberPrimeEvilAiAction113c({
      enabled: true,
      classId: 704,
      difficulty: 2,
      x: 100,
      y: 100,
      targetX: 105,
      targetY: 105,
      targetMaxLife: 1400,
      targetMaxMana: 300,
      inMeleeRange: false,
      hasLineOfSight: true,
      currentFrame: 100,
      lastSummonFrame: 40, // delta 60 > 50
      hasSelfBuffOrAura: true,
      nearbyMonsters: [
        { classId: 704, x: 100, y: 100, alive: true },
        { classId: 705, x: 140, y: 100, alive: true }, // dist=40 > 25 => NOT together!
        ...fifteenSkels,
      ],
      rollLimited: makeSequenceRoller([10, 3]), // 10 < 50 -> summon index 3 (728)
    })
    expect(soloMeph.kind).toBe('spawn_minion')
    if (soloMeph.kind === 'spawn_minion') {
      expect(UBER_MEPHISTO_SUMMON_POOL_113C).toContain(soloMeph.classId)
      expect(soloMeph.classId).toBe(728)
      expect(soloMeph.stateUberMinion).toBe(0xb8)
      expect(soloMeph.noXp).toBe(true)
      expect(soloMeph.noDrop).toBe(true)
    }
    const togetherMeph = decideUberPrimeEvilAiAction113c({
      enabled: true,
      classId: 704,
      difficulty: 2,
      x: 100,
      y: 100,
      targetX: 105,
      targetY: 105,
      targetMaxLife: 1400,
      targetMaxMana: 300,
      inMeleeRange: false,
      hasLineOfSight: true,
      currentFrame: 100,
      lastSummonFrame: 40,
      hasSelfBuffOrAura: true,
      nearbyMonsters: [
        { classId: 704, x: 100, y: 100, alive: true },
        { classId: 705, x: 110, y: 100, alive: true }, // dist=10 <= 25 => together, cap=15!
        ...fifteenSkels,
      ],
      rollLimited: makeSequenceRoller([0]),
    })
    expect(togetherMeph.kind).toBe('cast_skill') // capped at 15!

    // 705 Diablo: melee DiabLight weight 75 (vs standard 30) + Diablogeddon (#349) + 711/712 cap 2/10 vs 1/4
    const meleeW = getUberDiabloCombatWeights113c(true)
    expect(meleeW.find((w) => w.skillId === S.SKILL_DIAB_LIGHT)?.weight).toBe(75)
    expect(C.DIABLO_STANDARD_MELEE_LIGHT_WEIGHT).toBe(30)
    expect(meleeW.some((w) => w.skillId === 349)).toBe(true)

    const fourPitsAndOneHole = [
      { classId: 711, x: 101, y: 101, alive: true },
      ...Array.from({ length: 4 }, () => ({ classId: 712, x: 102, y: 102, alive: true })),
    ]
    const soloDiab = decideUberPrimeEvilAiAction113c({
      enabled: true,
      classId: 705,
      difficulty: 2,
      x: 100,
      y: 100,
      targetX: 102,
      targetY: 102,
      targetMaxLife: 1400,
      targetMaxMana: 300,
      inMeleeRange: true,
      hasLineOfSight: true,
      currentFrame: 120,
      lastSummonFrame: 0,
      hasSelfBuffOrAura: true,
      nearbyMonsters: [{ classId: 705, x: 100, y: 100, alive: true }, ...fourPitsAndOneHole],
      rollLimited: makeSequenceRoller([0]),
    })
    expect(soloDiab.kind).toBe('spawn_minion')
    if (soloDiab.kind === 'spawn_minion') expect(soloDiab.classId).toBe(711)

    const togetherDiab = decideUberPrimeEvilAiAction113c({
      enabled: true,
      classId: 705,
      difficulty: 2,
      x: 100,
      y: 100,
      targetX: 102,
      targetY: 102,
      targetMaxLife: 1400,
      targetMaxMana: 300,
      inMeleeRange: true,
      hasLineOfSight: true,
      currentFrame: 120,
      lastSummonFrame: 0,
      hasSelfBuffOrAura: true,
      nearbyMonsters: [
        { classId: 705, x: 100, y: 100, alive: true },
        { classId: 709, x: 105, y: 100, alive: true },
        ...fourPitsAndOneHole,
      ],
      rollLimited: makeSequenceRoller([0]),
    })
    expect(togetherDiab).toEqual({
      kind: 'cast_skill',
      skillId: S.SKILL_DIAB_LIGHT,
      skillLevel: 6, // base 2 + 4 Hell bonus
      targetX: 102,
      targetY: 102,
      selfCast: false,
    })

    // 709 Baal: Chilling Armor (#60, slvl 34) self-buff, 731/732 never 733 (cap 15 vs 7), direct teleport, curses
    expect(
      decideUberPrimeEvilAiAction113c({
        enabled: true,
        classId: 709,
        difficulty: 2,
        x: 50,
        y: 50,
        targetX: 60,
        targetY: 60,
        targetMaxLife: 1000,
        targetMaxMana: 1000,
        inMeleeRange: false,
        hasLineOfSight: true,
        currentFrame: 100,
        lastSummonFrame: 0,
        hasSelfBuffOrAura: false,
        nearbyMonsters: [],
        rollLimited: makeSequenceRoller([0]),
      }),
    ).toEqual({ kind: 'cast_skill', skillId: 60, skillLevel: 34, targetX: 50, targetY: 50, selfCast: true })

    expect(UBER_BAAL_SUMMON_POOL_113C).toEqual([732, 731])
    const baalSpawned = new Set<number>()
    const roller = createSeedRoller113c({ low: 7, high: 99 })
    for (let i = 0; i < 60; i++) {
      const a = decideUberPrimeEvilAiAction113c({
        enabled: true,
        classId: 709,
        difficulty: 2,
        x: 50,
        y: 50,
        targetX: 60,
        targetY: 60,
        targetMaxLife: 1000,
        targetMaxMana: 200,
        inMeleeRange: false,
        hasLineOfSight: true,
        currentFrame: 200,
        lastSummonFrame: 0,
        hasSelfBuffOrAura: true,
        nearbyMonsters: [],
        rollLimited: roller,
      })
      if (a.kind === 'spawn_minion') baalSpawned.add(a.classId)
    }
    expect([...baalSpawned].sort()).toEqual([731, 732])
    expect(baalSpawned.has(733)).toBe(false)
    // 733 IS still counted in baalMinionCount per 0x6FCD0CC7
    expect(
      countUberPrimeEvilsAndMinions113c(0, 0, [
        { classId: 731, x: 1, y: 1, alive: true },
        { classId: 732, x: 1, y: 1, alive: true },
        { classId: 733, x: 1, y: 1, alive: true },
      ]).baalMinionCount,
    ).toBe(3)

    // Blocked LoS -> teleports directly onto target
    expect(
      decideUberPrimeEvilAiAction113c({
        enabled: true,
        classId: 709,
        difficulty: 2,
        x: 50,
        y: 50,
        targetX: 77,
        targetY: 88,
        targetMaxLife: 1000,
        targetMaxMana: 200,
        inMeleeRange: false,
        hasLineOfSight: false,
        currentFrame: 10,
        lastSummonFrame: 0, // delta 10 <= 50, skip summon
        hasSelfBuffOrAura: true,
        nearbyMonsters: [],
        rollLimited: makeSequenceRoller([10]), // < 50
      }),
    ).toEqual({ kind: 'teleport_onto_target', skillId: 329, skillLevel: 5, destX: 77, destY: 88 })

    expect(selectUberBaalCurseSkillId113c(1000, 1000)).toBe(310) // Blood Mana
    expect(selectUberBaalCurseSkillId113c(1000, 999)).toBe(309) // Defense Curse
  })

  it('tracks World Event SoJ sales, emits 40B S2C 0x5A 0x11/0x12 matching decoder/formatter, and replaces one SuperUnique with 333', () => {
    expect(isStoneOfJordanItem113c({ code: 'rin', quality: 7, uniqueItemId: 122 })).toBe(true)
    expect(isStoneOfJordanItem113c({ code: 'rin ', quality: 7, uniqueItemId: 122 })).toBe(true)
    expect(isStoneOfJordanItem113c({ code: 'rin', quality: 7, uniqueItemId: 120 })).toBe(false) // Nagelring
    expect(isStoneOfJordanItem113c({ code: 'rin', quality: 4, uniqueItemId: 122 })).toBe(false)
    expect(isStoneOfJordanItem113c({ code: 'amu', quality: 7, uniqueItemId: 122 })).toBe(false)

    // Wire round-trip through repo S2C 0x5A decoder + formatter
    const p11 = encodeWorldEventS2c0x5A113c(WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_SOJ_SOLD, 4242)
    expect(p11.length).toBe(40)
    const d11 = decode0x5AEventMessage(p11)
    expect(d11).toMatchObject({ type: 'Chat', kind: 'event', eventType: 0x11, color: 4, arg: 4242 })
    expect(
      formatEventPacket0x5A({ eventType: 0x11, color: 4, arg: 4242, subType: 0, name1: '', name2: '' }, 'ENG'),
    ).toEqual({
      text: '4242 Stones of Jordan Sold to Merchants',
      color: 4,
    })

    const p12 = encodeWorldEventS2c0x5A113c(WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_DIABLO_WALKS)
    expect(p12.length).toBe(40)
    const d12 = decode0x5AEventMessage(p12)
    expect(d12).toMatchObject({ type: 'Chat', kind: 'event', eventType: 0x12, color: 4, arg: 0 })
    expect(
      formatEventPacket0x5A({ eventType: 0x12, color: 4, arg: 0, subType: 0, name1: '', name2: '' }, 'ENG'),
    ).toEqual({
      text: 'Diablo Walks the Earth',
      color: 4,
    })

    // Non-Hell increments counter & emits 0x11, NEVER walks or replaces SuperUnique
    const nmState = createWorldEventState113c({ initialSojCount: 99, walkThreshold: 100 })
    const nmSale = recordSojSale113c({ enabled: true, difficulty: 1, state: nmState, count: 1 })
    expect(nmSale.triggeredWalk).toBe(false)
    expect(nmSale.packets).toHaveLength(1)
    expect(resolveSuperUniqueSpawnClassId113c(true, 1, nmState, 19, 0)).toEqual({
      replaced: false,
      classId: 19,
    })

    // Hell full flow via BattleNetEventsController113c with pGame+0x1DCC sync
    const mem = makeFakeGameMem()
    const pGame = 0x40000000
    const ctrl = new BattleNetEventsController113c({
      enableBattleNetEvents: true,
      difficulty: 2,
      gameInitSeed: 12345,
      worldEvent: { initialSojCount: 98, walkThreshold: 100 },
    })

    // Non-SoJ ring ignored
    expect(ctrl.onItemSoldToMerchant({ code: 'rin', quality: 7, uniqueItemId: 121 }, mem, pGame).accepted).toBe(
      false,
    )
    // Sale #99: only 0x11, not walked yet
    const s99 = ctrl.onItemSoldToMerchant({ code: 'rin', quality: 7, uniqueItemId: 122 }, mem, pGame)
    expect(s99.accepted).toBe(true)
    expect(s99.sojCount).toBe(99)
    expect(s99.triggeredWalk).toBe(false)
    expect(s99.packets).toHaveLength(1)
    expect(mem.u32(pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT)).toBe(99)
    expect(ctrl.resolveSuperUniqueSpawn(19, 0)).toEqual({ replaced: false, classId: 19 })

    // Sale #100: emits 0x11 + 0x12, advances threshold by [75..120], arms one-shot SuperUnique -> 333
    const s100 = ctrl.onItemSoldToMerchant({ code: 'rin', quality: 7, uniqueItemId: 122 }, mem, pGame)
    expect(s100.triggeredWalk).toBe(true)
    expect(s100.packets).toHaveLength(2)
    expect(s100.packets[0]![1]).toBe(0x11)
    expect(s100.packets[1]![1]).toBe(0x12)
    expect(mem.u32(pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT)).toBe(100)
    expect(mem.u32(pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_STATE)).toBe(1)
    expect(ctrl.worldEvent.walkThreshold).toBeGreaterThanOrEqual(175)
    expect(ctrl.worldEvent.walkThreshold).toBeLessThanOrEqual(220)

    // First SuperUnique (e.g. Bishibosh #0, Rakanishu #2, or Eldritch) replaced by 333:diabloclone
    expect(ctrl.resolveSuperUniqueSpawn(58, 0)).toEqual({
      replaced: true,
      classId: 333,
      replacedSuperUniqueId: 0,
    })
    // Subsequent SuperUnique spawns unmodified (one-shot per game)
    expect(ctrl.resolveSuperUniqueSpawn(19, 2)).toEqual({ replaced: false, classId: 19 })
    expect(ctrl.worldEvent.replacedSuperUniqueId).toBe(0)
  })
})

describe('[#2106] Phase B: Live D2gsKernelBridge113c Layer 3 wiring, RC2–RC4 regressions & oracleSpawn guards', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let tables: ItemDataTables

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    tables = getDefault113cItemDataTables()
  }, 60_000)

  function bootHellBridge(opts: {
    readonly saveRelPath: string
    readonly areaId: number
    readonly act: 0 | 1 | 2 | 3 | 4
    readonly initSeed: number
    readonly enableBattleNetEvents?: boolean
    readonly initialSojCount?: number
    readonly walkThreshold?: number
  }) {
    const raw = new Uint8Array(readFileSync(resolve(REPO_ROOT, opts.saveRelPath)))
    const parsed = readD2sSave113c(raw, tables)
    const bootstrap = resolveAreaBootstrap({
      act: opts.act + 1,
      areaId: opts.areaId,
      mapSeed: opts.initSeed,
      difficulty: 2,
    })
    const bridge = new D2gsKernelBridge113c({
      initSeed: opts.initSeed,
      objectSeed: ((opts.initSeed ^ 0x9e3779b9) >>> 0) || 1,
      difficulty: 2,
      expansion: true,
      initialProgression: parsed.progression,
      act: opts.act,
      areaId: opts.areaId,
      ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
      initialPlayerStats: {
        6: 2000 << 8,
        7: 2000 << 8,
        8: 500 << 8,
        9: 500 << 8,
        12: 95,
      },
      initialItems: parsed.items,
      initialSkillLevels: { 97: 20, 117: 20, 122: 20 },
      initialQuestData: parsed.questsRaw,
      initialWaypointData: parsed.waypointsRaw,
      resolveAreaBootstrap,
      tables,
      ...(opts.enableBattleNetEvents !== undefined
        ? { enableBattleNetEvents: opts.enableBattleNetEvents }
        : {}),
      ...(opts.initialSojCount !== undefined || opts.walkThreshold !== undefined
        ? {
            battleNetWorldEvent: {
              ...(opts.initialSojCount !== undefined ? { initialSojCount: opts.initialSojCount } : {}),
              ...(opts.walkThreshold !== undefined ? { walkThreshold: opts.walkThreshold } : {}),
            },
          }
        : {}),
    })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: parsed.name,
      defaultCharClass: parsed.classId,
    })
    for (let i = 0; i < 4; i++) bridge.stepFrame()
    bridge.drainUncompressedS2CPackets()
    return {
      bridge,
      clientId: conn.handle.clientId,
      pGame: bridge.pGame >>> 0,
      pPlayer: conn.handle.getPlayerPtr() >>> 0,
    }
  }

  function decodeFourCc(raw: number): string {
    return String.fromCharCode(
      raw & 0xff,
      (raw >>> 8) & 0xff,
      (raw >>> 16) & 0xff,
      (raw >>> 24) & 0xff,
    ).trimEnd()
  }

  function moveCodesToCubePage3(bridge: D2gsKernelBridge113c, pPlayer: number, codes: readonly string[]): number[] {
    const m = bridge.m
    const pInv = m.u32((pPlayer + 0x60) >>> 0) >>> 0
    const wanted = new Set(codes)
    const moved: number[] = []
    let pItem = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
    let guard = 0
    while (pItem !== 0 && guard++ < 512) {
      if (m.u32((pItem + 0x10) >>> 0) === 0) {
        const code = decodeFourCc(ITEMS_GetBaseCode113c(m, pItem) >>> 0)
        if (wanted.has(code)) {
          ITEMS_SetInvPage113c(m, pItem, 3)
          moved.push(m.u32((pItem + 0x0c) >>> 0) >>> 0)
          wanted.delete(code)
        }
      }
      pItem = INVENTORY_GetNextItem113c(m, pItem) >>> 0
    }
    return moved
  }

  function listMonstersByClass(bridge: D2gsKernelBridge113c, levelId?: number): number[] {
    const m = bridge.m
    const out: number[] = []
    for (let b = 0; b < 128; b++) {
      let pMon = m.u32((bridge.pGame + 0x1320 + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pMon !== 0 && guard++ < 512) {
        const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
        if (levelId === undefined || (pRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) === levelId)) {
          out.push(m.u32((pMon + 0x04) >>> 0) | 0)
        }
        pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
      }
    }
    return out
  }

  function countRedPortalsInLevel(bridge: D2gsKernelBridge113c, levelId: number): number[] {
    const m = bridge.m
    const dests: number[] = []
    for (let b = 0; b < 128; b++) {
      let pObj = m.u32((bridge.pGame + 0x1520 + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pObj !== 0 && guard++ < 512) {
        if ((m.u32((pObj + 0x04) >>> 0) | 0) === 60) {
          const pRoom = UNITS_GetRoom113c(m, pObj) >>> 0
          if (pRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) === levelId) {
            const pData = m.u32((pObj + 0x14) >>> 0) >>> 0
            dests.push(pData !== 0 ? m.u8((pData + 0x04) >>> 0) : 0)
          }
        }
        pObj = m.u32((pObj + 0xe4) >>> 0) >>> 0
      }
    }
    return dests
  }

  it('9. C2S 0x4F wButton=0x18 cube transmute (keyset->L133..L135, organs->L136) + default-false neutrality', () => {
    const c2s4fTransmute = new Uint8Array([0x4f, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00])

    // Default (enableBattleNetEvents omitted => false): zero portals opened, keys preserved
    const off = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
      areaId: 109,
      act: 4,
      initSeed: 1,
    })
    const offMoved = moveCodesToCubePage3(off.bridge, off.pPlayer, ['pk1', 'pk2', 'pk3'])
    expect(offMoved).toHaveLength(3)
    off.bridge.m.setU32((off.pPlayer + 0x68) >>> 0, 4) // UNIT_ITEM (cube open)
    off.bridge.m.setU8((off.pPlayer + 0x6c) >>> 0, 1)
    off.bridge.feedC2SPacket(off.clientId, c2s4fTransmute)
    off.bridge.stepFrame()
    expect(countRedPortalsInLevel(off.bridge, 109)).toEqual([])
    expect(readPandemoniumPortalFlagsFromGameMem113c(off.bridge.m, off.pGame)).toEqual({
      openedL133: false,
      openedL134: false,
      openedL135: false,
      openedL136: false,
    })

    // Opt-in enableBattleNetEvents: true — keyset opens unique L133/L134/L135 portal & consumes keys
    const onKeys = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
      areaId: 109,
      act: 4,
      initSeed: 1,
      enableBattleNetEvents: true,
    })
    expect(moveCodesToCubePage3(onKeys.bridge, onKeys.pPlayer, ['pk1', 'pk2', 'pk3'])).toHaveLength(3)
    onKeys.bridge.m.setU32((onKeys.pPlayer + 0x68) >>> 0, 4)
    onKeys.bridge.m.setU8((onKeys.pPlayer + 0x6c) >>> 0, 1)
    onKeys.bridge.feedC2SPacket(onKeys.clientId, c2s4fTransmute)
    onKeys.bridge.stepFrame()
    const keyDests = countRedPortalsInLevel(onKeys.bridge, 109)
    expect(keyDests).toHaveLength(1)
    expect([133, 134, 135]).toContain(keyDests[0])
    const keyFlags = readPandemoniumPortalFlagsFromGameMem113c(onKeys.bridge.m, onKeys.pGame)
    expect(
      (keyFlags.openedL133 ? 1 : 0) + (keyFlags.openedL134 ? 1 : 0) + (keyFlags.openedL135 ? 1 : 0),
    ).toBe(1)
    // Keys were consumed from cube
    expect(moveCodesToCubePage3(onKeys.bridge, onKeys.pPlayer, ['pk1', 'pk2', 'pk3'])).toHaveLength(0)

    // Opt-in enableBattleNetEvents: true — organ set opens L136 portal & consumes organs
    const onOrgans = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 109,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
    })
    expect(moveCodesToCubePage3(onOrgans.bridge, onOrgans.pPlayer, ['dhn', 'bey', 'mbr'])).toHaveLength(3)
    onOrgans.bridge.m.setU32((onOrgans.pPlayer + 0x68) >>> 0, 4)
    onOrgans.bridge.m.setU8((onOrgans.pPlayer + 0x6c) >>> 0, 1)
    onOrgans.bridge.feedC2SPacket(onOrgans.clientId, c2s4fTransmute)
    onOrgans.bridge.stepFrame()
    expect(countRedPortalsInLevel(onOrgans.bridge, 109)).toEqual([136])
    expect(readPandemoniumPortalFlagsFromGameMem113c(onOrgans.bridge.m, onOrgans.pGame).openedL136).toBe(true)
    expect(moveCodesToCubePage3(onOrgans.bridge, onOrgans.pPlayer, ['dhn', 'bey', 'mbr'])).toHaveLength(0)
  }, 60_000)

  it('10. Opt-in L136 preset-anchor boss auto-spawn, live stepFrame Prime Evil AI (704/705/709), 2-boss isTogether & victory despawn', () => {
    // (a) Default-false L136: ROOM_SpawnPresetUnits suppresses all presets and spawns 0 Prime Evils.
    const offL136 = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 136,
      act: 4,
      initSeed: 42,
    })
    for (let i = 0; i < 6; i++) offL136.bridge.stepFrame()
    expect(offL136.bridge.battleNetEvents.anchors.spawnedL136PrimeEvils).toBe(false)
    expect(listMonstersByClass(offL136.bridge, 136)).toHaveLength(0)

    // (b) Opt-in true: L109 -> L136 red portal traversal + live Gibbet 0x1A preset-anchor auto-spawn.
    const on = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 109,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
    })
    const m = on.bridge.m
    STATLIST_SetUnitStat113c(m, on.pPlayer, 6, 500_000 << 8, 0)
    STATLIST_SetUnitStat113c(m, on.pPlayer, 7, 500_000 << 8, 0)
    const { pPortal } = on.bridge.spawnOraclePortal(136, 2, 0, 60, 0)
    expect(pPortal).toBeGreaterThan(0)
    for (let i = 0; i < 32; i++) on.bridge.stepFrame()
    const pOpArgs = m.alloc(0x18)
    m.fill(pOpArgs, 0x18, 0)
    m.setU32(pOpArgs, on.pGame)
    m.setU32((pOpArgs + 0x04) >>> 0, pPortal)
    m.setU32((pOpArgs + 0x08) >>> 0, on.pPlayer)
    OBJ_OperateFn_TownAndPermanentPortal_6FC8D0F0_113c(m, pOpArgs)
    const pL136Room = UNITS_GetRoom113c(m, on.pPlayer) >>> 0
    expect(DUNGEON_GetLevelIdFromRoom113c(m, pL136Room)).toBe(136)
    // Settle initial L136 room activation and verify live ROOM_SpawnPresetUnits Gibbet auto-spawn
    for (let i = 0; i < 8; i++) on.bridge.stepFrame()
    expect(on.bridge.battleNetEvents.anchors.spawnedL136PrimeEvils).toBe(true)
    const autoSpawned = listMonstersByClass(on.bridge, 136)
    expect(autoSpawned).toContain(704)
    expect(autoSpawned).toContain(705)
    expect(autoSpawned).toContain(709)

    // (c) Clear preset-spawned monsters, spawn strictly 2 adjacent Prime Evils (704+705) + 709 and
    // verify genuine live bridge.stepFrame() dispatch of MonAI 145..147 (not stripped ret-4 stubs)
    // and self-inclusive primeEvilsInRadius counting (isTogether=true for 2 bosses).
    const clearLiving = () => {
      for (let b = 0; b < 128; b++) {
        let pMon = m.u32((on.pGame + 0x1320 + (b << 2)) >>> 0) >>> 0
        let guard = 0
        while (pMon !== 0 && guard++ < 512) {
          const pR = UNITS_GetRoom113c(m, pMon) >>> 0
          if (pR !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pR) | 0) === 136) {
            m.setU32((pMon + 0x10) >>> 0, 12)
          }
          pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
        }
      }
    }
    clearLiving()
    const { pMonster: p704 } = on.bridge.spawnOracleMonster(704, 2, 0, 4, 0)
    const { pMonster: p705 } = on.bridge.spawnOracleMonster(705, -2, 0, 4, 0)
    const origDecide = on.bridge.battleNetEvents.decidePrimeEvilAi.bind(on.bridge.battleNetEvents)
    const twoBossCounts: number[] = []
    const callsByClass = new Map<number, number>([
      [704, 0],
      [705, 0],
      [709, 0],
    ])
    let trackTwoBoss = true
    on.bridge.battleNetEvents.decidePrimeEvilAi = (input) => {
      callsByClass.set(input.classId, (callsByClass.get(input.classId) ?? 0) + 1)
      if (trackTwoBoss) {
        twoBossCounts.push(countUberPrimeEvilsAndMinions113c(input.x, input.y, input.nearbyMonsters).primeEvilsInRadius)
      }
      return origDecide(input)
    }
    for (let i = 0; i < 40 && ((callsByClass.get(704) ?? 0) === 0 || (callsByClass.get(705) ?? 0) === 0); i++) {
      on.bridge.stepFrame()
    }
    expect(callsByClass.get(704)).toBeGreaterThan(0)
    expect(callsByClass.get(705)).toBeGreaterThan(0)
    // Self included: 2 adjacent living Prime Evils -> primeEvilsInRadius === 2 -> isTogether === true
    expect(twoBossCounts.length).toBeGreaterThan(0)
    expect(twoBossCounts.every((c) => c === 2)).toBe(true)

    trackTwoBoss = false
    const { pMonster: p709 } = on.bridge.spawnOracleMonster(709, 0, 2, 4, 0)
    let saw709NonNeutral = false
    for (let i = 0; i < 60; i++) {
      on.bridge.stepFrame()
      if (m.u32((p709 + 0x10) >>> 0) !== 1) saw709NonNeutral = true
      if (
        (callsByClass.get(709) ?? 0) > 0 &&
        saw709NonNeutral &&
        STATES_CheckState113c(m, p709, UBER_SKILLS_AND_STATES_113C.STATE_CHILLING_ARMOR) !== 0
      ) {
        break
      }
    }
    expect(p704).toBeGreaterThan(0)
    expect(p705).toBeGreaterThan(0)
    expect(callsByClass.get(709)).toBeGreaterThan(0)
    expect(saw709NonNeutral).toBe(true)
    expect(STATES_CheckState113c(m, p709, UBER_SKILLS_AND_STATES_113C.STATE_CHILLING_ARMOR)).not.toBe(0)

    // (d) Victory STATE_UBERMINION (0xB8) despawn once all 3 kill flags (+0x1DE8/+0x1DEC/+0x1DF0) are set
    const { pMonster: pTaggedMinion } = on.bridge.spawnOracleMonster(725, -3, 0, 4, 0)
    expect(pTaggedMinion).toBeGreaterThan(0)
    STATES_ToggleGfxStateFlag113c(m, pTaggedMinion, UBER_SKILLS_AND_STATES_113C.STATE_UBERMINION, 1)
    m.setU32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_BAAL) >>> 0, 1)
    m.setU32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_DIABLO) >>> 0, 1)
    m.setU32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_MEPHISTO) >>> 0, 1)
    on.bridge.stepFrame()
    expect(m.u32((pTaggedMinion + 0x10) >>> 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pTaggedMinion, 6, 0)).toBe(0)
  }, 60_000)

  it('11. Opt-in World Event SoJ broadcast (S2C 0x5A 0x11/0x12) + one-shot SuperUnique->333 vs default-false neutrality', () => {
    // Default false: no-op, no S2C 0x5A, SuperUnique #0 spawns base class (not 333)
    const off = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 1,
      act: 0,
      initSeed: 42,
    })
    const offSale = off.bridge.recordBattleNetSojSale(1)
    expect(offSale.accepted).toBe(false)
    expect(offSale.packets).toHaveLength(0)
    expect(off.bridge.m.u32((off.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0)).toBe(0)
    const offRoom = UNITS_GetRoom113c(off.bridge.m, off.pPlayer) >>> 0
    const offSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
      off.bridge.m,
      off.pGame,
      offRoom,
      (UNITS_GetX113c(off.bridge.m, off.pPlayer) + 2) | 0,
      UNITS_GetY113c(off.bridge.m, off.pPlayer) | 0,
      0,
    )
    expect(offSu).toBeGreaterThan(0)
    expect(off.bridge.m.u32((offSu + 0x04) >>> 0)).not.toBe(333)

    // Opt-in true: sale #99 -> 0x11, sale #100 -> 0x11 + 0x12 -> first SuperUnique becomes 333, second stays base
    const on = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 1,
      act: 0,
      initSeed: 42,
      enableBattleNetEvents: true,
      initialSojCount: 98,
      walkThreshold: 100,
    })
    on.bridge.drainUncompressedS2CPackets()
    const s99 = on.bridge.recordBattleNetSojSale(1)
    expect(s99.accepted).toBe(true)
    expect(s99.triggeredWalk).toBe(false)
    expect(on.bridge.m.u32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0)).toBe(99)

    const s100 = on.bridge.recordBattleNetSojSale(1)
    expect(s100.triggeredWalk).toBe(true)
    expect(on.bridge.m.u32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0)).toBe(100)
    expect(on.bridge.m.u32((on.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_STATE) >>> 0)).toBe(1)
    on.bridge.stepFrame()
    const ev5a = on.bridge
      .drainUncompressedS2CPackets()
      .map((r) => r.bytes)
      .filter((b) => b.byteLength === 40 && b[0] === 0x5a && (b[1] === 0x11 || b[1] === 0x12))
    expect(ev5a.map((b) => b[1])).toEqual([0x11, 0x11, 0x12])
    const decoded99 = decode0x5AEventMessage(ev5a[0]!)
    expect(decoded99).toMatchObject({ type: 'Chat', kind: 'event', eventType: 0x11, color: 4, arg: 99 })
    const decodedWalk = decode0x5AEventMessage(ev5a[2]!)
    expect(decodedWalk).toMatchObject({ type: 'Chat', kind: 'event', eventType: 0x12, color: 4 })

    const onRoom = UNITS_GetRoom113c(on.bridge.m, on.pPlayer) >>> 0
    const px = UNITS_GetX113c(on.bridge.m, on.pPlayer) | 0
    const py = UNITS_GetY113c(on.bridge.m, on.pPlayer) | 0
    const firstSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(on.bridge.m, on.pGame, onRoom, px + 2, py, 0)
    expect(firstSu).toBeGreaterThan(0)
    expect(on.bridge.m.u32((firstSu + 0x04) >>> 0)).toBe(333)
    expect(on.bridge.m.u8((on.pGame + 0x1d30) >>> 0) & 1).toBe(1)
    const secondSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(on.bridge.m, on.pGame, onRoom, px - 2, py, 2)
    expect(secondSu).toBeGreaterThan(0)
    expect(on.bridge.m.u32((secondSu + 0x04) >>> 0)).not.toBe(333)
  }, 60_000)

  it('12. RC2 (0x6FCFCC20), RC3 (0x6FD114F0/0x6FCC19A0), RC4 (0x6FCFE0C0) real-DLL combat parity regressions', () => {
    const { bridge, pGame, pPlayer } = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 3,
      act: 0,
      initSeed: 42,
    })
    const m = bridge.m
    const { pMonster: pBoss } = bridge.spawnOracleMonster(333, 2, 0, 4, 0)
    expect(pBoss).toBeGreaterThan(0)
    const pMonData = m.u32((pBoss + 0x14) >>> 0) >>> 0
    expect((m.u8((pMonData + 0x16) >>> 0) & 0x08) !== 0).toBe(true) // fUnique

    // RC2 (0x6FCFCC20): fUnique boss rolls pAttacker->dwSeed (+0x20/+0x24) ONCE before boss immunity!
    const initAttLo = 0x12345678
    const initAttHi = 0x0000029a
    m.setU32((pPlayer + 0x20) >>> 0, initAttLo)
    m.setU32((pPlayer + 0x24) >>> 0, initAttHi)
    const defLoBefore = m.u32((pBoss + 0x20) >>> 0) >>> 0
    const defHiBefore = m.u32((pBoss + 0x24) >>> 0) >>> 0
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pBoss, 50, false)
    const expectedProd = BigInt(initAttLo) * 0x6ac690c5n + BigInt(initAttHi)
    expect(m.u32((pPlayer + 0x20) >>> 0) >>> 0).toBe(Number(expectedProd & 0xffffffffn))
    expect(m.u32((pPlayer + 0x24) >>> 0) >>> 0).toBe(Number(expectedProd >> 32n))
    expect(m.u32((pBoss + 0x20) >>> 0) >>> 0).toBe(defLoBefore)
    expect(m.u32((pBoss + 0x24) >>> 0) >>> 0).toBe(defHiBefore)
    expect(STATES_CheckState113c(m, pBoss, 21)).toBe(0) // still stun-immune via #10064

    // RC3 (0x6FD114F0 -> 0x6FCC19A0): triggered CtC skill with bUseItemEffect=1 deducts ZERO mana & delay!
    STATLIST_SetUnitStat113c(m, pPlayer, 8, 50 << 8, 0)
    const manaBefore = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0
    const trigOk = SKILLS_CastTriggeredSkillCore113c(
      m,
      pBoss,
      pPlayer,
      pGame,
      82, // Life Tap (9 mana at slvl 10 if charged!)
      10,
      0,
      0,
      0,
      0,
      0,
      0,
      1, // bUseItemEffect=1 (as passed by 0x6FCCDDC0 melee CtC on striking)
    )
    expect(trigOk).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0).toBe(manaBefore)
    expect(STATES_CheckState113c(m, pPlayer, 0x79)).toBe(0) // no skill delay

    // RC4 (0x6FCFE0C0): wResultFlags = 0x19 (HIT | KNOCKBACK | BLOCK from Smite 0x6FCB91E2) applies full HP dmg & stun roll!
    const hpBefore = STATLIST_GetUnitStat113c(m, pBoss, 6, 0) | 0
    const seedLoBeforeDmg = m.u32((pPlayer + 0x20) >>> 0) >>> 0
    const pDmg = m.alloc(0x70)
    m.fill(pDmg, 0x70, 0)
    m.setU32(pDmg, 0x20) // dwHitFlags
    m.setU16((pDmg + 0x04) >>> 0, 0x0019) // HIT | KNOCKBACK | BLOCK
    m.setU32((pDmg + 0x08) >>> 0, (1000 << 8) >>> 0) // dwPhysDamage
    m.setU32((pDmg + 0x44) >>> 0, 25) // dwStunLen
    m.setU32((pDmg + 0x4c) >>> 0, (1000 << 8) >>> 0) // dwDmgTotal
    SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, pBoss, pDmg, 0)
    expect(STATLIST_GetUnitStat113c(m, pBoss, 6, 0) | 0).toBeLessThan(hpBefore)
    expect(m.u32((pPlayer + 0x20) >>> 0) >>> 0).not.toBe(seedLoBeforeDmg)
  }, 60_000)

  it('13. Strict oracleSpawnPortal / oracleSpawnMonster validation (bridge, bundle parser, run-headless-oracle.sh)', () => {
    const { bridge } = bootHellBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 1,
      act: 0,
      initSeed: 42,
    })
    // Act mismatch guard (Act 1 -> Act 5 L133 rejected before 0x6FCC24C0 assert 0xE5C)
    expect(() => bridge.spawnOraclePortal(133, 2, 0)).toThrow(/act mismatch/i)
    expect(() => bridge.spawnOraclePortal(0, 0, 0)).toThrow(/invalid destLevel/i)
    expect(() => bridge.spawnOracleMonster(734, 2, 0, 4)).toThrow(/invalid classId/i)
    expect(() => bridge.spawnOracleMonster(333, 2, 0, 0)).toThrow(/maxRadius/i)
    expect(() => bridge.scheduleOracleSpawnPortal({ frame: 1, destLevel: 133 })).toThrow(/invalid spec/i)
    expect(() => bridge.scheduleOracleSpawnPortal({ frame: 5, destLevel: 137 })).toThrow(/invalid spec/i)
    expect(() =>
      bridge.scheduleOracleSpawnPortal({ frame: 5, destLevel: 133, portalClass: 61 as unknown as 60 }),
    ).toThrow(/invalid spec/i)
    expect(() => bridge.scheduleOracleSpawnMonster({ frame: 5, classId: 333, dx: 2, dy: 0, maxRadius: 0 })).toThrow(/invalid spec/i)
    expect(() => bridge.scheduleOracleSpawnMonster({ frame: 5, classId: -1, dx: 2, dy: 0, maxRadius: 4 })).toThrow(/invalid spec/i)
    expect(() => bridge.scheduleOracleSpawnMonster({ frame: 5, classId: 734, dx: 2, dy: 0, maxRadius: 4 })).toThrow(/invalid spec/i)

    // Capacity & monotonic ordering checks
    for (let i = 0; i < MAX_ORACLE_SPAWN_PORTALS_113C; i++) {
      bridge.scheduleOracleSpawnPortal({ frame: 10 + i, destLevel: 39 })
    }
    expect(() => bridge.scheduleOracleSpawnPortal({ frame: 50, destLevel: 39 })).toThrow(/capacity/i)
    bridge.scheduleOracleSpawnMonster({ frame: 20, classId: 333, dx: 1, dy: 0, maxRadius: 4 })
    expect(() =>
      bridge.scheduleOracleSpawnMonster({ frame: 19, classId: 333, dx: 1, dy: 0, maxRadius: 4 }),
    ).toThrow(/previous/i)
    for (let i = 1; i < MAX_ORACLE_SPAWN_MONSTERS_113C; i++) {
      bridge.scheduleOracleSpawnMonster({ frame: 20 + i, classId: 333, dx: 1, dy: 0, maxRadius: 4 })
    }
    expect(() =>
      bridge.scheduleOracleSpawnMonster({ frame: 200, classId: 333, dx: 1, dy: 0, maxRadius: 4 }),
    ).toThrow(/capacity/i)

    // run-headless-oracle.sh Python flattener fails loudly BEFORE Wine on malformed directives
    const work = mkdtempSync(join(tmpdir(), 'k9-uber-neg-'))
    const script = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
    const baseScen = {
      name: 'neg',
      d2s: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      difficulty: 2,
      mapSeed: 42,
      frames: 10,
      oracleS2cOutOfFrame: true,
    }
    const badCases: Array<{ readonly label: string; readonly scen: Record<string, unknown>; readonly rx: RegExp }> = [
      {
        label: 'portal without OOF',
        scen: { ...baseScen, oracleS2cOutOfFrame: false, oracleSpawnPortal: [{ frame: 5, destLevel: 133 }] },
        rx: /oracleS2cOutOfFrame/i,
      },
      {
        label: 'monster without OOF',
        scen: { ...baseScen, oracleS2cOutOfFrame: false, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 1, dy: 0, maxRadius: 4 }] },
        rx: /oracleS2cOutOfFrame/i,
      },
      {
        label: 'monster maxRadius=0',
        scen: { ...baseScen, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 1, dy: 0, maxRadius: 0 }] },
        rx: /maxRadius/i,
      },
      {
        label: 'monster classId=734',
        scen: { ...baseScen, oracleSpawnMonster: [{ frame: 5, classId: 734, dx: 1, dy: 0, maxRadius: 4 }] },
        rx: /out of range/i,
      },
      {
        label: 'portal destLevel=137',
        scen: { ...baseScen, oracleSpawnPortal: [{ frame: 5, destLevel: 137 }] },
        rx: /out of range/i,
      },
      {
        label: 'bool as int',
        scen: { ...baseScen, oracleSpawnMonster: [{ frame: 5, classId: true, dx: 1, dy: 0, maxRadius: 4 }] },
        rx: /integer/i,
      },
      {
        label: 'portal overflow >16',
        scen: {
          ...baseScen,
          oracleSpawnPortal: Array.from({ length: 17 }, (_, i) => ({ frame: 5 + i, destLevel: 133 })),
        },
        rx: /exceeds max 16/i,
      },
    ]
    try {
      for (const tc of badCases) {
        const sp = join(work, `${tc.label.replace(/[^a-z0-9]/gi, '_')}.json`)
        const op = join(work, 'out.ndjson')
        writeFileSync(sp, JSON.stringify(tc.scen))
        const res = spawnSync('bash', [script, sp, op], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 15_000,
        })
        expect(res.status, tc.label).not.toBe(0)
        expect(`${res.stdout}\n${res.stderr}`, tc.label).toMatch(tc.rx)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)

  it('14. Committed 5 K9-UBERS real-DLL OOF traces prove L133..L136, 31/31 classes, 7/7 boss kills & 6/6 drops', () => {
    const botDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
    const specs = [
      { name: 'k9-uber-l133-matrons-den', lvl: 133, bosses: [707], expectedDropClassIds: [650] },
      { name: 'k9-uber-l134-forgotten-sands', lvl: 134, bosses: [708], expectedDropClassIds: [651] },
      { name: 'k9-uber-l135-furnace-of-pain', lvl: 135, bosses: [706], expectedDropClassIds: [652] },
      { name: 'k9-uber-l136-uber-tristram', lvl: 136, bosses: [704, 705, 709], expectedDropClassIds: [604, 658] },
      { name: 'k9-uber-diabloclone-annihilus', lvl: 3, bosses: [333], expectedDropClassIds: [603] },
    ] as const

    const evidences = []
    let sawTorch400 = false
    let sawStdCount = 0
    let sawAnni381 = false
    for (const spec of specs) {
      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(resolve(botDir, `${spec.name}.d2play.json`), 'utf8')),
      )
      expect(bundle.scenario.difficulty).toBe(2)
      expect(bundle.scenario.playersX).toBe(1)

      const gzBytes = readFileSync(resolve(botDir, `${spec.name}.dll-trace.ndjson.gz`))
      // Deterministic gzip: magic 1F 8B, deflate 08, FLG 00, MTIME 00 00 00 00
      expect(gzBytes[0]).toBe(0x1f)
      expect(gzBytes[1]).toBe(0x8b)
      expect(gzBytes[2]).toBe(8)
      expect(gzBytes[3]).toBe(0)
      expect(gzBytes.readUInt32LE(4)).toBe(0)

      const traceText = gunzipSync(gzBytes).toString('utf8')
      const lines = traceText.split('\n')
      const hdr = JSON.parse(lines[0]!) as { s2cOutOfFrame?: unknown }
      expect(hdr.s2cOutOfFrame).toBe(true)

      const seenT4 = new Set<number>()
      const dropRows: number[][] = []
      let l136EntryChecked = false
      for (let i = 1; i < lines.length; i++) {
        const ln = lines[i]!.trim()
        if (ln.length === 0) continue
        const row = JSON.parse(ln) as {
          frame: number
          s2cOverflow?: boolean
          s2cPreOverflow?: boolean
          s2cPostOverflow?: boolean
          t0?: number[][]
          t1?: number[][]
          t4?: number[][]
        }
        expect(row.s2cOverflow ?? false).toBe(false)
        expect(row.s2cPreOverflow ?? false).toBe(false)
        expect(row.s2cPostOverflow ?? false).toBe(false)
        if (row.frame < 3) {
          for (const it of row.t4 ?? []) seenT4.add(it[0]!)
          continue
        }
        if (spec.lvl === 136 && !l136EntryChecked && (row.t0 ?? []).some((p) => p[7] === 136)) {
          l136EntryChecked = true
          // L136 preset suppression: zero monsters in L136 on entry frame
          expect((row.t1 ?? []).filter((mo) => mo[7] === 136)).toHaveLength(0)
        }
        if (spec.lvl === 3) {
          // Verify no Flavie (266) interference in L3
          expect((row.t1 ?? []).some((mo) => mo[1] === 266)).toBe(false)
        }
        for (const it of row.t4 ?? []) {
          if (!seenT4.has(it[0]!)) {
            seenT4.add(it[0]!)
            if (it[2] === 3 || it[2] === 5) dropRows.push(it)
          }
        }
      }
      for (const expectedCid of spec.expectedDropClassIds) {
        const found = dropRows.find((it) => it[1] === expectedCid)
        expect(found, `${spec.name}: expected ground drop classId=${expectedCid}`).toBeDefined()
        expect(found![12], `${spec.name}: drop ilvl`).toBe(110)
        if (expectedCid === 604) {
          expect(found![11]).toBe(7) // Unique
          expect(found![15]).toBe(400) // Hellfire Torch
          // Check Hydra Lv30 10/10 charged stat (stat 204, layer=(62<<6)|30=3998, val=(10<<8)|10=2570)
          let hasHydra = false
          for (let k = 30; k + 2 < found!.length; k += 3) {
            if (found![k] === 204 && found![k + 1] === 3998 && found![k + 2] === 2570) hasHydra = true
          }
          expect(hasHydra).toBe(true)
          sawTorch400 = true
        } else if (expectedCid === 658) {
          expect(found![11]).toBe(7) // Unique Standard of Heroes
          sawStdCount = dropRows.filter((it) => it[1] === 658).length
        } else if (expectedCid === 603) {
          expect(found![11]).toBe(7) // Unique
          expect(found![15]).toBe(381) // Annihilus
          sawAnni381 = true
        }
      }

      const ev = extractTraceEvidence(traceText, spec.name, {
        difficulty: bundle.scenario.difficulty,
        playersX: bundle.scenario.playersX,
      })
      expect(ev.levelIds).toContain(spec.lvl)
      for (const bCid of spec.bosses) {
        expect(ev.quest.killedMonsterClassIds, `${spec.name}: boss ${bCid} killed`).toContain(bCid)
      }
      if (spec.lvl === 135) {
        expect(ev.rawMonsterClassIds).toContain(723) // compiled duplicate cr_lancer8
      }
      evidences.push(ev)
    }

    expect(sawTorch400).toBe(true)
    expect(sawStdCount).toBe(1) // 1P => 1x Standard of Heroes
    expect(sawAnni381).toBe(true)

    const cov = computePandemoniumWorldEventCoverage(evidences)
    expect(cov.complete).toBe(true)
    expect(cov.levelCoveredCount).toBe(4)
    expect(cov.classCoveredCount).toBe(31)
    expect(cov.bossKilledCount).toBe(7)
    expect(cov.summonClassCoveredCount).toBe(11)
    expect(cov.monAiCoveredCount).toBe(4)
  }, 60_000)

  it('15. R2 regressions: live C2S 0x33 SoJ sell, DClone rollback, F3 fallbackAiByClass, F5 direct guards, F6 Normal anchor, MINOR-3..6', () => {
    // (a) F3: single-boss fallbackAiByClass matches D2Game.dll gpAiTable[144..147]
    const mkBossEv = (cid: number) =>
      ({
        difficulty: 2,
        levelIds: new Set([136]),
        rawMonsterClassIds: new Set([cid]),
        quest: { killedMonsterClassIds: new Set<number>() },
      }) as unknown as Parameters<typeof computePandemoniumWorldEventCoverage>[0][number]
    expect(computePandemoniumWorldEventCoverage([mkBossEv(706)]).monAiCoveredIds).toEqual([144])
    expect(computePandemoniumWorldEventCoverage([mkBossEv(709)]).monAiCoveredIds).toEqual([145])
    expect(computePandemoniumWorldEventCoverage([mkBossEv(704)]).monAiCoveredIds).toEqual([146])
    expect(computePandemoniumWorldEventCoverage([mkBossEv(705)]).monAiCoveredIds).toEqual([147])

    // (b) MINOR-4: disabled controller ctor does NOT consume caller rollLimited
    let rngCalls = 0
    const disabledCtrl = new BattleNetEventsController113c({
      enableBattleNetEvents: false,
      difficulty: 2,
      gameInitSeed: 77,
      rollLimited: (n) => {
        rngCalls++
        return n > 0 ? 0 : 0
      },
    })
    expect(disabledCtrl.enabled).toBe(false)
    expect(rngCalls).toBe(0)

    // (c) F6: onPresetUnit is strictly Hell-only (difficulty === 2) even when enabled === true
    for (const diff of [0, 1]) {
      const nonHell = new BattleNetEventsController113c({
        enableBattleNetEvents: true,
        difficulty: diff,
        gameInitSeed: 42,
      })
      const d133 = nonHell.onPresetUnit(133, { unitType: 2, classId: 0x18d, x: 50, y: 60 })
      expect(d133).toEqual({ suppressPreset: true, bossSpawns: [] })
      expect(nonHell.anchors.spawnedL133Lilith).toBe(false)
      const d136 = nonHell.onPresetUnit(136, { unitType: 2, classId: 0x1a, x: 100, y: 100 })
      expect(d136).toEqual({ suppressPreset: true, bossSpawns: [] })
      expect(nonHell.anchors.spawnedL136PrimeEvils).toBe(false)
    }

    // (d) MINOR-6: tryCubeTransmute reconciles externally set pGame+0x1DD4..0x1DE0 bits
    const extMem = makeFakeGameMem()
    const pFakeGame = 0x40000000
    extMem.setU32(pFakeGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L133, 1)
    extMem.setU32(pFakeGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L134, 1)
    extMem.setU32(pFakeGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136, 1)
    const extCtrl = new BattleNetEventsController113c({
      enableBattleNetEvents: true,
      difficulty: 2,
      gameInitSeed: 42,
      rollLimited: () => 0,
    })
    const keyRes = extCtrl.tryCubeTransmute(
      109,
      [
        { id: 1, code: 'pk1' },
        { id: 2, code: 'pk2' },
        { id: 3, code: 'pk3' },
      ],
      extMem,
      pFakeGame,
    )
    expect(keyRes).toMatchObject({ ok: true, destLevelId: 135 })
    const orgRes = extCtrl.tryCubeTransmute(
      109,
      [
        { id: 4, code: 'dhn' },
        { id: 5, code: 'bey' },
        { id: 6, code: 'mbr' },
      ],
      extMem,
      pFakeGame,
    )
    expect(orgRes).toEqual({ ok: false, reason: 'uber_tristram_portal_already_open', recipe: 'organs' })

    // (e) MINOR-3: parsePlayRecordingBundle113c rejects unknown keys; buildOracleScenarioJson fails closed on frame overflow
    const baseBundle = JSON.parse(
      readFileSync(
        resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/k9-uber-diabloclone-annihilus.d2play.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    const baseSc = baseBundle.scenario as Record<string, unknown>
    expect(() =>
      parsePlayRecordingBundle113c({
        ...baseBundle,
        scenario: { ...baseSc, oracleSpawnPortal: [{ frame: 5, destLevel: 133, extra: 1 }] },
      }),
    ).toThrow(/malformed/i)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...baseBundle,
        scenario: { ...baseSc, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 1, dy: 0, extra: 1 }] },
      }),
    ).toThrow(/malformed/i)
    const validBundle = parsePlayRecordingBundle113c(baseBundle)
    expect(() =>
      buildOracleScenarioJson(
        {
          ...validBundle,
          scenario: {
            ...validBundle.scenario,
            oracleSpawnPortal: [{ frame: validBundle.scenario.frames, destLevel: 133 }],
          },
        },
        'overflow-portal',
        'save.d2s',
      ),
    ).toThrow(RangeError)
    expect(() =>
      buildOracleScenarioJson(
        {
          ...validBundle,
          scenario: {
            ...validBundle.scenario,
            oracleSpawnMonster: [{ frame: validBundle.scenario.frames, classId: 333, dx: 1, dy: 0 }],
          },
        },
        'overflow-monster',
        'save.d2s',
      ),
    ).toThrow(RangeError)

    // (f) MINOR-5: checkPandemoniumWorldEventGate PASS / FAIL / skip
    const fullManifest = {
      recordings: REQUIRED_PANDEMONIUM_RECORDING_NAMES_113C.map((name) => ({
        name,
        cellId: name,
        outcome: 'zero-divergence',
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
      })),
    } as unknown as Parameters<typeof checkPandemoniumWorldEventGate>[1]['botManifest']
    const okReport = {
      tier2: {
        combined: {
          pandemoniumWorldEvent: {
            hellRecordingCount: 5,
            missingLevelIds: [],
            missingClassIds: [],
            missingBossKilledIds: [],
            missingSummonClassIds: [],
            missingMonAiIds: [],
          },
        },
      },
    } as unknown as Parameters<typeof checkPandemoniumWorldEventGate>[0]
    expect(checkPandemoniumWorldEventGate(okReport, { botManifest: fullManifest })).toEqual({
      applicable: true,
      violations: [],
    })
    expect(checkPandemoniumWorldEventGate(okReport, { botManifest: { recordings: [] } as never, skip: true })).toEqual({
      applicable: false,
      violations: [],
    })
    const badGate = checkPandemoniumWorldEventGate(
      {
        tier2: {
          combined: {
            pandemoniumWorldEvent: {
              hellRecordingCount: 4,
              missingLevelIds: [136],
              missingClassIds: [704],
              missingBossKilledIds: [704],
              missingSummonClassIds: [733],
              missingMonAiIds: [146],
            },
          },
        },
      } as unknown as Parameters<typeof checkPandemoniumWorldEventGate>[0],
      { botManifest: { recordings: fullManifest.recordings.slice(0, 4) } as never },
    )
    expect(badGate.applicable).toBe(true)
    expect(badGate.violations.length).toBeGreaterThanOrEqual(6)

    // (g) Live C2S 0x33 vendor SoJ sell (#122 -> S2C 0x5A [0x11, 0x12]) + non-SoJ negative +
    //     F4 DClone failed-placement rollback + F5 direct spawnOracle* RangeError guards
    const sellRingViaC2s33 = (uniqueId: number) => {
      const env = bootHellBridge({
        saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
        areaId: 1,
        act: 0,
        initSeed: 42,
        enableBattleNetEvents: true,
        initialSojCount: 99,
        walkThreshold: 100,
      })
      const m = env.bridge.m
      const pInv = m.u32((env.pPlayer + 0x60) >>> 0) >>> 0
      let pRing = 0
      let ringId = 0
      let pIt = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
      let g = 0
      while (pIt !== 0 && g++ < 512) {
        if (
          decodeFourCc(ITEMS_GetBaseCode113c(m, pIt) >>> 0) === 'rin' &&
          ITEMS_GetItemQuality113c(m, pIt) === 7
        ) {
          pRing = pIt
          ringId = m.u32((pIt + 0x0c) >>> 0) >>> 0
          break
        }
        pIt = INVENTORY_GetNextItem113c(m, pIt) >>> 0
      }
      expect(pRing).toBeGreaterThan(0)
      if (uniqueId !== 122) {
        const pRingData = m.u32((pRing + 0x14) >>> 0) >>> 0
        m.setU32((pRingData + 0x28) >>> 0, uniqueId >>> 0)
      }
      let npcId = 0
      for (let b = 0; b < 128 && npcId === 0; b++) {
        let pMon = m.u32((env.pGame + 0x1320 + (b << 2)) >>> 0) >>> 0
        let mg = 0
        while (pMon !== 0 && mg++ < 512) {
          const cid = m.u32((pMon + 0x04) >>> 0) | 0
          if (cid === 148 || cid === 154) {
            npcId = m.u32((pMon + 0x0c) >>> 0) >>> 0
            break
          }
          pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
        }
      }
      expect(npcId).toBeGreaterThan(0)
      m.setU32((env.pPlayer + 0x64) >>> 0, npcId)
      m.setU32((env.pPlayer + 0x68) >>> 0, 1)
      m.setU8((env.pPlayer + 0x6c) >>> 0, 1)
      const p38 = new Uint8Array(13)
      const dv38 = new DataView(p38.buffer)
      p38[0] = 0x38
      dv38.setUint32(1, 1, true)
      dv38.setUint32(5, npcId, true)
      env.bridge.feedC2SPacket(env.clientId, p38)
      env.bridge.stepFrame()
      env.bridge.drainUncompressedS2CPackets()
      const p33 = new Uint8Array(17)
      const dv33 = new DataView(p33.buffer)
      p33[0] = 0x33
      dv33.setUint32(1, npcId, true)
      dv33.setUint32(5, ringId, true)
      env.bridge.feedC2SPacket(env.clientId, p33)
      env.bridge.stepFrame()
      env.bridge.stepFrame()
      const ev5a = env.bridge
        .drainUncompressedS2CPackets()
        .map((r) => r.bytes)
        .filter((b) => b.byteLength === 40 && b[0] === 0x5a && (b[1] === 0x11 || b[1] === 0x12))
      return { env, ev5a }
    }
    const nonSoj = sellRingViaC2s33(121)
    expect(nonSoj.ev5a).toHaveLength(0)
    expect(nonSoj.env.bridge.battleNetEvents.worldEvent.diabloWalks).toBe(false)

    const soj = sellRingViaC2s33(122)
    expect(soj.ev5a.map((b) => b[1])).toEqual([0x11, 0x12])
    expect(soj.env.bridge.battleNetEvents.worldEvent.diabloWalks).toBe(true)
    expect(
      soj.env.bridge.m.u32((soj.env.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0),
    ).toBe(100)

    // F4 rollback on failed placement + next valid SuperUnique spawns 333
    const m = soj.env.bridge.m
    const pRoom = UNITS_GetRoom113c(m, soj.env.pPlayer) >>> 0
    expect(MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(m, soj.env.pGame, pRoom, 0, 0, 0)).toBe(0)
    expect(soj.env.bridge.battleNetEvents.worldEvent.dcloneSpawned).toBe(false)
    expect(soj.env.bridge.battleNetEvents.worldEvent.replacedSuperUniqueId).toBeNull()
    expect(m.u8((soj.env.pGame + 0x1d30) >>> 0) & 1).toBe(0)
    const pDclone = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
      m,
      soj.env.pGame,
      pRoom,
      (UNITS_GetX113c(m, soj.env.pPlayer) + 2) | 0,
      UNITS_GetY113c(m, soj.env.pPlayer) | 0,
      1,
    )
    expect(pDclone).toBeGreaterThan(0)
    expect(m.u32((pDclone + 0x04) >>> 0)).toBe(333)

    // F5 direct spawnOraclePortal / spawnOracleMonster RangeError guards
    expect(() => soj.env.bridge.spawnOracleMonster(333, 2, 0, 4, -1)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOracleMonster(333, 2, 0, 4, 0x10000)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOracleMonster(333, 1.5, 0, 4, 0)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOracleMonster(333, 257, 0, 4, 0)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOraclePortal(39, 2, 0, 0x3c, 2 as unknown as 0 | 1)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOraclePortal(39, 2, 0, 61 as unknown as 0x3c, 0)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOraclePortal(39, 1.5, 0, 0x3c, 0)).toThrow(RangeError)
    expect(() => soj.env.bridge.spawnOraclePortal(39, -257, 0, 0x3c, 0)).toThrow(RangeError)
  }, 60_000)
})
