/**
 * Hostility/town helpers, MonsterSpatialGrid, per-tick missile cache, and unit collision sweep (`src/client/world/sim/missile-collision.ts`).
 */

import type { MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import {
  checkMissileSubtileRayFootprintOverlap113c,
  MISSILE_FOOTPRINT_BROAD_PHASE_REACH_SUBTILES,
  missileStepMayReachSubtile113c,
} from '../../../common/skills/missile-size-footprint-113c.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monsters-data.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { ClientUnit } from '../client-unit.ts'
import { isAlliedCombatMonster113c } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  type CachedStepMissileRow,
  ensureCachedMissileRows,
  evaluateCltHit40HealingBolt113c,
  isFriendlyTargetForMissile113c,
  isUnitDead113c,
  NEXT_DELAY_STATE_ID_113C,
} from './missile-helpers.ts'

/**
 * 1.13c `D2Client.dll` `0x6FB61420` (`MISSMODE_ClientHitHandler`, Issue #1512):
 * Evaluates unit-collision eligibility and post-hit survival/cooldown for a client missile row:
 * - `Collision` (`+0x184`) and `ClientCol` (`+0x185`): whether unit collision is enabled on the client.
 * - `Activate` (`+0x136` / `#10837` at `0x6FB6348D`): minimum elapsed frames before unit collision activates.
 * - `CollideFriend` (`+0x187` at `0x6FB614E3`): whether friendly units can be collided with.
 * - `NextHit` (`+0x188` at `0x6FB61487` & `0x6FB61556`) + `NextDelay` (`+0x189` at `0x6FB61563`):
 *   when `nextHit !== 0`, skips targets with active state `86` (`0x56` = NextDelay) and applies state `86`
 *   for `nextDelay` frames on hit.
 * - `CollideKill` (`+0x186` at `0x6FB61696`) + `LastCollide` (`dwFlags & 1` at `0x6FB61529`):
 *   when `collideKill === 0` on a unit hit (`hitUnit != null`), the missile is NOT destroyed (unless pierce counter exhausted).
 */
export function evaluateMissileUnitHit113c(
  row: MissileCltColsRow113c | undefined,
  opts: {
    readonly ageTicks: number
    readonly isFriendlyTarget: boolean
    readonly targetHasNextDelayState: boolean
    readonly lastCollideUnitId?: number | undefined
    readonly targetUnitId: number
  },
): {
  readonly canCollide: boolean
  readonly applyNextDelayFrames: number
  readonly recordLastCollide: boolean
  readonly destroyOnUnitHit: boolean
} {
  if (!row) {
    return {
      canCollide: !opts.isFriendlyTarget,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: true,
    }
  }
  if (opts.ageTicks < row.activate) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (opts.isFriendlyTarget && row.collideFriend === 0 && row.pCltHitFunc !== 9) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (row.nextHit !== 0 && opts.targetHasNextDelayState) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (row.lastCollide && opts.lastCollideUnitId !== undefined && opts.lastCollideUnitId === opts.targetUnitId) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: true,
      destroyOnUnitHit: false,
    }
  }
  const applyNextDelayFrames = row.nextHit !== 0 && row.nextDelay > 0 ? row.nextDelay : 0
  return {
    canCollide: true,
    applyNextDelayFrames,
    recordLastCollide: row.lastCollide,
    destroyOnUnitHit: row.collideKill !== 0,
  }
}

const MISSILE_HIT_CAN_COLLIDE = 1

const MISSILE_HIT_DESTROY_ON_UNIT_HIT = 2

const MISSILE_HIT_RECORD_LAST_COLLIDE = 4

function evaluateMissileUnitHitMask113c(
  row: MissileCltColsRow113c | undefined,
  unit: ClientUnit,
  target: ClientUnit,
  ageTicks: number,
  isFriendlyTarget: boolean,
): number {
  if (!row) {
    return isFriendlyTarget ? MISSILE_HIT_DESTROY_ON_UNIT_HIT : MISSILE_HIT_CAN_COLLIDE | MISSILE_HIT_DESTROY_ON_UNIT_HIT
  }
  if (
    row.lastCollide &&
    unit.lastCollideUnitKey !== undefined &&
    target.key !== undefined &&
    unit.lastCollideUnitKey === target.key
  ) {
    return MISSILE_HIT_RECORD_LAST_COLLIDE
  }
  if (ageTicks < row.activate) return 0
  if (isFriendlyTarget && row.collideFriend === 0 && row.pCltHitFunc !== 9) return 0
  if (row.nextHit !== 0 && target.hasState(NEXT_DELAY_STATE_ID_113C)) return 0
  if (row.lastCollide) {
    const lastId =
      unit.lastCollideUnitKey !== undefined
        ? target.key !== undefined && unit.lastCollideUnitKey === target.key
          ? target.id
          : undefined
        : (unit as { lastCollideUnitId?: number }).lastCollideUnitId
    if (lastId !== undefined && lastId === target.id) {
      return MISSILE_HIT_RECORD_LAST_COLLIDE
    }
  }
  return (
    MISSILE_HIT_CAN_COLLIDE |
    (row.collideKill !== 0 ? MISSILE_HIT_DESTROY_ON_UNIT_HIT : 0) |
    (row.lastCollide ? MISSILE_HIT_RECORD_LAST_COLLIDE : 0)
  )
}

