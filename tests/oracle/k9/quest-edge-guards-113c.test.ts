/**
 * `#2102` (`[K9-8]`): Quest Edge-Branch & Failure-Guard Behavioral & Kernel Unit Tests (`K9-QUESTS`).
 *
 * Verifies:
 * 1. All 5 `K9-QUESTS` play recordings are registered in `bot-recordings/manifest.json` with
 *    `group: "K9-QUESTS"`, `issue: 2102`, `outcome: "zero-divergence"`, and `0` packet/state
 *    divergences, and asserts exact real-DLL wire & unit-state guard behavior for each:
 *    - `k9-quest-akara-respec`: `w41` transitions `0x8002 -> 0x8001` (bit 0 set, bit 1 clear),
 *      `stat4`/`stat5` refunded (`0 -> 195`, `4 -> 39`), sound `0x02` played, and 2nd `C2S 0x38`
 *      is a strict no-op.
 *    - `k9-quest-cow-king-lockout`: `w4 & 0x0400` + `w40 & 0x0001` -> Cube transmute `0x4F 0x18`
 *      spawns zero `Obj 60` red portals, leaves `leg` + `tbk` unconsumed, and emits sound `0x14`.
 *    - `k9-quest-ancients-guards-lv15`: Lv15 Paladin enters `L120` with `w39 === 0` (`0x6FC77750`
 *      Normal `< 20` guard), WSK Gate `Obj 547` refuses opening (sound `0x13`, mode stays `0`),
 *      Altar `546` + `0x4E22` awakens Talic/Madawc/Korlic (`540..542`) while `w39` stays `0`.
 *    - `k9-quest-ancients-tp-reset`: Lv40 enters `L120` (`w39 = 0x0008`), awakens `540..542`, casts
 *      Town Portal (`C2S 0x20` `tsc`) -> `Obj 59` spawns, all 3 Ancients despawn (`mode=12, area=-1`),
 *      Altar `546` & statues `474..476` reset via `S2C 0x0E mode=0`, and re-awakening succeeds.
 *    - `k9-quest-skip-cain-100g`: Act 2 `L40` with `w4 === 0` -> `C2S 0x50` drops 350g (`500 -> 150`)
 *      -> 1st `C2S 0x34` refused (`S2C 0x2A` `result=0x0C`, `gold=150`, zero `0x9D` updates) ->
 *      `C2S 0x16` picks up 350g (`150 -> 500`) -> 2nd `C2S 0x34` deducts `200g` (`500 -> 300`),
 *      emits `S2C 0x2A` `result=0x03`, `2x` `S2C 0x9D` (`action=0x15`, `ITEM_FLAG_IDENTIFIED`),
 *      and `S2C 0x2C sound=0x06`.
 * 2. All 4 committed `tests/fixtures/oracle/saves/k9/k9-quests-prereq-specs.json` prerequisite saves
 *    are real `Game.exe` write-backs (valid checksum, Save & Exit timestamp, no cursor item) that
 *    match their declarative spec after `D2Common.#10795` load normalization (`w41 0x2002 -> 0x8002`),
 *    including the spent stat/skill points, `leg` + `tbk` + `box`, the Lv15 level and the two
 *    unidentified magic items + `500` gold each scenario depends on.
 * 3. Direct 1.13c kernel unit tests for both branches of the `ACT1Q1` respec consumption
 *    `0x6FC83BB0` (`w41` bit 15 set = loaded save, as recorded; bit 15 clear = same-game respec,
 *    which additionally clears quest `0x1E` flag `+0x0A`).
 * 4. Direct 1.13c kernel unit tests for `ACT5Q5` Ancients level guards (`baseLevel < (nDifficulty + 1) * 20`)
 *    across Normal (`difficulty=0`: Lv19 rejected vs Lv20 accepted), Nightmare (`difficulty=1`:
 *    Lv39 rejected vs Lv40 accepted), and Hell (`difficulty=2`: Lv59 rejected vs Lv60 accepted)
 *    on `0x6FC77750` (`ACT5Q5_SyncRiteOfPassageQuestStateCallback_6FC77750_113c`), `0x6FC7C080`
 *    (`ACT5Q5_CheckAndGrantAncientsRewardInAct5_6FC7C080_113c`), and `0x6FC7C100`
 *    (`ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c` while standing on `L120`
 *    Arreat Summit) — asserting both under-level refusal and at-threshold acceptance.
 * 5. Direct 1.13c kernel unit test for the `ACT5Q5` branch of `QUESTS_CheckLevelTransitionBlocked`
 *    (`0x6FC54020 -> 0x6FC76600`): `L120 -> L118 / L128` is blocked only while the quest is active and
 *    the encounter is not completed.
 *
 * Ground truth: `kb/quests/d2game-quest-edge-guards-113c.md`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { DRLGWARP_TestRoomTileBit113c } from '../../../src/server/common/items.ts'
import {
  QUESTRECORD_ClearQuestState113c,
  QUESTRECORD_SetQuestState113c,
} from '../../../src/server/common/quest-record.ts'
import { STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../../src/server/common/statlist.ts'
import { UNITS_GetPlayerData113c } from '../../../src/server/common/composit.ts'
import { ACT5Q5_SyncRiteOfPassageQuestStateCallback_6FC77750_113c } from '../../../src/server/game/k2-laneM-0x6fc7-w1-113c.ts'
import { QUESTS_CheckLevelTransitionBlocked_6FC54020_113c } from '../../../src/server/game/k2-w3b3-113c.ts'
import { ACT1Q1_InitPlayerQuestStateAndResetFlag0A_6FC83BB0_113c } from '../../../src/server/game/k2-w7b2-113c.ts'
import { ACT5Q5_CheckAndGrantAncientsRewardInAct5_6FC7C080_113c } from '../../../src/server/game/k2-w8b1-113c.ts'
import { ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import {
  decode0x28QuestInfo,
  getDefault113cItemDataTables,
  hexToBytes,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { BotDriver } from '../../../tools/oracle/bot/index.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
} from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolvePlayRecordingDir('bot')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_QUESTS_SPECS_PATH = resolve(
  REPO_ROOT,
  'tests/fixtures/oracle/saves/k9/k9-quests-prereq-specs.json',
)

interface TraceHeaderRow {
  readonly itemFields?: readonly string[]
}

interface TraceFrameRow {
  readonly frame?: number
  readonly in?: readonly (readonly [number, string])[]
  readonly s2cPre?: readonly string[]
  readonly s2c?: readonly string[]
  readonly s2cPost?: readonly string[]
  readonly t0?: readonly (readonly number[])[]
  readonly t1?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
}

function loadTraceWithHeader(name: string): {
  readonly header: TraceHeaderRow
  readonly rows: TraceFrameRow[]
} {
  const gzPath = join(BOT_DIR, `${name}.dll-trace.ndjson.gz`)
  const text = gunzipSync(readFileSync(gzPath)).toString('utf8')
  let header: TraceHeaderRow = {}
  const rows: TraceFrameRow[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const parsed = JSON.parse(trimmed) as TraceHeaderRow & TraceFrameRow
    if (typeof parsed.frame === 'number') {
      rows.push(parsed)
    } else {
      header = parsed
    }
  }
  return { header, rows }
}

function loadTraceFrames(name: string): TraceFrameRow[] {
  return loadTraceWithHeader(name).rows
}

function allS2cHex(row: TraceFrameRow): readonly string[] {
  return [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]
}

function readQuestWordFrom0x28(bytes: Uint8Array, wordIdx: number): number {
  const ev = decode0x28QuestInfo(bytes)
  if (ev.type !== 'QuestState' || ev.quests === undefined) {
    throw new Error(`Expected QuestState with quests, got ${ev.type}`)
  }
  return ev.quests[wordIdx]! & 0xffff
}

/** Parse 12-byte `S2C 0x0E` (`SetObjectState`): `[0x0E, u8 unitType, u32LE id, u8 eventCode, u8 eventFlag, u32LE mode]`. */
function parse0x0eSetObjectState(b: Uint8Array): {
  readonly unitType: number
  readonly id: number
  readonly mode: number
} {
  return {
    unitType: b[1]!,
    id: (b[2]! | (b[3]! << 8) | (b[4]! << 16) | (b[5]! << 24)) >>> 0,
    mode: (b[8]! | (b[9]! << 8) | (b[10]! << 16) | (b[11]! << 24)) >>> 0,
  }
}

