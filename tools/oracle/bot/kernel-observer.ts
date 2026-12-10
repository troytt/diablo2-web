/**
 * Strict Read-Only Kernel State Observer for the Deterministic Headless Bot (`#2055`).
 *
 * PURITY GUARANTEE:
 * - Every function in this module operates exclusively through `ReadOnlyMemory113c`
 *   (`u8`, `u16`, `u32`, `get`) on ALREADY-ALLOCATED structs in `SparseMemory113c`, plus
 *   pure scalar getters on `LocalKernelD2gsAdapter113c` (`frame`, `currentAreaId`,
 *   `currentAct`, `difficulty`, `pGame`, `handle.getPlayerPtr()`).
 * - NEVER writes to `SparseMemory113c` (not even `pSmallScratch`).
 * - NEVER calls mutating bridge helpers (`getPlayerQuestDataBytes`,
 *   `getPlayerWaypointDataBytes`, `isAreaWaypointUnlocked`, `getPlayerOwnedItems`,
 *   `getGroundItems`).
 * - NEVER triggers lazy DRLG / room allocation (`DRLG_InitLevel`, `DUNGEON_AddRoomData`,
 *   `DUNGEON_FindRoomBySubtileCoords`, `DRLG_FindWarpTargetRoom`) or consumes RNG.
 * - NEVER invokes `hitD2CommonVa113c` / `hitD2GameVa113c` so bot observation cannot perturb
 *   VA-trace coverage instrumentation.
 * - ZERO `Math.random()`, ZERO `Date.now()`, ZERO `performance.now()`.
 */