function recordMissileHitUnit(unit: ClientUnit, targetId: number): void {
  let set = unit.hitUnitIds
  if (set === undefined) {
    set = new Set<number>()
    unit.hitUnitIds = set
    unit.piercedTargets = set
  }
  set.add(targetId)
}

function consumeMissilePierceOrKillOnUnitHit(
  world: ClientWorldInternal,
  unit: ClientUnit,
  destroyOnUnitHit: boolean,
): boolean {
  // 1.13c D2Client.dll 0x6FB61696: when CollideKill == 0 on a unit hit, keep missile alive!
  if (!destroyOnUnitHit) return false
  if (unit.pierceRemaining !== undefined) {
    unit.pierceCount = (unit.pierceCount ?? 0) + 1
    if (unit.pierceRemaining > 0 && unit.pierceCount <= 4) {
      unit.pierceRemaining -= 1
      if (unit.pierceRemaining <= 0) {
        unit.pierce = false
      }
      return false
    }
    unit.pierceRemaining = 0
    unit.pierce = false
    world._units.delete(unit.key)
    return true
  }
  if (!unit.pierce) {
    world._units.delete(unit.key)
    return true
  }
  return false
}

const MISSILE_SPATIAL_CELL_SHIFT = 4
const INITIAL_SPATIAL_TABLE_BITS = 8
const INITIAL_SPATIAL_TABLE_SIZE = 1 << INITIAL_SPATIAL_TABLE_BITS
const INITIAL_BUCKET_CAP = 8

interface SpatialBucket {
  len: number
  units: Array<ClientUnit | undefined>
  xs: Float64Array
  ys: Float64Array
  orders: Int32Array
}

function sortSpatialSmall(
  out: ClientUnit[],
  dists: Float64Array,
  orders: Int32Array,
  n: number,
): void {
  for (let i = 1; i < n; i += 1) {
    const u = out[i]!
    const d = dists[i]!
    const o = orders[i]!
    let j = i - 1
    while (j >= 0) {
      const jd = dists[j]!
      if (jd < d || (jd === d && orders[j]! <= o)) break
      out[j + 1] = out[j]!
      dists[j + 1] = jd
      orders[j + 1] = orders[j]!
      j -= 1
    }
    out[j + 1] = u
    dists[j + 1] = d
    orders[j + 1] = o
  }
}

function sortSpatialIndicesMerge(
  idx: Int32Array,
  tmp: Int32Array,
  dists: Float64Array,
  orders: Int32Array,
  n: number,
): void {
  const RUN = 16
  for (let start = 0; start < n; start += RUN) {
    const end = start + RUN < n ? start + RUN : n
    for (let i = start + 1; i < end; i += 1) {
      const key = idx[i]!
      const kd = dists[key]!
      const ko = orders[key]!
      let j = i - 1
      while (j >= start) {
        const cur = idx[j]!
        const diff = dists[cur]! - kd
        if (diff < 0 || (diff === 0 && orders[cur]! <= ko)) break
        idx[j + 1] = cur
        j -= 1
      }
      idx[j + 1] = key
    }
  }
  let src = idx
  let dst = tmp
  for (let width = RUN; width < n; width <<= 1) {
    const step = width << 1
    for (let left = 0; left < n; left += step) {
      const mid = left + width < n ? left + width : n
      const right = left + step < n ? left + step : n
      let i = left
      let j = mid
      let k = left
      while (i < mid && j < right) {
        const li = src[i]!
        const ri = src[j]!
        const diff = dists[li]! - dists[ri]!
        if (diff < 0 || (diff === 0 && orders[li]! <= orders[ri]!)) {
          dst[k++] = li
          i += 1
        } else {
          dst[k++] = ri
          j += 1
        }
      }
      while (i < mid) dst[k++] = src[i++]!
      while (j < right) dst[k++] = src[j++]!
    }
    const swap = src
    src = dst
    dst = swap
  }
  if (src !== idx) {
    idx.set(src.subarray(0, n), 0)
  }
}

/**
 * Uniform 16×16 sub-tile spatial hash grid rebuilt once per discrete tick for living monsters.
 * Uses a generation-stamped open-addressed table and warm typed-array pooled buckets to avoid
 * per-tick allocation and `.length = 0` backing-store churn while preserving exact nearest-first +
 * insertion-order tie-breaking.
 */
