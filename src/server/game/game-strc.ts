/**
 * Diablo II v1.13c `D2GameStrc` initialization, game PRNG seed, and `SUNIT` unit hash tables.
 *
 * Binary evidence (`D2Game.dll`, image base `0x6FC20000`, `kb/stats/d2common-statlist-struct-113c.md` §2):
 * - `GAME_InitSeed` (`0x6FC4A900`): initializes `D2GameStrc` PRNG seed (`dwInitSeed` `+0xCC`, `seedLo` `+0xD0`,
 *   `seedHi` `+0xD4` = `0x0000029A` = `666` default carry via `SEED_InitSeed`); `D2GameStrc` is `0x1DF4` bytes
 *   (`D2Client 0x6FAB24D9` `add eax, 0x1DF4`; highest field `+0x1DF0` at `D2Game 0x6FC4C751` & `0x6FD0AA86`).
 * - `SUNIT_GetNewUnitId` (`0x6FCFF9C0`, `edx = pGame`, `ecx = dwUnitType`):
 *   increments `pGame->dwLastUnitId[dwUnitType]` (`+0x90 + type*4`); wraps `-1` (`0xFFFFFFFF`) to `1`.
 * - `0x6FD1B014` server unit hash offset table:
 *   - `0` (player):  `+0x1120` (128 buckets, `dwUnitId & 0x7F`)
 *   - `1` (monster): `+0x1320` (128 buckets, `dwUnitId & 0x7F`)
 *   - `2` (object):  `+0x1520` (128 buckets, `dwUnitId & 0x7F`)
 *   - `3` (missile): `+0x1920` (128 buckets, `dwUnitId & 0x7F`)  <-- swapped with item in D2Game!
 *   - `4` (item):    `+0x1720` (128 buckets, `dwUnitId & 0x7F`)  <-- swapped with missile in D2Game!
 *   - `5` (tile):    `+0x1B20` (1 single list head, NOT bucketed by `& 0x7F`!)
 * - `SUNIT_InsertServerUnit` (`0x6FD00310`): inserts along `pUnit + 0xE4` (`pGameHashNext`) in
 *   strictly descending `dwUnitId` order (`cmp [eax+0x0C], edi; jbe insert`).
 * - `SUNIT_GetServerUnit` (`0x6FD003A0`) / `SUNIT_RemoveServerUnit` (`0x6FD002A0`).
 */
import type { Memory113c } from '../mem/sparse-memory.ts'
import { D2GameStrc, D2GameStrc_SIZE, D2UnitStrc } from '../mem/layout.generated.ts'
import {
  SEED_InitLowSeed113c,
  SEED_InitSeed113c,
  seedNext,
  seedRoll,
  type D2SeedStrc,
} from '../prng.ts'
import { SEED_GenerateLoopSeed113c } from '../common/drlg/drlg-grid.ts'
import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { EVENT_InitTimerQueue113c } from './timer-wheel.ts'
import { hitD2GameVa113c } from '../va-trace-113c.ts'

/** Full `D2GameStrc` allocation size (`0x1DF4` bytes). */
const D2GAME_ALLOC_SIZE_113C = 0x1df4

/** `D2Game 0x6FD1B014[unitType]` byte offset from `pGame`. */
export const SUNIT_HASH_OFFSET_BY_TYPE_113C: readonly number[] = [
  0x1120, // 0: UNIT_PLAYER
  0x1320, // 1: UNIT_MONSTER
  0x1520, // 2: UNIT_OBJECT
  0x1920, // 3: UNIT_MISSILE
  0x1720, // 4: UNIT_ITEM
  0x1b20, // 5: UNIT_TILE (single list head)
]

export interface CreateGameOptions113c {
  readonly initSeed?: number
  readonly seedHi?: number
  readonly difficulty?: number
  readonly expansion?: boolean
  readonly initTimerQueue?: boolean
}

/** `D2Game.dll` global `gdwForcedGameSeed` (`-1` = dynamic QPC seed). */
const D2GAME_FORCED_SEED_VA_113C = 0x6fd2e354