function findQuestNodeInChain(m: { u32(p: number): number }, pGame: number, questNo: number): number {
  const pQC = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  let pQuest = pQC !== 0 ? m.u32(pQC) >>> 0 : 0
  while (pQuest !== 0) {
    if ((m.u32(pQuest) | 0) === questNo) return pQuest
    pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
  }
  return 0
}

describe('[#2102] K9-QUESTS zero-divergence recordings behavioral verification', () => {
  const EXPECTED_RECORDINGS = [
    'k9-quest-akara-respec',
    'k9-quest-cow-king-lockout',
    'k9-quest-ancients-guards-lv15',
    'k9-quest-ancients-tp-reset',
    'k9-quest-skip-cain-100g',
  ] as const

  it('registers all 5 K9-QUESTS recordings as zero-divergence under issue 2102', () => {
    const manifest = readPlayRecordingManifest(BOT_DIR)
    const k9Quests = manifest.recordings.filter((r) => r.group === 'K9-QUESTS')
    expect(k9Quests.map((r) => r.name).sort()).toEqual([...EXPECTED_RECORDINGS].sort())
    for (const rec of k9Quests) {
      expect(rec.issue, rec.name).toBe(2102)
      expect(rec.outcome, rec.name).toBe('zero-divergence')
      expect(rec.dllFirstDivergence, rec.name).toBeNull()
      expect(rec.dllFirstStateDivergence, rec.name).toBeNull()
    }
  })

  it('k9-quest-akara-respec: refunds stat4/stat5, transitions w41 0x8002 -> 0x8001, and makes 2nd C2S 0x38 a no-op', () => {
    const rows = loadTraceFrames('k9-quest-akara-respec')
    const c2s38Frames: number[] = []
    const w41History: { frame: number; val: number }[] = []
    const respecSoundFrames: number[] = []
    const statUpdates: { frame: number; stat: number; val: number }[] = []

    for (const row of rows) {
      const fr = row.frame!
      if (fr < 3) continue
      for (const [rc, hex] of row.in ?? []) {
        if (rc === 0 && hex.startsWith('38')) c2s38Frames.push(fr)
      }
      for (const hex of allS2cHex(row)) {
        const b = hexToBytes(hex)
        if (b[0] === 0x28) {
          w41History.push({ frame: fr, val: readQuestWordFrom0x28(b, 41) })
        } else if (b[0] === 0x2c && b[1] === 0 && (b[6]! | (b[7]! << 8)) === 0x02) {
          respecSoundFrames.push(fr)
        } else if (b[0] === 0x1d && (b[1] === 4 || b[1] === 5)) {
          statUpdates.push({ frame: fr, stat: b[1]!, val: b[2]! })
        }
      }
    }

    // Two C2S 0x38 respec calls issued; only the first executes respec.
    expect(c2s38Frames).toHaveLength(2)
    const [first38, second38] = c2s38Frames
    expect(w41History.some((h) => h.frame < first38! && h.val === 0x8002)).toBe(true)
    expect(w41History.some((h) => h.frame > first38! && h.frame < second38! && h.val === 0x8001)).toBe(true)
    expect(w41History.some((h) => h.frame > second38! && h.val === 0x8001)).toBe(true)

    // Respec sound (0x02) and stat4 (195) / stat5 (39) refunds fire ONLY on the first C2S 0x38.
    expect(respecSoundFrames).toEqual([first38])
    expect(statUpdates).toContainEqual({ frame: first38, stat: 4, val: 195 })
    expect(statUpdates).toContainEqual({ frame: first38, stat: 5, val: 39 })
    expect(statUpdates.filter((u) => u.frame >= second38!)).toEqual([])
  })

  it('k9-quest-cow-king-lockout: blocks Cow Portal on w4 & 0x0400 with zero Obj 60, unconsumed leg+tbk, and sound 0x14', () => {
    const { header, rows } = loadTraceWithHeader('k9-quest-cow-king-lockout')
    const itemFields = header.itemFields ?? []
    const clsIdx = itemFields.indexOf('class')
    const modeIdx = itemFields.indexOf('mode')
    const pageIdx = itemFields.indexOf('itemPage')
    expect(clsIdx).toBeGreaterThanOrEqual(0)
    expect(modeIdx).toBeGreaterThanOrEqual(0)
    expect(pageIdx).toBeGreaterThanOrEqual(0)

    let transmuteFrame = -1
    let sawLockoutQuestWords = false
    let sawRejectSound14 = false
    let spawnedObj60Count = 0
    let removedItemsAfterTransmute = 0

    for (const row of rows) {
      const fr = row.frame!
      if (fr < 3) continue
      for (const [rc, hex] of row.in ?? []) {
        if (rc === 0 && hex.startsWith('4f1800')) transmuteFrame = fr
      }
      for (const hex of allS2cHex(row)) {
        const b = hexToBytes(hex)
        if (b[0] === 0x28) {
          const w4 = readQuestWordFrom0x28(b, 4)
          const w40 = readQuestWordFrom0x28(b, 40)
          if ((w4 & 0x0400) !== 0 && (w40 & 0x0001) !== 0) sawLockoutQuestWords = true
        } else if (b[0] === 0x2c && b[1] === 0 && (b[6]! | (b[7]! << 8)) === 0x14) {
          sawRejectSound14 = true
        } else if (b[0] === 0x51 && (b[6]! | (b[7]! << 8)) === 60) {
          spawnedObj60Count++
        } else if (
          transmuteFrame > 0 &&
          fr >= transmuteFrame &&
          (b[0] === 0x9c || b[0] === 0x9d) &&
          b[1] === 0x05
        ) {
          removedItemsAfterTransmute++
        }
      }
    }

    expect(sawLockoutQuestWords).toBe(true)
    expect(transmuteFrame).toBeGreaterThan(3)
    expect(sawRejectSound14).toBe(true)
    expect(spawnedObj60Count).toBe(0)
    expect(removedItemsAfterTransmute).toBe(0)

    // Final frame's t4 item list retains both Wirt's Leg (classId 88) and Tome of Town Portal
    // (classId 518) in the Horadric Cube (invPage === 3, mode === 0).
    const finalRow = rows[rows.length - 1]
    const finalCubeClassIds = (finalRow?.t4 ?? [])
      .filter((it) => it[modeIdx] === 0 && it[pageIdx] === 3)
      .map((it) => it[clsIdx]!)
      .sort((a, b) => a - b)
    expect(finalCubeClassIds).toEqual([88, 518])
  })

  it('k9-quest-ancients-guards-lv15: keeps w39===0 on L120 entry, refuses WSK Gate 547 (sound 0x13), and awakens 540..542 via Altar 546+0x4E22', () => {
    const rows = loadTraceFrames('k9-quest-ancients-guards-lv15')
    let door547Uid = -1
    let sawDoorRefuseSound13 = false
    let doorNonZeroModeObserved = false
    const w39SnapshotsOnL120: number[] = []
    const awakenedClasses = new Set<number>()

    for (const row of rows) {
      const fr = row.frame!
      if (fr < 3) continue
      const area = row.t0?.[0]?.[7] ?? 0
      for (const hex of allS2cHex(row)) {
        const b = hexToBytes(hex)
        if (b[0] === 0x28 && area === 120) {
          w39SnapshotsOnL120.push(readQuestWordFrom0x28(b, 39))
        } else if (b[0] === 0x51 && (b[6]! | (b[7]! << 8)) === 547) {
          door547Uid = (b[2]! | (b[3]! << 8) | (b[4]! << 16) | (b[5]! << 24)) >>> 0
        } else if (b[0] === 0x0e && door547Uid !== -1) {
          const ev = parse0x0eSetObjectState(b)
          if (ev.unitType === 2 && ev.id === door547Uid && ev.mode !== 0) {
            doorNonZeroModeObserved = true
          }
        } else if (b[0] === 0x2c && b[1] === 0 && (b[6]! | (b[7]! << 8)) === 0x13) {
          sawDoorRefuseSound13 = true
        }
      }
      for (const mon of row.t1 ?? []) {
        const cls = mon[1]!
        const mode = mon[2]!
        const monArea = mon[7]!
        if (monArea === 120 && mode !== 12 && (cls === 540 || cls === 541 || cls === 542)) {
          awakenedClasses.add(cls)
        }
      }
    }

    // Lv15 (< 20 Normal guard at 0x6FC77750): w39 stays 0x0000 throughout L120.
    expect(w39SnapshotsOnL120.length).toBeGreaterThanOrEqual(2)
    expect(w39SnapshotsOnL120.every((v) => v === 0)).toBe(true)
    // WSK Gate 547 refused with voice sound 0x13 and never leaves mode 0.
    expect(door547Uid).toBeGreaterThan(0)
    expect(sawDoorRefuseSound13).toBe(true)
    expect(doorNonZeroModeObserved).toBe(false)
    // Altar 546 + 0x4E22 has no level gate: all 3 Ancients awaken.
    expect([...awakenedClasses].sort()).toEqual([540, 541, 542])
  })

  it('k9-quest-ancients-tp-reset: L120 Town Portal despawns 540..542, resets Altar 546 & statues 474..476 to mode 0, and allows re-awakening', () => {
    const rows = loadTraceFrames('k9-quest-ancients-tp-reset')
    const objUidToClass = new Map<number, number>()
    let tpCastFrame = -1
    let tpPortalSpawnFrame = -1
    const resetToMode0Classes = new Set<number>()
    let firstWaveUids: number[] = []
    let postTpAliveCount = -1
    let secondWaveUids: number[] = []
    let sawLv40W39Bit3 = false

    for (const row of rows) {
      const fr = row.frame!
      if (fr < 3) continue
      for (const [rc, hex] of row.in ?? []) {
        if (rc === 0 && hex.startsWith('20') && (row.t0?.[0]?.[7] ?? 0) === 120 && tpCastFrame < 0) {
          tpCastFrame = fr
        }
      }
      for (const hex of allS2cHex(row)) {
        const b = hexToBytes(hex)
        if (b[0] === 0x28 && (row.t0?.[0]?.[7] ?? 0) === 120) {
          if ((readQuestWordFrom0x28(b, 39) & 0x0008) !== 0) sawLv40W39Bit3 = true
        } else if (b[0] === 0x51) {
          const uid = (b[2]! | (b[3]! << 8) | (b[4]! << 16) | (b[5]! << 24)) >>> 0
          const cls = b[6]! | (b[7]! << 8)
          objUidToClass.set(uid, cls)
          if (cls === 59 && tpCastFrame > 0 && fr >= tpCastFrame) {
            tpPortalSpawnFrame = fr
          }
        } else if (b[0] === 0x0e && tpCastFrame > 0 && fr >= tpCastFrame) {
          const ev = parse0x0eSetObjectState(b)
          if (ev.unitType === 2 && ev.mode === 0) {
            const cls = objUidToClass.get(ev.id)
            if (cls !== undefined) resetToMode0Classes.add(cls)
          }
        }
      }
      const liveAncients = (row.t1 ?? []).filter(
        (m) => m[7] === 120 && m[2] !== 12 && (m[1] === 540 || m[1] === 541 || m[1] === 542),
      )
      if (tpCastFrame < 0 && liveAncients.length === 3 && firstWaveUids.length === 0) {
        firstWaveUids = liveAncients.map((m) => m[0]!).sort((a, b) => a - b)
      }
      if (tpCastFrame > 0 && fr === tpCastFrame + 1) {
        postTpAliveCount = liveAncients.length
      }
      if (tpCastFrame > 0 && fr > tpCastFrame && liveAncients.length === 3 && secondWaveUids.length === 0) {
        secondWaveUids = liveAncients.map((m) => m[0]!).sort((a, b) => a - b)
      }
    }

    expect(sawLv40W39Bit3).toBe(true)
    expect(firstWaveUids).toHaveLength(3)
    expect(tpCastFrame).toBeGreaterThan(3)
    expect(tpPortalSpawnFrame).toBeGreaterThanOrEqual(tpCastFrame)
    expect(postTpAliveCount).toBe(0)
    // All 3 statues (474..476) and Altar (546) received S2C 0x0E mode=0 reset on TP cast.
    expect([474, 475, 476, 546].every((c) => resetToMode0Classes.has(c))).toBe(true)
    // Re-awakening spawned 3 fresh living Ancients with new unit IDs.
    expect(secondWaveUids).toHaveLength(3)
    expect(secondWaveUids).not.toEqual(firstWaveUids)
  })

  it('k9-quest-skip-cain-100g: refuses C2S 0x34 with S2C 0x2A 0x0C at 150g, then deducts 200g (500->300) and identifies both items', () => {
    const rows = loadTraceFrames('k9-quest-skip-cain-100g')
    const c2s34Frames: number[] = []
    const s2c2aEvents: { frame: number; result: number; gold: number }[] = []
    const s2c9dIdentifyFrames: number[] = []
    let sawDropGold50 = false
    let sawPickupGold16 = false
    let sawW4Zero = false
    let sawIdentifySound06 = false

    for (const row of rows) {
      const fr = row.frame!
      if (fr < 3) continue
      for (const [rc, hex] of row.in ?? []) {
        if (rc !== 0) continue
        if (hex.startsWith('50')) sawDropGold50 = true
        if (hex.startsWith('16')) sawPickupGold16 = true
        if (hex.startsWith('34')) c2s34Frames.push(fr)
      }
      for (const hex of allS2cHex(row)) {
        const b = hexToBytes(hex)
        if (b[0] === 0x28 && readQuestWordFrom0x28(b, 4) === 0) {
          sawW4Zero = true
        } else if (b[0] === 0x2a) {
          const gold = (b[11]! | (b[12]! << 8) | (b[13]! << 16) | (b[14]! << 24)) >>> 0
          s2c2aEvents.push({ frame: fr, result: b[2]!, gold })
        } else if (b[0] === 0x9d && b[1] === 0x15) {
          // 0x9D action 0x15 (update item stats); bit 4 of flags at bytes 13..16 is ITEM_FLAG_IDENTIFIED (0x10).
          const flags = (b[13]! | (b[14]! << 8) | (b[15]! << 16) | (b[16]! << 24)) >>> 0
          if ((flags & 0x10) !== 0) s2c9dIdentifyFrames.push(fr)
        } else if (b[0] === 0x2c && b[1] === 0 && (b[6]! | (b[7]! << 8)) === 0x06) {
          sawIdentifySound06 = true
        }
      }
    }

    expect(sawW4Zero).toBe(true)
    expect(sawDropGold50).toBe(true)
    expect(sawPickupGold16).toBe(true)
    expect(c2s34Frames).toHaveLength(2)

    const [refusalFrame, paidFrame] = c2s34Frames
    expect(s2c2aEvents).toContainEqual({ frame: refusalFrame, result: 0x0c, gold: 150 })
    expect(s2c2aEvents).toContainEqual({ frame: paidFrame, result: 0x03, gold: 300 })
    // Zero items identified on insufficient-gold refusal; exactly 2 identified on paid identify.
    expect(s2c9dIdentifyFrames.filter((f) => f === refusalFrame)).toHaveLength(0)
    expect(s2c9dIdentifyFrames.filter((f) => f === paidFrame)).toHaveLength(2)
    expect(sawIdentifySound06).toBe(true)
  })
})

