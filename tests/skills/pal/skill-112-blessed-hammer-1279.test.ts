import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../../src/client/world/client-world.ts'

describe('Issue #1279: Paladin Blessed Hammer (#112) 1.13c PATHTYPE_BLESSEDHAMMER (0x0E) spiral', () => {
  it('follows the 77-waypoint cursor-independent Fog-LUT spiral (D2Common 0x6FDB6920) with Accel=250', () => {
    const world = new ClientWorld()
    world.selfId = 1
    world.areaId = 2
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 3, name: 'Paladin', x: 5000, y: 5000 },
    })
    const pal = world.getUnit('player', 1)!

    ;(world as any).spawnMissilesForSkill(pal, 112, 5005, 5000, 1)
    const hammer = Array.from(world.units.values()).find(
      (u) => u.unitType === 'missile' && u.missileKey === 'blessedhammer',
    )!
    expect(hammer).toBeDefined()
    expect(hammer.maxTicks).toBe(120)
    expect(hammer.pathType).toBe(0x0e)
    expect(hammer.pathWaypoints).toHaveLength(0x4d)
    expect(hammer.pathWaypoints![0]).toEqual({ x: 5000, y: 5001 })
    expect(hammer.pathWaypoints![0x4c]).toEqual({ x: 5013, y: 4995 })

    // Step 1 tick: advances toward first waypoint (5000, 5001) at Vel=18*256*75/100
    ;(world as any).stepMissileUnit(hammer)
    expect(hammer.x).toBe(5000)
    expect(hammer.y).toBeGreaterThan(5000)

    // Step through tick 95: accelerates via D2Common 0x6FD5CEB0 up to MaxVel=30<<8 and stays on the spiral (r < 15)
    for (let t = 2; t <= 95; t += 1) {
      ;(world as any).stepMissileUnit(hammer)
    }
    expect(hammer.dwVelocity).toBe(30 << 8)
    expect(hammer.pathWaypointIndex).toBeGreaterThan(50)
    expect(Math.hypot(hammer.x - 5000, hammer.y - 5000)).toBeGreaterThan(8)
    expect(Math.hypot(hammer.x - 5000, hammer.y - 5000)).toBeLessThan(15)
  })
})