const explicitForcedSeedMemSet113c = new WeakSet<Memory113c>()

/**
 * Records that `GAME_SetGlobalSeed113c` (`D2Game:0x6FC4A210`) explicitly set `0x6FD2E354` on `m`
 * (so `-seed 0` is distinguished from an unseeded zero-filled `SparseMemory113c`).
 */
export function markExplicitForcedGameSeed113c(m: Memory113c, dwSeed: number): void {
  if ((dwSeed >>> 0) === 0xffffffff) {
    explicitForcedSeedMemSet113c.delete(m)
  } else {
    explicitForcedSeedMemSet113c.add(m)
  }
}

/**
 * `@va D2Game:0x6FC4A900` (`GAME_InitSeed`, `edi = pGame`, `150B`):
 * - When `gdwForcedGameSeed` (`0x6FD2E354`) is `0xFFFFFFFF` (`-1`, PE `.data` default): clears
 *   `pGame->dwSeedOverride (+0x84) = 0`, initializes `pGame + 0xD0` via `SEED_InitSeed` (`#10936`),
 *   mixes QPC low word via `SEED_GenerateLoopSeed` (`#10995`) and `SEED_InitLowSeed` (`#10614`),
 *   advances the LCG once, and stores `SEED_GenerateLoopSeed(newLo)` into `pGame->dwInitSeed (+0x7C)`.
 * - When `gdwForcedGameSeed` is explicitly set to any value `!= 0xFFFFFFFF` (including `0` via
 *   `GAME_SetGlobalSeed113c(m, 0)`): sets `pGame->dwSeedOverride (+0x84) = 1`, `pGame->dwInitSeed (+0x7C) = forced`,
 *   calls `SEED_InitSeed` + `SEED_InitLowSeed(pSeed, forced)` (`seedHi = 0x29A`).
 * - When an explicit `initSeed` argument is supplied on an unforced zero-filled test memory: applies
 *   `(initSeed, seedHi)` via `SEED_InitSeed` + `SEED_InitLowSeed` so K1/K2/K3/K4 golden replays stay bit-exact.
 */
function tryReadForcedSeed113c(m: Memory113c): number {
  try {
    return m.u32(D2GAME_FORCED_SEED_VA_113C) >>> 0
  } catch {
    return 0
  }
}

export function GAME_InitSeed113c(
  m: Memory113c,
  pGame: number,
  initSeed?: number,
  seedHi = 0x29a,
): void {
  hitD2GameVa113c(0x6FC4A900)
  const pSeed = (pGame + D2GameStrc.seedLo.off) >>> 0
  const hasExplicitSet = explicitForcedSeedMemSet113c.has(m)
  const isWrittenInMem = hasLoadedU32_113c(m, D2GAME_FORCED_SEED_VA_113C)
  const forced = tryReadForcedSeed113c(m)
  if (forced === 0xffffffff || (!hasExplicitSet && !isWrittenInMem && initSeed === undefined)) {
    m.set(pGame, D2GameStrc.dwSeedOverride, 0)
    SEED_InitSeed113c(m, pSeed)
    const mixed0 = SEED_GenerateLoopSeed113c(m, (initSeed !== undefined ? initSeed : 1) >>> 0) >>> 0
    SEED_InitLowSeed113c(m, pSeed, mixed0)
    const s: D2SeedStrc = {
      lo: m.get(pGame, D2GameStrc.seedLo) >>> 0,
      hi: m.get(pGame, D2GameStrc.seedHi) >>> 0,
    }
    seedNext(s)
    m.set(pGame, D2GameStrc.seedLo, s.lo >>> 0)
    m.set(pGame, D2GameStrc.seedHi, s.hi >>> 0)
    const initLoop = SEED_GenerateLoopSeed113c(m, s.lo >>> 0) >>> 0
    m.set(pGame, D2GameStrc.dwInitSeed, initLoop)
    return
  }
  if (forced !== 0 || hasExplicitSet || (isWrittenInMem && initSeed === undefined)) {
    m.set(pGame, D2GameStrc.dwSeedOverride, 1)
    m.set(pGame, D2GameStrc.dwInitSeed, forced)
    SEED_InitSeed113c(m, pSeed)
    SEED_InitLowSeed113c(m, pSeed, forced)
    return
  }
  const lo = (initSeed !== undefined ? initSeed : 1) >>> 0
  m.set(pGame, D2GameStrc.dwSeedOverride, 1)
  m.set(pGame, D2GameStrc.dwInitSeed, lo)
  SEED_InitSeed113c(m, pSeed)
  SEED_InitLowSeed113c(m, pSeed, lo)
  if ((seedHi >>> 0) !== 0x29a) {
    m.set(pGame, D2GameStrc.seedHi, seedHi >>> 0)
  }
}