import {
  D2ActStrc,
  D2ActiveRoomStrc,
  D2DrlgLevelStrc,
  D2DrlgStrc,
  D2DynamicPathStrc,
  D2GameStrc,
  D2InventoryStrc,
  D2ItemDataStrc,
  D2ItemsTxt,
  D2ItemsTxt_SIZE,
  D2MonStatsTxt,
  D2MonStatsTxt_SIZE,
  D2ObjectsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomExStrc,
  D2SkillListStrc,
  D2SkillStrc,
  D2SkillsTxt,
  D2StatListExStrc,
  D2StatListStrc,
  D2UnitStrc,
  type FieldLayout113c,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import {
  WAYPOINT_AREA_IDS_113C,
  type LocalKernelD2gsAdapter113c,
} from '../../../src/server/index.ts'

/** Compile-time read-only subset of `Memory113c` — forbids all write/alloc methods. */
export interface ReadOnlyMemory113c {
  u8(p: number): number
  u16(p: number): number
  u32(p: number): number
  get(base: number, f: FieldLayout113c, index?: number): number
}

/** Narrow read-only kernel view accepted by every observer function (satisfied by adapter view or test mocks). */
export interface ReadOnlyKernelView {
  readonly m: ReadOnlyMemory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly frame: number
  readonly act: 0 | 1 | 2 | 3 | 4
  readonly areaId: number
  readonly difficulty: 0 | 1 | 2
}

/**
 * Explicit whitelist of every 1.13c struct, global VA, and byte offset read by `kernel-observer.ts`.
 * Verified against `src/d2kern-113c/mem/layout.generated.ts`, `src/d2kern-113c/common/`, and
 * `src/d2kern-113c/tables/`. Any new kernel read MUST be added and verified here first.
 */
export const READ_ONLY_KERNEL_ACCESS_WHITELIST = {
  globals: {
    D2COMMON_SGPT_DATATABLES_VA: 0x6fde9e1c,
    D2COMMON_LEVEL_DEF_BIN_PTR_VA: 0x6fdf0b38,
    D2COMMON_ITEMS_TXT_COUNT_VA: 0x6fdefb94,
    D2COMMON_ITEMS_TXT_PTR_VA: 0x6fdefb98,
    D2COMMON_OBJECTS_TXT_PTR_VA: 0x6fdf0b94,
    D2COMMON_OBJECTS_TXT_COUNT_VA: 0x6fdf0b98,
    D2GAME_OBJ_OPERATE_TABLE_VA: 0x6fd27bb8,
    D2GAME_TICK_COUNT_VA: 0x6fd18d10,
  },
  sgptDataTables: {
    pMonStatsTxt: 0xa78,
    nMonStatsTxtRecordCount: 0xa80,
    nLevelsTxtRecordCount: 0xc5c,
  },
  D2GameStrc: {
    dwGameFrame: 0xa8,
    pAct: 0xbc,
    seedLo: 0xd0,
    seedHi: 0xd4,
    pTileList: 0x1b20,
  },
  D2ActStrc: {
    pRoom1: 0x10,
    pDrlg: 0x48,
  },
  D2DrlgStrc: {
    pWarp: 0x90,
    nBossTombLevel: 0x94,
    pLevel: 0x47c,
  },
  D2StaticPathStrc: {
    nPosX: 0x0c,
    nPosY: 0x10,
  },
  D2DrlgLevelStrc: {
    nDrlgType: 0x00,
    nRooms: 0x08,
    pFirstRoomEx: 0x10,
    nPosX: 0x1c,
    nPosY: 0x20,
    nWidth: 0x24,
    nHeight: 0x28,
    pNextLevel: 0x1ac,
    nLevelType: 0x1c0,
    nLevelId: 0x1d0,
  },
  D2RoomExStrc: {
    pTypeData: 0x20,
    pRoomNext: 0x24,
    dwFlags: 0x28,
    pRoom1: 0x30,
    nTileXPos: 0x34,
    nTileYPos: 0x38,
    nTileWidth: 0x3c,
    nTileHeight: 0x40,
    nType: 0x48,
    pRoomTiles: 0x4c,
    pLevel: 0x58,
    pPresetUnits: 0x5c,
  },
  D2DrlgPresetRoomStrc: {
    nLevelPrest: 0x00,
  },
  D2RoomTileStrc: {
    pTargetRoomEx: 0x00,
    pNext: 0x04,
    pLvlWarpTxt: 0x10,
  },
  D2PresetUnitStrc: {
    nMode: 0x00,
    nTxtFileNo: 0x04,
    nXpos: 0x08,
    pNext: 0x0c,
    nUnitType: 0x14,
    nYpos: 0x18,
  },
  D2ActiveRoomStrc: {
    pRoomTiles: 0x08,
    pRoomEx: 0x10,
    pCollisionGrid: 0x20,
    nSubtileX: 0x4c,
    nSubtileY: 0x50,
    nSubtileWidth: 0x54,
    nSubtileHeight: 0x58,
    nTileX: 0x5c,
    nTileY: 0x60,
    nTileWidth: 0x64,
    nTileHeight: 0x68,
    pUnitFirst: 0x74,
    pRoomNext: 0x7c,
  },
  D2RoomCollisionGridStrc: {
    nSubtileX: 0x00,
    nSubtileY: 0x04,
    nSubtileWidth: 0x08,
    nSubtileHeight: 0x0c,
    pMapStart: 0x20,
  },
  D2UnitStrc: {
    dwUnitType: 0x00,
    dwClassId: 0x04,
    dwUnitId: 0x0c,
    dwAnimMode: 0x10,
    pUnitData: 0x14,
    pPath: 0x2c,
    pStatListEx: 0x5c,
    pInventory: 0x60,
    dwInteractId: 0x64,
    dwInteractType: 0x68,
    bInteract: 0x6c,
    dwOwnerType: 0x9c,
    dwOwnerId: 0xa0,
    pSkills: 0xa8,
    pGameHashNext: 0xe4,
    pRoomUnitNext: 0xe8,
  },
  D2PlayerDataStrc: {
    pQuestData: 0x10,
    pWaypointData: 0x1c,
    dwLastWaypointOrPortalTick: 0x160,
  },
  D2ObjectDataStrc: {
    bPortalDestLevel: 0x04,
    nPortalFlags: 0x05,
  },
  D2MonsterDataStrc: {
    pAiGeneral: 0x28,
  },
  D2AiGeneralStrc: {
    bHasOwner: 0x28,
    dwOwnerId: 0x2c,
    dwOwnerType: 0x30,
  },
  D2ItemDataStrc: {
    dwQuality: 0x00,
    nBodyLoc: 0x44,
    nInvPage: 0x45,
    pNextItem: 0x64,
  },
  D2ObjectsTxt: {
    bIsDoor: 0x13a,
    nDoor: 0x13c,
    nSubClass: 0x167,
    bOperateFn: 0x1b3,
  },
  D2MonStatsTxt: {
    nBitField1: 0x0c,
    nBitField2: 0x0d,
    bAlign: 0x4c,
  },
  D2ItemsTxt: {
    dwCode: 0x80,
  },
} as const

/** Canonical 1.13c player ground walk collision mask (`COLLIDE_WALL|NOPLAYER|OBJECT|DOOR|NO_PATH`). */
export const PLAYER_MOVE_COLLIDE_MASK_113C = 0x1c09 as const
/** Door collision bit inside `D2RoomCollisionGridStrc.pMapStart` cells. */
export const COLLIDE_DOOR_BIT_113C = 0x0800 as const
/** Object collision bit inside `D2RoomCollisionGridStrc.pMapStart` cells. */
export const COLLIDE_OBJECT_BIT_113C = 0x0400 as const
/** Line-of-sight / missile barrier collision mask (`COLLIDE_DOOR | COLLIDE_MISSILE_BARRIER`). */
export const MISSILE_LOS_COLLIDE_MASK_113C = 0x0804 as const

/** Server cooldown constants (`D2Game:0x6FCF0D30` waypoint = 10s, `0x6FC8D0F0` portal = 5s). */
export const WAYPOINT_COOLDOWN_MS_113C = 0x2710 as const
export const PORTAL_COOLDOWN_MS_113C = 0x1388 as const

const INVENTORY_SIGNATURE_113C = 0x01020304
const STATLIST_FLAG_EXTENDED = 0x80000000
const STATLIST_FLAG_ALLIED = 0x00000200

const OBJ_OPERATE_VA_WAYPOINT = 0x6fc8cf90
const OBJ_OPERATE_VA_TOWN_OR_PERM_PORTAL = 0x6fc8d0f0
const OBJ_OPERATE_VA_COW_OR_SPECIAL_PORTAL = 0x6fc8bb60
const OBJ_OPERATE_VA_STAIR_WARP_OBJECT = 0x6fc8bcb0

/** Canonical 1.13c red / special portal object class IDs across Acts 1–5 (`Objects.txt`). */
const SPECIAL_PORTAL_OBJECT_CLASS_IDS: ReadonlySet<number> = new Set([
  59, // Town Portal
  60, // Permanent Red Portal (Tristram / Canyon / Cow / Anya)
  100, // Duriel's Lair opening (Act 2)
  298, // Arcane Sanctuary portal (Act 2 Palace Cellar L3 -> L74)
  342, // Red Portal to Act 4 (Durance L3 -> L103)
  563, // Worldstone Chamber portal (L131 -> L132)
  565, // Destruction's End portal (L132 -> L109)
  566, // Harrogath portal (L103 -> L109)
])

const STAT_STATPTS = 4
const STAT_NEWSKILLS = 5
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_LEVEL = 12
const STAT_GOLD = 14

const MONMODE_DEATH = 0
const MONMODE_DEAD = 12

const MAX_LIST_WALK = 4096

export interface ObservedPoint {
  readonly x: number
  readonly y: number
}

export interface ObservedLearnedSkill {
  readonly skillId: number
  readonly level: number
  readonly itemGuid: number
}

export interface ObservedPlayerState {
  readonly unitId: number
  readonly pUnit: number
  readonly x: number
  readonly y: number
  readonly areaId: number
  readonly act: 0 | 1 | 2 | 3 | 4
  readonly animMode: number
  readonly pRoom: number
  readonly hp: number
  readonly maxHp: number
  readonly mana: number
  readonly maxMana: number
  readonly stamina: number
  readonly maxStamina: number
  readonly level: number
  readonly statPoints: number
  readonly skillPoints: number
  readonly gold: number
  readonly leftSkillId: number
  readonly rightSkillId: number
  readonly learnedSkills: readonly ObservedLearnedSkill[]
  readonly isInteracting: boolean
  readonly interactType: number
  readonly interactUnitId: number
  readonly cursorItemUnitId: number
  readonly waypointCooldownRemainingMs: number
  readonly portalCooldownRemainingMs: number
}

export interface ObservedInventoryItem {
  readonly unitId: number
  readonly classId: number
  readonly code: string
  readonly animMode: number
  readonly quality: number
  readonly bodyLoc: number
  readonly invPage: number
  readonly gridX: number
  readonly gridY: number
  readonly isCursor: boolean
  readonly isBelt: boolean
  readonly isInventory: boolean
  readonly isEquipped: boolean
}

export interface ObservedMonster {
  readonly unitId: number
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly levelId: number
  readonly roomPtr: number
  readonly animMode: number
  readonly hp: number
  readonly maxHp: number
  readonly isDead: boolean
  readonly isNpc: boolean
  readonly isInteractable: boolean
  readonly isKillable: boolean
  readonly isFriendly: boolean
  readonly isHostile: boolean
}

export interface ObservedObject {
  readonly unitId: number
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly levelId: number
  readonly roomPtr: number
  readonly animMode: number
  readonly isDoor: boolean
  readonly isClosedDoor: boolean
  readonly doorOrientation: number
  readonly isWaypoint: boolean
  readonly isPortal: boolean
  readonly portalDestLevelId: number
  readonly isStairWarpObject: boolean
  readonly operateFn: number
  readonly subClass: number
}

export interface ObservedGroundItem {
  readonly unitId: number
  readonly classId: number
  readonly code: string
  readonly x: number
  readonly y: number
  readonly levelId: number
  readonly roomPtr: number
  readonly quality: number
  readonly animMode: number
}

export interface ObservedWarpTile {
  readonly unitId: number
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly levelId: number
  readonly roomPtr: number
  readonly destLevelId: number
}

export interface ObservedActiveUnits {
  readonly monsters: readonly ObservedMonster[]
  readonly npcs: readonly ObservedMonster[]
  readonly objects: readonly ObservedObject[]
  readonly groundItems: readonly ObservedGroundItem[]
  readonly warps: readonly ObservedWarpTile[]
}

export interface ObservedActiveRoom {
  readonly ptr: number
  readonly roomExPtr: number
  readonly levelId: number
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
  readonly tileX: number
  readonly tileY: number
  readonly tileW: number
  readonly tileH: number
  readonly collPtr: number
  readonly collSubX: number
  readonly collSubY: number
  readonly collSubW: number
  readonly collSubH: number
  readonly collMapStart: number
}

export interface ObservedActLevel {
  readonly levelId: number
  readonly drlgType: number
  readonly levelType: number
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
  readonly nRooms: number
  readonly isGenerated: boolean
}

export interface ObservedRoom2Warp {
  readonly warpId: number
  readonly destLevelId: number
}

export interface ObservedRoom2Preset {
  readonly unitType: number
  readonly classId: number
  readonly mode: number
  readonly x: number
  readonly y: number
}

export interface ObservedRoom2 {
  readonly roomExPtr: number
  readonly room1Ptr: number
  readonly levelId: number
  readonly roomType: number
  /** `LvlPrest.txt` `Def` ID when `roomType === 2` (`DRLGTYPE_PRESET`), else `null`. */
  readonly levelPresetId: number | null
  readonly flags: number
  readonly isPopulated: boolean
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
  readonly warps: readonly ObservedRoom2Warp[]
  readonly presets: readonly ObservedRoom2Preset[]
}

export interface LoadedCollisionWorld {
  readonly rooms: readonly ObservedActiveRoom[]
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
  getMask(x: number, y: number): number | null
  getLevelIdAt(x: number, y: number): number | null
  isWalkable(x: number, y: number, mask?: number): boolean
}

/** Extract a strictly read-only kernel view from `LocalKernelD2gsAdapter113c`. */
export function extractReadOnlyKernelView(adapter: LocalKernelD2gsAdapter113c): ReadOnlyKernelView {
  return {
    m: adapter.bridge.m,
    pGame: adapter.bridge.pGame >>> 0,
    pPlayer: adapter.handle.getPlayerPtr() >>> 0,
    frame: adapter.bridge.frame >>> 0,
    act: adapter.bridge.currentAct,
    areaId: adapter.bridge.currentAreaId | 0,
    difficulty: adapter.bridge.difficulty,
  }
}

function asView(source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView): ReadOnlyKernelView {
  if ('bridge' in source) {
    return extractReadOnlyKernelView(source)
  }
  return source
}

function isReadableU32(m: ReadOnlyMemory113c, addr: number): boolean {
  const a = addr >>> 0
  if (a === 0) return false
  try {
    m.u32(a)
    return true
  } catch {
    return false
  }
}

function readU32Safe(m: ReadOnlyMemory113c, addr: number): number {
  const a = addr >>> 0
  if (a === 0) return 0
  try {
    return m.u32(a) >>> 0
  } catch {
    return 0
  }
}

function readU16Safe(m: ReadOnlyMemory113c, addr: number): number {
  const a = addr >>> 0
  if (a === 0) return 0
  try {
    return m.u16(a) & 0xffff
  } catch {
    return 0
  }
}

function readU8Safe(m: ReadOnlyMemory113c, addr: number): number {
  const a = addr >>> 0
  if (a === 0) return 0
  try {
    return m.u8(a) & 0xff
  } catch {
    return 0
  }
}

/** Pure read of `D2GameStrc.{seedLo, seedHi}` (`+0xD0`, `+0xD4`) for purity verification. */
export function readGameRngSeeds(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): { readonly seedLo: number; readonly seedHi: number } {
  const v = asView(source)
  if (v.pGame === 0) return { seedLo: 0, seedHi: 0 }
  return {
    seedLo: v.m.get(v.pGame, D2GameStrc.seedLo) >>> 0,
    seedHi: v.m.get(v.pGame, D2GameStrc.seedHi) >>> 0,
  }
}

/** Pure read of unit `(x, y)` directly from `pUnit->pPath` (mirrors `UNITS_GetX/Y` with zero VA hits). */
export function readUnitPos(m: ReadOnlyMemory113c, pUnit: number): ObservedPoint {
  const u = pUnit >>> 0
  if (u === 0) return { x: 0, y: 0 }
  const unitType = m.get(u, D2UnitStrc.dwUnitType) >>> 0
  const pPath = m.get(u, D2UnitStrc.pPath) >>> 0
  if (pPath === 0) return { x: 0, y: 0 }
  if (unitType === 2 || unitType === 4 || unitType === 5) {
    return {
      x: m.u32((pPath + 0x0c) >>> 0) | 0,
      y: m.u32((pPath + 0x10) >>> 0) | 0,
    }
  }
  return {
    x: m.get(pPath, D2DynamicPathStrc.wPosX) & 0xffff,
    y: m.get(pPath, D2DynamicPathStrc.wPosY) & 0xffff,
  }
}

/** Pure read of unit's active `D2ActiveRoomStrc*` from `pUnit->pPath`. */
export function readUnitRoomPtr(m: ReadOnlyMemory113c, pUnit: number): number {
  const u = pUnit >>> 0
  if (u === 0) return 0
  const unitType = m.get(u, D2UnitStrc.dwUnitType) >>> 0
  const pPath = m.get(u, D2UnitStrc.pPath) >>> 0
  if (pPath === 0) return 0
  if (unitType === 2 || unitType === 4 || unitType === 5) {
    return m.u32(pPath) >>> 0
  }
  return m.get(pPath, D2DynamicPathStrc.pRoom) >>> 0
}

/** Pure read of `pRoom->pRoomEx (+0x10) -> pLevel (+0x58) -> nLevelId (+0x1D0)`. */
export function readRoomLevelId(m: ReadOnlyMemory113c, pRoom: number): number {
  const r = pRoom >>> 0
  if (r === 0) return 0
  const pRoomEx = m.get(r, D2ActiveRoomStrc.pRoomEx) >>> 0
  if (pRoomEx === 0) return 0
  const pLevel = m.get(pRoomEx, D2RoomExStrc.pLevel) >>> 0
  if (pLevel === 0) return 0
  return m.get(pLevel, D2DrlgLevelStrc.nLevelId) | 0
}

/**
 * Pure binary-search stat lookup on `D2UnitStrc.pStatListEx` (`D2Common:0x6FD882B0` layout)
 * with zero writes and zero VA hits.
 */
export function readUnitStat(
  m: ReadOnlyMemory113c,
  pUnit: number,
  statId: number,
  layer = 0,
  baseOnly = false,
): number {
  const u = pUnit >>> 0
  if (u === 0 || statId < 0) return 0
  const pList = m.get(u, D2UnitStrc.pStatListEx) >>> 0
  if (pList === 0) return 0
  const flags = m.get(pList, D2StatListStrc.dwFlags) >>> 0
  const pHdr =
    !baseOnly && (flags & STATLIST_FLAG_EXTENDED) !== 0
      ? (pList + D2StatListExStrc.pFullStat.off) >>> 0
      : (pList + D2StatListStrc.pStat.off) >>> 0
  const count = (m.u16((pHdr + 4) >>> 0) << 16) >> 16
  if (count <= 0) return 0
  const pStat = m.u32(pHdr) >>> 0
  if (pStat === 0) return 0
  const targetKey = (((statId & 0xffff) << 16) | (layer & 0xffff)) | 0
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const curKey = m.u32((pStat + mid * 8) >>> 0) | 0
    if (curKey < targetKey) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  if (lo < count && (m.u32((pStat + lo * 8) >>> 0) | 0) === targetKey) {
    return m.u32((pStat + lo * 8 + 4) >>> 0) | 0
  }
  return 0
}

function readMonStatsFlags(
  m: ReadOnlyMemory113c,
  classId: number,
): {
  readonly isNpc: boolean
  readonly isInteractable: boolean
  readonly inTown: boolean
  readonly isKillable: boolean
  readonly align: number
} {
  const cid = classId | 0
  if (cid < 0) {
    return { isNpc: false, isInteractable: false, inTown: false, isKillable: false, align: 2 }
  }
  const sgpt = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_SGPT_DATATABLES_VA)
  if (sgpt === 0) {
    return { isNpc: false, isInteractable: false, inTown: false, isKillable: false, align: 2 }
  }
  const count = m.u32((sgpt + READ_ONLY_KERNEL_ACCESS_WHITELIST.sgptDataTables.nMonStatsTxtRecordCount) >>> 0) | 0
  if (cid >= count) {
    return { isNpc: false, isInteractable: false, inTown: false, isKillable: false, align: 2 }
  }
  const pBase = m.u32((sgpt + READ_ONLY_KERNEL_ACCESS_WHITELIST.sgptDataTables.pMonStatsTxt) >>> 0) >>> 0
  if (pBase === 0) {
    return { isNpc: false, isInteractable: false, inTown: false, isKillable: false, align: 2 }
  }
  const pRec = (pBase + Math.imul(cid, D2MonStatsTxt_SIZE)) >>> 0
  const bf2 = m.get(pRec, D2MonStatsTxt.nBitField2) & 0xff
  const align = m.get(pRec, D2MonStatsTxt.bAlign) & 0xff
  return {
    isNpc: (bf2 & 0x01) !== 0,
    isInteractable: (bf2 & 0x02) !== 0,
    inTown: (bf2 & 0x04) !== 0,
    isKillable: (bf2 & 0x80) !== 0,
    align,
  }
}

