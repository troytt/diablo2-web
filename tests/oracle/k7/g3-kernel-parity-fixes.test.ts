/**
 * `#2062` (Milestone #38 Group G3): focused regression tests pinning every 1.13c kernel
 * and bot observer parity defect discovered and resolved during G3 real-DLL verification:
 *
 * 1. `MONSTER_RefreshAiEvent113c` (`D2Game:0x6FD02240`) executes deferred `STATE_DEATH_DELAY`
 *    (`0x5C`) kills globally across all 13 callers (including `SKILLS_SrvDo139` `0x6FCD5E50`
 *    for Foul Crow Nests, `MONSTER_EndToAiOrNeutral` `0x6FC96BF0`, and `EVENT_SetEvent`
 *    `0x6FCAEA80`) via `registerMonsterCorpseNoDrawKillHook113c(SUNITDMG_ExecuteDeferredDeathDelayKill113c)`
 *    wired in `ensureKernelRuntimeHooksRegistered113c()`:
 *    - `pKiller != 0` (`0x6FD022A7..0x6FD022C7`) -> zeroed `0x70`-byte `D2DamageStrc` with
 *      `wResultFlags = 0x02` into `SUNITDMG_ApplySideEffectsAndKill113c` (`0x6FCFCF20`).
 *    - `pKiller == 0` (`0x6FD022C9..0x6FD022D1`) -> `SUNITDMG_DistributeExperience113c` (`0x6FCFEEE0`).
 * 2. `readGeneratedLevelRooms` (`kernel-observer.ts`) exposes read-only `roomType` (`D2RoomExStrc.nType`
 *    `+0x48`) and `levelPresetId` (`D2DrlgPresetRoomStrc.nLevelPrest` `+0x00`) without mutating
 *    kernel memory or RNG, enabling deterministic landmark navigation (`160` Cairn Stones,
 *    `161` Tree of Inifuss, `162` Moldy Tome, `159` Countess room).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { STATES_CheckState113c, STATES_ToggleGfxStateFlag113c } from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_SetOwner113c } from '../../../src/d2kern-113c/common/unit.ts'
import {
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  SUNITDMG_ApplySideEffectsAndKill113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import { ensureKernelRuntimeHooksRegistered113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  MONSTER_RefreshAiEvent113c,
  STATE_CORPSE_DELAY_113C,
  STATE_UNINTERRUPTABLE_113C,
} from '../../../src/d2kern-113c/game/timer-wheel.ts'
import { D2DamageStrc, D2DamageStrc_SIZE, D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  readActiveUnits,
  readGameRngSeeds,
  readGeneratedLevelRooms,
} from '../../../tools/oracle/bot/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

describe('[#2062] G3 kernel & bot observer parity regressions', () => {
  it('MONSTER_RefreshAiEvent113c (0x6FD02240) executes deferred STATE_DEATH_DELAY (0x5C) kill when pKiller != 0', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    expect(pPlayer).toBeGreaterThan(0)

    const { pMonster: pNest } = bridge.createKernelMonsterInRoom({
      classId: 206, // crownest1 (Foul Crow Nest)
      x: 5262,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })

    // Step 1: Enter uninterruptible action (SKILLS_SrvSt61 -> MONSTER_RefreshAiEvent113c(m, pNest, 1)).
    MONSTER_RefreshAiEvent113c(m, pNest, 1)
    expect(STATES_CheckState113c(m, pNest, STATE_UNINTERRUPTABLE_113C)).not.toBe(0)

    // Step 2: Receive lethal damage while state 0x36 is set -> sets owner & state 0x5C, stays alive.
    UNITS_SetOwner113c(m, pNest, pPlayer)
    const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x03) // RESULTFLAG_HIT | RESULTFLAG_KILL
    SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pNest, pDmg)

    expect(STATES_CheckState113c(m, pNest, STATE_CORPSE_DELAY_113C)).not.toBe(0)
    const modeWhileUninterruptible = m.get(pNest, D2UnitStrc.dwAnimMode) | 0
    expect(modeWhileUninterruptible).not.toBe(0)
    expect(modeWhileUninterruptible).not.toBe(12)

    // Step 3: Clear state 0x36 (SKILLS_SrvDo139 / MONSTER_EndToAiOrNeutral -> 0x6FD02240(pNest, 0)).
    // Must NOT throw and must dispatch deferred kill via 0x6FCFCF20.
    expect(() => MONSTER_RefreshAiEvent113c(m, pNest, 0)).not.toThrow()
    expect(STATES_CheckState113c(m, pNest, STATE_UNINTERRUPTABLE_113C)).toBe(0)
    expect(STATES_CheckState113c(m, pNest, STATE_CORPSE_DELAY_113C)).toBe(0)
    const modeAfterClear = m.get(pNest, D2UnitStrc.dwAnimMode) | 0
    expect(modeAfterClear === 0 || modeAfterClear === 12).toBe(true)
  })

  it('MONSTER_RefreshAiEvent113c (0x6FD02240) executes deferred STATE_DEATH_DELAY (0x5C) kill via 0x6FCFEEE0 when pKiller == 0', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m

    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 53, // goatman1
      x: 5262,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })

    // Ensure no last-attacker owner flag (`dwFlags2 & 0x20000 == 0`), set states 0x36 + 0x5C.
    UNITS_SetOwner113c(m, pMonster, 0)
    MONSTER_RefreshAiEvent113c(m, pMonster, 1)
    STATES_ToggleGfxStateFlag113c(m, pMonster, STATE_CORPSE_DELAY_113C, 1)
    expect(STATES_CheckState113c(m, pMonster, STATE_CORPSE_DELAY_113C)).not.toBe(0)

    // Clearing state 0x36 with pKiller == 0 must invoke 0x6FCFEEE0 and kill the monster cleanly.
    expect(() => MONSTER_RefreshAiEvent113c(m, pMonster, 0)).not.toThrow()
    expect(STATES_CheckState113c(m, pMonster, STATE_UNINTERRUPTABLE_113C)).toBe(0)
    expect(STATES_CheckState113c(m, pMonster, STATE_CORPSE_DELAY_113C)).toBe(0)
    const modeAfterClear = m.get(pMonster, D2UnitStrc.dwAnimMode) | 0
    expect(modeAfterClear === 0 || modeAfterClear === 12).toBe(true)
  })

  it('readGeneratedLevelRooms exposes LvlPrest Def IDs (e.g. 160 Cairn Stones) purely read-only without mutating RNG', async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()
    const d2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-a1-wp-stony-darkwood.d2s')),
    )
    const driver = BotDriver.create({
      d2s,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      tables,
      maxFrames: 600,
    })

    expect(driver.useWaypoint(4, { maxFrames: 400 })).toBe(true)
    const seedsBefore = readGameRngSeeds(driver.adapter)
    const rooms = readGeneratedLevelRooms(driver.adapter, 4)
    const seedsAfter = readGameRngSeeds(driver.adapter)

    expect(seedsAfter).toEqual(seedsBefore)
    const cairnRoom = rooms.find((r) => r.levelPresetId === 160)
    expect(cairnRoom).toBeDefined()
    expect(cairnRoom?.roomType).toBe(2)
  })

  it('MONSTER_RefreshAiEvent113c (0x6FD02240) with live onKillUnit hook kills living monster on pKiller == 0, skips dead/dying monsters, and does not kill UNIT_PLAYER', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()
    expect(pPlayer).toBeGreaterThan(0)

    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 53, // goatman1
      x: 5262,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })

    const killedCalls: Array<{ readonly def: number; readonly att: number; readonly unitType: number }> = []
    const prevHooks = getDefaultSUnitDmgHooks113c()
    setDefaultSUnitDmgHooks113c({
      onKillUnit: (mem, _pGame, pDef, pAtt) => {
        killedCalls.push({
          def: pDef >>> 0,
          att: pAtt >>> 0,
          unitType: mem.get(pDef, D2UnitStrc.dwUnitType) | 0,
        })
        mem.set(pDef, D2UnitStrc.dwAnimMode, 0)
      },
    })
    try {
      // 1. Living UNIT_MONSTER with pKiller == 0 -> invokes onKillUnit once.
      UNITS_SetOwner113c(m, pMonster, 0)
      MONSTER_RefreshAiEvent113c(m, pMonster, 1)
      STATES_ToggleGfxStateFlag113c(m, pMonster, STATE_CORPSE_DELAY_113C, 1)
      MONSTER_RefreshAiEvent113c(m, pMonster, 0)
      expect(killedCalls.length).toBe(1)
      expect(killedCalls[0]).toEqual({ def: pMonster >>> 0, att: 0, unitType: 1 })

      // 2. Dying (mode 0) and dead (mode 12) monsters must NOT be double-killed.
      for (const deadMode of [0, 12]) {
        m.set(pMonster, D2UnitStrc.dwAnimMode, deadMode)
        MONSTER_RefreshAiEvent113c(m, pMonster, 1)
        STATES_ToggleGfxStateFlag113c(m, pMonster, STATE_CORPSE_DELAY_113C, 1)
        MONSTER_RefreshAiEvent113c(m, pMonster, 0)
      }
      expect(killedCalls.length).toBe(1)

      // 3. UNIT_PLAYER with pKiller == 0 -> no-op per D2Game:0x6FCFEFAF..0x6FCFF05E.
      UNITS_SetOwner113c(m, pPlayer, 0)
      const prevPlayerMode = m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0
      MONSTER_RefreshAiEvent113c(m, pPlayer, 1)
      STATES_ToggleGfxStateFlag113c(m, pPlayer, STATE_CORPSE_DELAY_113C, 1)
      MONSTER_RefreshAiEvent113c(m, pPlayer, 0)
      expect(killedCalls.length).toBe(1)
      expect(STATES_CheckState113c(m, pPlayer, STATE_UNINTERRUPTABLE_113C)).toBe(0)
      expect(STATES_CheckState113c(m, pPlayer, STATE_CORPSE_DELAY_113C)).toBe(0)
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(prevPlayerMode)
    } finally {
      setDefaultSUnitDmgHooks113c(prevHooks)
    }
  })

  it('BotDriver.talkToNpc explores town rooms to find an unloaded NPC after WP return when Room2 pPresetUnits is empty', async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()
    const d2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-a1-wp-stony-darkwood.d2s')),
    )
    const driver = BotDriver.create({
      d2s,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      tables,
      maxFrames: 1600,
    })

    // Leave town via WP to L4 Stony Field, wait out the 10s WP cooldown, and return to L1 WP.
    expect(driver.useWaypoint(4, { maxFrames: 400 })).toBe(true)
    driver.stepFrames(255)
    expect(driver.useWaypoint(1, { maxFrames: 400 })).toBe(true)

    // Preconditions: Akara (classId=148) is neither in active NPCs nor in loaded Room2 presets.
    const activeBefore = readActiveUnits(driver.adapter).npcs
    expect(activeBefore.some((n) => n.classId === 148 && n.levelId === 1)).toBe(false)
    const l1RoomsBefore = readGeneratedLevelRooms(driver.adapter, 1)
    const akaraPresetBefore = l1RoomsBefore.some((r) =>
      r.presets.some((p) => p.unitType === 1 && p.classId === 148),
    )
    expect(akaraPresetBefore).toBe(false)

    // talkToNpc must fall back to town room exploration, wake Akara's Room1, and complete handshake.
    expect(driver.talkToNpc(148, { maxFrames: 360 })).toBe(true)
    const activeAfter = readActiveUnits(driver.adapter).npcs
    expect(activeAfter.some((n) => n.classId === 148 && n.levelId === 1)).toBe(true)
    expect(driver.observePlayer().isInteracting).toBe(false)
  })
})
