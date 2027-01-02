/**
 * Isometric Camera & D2R Y-up Coordinate Math (`src/client/render/d2r-vfx/vfx-camera.ts`).
 *
 * Verified D2R coordinate scale (`kb/mod/d2r-popcornfx-v2-format.md` §5):
 *   - 1 D2R unit = 1 foot; 1 sub-tile = 2.0 D2R units; 1 DT1 tile = 10.0 D2R units.
 *   - PopcornFX & D2R JSON are Y-up (`axis_system = (1, 3, 4, 0)`).
 *   - Classic D2 2:1 isometric projection:
 *       worldX = (subX - subY) * 16 + originX
 *       worldY = (subX + subY) * 8  + originY - liftY
 *   - Defining `pkfxX = worldX / 16 + worldY / 8` and `pkfxZ = worldY / 8 - worldX / 16`
 *     cancels `(originX, originY)` automatically while preserving exact `2.0 ft / sub-tile`
 *     scale:
 *       worldX = (pkfxX - pkfxZ) * 8
 *       worldY = (pkfxX + pkfxZ) * 4 - pkfxY * PKFX_PX_PER_FOOT_Y
 *   - Exact 30° orthographic vertical scale (`SIN_PITCH = 0.5, COS_PITCH = sqrt(3)/2`):
 *     horizontal scale = `8 * sqrt(2) = 11.3137085 px/ft`,
 *     vertical scale   = `8 * sqrt(2) * cos(30°) = 9.79795897 px/ft`,
 *     keeping 3D spheres (`Frozen Orb`, `PolarSphere_2ft`) strictly circular.
 *
 * Strictly decoupled from `d2r-ui` (zero cross-imports).
 */

import type { D2rVfxTransform3D } from '../../../common/d2r-vfx/vfx-manifest.ts'
import type { PkfxTransform, PkfxViewFrame } from '../../../common/d2r-vfx/pkfx-types.ts'

export const PKFX_FEET_PER_SUBTILE = 2.0
export const PKFX_PX_PER_FOOT_HORIZ = 8 * Math.SQRT2 // 11.3137085
export const PKFX_SIN_PITCH = 0.5
export const PKFX_COS_PITCH = Math.sqrt(3) * 0.5 // 0.8660254
export const PKFX_PX_PER_FOOT_Y = PKFX_PX_PER_FOOT_HORIZ * PKFX_COS_PITCH // 9.79795897

/** Camera basis vectors in D2R Y-up feet (camera at SE-high `(+X,+Y,+Z)`, looking NW-down `(-X,-Y,-Z)`). */
export const CAM_SIDE_X = Math.SQRT1_2
export const CAM_SIDE_Y = 0
export const CAM_SIDE_Z = -Math.SQRT1_2

// Forward points into the screen (-worldY north, -altitude down): -(1, 0, 1)/sqrt(2)*cos(30°) + (0, -1, 0)*sin(30°).
// Satisfies proj(CAM_FWD).xy == (0, 0), CAM_FWD · CAM_UP == 0, and CAM_SIDE × CAM_UP == -CAM_FWD.
export const CAM_FWD_X = -Math.SQRT1_2 * PKFX_COS_PITCH
export const CAM_FWD_Y = -PKFX_SIN_PITCH
export const CAM_FWD_Z = -Math.SQRT1_2 * PKFX_COS_PITCH

// Screen-up points toward -worldY (-screenY): -(1, 0, 1)/sqrt(2)*sin(30°) + (0, 1, 0)*cos(30°)
export const CAM_UP_X = -Math.SQRT1_2 * PKFX_SIN_PITCH
export const CAM_UP_Y = PKFX_COS_PITCH
export const CAM_UP_Z = -Math.SQRT1_2 * PKFX_SIN_PITCH

const INV_SQRT2 = Math.SQRT1_2

export type MutablePkfxTransform = {
  -readonly [K in keyof PkfxTransform]: PkfxTransform[K]
}

