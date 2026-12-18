/**
 * Phase 7 E2E Bot Roundtrip Test (SPEC.md §8.1):
 * Drives a full 5-Act DRLG `startRealmServer` through the complete real `createRealmOnlineFlow`
 * lifecycle + authentic 1.13c C2S/S2C gameplay:
 *   1. Register -> login -> create Sorceress (`classId = 1`) -> create & join Game #1
 *      (`/ws/game` HELLO/WELCOME + C2S 0x68 -> C2S 0x6B -> Act 1 Rogue Encampment).
 *   2. Spend stat points (`C2S 0x3A`), exercise ground gold drop (`C2S 0x50`) & pickup
 *      (`C2S 0x16`), navigate Rogue Encampment -> Blood Moor (`areaId === 2`) using real DRLG
 *      entrances & 8-way BFS pathfinding, engage and kill hostile monster(s) via Fire Bolt / Attack,
 *      verify real XP gain (and pick up any monster drop if spawned).
 *   3. Clean leave via `C2S 0x69` -> verify on-disk `.d2s` passes `verifyD2sChecksum` +
 *      `tryReadD2sSave113c` with exact persisted XP, stats, gold, and items, and zero lock files
 *      remain in `locks/`.
 *   4. Re-login & join Game #2 with the same Sorceress -> verify persisted XP, stats, gold, and
 *      items roundtrip intact in the live S2C stream AND remain intact after a second clean leave.
 *   5. Run the real `tools/d2-bot.ts --via=realm` CLI subprocess against the live daemon and
 *      verify `.d2cap` capture, `.d2s` save integrity, and clean lock release.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LevelView } from '../../src/client/map/level-view.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  type GameServerAdapter,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../../realm-server/index.ts'
import { parseBotViaMode } from '../../tools/d2-bot.ts'
import { loadMapServiceFromDir } from '../../tools/lib/node-map-loader.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  spawnWithGroupTimeout,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const FIRE_BOLT_SKILL_ID = 36
const STAT_STRENGTH = 0
const STAT_VITALITY = 3
const STAT_STATPTS = 4

/** Act 1 town NPCs and ambient non-hostile critters to skip when targeting Blood Moor monsters. */
const NON_HOSTILE_A1_CLASSES = new Set<number>([
  146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159,
  195, 196, 197, 198, 265, 266, 271, 272, 326, 327, 328, 329, 330, 355,
])

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

function collectOwnedItemCodes(world: ClientWorld): string[] {
  const codes: string[] = []
  for (const item of world.containers.equipment.values()) {
    codes.push(item.code.trim())
  }
  for (const item of world.containers.inventory.values()) {
    codes.push(item.code.trim())
  }
  for (const item of world.containers.belt.values()) {
    codes.push(item.code.trim())
  }
  codes.sort()
  return codes
}

function collectSavedItemCodes(d2sBytes: Uint8Array): string[] {
  const decoded = readD2sSave113c(d2sBytes, getDefault113cItemDataTables())
  const codes = decoded.items.map((item) => item.code.trim())
  codes.sort()
  return codes
}

function isInLevelBounds(view: LevelView, x: number, y: number): boolean {
  return (
    x >= view.subOriginX &&
    x < view.subOriginX + view.subWidth &&
    y >= view.subOriginY &&
    y < view.subOriginY + view.subHeight
  )
}

function findNearestHostileInView(
  world: ClientWorld,
  view: LevelView,
  skipped: ReadonlySet<number>,
) {
  let best: ReturnType<ClientWorld['getUnit']> = undefined
  let bestDist = Number.POSITIVE_INFINITY
  for (const u of world.units.values()) {
    if (u.unitType !== 'monster' || u.isNpc || u.dead) continue
    if (NON_HOSTILE_A1_CLASSES.has(u.classId) || skipped.has(u.id)) continue
    if (!isInLevelBounds(view, u.x, u.y)) continue
    const d = Math.hypot(u.x - world.self.x, u.y - world.self.y)
    if (d < bestDist) {
      bestDist = d
      best = u
    }
  }
  return best
}

interface WalkGrid {
  readonly subOriginX: number
  readonly subOriginY: number
  readonly subWidth: number
  readonly subHeight: number
  readonly walkable: Uint8Array
}

function hasWallClearance(view: WalkGrid, x: number, y: number, radius: number): boolean {
  const w = view.subWidth
  const h = view.subHeight
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || view.walkable[ny * w + nx] === 0) {
        return false
      }
    }
  }
  return true
}

/**
 * Stitches Rogue Encampment (`view1`) and Blood Moor (`view2`) into a single world-space
 * walkability grid. `LevelView` pads each level by 1 tile (5 subtiles) where the adjacent view's
 * walkable mask is 0, so logical OR yields the exact contiguous terrain across all town exit
 * orientations while preserving every palisade wall and river bank.
 */
function stitchWalkGrids(view1: LevelView, view2: LevelView): WalkGrid {
  const subOriginX = Math.min(view1.subOriginX, view2.subOriginX)
  const subOriginY = Math.min(view1.subOriginY, view2.subOriginY)
  const maxX = Math.max(view1.subOriginX + view1.subWidth, view2.subOriginX + view2.subWidth)
  const maxY = Math.max(view1.subOriginY + view1.subHeight, view2.subOriginY + view2.subHeight)
  const subWidth = maxX - subOriginX
  const subHeight = maxY - subOriginY
  const walkable = new Uint8Array(subWidth * subHeight)
  for (const v of [view1, view2]) {
    const offX = v.subOriginX - subOriginX
    const offY = v.subOriginY - subOriginY
    for (let y = 0; y < v.subHeight; y++) {
      const srcRow = y * v.subWidth
      const dstRow = (offY + y) * subWidth + offX
      for (let x = 0; x < v.subWidth; x++) {
        if (v.walkable[srcRow + x] !== 0) {
          walkable[dstRow + x] = 1
        }
      }
    }
  }
  return { subOriginX, subOriginY, subWidth, subHeight, walkable }
}

