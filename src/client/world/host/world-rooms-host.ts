/**
 * Revealed-room spatial index, room-seed, and area-transition helpers for `ClientWorld`.
 */

import { type D2SeedStrc, SEED_InitLowSeed, SEED_InitSeed, SEED_RollRandomNumber } from '../../../common/rng/d2-rng.ts'
import { getLevelLighting } from '../../../common/world/levels-meta.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { ClientUnit } from '../client-unit.ts'
import { isWorldstoneShakeLevel } from '../quest-fx-worldstone-113c.ts'
import { getPortalLevelBit113c } from '../world-skill-state-tables.ts'
import { packSubTile, REVEALED_ROOM_BUCKET_SIZE, type RevealedRoomRectEntry } from './tracked-string-set.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

export function setAreaId(ctx: ClientWorldHostContext, value: number): void {
  if (ctx._areaId !== 0 && value !== 0 && ctx._areaId !== value) {
    ctx._waypointOpen = false
    ctx._waypointUnitId = null
    if (
      !(isWorldstoneShakeLevel(ctx._areaId) && isWorldstoneShakeLevel(value)) &&
      (ctx._screenShake.active || ctx._screenShakeSoundActive)
    ) {
      ctx.clearScreenShake()
    }
  }
  ctx._areaId = value
}

/**
 * `D2Client.dll 0x6FACBE90` (`PlayerOnRoomChanged`):
 * - ORs exact 16-level `D2Common.#10805` portal bit into `this._self.portalFlags` (`pPlayerData+0x2C`).
 * - Detects `wasTown && !nowTown` (`[0x6FBCB7FC]` 1 -> 0) and runs `0x6FAFA3D0` cleanup
 *   (closes active NPC interaction, clears NPC motion lock, marks town NPC welcome-back classIds).
 * - Caches per-room LOS-draw flag (`D2Common.#10685`, `[0x6FBCBF74]`).
 */
export function onPlayerRoomChanged0x6FACBE90(ctx: ClientWorldHostContext, levelId: number, roomLosDraw?: boolean): void {
  if (!Number.isInteger(levelId) || levelId <= 0) return
  if (levelId === ctx._lastRoomChangeAreaId) return
  const prevWasTown = ctx._wasPlayerInTown
  const nowIsTown = isTownLevel(levelId)
  ctx._lastRoomChangeAreaId = levelId
  ctx._wasPlayerInTown = nowIsTown
  // D2Client.dll 0x6FACBE90 -> D2Common.#10805 -> #10187: OR exact 16-level portal bit into pPlayerData+0x2C.
  const pBit = getPortalLevelBit113c(levelId)
  if (pBit !== 0) {
    ctx._self.portalFlags = (ctx._self.portalFlags | pBit) >>> 0
  }
  // D2Common.#10685 (0x6FD8BDA0): indoor/maze rooms (dwPresetType==1) or LOSDraw-flagged preset rooms -> true; outdoor -> false.
  ctx._roomLosDrawFlag = roomLosDraw !== undefined ? roomLosDraw : (getLevelLighting(levelId)?.isInside === true)
  // 0x6FACBEDB..0x6FACBEFD -> 0x6FAFA3D0: town -> non-town transition clears lingering NPC interact & sets welcome-back classIds.
  if (prevWasTown && !nowIsTown) {
    if (ctx._npcInteraction.npcId !== null) {
      const activeNpcId = ctx._npcInteraction.npcId
      ctx.npcMotion.setNpcInteractionLock(activeNpcId, false)
      ctx._s2cReplayShopOpen = false
      ctx._containers.clearShop()
      ctx._npcInteraction = {
        ...ctx._npcInteraction,
        npcId: null,
        infoNpcId: null,
        unitType: undefined,
        window: 'none',
        activeWindow: 'none',
        npcInfoRaw: undefined,
        npcTalkRaw: undefined,
        messages: undefined,
        allMessages: undefined,
        hadWantsInteract: undefined,
      }
    }
    // D2Client.dll 0x6FACBE90 does NOT write 0x6FBA37BA (+0x12, `_npcWelcomeBackFlags`);
    // byte +0x12 is populated solely by S2C 0x91 (0x6FAF5E10).
  }
}

/** True when at least one currently revealed room belongs to a town level. */
export function getHasRevealedTownRoom(ctx: ClientWorldHostContext): boolean {
  if (ctx._revealedRooms.size === 0) return false
  ensureRevealedRoomsIndex(ctx)
  return ctx._hasRevealedTownRoom
}

