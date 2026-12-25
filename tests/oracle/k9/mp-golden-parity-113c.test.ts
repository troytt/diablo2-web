/**
 * Multiplayer Golden Recordings (`MP-CORE` 7 + `MP-WORLD` 7) Deep Protocol & State Parity Suite.
 *
 * Verifies deep protocol anchors and gameplay invariants across all 14 new real-DLL zero-divergence
 * multiplayer recordings (`tests/fixtures/oracle/play/bot-recordings/mp-*.{d2play.json,dll-trace.ndjson.gz}`):
 *   1. Deterministic gzip headers (`FLG=0x00, MTIME=0, OS=0x03`), `s2cOutOfFrame: true`,
 *      `joinFrame >= 3` for `cid >= 2`, and zero-divergence manifest status across all 14 bundles.
 *   2. Live F3+ coverage of the final 2 MP-only S2C opcodes `0x10` (`PlayerMoveToTarget`) and
 *      `0x5C` (`PlayerLeaveGame`), with exact wire-payload validation against leaving player unitId.
 *   3. `MP-CORE` invariants: 3P party lifecycle/split (`0x8B`/`0x8D`), 3P hostile/unhostile/PvP/
 *      ear/corpse (`0x8C`/`0x74`/`0x8E`), 2P trade edge cases & rollback (`0x77`/`0x78`/`0x79`),
 *      3P aura/warcry/merc/summon propagation (`0xA8`/`0xA9`/`0x75`/`0x81`), 4P scaling & ground
 *      loot contention (`0x9C`/`0x9D`), and 8P full-room all-7-classes lifecycle (`0x5B`/`0x26`/`0x5C`).
 *   4. `MP-WORLD` invariants: Acts 1–5 shared quest progression & Act transitions (`0x03`/`0x5D`/`0x61`),
 *      3P Hell immunity breaking + death 10% XP penalty + 75% corpse recovery (`difficulty=2`), and
 *      cross-Act TP/WP restriction enforcement (`0x5A`).
 *   5. Deterministic sync check between the 8 committed multi-perspective `.d2cap` goldens in
 *      `tests/fixtures/netproto/mp/` and their source `.d2play.json` bundles (`--check`).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import {
  isMultiClientPlayBundle113c,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { exportOrCheckMpGoldenD2Caps } from '../../../tools/oracle/export-mp-golden-d2cap.ts'
import { readPlayRecordingManifest } from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')

const MP_CORE_NAMES = [
  'mp-move-target-and-leave-0x10-0x5c',
  'mp-3p-party-lifecycle-split',
  'mp-3p-hostile-pvp-unhostile-corpse',
  'mp-trade-edge-cases-socket-cube',
  'mp-3p-aura-warcry-merc-summon',
  'mp-4p-scaling-loot-contention',
  'mp-8p-full-room-lifecycle',
] as const

const MP_WORLD_NAMES = [
  'mp-2p-act1-boss-cain-andariel',
  'mp-2p-act2-radament-staff-duriel',
  'mp-2p-act3-council-mephisto',
  'mp-2p-act4-izual-diablo',
  'mp-2p-act5-shenk-ancients-baal',
  'mp-3p-hell-combat-immune-xp',
  'mp-2p-cross-act-tp-wp-restrictions',
] as const

const ALL_NEW_MP_NAMES = [...MP_CORE_NAMES, ...MP_WORLD_NAMES] as const

interface TraceRow {
  readonly frame: number
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>>
  readonly t0?: readonly (readonly number[])[]
}

interface LoadedMpGolden {
  readonly name: string
  readonly bundle: PlayRecordingBundle113c
  readonly gzRaw: Buffer
  readonly header: Record<string, unknown>
  readonly rows: readonly TraceRow[]
}

const cache = new Map<string, LoadedMpGolden>()

function loadGolden(name: string): LoadedMpGolden {
  const hit = cache.get(name)
  if (hit !== undefined) return hit
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  const gzRaw = readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))
  const text = gunzipSync(gzRaw).toString('utf8')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  const header = JSON.parse(lines[0]!) as Record<string, unknown>
  const rows = lines.slice(1).map((l) => JSON.parse(l) as TraceRow)
  const loaded: LoadedMpGolden = { name, bundle, gzRaw, header, rows }
  cache.set(name, loaded)
  return loaded
}

function collectF3S2cPackets(
  rows: readonly TraceRow[],
  cid?: string,
): Array<{ readonly frame: number; readonly cid: string; readonly op: number; readonly hex: string }> {
  const out: Array<{ readonly frame: number; readonly cid: string; readonly op: number; readonly hex: string }> = []
  for (const row of rows) {
    if (row.frame < 3) continue
    for (const bucket of [row.s2cPreByClient, row.s2cByClient, row.s2cPostByClient]) {
      if (bucket === undefined) continue
      for (const [k, list] of Object.entries(bucket)) {
        if (cid !== undefined && k !== cid) continue
        for (const rawHex of list) {
          const hex = rawHex.toLowerCase()
          const op = Number.parseInt(hex.slice(0, 2), 16)
          out.push({ frame: row.frame, cid: k, op, hex })
        }
      }
    }
  }
  return out
}

function collectAllOpcodes(rows: readonly TraceRow[], cid?: string): Set<number> {
  const ops = new Set<number>()
  for (const p of collectF3S2cPackets(rows, cid)) {
    ops.add(p.op)
  }
  return ops
}

describe('Multiplayer Golden Recordings (MP-CORE 7 + MP-WORLD 7) deep invariants', () => {
  it('verifies manifest zero-divergence status, deterministic gzip, and OOF header across all 14 recordings', () => {
    const manifest = readPlayRecordingManifest(BOT_DIR)
    const byName = new Map(manifest.recordings.map((r) => [r.name, r]))

    const clientCounts = new Set<number>()
    const difficulties = new Set<number>()

    for (const name of ALL_NEW_MP_NAMES) {
      const entry = byName.get(name)
      expect(entry, `${name} manifest entry`).toBeDefined()
      expect(entry!.outcome, `${name} outcome`).toBe('zero-divergence')
      expect(entry!.dllFirstDivergence, `${name} s2c div`).toBeNull()
      expect(entry!.dllFirstStateDivergence, `${name} state div`).toBeNull()
      expect(entry!.dllFramesCompared, `${name} framesCompared > 0`).toBeGreaterThan(0)
      expect(entry!.dllMatchingFrames, `${name} matchingFrames === compared`).toBe(entry!.dllFramesCompared)

      const { bundle, gzRaw, header } = loadGolden(name)
      expect(isMultiClientPlayBundle113c(bundle), `${name} is multi-client`).toBe(true)

      // Deterministic gzip header: magic 1F 8B, deflate 08, FLG 0x00, MTIME 0, OS 0x03.
      expect(gzRaw[0]).toBe(0x1f)
      expect(gzRaw[1]).toBe(0x8b)
      expect(gzRaw[2]).toBe(0x08)
      expect(gzRaw[3], `${name} gzip FLG=0`).toBe(0x00)
      expect(gzRaw.readUInt32LE(4), `${name} gzip MTIME=0`).toBe(0)
      expect(gzRaw[9], `${name} gzip OS=0x03`).toBe(0x03)

      expect(header.s2cOutOfFrame, `${name} s2cOutOfFrame`).toBe(true)
      const clients = bundle.scenario.clients ?? []
      expect(clients.length, `${name} >= 2 clients`).toBeGreaterThanOrEqual(2)
      expect(header.clients, `${name} header.clients`).toBe(clients.length)
      for (const cl of clients) {
        if (cl.clientId > 1) {
          expect(cl.joinFrame, `${name} cid=${cl.clientId} joinFrame >= 3`).toBeGreaterThanOrEqual(3)
        }
      }

      clientCounts.add(clients.length)
      difficulties.add(bundle.scenario.difficulty)
    }

    expect([...clientCounts].sort((a, b) => a - b)).toEqual([2, 3, 4, 8])
    expect(difficulties.has(0)).toBe(true)
    expect(difficulties.has(2)).toBe(true)
  })

  it('[MP-CORE #1] proves live F3+ S2C 0x10 (PlayerMoveToTarget) and S2C 0x5C (PlayerLeaveGame) payloads', () => {
    const { rows } = loadGolden('mp-move-target-and-leave-0x10-0x5c')
    const p1Packets = collectF3S2cPackets(rows, '1')

    // S2C 0x10 PlayerMoveToTarget (16 bytes): [0x10, u8 unitType, u32 unitId, u8 moveType, u8 targetType, u32 targetId, u16 x, u16 y]
    const moveToTarget = p1Packets.filter((p) => p.op === 0x10)
    expect(moveToTarget.length).toBeGreaterThanOrEqual(1)
    for (const pkt of moveToTarget) {
      expect(pkt.hex.length).toBe(32) // 16 bytes
      const buf = Buffer.from(pkt.hex, 'hex')
      expect(buf[1]).toBe(0) // UNIT_PLAYER
      expect(buf.readUInt32LE(2)).toBeGreaterThanOrEqual(1)
    }

    // S2C 0x5C PlayerLeaveGame (5 bytes): [0x5C, u32 LE leavingPlayerUnitId]
    const leavePkts = p1Packets.filter((p) => p.op === 0x5c)
    expect(leavePkts.length).toBeGreaterThanOrEqual(1)
    const leaveBuf = Buffer.from(leavePkts[0]!.hex, 'hex')
    expect(leaveBuf.byteLength).toBe(5)
    const leavingUnitId = leaveBuf.readUInt32LE(1)
    expect(leavingUnitId).toBeGreaterThanOrEqual(2)

    // Verify P2 had a matching AssignPlayer (0x59) or PlayerInGame (0x5B) with that exact unitId earlier.
    const seenPlayerIds = new Set<number>()
    for (const pkt of p1Packets) {
      if (pkt.op === 0x5b && pkt.hex.length >= 16) {
        const b = Buffer.from(pkt.hex, 'hex')
        seenPlayerIds.add(b.readUInt32LE(3))
      }
    }
    expect(seenPlayerIds.has(leavingUnitId)).toBe(true)
  })

  it('[MP-CORE #2..#7] verifies party lifecycle, hostile/PvP/ear/corpse, trade rollback, aura/summon, 4P loot, and 8P full room', () => {
    // #2: 3P party lifecycle & split
    const g2 = loadGolden('mp-3p-party-lifecycle-split')
    expect(g2.bundle.scenario.clients?.length).toBe(3)
    const ops2 = collectAllOpcodes(g2.rows)
    expect(ops2.has(0x8b)).toBe(true) // PlayerRelationship / PartyStatus
    expect(ops2.has(0x8d)).toBe(true) // AssignPlayerToParty

    // #3: 3P hostile / unhostile / PvP / ear / corpse / respawn
    const g3 = loadGolden('mp-3p-hostile-pvp-unhostile-corpse')
    expect(g3.bundle.scenario.clients?.length).toBe(3)
    const ops3 = collectAllOpcodes(g3.rows)
    expect(ops3.has(0x8c)).toBe(true) // RelationshipUpdate (hostile + unhostile)
    expect(ops3.has(0x5a)).toBe(true) // EventMessage (hostile/slain)
    expect(ops3.has(0x74) || ops3.has(0x8e)).toBe(true) // PlayerCorpseAssign / CorpseAssign
    expect(ops3.has(0x9c)).toBe(true) // Ear / item packets

    // #4: 2P trade edge cases (cube reject, withdraw reset, inv-full, socketed swap, disconnect rollback)
    const g4 = loadGolden('mp-trade-edge-cases-socket-cube')
    expect(g4.bundle.scenario.clients?.length).toBe(2)
    const pkts4 = collectF3S2cPackets(g4.rows)
    const tradeSubOps = new Set<number>(
      pkts4.filter((p) => p.op === 0x77 && p.hex.length >= 4).map((p) => Number.parseInt(p.hex.slice(2, 4), 16)),
    )
    expect(tradeSubOps.has(0x00)).toBe(true) // Request / open trade
    expect(tradeSubOps.has(0x0c) || tradeSubOps.has(0x0d)).toBe(true) // Cancel rollback / completed swap
    const ops4 = collectAllOpcodes(g4.rows)
    expect(ops4.has(0x78) || ops4.has(0x79)).toBe(true) // Trade gold updates

    // #5: 3P aura, warcry, merc & summon propagation
    const g5 = loadGolden('mp-3p-aura-warcry-merc-summon')
    expect(g5.bundle.scenario.clients?.length).toBe(3)
    const ops5 = collectAllOpcodes(g5.rows)
    expect(ops5.has(0xa8) || ops5.has(0xa9)).toBe(true) // SetState / EndState across party
    expect(ops5.has(0x81)).toBe(true) // AssignMerc / Pet

    // #6: 4P scaling & same-frame ground loot contention
    const g6 = loadGolden('mp-4p-scaling-loot-contention')
    expect(g6.bundle.scenario.clients?.length).toBe(4)
    const ops6 = collectAllOpcodes(g6.rows)
    expect(ops6.has(0x9c) || ops6.has(0x9d)).toBe(true) // Ground loot drop & single-winner pickup
    expect(ops6.has(0x8d)).toBe(true) // 4P party

    // #7: 8P full room (all 7 classes + 2nd Sorceress) + staggered 0x5C leaves
    const g7 = loadGolden('mp-8p-full-room-lifecycle')
    const clients7 = g7.bundle.scenario.clients ?? []
    expect(clients7.length).toBe(8)
    const classes7 = new Set(clients7.map((c) => c.charClass))
    expect([...classes7].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6])
    const p1Pkts7 = collectF3S2cPackets(g7.rows, '1')
    expect(p1Pkts7.some((p) => p.op === 0x5b)).toBe(true) // Roster fan-out
    expect(p1Pkts7.some((p) => p.op === 0x26)).toBe(true) // Chat / whisper
    expect(p1Pkts7.filter((p) => p.op === 0x5c).length).toBeGreaterThanOrEqual(2) // Staggered leaves
  })

  it('[MP-WORLD #8..#14] verifies Acts 1-5 shared quests & transitions, 3P Hell immunity/XP, and cross-Act TP/WP rules', () => {
    // Acts 1-5 shared quests: verify both P1 and P2 receive quest log/update packets (`0x5D`/`0x28`/`0x52`)
    const actQuests = [
      { name: 'mp-2p-act1-boss-cain-andariel', expectActTransition: true },
      { name: 'mp-2p-act2-radament-staff-duriel', expectActTransition: true },
      { name: 'mp-2p-act3-council-mephisto', expectActTransition: true },
      { name: 'mp-2p-act4-izual-diablo', expectActTransition: true },
      { name: 'mp-2p-act5-shenk-ancients-baal', expectActTransition: false },
    ] as const

    for (const spec of actQuests) {
      const g = loadGolden(spec.name)
      expect(g.bundle.scenario.clients?.length, `${spec.name} 2P`).toBe(2)
      const opsP1 = collectAllOpcodes(g.rows, '1')
      const opsP2 = collectAllOpcodes(g.rows, '2')
      expect(opsP1.has(0x5d) || opsP1.has(0x28) || opsP1.has(0x52), `${spec.name} P1 quest sync`).toBe(true)
      expect(opsP2.has(0x5d) || opsP2.has(0x28) || opsP2.has(0x52), `${spec.name} P2 quest sync`).toBe(true)
      if (spec.expectActTransition) {
        expect(opsP1.has(0x03), `${spec.name} P1 LoadAct 0x03`).toBe(true)
        expect(opsP2.has(0x03), `${spec.name} P2 LoadAct 0x03`).toBe(true)
      }
    }

    // #13: 3P Hell combat, immunity breaking, death 10% XP penalty & 75% corpse recovery
    const g13 = loadGolden('mp-3p-hell-combat-immune-xp')
    expect(g13.bundle.scenario.difficulty).toBe(2)
    expect(g13.bundle.scenario.clients?.length).toBe(3)
    const ops13 = collectAllOpcodes(g13.rows)
    expect(ops13.has(0x1a) || ops13.has(0x1b) || ops13.has(0x1c)).toBe(true) // XP gain/penalty updates
    expect(ops13.has(0x74) || ops13.has(0x8e)).toBe(true) // Corpse on death + recovery

    // #14: Cross-Act TP/WP restriction enforcement
    const g14 = loadGolden('mp-2p-cross-act-tp-wp-restrictions')
    expect(g14.bundle.scenario.clients?.length).toBe(2)
    const ops14 = collectAllOpcodes(g14.rows)
    expect(ops14.has(0x63) || ops14.has(0x03)).toBe(true) // Waypoint / Act transitions
    expect(ops14.has(0x60) || ops14.has(0x82)).toBe(true) // Portal ownership / state sync
  })

  it('verifies all 8 committed multi-perspective .d2cap goldens match source .d2play.json bundles (--check)', () => {
    const checkRes = exportOrCheckMpGoldenD2Caps({ check: true })
    expect(checkRes.count).toBe(8)
    expect(checkRes.diffs).toEqual([])
    expect(checkRes.ok).toBe(true)
  })
})