function hasLineOfSight(
  view: WalkGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  clearance: number,
): boolean {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
  if (steps <= 1) return true
  const w = view.subWidth
  const h = view.subHeight
  for (let i = 1; i < steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps)
    const y = Math.round(y0 + ((y1 - y0) * i) / steps)
    if (x < 0 || y < 0 || x >= w || y >= h || view.walkable[y * w + x] === 0) return false
    if (clearance > 0 && !hasWallClearance(view, x, y, clearance)) return false
  }
  return true
}

/**
 * Runs a clearance-preferring BFS on the stitched Area 1 + Area 2 grid from the player's exact
 * spawn to the nearest walkable cell at least 52 subtiles beyond Rogue Encampment's nominal box
 * (crossing past the first 40-subtile Blood Moor room so `S2C 0x07 RoomReveal` fires while `self`
 * is strictly inside Blood Moor and `ClientWorld.areaId` deterministically flips to `2`).
 */
function findBloodMoorEntryGoal(
  stitched: WalkGrid,
  view1: LevelView,
  view2: LevelView,
  startWorldX: number,
  startWorldY: number,
): { readonly x: number; readonly y: number } {
  const w = stitched.subWidth
  const h = stitched.subHeight
  const ox = stitched.subOriginX
  const oy = stitched.subOriginY
  const sx = Math.max(0, Math.min(w - 1, Math.round(startWorldX - ox)))
  const sy = Math.max(0, Math.min(h - 1, Math.round(startWorldY - oy)))
  const v1NomMinX = view1.subOriginX
  const v1NomMinY = view1.subOriginY
  const v1NomMaxX = view1.subOriginX + view1.subWidth - 5
  const v1NomMaxY = view1.subOriginY + view1.subHeight - 5

  const isDeepInBloodMoor = (gx: number, gy: number): boolean => {
    const wx = ox + gx
    const wy = oy + gy
    const distPastTown = Math.max(v1NomMinX - wx, wx - v1NomMaxX, v1NomMinY - wy, wy - v1NomMaxY)
    if (distPastTown < 52) return false
    const lx2 = wx - view2.subOriginX
    const ly2 = wy - view2.subOriginY
    return (
      lx2 >= 12 &&
      ly2 >= 12 &&
      lx2 < view2.subWidth - 12 &&
      ly2 < view2.subHeight - 12 &&
      view2.walkable[ly2 * view2.subWidth + lx2] !== 0
    )
  }

  for (const rad of [3, 2, 1, 0]) {
    const seen = new Uint8Array(w * h)
    const queue = new Int32Array(w * h)
    let head = 0
    let tail = 0
    const sIdx = sy * w + sx
    seen[sIdx] = 1
    queue[tail++] = sIdx
    while (head < tail) {
      const cur = queue[head++]!
      const cx = cur % w
      const cy = (cur / w) | 0
      if (isDeepInBloodMoor(cx, cy)) {
        return { x: ox + cx, y: oy + cy }
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const ni = ny * w + nx
        if (seen[ni] !== 0 || stitched.walkable[ni] === 0) continue
        if (
          rad > 0 &&
          (Math.abs(nx - sx) > rad + 1 || Math.abs(ny - sy) > rad + 1) &&
          !hasWallClearance(stitched, nx, ny, rad)
        ) {
          continue
        }
        seen[ni] = 1
        queue[tail++] = ni
      }
    }
  }
  throw new Error(
    `No contiguous walkable path from Rogue Encampment (${startWorldX},${startWorldY}) into Blood Moor`,
  )
}