const revealedRoomBucketCountsCache = new WeakMap<object, Map<number, number>>()

function ensureRevealedRoomsIndex(ctx: ClientWorldHostContext): void {
  if (
    ctx._revealedRoomsIndexRev === ctx._revealedRooms.revision &&
    ctx._revealedRoomsIndexedSeedRev === ctx._revealedRoomsSeedRev
  ) {
    return
  }
  const buckets = ctx._revealedRoomSpatialBuckets
  const entries = ctx._revealedRoomEntries
  if (ctx._revealedRooms.size === 0) {
    if (buckets.size > 0) buckets.clear()
    if (entries.length > 0) entries.length = 0
    ctx._hasRevealedTownRoom = false
    ctx._revealedRoomsIndexRev = ctx._revealedRooms.revision
    ctx._revealedRoomsIndexedSeedRev = ctx._revealedRoomsSeedRev
    return
  }
  let counts = revealedRoomBucketCountsCache.get(buckets)
  if (counts === undefined) {
    counts = new Map<number, number>()
    revealedRoomBucketCountsCache.set(buckets, counts)
  } else if (counts.size > 0) {
    counts.clear()
  }
  let entryCount = 0
  ctx._hasRevealedTownRoom = false
  for (const key of ctx._revealedRooms) {
    let areaId: number
    let subX: number
    let subY: number
    let subW: number
    let subH: number
    const seeded = ctx._revealedRoomSeeds.get(key)
    if (seeded && seeded.areaId > 0) {
      areaId = seeded.areaId
      subX = seeded.subX
      subY = seeded.subY
      subW = seeded.subW
      subH = seeded.subH
    } else {
      const firstColon = key.indexOf(':')
      const secondColon = key.indexOf(':', firstColon + 1)
      if (firstColon <= 0 || secondColon <= firstColon) continue
      areaId = Number(key.slice(0, firstColon))
      const rx = Number(key.slice(firstColon + 1, secondColon))
      const ry = Number(key.slice(secondColon + 1))
      if (!(areaId > 0)) continue
      subX = rx * 5
      subY = ry * 5
      subW = 40
      subH = 40
    }
    if (isTownLevel(areaId)) ctx._hasRevealedTownRoom = true
    const entry: RevealedRoomRectEntry = {
      key,
      areaId,
      subX,
      subY,
      subW,
      subH,
      maxX: subX + subW,
      maxY: subY + subH,
    }
    entries[entryCount++] = entry
    const minBx = Math.floor(subX / REVEALED_ROOM_BUCKET_SIZE)
    const maxBx = Math.floor((entry.maxX - 1) / REVEALED_ROOM_BUCKET_SIZE)
    const minBy = Math.floor(subY / REVEALED_ROOM_BUCKET_SIZE)
    const maxBy = Math.floor((entry.maxY - 1) / REVEALED_ROOM_BUCKET_SIZE)
    for (let by = minBy; by <= maxBy; by += 1) {
      for (let bx = minBx; bx <= maxBx; bx += 1) {
        const bKey = packSubTile(bx, by)
        let bucket = buckets.get(bKey)
        if (bucket === undefined) {
          bucket = []
          buckets.set(bKey, bucket)
        }
        const writeIdx = counts.get(bKey) ?? 0
        bucket[writeIdx] = entry
        counts.set(bKey, writeIdx + 1)
      }
    }
  }
  if (entries.length > entryCount) entries.length = entryCount
  if (buckets.size > 0) {
    for (const [bKey, bucket] of buckets) {
      const used = counts.get(bKey) ?? 0
      if (used === 0) {
        buckets.delete(bKey)
      } else if (bucket.length > used) {
        bucket.length = used
      }
    }
  }
  ctx._revealedRoomsIndexRev = ctx._revealedRooms.revision
  ctx._revealedRoomsIndexedSeedRev = ctx._revealedRoomsSeedRev
}

/**
 * Distinct area ids of the rooms currently revealed by the server (`0x07` minus `0x08`), in
 * first-seen order. Used to resolve which level contains the player's server position (#539).
 */
export function getRevealedAreaIds(ctx: ClientWorldHostContext): number[] {
  if (ctx._revealedAreaIdsCache === null) {
    const out: number[] = []
    for (const key of ctx._revealedRooms) {
      const areaId = Number(key.slice(0, key.indexOf(':')))
      if (areaId > 0 && !out.includes(areaId)) out.push(areaId)
    }
    ctx._revealedAreaIdsCache = out
  }
  return ctx._revealedAreaIdsCache
}