export class MonsterSpatialGrid {
  private tableMask = INITIAL_SPATIAL_TABLE_SIZE - 1
  private tableKeys = new Int32Array(INITIAL_SPATIAL_TABLE_SIZE)
  private tableStamps = new Int32Array(INITIAL_SPATIAL_TABLE_SIZE)
  private tableBuckets: Array<SpatialBucket | undefined> = new Array<SpatialBucket | undefined>(
    INITIAL_SPATIAL_TABLE_SIZE,
  )
  private stamp = 1
  private readonly activeBuckets: SpatialBucket[] = []
  private activeLen = 0
  private readonly pool: SpatialBucket[] = []
  private poolLen = 0
  private sortDists = new Float64Array(64)
  private sortOrders = new Int32Array(64)
  private sortIdx = new Int32Array(64)
  private sortIdxTmp = new Int32Array(64)
  private readonly sortTmp: Array<ClientUnit | undefined> = []
  private count = 0

  private growTable(): void {
    const oldSize = this.tableMask + 1
    const newSize = oldSize << 1
    const newMask = newSize - 1
    const newKeys = new Int32Array(newSize)
    const newStamps = new Int32Array(newSize)
    const newBuckets = new Array<SpatialBucket | undefined>(newSize)
    const oldKeys = this.tableKeys
    const oldStamps = this.tableStamps
    const oldBuckets = this.tableBuckets
    const stamp = this.stamp
    for (let i = 0; i < oldSize; i += 1) {
      if (oldStamps[i] !== stamp) continue
      const key = oldKeys[i]!
      let slot = (key ^ (key >>> 11)) & newMask
      while (newStamps[slot] === stamp) slot = (slot + 1) & newMask
      newKeys[slot] = key
      newStamps[slot] = stamp
      newBuckets[slot] = oldBuckets[i]
    }
    this.tableMask = newMask
    this.tableKeys = newKeys
    this.tableStamps = newStamps
    this.tableBuckets = newBuckets
  }

  private growSortScratch(needed: number): void {
    let cap = this.sortDists.length
    while (cap < needed) cap <<= 1
    const nextDists = new Float64Array(cap)
    nextDists.set(this.sortDists)
    this.sortDists = nextDists
    const nextOrders = new Int32Array(cap)
    nextOrders.set(this.sortOrders)
    this.sortOrders = nextOrders
    this.sortIdx = new Int32Array(cap)
    this.sortIdxTmp = new Int32Array(cap)
  }

  private scanBucket(
    bucket: SpatialBucket,
    minX: number,
    maxXExcl: number,
    minY: number,
    maxYExcl: number,
    prevX: number,
    prevY: number,
    out: ClientUnit[],
    n: number,
  ): number {
    const xs = bucket.xs
    const ys = bucket.ys
    const units = bucket.units
    const orders = bucket.orders
    const bLen = bucket.len
    let sortDists = this.sortDists
    let sortOrders = this.sortOrders
    let cap = sortDists.length
    for (let i = 0; i < bLen; i += 1) {
      const mx = xs[i]!
      if (mx < minX || mx >= maxXExcl) continue
      const my = ys[i]!
      if (my < minY || my >= maxYExcl) continue
      if (n >= cap) {
        this.growSortScratch(n + 1)
        sortDists = this.sortDists
        sortOrders = this.sortOrders
        cap = sortDists.length
      }
      const dx = mx - prevX
      const dy = my - prevY
      out[n] = units[i]!
      sortDists[n] = dx * dx + dy * dy
      sortOrders[n] = orders[i]!
      n += 1
    }
    return n
  }

  private sortLarge(out: ClientUnit[], n: number): void {
    const idx = this.sortIdx
    for (let i = 0; i < n; i += 1) idx[i] = i
    sortSpatialIndicesMerge(idx, this.sortIdxTmp, this.sortDists, this.sortOrders, n)
    const tmp = this.sortTmp
    for (let i = 0; i < n; i += 1) tmp[i] = out[idx[i]!]!
    for (let i = 0; i < n; i += 1) {
      out[i] = tmp[i]!
      tmp[i] = undefined
    }
  }

  clear(): void {
    const active = this.activeBuckets
    const pool = this.pool
    let pLen = this.poolLen
    const aLen = this.activeLen
    for (let i = 0; i < aLen; i += 1) {
      const b = active[i]!
      const units = b.units
      const bLen = b.len
      for (let j = 0; j < bLen; j += 1) units[j] = undefined
      b.len = 0
      pool[pLen++] = b
    }
    this.poolLen = pLen
    this.activeLen = 0
    if (this.stamp >= 0x7fffffff) {
      this.tableStamps.fill(0)
      this.stamp = 1
    } else {
      this.stamp += 1
    }
    this.count = 0
  }

