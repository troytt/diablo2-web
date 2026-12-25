/**
 * Centralized 1.13c kernel hooks and pure engine operations for admin room controls.
 *
 * Zero-divergence invariant:
 * - Every kernel callsite queries `getRoomControlKernelState113c(m, pGame)` (or the fast
 *   `WeakMap`-gated helpers below) AFTER its manifest-bound leading VA hit.
 * - When no room controls are active for `(m, pGame)`, `getRoomControlKernelState113c`
 *   returns `undefined` in O(1) with zero memory reads, zero extra VA hits, and zero RNG draws.
 * - When all modifiers return to default values, `pruneRoomControlKernelStateIfDefault113c`
 *   removes the entry from the `Map`/`WeakMap` so the fast path immediately returns `undefined`.
 */

import { UNITS_GetPlayerData113c } from '../common/composit.ts'
import { DRLG_GetActNoFromLevelId113c } from '../common/drlg/drlg.ts'
import {
  DUNGEON_AddRoomPortalNode113c,
  DUNGEON_FindFreeSpawnPositionInLevel113c,
  DUNGEON_GetLevelIdFromRoom113c,
} from '../common/dungeon.ts'
import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../common/inline-helpers.ts'
import { ITEMS_GetItemQuality113c } from '../common/items.ts'
import {
  DATATBLS_GetItemsTxtRecordMemPort113c,
  ITEMS_CheckItemTypeIdMemPort113c,
  STATLIST_GetStatListFromUnitAndStateMemPort113c,
} from '../common/k0-d2common-memports.ts'
import { MONSTERS_GetHirelingTypeId113c } from '../common/missile.ts'
import { PATH_ClearPathPointsAndFlag0x20_113c } from '../common/path.ts'
import { UNITS_GetRightSkill113c } from '../common/quest-record.ts'
import {
  STATES_ToggleGfxStateFlag113c,
  STATLIST_FreeStatListIfNonExtended113c,
  STATLIST_GetMaxManaFromUnit113c,
  STATLIST_GetMaxStaminaFromUnit113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
  STATLIST_UnlinkSubList113c,
} from '../common/statlist.ts'
import {
  UNIT_GetAlignment113c,
  UNITROOM_RemoveUnitFromRoom113c,
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
  UNITS_SetTargetUnitForDynamicUnitEx113c,
} from '../common/unit.ts'
import {
  D2GameStrc,
  D2MonStatsTxt_SIZE,
  D2SkillListStrc,
  D2UnitStrc,
} from '../mem/layout.generated.ts'
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { seedRoll } from '../prng.ts'
import { DATATBLS_GetItemIdFromItemCode113c } from '../tables/item-tbls-113c.ts'
import { AIGENERAL_GetPackLeaderUnit113c } from './ai-fallen-113c.ts'
import { D2GAME_PACKET_SendStatByteWordDword113c } from './boot-init-gap-b-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
} from './game-strc.ts'
import {
  MONSTER_QueuePacket0xAB_LifeNotify113c,
  SKILLS_AssignHandSkillAndSyncAura113c,
} from './k2-gap-melee-dot-113c.ts'
import { MONUMOD_MarkBossAndIncrementUniqueCount113c } from './k2-items-tc-w1-113c.ts'
import { AIGENERAL_ForEachPackMember_6FC41490_113c } from './k2-laneI-0x6fc3-w1-113c.ts'
import {
  ITEMS_CreateDroppedItemAtUnit_6FC31880_113c,
  isSgptDataTablesLoaded113c,
} from './k2-real-itemdrop-113c.ts'
import { S2C_SendPacketA9_EndState113c } from './k2-real-s2c-combat-113c.ts'
import {
  PARTY_TestPlayerRelationFlags113c,
  SUNIT_GetOwnerUnit113c,
} from './k2-sunit-spawn-w1-113c.ts'
import { PLAYER_ChangeLevelOrActTransition_6FCBE170_113c } from './k2-w12b1-113c.ts'
import { MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c } from './k2-w4b1-113c.ts'
import { MONUMOD_RollChampionOrUniqueUMods_6FC43CA0_113c } from './k2-w4b3-113c.ts'
import { ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c } from './k2-w4b6-113c.ts'
import { PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c } from './k2-w6b3-113c.ts'
import { PARTY_ClearHostilityFlag08_6FD14210_113c } from './k2-w6b7-113c.ts'
import { PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c } from './k2-w7b3-113c.ts'
import { UNITS_ChangeAnimMode113c } from './monster-events.ts'
import {
  MONSTER_AddSkillToUnit113c,
  MONSTER_Create113c,
} from './regpop-spawn-113c.ts'
import { SUNIT_FreeUnit113c } from './replay-final11-113c.ts'
import {
  EVENT_DeleteEventByArg14_113c,
  EVENT_SetEventFull113c,
} from './timer-wheel.ts'

export type RoomControlDropPoolOverride113c =
  | null
  | 'runes_all'
  | 'runes_midhigh'
  | 'gems_all'
  | 'gems_perfect'
  | 'charms_jewels'

export type RoomControlMonsterAura113c =
  | null
  | 'fanaticism'
  | 'conviction'
  | 'might'
  | 'holy_freeze'
  | 'random'

export type RoomControlPlayerAura113c =
  | 'redemption'
  | 'meditation'
  | 'fanaticism'
  | 'vigor'
  | 'holy_shock'

export interface RoomControlKernelState113c {
  stopSpawn: boolean
  disablePvp: boolean
  disableLoot: boolean
  godMode: boolean
  godModeTarget: string
  simulatedPlayers: number
  dropRateMode: '1x' | '2x' | '3x' | '5x' | '10x' | '0-NoDrop'
  bonusMf: number
  bonusMfTarget: string
  xpMult: number
  xpTarget: string
  gfMult: number
  gfTarget: string
  runeWeightMult: number
  densityMult: number
  champRatioMult: number
  monHpMult: number
  monDmgMult: number
  monSpdMult: number
  monResDelta: number
  alvlBonus: number
  allAreas85: boolean
  forceDropQuality: 0 | 5 | 7
  uniqueAllowDupes: boolean
  uniqueIgnoreTc: boolean
  dropPoolOverride: RoomControlDropPoolOverride113c
  potionFlood: boolean
  lootPinataMult: number
  dcloneArmed: boolean
  uberTristramBossesArmed: boolean
  monChaosAura: RoomControlMonsterAura113c
  allUniqueMon: boolean
  oneHp: boolean
  infManaTarget: string | null
  readonly monOrigMaxHpByUnitId: Map<number, number>
  readonly monOrigSpdByUnitId: Map<number, { readonly vel: number; readonly atk: number }>
  readonly monOrigResByUnitId: Map<
    number,
    readonly [number, number, number, number, number, number]
  >
  readonly monAlvlBoostedUnitIds: Set<number>
  readonly monChaosAuraAppliedByUnitId: Map<number, { readonly skillId: number; readonly auraState: number }>
  readonly turboAppliedUnitIds: Set<number>
  readonly playerAuraAppliedByUnitId: Map<
    number,
    {
      readonly skillId: number
      readonly auraState: number
      readonly prevBaseLevel: number
      readonly sentinelTag: number
    }
  >
  prngState: number
}

const UNIT_PLAYER = 0
const UNIT_MONSTER = 1
const UNIT_ITEM = 4

const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_LEVEL = 12
const STAT_VELOCITYPERCENT = 0x43
const STAT_ATTACKRATE = 0x44
const STAT_ITEM_FASTERATTACKRATE = 93
const STAT_ITEM_FASTERMOVEVELOCITY = 96
const STAT_ITEM_FASTERCASTRATE = 105
const STAT_ITEM_AURA = 0x97
const STAT_LAST_SENT_HP_PCT = 0x160

const MONSTER_RES_STATS_113C: readonly number[] = [0x24, 0x25, 0x27, 0x29, 0x2b, 0x2d]
const TURBO_PLAYER_STATS_113C: readonly number[] = [
  STAT_ITEM_FASTERMOVEVELOCITY,
  STAT_ITEM_FASTERCASTRATE,
  STAT_ITEM_FASTERATTACKRATE,
]
const ACT_TOWN_LEVEL_IDS_113C: readonly number[] = [1, 40, 75, 103, 109]

const MONSTER_CHAOS_AURA_SPECS_113C: readonly {
  readonly key: Exclude<RoomControlMonsterAura113c, null | 'random'>
  readonly skillId: number
  readonly fallbackState: number
}[] = [
  { key: 'fanaticism', skillId: 122, fallbackState: 49 },
  { key: 'conviction', skillId: 123, fallbackState: 28 },
  { key: 'might', skillId: 98, fallbackState: 33 },
  { key: 'holy_freeze', skillId: 114, fallbackState: 43 },
]

const PLAYER_AURA_SPECS_113C: readonly {
  readonly key: RoomControlPlayerAura113c
  readonly skillId: number
  readonly fallbackState: number
}[] = [
  { key: 'redemption', skillId: 124, fallbackState: 50 },
  { key: 'meditation', skillId: 120, fallbackState: 48 },
  { key: 'fanaticism', skillId: 122, fallbackState: 49 },
  { key: 'vigor', skillId: 115, fallbackState: 41 },
  { key: 'holy_shock', skillId: 118, fallbackState: 46 },
]

const UBER_TRISTRAM_BOSS_OFFSETS_113C: readonly {
  readonly classId: number
  readonly dx: number
  readonly dy: number
}[] = [
  { classId: 704, dx: -10, dy: 6 },
  { classId: 705, dx: 0, dy: -8 },
  { classId: 709, dx: 10, dy: 6 },
]

const RUNE_ALL_CODES_113C: readonly string[] = [
  'r01', 'r02', 'r03', 'r04', 'r05', 'r06', 'r07', 'r08', 'r09', 'r10', 'r11',
  'r12', 'r13', 'r14', 'r15', 'r16', 'r17', 'r18', 'r19', 'r20', 'r21', 'r22',
  'r23', 'r24', 'r25', 'r26', 'r27', 'r28', 'r29', 'r30', 'r31', 'r32', 'r33',
]
const RUNE_MIDHIGH_CODES_113C: readonly string[] = [
  'r20', 'r21', 'r22', 'r23', 'r24', 'r25', 'r26', 'r27', 'r28', 'r29', 'r30',
  'r31', 'r32', 'r33',
]
const GEM_PERFECT_CODES_113C: readonly string[] = [
  'gpv', 'gpy', 'gpb', 'gpg', 'gpr', 'gpw', 'skz',
]
const GEM_ALL_CODES_113C: readonly string[] = [
  'gcv', 'gfv', 'gsv', 'gzv', 'gpv',
  'gcy', 'gfy', 'gsy', 'gly', 'gpy',
  'gcb', 'gfb', 'gsb', 'glb', 'gpb',
  'gcg', 'gfg', 'gsg', 'glg', 'gpg',
  'gcr', 'gfr', 'gsr', 'glr', 'gpr',
  'gcw', 'gfw', 'gsw', 'glw', 'gpw',
  'skc', 'skf', 'sku', 'skl', 'skz',
]
const CHARMS_JEWELS_CODES_113C: readonly string[] = ['cm1', 'cm2', 'cm3', 'jew']

const POTION_FLOOD_NORMAL_CODES_113C: readonly string[] = [
  'hp1', 'hp2', 'hp3', 'mp1', 'mp2', 'mp3', 'rvs', 'tsc', 'isc',
]
const POTION_FLOOD_NM_CODES_113C: readonly string[] = [
  'hp3', 'hp4', 'mp3', 'mp4', 'rvs', 'rvl', 'tsc', 'isc',
]
const POTION_FLOOD_HELL_CODES_113C: readonly string[] = [
  'hp4', 'hp5', 'mp4', 'mp5', 'rvs', 'rvl', 'tsc', 'isc',
]

const MAX_GROUND_ITEMS_CAP_113C = 256

const statesByMem = new WeakMap<Memory113c, Map<number, RoomControlKernelState113c>>()
const postSpawnSyncByMem = new WeakMap<Memory113c, Map<number, () => void>>()
const pureRuneTcsCacheByMem = new WeakMap<Memory113c, { readonly tcBase: number; readonly set: Set<number> }>()
const poolIdsCacheByMem = new WeakMap<Memory113c, Map<string, readonly number[]>>()
const uniqueCacheByMem = new WeakMap<
  Memory113c,
  {
    readonly uBase: number
    readonly expBaseIds: readonly number[]
    readonly classicBaseIds: readonly number[]
    readonly expCodeSet: Set<number>
    readonly classicCodeSet: Set<number>
  }
>()
const setCacheByMem = new WeakMap<
  Memory113c,
  {
    readonly sBase: number
    readonly expEntries: readonly { readonly itemId: number; readonly qlvl: number }[]
    readonly classicEntries: readonly { readonly itemId: number; readonly qlvl: number }[]
    readonly expCodeSet: Set<number>
    readonly classicCodeSet: Set<number>
  }
