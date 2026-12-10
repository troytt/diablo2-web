/**
 * `#2081` (`K8b-4` Act 5 Group `A5G1`): hydrated real-execution kernel parity tests for all 5
 * `D2Game.dll` v1.13c fixes discovered during `A5G1` real-DLL lockstep verification:
 *
 * 1. `0x6FD13664 -> 0x6FC69A50` (`UNITROOM_IsClientInUnitRoom`): monster room/full sync must NOT
 *    treat targets in `nNumClients === 0` rooms as visible to `pClient` (emits `0x67`, not `0x68`).
 * 2. `0x6FC2DBD0 -> 0x6FC2D040 / 0x6FC2DB00`: Imp Teleport mount/dismount passes `(pImp, pMount)`
 *    in DLL register order (`esi = 0x1EC`, `ecx/eax = 0x1B3 | 0x1B9`), enabling states `0x8F` and
 *    `0x62` (`98`) and linking persistent event `5` on the Imp.
 * 3. `0x6FC969A0` (`0x6FD1BC14[5]` -> `0x6FCBE8E0 -> 0x6FC2C170`): monster event `5` dispatches
 *    `SKILLS_SrvDo147_SyncOwnerPos`, keeping a mounted Imp's `(x, y)` locked onto its moving Siege Beast.
 * 4. `0x6FCFEEE0` (`0x6FCFF01E..0x6FCFF05D`) -> `0x6FCFAB00`: killing `432:barricadedoor1` (`0x1B0`)
 *    or `433:barricadedoor2` (`0x1B1`) transitions the co-located `Obj 571` (`0x23B`) / `Obj 572` (`0x23C`)
 *    to `OBJMODE_OPENED (2)`, clears its collision footprint, and emits `S2C 0x0E`.
 * 5. `0x6FD01610 -> 0x6FC9B0A0`: `SUNIT_UpdateUnitPositionAndRoom` syncs ANY unit type (including
 *    teleporting monsters) entering a client's active room via `UNIT_SendFullUnitSyncToClient` (`0xAC` + `0xAA`).
 */