function readObjectTxtInfo(
  m: ReadOnlyMemory113c,
  classId: number,
): {
  readonly isDoor: boolean
  readonly doorOrientation: number
  readonly subClass: number
  readonly operateFn: number
  readonly operateFnVa: number
  readonly isWaypoint: boolean
  readonly isPortal: boolean
  readonly isStairWarpObject: boolean
} {
  const cid = classId | 0
  const pObjs = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_OBJECTS_TXT_PTR_VA)
  const nObjs = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_OBJECTS_TXT_COUNT_VA) | 0
  if (cid < 0 || pObjs === 0 || cid >= nObjs) {
    return {
      isDoor: false,
      doorOrientation: 0,
      subClass: 0,
      operateFn: 0,
      operateFnVa: 0,
      isWaypoint: false,
      isPortal: false,
      isStairWarpObject: false,
    }
  }
  const recVa = (pObjs + Math.imul(cid, D2ObjectsTxt_SIZE)) >>> 0
  const isDoor = m.u8((recVa + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ObjectsTxt.bIsDoor) >>> 0) !== 0
  const doorOrientation = m.u8((recVa + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ObjectsTxt.nDoor) >>> 0)
  const subClass = m.u8((recVa + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ObjectsTxt.nSubClass) >>> 0)
  const operateFn = m.u8((recVa + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ObjectsTxt.bOperateFn) >>> 0)
  const operateFnVa =
    operateFn < 101
      ? readU32Safe(m, (READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2GAME_OBJ_OPERATE_TABLE_VA + operateFn * 4) >>> 0)
      : 0
  const isWaypoint =
    (operateFn === 23 && (subClass & 0x40) !== 0) || operateFnVa === OBJ_OPERATE_VA_WAYPOINT
  const isPortal =
    operateFnVa === OBJ_OPERATE_VA_TOWN_OR_PERM_PORTAL ||
    operateFnVa === OBJ_OPERATE_VA_COW_OR_SPECIAL_PORTAL ||
    SPECIAL_PORTAL_OBJECT_CLASS_IDS.has(cid)
  const isStairWarpObject = operateFnVa === OBJ_OPERATE_VA_STAIR_WARP_OBJECT
  return {
    isDoor,
    doorOrientation,
    subClass,
    operateFn,
    operateFnVa,
    isWaypoint,
    isPortal,
    isStairWarpObject,
  }
}