>()

function encodeFourCc113c(code: string): number {
  const c0 = code.length > 0 ? code.charCodeAt(0) & 0xff : 0x20
  const c1 = code.length > 1 ? code.charCodeAt(1) & 0xff : 0x20
  const c2 = code.length > 2 ? code.charCodeAt(2) & 0xff : 0x20
  const c3 = code.length > 3 ? code.charCodeAt(3) & 0xff : 0x20
  return (c0 | (c1 << 8) | (c2 << 16) | (c3 << 24)) >>> 0
}

function nextRoomControlPrngU32_113c(state: RoomControlKernelState113c): number {
  let x = state.prngState >>> 0
  if (x === 0) x = 0x9e3779b9
  x = (x ^ (x << 13)) >>> 0
  x = (x ^ (x >>> 17)) >>> 0
  x = (x ^ (x << 5)) >>> 0
  state.prngState = x
  return x
}

function rollUnitSeedLimited113c(m: Memory113c, pSeed: number, limit: number): number {
  const lim = limit | 0
  if (lim <= 1) return 0
  const seed = {
    lo: m.u32(pSeed >>> 0) >>> 0,
    hi: m.u32((pSeed + 4) >>> 0) >>> 0,
  }
  const rolled = seedRoll(seed, lim) | 0
  m.setU32(pSeed >>> 0, seed.lo >>> 0)
  m.setU32((pSeed + 4) >>> 0, seed.hi >>> 0)
  return rolled < 0 ? 0 : rolled >= lim ? lim - 1 : rolled
}

function readSgptPtrSafe113c(m: Memory113c): number {
  if (!hasLoadedU32_113c(m, D2COMMON_SGPT_DATATABLES_VA_113C)) return 0
  return m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
}

function clampI32_113c(val: number, min: number, max: number): number {
  const v = val | 0
  if (v < min) return min
  if (v > max) return max
  return v
}

function writeU16LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff
  buf[off + 1] = (val >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, val: number): void {
  const u = val >>> 0
  buf[off] = u & 0xff
  buf[off + 1] = (u >>> 8) & 0xff
  buf[off + 2] = (u >>> 16) & 0xff
  buf[off + 3] = (u >>> 24) & 0xff
}

export function getRoomControlKernelState113c(
  m: Memory113c,
  pGame: number,
): RoomControlKernelState113c | undefined {
  if (pGame === 0) return undefined
  const byGame = statesByMem.get(m)
  if (byGame === undefined) return undefined
  return byGame.get(pGame >>> 0)
}

export function getRoomControlKernelStateForUnits113c(
  m: Memory113c,
  pUnitA: number,
  pUnitB = 0,
): RoomControlKernelState113c | undefined {
  const byGame = statesByMem.get(m)
  if (byGame === undefined) return undefined
  const uA = pUnitA >>> 0
  if (uA !== 0 && hasLoadedU32_113c(m, (uA + 0x80) >>> 0)) {
    const gA = m.u32((uA + 0x80) >>> 0) >>> 0
    if (gA !== 0) {
      const st = byGame.get(gA)
      if (st !== undefined) return st
    }
  }
  const uB = pUnitB >>> 0
  if (uB !== 0 && hasLoadedU32_113c(m, (uB + 0x80) >>> 0)) {
    const gB = m.u32((uB + 0x80) >>> 0) >>> 0
    if (gB !== 0) {
      return byGame.get(gB)
    }
  }
  return undefined
}

export function getRoomControlKernelStateForSetDrop113c(
  m: Memory113c,
  pItemDrop: number,
  pItem: number,
): RoomControlKernelState113c | undefined {
  const byGame = statesByMem.get(m)
  if (byGame === undefined) return undefined
  const drop = pItemDrop >>> 0
  if (drop !== 0 && hasLoadedU32_113c(m, (drop + 0x08) >>> 0)) {
    const gDrop = m.u32((drop + 0x08) >>> 0) >>> 0
    if (gDrop !== 0) {
      const st = byGame.get(gDrop)
      if (st !== undefined) return st
    }
  }
  return getRoomControlKernelStateForUnits113c(m, pItem, 0)
}

export function getOrCreateRoomControlKernelState113c(
  m: Memory113c,
  pGame: number,
  seed = 0x9e3779b9,
): RoomControlKernelState113c {
  const gameKey = pGame >>> 0
  let byGame = statesByMem.get(m)
  if (byGame === undefined) {
    byGame = new Map<number, RoomControlKernelState113c>()
    statesByMem.set(m, byGame)
  }
  let state = byGame.get(gameKey)
  if (state === undefined) {
    state = {
      stopSpawn: false,
      disablePvp: false,
      disableLoot: false,
      godMode: false,
      godModeTarget: 'all',
      simulatedPlayers: 0,
      dropRateMode: '1x',
      bonusMf: 0,
      bonusMfTarget: 'all',
      xpMult: 1,
      xpTarget: 'all',
      gfMult: 1,
      gfTarget: 'all',
      runeWeightMult: 1,
      densityMult: 1,
      champRatioMult: 1,
      monHpMult: 1,
      monDmgMult: 1,
      monSpdMult: 1,
      monResDelta: 0,
      alvlBonus: 0,
      allAreas85: false,
      forceDropQuality: 0,
      uniqueAllowDupes: false,
      uniqueIgnoreTc: false,
      dropPoolOverride: null,
      potionFlood: false,
      lootPinataMult: 1,
      dcloneArmed: false,
      uberTristramBossesArmed: false,
      monChaosAura: null,
      allUniqueMon: false,
      oneHp: false,
      infManaTarget: null,
      monOrigMaxHpByUnitId: new Map<number, number>(),
      monOrigSpdByUnitId: new Map<number, { readonly vel: number; readonly atk: number }>(),
      monOrigResByUnitId: new Map<
        number,
        readonly [number, number, number, number, number, number]
      >(),
      monAlvlBoostedUnitIds: new Set<number>(),
      monChaosAuraAppliedByUnitId: new Map<number, { readonly skillId: number; readonly auraState: number }>(),
      turboAppliedUnitIds: new Set<number>(),
      playerAuraAppliedByUnitId: new Map<
        number,
        {
          readonly skillId: number
          readonly auraState: number
          readonly prevBaseLevel: number
          readonly sentinelTag: number
        }
      >(),
      prngState: (seed >>> 0) !== 0 ? (seed >>> 0) : 0x9e3779b9,
    }
    byGame.set(gameKey, state)
  }
  return state
}

function isRoomControlKernelStateDefault113c(s: RoomControlKernelState113c): boolean {
  return (
    !s.stopSpawn &&
    !s.disablePvp &&
    !s.disableLoot &&
    !s.godMode &&
    s.simulatedPlayers <= 0 &&
    s.dropRateMode === '1x' &&
    s.bonusMf <= 0 &&
    s.xpMult === 1 &&
    s.gfMult <= 1 &&
    s.runeWeightMult <= 1 &&
    s.densityMult === 1 &&
    s.champRatioMult <= 1 &&
    s.monHpMult === 1 &&
    s.monDmgMult === 1 &&
    s.monSpdMult === 1 &&
    s.monResDelta === 0 &&
    s.alvlBonus <= 0 &&
    !s.allAreas85 &&
    s.forceDropQuality === 0 &&
    !s.uniqueAllowDupes &&
    !s.uniqueIgnoreTc &&
    s.dropPoolOverride === null &&
    !s.potionFlood &&
    s.lootPinataMult <= 1 &&
    !s.dcloneArmed &&
    !s.uberTristramBossesArmed &&
    s.monChaosAura === null &&
    !s.allUniqueMon &&
    !s.oneHp &&
    s.infManaTarget === null &&
    s.monOrigMaxHpByUnitId.size === 0 &&
    s.monOrigSpdByUnitId.size === 0 &&
    s.monOrigResByUnitId.size === 0 &&
    s.monAlvlBoostedUnitIds.size === 0 &&
    s.monChaosAuraAppliedByUnitId.size === 0 &&
    s.turboAppliedUnitIds.size === 0 &&
    s.playerAuraAppliedByUnitId.size === 0
  )
}

export function pruneRoomControlKernelStateIfDefault113c(m: Memory113c, pGame: number): void {
  if (pGame === 0) return
  const byGame = statesByMem.get(m)
  if (byGame === undefined) return
  const gameKey = pGame >>> 0
  const st = byGame.get(gameKey)
  if (st !== undefined && isRoomControlKernelStateDefault113c(st)) {
    byGame.delete(gameKey)
    if (byGame.size === 0) {
      statesByMem.delete(m)
    }
  }
}

export function registerRoomControlPostSpawnSync113c(
  m: Memory113c,
  pGame: number,
  callback: (() => void) | null,
): void {
  const gameKey = pGame >>> 0
  if (gameKey === 0) return
  if (callback === null) {
    const byGame = postSpawnSyncByMem.get(m)
    if (byGame === undefined) return
    byGame.delete(gameKey)
    if (byGame.size === 0) {
      postSpawnSyncByMem.delete(m)
    }
    return
  }
  let byGame = postSpawnSyncByMem.get(m)
  if (byGame === undefined) {
    byGame = new Map<number, () => void>()
    postSpawnSyncByMem.set(m, byGame)
  }
  byGame.set(gameKey, callback)
}

export function invokeRoomControlPostSpawnSync113c(m: Memory113c, pGame: number): void {
  const gameKey = pGame >>> 0
  if (gameKey === 0) return
  const byGame = postSpawnSyncByMem.get(m)
  if (byGame === undefined) return
  const cb = byGame.get(gameKey)
  if (cb !== undefined) {
    cb()
  }
}

export function clearRoomControlKernelState113c(m: Memory113c, pGame: number): void {
  const byGame = statesByMem.get(m)
  if (byGame !== undefined) {
    if (pGame === 0) {
      statesByMem.delete(m)
    } else {
      byGame.delete(pGame >>> 0)
      if (byGame.size === 0) {
        statesByMem.delete(m)
      }
    }
  }
  const syncByGame = postSpawnSyncByMem.get(m)
  if (syncByGame !== undefined) {
    if (pGame === 0) {
      postSpawnSyncByMem.delete(m)
    } else {
      syncByGame.delete(pGame >>> 0)
      if (syncByGame.size === 0) {
        postSpawnSyncByMem.delete(m)
      }
    }
  }
}

function readPlayerUnitNameLower113c(m: Memory113c, pPlayer: number): string {
  const pPlr = pPlayer >>> 0
  if (pPlr === 0 || !hasLoadedU32_113c(m, pPlr) || (m.u32(pPlr) >>> 0) !== UNIT_PLAYER) {
    return ''
  }
  const pPlrData = UNITS_GetPlayerData113c(m, pPlr) >>> 0
  if (pPlrData === 0) return ''
  let out = ''
  for (let i = 0; i < 16; i++) {
    const ch = m.u8((pPlrData + i) >>> 0)
    if (ch === 0) break
    out += String.fromCharCode(ch >= 0x41 && ch <= 0x5a ? ch + 0x20 : ch)
  }
  return out
}

function resolvePlayerOwnerUnit113c(m: Memory113c, pUnit: number, pGame = 0): number {
  const u = pUnit >>> 0
  if (u === 0 || !hasLoadedU32_113c(m, u)) return 0
  const uType = m.u32(u) >>> 0
  if (uType === UNIT_PLAYER) return u
  if (uType === UNIT_MONSTER) {
    const pLeader = AIGENERAL_GetPackLeaderUnit113c(m, u) >>> 0
    if (pLeader !== 0 && pLeader !== u && hasLoadedU32_113c(m, pLeader) && (m.u32(pLeader) >>> 0) === UNIT_PLAYER) {
      return pLeader
    }
    const game =
      (pGame >>> 0) !== 0
        ? (pGame >>> 0)
        : hasLoadedU32_113c(m, (u + 0x80) >>> 0)
          ? (m.u32((u + 0x80) >>> 0) >>> 0)
          : 0
    if (game !== 0) {
      const pOwner = SUNIT_GetOwnerUnit113c(m, u, game) >>> 0
      if (pOwner !== 0 && pOwner !== u && hasLoadedU32_113c(m, pOwner) && (m.u32(pOwner) >>> 0) === UNIT_PLAYER) {
        return pOwner
      }
    }
  }
  return 0
}

export function matchesRoomControlTargetPlayer113c(
  m: Memory113c,
  pUnit: number,
  target: string,
  pGame = 0,
): boolean {
  const normalized = target.trim().toLowerCase()
  if (normalized === '' || normalized === 'all') return true
  const pPlayer = resolvePlayerOwnerUnit113c(m, pUnit, pGame)
  if (pPlayer === 0) return false
  return readPlayerUnitNameLower113c(m, pPlayer) === normalized
}

