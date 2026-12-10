/**
 * `#2077` (`[K8a-11]` Act 3 Group `A3G4`) focused hydrated-session regression tests for the
 * real-1.13c-DLL parity fix uncovered during the `A3G4` Durance of Hate L1–L3 sweep:
 *
 * - `ACT3Q4_Callback03_LevelChanged113c` (`D2Game.dll:0x6FD071D0`, Act 3 Quest 6 "The Guardian" /
 *   Mephisto `QUESTEVENT_CHANGEDLEVEL` callback registered at `pQuest + 0xAC` by
 *   `ACT3Q6_InitQuestData_6FD0A080_113c`):
 *   - At `0x6FD072A5` (`xor ecx, ecx`, setting `cl = 0`), `0x6FD072CC` (`cmp al, 2`), and
 *     `0x6FD07317` (`cmp al, cl`), entering `L100` (`0x64`, Durance of Hate Level 1) transitions
 *     `pQuest->bLastState` (`+0x0B`) to `3`, broadcasts `S2C 0x5D` (`5d 14 00 03 00 00`) via
 *     `0x6FD05BE0`, and syncs player quest bit `w22 |= 0x0100` via `0x6FD03560` whenever
 *     `bLastState === 2 || bLastState === 0` (NOT `1`).
 *   (`kb/quests/a3q6-guardian-durance1-level-change-6fd071d0-113c.md`)
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { UNITS_GetPlayerData113c } from '../../../src/d2kern-113c/common/composit.ts'
import { DRLGWARP_TestRoomTileBit113c } from '../../../src/d2kern-113c/common/items.ts'
import { QUESTRECORD_ClearQuestState113c } from '../../../src/d2kern-113c/common/quest-record.ts'
import { ACT3Q4_Callback03_LevelChanged113c } from '../../../src/d2kern-113c/game/a1c-post150-f150-f276-113c.ts'
import { QUESTS_GetQuestData_6FC53F30_113c } from '../../../src/d2kern-113c/game/k2-laneJ-0x6fc4-w1-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const A3G4_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-durance2.d2s')

let cachedBootstrapPromise:
  | Promise<ReturnType<typeof createAreaBootstrapResolver>>
  | undefined

function getCachedAreaBootstrapResolver() {
  if (cachedBootstrapPromise === undefined) {
    cachedBootstrapPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedBootstrapPromise
}

function readQueuedClientBytes(adapter: LocalKernelD2gsAdapter113c): Uint8Array[] {
  const { m } = adapter.bridge
  const pClient = adapter.handle.pClient >>> 0
  const pQueue = m.u32((pClient + 0x1b8) >>> 0) >>> 0
  const len = pQueue !== 0 ? (m.u32(pQueue) >>> 0) : 0
  if (len === 0) return []
  const raw = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    raw[i] = m.u8((pQueue + 4 + i) >>> 0)
  }
  return [raw]
}

function findS2c0x5dPackets(chunks: readonly Uint8Array[]): string[] {
  const found: string[] = []
  for (const buf of chunks) {
    for (let i = 0; i + 6 <= buf.length; i++) {
      if (buf[i] === 0x5d && buf[i + 1] === 0x14) {
        found.push(
          Array.from(buf.slice(i, i + 6))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join(''),
        )
      }
    }
  }
  return found
}

async function createHydratedDuranceSession() {
  const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
  const d2s = new Uint8Array(readFileSync(A3G4_SAVE_PATH))
  const adapter = new LocalKernelD2gsAdapter113c({
    d2s,
    mapSeed: 99999,
    areaId: 75,
    resolveAreaBootstrap,
  })
  adapter.stepFrames(5)
  const pPlayer = adapter.handle.getPlayerPtr() >>> 0
  expect(pPlayer).not.toBe(0)
  const { m, pGame } = adapter.bridge
  const pQuest = QUESTS_GetQuestData_6FC53F30_113c(m, pGame, 0x14) >>> 0
  expect(pQuest).not.toBe(0)
  expect(m.u32((pQuest + 0xe0) >>> 0)).toBe(0x16)
  expect(m.u32((pQuest + 0xac) >>> 0)).toBe(0x6fd071d0)
  const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
  const nDiff = m.u8((pGame + 0x6d) >>> 0)
  const pQuestFlags = m.u32((pPlayerData + nDiff * 4 + 0x10) >>> 0) >>> 0
  expect(pQuestFlags).not.toBe(0)
  return { adapter, m, pGame, pPlayer, pQuest, pQuestFlags }
}

function invokeLevelChangeToDurance1(
  session: Awaited<ReturnType<typeof createHydratedDuranceSession>>,
  initialLastState: number,
  initialQuestState = 0,
): {
  readonly bLastStateAfter: number
  readonly bSentAfter: number
  readonly w22Bit8After: number
  readonly s2c5dHexes: readonly string[]
} {
  const { adapter, m, pGame, pPlayer, pQuest, pQuestFlags } = session
  // Clear prior queued bytes by stepping one quiet frame before testing the callback directly.
  adapter.stepFrames(1)
  m.setU8((pQuest + 0x0b) >>> 0, initialLastState & 0xff)
  m.setU8((pQuest + 0x0c) >>> 0, initialQuestState & 0xff)
  m.setU8((pQuest + 0x14) >>> 0, 1)
  QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x16, 8)

  const pArg = m.alloc(0x20)
  m.setU32((pArg + 0x00) >>> 0, pGame)
  m.setU32((pArg + 0x0c) >>> 0, pPlayer)
  m.setU32((pArg + 0x14) >>> 0, 0x65) // L101 Durance of Hate Level 2
  m.setU32((pArg + 0x18) >>> 0, 0x64) // L100 Durance of Hate Level 1

  ACT3Q4_Callback03_LevelChanged113c(m, pQuest, pArg)

  const queued = readQueuedClientBytes(adapter)
  return {
    bLastStateAfter: m.u8((pQuest + 0x0b) >>> 0),
    bSentAfter: m.u8((pQuest + 0x14) >>> 0),
    w22Bit8After: DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x16, 8),
    s2c5dHexes: findS2c0x5dPackets(queued),
  }
}

describe('[#2077] D2Game:0x6FD071D0 ACT3Q6 entering L100 (Durance L1) bLastState 0|2 parity', () => {
  it('transitions bLastState 0 -> 3, emits S2C 0x5D (5d1400030000), and sets w22 bit 8 on L100 entry', async () => {
    const session = await createHydratedDuranceSession()
    const res = invokeLevelChangeToDurance1(session, 0, 0)
    expect(res.bLastStateAfter).toBe(3)
    expect(res.bSentAfter).toBe(0)
    expect(res.w22Bit8After).toBe(1)
    expect(res.s2c5dHexes).toContain('5d1400030000')
  })

  it('transitions bLastState 2 -> 3, emits S2C 0x5D (5d1400030000), and sets w22 bit 8 on L100 entry', async () => {
    const session = await createHydratedDuranceSession()
    const res = invokeLevelChangeToDurance1(session, 2, 0)
    expect(res.bLastStateAfter).toBe(3)
    expect(res.bSentAfter).toBe(0)
    expect(res.w22Bit8After).toBe(1)
    expect(res.s2c5dHexes).toContain('5d1400030000')
  })

  it('does NOT fire S2C 0x5D or advance bLastState when bLastState is 1 or 3 (matching cmp al,cl==0)', async () => {
    const session = await createHydratedDuranceSession()
    const res1 = invokeLevelChangeToDurance1(session, 1, 4)
    expect(res1.bLastStateAfter).toBe(1)
    expect(res1.w22Bit8After).toBe(0)
    expect(res1.s2c5dHexes).toEqual([])

    const res3 = invokeLevelChangeToDurance1(session, 3, 4)
    expect(res3.bLastStateAfter).toBe(3)
    expect(res3.w22Bit8After).toBe(0)
    expect(res3.s2c5dHexes).toEqual([])
  })
})
