/**
 * `#2103` (`[K9-9]`) Gate 2 Challenger Red Finding Test:
 *
 * `scrubItemsForClassic113c` (`tools/oracle/build-prereq-save.ts`) strips expansion-only socketed
 * runes (`r01..r33`) from Classic host items (e.g. `Stealth` in `qui`) without clearing
 * `ITEM_FLAG_RUNEWORD` (`0x04000000`), `runeword`, `runewordData`, and `runewordStats`.
 *
 * When real 1.13c `D2Game.dll` (`0x6FC74810` -> `0x6FCF3280` `ITEMS_ClearInvalidRunewordOnItem` ->
 * `0x6FCF2D90`) or `LocalKernelD2gsAdapter113c` loads the resulting Classic `.d2s`, the host item
 * has `ITEM_FLAG_RUNEWORD` set with 0 runes (`ITEMS_FindMatchingRunesTxtRecord113c === 0`), so
 * `D2Game` deletes the item on load (`7/8` items survive in real-DLL `t4`) and
 * `D2gsKernelBridge113c.loadInitialItemsIntoKernelInventory` throws:
 *   `Invalid 1.13c initialItems placement: kernel pPlayer->pInventory placed 7/8 top-level items`
 *
 * Fix expected in `scrubItemsForClassic113c`: clear `ITEM_FLAG_RUNEWORD` from `flags`/`rawFlags`
 * and clear `runeword` / `runewordData` / `runewordStats` on Classic-scrubbed host items so the
 * resulting Classic `.d2s` loads cleanly in both real 1.13c `D2Game.dll` and TS kernel.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  ITEM_FLAG_RUNEWORD,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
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

describe('[#2103 challenger finding] scrubItemsForClassic113c must clear ITEM_FLAG_RUNEWORD on scrubbed Runeword hosts', () => {
  const tables = getDefault113cItemDataTables()
  const baseSorcBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  it('clears runeword flags/stats when scrubbing runes from a Classic base armor so Classic save boots cleanly', () => {
    // 1. Construct a valid LoD save containing a `Stealth` Runeword (`r07` Tal + `r05` Eth in `qui`).
    const withQui = buildPrereqSaveBytes(
      baseSorcBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        statusFlags: 0x20,
        unlockWaypointAreaIds: [1],
        questWords: {},
        items: [{ code: 'qui', quality: 2, ilvl: 20, totalSockets: 2 }],
      },
      tables,
    )
    const quiParsed = readD2sSave113c(withQui.bytes, tables)
    const cleanQui = quiParsed.items.find((i) => i.code.trim() === 'qui')!
    const basePot = quiParsed.items[0]!
    const stealthQui = {
      ...cleanQui,
      runeword: true,
      runewordData: 0x504f,
      flags: (cleanQui.flags | ITEM_FLAG_RUNEWORD) >>> 0,
      rawFlags: (cleanQui.rawFlags | ITEM_FLAG_RUNEWORD) >>> 0,
      usedSockets: 2,
      socketedChildCount: 2,
      runewordStats: [{ statId: 105, param: 0, value: 25 }],
      socketedItems: [
        {
          ...basePot,
          code: 'r07',
          rawCode: 'r07 ',
          compact: true,
          simple: true,
          location: 6,
          inSocket: true,
          container: 'socket' as const,
        },
        {
          ...basePot,
          code: 'r05',
          rawCode: 'r05 ',
          compact: true,
          simple: true,
          location: 6,
          inSocket: true,
          container: 'socket' as const,
        },
      ],
    }
    const lodWithStealthBytes = writeD2sSave113c(
      {
        ...quiParsed,
        items: [...quiParsed.items.filter((i) => i.code.trim() !== 'qui'), stealthQui],
      },
      tables,
    )

    // Sanity check: the LoD Runeword save boots cleanly with all 8 top-level items + 2 socketed runes.
    const lodAdapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: lodWithStealthBytes,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    lodAdapter.bridge.stepFrame()
    expect(lodAdapter.bridge.getPlayerOwnedItems(lodAdapter.handle.clientId)).toHaveLength(10)

    // 2. Convert the LoD save to Classic (`statusFlags: 0x00`) via `buildPrereqSaveBytes`.
    const classicBuilt = buildPrereqSaveBytes(
      lodWithStealthBytes,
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
    expect(verifyD2sChecksum(classicBuilt.bytes)).toBe(true)

    // The expansion runes must be removed, AND the host item must NOT retain ITEM_FLAG_RUNEWORD!
    const scrubbedQui = classicBuilt.parsed.items.find((i) => i.code.trim() === 'qui')
    expect(scrubbedQui).toBeDefined()
    expect(scrubbedQui!.usedSockets).toBe(0)
    expect(scrubbedQui!.runeword).toBe(false)
    expect((scrubbedQui!.flags & ITEM_FLAG_RUNEWORD) >>> 0).toBe(0)
    expect(scrubbedQui!.runewordStats).toEqual([])

    // The resulting Classic save must boot cleanly with all 8 top-level items (no 0x6FCF3280 deletion).
    const classicAdapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: classicBuilt.bytes,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    classicAdapter.bridge.stepFrame()
    expect(classicAdapter.bridge.getPlayerOwnedItems(classicAdapter.handle.clientId)).toHaveLength(8)
  })
})