/** Pure read of an item's 3-4 char ASCII code from hydrated `D2ItemsTxt` (`0x6FDEFB98`). */
export function readItemCode(m: ReadOnlyMemory113c, classId: number): string {
  const cid = classId | 0
  const pBase = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_ITEMS_TXT_PTR_VA)
  const nCount = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_ITEMS_TXT_COUNT_VA) | 0
  if (cid < 0 || pBase === 0 || cid >= nCount) return ''
  const pRec = (pBase + Math.imul(cid, D2ItemsTxt_SIZE)) >>> 0
  const dwCode = m.get(pRec, D2ItemsTxt.dwCode) >>> 0
  let s = ''
  for (let i = 0; i < 4; i++) {
    const ch = (dwCode >>> (i * 8)) & 0xff
    if (ch === 0 || ch === 0x20) continue
    s += String.fromCharCode(ch)
  }
  return s
}

function readSkillIdFromPtr(m: ReadOnlyMemory113c, pSkill: number): number {
  const s = pSkill >>> 0
  if (s === 0) return 0
  const pTxt = m.get(s, D2SkillStrc.pSkillsTxt) >>> 0
  if (pTxt === 0) return 0
  return m.get(pTxt, D2SkillsTxt.wSkillId) & 0xffff
}

/** Pure read of the live player state, skills, interaction status, and waypoint/portal cooldowns. */
export function readPlayerState(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): ObservedPlayerState {
  const v = asView(source)
  const m = v.m
  const pPlayer = v.pPlayer >>> 0
  if (pPlayer === 0) {
    throw new Error('kernel-observer: pPlayer is NULL')
  }

  const unitId = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
  const pos = readUnitPos(m, pPlayer)
  const pRoom = readUnitRoomPtr(m, pPlayer)
  const roomLevel = readRoomLevelId(m, pRoom)
  const areaId = roomLevel > 0 ? roomLevel : v.areaId
  const animMode = m.get(pPlayer, D2UnitStrc.dwAnimMode) >>> 0

  const hp = readUnitStat(m, pPlayer, STAT_HITPOINTS, 0) >> 8
  const maxHp = readUnitStat(m, pPlayer, STAT_MAXHP, 0) >> 8
  const mana = readUnitStat(m, pPlayer, STAT_MANA, 0) >> 8
  const maxMana = readUnitStat(m, pPlayer, STAT_MAXMANA, 0) >> 8
  const stamina = readUnitStat(m, pPlayer, STAT_STAMINA, 0) >> 8
  const maxStamina = readUnitStat(m, pPlayer, STAT_MAXSTAMINA, 0) >> 8
  const level = readUnitStat(m, pPlayer, STAT_LEVEL, 0)
  const statPoints = readUnitStat(m, pPlayer, STAT_STATPTS, 0)
  const skillPoints = readUnitStat(m, pPlayer, STAT_NEWSKILLS, 0)
  const gold = readUnitStat(m, pPlayer, STAT_GOLD, 0)

  const pSkills = m.get(pPlayer, D2UnitStrc.pSkills) >>> 0
  let leftSkillId = 0
  let rightSkillId = 0
  const learnedSkills: ObservedLearnedSkill[] = []
  if (pSkills !== 0) {
    leftSkillId = readSkillIdFromPtr(m, m.get(pSkills, D2SkillListStrc.pLeftSkill))
    rightSkillId = readSkillIdFromPtr(m, m.get(pSkills, D2SkillListStrc.pRightSkill))
    let pCur = m.get(pSkills, D2SkillListStrc.pFirstSkill) >>> 0
    let guard = 0
    while (pCur !== 0 && guard++ < 512) {
      const skillId = readSkillIdFromPtr(m, pCur)
      const skillLevel = m.get(pCur, D2SkillStrc.nSkillLevel) | 0
      const itemGuid = m.get(pCur, D2SkillStrc.nOwnerItemGuid) >>> 0
      if (skillLevel > 0) {
        learnedSkills.push({ skillId, level: skillLevel, itemGuid })
      }
      pCur = m.get(pCur, D2SkillStrc.pNextSkill) >>> 0
    }
    learnedSkills.sort((a, b) => a.skillId - b.skillId || a.itemGuid - b.itemGuid)
  }

  const isInteracting = m.u8((pPlayer + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2UnitStrc.bInteract) >>> 0) !== 0
  const interactType = m.u32((pPlayer + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2UnitStrc.dwInteractType) >>> 0) >>> 0
  const interactUnitId = m.u32((pPlayer + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2UnitStrc.dwInteractId) >>> 0) >>> 0

  let cursorItemUnitId = 0
  const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  if (pInv !== 0 && m.get(pInv, D2InventoryStrc.dwSignature) === INVENTORY_SIGNATURE_113C) {
    const pCursor = m.get(pInv, D2InventoryStrc.pCursorItem) >>> 0
    if (pCursor !== 0) {
      cursorItemUnitId = m.get(pCursor, D2UnitStrc.dwUnitId) >>> 0
    }
  }

  let waypointCooldownRemainingMs = 0
  let portalCooldownRemainingMs = 0
  const pPlayerData = m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
  if (
    pPlayerData !== 0 &&
    isReadableU32(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2GAME_TICK_COUNT_VA)
  ) {
    const dwCurTick = m.u32(READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2GAME_TICK_COUNT_VA) >>> 0
    const dwLastTick = readU32Safe(
      m,
      (pPlayerData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PlayerDataStrc.dwLastWaypointOrPortalTick) >>> 0,
    )
    const wpEnd = (dwLastTick + WAYPOINT_COOLDOWN_MS_113C) >>> 0
    if (wpEnd > dwCurTick) {
      waypointCooldownRemainingMs = (wpEnd - dwCurTick) >>> 0
    }
    const portalEnd = (dwLastTick + PORTAL_COOLDOWN_MS_113C) >>> 0
    if (portalEnd > dwCurTick) {
      portalCooldownRemainingMs = (portalEnd - dwCurTick) >>> 0
    }
  }

  return {
    unitId,
    pUnit: pPlayer,
    x: pos.x,
    y: pos.y,
    areaId,
    act: v.act,
    animMode,
    pRoom,
    hp,
    maxHp,
    mana,
    maxMana,
    stamina,
    maxStamina,
    level,
    statPoints,
    skillPoints,
    gold,
    leftSkillId,
    rightSkillId,
    learnedSkills,
    isInteracting,
    interactType,
    interactUnitId,
    cursorItemUnitId,
    waypointCooldownRemainingMs,
    portalCooldownRemainingMs,
  }
}

/**
 * Pure read of one 16-bit quest word (`0..47`) from `pPlayerData->pQuestData[difficulty]->pBuffer`
 * (`D2BitBufferStrc`, verified in `src/d2kern-113c/common/quest-record.ts:121`).
 */