/** Allocate and initialize a `D2GameStrc` (`0x1DF4` bytes) and its `0x6FC4A900` PRNG seed + timer wheel. */
export function GAME_AllocGameStrc113c(m: Memory113c, opts: CreateGameOptions113c = {}): number {
  const allocSize = D2GameStrc_SIZE >= D2GAME_ALLOC_SIZE_113C ? D2GameStrc_SIZE : D2GAME_ALLOC_SIZE_113C
  const pGame = m.alloc(allocSize)
  const seedLo = (opts.initSeed !== undefined ? opts.initSeed : 1) >>> 0
  const seedHi = (opts.seedHi !== undefined ? opts.seedHi : 666) >>> 0
  const difficulty = opts.difficulty !== undefined ? opts.difficulty : 0
  const expansion = opts.expansion !== undefined ? opts.expansion : true
  m.set(pGame, D2GameStrc.nDifficulty, difficulty & 0xff)
  m.setU8(pGame + 0x6a, expansion ? 1 : 0)
  m.set(pGame, D2GameStrc.bExpansion, expansion ? 1 : 0)
  m.setU16((pGame + 0x78) >>> 0, expansion ? 0x65 : 2)
  GAME_InitSeed113c(m, pGame, seedLo, seedHi)
  if (opts.initTimerQueue !== false) {
    EVENT_InitTimerQueue113c(m, pGame)
  }
  return pGame
}

export const GAME_Create113c = GAME_AllocGameStrc113c

/** Advance `pGame`'s embedded `D2SeedStrc` (`+0xD0 / +0xD4`) by one LCG step (`SEED_Next`). */
export function GAME_SeedNext113c(m: Memory113c, pGame: number): number {
  const s: D2SeedStrc = {
    lo: m.get(pGame, D2GameStrc.seedLo),
    hi: m.get(pGame, D2GameStrc.seedHi),
  }
  const ret = seedNext(s)
  m.set(pGame, D2GameStrc.seedLo, s.lo)
  m.set(pGame, D2GameStrc.seedHi, s.hi)
  return ret
}

/** Roll `[0, nMax)` on `pGame`'s embedded `D2SeedStrc` (`+0xD0 / +0xD4`). */
export function GAME_SeedRoll113c(m: Memory113c, pGame: number, nMax: number): number {
  const s: D2SeedStrc = {
    lo: m.get(pGame, D2GameStrc.seedLo),
    hi: m.get(pGame, D2GameStrc.seedHi),
  }
  const ret = seedRoll(s, nMax)
  m.set(pGame, D2GameStrc.seedLo, s.lo)
  m.set(pGame, D2GameStrc.seedHi, s.hi)
  return ret
}

/** `@va D2Game:0x6FCFF9C0` (`SUNIT_GetNewUnitId`, `edx = pGame`, `ecx = dwUnitType`). */
export function SUNIT_GetNewUnitId113c(m: Memory113c, pGame: number, unitType: number): number {
  hitD2GameVa113c(0x6FCFF9C0)
  if ((unitType >>> 0) >= 6) return 0xffffffff
  let next = (m.get(pGame, D2GameStrc.dwLastUnitId, unitType) + 1) >>> 0
  if (next === 0xffffffff) {
    next = 1
  }
  m.set(pGame, D2GameStrc.dwLastUnitId, next, unitType)
  return next
}