describe('[#2102] K9-QUESTS prerequisite saves are real-DLL write-backs matching k9-quests-prereq-specs.json', () => {
  const tables = getDefault113cItemDataTables()
  const AKARA = 'tests/fixtures/oracle/saves/k9/k9-quest-akara-respec.d2s'
  const COW = 'tests/fixtures/oracle/saves/k9/k9-quest-cow-king-lockout.d2s'
  const LV15 = 'tests/fixtures/oracle/saves/k9/k9-a5-lv15-ancients.d2s'
  const CAIN = 'tests/fixtures/oracle/saves/k9/k9-quest-skip-cain-100g.d2s'

  /** Normal-difficulty (`difficulty = 0`) quest words of a decoded save. */
  function normalQuestWords(parsed: ReturnType<typeof readD2sSave113c>): Uint16Array {
    return parsed.quests[0]
  }

  function loadSave(relPath: string) {
    const fullPath = resolve(REPO_ROOT, relPath)
    expect(existsSync(fullPath), `missing save ${relPath}`).toBe(true)
    const bytes = new Uint8Array(readFileSync(fullPath))
    return { bytes, parsed: readD2sSave113c(bytes, tables) }
  }

  it('commits all 4 saves with valid checksum, Game.exe timestamp, no cursor item, and spec-exact quest words/waypoints/items', () => {
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K9_QUESTS_SPECS_PATH, 'utf8')))
    expect(specs.map((s) => s.outPath)).toEqual([AKARA, COW, LV15, CAIN])

    for (const spec of specs) {
      const { bytes, parsed } = loadSave(spec.outPath)
      expect(verifyD2sChecksum(bytes), spec.outPath).toBe(true)
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      expect(dv.getUint32(0x30, true), spec.outPath).toBeGreaterThan(0) // Real Game.exe Save & Exit timestamp

      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)
      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) {
        expectedQuestWordsNormalized[w] = normalizeQuestWordForLoad113c(w, spec.questWords[w] ?? 0)
      }
      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })
      expect(parsed.items.some((it) => it.container === 'cursor'), spec.outPath).toBe(false)
    }
  })

  it('k9-quest-akara-respec.d2s: Lv40 with every stat/skill point spent, w1 bit 0 and w41 armed as 0x8002', () => {
    const { parsed } = loadSave(AKARA)
    expect(parsed.level).toBe(40)
    expect(parsed.attributes.statpts).toBe(0)
    expect(parsed.attributes.newskills).toBe(4)
    // Sorceress CharStats base 10/25/10/35: 195 points were spent on Energy + Vitality.
    expect(
      parsed.attributes.strength + parsed.attributes.dexterity + parsed.attributes.vitality + parsed.attributes.energy,
    ).toBe(10 + 25 + 10 + 35 + 195)
    expect(Object.values(parsed.skillLevels).reduce((a, b) => a + b, 0)).toBe(35)
    expect(normalQuestWords(parsed)[1]! & 0x0001).toBe(0x0001)
    // Spec 0x2002 is stored as 0x8002: D2Common.#10795 clears bit 13 and sets bit 15 for bit 1.
    expect(normalizeQuestWordForLoad113c(41, 0x2002)).toBe(0x8002)
    expect(normalQuestWords(parsed)[41]).toBe(0x8002)
  })

  it('k9-quest-cow-king-lockout.d2s: w4 bit 10 (Cow King killed) + w40 bit 0 (Baal) with box, leg and tbk in the inventory', () => {
    const { parsed } = loadSave(COW)
    expect(normalQuestWords(parsed)[4]! & 0x0400).toBe(0x0400)
    expect(normalQuestWords(parsed)[40]! & 0x0001).toBe(0x0001)
    const inventoryCodes = parsed.items.filter((it) => it.container === 'inventory').map((it) => it.code)
    for (const code of ['box', 'leg', 'tbk']) {
      expect(inventoryCodes, code).toContain(code)
    }
  })

  it('k9-a5-lv15-ancients.d2s: Lv15 (< 20 Normal guard) in Act 5 with w39 === 0', () => {
    const { parsed } = loadSave(LV15)
    expect(parsed.level).toBe(15)
    expect(parsed.attributes.level).toBe(15)
    expect(parsed.act).toBe(4)
    expect(normalQuestWords(parsed)[39]).toBe(0)
  })

  it('k9-quest-skip-cain-100g.d2s: Act 2 with w4 === 0, 500 gold and exactly 2 unidentified magic items', () => {
    const { parsed } = loadSave(CAIN)
    expect(parsed.act).toBe(1)
    expect(normalQuestWords(parsed)[4]).toBe(0)
    expect(parsed.attributes.gold).toBe(500)
    expect(parsed.attributes.goldbank).toBe(0)
    const unidentified = parsed.items.filter((it) => !it.identified)
    expect(unidentified.map((it) => it.code).sort()).toEqual(['amu', 'rin'])
    expect(unidentified.every((it) => it.container === 'inventory')).toBe(true)
  })
})