export function readPlayerQuestWord(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  questWordIndex: number,
  difficulty?: 0 | 1 | 2,
): number {
  if (!Number.isInteger(questWordIndex) || questWordIndex < 0 || questWordIndex >= 48) {
    throw new RangeError(`questWordIndex must be 0..47, got ${String(questWordIndex)}`)
  }
  const v = asView(source)
  const diff = difficulty !== undefined ? difficulty : v.difficulty
  const pPlayerData = v.m.get(v.pPlayer, D2UnitStrc.pUnitData) >>> 0
  if (pPlayerData === 0) return 0
  const pQuestRec = readU32Safe(
    v.m,
    (pPlayerData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PlayerDataStrc.pQuestData + diff * 4) >>> 0,
  )
  if (pQuestRec === 0) return 0
  const pBitBuf = readU32Safe(v.m, pQuestRec)
  if (pBitBuf === 0) return 0
  return readU16Safe(v.m, (pBitBuf + questWordIndex * 2) >>> 0)
}

/** Pure read of all 48 uint16 quest words for `difficulty`. */
export function readAllPlayerQuestWords(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  difficulty?: 0 | 1 | 2,
): readonly number[] {
  const out: number[] = []
  for (let w = 0; w < 48; w++) {
    out.push(readPlayerQuestWord(source, w, difficulty))
  }
  return out
}

/**
 * Pure read of whether `areaId`'s waypoint bit is set in `pPlayerData->pWaypointData[difficulty]`
 * (`pWpData + 2 + (wpIdx >> 3)`, verified in `src/d2kern-113c/common/waypoint.ts:171,184`).
 */
export function isPlayerWaypointUnlocked(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  areaId: number,
  difficulty?: 0 | 1 | 2,
): boolean {
  const wpIdx = WAYPOINT_AREA_IDS_113C.indexOf(areaId | 0)
  if (wpIdx < 0) return false
  const v = asView(source)
  const diff = difficulty !== undefined ? difficulty : v.difficulty
  const pPlayerData = v.m.get(v.pPlayer, D2UnitStrc.pUnitData) >>> 0
  if (pPlayerData === 0) return false
  const pWpData = readU32Safe(
    v.m,
    (pPlayerData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PlayerDataStrc.pWaypointData + diff * 4) >>> 0,
  )
  if (pWpData === 0) return false
  const b = readU8Safe(v.m, (pWpData + 2 + (wpIdx >> 3)) >>> 0)
  return (b & (1 << (wpIdx & 7))) !== 0
}

/** Pure read of all unlocked waypoint area IDs in `WAYPOINT_AREA_IDS_113C` order. */
export function readUnlockedWaypointAreaIds(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  difficulty?: 0 | 1 | 2,
): readonly number[] {
  const unlocked: number[] = []
  for (let i = 0; i < WAYPOINT_AREA_IDS_113C.length; i++) {
    const areaId = WAYPOINT_AREA_IDS_113C[i]!
    if (isPlayerWaypointUnlocked(source, areaId, difficulty)) {
      unlocked.push(areaId)
    }
  }
  return unlocked
}

/**
 * Pure read-only walk of the player's `D2InventoryStrc` (`pFirstItem` + `pCursorItem`).
 * Never invokes `ITEMS_SerializeItemToBuffer113c` or writes to scratch memory.
 */
export function readPlayerInventoryItems(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): readonly ObservedInventoryItem[] {
  const v = asView(source)
  const m = v.m
  const pInv = m.get(v.pPlayer, D2UnitStrc.pInventory) >>> 0
  if (pInv === 0 || m.get(pInv, D2InventoryStrc.dwSignature) !== INVENTORY_SIGNATURE_113C) {
    return []
  }

  const out: ObservedInventoryItem[] = []
  const seen = new Set<number>()
  const pCursor = m.get(pInv, D2InventoryStrc.pCursorItem) >>> 0

  const inspectItem = (pItem: number, isCursorItem: boolean): void => {
    const ptr = pItem >>> 0
    if (ptr === 0 || seen.has(ptr)) return
    seen.add(ptr)
    if (m.get(ptr, D2UnitStrc.dwUnitType) !== 4) return
    const unitId = m.get(ptr, D2UnitStrc.dwUnitId) >>> 0
    const classId = m.get(ptr, D2UnitStrc.dwClassId) >>> 0
    const animMode = m.get(ptr, D2UnitStrc.dwAnimMode) >>> 0
    const pItemData = m.get(ptr, D2UnitStrc.pUnitData) >>> 0
    const quality = pItemData !== 0 ? (m.get(pItemData, D2ItemDataStrc.dwQuality) >>> 0) : 0
    const bodyLoc = pItemData !== 0 ? (m.get(pItemData, D2ItemDataStrc.nBodyLoc) & 0xff) : 0
    const invPage = pItemData !== 0 ? (m.get(pItemData, D2ItemDataStrc.nInvPage) & 0xff) : 0xff
    const gridPos = readUnitPos(m, ptr)
    const code = readItemCode(m, classId)
    const isCursor = isCursorItem || animMode === 4
    const isBelt = !isCursor && animMode === 2
    const isEquipped = !isCursor && animMode === 1
    const isInventory = !isCursor && animMode === 0 && invPage === 0
    out.push({
      unitId,
      classId,
      code,
      animMode,
      quality,
      bodyLoc,
      invPage,
      gridX: gridPos.x,
      gridY: gridPos.y,
      isCursor,
      isBelt,
      isInventory,
      isEquipped,
    })
  }

  let pCur = m.get(pInv, D2InventoryStrc.pFirstItem) >>> 0
  let guard = 0
  while (pCur !== 0 && guard++ < 512) {
    inspectItem(pCur, pCur === pCursor)
    const pItemData = m.get(pCur, D2UnitStrc.pUnitData) >>> 0
    if (pItemData === 0) break
    pCur = readU32Safe(
      m,
      (pItemData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ItemDataStrc.pNextItem) >>> 0,
    )
  }
  if (pCursor !== 0) {
    inspectItem(pCursor, true)
  }

  out.sort((a, b) => a.unitId - b.unitId)
  return out
}

function getActiveActPtr(v: ReadOnlyKernelView, actOverride?: 0 | 1 | 2 | 3 | 4): number {
  const actIdx = actOverride !== undefined ? actOverride : v.act
  if (v.pGame === 0) return 0
  return v.m.get(v.pGame, D2GameStrc.pAct, actIdx) >>> 0
}

/**
 * Pure walk of all active `D2ActiveRoomStrc` (`Room1`) nodes in `pGame->pAct[act]->pRoom1`
 * chained via `D2ActiveRoomStrc.pRoomNext (+0x7C)`. Deterministically sorted.
 */
export function readActiveRooms(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  actOverride?: 0 | 1 | 2 | 3 | 4,
): readonly ObservedActiveRoom[] {
  const v = asView(source)
  const m = v.m
  const pAct = getActiveActPtr(v, actOverride)
  if (pAct === 0) return []

  const rooms: ObservedActiveRoom[] = []
  const seen = new Set<number>()
  let pRoom = m.get(pAct, D2ActStrc.pRoom1) >>> 0
  let guard = 0
  while (pRoom !== 0 && !seen.has(pRoom) && guard++ < MAX_LIST_WALK) {
    seen.add(pRoom)
    const roomExPtr = m.get(pRoom, D2ActiveRoomStrc.pRoomEx) >>> 0
    const levelId = readRoomLevelId(m, pRoom)
    const subX = m.get(pRoom, D2ActiveRoomStrc.nSubtileX) | 0
    const subY = m.get(pRoom, D2ActiveRoomStrc.nSubtileY) | 0
    const subW = m.get(pRoom, D2ActiveRoomStrc.nSubtileWidth) | 0
    const subH = m.get(pRoom, D2ActiveRoomStrc.nSubtileHeight) | 0
    const tileX = m.get(pRoom, D2ActiveRoomStrc.nTileX) | 0
    const tileY = m.get(pRoom, D2ActiveRoomStrc.nTileY) | 0
    const tileW = m.get(pRoom, D2ActiveRoomStrc.nTileWidth) | 0
    const tileH = m.get(pRoom, D2ActiveRoomStrc.nTileHeight) | 0
    const collPtr = m.get(pRoom, D2ActiveRoomStrc.pCollisionGrid) >>> 0
    let collSubX = subX
    let collSubY = subY
    let collSubW = 0
    let collSubH = 0
    let collMapStart = 0
    if (collPtr !== 0) {
      collSubX = m.get(collPtr, D2RoomCollisionGridStrc.nSubtileX) | 0
      collSubY = m.get(collPtr, D2RoomCollisionGridStrc.nSubtileY) | 0
      collSubW = m.get(collPtr, D2RoomCollisionGridStrc.nSubtileWidth) | 0
      collSubH = m.get(collPtr, D2RoomCollisionGridStrc.nSubtileHeight) | 0
      collMapStart = m.get(collPtr, D2RoomCollisionGridStrc.pMapStart) >>> 0
    }
    rooms.push({
      ptr: pRoom,
      roomExPtr,
      levelId,
      subX,
      subY,
      subW,
      subH,
      tileX,
      tileY,
      tileW,
      tileH,
      collPtr,
      collSubX,
      collSubY,
      collSubW,
      collSubH,
      collMapStart,
    })
    pRoom = m.get(pRoom, D2ActiveRoomStrc.pRoomNext) >>> 0
  }

  rooms.sort(
    (a, b) =>
      a.levelId - b.levelId || a.subY - b.subY || a.subX - b.subX || a.ptr - b.ptr,
  )
  return rooms
}