export function isRoomControlHostileEnemyMonster113c(m: Memory113c, pUnit: number): boolean {
  const u = pUnit >>> 0
  if (u === 0 || !hasLoadedU32_113c(m, u)) return false
  if ((m.u32(u) >>> 0) !== UNIT_MONSTER) return false
  if ((MONSTERS_GetHirelingTypeId113c(m, u) | 0) !== 0) return false

  let pMonStats = 0
  const pMonData = hasLoadedU32_113c(m, (u + 0x14) >>> 0) ? (m.u32((u + 0x14) >>> 0) >>> 0) : 0
  if (pMonData !== 0 && hasLoadedU32_113c(m, pMonData)) {
    pMonStats = m.u32(pMonData) >>> 0
  }
  if (pMonStats === 0) {
    const sgpt = readSgptPtrSafe113c(m)
    if (sgpt !== 0 && hasLoadedU32_113c(m, (sgpt + 0xa80) >>> 0)) {
      const classId = m.u32((u + 0x04) >>> 0) | 0
      const count = m.u32((sgpt + 0xa80) >>> 0) | 0
      if (classId >= 0 && classId < count) {
        const base = m.u32((sgpt + 0xa78) >>> 0) >>> 0
        if (base !== 0) {
          pMonStats = (base + Math.imul(classId, D2MonStatsTxt_SIZE)) >>> 0
        }
      }
    }
  }
  if (pMonStats === 0) return false

  // Verified 734/734 D2MonStatsTxt bit positions:
  // +0x0F bit 1 (0x02): enabled
  // +0x0D bit 7 (0x80): killable
  // +0x0D bits 0..2 (0x07): npc (0x01) | interact (0x02) | inTown (0x04)
  // +0x0E bit 2 (0x04): neverCount
  // +0x4C: align (0 = hostile, 1 = friendly/pet/npc, 2 = neutral)
  if ((m.u8((pMonStats + 0x0f) >>> 0) & 0x02) === 0) return false
  const flags0D = m.u8((pMonStats + 0x0d) >>> 0)
  if ((flags0D & 0x80) === 0) return false
  if ((flags0D & 0x07) !== 0) return false
  if ((m.u8((pMonStats + 0x0e) >>> 0) & 0x04) !== 0) return false
  if (m.u8((pMonStats + 0x4c) >>> 0) !== 0) return false

  if (hasLoadedU32_113c(m, (u + 0x5c) >>> 0) && m.u32((u + 0x5c) >>> 0) !== 0) {
    if ((UNIT_GetAlignment113c(m, u) | 0) !== 0) return false
  }
  if (pMonData !== 0 && hasLoadedU32_113c(m, (pMonData + 0x28) >>> 0) && m.u32((pMonData + 0x28) >>> 0) !== 0) {
    const pLeader = AIGENERAL_GetPackLeaderUnit113c(m, u) >>> 0
    if (pLeader !== 0 && pLeader !== u && hasLoadedU32_113c(m, pLeader) && (m.u32(pLeader) >>> 0) === UNIT_PLAYER) {
      return false
    }
  }
  return true
}

export function isRoomControlPvpDamagePair113c(
  m: Memory113c,
  pAttacker: number,
  pDefender: number,
  pGame = 0,
): boolean {
  const attOwner = resolvePlayerOwnerUnit113c(m, pAttacker, pGame)
  if (attOwner === 0) return false
  const defOwner = resolvePlayerOwnerUnit113c(m, pDefender, pGame)
  if (defOwner === 0) return false
  return attOwner !== defOwner
}

export function isRoomControlHostileMonsterAttacker113c(
  m: Memory113c,
  pAttacker: number,
  pGame = 0,
): boolean {
  const att = pAttacker >>> 0
  if (att === 0 || !hasLoadedU32_113c(m, att) || (m.u32(att) >>> 0) !== UNIT_MONSTER) {
    return false
  }
  if ((UNIT_GetAlignment113c(m, att) | 0) !== 0) return false
  const pOwner = resolvePlayerOwnerUnit113c(m, att, pGame)
  return pOwner === 0
}

export function applyRoomControlDropRateNoDrop113c(
  effNoDrop: number,
  mode: RoomControlKernelState113c['dropRateMode'],
): number {
  const base = effNoDrop | 0
  if (base <= 0) return 0
  switch (mode) {
    case '0-NoDrop':
      return 0
    case '2x':
      return Math.trunc(base / 2) | 0
    case '3x':
      return Math.trunc(base / 3) | 0
    case '5x':
      return Math.trunc(base / 5) | 0
    case '10x':
      return Math.trunc(base / 10) | 0
    default:
      return base
  }
}

function getItemType1Safe113c(m: Memory113c, nItemId: number): number {
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0
  if (pItemsTxt === 0) return -1
  return (m.u16((pItemsTxt + 0x11e) >>> 0) << 16) >> 16
}

function getPureRuneTcSet113c(m: Memory113c): Set<number> {
  const sgpt = readSgptPtrSafe113c(m)
  if (sgpt === 0 || !hasLoadedU32_113c(m, (sgpt + 0x9c0) >>> 0)) {
    return new Set<number>()
  }
  const pTcBase = m.u32((sgpt + 0x9bc) >>> 0) >>> 0
  const tcCnt = m.u32((sgpt + 0x9c0) >>> 0) | 0
  if (pTcBase === 0 || tcCnt <= 0) return new Set<number>()

  const cached = pureRuneTcsCacheByMem.get(m)
  if (cached !== undefined && cached.tcBase === pTcBase) {
    return cached.set
  }

  const pureRuneTcs = new Set<number>()
  let changed = true
  let passes = 0
  while (changed && passes++ < 32) {
    changed = false
    for (let i = 0; i < tcCnt; i++) {
      if (pureRuneTcs.has(i)) continue
      const pTc = (pTcBase + Math.imul(i, 0x2c)) >>> 0
      const nItems = m.u32((pTc + 0x04) >>> 0) | 0
      if (nItems <= 0) continue
      const pNodes = m.u32((pTc + 0x28) >>> 0) >>> 0
      if (pNodes === 0) continue
      let allRune = true
      for (let j = 0; j < nItems; j++) {
        const pn = (pNodes + Math.imul(j, 0x1c)) >>> 0
        const flags = m.u8((pn + 0x0c) >>> 0)
        const id = m.u16((pn + 0x08) >>> 0)
        if ((flags & 0x04) !== 0) {
          if (!pureRuneTcs.has(id)) {
            allRune = false
            break
          }
        } else {
          if (id === 0xffff || getItemType1Safe113c(m, id) !== 74) {
            allRune = false
            break
          }
        }
      }
      if (allRune) {
        pureRuneTcs.add(i)
        changed = true
      }
    }
  }
  pureRuneTcsCacheByMem.set(m, { tcBase: pTcBase, set: pureRuneTcs })
  return pureRuneTcs
}

export function pickBoostedRuneTcNodeIndex113c(
  m: Memory113c,
  pNodes: number,
  nItemNums: number,
  curProb: number,
  runeWeightMult: number,
  pDropperSeed: number,
): number {
  if (pNodes === 0 || nItemNums <= 1 || curProb <= 0 || runeWeightMult <= 1) {
    return -1
  }
  const pureRuneTcs = getPureRuneTcSet113c(m)
  const weights = new Int32Array(nItemNums)
  let hasRuneNode = false
  let hasNonRuneNode = false
  let boostedTotal = 0

  for (let i = 0; i < nItemNums; i++) {
    const pn = (pNodes + Math.imul(i, 0x1c)) >>> 0
    const startPref = m.u32((pn + 0x04) >>> 0) | 0
    const endPref =
      i + 1 < nItemNums
        ? (m.u32((pNodes + Math.imul(i + 1, 0x1c) + 0x04) >>> 0) | 0)
        : (curProb | 0)
    let w = (endPref - startPref) | 0
    if (w < 0) w = 0
    const flags = m.u8((pn + 0x0c) >>> 0)
    const id = m.u16((pn + 0x08) >>> 0)
    let isRune = false
    if ((flags & 0x04) !== 0) {
      isRune = pureRuneTcs.has(id)
    } else if (id !== 0xffff) {
      isRune = getItemType1Safe113c(m, id) === 74
    }
    if (isRune && w > 0) {
      hasRuneNode = true
      w = Math.imul(w, runeWeightMult | 0) | 0
    } else if (w > 0) {
      hasNonRuneNode = true
    }
    weights[i] = w
    boostedTotal = (boostedTotal + w) | 0
  }

  if (!hasRuneNode || !hasNonRuneNode || boostedTotal <= 0) {
    return -1
  }

  const roll = rollUnitSeedLimited113c(m, pDropperSeed, boostedTotal)
  let acc = 0
  for (let i = 0; i < nItemNums; i++) {
    acc = (acc + weights[i]!) | 0
    if (roll < acc) {
      return i
    }
  }
  return nItemNums - 1
}

function getCachedItemIdsForCodeList113c(
  m: Memory113c,
  cacheKey: string,
  codes: readonly string[],
): readonly number[] {
  let byKey = poolIdsCacheByMem.get(m)
  if (byKey === undefined) {
    byKey = new Map<string, readonly number[]>()
    poolIdsCacheByMem.set(m, byKey)
  }
  const existing = byKey.get(cacheKey)
  if (existing !== undefined) return existing
  const ids: number[] = []
  for (let i = 0; i < codes.length; i++) {
    const id = DATATBLS_GetItemIdFromItemCode113c(m, encodeFourCc113c(codes[i]!)) | 0
    if (id >= 0) ids.push(id)
  }
  byKey.set(cacheKey, ids)
  return ids
}

export function resolveDropPoolOverrideItemId113c(
  m: Memory113c,
  pool: Exclude<RoomControlDropPoolOverride113c, null>,
  pSeed: number,
): number {
  let codes: readonly string[]
  switch (pool) {
    case 'runes_all':
      codes = RUNE_ALL_CODES_113C
      break
    case 'runes_midhigh':
      codes = RUNE_MIDHIGH_CODES_113C
      break
    case 'gems_perfect':
      codes = GEM_PERFECT_CODES_113C
      break
    case 'gems_all':
      codes = GEM_ALL_CODES_113C
      break
    case 'charms_jewels':
      codes = CHARMS_JEWELS_CODES_113C
      break
  }
  const ids = getCachedItemIdsForCodeList113c(m, pool, codes)
  if (ids.length === 0) return -1
  const idx = rollUnitSeedLimited113c(m, pSeed, ids.length)
  return ids[idx]!
}

function isNormalOrQuestItem113c(m: Memory113c, nItemId: number): boolean {
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0
  if (pItemsTxt === 0) return true
  if (m.u8((pItemsTxt + 0x12a) >>> 0) !== 0) return true
  const itemType = (m.u16((pItemsTxt + 0x11e) >>> 0) << 16) >> 16
  if (itemType < 0) return true
  const sgpt = readSgptPtrSafe113c(m)
  if (sgpt === 0 || itemType >= (m.u32((sgpt + 0xbfc) >>> 0) | 0)) return true
  const pItemTypesTxt = (m.u32((sgpt + 0xbf8) >>> 0) + Math.imul(itemType, 0xe4)) >>> 0
  if (pItemTypesTxt === 0) return true
  return m.u8((pItemTypesTxt + 0x16) >>> 0) !== 0
}

function getUniqueDropRemapCache113c(m: Memory113c): {
  readonly uBase: number
  readonly expBaseIds: readonly number[]
  readonly classicBaseIds: readonly number[]
  readonly expCodeSet: Set<number>
  readonly classicCodeSet: Set<number>
} | null {
  const sgpt = readSgptPtrSafe113c(m)
  if (sgpt === 0 || !hasLoadedU32_113c(m, (sgpt + 0xc28) >>> 0)) return null
  const uBase = m.u32((sgpt + 0xc24) >>> 0) >>> 0
  const uCnt = m.u32((sgpt + 0xc28) >>> 0) | 0
  if (uBase === 0 || uCnt <= 0) return null

  const cached = uniqueCacheByMem.get(m)
  if (cached !== undefined && cached.uBase === uBase) return cached

  const expBaseIds: number[] = []
  const classicBaseIds: number[] = []
  const expCodeSet = new Set<number>()
  const classicCodeSet = new Set<number>()

  for (let i = 0; i < uCnt; i++) {
    const pRec = (uBase + Math.imul(i, 0x14c)) >>> 0
    const flags = m.u8((pRec + 0x2c) >>> 0)
    // bit 0 (0x01) = enabled, bit 2 (0x04) = carry1 (Annihilus, Torch, Gheed's)
    if ((flags & 0x01) === 0 || (flags & 0x04) !== 0) continue
    const code = m.u32((pRec + 0x28) >>> 0) >>> 0
    if (code === 0) continue
    const itemId = DATATBLS_GetItemIdFromItemCode113c(m, code) | 0
    if (itemId < 0) continue
    const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, itemId) >>> 0
    if (pItemsTxt === 0) continue
    // Exclude quest items
    if (m.u8((pItemsTxt + 0x12a) >>> 0) !== 0) continue

    const uVer = m.u16((pRec + 0x24) >>> 0)
    const itemVer = m.u16((pItemsTxt + 0xf6) >>> 0)
    expCodeSet.add(code)
    expBaseIds.push(itemId)
    if (uVer < 100 && itemVer < 100) {
      classicCodeSet.add(code)
      classicBaseIds.push(itemId)
    }
  }

  const entry = { uBase, expBaseIds, classicBaseIds, expCodeSet, classicCodeSet }
  uniqueCacheByMem.set(m, entry)
  return entry
}