function bfsWalkablePath(
  view: WalkGrid,
  startWorldX: number,
  startWorldY: number,
  goalWorldX: number,
  goalWorldY: number,
  minClearance = 1,
  blockedWorldPts?: ReadonlyArray<{ readonly x: number; readonly y: number }>,
): Array<{ readonly x: number; readonly y: number }> {
  const w = view.subWidth
  const h = view.subHeight
  const ox = view.subOriginX
  const oy = view.subOriginY
  const isRawWalk = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && view.walkable[y * w + x] !== 0

  const snapWalkable = (wx: number, wy: number): { readonly x: number; readonly y: number } | null => {
    const bx = Math.max(0, Math.min(w - 1, Math.round(wx - ox)))
    const by = Math.max(0, Math.min(h - 1, Math.round(wy - oy)))
    if (isRawWalk(bx, by)) return { x: bx, y: by }
    for (let r = 1; r <= 12; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
          if (isRawWalk(bx + dx, by + dy)) return { x: bx + dx, y: by + dy }
        }
      }
    }
    return null
  }

  const start = snapWalkable(startWorldX, startWorldY)
  const goal = snapWalkable(goalWorldX, goalWorldY)
  if (start === null || goal === null) return [{ x: goalWorldX, y: goalWorldY }]
  if (start.x === goal.x && start.y === goal.y) return [{ x: ox + goal.x, y: oy + goal.y }]

  // Optional dynamic obstacle mask (e.g., town NPCs/objects blocking a bridge).
  let dynBlocked: Uint8Array | null = null
  if (blockedWorldPts !== undefined && blockedWorldPts.length > 0) {
    dynBlocked = new Uint8Array(w * h)
    for (const pt of blockedWorldPts) {
      const lx = Math.round(pt.x - ox)
      const ly = Math.round(pt.y - oy)
      if (Math.hypot(lx - start.x, ly - start.y) <= 2 || Math.hypot(lx - goal.x, ly - goal.y) <= 2) continue
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = lx + dx
          const ny = ly + dy
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) dynBlocked[ny * w + nx] = 1
        }
      }
    }
  }

  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]

  // Try preferred clearance (keeps size-2 player dead-center on bridges/gates), falling back cleanly.
  const radii =
    minClearance >= 3
      ? [3, 2, 1, 0]
      : minClearance === 2
        ? [2, 1, 0]
        : minClearance === 1
          ? [1, 0]
          : [0]
  let bestPath: Array<{ readonly x: number; readonly y: number }> | null = null

  for (const rad of radii) {
    const canStep = (x: number, y: number): boolean => {
      if (!isRawWalk(x, y)) return false
      if (rad > 0 && dynBlocked !== null && dynBlocked[y * w + x] !== 0) return false
      if (rad === 0) return true
      // Relax clearance strictly within 2 cells of start or goal so we can always enter/exit cleanly.
      if (Math.abs(x - start.x) <= rad + 1 && Math.abs(y - start.y) <= rad + 1) return true
      if (Math.abs(x - goal.x) <= rad + 1 && Math.abs(y - goal.y) <= rad + 1) return true
      return hasWallClearance(view, x, y, rad)
    }

    const total = w * h
    const parent = new Int32Array(total).fill(-1)
    const queue = new Int32Array(total)
    const sIdx = start.y * w + start.x
    const gIdx = goal.y * w + goal.x
    parent[sIdx] = sIdx
    let head = 0
    let tail = 0
    queue[tail++] = sIdx
    let found = false
    let bestIdx = sIdx
    let bestDist2 = (goal.x - start.x) ** 2 + (goal.y - start.y) ** 2

    while (head < tail) {
      const cur = queue[head++]!
      if (cur === gIdx) {
        found = true
        break
      }
      const cx = cur % w
      const cy = (cur / w) | 0
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d]![0]
        const dy = dirs[d]![1]
        const nx = cx + dx
        const ny = cy + dy
        if (!canStep(nx, ny)) continue
        if (dx !== 0 && dy !== 0 && (!canStep(cx + dx, cy) || !canStep(cx, cy + dy))) continue
        const ni = ny * w + nx
        if (parent[ni] !== -1) continue
        parent[ni] = cur
        const d2 = (goal.x - nx) ** 2 + (goal.y - ny) ** 2
        if (d2 < bestDist2) {
          bestDist2 = d2
          bestIdx = ni
        }
        queue[tail++] = ni
      }
    }

    if (found || bestPath === null) {
      const endIdx = found ? gIdx : bestIdx
      const rev: Array<{ readonly x: number; readonly y: number }> = []
      let node = endIdx
      while (node !== sIdx && node >= 0) {
        rev.push({ x: ox + (node % w), y: oy + ((node / w) | 0) })
        node = parent[node]!
      }
      rev.reverse()
      if (rev.length > 0) {
        // Greedy line-of-sight simplification (capped at 16 subtiles) avoids stop-start stalling
        // between town S2C 0x95 position heartbeats while staying strictly inside cleared corridors.
        const sampled: Array<{ readonly x: number; readonly y: number }> = []
        let anchorX = start.x
        let anchorY = start.y
        let i = 0
        const maxSeg = 16
        const losClear = Math.min(rad, 2)
        while (i < rev.length) {
          let far = i
          for (let j = i + 1; j < rev.length; j++) {
            const px = rev[j]!.x - ox
            const py = rev[j]!.y - oy
            if (Math.hypot(px - anchorX, py - anchorY) > maxSeg) break
            if (hasLineOfSight(view, anchorX, anchorY, px, py, losClear)) {
              far = j
            } else {
              break
            }
          }
          const pt = rev[far]!
          sampled.push(pt)
          anchorX = pt.x - ox
          anchorY = pt.y - oy
          i = far + 1
        }
        bestPath = sampled
      }
      if (found) break
    }
  }

  return bestPath ?? [{ x: goalWorldX, y: goalWorldY }]
}

function collectDynamicObstacles(world: ClientWorld): Array<{ readonly x: number; readonly y: number }> {
  const pts: Array<{ readonly x: number; readonly y: number }> = []
  for (const u of world.units.values()) {
    if (u.unitType === 'player' && u.id === world.selfId) continue
    if ((u.unitType === 'monster' && !u.dead) || u.unitType === 'object') {
      if (u.x > 0 && u.y > 0) pts.push({ x: u.x, y: u.y })
    }
  }
  return pts
}

