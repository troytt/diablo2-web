/**
 * `#2101` (`[K9-7]`) Gate 2 Challenger intentionally-red finding tests (Finding F1).
 *
 * Pins two reproducible defects introduced by `#2101` Fix #3 in
 * `src/server/game/k2-real-s2c-combat-113c.ts` (`SUNITDMG_DistributeExperience113c`,
 * lines 9755-9764):
 *
 * 1. **Double-fire of `PETS_OnPetOrMercKilled_6FCB8120_113c`**: when
 *    `SUNITDMG_DistributeExperience113c(m, pGame, 0, pMerc)` is invoked with `pAttacker === 0`,
 *    `bSuppressS2c === false`, and `dllAbi === false` on a live hired mercenary, line 9758 calls
 *    `notifyPetOrMercKilledIfPlayerOwned113c` BEFORE line 9763 recurses into `dllAbi = true`
 *    (`bUpdatePetKill = 1`), firing `0x6FCB8120` twice and queuing duplicate `S2C 0x9B` and
 *    `S2C 0x7A` packets. Per `D2Game.dll:0x6FCFEEE0` (`0x6FCFEF35..0x6FCFEF55`), `0x6FCB8120`
 *    must execute at most once per kill.
 * 2. **Spurious kill notification under `bSuppressS2c === true`**: when
 *    `SUNITDMG_DistributeExperience113c(m, pGame, pKiller, pMerc, true)` is called in XP-only
 *    suppression mode while `pMerc` is still alive (`mode !== 0 && mode !== 0x0c`), line 9755
 *    runs without checking `!bSuppressS2c`, setting the merc pet-node dead flag and emitting
 *    `S2C 0x9B` + `S2C 0x7A` even though `pMerc` remains alive.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { PETS_GetFirstPetUnitByType_6FCB6A40_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import { SUNITDMG_DistributeExperience113c } from '../../../src/server/index.ts'
import type { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVES_K9 = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

function getMercPetNodeFlags(m: SparseMemory113c, pPlayer: number): number {
  const pPlrData = m.u32((pPlayer + 0x14) >>> 0) >>> 0
  const pPlrPets = m.u32((pPlrData + 0x44) >>> 0) >>> 0
  if (pPlrPets === 0) return -1
  const pArr = m.u32(pPlrPets) >>> 0
  const pNode = m.u32((pArr + 7 * 12) >>> 0) >>> 0
  return pNode !== 0 ? m.u32(pNode) >>> 0 : -1
}

describe('[#2101 Finding F1] SUNITDMG_DistributeExperience113c pet/merc kill notification parity', () => {
  it('emits exactly one S2C 0x9B and one S2C 0x7A when killing a live merc via SUNITDMG_DistributeExperience113c(m, pGame, 0, pMerc)', async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const d2s = new Uint8Array(
      readFileSync(resolve(SAVES_K9, 'k9-core-merc-a5-prehired.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      captureOutboxes: true,
      d2s,
      seed: 12345,
      resolveAreaBootstrap,
      tables: getDefault113cItemDataTables(),
    })
    adapter.bridge.stepFrame()
    adapter.bridge.stepFrame()
    adapter.bridge.drainUncompressedS2CPackets()

    const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
    const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0
    const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(b.m, pPlayer, 7, 0, b.pGame) >>> 0
    expect(pMerc).toBeGreaterThan(0)

    SUNITDMG_DistributeExperience113c(b.m, b.pGame, 0, pMerc)
    adapter.bridge.stepFrame()
    const pkts = adapter.bridge.drainUncompressedS2CPackets()

    // D2Game:0x6FCFEEE0 (0x6FCFEF35..0x6FCFEF55) invokes 0x6FCB8120 at most once per kill.
    expect(pkts.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
    expect(pkts.filter((p) => p.opcode === 0x7a)).toHaveLength(1)
    expect(getMercPetNodeFlags(b.m, pPlayer) & 1).toBe(1)
  }, 60_000)

  it('does not mark a living merc dead or emit S2C 0x9B/0x7A when SUNITDMG_DistributeExperience113c is called with bSuppressS2c=true', async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const d2s = new Uint8Array(
      readFileSync(resolve(SAVES_K9, 'k9-core-merc-a5-prehired.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      captureOutboxes: true,
      d2s,
      seed: 12345,
      resolveAreaBootstrap,
      tables: getDefault113cItemDataTables(),
    })
    adapter.bridge.stepFrame()
    adapter.bridge.stepFrame()
    adapter.bridge.drainUncompressedS2CPackets()

    const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
    const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0
    const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(b.m, pPlayer, 7, 0, b.pGame) >>> 0
    expect(pMerc).toBeGreaterThan(0)

    // bSuppressS2c=true skips kill guards and runs XP distribution only; it must not kill a live merc node.
    SUNITDMG_DistributeExperience113c(b.m, b.pGame, pPlayer, pMerc, true)
    adapter.bridge.stepFrame()
    const pkts = adapter.bridge.drainUncompressedS2CPackets()

    expect(pkts.filter((p) => p.opcode === 0x9b)).toHaveLength(0)
    expect(pkts.filter((p) => p.opcode === 0x7a)).toHaveLength(0)
    expect(getMercPetNodeFlags(b.m, pPlayer) & 1).toBe(0)
    expect(b.m.u32((pMerc + 0x10) >>> 0)).not.toBe(0)
  }, 60_000)
})