  insert(unit: ClientUnit): void {
    const ux = unit.x
    const uy = unit.y
    const cx = Math.floor(ux) >> MISSILE_SPATIAL_CELL_SHIFT
    const cy = Math.floor(uy) >> MISSILE_SPATIAL_CELL_SHIFT
    const key = ((cx & 0x7fff) << 15) | (cy & 0x7fff)
    let mask = this.tableMask
    let keys = this.tableKeys
    let stamps = this.tableStamps
    const stamp = this.stamp
    let slot = (key ^ (key >>> 11)) & mask
    let bucket: SpatialBucket | undefined
    while (stamps[slot] === stamp) {
      if (keys[slot] === key) {
        bucket = this.tableBuckets[slot]!
        break
      }
      slot = (slot + 1) & mask
    }
    if (bucket === undefined) {
      if (this.activeLen * 2 >= mask) {
        this.growTable()
        mask = this.tableMask
        keys = this.tableKeys
        stamps = this.tableStamps
        slot = (key ^ (key >>> 11)) & mask
        while (stamps[slot] === stamp) slot = (slot + 1) & mask
      }
      bucket =
        this.poolLen > 0
          ? this.pool[--this.poolLen]!
          : {
              len: 0,
              units: new Array<ClientUnit | undefined>(INITIAL_BUCKET_CAP).fill(undefined),
              xs: new Float64Array(INITIAL_BUCKET_CAP),
              ys: new Float64Array(INITIAL_BUCKET_CAP),
              orders: new Int32Array(INITIAL_BUCKET_CAP),
            }
      keys[slot] = key
      stamps[slot] = stamp
      this.tableBuckets[slot] = bucket
      this.activeBuckets[this.activeLen++] = bucket
    }
    const idx = bucket.len
    if (idx === bucket.xs.length) {
      const nextCap = idx << 1
      const nextUnits = new Array<ClientUnit | undefined>(nextCap).fill(undefined)
      for (let i = 0; i < idx; i += 1) nextUnits[i] = bucket.units[i]
      const nextXs = new Float64Array(nextCap)
      nextXs.set(bucket.xs)
      const nextYs = new Float64Array(nextCap)
      nextYs.set(bucket.ys)
      const nextOrders = new Int32Array(nextCap)
      nextOrders.set(bucket.orders)
      bucket.units = nextUnits
      bucket.xs = nextXs
      bucket.ys = nextYs
      bucket.orders = nextOrders
    }
    bucket.units[idx] = unit
    bucket.xs[idx] = ux
    bucket.ys[idx] = uy
    bucket.orders[idx] = this.count++
    bucket.len = idx + 1
  }

  queryStepInto(prevX: number, prevY: number, x: number, y: number, out: ClientUnit[]): void {
    if (this.count === 0) {
      if (out.length > 0) out.length = 0
      return
    }
    const reach = MISSILE_FOOTPRINT_BROAD_PHASE_REACH_SUBTILES
    const minX = Math.floor(prevX < x ? prevX : x) - reach
    const maxX = Math.floor(prevX > x ? prevX : x) + reach
    const minY = Math.floor(prevY < y ? prevY : y) - reach
    const maxY = Math.floor(prevY > y ? prevY : y) + reach
    const maxXExcl = maxX + 1
    const maxYExcl = maxY + 1
    const minCx = minX >> MISSILE_SPATIAL_CELL_SHIFT
    const maxCx = maxX >> MISSILE_SPATIAL_CELL_SHIFT
    const minCy = minY >> MISSILE_SPATIAL_CELL_SHIFT
    const maxCy = maxY >> MISSILE_SPATIAL_CELL_SHIFT
    const cellSpan = (maxCx - minCx + 1) * (maxCy - minCy + 1)
    let n = 0
    if (cellSpan <= this.activeLen) {
      const mask = this.tableMask
      const keys = this.tableKeys
      const stamps = this.tableStamps
      const buckets = this.tableBuckets
      const stamp = this.stamp
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const cyBits = cy & 0x7fff
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const key = ((cx & 0x7fff) << 15) | cyBits
          let slot = (key ^ (key >>> 11)) & mask
          while (stamps[slot] === stamp) {
            if (keys[slot] === key) {
              n = this.scanBucket(buckets[slot]!, minX, maxXExcl, minY, maxYExcl, prevX, prevY, out, n)
              break
            }
            slot = (slot + 1) & mask
          }
        }
      }
    } else {
      const active = this.activeBuckets
      const aLen = this.activeLen
      for (let b = 0; b < aLen; b += 1) {
        n = this.scanBucket(active[b]!, minX, maxXExcl, minY, maxYExcl, prevX, prevY, out, n)
      }
    }
    if (n > 1) {
      if (n <= 32) sortSpatialSmall(out, this.sortDists, this.sortOrders, n)
      else this.sortLarge(out, n)
    }
    if (out.length > n) out.length = n
  }
}

interface WorldMissileTickCache {
  readonly monsterGrid: MonsterSpatialGrid
  readonly alliedMonsters: ClientUnit[]
  active: boolean
  frameCount: number
  monstersSize: number
  mercId: number
  petsSize: number
}

