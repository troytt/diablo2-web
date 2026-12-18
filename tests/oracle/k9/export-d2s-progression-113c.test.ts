/**
 * `#2103` (`[K9-9]`) — Live `exportD2s()` `progression (0x25)` & `statusFlags (0x24)` Wiring Tests.
 *
 * Verifies exact 1.13c parity with `D2Game.dll`:
 * - `0x6FD0D330` (`PLAYERSAVE_LoadCharacterHeader`): seeds `u16 [pClient + 0x0A]` from `.d2s`
 *   bytes `+0x24` (`statusFlags`) & `+0x25` (`progression`).
 * - `0x6FC6A2D0` (`CLIENTS_UpdateCharacterProgression`): computes
 *   `actsPerDiff = (((wFlags & 0x20) | 0x80) >>> 5)` (`5` LoD, `4` Classic) and enforces
 *   non-regression clamp (`targetProg < curProg` preserves `curProg`).
 * - `0x6FD0C470` (`PLAYERSAVE_WriteSaveHeader335`): writes live `u16 [pClient + 0x0A]` OR'd with
 *   `pGame + 0x70` (`0x20` Expansion) and `pGame + 0x74` (`0x40` Ladder) into `.d2s` `+0x24/+0x25`.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { CLIENTS_UpdateCharacterProgression113c } from '../../../src/server/game/k2-sunit-spawn-w1-113c.ts'
import { PLAYERSAVE_WriteSaveHeader335_6FD0C470_113c } from '../../../src/server/game/k2-w6b6-113c.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { buildPrereqSaveBytes } from '../../../tools/oracle/build-prereq-save.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BASE_SORC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

describe('[#2103] Live exportD2s() progression (0x25) & statusFlags (0x24) wiring', () => {
  const tables = getDefault113cItemDataTables()
  const baseSorcBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  function bootAdapter(
    d2s: Uint8Array,
    options: { readonly difficulty?: 0 | 1 | 2; readonly ladder?: boolean } = {},
  ): {
    readonly adapter: LocalKernelD2gsAdapter113c
    readonly pClient: number
    readonly pGame: number
    readonly pPlayer: number
  } {
    const parsed = readD2sSave113c(d2s, tables)
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: parsed.name,
      d2s,
      difficulty: options.difficulty ?? parsed.activeDifficulty,
      mapSeed: 12345,
      playersX: 1,
      resolveAreaBootstrap,
      tables,
    })
    adapter.bridge.stepFrame()
    const pClient = adapter.handle.pClient
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    if (options.ladder) {
      adapter.bridge.m.setU32((pGame + 0x74) >>> 0, 1)
    }
    return { adapter, pClient, pGame, pPlayer }
  }

  function readHeader335StatusAndProg(
    adapter: LocalKernelD2gsAdapter113c,
    pPlayer: number,
    pGame: number,
  ): { readonly statusFlags: number; readonly progression: number } {
    const m = adapter.bridge.m
    const bufPtr = m.alloc(0x160)
    const ppIoBuf = m.alloc(8)
    m.setU32(ppIoBuf, bufPtr)
    const rc = PLAYERSAVE_WriteSaveHeader335_6FD0C470_113c(
      m,
      pPlayer,
      pGame,
      ppIoBuf,
      (bufPtr + 0x160) >>> 0,
    )
    expect(rc).toBe(0)
    return {
      statusFlags: m.u8((bufPtr + 0x24) >>> 0),
      progression: m.u8((bufPtr + 0x25) >>> 0),
    }
  }

  it('seeds pClient+0x0A from .d2s statusFlags/progression and updates LoD progression across Normal, NM, and Hell', () => {
    const { adapter, pClient, pGame, pPlayer } = bootAdapter(baseSorcBytes, { difficulty: 0 })
    const m = adapter.bridge.m

    // Initial seed: LoD SC (0x20), progression 0.
    expect(m.u16((pClient + 0x0a) >>> 0)).toBe(0x0020)
    expect(adapter.exportD2s()[0x24]).toBe(0x20)
    expect(adapter.exportD2s()[0x25]).toBe(0)

    // Normal A1 -> A2 (Andariel kill: nDiff=0, nActProg=1 -> 0->1).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 1)
    let exported = adapter.exportD2s()
    expect(verifyD2sChecksum(exported)).toBe(true)
    expect(exported[0x24]).toBe(0x20)
    expect(exported[0x25]).toBe(1)
    expect(readD2sSave113c(exported, tables).progression).toBe(1)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x20,
      progression: 1,
    })

    // Normal A4 -> A5 (Diablo kill: nDiff=0, nActProg=4 -> 4).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 4)
    exported = adapter.exportD2s()
    expect(exported[0x25]).toBe(4)

    // Normal A5 Baal kill (nDiff=0, nActProg=5 -> 5: Slayer, unlocks Nightmare).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 5)
    exported = adapter.exportD2s()
    expect(exported[0x25]).toBe(5)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame).progression).toBe(5)

    // Non-regression clamp: calling Normal A1 (targetProg=1 < curProg=5) preserves 5.
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 1)
    expect(adapter.exportD2s()[0x25]).toBe(5)

    // Nightmare A5 Baal kill (nDiff=1, nActProg=5 -> 10: Champion, unlocks Hell).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 1, 5)
    exported = adapter.exportD2s()
    expect(exported[0x25]).toBe(10)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame).progression).toBe(10)

    // Non-regression clamp: calling Normal A5 (targetProg=5 < curProg=10) preserves 10.
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 5)
    expect(adapter.exportD2s()[0x25]).toBe(10)

    // Hell A5 Baal kill (nDiff=2, nActProg=5 -> 15: Patriarch/Matriarch).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 2, 5)
    exported = adapter.exportD2s()
    expect(exported[0x25]).toBe(15)
    expect(readD2sSave113c(exported, tables).progression).toBe(15)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x20,
      progression: 15,
    })

    // Non-regression clamp at max LoD progression (targetProg=10 < curProg=15 preserves 15).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 1, 5)
    expect(adapter.exportD2s()[0x25]).toBe(15)
  })

  it('tracks Classic 4-acts-per-difficulty progression (0->4->8->12) and omits expansion flag 0x20', () => {
    const classicBuilt = buildPrereqSaveBytes(
      baseSorcBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    const { adapter, pClient, pGame, pPlayer } = bootAdapter(classicBuilt.bytes, { difficulty: 0 })
    const m = adapter.bridge.m

    // Classic game must have pGame+0x70 == 0 and pClient+0x0A statusFlags == 0x00.
    expect(m.u32((pGame + 0x70) >>> 0)).toBe(0)
    expect(m.u16((pClient + 0x0a) >>> 0)).toBe(0x0000)

    // Classic Normal A4 Diablo (nDiff=0, nActProg=4 -> 4: Sir/Dame).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 4)
    let exported = adapter.exportD2s()
    expect(verifyD2sChecksum(exported)).toBe(true)
    expect(exported[0x24]).toBe(0x00)
    expect(exported[0x25]).toBe(4)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x00,
      progression: 4,
    })

    // Classic NM A4 Diablo (nDiff=1, nActProg=4 -> 8: Lord/Lady).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 1, 4)
    exported = adapter.exportD2s()
    expect(exported[0x24]).toBe(0x00)
    expect(exported[0x25]).toBe(8)

    // Non-regression clamp: Normal A4 (targetProg=4 < curProg=8) preserves 8.
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 0, 4)
    expect(adapter.exportD2s()[0x25]).toBe(8)

    // Classic Hell A4 Diablo (nDiff=2, nActProg=4 -> 12: Baron/Baroness).
    CLIENTS_UpdateCharacterProgression113c(m, pClient, 2, 4)
    exported = adapter.exportD2s()
    expect(exported[0x24]).toBe(0x00)
    expect(exported[0x25]).toBe(12)
    expect(readD2sSave113c(exported, tables).isExpansion).toBe(false)
    expect(readD2sSave113c(exported, tables).progression).toBe(12)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x00,
      progression: 12,
    })
  })

  it('persists live Hardcore dead flag (0x08) and Ladder flag (0x40) identically to 0x6FD0C470', () => {
    const hcBuilt = buildPrereqSaveBytes(
      baseSorcBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 5,
        statusFlags: 0x24, // LoD Hardcore
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    const { adapter, pClient, pGame, pPlayer } = bootAdapter(hcBuilt.bytes, {
      difficulty: 0,
      ladder: true,
    })
    const m = adapter.bridge.m

    // Initially alive HC + Expansion + Ladder (0x24 | 0x40 = 0x64), progression 5.
    expect(m.u16((pClient + 0x0a) >>> 0)).toBe(0x0524)
    let exported = adapter.exportD2s()
    expect(exported[0x24]).toBe(0x64)
    expect(exported[0x25]).toBe(5)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x64,
      progression: 5,
    })

    // Simulate Hardcore player death (`D2Game:0x6FC69BB4` sets bit 0x08 on `pClient + 0x0a`).
    m.setU16((pClient + 0x0a) >>> 0, m.u16((pClient + 0x0a) >>> 0) | 0x0008)
    exported = adapter.exportD2s()
    expect(verifyD2sChecksum(exported)).toBe(true)
    expect(exported[0x24]).toBe(0x6c) // 0x20 (exp) | 0x40 (ladder) | 0x04 (HC) | 0x08 (dead)
    expect(exported[0x25]).toBe(5)
    const decoded = readD2sSave113c(exported, tables)
    expect(decoded.isHardcore).toBe(true)
    expect(decoded.isDead).toBe(true)
    expect(decoded.isExpansion).toBe(true)
    expect(decoded.progression).toBe(5)
    expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
      statusFlags: 0x6c,
      progression: 5,
    })
  })

  it('matches real Game.exe write-back header bytes (+0x24/+0x25) on NM/Hell committed saves after reload and exportD2s()', () => {
    const cases: readonly {
      readonly file: string
      readonly expectedDiff: 1 | 2
      readonly expectedProg: number
      readonly expectedFlags: number
    }[] = [
      { file: 'k9-nm-sorc-a1-a5.d2s', expectedDiff: 1, expectedProg: 5, expectedFlags: 0x20 },
      { file: 'k9-hell-nec-curses.d2s', expectedDiff: 2, expectedProg: 10, expectedFlags: 0x20 },
      { file: 'k9-hell-sorc-a1-a5.d2s', expectedDiff: 2, expectedProg: 15, expectedFlags: 0x20 },
      { file: 'k9-hell-pal-uber-ready.d2s', expectedDiff: 2, expectedProg: 15, expectedFlags: 0x20 },
    ]

    for (const c of cases) {
      const realDllSave = new Uint8Array(readFileSync(resolve(K9_SAVES_DIR, c.file)))
      expect(verifyD2sChecksum(realDllSave)).toBe(true)
      expect(realDllSave[0x24]).toBe(c.expectedFlags)
      expect(realDllSave[0x25]).toBe(c.expectedProg)

      const { adapter, pGame, pPlayer } = bootAdapter(realDllSave, { difficulty: c.expectedDiff })
      const exported = adapter.exportD2s()
      expect(verifyD2sChecksum(exported)).toBe(true)
      expect(exported[0x24]).toBe(realDllSave[0x24])
      expect(exported[0x25]).toBe(realDllSave[0x25])
      expect(readHeader335StatusAndProg(adapter, pPlayer, pGame)).toEqual({
        statusFlags: realDllSave[0x24],
        progression: realDllSave[0x25],
      })
    }
  })
})
