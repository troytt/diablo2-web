import { describe, expect, it } from 'vitest'

import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  collectMissileStepCollisionCandidates,
  isFriendlyOrNonHostileMonsterImpl,
} from '../../src/client/world/world-missile-stepper.ts'
import { UnitMap } from '../../src/client/world/world-skill-state-tables.ts'
import {
  checkMissileSubtileRayFootprintOverlap113c,
  missileStepMayReachSubtile113c,
} from '../../src/common/skills/missile-size-footprint-113c.ts'

/** Deterministic LCG so a failure reproduces. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function unit(unitType: number, id: number, x = 0, y = 0, classId = 19): ClientUnit {
  return new ClientUnit({ unitType, id, classId, x, y, mode: 1, lifePct: 128 } as never)
}

describe('missile step collision broad phase', () => {
  it('never rejects a target the exact #10389 footprint test accepts', () => {
    const rnd = makeRng(0x5eed)
    let exactHits = 0
    for (let i = 0; i < 200_000; i++) {
      const x0 = 5000 + (rnd() - 0.5) * 40
      const y0 = 5000 + (rnd() - 0.5) * 40
      // Steps from a fraction of a sub-tile up to several sub-tiles, any direction (including axis-aligned).
      const len = rnd() < 0.1 ? 0 : rnd() * 6
      const ang = rnd() < 0.2 ? Math.floor(rnd() * 8) * (Math.PI / 4) : rnd() * Math.PI * 2
      const x1 = x0 + Math.cos(ang) * len
      const y1 = y0 + Math.sin(ang) * len
      const tx = x0 + (rnd() - 0.5) * 16
      const ty = y0 + (rnd() - 0.5) * 16
      const missileSize = 1 + Math.floor(rnd() * 3)
      const targetSize = 1 + Math.floor(rnd() * 3)
      if (checkMissileSubtileRayFootprintOverlap113c(x0, y0, x1, y1, tx, ty, missileSize, targetSize)) {
        exactHits++
        expect(missileStepMayReachSubtile113c(x0, y0, x1, y1, tx, ty)).toBe(true)
      }
    }
    expect(exactHits).toBeGreaterThan(1000)
  })

  it('rejects targets far from the step', () => {
    expect(missileStepMayReachSubtile113c(10, 10, 12, 10, 40, 10)).toBe(false)
    expect(missileStepMayReachSubtile113c(10, 10, 12, 10, 11, 40)).toBe(false)
    expect(missileStepMayReachSubtile113c(10, 10, 12, 10, 11, 11)).toBe(true)
  })

  it('yields the same hit sequence as sorting every monster by distance', () => {
    const rnd = makeRng(0xc0ffee)
    for (let round = 0; round < 300; round++) {
      const monsters: ClientUnit[] = []
      const count = 1 + Math.floor(rnd() * 150)
      for (let i = 0; i < count; i++) {
        // Integer positions on a small field produce plenty of equal distances (the stable-order case).
        monsters.push(unit(1, i + 1, 5000 + Math.floor((rnd() - 0.5) * 30), 5000 + Math.floor((rnd() - 0.5) * 30)))
      }
      const prevX = 5000 + (rnd() - 0.5) * 20
      const prevY = 5000 + (rnd() - 0.5) * 20
      const ang = rnd() * Math.PI * 2
      const len = rnd() * 4
      const x = prevX + Math.cos(ang) * len
      const y = prevY + Math.sin(ang) * len
      const missileSize = 1 + Math.floor(rnd() * 3)
      const hits = (m: ClientUnit): boolean =>
        checkMissileSubtileRayFootprintOverlap113c(prevX, prevY, x, y, m.x, m.y, missileSize, 2)

      const reference = Array.from(monsters)
        .sort((a, b) => Math.hypot(a.x - prevX, a.y - prevY) - Math.hypot(b.x - prevX, b.y - prevY))
        .filter(hits)
        .map((m) => m.id)
      const candidates = collectMissileStepCollisionCandidates(monsters, prevX, prevY, x, y)
      expect(candidates.filter(hits).map((m) => m.id)).toEqual(reference)
      expect(candidates.length).toBeLessThanOrEqual(monsters.length)
    }
  })
})

describe('UnitMap per-type unit lists', () => {
  it('match a full values() scan through arbitrary set / delete / clear sequences', () => {
    const rnd = makeRng(0xabcdef)
    const map = new UnitMap()
    const check = (mercId: number | undefined): void => {
      const all = [...map.values()]
      expect(map.playerUnits()).toEqual(all.filter((u) => u.unitType === 'player'))
      expect(map.playerAndMonsterUnits()).toEqual(
        all.filter((u) => u.unitType === 'player' || u.unitType === 'monster'),
      )
      expect(map.playersAndUnitsWithId(mercId)).toEqual(
        all.filter((u) => u.unitType !== 'missile' && (u.unitType === 'player' || (mercId !== undefined && u.id === mercId))),
      )
    }
    for (let i = 0; i < 4000; i++) {
      const op = rnd()
      const type = [0, 1, 1, 2, 3, 3, 3, 3, 4, 5][Math.floor(rnd() * 10)]!
      const u = unit(type, 1 + Math.floor(rnd() * 12))
      if (op < 0.6) map.set(u.key, u)
      else if (op < 0.98) map.delete(u.key)
      else map.clear()
      check(rnd() < 0.3 ? undefined : 1 + Math.floor(rnd() * 12))
    }
  })

  it('keeps returning the snapshot being iterated when membership changes mid-iteration', () => {
    const map = new UnitMap()
    const a = unit(0, 1)
    const b = unit(0, 2)
    map.set(a.key, a)
    map.set(b.key, b)
    const seen: number[] = []
    for (const u of map.playerUnits()) {
      seen.push(u.id)
      map.delete(b.key)
    }
    expect(seen).toEqual([1, 2])
    expect(map.playerUnits().map((u) => u.id)).toEqual([1])
  })
})

describe('isFriendlyOrNonHostileMonster class cache', () => {
  it('answers per class consistently on repeated calls and still honours per-unit state', () => {
    const world = new ClientWorld()
    const isNonHostile = (m: ClientUnit, ignoreDead = false): boolean =>
      isFriendlyOrNonHostileMonsterImpl.call(world as never, m, ignoreDead)
    const fallen = unit(1, 100, 10, 10, 19)
    const valkyrie = unit(1, 101, 10, 10, 357)
    const rogueHire = unit(1, 102, 10, 10, 271)
    for (let i = 0; i < 3; i++) {
      expect(isNonHostile(fallen)).toBe(false)
      expect(isNonHostile(valkyrie)).toBe(true)
      expect(isNonHostile(rogueHire)).toBe(true)
    }
    // Per-unit state is evaluated on every call, never cached with the class.
    const owned = unit(1, 103, 10, 10, 19)
    owned.ownerType = 'player'
    expect(isNonHostile(owned)).toBe(true)
    expect(isNonHostile(fallen)).toBe(false)
    fallen.dead = true
    expect(isNonHostile(fallen)).toBe(true)
    expect(isNonHostile(fallen, true)).toBe(false)
  })
})
