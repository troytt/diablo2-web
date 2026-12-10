/**
 * `#2067` (`[K8a-1]`) Gate 2b empirical-challenge regression tests for the multi-Act bot
 * C2S encoders (`tools/oracle/bot/c2s-encoders.ts`) and the deterministic pathfinder
 * (`tools/oracle/bot/pathfinder.ts`).
 *
 * Encoders are checked byte-for-byte against the kernel's own `D2Net.dll:0x6FBFABD8` C2S size
 * table and against the length gate + field offsets of the kernel's ported C2S handlers.
 */

import { describe, expect, it } from 'vitest'

import { D2NET_C2S_PACKET_SIZES_6FBFABD8_113C } from '../../../src/d2kern-113c/game/c2s-packet-113c.ts'
import {
  D2Game_6FCEF0E0_113c,
  D2Game_6FCF12E0_113c,
} from '../../../src/d2kern-113c/game/k2-w13b1-113c.ts'
import {
  C2S_Packet1D_SwapCursorWithBodyItem_6FCF1200_113c,
  C2S_Packet_PlaceCursorItemIntoContainer_6FCEF270_113c,
} from '../../../src/d2kern-113c/game/k2-w14b1-113c.ts'
import {
  C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c,
  C2S_HandlePacket4F_TradeButton_6FCF1470_113c,
} from '../../../src/d2kern-113c/game/k2-w16b1-113c.ts'
import { PACKET_Srv48_ClearPlayerIntro_6FCEB4E0_113c } from '../../../src/d2kern-113c/game/k2-w2b7-113c.ts'
import { C2S_Packet1A_EquipCursorItemToBodyLoc_6FCEEE60_113c } from '../../../src/d2kern-113c/game/k2-w8b3-113c.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  PLAYER_MOVE_COLLIDE_MASK_113C,
  encodeC2sClearPlayerIntro,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sStaffInOrifice,
  encodeC2sSwapCursorWithBodyItem,
  encodeC2sTradeButton,
  encodeC2sUnequipBodyLoc,
  findPath,
  type LoadedCollisionWorld,
} from '../../../tools/oracle/bot/index.ts'

const U32_MAX = 0xffffffff

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

type Handler = (
  m: SparseMemory113c,
  pGame: number,
  pPlayer: number,
  pPacket: number,
  len: number,
) => number

/** Runs a kernel C2S handler on zero-filled memory; `'threw'` means it got past the length gate. */
function runHandler(handler: Handler, packet: Uint8Array, len: number): number | 'threw' {
  const m = new SparseMemory113c()
  m.fill(0, 0x80000, 0)
  const pPkt = 0x30000
  for (let i = 0; i < packet.length; i++) m.setU8(pPkt + i, packet[i]!)
  try {
    return handler(m, 0x10000, 0x20000, pPkt, len)
  } catch {
    return 'threw'
  }
}

