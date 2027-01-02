/**
 * `#2102` (`[K9-8]`): Quest Edge-Branch, Failure-Guard & Milestone-Evaluator Boundary Regression Tests.
 *
 * Covers boundary and counterfactual invariants beyond the base `#2102` behavioral suite:
 * 1. Non-vacuous Cow King lockout check on `k9-quest-cow-king-lockout` (checks BOTH `S2C 0x9C`
 *    and `S2C 0x9D` `action === 0x05` after transmute, plus `t4` item persistence of `leg` (88)
 *    and `tbk` (518) in `itemPage === 3` at the final frame) plus 5 `(w4, w40)` kernel
 *    counterfactuals proving `w4 & 0x0400` and `w40 & 0x0001` control Cow Portal creation.
 * 2. Akara respec (`0x6FCE00C0` -> `0x6FC83BB0`) end-to-end `C2S 0x38` checks: raw `w41 = 0x2002`
 *    save normalization to `0x8002` (`D2Common.#10795`), post-respec reloaded save (`w41 = 0x8001`)
 *    strictly rejected, and same-game earned respec (`w41 = 0x2002`, bit 15 clear) clearing quest
 *    `0x1E +0x0A` and rejecting a second `C2S 0x38`.
 * 3. `ACT5Q5` Ancients level guards (`baseLevel < (nDifficulty + 1) * 20` across Normal 19/20,
 *    Nightmare 39/40, Hell 59/60) on BOTH `0x6FC7C100` while actually standing on `L120` Arreat
 *    Summit (positive + negative control) AND `0x6FC7EED0` (killer reward + `w39` bit 14
 *    `QFLAG_CANNOTCOMPLETE` on under-level kills), plus WSK Gate `Obj 547` (`0x6FC7E2A0`)
 *    active-fight refusal vs post-completion opening, and `L120` TP reset after 1 or 2 Ancients
 *    have been killed.
 * 4. Skip-Cain (`0x6FCDDB10`) exact gold boundaries: `0g` / `99g` vs `100g` for 1 unid item,
 *    `199g` vs `200g` for 2 unid items, `0` unid items (`0g` deducted), split inventory + stash
 *    gold (`99+100` refused vs `100+100` accepted draining both), and free identify at `0g` when
 *    `w4 & 0x0001 !== 0` or `w4 & 0x0002 !== 0`.
 * 5. `evaluateMilestoneOnTrace` boundary and negative regression tests for the two migrated
 *    milestones (`a2q2-transmute-staff` `w10 0x0800` and `a2q4-drognan-jerhyn` `w12 0x000C`).
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { UNITS_GetPlayerData113c } from '../../../src/server/common/composit.ts'
import { DRLGWARP_TestRoomTileBit113c } from '../../../src/server/common/items.ts'
import {
  QUESTRECORD_ClearQuestState113c,
  QUESTRECORD_SetQuestState113c,
} from '../../../src/server/common/quest-record.ts'
import { STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../../src/server/common/statlist.ts'
import { ACT5Q5_Callback02_OnAncientKilled_6FC7EED0_113c } from '../../../src/server/game/k2-w10b1-113c.ts'
import { D2Game_6FC7E2A0_113c } from '../../../src/server/game/k2-w13b1-113c.ts'
import { ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import {
  computeD2sChecksum,
  hexToBytes,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_CUBE,
  encodeNpcQuestMessage,
  encodeUseInventoryItem,
  readActLevels,
  readActiveUnits,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  transmuteInCube,
} from '../../../tools/oracle/bot/index.ts'
import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import {
  QUEST_CHAIN_DEFINITIONS,
  evaluateMilestoneOnTrace,
  extractTraceEvidence,
  type TraceInitialState,
} from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolvePlayRecordingDir('bot')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const K8_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8')

const D2S_NORMAL_QUEST_WORDS_OFFSET = 0x159
const D2S_CHECKSUM_OFFSET = 0x0c

interface TraceFrameRow {
  readonly frame?: number
  readonly in?: readonly (readonly [number, string])[]
  readonly s2cPre?: readonly string[]
  readonly s2c?: readonly string[]
  readonly s2cPost?: readonly string[]
  readonly t4?: readonly (readonly number[])[]
}

function patchD2sQuestWord(src: Uint8Array, wordIdx: number, value: number): Uint8Array {
  const out = new Uint8Array(src)
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  dv.setUint16(D2S_NORMAL_QUEST_WORDS_OFFSET + wordIdx * 2, value & 0xffff, true)
  dv.setUint32(D2S_CHECKSUM_OFFSET, 0, true)
  dv.setUint32(D2S_CHECKSUM_OFFSET, computeD2sChecksum(out) >>> 0, true)
  return out
}

function findQuestNode(m: { u32(p: number): number }, pGame: number, questNo: number): number {
  const pQC = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  let pQuest = pQC !== 0 ? m.u32(pQC) >>> 0 : 0
  while (pQuest !== 0) {
    if ((m.u32(pQuest) | 0) === questNo) return pQuest
    pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
  }
  return 0
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function u16(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
}

function s2c28(wordsMap: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(103)
  buf[0] = 0x28
  buf[1] = 0x06
  for (const [k, v] of Object.entries(wordsMap)) u16(buf, 7 + Number(k) * 2, v)
  return hex(buf)
}

function s2c29(wordsMap: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(97)
  buf[0] = 0x29
  for (const [k, v] of Object.entries(wordsMap)) u16(buf, 1 + Number(k) * 2, v)
  return hex(buf)
}

function questWords(overrides: Readonly<Record<number, number>> = {}): number[] {
  const w = new Array<number>(48).fill(0)
  for (const [k, v] of Object.entries(overrides)) w[Number(k)] = v
  return w
}

function syntheticNdjson(
  frames: readonly { readonly frame: number; readonly area?: number; readonly s2c?: readonly string[] }[],
): string {
  const lines = [JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true })]
  for (const fr of frames) {
    lines.push(
      JSON.stringify({
        frame: fr.frame,
        t0: fr.area !== undefined ? [[1, 1, 5, 5000, 4500, 111, 222, fr.area]] : [],
        t1: [],
        s2c: fr.s2c ?? [],
      }),
    )
  }
  return `${lines.join('\n')}\n`
}

const MILESTONES_BY_ID = new Map(
  QUEST_CHAIN_DEFINITIONS.flatMap((c) => c.milestones.map((m) => [m.milestoneId, m] as const)),
)

describe('[#2102 challenge] Cow King lockout non-vacuous item check & (w4, w40) counterfactuals', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let cowSaveBytes: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    cowSaveBytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-cow-king-lockout.d2s')))
  })

  it('k9-quest-cow-king-lockout trace emits zero 0x9C/0x9D action=0x05 removals after transmute and retains leg (88) + tbk (518) in Cube t4', () => {
    const gzPath = join(BOT_DIR, 'k9-quest-cow-king-lockout.dll-trace.ndjson.gz')
    const lines = gunzipSync(readFileSync(gzPath)).toString('utf8').trim().split('\n')
    const header = JSON.parse(lines[0]!) as { readonly itemFields: readonly string[] }
    const clsIdx = header.itemFields.indexOf('class')
    const modeIdx = header.itemFields.indexOf('mode')
    const pageIdx = header.itemFields.indexOf('itemPage')
    expect(clsIdx).toBeGreaterThanOrEqual(0)
    expect(modeIdx).toBeGreaterThanOrEqual(0)
    expect(pageIdx).toBeGreaterThanOrEqual(0)

    let transmuteFrame = -1
    let removedContainerItems = 0
    let lastRow: TraceFrameRow | undefined

    for (let i = 1; i < lines.length; i++) {
      const row = JSON.parse(lines[i]!) as TraceFrameRow
      if (typeof row.frame !== 'number') continue
      lastRow = row
      const fr = row.frame
      if (fr < 3) continue
      for (const [rc, pktHex] of row.in ?? []) {
        if (rc === 0 && pktHex.startsWith('4f1800')) transmuteFrame = fr
      }
      const allS2c = [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]
      for (const pktHex of allS2c) {
        const b = hexToBytes(pktHex)
        // Container item consumption in 1.13c emits S2C 0x9D action 0x05 (check both 0x9C and 0x9D).
        if (transmuteFrame > 0 && fr >= transmuteFrame && (b[0] === 0x9c || b[0] === 0x9d) && b[1] === 0x05) {
          removedContainerItems++
        }
      }
    }

    expect(transmuteFrame).toBeGreaterThan(3)
    expect(removedContainerItems).toBe(0)

    const cubeItemClasses = (lastRow?.t4 ?? [])
      .filter((it) => it[modeIdx] === 0 && it[pageIdx] === C2S_INV_PAGE_CUBE)
      .map((it) => it[clsIdx]!)
      .sort((a, b) => a - b)
    // 88 = leg (Wirt's Leg), 518 = tbk (Tome of Town Portal).
    expect(cubeItemClasses).toEqual([88, 518])
  })

  const COW_CASES: readonly {
    readonly label: string
    readonly w4: number
    readonly w40: number
    readonly expectPortal: boolean
  }[] = [
    { label: 'w4=0x0401 w40=0x0401 (Cow King killed -> blocked)', w4: 0x0401, w40: 0x0401, expectPortal: false },
    { label: 'w4=0x0401 w40=0x0001 (w40 bit 10 clear, Cow King killed -> blocked)', w4: 0x0401, w40: 0x0001, expectPortal: false },
    { label: 'w4=0x0001 w40=0x0401 (Cow King not killed, Baal killed -> opens)', w4: 0x0001, w40: 0x0401, expectPortal: true },
    { label: 'w4=0x0001 w40=0x0001 (Cow King not killed, Baal w40=1 -> opens)', w4: 0x0001, w40: 0x0001, expectPortal: true },
    { label: 'w4=0x0001 w40=0x0000 (Baal not killed -> blocked)', w4: 0x0001, w40: 0x0000, expectPortal: false },
  ]

  for (const tc of COW_CASES) {
    it(`kernel counterfactual: ${tc.label}`, () => {
      const patched = patchD2sQuestWord(patchD2sQuestWord(cowSaveBytes, 4, tc.w4), 40, tc.w40)
      const driver = BotDriver.create({
        d2s: patched,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 400,
      })
      driver.stepFrames(3)
      const res = transmuteInCube(driver, ['leg', 'tbk'], {
        extractOutputsToInventory: false,
        waitFramesAfterTransmute: 8,
        maxFrames: 200,
      })
      expect(res.ok).toBe(true)

      const portals = readActiveUnits(driver.adapter).objects.filter(
        (o) => o.levelId === 1 && o.classId === 60,
      )
      const cubeCodes = readPlayerInventoryItems(driver.adapter)
        .filter((it) => !it.isCursor && it.animMode === 0 && it.invPage === C2S_INV_PAGE_CUBE)
        .map((it) => it.code.trim())
        .sort()

      if (tc.expectPortal) {
        expect(portals).toHaveLength(1)
        expect(cubeCodes).toEqual([])
      } else {
        expect(portals).toHaveLength(0)
        expect(cubeCodes).toEqual(['leg', 'tbk'])
      }
    })
  }
})

describe('[#2102 challenge] Akara respec end-to-end C2S 0x38 save-reload and same-game branches', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let akaraSaveBytes: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    akaraSaveBytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-akara-respec.d2s')))
  })

  it('normalizes raw w41=0x2002 on load to 0x8002 and executes respec cleanly', () => {
    const raw2002 = patchD2sQuestWord(akaraSaveBytes, 41, 0x2002)
    const driver = BotDriver.create({
      d2s: raw2002,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 600,
    })
    driver.stepFrames(3)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x8002)

    expect(driver.talkToNpc(148, { menuOption: 0, itemGuid: 0, maxFrames: 300 })).toBe(true)
    driver.stepFrames(4)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x8001)
    const plr = driver.observePlayer()
    expect(plr.statPoints).toBe(195)
    expect(plr.skillPoints).toBe(39)
  })

  it('rejects C2S 0x38 respec after save reload when w41=0x8001 (bit 0 set, bit 1 clear)', () => {
    const reloaded8001 = patchD2sQuestWord(akaraSaveBytes, 41, 0x8001)
    const driver = BotDriver.create({
      d2s: reloaded8001,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 600,
    })
    driver.stepFrames(3)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x8001)
    const before = driver.observePlayer()

    expect(driver.talkToNpc(148, { menuOption: 0, itemGuid: 0, maxFrames: 300 })).toBe(true)
    driver.stepFrames(4)
    const after = driver.observePlayer()
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x8001)
    expect(after.statPoints).toBe(before.statPoints)
    expect(after.skillPoints).toBe(before.skillPoints)
  })

  it('handles same-game armed w41=0x2002 (bit 15 clear) via C2S 0x38, clears quest 0x1E +0x0A, and rejects 2nd call', () => {
    const driver = BotDriver.create({
      d2s: akaraSaveBytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 600,
    })
    driver.stepFrames(3)
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame >>> 0
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
    const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
    const pQuestFlags = m.u32((pPlayerData + 0x10) >>> 0) >>> 0
    const pQuest1E = findQuestNode(m, pGame, 0x1e)

    QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x29, 0x0f)
    QUESTRECORD_SetQuestState113c(m, pQuestFlags, 0x29, 0x0d)
    m.setU8((pQuest1E + 0x0a) >>> 0, 1)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x2002)

    expect(driver.talkToNpc(148, { menuOption: 0, itemGuid: 0, maxFrames: 300 })).toBe(true)
    driver.stepFrames(4)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x2001)
    expect(m.u8((pQuest1E + 0x0a) >>> 0)).toBe(0)
    expect(driver.observePlayer().statPoints).toBe(195)
    expect(driver.observePlayer().skillPoints).toBe(39)

    // Second C2S 0x38 is a strict no-op and does not re-enter 0x6FC83BB0.
    m.setU8((pQuest1E + 0x0a) >>> 0, 1)
    expect(driver.talkToNpc(148, { menuOption: 0, itemGuid: 0, maxFrames: 300 })).toBe(true)
    driver.stepFrames(4)
    expect(readPlayerQuestWord(driver.adapter, 41)).toBe(0x2001)
    expect(m.u8((pQuest1E + 0x0a) >>> 0)).toBe(1)
  })
})

describe('[#2102 challenge] Ancients L120 level guards (0x6FC7C100, 0x6FC7EED0), WSK Gate 547 & partial-kill TP reset', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let a5SaveBytes: Uint8Array
  let lv15SaveBytes: Uint8Array
  let tpResetBundle: ReturnType<typeof parsePlayRecordingBundle113c>
  let lv15Bundle: ReturnType<typeof parsePlayRecordingBundle113c>

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    a5SaveBytes = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8b-a5-ancients-rite.d2s')))
    lv15SaveBytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-a5-lv15-ancients.d2s')))
    tpResetBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(BOT_DIR, 'k9-quest-ancients-tp-reset.d2play.json'), 'utf8')),
    )
    lv15Bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(BOT_DIR, 'k9-quest-ancients-guards-lv15.d2play.json'), 'utf8')),
    )
  })

  function bootToAwakenedSummit(): BotDriver {
    const driver = BotDriver.create({
      d2s: a5SaveBytes,
      mapSeed: tpResetBundle.scenario.seed,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 2000,
    })
    const byFrame = new Map<number, string[]>()
    for (const inp of tpResetBundle.scenario.inputs) {
      const arr = byFrame.get(inp.frame) ?? []
      arr.push(inp.c2s)
      byFrame.set(inp.frame, arr)
    }
    for (let targetF = 3; targetF <= 1300; targetF++) {
      while (driver.frame < targetF) {
        const hexes = byFrame.get(driver.frame + 1)
        if (hexes !== undefined) {
          for (const h of hexes) driver.sendC2S(hexToBytes(h))
        }
        driver.stepFrames(1)
      }
      const liveAncients = readActiveUnits(driver.adapter).monsters.filter(
        (mo) => mo.levelId === 120 && (mo.classId === 540 || mo.classId === 541 || mo.classId === 542) && !mo.isDead && mo.hp > 0,
      )
      if (driver.currentAreaId === 120 && liveAncients.length === 3) {
        return driver
      }
    }
    throw new Error(`Failed to reach awakened L120 summit (area=${driver.currentAreaId} F${driver.frame})`)
  }

  const DIFF_CASES: readonly { readonly name: string; readonly diff: 0 | 1 | 2; readonly minLv: number }[] = [
    { name: 'Normal', diff: 0, minLv: 20 },
    { name: 'Nightmare', diff: 1, minLv: 40 },
    { name: 'Hell', diff: 2, minLv: 60 },
  ]

  for (const tc of DIFF_CASES) {
    it(`0x6FC7C100 on L120 (${tc.name}): rejects Lv${tc.minLv - 1} and grants reward+XP at Lv${tc.minLv}`, () => {
      const driver = bootToAwakenedSummit()
      expect(driver.currentAreaId).toBe(120)
      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame >>> 0
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0

      m.setU8((pGame + 0x6d) >>> 0, tc.diff)
      const pQuestFlags = m.u32((pPlayerData + tc.diff * 4 + 0x10) >>> 0) >>> 0
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0)
      QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0x0d)
      const expBefore = STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0

      // Below minLv -> rejected even while standing on L120.
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLv - 1, 0)
      ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBe(expBefore)

      // At minLv on L120 -> positive control grants bits 0+13 and Ancients XP!
      STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, tc.minLv, 0)
      ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, pGame, pPlayer, 0)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(1)
      expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(1)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBeGreaterThan(expBefore)
    })

    it(`0x6FC7EED0 killer reward (${tc.name}): sets bit 14 CANNOTCOMPLETE at Lv${tc.minLv - 1} and grants bits 0+13+XP at Lv${tc.minLv}`, () => {
      for (const below of [true, false]) {
        const driver = bootToAwakenedSummit()
        const m = driver.adapter.bridge.m
        const pGame = driver.adapter.bridge.pGame >>> 0
        const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
        const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
        const pQuest = findQuestNode(m, pGame, 0x23)
        const pQuestData = m.u32((pQuest + 0x18) >>> 0) >>> 0

        m.setU8((pGame + 0x6d) >>> 0, tc.diff)
        const pQuestFlags = m.u32((pPlayerData + tc.diff * 4 + 0x10) >>> 0) >>> 0
        QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0)
        QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0x0d)
        QUESTRECORD_ClearQuestState113c(m, pQuestFlags, 0x27, 0x0e)
        STATLIST_SetUnitStat113c(m, pPlayer, 0x0c, below ? tc.minLv - 1 : tc.minLv, 0)
        const expBefore = STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0

        // Final Ancient kill (nAlive = 1 -> 0).
        m.setU32((pQuestData + 0x44) >>> 0, 1)
        let pAncient = 0
        for (let b = 0; b < 128 && pAncient === 0; b++) {
          let u = m.u32((pGame + 0x1320 + b * 4) >>> 0) >>> 0
          while (u !== 0) {
            const cls = m.u32((u + 0x4) >>> 0)
            if (cls === 540 || cls === 541 || cls === 542) {
              pAncient = u
              break
            }
            u = m.u32((u + 0xe4) >>> 0) >>> 0
          }
        }
        expect(pAncient).toBeGreaterThan(0)
        const pArg = m.alloc(0x20)
        m.setU32(pArg, pGame)
        m.setU32((pArg + 0x8) >>> 0, pAncient)
        m.setU32((pArg + 0xc) >>> 0, pPlayer)

        ACT5Q5_Callback02_OnAncientKilled_6FC7EED0_113c(m, pQuest, pArg)

        if (below) {
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(0)
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(0)
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0e)).toBe(1)
          expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBe(expBefore)
        } else {
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0)).toBe(1)
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0d)).toBe(1)
          expect(DRLGWARP_TestRoomTileBit113c(m, pQuestFlags, 0x27, 0x0e)).toBe(0)
          expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0d, 0) >>> 0).toBeGreaterThan(expBefore)
        }
      }
    })
  }

  it('WSK Gate Obj 547 (0x6FC7E2A0): refuses w39=0, refuses w39=1 while fight is active, and opens when w39=1 & bCompleted=1', () => {
    const driver = BotDriver.create({
      d2s: lv15SaveBytes,
      mapSeed: lv15Bundle.scenario.seed,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 1200,
    })
    const byFrame = new Map<number, string[]>()
    for (const inp of lv15Bundle.scenario.inputs) {
      const arr = byFrame.get(inp.frame) ?? []
      arr.push(inp.c2s)
      byFrame.set(inp.frame, arr)
    }
    let loadedDoor = false
    for (let f = 3; f <= 800; f++) {
      while (driver.frame < f) {
        const hexes = byFrame.get(driver.frame + 1)
        if (hexes !== undefined) for (const h of hexes) driver.sendC2S(hexToBytes(h))
        driver.stepFrames(1)
      }
      if (
        driver.currentAreaId === 120 &&
        readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 120 && o.classId === 547)
      ) {
        loadedDoor = true
        break
      }
    }
    expect(loadedDoor).toBe(true)

    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame >>> 0
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
    const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
    const pQuestFlags = m.u32((pPlayerData + 0x10) >>> 0) >>> 0
    const pQuest = findQuestNode(m, pGame, 0x23)
    const pQuestData = m.u32((pQuest + 0x18) >>> 0) >>> 0

    let pDoor = 0
    for (let b = 0; b < 128 && pDoor === 0; b++) {
      let u = m.u32((pGame + 0x1520 + b * 4) >>> 0) >>> 0
      while (u !== 0) {
        if (m.u32((u + 0x4) >>> 0) === 547) {
          pDoor = u
          break
        }
        u = m.u32((u + 0xe4) >>> 0) >>> 0
      }
    }
    expect(pDoor).toBeGreaterThan(0)

    const pOpArg = m.alloc(0x18)
    m.setU32(pOpArg, pGame)
    m.setU32((pOpArg + 0x4) >>> 0, pDoor)
    m.setU32((pOpArg + 0x8) >>> 0, pPlayer)

    // w39 === 0 -> refused (stays mode 0).
    D2Game_6FC7E2A0_113c(m, pOpArg)
    expect(m.u32((pDoor + 0x10) >>> 0)).toBe(0)

    // w39 bit 0 set, but Ancients encounter is active & not completed -> refused (stays mode 0).
    QUESTRECORD_SetQuestState113c(m, pQuestFlags, 0x27, 0)
    m.setU8((pQuest + 0x09) >>> 0, 1)
    m.setU8(pQuestData, 0)
    m.setU8((pQuestData + 0x48) >>> 0, 1)
    D2Game_6FC7E2A0_113c(m, pOpArg)
    expect(m.u32((pDoor + 0x10) >>> 0)).toBe(0)

    // Encounter completed -> opens (mode transitions 0 -> 1).
    m.setU8(pQuestData, 1)
    D2Game_6FC7E2A0_113c(m, pOpArg)
    expect(m.u32((pDoor + 0x10) >>> 0)).toBe(1)
  })

  for (const killCount of [1, 2] as const) {
    it(`L120 TP reset after ${killCount} Ancient(s) killed despawns remaining Ancients, resets Altar/statues to mode 0, and re-awakens all 3`, () => {
      const driver = bootToAwakenedSummit()
      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame >>> 0
      const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
      const pQuest = findQuestNode(m, pGame, 0x23)

      const ancientPtrs: number[] = []
      for (let b = 0; b < 128; b++) {
        let u = m.u32((pGame + 0x1320 + b * 4) >>> 0) >>> 0
        while (u !== 0) {
          const cls = m.u32((u + 0x4) >>> 0)
          if (cls === 540 || cls === 541 || cls === 542) ancientPtrs.push(u)
          u = m.u32((u + 0xe4) >>> 0) >>> 0
        }
      }
      expect(ancientPtrs).toHaveLength(3)

      for (let k = 0; k < killCount; k++) {
        const pArg = m.alloc(0x20)
        m.setU32(pArg, pGame)
        m.setU32((pArg + 0x8) >>> 0, ancientPtrs[k]!)
        m.setU32((pArg + 0xc) >>> 0, pPlayer)
        ACT5Q5_Callback02_OnAncientKilled_6FC7EED0_113c(m, pQuest, pArg)
      }

      const tpItem = readPlayerInventoryItems(driver.adapter).find(
        (it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'),
      )
      expect(tpItem).toBeDefined()
      const plr = driver.observePlayer()
      driver.sendC2S(encodeUseInventoryItem(tpItem!.unitId, plr.x, plr.y))
      driver.stepFrames(15)

      const liveAfterTp = readActiveUnits(driver.adapter).monsters.filter(
        (mo) => mo.levelId === 120 && (mo.classId === 540 || mo.classId === 541 || mo.classId === 542) && !mo.isDead && mo.hp > 0,
      )
      const altar = readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === 120 && o.classId === 546,
      )
      const statueModes = [474, 475, 476].map(
        (cid) => readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 120 && o.classId === cid)?.animMode,
      )
      expect(liveAfterTp).toHaveLength(0)
      expect(altar?.animMode).toBe(0)
      expect(statueModes).toEqual([0, 0, 0])

      // Re-operate Altar + 0x4E22 -> spawns all 3 fresh Ancients.
      driver.operateObject({ unitId: altar!.unitId }, { maxFrames: 120 })
      driver.stepFrames(3)
      driver.sendC2S(encodeNpcQuestMessage(0xffffffff, 0x4e22))
      driver.stepFrames(60)
      const reawakened = readActiveUnits(driver.adapter).monsters.filter(
        (mo) => mo.levelId === 120 && (mo.classId === 540 || mo.classId === 541 || mo.classId === 542) && !mo.isDead && mo.hp > 0,
      )
      expect(reawakened).toHaveLength(3)
    })
  }
})

describe('[#2102 challenge] Skip-Cain 100g exact gold, stash-split, 0-unid, and w4 free boundaries', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver
  let cainSaveBytes: Uint8Array

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    cainSaveBytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-skip-cain-100g.d2s')))
  })

  function bootAtAct2Cain(saveBytes: Uint8Array): BotDriver {
    const driver = BotDriver.create({
      d2s: saveBytes,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 800,
    })
    driver.stepFrames(3)
    const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
    if (l40 !== undefined) {
      driver.walkTo(l40.subX + 130, l40.subY + 86, {
        arrivalRadius: 5,
        maxFrames: 360,
        stopWhen: () => {
          const c = readActiveUnits(driver.adapter).npcs.find((n) => n.classId === 244 && n.levelId === 40)
          if (c === undefined) return false
          const p = driver.observePlayer()
          return Math.max(Math.abs(p.x - c.x), Math.abs(p.y - c.y)) <= 4
        },
      })
    }
    const cain = readActiveUnits(driver.adapter).npcs.find((n) => n.classId === 244 && n.levelId === 40)
    expect(cain).toBeDefined()
    driver.walkTo(cain!.x, cain!.y, { arrivalRadius: 3, maxFrames: 160 })
    return driver
  }

  function listUnidUnitPtrs(driver: BotDriver): number[] {
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame >>> 0
    const invUids = new Set(
      readPlayerInventoryItems(driver.adapter)
        .filter((it) => it.isInventory)
        .map((it) => it.unitId),
    )
    const out: number[] = []
    for (let b = 0; b < 128; b++) {
      let u = m.u32((pGame + 0x1720 + b * 4) >>> 0) >>> 0
      while (u !== 0) {
        if (invUids.has(m.u32((u + 0x0c) >>> 0))) {
          const pItemData = m.u32((u + 0x14) >>> 0) >>> 0
          if ((m.u32((pItemData + 0x18) >>> 0) & 0x10) === 0) out.push(u)
        }
        u = m.u32((u + 0xe4) >>> 0) >>> 0
      }
    }
    return out
  }

  function setGold(driver: BotDriver, inv: number, stash: number): void {
    const m = driver.adapter.bridge.m
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0
    STATLIST_SetUnitStat113c(m, pPlayer, 14, inv, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 15, stash, 0)
  }

  it('2 unid items (w4=0): refuses 199g, accepts exact 200g (0g remaining), and 0 unid items deducts 0g', () => {
    const driver = bootAtAct2Cain(cainSaveBytes)
    expect(listUnidUnitPtrs(driver)).toHaveLength(2)

    setGold(driver, 199, 0)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(driver.observePlayer().gold).toBe(199)
    expect(listUnidUnitPtrs(driver)).toHaveLength(2)

    setGold(driver, 200, 0)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(driver.observePlayer().gold).toBe(0)
    expect(listUnidUnitPtrs(driver)).toHaveLength(0)

    setGold(driver, 500, 0)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(driver.observePlayer().gold).toBe(500)
  })

  it('1 unid item (w4=0): refuses 0g and 99g, accepts exact 100g (0g remaining)', () => {
    const driver = bootAtAct2Cain(cainSaveBytes)
    const unids = listUnidUnitPtrs(driver)
    expect(unids).toHaveLength(2)
    // Mark one item identified so exactly 1 unid item remains.
    const m = driver.adapter.bridge.m
    const pItemData = m.u32((unids[0]! + 0x14) >>> 0) >>> 0
    m.setU32((pItemData + 0x18) >>> 0, (m.u32((pItemData + 0x18) >>> 0) | 0x10) >>> 0)
    expect(listUnidUnitPtrs(driver)).toHaveLength(1)

    for (const amt of [0, 99]) {
      setGold(driver, amt, 0)
      expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
      driver.stepFrames(4)
      expect(driver.observePlayer().gold).toBe(amt)
      expect(listUnidUnitPtrs(driver)).toHaveLength(1)
    }

    setGold(driver, 100, 0)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(driver.observePlayer().gold).toBe(0)
    expect(listUnidUnitPtrs(driver)).toHaveLength(0)
  })

  it('split inventory+stash gold: refuses 99+100=199g and accepts 100+100=200g draining both', () => {
    const driver = bootAtAct2Cain(cainSaveBytes)
    const m = driver.adapter.bridge.m
    const pPlayer = driver.adapter.handle.getPlayerPtr() >>> 0

    setGold(driver, 99, 100)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 14, 0)).toBe(99)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 15, 0)).toBe(100)
    expect(listUnidUnitPtrs(driver)).toHaveLength(2)

    setGold(driver, 100, 100)
    expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
    driver.stepFrames(4)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 14, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 15, 0)).toBe(0)
    expect(listUnidUnitPtrs(driver)).toHaveLength(0)
  })

  it('identifies for free at 0g when w4 bit 0 (0x0001) or bit 1 (0x0002) is set', () => {
    for (const w4Val of [0x0001, 0x0002]) {
      const freeSave = patchD2sQuestWord(cainSaveBytes, 4, w4Val)
      const driver = bootAtAct2Cain(freeSave)
      setGold(driver, 0, 0)
      expect(driver.talkToNpc(244, { cainIdentify: true, maxFrames: 120 })).toBe(true)
      driver.stepFrames(4)
      expect(driver.observePlayer().gold).toBe(0)
      expect(listUnidUnitPtrs(driver)).toHaveLength(0)
    }
  })
})

describe('[#2102 challenge] evaluateMilestoneOnTrace boundary & negative checks for migrated milestones', () => {
  function evalMilestone(
    milestoneId: string,
    frames: readonly { readonly frame: number; readonly area?: number; readonly s2c?: readonly string[] }[],
    initial: TraceInitialState,
  ): string | null {
    const ms = MILESTONES_BY_ID.get(milestoneId)
    if (ms === undefined) throw new Error(`Unknown milestone ${milestoneId}`)
    const trace = extractTraceEvidence(syntheticNdjson(frames), 'challenge-probe', initial)
    return evaluateMilestoneOnTrace(trace, ms)
  }

  it('a2q2-transmute-staff: rejects pre-set w10=0x0800, pre-completed w10=0x0001, Cain bit 0x0400, seeded hst, and flat standalone 0x0800->0x0800', () => {
    // Pre-set w10=0x0800 in initial save -> rejected.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [{ frame: 3, area: 40, s2c: [s2c28({ 10: 0x0800 })] }],
        { initialQuestWords: questWords({ 10: 0x0800 }), initialItemCodes: [] },
      ),
    ).toBeNull()

    // Pre-completed quest w10=0x0001 in initial save -> rejected even if bit 11 flips on.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0001 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0801 })] },
        ],
        { initialQuestWords: questWords({ 10: 0x0001 }), initialItemCodes: [] },
      ),
    ).toBeNull()

    // Old Cain speech bit 10 (0x0400) -> rejected.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0000 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0400 })] },
        ],
        { initialQuestWords: questWords(), initialItemCodes: [] },
      ),
    ).toBeNull()

    // Seeded hst in initialItemCodes -> rejected even on 0x0000 -> 0x0800.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0000 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0800 })] },
        ],
        { initialQuestWords: questWords(), initialItemCodes: ['hst'] },
      ),
    ).toBeNull()

    // Standalone (initWords=null) flat 0x0800 -> 0x0800 without clear->set transition -> rejected.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0800 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0800 })] },
        ],
        { initialQuestWords: null, initialItemCodes: null },
      ),
    ).toBeNull()

    // Genuine clear->set transition on bit 11 (standalone or from w10=0x0400) -> credited.
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0000 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0800 })] },
        ],
        { initialQuestWords: null, initialItemCodes: null },
      ),
    ).toBe('word-bitmask')
    expect(
      evalMilestone(
        'a2q2-transmute-staff',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 10: 0x0400 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 10: 0x0c00 })] },
        ],
        { initialQuestWords: questWords({ 10: 0x0400 }), initialItemCodes: [] },
      ),
    ).toBe('word-bitmask')
  })

  it('a2q4-drognan-jerhyn: rejects single-bit 0x0004 or 0x0008, pre-set 0x000C, pre-completed 0x0001, flat standalone 0x000C, and 0x29-only', () => {
    // Only bit 2 (Drognan) or only bit 3 (Jerhyn) -> rejected.
    for (const partialMask of [0x0004, 0x0008]) {
      expect(
        evalMilestone(
          'a2q4-drognan-jerhyn',
          [
            { frame: 3, area: 40, s2c: [s2c28({ 12: 0x0000 })] },
            { frame: 10, area: 40, s2c: [s2c28({ 12: partialMask })] },
          ],
          { initialQuestWords: questWords(), initialItemCodes: [] },
        ),
      ).toBeNull()
    }

    // Pre-set w12=0x000C in initial save (without scrolls) -> rejected.
    expect(
      evalMilestone(
        'a2q4-drognan-jerhyn',
        [{ frame: 3, area: 40, s2c: [s2c28({ 12: 0x000c })] }],
        { initialQuestWords: questWords({ 12: 0x000c }), initialItemCodes: [] },
      ),
    ).toBeNull()

    // Pre-completed w12=0x0001 in initial save -> rejected.
    expect(
      evalMilestone(
        'a2q4-drognan-jerhyn',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 12: 0x0001 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 12: 0x000d })] },
        ],
        { initialQuestWords: questWords({ 12: 0x0001 }), initialItemCodes: [] },
      ),
    ).toBeNull()

    // Standalone flat 0x000C -> 0x000C -> rejected.
    expect(
      evalMilestone(
        'a2q4-drognan-jerhyn',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 12: 0x000c })] },
          { frame: 10, area: 40, s2c: [s2c28({ 12: 0x000c })] },
        ],
        { initialQuestWords: null, initialItemCodes: null },
      ),
    ).toBeNull()

    // Standalone 0x29-only (no 0x28 and no initial save -> open state unknown) -> rejected.
    expect(
      evalMilestone(
        'a2q4-drognan-jerhyn',
        [
          { frame: 3, area: 40, s2c: [s2c29({ 12: 0x0000 })] },
          { frame: 10, area: 40, s2c: [s2c29({ 12: 0x000c })] },
        ],
        { initialQuestWords: null, initialItemCodes: null },
      ),
    ).toBeNull()

    // Standalone clear->set 0x0000 -> 0x000C in S2C 0x28 -> credited.
    expect(
      evalMilestone(
        'a2q4-drognan-jerhyn',
        [
          { frame: 3, area: 40, s2c: [s2c28({ 12: 0x0000 })] },
          { frame: 10, area: 40, s2c: [s2c28({ 12: 0x000c })] },
        ],
        { initialQuestWords: null, initialItemCodes: null },
      ),
    ).toBe('word-bitmask')
  })
})