function hashHeadAddr(pGame: number, unitType: number, unitId: number): number {
  const baseOff = SUNIT_HASH_OFFSET_BY_TYPE_113C[unitType]
  if (baseOff === undefined) return 0
  if (unitType === 5) return (pGame + baseOff) >>> 0
  return (pGame + baseOff + ((unitId & 0x7f) << 2)) >>> 0
}

/**
 * `@va D2Game:0x6FD00310` (`SUNIT_InsertServerUnit`, `edx = pGame`, `esi = pUnit`).
 * Keeps bucket chain sorted in descending `dwUnitId` (`cmp [eax + 0x0C], edi; jbe`).
 */
export function SUNIT_InsertServerUnit113c(m: Memory113c, pGame: number, pUnit: number): void {
  hitD2GameVa113c(0x6FD00310)
  if (pGame === 0 || pUnit === 0) return
  const unitType = m.get(pUnit, D2UnitStrc.dwUnitType)
  if ((unitType >>> 0) >= 6) return
  const unitId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  const headAddr = hashHeadAddr(pGame, unitType, unitId)
  if (headAddr === 0) return

  let prev = 0
  let cur = m.u32(headAddr)
  while (cur !== 0 && (m.get(cur, D2UnitStrc.dwUnitId) >>> 0) > unitId) {
    prev = cur
    cur = m.get(cur, D2UnitStrc.pGameHashNext)
  }
  if (cur === pUnit) return
  m.set(pUnit, D2UnitStrc.pGameHashNext, cur)
  if (prev === 0) {
    m.setU32(headAddr, pUnit)
  } else {
    m.set(prev, D2UnitStrc.pGameHashNext, pUnit)
  }
}

/** `@va D2Game:0x6FD003A0` (`SUNIT_GetServerUnit`, `ecx = pGame`, `eax = dwUnitType`, `edx = dwUnitId`). */
export function SUNIT_GetServerUnit113c(
  m: Memory113c,
  pGame: number,
  unitType: number,
  unitId: number,
): number {
  hitD2GameVa113c(0x6FD003A0)
  if (pGame === 0 || (unitType >>> 0) >= 6) return 0
  const targetId = unitId >>> 0
  const headAddr = hashHeadAddr(pGame, unitType, targetId)
  if (headAddr === 0) return 0

  for (let cur = m.u32(headAddr); cur !== 0; cur = m.get(cur, D2UnitStrc.pGameHashNext)) {
    const id = m.get(cur, D2UnitStrc.dwUnitId) >>> 0
    if (id === targetId) return cur
    if (id < targetId) return 0 // bucket is sorted descending!
  }
  return 0
}

/**
 * `@va D2Game:0x6FD002A0` (`SUNIT_RemoveServerUnit`, `edx = pGame`, `esi = pUnit`).
 * Unlinks `pUnit` from its hash bucket chain (`0x6FD002E7..0x6FD00304`), leaving `pUnit + 0xE4`
 * (`pGameHashNext`) untouched.
 */
export function SUNIT_RemoveServerUnit113c(m: Memory113c, pGame: number, pUnit: number): void {
  hitD2GameVa113c(0x6FD002A0)
  if (pGame === 0 || pUnit === 0) return
  const unitType = m.get(pUnit, D2UnitStrc.dwUnitType)
  if ((unitType >>> 0) >= 6) return
  const unitId = m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0
  const headAddr = hashHeadAddr(pGame, unitType, unitId)
  if (headAddr === 0) return

  let prev = 0
  let cur = m.u32(headAddr)
  while (cur !== 0 && cur !== pUnit) {
    prev = cur
    cur = m.get(cur, D2UnitStrc.pGameHashNext)
  }
  if (cur === pUnit) {
    const next = m.get(pUnit, D2UnitStrc.pGameHashNext)
    if (prev === 0) m.setU32(headAddr, next)
    else m.set(prev, D2UnitStrc.pGameHashNext, next)
  }
}
