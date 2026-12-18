/**
 * `#2073` (`[K8a-7]`) regression tests for the three real-1.13c-DLL parity fixes uncovered
 * during the Act 2 Group `A2G5` sweep
 * (`kb/monsters/d2game-a2g5-stationary-mwl-pack-leader-saved-unit-flags-113c.md`):
 *
 * 1. `D2Game:0x6FD13220` / `0x6FC21560` (`AI_GeneralFindTargetOrThrottle` -> `MONSTATS2_CheckModeBit(..., 2)`):
 *    Stationary monsters whose `MonStats2.mWL` bit is `0` (135 classes, e.g. `228:sarcophagus`)
 *    never enter `MONMODE_WALK` (`2`) or emit `S2C 0x67` during idle wander even though
 *    `modeFrames[2] > 0`, whereas walkable classes (`94:scarab4`) still idle-wander normally.
 * 2. `D2Game:0x6FC410D0` (`AIGENERAL_ReassignPackOnBossDeath`) & `promotePackLeaderOnDeath113c`:
 *    On a multi-death `SetBoss=1, BossXfer=1` pack (`94:scarab4`), `0x6FC410D0` links old bosses
 *    onto the new boss's `pMinionList` and legitimately promotes a still-hashed dead corpse on the
 *    third boss death; `promotePackLeaderOnDeath113c` preserves the kernel's `dwLeaderId` without
 *    overwriting it with a synthetic living-minion fallback.
 * 3. `D2Game:0x6FC401D2 -> 0x6FD012D0` (`0x6FD0139B`: `dwFlags |= 0x03000000`) & `0x6FC409B0`:
 *    `ROOM_RefreshUnitsAndLoadSaved113c` marks restored town objects directly with `0x03000000`
 *    (`UNITFLAG_SAVE`) and never mis-tags side-effect NPCs spawned inside `OBJECTS_InitObjectUnit`
 *    (e.g. `Obj 122` `JerhynPlaceHolder` spawning `Kaelan 331` via `nInitFn=19`), so `Obj 122`
 *    and `Kaelan 331` persist across 3+ town unload/reload cycles in `L40` Lut Gholein.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { PATH_GetPosX113c, PATH_GetPosY113c } from '../../../src/server/common/path.ts'
import { UNITS_GetRoom113c } from '../../../src/server/common/unit.ts'
import { ROOM_RefreshUnitsAndLoadSaved113c } from '../../../src/server/game/act-rooms-113c.ts'
import {
  AIGENERAL_GetPackLeaderUnit113c,
  AIGENERAL_InitBossGroup113c,
  AIGENERAL_LinkMinionToLeader113c,
} from '../../../src/server/game/ai-fallen-113c.ts'
import {
  AI_GeneralFindTargetOrThrottle113c,
  promotePackLeaderOnDeath113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  MONSTATS2_CheckModeBit113c,
  SUNIT_AllocUnitData113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { SUBPARTY_ClearUnitBucketList_6FD0FD40_113c } from '../../../src/server/game/k2-w5b9-113c.ts'
import { ROOM_DeactivateAnyUnitInRoom113c } from '../../../src/server/game/replay-final11-113c.ts'
import { syncActRoomsAndUnitsIntoWorld113c } from '../../../src/server/game/replay-kernel-113c.ts'
import {
  D2ActiveRoomStrc,
  D2AiGeneralStrc,
  D2MonsterDataStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const CLASS_SCARAB4 = 94
const CLASS_SARCOPHAGUS = 228
const CLASS_KAELAN = 331
const OBJ_JERHYN_PLACEHOLDER = 122

function createHydratedAct2World(areaId: number, x: number, y: number): {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly pPlayer: number
} {
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'TestSorc',
    charClass: 1,
    areaId,
    x,
    y,
    mapSeed: 12358,
  })
  const pPlayer = adapter.handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  return { adapter, pPlayer }
}

describe('[#2073] A2G5 real-1.13c-DLL kernel parity fixes', () => {
  it('0x6FD13220 / 0x6FC21560 prevents stationary mWL=0 classes (e.g. 228:sarcophagus) from idle-wandering', () => {
    const { adapter, pPlayer } = createHydratedAct2World(69, 22700, 9620)
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame

    expect(MONSTATS2_CheckModeBit113c(m, CLASS_SARCOPHAGUS, 2)).toBe(0)
    expect(MONSTATS2_CheckModeBit113c(m, CLASS_SCARAB4, 2)).not.toBe(0)

    const { pMonster: pSarcophagus, unitId: sarcId } = bridge.createKernelMonsterInRoom({
      classId: CLASS_SARCOPHAGUS,
      x: 22704,
      y: 9624,
      hp: 100,
      maxHp: 100,
    })
    const { pMonster: pScarab, unitId: scarabId } = bridge.createKernelMonsterInRoom({
      classId: CLASS_SCARAB4,
      x: 22708,
      y: 9624,
      hp: 100,
      maxHp: 100,
    })

    // Trigger MONSTER_HasAlwaysChaseFlag113c (`pMonData->dwAlwaysChaseField (+0x54) === 3`)
    // with no players in range (`playerById` empty) so `AI_GeneralFindTargetOrThrottle` reaches
    // the `hasWalkMode()` gate at `0x6FD1325C`.
    for (const pMon of [pSarcophagus, pScarab]) {
      const pMonData = m.get(pMon, D2UnitStrc.pUnitData) >>> 0
      expect(pMonData).not.toBe(0)
      m.set(pMonData, D2MonsterDataStrc.dwAlwaysChaseField, 3)
    }

    const world = {
      m,
      pGame,
      pTimer: 0,
      hasFullDrlg: true,
      unitsByKey: new Map<string, number>(),
      monsterById: new Map([
        [sarcId, pSarcophagus],
        [scarabId, pScarab],
      ]),
      playerById: new Map<number, number>(),
      clientById: new Map<number, number>(),
      minionIdsByLeaderId: new Map<number, number[]>(),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
      lastFrameOrd: [] as number[],
      lastFrameDmg: [] as number[],
    }
    syncActRoomsAndUnitsIntoWorld113c(world as never)
    world.playerById.clear()
    // Also clear the player's `pGame + 0x10F8` sub-party bucket allocated by `0x6FD0FED0`
    // so `AI_FindNearestPlayerOrAlly113c` does not find the hydrated player via kernel buckets.
    SUBPARTY_ClearUnitBucketList_6FD0FD40_113c(m, pGame, pPlayer)

    // 228:sarcophagus (`mWL=0`, despite `modeFrames[2] > 0`) MUST stall in mode 1 across all seeds.
    for (let step = 0; step < 32; step++) {
      m.setU32((pSarcophagus + 0x20) >>> 0, (step * 7 + 1) >>> 0)
      m.setU32((pSarcophagus + 0x24) >>> 0, 0)
      m.set(pSarcophagus, D2UnitStrc.dwAnimMode, 1)
      AI_GeneralFindTargetOrThrottle113c(world, pSarcophagus, 0)
      expect(m.get(pSarcophagus, D2UnitStrc.dwAnimMode)).toBe(1)
    }

    // Contrast: walkable 94:scarab4 (`mWL=1`) MUST still be allowed to enter MONMODE_WALK (2).
    let scarabWalked = false
    for (let step = 0; step < 32; step++) {
      m.setU32((pScarab + 0x20) >>> 0, (step * 7 + 1) >>> 0)
      m.setU32((pScarab + 0x24) >>> 0, 0)
      m.set(pScarab, D2UnitStrc.dwAnimMode, 1)
      AI_GeneralFindTargetOrThrottle113c(world, pScarab, 0)
      if (m.get(pScarab, D2UnitStrc.dwAnimMode) === 2) {
        scarabWalked = true
        break
      }
    }
    expect(scarabWalked).toBe(true)
  })

  it('0x6FC410D0 & promotePackLeaderOnDeath113c preserve dead-corpse leader promotion across 3 boss deaths', () => {
    const { adapter } = createHydratedAct2World(69, 22700, 9620)
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame

    // Spawn a 6-scarab pack (SetBoss=1, BossXfer=1) in hydrated kernel memory & pGame->pUnitHash[1].
    const pack: number[] = []
    const packIds: number[] = []
    for (let i = 0; i < 6; i++) {
      const created = bridge.createKernelMonsterInRoom({
        classId: CLASS_SCARAB4,
        x: 22702 + i,
        y: 9622,
        hp: 100,
        maxHp: 100,
      })
      pack.push(created.pMonster)
      packIds.push(created.unitId)
    }

    const [pBoss0, pM1, pM2, pM3, pM4, pM5] = pack as [
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    const [id0, id1, id2, id3, id4, id5] = packIds as [
      number,
      number,
      number,
      number,
      number,
      number,
    ]

    AIGENERAL_InitBossGroup113c(m, pBoss0, 1, pGame, id0, 1, 1)
    for (let i = 1; i < pack.length; i++) {
      const pMem = pack[i]!
      AIGENERAL_InitBossGroup113c(m, pMem, 1, pGame, id0, 0, 0)
      AIGENERAL_LinkMinionToLeader113c(m, pBoss0, pMem, pGame)
    }

    const monsterById = new Map<number, number>()
    for (let i = 0; i < pack.length; i++) {
      monsterById.set(packIds[i]!, pack[i]!)
    }
    const world: MonsterSliceWorldLike113c = {
      m,
      pGame,
      monsterById,
      playerById: new Map(),
      minionIdsByLeaderId: new Map([[id0, [id1, id2, id3, id4, id5]]]),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
    }

    const readLeaderId = (pMon: number): number => {
      const pMonData = m.get(pMon, D2UnitStrc.pUnitData) >>> 0
      const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral) >>> 0
      return m.get(pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0
    }

    // Death #1: original boss (id0) & minion id4 die -> LIFO head id5 becomes boss.
    m.set(pBoss0, D2UnitStrc.dwAnimMode, 0)
    m.set(pM4, D2UnitStrc.dwAnimMode, 0)
    promotePackLeaderOnDeath113c(world, pBoss0)
    expect(readLeaderId(pM3)).toBe(id5)
    expect(readLeaderId(pBoss0)).toBe(id5)

    // Death #2: id5 dies -> reversed pMinionList head id1 becomes boss (with id0 at new head!).
    m.set(pM5, D2UnitStrc.dwAnimMode, 0)
    promotePackLeaderOnDeath113c(world, pM5)
    expect(readLeaderId(pM3)).toBe(id1)
    expect(readLeaderId(pBoss0)).toBe(id1)

    // Death #3: id1 & id2 die while id3 is alive -> 0x6FC410D0 promotes dead corpse id0,
    // NOT living minion id3!
    m.set(pM1, D2UnitStrc.dwAnimMode, 0)
    m.set(pM2, D2UnitStrc.dwAnimMode, 0)
    promotePackLeaderOnDeath113c(world, pM1)

    expect(readLeaderId(pM3)).toBe(id0)
    expect(readLeaderId(pM1)).toBe(id0)
    expect(readLeaderId(pBoss0)).toBe(id0)
    expect(AIGENERAL_GetPackLeaderUnit113c(m, pM3)).toBe(pBoss0)
    expect(AIGENERAL_GetPackLeaderUnit113c(m, pM3)).not.toBe(pM3)
  })

  it('0x6FC401D2 -> 0x6FD012D0 sets 0x03000000 on restored town Obj 122 without mis-tagging Kaelan 331 across 3 room cycles', async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const d2s = new Uint8Array(
      readFileSync(
        resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-arcane-canyon.d2s'),
      ),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s,
      mapSeed: 12358,
      difficulty: 0,
      resolveAreaBootstrap,
    })
    adapter.tick()
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(pRoom).not.toBe(0)

    const findUnitsInRoom = (unitType: number, classId: number): number[] => {
      const out: number[] = []
      let u = m.get(pRoom, D2ActiveRoomStrc.pUnitFirst) >>> 0
      while (u !== 0) {
        if ((m.u32(u) >>> 0) === unitType && (m.u32((u + 0x04) >>> 0) >>> 0) === classId) {
          out.push(u)
        }
        u = m.u32((u + 0xe8) >>> 0) >>> 0
      }
      return out
    }

    // Visit 1: spawn preset-flagged Obj 122 (`JerhynPlaceHolder`, nInitFn=19 -> 0x6FCE9B70 spawns Kaelan 331)
    // on open town floor beside the player in Lut Gholein (`L40`).
    const pPlayerPath = m.get(pPlayer, D2UnitStrc.pPath) >>> 0
    const spawnX = (PATH_GetPosX113c(m, pPlayerPath) + 2) | 0
    const spawnY = PATH_GetPosY113c(m, pPlayerPath) | 0
    const pObj1 = SUNIT_AllocUnitData113c(
      m,
      2,
      OBJ_JERHYN_PLACEHOLDER,
      spawnX,
      spawnY,
      pGame,
      pRoom,
      1,
      0,
      0,
    ) >>> 0
    expect(pObj1).not.toBe(0)
    m.setU32((pObj1 + 0xc4) >>> 0, (m.u32((pObj1 + 0xc4) >>> 0) | 0x03000000) >>> 0)

    const kaelansV1 = findUnitsInRoom(1, CLASS_KAELAN)
    expect(kaelansV1.length).toBeGreaterThanOrEqual(1)

    // Unload #1 -> Visit 2 restore (simulating returning to Lut Gholein from Tomb).
    ROOM_DeactivateAnyUnitInRoom113c(m, pObj1, pGame)
    for (const pK of kaelansV1) {
      ROOM_DeactivateAnyUnitInRoom113c(m, pK, pGame)
    }
    expect(findUnitsInRoom(2, OBJ_JERHYN_PLACEHOLDER)).toHaveLength(0)

    ROOM_RefreshUnitsAndLoadSaved113c(m, pGame, pRoom)

    const objsV2 = findUnitsInRoom(2, OBJ_JERHYN_PLACEHOLDER)
    const kaelansV2 = findUnitsInRoom(1, CLASS_KAELAN)
    expect(objsV2).toHaveLength(1)
    expect(kaelansV2.length).toBeGreaterThanOrEqual(1)
    // Restored Obj 122 MUST carry 0x03000000 (0x6FD0139B), while side-effect Kaelan 331 MUST NOT.
    expect((m.u32((objsV2[0]! + 0xc4) >>> 0) & 0x03000000) >>> 0).toBe(0x03000000)
    expect((m.u32((kaelansV2[0]! + 0xc4) >>> 0) & 0x03000000) >>> 0).toBe(0)

    // Unload #2 -> Visit 3 restore (returning to Lut Gholein after Duriel + Tyrael).
    ROOM_DeactivateAnyUnitInRoom113c(m, objsV2[0]!, pGame)
    for (const pK of kaelansV2) {
      ROOM_DeactivateAnyUnitInRoom113c(m, pK, pGame)
    }
    expect(findUnitsInRoom(2, OBJ_JERHYN_PLACEHOLDER)).toHaveLength(0)

    ROOM_RefreshUnitsAndLoadSaved113c(m, pGame, pRoom)

    const objsV3 = findUnitsInRoom(2, OBJ_JERHYN_PLACEHOLDER)
    const kaelansV3 = findUnitsInRoom(1, CLASS_KAELAN)
    expect(objsV3).toHaveLength(1)
    expect(kaelansV3.length).toBeGreaterThanOrEqual(1)
    expect((m.u32((objsV3[0]! + 0xc4) >>> 0) & 0x03000000) >>> 0).toBe(0x03000000)
  })
})
