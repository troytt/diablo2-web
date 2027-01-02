/**
 * Kernel adapter implementing `RoomControlBridgePort` on top of `D2gsKernelBridge113c`.
 *
 * Isolates room-control kernel hooks (`room-controls-hooks-113c.ts`,
 * `SUNIT_KillMonsterWithDrops113c`, `SUNIT_FlushClientRoomUpdatesOnly113c`,
 * `ITEMS_DropGoldPileAtCoords113c`, `registerMonsterSpawnClassOverride113c`) and
 * `monstats-113c-data` filters out of `d2gs-kernel-bridge-113c.ts` so single-player &
 * K5/K6 replay harnesses retain an exact zero-delta kernel import graph.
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
import {
  buildDcloneWalksPacket0x5A_113c,
  buildFireworksWavePacket113c,
  buildPlaySoundPacket0x2C_113c,
  clearAllHostilityInGameForRoomControl113c,
  clearGroundItemsForRoomControl113c,
  clearRoomControlKernelState113c,
  countLiveHostileMonstersInGame113c,
  getOrCreateRoomControlKernelState113c,
  getRoomControlKernelState113c,
  openSecretPortalForRoomControl113c,
  promoteLiveMonstersToUniqueForRoomControl113c,
  pruneRoomControlKernelStateIfDefault113c,
  recallPlayersToTownForRoomControl113c,
  recomputeLiveMonstersHpForRoomControl113c,
  refillPlayersManaStaminaForRoomControl113c,
  registerRoomControlPostSpawnSync113c,
  syncLiveMonstersChaosAuraForRoomControl113c,
  syncLiveMonstersResistForRoomControl113c,
  syncLiveMonstersSpeedForRoomControl113c,
  syncPlayersAuraForRoomControl113c,
  syncPlayersTurboForRoomControl113c,
} from '../../server/game/room-controls-hooks-113c.ts'
import { D2UnitStrc } from '../../server/mem/layout.generated.ts'
import type { D2gsKernelBridge113c } from '../d2gs-kernel-bridge-113c.ts'
import { isHostileKillableClass113c } from './monster-filter.ts'
import type {
  RoomControlBridgePort,
  RoomControlClearGroundResult,
  RoomControlKernelModifiersPatch,
  RoomControlKillMonstersOptions,
  RoomControlKillMonstersResult,
  RoomControlLivePlayerInfo,
  RoomControlOpenPortalResult,
  RoomControlPlayerAura,
  RoomControlRecallTownResult,
  RoomControlReplaceMonstersResult,
  RoomControlRevertMonstersResult,
  RoomControlSecretPortalKind,
  RoomControlSpawnBossFailureReason,
  RoomControlSpawnBossResult,
  RoomControlSpawnClassOverride,
} from './types.ts'

const UNIT_PLAYER = 0
const UNIT_MONSTER = 1
const UNIT_ITEM_113C = 4
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_LEVEL = 12
const MAX_LIVE_HOSTILE_MONSTERS_FOR_BOSS_SPAWN = 512

const BOSS_SPAWN_OFFSETS: readonly (readonly [number, number])[] = [
  [6, 0],
  [-6, 0],
  [0, 6],
  [0, -6],
  [5, 5],
  [-5, 5],
  [5, -5],
  [-5, -5],
  [4, 0],
  [-4, 0],
  [0, 4],
  [0, -4],
  [8, 0],
  [-8, 0],
  [0, 8],
  [0, -8],
]

function buildRemoveUnitPacket0x0A(unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(6)
  pkt[0] = 0x0a
  pkt[1] = unitType & 0xff
  pkt[2] = unitId & 0xff
  pkt[3] = (unitId >>> 8) & 0xff
  pkt[4] = (unitId >>> 16) & 0xff
  pkt[5] = (unitId >>> 24) & 0xff
  return pkt
}

function normalizeTargetNeedle(targetCharName: string | null): string | null {
  if (targetCharName === null) return null
  const trimmed = targetCharName.trim().toLowerCase()
  if (trimmed.length === 0 || trimmed === 'all') return null
  return trimmed
}

export class RoomControlKernelAdapter113c implements RoomControlBridgePort {
  private readonly bridge: D2gsKernelBridge113c
  private readonly unregisterEndGame: () => void
  private disposed = false

  constructor(bridge: D2gsKernelBridge113c) {
    this.bridge = bridge
    const access = bridge.getRoomControlBridgeAccess()
    this.installPostSpawnSync()
    this.unregisterEndGame = access.registerEndGameHook(() => {
      this.disposed = true
      clearRoomControlKernelState113c(access.m, access.pGame)
      registerMonsterSpawnClassOverride113c(access.m, null)
    })
  }

  private installPostSpawnSync(): void {
    const access = this.bridge.getRoomControlBridgeAccess()
    if (this.disposed || access.isClosed() || access.pGame === 0) return
    registerRoomControlPostSpawnSync113c(access.m, access.pGame, () => {
      if (this.disposed || access.isClosed() || access.pGame === 0) return
      syncAndPruneSliceWorld113c(access.sliceWorld)
      access.flushAllClients()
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

  get isExpansion(): boolean {
    return this.bridge.getRoomControlBridgeAccess().isExpansion()
  }

  get initialMaxPlayers(): number {
    return this.bridge.getRoomControlBridgeAccess().getInitialMaxPlayers()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const access = this.bridge.getRoomControlBridgeAccess()
    clearRoomControlKernelState113c(access.m, access.pGame)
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

  setKernelModifiers(patch: RoomControlKernelModifiersPatch): void {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return

    const state = getOrCreateRoomControlKernelState113c(m, pGame, this.bridge.initSeed)
    if (patch.stopSpawn !== undefined) state.stopSpawn = patch.stopSpawn
    if (patch.disablePvp !== undefined) state.disablePvp = patch.disablePvp
    if (patch.disableLoot !== undefined) state.disableLoot = patch.disableLoot
    if (patch.godMode !== undefined) state.godMode = patch.godMode
    if (patch.godModeTarget !== undefined) state.godModeTarget = patch.godModeTarget
    if (patch.simulatedPlayers !== undefined) state.simulatedPlayers = patch.simulatedPlayers
    if (patch.dropRateMode !== undefined) state.dropRateMode = patch.dropRateMode
    if (patch.bonusMf !== undefined) state.bonusMf = patch.bonusMf
    if (patch.bonusMfTarget !== undefined) state.bonusMfTarget = patch.bonusMfTarget
    if (patch.xpMult !== undefined) state.xpMult = patch.xpMult
    if (patch.xpTarget !== undefined) state.xpTarget = patch.xpTarget
    if (patch.gfMult !== undefined) state.gfMult = patch.gfMult
    if (patch.gfTarget !== undefined) state.gfTarget = patch.gfTarget
    if (patch.runeWeightMult !== undefined) state.runeWeightMult = patch.runeWeightMult
    if (patch.densityMult !== undefined) state.densityMult = patch.densityMult
    if (patch.champRatioMult !== undefined) state.champRatioMult = patch.champRatioMult
    if (patch.monHpMult !== undefined) state.monHpMult = patch.monHpMult
    if (patch.monDmgMult !== undefined) state.monDmgMult = patch.monDmgMult
    if (patch.monSpdMult !== undefined) state.monSpdMult = patch.monSpdMult
    if (patch.monResDelta !== undefined) state.monResDelta = patch.monResDelta
    if (patch.alvlBonus !== undefined) state.alvlBonus = patch.alvlBonus
    if (patch.allAreas85 !== undefined) state.allAreas85 = patch.allAreas85
    if (patch.forceDropQuality !== undefined) state.forceDropQuality = patch.forceDropQuality
    if (patch.uniqueAllowDupes !== undefined) state.uniqueAllowDupes = patch.uniqueAllowDupes
    if (patch.uniqueIgnoreTc !== undefined) state.uniqueIgnoreTc = patch.uniqueIgnoreTc
    if (patch.dropPoolOverride !== undefined) state.dropPoolOverride = patch.dropPoolOverride
    if (patch.potionFlood !== undefined) state.potionFlood = patch.potionFlood
    if (patch.lootPinataMult !== undefined) state.lootPinataMult = patch.lootPinataMult
    if (patch.dcloneArmed !== undefined) state.dcloneArmed = patch.dcloneArmed
    if (patch.uberTristramBossesArmed !== undefined) {
      state.uberTristramBossesArmed = patch.uberTristramBossesArmed
    }
    if (patch.monChaosAura !== undefined) state.monChaosAura = patch.monChaosAura
    if (patch.allUniqueMon !== undefined) state.allUniqueMon = patch.allUniqueMon
    if (patch.oneHp !== undefined) state.oneHp = patch.oneHp
    if (patch.infManaTarget !== undefined) state.infManaTarget = patch.infManaTarget

    if (state.alvlBonus <= 0 && !state.allAreas85) {
      state.monAlvlBoostedUnitIds.clear()
    }
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
  }

  clearAllKernelModifiers(): void {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (pGame === 0) return
    clearRoomControlKernelState113c(m, pGame)
    // Preserve post-spawn sync callback while the room remains alive so post-reset DClone or
    // Uber Tristram spawns in the same room continue to sync sliceWorld immediately.
    if (!this.disposed && !access.isClosed()) {
      this.installPostSpawnSync()
    }
  }

  clearAllHostility(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const cleared = clearAllHostilityInGameForRoomControl113c(m, pGame)
    if (cleared > 0) {
      access.flushAllClients()
    }
    return cleared
  }

  recallPlayersToTown(targetCharName: string | null): RoomControlRecallTownResult {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) {
      return { recalledCount: 0, alreadyInTownCount: 0, failedCount: 0 }
    }
    const res = recallPlayersToTownForRoomControl113c(m, pGame, targetCharName)
    if (res.recalledCount > 0) {
      syncAndPruneSliceWorld113c(sliceWorld)
      SUNIT_FlushClientRoomUpdatesOnly113c(sliceWorld)
      access.flushAllClients()
    }
    return res
  }

  clearGroundItems(keepValuable: boolean): RoomControlClearGroundResult {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) {
      return { clearedCount: 0, keptCount: 0 }
    }
    const res = clearGroundItemsForRoomControl113c(m, pGame, keepValuable)
    for (const [actIdx, unitIds] of res.removedByAct) {
      for (let i = 0; i < unitIds.length; i++) {
        const removePkt = buildRemoveUnitPacket0x0A(UNIT_ITEM_113C, unitIds[i]!)
        access.broadcastRawS2cToActClients(actIdx, removePkt)
      }
    }
    if (res.clearedCount > 0) {
      syncAndPruneSliceWorld113c(sliceWorld)
      access.flushAllClients()
    }
    return { clearedCount: res.clearedCount, keptCount: res.keptCount }
  }

  applyLiveMonsterHp(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) return 0
    const state = getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const updated = recomputeLiveMonstersHpForRoomControl113c(
      m,
      pGame,
      state,
      isHostileKillableClass113c,
    )
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    if (updated > 0) {
      SUNIT_FlushClientRoomUpdatesOnly113c(sliceWorld)
      access.flushAllClients()
    }
    return updated
  }

  applyLiveMonsterSpeed(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const state = getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const updated = syncLiveMonstersSpeedForRoomControl113c(
      m,
      pGame,
      state,
      isHostileKillableClass113c,
    )
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    return updated
  }

  applyLiveMonsterResist(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const state = getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const updated = syncLiveMonstersResistForRoomControl113c(
      m,
      pGame,
      state,
      isHostileKillableClass113c,
    )
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    return updated
  }

  applyLiveMonsterAura(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const state = getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const affected = syncLiveMonstersChaosAuraForRoomControl113c(
      m,
      pGame,
      state,
      isHostileKillableClass113c,
    )
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    if (affected > 0) {
      access.flushAllClients()
    }
    return affected
  }

  promoteLiveMonstersUnique(maxBatch = 64): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) return 0
    const res = promoteLiveMonstersToUniqueForRoomControl113c(
      m,
      pGame,
      isHostileKillableClass113c,
      maxBatch,
    )
    for (const [actIdx, list] of res.promotedByAct) {
      for (let i = 0; i < list.length; i++) {
        const entry = list[i]!
        access.broadcastRawS2cToActClients(
          actIdx,
          buildRemoveUnitPacket0x0A(UNIT_MONSTER, entry.unitId),
        )
        access.sendMonsterAssignToActClients(actIdx, entry.pMon)
      }
    }
    if (res.promotedCount > 0) {
      syncAndPruneSliceWorld113c(sliceWorld)
      access.flushAllClients()
    }
    return res.promotedCount
  }

  syncPlayerTurbo(enabled: boolean, targetCharName: string | null): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const state = enabled
      ? getOrCreateRoomControlKernelState113c(m, pGame, this.bridge.initSeed)
      : getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const affected = syncPlayersTurboForRoomControl113c(m, pGame, state, enabled, targetCharName)
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    if (affected > 0) {
      access.flushAllClients()
    }
    return affected
  }

  refillPlayerManaStamina(targetCharName: string | null): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const refilled = refillPlayersManaStaminaForRoomControl113c(m, pGame, targetCharName)
    if (refilled > 0) {
      access.flushAllClients()
    }
    return refilled
  }

  syncPlayerAura(aura: RoomControlPlayerAura | null, targetCharName: string | null): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const state =
      aura !== null
        ? getOrCreateRoomControlKernelState113c(m, pGame, this.bridge.initSeed)
        : getRoomControlKernelState113c(m, pGame)
    if (state === undefined) return 0
    const affected = syncPlayersAuraForRoomControl113c(m, pGame, state, aura, targetCharName)
    pruneRoomControlKernelStateIfDefault113c(m, pGame)
    if (affected > 0) {
      access.flushAllClients()
    }
    return affected
  }

  private evaluateBossSpawnTarget(targetCharName: string | null):
    | {
        readonly ok: true
        readonly chosen: RoomControlLivePlayerInfo
        readonly chosenRoom: number
        readonly liveHostileCount: number
      }
    | {
        readonly ok: false
        readonly reason: RoomControlSpawnBossFailureReason
        readonly targetCharName: string | null
        readonly x: number
        readonly y: number
        readonly liveHostileCount?: number | undefined
      } {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) {
      return {
        ok: false,
        reason: 'SPAWN_FAILED',
        targetCharName: null,
        x: 0,
        y: 0,
      }
    }

    const liveHostileCount = countLiveHostileMonstersInGame113c(
      m,
      pGame,
      isHostileKillableClass113c,
    )
    if (liveHostileCount >= MAX_LIVE_HOSTILE_MONSTERS_FOR_BOSS_SPAWN) {
      return {
        ok: false,
        reason: 'MONSTER_CAP_REACHED',
        targetCharName: null,
        x: 0,
        y: 0,
        liveHostileCount,
      }
    }

    const players = this.listLivePlayersForAdmin()
    const alivePlayers: RoomControlLivePlayerInfo[] = []
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!
      if (p.alive && p.pPlayer !== 0) {
        alivePlayers.push(p)
      }
    }
    const needle = normalizeTargetNeedle(targetCharName)

    if (needle !== null) {
      let chosen: RoomControlLivePlayerInfo | undefined
      for (let i = 0; i < alivePlayers.length; i++) {
        const p = alivePlayers[i]!
        if (p.charName.toLowerCase() === needle) {
          chosen = p
          break
        }
      }
      if (chosen === undefined) {
        return {
          ok: false,
          reason: 'NO_ALIVE_PLAYER',
          targetCharName: null,
          x: 0,
          y: 0,
          liveHostileCount,
        }
      }
      const chosenRoom = UNITS_GetRoom113c(m, chosen.pPlayer) >>> 0
      if (chosenRoom === 0 || access.isRoomTown(chosenRoom)) {
        return {
          ok: false,
          reason: 'TARGET_IN_TOWN',
          targetCharName: chosen.charName,
          x: chosen.x,
          y: chosen.y,
          liveHostileCount,
        }
      }
      return { ok: true, chosen, chosenRoom, liveHostileCount }
    }

    if (alivePlayers.length === 0) {
      return {
        ok: false,
        reason: 'NO_ALIVE_PLAYER',
        targetCharName: null,
        x: 0,
        y: 0,
        liveHostileCount,
      }
    }
    for (let i = 0; i < alivePlayers.length; i++) {
      const candidate = alivePlayers[i]!
      const pRoom = UNITS_GetRoom113c(m, candidate.pPlayer) >>> 0
      if (pRoom !== 0 && !access.isRoomTown(pRoom)) {
        return { ok: true, chosen: candidate, chosenRoom: pRoom, liveHostileCount }
      }
    }
    const firstTown = alivePlayers[0]!
    return {
      ok: false,
      reason: 'TARGET_IN_TOWN',
      targetCharName: firstTown.charName,
      x: firstTown.x,
      y: firstTown.y,
      liveHostileCount,
    }
  }

  canSpawnBossNearPlayer(
    targetCharName: string | null,
  ): RoomControlSpawnBossFailureReason | null {
    const check = this.evaluateBossSpawnTarget(targetCharName)
    return check.ok ? null : check.reason
  }

  spawnBossNearPlayer(
    bossClassId: number,
    targetCharName: string | null,
  ): RoomControlSpawnBossResult {
    const check = this.evaluateBossSpawnTarget(targetCharName)
    if (!check.ok) {
      return {
        ok: false,
        reason: check.reason,
        classId: bossClassId,
        unitId: 0,
        targetCharName: check.targetCharName,
        x: check.x,
        y: check.y,
        ...(check.liveHostileCount !== undefined
          ? { liveHostileCount: check.liveHostileCount }
          : {}),
      }
    }

    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, sliceWorld } = access
    const { chosen, chosenRoom, liveHostileCount } = check

    if (chosen.areaId > 0) {
      access.ensureMonRegForArea(chosen.areaId)
    }

    let pBoss = 0
    for (let i = 0; i < BOSS_SPAWN_OFFSETS.length; i++) {
      const pair = BOSS_SPAWN_OFFSETS[i]!
      const tx = (chosen.x + pair[0]) | 0
      const ty = (chosen.y + pair[1]) | 0
      const pSpawnRoom = access.resolveRoomAtSubtile(tx, ty, chosenRoom) || chosenRoom
      if (access.isRoomTown(pSpawnRoom)) continue
      pBoss = access.spawnMonsterInRoomRaw(pSpawnRoom, bossClassId, tx, ty, 6, 0x40) >>> 0
      if (pBoss !== 0) break
    }
    if (pBoss === 0) {
      pBoss = access.spawnMonsterInRoomRaw(chosenRoom, bossClassId, chosen.x, chosen.y, 12, 0x40) >>> 0
    }
    if (pBoss === 0) {
      return {
        ok: false,
        reason: 'SPAWN_FAILED',
        classId: bossClassId,
        unitId: 0,
        targetCharName: chosen.charName,
        x: chosen.x,
        y: chosen.y,
        liveHostileCount,
      }
    }

    const unitId = m.get(pBoss, D2UnitStrc.dwUnitId) >>> 0
    const bx = UNITS_GetX113c(m, pBoss) | 0
    const by = UNITS_GetY113c(m, pBoss) | 0
    syncAndPruneSliceWorld113c(sliceWorld)
    access.sendMonsterAssignToActClients(chosen.actIdx, pBoss)
    access.flushAllClients()
    return {
      ok: true,
      classId: bossClassId,
      unitId,
      targetCharName: chosen.charName,
      x: bx,
      y: by,
      liveHostileCount: liveHostileCount + 1,
    }
  }

  sendFireworksWaveToTarget(waveIdx: number, targetCharName: string | null): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const players = this.listLivePlayersForAdmin()
    const needle = normalizeTargetNeedle(targetCharName)
    const targets: RoomControlLivePlayerInfo[] = []
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!
      if (!p.alive || p.pPlayer === 0) continue
      if (needle !== null && p.charName.toLowerCase() !== needle) continue
      targets.push(p)
    }
    if (targets.length === 0) return 0

    let sentPackets = 0
    for (let i = 0; i < targets.length; i++) {
      const player = targets[i]!
      const unitId = m.get(player.pPlayer, D2UnitStrc.dwUnitId) >>> 0
      const pkt = buildFireworksWavePacket113c(waveIdx, unitId, player.x, player.y)
      if (needle === null) {
        sentPackets += access.broadcastRawS2cToActClients(player.actIdx, pkt)
      } else if (access.sendRawS2cToClient(player.clientId, pkt)) {
        sentPackets++
      }
    }
    if (sentPackets > 0) {
      access.flushAllClients()
      return targets.length
    }
    return 0
  }

  sendPlaySoundToTarget(soundCode: number, targetCharName: string | null): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame } = access
    if (access.isClosed() || pGame === 0) return 0
    const players = this.listLivePlayersForAdmin()
    const needle = normalizeTargetNeedle(targetCharName)
    let sent = 0
    for (let i = 0; i < players.length; i++) {
      const player = players[i]!
      if (player.pPlayer === 0) continue
      if (needle !== null && player.charName.toLowerCase() !== needle) continue
      const unitId = m.get(player.pPlayer, D2UnitStrc.dwUnitId) >>> 0
      const pkt = buildPlaySoundPacket0x2C_113c(UNIT_PLAYER, unitId, soundCode)
      if (access.sendRawS2cToClient(player.clientId, pkt)) {
        sent++
      }
    }
    if (sent > 0) {
      access.flushAllClients()
    }
    return sent
  }

  broadcastDcloneWalksEvent(): number {
    const access = this.bridge.getRoomControlBridgeAccess()
    if (access.isClosed() || access.pGame === 0) return 0
    const pkt = buildDcloneWalksPacket0x5A_113c()
    const sent = access.broadcastRawS2cToInGameClients(pkt)
    if (sent > 0) {
      access.flushAllClients()
    }
    return sent
  }

  openSecretPortal(
    portal: RoomControlSecretPortalKind,
    targetCharName: string | null,
  ): RoomControlOpenPortalResult {
    const destLevel = portal === 'uber_tristram' ? 136 : 39
    const townLevel = portal === 'uber_tristram' ? 109 : 1
    const actIdx = portal === 'uber_tristram' ? 4 : 0
    const access = this.bridge.getRoomControlBridgeAccess()
    const { m, pGame, sliceWorld } = access
    if (access.isClosed() || pGame === 0) {
      return {
        ok: false,
        portal,
        destLevel,
        townLevel,
        portalUnitId: 0,
        x: 0,
        y: 0,
      }
    }

    if (portal === 'uber_tristram') {
      access.ensureUberPrimeEvilAiReady()
    }
    access.ensureMonRegForArea(destLevel)

    const players = this.listLivePlayersForAdmin()
    const needle = normalizeTargetNeedle(targetCharName)
    let targetPlayerPtr = 0
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!
      if (!p.alive || p.pPlayer === 0 || p.areaId !== townLevel) continue
      if (needle !== null && p.charName.toLowerCase() !== needle) continue
      targetPlayerPtr = p.pPlayer
      break
    }

    const res = openSecretPortalForRoomControl113c(
      m,
      pGame,
      destLevel,
      townLevel,
      actIdx,
      targetPlayerPtr,
    )
    if (res.ok) {
      syncAndPruneSliceWorld113c(sliceWorld)
      SUNIT_FlushClientRoomUpdatesOnly113c(sliceWorld)
      access.flushAllClients()
    }
    return {
      ok: res.ok,
      portal,
      destLevel,
      townLevel,
      portalUnitId: res.portalUnitId,
      x: res.x,
      y: res.y,
    }
  }

  forceSaveAllPlayers(): number {
    return this.bridge.getRoomControlBridgeAccess().saveAllPlayers()
  }

  setMaxPlayersForAdmin(maxPlayers: number): void {
    this.bridge.getRoomControlBridgeAccess().setMaxRealmClients(maxPlayers)
  }

  resetEmptySinceTimer(): void {
    this.bridge.getRoomControlBridgeAccess().resetEmptySinceTimer()
  }
}

export function createRoomControlKernelAdapter113c(
  bridge: D2gsKernelBridge113c,
): RoomControlKernelAdapter113c {
  return new RoomControlKernelAdapter113c(bridge)
}
