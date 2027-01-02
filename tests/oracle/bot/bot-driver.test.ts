/**
 * Unit & full-DRLG smoke tests for the `#2055` deterministic headless gameplay bot (`tools/oracle/bot/`).
 *
 * Covers:
 * 1. Exact 1.13c C2S wire layouts vs `D2NET_C2S_PACKET_SIZES_6FBFABD8_113C`.
 * 2. Strict read-only purity of `kernel-observer.ts` (zero memory writes, zero RNG changes,
 *    zero lazy room allocations).
 * 3. Deterministic A* pathfinding (walls, closed doors, no corner-cutting, unloaded frontiers).
 * 4. End-to-end Rogue Encampment (L1) -> Blood Moor (L2) -> clear a monster room -> return to
 *    Rogue Encampment (L1) smoke run with mandatory byte-identical S2C replay self-check
 *    (`firstMismatch === null`).
 * 5. Double-run byte-identical C2S input & `.d2cap` determinism check.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { D2NET_C2S_PACKET_SIZES_6FBFABD8_113C } from '../../../src/server/game/c2s-packet-113c.ts'
import type { FieldLayout113c } from '../../../src/server/mem/layout.generated.ts'
import { writeD2sChecksum, type LocalAreaBootstrapResolver } from '../../../src/netproto/index.ts'
import { replayPlayRecording113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import { createUnitStateProbe } from '../../../tools/oracle/rerecord-play-recordings.ts'
import {
  BotDriver,
  C2S_NATIVE_SKILL_ITEM_GUID,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_TILE,
  COLLIDE_DOOR_BIT_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  READ_ONLY_KERNEL_ACCESS_WHITELIST,
  encodeAddStatPoint,
  encodeCainIdentifyAll,
  encodeInteractWithEntity,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodeRequestQuestLog,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeRunToUnit,
  encodeSelectSkill,
  encodeSpendSkillPoint,
  encodeSwapWeapons,
  encodeUpdatePlayerPos,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  encodeWalkToLocation,
  encodeWalkToUnit,
  encodeWaypointInteract,
  extractReadOnlyKernelView,
  findBestFrontierTile,
  findNearestWalkableTile,
  findPath,
  isPlayerWaypointUnlocked,
  readActLevels,
  readActiveRooms,
  readActiveUnits,
  readAllPlayerQuestWords,
  readGameRngSeeds,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerState,
  readUnlockedWaypointAreaIds,
  type LoadedCollisionWorld,
  type ObservedObject,
  type ReadOnlyKernelView,
  type ReadOnlyMemory113c,
} from '../../../tools/oracle/bot/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const SORC_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const RUN_HEADLESS_ORACLE = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const SMOKE_SEED = 0x13572468

function readU16LE(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8)) >>> 0
}

function readU32LE(b: Uint8Array, off: number): number {
  return (
    (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0
  )
}

function makeSyntheticGrid(
  width: number,
  height: number,
  cells: ReadonlyMap<string, number>,
  loadedFilter?: (x: number, y: number) => boolean,
): LoadedCollisionWorld {
  const getMask = (x: number, y: number): number | null => {
    const ix = x | 0
    const iy = y | 0
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return null
    if (loadedFilter !== undefined && !loadedFilter(ix, iy)) return null
    const v = cells.get(`${ix},${iy}`)
    return v !== undefined ? v : 0
  }
  return {
    rooms: [],
    minX: 0,
    minY: 0,
    maxX: width - 1,
    maxY: height - 1,
    getMask,
    getLevelIdAt: (x, y) => (getMask(x, y) !== null ? 1 : null),
    isWalkable: (x, y, mask = PLAYER_MOVE_COLLIDE_MASK_113C) => {
      const m = getMask(x, y)
      return m !== null && (m & mask) === 0
    },
  }
}

describe('[#2055] C2S packet encoders (1.13c wire parity)', () => {
  it('matches exact D2Net.dll 0x6FBFABD8 packet lengths and field encodings', () => {
    const samples: readonly Uint8Array[] = [
      encodeWalkToLocation(5100, 5050),
      encodeWalkToUnit(C2S_UNIT_TYPE_MONSTER, 42),
      encodeRunToLocation(5120, 5060),
      encodeRunToUnit(C2S_UNIT_TYPE_OBJECT, 7),
      encodeLeftSkillOnLocation(5100, 5050),
      encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 99),
      encodeRightSkillOnLocation(5100, 5050),
      encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 99),
      encodeInteractWithEntity(C2S_UNIT_TYPE_TILE, 12),
      encodePickupGroundItem(55, false),
      encodePickupInventoryToCursor(77),
      encodeUseInventoryItem(88, 5100, 5050),
      encodeUseBeltItem(99, false),
      encodeNpcInit(15),
      encodeNpcCancel(15),
      encodeNpcQuestMessage(15, 0x0123),
      encodeCainIdentifyAll(16),
      encodeNpcMenuRequest(0, 17, 77),
      encodeAddStatPoint(3, 1),
      encodeSpendSkillPoint(47),
      encodeSelectSkill('left', 47),
      encodeSelectSkill('right', 64),
      encodeRequestQuestLog(),
      encodeResurrectPlayer(),
      encodeWaypointInteract(21, 3),
      encodeUpdatePlayerPos(5100, 5050),
      encodeSwapWeapons(),
    ]

    for (let i = 0; i < samples.length; i++) {
      const pkt = samples[i]!
      const op = pkt[0]!
      expect(pkt.byteLength).toBe(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[op])
    }

    // Verify `C2S 0x3C`: bit 31 = left hand, 0 = right hand, +5..+8 = itemGuid
    const selLeft = encodeSelectSkill('left', 47)
    expect(readU32LE(selLeft, 1)).toBe((0x80000000 | 47) >>> 0)
    expect(readU32LE(selLeft, 5)).toBe(C2S_NATIVE_SKILL_ITEM_GUID)

    const selRight = encodeSelectSkill('right', 64)
    expect(readU32LE(selRight, 1)).toBe(64)
    expect(readU32LE(selRight, 5)).toBe(C2S_NATIVE_SKILL_ITEM_GUID)

    // Verify `C2S 0x31`: npcUid @1, scrollId @5, zero pad @7
    const msg31 = encodeNpcQuestMessage(0x1234, 0x0567)
    expect(readU32LE(msg31, 1)).toBe(0x1234)
    expect(readU16LE(msg31, 5)).toBe(0x0567)
    expect(readU16LE(msg31, 7)).toBe(0)

    // Verify `C2S 0x49`: wpUid @1, destLevelId @5, zero pad @7
    const wp49 = encodeWaypointInteract(0x000b, 27)
    expect(readU32LE(wp49, 1)).toBe(0x000b)
    expect(readU16LE(wp49, 5)).toBe(27)
    expect(readU16LE(wp49, 7)).toBe(0)
  })
})

describe('[#2055] Deterministic A* pathfinder', () => {
  it('routes around walls without diagonal corner-cutting and collects closed doors along path', () => {
    const cells = new Map<string, number>()
    // Vertical wall at x=5 with a single closed door opening at (5, 4)
    for (let y = 0; y < 10; y++) {
      cells.set(`5,${y}`, y === 4 ? COLLIDE_DOOR_BIT_113C : 0x0001)
    }
    const grid = makeSyntheticGrid(12, 10, cells)
    const closedDoor: ObservedObject = {
      unitId: 901,
      classId: 13,
      x: 5,
      y: 4,
      levelId: 29,
      roomPtr: 0x40001000,
      animMode: 0,
      isDoor: true,
      isClosedDoor: true,
      doorOrientation: 0,
      isWaypoint: false,
      isPortal: false,
      portalDestLevelId: 0,
      isStairWarpObject: false,
      operateFn: 1,
      subClass: 0,
    }

    const res = findPath(grid, { x: 1, y: 1 }, { x: 9, y: 8 }, {
      arrivalRadius: 0,
      closedDoors: [closedDoor],
    })
    expect(res.reachedGoal).toBe(true)
    expect(res.doorsAlongPath.map((d) => d.unitId)).toEqual([901])
    expect(res.path.some((p) => p.x === 5 && p.y === 4)).toBe(true)

    // Verify no diagonal corner cutting across walls: every diagonal step has passable cardinals
    for (let i = 1; i < res.path.length; i++) {
      const a = res.path[i - 1]!
      const b = res.path[i]!
      const dx = b.x - a.x
      const dy = b.y - a.y
      if (dx !== 0 && dy !== 0) {
        expect((grid.getMask(a.x + dx, a.y)! & 0x0001)).toBe(0)
        expect((grid.getMask(a.x, a.y + dy)! & 0x0001)).toBe(0)
      }
    }
  })

  it('selects deterministic frontier tiles when goal lies in an unloaded region', () => {
    const grid = makeSyntheticGrid(20, 20, new Map(), (x, y) => x < 10 && y < 10)
    const frontier = findBestFrontierTile(grid, { x: 2, y: 2 }, {
      biasTarget: { x: 18, y: 5 },
    })
    expect(frontier).not.toBeNull()
    expect(frontier!.x).toBeGreaterThanOrEqual(8)

    const partial = findPath(grid, { x: 2, y: 2 }, { x: 18, y: 5 }, { arrivalRadius: 1 })
    expect(partial.reachedGoal).toBe(false)
    expect(partial.goalTile.x).toBeGreaterThanOrEqual(8)

    const nearest = findNearestWalkableTile(grid, 9, 9, { maxRadius: 4 })
    expect(nearest).toEqual({ x: 9, y: 9 })
  })
})

describe('[#2055] Headless BotDriver full-DRLG purity, smoke run, replay & determinism', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let sorcD2s: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    expect(mapService.getDrlgBundleData()).not.toBeNull()
    resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    sorcD2s = new Uint8Array(readFileSync(SORC_SAVE_PATH))
  }, 60_000)

  it('enforces strict read-only purity in kernel-observer (0 writes, 0 RNG mutations, 0 lazy allocs)', () => {
    const driver = BotDriver.create({
      d2s: sorcD2s,
      mapSeed: SMOKE_SEED,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 200,
    })
    driver.stepFrames(2)

    const rawView = extractReadOnlyKernelView(driver.adapter)
    const seedsBefore = readGameRngSeeds(rawView)
    const roomsBefore = readActiveRooms(rawView).length
    const actLevelsBefore = readActLevels(rawView).map((l) => `${l.levelId}:${l.nRooms}`)

    let readOps = 0
    const strictReadOnlyMem: ReadOnlyMemory113c = {
      u8: (p: number) => {
        readOps++
        return rawView.m.u8(p)
      },
      u16: (p: number) => {
        readOps++
        return rawView.m.u16(p)
      },
      u32: (p: number) => {
        readOps++
        return rawView.m.u32(p)
      },
      get: (base: number, f: FieldLayout113c, index?: number) => {
        readOps++
        return rawView.m.get(base, f, index)
      },
    }
    const strictView: ReadOnlyKernelView = {
      m: strictReadOnlyMem,
      pGame: rawView.pGame,
      pPlayer: rawView.pPlayer,
      frame: rawView.frame,
      act: rawView.act,
      areaId: rawView.areaId,
      difficulty: rawView.difficulty,
    }

    const plr = readPlayerState(strictView)
    const quests = readAllPlayerQuestWords(strictView)
    const wps = readUnlockedWaypointAreaIds(strictView)
    const inv = readPlayerInventoryItems(strictView)
    const rooms = readActiveRooms(strictView)
    const grid = readLoadedCollisionGrid(strictView)
    const units = readActiveUnits(strictView)
    const actLevels = readActLevels(strictView)
    const townRoom2s = readGeneratedLevelRooms(strictView, 1)

    expect(READ_ONLY_KERNEL_ACCESS_WHITELIST.D2GameStrc.pTileList).toBe(0x1b20)
    expect(readOps).toBeGreaterThan(100)
    expect(plr.areaId).toBe(1)
    expect(plr.hp).toBeGreaterThan(0)
    expect(plr.learnedSkills.length).toBeGreaterThan(0)
    expect(quests.length).toBe(48)
    expect(isPlayerWaypointUnlocked(strictView, 1)).toBe(true)
    expect(wps).toContain(1)
    expect(inv.length).toBeGreaterThanOrEqual(0)
    expect(rooms.length).toBe(roomsBefore)
    expect(grid.rooms.length).toBeGreaterThan(0)
    expect(units.npcs.length).toBeGreaterThan(0)
    // Verify town NPCs are NEVER flagged hostile
    for (let i = 0; i < units.npcs.length; i++) {
      expect(units.npcs[i]!.isHostile).toBe(false)
      expect(units.npcs[i]!.isNpc).toBe(true)
    }
    expect(actLevels.map((l) => `${l.levelId}:${l.nRooms}`)).toEqual(actLevelsBefore)
    expect(townRoom2s.length).toBeGreaterThan(0)

    // Game RNG seeds and active room count are completely untouched.
    expect(readGameRngSeeds(rawView)).toEqual(seedsBefore)
    expect(readActiveRooms(rawView).length).toBe(roomsBefore)
  }, 60_000)

  it('runs Rogue Encampment -> Blood Moor -> clear monster room -> return to town with byte-identical replay & double-run C2S determinism', () => {
    const runSmokeGoal = (name: string) => {
      const driver = BotDriver.create({
        d2s: sorcD2s,
        mapSeed: SMOKE_SEED,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 2500,
      })

      // Step 1 settle frame and checkpoint quest log (`C2S 0x40`).
      driver.stepFrames(1)
      expect(driver.currentAreaId).toBe(1)
      driver.checkpointQuestLog()

      // Walk out of Rogue Encampment (L1) into Blood Moor (L2) purely via C2S 0x03.
      const enteredBloodMoor = driver.navigateToAdjacentOutdoorLevel(2, {
        maxFrames: 900,
        penetrateSubtiles: 12,
      })
      expect(enteredBloodMoor).toBe(true)
      expect(driver.currentAreaId).toBe(2)

      // Locate and clear a populated Blood Moor monster room purely via C2S skills/movement.
      const clearRes = driver.clearRoom({
        maxFrames: 700,
        findPopulatedRoomIfEmpty: true,
      })
      expect(clearRes.killedCount).toBeGreaterThan(0)
      expect(clearRes.remainingCount).toBe(0)

      // Return on foot from Blood Moor (L2) back to Rogue Encampment (L1).
      const returnedToTown = driver.navigateToAdjacentOutdoorLevel(1, {
        maxFrames: 900,
        penetrateSubtiles: 8,
      })
      expect(returnedToTown).toBe(true)
      expect(driver.currentAreaId).toBe(1)

      driver.checkpointQuestLog()

      // Mandatory export + byte-identical replay self-check (throws if firstMismatch !== null).
      const exported = driver.finishAndExport(name)
      return {
        killedCount: clearRes.killedCount,
        frames: driver.frame,
        packetsSent: driver.packetsSent,
        bundle: exported.bundle,
        replay: exported.replay,
      }
    }

    const runA = runSmokeGoal('bot-smoke-a1-blood-moor')
    expect(runA.replay.firstMismatch).toBeNull()
    expect(runA.bundle.scenario.inputs.length).toBeGreaterThan(0)
    expect(runA.replay.s2cPacketsActual).toBe(runA.replay.s2cPacketsExpected)

    // Double-run determinism check: exact same inputs & S2C .d2cap stream byte-for-byte!
    const runB = runSmokeGoal('bot-smoke-a1-blood-moor')
    expect(runB.replay.firstMismatch).toBeNull()
    expect(runB.killedCount).toBe(runA.killedCount)
    expect(runB.frames).toBe(runA.frames)
    expect(runB.bundle.scenario.inputs).toEqual(runA.bundle.scenario.inputs)
    expect(runB.bundle.d2cap).toBe(runA.bundle.d2cap)
  }, 120_000)

  it('exercises NPC 3-way handshake (Akara) and UNIT_TILE warp transitions (Blood Moor <-> Den of Evil)', () => {
    const driver = BotDriver.create({
      d2s: sorcD2s,
      mapSeed: SMOKE_SEED,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 3000,
    })
    driver.stepFrames(1)

    // Talk to Akara (hcIdx = 148) via full C2S 0x13 -> 0x2F -> 0x30 handshake.
    expect(driver.talkToNpc(148)).toBe(true)
    expect(driver.observePlayer().isInteracting).toBe(false)

    // Walk into Blood Moor (L2) and enter Den of Evil (L8) via real UNIT_TILE (unitType=5).
    expect(driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 900 })).toBe(true)
    expect(driver.enterWarp({ destLevelId: 8 }, { maxFrames: 900 })).toBe(true)
    expect(driver.currentAreaId).toBe(8)

    // Exit Den of Evil (L8) back into Blood Moor (L2) via its return UNIT_TILE.
    expect(driver.enterWarp({ destLevelId: 2 }, { maxFrames: 300 })).toBe(true)
    expect(driver.currentAreaId).toBe(2)

    const exported = driver.finishAndExport('bot-smoke-npc-and-warp')
    expect(exported.replay.firstMismatch).toBeNull()
  }, 120_000)

  it(
    'matches the real 1.13c DLL via headless Wine with 0 S2C and 0 unit-state divergences on the Blood Moor smoke run',
    () => {
      expect(isOracleToolchainAvailable113c()).toBe(true)
      expect(existsSync(RUN_HEADLESS_ORACLE)).toBe(true)

      const driver = BotDriver.create({
        d2s: sorcD2s,
        mapSeed: SMOKE_SEED,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 2500,
      })
      driver.stepFrames(1)
      expect(driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 900 })).toBe(true)
      const clearRes = driver.clearRoom({ maxFrames: 700 })
      expect(clearRes.killedCount).toBeGreaterThan(0)
      expect(driver.navigateToAdjacentOutdoorLevel(1, { maxFrames: 900 })).toBe(true)
      driver.checkpointQuestLog()

      const exported = driver.finishAndExport('bot-smoke-a1-blood-moor-dll')
      expect(exported.replay.firstMismatch).toBeNull()
      const bundle = exported.bundle

      const workDir = mkdtempSync(join(tmpdir(), 'd2bot-smoke-'))
      try {
        const savePath = join(workDir, 'smoke.d2s')
        const scenarioPath = join(workDir, 'smoke.scenario.json')
        const outTracePath = join(workDir, 'smoke.trace.ndjson')
        writeFileSync(savePath, Buffer.from(bundle.d2sBase64, 'base64'))
        writeFileSync(
          scenarioPath,
          JSON.stringify(buildOracleScenarioJson(bundle, 'bot-smoke-a1-blood-moor', savePath)),
        )

        execFileSync('bash', [RUN_HEADLESS_ORACLE, scenarioPath, outTracePath], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 60_000,
          env: { ...process.env, ORACLE_PREFIX: '' },
        })

        const oracleText = readFileSync(outTracePath, 'utf8')
        const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
        expect(cmp.framesCompared).toBeGreaterThan(0)
        expect(cmp.firstDivergence).toBeNull()
        expect(strictLockstepViolations(cmp)).toEqual([])
        expect(cmp.matchingFrames).toBe(cmp.framesCompared)

        const probe = createUnitStateProbe(oracleText)
        const probedReplay = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        expect(probedReplay.firstMismatch).toBeNull()
        expect(probe.finish()).toBeNull()
      } finally {
        rmSync(workDir, { recursive: true, force: true })
      }
    },
    90_000,
  )

  it(
    'exercises useWaypoint (unlit wilderness ignition + 250-frame cooldown guard & wait)',
    () => {
      // Part 1: 250-frame (10,000ms = 0x2710) pPlayerData+0x160 cooldown guard & automatic wait
      // (`k2-w14b1-113c.ts:4851`) on a save with Cold Plains (L3, waypoint bit 1) unlocked.
      const d2sWithColdPlainsWp = new Uint8Array(sorcD2s)
      let wsIdx = -1
      for (let i = 0; i < d2sWithColdPlainsWp.length - 12; i++) {
        if (d2sWithColdPlainsWp[i] === 0x57 && d2sWithColdPlainsWp[i + 1] === 0x53) {
          wsIdx = i
          break
        }
      }
      expect(wsIdx).toBeGreaterThan(0)
      d2sWithColdPlainsWp[wsIdx + 10] = (d2sWithColdPlainsWp[wsIdx + 10]! | 0x02) & 0xff
      writeD2sChecksum(d2sWithColdPlainsWp)

      const cdDriver = BotDriver.create({
        d2s: d2sWithColdPlainsWp,
        mapSeed: SMOKE_SEED,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1000,
      })
      cdDriver.stepFrames(1)
      expect(isPlayerWaypointUnlocked(cdDriver.adapter, 3)).toBe(true)

      // Simulate an active server waypoint/hostile-delay tick (`pPlayerData+0x160 = [0x6FD18D10]`).
      const mem = cdDriver.adapter.bridge.m
      const pPlayer = cdDriver.adapter.handle.getPlayerPtr() >>> 0
      const pPlayerData = mem.u32((pPlayer + 0x14) >>> 0) >>> 0
      const curTick = mem.u32(READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2GAME_TICK_COUNT_VA) >>> 0
      const cooldownStartFrame = cdDriver.frame
      mem.setU32(
        (pPlayerData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PlayerDataStrc.dwLastWaypointOrPortalTick) >>> 0,
        curTick,
      )
      expect(cdDriver.observePlayer().waypointCooldownRemainingMs).toBe(10_000)

      // A budget too short to outwait the 250-frame cooldown returns false cleanly without
      // emitting premature C2S 0x49.
      expect(cdDriver.useWaypoint(3, { maxFrames: 40 })).toBe(false)
      expect(cdDriver.currentAreaId).toBe(1)
      expect(cdDriver.observePlayer().waypointCooldownRemainingMs).toBeGreaterThan(0)

      // With sufficient budget, useWaypoint waits out the remaining 250-frame cooldown, opens
      // S2C 0x63, and jumps cleanly to Cold Plains (L3).
      expect(cdDriver.useWaypoint(3, { maxFrames: 400 })).toBe(true)
      expect(cdDriver.currentAreaId).toBe(3)
      expect(cdDriver.frame - cooldownStartFrame).toBeGreaterThanOrEqual(250)
      expect(cdDriver.observePlayer().waypointCooldownRemainingMs).toBe(0)

      // Part 2: Pure zero-mutation unlit wilderness waypoint activation
      // (`animMode 0 -> 1` ignition -> second `C2S 0x13` -> `S2C 0x63` -> `C2S 0x49` jump)
      // + byte-identical replay self-check.
      const driver = BotDriver.create({
        d2s: sorcD2s,
        mapSeed: SMOKE_SEED,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 4000,
      })
      driver.stepFrames(1)

      // Walk Rogue Encampment (L1) -> Blood Moor (L2) -> Cold Plains (L3).
      expect(driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 900 })).toBe(true)
      expect(driver.navigateToAdjacentOutdoorLevel(3, { maxFrames: 1200 })).toBe(true)
      expect(driver.currentAreaId).toBe(3)
      expect(isPlayerWaypointUnlocked(driver.adapter, 3)).toBe(false)

      // Activate the unlit Cold Plains wilderness waypoint (animMode 0 -> 1 -> open S2C 0x63)
      // and jump back to Rogue Encampment (L1), then return to Cold Plains (L3).
      expect(driver.useWaypoint(1, { maxFrames: 900 })).toBe(true)
      expect(driver.currentAreaId).toBe(1)
      expect(isPlayerWaypointUnlocked(driver.adapter, 3)).toBe(true)

      expect(driver.useWaypoint(3, { maxFrames: 450 })).toBe(true)
      expect(driver.currentAreaId).toBe(3)

      const exported = driver.finishAndExport('bot-smoke-waypoint-wilderness')
      expect(exported.replay.firstMismatch).toBeNull()
    },
    120_000,
  )

  it('enforces maxFrames budget boundaries cleanly with 0 watchdog crashes and 0 unstepped trailing C2S', () => {
    const MAX_F = 30
    const driver = BotDriver.create({
      d2s: sorcD2s,
      mapSeed: SMOKE_SEED,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: MAX_F,
    })
    driver.stepFrames(1)

    // Advance near the watchdog boundary and exercise bounded actions up to and at maxFrames.
    const plrStart = driver.observePlayer()
    const farWalk = driver.walkTo(plrStart.x + 80, plrStart.y + 80, { maxFrames: 15 })
    expect(farWalk.reached).toBe(false)
    expect(driver.frame).toBeLessThanOrEqual(MAX_F)

    // Unreachable / out-of-budget operateObject must return false (never false-positive true).
    const townWp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint)
    expect(townWp).toBeDefined()
    // Walk away or give a tiny 1-frame budget far from waypoint / Akara.
    const tightOperate = driver.operateObject({ unitId: townWp!.unitId }, { maxFrames: 1 })
    if (Math.max(Math.abs(driver.observePlayer().x - townWp!.x), Math.abs(driver.observePlayer().y - townWp!.y)) > 5) {
      expect(tightOperate).toBe(false)
    }
    expect(driver.frame).toBeLessThanOrEqual(MAX_F)

    // Burn remaining frames to hit exact maxFrames boundary via bounded walkTo.
    driver.walkTo(plrStart.x + 120, plrStart.y + 120, { maxFrames: 50 })
    expect(driver.frame).toBe(MAX_F)

    // Calling bounded actions AT exact maxFrames must return cleanly without throwing watchdog
    // errors or emitting unstepped C2S packets at frame === maxFrames.
    const pktsAtLimit = driver.packetsSent
    expect(driver.walkTo(plrStart.x + 5, plrStart.y + 5, { maxFrames: 10 }).reached).toBe(false)
    expect(driver.talkToNpc(148, { maxFrames: 10 })).toBe(false)
    expect(driver.operateObject({ unitId: townWp!.unitId }, { maxFrames: 10 })).toBe(false)
    expect(driver.pickupGroundItem(() => true, { maxFrames: 10 })).toBeNull()
    expect(driver.clearRoom({ maxFrames: 10 }).killedCount).toBe(0)
    expect(driver.engageMonsters({ maxFrames: 10 }).killedCount).toBe(0)
    expect(driver.packetsSent).toBe(pktsAtLimit)
    expect(driver.frame).toBe(MAX_F)

    // finishAndExport at exact maxFrames must succeed with byte-identical replay (proving zero
    // unstepped C2S packets remained at frame === maxFrames).
    const exported = driver.finishAndExport('bot-budget-boundary')
    expect(exported.replay.firstMismatch).toBeNull()
  }, 60_000)
})