describe('[#2067] challenge: new multi-Act C2S encoders vs kernel C2S parser', () => {
  const samples: ReadonlyArray<{
    readonly name: string
    readonly bytes: Uint8Array
    readonly expectedHex: string
    readonly handler: Handler
  }> = [
    {
      name: '0x18 PlaceCursorInBuffer',
      bytes: encodeC2sPlaceCursorInBuffer(0x11223344, 9, 3, 3),
      expectedHex: '18' + '44332211' + '09000000' + '03000000' + '03000000',
      handler: D2Game_6FCEF0E0_113c as Handler,
    },
    {
      name: '0x1A EquipCursorItem',
      bytes: encodeC2sEquipCursorItem(0xa1b2c3d4, 4),
      expectedHex: '1a' + 'd4c3b2a1' + '04' + '000000',
      handler: C2S_Packet1A_EquipCursorItemToBodyLoc_6FCEEE60_113c as Handler,
    },
    {
      name: '0x1C UnequipBodyLoc',
      bytes: encodeC2sUnequipBodyLoc(10),
      expectedHex: '1c' + '0a00',
      handler: D2Game_6FCF12E0_113c as Handler,
    },
    {
      name: '0x1D SwapCursorWithBodyItem',
      bytes: encodeC2sSwapCursorWithBodyItem(0x01020304, 5),
      expectedHex: '1d' + '04030201' + '05' + '000000',
      handler: C2S_Packet1D_SwapCursorWithBodyItem_6FCF1200_113c as Handler,
    },
    {
      name: '0x2A PlaceCursorInContainer',
      bytes: encodeC2sPlaceCursorInContainer(0x44556677, 0x000000aa),
      expectedHex: '2a' + '77665544' + 'aa000000',
      handler: C2S_Packet_PlaceCursorItemIntoContainer_6FCEF270_113c as Handler,
    },
    {
      name: '0x44 StaffInOrifice',
      bytes: encodeC2sStaffInOrifice(0x0000beef, 0x00c0ffee),
      expectedHex: '44' + '02000000' + 'efbe0000' + 'eeffc000' + '0300' + '0000',
      handler: C2S_HandlePacket1C_ShrineOrOrificeItemAction_6FCF0E90_113c as Handler,
    },
    {
      name: '0x48 ClearPlayerIntro',
      bytes: encodeC2sClearPlayerIntro(),
      expectedHex: '48',
      handler: PACKET_Srv48_ClearPlayerIntro_6FCEB4E0_113c as Handler,
    },
    {
      name: '0x4F TradeButton',
      bytes: encodeC2sTradeButton(0x18, 0x1234, 0xabcd),
      expectedHex: '4f' + '1800' + '3412' + 'cdab',
      handler: C2S_HandlePacket4F_TradeButton_6FCF1470_113c as Handler,
    },
  ]

  it('emits byte-exact layouts whose length equals the kernel D2Net C2S size table', () => {
    for (const s of samples) {
      expect(hex(s.bytes), s.name).toBe(s.expectedHex)
      expect(s.bytes.length, s.name).toBe(D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[s.bytes[0]!])
    }
  })

  it('passes each kernel handler length gate exactly (len-1 and len+1 are rejected with rc=3)', () => {
    for (const s of samples) {
      const len = s.bytes.length
      expect(runHandler(s.handler, s.bytes, len - 1), `${s.name} len-1`).toBe(3)
      expect(runHandler(s.handler, s.bytes, len + 1), `${s.name} len+1`).toBe(3)
      // With the exact length the handler must get past the length gate. On zero-filled
      // memory later validation may legitimately fail, so only the 0x1C / 0x4F handlers,
      // which reach no further rc=3 path here, are pinned to a non-3 result.
      const exact = runHandler(s.handler, s.bytes, len)
      if (s.bytes[0] === 0x1c || s.bytes[0] === 0x4f) {
        expect(exact, `${s.name} exact len`).not.toBe(3)
      }
    }
  })

  it('accepts boundary unit ids (0, 0xFFFFFFFF) and rejects negative / fractional / oversize fields', () => {
    expect(hex(encodeC2sPlaceCursorInBuffer(0, 0, 0, 0))).toBe('18' + '00'.repeat(16))
    expect(hex(encodeC2sPlaceCursorInBuffer(U32_MAX, 0, 0, 4))).toBe(
      '18' + 'ffffffff' + '00000000' + '00000000' + '04000000',
    )
    expect(hex(encodeC2sPlaceCursorInContainer(U32_MAX, U32_MAX))).toBe('2a' + 'ff'.repeat(8))
    expect(hex(encodeC2sStaffInOrifice(U32_MAX, 0, 2))).toBe(
      '44' + '02000000' + 'ffffffff' + '00000000' + '0200' + '0000',
    )
    expect(hex(encodeC2sTradeButton(0xffff, 0xffff, 0xffff))).toBe('4f' + 'ff'.repeat(6))
    expect(hex(encodeC2sEquipCursorItem(U32_MAX, 1))).toBe('1a' + 'ffffffff' + '01' + '000000')
    expect(hex(encodeC2sSwapCursorWithBodyItem(0, 10))).toBe('1d' + '00000000' + '0a' + '000000')
    expect(hex(encodeC2sUnequipBodyLoc(1))).toBe('1c' + '0100')

    const bad = [-1, 1.5, U32_MAX + 1, Number.NaN, Number.POSITIVE_INFINITY]
    for (const v of bad) {
      expect(() => encodeC2sPlaceCursorInBuffer(v, 0, 0, 0)).toThrow(RangeError)
      expect(() => encodeC2sPlaceCursorInBuffer(1, v, 0, 0)).toThrow(RangeError)
      expect(() => encodeC2sPlaceCursorInBuffer(1, 0, v, 0)).toThrow(RangeError)
      expect(() => encodeC2sPlaceCursorInBuffer(1, 0, 0, v)).toThrow(RangeError)
      expect(() => encodeC2sEquipCursorItem(v, 4)).toThrow(RangeError)
      expect(() => encodeC2sSwapCursorWithBodyItem(v, 4)).toThrow(RangeError)
      expect(() => encodeC2sPlaceCursorInContainer(v, 1)).toThrow(RangeError)
      expect(() => encodeC2sPlaceCursorInContainer(1, v)).toThrow(RangeError)
      expect(() => encodeC2sStaffInOrifice(v, 1)).toThrow(RangeError)
      expect(() => encodeC2sStaffInOrifice(1, v)).toThrow(RangeError)
      expect(() => encodeC2sTradeButton(v)).toThrow(RangeError)
    }
    // The kernel handlers return rc=2 for bodyLoc outside 1..10; the encoders refuse to emit it.
    for (const loc of [0, 11, 255, 256, -1, 1.5]) {
      expect(() => encodeC2sEquipCursorItem(1, loc)).toThrow(RangeError)
      expect(() => encodeC2sUnequipBodyLoc(loc)).toThrow(RangeError)
      expect(() => encodeC2sSwapCursorWithBodyItem(1, loc)).toThrow(RangeError)
    }
    expect(() => encodeC2sTradeButton(0x10000)).toThrow(RangeError)
    expect(() => encodeC2sTradeButton(0x18, 0x10000, 0)).toThrow(RangeError)
    expect(() => encodeC2sStaffInOrifice(1, 1, 0x10000)).toThrow(RangeError)
  })
})