describe('[#2102] ACT1Q1 respec consumption 0x6FC83BB0: loaded-save (bit 15 set) vs same-game (bit 15 clear) branches', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let akaraSaveBytes: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    akaraSaveBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-quest-akara-respec.d2s')),
    )
  })

  function bootAkaraGame() {
    const driver = BotDriver.create({
      d2s: akaraSaveBytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 20,
    })
    driver.stepFrames(2)
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame >>> 0
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
    const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
    const pQuestFlags = m.u32((pPlayerData + 0x10) >>> 0) >>> 0
    const pQuest1E = findQuestNodeInChain(m, pGame, 0x1e)
    expect(pQuestFlags).toBeGreaterThan(0)
    expect(pQuest1E).toBeGreaterThan(0)
    const bit = (b: number): number => DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x29, b)
    return { m, pGame, pPlayer, pQuestFlags, pQuest1E, bit }
  }

  it('bit 15 set (respec earned in an earlier game, as loaded from the save): sets bit 0, clears bit 1, leaves quest 0x1E +0x0A untouched', () => {
    const g = bootAkaraGame()
    // Loaded form of the save's w41 (0x2002 -> 0x8002 via D2Common.#10795).
    expect([g.bit(0), g.bit(1), g.bit(13), g.bit(15)]).toEqual([0, 1, 0, 1])
    g.m.setU8((g.pQuest1E + 0x0a) >>> 0, 1)

    ACT1Q1_InitPlayerQuestStateAndResetFlag0A_6FC83BB0_113c(g.m, g.pPlayer, g.pGame)

    expect([g.bit(0), g.bit(1), g.bit(15)]).toEqual([1, 0, 1])
    expect(g.m.u8((g.pQuest1E + 0x0a) >>> 0)).toBe(1)
  })

  it('bit 15 clear (respec earned in this same game, w41 = 0x2002): sets bit 0, clears bit 1, and clears quest 0x1E +0x0A', () => {
    const g = bootAkaraGame()
    QUESTRECORD_ClearQuestState113c(g.m, g.pQuestFlags, 0x29, 0x0f)
    QUESTRECORD_SetQuestState113c(g.m, g.pQuestFlags, 0x29, 0x0d)
    expect([g.bit(0), g.bit(1), g.bit(13), g.bit(15)]).toEqual([0, 1, 1, 0])
    g.m.setU8((g.pQuest1E + 0x0a) >>> 0, 1)

    ACT1Q1_InitPlayerQuestStateAndResetFlag0A_6FC83BB0_113c(g.m, g.pPlayer, g.pGame)

    expect([g.bit(0), g.bit(1), g.bit(13), g.bit(15)]).toEqual([1, 0, 1, 0])
    expect(g.m.u8((g.pQuest1E + 0x0a) >>> 0)).toBe(0)
  })
})