export function remapItemIdForForcedUniqueIgnoreTc113c(
  m: Memory113c,
  isExpansion: boolean,
  wItemId: number,
  pSeed: number,
): number {
  if (isNormalOrQuestItem113c(m, wItemId)) return wItemId
  const cache = getUniqueDropRemapCache113c(m)
  if (cache === null) return wItemId
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, wItemId) >>> 0
  if (pItemsTxt === 0) return wItemId
  const dwCode = m.u32((pItemsTxt + 0x80) >>> 0) >>> 0
  const codeSet = isExpansion ? cache.expCodeSet : cache.classicCodeSet
  if (codeSet.has(dwCode)) return wItemId
  const pool = isExpansion ? cache.expBaseIds : cache.classicBaseIds
  if (pool.length === 0) return wItemId
  const idx = rollUnitSeedLimited113c(m, pSeed, pool.length)
  return pool[idx]! & 0xffff
}

function getSetDropRemapCache113c(m: Memory113c): {
  readonly sBase: number
  readonly expEntries: readonly { readonly itemId: number; readonly qlvl: number }[]
  readonly classicEntries: readonly { readonly itemId: number; readonly qlvl: number }[]
  readonly expCodeSet: Set<number>
  readonly classicCodeSet: Set<number>
} | null {
  const sgpt = readSgptPtrSafe113c(m)
  if (sgpt === 0 || !hasLoadedU32_113c(m, (sgpt + 0xc1c) >>> 0)) return null
  const sBase = m.u32((sgpt + 0xc18) >>> 0) >>> 0
  const sCnt = m.u32((sgpt + 0xc1c) >>> 0) | 0
  if (sBase === 0 || sCnt <= 0) return null

  const cached = setCacheByMem.get(m)
  if (cached !== undefined && cached.sBase === sBase) return cached

  const expEntries: Array<{ readonly itemId: number; readonly qlvl: number }> = []
  const classicEntries: Array<{ readonly itemId: number; readonly qlvl: number }> = []
  const expCodeSet = new Set<number>()
  const classicCodeSet = new Set<number>()

  for (let i = 0; i < sCnt; i++) {
    const pRec = (sBase + Math.imul(i, 0x1b8)) >>> 0
    // Skip Cow King's Leathers set (setId 0x1d) which requires drop flags bit 0
    if (m.u16((pRec + 0x2c) >>> 0) === 0x1d) continue
    const code = m.u32((pRec + 0x28) >>> 0) >>> 0
    if (code === 0) continue
    const itemId = DATATBLS_GetItemIdFromItemCode113c(m, code) | 0
    if (itemId < 0) continue
    const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, itemId) >>> 0
    if (pItemsTxt === 0) continue
    if (m.u8((pItemsTxt + 0x12a) >>> 0) !== 0) continue

    const sVer = m.u16((pRec + 0x22) >>> 0)
    const itemVer = m.u16((pItemsTxt + 0xf6) >>> 0)
    const qlvl = (m.u16((pRec + 0x30) >>> 0) << 16) >> 16
    expCodeSet.add(code)
    expEntries.push({ itemId, qlvl })
    if (sVer < 100 && itemVer < 100) {
      classicCodeSet.add(code)
      classicEntries.push({ itemId, qlvl })
    }
  }

  const entry = { sBase, expEntries, classicEntries, expCodeSet, classicCodeSet }
  setCacheByMem.set(m, entry)
  return entry
}

export function remapItemIdForForcedSet113c(
  m: Memory113c,
  isExpansion: boolean,
  wItemId: number,
  nDropIlvl: number,
  pSeed: number,
): number {
  if (isNormalOrQuestItem113c(m, wItemId)) return wItemId
  const cache = getSetDropRemapCache113c(m)
  if (cache === null) return wItemId
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, wItemId) >>> 0
  if (pItemsTxt === 0) return wItemId
  const dwCode = m.u32((pItemsTxt + 0x80) >>> 0) >>> 0
  const codeSet = isExpansion ? cache.expCodeSet : cache.classicCodeSet
  if (codeSet.has(dwCode)) return wItemId

  const allEntries = isExpansion ? cache.expEntries : cache.classicEntries
  if (allEntries.length === 0) return wItemId

  const levelMatched: number[] = []
  for (let i = 0; i < allEntries.length; i++) {
    const e = allEntries[i]!
    if (e.qlvl <= nDropIlvl) {
      levelMatched.push(e.itemId)
    }
  }
  if (levelMatched.length > 0) {
    const idx = rollUnitSeedLimited113c(m, pSeed, levelMatched.length)
    return levelMatched[idx]! & 0xffff
  }
  const idx = rollUnitSeedLimited113c(m, pSeed, allEntries.length)
  return allEntries[idx]!.itemId & 0xffff
}

export function countGroundItemsInGame113c(m: Memory113c, pGame: number): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  let count = 0
  const itemHashBase = (game + SUNIT_HASH_OFFSET_BY_TYPE_113C[4]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pItem = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pItem !== 0 && guard++ < 4096) {
      const pNext = m.get(pItem, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pItem, D2UnitStrc.dwUnitType) >>> 0) === UNIT_ITEM) {
        const mode = m.get(pItem, D2UnitStrc.dwAnimMode) | 0
        if (mode === 3 || mode === 5) count++
      }
      pItem = pNext
    }
  }
  return count
}

export function spawnPotionFloodOnMonsterDeath113c(
  m: Memory113c,
  pGame: number,
  pMonster: number,
): number {
  const game = pGame >>> 0
  const mon = pMonster >>> 0
  if (game === 0 || mon === 0) return 0
  const currentGround = countGroundItemsInGame113c(m, game)
  const budget = (MAX_GROUND_ITEMS_CAP_113C - currentGround) | 0
  if (budget <= 0) return 0

  const diff = m.u8((game + 0x6d) >>> 0)
  const poolKey = diff >= 2 ? 'pot_hell' : diff === 1 ? 'pot_nm' : 'pot_norm'
  const poolCodes =
    diff >= 2
      ? POTION_FLOOD_HELL_CODES_113C
      : diff === 1
        ? POTION_FLOOD_NM_CODES_113C
        : POTION_FLOOD_NORMAL_CODES_113C
  const itemIds = getCachedItemIdsForCodeList113c(m, poolKey, poolCodes)
  if (itemIds.length === 0) return 0

  const desired = 4 + rollUnitSeedLimited113c(m, (mon + 0x20) >>> 0, 3)
  const countToSpawn = desired < budget ? desired : budget
  let spawned = 0
  for (let i = 0; i < countToSpawn; i++) {
    const idx = rollUnitSeedLimited113c(m, (mon + 0x20) >>> 0, itemIds.length)
    const itemId = itemIds[idx]!
    const pCreated =
      ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(m, mon, game, itemId, 2, 0, 0) >>> 0
    if (pCreated !== 0) spawned++
  }
  return spawned
}

function resolveAuraStateId113c(m: Memory113c, skillId: number, fallbackState: number): number {
  const sgpt = readSgptPtrSafe113c(m)
  if (sgpt !== 0 && hasLoadedU32_113c(m, (sgpt + 0xba0) >>> 0)) {
    const skCnt = m.u32((sgpt + 0xba0) >>> 0) | 0
    if (skillId >= 0 && skillId < skCnt) {
      const skBase = m.u32((sgpt + 0xb98) >>> 0) >>> 0
      if (skBase !== 0) {
        const wAuraState = (m.u16((skBase + Math.imul(skillId, 0x23c) + 0x80) >>> 0) << 16) >> 16
        if (wAuraState > 0) return wAuraState
      }
    }
  }
  return fallbackState
}

function resolveMonsterChaosAuraSpec113c(
  state: RoomControlKernelState113c,
): { readonly skillId: number; readonly fallbackState: number } | null {
  const mode = state.monChaosAura
  if (mode === null) return null
  if (mode === 'random') {
    const idx = nextRoomControlPrngU32_113c(state) % MONSTER_CHAOS_AURA_SPECS_113C.length
    const pick = MONSTER_CHAOS_AURA_SPECS_113C[idx]!
    return { skillId: pick.skillId, fallbackState: pick.fallbackState }
  }
  for (let i = 0; i < MONSTER_CHAOS_AURA_SPECS_113C.length; i++) {
    const spec = MONSTER_CHAOS_AURA_SPECS_113C[i]!
    if (spec.key === mode) {
      return { skillId: spec.skillId, fallbackState: spec.fallbackState }
    }
  }
  return null
}

function resolvePlayerAuraSpec113c(
  aura: RoomControlPlayerAura113c,
): { readonly skillId: number; readonly fallbackState: number } {
  for (let i = 0; i < PLAYER_AURA_SPECS_113C.length; i++) {
    const spec = PLAYER_AURA_SPECS_113C[i]!
    if (spec.key === aura) {
      return { skillId: spec.skillId, fallbackState: spec.fallbackState }
    }
  }
  return { skillId: 124, fallbackState: 50 }
}

function collectLivePlayersInGame113c(m: Memory113c, pGame: number): number[] {
  const players: number[] = []
  const game = pGame >>> 0
  if (game === 0) return players
  const hashBase = (game + SUNIT_HASH_OFFSET_BY_TYPE_113C[0]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pPlr = m.u32((hashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pPlr !== 0 && guard++ < 512) {
      const pNext = m.get(pPlr, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pPlr, D2UnitStrc.dwUnitType) >>> 0) === UNIT_PLAYER) {
        players.push(pPlr)
      }
      pPlr = pNext
    }
  }
  return players
}

function broadcastEndStateToInGameClients113c(
  m: Memory113c,
  pGame: number,
  unitType: number,
  unitId: number,
  stateId: number,
): void {
  const players = collectLivePlayersInGame113c(m, pGame)
  for (let i = 0; i < players.length; i++) {
    const pPlr = players[i]!
    const pPlrData = UNITS_GetPlayerData113c(m, pPlr) >>> 0
    if (pPlrData === 0) continue
    const pClient = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
    if (pClient !== 0 && hasLoadedU32_113c(m, (pClient + 0x04) >>> 0) && m.u32((pClient + 0x04) >>> 0) === 4) {
      S2C_SendPacketA9_EndState113c(m, pClient, unitType, unitId, stateId)
    }
  }
}

const MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C = 2048

export function pruneDeadMonsterTrackingEntries113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
): void {
  const game = pGame >>> 0
  if (game === 0) return
  if (
    state.monOrigMaxHpByUnitId.size <= MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C &&
    state.monOrigSpdByUnitId.size <= MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C &&
    state.monOrigResByUnitId.size <= MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C &&
    state.monAlvlBoostedUnitIds.size <= MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C &&
    state.monChaosAuraAppliedByUnitId.size <= MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C
  ) {
    return
  }
  if (state.monOrigMaxHpByUnitId.size > MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C) {
    for (const uid of state.monOrigMaxHpByUnitId.keys()) {
      if ((SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0) === 0) {
        state.monOrigMaxHpByUnitId.delete(uid)
      }
    }
  }
  if (state.monOrigSpdByUnitId.size > MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C) {
    for (const uid of state.monOrigSpdByUnitId.keys()) {
      if ((SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0) === 0) {
        state.monOrigSpdByUnitId.delete(uid)
      }
    }
  }
  if (state.monOrigResByUnitId.size > MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C) {
    for (const uid of state.monOrigResByUnitId.keys()) {
      if ((SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0) === 0) {
        state.monOrigResByUnitId.delete(uid)
      }
    }
  }
  if (state.monAlvlBoostedUnitIds.size > MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C) {
    for (const uid of state.monAlvlBoostedUnitIds) {
      if ((SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0) === 0) {
        state.monAlvlBoostedUnitIds.delete(uid)
      }
    }
  }
  if (state.monChaosAuraAppliedByUnitId.size > MAX_DEAD_MONSTER_TRACKING_THRESHOLD_113C) {
    for (const uid of state.monChaosAuraAppliedByUnitId.keys()) {
      if ((SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0) === 0) {
        state.monChaosAuraAppliedByUnitId.delete(uid)
      }
    }
  }
}