/** Zero-allocation variant of {@link worldPxToPkfx} writing into `out`. */
export function worldPxToPkfxInto(
  worldX: number,
  worldY: number,
  altitudePx: number,
  out: [number, number, number],
): void {
  out[0] = worldX * (1 / 16) + worldY * (1 / 8)
  out[1] = altitudePx / PKFX_PX_PER_FOOT_Y
  out[2] = worldY * (1 / 8) - worldX * (1 / 16)
}

/** Convert scene world pixel coords + pixel altitude into D2R Y-up feet. */
export function worldPxToPkfx(
  worldX: number,
  worldY: number,
  altitudePx: number,
): readonly [number, number, number] {
  const px = worldX * (1 / 16) + worldY * (1 / 8)
  const py = altitudePx / PKFX_PX_PER_FOOT_Y
  const pz = worldY * (1 / 8) - worldX * (1 / 16)
  return [px, py, pz]
}

/** Project D2R Y-up feet back to scene world pixels and isometric ground sortY. */
export function pkfxToWorldPx(
  x: number,
  y: number,
  z: number,
): { readonly worldX: number; readonly worldY: number; readonly groundY: number } {
  const groundY = (x + z) * 4
  return {
    worldX: (x - z) * 8,
    worldY: groundY - y * PKFX_PX_PER_FOOT_Y,
    groundY,
  }
}

/** Convert a D2R Y-up foot position to level-local sub-tiles relative to `(isoOriginX, isoOriginY)`. */
export function pkfxToSubTile(
  x: number,
  z: number,
  isoOriginX: number,
  isoOriginY: number,
): readonly [number, number] {
  const wx = (x - z) * 8 - isoOriginX
  const wy = (x + z) * 4 - isoOriginY
  return [(wx * (1 / 16) + wy * (1 / 8)) * 0.5, (wy * (1 / 8) - wx * (1 / 16)) * 0.5]
}

/**
 * Compute a `PkfxViewFrame` centered around `(camX, camY)` in scene world pixels.
 * Places the virtual camera 200 ft behind the focal plane along `-CAM_FWD`.
 */
export function computePkfxViewFrame(camX: number, camY: number): PkfxViewFrame {
  const [fx, fy, fz] = worldPxToPkfx(camX, camY, 0)
  const dist = 200
  return {
    posX: fx - CAM_FWD_X * dist,
    posY: fy - CAM_FWD_Y * dist,
    posZ: fz - CAM_FWD_Z * dist,
    fwdX: CAM_FWD_X,
    fwdY: CAM_FWD_Y,
    fwdZ: CAM_FWD_Z,
    sideX: CAM_SIDE_X,
    sideY: CAM_SIDE_Y,
    sideZ: CAM_SIDE_Z,
    upX: CAM_UP_X,
    upY: CAM_UP_Y,
    upZ: CAM_UP_Z,
  }
}

/**
 * Convert D2R Y-up feet into a column-major 4x4 orthographic clip-space matrix
 * matching `SpriteRenderer`'s `gl_Position = vec4((pos - cam) * zoom / halfVp * vec2(1, -1), depth, 1)`.
 */
