/**
 * Multi-instance isolation of the sealed 1.13c kernel inside one JS realm.
 *
 * A standalone D2GS daemon hosts many concurrent games (one `D2gsKernelBridge113c` per game) in
 * the same process and advances them in an interleaved order. `src/server/**` carries module-level
 * mutable state (scratch stack pointers, registered hooks, non-`WeakMap` queues), so interleaving
 * is only safe if none of that state leaks from one game into another.
 *
 * Ground truth: committed single-game play recordings whose S2C streams are locked to the real
 * 1.13c DLLs. Every game stepped here must reproduce its own recording byte-for-byte no matter how
 * many other games are constructed, stepped, or closed around it.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { hexToBytes, parseD2CapJsonl, type D2CapRecord } from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import {
  PlayRecorder113c,
  exportPlayRecording113c,
  isMultiClientPlayBundle113c,
  playRecordingBase64ToBytes,
} from '../../src/server-host/play-recorder-113c.ts'
import { replayPlayRecording113c } from '../../src/server-host/play-recording-replay-113c.ts'
import {
  getSharedBootstrapResolver,
  type AreaBootstrapResolver,
} from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const BOT_DIR = resolve(HERE, '../fixtures/oracle/play/bot-recordings')

/**
 * Deliberately heterogeneous single-client recordings: different acts, difficulties, map seeds,
 * quest callbacks, mercenary lifecycle, item/cube serialisation, curses, and death/corpse rules.
 */
const RECORDINGS = [
  'k9-core-socket-runeword-cube',
  'k9-core-merc-a1-a3-hire',
  'k9-rules-hell-death-xp-corpse',
  'k9-rules-nm-hellforge',
  'k9-rules-hell-nec-curses-break',
  'k9-a5nmh-nm-wsk3-throne-s1',
] as const

type RecordingName = (typeof RECORDINGS)[number]

function loadBundle(name: RecordingName): PlayRecordingBundle113c {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  if (isMultiClientPlayBundle113c(bundle)) {
    throw new Error(`${name}: expected a single-client recording`)
  }
  return bundle
}

function gameS2cRecords(d2capText: string): D2CapRecord[] {
  const parsed = parseD2CapJsonl(d2capText)
  if (parsed.header === null) throw new Error('.d2cap has no d2cap-v1 header')
  return parsed.records.filter((r) => r.conn === 'game' && r.dir === 's2c')
}

interface StepperOutcome {
  readonly name: string
  readonly framesStepped: number
  /** `null` when the stepped game reproduced its recording exactly. */
  readonly firstMismatch: string | null
  readonly s2cPackets: number
  readonly finalD2sHex: string
}

/**
 * Frame-at-a-time equivalent of `replayPlayRecording113c` so several games can be advanced in an
 * arbitrary interleaving. `soloStepperMatchesCanonicalReplay` below pins it to the canonical driver.
 */
class ReplayStepper {
  readonly name: string
  private readonly bundle: PlayRecordingBundle113c
  private readonly adapter: LocalKernelD2gsAdapter113c
  private readonly clientId: number
  private cursor = 0
  private framesStepped = 0
  private pausedForInput = false

  constructor(bundle: PlayRecordingBundle113c, resolveAreaBootstrap: AreaBootstrapResolver) {
    this.name = bundle.name
    this.bundle = bundle
    const sc = bundle.scenario
    this.adapter = new LocalKernelD2gsAdapter113c({
      charName: sc.charName,
      d2s: playRecordingBase64ToBytes(bundle.d2sBase64),
      difficulty: sc.difficulty,
      mapSeed: sc.seed,
      playersX: sc.playersX,
      playRecorder: new PlayRecorder113c(),
      resolveAreaBootstrap,
    })
    this.clientId = this.adapter.handle.clientId
    for (const sp of sc.oracleSpawnPortal ?? []) this.adapter.bridge.scheduleOracleSpawnPortal(sp)
    for (const sm of sc.oracleSpawnMonster ?? []) this.adapter.bridge.scheduleOracleSpawnMonster(sm)
  }

  get done(): boolean {
    return this.adapter.bridge.frame >= this.bundle.scenario.frames
  }

  private setPaused(paused: boolean): void {
    if (paused !== this.pausedForInput) {
      this.adapter.setPaused(paused)
      this.pausedForInput = paused
    }
  }

  private feedDue(): void {
    const inputs = this.bundle.scenario.inputs
    const frame = this.adapter.bridge.frame
    while (this.cursor < inputs.length && inputs[this.cursor]!.frame <= frame) {
      const input = inputs[this.cursor]!
      if (input.frame < frame) {
        throw new Error(`${this.name}: input[${this.cursor}] F${input.frame} is behind kernel F${frame}`)
      }
      this.setPaused(input.paused === true)
      if (!this.adapter.bridge.feedC2SPacket(this.clientId, hexToBytes(input.c2s))) {
        throw new Error(`${this.name}: input[${this.cursor}] (F${input.frame}) rejected by D2Net`)
      }
      if (input.paused === true) this.adapter.bridge.pumpInboundQueues()
      this.cursor++
    }
    this.setPaused(false)
  }

  /** Advance exactly one kernel frame. */
  step(): void {
    if (this.done) throw new Error(`${this.name}: stepped past the final frame`)
    this.feedDue()
    const before = this.adapter.bridge.frame
    this.adapter.bridge.stepFrame()
    if (this.adapter.bridge.frame <= before) {
      throw new Error(`${this.name}: kernel frame did not advance past F${before}`)
    }
    this.framesStepped++
  }

  /** Abandon the game mid-flight (the daemon's "room destroyed while others keep running" case). */
  abort(): void {
    this.adapter.close()
  }