describe('[#2102] ACT5Q5 Ancients level guards across Normal (<20), Nightmare (<40), and Hell (<60)', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let a5SaveBytes: Uint8Array
  let lv15SaveBytes: Uint8Array
  let lv15Bundle: ReturnType<typeof parsePlayRecordingBundle113c>

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    a5SaveBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s')),
    )
    lv15SaveBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-a5-lv15-ancients.d2s')),
    )
    lv15Bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(BOT_DIR, 'k9-quest-ancients-guards-lv15.d2play.json'), 'utf8')),
    )
  })

  function bootPlayerOnArreatSummitL120(): BotDriver {
    const driver = BotDriver.create({
      d2s: lv15SaveBytes,
      mapSeed: lv15Bundle.scenario.seed,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 800,
    })
    const inputsByFrame = new Map<number, string[]>()
    for (const inp of lv15Bundle.scenario.inputs) {
      const list = inputsByFrame.get(inp.frame) ?? []
      list.push(inp.c2s)
      inputsByFrame.set(inp.frame, list)
    }
    for (let targetFrame = 3; targetFrame <= 700; targetFrame++) {
      while (driver.frame < targetFrame) {
        const hexes = inputsByFrame.get(driver.frame + 1)
        if (hexes !== undefined) {
          for (const h of hexes) driver.sendC2S(hexToBytes(h))
        }
        driver.stepFrames(1)
      }
      if (driver.currentAreaId === 120) {
        return driver
      }
    }
    throw new Error(`Failed to reach L120 Arreat Summit (area=${driver.currentAreaId} F${driver.frame})`)
  }

  const DIFFICULTY_CASES: readonly {
    readonly name: string
    readonly difficulty: 0 | 1 | 2
    readonly minLevel: number
  }[] = [
    { name: 'Normal', difficulty: 0, minLevel: 20 },
    { name: 'Nightmare', difficulty: 1, minLevel: 40 },
    { name: 'Hell', difficulty: 2, minLevel: 60 },
  ]

  for (const tc of DIFFICULTY_CASES) {
    it(`${tc.name} (difficulty=${tc.difficulty}): 0x6FC77750 rejects Lv${tc.minLevel - 1} and accepts Lv${tc.minLevel}`, () => {
      const driver = BotDriver.create({
        d2s: a5SaveBytes,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 20,
      })
      driver.stepFrames(2)

      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame >>> 0
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
      const pQuest = findQuestNodeInChain(m, pGame, 0x23)
      expect(pQuest).toBeGreaterThan(0)

      // Switch active game difficulty byte (+0x6D) and arm ACT5Q5 quest sequence bState=3.
      m.setU8((pGame + 0x6d) >>> 0, tc.difficulty)
      m.setU8((pQuest + 0x0c) >>> 0, 3)
      const pQuestFlags = m.u32((pPlayerData + tc.difficulty * 4 + 0x10) >>> 0) >>> 0
      expect(pQuestFlags).toBeGreaterThan(0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 3)

      // Level = minLevel - 1 (19 / 39 / 59): MUST be rejected (w39 bit 3 remains 0).
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel - 1, 0)
      ACT5Q5_SyncRiteOfPassageQuestStateCallback_6FC77750_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 3)).toBe(0)

      // Level = minLevel (20 / 40 / 60): MUST be accepted (w39 bit 3 set to 1).
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel, 0)
      ACT5Q5_SyncRiteOfPassageQuestStateCallback_6FC77750_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 3)).toBe(1)
    })

    it(`${tc.name} (difficulty=${tc.difficulty}): 0x6FC7C080 rejects Lv${tc.minLevel - 1} and grants reward+XP at Lv${tc.minLevel} in Act 5`, () => {
      const driver = BotDriver.create({
        d2s: a5SaveBytes,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 20,
      })
      driver.stepFrames(2)

      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame >>> 0
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0

      m.setU8((pGame + 0x6d) >>> 0, tc.difficulty)
      const pQuestFlags = m.u32((pPlayerData + tc.difficulty * 4 + 0x10) >>> 0) >>> 0
      expect(pQuestFlags).toBeGreaterThan(0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0x0d)

      const expBefore = STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0

      // Level = minLevel - 1 (19 / 39 / 59): 0x6FC7C080 refuses reward & XP.
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel - 1, 0)
      ACT5Q5_CheckAndGrantAncientsRewardInAct5_6FC7C080_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBe(expBefore)

      // Level = minLevel (20 / 40 / 60): player in Act 5 (L109) gets w39 bits 0 + 13 and Ancients XP reward.
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel, 0)
      ACT5Q5_CheckAndGrantAncientsRewardInAct5_6FC7C080_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(1)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(1)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBeGreaterThan(expBefore)
    })

    it(`${tc.name} (difficulty=${tc.difficulty}): 0x6FC7C100 on L120 Arreat Summit rejects Lv${tc.minLevel - 1} and grants reward+XP at Lv${tc.minLevel}`, () => {
      const driver = bootPlayerOnArreatSummitL120()
      expect(driver.currentAreaId).toBe(120)

      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame >>> 0
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0

      m.setU8((pGame + 0x6d) >>> 0, tc.difficulty)
      const pQuestFlags = m.u32((pPlayerData + tc.difficulty * 4 + 0x10) >>> 0) >>> 0
      expect(pQuestFlags).toBeGreaterThan(0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0x0d)

      const expBefore = STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0

      // Level = minLevel - 1 (19 / 39 / 59) while standing on L120 (0x78): MUST be rejected.
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel - 1, 0)
      ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBe(expBefore)

      // Level = minLevel (20 / 40 / 60) while standing on L120 (0x78): MUST grant w39 bits 0 + 13 and XP.
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLevel, 0)
      ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(1)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(1)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBeGreaterThan(expBefore)
    })
  }
})