/**
 * Pure read-only collision world view over all loaded `Room1` collision grids in the active act.
 * Copies no large arrays upfront — queries each room's `pCollisionGrid->pMapStart` directly via
 * `m.u16` with a deterministic room lookup.
 */
export function readLoadedCollisionGrid(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): LoadedCollisionWorld {
  const v = asView(source)
  const m = v.m
  const rooms = readActiveRooms(v)
  let minX = Number.MAX_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER

  const validRooms: ObservedActiveRoom[] = []
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (r.collMapStart === 0 || r.collSubW <= 0 || r.collSubH <= 0) continue
    validRooms.push(r)
    if (r.collSubX < minX) minX = r.collSubX
    if (r.collSubY < minY) minY = r.collSubY
    const rx2 = r.collSubX + r.collSubW - 1
    const ry2 = r.collSubY + r.collSubH - 1
    if (rx2 > maxX) maxX = rx2
    if (ry2 > maxY) maxY = ry2
  }
  if (validRooms.length === 0) {
    minX = 0
    minY = 0
    maxX = 0
    maxY = 0
  }

  const findRoomAt = (x: number, y: number): ObservedActiveRoom | null => {
    const ix = x | 0
    const iy = y | 0
    for (let i = 0; i < validRooms.length; i++) {
      const r = validRooms[i]!
      if (
        ix >= r.collSubX &&
        iy >= r.collSubY &&
        ix < r.collSubX + r.collSubW &&
        iy < r.collSubY + r.collSubH
      ) {
        return r
      }
    }
    return null
  }

  const getMask = (x: number, y: number): number | null => {
    const r = findRoomAt(x, y)
    if (r === null) return null
    const lx = (x | 0) - r.collSubX
    const ly = (y | 0) - r.collSubY
    const idx = ly * r.collSubW + lx
    return m.u16((r.collMapStart + idx * 2) >>> 0) & 0xffff
  }

  const getLevelIdAt = (x: number, y: number): number | null => {
    const r = findRoomAt(x, y)
    return r !== null ? r.levelId : null
  }

  const isWalkable = (x: number, y: number, mask: number = PLAYER_MOVE_COLLIDE_MASK_113C): boolean => {
    const cell = getMask(x, y)
    if (cell === null) return false
    return (cell & mask) === 0
  }

  return {
    rooms: validRooms,
    minX,
    minY,
    maxX,
    maxY,
    getMask,
    getLevelIdAt,
    isWalkable,
  }
}

/**
 * Purely resolve a `UNIT_TILE` (`dwUnitType === 5`) warp's destination level ID from
 * `pRoom->pRoomEx->pRoomTiles (+0x4C)` matching `m.u32(pLvlWarpTxt) === tileClassId`.
 */
function resolveWarpDestLevelId(
  m: ReadOnlyMemory113c,
  pRoom: number,
  tileClassId: number,
): number {
  const r = pRoom >>> 0
  if (r === 0) return 0
  const pRoomEx = m.get(r, D2ActiveRoomStrc.pRoomEx) >>> 0
  if (pRoomEx === 0) return 0
  let pTile = readU32Safe(m, (pRoomEx + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomExStrc.pRoomTiles) >>> 0)
  let guard = 0
  while (pTile !== 0 && guard++ < 64) {
    const pLvlWarpTxt = readU32Safe(
      m,
      (pTile + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomTileStrc.pLvlWarpTxt) >>> 0,
    )
    if (pLvlWarpTxt !== 0 && (readU32Safe(m, pLvlWarpTxt) | 0) === (tileClassId | 0)) {
      const pTargetRx = readU32Safe(m, pTile)
      if (pTargetRx === 0) return 0
      const pTargetLvl = m.get(pTargetRx, D2RoomExStrc.pLevel) >>> 0
      return pTargetLvl !== 0 ? (m.get(pTargetLvl, D2DrlgLevelStrc.nLevelId) | 0) : 0
    }
    pTile = readU32Safe(
      m,
      (pTile + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomTileStrc.pNext) >>> 0,
    )
  }
  return 0
}

/**
 * Pure walk of every live monster, NPC, object, ground item, and `UNIT_TILE` warp across all
 * active `Room1`s in the current act (plus `pGame->pTileList (+0x1B20)` for `UNIT_TILE`).
 * Every returned array is deterministically sorted by `(unitId, y, x)`.
 */
