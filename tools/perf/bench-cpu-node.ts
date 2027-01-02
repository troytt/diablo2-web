/**
 * @file tools/perf/bench-cpu-node.ts
 * Suite B: Deterministic Node CPU micro/macro benchmarks (zero browser/GPU variance).
 *
 * Covers netproto framing/Huffman/replay, ClientWorld 80-monster/200-missile heavy-combat ticks,
 * StatEngine aggregation, HudModel sync tiers (clean fast-path / vitals / full), D2Common
 * pathfinding/raytrace/distance/spatial-grid/predictor, and isolated in-thread SP kernel ticks.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AutomapView } from '../../src/client/automap/automap-view.ts'
import {
  HUD_DIRTY_FULL,
  HUD_DIRTY_VITALS,
  HudModel,
} from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import type { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { MonsterSpatialGrid } from '../../src/client/world/sim/missile-collision.ts'
import { aggregateUnit } from '../../src/client/world/stat-engine.ts'
import { D2StatId } from '../../src/client/world/stat-list.ts'
import { hydrateNodeExternalData } from '../lib/hydrate-external-data.ts'
import { COLLISION_RayTrace113c } from '../../src/common/path/collision.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { findPlayerPathD2Common113c, type D2CommonPathView } from '../../src/common/path/pathfind.ts'
import { D2Common_10399_AtSubtiles } from '../../src/common/path/step.ts'
import {
  InMemoryPacketTap,
  defaultD2gsHuffmanCodec,
  type ItemData,
  type PacketTapEntry,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/index.ts'
import { replayD2CapText } from '../netproto-replay.ts'
import {
  round,
  summarize,
  type BenchmarkHarnessVersion,
  type CpuBenchmarkResult,
  type CpuOpResult,
  type PresetConfig,
} from './benchmark-types.ts'

export interface CpuBenchOptions {
  readonly harness?: BenchmarkHarnessVersion | undefined
}

interface TrackedBenchMissile {
  id: number
  readonly key: string
  readonly ang: number
}

function maybeGc(): boolean {
  const g = globalThis as { readonly gc?: (() => void) | undefined }
  if (typeof g.gc === 'function') {
    g.gc()
    return true
  }
  return false
}

function measureOp(
  id: string,
  category: CpuOpResult['category'],
  label: string,
  warmupBatches: number,
  batches: number,
  batchSize: number,
  fn: (batchIndex: number) => void,
  detail?: string,
): CpuOpResult {
  const safeBatches = Math.max(1, batches)
  const safeWarmup = Math.max(1, warmupBatches)
  for (let i = 0; i < safeWarmup; i++) {
    fn(i)
  }
  const gcOk = maybeGc()
  const heapBefore = gcOk ? process.memoryUsage().heapUsed : 0
  const samples: number[] = []
  let totalMs = 0
  for (let i = 0; i < safeBatches; i++) {
    const t0 = performance.now()
    fn(i)
    const dt = performance.now() - t0
    samples.push(dt)
    totalMs += dt
  }
  const heapAfter = gcOk ? process.memoryUsage().heapUsed : 0
  const totalOps = safeBatches * batchSize
  const avgMs = totalMs / totalOps
  const avgUs = avgMs * 1000
  const opsPerSec = totalMs > 0 ? Math.round((totalOps * 1000) / totalMs) : 0
  return {
    id,
    category,
    label,
    iterations: totalOps,
    batchSize,
    totalMs: round(totalMs, 2),
    avgMs: round(avgMs, 4),
    avgUs: round(avgUs, 2),
    opsPerSec,
    batchMs: summarize(samples, 3),
    heapDeltaKB: gcOk ? round((heapAfter - heapBefore) / 1024, 1) : null,
    ...(detail !== undefined ? { detail } : {}),
  }
}

function scaled(base: number, scale: number, min = 1): number {
  return Math.max(min, Math.round(base * scale))
}

function makeBenchItem(id: number, code: string, bodyLoc: number, stats: readonly { readonly statId: number; readonly param: number; readonly value: number }[]): ItemData {
  return {
    id,
    itemId: id,
    opcode: bodyLoc > 0 ? 0x9d : 0x9c,
    action: bodyLoc > 0 ? 0x06 : 0x03,
    category: bodyLoc > 0 ? 1 : 0,
    flags: 0x00100010,
    rawFlags: 0x00100010,
    version: 101,
    location: bodyLoc > 0 ? 1 : 3,
    container: bodyLoc > 0 ? 'equipped' : 'ground',
    bodyLoc,
    equippedSlot: bodyLoc,
    gridX: 0,
    gridY: 0,
    storePage: 0,
    storagePage: 0,
    worldX: 5040 + (id % 12) - 6,
    worldY: 5040 + ((id * 3) % 12) - 6,
    x: 5040 + (id % 12) - 6,
    y: 5040 + ((id * 3) % 12) - 6,
    code,
    rawCode: code.padEnd(4, ' '),
    quality: 7,
    itemLevel: 85,
    compact: false,
    simple: false,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: bodyLoc > 0,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    invWidth: 1,
    invHeight: 1,
    stats,
    setBonusStats: [],
    runewordStats: [],
  } as unknown as ItemData
}

function createEndgameWorld(areaId = 1): ClientWorld {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x12345678, areaId } as unknown as ServerEvent)
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    unit: {
      unitType: 0,
      id: 1,
      classId: 1,
      name: 'BenchSorc',
      x: 5040,
      y: 5040,
      mode: 1,
      direction: 0,
      lifePct: 128,
    },
  } as unknown as ServerEvent)
  world.self.level = 85
  world.self.stats.set(D2StatId.Level, 85)
  world.self.stats.set(D2StatId.Strength, 156)
  world.self.stats.set(D2StatId.Dexterity, 75)
  world.self.stats.set(D2StatId.Vitality, 260)
  world.self.stats.set(D2StatId.Energy, 55)
  world.self.stats.set(D2StatId.MaxHp, 1250 * 256)
  world.self.stats.set(D2StatId.HitPoints, 1200 * 256)
  world.self.stats.set(D2StatId.MaxMana, 920 * 256)
  world.self.stats.set(D2StatId.Mana, 880 * 256)
  world.self.life = 1200
  world.self.maxLife = 1250
  world.self.mana = 880
  world.self.maxMana = 920

  for (const st of [10, 16, 30, 32, 51, 98, 100, 134]) {
    world._self.states.add(st)
  }
  for (let sk = 36; sk <= 65; sk++) {
    const lvl = sk % 5 === 0 ? 20 : 1
    world._self.skills.set(sk, lvl)
    world._self.skillEntries.set(sk, { skillId: sk, level: lvl, baseLevel: lvl, bonus: 0 })
  }

  const equippedSpecs: readonly [number, string, number][] = [
    [101, 'uap', 1],
    [102, 'amu', 2],
    [103, 'utp', 3],
    [104, 'oba', 4],
    [105, 'uit', 5],
    [106, 'rin', 6],
    [107, 'rin', 7],
    [108, 'ulc', 8],
    [109, 'xtb', 9],
    [110, 'tlg', 10],
  ]
  for (const [id, code, bodyLoc] of equippedSpecs) {
    const item = makeBenchItem(id, code, bodyLoc, [
      { statId: 127, param: 0, value: bodyLoc <= 4 ? 2 : 0 },
      { statId: 105, param: 0, value: 15 },
      { statId: 39, param: 0, value: 12 },
      { statId: 41, param: 0, value: 12 },
      { statId: 43, param: 0, value: 12 },
      { statId: 45, param: 0, value: 12 },
      { statId: 7, param: 0, value: 45 * 256 },
      { statId: 216, param: 0, value: 12 },
      { statId: 224, param: 0, value: 24 },
    ])
    world.apply({ type: 'ItemEvent', action: 0x06, item } as unknown as ServerEvent)
  }

  return world
}

function populateHeavyCombat(world: ClientWorld, staggerInitialRadius = false): TrackedBenchMissile[] {
  const cx = 5040
  const cy = 5040
  // 80 monsters (40 near + 40 mid/far), 150 total unit overlays
  let overlayCount = 0
  for (let i = 0; i < 80; i++) {
    const ring = i < 40 ? 4 + (i % 7) * 2 : 45 + (i % 40) * 2
    const ang = (i / 40) * Math.PI * 2
    const mx = Math.round(cx + Math.cos(ang) * ring)
    const my = Math.round(cy + Math.sin(ang) * ring)
    const id = 2000 + i
    world.apply({
      type: 'UnitAssign',
      isSelf: false,
      unit: {
        unitType: 1,
        id,
        classId: (i % 5) + 1,
        x: mx,
        y: my,
        lifePct: 120,
        mode: 2,
        isChampion: i % 4 === 0,
        isUnique: i % 8 === 0,
      },
    } as unknown as ServerEvent)
    const mon = world.getUnit('monster', id)
    if (mon) {
      mon.states.add(8)
      mon.states.add(9)
      if (i % 3 === 0) mon.states.add(11)
      const countForMon = i < 70 ? 2 : 1
      for (let o = 0; o < countForMon && overlayCount < 150; o++) {
        world.attachUnitOverlay(mon, o === 0 ? 'lightning' : 'multigleam', true)
        overlayCount++
      }
    }
  }
  // 50 ground items
  for (let i = 0; i < 50; i++) {
    const id = 4000 + i
    const item = makeBenchItem(id, i % 2 === 0 ? 'lsd' : 'chn', 0, [])
    world.apply({
      type: 'ItemEvent',
      action: 3,
      item,
    } as unknown as ServerEvent)
  }
  // 200 missiles
  const keys = ['fireball', 'chargedbolt', 'icebolt', 'lightningbolt'] as const
  const tracked: TrackedBenchMissile[] = []
  for (let i = 0; i < 200; i++) {
    const ang = (i / 200) * Math.PI * 2
    const key = keys[i % keys.length]!
    const r0 = staggerInitialRadius ? 2 + (i % 16) : 2
    const m = world.spawnMissileByKey(
      key,
      cx + Math.cos(ang) * r0,
      cy + Math.sin(ang) * r0,
      cx + Math.cos(ang) * 24,
      cy + Math.sin(ang) * 24,
      { ownerType: 'player', ownerId: 1, maxTicks: 1000, pierce: true },
    )
    tracked.push({ id: m.id, key, ang })
  }
  return tracked
}

function loadAllD2CapFixtures(rootDir: string): { readonly texts: readonly string[]; readonly files: number } {
  const baseDir = resolve(rootDir, 'tests/fixtures/netproto')
  const mpDir = join(baseDir, 'mp')
  const paths: string[] = []
  for (const dir of [baseDir, mpDir]) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir).sort()) {
      if (f.endsWith('.d2cap')) paths.push(join(dir, f))
    }
  }
  const texts = paths.map((p) => readFileSync(p, 'utf8'))
  return { texts, files: paths.length }
}

export function runCpuBenchmarks(
  rootDir: string,
  preset: PresetConfig,
  options: CpuBenchOptions = {},
): CpuBenchmarkResult {
  const harness: BenchmarkHarnessVersion = options.harness ?? 'v2'
  const isV3 = harness === 'v3'
  hydrateNodeExternalData()

  const gcExposed = maybeGc()
  const ops: CpuOpResult[] = []

  // 1. Strict replay of all committed .d2cap fixtures
  const { texts: capTexts, files: d2capFiles } = loadAllD2CapFixtures(rootDir)
  let recordsPerIter = 0
  if (capTexts.length > 0) {
    ops.push(
      measureOp(
        'netproto_replay_24_d2cap',
        'netproto',
        `Replay all ${d2capFiles} .d2cap fixtures (strict)`,
        1,
        preset.replayIters,
        1,
        () => {
          let totalRecs = 0
          for (let i = 0; i < capTexts.length; i++) {
            const res = replayD2CapText(capTexts[i]!, { strict: true })
            if (res.protocolErrors > 0) {
              throw new Error(`Unexpected replay error: ${res.errorMessages[0] ?? 'unknown'}`)
            }
            totalRecs += res.totalRecords
          }
          recordsPerIter = totalRecs
        },
        '8,202 records/iter',
      ),
    )
    const last = ops[ops.length - 1]!
    if (recordsPerIter > 0 && last.detail) {
      ;(last as { detail: string }).detail = `${recordsPerIter} records/iter (${round((last.avgMs * 1000) / recordsPerIter, 2)} us/rec)`
    }
  }

  // 2. Huffman decompressInto
  const compressedSamples: Array<{ readonly src: Uint8Array; readonly len: number }> = []
  let seed = 0x9e3779b9
  const nextByte = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 24) & 0xff
  }
  for (let i = 0; i < 64; i++) {
    const len = 32 + (i % 16) * 24
    const raw = new Uint8Array(len)
    for (let j = 0; j < len; j++) {
      raw[j] = j % 3 === 0 ? 0 : nextByte() & 0x3f
    }
    compressedSamples.push({ src: defaultD2gsHuffmanCodec.compress(raw), len })
  }
  const huffScratch = new Uint8Array(8192)
  let huffSink = 0
  ops.push(
    measureOp(
      'netproto_huffman_decompress_into',
      'netproto',
      'D2gsHuffmanCodec.decompressInto (reused 8 KiB)',
      5,
      scaled(40, preset.cpuScale, 10),
      512,
      () => {
        for (let i = 0; i < 512; i++) {
          const s = compressedSamples[i & 63]!
          huffSink += defaultD2gsHuffmanCodec.decompressInto(s.src, huffScratch, s.len)
        }
      },
      '32..392 B payloads',
    ),
  )

  // 3. InMemoryPacketTap(4000) O(1) ring
  const tap = new InMemoryPacketTap(4000)
  const tapEntry: PacketTapEntry = {
    t: 1000,
    conn: 'game',
    dir: 's2c',
    raw: new Uint8Array([0x18, 0x01, 0x02, 0x03, 0x04, 0x05]),
    packetId: 0x18,
  }
  ops.push(
    measureOp(
      'netproto_packet_tap_ring',
      'netproto',
      'InMemoryPacketTap(4000).record()',
      5,
      scaled(30, preset.cpuScale, 8),
      4000,
      () => {
        for (let i = 0; i < 4000; i++) {
          tap.record(tapEntry)
        }
      },
    ),
  )

  // 4. Heavy combat burst populate (80m / 200p / 150o / 50g)
  ops.push(
    measureOp(
      'sim_world_heavy_combat_burst',
      'simulation',
      'ClientWorld burst apply (80m/200p/150o/50g)',
      2,
      scaled(12, preset.cpuScale, 4),
      1,
      () => {
        const w = createEndgameWorld()
        populateHeavyCombat(w)
      },
    ),
  )

  // 5. Heavy combat world.tick(40)
  const combatWorld = createEndgameWorld(1)
  populateHeavyCombat(combatWorld)
  const tickWorld = isV3 ? createEndgameWorld(2) : combatWorld
  const trackedMissiles = isV3 ? populateHeavyCombat(tickWorld, true) : []
  let tickNow = 10_000
  let v3MissileRespawns = 0
  const tickWarmup = 10
  const tickBatches = scaled(120, preset.cpuScale, 40)
  let tickCallCount = 0
  const tickOp = measureOp(
    'sim_world_heavy_combat_tick',
    'simulation',
    isV3
      ? 'ClientWorld.tick(40) (80m/200p/150o/50g, areaId=2)'
      : 'ClientWorld.tick(40) (80m/200p/150o/50g)',
    tickWarmup,
    tickBatches,
    1,
    (idx) => {
      if (isV3) {
        // Maintain only the exact 200 primary tracked missiles so transient child
        // explosions/trails (e.g. lightninghit, fireexplosion2) expire naturally.
        for (let i = 0; i < trackedMissiles.length; i++) {
          const tr = trackedMissiles[i]!
          let u = tickWorld.getUnit('missile', tr.id)
          if (!u) {
            const sx = 5040 + Math.cos(tr.ang) * 2
            const sy = 5040 + Math.sin(tr.ang) * 2
            u = tickWorld.spawnMissileByKey(
              tr.key,
              sx,
              sy,
              5040 + Math.cos(tr.ang) * 24,
              5040 + Math.sin(tr.ang) * 24,
              { ownerType: 'player', ownerId: 1, maxTicks: 1000, pierce: true },
            )
            tr.id = u.id
            if (tickCallCount >= tickWarmup) v3MissileRespawns++
          } else {
            const dx = u.x - 5040
            const dy = u.y - 5040
            if (dx * dx + dy * dy > 18 * 18) {
              u.x = 5040 + Math.cos(tr.ang) * 2
              u.y = 5040 + Math.sin(tr.ang) * 2
            }
            u.ageTicks = 1
            u.maxTicks = 1000
          }
        }
      } else {
        // Keep missiles looping around player so active count stays at 200
        for (const u of tickWorld.units.values()) {
          if (u.unitType !== 'missile') continue
          u.x = 5040 + ((u.id + idx) % 20) - 10
          u.y = 5040 + ((u.id * 3 + idx) % 20) - 10
          u.ageTicks = 1
          u.maxTicks = 1000
        }
      }
      tickNow += 40
      tickWorld.tick(40, tickNow)
      tickCallCount++
    },
  )
  if (isV3) {
    let totalEnd = 0
    for (const u of tickWorld.units.values()) {
      if (u.unitType === 'missile') totalEnd++
    }
    let trackedEnd = 0
    for (let i = 0; i < trackedMissiles.length; i++) {
      if (tickWorld.getUnit('missile', trackedMissiles[i]!.id)) trackedEnd++
    }
    ;(tickOp as { detail: string }).detail =
      `areaId=${tickWorld.areaId} trackedEnd=${trackedEnd}/${trackedMissiles.length} totalMissilesEnd=${totalEnd} respawns=${v3MissileRespawns}`
  }
  ops.push(tickOp)

  // 6. StatEngine aggregateUnit
  let statSink = 0
  ops.push(
    measureOp(
      'sim_stat_aggregate',
      'simulation',
      'aggregateUnit (lvl85, 10 items, 8 states)',
      5,
      scaled(40, preset.cpuScale, 10),
      100,
      () => {
        for (let i = 0; i < 100; i++) {
          const agg = aggregateUnit({
            kind: 'player',
            stats: combatWorld.self.stats,
            level: 85,
            activeStates: combatWorld.self.states,
            classId: 1,
            hardSkillLevels: combatWorld.self.skills,
            containers: combatWorld.containers,
          })
          statSink += agg.total(39)
        }
      },
    ),
  )

  // 7-9. HudModel syncFromWorld (clean fast-path / vitals dirty / full dirty)
  const hudManager = new HudManager()
  const predictor = new LocalMovementPredictor({ initialX: 5040, initialY: 5040 })
  const automap = new AutomapView()
  const hudModel = new HudModel({
    world: combatWorld,
    hudManager,
    predictor,
    automap,
    onCommand: () => {},
  })
  hudModel.syncFromWorld()

  ops.push(
    measureOp(
      'sim_hud_sync_fast_path',
      'hud',
      'HudModel.syncFromWorld (clean fast-path)',
      5,
      scaled(40, preset.cpuScale, 10),
      200,
      () => {
        for (let i = 0; i < 200; i++) {
          hudModel.syncFromWorld()
        }
      },
    ),
  )

  ops.push(
    measureOp(
      'sim_hud_sync_vitals_dirty',
      'hud',
      isV3
        ? 'HudModel.flushPendingHudSync (HUD_DIRTY_VITALS)'
        : 'HudModel.syncFromWorld (HUD_DIRTY_VITALS)',
      5,
      scaled(30, preset.cpuScale, 10),
      50,
      (b) => {
        for (let i = 0; i < 50; i++) {
          combatWorld.self.life = 1100 + ((b + i) & 63)
          hudModel.markDirty(HUD_DIRTY_VITALS)
          if (isV3) hudModel.flushPendingHudSync()
          else hudModel.syncFromWorld()
        }
      },
      isV3 ? 'granular vitals-only flush' : undefined,
    ),
  )

  hudManager.leftPanel = 'char'
  hudManager.rightPanel = 'inv'
  ops.push(
    measureOp(
      'sim_hud_sync_full_dirty',
      'hud',
      'HudModel.syncFromWorld (HUD_DIRTY_FULL, char+inv open)',
      5,
      scaled(40, preset.cpuScale, 12),
      5,
      (b) => {
        for (let i = 0; i < 5; i++) {
          combatWorld.self.stats.set(D2StatId.Strength, 156 + ((b * 5 + i) & 3))
          hudModel.markDirty(HUD_DIRTY_FULL)
          hudModel.syncFromWorld()
        }
      },
      'invalidates combatRevision each call',
    ),
  )
  hudManager.leftPanel = 'none'
  hudManager.rightPanel = 'none'

  // 10. Pathfinding, raytrace, distance LUT, spatial grid, predictor
  const gridW = 80
  const gridH = 80
  const walkable = new Uint8Array(gridW * gridH).fill(1)
  const collision = new Uint16Array(gridW * gridH)
  for (let y = 25; y <= 55; y++) {
    walkable[y * gridW + 40] = 0
    collision[y * gridW + 40] = 0x0001
  }
  const pathView: D2CommonPathView = {
    areaId: 1,
    subWidth: gridW,
    subHeight: gridH,
    subOriginX: 5000,
    subOriginY: 5000,
    walkable,
    collision,
  }
  let pathSink = 0
  ops.push(
    measureOp(
      'pathfind_d2common_obstructed',
      'pathfinding',
      'findPlayerPathD2Common113c (obstructed wall)',
      5,
      scaled(40, preset.cpuScale, 12),
      10,
      (b) => {
        for (let i = 0; i < 10; i++) {
          const r = findPlayerPathD2Common113c(pathView, 5032, 5036 + ((b + i) & 7), 5048, 5036 + ((b + i * 3) & 7))
          pathSink += r.path.length
        }
      },
    ),
  )

  const isBlocked = (x: number, y: number): boolean => {
    const lx = x - 5000
    const ly = y - 5000
    if (lx < 0 || ly < 0 || lx >= gridW || ly >= gridH) return true
    return (collision[ly * gridW + lx]! & 0x0804) !== 0
  }
  ops.push(
    measureOp(
      'collision_raytrace_113c',
      'pathfinding',
      'COLLISION_RayTrace113c (20-subtile ray)',
      5,
      scaled(30, preset.cpuScale, 8),
      1000,
      (b) => {
        for (let i = 0; i < 1000; i++) {
          if (COLLISION_RayTrace113c(5025, 5025 + (i & 31), 5050, 5025 + ((b + i) & 31), isBlocked)) {
            pathSink++
          }
        }
      },
    ),
  )

  ops.push(
    measureOp(
      'collision_distance_10399',
      'pathfinding',
      'D2Common_10399_AtSubtiles (size-adjusted)',
      5,
      scaled(30, preset.cpuScale, 8),
      5000,
      () => {
        for (let i = 0; i < 5000; i++) {
          pathSink += D2Common_10399_AtSubtiles(5040, 5040, 2, 5040 + (i & 15), 5040 + ((i >> 4) & 15), 2)
        }
      },
    ),
  )

  const monsters: ClientUnit[] = []
  for (const u of combatWorld.units.values()) {
    if (u.unitType === 'monster') monsters.push(u)
  }
  while (monsters.length < 200 && monsters.length > 0) {
    monsters.push(monsters[monsters.length % 80]!)
  }
  const spatialGrid = new MonsterSpatialGrid()
  const queryOut: ClientUnit[] = []
  ops.push(
    measureOp(
      'spatial_grid_rebuild_query',
      'pathfinding',
      'MonsterSpatialGrid (200 insert + 200 queryStepInto)',
      5,
      scaled(40, preset.cpuScale, 12),
      1,
      () => {
        spatialGrid.clear()
        for (let i = 0; i < monsters.length; i++) {
          spatialGrid.insert(monsters[i]!)
        }
        for (let i = 0; i < 200; i++) {
          const x0 = 5020 + (i % 40)
          const y0 = 5020 + ((i * 5) % 40)
          spatialGrid.queryStepInto(x0, y0, x0 + 2, y0 + 1, queryOut)
          pathSink += queryOut.length
        }
      },
      'per full tick',
    ),
  )

  const benchPred = new LocalMovementPredictor({ initialX: 5010, initialY: 5010 })
  benchPred.setCollisionChecker((x, y) => isBlocked(x, y))
  const waypoints = Array.from({ length: 12 }, (_, i) => ({ x: 5012 + i * 2, y: 5010 + (i % 4) }))
  ops.push(
    measureOp(
      'movement_predictor_step',
      'pathfinding',
      'LocalMovementPredictor.stepTicks(1)',
      5,
      scaled(30, preset.cpuScale, 8),
      200,
      () => {
        for (let i = 0; i < 200; i++) {
          if (i % 20 === 0) {
            benchPred.resetTo(5010, 5010)
            benchPred.setPath(waypoints, true)
          }
          benchPred.stepTicks(1)
        }
      },
    ),
  )

  // 11. Isolated in-thread SP kernel tick & exportD2s (SparseMemory113c baseline)
  const kernelAdapter = new LocalKernelD2gsAdapter113c({
    charName: 'BenchKrn',
    classId: 1,
    mapSeed: 0x12345678,
    captureOutboxes: false,
  })
  try {
    ops.push(
      measureOp(
        'sim_kernel_sp_tick',
        'kernel',
        'LocalKernelD2gsAdapter113c.stepFrame()',
        10,
        preset.kernelTicks,
        1,
        () => {
          kernelAdapter.stepFrame()
        },
        'isolated server-kernel cost',
      ),
    )
    ops.push(
      measureOp(
        'sim_kernel_export_d2s',
        'kernel',
        'LocalKernelD2gsAdapter113c.exportD2s()',
        3,
        scaled(30, preset.cpuScale, 10),
        1,
        () => {
          pathSink += kernelAdapter.exportD2s().byteLength
        },
      ),
    )
  } finally {
    kernelAdapter.leave()
  }

  // Keep sinks observable to prevent dead-code elimination.
  if (huffSink === -1 && statSink === -1 && pathSink === -1) {
    throw new Error('unreachable sink guard')
  }

  return {
    gcExposed,
    d2capFiles,
    d2capRecordsPerIter: recordsPerIter,
    operations: ops,
  }
}