export function buildPkfxViewProjMatrix(
  camX: number,
  camY: number,
  viewportW: number,
  viewportH: number,
  texelScale: number,
  out: Float32Array,
): void {
  const sx = (2 * texelScale) / Math.max(1, viewportW)
  const sy = (-2 * texelScale) / Math.max(1, viewportH)
  // Depth maps view-forward distance into [-1, 1] for mesh self-occlusion (range ±400 ft around cam).
  const [cfx, , cfz] = worldPxToPkfx(camX, camY, 0)
  const camDepth = cfx * CAM_FWD_X + cfz * CAM_FWD_Z
  const sz = 1 / 400

  // worldX = 8*x - 8*z
  // worldY = 4*x - PKFX_PX_PER_FOOT_Y*y + 4*z
  // ndcX = (worldX - camX) * sx
  // ndcY = (worldY - camY) * sy
  // ndcZ = (dot(p, CAM_FWD) - camDepth) * sz
  // Column 0 (x)
  out[0] = 8 * sx
  out[1] = 4 * sy
  out[2] = CAM_FWD_X * sz
  out[3] = 0
  // Column 1 (y)
  out[4] = 0
  out[5] = -PKFX_PX_PER_FOOT_Y * sy
  out[6] = CAM_FWD_Y * sz
  out[7] = 0
  // Column 2 (z)
  out[8] = -8 * sx
  out[9] = 4 * sy
  out[10] = CAM_FWD_Z * sz
  out[11] = 0
  // Column 3 (translation)
  out[12] = -camX * sx
  out[13] = -camY * sy
  out[14] = -camDepth * sz
  out[15] = 1
}

/** Zero-allocation variant of {@link d2DirectionToQuat} writing `xyzw` into `out`. */
export function d2DirectionToQuatInto(
  direction: number,
  vx: number,
  vy: number,
  dirCount: number,
  out: [number, number, number, number],
): void {
  let dx = vx
  let dz = vy
  const speed = Math.hypot(dx, dz)
  if (speed > 1e-4) {
    dx /= speed
    dz /= speed
  } else {
    const ang = ((direction % dirCount) / dirCount) * Math.PI * 2
    const screenDx = -Math.sin(ang)
    const screenDy = Math.cos(ang)
    dx = (screenDx + screenDy) * INV_SQRT2
    dz = (screenDy - screenDx) * INV_SQRT2
  }
  const half = Math.atan2(dx, dz) * 0.5
  out[0] = 0
  out[1] = Math.sin(half)
  out[2] = 0
  out[3] = Math.cos(half)
}

/**
 * Convert a D2 direction index (0..31, 0 = screen-south) or velocity `(vx, vy)` in sub-tile units
 * into a D2R Y-up unit quaternion `xyzw` whose local `+Z` points along the travel direction.
 */
export function d2DirectionToQuat(
  direction: number,
  vx: number,
  vy: number,
  dirCount = 32,
): readonly [number, number, number, number] {
  let dx = vx
  let dz = vy
  const speed = Math.hypot(dx, dz)
  if (speed > 1e-4) {
    dx /= speed
    dz /= speed
  } else {
    // D2 direction 0 = South (+subX, +subY), advancing clockwise around screen:
    // dir/dirCount * 2pi: screen-dir angle clockwise from +Y (south)
    const ang = ((direction % dirCount) / dirCount) * Math.PI * 2
    const screenDx = -Math.sin(ang)
    const screenDy = Math.cos(ang)
    // Convert screen (dx, dy) to isometric sub-tile (dx, dz)
    dx = (screenDx + screenDy) * INV_SQRT2
    dz = (screenDy - screenDx) * INV_SQRT2
  }
  const yaw = Math.atan2(dx, dz)
  const half = yaw * 0.5
  return [0, Math.sin(half), 0, Math.cos(half)]
}

/** Multiply two quaternions `a * b` (`xyzw`). */
export function quatMul(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  const qx = aw * bx + ax * bw + ay * bz - az * by
  const qy = aw * by - ax * bz + ay * bw + az * bx
  const qz = aw * bz + ax * by - ay * bx + az * bw
  const qw = aw * bw - ax * bx - ay * by - az * bz
  const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
  return [qx * inv, qy * inv, qz * inv, qw * inv]
}

/** Rotate vector `v` by unit quaternion `q` (`xyzw`). */
export function quatRot(
  q: readonly [number, number, number, number],
  vx: number,
  vy: number,
  vz: number,
): readonly [number, number, number] {
  const [qx, qy, qz, qw] = q
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ]
}