async function runAlongPath(
  adapter: GameServerAdapter,
  world: ClientWorld,
  view: WalkGrid,
  targetX: number,
  targetY: number,
  opts: {
    readonly stopDist: number
    readonly maxMs: number
    readonly stepMs?: number
    readonly minClearance?: number
    readonly stopWhen?: () => boolean
  },
): Promise<boolean> {
  const stepMs = opts.stepMs ?? 45
  const prefClear = opts.minClearance ?? 2
  let waypoints = bfsWalkablePath(view, world.self.x, world.self.y, targetX, targetY, prefClear)
  let wpIdx = 0
  let lastProgressX = world.self.x
  let lastProgressY = world.self.y
  let lastProgressAt = Date.now()
  let lastSendAt = 0
  let nudgeCount = 0
  const deadline = Date.now() + opts.maxMs

  while (Date.now() < deadline && adapter.state === 'ingame') {
    if (opts.stopWhen?.() === true) return true
    const curX = world.self.x
    const curY = world.self.y
    if (Math.hypot(targetX - curX, targetY - curY) <= opts.stopDist) return true

    while (
      wpIdx < waypoints.length - 1 &&
      Math.hypot(waypoints[wpIdx]!.x - curX, waypoints[wpIdx]!.y - curY) <= 4.5
    ) {
      wpIdx++
    }

    const now = Date.now()
    // Allow 1400ms before treating as stuck (in town stamina doesn't drain, so S2C 0x95 syncs at ~1 Hz).
    if (now - lastProgressAt >= 1_400) {
      if (Math.hypot(curX - lastProgressX, curY - lastProgressY) < 1.0) {
        // Alternate walk/run and step perpendicular/away from obstacles (e.g. a rogue guard on the bridge).
        const angle = (nudgeCount % 8) * (Math.PI / 4)
        const dist = 4 + (nudgeCount % 3) * 2
        const useRun = nudgeCount % 2 === 0
        nudgeCount++
        adapter.send({
          type: 'Move',
          run: useRun,
          to: { x: Math.round(curX + Math.cos(angle) * dist), y: Math.round(curY + Math.sin(angle) * dist) },
        })
        await sleep(stepMs * 4)
        waypoints = bfsWalkablePath(
          view,
          world.self.x,
          world.self.y,
          targetX,
          targetY,
          nudgeCount % 2 === 0 ? Math.max(1, prefClear - 1) : prefClear,
          nudgeCount % 2 === 1 ? collectDynamicObstacles(world) : undefined,
        )
        wpIdx = 0
        lastSendAt = 0
      }
      lastProgressX = world.self.x
      lastProgressY = world.self.y
      lastProgressAt = now
    }

    if (now - lastSendAt >= 120) {
      const wp = waypoints[wpIdx] ?? { x: targetX, y: targetY }
      adapter.send({
        type: 'Move',
        run: true,
        to: { x: Math.round(wp.x), y: Math.round(wp.y) },
      })
      lastSendAt = now
    }

    await sleep(stepMs)
  }
  return (
    opts.stopWhen?.() === true ||
    Math.hypot(targetX - world.self.x, targetY - world.self.y) <= opts.stopDist + 2
  )
}

function runD2BotCli(args: readonly string[], timeoutMs = 45_000): Promise<{
  readonly stdout: string
  readonly stderr: string
}> {
  const tsxBin = resolve(process.cwd(), 'node_modules', '.bin', 'tsx')
  const botScript = resolve(process.cwd(), 'tools', 'd2-bot.ts')
  return spawnWithGroupTimeout(tsxBin, [botScript, ...args], {
    cwd: process.cwd(),
    timeoutMs,
    maxBufferBytes: 4 * 1024 * 1024,
    label: 'd2-bot.ts',
  })
}

