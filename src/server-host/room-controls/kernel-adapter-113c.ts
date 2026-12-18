/**
 * Kernel adapter implementing `RoomControlBridgePort` on top of `D2gsKernelBridge113c`.
 *
 * Isolates room-control kernel hooks (`SUNIT_KillMonsterWithDrops113c`,
 * `SUNIT_FlushClientRoomUpdatesOnly113c`, `ITEMS_DropGoldPileAtCoords113c`,
 * `registerMonsterSpawnClassOverride113c`) and `monstats-113c-data` filters out of
 * `d2gs-kernel-bridge-113c.ts` so single-player & K5/K6 replay harnesses retain an
 * exact zero-delta kernel import graph.
 */

import { DRLG_GetActNoFromLevelId113c } from '../../server/common/drlg/drlg.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../server/common/dungeon.ts'
import { hasLoadedU32_113c } from '../../server/common/fog-linker-113c.ts'
import { STATLIST_GetUnitStat113c } from '../../server/common/statlist.ts'
import {
  UNIT_GetAlignment113c,
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../server/common/unit.ts'
import { AIGENERAL_GetPackLeaderUnit113c } from '../../server/game/ai-fallen-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
} from '../../server/game/game-strc.ts'
import { ITEMS_DropGoldPileAtCoords113c } from '../../server/game/k2-real-itemdrop-113c.ts'
import { registerMonsterSpawnClassOverride113c } from '../../server/game/regpop-spawn-113c.ts'
import {
  SUNIT_FlushClientRoomUpdatesOnly113c,
  SUNIT_KillMonsterWithDrops113c,
  syncAndPruneSliceWorld113c,
} from '../../server/game/replay-kernel-113c.ts'
import { D2UnitStrc } from '../../server/mem/layout.generated.ts'
import type { D2gsKernelBridge113c } from '../d2gs-kernel-bridge-113c.ts'
import { isHostileKillableClass113c } from './monster-filter.ts'
import type {
  RoomControlBridgePort,
  RoomControlKillMonstersOptions,
  RoomControlKillMonstersResult,
  RoomControlLivePlayerInfo,
  RoomControlReplaceMonstersResult,
  RoomControlRevertMonstersResult,
  RoomControlSpawnClassOverride,
} from './types.ts'

const UNIT_PLAYER = 0
const UNIT_MONSTER = 1
const UNIT_ITEM_113C = 4
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_LEVEL = 12

export class RoomControlKernelAdapter113c implements RoomControlBridgePort {
  private readonly bridge: D2gsKernelBridge113c
  private readonly unregisterEndGame: () => void

  constructor(bridge: D2gsKernelBridge113c) {
    this.bridge = bridge
    const access = bridge.getRoomControlBridgeAccess()
    this.unregisterEndGame = access.registerEndGameHook(() => {
      registerMonsterSpawnClassOverride113c(access.m, null)
    })
  }

  get difficulty(): number {
    return this.bridge.difficulty
  }

  get frame(): number {
    return this.bridge.frame
  }

  get initSeed(): number {
    return this.bridge.initSeed
  }

  dispose(): void {
    const access = this.bridge.getRoomControlBridgeAccess()
    registerMonsterSpawnClassOverride113c(access.m, null)
    this.unregisterEndGame()
  }

  sendSystemChatMessage(
    clientId: number | 'all',
    message: string,
    opts?: {
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    },
  ): number {
    return this.bridge.sendSystemChatMessage(clientId, message, opts)
  }

  freezeLivePlayersForPause(): number {
    return this.bridge.freezeLivePlayersForPause()
  }

  listLivePlayersForAdmin(): readonly RoomControlLivePlayerInfo[] {
    return this.bridge.listLivePlayersForAdmin()
  }

  killMonstersInScopeForAdmin(
    opts: RoomControlKillMonstersOptions,
  ): RoomControlKillMonstersResult {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) {
      return {
        killedCount: 0,
        droppedItemCount: 0,
        scope: opts.scope,
        triggerDrops: opts.triggerDrops,
      }
    }
    const players = this.listLivePlayersForAdmin()
    let scopedPlayers = players
    if (opts.targetCharName !== null) {
      const needle = opts.targetCharName.toLowerCase()
      scopedPlayers = players.filter((p) => p.charName.toLowerCase() === needle)
      if (scopedPlayers.length === 0) {
        return {
          killedCount: 0,
          droppedItemCount: 0,
          scope: opts.scope,
          triggerDrops: opts.triggerDrops,
        }
      }
    }