export function readActiveUnits(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): ObservedActiveUnits {
  const v = asView(source)
  const m = v.m
  const rooms = readActiveRooms(v)

  const monsters: ObservedMonster[] = []
  const npcs: ObservedMonster[] = []
  const objects: ObservedObject[] = []
  const groundItems: ObservedGroundItem[] = []
  const warps: ObservedWarpTile[] = []

  const seenMonsters = new Set<number>()
  const seenObjects = new Set<number>()
  const seenItems = new Set<number>()
  const seenWarps = new Set<number>()

  const inspectUnit = (pUnit: number, fallbackRoomPtr: number, fallbackLevelId: number): void => {
    const u = pUnit >>> 0
    if (u === 0) return
    const unitType = m.get(u, D2UnitStrc.dwUnitType) >>> 0
    const unitId = m.get(u, D2UnitStrc.dwUnitId) >>> 0
    const classId = m.get(u, D2UnitStrc.dwClassId) >>> 0
    const animMode = m.get(u, D2UnitStrc.dwAnimMode) >>> 0
    const pos = readUnitPos(m, u)
    const unitRoomPtr = readUnitRoomPtr(m, u) || fallbackRoomPtr
    const levelId = readRoomLevelId(m, unitRoomPtr) || fallbackLevelId

    if (unitType === 1) {
      if (seenMonsters.has(unitId)) return
      seenMonsters.add(unitId)
      const ms = readMonStatsFlags(m, classId)
      const hp = readUnitStat(m, u, STAT_HITPOINTS, 0) >> 8
      const maxHp = readUnitStat(m, u, STAT_MAXHP, 0) >> 8
      const isDead = animMode === MONMODE_DEATH || animMode === MONMODE_DEAD
      const pStatListEx = m.get(u, D2UnitStrc.pStatListEx) >>> 0
      const statFlags = pStatListEx !== 0 ? (m.get(pStatListEx, D2StatListStrc.dwFlags) >>> 0) : 0
      // Pet/summon/hireling ownership lives in `pMonsterData->pAiGeneral` (`D2Game:0x6FC40D50`
      // `AIGENERAL_GetOwnerData`), NOT `D2UnitStrc.dwOwnerType/dwOwnerId` (which `UNITS_SetOwner`
      // overwrites with the last attacker whenever a monster takes damage!).
      const pMonData = m.get(u, D2UnitStrc.pUnitData) >>> 0
      const pAiGen =
        pMonData !== 0
          ? readU32Safe(
              m,
              (pMonData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2MonsterDataStrc.pAiGeneral) >>> 0,
            )
          : 0
      const aiHasOwner =
        pAiGen !== 0 &&
        readU32Safe(
          m,
          (pAiGen + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2AiGeneralStrc.bHasOwner) >>> 0,
        ) !== 0
      const aiOwnerId = aiHasOwner
        ? readU32Safe(
            m,
            (pAiGen + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2AiGeneralStrc.dwOwnerId) >>> 0,
          )
        : 0xffffffff
      const aiOwnerType = aiHasOwner
        ? readU32Safe(
            m,
            (pAiGen + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2AiGeneralStrc.dwOwnerType) >>> 0,
          )
        : 0xffffffff
      const isPlayerOwned =
        aiHasOwner && aiOwnerType === 0 && aiOwnerId !== 0 && aiOwnerId !== 0xffffffff
      const isFriendly =
        ms.isNpc || ms.align === 1 || (statFlags & STATLIST_FLAG_ALLIED) !== 0 || isPlayerOwned
      const isHostile = !isDead && !isFriendly && ms.isKillable && ms.align === 0 && hp > 0
      const rec: ObservedMonster = {
        unitId,
        classId,
        x: pos.x,
        y: pos.y,
        levelId,
        roomPtr: unitRoomPtr,
        animMode,
        hp,
        maxHp,
        isDead,
        isNpc: ms.isNpc,
        isInteractable: ms.isInteractable,
        isKillable: ms.isKillable,
        isFriendly,
        isHostile,
      }
      monsters.push(rec)
      if (ms.isNpc && !isDead) {
        npcs.push(rec)
      }
    } else if (unitType === 2) {
      if (seenObjects.has(unitId)) return
      seenObjects.add(unitId)
      const objInfo = readObjectTxtInfo(m, classId)
      const pObjData = m.get(u, D2UnitStrc.pUnitData) >>> 0
      const portalDestLevelId =
        objInfo.isPortal && pObjData !== 0
          ? readU8Safe(m, (pObjData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ObjectDataStrc.bPortalDestLevel) >>> 0)
          : 0
      objects.push({
        unitId,
        classId,
        x: pos.x,
        y: pos.y,
        levelId,
        roomPtr: unitRoomPtr,
        animMode,
        isDoor: objInfo.isDoor,
        isClosedDoor: objInfo.isDoor && animMode === 0,
        doorOrientation: objInfo.doorOrientation,
        isWaypoint: objInfo.isWaypoint,
        isPortal: objInfo.isPortal,
        portalDestLevelId,
        isStairWarpObject: objInfo.isStairWarpObject,
        operateFn: objInfo.operateFn,
        subClass: objInfo.subClass,
      })
    } else if (unitType === 4) {
      if (animMode !== 3 || seenItems.has(unitId)) return
      seenItems.add(unitId)
      const pItemData = m.get(u, D2UnitStrc.pUnitData) >>> 0
      const quality = pItemData !== 0 ? (m.get(pItemData, D2ItemDataStrc.dwQuality) >>> 0) : 0
      groundItems.push({
        unitId,
        classId,
        code: readItemCode(m, classId),
        x: pos.x,
        y: pos.y,
        levelId,
        roomPtr: unitRoomPtr,
        quality,
        animMode,
      })
    } else if (unitType === 5) {
      if (seenWarps.has(unitId)) return
      seenWarps.add(unitId)
      const destLevelId = resolveWarpDestLevelId(m, unitRoomPtr, classId)
      warps.push({
        unitId,
        classId,
        x: pos.x,
        y: pos.y,
        levelId,
        roomPtr: unitRoomPtr,
        destLevelId,
      })
    }
  }

  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    let pUnit = m.get(r.ptr, D2ActiveRoomStrc.pUnitFirst) >>> 0
    let guard = 0
    while (pUnit !== 0 && guard++ < MAX_LIST_WALK) {
      inspectUnit(pUnit, r.ptr, r.levelId)
      pUnit = m.get(pUnit, D2UnitStrc.pRoomUnitNext) >>> 0
    }
  }

  // Also walk `pGame->pTileList (+0x1B20)` (`UNIT_TILE` single unbucketed list) so no active warp is missed.
  if (v.pGame !== 0) {
    let pTile = m.get(v.pGame, D2GameStrc.pTileList) >>> 0
    let guard = 0
    while (pTile !== 0 && guard++ < 512) {
      const tileRoom = readUnitRoomPtr(m, pTile)
      const tileLevel = readRoomLevelId(m, tileRoom)
      inspectUnit(pTile, tileRoom, tileLevel)
      pTile = m.get(pTile, D2UnitStrc.pGameHashNext) >>> 0
    }
  }

  const byIdPos = (
    a: { readonly unitId: number; readonly y: number; readonly x: number },
    b: { readonly unitId: number; readonly y: number; readonly x: number },
  ): number => a.unitId - b.unitId || a.y - b.y || a.x - b.x

  monsters.sort(byIdPos)
  npcs.sort(byIdPos)
  objects.sort(byIdPos)
  groundItems.sort(byIdPos)
  warps.sort(byIdPos)

  return { monsters, npcs, objects, groundItems, warps }
}

/**
 * Pure read-only walk of `pAct->pDrlg->pLevel (+0x47C)` chained via `pNextLevel (+0x1AC)`.
 * Returns every already-allocated `D2DrlgLevelStrc` in the act (never calls `DRLG_InitLevel`).
 */
export function readActLevels(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  actOverride?: 0 | 1 | 2 | 3 | 4,
): readonly ObservedActLevel[] {
  const v = asView(source)
  const m = v.m
  const pAct = getActiveActPtr(v, actOverride)
  if (pAct === 0) return []
  const pDrlg = m.get(pAct, D2ActStrc.pDrlg) >>> 0
  if (pDrlg === 0) return []

  const levels: ObservedActLevel[] = []
  const seen = new Set<number>()
  let pLevel = m.get(pDrlg, D2DrlgStrc.pLevel) >>> 0
  let guard = 0
  while (pLevel !== 0 && !seen.has(pLevel) && guard++ < 256) {
    seen.add(pLevel)
    const levelId = m.get(pLevel, D2DrlgLevelStrc.nLevelId) | 0
    const drlgType = m.get(pLevel, D2DrlgLevelStrc.nDrlgType) | 0
    const levelType = m.get(pLevel, D2DrlgLevelStrc.nLevelType) | 0
    const posX = m.get(pLevel, D2DrlgLevelStrc.nPosX) | 0
    const posY = m.get(pLevel, D2DrlgLevelStrc.nPosY) | 0
    const width = m.get(pLevel, D2DrlgLevelStrc.nWidth) | 0
    const height = m.get(pLevel, D2DrlgLevelStrc.nHeight) | 0
    const nRooms = m.get(pLevel, D2DrlgLevelStrc.nRooms) | 0
    const pFirstRoomEx = m.get(pLevel, D2DrlgLevelStrc.pFirstRoomEx) >>> 0
    levels.push({
      levelId,
      drlgType,
      levelType,
      subX: posX * 5,
      subY: posY * 5,
      subW: width * 5,
      subH: height * 5,
      nRooms,
      isGenerated: pFirstRoomEx !== 0 && nRooms > 0,
    })
    pLevel = m.get(pLevel, D2DrlgLevelStrc.pNextLevel) >>> 0
  }

  levels.sort((a, b) => a.levelId - b.levelId)
  return levels
}

/**
 * Pure read-only walk of already-generated `D2RoomExStrc` (`Room2`) nodes for `levelId`,
 * including their `pRoomTiles (+0x4C)` warp links and `pPresetUnits (+0x5C)` preset units.
 * Returns `[]` if `levelId` has not yet been generated by `D2Game.dll` (never mutates/initializes).
 */