/**
 * Resolves the `areaId` of the revealed room (`0x07`) containing world sub-tile `(subX, subY)`.
 * Uses the exact DRLG room rectangle (`subX, subY, subW, subH`) when registered via
 * `setRevealedRoomSeed` (since `LvlMaze.txt` / `LvlPrest.txt` rooms can be 8×8, 12×12, 16×16,
 * 24×24, etc. floor-tiles), falling back to an 8×8 floor-tile (`40×40` sub-tile) box otherwise.
 */
export function resolveAreaFromRevealedRooms(ctx: ClientWorldHostContext, subX: number, subY: number): number {
  if (ctx._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return 0
  ensureRevealedRoomsIndex(ctx)
  const bucket = ctx._revealedRoomSpatialBuckets.get(
    packSubTile(
      Math.floor(subX / REVEALED_ROOM_BUCKET_SIZE),
      Math.floor(subY / REVEALED_ROOM_BUCKET_SIZE),
    ),
  )
  if (bucket === undefined) return 0
  for (let i = 0; i < bucket.length; i += 1) {
    const e = bucket[i]!
    if (subX >= e.subX && subX < e.maxX && subY >= e.subY && subY < e.maxY) {
      return e.areaId
    }
  }
  return 0
}

/** Sub-tile rectangle and level of the revealed room (`0x07`) containing `(subX, subY)`. */
function findRevealedRoomRect(ctx: ClientWorldHostContext, subX: number, subY: number): { areaId: number; subX: number; subY: number; subW: number; subH: number } | undefined {
  if (ctx._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return undefined
  ensureRevealedRoomsIndex(ctx)
  const bucket = ctx._revealedRoomSpatialBuckets.get(
    packSubTile(
      Math.floor(subX / REVEALED_ROOM_BUCKET_SIZE),
      Math.floor(subY / REVEALED_ROOM_BUCKET_SIZE),
    ),
  )
  if (bucket === undefined) return undefined
  for (let i = 0; i < bucket.length; i += 1) {
    const e = bucket[i]!
    if (subX >= e.subX && subX < e.maxX && subY >= e.subY && subY < e.maxY) {
      return e
    }
  }
  return undefined
}

/** Returns all revealed room sub-tile rectangles (`S2C 0x07`) for `D2Common.#10334` path computation. */
export function getRevealedRoomRects(ctx: ClientWorldHostContext): readonly {
  readonly areaId: number
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
}[] {
  if (ctx._revealedRooms.size === 0) return []
  ensureRevealedRoomsIndex(ctx)
  return ctx._revealedRoomEntries.slice()
}

/**
 * `D2Client.dll 0x6FAB1400(pRoom, x, y)` for the room of a unit standing at `(fromX, fromY)`:
 * that room itself when it contains `(x, y)` (0x6FAB1411..0x6FAB142F), else the first of its near rooms
 * (`D2Common.#10383`: the rooms bordering it) containing the point (0x6FAB1445..0x6FAB1488), else `NULL`.
 * Returns `{ fromArea, targetArea }` as level ids with `0` standing for a `NULL` room.
 */
export function resolveNearRoom0x6FAB1400(ctx: ClientWorldHostContext, fromX: number, fromY: number, x: number, y: number): { readonly fromArea: number; readonly targetArea: number } {
  const from = findRevealedRoomRect(ctx, Math.floor(fromX), Math.floor(fromY))
  if (!from) return { fromArea: 0, targetArea: 0 }
  const px = Math.trunc(x)
  const py = Math.trunc(y)
  const contains = (r: { subX: number; subY: number; subW: number; subH: number }): boolean =>
    px >= r.subX && px < r.subX + r.subW && py >= r.subY && py < r.subY + r.subH
  if (contains(from)) return { fromArea: from.areaId, targetArea: from.areaId }
  for (const r of ctx._revealedRoomEntries) {
    const borders =
      r.subX <= from.subX + from.subW &&
      from.subX <= r.maxX &&
      r.subY <= from.subY + from.subH &&
      from.subY <= r.maxY
    if (borders && contains(r)) return { fromArea: from.areaId, targetArea: r.areaId }
  }
  return { fromArea: from.areaId, targetArea: 0 }
}

/**
 * Resolves the revealed room key (`"${areaId}:${tileX}:${tileY}"`) containing `(subX, subY)`,
 * or `''` if no revealed room covers that coordinate. Used by `CommandMapper` (`0x6FB01F13`)
 * to detect room transitions for the 500ms warp-tile hover debounce.
 */
export function resolveRoomKeyAt(ctx: ClientWorldHostContext, subX: number, subY: number): string {
  if (ctx._revealedRooms.size === 0 || (subX === 0 && subY === 0)) return ''
  ensureRevealedRoomsIndex(ctx)
  const bucket = ctx._revealedRoomSpatialBuckets.get(
    packSubTile(
      Math.floor(subX / REVEALED_ROOM_BUCKET_SIZE),
      Math.floor(subY / REVEALED_ROOM_BUCKET_SIZE),
    ),
  )
  if (bucket === undefined) return ''
  for (let i = 0; i < bucket.length; i += 1) {
    const e = bucket[i]!
    if (subX >= e.subX && subX < e.maxX && subY >= e.subY && subY < e.maxY) {
      return e.key
    }
  }
  return ''
}

/**
 * 1.13c `DUNGEON_AllocRoom1` (`0x6fd8c720`) / `DRLGROOM_AllocRoom1` (`0x6fd7e27c`):
 * registers the active client room's `pRoom1->pSeed` (`[+0x6c, +0x70]`, initialized via
 * `SEED_InitLowSeed(&pRoom1->pSeed, roomInitSeed)`) so units spawned inside the room derive
 * their `unit->pSeed` from `pRoom1->pSeed` (`0x6fb57400` / `0x6fb57630` / `0x6fb57780`).
 */
export function setRevealedRoomSeed(ctx: ClientWorldHostContext, areaId: number, tileX: number, tileY: number, roomInitSeed: number, subX = tileX * 5, subY = tileY * 5, subW = 40, subH = 40, seededFromDrlg = true): void {
  const key = `${areaId}:${tileX}:${tileY}`
  const existing = ctx._revealedRoomSeeds.get(key)
  if (existing && (existing.seededFromDrlg || !seededFromDrlg)) {
    return
  }
  const seed: D2SeedStrc = { lo: 1, hi: 666 }
  SEED_InitLowSeed(seed, roomInitSeed)
  ctx._revealedRoomSeeds.set(key, {
    areaId,
    tileX,
    tileY,
    subX,
    subY,
    subW,
    subH,
    seed,
    seededFromDrlg,
  })
  ctx._revealedRoomsSeedRev += 1
  if (
    areaId > 0 &&
    areaId !== ctx.areaId &&
    (ctx._self.x !== 0 || ctx._self.y !== 0) &&
    ctx._self.x >= subX &&
    ctx._self.x < subX + subW &&
    ctx._self.y >= subY &&
    ctx._self.y < subY + subH
  ) {
    ctx.areaId = areaId
    ctx.syncPlayerTownModes()
  }
}

/**
 * 1.13c client unit creation seed chain:
 * - `UNITS_AllocUnit` (`0x6fd85e10`) sets `SEED_InitSeed(&unit->pSeed)` (`{ lo: 1, hi: 666 }`).
 * - `S2C 0x51` (`0x6fb57400` @ `0x6fb57475..0x6fb574bd`), `S2C 0x59` (`0x6fb57630` @ `0x6fb576ac..0x6fb576fc`),
 *   and `S2C 0xAC` (`0x6fb57780` @ `0x6fb57816..0x6fb5785d`) look up `pRoom1 = DUNGEON_GetRoomAtPosition(gpAct, x, y)`
 *   and, if found, roll `nextLo = SEED_RollRandomNumber(&pRoom1->pSeed)` and call
 *   `SEED_InitLowSeed(&unit->pSeed, nextLo)`.
 */
export function seedUnitFromActiveRoom(ctx: ClientWorldHostContext, unit: ClientUnit, existed: boolean): void {
  // 0x6FB57360 replaces existing server units (object/tile/player/non-merc monster) with a fresh instance
  // (existed = false), while own-merc reuse keeps the existing unit and skips re-seeding.
  if (existed && unit.unitType !== 'object' && unit.unitType !== 'tile') {
    return
  }
  SEED_InitSeed(unit.seed)
  unit.initSeed = 1
  if (unit.x !== 0 || unit.y !== 0) {
    for (const room of ctx._revealedRoomSeeds.values()) {
      if (
        unit.x >= room.subX &&
        unit.x < room.subX + room.subW &&
        unit.y >= room.subY &&
        unit.y < room.subY + room.subH
      ) {
        const nextLo = SEED_RollRandomNumber(room.seed) >>> 0
        unit.initSeed = nextLo
        SEED_InitLowSeed(unit.seed, nextLo)
        break
      }
    }
  }
  if (unit.unitType === 'monster') ctx.initMonsterPaletteIndex(unit)
}