    const allowedAreas = new Set<number>()
    const allowedActs = new Set<number>()
    for (let i = 0; i < scopedPlayers.length; i++) {
      const p = scopedPlayers[i]!
      if (p.areaId > 0) allowedAreas.add(p.areaId)
      allowedActs.add(p.actIdx)
    }
    const fallbackAreaId = access.getAreaId()
    const fallbackActIdx = access.getActIdx()
    if (allowedAreas.size === 0 && fallbackAreaId > 0) allowedAreas.add(fallbackAreaId)
    if (allowedActs.size === 0) allowedActs.add(fallbackActIdx)

    const pKiller =
      scopedPlayers.find((p) => p.alive)?.pPlayer ??
      players.find((p) => p.alive)?.pPlayer ??
      access.findFirstGamePlayerUnit()

    // Snapshot candidate pointers first so death callbacks / drops never mutate the traversal list.
    const candidates: number[] = []
    const monHashBase = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pMon = m.u32((monHashBase + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pMon !== 0 && guard++ < 4096) {
        const pNext = m.get(pMon, D2UnitStrc.pGameHashNext) >>> 0
        if ((m.get(pMon, D2UnitStrc.dwUnitType) >>> 0) === UNIT_MONSTER) {
          const mode = m.get(pMon, D2UnitStrc.dwAnimMode) | 0
          const classId = m.get(pMon, D2UnitStrc.dwClassId) | 0
          if (mode !== 0 && mode !== 12 && isHostileKillableClass113c(classId)) {
            if ((UNIT_GetAlignment113c(m, pMon) | 0) === 0) {
              const pLeader = AIGENERAL_GetPackLeaderUnit113c(m, pMon) >>> 0
              const isPlayerPet =
                pLeader !== 0 &&
                hasLoadedU32_113c(m, pLeader) &&
                (m.u32(pLeader) >>> 0) === UNIT_PLAYER
              if (!isPlayerPet) {
                const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
                const monArea =
                  pRoom !== 0 ? (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) : fallbackAreaId
                const monAct =
                  monArea > 0 ? (DRLG_GetActNoFromLevelId113c(m, monArea) | 0) : fallbackActIdx
                const matches =
                  opts.scope === 'all' ||
                  (opts.scope === 'act' && allowedActs.has(monAct)) ||
                  (opts.scope === 'area' && allowedAreas.has(monArea))
                if (matches) {
                  candidates.push(pMon)
                }
              }
            }
          }
        }
        pMon = pNext
      }
    }

