/**
 * 1.13c D2Common missile `Size` footprint collision helper (originally extracted in Issue #1502;
 * pure 1.13c server kernel lives in `src/server/`). Coordinates are in `subtilePx` units per sub-tile.
 */

/**
 * 1.13c `D2Common.#10389` (`0x6FDCF6A0`, 9-case jump table at `0x6FDCF8E8`):
 * Subtile footprint overlap between a missile of size `missileSize` (`1..3`, `Missiles.txt` `Size`)
 * and a target unit of size `targetSize` (`1..3`, `MonStats2.txt` `SizeX` or `2` for players).
 */
export function checkMissileSizeFootprintOverlap113c(
  dxSub: number,
  dySub: number,
  missileSize: number,
  targetSize: number = 2,
): boolean {
  const mSize = Math.trunc(missileSize)
  const tSize = Math.trunc(targetSize)
  if (mSize < 1 || mSize > 3 || tSize < 1 || tSize > 3) {
    return false
  }
  const dx = Math.abs(dxSub)
  const dy = Math.abs(dySub)
  const caseIdx = (mSize - 1) * 3 + (tSize - 1)
  switch (caseIdx) {
    case 0: // (1, 1): dx == 0 && dy == 0
      return dx < 1 && dy < 1
    case 1: // (1, 2): dx + dy <= 1
    case 3: // (2, 1): dx + dy <= 1
      return dx + dy <= 1
    case 4: // (2, 2): dx + dy <= 2
      return dx + dy <= 2
    case 2: // (1, 3): dx <= 1 && dy <= 1
    case 6: // (3, 1): dx <= 1 && dy <= 1
      return dx <= 1 && dy <= 1
    case 5: // (2, 3): (dx <= 2 && dy <= 1) || (dy <= 2 && dx <= 1)
    case 7: // (3, 2): (dx <= 2 && dy <= 1) || (dy <= 2 && dx <= 1)
      return (dx <= 2 && dy <= 1) || (dy <= 2 && dx <= 1)
    case 8: // (3, 3): dx <= 2 && dy <= 2
      return dx <= 2 && dy <= 2
    default:
      return false
  }
}

/**
 * Allocation-free 1.13c `D2Common.#10229` (`PATH_StepMissile`) ray iterator:
 * halves `(dx, dy)` (`sar 1`) until both `|stepX| <= subtilePx` and `|stepY| <= subtilePx`,
 * invoking `visitor(x, y, stepIndex)` for each stepped point from `(x0, y0)` to `(x1, y1)`.
 * Stops early when `visitor` returns `false`.
 */
export function forEachMissileSubtileRayPoint113c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  visitor: (x: number, y: number, stepIndex: number) => boolean | void,
  subtilePx: number = 1,
): void {
  let stepX = x1 - x0
  let stepY = y1 - y0
  let steps = 1
  const limit = Math.max(1e-6, subtilePx)
  while ((Math.abs(stepX) > limit || Math.abs(stepY) > limit) && steps < 256) {
    stepX *= 0.5
    stepY *= 0.5
    steps <<= 1
  }
  if (visitor(x0, y0, 0) === false) return
  for (let i = 1; i <= steps; i++) {
    const px = i === steps ? x1 : x0 + stepX * i
    const py = i === steps ? y1 : y0 + stepY * i
    if (visitor(px, py, i) === false) return
  }
}

/**
 * 1.13c `D2Common.#10229` (`PATH_StepMissile`, `0x6FD80F80` -> `0x6FD5D420` -> `0x6FD5D580` / `0x6FD8E110`):
 * Halves `(dx, dy)` (`sar 1`) until both `|stepX| <= subtilePx` (`< 0x10000` in 16.16 fixed-point) and
 * `|stepY| <= subtilePx`, returning the sequence of stepped points from `(x0, y0)` to `(x1, y1)`.
 */
export function stepMissileSubtileRay113c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  subtilePx: number = 1,
): { readonly x: number; readonly y: number }[] {
  const points: { readonly x: number; readonly y: number }[] = []
  forEachMissileSubtileRayPoint113c(
    x0,
    y0,
    x1,
    y1,
    (x, y) => {
      points.push({ x, y })
    },
    subtilePx,
  )
  return points
}

/**
 * Check `0x6FDCF6A0` `Size` footprint overlap along a missile's per-tick movement segment `(x0, y0) -> (x1, y1)`.
 */
export function checkMissileSegmentFootprintOverlap113c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tx: number,
  ty: number,
  missileSize: number,
  targetSize: number = 2,
  subtilePx: number = 1,
  yAspect: number = 1,
): boolean {
  let stepX = x1 - x0
  let stepY = y1 - y0
  let steps = 1
  const limit = Math.max(1e-6, subtilePx)
  while ((Math.abs(stepX) > limit || Math.abs(stepY) > limit) && steps < 256) {
    stepX *= 0.5
    stepY *= 0.5
    steps <<= 1
  }
  for (let i = 0; i <= steps; i++) {
    const px = i === 0 ? x0 : i === steps ? x1 : x0 + stepX * i
    const py = i === 0 ? y0 : i === steps ? y1 : y0 + stepY * i
    const dxSub = Math.abs(tx - px) / subtilePx
    const dySub = Math.abs((ty - py) / yAspect) / subtilePx
    if (checkMissileSizeFootprintOverlap113c(dxSub, dySub, missileSize, targetSize)) {
      return true
    }
  }
  const segDx = x1 - x0
  const segDy = (y1 - y0) / yAspect
  const segLenSq = segDx * segDx + segDy * segDy
  if (segLenSq > 1e-6) {
    const relY = (ty - y0) / yAspect
    const t = Math.max(0, Math.min(1, ((tx - x0) * segDx + relY * segDy) / segLenSq))
    const cx = x0 + segDx * t
    const cy = y0 + (y1 - y0) * t
    const dxSub = Math.abs(tx - cx) / subtilePx
    const dySub = Math.abs((ty - cy) / yAspect) / subtilePx
    if (checkMissileSizeFootprintOverlap113c(dxSub, dySub, missileSize, targetSize)) {
      return true
    }
  }
  return false
}


