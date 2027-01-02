import type { SubTilePoint } from '../../common/path/pathfind.ts'
import HAZARDS from '../../common/skills/data/hostile-hazards.json'

export interface FlyingMissile {
  readonly name: string
  readonly x: number
  readonly y: number
  readonly vx: number
  readonly vy: number
  readonly ticksLeft: number
}

export interface Threat extends FlyingMissile {
  readonly radius: number
}

const HAZARD_RADIUS = HAZARDS.hazards as Readonly<Record<string, number>>
const BLAST_RADIUS = HAZARDS.blasts as Readonly<Record<string, number>>
const HARMLESS = new Set(HAZARDS.harmless)
const BOLT_RADIUS = 1.5
const BODY = 1
const HORIZON_TICKS = 14
const SAFETY = 1
const RINGS = [3, 5, 7]
const ANGLES = 16
const DODGE_OFFSETS_DX = new Float64Array(RINGS.length * ANGLES)
const DODGE_OFFSETS_DY = new Float64Array(RINGS.length * ANGLES)
{
  let idx = 0
  for (let r = 0; r < RINGS.length; r++) {
    const ring = RINGS[r]!
    for (let i = 0; i < ANGLES; i++) {
      const angle = (i * 2 * Math.PI) / ANGLES
      DODGE_OFFSETS_DX[idx] = Math.cos(angle) * ring
      DODGE_OFFSETS_DY[idx] = Math.sin(angle) * ring
      idx += 1
    }
  }
}

export function threatOf(missile: FlyingMissile): Threat | null {
  if (HARMLESS.has(missile.name)) return null
  const moving = Math.hypot(missile.vx, missile.vy) > 1e-3
  const radius = moving ? (BLAST_RADIUS[missile.name] ?? BOLT_RADIUS) : HAZARD_RADIUS[missile.name]
  return radius === undefined ? null : { ...missile, ticksLeft: moving ? Math.min(HORIZON_TICKS, Math.max(0, missile.ticksLeft)) : 0, radius }
}

export function hits(threat: Threat, at: SubTilePoint, margin = 0): boolean {
  const px = at.x - threat.x
  const py = at.y - threat.y
  const speed2 = threat.vx * threat.vx + threat.vy * threat.vy
  const ticks = speed2 > 0 ? Math.max(0, Math.min(threat.ticksLeft, (px * threat.vx + py * threat.vy) / speed2)) : 0
  const dx = px - threat.vx * ticks
  const dy = py - threat.vy * ticks
  const lim = threat.radius + BODY + margin
  return lim >= 0 && dx * dx + dy * dy <= lim * lim
}

export function dodgeSpot(me: SubTilePoint, threats: readonly Threat[], open: (spot: SubTilePoint) => boolean, preference: (spot: SubTilePoint) => number): SubTilePoint | null {
  let bestSpot: SubTilePoint | null = null
  let bestPref = Number.NEGATIVE_INFINITY
  const count = DODGE_OFFSETS_DX.length
  const threatCount = threats.length
  for (let i = 0; i < count; i++) {
    const spot: SubTilePoint = {
      x: Math.round(me.x + DODGE_OFFSETS_DX[i]!),
      y: Math.round(me.y + DODGE_OFFSETS_DY[i]!),
    }
    let safe = true
    for (let t = 0; t < threatCount; t++) {
      if (hits(threats[t]!, spot, SAFETY)) {
        safe = false
        break
      }
    }
    if (!safe || !open(spot)) continue
    const pref = preference(spot)
    if (bestSpot === null || pref > bestPref) {
      bestSpot = spot
      bestPref = pref
    }
  }
  return bestSpot
}
