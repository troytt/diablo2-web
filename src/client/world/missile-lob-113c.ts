/**
 * 1.13c D2Client lobbed missiles (thrown potions: SkillCltDoFunc[2] `0x6fb52f60` calls `0x6fb69a80` for item type 0x26;
 * Baal's monster spawn): create flags `0x521` with record `+0x24` = lob height (0x1e when the caller passes 0).
 *
 * ```
 * create 0x6fb630f0, flag 0x400 (0x6fb6359c): d = #10080(path, target) (0 -> 1);
 *        frames = (d << 16) / (dwVelocity << 4)  -> #10970 / #10558 (remaining = range = frames)
 * create, flag 0x100 (0x6fb635dc): 0x6fb77c80(m, N = frames, height = rec+0x24): trajectory flag 2, +0x48 = max(1, N),
 *        z = height << 11, az = -0x1000 when unset, vz = (-z - (N * N * az) / 2) / N   (C truncating division)
 * ```
 */
import { createZeroTraj3d113c, type Traj3dZ } from './quest-fx-horadric-113c.ts'

/** `0x6fb69b0a`: lob height when the caller passes 0. */
export const LOB_DEFAULT_HEIGHT = 0x1e
/** `0x6fb77cc5`: default z acceleration of a lob trajectory. */
export const LOB_DEFAULT_AZ = -0x1000

/** Flight frames of a lobbed missile (create flag 0x400) for a distance in sub-tiles and dwVelocity (Vel*256*75/100). */
export function lobFrames(distSubTiles: number, dwVelocity: number): number {
  const d = Math.max(1, Math.trunc(distSubTiles))
  if (!Number.isFinite(dwVelocity) || dwVelocity <= 0) return 1
  return Math.max(1, Math.trunc((d << 16) / (dwVelocity << 4)))
}

/**
 * `D2Client.dll 0x6FB77C80..0x6FB77CF3`: initializes a ballistic lob arc in place on `traj`:
 * - sets flag `0x02` (`ballisticCountdown = true`) and `[+0x48] = max(1, frames | 0)`
 * - zeroes `x`, `y`, `vx`, `vy` and writes `z = (height | 0) << 11`
 * - preserves any non-zero caller-configured `az` (`[+0x24]`), defaulting to `-0x1000` only when `az == 0`
 * - preserves unrelated flags/fields (e.g. `bounce`, `bouncesRemaining`, `restitutionPct`, `ax`, `ay`, targets)
 * - computes 32-bit truncating `vz = trunc((-z - trunc(n * n * az / 2)) / n)`.
 */
export function initBallisticLobTraj3d113c(
  traj: Traj3dZ,
  frames: number,
  height = LOB_DEFAULT_HEIGHT,
): Traj3dZ {
  const rawFrames = Math.trunc(frames) | 0
  const n = rawFrames >= 1 ? rawFrames : 1
  const z = (Math.trunc(height) | 0) << 11
  const existingAz = Math.trunc(traj.az) | 0
  const effAz = existingAz !== 0 ? existingAz : LOB_DEFAULT_AZ
  const nnAz = Math.imul(Math.imul(n, n), effAz)
  const half = (nnAz / 2) | 0
  const vz = (((-z - half) | 0) / n) | 0
  traj.ballisticCountdown = true
  traj.ballisticFrames = n
  traj.x = 0
  traj.y = 0
  traj.z = z
  traj.vx = 0
  traj.vy = 0
  traj.vz = vz
  traj.az = effAz
  return traj
}

/** `0x6fb77c80`: allocates and initializes a fresh ballistic lob trajectory (`flags |= 0x2`, `ballisticFrames = max(1, frames)`, `az = az || -0x1000`). */
export function lobTraj3d(frames: number, height = LOB_DEFAULT_HEIGHT, az = LOB_DEFAULT_AZ): Traj3dZ {
  const traj = createZeroTraj3d113c()
  traj.az = Math.trunc(az) | 0
  return initBallisticLobTraj3d113c(traj, frames, height)
}
