/**
 * `#2109` (`[K9-15]`, Phase A + Phase B) — Long-Tail Ruleset & Secondary-Entity Parity Suite.
 *
 * Covers:
 * 1. All 5 real-DLL-authored prerequisite `.d2s` saves under `tests/fixtures/oracle/saves/k9/`
 *    against `k9-long-prereq-specs.json` + all 6 committed `K9-LONG` zero-divergence OOF
 *    recordings (5 SP + 1 2-client MP; deterministic gzip `FLG=0x00, MTIME=0`,
 *    `s2cOutOfFrame: true`, `0` dropped, `0` strict violations, `joinSyncMatches: true`,
 *    zero Flavie `266`).
 * 2. Classic (non-expansion, `statusFlags=0x00`, `pGame+0x70===0`) Act 4 Diablo
 *    (`k9-long-classic-a4-diablo`): `C2S 0x60` weapon-swap rejected (0 `S2C 0x97`), Classic 6x4
 *    stash rejects `(0,4)` and accepts `(5,3)`, 7 Classic Normal Uniques (`wItemFormat=2`),
 *    Classic flat shield block (`0x6FCFB790 -> D2Common.#10212` with `bApplyDexFormula=0`, `46%`
 *    vs Expansion `14%`, observed live as `S2C 0x0D` action `0x12`), Diablo (`243`) kill emitting
 *    Classic-only `S2C 0x89 0x0D` + `S2C 0x5D 0x17 0x02` (and NO `S2C 0x61` in real 1.13c),
 *    Tyrael (`367`, scroll `0x4E20`) spawning NO Harrogath portal `Obj 566`, and live
 *    `exportD2s()` preserving `statusFlags === 0x00`, `progression === 4`.
 * 3. Hardcore SP Permadeath (`k9-long-hardcore-death`, `statusFlags=0x24`): `S2C 0x5A 0x06 0x04`
 *    HC death announcement -> `PLRMODE_DEAD (17)` + corpse `uid=2`, ghost-state `C2S 0x03`
 *    silently ignored, final-frame `C2S 0x41` respawn refused via `0x6FCF14B0 -> 0x6FC4D090 ->
 *    0x6FC6B7F0` emitting `S2C 0x5A 0x03 0x04`, unlinking `pClient` from `pGame+0x88` (matching
 *    `0x6FC4D980`) + freeing BOTH player and corpse (`PLAYER_FreePlayerCorpses_6FC579E0_113c`,
 *    `t0=[]`), and live `exportD2s()[0x24] === 0x2C` both before and after `C2S 0x41`.
 * 4. Hardcore 2-Client Party Loot-Corpse Consent (`k9-long-hardcore-party-loot`, `gameType=2`,
 *    both saves `statusFlags=0x24`): `C2S 0x5E` party invite/accept (party `0x0003`), `C2S 0x5D`
 *    action `1` grant (`0x8C wFlags=0x0001` + `0x5A 07 04 ... 02`), revoke (`0x8C 0x0000` +
 *    `0x5A 07 09 ... 0b`), re-grant (`0x8C 0x0001`), real Fallen kill (`0x5A 0x06 0x04`) + corpse
 *    `uid=3` (`0x75 03000000 0300...` owner party ID + F1633 250f `0x6FCBC620` `0x90+0x7F` +
 *    F1672 cid=2 `0x75 0300`), Client 2 `C2S 0x13(0, 3)` corpse loot transferring all 5 equipped
 *    items (`cap@1, lbl@8, lbt@9, lgl@10` via `0x9D 06` + `sst->inv` via `0x9C 04`, `0x8E 00`,
 *    `0x0A` corpse freed), Client 1 `exportD2s()[0x24] === 0x2C`, plus direct negative live-kernel
 *    assertions verifying `0x6FC97E70 === 0` & `C2S 0x13` refusal without consent / after revoke /
 *    on Softcore (`statusFlags=0x20`).
 * 5. Fresh Lv1 Natural Curve (`k9-long-lv1-natural-curve`, Paladin `lv=1, exp=0`, `playersX=8`):
 *    live `C2S 0x28` chipped-gem socketing, low-level stamina drain & regen with explicit
 *    `C2S 0x01` walk (`stamina > 0` throughout), monotonic natural `PLAYER_LevelUp` (`1..6`,
 *    `exp >= 14,175`), natural `C2S 0x3A` stat points (`+15 Dex, +10 Vit`), and natural
 *    `C2S 0x3B` skill unlocks (`98:Might=2, 100:Resist Fire=1, 102:Holy Fire=1, 101:Holy Bolt=1`).
 * 6. Secondary Entities (`k9-long-diablo-boneprison` + `k9-long-spawners-traps-guards` + full
 *    21-entity reachability audit in `kb/monsters/d2game-secondary-entities-reachability-113c.md`):
 *    all 7 reachable entities (`340..343`, `329`, `330`, `369`) + active Act 5 siblings `522/528`,
 *    and explicit binary/DS1 documentation of all 14 unplaced IDs.
 * 7. Direct regression unit tests for all 5 real 1.13c bugs fixed in `#2109` (Phase A + Phase B):
 *    - Fix 1 (`item-bitstream.ts`): Classic `wItemFormat=0/1/2` under `dwSaveVersion=0x60`;
 *    - Fix 2 (`d2gs-kernel-bridge-113c.ts` + `local-kernel-d2gs-adapter-113c.ts`): `pGame+0x88`
 *      client membership guard (`D2Game:0x6FC4D980`) after `0x6FC6B7F0` HC `C2S 0x41` disconnect;
 *    - Fix 3 (`replay-final11-113c.ts` + `k2-laneK-0x6fc5-w1-113c.ts`): `SUNIT_FreeUnit113c ->
 *      PLAYER_FreePlayerCorpses_6FC579E0_113c` corpse unlink;
 *    - Fix 4 (`k2-real-s2c-combat-113c.ts`): `0x6FCFB790` Classic flat shield block (`pGame+0x70`);
 *    - Fix 5 (`boot-init-gap-b-113c.ts` + `d2gs-kernel-bridge-113c.ts:6351` + hand-alloc sweep):
 *      `D2Game:0x6FCBBEB0` assigns `D2Common.#11134` (`0x6FD6DE50` `[pInv+0x24] = dwOwnerId`) and
 *      bridge populates `dwLeftItemGuid (+0x24) = unitId` (`D2Common:0x6FD6E766`).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  INVENTORY_AllocInventory113c,
  INVENTORY_SetLeftItemGuid113c,
} from '../../../src/server/common/inventory.ts'
import { UNITS_GetBlockChance113c } from '../../../src/server/common/unit.ts'
import { D2GAME_PARTY_GetPartyIdForUnit113c } from '../../../src/server/game/boot-init-gap-b-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c } from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PLAYER_CanLootCorpse_6FC97E70_113c } from '../../../src/server/game/k2-w3b8-113c.ts'
import { PARTY_ToggleLootPermission_6FD10F40_113c } from '../../../src/server/game/k2-w7b4-113c.ts'
import { PLAYER_LootPlayerCorpseUnit_6FC99910_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  decodeItemBitstreamWithLength,
  encodeItemBitstream,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  readActiveUnits,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  readUnitStat,
} from '../../../tools/oracle/bot/index.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from '../../../tools/oracle/multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const MANIFEST_PATH = resolve(BOT_REC_DIR, 'manifest.json')
const K9_LONG_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-long-prereq-specs.json')
const REACHABILITY_KB_PATH = resolve(
  REPO_ROOT,
  'kb/monsters/d2game-secondary-entities-reachability-113c.md',
)
const HC_LOOT_KB_PATH = resolve(REPO_ROOT, 'kb/network/d2game-c2s-5d-hardcore-loot-113c.md')

const ALL_K9_LONG_NAMES = [
  'k9-long-classic-a4-diablo',
  'k9-long-hardcore-death',
  'k9-long-hardcore-party-loot',
  'k9-long-diablo-boneprison',
  'k9-long-spawners-traps-guards',
  'k9-long-lv1-natural-curve',
] as const

const CLASSIC_UNIQUE_CODES = ['fhl', 'ful', 'bld', 'gts', 'mbl', 'lbt', 'tgl'] as const
const REACHABLE_SECONDARY_IDS = [340, 341, 342, 343, 329, 330, 369] as const
const UNPLACED_SECONDARY_IDS = [
  321, 354, 358, 484, 485, 486, 487, 488, 489, 490, 491, 523, 535, 536,
] as const

interface OracleRow {
  readonly frame: number
  readonly s2cPre?: readonly string[] | undefined
  readonly s2c?: readonly string[] | undefined
  readonly s2cPost?: readonly string[] | undefined
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>> | undefined
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>> | undefined
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>> | undefined
  readonly t0?: readonly (readonly number[])[] | undefined
  readonly t1?: readonly (readonly number[])[] | undefined
}

interface ManifestEntry {
  readonly name: string
  readonly issue?: number | undefined
  readonly group?: string | undefined
  readonly cellId?: string | undefined
  readonly outcome?: string | undefined
  readonly dllFirstDivergence?: unknown
  readonly dllFirstStateDivergence?: unknown
  readonly dllMatchingFrames?: number | undefined
}

function loadCommittedFixture(name: string) {
  const bundlePath = resolve(BOT_REC_DIR, `${name}.d2play.json`)
  const tracePath = resolve(BOT_REC_DIR, `${name}.dll-trace.ndjson.gz`)
  const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
  const gzBytes = new Uint8Array(readFileSync(tracePath))
  const oracleText = gunzipSync(gzBytes).toString('utf8')
  const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)
  const header = JSON.parse(lines[0]!) as { s2cOutOfFrame?: unknown; clients?: unknown }
  const rows: OracleRow[] = lines.slice(1).map((l) => JSON.parse(l) as OracleRow)
  return { bundle, gzBytes, oracleText, header, rows }
}

function rowAllS2c(row: OracleRow): string[] {
  return [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])].map((h) =>
    h.toLowerCase(),
  )
}

function rowClientS2c(row: OracleRow, cid: '1' | '2'): string[] {
  return [
    ...(row.s2cPreByClient?.[cid] ?? []),
    ...(row.s2cByClient?.[cid] ?? []),
    ...(row.s2cPostByClient?.[cid] ?? []),
  ].map((h) => h.toLowerCase())
}

function isClientLinkedInGameList(m: SparseMemory113c, pGame: number, pClient: number): boolean {
  let pCur = m.u32((pGame + 0x88) >>> 0) >>> 0
  let guard = 0
  while (pCur !== 0 && guard++ < 256) {
    if (pCur === (pClient >>> 0)) return true
    pCur = m.u32((pCur + 0x4a8) >>> 0) >>> 0
  }
  return false
}

function extractS2c0x51ObjectClassIds(rows: readonly OracleRow[]): number[] {
  const out: number[] = []
  for (const row of rows) {
    if (row.frame < 3) continue
    for (const h of rowAllS2c(row)) {
      if (h.startsWith('5102') && h.length >= 16) {
        const lo = Number.parseInt(h.slice(12, 14), 16)
        const hi = Number.parseInt(h.slice(14, 16), 16)
        out.push(lo | (hi << 8))
      }
    }
  }
  return out
}

describe('[#2109] Long-tail rulesets (Classic, Hardcore SP+MP loot, Lv1 curve) & secondary-entity parity', () => {
  const tables = getDefault113cItemDataTables()
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  it('verifies all 5 prerequisite saves against k9-long-prereq-specs.json and all 6 K9-LONG OOF traces & deterministic gzip headers', () => {
    const specs = validatePrereqSaveSpecFile(
      JSON.parse(readFileSync(K9_LONG_SPECS_PATH, 'utf8')),
    )
    expect(specs.length).toBe(5)
    for (const spec of specs) {
      const saveAbs = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(saveAbs), `missing save ${spec.outPath}`).toBe(true)
      const bytes = new Uint8Array(readFileSync(saveAbs))
      expect(verifyD2sChecksum(bytes), `${spec.outPath}: valid checksum`).toBe(true)
      const parsed = readD2sSave113c(bytes, tables)
      const expectedWaypointIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)
      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) expectedQuestWordsNormalized[w] = 0
      for (const [k, v] of Object.entries(spec.questWords)) {
        const wIdx = Number(k)
        expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(v))
      }
      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices,
        expectedQuestWordsNormalized,
      })
    }

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
      recordings: readonly ManifestEntry[]
    }
    const byName = new Map(manifest.recordings.map((r) => [r.name, r]))

    for (const name of ALL_K9_LONG_NAMES) {
      const entry = byName.get(name)
      expect(entry, `${name}: present in manifest.json`).toBeDefined()
      expect(entry!.issue).toBe(2109)
      expect(entry!.group).toBe('K9-LONG')
      expect(entry!.cellId).toBe(name)
      expect(entry!.outcome).toBe('zero-divergence')
      expect(entry!.dllFirstDivergence).toBeNull()
      expect(entry!.dllFirstStateDivergence).toBeNull()

      const { bundle, gzBytes, oracleText, header, rows } = loadCommittedFixture(name)
      // Deterministic gzip header: magic 1f 8b 08, FLG=0x00 (no FNAME), MTIME=00000000.
      expect(gzBytes[0]).toBe(0x1f)
      expect(gzBytes[1]).toBe(0x8b)
      expect(gzBytes[3], `${name}: gzip FLG=0x00`).toBe(0x00)
      expect(Array.from(gzBytes.subarray(4, 8)), `${name}: gzip MTIME=0`).toEqual([0, 0, 0, 0])
      expect(header.s2cOutOfFrame, `${name}: s2cOutOfFrame=true`).toBe(true)

      const cmp = isMultiClientBundle(bundle)
        ? compareMultiClientOracleWithRecording(oracleText, bundle, bundle.scenario, {
            expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
          })
        : compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
            expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
          })
      if (isMultiClientBundle(bundle)) {
        expect(header.clients, `${name}: header.clients=2`).toBe(2)
      }
      expect(cmp.droppedInvisibleRecordingPackets, `${name}: 0 dropped`).toBe(0)
      expect(cmp.firstDivergence, `${name}: 0 S2C divergence`).toBeNull()
      expect(cmp.matchingFrames, `${name}: all F3+ frames match`).toBe(cmp.framesCompared)
      expect(cmp.joinSyncMatches, `${name}: F2 join sync matches`).toBe(true)
      expect(strictLockstepViolations(cmp), `${name}: 0 strict violations`).toEqual([])

      // Avoid Flavie (classId 266) on L2<->L3 border across all K9-LONG traces.
      const sawFlavie = rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 266))
      expect(sawFlavie, `${name}: must not spawn Flavie (266)`).toBe(false)
    }
  }, 60_000)

  it('Classic Act 4 Diablo (k9-long-classic-a4-diablo): rejects C2S 0x60, enforces 6x4 stash, blocks flat 46%, emits S2C 0x89 0x0D (no 0x61), suppresses Obj 566, exports status=0x00 & prog=4', () => {
    const { bundle, rows } = loadCommittedFixture('k9-long-classic-a4-diablo')
    const initD2s = playRecordingBase64ToBytes(bundle.d2sBase64)
    expect(initD2s[0x24]! & 0x20).toBe(0)

    const c2sList = bundle.scenario.inputs.map((i) => ({ frame: i.frame, hex: i.c2s.toLowerCase() }))
    // C2S 0x60 weapon swap attempted, C2S 0x18 stash (0,4) and (5,3) attempted, Tyrael scroll 0x4E20 sent.
    expect(c2sList.some((i) => i.hex === '60')).toBe(true)
    const stashMoves = c2sList.filter((i) => i.hex.startsWith('18'))
    expect(stashMoves.length).toBeGreaterThanOrEqual(2)
    expect(stashMoves[0]!.hex.slice(10, 34)).toBe('000000000400000004000000') // (0,4) page 4
    expect(stashMoves[1]!.hex.slice(10, 34)).toBe('050000000300000004000000') // (5,3) page 4
    expect(c2sList.some((i) => i.hex.startsWith('31') && i.hex.endsWith('204e0000'))).toBe(true)

    const f3S2c = rows.filter((r) => r.frame >= 3).flatMap(rowAllS2c)
    // Weapon swap rejected: zero S2C 0x97.
    expect(f3S2c.filter((h) => h.startsWith('97'))).toEqual([])
    // Real 1.13c Classic Diablo completion emits S2C 0x89 0x0C (seals) + 0x89 0x0D (Classic victory)
    // and S2C 0x5D 0x17 0x02 (ACT4Q3 complete), NEVER S2C 0x61 (kb/network/d2game-c2s-5d-hardcore-loot-113c.md §3.3).
    expect(f3S2c).toContain('890c')
    expect(f3S2c).toContain('890d')
    expect(f3S2c).toContain('5d1702000000')
    expect(f3S2c.filter((h) => h.startsWith('61'))).toEqual([])
    // Classic flat shield block (0x6FCFB790 fix) triggered live (`S2C 0x0D` player action `0x12`).
    const blockPackets = f3S2c.filter((h) => h.startsWith('0d00') && h.slice(12, 14) === '12')
    expect(blockPackets.length).toBeGreaterThanOrEqual(1)

    // Chaos seal bosses (306/312/362) + Diablo (243) spawned & killed (mode 0) in real-DLL t1.
    const seenBosses = new Set<number>()
    let diabloKilled = false
    for (const r of rows) {
      if (r.frame < 3) continue
      for (const m of r.t1 ?? []) {
        if (m[1] === 306 || m[1] === 312 || m[1] === 362 || m[1] === 243) seenBosses.add(m[1])
        if (m[1] === 243 && (m[2] === 0 || m[2] === 12)) diabloKilled = true
      }
    }
    expect([...seenBosses].sort((a, b) => a - b)).toEqual([243, 306, 312, 362])
    expect(diabloKilled).toBe(true)

    // Tyrael 0x4E20 spawns NO Harrogath portal (Obj 566) in Classic (Town Portal Obj 59 did spawn).
    const spawnedObjs = extractS2c0x51ObjectClassIds(rows)
    expect(spawnedObjs).toContain(59)
    expect(spawnedObjs).not.toContain(566)

    // Live replay: check Classic pGame fields, 6x4 stash state, w26, Obj 566 absence, and final exportD2s().
    let sawBExp0 = false
    let sawItemFmt2 = false
    let gcvRejectedAtBad = false
    let gcvStoredAtGood = false
    let endW26 = 0
    let endHasObj566 = true
    const badCheckFrame = stashMoves[0]!.frame + 2
    const goodCheckFrame = stashMoves[1]!.frame + 2

    const rep = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        const frame = adapter.bridge.frame
        if (frame === 3) {
          sawBExp0 = m.u32((pGame + 0x70) >>> 0) === 0
          sawItemFmt2 = m.u16((pGame + 0x78) >>> 0) === 2
        } else if (frame === badCheckFrame) {
          const gcv = readPlayerInventoryItems(adapter).find((i) => i.code === 'gcv')
          gcvRejectedAtBad = gcv !== undefined && gcv.animMode === 4 // still on cursor!
        } else if (frame === goodCheckFrame) {
          const gcv = readPlayerInventoryItems(adapter).find((i) => i.code === 'gcv')
          gcvStoredAtGood =
            gcv !== undefined &&
            gcv.animMode === 0 &&
            gcv.invPage === 4 &&
            gcv.gridX === 5 &&
            gcv.gridY === 3
        }
      },
      onAfterReplay: (adapter) => {
        endW26 = readPlayerQuestWord(adapter, 26)
        endHasObj566 = readActiveUnits(adapter).objects.some((o) => o.classId === 566)
      },
    })
    expect(rep.firstMismatch).toBeNull()
    expect(sawBExp0).toBe(true)
    expect(sawItemFmt2).toBe(true)
    expect(gcvRejectedAtBad).toBe(true)
    expect(gcvStoredAtGood).toBe(true)
    expect(endW26).toBe(0x20c1)
    expect(endHasObj566).toBe(false)

    expect(verifyD2sChecksum(rep.finalD2s)).toBe(true)
    const parsedEnd = readD2sSave113c(rep.finalD2s, tables)
    expect(parsedEnd.statusFlags).toBe(0x00)
    expect(parsedEnd.statusFlags & 0x20).toBe(0)
    expect(parsedEnd.progression).toBe(4)
  }, 60_000)

  it('Hardcore SP Permadeath (k9-long-hardcore-death): S2C 0x5A 0x06 death, ghost C2S 0x03 ignored, C2S 0x41 disconnects & frees player+corpse (0x6FC579E0), exportD2s() keeps 0x2C', () => {
    const { bundle, rows } = loadCommittedFixture('k9-long-hardcore-death')
    const initD2s = playRecordingBase64ToBytes(bundle.d2sBase64)
    expect(initD2s[0x24]).toBe(0x24) // HC (0x04) | Expansion (0x20), alive

    const lastInput = bundle.scenario.inputs[bundle.scenario.inputs.length - 1]!
    const ghostMoveInput = bundle.scenario.inputs[bundle.scenario.inputs.length - 2]!
    expect(ghostMoveInput.c2s.toLowerCase().startsWith('03')).toBe(true)
    expect(lastInput.c2s.toLowerCase()).toBe('41')

    // Real-DLL trace proof: S2C 0x5A 0x06 0x04 death broadcast -> PLRMODE_DEAD(17) + corpse uid=2
    // -> ghost C2S 0x03 ignored (0 S2C, unchanged coords/mode) -> final frame S2C 0x5A 0x03 0x04 + t0=[].
    const f1863 = rows.find((r) => r.frame === 1863)!
    expect(rowAllS2c(f1863).some((h) => h.startsWith('5a060413000000014f7261636c65'))).toBe(true)

    const fDead = rows.find((r) => r.frame === 1887)!
    expect(fDead.t0?.length).toBe(2)
    expect(fDead.t0![0]![0]).toBe(1)
    expect(fDead.t0![0]![2]).toBe(17) // PLRMODE_DEAD
    expect(fDead.t0![1]![0]).toBe(2) // corpse uid=2
    expect(fDead.t0![1]![2]).toBe(17)

    const ghostFrame = ghostMoveInput.frame + 1 // +1 offset (d2oracle frame vs scenario frame)
    const fGhost = rows.find((r) => r.frame === ghostFrame)!
    expect(rowAllS2c(fGhost)).toEqual([])
    expect(fGhost.t0).toEqual(fDead.t0)

    const fFinal = rows[rows.length - 1]!
    expect(fFinal.frame).toBe(1912)
    expect(rowAllS2c(fFinal).some((h) => h.startsWith('5a030400000000004f7261636c65'))).toBe(true)
    expect(fFinal.t0).toEqual([]) // both player uid=1 and corpse uid=2 unlinked!

    // Live replay: inspect pre-0x41 (F1911) and post-0x41 (F1912) kernel state & exportD2s().
    let pre41ClientLinked = false
    let pre41ClientFlags = 0
    let pre41StatusByte = 0
    let pre41ChecksumOk = false
    let pre41CorpsePtr = 0
    let post41ClientLinked = true
    let post41GameClientCount = -1
    let post41ClientFlags = 0
    let post41PlayerPtr = -1
    let post41CorpsePtr = -1

    const rep = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        const pClient = adapter.handle.pClient
        if (adapter.bridge.frame === 1911) {
          pre41ClientLinked = isClientLinkedInGameList(m, pGame, pClient)
          pre41ClientFlags = m.u16((pClient + 0x0a) >>> 0)
          pre41CorpsePtr = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0
          const preD2s = adapter.exportD2s()
          pre41StatusByte = preD2s[0x24]!
          pre41ChecksumOk = verifyD2sChecksum(preD2s)
        }
      },
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        const pClient = adapter.handle.pClient
        post41ClientLinked = isClientLinkedInGameList(m, pGame, pClient)
        post41GameClientCount = m.u32((pGame + 0x8c) >>> 0)
        post41ClientFlags = m.u16((pClient + 0x0a) >>> 0)
        post41PlayerPtr = SUNIT_GetServerUnit113c(m, pGame, 0, 1) >>> 0
        post41CorpsePtr = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0
      },
    })
    expect(rep.firstMismatch).toBeNull()
    expect(pre41ClientLinked).toBe(true)
    expect(pre41ClientFlags & 0x0c).toBe(0x0c)
    expect(pre41StatusByte).toBe(0x2c)
    expect(pre41ChecksumOk).toBe(true)
    expect(pre41CorpsePtr).toBeGreaterThan(0)
    // Post-C2S 0x41: unlinked from pGame+0x88 (nClients=0, matching D2Game:0x6FC6B7F0 & 0x6FC4D980),
    // dead flag preserved on pClient+0x0A, and BOTH player & corpse freed via 0x6FC579E0!
    expect(post41ClientLinked).toBe(false)
    expect(post41GameClientCount).toBe(0)
    expect(post41ClientFlags & 0x0c).toBe(0x0c)
    expect(post41PlayerPtr).toBe(0)
    expect(post41CorpsePtr).toBe(0)
    expect(verifyD2sChecksum(rep.finalD2s)).toBe(true)
    expect(rep.finalD2s[0x24]).toBe(0x2c)
  }, 60_000)

  it('Hardcore 2-Client Party Loot-Corpse Consent (k9-long-hardcore-party-loot): C2S 0x5D grant/revoke/re-grant -> HC death -> corpse partyId 0x0003 -> C2S 0x13 loots all 5 items & preserves 0x2C', () => {
    const { bundle, rows } = loadCommittedFixture('k9-long-hardcore-party-loot')
    expect(bundle.scenario.gameType).toBe(2)
    expect(bundle.scenario.clients?.length).toBe(2)
    const c1D2s = playRecordingBase64ToBytes(bundle.d2sBase64)
    const c2D2s = playRecordingBase64ToBytes(bundle.scenario.clients![1]!.d2sBase64!)
    expect(c1D2s[0x24]).toBe(0x24) // HC | Expansion, alive
    expect(c2D2s[0x24]).toBe(0x24)

    // Verify exact C2S protocol sequence: 0x5E party, 0x5D grant -> revoke -> re-grant, 0x13 loot.
    const keyInputs = bundle.scenario.inputs
      .filter((i) => /^(5e|5d|13)/i.test(i.c2s))
      .map((i) => [i.frame, i.clientId ?? 1, i.c2s.toLowerCase()])
    expect(keyInputs).toEqual([
      [6, 1, '5e0602000000'], // C1 invites C2
      [10, 2, '5e0801000000'], // C2 accepts -> party 0x0003
      [14, 1, '5d010102000000'], // C1 grants HC loot consent
      [18, 1, '5d010002000000'], // C1 revokes HC loot consent
      [22, 1, '5d010102000000'], // C1 re-grants HC loot consent
      [1790, 2, '130000000003000000'], // C2 loots C1's corpse uid=3
    ])

    const rowAt = (f: number): OracleRow => {
      const r = rows.find((x) => x.frame === f)
      expect(r, `missing oracle row F${f}`).toBeDefined()
      return r!
    }

    // F11: party 0x0003 formed on both clients.
    expect(rowClientS2c(rowAt(11), '1')).toContain('8d010000000300')
    expect(rowClientS2c(rowAt(11), '2')).toContain('8d020000000300')
    // F15: grant loot -> S2C 0x8C wFlags=0x0001 on both, 0x5A type 7 color 4 sub 0x02 (female Sorc) on C2.
    expect(rowClientS2c(rowAt(15), '1')).toContain('8c01000000020000000100')
    expect(rowClientS2c(rowAt(15), '1')).toContain('75020000000300140001000100')
    expect(rowClientS2c(rowAt(15), '2')).toContain('8c01000000020000000100')
    expect(rowClientS2c(rowAt(15), '2').some((h) => h.startsWith('5a07040100000002'))).toBe(true)
    // F19: revoke loot -> S2C 0x8C wFlags=0x0000 on both, 0x5A type 7 color 9 sub 0x0B on C2.
    expect(rowClientS2c(rowAt(19), '1')).toContain('8c01000000020000000000')
    expect(rowClientS2c(rowAt(19), '1')).toContain('75020000000300140000000100')
    expect(rowClientS2c(rowAt(19), '2')).toContain('8c01000000020000000000')
    expect(rowClientS2c(rowAt(19), '2').some((h) => h.startsWith('5a0709010000000b'))).toBe(true)
    // F23: re-grant loot -> S2C 0x8C wFlags=0x0001 + 0x5A type 7 color 4 sub 0x02 on C2.
    expect(rowClientS2c(rowAt(23), '1')).toContain('8c01000000020000000100')
    expect(rowClientS2c(rowAt(23), '2').some((h) => h.startsWith('5a07040100000002'))).toBe(true)

    // F1359: C1 dies in real combat (Fallen 0x13) -> S2C 0x5A 0x06 0x04 broadcast to BOTH clients.
    expect(rowClientS2c(rowAt(1359), '1').some((h) => h.startsWith('5a060413000000014f7261636c65'))).toBe(true)
    expect(rowClientS2c(rowAt(1359), '2').some((h) => h.startsWith('5a060413000000014f7261636c65'))).toBe(true)

    // F1383: corpse uid=3 spawned, S2C 0x75 carries owner's partyId 0x0003 (Fix 5: 0x6FCBBEB0!).
    const f1383c1 = rowClientS2c(rowAt(1383), '1')
    expect(f1383c1).toContain('8e010100000003000000')
    expect(f1383c1).toContain('75030000000300000000000000')
    expect(f1383c1.filter((h) => h.startsWith('9d08')).length).toBe(5)
    expect(rowClientS2c(rowAt(1383), '2')).toContain('8e010100000003000000')
    expect((rowAt(1383).t0 ?? []).map((u) => [u[0], u[2]])).toEqual([
      [1, 17],
      [2, 5],
      [3, 17],
    ])
    // F1633 (1383 + 250): corpse 250-frame 0x6FCBC620 sync emits 0x90 (uid=2) + 0x7F (uid=1) to C1!
    expect(rowClientS2c(rowAt(1633), '1')).toContain('900200000048160000b8160000')
    expect(rowClientS2c(rowAt(1633), '1')).toContain('7f010000010000000200')
    // F1672: C2 approaches corpse uid=3 -> receives S2C 0x75 with owner's partyId 0x0003 + 0x74 assign.
    expect(rowClientS2c(rowAt(1672), '2')).toContain('75030000000300000000000000')
    expect(rowClientS2c(rowAt(1672), '2')).toContain('74000100000003000000')

    // F1791: C2 loots corpse uid=3 -> 0x8E 00 unassign, 0x0A corpse freed, 4x 0x9D 06 equipped
    // (cap@1, lbl@8, lbt@9, lgl@10) on BOTH clients + 1x 0x9C 04 (sst -> inv) + 0x2C sound on C2!
    const f1791c1 = rowClientS2c(rowAt(1791), '1')
    const f1791c2 = rowClientS2c(rowAt(1791), '2')
    expect(f1791c1).toContain('8e000200000003000000')
    expect(f1791c1).toContain('0a0003000000')
    expect(f1791c1.filter((h) => h.startsWith('9d06')).length).toBe(4)
    expect(f1791c2).toContain('8e000200000003000000')
    expect(f1791c2).toContain('0a0003000000')
    expect(f1791c2.filter((h) => h.startsWith('9d06')).length).toBe(4)
    expect(f1791c2.filter((h) => h.startsWith('9c04')).length).toBe(1)
    expect(f1791c2).toContain('2c00020000005d00')
    expect((rowAt(1791).t0 ?? []).map((u) => u[0])).toEqual([1, 2]) // corpse uid=3 removed

    // Live 2-client replay: verify pInv+0x24, 0x6FCBBEB0, 0x6FC97E70, all 5 looted items, and C1 exportD2s() = 0x2C.
    let preLootC1InvOwner = 0
    let preLootC2InvOwner = 0
    let preLootCorpseInvOwner = 0
    let preLootCorpsePartyId = 0xffff
    let preLootCanLoot = 0
    let preLootC2Codes: string[] = []
    let postLootCorpsePtr = -1
    let postLootC1Flags = 0
    let postLootC2Items: readonly { code: string; location: number; equippedSlot?: number | undefined }[] = []

    const rep = replayMultiClientPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        if (adapter.bridge.frame === 1789) {
          const m = adapter.bridge.m
          const pGame = adapter.bridge.pGame
          const p1 = SUNIT_GetServerUnit113c(m, pGame, 0, 1) >>> 0
          const p2 = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0
          const pCorpse = SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0
          preLootC1InvOwner = m.u32(((m.u32((p1 + 0x60) >>> 0) >>> 0) + 0x24) >>> 0) >>> 0
          preLootC2InvOwner = m.u32(((m.u32((p2 + 0x60) >>> 0) >>> 0) + 0x24) >>> 0) >>> 0
          preLootCorpseInvOwner = m.u32(((m.u32((pCorpse + 0x60) >>> 0) >>> 0) + 0x24) >>> 0) >>> 0
          preLootCorpsePartyId = D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame) & 0xffff
          preLootCanLoot = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)
          preLootC2Codes = adapter.bridge.getPlayerOwnedItems(2).map((i) => i.code).sort()
        }
      },
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        postLootCorpsePtr = SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0
        postLootC1Flags = m.u16((adapter.handle.pClient + 0x0a) >>> 0)
        postLootC2Items = adapter.bridge.getPlayerOwnedItems(2)
      },
    })
    expect(rep.firstMismatch).toBeNull()
    expect(preLootC1InvOwner).toBe(1)
    expect(preLootC2InvOwner).toBe(2)
    expect(preLootCorpseInvOwner).toBe(1)
    expect(preLootCorpsePartyId).toBe(3)
    expect(preLootCanLoot).toBe(1)
    expect(preLootC2Codes.filter((c) => c === 'sst').length).toBe(1)
    for (const c of ['cap', 'lbl', 'lbt', 'lgl']) {
      expect(preLootC2Codes).not.toContain(c)
    }

    expect(postLootCorpsePtr).toBe(0)
    expect(postLootC1Flags & 0x0c).toBe(0x0c)
    // All 5 items from Oracle's corpse transferred to HcAlly (4 equipped in empty slots, 2nd sst to inv).
    const findEq = (code: string) => postLootC2Items.find((i) => i.code === code && i.location === 1)
    expect(findEq('cap')?.equippedSlot).toBe(1)
    expect(findEq('lbl')?.equippedSlot).toBe(8)
    expect(findEq('lbt')?.equippedSlot).toBe(9)
    expect(findEq('lgl')?.equippedSlot).toBe(10)
    const c2Staffs = postLootC2Items.filter((i) => i.code === 'sst')
    expect(c2Staffs.length).toBe(2)
    expect(c2Staffs.some((i) => i.location === 1 && i.equippedSlot === 4)).toBe(true)
    expect(c2Staffs.some((i) => i.location === 0)).toBe(true)

    expect(verifyD2sChecksum(rep.finalD2s)).toBe(true)
    expect(rep.finalD2s[0x24]).toBe(0x2c)
    expect(rep.finalD2s[0x24]! & 0x0c).toBe(0x0c)
  }, 60_000)

  it('Hardcore loot consent negative guard: without C2S 0x5D consent (default, revoked, or Softcore), 0x6FC97E70 returns 0 and 0x6FC99910 refuses corpse looting', () => {
    const { bundle } = loadCommittedFixture('k9-long-hardcore-party-loot')
    // Strip all C2S 0x5D loot-consent grants from the scenario and replay up to F1795:
    // C2 clicks C1's corpse (C2S 0x13 at F1790) WITHOUT consent -> corpse & all 5 items remain untouched!
    const noConsentBundle = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        inputs: bundle.scenario.inputs.filter((i) => !i.c2s.toLowerCase().startsWith('5d')),
      },
    }
    let canLootDefault = -1
    let canLootSelf = -1
    let canLootAfterGrant = -1
    let canLootAfterRevoke = -1
    let canLootSoftcore = -1
    let corpseStillAliveAfterUnconsented13 = false
    let c2CountBefore = -1
    let c2CountAfter = -1

    replayMultiClientPlayRecording113c(noConsentBundle, {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        if (adapter.bridge.frame === 1789) {
          const p1 = SUNIT_GetServerUnit113c(m, pGame, 0, 1) >>> 0
          const p2 = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0
          const pCorpse = SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0
          c2CountBefore = adapter.bridge.getPlayerOwnedItems(2).length
          // Default (never consented): peer denied, owner allowed.
          canLootDefault = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)
          canLootSelf = PLAYER_CanLootCorpse_6FC97E70_113c(m, p1, pGame, pCorpse)
          // Softcore (clear HC bit 0x04 on pClient1+0x0A): 0x6FD10F40 ignores loot consent!
          const pClient1 = adapter.handle.pClient >>> 0
          const savedFlags = m.u16((pClient1 + 0x0a) >>> 0)
          m.setU16((pClient1 + 0x0a) >>> 0, savedFlags & ~0x04)
          PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 1)
          canLootSoftcore = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)
          // Restore HC flags, verify grant -> 1, revoke -> 0, and direct 0x6FC99910 refuses loot.
          m.setU16((pClient1 + 0x0a) >>> 0, savedFlags)
          PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 1)
          canLootAfterGrant = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)
          PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 0)
          canLootAfterRevoke = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)
          PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pGame, p2, pCorpse)
        }
      },
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        // Even after F1790 C2S 0x13(0, 3) ran, corpse uid=3 must still exist and C2 gained 0 items!
        corpseStillAliveAfterUnconsented13 = (SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0) !== 0
        c2CountAfter = adapter.bridge.getPlayerOwnedItems(2).length
      },
    })
    expect(canLootDefault).toBe(0)
    expect(canLootSelf).toBe(1)
    expect(canLootSoftcore).toBe(0)
    expect(canLootAfterGrant).toBe(1)
    expect(canLootAfterRevoke).toBe(0)
    expect(corpseStillAliveAfterUnconsented13).toBe(true)
    expect(c2CountAfter).toBe(c2CountBefore)
  }, 60_000)

  it('Fresh Lv1 Natural Curve (k9-long-lv1-natural-curve): Lv1->Lv6 monotonic, stamina drain/regen + C2S 0x01, C2S 0x28 socketing, C2S 0x3A stats & C2S 0x3B Lv1+Lv6 skills', () => {
    const { bundle, rows } = loadCommittedFixture('k9-long-lv1-natural-curve')
    const initSave = readD2sSave113c(playRecordingBase64ToBytes(bundle.d2sBase64), tables)
    expect(initSave.level).toBe(1)
    expect(initSave.attributes.experience ?? 0).toBe(0)
    expect(Array.from(initSave.skillLevels).every((v) => v === 0)).toBe(true)
    expect(bundle.scenario.playersX).toBe(8)

    const c2sOps = new Map<string, number>()
    for (const inp of bundle.scenario.inputs) {
      const op = inp.c2s.slice(0, 2).toLowerCase()
      c2sOps.set(op, (c2sOps.get(op) ?? 0) + 1)
    }
    expect(c2sOps.get('28')).toBe(8) // 8 live chipped gem sockets
    expect(c2sOps.get('1a')).toBe(3) // equip msk@1, lbw@4, aqv@5
    expect(c2sOps.get('01')).toBeGreaterThanOrEqual(1) // explicit walk
    expect(c2sOps.get('3a')).toBeGreaterThanOrEqual(10) // 25 natural stat pts across 5 level-ups
    expect(c2sOps.get('3b')).toBe(5) // 5 natural skill pts (98, 100, 98, 102, 101)
    expect(c2sOps.get('0c')).toBeGreaterThanOrEqual(1) // Lv6 Holy Bolt cast

    // Real-DLL trace proof: natural level-ups 2..6 (`S2C 0x1D 0x0C <lv>`) & `t0` level/exp/stamina.
    const levelUps: number[] = []
    const skillUpdates: string[] = []
    const t0Levels: number[] = []
    let minStam = Number.POSITIVE_INFINITY
    let minStamFrame = -1
    let maxStamAfterMin = 0
    let finalExp = 0

    for (const r of rows) {
      if (r.frame < 3) continue
      for (const h of rowAllS2c(r)) {
        if (h.startsWith('1d0c') && h.length === 6) {
          const lv = Number.parseInt(h.slice(4, 6), 16)
          if (levelUps[levelUps.length - 1] !== lv) levelUps.push(lv)
        } else if (h.startsWith('21000001000000')) {
          skillUpdates.push(h)
        }
      }
      const p0 = r.t0?.[0]
      if (p0 !== undefined && p0.length >= 20) {
        const stam = p0[16]! >>> 8
        const lv = p0[18]!
        const exp = p0[19]!
        if (t0Levels[t0Levels.length - 1] !== lv) t0Levels.push(lv)
        if (stam < minStam) {
          minStam = stam
          minStamFrame = r.frame
        } else if (minStamFrame >= 0 && r.frame > minStamFrame && stam > maxStamAfterMin) {
          maxStamAfterMin = stam
        }
        finalExp = exp
      }
    }
    expect(levelUps).toEqual([2, 3, 4, 5, 6])
    expect(t0Levels).toEqual([1, 2, 3, 4, 5, 6])
    expect(finalExp).toBeGreaterThanOrEqual(14_175)
    // Low-level stamina visibly drains (89 -> <=38, staying >0) and recovers significantly.
    expect(minStam).toBeGreaterThan(0)
    expect(minStam).toBeLessThanOrEqual(38)
    expect(maxStamAfterMin - minStam).toBeGreaterThanOrEqual(40)
    // Exact S2C 0x21 skill unlocks: 98(0x62)=1, 100(0x64)=1, 98(0x62)=2, 102(0x66)=1, 101(0x65)=1.
    expect(skillUpdates.map((h) => [Number.parseInt(h.slice(14, 16), 16), Number.parseInt(h.slice(18, 20), 16)])).toEqual([
      [98, 1],
      [100, 1],
      [98, 2],
      [102, 1],
      [101, 1],
    ])

    // Live replay: verify final exported .d2s persists Lv6, XP, +15 Dex / +10 Vit, and unlocked skills.
    let liveLevel = 0
    let liveExp = 0
    const rep = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pPlayer = adapter.handle.getPlayerPtr()
        liveLevel = readUnitStat(m, pPlayer, 12)
        liveExp = readUnitStat(m, pPlayer, 13)
      },
    })
    expect(rep.firstMismatch).toBeNull()
    expect(liveLevel).toBe(6)
    expect(liveExp).toBe(finalExp)
    expect(verifyD2sChecksum(rep.finalD2s)).toBe(true)
    const endSave = readD2sSave113c(rep.finalD2s, tables)
    expect(endSave.level).toBe(6)
    expect(endSave.attributes.experience).toBe(finalExp)
    expect((endSave.attributes.dexterity ?? 0) - (initSave.attributes.dexterity ?? 0)).toBe(15)
    expect((endSave.attributes.vitality ?? 0) - (initSave.attributes.vitality ?? 0)).toBe(10)
    // Paladin skill base ID = 96: 98=Might[2], 100=Resist Fire[4], 101=Holy Bolt[5], 102=Holy Fire[6].
    expect(endSave.skillLevels[98 - 96]).toBe(2)
    expect(endSave.skillLevels[100 - 96]).toBe(1)
    expect(endSave.skillLevels[101 - 96]).toBe(1)
    expect(endSave.skillLevels[102 - 96]).toBe(1)
  }, 60_000)

  it('Secondary Entities (k9-long-diablo-boneprison + k9-long-spawners-traps-guards): spawns all 7 reachable entities (340..343, 329, 330, 369) + siblings 522/528 and documents all 14 unplaced IDs', () => {
    const bp = loadCommittedFixture('k9-long-diablo-boneprison')
    expect(extractS2c0x51ObjectClassIds(bp.rows)).toContain(59) // Town Portal triggers bNearPortal=1 -> Skill 199:DiabPrison
    const bpFirstFrame = new Map<number, number>()
    let sawDiablo = false
    for (const r of bp.rows) {
      if (r.frame < 3) continue
      for (const m of r.t1 ?? []) {
        if (m[1] === 243) sawDiablo = true
        if (m[1] >= 340 && m[1] <= 343 && !bpFirstFrame.has(m[1])) {
          bpFirstFrame.set(m[1], r.frame)
        }
      }
    }
    expect(sawDiablo).toBe(true)
    expect([...bpFirstFrame.keys()].sort((a, b) => a - b)).toEqual([340, 341, 342, 343])
    // All 4 Bone Prisons spawn simultaneously in one Skill 199:DiabPrison cast (0x6FD2F3C0).
    expect(new Set(bpFirstFrame.values()).size).toBe(1)

    const tr = loadCommittedFixture('k9-long-spawners-traps-guards')
    const seenTraps = new Set<number>()
    const modes522 = new Set<number>()
    const uids528 = new Set<number>()
    for (const r of tr.rows) {
      if (r.frame < 3) continue
      for (const m of r.t1 ?? []) {
        if (m[1] === 329 || m[1] === 330 || m[1] === 369) seenTraps.add(m[1])
        if (m[1] === 522) modes522.add(m[2]!)
        if (m[1] === 528) uids528.add(m[0]!)
      }
    }
    expect([...seenTraps].sort((a, b) => a - b)).toEqual([329, 330, 369])
    expect(modes522.has(1) && (modes522.has(2) || modes522.has(4))).toBe(true) // live active guard 522:act5barb1
    expect(uids528.size).toBeGreaterThanOrEqual(1) // active spawner 528:evilhut

    // All 21 entities (7 reachable + 14 binary/DS1-unplaced) accounted for in KB reachability audit.
    const kbText = readFileSync(REACHABILITY_KB_PATH, 'utf8')
    for (const id of [...REACHABLE_SECONDARY_IDS, ...UNPLACED_SECONDARY_IDS]) {
      expect(kbText, `KB audit documents classId ${id}`).toContain(String(id))
    }
    // All Phase A + Phase B binary VAs documented verbatim in KB.
    const hcKb = readFileSync(HC_LOOT_KB_PATH, 'utf8')
    for (const va of [
      '6fcec8e0',
      '6fd10a70',
      '6fd10f40',
      '6fc97e70',
      '6fc99910',
      '6fcfb790',
      '6fc579e0',
      '6fcbbeb0',
      '6fcad120',
      '6fcbc620',
      '6fc4d980',
      '6fd6de50',
      '6fd6e710',
    ]) {
      expect(hcKb.toLowerCase(), `KB doc cites 0x${va}`).toContain(va)
    }
  }, 30_000)

  it('regression [Fix 1]: item-bitstream round-trips Classic wItemFormat=0/1/2 items (incl. all 7 Normal Uniques) under dwSaveVersion=0x60', () => {
    const classicBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-long-classic-a4-diablo.d2s')),
    )
    const save = readD2sSave113c(classicBytes, tables)
    const uniques = save.items.filter((it) => it.quality === 7)
    expect(uniques.map((u) => u.code).sort()).toEqual([...CLASSIC_UNIQUE_CODES].sort())

    for (const u of uniques) {
      expect(u.version, `${u.code}: Classic wItemFormat=2`).toBe(2)
      // Network-format (0x9C payload) round-trip for wItemFormat = 0, 1, 2.
      for (const fmt of [0, 1, 2] as const) {
        const clone = { ...u, version: fmt }
        const encoded = encodeItemBitstream(clone, tables, { saveFormat: false, includeJmHeader: false })
        const decoded = decodeItemBitstreamWithLength(encoded, tables, 0, {
          saveFormat: false,
          expectJmHeader: false,
        })
        expect(decoded.item.code).toBe(u.code)
        expect(decoded.item.version).toBe(fmt)
        expect(decoded.item.quality).toBe(7)
        expect(decoded.item.uniqueItemId).toBe(u.uniqueItemId)
        expect(decoded.item.stats).toEqual(u.stats)
        // Explicit outer saveVersion=0x60 matches default resolution for wItemFormat <= 2.
        const decodedExplicit = decodeItemBitstreamWithLength(encoded, tables, 0, {
          saveFormat: false,
          expectJmHeader: false,
          saveVersion: 0x60,
        })
        expect(decodedExplicit.item.stats).toEqual(u.stats)
      }
    }
  })

  it('regression [Fix 4]: D2Game:0x6FCFB790 uses only pGame+0x70 (bExpansion) for Classic flat shield block, ignoring pGame+0x6A=3 (SP)', () => {
    const classicBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-long-classic-a4-diablo.d2s')),
    )
    const driver = BotDriver.create({
      d2s: classicBytes,
      difficulty: 0,
      mapSeed: 22222,
      playersX: 1,
      resolveAreaBootstrap,
      maxFrames: 20,
    })
    driver.stepFrames(3)
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame
    const pPlayer = driver.observePlayer().pUnit

    // Single-player Classic: pGame+0x6A === 3 (SP), pGame+0x70 === 0 (Classic), pGame+0x74 === 0.
    expect(m.u8((pGame + 0x6a) >>> 0)).toBe(3)
    expect(m.u32((pGame + 0x70) >>> 0)).toBe(0)
    expect(UNITS_GetBlockChance113c(m, pPlayer, 0)).toBe(46) // Classic: 26 (gts) + 20 (Sorc) = 46%
    expect(UNITS_GetBlockChance113c(m, pPlayer, 1)).toBe(14) // LoD: floor(46 * (55 - 15) / 130) = 14%

    // Verify 0x6FCFB790 matches exact 46% Classic threshold when pGame+0x6A=3, pGame+0x70=0,
    // and drops to exact 14% Expansion threshold when pGame+0x70=1.
    const countBlocks = (bExp: 0 | 1): number => {
      m.setU32((pGame + 0x70) >>> 0, bExp)
      m.setU32((pPlayer + 0x20) >>> 0, 0x12345678)
      m.setU32((pPlayer + 0x24) >>> 0, 666)
      let hits = 0
      for (let i = 0; i < 400; i++) {
        if (SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(m, pPlayer, pGame, 1, 0, pPlayer, 1) !== 0) {
          hits++
        }
      }
      return hits
    }
    const classicBlocks = countBlocks(0)
    const expBlocks = countBlocks(1)
    expect(classicBlocks).toBeGreaterThan(140) // ~184 / 400 (46%)
    expect(expBlocks).toBeLessThan(90) // ~56 / 400 (14%)
  }, 30_000)

  it('regression [Fix 5]: D2Game:0x6FCBBEB0 uses D2Common.#11134 ([pInv+0x24] dwOwnerId) so corpses resolve owner partyId and invalid inventories strictly return 0xFFFF', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(0x1e00) >>> 0
    const pPartyCtrl = m.alloc(0x10) >>> 0
    const pSubParty = m.alloc(0x10) >>> 0
    const pMember = m.alloc(0x08) >>> 0
    m.setU16(pSubParty, 3)
    m.setU32(pMember, 1) // owner Oracle guid=1 in party 3
    m.setU32(pSubParty + 4, pMember)
    m.setU32(pPartyCtrl + 4, pSubParty)
    m.setU32(pGame + 0x1d2c, pPartyCtrl)

    // 1. Living player uid=1 with inventory allocated via D2Common:0x6FD6E710 -> +0x24 === 1 -> party 3.
    const pOwner = m.alloc(0x100) >>> 0
    m.setU32(pOwner + 0x00, 0)
    m.setU32(pOwner + 0x0c, 1)
    m.setU32(pOwner + 0x80, pGame)
    const pOwnerInv = INVENTORY_AllocInventory113c(m, 0, pOwner) >>> 0
    expect(m.u32(pOwnerInv + 0x24)).toBe(1)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pOwner, pGame)).toBe(3)

    // 2. Player corpse uid=3 with pInv->dwOwnerId (+0x24) = 1 -> resolves owner's party 3 (NOT 0xFFFF).
    const pCorpse = m.alloc(0x100) >>> 0
    m.setU32(pCorpse + 0x00, 0)
    m.setU32(pCorpse + 0x0c, 3)
    m.setU32(pCorpse + 0x80, pGame)
    const pCorpseInv = INVENTORY_AllocInventory113c(m, 0, pCorpse) >>> 0
    INVENTORY_SetLeftItemGuid113c(m, pCorpseInv, 1)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(3)

    // 3. Invalid inventory signature -> D2Common.#11134 returns -1 -> strictly 0xFFFF (no fallback!).
    const pBadInv = m.alloc(0x40) >>> 0
    m.setU32(pBadInv + 0x00, 0xdeadbeef)
    m.setU32(pOwner + 0x60, pBadInv)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pOwner, pGame)).toBe(0xffff)

    // 4. Null inventory -> 0x6fcbbec4 skips #11134 and uses pUnit->dwUnitId (+0x0c).
    m.setU32(pOwner + 0x60, 0)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pOwner, pGame)).toBe(3)
    m.setU32(pCorpse + 0x60, 0)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(0xffff)
  })
})