describe('Phase 7: Full-DRLG E2E Bot Gameplay & .d2s Persistence Roundtrip', () => {
  let dataDir = ''
  let server!: RealmServerHandle

  beforeAll(async () => {
    dataDir = makeTempRealmDir('d2realm-p7-bot-')
    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      // Authentic kernel frame stepping at 15ms keeps multi-screen Blood Moor traversal crisp without starving I/O.
      tickIntervalMs: 15,
      logLevel: 'error',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 1_000, windowMs: 60_000, burst: 1_000 },
        },
      },
    })
  }, 30_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(dataDir)
  }, 20_000)

  it('plays Sorceress from Act 1 town into Blood Moor, kills monster for XP, spends stats, drops/picks gold, persists valid .d2s, and roundtrips on rejoin', async () => {
    // Must be real full 5-Act DRLG, never synthetic fallback.
    expect(server.config.allowSyntheticWorldForTests).toBe(false)
    expect(server.sharedDrlg).not.toBeNull()
    expect(server.sharedDrlg!.sharedBinBuffer).toBeInstanceOf(SharedArrayBuffer)

    const tables = getDefault113cItemDataTables()
    const flow1 = createTestRealmFlow(server.url, {
      requestTimeoutMs: 20_000,
      wsConnectTimeoutMs: 20_000,
      gameHandshakeTimeoutMs: 20_000,
    })
    const flow2 = createTestRealmFlow(server.url, {
      requestTimeoutMs: 20_000,
      wsConnectTimeoutMs: 20_000,
      gameHandshakeTimeoutMs: 20_000,
    })

    const mapService = await loadMapServiceFromDir(DRLG_DIR)

    try {
      await flow1.createAccount('botsorcacct', 'SorcPass123!')
      await flow1.login('botsorcacct', 'SorcPass123!')
      await flow1.enterRealm()
      await flow1.createCharacter({ name: 'BotSorcOne', classId: 1, expansion: true })

      // Verify fresh level-1 .d2s on disk is valid before seeding unspent stat points & gold.
      const d2sPath = join(dataDir, 'chars', 'botsorcone.d2s')
      expect(existsSync(d2sPath)).toBe(true)
      const freshBytes = new Uint8Array(readFileSync(d2sPath))
      expect(verifyD2sChecksum(freshBytes)).toBe(true)
      const freshParsed = tryReadD2sSave113c(freshBytes, tables)
      expect(freshParsed.ok).toBe(true)
      const freshSave = readD2sSave113c(freshBytes, tables)
      expect(freshSave.classId).toBe(1)
      expect(freshSave.attributes.level).toBe(1)
      expect(freshSave.attributes.experience).toBe(0)
      expect(freshSave.items.length).toBeGreaterThan(0)

      // Seed unspent stat points (to verify C2S 0x3A) and starting gold (to verify C2S 0x50 + 0x16).
      // Experience stays strictly 0 so all XP persisted comes 100% from real Blood Moor monster kills.
      const seeded = await seedCharacterAttributes(server, 'BotSorcOne', {
        statpts: 5,
        gold: 500,
      })
      const initialVitality = freshSave.attributes.vitality

      await flow1.selectCharacter('BotSorcOne')
      await flow1.createGame({ name: 'MoorRunOne', description: 'Phase 7 E2E', difficulty: 0 })

      const adapter1 = await flow1.joinGame('MoorRunOne')
      expect(flow1.state).toBe('ingame')

      const world1 = new ClientWorld()
      const events1: ServerEvent[] = []
      let expPackets = 0
      let lastExpAt = 0
      let sawCombatS2c = false
      let totalCastsSent = 0
      let lastGlobalCastAt = 0

      adapter1.onEvent((ev) => {
        events1.push(ev)
        world1.apply(ev)
        if ((ev.type === 'Experience' && ev.value > 0) || (ev.type === 'StatSet' && ev.stat === 13 && ev.value > 0)) {
          if (ev.type === 'Experience') expPackets++
          lastExpAt = Date.now()
        }
        if (
          ev.type === 'CreateMissile' ||
          ev.type === 'SkillCast' ||
          ev.type === 'UnitSkillEvent' ||
          (ev.type === 'UnitMode' &&
            (ev.unitType === 'monster' || ev.unitType === 1) &&
            (ev.source === 0x0c ||
              (ev.npc?.opcode === 0x69 && (ev.mode === 8 || ev.mode === 9 || ev.lifePct === 0))))
        ) {
          sawCombatS2c = true
        }
        if (ev.type === 'LoadAct') {
          mapService.onLoadActPacket(
            { act: ev.act, mapSeed: ev.mapSeed, areaId: ev.areaId || 1 },
            { difficulty: world1.difficulty, revealMode: 'all' },
          )
        } else if (ev.type === 'RoomReveal') {
          mapService.onAddRoomDataPacket({
            roomX: ev.tileX,
            roomY: ev.tileY,
            areaId: ev.areaId,
          })
        } else if (ev.type === 'RoomHide') {
          mapService.onRemoveRoomDataPacket({
            roomX: ev.tileX,
            roomY: ev.tileY,
            areaId: ev.areaId,
          })
        }
      })

      await waitUntil(
        () => !world1.loading && world1.areaId === 1 && world1.self.x > 0 && world1.self.y > 0,
        10_000,
        25,
        'Game #1 initial load in Rogue Encampment',
      )

      const room1 = server.listRooms().find((r) => r.name === 'MoorRunOne')
      expect(room1).toBeDefined()
      expect(room1!.hasFullDrlg).toBe(true)
      expect(world1.self.charClass).toBe(1)
      expect(world1.self.gold).toBe(500)
      expect(world1.self.experience).toBe(0)
      expect(collectOwnedItemCodes(world1).length).toBeGreaterThan(0)

      // ── Step A: Spend 2 real stat points (C2S 0x3A: +1 Strength, +1 Vitality) ──
      adapter1.send({ type: 'AddStatPoint', statId: STAT_STRENGTH, count: 1 })
      adapter1.send({ type: 'AddStatPoint', statId: STAT_VITALITY, count: 1 })
      await waitUntil(
        () =>
          world1.self.stats.getBase(STAT_STRENGTH) === seeded.initialStrength + 1 &&
          world1.self.stats.getBase(STAT_VITALITY) === initialVitality + 1 &&
          world1.self.stats.getBase(STAT_STATPTS) === seeded.initialStatPts - 2,
        6_000,
        25,
        'C2S 0x3A stat updates synced via S2C StatSet',
      )

      // ── Step B: Drop gold on ground (C2S 0x50) and pick it back up (C2S 0x16) ──
      const groundIdsBeforeDrop = new Set<number>(world1.containers.ground.keys())
      adapter1.send({ type: 'DropGold', unitId: world1.selfId, amount: 120 })
      await waitUntil(() => world1.self.gold === 380, 6_000, 25, 'gold reduced to 380 after C2S 0x50')

      let droppedGoldItemId: number | null = null
      await waitUntil(() => {
        for (const [id, item] of world1.containers.ground.entries()) {
          if (!groundIdsBeforeDrop.has(id) && item.code.trim() === 'gld') {
            droppedGoldItemId = id
            return true
          }
        }
        return false
      }, 6_000, 25, 'dropped ground gold item S2C 0x9C')

      adapter1.send({ type: 'PickUpItem', itemId: droppedGoldItemId!, toCursor: false })
      await waitUntil(() => world1.self.gold === 500, 6_000, 25, 'gold restored to 500 after C2S 0x16 pickup')

      // Drop a small distinct amount (35g) and leave it so gold delta (465 + any loot) is also verified on disk.
      adapter1.send({ type: 'DropGold', unitId: world1.selfId, amount: 35 })
      await waitUntil(() => world1.self.gold === 465, 6_000, 25, 'gold adjusted to 465')

      // ── Step C: Navigate out of Rogue Encampment (Area 1) into Blood Moor (Area 2) ──
      const view1 = mapService.getLevelView(1, 'all', true)
      const view2 = mapService.getLevelView(2, 'all', true)
      const townToMoor = stitchWalkGrids(view1, view2)
      const moorGoal = findBloodMoorEntryGoal(townToMoor, view1, view2, world1.self.x, world1.self.y)
      await runAlongPath(adapter1, world1, townToMoor, moorGoal.x, moorGoal.y, {
        stopDist: 4.0,
        maxMs: 40_000,
        minClearance: 3,
        stopWhen: () => world1.areaId === 2,
      })
      expect(
        world1.areaId,
        `expected areaId=2; pos=(${world1.self.x},${world1.self.y}) resolved=${world1.resolveAreaFromRevealedRooms(world1.self.x, world1.self.y)} revAreas=${JSON.stringify(world1.getRevealedAreaIds())} goal=(${moorGoal.x},${moorGoal.y}) seed=0x${world1.mapSeed.toString(16)}`,
      ).toBe(2)

      // ── Step D: Locate a Blood Moor monster, cast Fire Bolt / Attack, and kill for real XP ──
      const skippedMonsters = new Set<number>()
      let target = findNearestHostileInView(world1, view2, skippedMonsters)

      if (target === undefined) {
        const probes: Array<{ readonly wx: number; readonly wy: number; readonly dist: number }> = []
        const w = view2.subWidth
        const h = view2.subHeight
        for (let py = 15; py < h - 15; py += 24) {
          for (let px = 15; px < w - 15; px += 24) {
            if (view2.walkable[py * w + px] !== 0) {
              const wx = view2.subOriginX + px
              const wy = view2.subOriginY + py
              const dist = Math.hypot(wx - world1.self.x, wy - world1.self.y)
              if (dist >= 18) probes.push({ wx, wy, dist })
            }
          }
        }
        probes.sort((a, b) => a.dist - b.dist)
        for (const p of probes.slice(0, 18)) {
          await runAlongPath(adapter1, world1, view2, p.wx, p.wy, {
            stopDist: 8,
            maxMs: 4_000,
            stopWhen: () => findNearestHostileInView(world1, view2, skippedMonsters) !== undefined,
          })
          target = findNearestHostileInView(world1, view2, skippedMonsters)
          if (target !== undefined) break
        }
      }

      expect(target).toBeDefined()

      // Select Fire Bolt (granted by starter Sorceress Short Staff) on right hand.
      adapter1.send({ type: 'SelectSkill', hand: 'right', skill: FIRE_BOLT_SKILL_ID })
      await sleep(80)

      let killedMonster = false
      const groundBeforeCombat = new Set<number>(world1.containers.ground.keys())
      let lastPotionAt = 0
      const potionCooldownMs = 1_500

      for (let attempt = 0; attempt < 5 && world1.self.experience === 0; attempt++) {
        const mon =
          target !== undefined && !target.dead && !skippedMonsters.has(target.id)
            ? target
            : findNearestHostileInView(world1, view2, skippedMonsters)
        if (mon === undefined) break
        const monId = mon.id
        const fightDeadline = Date.now() + 9_000
        let lastCastAt = 0
        let lastMoveAt = 0
        let castsOnTarget = 0

        while (Date.now() < fightDeadline && adapter1.state === 'ingame' && !world1.self.isDead) {
          if (world1.self.experience > 0) {
            killedMonster = true
            break
          }
          const live = world1.getUnit('monster', monId)
          if (live === undefined || live.dead) {
            // Wait briefly for S2C Experience packet after death mode.
            await sleep(150)
            if (world1.self.experience > 0) {
              killedMonster = true
              break
            }
            break
          }

          // Drink a belt healing potion if life dips below 50% (with 1500ms cooldown).
          const nowPot = Date.now()
          if (
            nowPot - lastPotionAt >= potionCooldownMs &&
            world1.self.maxLife > 0 &&
            world1.self.life < world1.self.maxLife * 0.5
          ) {
            const pot = Array.from(world1.containers.belt.values()).find((i) =>
              i.code.trim().startsWith('hp'),
            )
            if (pot !== undefined) {
              lastPotionAt = nowPot
              adapter1.send({ type: 'BeltUse', itemId: pot.id })
            }
          }

          const dist = Math.hypot(live.x - world1.self.x, live.y - world1.self.y)
          const now = Date.now()
          const hasManaForFireBolt = world1.self.mana >= 3

          if (hasManaForFireBolt && dist <= 12 && castsOnTarget < 16) {
            if (now - lastCastAt >= 260) {
              lastCastAt = now
              lastGlobalCastAt = now
              castsOnTarget++
              totalCastsSent++
              adapter1.send({
                type: 'SkillOn',
                hand: 'right',
                target: { unitType: 1, id: monId },
                shift: true,
                hold: false,
              })
            }
          } else if (dist <= 3.0) {
            if (now - lastCastAt >= 220) {
              lastCastAt = now
              lastGlobalCastAt = now
              castsOnTarget++
              totalCastsSent++
              adapter1.send({
                type: 'SkillOn',
                hand: 'left',
                target: { unitType: 1, id: monId },
                shift: false,
                hold: false,
              })
            }
          } else if (now - lastMoveAt >= 120) {
            lastMoveAt = now
            if (dist > 14) {
              await runAlongPath(adapter1, world1, view2, live.x, live.y, {
                stopDist: hasManaForFireBolt ? 9 : 2.8,
                maxMs: 2_000,
                stopWhen: () => {
                  const cur = world1.getUnit('monster', monId)
                  return cur === undefined || cur.dead || world1.self.experience > 0
                },
              })
            } else {
              adapter1.send({
                type: 'Move',
                run: true,
                to: { x: Math.round(live.x), y: Math.round(live.y) },
              })
            }
          }

          await sleep(40)
        }

        if (world1.self.experience === 0) {
          skippedMonsters.add(monId)
          target = undefined
        }
      }

      expect(killedMonster).toBe(true)
      expect(totalCastsSent).toBeGreaterThan(0)
      expect(world1.self.experience).toBeGreaterThan(0)
      expect(expPackets > 0 || events1.some((e) => e.type === 'StatSet' && e.stat === 13 && e.value > 0)).toBe(true)
      expect(sawCombatS2c).toBe(true)

      // If the slain monster dropped gold or a small pickupable item nearby, collect it cleanly.
      const combatDrops = Array.from(world1.containers.ground.values()).filter(
        (it) => !groundBeforeCombat.has(it.id),
      )
      if (combatDrops.length > 0) {
        const drop = combatDrops[0]!
        const dropUnit = world1.getUnit('item', drop.id)
        const dropX = dropUnit !== undefined && dropUnit.x > 0 ? dropUnit.x : drop.gridX
        const dropY = dropUnit !== undefined && dropUnit.y > 0 ? dropUnit.y : drop.gridY
        if (dropX > 0 && dropY > 0) {
          await runAlongPath(adapter1, world1, view2, dropX, dropY, {
            stopDist: 2.5,
            maxMs: 2_500,
          })
        }
        adapter1.send({ type: 'PickUpItem', itemId: drop.id, toCursor: false })
        await sleep(250)
      }

      // ── Step E: Drain any in-flight Fire Bolt missiles (max ~50 frames @ 15ms = 750ms) and S2C XP
      // packets before issuing C2S 0x69 so world1 matches the server-authoritative save snapshot.
      const drainDeadline = Date.now() + 2_500
      while (Date.now() < drainDeadline && adapter1.state === 'ingame') {
        const nowDrain = Date.now()
        if (nowDrain - lastGlobalCastAt >= 1_100 && nowDrain - lastExpAt >= 450) {
          break
        }
        if (
          nowDrain - lastPotionAt >= potionCooldownMs &&
          world1.self.maxLife > 0 &&
          world1.self.life < world1.self.maxLife * 0.5
        ) {
          const pot = Array.from(world1.containers.belt.values()).find((i) =>
            i.code.trim().startsWith('hp'),
          )
          if (pot !== undefined) {
            lastPotionAt = nowDrain
            adapter1.send({ type: 'BeltUse', itemId: pot.id })
          }
        }
        await sleep(50)
      }
      await flow1.leaveToLobby()
      await waitUntil(
        async () =>
          (await server.storage.locks.listLocks()).length === 0 &&
          listLockFilesOnDisk(dataDir).length === 0,
        8_000,
        25,
        'Game #1 character lock released on disk',
      )

      const expectedExp = world1.self.experience
      const expectedLevel = world1.self.level
      const expectedStrength = world1.self.stats.getBase(STAT_STRENGTH)
      const expectedVitality = world1.self.stats.getBase(STAT_VITALITY)
      const expectedStatPts = world1.self.stats.getBase(STAT_STATPTS)
      const expectedGold = world1.self.gold
      const expectedItems = collectOwnedItemCodes(world1)
      console.log(
        `[p7-e2e-bot] area=${world1.areaId} casts=${totalCastsSent} exp=${expectedExp} (pkts=${expPackets}) lvl=${expectedLevel} str=${expectedStrength} vit=${expectedVitality} statpts=${expectedStatPts} gold=${expectedGold} items=${expectedItems.length} combatDrops=${combatDrops.length}`,
      )

      expect(expectedExp).toBeGreaterThan(0)
      expect(expectedStrength).toBe(seeded.initialStrength + 1)
      expect(expectedVitality).toBe(initialVitality + 1)
      expect(expectedGold).toBeGreaterThanOrEqual(465)

      const savedBytes1 = new Uint8Array(readFileSync(d2sPath))
      expect(verifyD2sChecksum(savedBytes1)).toBe(true)
      const parsed1 = tryReadD2sSave113c(savedBytes1, tables)
      expect(parsed1.ok).toBe(true)
      const save1 = readD2sSave113c(savedBytes1, tables)
      expect(save1.name).toBe('BotSorcOne')
      const expEvLog = events1
        .filter((e) => e.type === 'Experience' || (e.type === 'StatSet' && e.stat === 13))
        .map((e) => JSON.stringify(e))
        .join('; ')
      expect(save1.attributes.experience, `expEvents=[${expEvLog}]`).toBe(expectedExp)
      expect(save1.attributes.level).toBe(expectedLevel)
      expect(save1.attributes.strength).toBe(expectedStrength)
      expect(save1.attributes.vitality).toBe(expectedVitality)
      expect(save1.attributes.statpts).toBe(expectedStatPts)
      expect(save1.attributes.gold).toBe(expectedGold)
      expect(collectSavedItemCodes(savedBytes1)).toEqual(expectedItems)
      expect(listLockFilesOnDisk(dataDir)).toEqual([])

      // ── Step F: Re-login with a brand-new flow & join Game #2 -> verify live S2C roundtrip ──
      await flow2.login('botsorcacct', 'SorcPass123!')
      await flow2.enterRealm()
      await flow2.selectCharacter('BotSorcOne')
      await flow2.createGame({ name: 'MoorRunTwo', description: 'Phase 7 rejoin', difficulty: 0 })

      const adapter2 = await flow2.joinGame('MoorRunTwo')
      const world2 = new ClientWorld()
      adapter2.onEvent((ev) => {
        world2.apply(ev)
      })
      await waitUntil(
        () =>
          !world2.loading &&
          world2.areaId === 1 &&
          world2.self.x > 0 &&
          world2.self.stats.getBase(STAT_STRENGTH) > 0 &&
          world2.self.stats.getBase(STAT_VITALITY) > 0 &&
          collectOwnedItemCodes(world2).length >= expectedItems.length,
        10_000,
        25,
        'Game #2 initial load, stats, and items complete',
      )

      expect(world2.self.experience).toBe(expectedExp)
      expect(world2.self.level).toBe(expectedLevel)
      expect(world2.self.stats.getBase(STAT_STRENGTH)).toBe(expectedStrength)
      expect(world2.self.stats.getBase(STAT_VITALITY)).toBe(expectedVitality)
      expect(world2.self.stats.getBase(STAT_STATPTS)).toBe(expectedStatPts)
      expect(world2.self.gold).toBe(expectedGold)
      expect(collectOwnedItemCodes(world2)).toEqual(expectedItems)

      // Leave Game #2 cleanly and verify .d2s remains valid & unlocked.
      await flow2.leaveToLobby()
      await waitUntil(
        async () =>
          (await server.storage.locks.listLocks()).length === 0 &&
          listLockFilesOnDisk(dataDir).length === 0,
        8_000,
        25,
        'Game #2 character lock released on disk',
      )
      const savedBytes2 = new Uint8Array(readFileSync(d2sPath))
      expect(verifyD2sChecksum(savedBytes2)).toBe(true)
      expect(tryReadD2sSave113c(savedBytes2, tables).ok).toBe(true)
      const save2 = readD2sSave113c(savedBytes2, tables)
      expect(save2.attributes.experience).toBe(expectedExp)
      expect(save2.attributes.strength).toBe(expectedStrength)
      expect(save2.attributes.vitality).toBe(expectedVitality)
      expect(save2.attributes.statpts).toBe(expectedStatPts)
      expect(save2.attributes.gold).toBe(expectedGold)
      expect(collectSavedItemCodes(savedBytes2)).toEqual(expectedItems)
      expect(server.saveCoordinator.getTotalStorageErrorCount()).toBe(0)
    } finally {
      await flow1.close().catch(() => {})
      await flow2.close().catch(() => {})
      for (const r of server.listRooms()) {
        await server.scheduler.endGame(r.gameId).catch(() => {})
      }
    }
  }, 90_000)

  it('runs tools/d2-bot.ts --via=realm CLI end-to-end against the live daemon and produces a valid .d2cap + .d2s', async () => {
    const captureDir = makeTempRealmDir('d2realm-p7-d2cap-')
    const capturePath = join(captureDir, 'bot-roundtrip.d2cap')
    const accountsFilePath = join(captureDir, 'bot-accounts.json')

    try {
      const { stdout } = await runD2BotCli([
        'join',
        '--via=realm',
        `--url=${server.url}`,
        `--accounts-file=${accountsFilePath}`,
        '--account=clirealmbot',
        '--password=CliBotPass123!',
        '--char=CliBotSorc',
        '--class=1',
        '--game=CliBotRoom',
        '--create-game',
        '--idle=1',
        '--world',
        `--capture=${capturePath}`,
      ])

      expect(stdout).toContain('[d2-bot:entered]')
      expect(stdout).toContain('area=1')
      expect(stdout).toContain('CliBotSorc')
      expect(stdout).toContain('[d2-bot:final]')
      expect(stdout).toContain('errs=0')
      expect(existsSync(accountsFilePath)).toBe(true)

      // Verify .d2cap capture written to temp directory has valid header and real packet records.
      expect(existsSync(capturePath)).toBe(true)
      const capLines = readFileSync(capturePath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      expect(capLines.length).toBeGreaterThan(5)
      const capHeader = JSON.parse(capLines[0]!) as {
        readonly format?: unknown
        readonly character?: unknown
        readonly server?: unknown
      }
      expect(capHeader.format).toBe('d2cap-v1')
      expect(capHeader.character).toBe('CliBotSorc')
      expect(typeof capHeader.server === 'string' && capHeader.server.includes('via=realm')).toBe(true)

      // Verify lock released and .d2s save on disk is valid.
      await waitUntil(
        async () =>
          (await server.storage.locks.getCharLock('CliBotSorc')) === null &&
          listLockFilesOnDisk(dataDir).length === 0,
        8_000,
        25,
        'CliBotSorc lock released',
      )
      const cliD2sPath = join(dataDir, 'chars', 'clibotsorc.d2s')
      expect(existsSync(cliD2sPath)).toBe(true)
      const cliBytes = new Uint8Array(readFileSync(cliD2sPath))
      expect(verifyD2sChecksum(cliBytes)).toBe(true)
      expect(tryReadD2sSave113c(cliBytes, getDefault113cItemDataTables()).ok).toBe(true)
    } finally {
      removeTempRealmDir(captureDir)
      for (const r of server.listRooms()) {
        await server.scheduler.endGame(r.gameId).catch(() => {})
      }
    }
  }, 55_000)
})

describe('d2-bot CLI transport default', () => {
  it('defaults d2-bot --via to mixed unless --via or --url is explicitly specified', () => {
    expect(parseBotViaMode(undefined)).toBe('mixed')
    expect(parseBotViaMode(undefined, false)).toBe('mixed')
    expect(parseBotViaMode(undefined, true)).toBe('realm')
    expect(parseBotViaMode('realm')).toBe('realm')
    expect(parseBotViaMode('wss')).toBe('wss')
    expect(parseBotViaMode('tcp')).toBe('tcp')
    expect(parseBotViaMode('mixed', true)).toBe('mixed')
  })
})