/**
 * Sub-tile-grid form of the per-step footprint test for callers whose coordinates are already in sub-tiles (the
 * client world). 1.13c unit positions are 16.16 fixed-point and `#10389` compares the integer sub-tile parts
 * (`>> 16`), so both the stepped ray points (`stepMissileSubtileRay113c`, at most one sub-tile apart) and the target
 * are floored to their sub-tile before the `Size` / `SizeX` jump-table test.
 */
export function checkMissileSubtileRayFootprintOverlap113c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tx: number,
  ty: number,
  missileSize: number,
  targetSize: number = 2,
): boolean {
  const tSubX = Math.floor(tx)
  const tSubY = Math.floor(ty)
  let stepX = x1 - x0
  let stepY = y1 - y0
  let steps = 1
  while ((Math.abs(stepX) > 1 || Math.abs(stepY) > 1) && steps < 256) {
    stepX *= 0.5
    stepY *= 0.5
    steps <<= 1
  }
  for (let i = 0; i <= steps; i++) {
    const px = i === 0 ? x0 : i === steps ? x1 : x0 + stepX * i
    const py = i === 0 ? y0 : i === steps ? y1 : y0 + stepY * i
    if (checkMissileSizeFootprintOverlap113c(Math.floor(px) - tSubX, Math.floor(py) - tSubY, missileSize, targetSize)) {
      return true
    }
  }
  return false
}

/**
 * Largest sub-tile distance per axis at which `checkMissileSizeFootprintOverlap113c` can still report an overlap
 * (case `(3, 3)`: `dx <= 2 && dy <= 2`), plus one sub-tile of slack for the floating-point stepped ray points.
 */
export const MISSILE_FOOTPRINT_BROAD_PHASE_REACH_SUBTILES = 3

/**
 * Broad phase of {@link checkMissileSubtileRayFootprintOverlap113c}: `false` only when no `Size` / `SizeX` pair can
 * overlap, i.e. the target sub-tile is outside the sub-tile bounding box of the step segment grown by
 * {@link MISSILE_FOOTPRINT_BROAD_PHASE_REACH_SUBTILES}. Every stepped ray point lies on the segment, so a `false`
 * here implies the exact test is `false` too; a `true` still needs the exact test.
 */
export function missileStepMayReachSubtile113c(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tx: number,
  ty: number,
): boolean {
  const reach = MISSILE_FOOTPRINT_BROAD_PHASE_REACH_SUBTILES
  const tSubX = Math.floor(tx)
  if (tSubX < Math.floor(Math.min(x0, x1)) - reach || tSubX > Math.floor(Math.max(x0, x1)) + reach) return false
  const tSubY = Math.floor(ty)
  if (tSubY < Math.floor(Math.min(y0, y1)) - reach || tSubY > Math.floor(Math.max(y0, y1)) + reach) return false
  return true
}

const MISSILE_WALL_FOOTPRINT_SIZE_1: readonly (readonly [number, number])[] = Object.freeze([[0, 0]])
const MISSILE_WALL_FOOTPRINT_SIZE_2: readonly (readonly [number, number])[] = Object.freeze([
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
])
const MISSILE_WALL_FOOTPRINT_SIZE_3: readonly (readonly [number, number])[] = Object.freeze([
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
])

/**
 * 1.13c `D2Common.#10229` (`0x6FD80F80` `UNITS_GetUnitSizeX` -> `0x6FD5D420` -> `0x6FD9D760`
 * `COLLISION_TryMoveUnitCollisionMask` -> `0x6FD9CE00` `COLLISION_CheckMaskWithSize`):
 * Sub-tile `(dx, dy)` offsets tested against static wall / missile barrier collision masks when a
 * missile of `Missiles.txt` `Size` (`1..3`, stored in `pDynamicPath->dwUnitSize`) enters a new sub-tile:
 * - `Size <= 1`: single sub-tile `(0, 0)`
 * - `Size === 2`: 5-cell `"+"` cross (`(0,0), (-1,0), (1,0), (0,-1), (0,1)`)
 * - `Size >= 3`: 9-cell `3x3` bounding box (`dx in -1..1, dy in -1..1`)
 */
export function getMissileSizeFootprintOffsets113c(
  missileSize: number,
): readonly (readonly [number, number])[] {
  const mSize = Math.trunc(missileSize)
  if (mSize >= 3) return MISSILE_WALL_FOOTPRINT_SIZE_3
  if (mSize === 2) return MISSILE_WALL_FOOTPRINT_SIZE_2
  return MISSILE_WALL_FOOTPRINT_SIZE_1
}
