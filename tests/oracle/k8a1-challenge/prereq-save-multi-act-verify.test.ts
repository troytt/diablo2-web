/**
 * `#2067` (`[K8a-1]`) Gate 2b empirical-challenge regression tests for the multi-Act town
 * waypoint verifier in `tools/oracle/build-prereq-save.ts`.
 *
 * - Pure checks: the post-writeback verifier rejects any save whose waypoint bits disagree
 *   with the spec, for each Act's town waypoint.
 * - Real-DLL checks (need the headless 1.13c oracle toolchain): the specification requires
 *   the multi-Act waypoint walk to be verified "directly against
 *   `tests/fixtures/oracle/saves/k4-act{2,3,4,5}-quest.d2s`".
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  buildPrereqSaveBytes,
  readUnlockedWaypointIndices113c,
  requireWaypointIndexForAreaId113c,
  verifySaveOnHeadlessDll,
} from '../../../tools/oracle/build-prereq-save.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BASE_SORC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')

const TOWNS = [
  { act: 0, areaId: 1, wpIdx: 0 },
  { act: 1, areaId: 40, wpIdx: 9 },
  { act: 2, areaId: 75, wpIdx: 18 },
  { act: 3, areaId: 103, wpIdx: 27 },
  { act: 4, areaId: 109, wpIdx: 30 },
] as const

describe('[#2067] challenge: prerequisite-save waypoint verification per Act', () => {
  const tables = getDefault113cItemDataTables()
  const baseBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))

  it('maps each Act town to its canonical waypoint index and writes exactly the requested bits', () => {
    for (const town of TOWNS) {
      expect(requireWaypointIndexForAreaId113c(town.areaId)).toBe(town.wpIdx)
      const ids = town.areaId === 1 ? [1] : [1, town.areaId]
      const built = buildPrereqSaveBytes(
        baseBytes,
        { charClass: 1, difficulty: 0, act: town.act, unlockWaypointAreaIds: ids, questWords: {} },
        tables,
      )
      const expected = town.areaId === 1 ? [0] : [0, town.wpIdx]
      expect(built.expectedWaypointIndices).toEqual(expected)
      expect(readUnlockedWaypointIndices113c(built.parsed, 0)).toEqual(expected)
    }
    for (const bad of [0, 2, 39, 41, 133, -1, 1.5]) {
      expect(() => requireWaypointIndexForAreaId113c(bad)).toThrow(RangeError)
    }
  })

  it('rejects a save whose waypoint bits disagree with the spec (missing, extra or wrong-Act bit)', () => {
    for (const town of TOWNS) {
      const ids = town.areaId === 1 ? [1] : [1, town.areaId]
      const spec = {
        charClass: 1 as const,
        difficulty: 0 as const,
        act: town.act,
        unlockWaypointAreaIds: ids,
        questWords: {},
      }
      const built = buildPrereqSaveBytes(baseBytes, spec, tables)
      expect(() => assertSaveMatchesSpecPostWriteback(built.parsed, spec, built)).not.toThrow()

      const wpBase = 0x281 + 2
      const flip = (wpIdx: number): Uint8Array => {
        const bytes = built.bytes.slice()
        bytes[wpBase + (wpIdx >> 3)]! ^= 1 << (wpIdx & 7)
        writeD2sChecksum(bytes)
        return bytes
      }
      // Missing town bit, an extra same-Act bit, and an extra other-Act bit.
      const otherActIdx = town.wpIdx === 30 ? 9 : 30
      for (const wpIdx of [town.wpIdx, town.wpIdx + 1, otherActIdx]) {
        const tampered = readD2sSave113c(flip(wpIdx), tables)
        expect(
          () => assertSaveMatchesSpecPostWriteback(tampered, spec, built),
          `act index ${town.act}, flipped wp ${wpIdx}`,
        ).toThrow(/waypoint mismatch/)
      }
    }
  })
})

describe.runIf(isOracleToolchainAvailable113c())(
  '[#2067] challenge: real 1.13c DLL verification of k4-act{2..5}-quest.d2s town waypoints',
  () => {
    let resolveAreaBootstrap: LocalAreaBootstrapResolver

    beforeAll(async () => {
      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    }, 120_000)

    for (const town of TOWNS.slice(1)) {
      const relPath = `tests/fixtures/oracle/saves/k4-act${town.act + 1}-quest.d2s`

      it(`walks to the L${town.areaId} town waypoint and passes headless real-DLL verification with an explicit spec (${relPath})`, async () => {
        const report = await verifySaveOnHeadlessDll(
          relPath,
          { difficulty: 0, unlockWaypointAreaIds: [1, town.areaId] },
          { resolveAreaBootstrap },
        )
        expect(report.s2c63WaypointIndices).toEqual([0, town.wpIdx])
        expect(report.dllFirstPacketDivergence).toBeNull()
        expect(report.dllFirstStateDivergence).toBeNull()
      }, 300_000)

      it(`passes spec-less --verify-only style verification even though the town waypoint bit is only activated by the click (${relPath})`, async () => {
        const report = await verifySaveOnHeadlessDll(relPath, undefined, { resolveAreaBootstrap })
        expect(report.s2c63WaypointIndices).toEqual([0, town.wpIdx])
      }, 300_000)
    }
  },
)
