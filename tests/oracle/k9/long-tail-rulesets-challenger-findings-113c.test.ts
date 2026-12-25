/**
 * `#2109` (`[K9-15]`): Independent Gate 2 Challenger RED Finding Tests.
 *
 * Each test in this file pins a concrete, reproducible MAJOR bug on commit
 * `b67d6a9d` in code newly introduced by `#2109`. All 5 tests are expected to
 * fail deterministically on `b67d6a9d` and pass verbatim once F1 and F2 are
 * fixed:
 *
 * - **F1a** (`src/server-host/d2gs-kernel-bridge-113c.ts:5300-5339`):
 *   After Hardcore `C2S 0x41` unlinks `pClient` from `pGame+0x88` and frees
 *   `pPlayer` (`dwUnitType=6, dwUnitId=0xFFFFFFFF`), `adapter.leave()`
 *   (Queue 0 `C2S 0x69`) lacks an `isClientLinkedInGame(entry.pClient)` guard,
 *   queues bogus `S2C 0x5C FF FF FF FF` onto live peers, and throws
 *   `D2CommonAssertError: Dungeon.cpp:1168`. Binary truth: `D2Game:0x6FC4DC8F..
 *   0x6FC4DCBA` returns no-op if `dwClientId` is absent from `pGame+0x88`
 *   (confirmed live under Wine on real 1.13c `D2Game.dll`).
 * - **F1b** (`src/server-host/d2gs-kernel-bridge-113c.ts:6495`):
 *   `handleGameplayQueue1Packet` lacks an `isClientLinkedInGame(entry.pClient)`
 *   guard, dispatching trailing Queue 1 C2S packets (`0x41`, `0x15`, `0x5E`)
 *   against the freed `pPlayer` and throwing `PlrMod.cpp:507`,
 *   `Packet.cpp:2521`, and `Units.cpp:4022`. Binary truth: `D2Game:0x6FCEAE9E..
 *   0x6FCEAEC0` drops packets when `dwClientId` is absent from `pGame+0x88`
 *   (confirmed live under Wine on real 1.13c `D2Game.dll`).
 * - **F1c** (`src/server-host/d2gs-kernel-bridge-113c.ts:1467, 1508, 1759, 3139`):
 *   Public bridge accessors (`getPlayerQuestDataBytes`,
 *   `getPlayerWaypointDataBytes`, `getPlayerMercExportState`) dereference the
 *   freed `pPlayer` and throw `Units.cpp:4022`, and unguarded
 *   `this.clients.values()` broadcast loops (`spawnGroundItem` at `:3139`)
 *   leak `S2C 0x9C` packets onto the already-disconnected client.
 * - **F2a** (`src/server-host/local-kernel-d2gs-adapter-113c.ts:704-726, 909-938`):
 *   After Hardcore `C2S 0x41`, `exportD2s()` drops `pPlayer = 0` without
 *   preserving the pre-disconnect live state (and overwrites any prior
 *   `this.savedD2sBytes`), then fills `gf` attributes with Level-1 `CharStats`
 *   defaults (`level=1, experience=0, gold=0`) while keeping `header.level=20`.
 *   Binary truth: `D2Game:0x6FC4D114` passes `bSaveClient=1` to `0x6FC6B7F0`,
 *   which calls `0x6FC4C910` to save the live player BEFORE `SUNIT_FreeUnit`.
 * - **F2b** (`src/server-host/local-kernel-d2gs-adapter-113c.ts:704-726, 828-833, 940-961`):
 *   In 2-client Hardcore party loot, after Client 2 loots all 5 equipped items
 *   (`cap, lbl, lbt, lgl, sst`) from Client 1's corpse (leaving Client 1 with
 *   6 items and 0 corpse items), Client 1's post-`C2S 0x41` `exportD2s()`
 *   falls back to pre-game initial `base.items` (11 items), resurrecting and
 *   duplicating all 5 looted items (25 total across C1 + C2 instead of 20).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { BotDriver } from '../../../tools/oracle/bot/index.ts'
import { replayMultiClientPlayRecording113c } from '../../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const SAVE_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function findClientInGameList(m: SparseMemory113c, pGame: number, clientId: number): number {
  let pCur = m.u32((pGame + 0x88) >>> 0) >>> 0
  let guard = 0
  while (pCur !== 0 && guard++ < 256) {
    if ((m.u32(pCur) >>> 0) === (clientId >>> 0)) return pCur
    pCur = m.u32((pCur + 0x4a8) >>> 0) >>> 0
  }
  return 0
}

function peekClientQueuedChunksHex(m: SparseMemory113c, pClient: number): string[] {
  const out: string[] = []
  let node = m.u32((pClient + 0x1b8) >>> 0) >>> 0
  let guard = 0
  while (node !== 0 && guard++ < 256) {
    const len = m.u32(node) >>> 0
    const buf = new Uint8Array(len)
    for (let i = 0; i < len; i++) buf[i] = m.u8((node + 4 + i) >>> 0)
    out.push(bytesToHex(buf))
    node = m.u32((node + 0x204) >>> 0) >>> 0
  }
  return out
}

function loadMpBundleWithC1PostLoot0x41() {
  const base = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-party-loot.d2play.json'), 'utf8')),
  )
  return {
    ...base,
    scenario: {
      ...base.scenario,
      frames: 1820,
      inputs: [...base.scenario.inputs, { frame: 1819, queue: 1 as const, clientId: 1, c2s: '41' }],
    },
  }
}

describe('[#2109] Gate 2 Challenger — RED Findings (F1: post-0x41 bridge guards, F2: post-0x41 exportD2s corruption)', () => {
  const tables = getDefault113cItemDataTables()
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    resolveAreaBootstrap = await getSharedBootstrapResolver()
  }, 60_000)

  it('F1a: adapter.leave() (C2S 0x69) after HC C2S 0x41 must be a clean no-op without throwing Dungeon.cpp:1168 or queueing bogus S2C 0x5C FFFFFFFF to peers', () => {
    let mpLeaveError: string | null = null
    let c2Emitted5c: string[] = []
    let c2QueuedAfterLeave: string[] = []

    replayMultiClientPlayRecording113c(loadMpBundleWithC1PostLoot0x41(), {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const bridge = adapter.bridge
        const p2Client = findClientInGameList(bridge.m, bridge.pGame, 2)
        expect(findClientInGameList(bridge.m, bridge.pGame, 1)).toBe(0)
        expect(p2Client).toBeGreaterThan(0)

        const unsub = bridge.onUncompressedS2CPacket((pkt) => {
          if (pkt.clientId === 2 && pkt.bytes[0] === 0x5c) {
            c2Emitted5c.push(bytesToHex(pkt.bytes))
          }
        })
        try {
          adapter.leave()
        } catch (err) {
          mpLeaveError = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
        } finally {
          unsub()
        }
        c2QueuedAfterLeave = peekClientQueuedChunksHex(bridge.m, p2Client)
      },
    })

    // Also confirm SP teardown on committed k9-long-hardcore-death (ends after C2S 0x41).
    let spLeaveError: string | null = null
    const spBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-death.d2play.json'), 'utf8')),
    )
    replayPlayRecording113c(spBundle, {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        try {
          adapter.leave()
        } catch (err) {
          spLeaveError = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
        }
      },
    })

    expect(c2QueuedAfterLeave.filter((h) => h.includes('5cffffffff'))).toEqual([])
    expect(c2Emitted5c).toEqual([])
    expect(mpLeaveError).toBeNull()
    expect(spLeaveError).toBeNull()
  }, 60_000)

  it('F1b: trailing Queue 1 C2S (0x41 repeat, 0x15 chat, 0x5E party) for an HC-unlinked client must drop silently per D2Game:0x6FCEAE9E..0x6FCEAEC0', () => {
    const errors: string[] = []
    const leakedC1S2c: string[] = []

    replayMultiClientPlayRecording113c(loadMpBundleWithC1PostLoot0x41(), {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const bridge = adapter.bridge
        expect(findClientInGameList(bridge.m, bridge.pGame, 1)).toBe(0)
        const unsub = bridge.onUncompressedS2CPacket((pkt) => {
          if (pkt.clientId === 1) leakedC1S2c.push(bytesToHex(pkt.bytes))
        })
        try {
          const trailingPackets: ReadonlyArray<readonly [string, Uint8Array]> = [
            ['C2S 0x15 chat', new Uint8Array([0x15, 0x01, 0x00, 0x68, 0x69, 0x00, 0x00, 0x00])],
            ['C2S 0x5E party', new Uint8Array([0x5e, 0x06, 0x02, 0x00, 0x00, 0x00])],
            ['C2S 0x41 repeat', new Uint8Array([0x41])],
          ]
          for (const [label, pkt] of trailingPackets) {
            try {
              bridge.feedC2SStreamChunk(1, pkt)
              bridge.stepFrame()
            } catch (err) {
              const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
              errors.push(`${label} -> ${msg}`)
            }
          }
        } finally {
          unsub()
        }
      },
    })

    expect(errors).toEqual([])
    expect(leakedC1S2c).toEqual([])
  }, 60_000)

  it('F1c: post-HC-0x41 bridge player accessors must not throw Units.cpp:4022 and spawnGroundItemNearPlayer must not leak S2C 0x9C to disconnected Client 1', () => {
    const getterErrors: string[] = []
    const leakedC1: string[] = []
    const liveC2: string[] = []
    let c1QueuedAfterSpawn = -1

    replayMultiClientPlayRecording113c(loadMpBundleWithC1PostLoot0x41(), {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const bridge = adapter.bridge
        const p1Client = adapter.handle.pClient >>> 0
        expect(findClientInGameList(bridge.m, bridge.pGame, 1)).toBe(0)

        for (const [label, fn] of [
          ['getPlayerQuestDataBytes(1)', () => bridge.getPlayerQuestDataBytes(1)],
          ['getPlayerWaypointDataBytes(1)', () => bridge.getPlayerWaypointDataBytes(1)],
          ['getPlayerMercExportState(1)', () => bridge.getPlayerMercExportState(1)],
        ] as const) {
          try {
            fn()
          } catch (err) {
            const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
            getterErrors.push(`${label} -> ${msg}`)
          }
        }

        const unsub = bridge.onUncompressedS2CPacket((pkt) => {
          if (pkt.clientId === 1) leakedC1.push(bytesToHex(pkt.bytes).slice(0, 16))
          else if (pkt.clientId === 2 && pkt.bytes[0] === 0x9c) liveC2.push(bytesToHex(pkt.bytes).slice(0, 16))
        })
        try {
          bridge.spawnGroundItemNearPlayer({ code: 'hp1' }, 2)
        } finally {
          unsub()
        }
        c1QueuedAfterSpawn = bridge.m.u32((p1Client + 0x1bc) >>> 0) >>> 0
      },
    })

    expect(liveC2.length).toBeGreaterThanOrEqual(1)
    expect(getterErrors).toEqual([])
    expect(leakedC1).toEqual([])
    expect(c1QueuedAfterSpawn).toBe(0)
  }, 60_000)

  it('F2a: Lv20 HC exportD2s() after C2S 0x41 must preserve Lv20 gf attributes (level, exp, energy, vitality, gold, hp/mp) instead of wiping to Lv1/0 defaults', () => {
    const p2Bytes = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-long-hardcore-p2.d2s')))
    const orig = readD2sSave113c(p2Bytes, tables)
    expect(orig.level).toBe(20)
    expect(orig.attributes.level).toBe(20)
    expect(orig.attributes.experience).toBe(537_513)
    expect(orig.attributes.energy).toBe(65)
    expect(orig.attributes.vitality).toBe(55)
    expect(orig.attributes.gold).toBe(2000)

    for (const exportBeforeDisconnect of [false, true] as const) {
      const driver = BotDriver.create({
        d2s: p2Bytes,
        difficulty: 0,
        mapSeed: 12345,
        playersX: 1,
        resolveAreaBootstrap,
        maxFrames: 50,
      })
      driver.stepFrames(2)
      const bridge = driver.adapter.bridge
      const m = bridge.m
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pClient = driver.adapter.handle.pClient >>> 0

      // Enter Hardcore dead state (mode=17, pClient+0x0A dead flag 0x08) and trigger C2S 0x41.
      m.setU32((pPlayer + 0x10) >>> 0, 17)
      m.setU8((pClient + 0x0a) >>> 0, m.u8((pClient + 0x0a) >>> 0) | 0x08)

      const expectedPre = exportBeforeDisconnect
        ? readD2sSave113c(driver.adapter.exportD2s(), tables)
        : orig

      bridge.feedC2SStreamChunk(1, new Uint8Array([0x41]))
      bridge.stepFrame()
      expect(findClientInGameList(m, bridge.pGame, 1)).toBe(0)

      const postBytes = driver.adapter.exportD2s()
      expect(verifyD2sChecksum(postBytes)).toBe(true)
      const post = readD2sSave113c(postBytes, tables)
      const tag = `exportBeforeDisconnect=${exportBeforeDisconnect}`
      expect(post.statusFlags, tag).toBe(0x2c)
      expect(post.level, tag).toBe(20)
      expect(post.attributes.level, `${tag} gf.level`).toBe(20)
      expect(post.attributes.experience, `${tag} gf.experience`).toBe(537_513)
      expect(post.attributes.energy, `${tag} gf.energy`).toBe(65)
      expect(post.attributes.vitality, `${tag} gf.vitality`).toBe(55)
      expect(post.attributes.gold, `${tag} gf.gold`).toBe(2000)
      expect((post.attributes.maxHpFixed ?? 0) >>> 8, `${tag} gf.maxHp`).toBe(
        (expectedPre.attributes.maxHpFixed ?? 0) >>> 8,
      )
      expect((post.attributes.maxManaFixed ?? 0) >>> 8, `${tag} gf.maxMana`).toBe(
        (expectedPre.attributes.maxManaFixed ?? 0) >>> 8,
      )
    }
  }, 45_000)

  it('F2b: 2-client HC party loot exportD2s() after C2S 0x41 must keep 6 items and NOT resurrect/duplicate the 5 items looted by Client 2', () => {
    const lootedCodes = ['cap', 'lbl', 'lbt', 'lgl', 'sst'] as const
    let preC1Codes: string[] = []
    let preC1CorpseCount = -1
    let c2LiveCount = -1
    let postC1D2s: Uint8Array | null = null

    replayMultiClientPlayRecording113c(loadMpBundleWithC1PostLoot0x41(), {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        if (adapter.bridge.frame === 1819) {
          const pre = readD2sSave113c(adapter.exportD2s(), tables)
          preC1Codes = pre.items.map((it) => it.code)
          preC1CorpseCount = pre.corpseItems?.length ?? 0
        }
      },
      onAfterReplay: (adapter) => {
        expect(findClientInGameList(adapter.bridge.m, adapter.bridge.pGame, 1)).toBe(0)
        c2LiveCount = adapter.bridge.getPlayerOwnedItems(2).length
        postC1D2s = adapter.exportD2s()
      },
    })

    // Sanity: before C2S 0x41, C2 holds all 5 looted items (14) and C1 has only 6 inventory items (total 20).
    expect(preC1Codes.length).toBe(6)
    expect(preC1CorpseCount).toBe(0)
    expect(c2LiveCount).toBe(14)

    // After C2S 0x41, C1's exported save must match the pre-disconnect live state (no 5-item duplication).
    expect(postC1D2s).not.toBeNull()
    expect(verifyD2sChecksum(postC1D2s!)).toBe(true)
    const post = readD2sSave113c(postC1D2s!, tables)
    const postCodes = post.items.map((it) => it.code)
    expect(post.statusFlags).toBe(0x2c)
    expect(post.corpseItems?.length ?? 0).toBe(0)
    expect(postCodes.length).toBe(6)
    for (const code of lootedCodes) {
      expect(postCodes, `looted item ${code} must not be duplicated`).not.toContain(code)
    }
    expect(postCodes.length + c2LiveCount).toBe(20)
  }, 60_000)
})