const worldMissileTickCaches = new WeakMap<object, WorldMissileTickCache>()

const SCRATCH_MISSILE_CANDIDATES: ClientUnit[] = []

let scratchMissileCandidatesInUse = false

export function getOrCreateMissileTickCache(world: ClientWorldInternal): WorldMissileTickCache {
  let cache = worldMissileTickCaches.get(world)
  if (cache === undefined) {
    cache = {
      monsterGrid: new MonsterSpatialGrid(),
      alliedMonsters: [],
      active: false,
      frameCount: -1,
      monstersSize: -1,
      mercId: -1,
      petsSize: -1,
    }
    worldMissileTickCaches.set(world, cache)
  }
  return cache
}

export function populateMissileTickCache(world: ClientWorldInternal, cache: WorldMissileTickCache): void {
  cache.monsterGrid.clear()
  cache.alliedMonsters.length = 0
  const mercId = world._merc ? world._merc.mercId : -1
  for (const m of world._monsters.values()) {
    if (isUnitDead113c(m)) continue
    cache.monsterGrid.insert(m)
    if (
      (mercId !== -1 && m.id === mercId) ||
      world._pets.has(m.id) ||
      m.ownerType === 'player' ||
      isAlliedCombatMonster113c(world, m)
    ) {
      cache.alliedMonsters.push(m)
    }
  }
  cache.active = true
  cache.frameCount = world.frameCount
  cache.monstersSize = world._monsters.size
  cache.mercId = mercId
  cache.petsSize = world._pets.size
}

const NON_HOSTILE_MONSTER_CLASS_CACHE = new Map<number, boolean>()

/**
 * The `classId`-only part of {@link isFriendlyOrNonHostileMonsterImpl} (hireling / player-summon HCIdx ranges and the
 * MonStats.txt `Align` / `npc`, MonStats2.txt `isAtt` / `critter` columns). It is a pure function of `classId`, so
 * the answer is computed once per class instead of once per missile, per monster, per tick.
 */
function isNonHostileMonsterClass(classId: number): boolean {
  const cached = NON_HOSTILE_MONSTER_CLASS_CACHE.get(classId)
  if (cached !== undefined) return cached
  const result = computeIsNonHostileMonsterClass(classId)
  NON_HOSTILE_MONSTER_CLASS_CACHE.set(classId, result)
  return result
}

function computeIsNonHostileMonsterClass(classId: number): boolean {
  // Hireling HCIdx (Rogue 271, Desert Merc 338, Iron Wolf 359, Barbarian 560/561)
  if (
    classId === 271 ||
    classId === 338 ||
    classId === 359 ||
    classId === 560 ||
    classId === 561
  ) {
    return true
  }
  // Player summons/totems/sentries (Clay/Blood/Iron/Fire Golem 289..292, Bone Wall/Prison 344, Hydra 351..353,
  // Decoy/Dopplezon 356, Valkyrie 357, Iron Wolf/Necro Skeletons 363..364, Assassin traps/Shadow & Druid pets 410..428)
  if (
    (classId >= 289 && classId <= 292) ||
    classId === 344 ||
    (classId >= 351 && classId <= 353) ||
    classId === 356 ||
    classId === 357 ||
    classId === 363 ||
    classId === 364 ||
    (classId >= 410 && classId <= 428)
  ) {
    return true
  }
  // 1.13c D2Client 0x6FB562A0 / 0x6FB51620 & D2Game sub_6FD0FA00:
  // Non-hostile alignment (MonStats.txt Align != 0), NPC flag (npc == 1), non-attackable
  // units (MonStats2.txt isAtt == 0 / UNITFLAG_CANBEATTACKED == 0), and critters (critter == 1)
  // are never valid hostile missile/skill/melee targets.
  if (Number.isInteger(classId) && classId >= 0 && classId < MONSTATS_113C_ROWS.length) {
    const monRow = MONSTATS_113C_ROWS[classId]
    if (monRow !== undefined) {
      if (monRow.align !== 0 || monRow.npc) return true
      if (
        !hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.ISATT) ||
        hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.CRITTER)
      ) {
        return true
      }
    }
  }
  return false
}

export function isFriendlyOrNonHostileMonsterImpl(
  this: ClientWorldInternal,
  m: ClientUnit,
  ignoreDead = false,
): boolean {
  if ((!ignoreDead && m.dead) || m.isNpc || m.ownerType === 'player') return true
  if ((m as ClientUnit & { readonly hasOwner?: boolean }).hasOwner === true || (m.ownerId !== undefined && m.ownerId !== 0)) return true
  if (m.states?.has(96) || m.states?.has(53)) return true
  if (this._merc && m.id === this._merc.mercId) return true
  if (this._pets.has(m.id)) return true
  if ((m as { align?: number }).align === 1 || (m as { align?: number }).align === 2) return true
  if ((m as { killable?: boolean }).killable === false) return true
  return isNonHostileMonsterClass(m.classId)
}