    let killedCount = 0
    let droppedItemCount = 0
    for (let i = 0; i < candidates.length; i++) {
      const pMon = candidates[i]!
      const res = SUNIT_KillMonsterWithDrops113c(
        sliceWorld,
        pMon,
        pKiller,
        opts.triggerDrops,
      )
      if (res.killed) {
        killedCount++
        droppedItemCount += res.droppedItemCount
      }
    }
    access.syncItemUnitIdCounters()
    syncAndPruneSliceWorld113c(sliceWorld)
    if (opts.paused && killedCount > 0) {
      SUNIT_FlushClientRoomUpdatesOnly113c(sliceWorld)
      access.flushAllClients()
    }
    return {
      killedCount,
      droppedItemCount,
      scope: opts.scope,
      triggerDrops: opts.triggerDrops,
    }
  }

  dropGoldPileNearPlayerForAdmin(
    pPlayer: number,
    offsetX: number,
    offsetY: number,
    goldAmount: number,
    paused: boolean,
  ): boolean {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0 || (pPlayer >>> 0) === 0) return false
    const plr = pPlayer >>> 0
    if (!hasLoadedU32_113c(m, plr) || (m.u32(plr) >>> 0) !== UNIT_PLAYER) return false
    const px = UNITS_GetX113c(m, plr) | 0
    const py = UNITS_GetY113c(m, plr) | 0
    const pPlrRoom = UNITS_GetRoom113c(m, plr) >>> 0
    const fallbackRoom = pPlrRoom !== 0 ? pPlrRoom : access.getDefaultRoomPtr()
    if (fallbackRoom === 0) return false
    const tx = (px + (offsetX | 0)) | 0
    const ty = (py + (offsetY | 0)) | 0
    const pTargetRoom = access.resolveRoomAtSubtile(tx, ty, fallbackRoom) || fallbackRoom
    const ilvl = Math.max(1, STATLIST_GetUnitStat113c(m, plr, STAT_LEVEL, 0) | 0)
    const pGold =
      ITEMS_DropGoldPileAtCoords113c(
        m,
        pGame,
        pTargetRoom,
        tx,
        ty,
        goldAmount | 0,
        ilvl,
      ) >>> 0
    if (pGold === 0) return false
    access.syncItemUnitIdCounters()
    const goldId = m.get(pGold, D2UnitStrc.dwUnitId) >>> 0
    sliceWorld.unitsByKey.set(`${UNIT_ITEM_113C}:${goldId}`, pGold)
    if (paused) {
      SUNIT_FlushClientRoomUpdatesOnly113c(sliceWorld)
      access.flushAllClients()
    }
    return true
  }

  countGroundItemsInGame(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    let count = 0
    const itemHashBase = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[4]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pItem = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pItem !== 0 && guard++ < 4096) {
        const pNext = m.get(pItem, D2UnitStrc.pGameHashNext) >>> 0
        if ((m.get(pItem, D2UnitStrc.dwUnitType) >>> 0) === UNIT_ITEM_113C) {
          const mode = m.get(pItem, D2UnitStrc.dwAnimMode) | 0
          if (mode === 3 || mode === 5) count++
        }
        pItem = pNext
      }
    }
    return count
  }

  setMonsterSpawnClassOverride(override: RoomControlSpawnClassOverride | null): void {
    const access = this.bridge.getRoomControlBridgeAccess()
    if (override === null) {
      registerMonsterSpawnClassOverride113c(access.m, null)
      return
    }
    const targetGame = access.pGame >>> 0
    registerMonsterSpawnClassOverride113c(access.m, (_mem, pGame, _pRoom, nClassId, wFlags) => {
      if ((pGame >>> 0) !== targetGame) return null
      return override(nClassId, wFlags)
    })
  }

  replaceLiveMonstersWithClassForAdmin(
    targetClassId: number,
    predicate: (classId: number) => boolean,
    _paused: boolean,
  ): RoomControlReplaceMonstersResult {
    const originalsByNewUnitId = new Map<number, number>()
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) {
      return { convertedCount: 0, skippedCount: 0, originalsByNewUnitId }
    }
    interface ReplaceSnap {
      readonly pMon: number
      readonly unitId: number
      readonly origClassId: number
      readonly pRoom: number
      readonly levelId: number
      readonly actIdx: number
      readonly x: number
      readonly y: number
      readonly hpRatio: number
    }
    const snaps: ReplaceSnap[] = []
    let skippedCount = 0
    const fallbackActIdx = access.getActIdx()
    const monHashBase = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pMon = m.u32((monHashBase + (b << 2)) >>> 0) >>> 0
      let guard = 0
      while (pMon !== 0 && guard++ < 4096) {
        const pNext = m.get(pMon, D2UnitStrc.pGameHashNext) >>> 0
        if ((m.get(pMon, D2UnitStrc.dwUnitType) >>> 0) === UNIT_MONSTER) {
          const mode = m.get(pMon, D2UnitStrc.dwAnimMode) | 0
          const classId = m.get(pMon, D2UnitStrc.dwClassId) | 0
          if (mode !== 0 && mode !== 12) {
            const pMonData = m.get(pMon, D2UnitStrc.pUnitData) >>> 0
            const typeFlags =
              pMonData !== 0 && hasLoadedU32_113c(m, (pMonData + 0x14) >>> 0)
                ? m.u8((pMonData + 0x16) >>> 0)
                : 0
            const isSuperUnique = (typeFlags & 0x02) !== 0
            const isHostileAlign = (UNIT_GetAlignment113c(m, pMon) | 0) === 0
            const pLeader = AIGENERAL_GetPackLeaderUnit113c(m, pMon) >>> 0
            const isPlayerPet =
              pLeader !== 0 &&
              hasLoadedU32_113c(m, pLeader) &&
              (m.u32(pLeader) >>> 0) === UNIT_PLAYER
            const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
            if (
              !isSuperUnique &&
              isHostileAlign &&
              !isPlayerPet &&
              pRoom !== 0 &&
              predicate(classId)
            ) {
              const curHp = STATLIST_GetUnitStat113c(m, pMon, STAT_HITPOINTS, 0) | 0
              const maxHp = Math.max(1, STATLIST_GetUnitStat113c(m, pMon, STAT_MAXHP, 0) | 0)
              const levelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0
              const actIdx = levelId > 0 ? (DRLG_GetActNoFromLevelId113c(m, levelId) | 0) : fallbackActIdx
              snaps.push({
                pMon,
                unitId: m.get(pMon, D2UnitStrc.dwUnitId) >>> 0,
                origClassId: classId,
                pRoom,
                levelId,
                actIdx,
                x: UNITS_GetX113c(m, pMon) | 0,
                y: UNITS_GetY113c(m, pMon) | 0,
                hpRatio: Math.max(0.01, Math.min(1, curHp / maxHp)),
              })
            } else {
              skippedCount++
            }
          }
        }
        pMon = pNext
      }
    }

    let convertedCount = 0
    for (let i = 0; i < snaps.length; i++) {
      const s = snaps[i]!
      const pNew = access.swapLiveMonsterUnit(
        s.pMon,
        s.unitId,
        s.pRoom,
        s.levelId,
        s.actIdx,
        s.x,
        s.y,
        targetClassId,
        s.hpRatio,
      )
      if (pNew !== 0) {
        const newUnitId = m.get(pNew, D2UnitStrc.dwUnitId) >>> 0
        originalsByNewUnitId.set(newUnitId, s.origClassId)
        convertedCount++
      } else {
        skippedCount++
      }
    }
    if (convertedCount > 0) {
      syncAndPruneSliceWorld113c(sliceWorld)
      access.flushAllClients()
    }
    return { convertedCount, skippedCount, originalsByNewUnitId }
  }

  revertReplacedMonstersForAdmin(
    originalsByNewUnitId: ReadonlyMap<number, number>,
    _paused: boolean,
  ): RoomControlRevertMonstersResult {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0 || originalsByNewUnitId.size === 0) {
      return { revertedCount: 0, skippedDeadCount: originalsByNewUnitId.size }
    }
    const fallbackActIdx = access.getActIdx()
    let revertedCount = 0
    let skippedDeadCount = 0
    for (const [cowUnitId, origClassId] of originalsByNewUnitId) {
      const pMon = SUNIT_GetServerUnit113c(m, pGame, UNIT_MONSTER, cowUnitId >>> 0) >>> 0
      if (pMon === 0 || !hasLoadedU32_113c(m, pMon)) {
        skippedDeadCount++
        continue
      }
      const mode = m.get(pMon, D2UnitStrc.dwAnimMode) | 0
      if (mode === 0 || mode === 12) {
        skippedDeadCount++
        continue
      }
      const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
      if (pRoom === 0) {
        skippedDeadCount++
        continue
      }
      const curHp = STATLIST_GetUnitStat113c(m, pMon, STAT_HITPOINTS, 0) | 0
      const maxHp = Math.max(1, STATLIST_GetUnitStat113c(m, pMon, STAT_MAXHP, 0) | 0)
      const hpRatio = Math.max(0.01, Math.min(1, curHp / maxHp))
      const levelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0
      const actIdx = levelId > 0 ? (DRLG_GetActNoFromLevelId113c(m, levelId) | 0) : fallbackActIdx
      const x = UNITS_GetX113c(m, pMon) | 0
      const y = UNITS_GetY113c(m, pMon) | 0
      const pRestored = access.swapLiveMonsterUnit(
        pMon,
        cowUnitId >>> 0,
        pRoom,
        levelId,
        actIdx,
        x,
        y,
        origClassId,
        hpRatio,
      )
      if (pRestored !== 0) {
        revertedCount++
      } else {
        skippedDeadCount++
      }
    }
    if (revertedCount > 0) {
      syncAndPruneSliceWorld113c(sliceWorld)
      access.flushAllClients()
    }
    return { revertedCount, skippedDeadCount }
  }
}

export function createRoomControlKernelAdapter113c(
  bridge: D2gsKernelBridge113c,
): RoomControlKernelAdapter113c {
  return new RoomControlKernelAdapter113c(bridge)
}