export function readGeneratedLevelRooms(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
  levelId: number,
  actOverride?: 0 | 1 | 2 | 3 | 4,
): readonly ObservedRoom2[] {
  const v = asView(source)
  const m = v.m
  const pAct = getActiveActPtr(v, actOverride)
  if (pAct === 0) return []
  const pDrlg = m.get(pAct, D2ActStrc.pDrlg) >>> 0
  if (pDrlg === 0) return []

  let pLevel = m.get(pDrlg, D2DrlgStrc.pLevel) >>> 0
  let targetLevelPtr = 0
  let guard = 0
  while (pLevel !== 0 && guard++ < 256) {
    if ((m.get(pLevel, D2DrlgLevelStrc.nLevelId) | 0) === (levelId | 0)) {
      targetLevelPtr = pLevel
      break
    }
    pLevel = m.get(pLevel, D2DrlgLevelStrc.pNextLevel) >>> 0
  }
  if (targetLevelPtr === 0) return []

  const pFirstRoomEx = m.get(targetLevelPtr, D2DrlgLevelStrc.pFirstRoomEx) >>> 0
  if (pFirstRoomEx === 0) return []

  // Resolve level warp vis/warp arrays (`pDrlg+0x90` override list, falling back to `D2LevelDefBin` `0x6FDF0B38`).
  let pVisArr = 0
  let pWarpArr = 0
  let pWarpNode = readU32Safe(m, (pDrlg + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2DrlgStrc.pWarp) >>> 0)
  let warpNodeGuard = 0
  while (pWarpNode !== 0 && warpNodeGuard++ < 128) {
    if ((readU32Safe(m, pWarpNode) | 0) === (levelId | 0)) {
      pVisArr = (pWarpNode + 0x04) >>> 0
      pWarpArr = (pWarpNode + 0x24) >>> 0
      break
    }
    pWarpNode = readU32Safe(m, (pWarpNode + 0x44) >>> 0)
  }
  if (pVisArr === 0 && (levelId | 0) > 0) {
    const sgpt = readU32Safe(m, READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_SGPT_DATATABLES_VA)
    const nLevels =
      sgpt !== 0
        ? (readU32Safe(m, (sgpt + READ_ONLY_KERNEL_ACCESS_WHITELIST.sgptDataTables.nLevelsTxtRecordCount) >>> 0) | 0)
        : 0
    const pLevelDefBase = readU32Safe(
      m,
      READ_ONLY_KERNEL_ACCESS_WHITELIST.globals.D2COMMON_LEVEL_DEF_BIN_PTR_VA,
    )
    if (pLevelDefBase !== 0 && (levelId | 0) < nLevels) {
      const rec = (pLevelDefBase + Math.imul(levelId | 0, 0x9c)) >>> 0
      pVisArr = (rec + 0x48) >>> 0
      pWarpArr = (rec + 0x68) >>> 0
    }
  }

  const rooms: ObservedRoom2[] = []
  const seen = new Set<number>()
  let pRx = pFirstRoomEx
  let rxGuard = 0
  while (pRx !== 0 && !seen.has(pRx) && rxGuard++ < MAX_LIST_WALK) {
    seen.add(pRx)
    const room1Ptr = m.get(pRx, D2RoomExStrc.pRoom1) >>> 0
    const subX = (m.get(pRx, D2RoomExStrc.nTileXPos) | 0) * 5
    const subY = (m.get(pRx, D2RoomExStrc.nTileYPos) | 0) * 5
    const subW = (m.get(pRx, D2RoomExStrc.nTileWidth) | 0) * 5
    const subH = (m.get(pRx, D2RoomExStrc.nTileHeight) | 0) * 5

    const warps: ObservedRoom2Warp[] = []
    const seenWarpDests = new Set<number>()
    let pTile = readU32Safe(m, (pRx + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomExStrc.pRoomTiles) >>> 0)
    let tileGuard = 0
    while (pTile !== 0 && tileGuard++ < 64) {
      const pTargetRx = readU32Safe(m, pTile)
      const pLvlWarpTxt = readU32Safe(
        m,
        (pTile + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomTileStrc.pLvlWarpTxt) >>> 0,
      )
      const warpId = pLvlWarpTxt !== 0 ? (readU32Safe(m, pLvlWarpTxt) | 0) : -1
      const pTargetLvl = pTargetRx !== 0 ? (m.get(pTargetRx, D2RoomExStrc.pLevel) >>> 0) : 0
      const destLevelId = pTargetLvl !== 0 ? (m.get(pTargetLvl, D2DrlgLevelStrc.nLevelId) | 0) : 0
      if (destLevelId > 0 && !seenWarpDests.has(destLevelId)) {
        seenWarpDests.add(destLevelId)
        warps.push({ warpId, destLevelId })
      }
      pTile = readU32Safe(m, (pTile + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2RoomTileStrc.pNext) >>> 0)
    }
    // Also detect unlinked Room2 warps via `pRoomEx->dwFlags (+0x28)` bits `0x10..0x800` (`dir 0..7`)
    // so distant dungeon stairs/entrances are discoverable before their Room1 loads.
    // Note: `warpId === -1` indicates an outdoor border link (not a UNIT_TILE warp), so skip `< 0`.
    const rxFlags = m.get(pRx, D2RoomExStrc.dwFlags) >>> 0
    if ((rxFlags & 0xff0) !== 0 && pVisArr !== 0 && pWarpArr !== 0) {
      for (let dir = 0; dir < 8; dir++) {
        if ((rxFlags & (0x10 << dir)) === 0) continue
        const destLevelId = readU32Safe(m, (pVisArr + dir * 4) >>> 0) | 0
        const warpId = readU32Safe(m, (pWarpArr + dir * 4) >>> 0) | 0
        if (destLevelId > 0 && warpId >= 0 && !seenWarpDests.has(destLevelId)) {
          seenWarpDests.add(destLevelId)
          warps.push({ warpId, destLevelId })
        }
      }
    }
    warps.sort((a, b) => a.destLevelId - b.destLevelId || a.warpId - b.warpId)

    const presets: ObservedRoom2Preset[] = []
    let pPre = m.get(pRx, D2RoomExStrc.pPresetUnits) >>> 0
    let preGuard = 0
    while (pPre !== 0 && preGuard++ < 256) {
      // Verified in `drlg-room.ts:660` & `room-presets-113c.ts:12`:
      // +0x00 = nMode, +0x04 = nTxtFileNo, +0x08 = nXpos, +0x0C = pNext, +0x14 = nUnitType, +0x18 = nYpos
      const mode = readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.nMode) >>> 0) | 0
      const classId =
        readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.nTxtFileNo) >>> 0) | 0
      const relX =
        readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.nXpos) >>> 0) | 0
      const unitType =
        readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.nUnitType) >>> 0) | 0
      const relY =
        readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.nYpos) >>> 0) | 0
      presets.push({
        unitType,
        classId,
        mode,
        x: subX + relX,
        y: subY + relY,
      })
      pPre = readU32Safe(m, (pPre + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2PresetUnitStrc.pNext) >>> 0)
    }
    presets.sort(
      (a, b) =>
        a.unitType - b.unitType || a.classId - b.classId || a.y - b.y || a.x - b.x,
    )

    const roomType = m.get(pRx, D2RoomExStrc.nType) | 0
    let levelPresetId: number | null = null
    if (roomType === 2) {
      const pTypeData = m.get(pRx, D2RoomExStrc.pTypeData) >>> 0
      if (pTypeData !== 0) {
        levelPresetId =
          readU32Safe(
            m,
            (pTypeData + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2DrlgPresetRoomStrc.nLevelPrest) >>> 0,
          ) | 0
      }
    }

    rooms.push({
      roomExPtr: pRx,
      room1Ptr,
      levelId: levelId | 0,
      roomType,
      levelPresetId,
      flags: rxFlags >>> 0,
      isPopulated: (rxFlags & 0x04000000) !== 0,
      subX,
      subY,
      subW,
      subH,
      warps,
      presets,
    })
    pRx = m.get(pRx, D2RoomExStrc.pRoomNext) >>> 0
  }

  rooms.sort((a, b) => a.subY - b.subY || a.subX - b.subX || a.roomExPtr - b.roomExPtr)
  return rooms
}

/**
 * Pure read-only lookup of Act 2's true Tal Rasha's Tomb level ID (`66..72`) from
 * `pGame->pAct[1] (+0xBC + 4) -> pDrlg (+0x48) -> nBossTombLevel (+0x94)`
 * (`D2Common.#10518` `DRLGLOGIC_GetBossTombLevel`).
 *
 * Returns `null` if Act 2 (`pAct[1]`) or its `D2DrlgStrc` is not loaded or `nBossTombLevel`
 * is outside `66..72`. Zero writes, zero RNG mutation, zero VA hits.
 */
export function observeTrueTalRashaTombLevelId(
  source: LocalKernelD2gsAdapter113c | ReadOnlyKernelView,
): number | null {
  const v = asView(source)
  if (v.pGame === 0) return null
  const pAct2 = v.m.u32((v.pGame + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2GameStrc.pAct + 1 * 4) >>> 0) >>> 0
  if (pAct2 === 0) return null
  const pDrlg = v.m.u32((pAct2 + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2ActStrc.pDrlg) >>> 0) >>> 0
  if (pDrlg === 0) return null
  const tombLevelId =
    v.m.u32((pDrlg + READ_ONLY_KERNEL_ACCESS_WHITELIST.D2DrlgStrc.nBossTombLevel) >>> 0) | 0
  return tombLevelId >= 66 && tombLevelId <= 72 ? tombLevelId : null
}
