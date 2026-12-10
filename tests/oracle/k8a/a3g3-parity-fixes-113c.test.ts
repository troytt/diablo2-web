/**
 * `#2076` (`[K8a-10]` Act 3 Group `A3G3`) focused hydrated-room regression tests for the two
 * real-1.13c-DLL parity fixes uncovered during the `A3G3` sweep:
 *
 * 1. `SUNITDMG_ApplyDamage113c` (`D2Game.dll:0x6FCFE0C0`) & `SUNITDMG_ExecuteMissileOrMeleeDmg113c`
 *    (`D2Game.dll:0x6FCFE5A0`):
 *    - Executes `SUNITDMG_ApplyLifeManaSteal113c` (`0x6FCFBA40`) BEFORE HP subtraction so monster
 *      mana/stamina steal reads the defender's pre-drain `STAT_MANA`/`STAT_STAMINA` (`0x6FCFE218`).
 *    - Unconditionally drains defender `STAT_MANA` (`pDmg+0x3C`) via `SUNITDMG_ConsumeManaCost113c`
 *      (`0x6FCFA970`) and `STAT_STAMINA` (`pDmg+0x40`) via `SUNITDMG_ConsumeStaminaCost113c`
 *      (`0x6FCFA930`) with `< 0x100 -> 0` fixed-point clamping (`0x6FCFE269..0x6FCFE276`) — fixing
 *      skill-driven drains like `115:mosquito2` `SrvDoFunc 107` (`Skill 206`, `0x6FCD3B20`).
 *    - Removes the duplicate post-`SUNITDMG_ExecuteEvents113c` drain in `replay-kernel-113c.ts`
 *      so melee mana/stamina drain hits drain the defender exactly ONCE (no double-drain).
 *    (`kb/combat/d2game-sunitdmg-mana-stamina-drain-6fcfe269-113c.md`)
 *
 * 2. `MONSTER_StepWalk113c` (`D2Game.dll:0x6FC97010`) vs `MONSTER_StepRun113c` (`0x6FC96FE0`):
 *    - Fires `SKILLS_FireDirectionalMissile143ForSkill173_6FCD4870_113c` (`0x6FCD4870`, missile
 *      `143` `spidergoo` -> `146` `spidergoolay`) on `STATE_SPIDERLAY (0x16)` and
 *      `SKILLS_SpawnBlazeTrailMissileOnStep_6FC639A0_113c` (`0x6FC639A0`, Blaze trail missile) on
 *      `STATE_BLAZE (0x0D)` in the live `MonsterSliceWorldLike113c` replay path before stepping
 *      the path (`0x6FC97014..0x6FC97035`).
 *    - Leaves `MONSTER_StepRun113c` (`0x6FC96FE0`) free of trail-missile checks, matching real
 *      `D2Game.dll`.
 *    (`kb/monsters/d2game-monster-stepwalk-trail-missiles-6fc97010-113c.md`)
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { COLLISION_CheckMaskWithPattern1_113c } from '../../../src/d2kern-113c/common/collision.ts'
import {
  DUNGEON_GetLevelIdFromRoom113c,
  DUNGEON_GetRoomCoordinates113c,
} from '../../../src/d2kern-113c/common/dungeon.ts'
import { PATH_GetPosX113c, PATH_GetPosY113c } from '../../../src/d2kern-113c/common/path.ts'
import {
  STATES_ToggleState113c,
  STATLIST_AllocList113c,
  STATLIST_GetUnitStat113c,
  STATLIST_InsertSubList113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetRoom113c, UNITS_GetX113c, UNITS_GetY113c } from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  MONSTER_StartMove113c,
  MONSTER_StepRun113c,
  MONSTER_StepWalk113c,
  SUNITDMG_ApplyDamage113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import {
  REGPOP_IsNearTownExitOrWaypoint113c,
  SUNIT_AllocUnitData113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import {
  SUNITDMG_ExecuteMissileOrMeleeDmg113c,
  getOrHydrateSliceWorld113c,
  syncActRoomsAndUnitsIntoWorld113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  D2ActStrc,
  D2ActiveRoomStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2GameStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import type { Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const A3G3_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-kurast-trav.d2s')

const STAT_HP = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_MANADRAINMINDAM = 62
const STAT_MANADRAINMAXDAM = 63
const STAT_STAMDRAINMINDAM = 64
const STAT_STAMDRAINMAXDAM = 65
const STATE_BLAZE = 0x0d
const STATE_SPIDERLAY = 0x16

let cachedBootstrapPromise:
  | Promise<ReturnType<typeof createAreaBootstrapResolver>>
  | undefined

function getCachedAreaBootstrapResolver() {
  if (cachedBootstrapPromise === undefined) {
    cachedBootstrapPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedBootstrapPromise
}

function collectServerUnitsByType(m: Memory113c, pGame: number, unitType: number): Map<number, number> {
  const out = new Map<number, number>()
  const baseOff = SUNIT_HASH_OFFSET_BY_TYPE_113C[unitType]!
  for (let b = 0; b < 128; b++) {
    let cur = m.u32((pGame + baseOff + (b << 2)) >>> 0) >>> 0
    while (cur !== 0) {
      out.set(cur, m.u32((cur + 0x04) >>> 0) | 0)
      cur = m.get(cur, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  return out
}

async function createHydratedLowerKurastRoom() {
  const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
  const d2s = new Uint8Array(readFileSync(A3G3_SAVE_PATH))
  const adapter = new LocalKernelD2gsAdapter113c({
    d2s,
    mapSeed: 12345,
    areaId: 79, // Act 3 Lower Kurast (full DRLG + real sgptDataTables)
    resolveAreaBootstrap,
  })
  adapter.stepFrames(5)
  const pPlayer = adapter.handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  const { m, pGame } = adapter.bridge
  const world = getOrHydrateSliceWorld113c(m, pGame)

  const pPlayerRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
  expect(pPlayerRoom).not.toBe(0)
  const px = UNITS_GetX113c(m, pPlayer) | 0
  const py = UNITS_GetY113c(m, pPlayer) | 0

  // Find a walkable floor cell inside an active L79 room with room to walk (+8 tiles).
  const pAct = m.u32((pGame + 0xbc + 2 * 4) >>> 0) >>> 0
  expect(pAct).not.toBe(0)
  const sp = m.alloc(0x20)
  let walkRoom = pPlayerRoom
  let walkX = px
  let walkY = py
  let walkDestX = px
  let walkDestY = py
  let foundWalk = false
  for (
    let cand = m.get(pAct, D2ActStrc.pRoom1) >>> 0;
    cand !== 0 && !foundWalk;
    cand = m.get(cand, D2ActiveRoomStrc.pRoomNext) >>> 0
  ) {
    if (DUNGEON_GetLevelIdFromRoom113c(m, cand) !== 79) continue
    DUNGEON_GetRoomCoordinates113c(m, cand, sp)
    const rx = m.u32(sp) | 0
    const ry = m.u32(sp + 4) | 0
    const rw = m.u32(sp + 8) | 0
    const rh = m.u32(sp + 12) | 0
    for (let dy = 3; dy < rh - 10 && !foundWalk; dy += 2) {
      for (let dx = 3; dx < rw - 10 && !foundWalk; dx += 2) {
        const tx = (rx + dx) | 0
        const ty = (ry + dy) | 0
        if (REGPOP_IsNearTownExitOrWaypoint113c(m, cand, ty, pGame, tx) !== 0) continue
        let allClear = true
        for (let step = 0; step <= 8; step++) {
          if (
            (COLLISION_CheckMaskWithPattern1_113c(m, cand, tx + step, ty, 2, 0x3c01) & 0xffff) !== 0
          ) {
            allClear = false
            break
          }
        }
        if (allClear) {
          walkRoom = cand
          walkX = tx
          walkY = ty
          walkDestX = tx + 8
          walkDestY = ty
          foundWalk = true
        }
      }
    }
  }
  expect(foundWalk).toBe(true)

  return {
    adapter,
    m,
    pGame,
    world,
    pPlayer,
    pPlayerRoom,
    px,
    py,
    walkRoom,
    walkX,
    walkY,
    walkDestX,
    walkDestY,
  }
}

describe('[#2076 / K8a-10] Act 3 Group A3G3 real-1.13c-DLL parity fixes', () => {
  it('SUNITDMG_ApplyDamage113c (0x6FCFE0C0) runs 0x6FCFBA40 steal pre-HP and drains defender mana/stamina via 0x6FCFA970/0x6FCFA930 with <0x100 clamp', async () => {
    const { m, pGame, pPlayer, pPlayerRoom, px, py } = await createHydratedLowerKurastRoom()

    // Spawn a real 115:mosquito2 monster in the hydrated L79 room.
    const pMosquito = SUNIT_AllocUnitData113c(m, 1, 115, px + 1, py, pGame, pPlayerRoom, 1, 1, 0) >>> 0
    expect(pMosquito).not.toBe(0)

    const maxMonHp = 100 << 8
    const startMonHp = 40 << 8
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_MAXHP, maxMonHp, 0)
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_HP, startMonHp, 0)

    const startPlayerHp = 200 << 8
    const startPlayerMana = 50 << 8
    const startPlayerStam = 40 << 8
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXHP, startPlayerHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_HP, startPlayerHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXMANA, startPlayerMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, startPlayerMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXSTAMINA, startPlayerStam, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, startPlayerStam, 0)

    // Simulate a skill-driven Mosquito drain hit (`pDmg+0x3C = 13<<8`, `pDmg+0x40 = 7<<8`).
    const pDmg = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwPhysDamage, 5 << 8)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, 5 << 8)
    m.set(pDmg, D2DamageStrc.dwManaLeech, 13 << 8)
    m.set(pDmg, D2DamageStrc.dwStamLeech, 7 << 8)

    SUNITDMG_ApplyDamage113c(m, pGame, pMosquito, pPlayer, pDmg, 0, { suppressDirectS2c: true }, 1)

    // Defender HP, mana, and stamina must all decrease by exact fixed-point amounts.
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_HP, 0)).toBe(startPlayerHp - (5 << 8))
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(startPlayerMana - (13 << 8))
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0)).toBe(startPlayerStam - (7 << 8))

    // Monster healed via 0x6FCFBA40 using defender's pre-drain mana (13<<8) + stamina (7<<8).
    expect(STATLIST_GetUnitStat113c(m, pMosquito, STAT_HP, 0)).toBe(startMonHp + (20 << 8))

    // Verify `< 0x100 -> 0` fixed-point clamp on 0x6FCFA970 (mana) & 0x6FCFA930 (stamina).
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, 0x0580, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, 0x0480, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwManaLeech, 0x0500) // remaining 0x80 < 0x100 -> clamps to 0
    m.set(pDmg, D2DamageStrc.dwStamLeech, 0x0400) // remaining 0x80 < 0x100 -> clamps to 0

    SUNITDMG_ApplyDamage113c(m, pGame, pMosquito, pPlayer, pDmg, 0, { suppressDirectS2c: true }, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0)).toBe(0)
  })

  it('SUNITDMG_ExecuteMissileOrMeleeDmg113c (0x6FCFE5A0) drains defender mana & stamina exactly ONCE (no double-drain)', async () => {
    const { m, pGame, world, pPlayer, pPlayerRoom, px, py } = await createHydratedLowerKurastRoom()

    // Spawn a real 115:mosquito2 adjacent to the player with deterministic mana & stamina drain stats.
    const pMosquito = SUNIT_AllocUnitData113c(m, 1, 115, px + 1, py, pGame, pPlayerRoom, 1, 1, 0) >>> 0
    expect(pMosquito).not.toBe(0)

    // STAT_MANADRAINMINDAM/MAXDAM and STAT_STAMDRAINMINDAM/MAXDAM hold unshifted integer points
    // (SUNITDMG_RollDamageValue113c shifts them by << 8 into 256ths).
    const manaDrainPts = 10
    const stamDrainPts = 6
    const manaDrain = manaDrainPts << 8
    const stamDrain = stamDrainPts << 8
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_MANADRAINMINDAM, manaDrainPts, 0)
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_MANADRAINMAXDAM, manaDrainPts, 0)
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_STAMDRAINMINDAM, stamDrainPts, 0)
    STATLIST_SetUnitStat113c(m, pMosquito, STAT_STAMDRAINMAXDAM, stamDrainPts, 0)

    const startHp = 300 << 8
    const startMana = 100 << 8
    const startStam = 100 << 8
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXHP, startHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_HP, startHp, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXMANA, startMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, startMana, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXSTAMINA, startStam, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, startStam, 0)
    // Remove passive block/dodge interference for deterministic melee hit landing.
    STATLIST_SetUnitStat113c(m, pPlayer, 20, 0, 0) // STAT_TOBLOCK
    STATLIST_SetUnitStat113c(m, pPlayer, 338, 0, 0) // STAT_PASSIVE_DODGE

    // Retry with high AR bonus until a melee hit lands (95% hit cap in 1.13c).
    let landed = false
    for (let attempt = 0; attempt < 8 && !landed; attempt++) {
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, startMana, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_STAMINA, startStam, 0)
      landed = SUNITDMG_ExecuteMissileOrMeleeDmg113c(world, pMosquito, pPlayer, 50000, 0)
    }
    expect(landed).toBe(true)

    // Drained ONCE inside 0x6FCFE0C0 (NOT double-drained to 20<<8 / 12<<8).
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(startMana - manaDrain)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0)).toBe(startStam - stamDrain)
  })

  it('MONSTER_StepWalk113c (0x6FC97010) fires SpiderLay missile 143 (spidergoo) in live world on STATE_SPIDERLAY (0x16), while MONSTER_StepRun113c (0x6FC96FE0) does not', async () => {
    const { m, pGame, world, walkRoom, walkX, walkY, walkDestX, walkDestY } =
      await createHydratedLowerKurastRoom()

    // Spawn a real 126:arach5 in a hydrated walkable L79 room (has Skill 173 SpiderLay from MonStats.bin).
    const pArach = SUNIT_AllocUnitData113c(m, 1, 126, walkX, walkY, pGame, walkRoom, 1, 1, 0) >>> 0
    expect(pArach).not.toBe(0)
    syncActRoomsAndUnitsIntoWorld113c(world)
    STATES_ToggleState113c(m, pArach, STATE_SPIDERLAY, 1)

    // 1. MONSTER_StepRun (0x6FC96FE0) must NOT spawn spidergoo missiles even with STATE_SPIDERLAY active.
    const startedRun = MONSTER_StartMove113c(world, pArach, 15, 0, walkDestX, walkDestY, true)
    expect(startedRun.ok).toBe(1)
    const beforeRunMissiles = collectServerUnitsByType(m, pGame, 3)
    for (let i = 0; i < 6; i++) {
      MONSTER_StepRun113c(world, pArach)
    }
    const afterRunMissiles = collectServerUnitsByType(m, pGame, 3)
    const runSpawnedClasses = [...afterRunMissiles.entries()]
      .filter(([ptr]) => !beforeRunMissiles.has(ptr))
      .map(([, cls]) => cls)
    expect(runSpawnedClasses.filter((cls) => cls === 143 || cls === 146)).toEqual([])

    // 2. MONSTER_StepWalk (0x6FC97010) MUST spawn missile 143 (spidergoo) via 0x6FCD4870 and advance pGame->pSeed.
    const curX = PATH_GetPosX113c(m, m.get(pArach, D2UnitStrc.pPath))
    const curY = PATH_GetPosY113c(m, m.get(pArach, D2UnitStrc.pPath))
    expect(curX !== walkX || curY !== walkY).toBe(true)
    const startedWalk = MONSTER_StartMove113c(world, pArach, 2, 0, walkX, walkY, true)
    expect(startedWalk.ok).toBe(1)

    const beforeWalkMissiles = collectServerUnitsByType(m, pGame, 3)
    const seedBeforeLo = m.get(pGame, D2GameStrc.seedLo) >>> 0
    const seedBeforeHi = m.get(pGame, D2GameStrc.seedHi) >>> 0
    for (let i = 0; i < 12; i++) {
      MONSTER_StepWalk113c(world, pArach)
    }
    const afterWalkMissiles = collectServerUnitsByType(m, pGame, 3)
    const walkSpawnedClasses = [...afterWalkMissiles.entries()]
      .filter(([ptr]) => !beforeWalkMissiles.has(ptr))
      .map(([, cls]) => cls)

    expect(walkSpawnedClasses).toContain(143) // missile 143 `spidergoo`
    const seedAfterLo = m.get(pGame, D2GameStrc.seedLo) >>> 0
    const seedAfterHi = m.get(pGame, D2GameStrc.seedHi) >>> 0
    expect(seedAfterLo !== seedBeforeLo || seedAfterHi !== seedBeforeHi).toBe(true)
  })

  it('MONSTER_StepWalk113c (0x6FC97010) spawns Blaze trail missile via 0x6FC639A0 in live world on STATE_BLAZE (0x0D)', async () => {
    const { m, pGame, world, walkRoom, walkX, walkY, walkDestX, walkDestY } =
      await createHydratedLowerKurastRoom()

    const pMon = SUNIT_AllocUnitData113c(m, 1, 235, walkX, walkY, pGame, walkRoom, 1, 1, 0) >>> 0
    expect(pMon).not.toBe(0)
    syncActRoomsAndUnitsIntoWorld113c(world)

    // Attach a real STATE_BLAZE (0x0D) stat list carrying skill 46 (Blaze, lvl 5) -> Skills.txt srvmissilea = 67 (`blaze`).
    const pOwnerStatList = m.u32((pMon + 0x5c) >>> 0) >>> 0
    expect(pOwnerStatList).not.toBe(0)
    const pBlazeList = STATLIST_AllocList113c(m, 0x00000040, 9999, 1, m.u32((pMon + 0x0c) >>> 0))
    STATLIST_SetState113c(m, pBlazeList, STATE_BLAZE)
    STATLIST_SetStat113c(m, pBlazeList, 0x15e, 46, 0) // STAT_SKILL_ID = 46 (Blaze)
    STATLIST_SetStat113c(m, pBlazeList, 0x15f, 5, 0) // STAT_SKILL_LEVEL = 5
    STATLIST_InsertSubList113c(m, pOwnerStatList, pBlazeList)
    STATES_ToggleState113c(m, pMon, STATE_BLAZE, 1)

    const startedWalk = MONSTER_StartMove113c(world, pMon, 2, 0, walkDestX, walkDestY, true)
    expect(startedWalk.ok).toBe(1)

    const beforeMissiles = collectServerUnitsByType(m, pGame, 3)
    for (let i = 0; i < 12; i++) {
      MONSTER_StepWalk113c(world, pMon)
    }
    const afterMissiles = collectServerUnitsByType(m, pGame, 3)
    const spawnedClasses = [...afterMissiles.entries()]
      .filter(([ptr]) => !beforeMissiles.has(ptr))
      .map(([, cls]) => cls)

    expect(spawnedClasses.length).toBeGreaterThan(0)
    expect(spawnedClasses).toContain(67) // missile 67 `blaze` from Skills.txt row 46 srvmissilea
  })
})