export function applyRoomControlMonsterSpawnHpHook113c(
  m: Memory113c,
  pUnit: number,
  rc: RoomControlKernelState113c,
): void {
  if (!rc.oneHp && rc.monHpMult === 1) return
  const uid = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  const baseMaxHp256 = Math.max(256, STATLIST_GetUnitBaseStat113c(m, pUnit, STAT_MAXHP, 0) | 0)
  rc.monOrigMaxHpByUnitId.set(uid, baseMaxHp256)
  const targetHp256 = rc.oneHp
    ? 256
    : clampI32_113c(Math.round(baseMaxHp256 * rc.monHpMult), 256, 0x7fffff00)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_MAXHP, targetHp256, 0)
  STATLIST_SetUnitStat113c(m, pUnit, STAT_HITPOINTS, targetHp256, 0)
  const pGame = hasLoadedU32_113c(m, (pUnit + 0x80) >>> 0) ? (m.u32((pUnit + 0x80) >>> 0) >>> 0) : 0
  if (pGame !== 0) {
    pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
  }
}

export function applyRoomControlMonsterSpawnAuraHook113c(
  m: Memory113c,
  pGame: number,
  pUnit: number,
  mlvl: number,
  rc: RoomControlKernelState113c,
): void {
  if (rc.monChaosAura === null) return
  if (pUnit === 0 || (m.u32((pUnit + 0xa8) >>> 0) >>> 0) === 0) return
  if ((UNITS_GetRightSkill113c(m, pUnit) >>> 0) !== 0) return
  const spec = resolveMonsterChaosAuraSpec113c(rc)
  if (spec === null) return
  const auraState = resolveAuraStateId113c(m, spec.skillId, spec.fallbackState)
  const auraLvl = Math.max(1, Math.min(20, Math.floor(Math.max(1, mlvl) / 4) + 3))
  MONSTER_AddSkillToUnit113c(m, auraLvl, spec.skillId, pUnit, 1)
  SKILLS_AssignHandSkillAndSyncAura113c(m, pUnit, 0, spec.skillId, 0xffffffff)
  const uid = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  rc.monChaosAuraAppliedByUnitId.set(uid, { skillId: spec.skillId, auraState })
  pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
}

function reclampSingleUnitHpAfterUMods113c(
  m: Memory113c,
  pUnit: number,
  rc: RoomControlKernelState113c,
): void {
  const u = pUnit >>> 0
  if (u === 0 || !hasLoadedU32_113c(m, u) || (m.u32(u) >>> 0) !== UNIT_MONSTER) return
  if (!isRoomControlHostileEnemyMonster113c(m, u)) return
  const uid = m.get(u, D2UnitStrc.dwUnitId) >>> 0
  const postUModMaxHp = Math.max(256, STATLIST_GetUnitBaseStat113c(m, u, STAT_MAXHP, 0) | 0)

  if (rc.oneHp) {
    const prevOrig = rc.monOrigMaxHpByUnitId.get(uid)
    if (prevOrig !== undefined) {
      const uModFactor = Math.max(1, postUModMaxHp / 256)
      const truePostOrig = clampI32_113c(Math.round(prevOrig * uModFactor), 256, 0x7fffff00)
      rc.monOrigMaxHpByUnitId.set(uid, truePostOrig)
    } else {
      rc.monOrigMaxHpByUnitId.set(uid, postUModMaxHp)
    }
    STATLIST_SetUnitStat113c(m, u, STAT_MAXHP, 256, 0)
    STATLIST_SetUnitStat113c(m, u, STAT_HITPOINTS, 256, 0)
  } else if (rc.monHpMult !== 1) {
    const estimatedOrig = clampI32_113c(Math.round(postUModMaxHp / rc.monHpMult), 256, 0x7fffff00)
    rc.monOrigMaxHpByUnitId.set(uid, estimatedOrig)
  }
}

export function reclampBossAndPackHpAfterUMods113c(
  m: Memory113c,
  pBoss: number,
  rc: RoomControlKernelState113c,
): void {
  if (!rc.oneHp && rc.monHpMult === 1) return
  reclampSingleUnitHpAfterUMods113c(m, pBoss, rc)
  AIGENERAL_ForEachPackMember_6FC41490_113c(
    m,
    pBoss,
    (mem, pMember) => {
      reclampSingleUnitHpAfterUMods113c(mem, pMember, rc)
    },
    0,
    0,
  )
}

function restoreSingleUnitSpdResBeforeUMods113c(
  m: Memory113c,
  pUnit: number,
  rc: RoomControlKernelState113c,
): void {
  const u = pUnit >>> 0
  if (u === 0 || !hasLoadedU32_113c(m, u) || (m.u32(u) >>> 0) !== UNIT_MONSTER) return
  const uid = m.get(u, D2UnitStrc.dwUnitId) >>> 0
  if (rc.monSpdMult !== 1) {
    const origSpd = rc.monOrigSpdByUnitId.get(uid)
    if (origSpd !== undefined) {
      STATLIST_SetUnitStat113c(m, u, STAT_VELOCITYPERCENT, origSpd.vel, 0)
      STATLIST_SetUnitStat113c(m, u, STAT_ATTACKRATE, origSpd.atk, 0)
      rc.monOrigSpdByUnitId.delete(uid)
    }
  }
  if (rc.monResDelta !== 0) {
    const origRes = rc.monOrigResByUnitId.get(uid)
    if (origRes !== undefined) {
      for (let r = 0; r < MONSTER_RES_STATS_113C.length; r++) {
        STATLIST_SetUnitStat113c(m, u, MONSTER_RES_STATS_113C[r]!, origRes[r]!, 0)
      }
      rc.monOrigResByUnitId.delete(uid)
    }
  }
}

export function restoreBossAndPackSpdResBeforeUMods113c(
  m: Memory113c,
  pBoss: number,
  rc: RoomControlKernelState113c,
): void {
  if (rc.monSpdMult === 1 && rc.monResDelta === 0) return
  restoreSingleUnitSpdResBeforeUMods113c(m, pBoss, rc)
  AIGENERAL_ForEachPackMember_6FC41490_113c(
    m,
    pBoss,
    (mem, pMember) => {
      restoreSingleUnitSpdResBeforeUMods113c(mem, pMember, rc)
    },
    0,
    0,
  )
}

function reapplySingleUnitSpdResAfterUMods113c(
  m: Memory113c,
  pUnit: number,
  rc: RoomControlKernelState113c,
): void {
  const u = pUnit >>> 0
  if (u === 0 || !hasLoadedU32_113c(m, u) || (m.u32(u) >>> 0) !== UNIT_MONSTER) return
  if (!isRoomControlHostileEnemyMonster113c(m, u)) return
  const uid = m.get(u, D2UnitStrc.dwUnitId) >>> 0
  if (rc.monSpdMult !== 1) {
    const postVel = STATLIST_GetUnitBaseStat113c(m, u, STAT_VELOCITYPERCENT, 0) | 0
    const postAtk = STATLIST_GetUnitBaseStat113c(m, u, STAT_ATTACKRATE, 0) | 0
    rc.monOrigSpdByUnitId.set(uid, { vel: postVel, atk: postAtk })
    const velDelta = Math.round(75 * (rc.monSpdMult - 1)) | 0
    const atkDelta = Math.round(100 * (rc.monSpdMult - 1)) | 0
    STATLIST_SetUnitStat113c(
      m,
      u,
      STAT_VELOCITYPERCENT,
      clampI32_113c((postVel + velDelta) | 0, 25, 225),
      0,
    )
    STATLIST_SetUnitStat113c(
      m,
      u,
      STAT_ATTACKRATE,
      clampI32_113c((postAtk + atkDelta) | 0, 25, 300),
      0,
    )
  }
  if (rc.monResDelta !== 0) {
    const postRes: readonly [number, number, number, number, number, number] = [
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[0]!, 0) | 0,
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[1]!, 0) | 0,
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[2]!, 0) | 0,
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[3]!, 0) | 0,
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[4]!, 0) | 0,
      STATLIST_GetUnitBaseStat113c(m, u, MONSTER_RES_STATS_113C[5]!, 0) | 0,
    ]
    rc.monOrigResByUnitId.set(uid, postRes)
    const resDelta = rc.monResDelta | 0
    for (let r = 0; r < MONSTER_RES_STATS_113C.length; r++) {
      STATLIST_SetUnitStat113c(
        m,
        u,
        MONSTER_RES_STATS_113C[r]!,
        clampI32_113c((postRes[r]! + resDelta) | 0, -100, 150),
        0,
      )
    }
  }
}

export function reapplyBossAndPackSpdResAfterUMods113c(
  m: Memory113c,
  pGame: number,
  pBoss: number,
  rc: RoomControlKernelState113c,
): void {
  if (rc.monSpdMult === 1 && rc.monResDelta === 0) return
  reapplySingleUnitSpdResAfterUMods113c(m, pBoss, rc)
  AIGENERAL_ForEachPackMember_6FC41490_113c(
    m,
    pBoss,
    (mem, pMember) => {
      reapplySingleUnitSpdResAfterUMods113c(mem, pMember, rc)
    },
    0,
    0,
  )
  pruneDeadMonsterTrackingEntries113c(m, pGame, rc)
}

function spawnMonsterInRoomWithScratch113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  classId: number,
  x: number,
  y: number,
  maxRadius: number,
  flags: number,
): number {
  const pArgs = m.alloc(0x28) >>> 0
  m.setU32((pArgs + 0x00) >>> 0, pGame >>> 0)
  m.setU32((pArgs + 0x04) >>> 0, pRoom >>> 0)
  m.setU32((pArgs + 0x08) >>> 0, 0)
  m.setU32((pArgs + 0x0c) >>> 0, classId >>> 0)
  m.setU32((pArgs + 0x10) >>> 0, 1)
  m.setU32((pArgs + 0x14) >>> 0, 0)
  m.setU32((pArgs + 0x18) >>> 0, x >>> 0)
  m.setU32((pArgs + 0x1c) >>> 0, y >>> 0)
  m.setU32((pArgs + 0x20) >>> 0, maxRadius >>> 0)
  m.setU16((pArgs + 0x24) >>> 0, flags & 0xffff)
  m.setU16((pArgs + 0x26) >>> 0, 0)
  return MONSTER_Create113c(m, pArgs) >>> 0
}

export function spawnDcloneAtRoomForRoomControl113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  x: number,
  y: number,
  maxRadius: number,
): number {
  let tx = x | 0
  let ty = y | 0
  if (tx === 0 && ty === 0 && pRoom !== 0 && hasLoadedU32_113c(m, (pRoom + 0x58) >>> 0)) {
    const rx = m.u32((pRoom + 0x4c) >>> 0) | 0
    const ry = m.u32((pRoom + 0x50) >>> 0) | 0
    const rw = m.u32((pRoom + 0x54) >>> 0) | 0
    const rh = m.u32((pRoom + 0x58) >>> 0) | 0
    tx = (rx + (rw >>> 1)) | 0
    ty = (ry + (rh >>> 1)) | 0
  }
  return spawnMonsterInRoomWithScratch113c(m, pGame, pRoom, 333, tx, ty, maxRadius, 0)
}

export function hasAnyUberPrimeEvilInGame113c(m: Memory113c, pGame: number): boolean {
  const game = pGame >>> 0
  if (game === 0) return false
  const monHashBase = (game + SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pMon = m.u32((monHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pMon !== 0 && guard++ < 4096) {
      const pNext = m.get(pMon, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pMon, D2UnitStrc.dwUnitType) >>> 0) === UNIT_MONSTER) {
        const classId = m.get(pMon, D2UnitStrc.dwClassId) | 0
        if (classId === 704 || classId === 705 || classId === 709) {
          return true
        }
      }
      pMon = pNext
    }
  }
  return false
}

export function spawnUberTristramBossesAtAnchorForRoomControl113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  anchorX: number,
  anchorY: number,
): number {
  let spawnedCount = 0
  for (let i = 0; i < UBER_TRISTRAM_BOSS_OFFSETS_113C.length; i++) {
    const sp = UBER_TRISTRAM_BOSS_OFFSETS_113C[i]!
    const bx = (anchorX + sp.dx) | 0
    const by = (anchorY + sp.dy) | 0
    let pBoss = spawnMonsterInRoomWithScratch113c(m, pGame, pRoom, sp.classId, bx, by, 4, 0)
    if (pBoss === 0) {
      pBoss = spawnMonsterInRoomWithScratch113c(m, pGame, pRoom, sp.classId, anchorX, anchorY, 8, 0)
    }
    if (pBoss !== 0) spawnedCount++
  }
  return spawnedCount
}

// ============================================================================
// Pure 1.13c Kernel Room-Control Operations
// ============================================================================

export function clearAllHostilityInGameForRoomControl113c(m: Memory113c, pGame: number): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  const players = collectLivePlayersInGame113c(m, game)
  let clearedPairs = 0
  for (let i = 0; i < players.length; i++) {
    const pA = players[i]!
    for (let j = 0; j < players.length; j++) {
      if (i === j) continue
      const pB = players[j]!
      if (PARTY_TestPlayerRelationFlags113c(m, pA, pB, 8) !== 0) {
        PARTY_ClearHostilityFlag08_6FD14210_113c(m, pB, game, pA)
        PARTY_ClearHostilityFlag08_6FD14210_113c(m, pA, game, pB)
        clearedPairs++
      }
    }
  }
  return clearedPairs
}