// ============================================================================
// Pathfinder
// ============================================================================

const WALL = 0x0001

function makeGrid(
  width: number,
  height: number,
  blocked: ReadonlySet<string>,
  originX = 0,
  originY = 0,
): LoadedCollisionWorld {
  const getMask = (x: number, y: number): number | null => {
    const ix = (x | 0) - originX
    const iy = (y | 0) - originY
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return null
    return blocked.has(`${ix},${iy}`) ? WALL : 0
  }
  return {
    rooms: [],
    minX: originX,
    minY: originY,
    maxX: originX + width - 1,
    maxY: originY + height - 1,
    getMask,
    getLevelIdAt: (x, y) => (getMask(x, y) !== null ? 1 : null),
    isWalkable: (x, y, mask = PLAYER_MOVE_COLLIDE_MASK_113C) => {
      const m = getMask(x, y)
      return m !== null && (m & mask) === 0
    },
  }
}

/** Deterministic 32-bit LCG so the property test never depends on `Math.random`. */
function makeLcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Every cell of the straight segment (and both cardinals of each diagonal step) is walkable. */
function segmentIsWalkable(
  grid: LoadedCollisionWorld,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  let cx = x0
  let cy = y0
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  for (let guard = 0; guard < 4096; guard++) {
    if (cx === x1 && cy === y1) return true
    const px = cx
    const py = cy
    const e2 = err * 2
    let stepX = 0
    let stepY = 0
    if (e2 > -dy) {
      err -= dy
      cx += sx
      stepX = sx
    }
    if (e2 < dx) {
      err += dx
      cy += sy
      stepY = sy
    }
    if (stepX !== 0 && stepY !== 0) {
      if (!grid.isWalkable(px + stepX, py) || !grid.isWalkable(px, py + stepY)) return false
    }
    if (!grid.isWalkable(cx, cy)) return false
  }
  return false
}

