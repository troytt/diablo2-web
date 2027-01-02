/**
 * `#2126` (M3 Tier 3 SP-Zero) focused regression tests for the 4 real-1.13c-DLL
 * kernel parity fixes documented in `kb/combat/d2game-reanimate-order-book-cost-and-dmg-ret-113c.md`:
 *
 * 1. `MONSTER_EndDeath113c` (`D2Game:0x6FC96040`, `world` branch):
 *    Refreshes the dying corpse onto LIFO `pRoom->pUpdateList` (`D2Common.#11090` -> `#10158`)
 *    BEFORE dispatching unit event `0x0d` (`ITEMEVENT_ReanimateCorpseAsReturned`, `0x6FCCE200`),
 *    so a newly spawned Returned is pushed ahead of the corpse and flushes `0xAC/0xAA/0x6D`
 *    before the corpse's `0x69/0xA7 0xAD`.
 * 2. `ITEMS_ComputeTransactionCost113c` (`D2Common:0x6FD78E80`, `itemType === 0x12` book branch):
 *    Adds `pItemsTxt->dwCost (+0xE0)` to `dwCostPerCharge * nStack` (`0x6FD7916C..0x6FD79175 ->
 *    0x6FD79001: add esi, eax`), yielding base `1250` and Akara sell `625` for a 20-charge `tbk`,
 *    with the obsolete K4 `C2S 0x32` book-cost pre-deduction workaround removed from
 *    `src/server/game/k4-quest-replay-113c.ts` so buys never double-charge `+dwCost`.
 * 3. `SUNITDMG_ApplyResistancesAndAbsorb113c` (`D2Game:0x6FCFC0B0`):
 *    With `bAttNonHireMon=1` and `dwLifeLeech (+0x38) > 0`, writes `total = baseTotal + dwLifeLeech`
 *    to `pDmg->dwDmgTotal (+0x4C)` and returns `total`, while reporting `baseTotal` to `dmgObs.ret`
 *    to match `0x6FCFC515..0x6FCFC52D` leftover `EAX` captured by `d2oracle.c`.
 * 4. `PLAYER_StepModeWalkOrRun` pending-target arrival (`src/server/game/replay-kernel-113c.ts:4752`):
 *    Invokes `PLAYER_StartModeOnUnit113c` (`0x6FC98430`) unconditionally even when `pTarget === 0`
 *    (target freed mid-run), dispatching `LOGGING_WriteLockedEntry113c` (`D2Common:0x6FD62C00`) 1:1.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { getDefault113cItemDataTables } from '../../src/netproto/index.ts'
import {
  ITEMS_CheckItemTypeIdMem113c,
  ITEMS_ComputeTransactionCost113c,
} from '../../src/server/common/items.ts'
import { D2COMMON_LOG_LOCK_VA_113C } from '../../src/server/common/logging.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../src/server/common/unit.ts'
import {
  registerFrameDmgObserver113c,
  type FrameDmgEvent113c,
} from '../../src/server/game/frame-observers-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import { UNITEVENT_RegisterTimerOrItemEventNode113c } from '../../src/server/game/k2-gap-itemdef-113c.ts'
import { PLAYER_GetQuestRecordForDifficulty_6FC21020_113c } from '../../src/server/game/k2-laneH-0x6fc2-w1-113c.ts'
import {
  MONSTER_EndDeath113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { getOrHydrateSliceWorld113c } from '../../src/server/game/replay-kernel-113c.ts'
import {
  D2ActiveRoomStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2UnitStrc,
} from '../../src/server/mem/layout.generated.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_OBJECT,
  encodeLeftSkillOnUnit,
  encodeUseInventoryItem,
  readActiveUnits,
  readPlayerInventoryItems,
  readPlayerState,
} from '../../tools/oracle/bot/index.ts'
import {
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../tools/oracle/import-play-recording.ts'
import {
  k6S2SnapshotPath113c,
  loadK6S2Golden113c,
  loadK6S2Scenario113c,
} from '../../tools/oracle/k6-s2/k6-s2-replay.ts'
import {
  bootFromSnapshot113c,
  diffFrame113c,
  loadSnapshotFile113c,
  sampleFrame113c,
  stepFrame113c,
} from '../../tools/oracle/kern-replay/replay-113c.ts'
import { createUnitStateProbe } from '../../tools/oracle/rerecord-play-recordings.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const HELL_RESPEC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/t3/b9-a1-hell-respec.d2s')
const B12_ITEMS_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/t3/b12-items-stack-cube-thrown.d2s')
const K9_CORE_CUBE_BUNDLE = resolve(
  REPO_ROOT,
  'tests/fixtures/oracle/play/bot-recordings/k9-core-socket-runeword-cube.d2play.json',
)
const K9_CORE_CUBE_TRACE = resolve(
  REPO_ROOT,
  'tests/fixtures/oracle/play/bot-recordings/k9-core-socket-runeword-cube.dll-trace.ndjson.gz',
)

let cachedBootstrapPromise:
  | Promise<ReturnType<typeof createAreaBootstrapResolver>>
  | undefined

function getCachedAreaBootstrapResolver() {
  if (cachedBootstrapPromise === undefined) {
    cachedBootstrapPromise = loadMapServiceFromDir(TILES_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedBootstrapPromise
}

function collectRoomUpdateList(m: LocalKernelD2gsAdapter113c['bridge']['m'], pRoom: number): number[] {
  const out: number[] = []
  let cur = m.get(pRoom, D2ActiveRoomStrc.pUpdateList) >>> 0
  const seen = new Set<number>()
  while (cur !== 0 && !seen.has(cur)) {
    seen.add(cur)
    out.push(cur)
    cur = m.get(cur, D2UnitStrc.pRoomUpdateNext) >>> 0
  }
  return out
}

describe('[#2126] M3 Tier 3 kernel parity fixes (1.13c)', () => {
  it('MONSTER_EndDeath113c (0x6FC96040) pushes reanimated Returned ahead of corpse on LIFO pRoom->pUpdateList', async () => {
    const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
    const d2s = new Uint8Array(readFileSync(HELL_RESPEC_SAVE))
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables: getDefault113cItemDataTables(),
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const ownerGuid = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
    const world = getOrHydrateSliceWorld113c(m, pGame)
    expect(world.hasFullDrlg).not.toBeUndefined()

    const px = m.u16((m.get(pPlayer, D2UnitStrc.pPath) + 0x02) >>> 0)
    const py = m.u16((m.get(pPlayer, D2UnitStrc.pPath) + 0x06) >>> 0)
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0, // skeleton1
      x: px + 2,
      y: py,
      hp: 1,
      maxHp: 100,
    })

    const pRoom = UNITS_GetRoom113c(m, pMonster) >>> 0
    expect(pRoom).not.toBe(0)

    // Simulate dying monster finishing MONMODE_DEATH (0) cleanly with pUpdateList drained
    // and UNITFLAG_ISUPDATE (0x2000) clear before MONSTER_EndDeath runs.
    m.set(pRoom, D2ActiveRoomStrc.pUpdateList, 0)
    m.set(pMonster, D2UnitStrc.dwAnimMode, 0)
    m.set(pMonster, D2UnitStrc.dwFlags, (m.get(pMonster, D2UnitStrc.dwFlags) & ~0x2000) >>> 0)
    m.set(pMonster, D2UnitStrc.pRoomUpdateNext, 0)

    // Register event 0x0d -> ITEMEVENT_ReanimateCorpseAsReturned (0x6FCCE200) spawning Returned (classId 0)
    UNITEVENT_RegisterTimerOrItemEventNode113c(
      m,
      pMonster,
      pGame,
      0x0d,
      0,
      ownerGuid,
      0x6fcce200,
      0,
      ownerGuid,
    )

    MONSTER_EndDeath113c(world, pMonster)

    expect(m.get(pMonster, D2UnitStrc.dwAnimMode)).toBe(12)
    expect(STATES_CheckState113c(m, pMonster, 0xad)).not.toBe(0)
    const puCorpse = world.pathUnitByPtr.get(pMonster)
    if (puCorpse !== undefined) {
      expect(puCorpse.dwFlags >>> 0).toBe(m.get(pMonster, D2UnitStrc.dwFlags) >>> 0)
    }

    const updateList = collectRoomUpdateList(m, pRoom)
    const corpseIdx = updateList.indexOf(pMonster >>> 0)
    const spawnedIdx = updateList.findIndex(
      (ptr) => ptr !== (pMonster >>> 0) && m.get(ptr, D2UnitStrc.dwUnitType) === 1,
    )
    expect(spawnedIdx).toBeGreaterThanOrEqual(0)
    expect(corpseIdx).toBeGreaterThanOrEqual(0)
    // LIFO pRoom->pUpdateList: corpse refreshed BEFORE event 0x0d, Returned spawned DURING 0x0d
    // -> Returned is headward of corpse so S2C flushes 0xAC/0xAA/0x6D before corpse 0x69/0xA7 0xAD.
    expect(spawnedIdx).toBeLessThan(corpseIdx)
  })

  it('ITEMS_ComputeTransactionCost113c (0x6FD78E80) adds pItemsTxt->dwCost (+0xE0) for itemType 0x12 books', async () => {
    const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
    const d2s = new Uint8Array(readFileSync(HELL_RESPEC_SAVE))
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables: getDefault113cItemDataTables(),
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    const invTbks = readPlayerInventoryItems(adapter).filter(
      (it) => it.isInventory && it.code.trim() === 'tbk',
    )
    const fullTbkPtr = invTbks
      .map((it) => SUNIT_GetServerUnit113c(m, pGame, 4, it.unitId) >>> 0)
      .find((ptr) => ptr !== 0 && (STATLIST_GetUnitStat113c(m, ptr, 0x46, 0) | 0) === 20)
    expect(fullTbkPtr).toBeDefined()

    const pTbk = fullTbkPtr!
    expect(ITEMS_CheckItemTypeIdMem113c(m, pTbk, 0x12)).not.toBe(0)

    // Misc.txt tbk dwCost (+0xE0) = 250; Books.txt dwCostPerCharge (+0x14) = 50.
    // 20 charges -> base = 50 * 20 + 250 = 1250; Akara (148) buyMult=1024 -> 1250, sellMult=512 -> 625.
    const pQuestRecord = PLAYER_GetQuestRecordForDifficulty_6FC21020_113c(m, pPlayer, pGame)
    const buyCost20 = ITEMS_ComputeTransactionCost113c(m, pPlayer, pTbk, 2, pQuestRecord, 148, 0) | 0
    const sellCost20 = ITEMS_ComputeTransactionCost113c(m, pPlayer, pTbk, 2, pQuestRecord, 148, 1) | 0
    expect(buyCost20).toBe(1250)
    expect(sellCost20).toBe(625)

    // 1 charge -> base = 50 * 1 + 250 = 300; Akara sell = (300 * 512) >> 10 = 150.
    STATLIST_SetUnitStat113c(m, pTbk, 0x46, 1, 0)
    expect(ITEMS_ComputeTransactionCost113c(m, pPlayer, pTbk, 2, pQuestRecord, 148, 0) | 0).toBe(300)
    expect(ITEMS_ComputeTransactionCost113c(m, pPlayer, pTbk, 2, pQuestRecord, 148, 1) | 0).toBe(150)

    // 3 charges -> base = 50 * 3 + 250 = 400 (Akara buy = 400).
    STATLIST_SetUnitStat113c(m, pTbk, 0x46, 3, 0)
    expect(ITEMS_ComputeTransactionCost113c(m, pPlayer, pTbk, 0, pQuestRecord, 148, 0) | 0).toBe(400)

    // Also verify ibk (Tome of Identify, itemType 0x12): Misc.txt dwCost (+0xE0) = 200,
    // Books.txt dwCostPerCharge (+0x14) = 40 -> 2 charges = 200 + 80 = 280g (Akara buy = 280).
    const ibkItem = readPlayerInventoryItems(adapter).find(
      (it) => it.isInventory && it.code.trim() === 'ibk',
    )
    expect(ibkItem).toBeDefined()
    const pIbk = SUNIT_GetServerUnit113c(m, pGame, 4, ibkItem!.unitId) >>> 0
    expect(pIbk).not.toBe(0)
    expect(ITEMS_CheckItemTypeIdMem113c(m, pIbk, 0x12)).not.toBe(0)
    STATLIST_SetUnitStat113c(m, pIbk, 0x46, 2, 0)
    expect(ITEMS_ComputeTransactionCost113c(m, pPlayer, pIbk, 0, pQuestRecord, 148, 0) | 0).toBe(280)
    expect(ITEMS_ComputeTransactionCost113c(m, pPlayer, pIbk, 0, pQuestRecord, 148, 1) | 0).toBe(140)
  })

  it('C2S 0x32 book buys in k9-core-socket-runeword-cube (F235/F239) and k6s2-act5-harrogath-shenk-anya (F56) do not double-charge +dwCost', async () => {
    const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()

    // 1. k9-core-socket-runeword-cube: Akara C2S 0x32 buys ibk (nStack=2, 280g -> 49,720g at F235)
    //    and tbk (nStack=3, 400g -> 49,320g at F239) with zero packet/state divergence.
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(K9_CORE_CUBE_BUNDLE, 'utf8')))
    const oracleNdjson = gunzipSync(readFileSync(K9_CORE_CUBE_TRACE)).toString('utf8')
    const cmp = compareOracleWithRecording(oracleNdjson, bundle.d2cap, bundle.scenario.frames, {
      expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
    })
    const probe = createUnitStateProbe(oracleNdjson)
    const goldByFrame = new Map<number, number>()
    const replayed = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: (adapter) => {
        probe.onFrame(adapter)
        const frame = adapter.bridge.frame
        if (frame === 234 || frame === 235 || frame === 238 || frame === 239) {
          goldByFrame.set(frame, readPlayerState(adapter).gold)
        }
      },
      onAfterReplay: probe.onAfterReplay,
    })
    const stateDiv = probe.finish()
    expect(replayed.firstMismatch).toBeNull()
    expect(strictLockstepViolations(cmp)).toEqual([])
    expect(cmp.firstDivergence).toBeNull()
    expect(stateDiv).toBeNull()
    expect(goldByFrame.get(234)).toBe(50000)
    expect(goldByFrame.get(235)).toBe(49720) // -280g (ibk nStack=2), not double-charged -480g
    expect(goldByFrame.get(238)).toBe(49720)
    expect(goldByFrame.get(239)).toBe(49320) // -400g (tbk nStack=3), not double-charged -650g

    // 2. k6s2-act5-harrogath-shenk-anya: Malah C2S 0x32 buys tbk at F56 (350,000g -> 349,300g, -700g)
    //    matching the real 1.13c DLL golden strictly with no double-deduction.
    const k6Name = 'k6s2-act5-harrogath-shenk-anya'
    const golden = loadK6S2Golden113c(k6Name)
    const scenario = loadK6S2Scenario113c(k6Name)
    const saveBytes =
      scenario.save !== undefined
        ? new Uint8Array(readFileSync(resolve(REPO_ROOT, scenario.save)))
        : undefined
    const snap = loadSnapshotFile113c(k6S2SnapshotPath113c(k6Name, 2))
    const world = bootFromSnapshot113c(snap, saveBytes)
    const header = golden.header
    const goldStatIdx = 8 + header.statIds.indexOf(14)
    expect(goldStatIdx).toBeGreaterThanOrEqual(8)

    let goldF55 = -1
    let goldF56 = -1
    for (let f = 3; f <= 60; f++) {
      const packets = scenario.inputs
        .filter((inp) => inp.frame === f)
        .map((inp) => {
          const clean = inp.c2s.replace(/\s+/g, '')
          const bytes = new Uint8Array(clean.length >>> 1)
          for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
          }
          return bytes
        })
      stepFrame113c(world, packets)
      const g = golden.frames.get(f)
      expect(g).toBeDefined()
      const sample = sampleFrame113c(world, header)
      expect(diffFrame113c(g!, sample, header, 'strict')).toBeNull()
      const p0 = sample.t0?.[0]
      if (f === 55 && p0 !== undefined) goldF55 = p0[goldStatIdx]!
      if (f === 56 && p0 !== undefined) goldF56 = p0[goldStatIdx]!
    }
    expect(goldF55).toBe(350000)
    expect(goldF56).toBe(349300) // -700g (exact Malah tbk buy), not double-charged
  })

  it('SUNITDMG_ApplyResistancesAndAbsorb113c (0x6FCFC0B0) keeps dwDmgTotal/JS return = total while dmgObs.ret = baseTotal (EAX)', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0, // non-hireling hostile monster -> bAttNonHireMon = 1
      x: 4504,
      y: 4500,
      hp: 500,
      maxHp: 500,
    })

    // Zero out PDR/MDR/phys res so phys=305 and dwLifeLeech (+0x38)=4 pass through cleanly in Normal.
    STATLIST_SetUnitStat113c(m, pPlayer, 34, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 35, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 36, 0, 0)

    const pDmgNonDll = m.alloc(D2DamageStrc_SIZE) >>> 0
    const pDmgDll = m.alloc(D2DamageStrc_SIZE) >>> 0
    const pDmgNoLeech = m.alloc(D2DamageStrc_SIZE) >>> 0
    for (const ptr of [pDmgNonDll, pDmgDll, pDmgNoLeech]) {
      m.fill(ptr, D2DamageStrc_SIZE, 0)
      m.set(ptr, D2DamageStrc.dwPhysDamage, 305)
    }
    m.set(pDmgNonDll, D2DamageStrc.dwLifeLeech, 4)
    m.set(pDmgDll, D2DamageStrc.dwLifeLeech, 4)

    const observed: FrameDmgEvent113c[] = []
    registerFrameDmgObserver113c((ev) => observed.push(ev))
    try {
      const retNonDll =
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmgNonDll, pGame, false) | 0
      const retDll =
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, pGame, pMonster, pPlayer, pDmgDll, true) | 0
      const retNoLeech =
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmgNoLeech, pGame, false) | 0

      expect(m.get(pDmgNonDll, D2DamageStrc.dwDmgTotal) | 0).toBe(309)
      expect(retNonDll).toBe(309)
      expect(m.get(pDmgDll, D2DamageStrc.dwDmgTotal) | 0).toBe(309)
      expect(retDll).toBe(309)

      expect(observed).toHaveLength(3)
      // D2Game:0x6FCFC515..0x6FCFC52D leaves pre-life-drain baseTotal (305) in EAX while writing 309 to +0x4C.
      expect(observed[0]!.ret).toBe(305)
      expect(observed[1]!.ret).toBe(305)
      // Without dwLifeLeech, baseTotal === total === 305.
      expect(m.get(pDmgNoLeech, D2DamageStrc.dwDmgTotal) | 0).toBe(305)
      expect(retNoLeech).toBe(305)
      expect(observed[2]!.ret).toBe(305)
    } finally {
      registerFrameDmgObserver113c(null)
    }
  })

  it('replay-kernel-113c pending-target arrival calls PLAYER_StartModeOnUnit -> LOGGING_WriteLockedEntry (0x6FD62C00) when target is freed mid-run', async () => {
    const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
    const d2s = new Uint8Array(readFileSync(B12_ITEMS_SAVE))
    const driver = BotDriver.create({
      d2s,
      mapSeed: 1,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 600,
    })
    driver.stepFrames(3)

    // Take WP to L3 Cold Plains
    const wp = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 1 && o.classId === 119)
    expect(wp).toBeDefined()
    driver.walkTo(wp!.x, wp!.y, { arrivalRadius: 3, maxFrames: 200 })
    const wpOk = driver.useWaypoint(3, { maxFrames: 200 })
    expect(wpOk).toBe(true)

    const tbk = readPlayerInventoryItems(driver.adapter).find((it) => it.code === 'tbk')
    expect(tbk).toBeDefined()
    const p0 = readPlayerState(driver.adapter)
    driver.sendC2S(encodeUseInventoryItem(tbk!.unitId, p0.x, p0.y))
    driver.stepFrames(10)

    const tp1 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 59 && o.levelId === 3)
    expect(tp1).toBeDefined()
    driver.walkTo(tp1!.x + 12, tp1!.y, {
      arrivalRadius: 3,
      maxFrames: 120,
      allowedLevelIds: new Set([3]),
    })

    // Observe reads of D2COMMON_LOG_LOCK_VA_113C (0x6FDF1470), read exclusively by LOGGING_WriteLockedEntry113c (0x6FD62C00).
    const m = driver.adapter.bridge.m
    m.setU32(D2COMMON_LOG_LOCK_VA_113C, 0)
    let logLockReads = 0
    const origU32 = m.u32.bind(m)
    m.u32 = (addr: number): number => {
      if ((addr >>> 0) === D2COMMON_LOG_LOCK_VA_113C) {
        logLockReads++
      }
      return origU32(addr)
    }

    try {
      // Kick (skillId=1) pending-target on TP1 -> recast tome mid-run (C2S 0x20) freeing TP1 while running!
      driver.selectSkill('left', 1)
      driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_OBJECT, tp1!.unitId))
      driver.stepFrames(2)
      const pPlayer = driver.adapter.handle.getPlayerPtr()
      const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
      expect(m.u32((pPlayerData + 0x150) >>> 0)).not.toBe(0)

      const p2 = readPlayerState(driver.adapter)
      driver.sendC2S(encodeUseInventoryItem(tbk!.unitId, p2.x, p2.y))
      driver.stepFrames(30)

      expect(logLockReads).toBeGreaterThanOrEqual(1)
      expect(m.u32((pPlayerData + 0x150) >>> 0)).toBe(0)
    } finally {
      m.u32 = origU32
    }
  })
})