export function recallPlayersToTownForRoomControl113c(
  m: Memory113c,
  pGame: number,
  targetCharName: string | null,
): {
  readonly recalledCount: number
  readonly alreadyInTownCount: number
  readonly failedCount: number
} {
  const game = pGame >>> 0
  if (game === 0) {
    return { recalledCount: 0, alreadyInTownCount: 0, failedCount: 0 }
  }
  const players = collectLivePlayersInGame113c(m, game)
  const target = targetCharName === null ? 'all' : targetCharName
  let recalledCount = 0
  let alreadyInTownCount = 0
  let failedCount = 0

  for (let i = 0; i < players.length; i++) {
    const pPlr = players[i]!
    const mode = m.get(pPlr, D2UnitStrc.dwAnimMode) | 0
    if (mode === 0 || mode === 17) continue
    if (!matchesRoomControlTargetPlayer113c(m, pPlr, target)) continue

    const pRoom = UNITS_GetRoom113c(m, pPlr) >>> 0
    const areaId = pRoom !== 0 ? (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) : 0
    let actIdx = areaId > 0 ? (DRLG_GetActNoFromLevelId113c(m, areaId) | 0) : 0
    if (actIdx < 0 || actIdx > 4) actIdx = 0
    const townLevel = ACT_TOWN_LEVEL_IDS_113C[actIdx]!

    if (areaId === townLevel) {
      alreadyInTownCount++
      continue
    }

    try {
      PLAYER_ChangeLevelOrActTransition_6FCBE170_113c(
        m as SparseMemory113c,
        pPlr,
        townLevel,
        game,
        0,
      )
      const pPath = m.get(pPlr, D2UnitStrc.pPath) >>> 0
      if (pPath !== 0) {
        PATH_ClearPathPointsAndFlag0x20_113c(m, pPath)
      }
      UNITS_ChangeAnimMode113c(m, pPlr, 5)
      const pNewRoom = UNITS_GetRoom113c(m, pPlr) >>> 0
      const newArea = pNewRoom !== 0 ? (DUNGEON_GetLevelIdFromRoom113c(m, pNewRoom) | 0) : 0
      if (newArea === townLevel) {
        recalledCount++
      } else {
        failedCount++
      }
    } catch {
      failedCount++
    }
  }
  return { recalledCount, alreadyInTownCount, failedCount }
}

export function clearGroundItemsForRoomControl113c(
  m: Memory113c,
  pGame: number,
  keepValuable: boolean,
): {
  readonly clearedCount: number
  readonly keptCount: number
  readonly removedByAct: Map<number, number[]>
} {
  const removedByAct = new Map<number, number[]>()
  const game = pGame >>> 0
  if (game === 0) {
    return { clearedCount: 0, keptCount: 0, removedByAct }
  }

  const groundItems: number[] = []
  const itemHashBase = (game + SUNIT_HASH_OFFSET_BY_TYPE_113C[4]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pItem = m.u32((itemHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pItem !== 0 && guard++ < 4096) {
      const pNext = m.get(pItem, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pItem, D2UnitStrc.dwUnitType) >>> 0) === UNIT_ITEM) {
        const mode = m.get(pItem, D2UnitStrc.dwAnimMode) | 0
        if (mode === 3 || mode === 5) {
          groundItems.push(pItem)
        }
      }
      pItem = pNext
    }
  }

  const players = collectLivePlayersInGame113c(m, game)
  let clearedCount = 0
  let keptCount = 0

  for (let i = 0; i < groundItems.length; i++) {
    const pItem = groundItems[i]!
    const classId = m.get(pItem, D2UnitStrc.dwClassId) | 0
    const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, classId) >>> 0
    // Unconditionally preserve quest items so rooms can never soft-lock quest progression.
    if (pItemsTxt !== 0 && m.u8((pItemsTxt + 0x12a) >>> 0) !== 0) {
      keptCount++
      continue
    }
    if (keepValuable) {
      const quality = ITEMS_GetItemQuality113c(m, pItem) | 0
      const isRune = ITEMS_CheckItemTypeIdMemPort113c(m, pItem, 74) !== 0
      if (quality === 7 || quality === 5 || isRune) {
        keptCount++
        continue
      }
    }

    const unitId = m.get(pItem, D2UnitStrc.dwUnitId) >>> 0
    const pItemRoom = UNITS_GetRoom113c(m, pItem) >>> 0
    const levelId = pItemRoom !== 0 ? (DUNGEON_GetLevelIdFromRoom113c(m, pItemRoom) | 0) : 0
    const actIdx = levelId > 0 ? (DRLG_GetActNoFromLevelId113c(m, levelId) | 0) : 0

    if (pItemRoom !== 0) {
      DUNGEON_AddRoomPortalNode113c(m, pItemRoom, UNIT_ITEM, unitId)
      UNITS_SetTargetUnitForDynamicUnitEx113c(m, pItem)
      UNITROOM_RemoveUnitFromRoom113c(m, pItem)
    }
    m.setU32((pItem + 0xc4) >>> 0, (m.u32((pItem + 0xc4) >>> 0) & ~2) >>> 0)

    for (let j = 0; j < players.length; j++) {
      const pPlr = players[j]!
      const pPath = m.u32((pPlr + 0x2c) >>> 0) >>> 0
      if (pPath !== 0 && (m.u32((pPath + 0x58) >>> 0) >>> 0) === pItem) {
        m.setU32((pPath + 0x58) >>> 0, 0)
      }
    }

    SUNIT_FreeUnit113c(m, game, pItem)
    let actList = removedByAct.get(actIdx)
    if (actList === undefined) {
      actList = []
      removedByAct.set(actIdx, actList)
    }
    actList.push(unitId)
    clearedCount++
  }

  return { clearedCount, keptCount, removedByAct }
}

function collectLiveHostileMonsters113c(
  m: Memory113c,
  pGame: number,
  isEligibleClass: (classId: number) => boolean,
): number[] {
  const monsters: number[] = []
  const game = pGame >>> 0
  if (game === 0) return monsters
  const monHashBase = (game + SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pMon = m.u32((monHashBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pMon !== 0 && guard++ < 4096) {
      const pNext = m.get(pMon, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pMon, D2UnitStrc.dwUnitType) >>> 0) === UNIT_MONSTER) {
        const mode = m.get(pMon, D2UnitStrc.dwAnimMode) | 0
        const classId = m.get(pMon, D2UnitStrc.dwClassId) | 0
        if (
          mode !== 0 &&
          mode !== 12 &&
          isEligibleClass(classId) &&
          isRoomControlHostileEnemyMonster113c(m, pMon)
        ) {
          monsters.push(pMon)
        }
      }
      pMon = pNext
    }
  }
  return monsters
}

export function countLiveHostileMonstersInGame113c(
  m: Memory113c,
  pGame: number,
  isEligibleClass: (classId: number) => boolean,
): number {
  return collectLiveHostileMonsters113c(m, pGame, isEligibleClass).length
}

export function recomputeLiveMonstersHpForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  isEligibleClass: (classId: number) => boolean,
): number {
  const monsters = collectLiveHostileMonsters113c(m, pGame, isEligibleClass)
  const reverting = !state.oneHp && state.monHpMult === 1
  let updated = 0

  for (let i = 0; i < monsters.length; i++) {
    const pMon = monsters[i]!
    const uid = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    let origMaxHp256 = state.monOrigMaxHpByUnitId.get(uid)
    if (origMaxHp256 === undefined) {
      if (reverting) continue
      origMaxHp256 = Math.max(256, STATLIST_GetUnitBaseStat113c(m, pMon, STAT_MAXHP, 0) | 0)
      state.monOrigMaxHpByUnitId.set(uid, origMaxHp256)
    }

    const curHp256 = STATLIST_GetUnitBaseStat113c(m, pMon, STAT_HITPOINTS, 0) | 0
    const curMaxHp256 = Math.max(256, STATLIST_GetUnitBaseStat113c(m, pMon, STAT_MAXHP, 0) | 0)
    const hpRatio = Math.max(0.01, Math.min(1, curHp256 / curMaxHp256))

    const nextMaxHp256 = state.oneHp
      ? 256
      : clampI32_113c(Math.round(origMaxHp256 * state.monHpMult), 256, 0x7fffff00)
    const nextHp256 = state.oneHp
      ? 256
      : clampI32_113c(Math.round(nextMaxHp256 * hpRatio), 256, nextMaxHp256)

    STATLIST_SetUnitStat113c(m, pMon, STAT_MAXHP, nextMaxHp256, 0)
    STATLIST_SetUnitStat113c(m, pMon, STAT_HITPOINTS, nextHp256, 0)

    const curShift = nextHp256 >> 8
    const maxShift = nextMaxHp256 >> 8
    const pctByte =
      maxShift > 0
        ? Math.max(1, Math.min(0x80, Math.trunc((curShift << 7) / maxShift)))
        : 0x80
    MONSTER_QueuePacket0xAB_LifeNotify113c(m, pMon, pctByte)
    STATLIST_SetUnitStat113c(m, pMon, STAT_LAST_SENT_HP_PCT, pctByte, 0)
    updated++
  }

  if (reverting) {
    state.monOrigMaxHpByUnitId.clear()
  } else {
    pruneDeadMonsterTrackingEntries113c(m, pGame, state)
  }
  return updated
}

export function syncLiveMonstersSpeedForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  isEligibleClass: (classId: number) => boolean,
): number {
  const monsters = collectLiveHostileMonsters113c(m, pGame, isEligibleClass)
  const targetVelDelta = state.monSpdMult === 1 ? 0 : Math.round(75 * (state.monSpdMult - 1)) | 0
  const targetAtkDelta = state.monSpdMult === 1 ? 0 : Math.round(100 * (state.monSpdMult - 1)) | 0
  const reverting = targetVelDelta === 0 && targetAtkDelta === 0
  let updated = 0

  for (let i = 0; i < monsters.length; i++) {
    const pMon = monsters[i]!
    const uid = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    let orig = state.monOrigSpdByUnitId.get(uid)
    if (orig === undefined) {
      if (reverting) continue
      orig = {
        vel: STATLIST_GetUnitBaseStat113c(m, pMon, STAT_VELOCITYPERCENT, 0) | 0,
        atk: STATLIST_GetUnitBaseStat113c(m, pMon, STAT_ATTACKRATE, 0) | 0,
      }
      state.monOrigSpdByUnitId.set(uid, orig)
    }

    const nextVel = reverting
      ? orig.vel
      : clampI32_113c((orig.vel + targetVelDelta) | 0, 25, 225)
    const nextAtk = reverting
      ? orig.atk
      : clampI32_113c((orig.atk + targetAtkDelta) | 0, 25, 300)
    STATLIST_SetUnitStat113c(m, pMon, STAT_VELOCITYPERCENT, nextVel, 0)
    STATLIST_SetUnitStat113c(m, pMon, STAT_ATTACKRATE, nextAtk, 0)

    if (reverting) {
      state.monOrigSpdByUnitId.delete(uid)
    }
    updated++
  }

  if (reverting) {
    state.monOrigSpdByUnitId.clear()
  } else {
    pruneDeadMonsterTrackingEntries113c(m, pGame, state)
  }
  return updated
}

export function syncLiveMonstersResistForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  isEligibleClass: (classId: number) => boolean,
): number {
  const monsters = collectLiveHostileMonsters113c(m, pGame, isEligibleClass)
  const targetDelta = state.monResDelta | 0
  const reverting = targetDelta === 0
  let updated = 0

  for (let i = 0; i < monsters.length; i++) {
    const pMon = monsters[i]!
    const uid = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    let orig = state.monOrigResByUnitId.get(uid)
    if (orig === undefined) {
      if (reverting) continue
      orig = [
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[0]!, 0) | 0,
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[1]!, 0) | 0,
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[2]!, 0) | 0,
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[3]!, 0) | 0,
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[4]!, 0) | 0,
        STATLIST_GetUnitBaseStat113c(m, pMon, MONSTER_RES_STATS_113C[5]!, 0) | 0,
      ]
      state.monOrigResByUnitId.set(uid, orig)
    }

    for (let r = 0; r < MONSTER_RES_STATS_113C.length; r++) {
      const statId = MONSTER_RES_STATS_113C[r]!
      const origVal = orig[r]!
      const nextVal = reverting
        ? origVal
        : clampI32_113c((origVal + targetDelta) | 0, -100, 150)
      STATLIST_SetUnitStat113c(m, pMon, statId, nextVal, 0)
    }

    if (reverting) {
      state.monOrigResByUnitId.delete(uid)
    }
    updated++
  }

  if (reverting) {
    state.monOrigResByUnitId.clear()
  } else {
    pruneDeadMonsterTrackingEntries113c(m, pGame, state)
  }
  return updated
}