/** Zero-allocation variant of {@link composePkfxTransform} writing directly into `out`. */
export function composePkfxTransformInto(
  basePos: readonly [number, number, number],
  baseQuat: readonly [number, number, number, number],
  local: D2rVfxTransform3D,
  inheritOnlyPosition: boolean,
  out: MutablePkfxTransform,
): void {
  const ax = inheritOnlyPosition ? 0 : baseQuat[0]
  const ay = inheritOnlyPosition ? 0 : baseQuat[1]
  const az = inheritOnlyPosition ? 0 : baseQuat[2]
  const aw = inheritOnlyPosition ? 1 : baseQuat[3]
  const lpx = local.position[0]
  const lpy = local.position[1]
  const lpz = local.position[2]
  const tx = 2 * (ay * lpz - az * lpy)
  const ty = 2 * (az * lpx - ax * lpz)
  const tz = 2 * (ax * lpy - ay * lpx)
  out.px = basePos[0] + lpx + aw * tx + (ay * tz - az * ty)
  out.py = basePos[1] + lpy + aw * ty + (az * tx - ax * tz)
  out.pz = basePos[2] + lpz + aw * tz + (ax * ty - ay * tx)
  const bx = local.orientation[0]
  const by = local.orientation[1]
  const bz = local.orientation[2]
  const bw = local.orientation[3]
  const qx = aw * bx + ax * bw + ay * bz - az * by
  const qy = aw * by - ax * bz + ay * bw + az * bx
  const qz = aw * bz + ax * by - ay * bx + az * bw
  const qw = aw * bw - ax * bx - ay * by - az * bz
  const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
  out.qx = qx * inv
  out.qy = qy * inv
  out.qz = qz * inv
  out.qw = qw * inv
  out.sx = local.scale[0]
  out.sy = local.scale[1]
  out.sz = local.scale[2]
}

/** Compose an entity base position/orientation with a D2R catalog binding's local `TransformDefinitionComponent`. */
export function composePkfxTransform(
  basePos: readonly [number, number, number],
  baseQuat: readonly [number, number, number, number],
  local: D2rVfxTransform3D,
  inheritOnlyPosition: boolean,
): PkfxTransform {
  const effBaseQ: readonly [number, number, number, number] = inheritOnlyPosition
    ? [0, 0, 0, 1]
    : baseQuat
  const [ox, oy, oz] = quatRot(effBaseQ, local.position[0], local.position[1], local.position[2])
  const q = quatMul(effBaseQ, local.orientation)
  return {
    px: basePos[0] + ox,
    py: basePos[1] + oy,
    pz: basePos[2] + oz,
    qx: q[0],
    qy: q[1],
    qz: q[2],
    qw: q[3],
    sx: local.scale[0],
    sy: local.scale[1],
    sz: local.scale[2],
  }
}

/** Build a column-major 4x4 TRS model matrix from position, unit quaternion `xyzw`, and scale. */
export function buildTrsMatrix(
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number, qw: number,
  sx: number, sy: number, sz: number,
  out: Float32Array,
): void {
  const x2 = qx + qx; const y2 = qy + qy; const z2 = qz + qz
  const xx = qx * x2; const xy = qx * y2; const xz = qx * z2
  const yy = qy * y2; const yz = qy * z2; const zz = qz * z2
  const wx = qw * x2; const wy = qw * y2; const wz = qw * z2
  out[0] = (1 - (yy + zz)) * sx
  out[1] = (xy + wz) * sx
  out[2] = (xz - wy) * sx
  out[3] = 0
  out[4] = (xy - wz) * sy
  out[5] = (1 - (xx + zz)) * sy
  out[6] = (yz + wx) * sy
  out[7] = 0
  out[8] = (xz + wy) * sz
  out[9] = (yz - wx) * sz
  out[10] = (1 - (xx + yy)) * sz
  out[11] = 0
  out[12] = px
  out[13] = py
  out[14] = pz
  out[15] = 1
}