describe('[#2102] ACT5Q5 level-transition block 0x6FC54020 -> 0x6FC76600 (L120 -> L118 / L128 while the Ancients fight is live)', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let a5SaveBytes: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    a5SaveBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s')),
    )
  })

  it('blocks only when pQuest->bActive (+0x09) is set and pQuestData->bCompleted (+0x00) is clear, and only from L120', () => {
    const driver = BotDriver.create({
      d2s: a5SaveBytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 20,
    })
    driver.stepFrames(2)

    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame >>> 0
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
    const pQuest = findQuestNodeInChain(m, pGame, 0x23)
    expect(pQuest).toBeGreaterThan(0)
    const pQuestData = m.u32((pQuest + 0x18) >>> 0) >>> 0
    expect(pQuestData).toBeGreaterThan(0)

    const blocked = (dest: number, src: number): number =>
      QUESTS_CheckLevelTransitionBlocked_6FC54020_113c(m, pGame, dest, pPlayer, src)
    const arm = (bActive: number, bCompleted: number): void => {
      m.setU8((pQuest + 0x09) >>> 0, bActive)
      m.setU8(pQuestData, bCompleted)
    }

    // Fight live: quest active, encounter not completed -> both exits of L120 are blocked.
    arm(1, 0)
    expect(blocked(0x80, 0x78)).toBe(1)
    expect(blocked(0x76, 0x78)).toBe(1)
    // 0x6FC5404B: the source level must be L120 (0x78).
    expect(blocked(0x80, 0x76)).toBe(0)
    expect(blocked(0x76, 0x6d)).toBe(0)

    // Encounter completed -> open.
    arm(1, 1)
    expect(blocked(0x80, 0x78)).toBe(0)
    expect(blocked(0x76, 0x78)).toBe(0)

    // Quest inactive (0x6FC76624) -> open regardless of bCompleted.
    arm(0, 0)
    expect(blocked(0x80, 0x78)).toBe(0)
    expect(blocked(0x76, 0x78)).toBe(0)
  })
})