export function syncPlayerTownModesImpl(this: ClientWorldInternal): void {
  const inTown = isTownLevel(this.areaId)
  for (const unit of this._units.values()) {
    if (unit.unitType !== 'player') continue
    if (unit.mode === 1 || unit.mode === 5) {
      unit.mode = inTown ? 5 : 1
    } else if (unit.mode === 2 || unit.mode === 6) {
      unit.mode = inTown ? 6 : 2
    }
  }
}

/**
 * Monsters a missile step `(prevX, prevY) -> (x, y)` can possibly collide with, nearest to the step origin first.
 *
 * Equivalent to sorting every monster by distance and testing each one, minus the monsters the #10389 footprint
 * cannot reach from this step (`missileStepMayReachSubtile113c`): the per-missile cost follows the few monsters
 * next to the step instead of every monster of the level.
 */
export function collectMissileStepCollisionCandidatesInto(
  monsters: Iterable<ClientUnit>,
  prevX: number,
  prevY: number,
  x: number,
  y: number,
  candidates: ClientUnit[],
): void {
  candidates.length = 0
  for (const m of monsters) {
    if (missileStepMayReachSubtile113c(prevX, prevY, x, y, m.x, m.y)) candidates.push(m)
  }
  if (candidates.length > 1) {
    candidates.sort((a, b) => {
      const adx = a.x - prevX
      const ady = a.y - prevY
      const bdx = b.x - prevX
      const bdy = b.y - prevY
      return adx * adx + ady * ady - (bdx * bdx + bdy * bdy)
    })
  }
}

export function collectMissileStepCollisionCandidates(
  monsters: Iterable<ClientUnit>,
  prevX: number,
  prevY: number,
  x: number,
  y: number,
): ClientUnit[] {
  const candidates: ClientUnit[] = []
  collectMissileStepCollisionCandidatesInto(monsters, prevX, prevY, x, y, candidates)
  return candidates
}