  finish(): StepperOutcome {
    if (!this.done) throw new Error(`${this.name}: finish() before the final frame`)
    this.feedDue()
    const sc = this.bundle.scenario
    if (this.cursor !== sc.inputs.length) {
      throw new Error(`${this.name}: ${sc.inputs.length - this.cursor} inputs left after the final frame`)
    }
    const replayed = exportPlayRecording113c(this.adapter, {
      name: this.bundle.name,
      ...(sc.oracleSpawnPortal !== undefined ? { oracleSpawnPortal: sc.oracleSpawnPortal } : {}),
      ...(sc.oracleSpawnMonster !== undefined ? { oracleSpawnMonster: sc.oracleSpawnMonster } : {}),
    })
    const expected = gameS2cRecords(this.bundle.d2cap)
    const actual = gameS2cRecords(replayed.d2cap)
    let firstMismatch: string | null = null
    const n = Math.min(expected.length, actual.length)
    for (let i = 0; i < n; i++) {
      const e = expected[i]!
      const a = actual[i]!
      if (e.t !== a.t || e.hex !== a.hex) {
        firstMismatch = `s2c[${i}] expected t=${e.t} ${e.hex.slice(0, 96)} actual t=${a.t} ${a.hex.slice(0, 96)}`
        break
      }
    }
    if (firstMismatch === null && expected.length !== actual.length) {
      firstMismatch = `s2c count expected ${expected.length} actual ${actual.length}`
    }
    return {
      name: this.name,
      framesStepped: this.framesStepped,
      firstMismatch,
      s2cPackets: actual.length,
      finalD2sHex: Buffer.from(this.adapter.exportD2s()).toString('hex'),
    }
  }
}

/** Small deterministic PRNG for reproducible scheduling orders (never used by the kernel). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('1.13c kernel multi-instance isolation (one process, many games)', () => {
  let resolver: AreaBootstrapResolver
  const bundles = new Map<RecordingName, PlayRecordingBundle113c>()
  /** Final `.d2s` of each recording when it is the only game in the process. */
  const soloD2sHex = new Map<string, string>()

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    for (const name of RECORDINGS) bundles.set(name, loadBundle(name))
  }, 120_000)

  it('solo stepper matches the canonical replay driver and the committed recording', () => {
    for (const name of RECORDINGS) {
      const bundle = bundles.get(name)!
      const canonical = replayPlayRecording113c(bundle, { resolveAreaBootstrap: resolver })
      expect(canonical.firstMismatch, `${name}: canonical replay`).toBeNull()

      const stepper = new ReplayStepper(bundle, resolver)
      while (!stepper.done) stepper.step()
      const outcome = stepper.finish()
      expect(outcome.firstMismatch, `${name}: solo stepper`).toBeNull()
      expect(outcome.framesStepped, `${name}: frames`).toBe(canonical.framesStepped)
      expect(outcome.s2cPackets, `${name}: s2c packets`).toBe(canonical.s2cPacketsActual)
      expect(outcome.finalD2sHex, `${name}: final .d2s`).toBe(
        Buffer.from(canonical.finalD2s).toString('hex'),
      )
      soloD2sHex.set(name, outcome.finalD2sHex)
    }
  }, 600_000)

  it('games constructed together and stepped round-robin stay byte-identical', () => {
    const steppers = RECORDINGS.map((name) => new ReplayStepper(bundles.get(name)!, resolver))
    let live = steppers.filter((s) => !s.done)
    while (live.length > 0) {
      for (const s of live) s.step()
      live = live.filter((s) => !s.done)
    }
    for (const s of steppers) {
      const outcome = s.finish()
      expect(outcome.firstMismatch, `${s.name}: round-robin`).toBeNull()
      expect(outcome.finalD2sHex, `${s.name}: final .d2s`).toBe(soloD2sHex.get(s.name))
    }
  }, 600_000)

  it('randomised scheduling with staggered game creation and mid-flight room teardown', () => {
    for (const seed of [0x1a2b3c4d, 0x0badf00d, 0x5eed5eed]) {
      const rand = mulberry32(seed)
      const pending = [...RECORDINGS].sort(() => rand() - 0.5)
      const live: ReplayStepper[] = []
      const finished: ReplayStepper[] = []
      // A throw-away duplicate of the first game that is torn down mid-flight.
      let victim: ReplayStepper | null = new ReplayStepper(bundles.get(pending[0]!)!, resolver)
      let victimBudget = 40 + Math.floor(rand() * 120)

      live.push(new ReplayStepper(bundles.get(pending.shift()!)!, resolver))
      while (live.length > 0 || pending.length > 0) {
        // Create the next game while the others are mid-flight.
        if (pending.length > 0 && (live.length === 0 || rand() < 0.02)) {
          live.push(new ReplayStepper(bundles.get(pending.shift()!)!, resolver))
        }
        if (victim !== null) {
          if (victimBudget-- > 0 && !victim.done) {
            victim.step()
          } else {
            victim.abort()
            victim = null
          }
        }
        // Step one randomly chosen game a random burst of frames (uneven per-room pacing).
        const idx = Math.floor(rand() * live.length)
        const s = live[idx]!
        for (let burst = 1 + Math.floor(rand() * 4); burst > 0 && !s.done; burst--) s.step()
        if (s.done) {
          live.splice(idx, 1)
          finished.push(s)
        }
      }
      expect(finished.length, `seed ${seed.toString(16)}: all games finished`).toBe(RECORDINGS.length)
      for (const s of finished) {
        const outcome = s.finish()
        expect(outcome.firstMismatch, `${s.name}: seed ${seed.toString(16)}`).toBeNull()
        expect(outcome.finalD2sHex, `${s.name}: final .d2s seed ${seed.toString(16)}`).toBe(
          soloD2sHex.get(s.name),
        )
      }
    }
  }, 900_000)
})