describe('[#2067] challenge: deterministic pathfinder edge cases', () => {
  it('returns a zero-length path when start already satisfies the goal', () => {
    const grid = makeGrid(8, 8, new Set())
    const res = findPath(grid, { x: 3, y: 3 }, { x: 3, y: 3 }, { arrivalRadius: 0 })
    expect(res.reachedGoal).toBe(true)
    expect(res.path).toEqual([{ x: 3, y: 3 }])
    expect(res.waypoints).toEqual([{ x: 3, y: 3 }])
  })

  it('terminates on a walled-in (unreachable) goal without claiming success', () => {
    const blocked = new Set<string>()
    // Closed ring of walls around (30, 30) in a fully loaded 60x60 grid.
    for (let d = -2; d <= 2; d++) {
      blocked.add(`${30 + d},28`)
      blocked.add(`${30 + d},32`)
      blocked.add(`28,${30 + d}`)
      blocked.add(`32,${30 + d}`)
    }
    const grid = makeGrid(60, 60, blocked)
    const startedAt = Date.now()
    const res = findPath(grid, { x: 2, y: 2 }, { x: 30, y: 30 }, { arrivalRadius: 0 })
    expect(Date.now() - startedAt).toBeLessThan(5_000)
    expect(res.reachedGoal).toBe(false)
    expect(res.exploredCount).toBeLessThanOrEqual(20000)
    for (const p of res.path) expect(grid.isWalkable(p.x, p.y)).toBe(true)
  })

  it('honours maxNodes on a large open grid and stays bounded', () => {
    const grid = makeGrid(400, 400, new Set())
    const startedAt = Date.now()
    const res = findPath(grid, { x: 1, y: 1 }, { x: 398, y: 398 }, { arrivalRadius: 0, maxNodes: 500 })
    expect(Date.now() - startedAt).toBeLessThan(5_000)
    expect(res.exploredCount).toBeLessThanOrEqual(501)
    const full = findPath(grid, { x: 1, y: 1 }, { x: 398, y: 398 }, { arrivalRadius: 0, maxNodes: 200000 })
    expect(full.reachedGoal).toBe(true)
    expect(full.path[full.path.length - 1]).toEqual({ x: 398, y: 398 })
  })

  it('handles a blocked start tile, an out-of-grid goal and negative coordinates without throwing or hanging', () => {
    const blocked = new Set<string>(['5,5'])
    const grid = makeGrid(20, 20, blocked, -10, -10)
    // Grid spans world (-10..9, -10..9); blocked world cell is (-5, -5).
    expect(grid.isWalkable(-5, -5)).toBe(false)
    const fromBlocked = findPath(grid, { x: -5, y: -5 }, { x: 5, y: 5 }, { arrivalRadius: 0 })
    expect(typeof fromBlocked.reachedGoal).toBe('boolean')
    const negative = findPath(grid, { x: -9, y: -9 }, { x: 8, y: 8 }, { arrivalRadius: 0 })
    expect(negative.reachedGoal).toBe(true)
    expect(negative.path[0]).toEqual({ x: -9, y: -9 })
    expect(negative.path[negative.path.length - 1]).toEqual({ x: 8, y: 8 })
    const outside = findPath(grid, { x: -9, y: -9 }, { x: 500, y: 500 }, { arrivalRadius: 0 })
    expect(outside.reachedGoal).toBe(false)
    for (const p of outside.path) expect(grid.isWalkable(p.x, p.y)).toBe(true)
  })

  it('threads a 1-tile-wide zig-zag corridor without diagonal corner clipping', () => {
    // Everything blocked except a staircase corridor (x, x) and (x + 1, x).
    const open = new Set<string>()
    for (let i = 1; i < 18; i++) {
      open.add(`${i},${i}`)
      open.add(`${i + 1},${i}`)
    }
    const blocked = new Set<string>()
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) {
        if (!open.has(`${x},${y}`)) blocked.add(`${x},${y}`)
      }
    }
    const grid = makeGrid(20, 20, blocked)
    const res = findPath(grid, { x: 1, y: 1 }, { x: 17, y: 17 }, { arrivalRadius: 0 })
    expect(res.reachedGoal).toBe(true)
    for (let i = 1; i < res.path.length; i++) {
      const a = res.path[i - 1]!
      const b = res.path[i]!
      // The corridor only ever allows cardinal moves.
      expect(Math.abs(b.x - a.x) + Math.abs(b.y - a.y)).toBe(1)
    }
    let prev = res.path[0]!
    for (const wp of res.waypoints) {
      expect(segmentIsWalkable(grid, prev.x, prev.y, wp.x, wp.y)).toBe(true)
      prev = wp
    }
  })

  function forEachSeededRandomGrid(
    visit: (round: number, grid: LoadedCollisionWorld) => void,
  ): void {
    const rnd = makeLcg(0x2067)
    for (let round = 0; round < 60; round++) {
      const blocked = new Set<string>()
      const density = 0.12 + rnd() * 0.25
      for (let y = 0; y < 40; y++) {
        for (let x = 0; x < 40; x++) {
          if (rnd() < density) blocked.add(`${x},${y}`)
        }
      }
      blocked.delete('1,1')
      blocked.delete('38,38')
      visit(round, makeGrid(40, 40, blocked))
    }
  }

  it('is deterministic and produces only walkable, corner-safe dense paths on seeded random grids', () => {
    let reached = 0
    forEachSeededRandomGrid((round, grid) => {
      const a = findPath(grid, { x: 1, y: 1 }, { x: 38, y: 38 }, { arrivalRadius: 0 })
      const b = findPath(grid, { x: 1, y: 1 }, { x: 38, y: 38 }, { arrivalRadius: 0 })
      expect(b).toEqual(a)

      for (let i = 0; i < a.path.length; i++) {
        const p = a.path[i]!
        expect(grid.isWalkable(p.x, p.y), `round ${round} path[${i}]`).toBe(true)
        if (i === 0) continue
        const q = a.path[i - 1]!
        const dx = p.x - q.x
        const dy = p.y - q.y
        expect(Math.max(Math.abs(dx), Math.abs(dy)), `round ${round} step ${i}`).toBe(1)
        if (dx !== 0 && dy !== 0) {
          expect(grid.isWalkable(q.x + dx, q.y), `round ${round} diag ${i}`).toBe(true)
          expect(grid.isWalkable(q.x, q.y + dy), `round ${round} diag ${i}`).toBe(true)
        }
      }
      if (!a.reachedGoal) return
      reached++
      expect(a.path[0]).toEqual({ x: 1, y: 1 })
      expect(a.path[a.path.length - 1]).toEqual({ x: 38, y: 38 })
      expect(a.waypoints[a.waypoints.length - 1]).toEqual({ x: 38, y: 38 })
    })
    expect(reached).toBeGreaterThan(10)
  })

  it('never compresses a path into a waypoint segment that crosses a blocked sub-tile or clips a wall corner', () => {
    // `compressPathToWaypoints(path, maxStep, grid)` documents that corners are preserved
    // "whenever skipping the corner would clip a non-walkable subtile or diagonal wall edge".
    // The bot issues one straight `C2S 0x03` per waypoint, so every consecutive waypoint
    // segment has to stay on walkable sub-tiles.
    const violations: string[] = []
    let reached = 0
    forEachSeededRandomGrid((round, grid) => {
      const a = findPath(grid, { x: 1, y: 1 }, { x: 38, y: 38 }, { arrivalRadius: 0 })
      if (!a.reachedGoal) return
      reached++
      let prev = a.path[0]!
      for (const wp of a.waypoints) {
        if (!segmentIsWalkable(grid, prev.x, prev.y, wp.x, wp.y)) {
          violations.push(`round ${round}: (${prev.x},${prev.y}) -> (${wp.x},${wp.y})`)
        }
        prev = wp
      }
    })
    expect(reached).toBeGreaterThan(10)
    expect(violations).toEqual([])
  })
})