function clearChaosAuraOnMonster113c(
  m: Memory113c,
  pGame: number,
  pMon: number,
  auraState: number,
): void {
  const pSkills = m.get(pMon, D2UnitStrc.pSkills) >>> 0
  if (pSkills !== 0) {
    m.set(pSkills, D2SkillListStrc.pRightSkill, 0)
  }
  if (auraState > 0) {
    const pAuraList = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pMon, auraState) >>> 0
    if (pAuraList !== 0) {
      STATLIST_UnlinkSubList113c(m, pMon, pAuraList)
      STATLIST_FreeStatListIfNonExtended113c(m, pAuraList)
    }
    STATES_ToggleGfxStateFlag113c(m, pMon, auraState, 0)
    const unitId = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    broadcastEndStateToInGameClients113c(m, pGame, UNIT_MONSTER, unitId, auraState)
  }
  EVENT_DeleteEventByArg14_113c(m, pGame, pMon, 8, 0xffffffff)
}

export function syncLiveMonstersChaosAuraForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  isEligibleClass: (classId: number) => boolean,
): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  let affected = 0

  // First clean up any previously applied chaos auras (covers both revert and aura switching).
  for (const [uid, entry] of state.monChaosAuraAppliedByUnitId) {
    const pMon = SUNIT_GetServerUnit113c(m, game, UNIT_MONSTER, uid >>> 0) >>> 0
    if (pMon !== 0 && hasLoadedU32_113c(m, pMon)) {
      const mode = m.get(pMon, D2UnitStrc.dwAnimMode) | 0
      if (mode !== 0 && mode !== 12) {
        clearChaosAuraOnMonster113c(m, game, pMon, entry.auraState)
        affected++
      }
    }
  }
  state.monChaosAuraAppliedByUnitId.clear()

  if (state.monChaosAura === null) {
    return affected
  }

  const monsters = collectLiveHostileMonsters113c(m, game, isEligibleClass)
  let appliedCount = 0
  for (let i = 0; i < monsters.length; i++) {
    const pMon = monsters[i]!
    if ((m.u32((pMon + 0xa8) >>> 0) >>> 0) === 0) continue
    // Preserve natural right-hand aura bosses (Aura Enchanted uniques, Uber Mephisto, etc.).
    if ((UNITS_GetRightSkill113c(m, pMon) >>> 0) !== 0) continue

    const spec = resolveMonsterChaosAuraSpec113c(state)
    if (spec === null) continue
    const auraState = resolveAuraStateId113c(m, spec.skillId, spec.fallbackState)
    const mlvl = Math.max(1, STATLIST_GetUnitStat113c(m, pMon, STAT_LEVEL, 0) | 0)
    const auraLvl = Math.max(1, Math.min(20, Math.floor(mlvl / 4) + 3))
    MONSTER_AddSkillToUnit113c(m, auraLvl, spec.skillId, pMon, 1)
    SKILLS_AssignHandSkillAndSyncAura113c(m, pMon, 0, spec.skillId, 0xffffffff)
    const uid = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    state.monChaosAuraAppliedByUnitId.set(uid, { skillId: spec.skillId, auraState })
    appliedCount++
  }

  pruneDeadMonsterTrackingEntries113c(m, game, state)
  return appliedCount
}

export function promoteLiveMonstersToUniqueForRoomControl113c(
  m: Memory113c,
  pGame: number,
  isEligibleClass: (classId: number) => boolean,
  maxBatch = 64,
): {
  readonly promotedCount: number
  readonly promotedByAct: Map<number, Array<{ readonly unitId: number; readonly pMon: number }>>
} {
  const promotedByAct = new Map<number, Array<{ readonly unitId: number; readonly pMon: number }>>()
  const game = pGame >>> 0
  if (game === 0 || maxBatch <= 0) {
    return { promotedCount: 0, promotedByAct }
  }

  const monsters = collectLiveHostileMonsters113c(m, game, isEligibleClass)
  const rc = getRoomControlKernelState113c(m, game)
  let promotedCount = 0

  for (let i = 0; i < monsters.length && promotedCount < maxBatch; i++) {
    const pMon = monsters[i]!
    const pMonData = m.get(pMon, D2UnitStrc.pUnitData) >>> 0
    if (pMonData === 0) continue
    const typeFlags = m.u8((pMonData + 0x16) >>> 0)
    // Skip SuperUnique (0x02), Champion (0x04), Unique (0x08), Minion (0x10).
    if ((typeFlags & 0x1e) !== 0) continue
    const pMonStats = m.u32(pMonData) >>> 0
    if (pMonStats !== 0 && (m.u8((pMonStats + 0x0c) >>> 0) & 0xc0) !== 0) {
      // Skip Act bosses (0x40) and Prime Evils (0x80).
      continue
    }

    const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
    if (pRoom === 0) continue

    const uid = m.get(pMon, D2UnitStrc.dwUnitId) >>> 0
    // If HP was previously clamped by fun_one_hp, restore baseline before Unique HP boost
    // so the post-UMod hook records accurate Unique revert HP and re-clamps to 256.
    if (rc !== undefined && rc.oneHp) {
      const prevOrig = rc.monOrigMaxHpByUnitId.get(uid)
      if (prevOrig !== undefined) {
        STATLIST_SetUnitStat113c(m, pMon, STAT_MAXHP, prevOrig, 0)
        STATLIST_SetUnitStat113c(m, pMon, STAT_HITPOINTS, prevOrig, 0)
        rc.monOrigMaxHpByUnitId.delete(uid)
      }
    }

    MONUMOD_MarkBossAndIncrementUniqueCount113c(m, pMon, game)
    MONUMOD_RollChampionOrUniqueUMods_6FC43CA0_113c(m, game, pMon, 0)
    if (m.u8((pMonData + 0x1c) >>> 0) === 0) {
      // Fallback Extra Strong UMod (5) ensures S2C 0xAC always emits Unique extra-info block.
      m.setU8((pMonData + 0x1c) >>> 0, 5)
    }
    MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c(m, 0, pRoom, game, pMon, 0)

    const levelId = DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0
    const actIdx = levelId > 0 ? (DRLG_GetActNoFromLevelId113c(m, levelId) | 0) : 0
    let actList = promotedByAct.get(actIdx)
    if (actList === undefined) {
      actList = []
      promotedByAct.set(actIdx, actList)
    }
    actList.push({ unitId: uid, pMon })
    promotedCount++
  }

  return { promotedCount, promotedByAct }
}

function sendPlayerBaseStatPacket113c(
  m: Memory113c,
  pPlayer: number,
  statId: number,
  baseVal: number,
): void {
  const pPlrData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
  if (pPlrData === 0) return
  const pClient = m.u32((pPlrData + 0x9c) >>> 0) >>> 0
  if (pClient !== 0 && hasLoadedU32_113c(m, (pClient + 0x04) >>> 0) && m.u32((pClient + 0x04) >>> 0) === 4) {
    D2GAME_PACKET_SendStatByteWordDword113c(m, pClient, statId, baseVal)
  }
}

function removeTurboFromPlayer113c(m: Memory113c, pPlayer: number): void {
  for (let s = 0; s < TURBO_PLAYER_STATS_113C.length; s++) {
    const statId = TURBO_PLAYER_STATS_113C[s]!
    const prevBase = STATLIST_GetUnitBaseStat113c(m, pPlayer, statId, 0) | 0
    const nextBase = Math.max(0, (prevBase - 100) | 0)
    STATLIST_SetUnitStat113c(m, pPlayer, statId, nextBase, 0)
    sendPlayerBaseStatPacket113c(m, pPlayer, statId, nextBase)
  }
}

export function syncPlayersTurboForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  enabled: boolean,
  targetCharName: string | null,
): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  let affected = 0

  if (!enabled) {
    for (const uid of state.turboAppliedUnitIds) {
      const pPlr = SUNIT_GetServerUnit113c(m, game, UNIT_PLAYER, uid >>> 0) >>> 0
      if (pPlr !== 0 && hasLoadedU32_113c(m, pPlr)) {
        removeTurboFromPlayer113c(m, pPlr)
        affected++
      }
    }
    state.turboAppliedUnitIds.clear()
    return affected
  }

  const target = targetCharName === null ? 'all' : targetCharName
  // Revert any previously-boosted player that no longer matches target.
  const toRemove: number[] = []
  for (const uid of state.turboAppliedUnitIds) {
    const pPlr = SUNIT_GetServerUnit113c(m, game, UNIT_PLAYER, uid >>> 0) >>> 0
    if (pPlr === 0 || !hasLoadedU32_113c(m, pPlr)) {
      toRemove.push(uid)
    } else if (!matchesRoomControlTargetPlayer113c(m, pPlr, target)) {
      removeTurboFromPlayer113c(m, pPlr)
      toRemove.push(uid)
      affected++
    }
  }
  for (let i = 0; i < toRemove.length; i++) {
    state.turboAppliedUnitIds.delete(toRemove[i]!)
  }

  const players = collectLivePlayersInGame113c(m, game)
  for (let i = 0; i < players.length; i++) {
    const pPlr = players[i]!
    const mode = m.get(pPlr, D2UnitStrc.dwAnimMode) | 0
    if (mode === 0 || mode === 17) continue
    if (!matchesRoomControlTargetPlayer113c(m, pPlr, target)) continue
    const uid = m.get(pPlr, D2UnitStrc.dwUnitId) >>> 0
    if (state.turboAppliedUnitIds.has(uid)) continue

    for (let s = 0; s < TURBO_PLAYER_STATS_113C.length; s++) {
      const statId = TURBO_PLAYER_STATS_113C[s]!
      const prevBase = STATLIST_GetUnitBaseStat113c(m, pPlr, statId, 0) | 0
      const nextBase = (prevBase + 100) | 0
      STATLIST_SetUnitStat113c(m, pPlr, statId, nextBase, 0)
      sendPlayerBaseStatPacket113c(m, pPlr, statId, nextBase)
    }
    state.turboAppliedUnitIds.add(uid)
    affected++
  }
  return affected
}

export function refillPlayersManaStaminaForRoomControl113c(
  m: Memory113c,
  pGame: number,
  targetCharName: string | null,
): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  const players = collectLivePlayersInGame113c(m, game)
  const target = targetCharName === null ? 'all' : targetCharName
  const hasTables = isSgptDataTablesLoaded113c(m)
  let refilled = 0

  for (let i = 0; i < players.length; i++) {
    const pPlr = players[i]!
    const mode = m.get(pPlr, D2UnitStrc.dwAnimMode) | 0
    if (mode === 0 || mode === 17) continue
    if (!matchesRoomControlTargetPlayer113c(m, pPlr, target)) continue

    const maxMana = hasTables
      ? (STATLIST_GetMaxManaFromUnit113c(m, pPlr) | 0)
      : (STATLIST_GetUnitStat113c(m, pPlr, STAT_MAXMANA, 0) | 0)
    const maxStam = hasTables
      ? (STATLIST_GetMaxStaminaFromUnit113c(m, pPlr) | 0)
      : (STATLIST_GetUnitStat113c(m, pPlr, STAT_MAXSTAMINA, 0) | 0)
    const curMana = STATLIST_GetUnitStat113c(m, pPlr, STAT_MANA, 0) | 0
    const curStam = STATLIST_GetUnitStat113c(m, pPlr, STAT_STAMINA, 0) | 0

    let changed = false
    if (maxMana > 0 && curMana < maxMana) {
      STATLIST_SetUnitStat113c(m, pPlr, STAT_MANA, maxMana, 0)
      changed = true
    }
    if (maxStam > 0 && curStam < maxStam) {
      STATLIST_SetUnitStat113c(m, pPlr, STAT_STAMINA, maxStam, 0)
      changed = true
    }
    if (changed) {
      PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(m, pPlr, pPlr, 1)
      refilled++
    }
  }
  return refilled
}

function setPlayerItemAuraBaseWithoutCallback113c(
  m: Memory113c,
  pPlayer: number,
  skillId: number,
  level: number,
): void {
  const pListEx = m.get(pPlayer, D2UnitStrc.pStatListEx) >>> 0
  if (pListEx === 0) return
  const isExtended = (m.u32((pListEx + 0x10) >>> 0) & 0x80000000) !== 0
  const pfOnValueAddr = (pListEx + 0x5c) >>> 0
  const savedPfOnValue =
    isExtended && hasLoadedU32_113c(m, pfOnValueAddr) ? (m.u32(pfOnValueAddr) >>> 0) : 0
  if (savedPfOnValue !== 0) {
    m.setU32(pfOnValueAddr, 0)
  }
  try {
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_ITEM_AURA, level, skillId)
  } finally {
    if (savedPfOnValue !== 0) {
      m.setU32(pfOnValueAddr, savedPfOnValue)
    }
  }
}