/** Sweeps the missile step segment against hostile and friendly unit footprints using the per-tick spatial grid and scratch buffer. Returns `true` if the missile exited early. */
export function stepMissileUnitCollision(
  this: ClientWorldInternal,
  unit: ClientUnit,
  stepMissileRow: CachedStepMissileRow,
  cltRow: MissileCltColsRow113c | undefined,
  prevX: number,
  prevY: number,
  prevAgeTicks: number,
  missileCollideType: number,
  missileSize: number,
  effHitFunc: number,
): boolean {
    // 1.13c unit collision is the D2Common #10389 footprint (0x6fdcf6a0) of Missiles.txt Size against the target's
    // sub-tile SizeX at each sub-tile of the step (missile-size-footprint-113c.ts), shared with the server (#1502).
    const curX = unit.x
    const curY = unit.y
    const tickCache = worldMissileTickCaches.get(this)
    const tickCacheValid =
      tickCache !== undefined &&
      tickCache.active &&
      tickCache.frameCount === this.frameCount &&
      tickCache.monstersSize === this._monsters.size &&
      tickCache.mercId === (this._merc ? this._merc.mercId : -1) &&
      tickCache.petsSize === this._pets.size
    let hitResolvedThisTick = false
    if (effHitFunc === 40) {
      // 1.13c D2Client.dll MissCltHitFunc[40] (`0x6FB60570`, `healingbolt` #357, CollideFriend=1):
      const targets = this._units.playerAndMonsterUnits()
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i]!
        if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
        if (isUnitDead113c(target)) continue
        if (target.unitType === unit.ownerType && target.id === unit.ownerId) continue
        if (!evaluateCltHit40HealingBolt113c(this, unit, target)) continue
        const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, true)
        if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
        if (
          checkMissileSubtileRayFootprintOverlap113c(
            prevX,
            prevY,
            curX,
            curY,
            target.x,
            target.y,
            missileSize,
            this.getUnitSizeX(target),
          )
        ) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted) {
            recordMissileHitUnit(unit, target.id)
            hitResolvedThisTick = true
          }
          if (
            accepted &&
            consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
          ) {
            return true
          }
          if (hitResolvedThisTick) break
        }
      }
    } else if (missileCollideType !== 1 && (effHitFunc === 9 || stepMissileRow?.collideFriend || cltRow?.collideFriend)) {
      const targets = this._units.playerAndMonsterUnits()
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i]!
        if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
        if (isUnitDead113c(target)) continue
        if (target.unitType === unit.ownerType && target.id === unit.ownerId) continue
        if (!isFriendlyTargetForMissile113c(this, unit, target)) continue
        const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, true)
        if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
        if (
          checkMissileSubtileRayFootprintOverlap113c(
            prevX,
            prevY,
            curX,
            curY,
            target.x,
            target.y,
            missileSize,
            this.getUnitSizeX(target),
          )
        ) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            recordMissileHitUnit(unit, target.id)
            hitResolvedThisTick = true
          }
          if (
            accepted &&
            consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
          ) {
            return true
          }
          // 1.13c D2Client.dll 0x6FB61A0B..0x6FB61AC5: CltDo[1] handles at most ONE unit collision per tick.
          if (hitResolvedThisTick) break
        }
      }
    }
    if (!hitResolvedThisTick && missileCollideType === 1 && effHitFunc !== 40) {
      // 1.13c D2Client.dll MissileCltCollideFuncs[1] (`0x6FB61200`, mask `0x84`):
      const ownerPlayerId = unit.ownerType === 'player' ? (unit.ownerId ?? this.selfId) : undefined
      const allowFriendlyPlayer = Boolean(stepMissileRow?.collideFriend || cltRow?.collideFriend)
      const players = this._units.playerUnits()
      for (let i = 0; i < players.length; i += 1) {
        const target = players[i]!
        if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
        if (isUnitDead113c(target)) continue
        if (ownerPlayerId !== undefined) {
          if (target.id === ownerPlayerId) continue
          if (!allowFriendlyPlayer) {
            const isHostile =
              typeof this.testPlayerRelationBit === 'function' &&
              this.testPlayerRelationBit(ownerPlayerId, target.id, 0x08)
            if (!isHostile) continue
          }
        }
        const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
        if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
        if (
          checkMissileSubtileRayFootprintOverlap113c(
            prevX,
            prevY,
            curX,
            curY,
            target.x,
            target.y,
            missileSize,
            this.getUnitSizeX(target),
          )
        ) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            recordMissileHitUnit(unit, target.id)
            hitResolvedThisTick = true
          }
          if (
            accepted &&
            consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
          ) {
            return true
          }
          if (hitResolvedThisTick) break
        }
      }
      if (!hitResolvedThisTick) {
        const allies: Iterable<ClientUnit> = tickCacheValid
          ? tickCache.alliedMonsters
          : this._monsters.values()
        for (const target of allies) {
          if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
          if (isUnitDead113c(target)) continue
          if (
            !tickCacheValid &&
            !(
              (this._merc && target.id === this._merc.mercId) ||
              this._pets.has(target.id) ||
              target.ownerType === 'player' ||
              isAlliedCombatMonster113c(this, target)
            )
          ) {
            continue
          }
          const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
          if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
          if (
            checkMissileSubtileRayFootprintOverlap113c(
              prevX,
              prevY,
              curX,
              curY,
              target.x,
              target.y,
              missileSize,
              this.getUnitSizeX(target),
            )
          ) {
            const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
            if (accepted || effHitFunc === 24) {
              recordMissileHitUnit(unit, target.id)
              hitResolvedThisTick = true
            }
            if (
              accepted &&
              consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
            ) {
              return true
            }
            if (hitResolvedThisTick) break
          }
        }
      }
    } else if (!hitResolvedThisTick && missileCollideType === 7 && effHitFunc !== 40) {
      // 1.13c 0x6FD2D928 CollideType 7 (mask 0x040): collides only with destructible missiles (`CanDestroy`).
      for (const other of this._units.values()) {
        if (other.unitType !== 'missile' || other.key === unit.key || isUnitDead113c(other)) continue
        if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, other.x, other.y)) continue
        ensureCachedMissileRows(other)
        const otherRow = other.cachedCltMissileRow
        if (!(otherRow as { canDestroy?: number | boolean } | undefined)?.canDestroy) continue
        const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, other, prevAgeTicks, false)
        if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
        if (
          checkMissileSubtileRayFootprintOverlap113c(
            prevX,
            prevY,
            curX,
            curY,
            other.x,
            other.y,
            missileSize,
            this.getUnitSizeX(other),
          )
        ) {
          const accepted = this.triggerMissileImpact(unit, other.x, other.y, false, other)
          if (accepted) {
            hitResolvedThisTick = true
            if (
              consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
            ) {
              return true
            }
            break
          }
        }
      }
    } else if (!hitResolvedThisTick && unit.ownerType === 'monster' && effHitFunc !== 40) {
      // 1.13c D2Client.dll 0x6FB611D0 -> 0x6FB61000: monster-owned missiles collide with players,
      // hireling merc, ALL player summons/pets, and allied combat monsters.
      const monsterOnlyCollideType = missileCollideType === 2 || missileCollideType === 5
      if (!monsterOnlyCollideType) {
        const players = this._units.playerUnits()
        for (let i = 0; i < players.length; i += 1) {
          const target = players[i]!
          if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
          if (isUnitDead113c(target)) continue
          const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
          if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
          if (
            checkMissileSubtileRayFootprintOverlap113c(
              prevX,
              prevY,
              curX,
              curY,
              target.x,
              target.y,
              missileSize,
              this.getUnitSizeX(target),
            )
          ) {
            const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
            if (accepted || effHitFunc === 24) {
              recordMissileHitUnit(unit, target.id)
              hitResolvedThisTick = true
            }
            if (
              accepted &&
              consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
            ) {
              return true
            }
            if (hitResolvedThisTick) break
          }
        }
      }
      if (!hitResolvedThisTick) {
        const allies: Iterable<ClientUnit> = tickCacheValid
          ? tickCache.alliedMonsters
          : this._monsters.values()
        for (const target of allies) {
          if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
          if (isUnitDead113c(target)) continue
          if (
            !tickCacheValid &&
            !(
              (this._merc && target.id === this._merc.mercId) ||
              this._pets.has(target.id) ||
              target.ownerType === 'player' ||
              isAlliedCombatMonster113c(this, target)
            )
          ) {
            continue
          }
          const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
          if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
          if (
            checkMissileSubtileRayFootprintOverlap113c(
              prevX,
              prevY,
              curX,
              curY,
              target.x,
              target.y,
              missileSize,
              this.getUnitSizeX(target),
            )
          ) {
            const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
            if (accepted || effHitFunc === 24) {
              recordMissileHitUnit(unit, target.id)
              hitResolvedThisTick = true
            }
            if (
              accepted &&
              consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
            ) {
              return true
            }
            if (hitResolvedThisTick) break
          }
        }
      }
    } else if (!hitResolvedThisTick && effHitFunc !== 40) {
      // Broad phase: query the per-tick 16×16 spatial hash grid when active (falls back to scratch scan outside tick).
      const useSharedScratch = !scratchMissileCandidatesInUse
      const candidates = useSharedScratch ? SCRATCH_MISSILE_CANDIDATES : []
      if (useSharedScratch) scratchMissileCandidatesInUse = true
      try {
        if (tickCacheValid) {
          tickCache.monsterGrid.queryStepInto(prevX, prevY, curX, curY, candidates)
        } else {
          collectMissileStepCollisionCandidatesInto(this._monsters.values(), prevX, prevY, curX, curY, candidates)
        }
        for (let i = 0; i < candidates.length; i += 1) {
          const target = candidates[i]!
          // 1.13c D2Client.dll 0x6FB61005..0x6FB61021: strictly reject dead/corpse targets (no 600ms grace window).
          if (isUnitDead113c(target)) continue
          if (this._merc && target.id === this._merc.mercId) continue
          if (this._pets.has(target.id) || target.ownerType === 'player') continue
          if (this.isFriendlyOrNonHostileMonster(target, true)) continue
          const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
          if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
          if (
            checkMissileSubtileRayFootprintOverlap113c(
              prevX,
              prevY,
              curX,
              curY,
              target.x,
              target.y,
              missileSize,
              this.getUnitSizeX(target),
            )
          ) {
            const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
            if (accepted || effHitFunc === 24) {
              recordMissileHitUnit(unit, target.id)
              hitResolvedThisTick = true
            }
            if (
              accepted &&
              consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
            ) {
              return true
            }
            if (hitResolvedThisTick) break
          }
        }
      } finally {
        if (useSharedScratch) {
          candidates.length = 0
          scratchMissileCandidatesInUse = false
        }
      }
      // 1.13c D2Client.dll 0x6FB611D0 -> 0x6FB61000 (`AreUnitsHostile`): also collide with hostile PvP players
      // (excluded for CollideType 2 and 5 which use monster-only mask `0x104`).
      if (
        !hitResolvedThisTick &&
        missileCollideType !== 2 &&
        missileCollideType !== 5 &&
        typeof this.testPlayerRelationBit === 'function'
      ) {
        const ownerPlayerId = unit.ownerId ?? this.selfId
        if (ownerPlayerId !== undefined) {
          const players = this._units.playerUnits()
          for (let i = 0; i < players.length; i += 1) {
            const target = players[i]!
            if (!missileStepMayReachSubtile113c(prevX, prevY, curX, curY, target.x, target.y)) continue
            if (target.id === ownerPlayerId || isUnitDead113c(target)) continue
            if (!this.testPlayerRelationBit(ownerPlayerId, target.id, 0x08)) continue
            const hitMask = evaluateMissileUnitHitMask113c(cltRow, unit, target, prevAgeTicks, false)
            if ((hitMask & MISSILE_HIT_CAN_COLLIDE) === 0) continue
            if (
              checkMissileSubtileRayFootprintOverlap113c(
                prevX,
                prevY,
                curX,
                curY,
                target.x,
                target.y,
                missileSize,
                this.getUnitSizeX(target),
              )
            ) {
              const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
              if (accepted || effHitFunc === 24) {
                recordMissileHitUnit(unit, target.id)
                hitResolvedThisTick = true
              }
              if (
                accepted &&
                consumeMissilePierceOrKillOnUnitHit(this, unit, (hitMask & MISSILE_HIT_DESTROY_ON_UNIT_HIT) !== 0)
              ) {
                return true
              }
              if (hitResolvedThisTick) break
            }
          }
        }
      }
    }
  return false
}