import { describe, expect, it } from 'vitest'
import { PATH_SetPrecisionPosAndRecacheRoom113c, PATH_SetTargetUnit113c } from '../../../src/d2kern-113c/common/path.ts'
import { STATES_CheckState113c } from '../../../src/d2kern-113c/common/statlist.ts'
import {
  UNITROOM_AddUnitToRoom113c,
  UNITROOM_RemoveUnitFromRoom113c,
  UNITS_GetRoom113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import { UNIT_SendFullUnitSyncToClient113c } from '../../../src/d2kern-113c/game/boot-init-gap-a-113c.ts'
import { DUNGEON_TeleportUnitToRoomAndCoords_6FD019C0_113c } from '../../../src/d2kern-113c/game/k2-w10b1-113c.ts'
import { SKILLS_SrvDo_ImpTeleportOrMountSiegeBeast_6FC2DBD0_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c.ts'
import { PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c } from '../../../src/d2kern-113c/game/k2-w4b5-113c.ts'
import {
  D2DamageStrc,
  D2DynamicPathStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { drainClientS2CPackets113c } from '../../../src/d2kern-113c/net/packet-sink.ts'
import { SUNITDMG_ApplySideEffectsAndKill113c } from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import {
  SUNIT_AllocUnitData113c,
  UNIT_GetPosX113c,
  UNIT_GetPosY113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/index.ts'

function createHydratedBridge(areaId = 111): {
  bridge: D2gsKernelBridge113c
  pClient: number
  pPlayer: number
  px: number
  py: number
} {
  const bridge = new D2gsKernelBridge113c({ areaId, initSeed: 12345 })
  const conn = bridge.connectD2gsAdapter({ defaultCharName: 'Oracle', defaultCharClass: 1 })
  for (let i = 0; i < 4; i++) bridge.stepFrame()
  bridge.drainUncompressedS2CPackets()
  const pClient = conn.handle.pClient >>> 0
  const pPlayer = conn.handle.getPlayerPtr() >>> 0
  const px = UNIT_GetPosX113c(bridge.m, pPlayer)
  const py = UNIT_GetPosY113c(bridge.m, pPlayer)
  return { bridge, pClient, pPlayer, px, py }
}

function findRoomWithoutClient(
  bridge: D2gsKernelBridge113c,
  pClient: number,
): { pRoom: number; rx: number; ry: number } | null {
  const { m, pGame } = bridge
  const pAct = m.u32((pGame + 0xbc + 4 * 4) >>> 0) >>> 0
  if (pAct === 0) return null
  let pRoom = m.u32((pAct + 0x10) >>> 0) >>> 0
  let guard = 0
  while (pRoom !== 0 && guard < 512) {
    const nClients = m.u32((pRoom + 0x78) >>> 0) >>> 0
    const pClients = m.u32((pRoom + 0x48) >>> 0) >>> 0
    let hasClient = false
    for (let i = 0; i < nClients; i++) {
      if ((m.u32((pClients + i * 4) >>> 0) >>> 0) === pClient) {
        hasClient = true
        break
      }
    }
    if (!hasClient && nClients === 0) {
      const pCoords = m.u32((pRoom + 0x4c) >>> 0) >>> 0
      if (pCoords !== 0) {
        const rx = (m.u32(pCoords) | 0) + 2
        const ry = (m.u32((pCoords + 4) >>> 0) | 0) + 2
        return { pRoom, rx, ry }
      }
    }
    pRoom = m.u32((pRoom + 0x7c) >>> 0) >>> 0
    guard++
  }
  return null
}

describe('[#2081] K8b-4 Act 5 A5G1 kernel parity regressions', () => {
  it('0x6FD13664 -> 0x6FC69A50: monster room sync emits 0x67 (not 0x68) when target room has nNumClients === 0', () => {
    const { bridge, pClient, px, py } = createHydratedBridge(110)
    const { m } = bridge
    const { pMonster: pMover, unitId: moverId } = bridge.createKernelMonsterInRoom({
      classId: 479, // overseer1
      x: px + 2,
      y: py,
      hp: 200,
      maxHp: 200,
    })
    const { pMonster: pOffscreenTarget } = bridge.createKernelMonsterInRoom({
      classId: 453, // minion1
      x: px + 3,
      y: py,
      hp: 100,
      maxHp: 100,
    })
    const pMoverRoom = UNITS_GetRoom113c(m, pMover) >>> 0
    expect(pMoverRoom).not.toBe(0)

    // Place target in a synthetic room with nNumClients === 0 so UNITROOM_IsClientInUnitRoom returns 0.
    const pFakeEmptyRoom = m.alloc(0x80)
    m.fill(pFakeEmptyRoom, 0x80, 0)
    const pTargetPath = m.get(pOffscreenTarget, D2UnitStrc.pPath) >>> 0
    m.setU32((pTargetPath + 0x1c) >>> 0, pFakeEmptyRoom)

    // Put mover in walk mode (2) targeting pOffscreenTarget.
    const pMoverPath = m.get(pMover, D2UnitStrc.pPath) >>> 0
    m.set(pMover, D2UnitStrc.dwAnimMode, 2)
    PATH_SetTargetUnit113c(m, pMoverPath, pOffscreenTarget)

    drainClientS2CPackets113c(m, pClient)
    UNIT_SendFullUnitSyncToClient113c(m, pClient, pMover, 0, undefined, bridge.pGame)

    const hexPkts = drainClientS2CPackets113c(m, pClient)
    const idHex = Buffer.from([
      moverId & 0xff,
      (moverId >>> 8) & 0xff,
      (moverId >>> 16) & 0xff,
      (moverId >>> 24) & 0xff,
    ]).toString('hex')
    const movePktsForMover = hexPkts.filter(
      (hex) => (hex.startsWith('67') || hex.startsWith('68')) && hex.slice(2, 10) === idHex,
    )
    expect(movePktsForMover.length).toBe(1)
    expect(movePktsForMover[0]!.startsWith('67')).toBe(true)
  })

  it('0x6FC2DBD0 -> 0x6FC2D040/0x6FC2DB00 + 0x6FC969A0 ev=5: Imp mounts Siege Beast, tracks position each tick, and dismounts cleanly', () => {
    const { bridge, px, py } = createHydratedBridge(111)
    const { m, pGame } = bridge
    const { pMonster: pImp } = bridge.createKernelMonsterInRoom({
      classId: 493, // imp2 (wBaseId = 0x1EC)
      x: px + 4,
      y: py,
      hp: 150,
      maxHp: 150,
    })
    const { pMonster: pBeast } = bridge.createKernelMonsterInRoom({
      classId: 442, // siegebeast2 (wBaseId = 0x1B9)
      x: px + 2,
      y: py + 1,
      hp: 500,
      maxHp: 500,
    })

    // Target the Siege Beast on the Imp's dynamic path and execute skill 330 (Imp Teleport).
    const pImpPath = m.get(pImp, D2UnitStrc.pPath) >>> 0
    PATH_SetTargetUnit113c(m, pImpPath, pBeast)

    const mounted = SKILLS_SrvDo_ImpTeleportOrMountSiegeBeast_6FC2DBD0_113c(m, pGame, pImp, 330, 1)
    expect(mounted).toBe(1)
    expect(STATES_CheckState113c(m, pImp, 0x8f)).not.toBe(0)
    expect(STATES_CheckState113c(m, pImp, 0x62)).not.toBe(0)
    expect(STATES_CheckState113c(m, pBeast, 0x62)).not.toBe(0)

    // Move the Siege Beast to a new subtile and advance one frame: persistent event 5 must
    // dispatch 0x6FCBE8E0 -> 0x6FC2C170 (SKILLS_SrvDo147_SyncOwnerPos) so the Imp follows.
    const pBeastPath = m.get(pBeast, D2UnitStrc.pPath) >>> 0
    const nextX = (UNIT_GetPosX113c(m, pBeast) + 2) | 0
    const nextY = (UNIT_GetPosY113c(m, pBeast) + 1) | 0
    const pBeastRoom = UNITS_GetRoom113c(m, pBeast) >>> 0
    PATH_SetPrecisionPosAndRecacheRoom113c(
      m,
      pBeastPath,
      ((nextX << 16) + 0x8000) >>> 0,
      ((nextY << 16) + 0x8000) >>> 0,
      pBeastRoom,
    )

    bridge.stepFrame()
    expect(UNIT_GetPosX113c(m, pImp)).toBe(UNIT_GetPosX113c(m, pBeast))
    expect(UNIT_GetPosY113c(m, pImp)).toBe(UNIT_GetPosY113c(m, pBeast))

    // Casting 0x6FC2DBD0 while mounted dismounts the Imp cleanly via 0x6FC2DB00.
    const dismounted = SKILLS_SrvDo_ImpTeleportOrMountSiegeBeast_6FC2DBD0_113c(
      m,
      pGame,
      pImp,
      330,
      1,
    )
    expect(dismounted).toBe(1)
    expect(STATES_CheckState113c(m, pImp, 0x8f)).toBe(0)
    expect(STATES_CheckState113c(m, pImp, 0x62)).toBe(0)
    expect(STATES_CheckState113c(m, pBeast, 0x62)).toBe(0)
  })

  it('0x6FCFEEE0 -> 0x6FCFAB00: killing 432:barricadedoor1 opens co-located Obj 571 (mode 2) and broadcasts S2C 0x0E', () => {
    const { bridge, pPlayer, px, py } = createHydratedBridge(112)
    const { m, pGame } = bridge
    const doorX = px + 3
    const doorY = py + 1
    const { pMonster: pDoorMon } = bridge.createKernelMonsterInRoom({
      classId: 432, // 0x1B0 barricadedoor1
      x: doorX,
      y: doorY,
      hp: 100,
      maxHp: 100,
    })
    const pDoorRoom = UNITS_GetRoom113c(m, pDoorMon) >>> 0
    expect(pDoorRoom).not.toBe(0)

    // Allocate co-located Obj 571 (0x23B) at the exact barricade door coords (mirrors 0x6FC66AE0).
    const pDoorObj = SUNIT_AllocUnitData113c(m, 2, 0x23b, doorX, doorY, pGame, pDoorRoom, 1, 0, 0) >>> 0
    expect(pDoorObj).not.toBe(0)
    const doorObjId = m.get(pDoorObj, D2UnitStrc.dwUnitId) >>> 0
    expect(m.get(pDoorObj, D2UnitStrc.dwAnimMode)).toBe(0)

    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets()

    // Kill the barricade door monster through SUNITDMG_ApplySideEffectsAndKill113c (RESULTFLAG_KILL = 0x02).
    const pDmg = m.alloc(0x70)
    m.fill(pDmg, 0x70, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x02)
    SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pDoorMon, pDmg)

    expect(m.get(pDoorObj, D2UnitStrc.dwAnimMode)).toBe(2)

    bridge.stepFrame()
    const pkts = bridge.drainUncompressedS2CPackets().map((r) => r.bytes)
    const pkt0E = pkts.find((p) => {
      if (p.length < 12 || p[0] !== 0x0e || p[1] !== 2) return false
      const id = (p[2]! | (p[3]! << 8) | (p[4]! << 16) | (p[5]! << 24)) >>> 0
      return id === doorObjId
    })
    expect(pkt0E).toBeDefined()
    expect(pkt0E![8]).toBe(2) // OBJMODE_OPENED
  })

  it('0x6FD01610 -> 0x6FC9B0A0: monster teleporting from an out-of-range room into client room emits S2C 0xAC and 0xAA', () => {
    const { bridge, pClient, pPlayer, px, py } = createHydratedBridge(111)
    const { m, pGame } = bridge
    const pPlayerRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(pPlayerRoom).not.toBe(0)

    // Spawn a monster inside the player's room, then relocate its path to an inactive room with 0 clients.
    const { pMonster: pImp, unitId: impId } = bridge.createKernelMonsterInRoom({
      classId: 492, // imp1
      x: px + 2,
      y: py,
      hp: 150,
      maxHp: 150,
    })
    const offscreen = findRoomWithoutClient(bridge, pClient)
    const pOffRoom = offscreen !== null ? offscreen.pRoom : m.alloc(0x80)
    if (offscreen === null) {
      m.fill(pOffRoom, 0x80, 0)
    }
    const pImpPath = m.get(pImp, D2UnitStrc.pPath) >>> 0
    UNITROOM_RemoveUnitFromRoom113c(m, pImp)
    m.setU32((pImpPath + D2DynamicPathStrc.pRoom.off) >>> 0, pOffRoom)
    UNITROOM_AddUnitToRoom113c(m, pImp, pOffRoom)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets()

    // Teleport the Imp back into the client's active room via 0x6FD019C0 -> 0x6FD01610 -> 0x6FC9B0A0.
    const ok = DUNGEON_TeleportUnitToRoomAndCoords_6FD019C0_113c(
      m,
      px + 2,
      pPlayerRoom,
      py + 1,
      pGame,
      pImp,
      1,
      0,
    )
    expect(ok).toBe(1)

    bridge.stepFrame()
    const pkts = bridge.drainUncompressedS2CPackets().map((r) => r.bytes)
    const assignPkts = pkts.filter((p) => {
      if (p.length < 5 || p[0] !== 0xac) return false
      const id = (p[1]! | (p[2]! << 8) | (p[3]! << 16) | (p[4]! << 24)) >>> 0
      return id === (impId >>> 0)
    })
    const statePkts = pkts.filter((p) => {
      if (p.length < 6 || p[0] !== 0xaa || p[1] !== 1) return false
      const id = (p[2]! | (p[3]! << 8) | (p[4]! << 16) | (p[5]! << 24)) >>> 0
      return id === (impId >>> 0)
    })
    expect(assignPkts.length).toBe(1)
    expect(statePkts.length).toBe(1)
  })

  it('0x6FCB71F0 -> 0x6FD01610 -> 0x6FC9B0A0: warping/resurrecting a merc from NULL room emits exactly one S2C 0xAC and 0xAA (no duplicate pre-sync)', () => {
    const { bridge, pClient, pPlayer, px, py } = createHydratedBridge(1)
    const { m, pGame } = bridge
    const pPlayerRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    expect(pPlayerRoom).not.toBe(0)

    const { pMonster: pMerc, unitId: mercId } = bridge.createKernelMonsterInRoom({
      classId: 271, // roguehire
      x: px + 2,
      y: py,
      hp: 100,
      maxHp: 100,
    })

    // Simulate dead/unplaced merc (pRoom = 0, matching k6s3-crafting-runewords-c2s-monai F1089 -> F1090).
    const pMercPath = m.get(pMerc, D2UnitStrc.pPath) >>> 0
    UNITROOM_RemoveUnitFromRoom113c(m, pMerc)
    m.setU32((pMercPath + D2DynamicPathStrc.pRoom.off) >>> 0, 0)
    drainClientS2CPackets113c(m, pClient)

    PETS_WarpPetUnitToRoomAndCoord_6FCB71F0_113c(m, pMerc, pPlayerRoom, pGame, px, py)

    const hexPkts = drainClientS2CPackets113c(m, pClient)
    const idHex = Buffer.from([
      mercId & 0xff,
      (mercId >>> 8) & 0xff,
      (mercId >>> 16) & 0xff,
      (mercId >>> 24) & 0xff,
    ]).toString('hex')
    const assignPkts = hexPkts.filter((h) => h.startsWith('ac') && h.slice(2, 10) === idHex)
    const statePkts = hexPkts.filter((h) => h.startsWith('aa01') && h.slice(4, 12) === idHex)
    expect(assignPkts.length).toBe(1)
    expect(statePkts.length).toBe(1)
  })
})