function clearAdminPlayerAura113c(
  m: Memory113c,
  pGame: number,
  pPlayer: number,
  entry: {
    readonly skillId: number
    readonly auraState: number
    readonly prevBaseLevel: number
    readonly sentinelTag: number
  },
): void {
  // Remove ONLY our dedicated sentinel Event 9 tag, preserving any equipped Runeword Event 9 timers.
  EVENT_DeleteEventByArg14_113c(m, pGame, pPlayer, 9, entry.sentinelTag)
  setPlayerItemAuraBaseWithoutCallback113c(m, pPlayer, entry.skillId, entry.prevBaseLevel)
  const totalAuraLvl = STATLIST_GetUnitStat113c(m, pPlayer, STAT_ITEM_AURA, entry.skillId) | 0
  if (totalAuraLvl <= 0 && entry.auraState > 0) {
    const pAuraList = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pPlayer, entry.auraState) >>> 0
    if (pAuraList !== 0) {
      STATLIST_UnlinkSubList113c(m, pPlayer, pAuraList)
      STATLIST_FreeStatListIfNonExtended113c(m, pAuraList)
    }
    STATES_ToggleGfxStateFlag113c(m, pPlayer, entry.auraState, 0)
    const unitId = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
    broadcastEndStateToInGameClients113c(m, pGame, UNIT_PLAYER, unitId, entry.auraState)
  }
}

export function syncPlayersAuraForRoomControl113c(
  m: Memory113c,
  pGame: number,
  state: RoomControlKernelState113c,
  aura: RoomControlPlayerAura113c | null,
  targetCharName: string | null,
): number {
  const game = pGame >>> 0
  if (game === 0) return 0
  let affected = 0

  if (aura === null) {
    for (const [uid, entry] of state.playerAuraAppliedByUnitId) {
      const pPlr = SUNIT_GetServerUnit113c(m, game, UNIT_PLAYER, uid >>> 0) >>> 0
      if (pPlr !== 0 && hasLoadedU32_113c(m, pPlr)) {
        clearAdminPlayerAura113c(m, game, pPlr, entry)
        affected++
      }
    }
    state.playerAuraAppliedByUnitId.clear()
    return affected
  }

  const target = targetCharName === null ? 'all' : targetCharName
  const spec = resolvePlayerAuraSpec113c(aura)
  const auraState = resolveAuraStateId113c(m, spec.skillId, spec.fallbackState)
  const sentinelTag = (0x7f000000 | spec.skillId) >>> 0

  // Clean up any players whose aura skill changed or who no longer match the target.
  const toClear: number[] = []
  for (const [uid, entry] of state.playerAuraAppliedByUnitId) {
    const pPlr = SUNIT_GetServerUnit113c(m, game, UNIT_PLAYER, uid >>> 0) >>> 0
    if (pPlr === 0 || !hasLoadedU32_113c(m, pPlr)) {
      toClear.push(uid)
    } else if (
      entry.skillId !== spec.skillId ||
      !matchesRoomControlTargetPlayer113c(m, pPlr, target)
    ) {
      clearAdminPlayerAura113c(m, game, pPlr, entry)
      toClear.push(uid)
      affected++
    }
  }
  for (let i = 0; i < toClear.length; i++) {
    state.playerAuraAppliedByUnitId.delete(toClear[i]!)
  }

  const frame = m.get(game, D2GameStrc.dwGameFrame) >>> 0
  const players = collectLivePlayersInGame113c(m, game)
  for (let i = 0; i < players.length; i++) {
    const pPlr = players[i]!
    const mode = m.get(pPlr, D2UnitStrc.dwAnimMode) | 0
    if (mode === 0 || mode === 17) continue
    if (!matchesRoomControlTargetPlayer113c(m, pPlr, target)) continue
    const uid = m.get(pPlr, D2UnitStrc.dwUnitId) >>> 0
    if (state.playerAuraAppliedByUnitId.has(uid)) continue

    const prevBaseLevel = STATLIST_GetUnitBaseStat113c(m, pPlr, STAT_ITEM_AURA, spec.skillId) | 0
    setPlayerItemAuraBaseWithoutCallback113c(m, pPlr, spec.skillId, (prevBaseLevel + 15) | 0)
    EVENT_SetEventFull113c(
      m,
      game,
      pPlr,
      9,
      (frame + 1) >>> 0,
      0,
      sentinelTag,
      spec.skillId,
    )
    state.playerAuraAppliedByUnitId.set(uid, {
      skillId: spec.skillId,
      auraState,
      prevBaseLevel,
      sentinelTag,
    })
    affected++
  }

  return affected
}

export function openSecretPortalForRoomControl113c(
  m: Memory113c,
  pGame: number,
  destLevel: number,
  townLevel: number,
  targetActIdx: number,
  targetPlayerPtr: number,
): { readonly ok: boolean; readonly portalUnitId: number; readonly x: number; readonly y: number } {
  const game = pGame >>> 0
  if (game === 0 || targetActIdx < 0 || targetActIdx > 4) {
    return { ok: false, portalUnitId: 0, x: 0, y: 0 }
  }

  // CRITICAL: Guard before ACT_AllocGameActAndInitEclipse so an already-live Act is never overwritten.
  const actSlotVa = (game + 0xbc + targetActIdx * 4) >>> 0
  if (m.u32(actSlotVa) === 0) {
    ACT_AllocGameActAndInitEclipse_6FCBD6F0_113c(m, game, targetActIdx)
  }
  const pAct = m.u32(actSlotVa) >>> 0
  if (pAct === 0) {
    return { ok: false, portalUnitId: 0, x: 0, y: 0 }
  }

  // Ensure destination MonReg slot is allocated.
  if (destLevel > 0 && destLevel < 1024) {
    const monRegSlot = (game + 0xf0 + destLevel * 4) >>> 0
    if (m.u32(monRegSlot) === 0) {
      const pMonReg = m.alloc(0x2dc) >>> 0
      m.fill(pMonReg, 0x2dc, 0)
      m.setU32((pMonReg + 0x2c0) >>> 0, destLevel >>> 0)
      m.setU32(monRegSlot, pMonReg)
    }
  }

  let pSourceRoom = 0
  let spawnX = 0
  let spawnY = 0
  let pOwner = 0
  let usedPlayerCoords = false

  const plr = targetPlayerPtr >>> 0
  if (plr !== 0 && hasLoadedU32_113c(m, plr) && (m.u32(plr) >>> 0) === UNIT_PLAYER) {
    const pPlrRoom = UNITS_GetRoom113c(m, plr) >>> 0
    if (pPlrRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pPlrRoom) | 0) === (townLevel | 0)) {
      pSourceRoom = pPlrRoom
      spawnX = UNITS_GetX113c(m, plr) | 0
      spawnY = UNITS_GetY113c(m, plr) | 0
      pOwner = plr
      usedPlayerCoords = true
    }
  }

  const findTownFallback = (): { readonly pRoom: number; readonly x: number; readonly y: number } => {
    const pOutCoords = m.alloc(8) >>> 0
    for (const unitSize of [2, 1]) {
      m.setU32(pOutCoords, 0)
      m.setU32((pOutCoords + 4) >>> 0, 0)
      try {
        const foundRoom =
          DUNGEON_FindFreeSpawnPositionInLevel113c(
            m,
            pAct,
            townLevel,
            0,
            pOutCoords,
            (pOutCoords + 4) >>> 0,
            unitSize,
          ) >>> 0
        if (foundRoom !== 0) {
          return {
            pRoom: foundRoom,
            x: m.u32(pOutCoords) | 0,
            y: m.u32((pOutCoords + 4) >>> 0) | 0,
          }
        }
      } catch {
        // Try smaller unit size or fail cleanly.
      }
    }
    return { pRoom: 0, x: 0, y: 0 }
  }

  if (pSourceRoom === 0) {
    const fb = findTownFallback()
    pSourceRoom = fb.pRoom
    spawnX = fb.x
    spawnY = fb.y
  }

  if (pSourceRoom === 0) {
    return { ok: false, portalUnitId: 0, x: 0, y: 0 }
  }

  let prevUberArmed = false
  if (destLevel === 136) {
    const rc = getOrCreateRoomControlKernelState113c(m, game)
    prevUberArmed = rc.uberTristramBossesArmed
    rc.uberTristramBossesArmed = true
  }

  const ppOut = m.alloc(4) >>> 0
  m.setU32(ppOut, 0)
  let spawned = 0
  try {
    spawned =
      PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c(
        m,
        pOwner,
        game,
        pSourceRoom,
        spawnX,
        spawnY,
        destLevel,
        ppOut,
        0x3c,
        0,
      ) | 0
  } catch {
    spawned = 0
  }
  if (spawned === 0 && usedPlayerCoords) {
    const fb = findTownFallback()
    if (fb.pRoom !== 0) {
      pSourceRoom = fb.pRoom
      spawnX = fb.x
      spawnY = fb.y
      m.setU32(ppOut, 0)
      try {
        spawned =
          PORTAL_SpawnLinkedPortalPair_6FCC24C0_113c(
            m,
            pOwner,
            game,
            pSourceRoom,
            spawnX,
            spawnY,
            destLevel,
            ppOut,
            0x3c,
            0,
          ) | 0
      } catch {
        spawned = 0
      }
    }
  }
  if (spawned === 0) {
    if (destLevel === 136) {
      const rc = getRoomControlKernelState113c(m, game)
      if (rc !== undefined) {
        rc.uberTristramBossesArmed = prevUberArmed
        pruneRoomControlKernelStateIfDefault113c(m, game)
      }
    }
    return { ok: false, portalUnitId: 0, x: 0, y: 0 }
  }

  const pSrcPortal = m.u32(ppOut) >>> 0
  let portalUnitId = 0
  let outX = spawnX
  let outY = spawnY
  if (pSrcPortal !== 0) {
    const pObjData = m.get(pSrcPortal, D2UnitStrc.pUnitData) >>> 0
    if (pObjData !== 0) {
      m.setU8((pObjData + 0x04) >>> 0, destLevel & 0xff)
    }
    portalUnitId = m.get(pSrcPortal, D2UnitStrc.dwUnitId) >>> 0
    outX = UNITS_GetX113c(m, pSrcPortal) | 0
    outY = UNITS_GetY113c(m, pSrcPortal) | 0
  }

  return { ok: true, portalUnitId, x: outX, y: outY }
}

// ============================================================================
// Wire S2C Packet Builders (Pure Byte Encoders)
// ============================================================================

/**
 * Builds staggered fireworks wave packets:
 * - wave 0: 17-byte `S2C 0x4D` `skillId = 301` (Siege Beast Stomp screen shake + dust)
 * - wave 1: 17-byte `S2C 0x4D` `skillId = 48` (Nova)
 * - wave 2: 17-byte `S2C 0x4D` `skillId = 44` (Frost Nova)
 * - wave 3: 16-byte `S2C 0x4C` `skillId = 121` (Fist of the Heavens targeting player)
 */
export function buildFireworksWavePacket113c(
  waveIdx: number,
  playerUnitId: number,
  x: number,
  y: number,
): Uint8Array {
  const uid = playerUnitId >>> 0
  if (waveIdx === 3) {
    const pkt = new Uint8Array(16)
    pkt[0] = 0x4c
    pkt[1] = UNIT_PLAYER
    writeU32LE(pkt, 2, uid)
    writeU16LE(pkt, 6, 121)
    pkt[8] = 1
    pkt[9] = UNIT_PLAYER
    writeU32LE(pkt, 10, uid)
    writeU16LE(pkt, 14, 0)
    return pkt
  }
  const skillId = waveIdx === 1 ? 48 : waveIdx === 2 ? 44 : 301
  const pkt = new Uint8Array(17)
  pkt[0] = 0x4d
  pkt[1] = UNIT_PLAYER
  writeU32LE(pkt, 2, uid)
  writeU32LE(pkt, 6, skillId)
  pkt[10] = 1
  writeU16LE(pkt, 11, x & 0xffff)
  writeU16LE(pkt, 13, y & 0xffff)
  writeU16LE(pkt, 15, 0)
  return pkt
}

/** 40-byte `S2C 0x5A` event `0x12` ("Diablo Walks the Earth", gold color `0x04`). */
export function buildDcloneWalksPacket0x5A_113c(): Uint8Array {
  const pkt = new Uint8Array(40)
  pkt[0] = 0x5a
  pkt[1] = 0x12
  pkt[2] = 0x04
  return pkt
}

/** 8-byte `S2C 0x2C` (`PlaySound`): `[0x2C, u8 unitType, u32 unitId LE, u16 soundCode LE]`. */
export function buildPlaySoundPacket0x2C_113c(
  unitType: number,
  unitId: number,
  soundCode: number,
): Uint8Array {
  const pkt = new Uint8Array(8)
  pkt[0] = 0x2c
  pkt[1] = unitType & 0xff
  writeU32LE(pkt, 2, unitId >>> 0)
  writeU16LE(pkt, 6, soundCode & 0xffff)
  return pkt
}
