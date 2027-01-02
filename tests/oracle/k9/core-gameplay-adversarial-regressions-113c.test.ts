/**
 * `#2101` (`[K9-7]`) Gate 2 Challenger permanent green regression tests.
 *
 * Covers counterfactual, boundary, tamper-sensitivity, and negative-control checks across:
 * 1. Tamper sensitivity on `K9-CORE` bundles/traces (`.d2cap`, `s2c`, `s2cPost`, F2 `s2cPre`, `t0`/`t4`/`st`).
 * 2. `extractTraceEvidence` negative controls (`rc !== 0`, F2 exclusion, F3+ `s2cPre ∪ s2c ∪ s2cPost`).
 * 3. Corpse recovery edge cases (alive self / invalid GUID, empty corpse, full-inv partial recovery, multi-death).
 * 4. Mercenary lifecycle & death paths (alive/dead reload, melee/missile, DoT, deferred death-delay, revive, re-hire).
 * 5. Socketing, Stealth runeword & Cube counterfactuals (wrong rune order, magic 2os armor, 8-stat parity, invalid cube).
 * 6. Hover overwrite/expiry, `/players` + normal chat level, silent hotkey save/reload, and 0-gold economy rejections.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  STATES_ToggleGfxStateFlag113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { MONSTER_Event03_RegenAndPoisonTick113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import { SUNITDMG_ExecuteDeferredDeathDelayKill113c } from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PETS_GetFirstPetUnitByType_6FCB6A40_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import { MONSTER_RefreshAiEvent113c } from '../../../src/server/game/timer-wheel.ts'
import { SUNITDMG_ApplySideEffectsAndKill113c } from '../../../src/server/index.ts'
import type { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_NPC_MENU_GAMBLE,
  C2S_NPC_MENU_HIRE,
  C2S_NPC_MENU_TRADE,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_PLAYER,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sTradeButton,
  encodeC2sUnequipBodyLoc,
  encodeChatMessage,
  encodeDropPlayerGold,
  encodeHireMercenary,
  encodeInteractWithEntity,
  encodeMercRevive,
  encodeNpcBuyItem,
  encodeNpcCancel,
  encodeNpcMenuRequest,
  encodeNpcRepairAll,
  encodeNpcRepairItem,
  encodeOverheadChat,
  encodePickupInventoryToCursor,
  encodeResurrectPlayer,
  encodeSetSkillHotkey,
  encodeSocketItem,
  encodeUseInventoryItem,
  readActiveUnits,
  readPlayerInventoryItems,
} from '../../../tools/oracle/bot/index.ts'
import { buildPrereqSaveBytes } from '../../../tools/oracle/build-prereq-save.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import { extractTraceEvidence } from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const SAVES_K9 = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const SAVES_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

let cachedResolverPromise: Promise<ReturnType<typeof createAreaBootstrapResolver>> | null = null
function getResolver() {
  if (cachedResolverPromise === null) {
    cachedResolverPromise = loadMapServiceFromDir(TILES_DIR).then((ms) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(ms)),
    )
  }
  return cachedResolverPromise
}

function getMemAndPlayer(adapter: LocalKernelD2gsAdapter113c) {
  const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
  const plrId = adapter.handle.getPlayerUnitId()
  const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, plrId) >>> 0
  return { m: b.m, pGame: b.pGame, plrId, pPlayer }
}

function stepAndCollect(adapter: LocalKernelD2gsAdapter113c, frames = 1) {
  const pkts: Array<{ opcode: number; bytes: Uint8Array }> = []
  for (let i = 0; i < frames; i++) {
    adapter.bridge.stepFrame()
    pkts.push(...adapter.bridge.drainUncompressedS2CPackets())
  }
  return pkts
}

function getItemFlags(m: SparseMemory113c, pGame: number, itemUnitId: number): number {
  const pItem = SUNIT_GetServerUnit113c(m, pGame, 4, itemUnitId) >>> 0
  if (pItem === 0) return 0
  const pData = m.u32((pItem + 0x14) >>> 0) >>> 0
  return pData !== 0 ? m.u32((pData + 0x18) >>> 0) >>> 0 : 0
}

function getMercPetNodeFlags(m: SparseMemory113c, pPlayer: number): number {
  const pPlrData = m.u32((pPlayer + 0x14) >>> 0) >>> 0
  const pPlrPets = m.u32((pPlrData + 0x44) >>> 0) >>> 0
  if (pPlrPets === 0) return -1
  const pArr = m.u32(pPlrPets) >>> 0
  const pNode = m.u32((pArr + 7 * 12) >>> 0) >>> 0
  return pNode !== 0 ? m.u32(pNode) >>> 0 : -1
}

function countUnitInventoryItemClassIds(m: SparseMemory113c, pUnit: number): number[] {
  const pInv = m.u32((pUnit + 0x60) >>> 0) >>> 0
  if (pInv === 0) return []
  const out: number[] = []
  let pItem = m.u32((pInv + 0x0c) >>> 0) >>> 0
  let guard = 0
  while (pItem !== 0 && guard++ < 200) {
    out.push(m.u32((pItem + 0x04) >>> 0) >>> 0)
    const pItemData = m.u32((pItem + 0x14) >>> 0) >>> 0
    pItem = pItemData !== 0 ? (m.u32((pItemData + 0x64) >>> 0) >>> 0) : 0
  }
  return out
}

function flipLastHexByte(hex: string): string {
  if (hex.length < 4) {
    return ((Number.parseInt(hex.slice(0, 2), 16) ^ 0xff) & 0xff).toString(16).padStart(2, '0')
  }
  const lastIdx = hex.length - 2
  const b = (Number.parseInt(hex.slice(lastIdx), 16) ^ 0x01) & 0xff
  return hex.slice(0, lastIdx) + b.toString(16).padStart(2, '0')
}

function mutateTraceLine(
  lines: readonly string[],
  lineIdx: number,
  mutator: (row: Record<string, unknown>) => void,
): string {
  const copy = [...lines]
  const row = JSON.parse(copy[lineIdx]!) as Record<string, unknown>
  mutator(row)
  copy[lineIdx] = JSON.stringify(row)
  return copy.join('\n')
}

describe('[#2101] K9-CORE Adversarial & Counterfactual Regressions', () => {
  it('enforces extractTraceEvidence negative controls for F2 exclusion, rc!==0 rejection, and OOF S2C union', () => {
    const traceText = [
      JSON.stringify({ schema: 'oracle-trace-v1', s2cOutOfFrame: true }),
      JSON.stringify({
        frame: 2,
        in: [[0, '3501000000000000000000000000000000']],
        s2cPre: ['95000000000000000000000000'],
        s2c: ['2601000200000000000161006200'],
        s2cPost: ['960000000000000000'],
        t0: [[1, 1, 1, 5000, 5000, 1]],
        t1: [],
      }),
      JSON.stringify({
        frame: 3,
        in: [
          [1, '2201000000'],
          [2, '360100000001000000'],
          [3, '3501000000000000000000000000000000'],
          [-1, '41'],
          [0, '53'],
        ],
        s2cPre: [`8f${'00'.repeat(32)}`],
        s2c: ['760001000000'],
        s2cPost: ['180000000000000000000000000000', '1c00000000'],
        t0: [[1, 1, 1, 5000, 5000, 1]],
        t1: [],
      }),
    ].join('\n')

    const ev = extractTraceEvidence(traceText, 'neg-control')
    expect(ev.acceptedC2sOpcodes).toEqual([0x53])
    expect(ev.observedS2cOpcodes).toEqual([0x18, 0x1c, 0x76, 0x8f])
  })

  it('catches in-memory mutations across .d2cap, in-frame s2c, OOF s2cPost, F2 s2cPre 0x6FCEC030, and t0/t4/st at exact frames', async () => {
    const resolveAreaBootstrap = await getResolver()
    const name = 'k9-core-merc-a5-and-reload'
    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
    )
    const oracleText = gunzipSync(
      readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`)),
    ).toString('utf8')
    const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)
    const parsedRows = lines.slice(1).map((l, idx) => ({
      lineIdx: idx + 1,
      row: JSON.parse(l) as Record<string, unknown> & {
        frame: number
        s2cPre?: string[]
        s2c?: string[]
        s2cPost?: string[]
        t0?: number[][]
        t4?: number[][]
        st?: unknown[]
      },
    }))
    const q0 = oracleQueue0InputsFromScenario(bundle.scenario)

    // 1. Mutate .d2cap F3+ S2C record
    const capLines = bundle.d2cap.split('\n')
    const capIdx = capLines.findIndex((ln, i) => {
      if (i === 0 || !ln.trim()) return false
      const r = JSON.parse(ln) as { dir: string; t: number }
      return r.dir === 's2c' && r.t >= 1120
    })
    expect(capIdx).toBeGreaterThan(0)
    const capMutRec = JSON.parse(capLines[capIdx]!) as { t: number; hex: string }
    const capFrame = Math.round((capMutRec.t - 1000) / 40)
    capMutRec.hex = flipLastHexByte(capMutRec.hex)
    const mutD2cap = capLines.map((l, i) => (i === capIdx ? JSON.stringify(capMutRec) : l)).join('\n')
    expect(
      compareOracleWithRecording(oracleText, mutD2cap, bundle.scenario.frames, {
        expectedQueue0: q0,
      }).firstDivergence?.frame,
    ).toBe(capFrame)
    expect(
      replayPlayRecording113c({ ...bundle, d2cap: mutD2cap }, { resolveAreaBootstrap }).firstMismatch,
    ).not.toBeNull()

    // 2. Mutate in-frame s2c
    const s2cRow = parsedRows.find((r) => r.row.frame >= 3 && (r.row.s2c?.length ?? 0) > 0)!
    const mutS2c = mutateTraceLine(lines, s2cRow.lineIdx, (r) => {
      const a = r.s2c as string[]
      a[0] = flipLastHexByte(a[0]!)
    })
    expect(
      compareOracleWithRecording(mutS2c, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: q0,
      }).firstDivergence?.frame,
    ).toBe(s2cRow.row.frame)

    // 3. Mutate & delete F3+ s2cPost
    const postRow = parsedRows.find((r) => r.row.frame >= 3 && (r.row.s2cPost?.length ?? 0) > 0)!
    const mutPost = mutateTraceLine(lines, postRow.lineIdx, (r) => {
      const a = r.s2cPost as string[]
      a[0] = flipLastHexByte(a[0]!)
    })
    expect(
      compareOracleWithRecording(mutPost, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: q0,
      }).firstDivergence?.frame,
    ).toBe(postRow.row.frame)
    const delPost = mutateTraceLine(lines, postRow.lineIdx, (r) => {
      ;(r.s2cPost as string[]).shift()
    })
    expect(
      compareOracleWithRecording(delPost, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: q0,
      }).firstDivergence?.frame,
    ).toBe(postRow.row.frame)

    // 4. Mutate F2 s2cPre 0x6FCEC030 join sync (0x95)
    const f2Row = parsedRows.find((r) => r.row.frame === 2)!
    const idx95 = (f2Row.row.s2cPre ?? []).findIndex((h) => h.startsWith('95'))
    expect(idx95).toBeGreaterThanOrEqual(0)
    const mutF2 = mutateTraceLine(lines, f2Row.lineIdx, (r) => {
      const a = r.s2cPre as string[]
      a[idx95] = flipLastHexByte(a[idx95]!)
    })
    const cmpF2 = compareOracleWithRecording(mutF2, bundle.d2cap, bundle.scenario.frames, {
      expectedQueue0: q0,
    })
    expect(cmpF2.joinSyncMatches).toBe(false)
    expect(strictLockstepViolations(cmpF2).length).toBeGreaterThan(0)

    // 5. Mutate t0, t4, and st unit-state fields
    const f3Row = parsedRows.find((r) => r.row.frame === 3)!
    for (const mutator of [
      (r: Record<string, unknown>) => {
        const t0 = r.t0 as number[][]
        t0[0]![3] = (t0[0]![3]! + 1) | 0
      },
      (r: Record<string, unknown>) => {
        const t4 = r.t4 as number[][]
        t4[0]![13] = (t4[0]![13]! ^ 0x10) >>> 0
      },
      (r: Record<string, unknown>) => {
        const st = r.st as unknown[]
        const entry = st[0] as unknown[]
        if (Array.isArray(entry) && typeof entry[2] === 'number') {
          entry[2] = entry[2] + 1
        } else {
          st.push([0, 1, 99])
        }
      },
    ]) {
      const mutTrace = mutateTraceLine(lines, f3Row.lineIdx, mutator)
      const probe = createUnitStateProbe(mutTrace)
      replayPlayRecording113c(bundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      expect(probe.finish()?.frame).toBe(3)
    }
  }, 60_000)

  it('rejects wrong rune order (Eth+Tal) and magic 2os armor for Stealth, and preserves items on invalid Cube recipe', async () => {
    const resolveAreaBootstrap = await getResolver()
    const tables = getDefault113cItemDataTables()
    const sockD2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-core-socket-cube.d2s')))

    // 1. Wrong order: Eth (r05) then Tal (r07) into 2os normal qui -> NOT Stealth!
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: sockD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)
      const { m, pGame } = getMemAndPlayer(adapter)
      const inv = readPlayerInventoryItems(adapter)
      const qui2os = inv.find((it) => it.code === 'qui' && (getItemFlags(m, pGame, it.unitId) & 0x800) !== 0)!
      const eth = inv.find((it) => it.code === 'r05')!
      const tal = inv.find((it) => it.code === 'r07')!
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(eth.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(eth.unitId, qui2os.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(tal.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(tal.unitId, qui2os.unitId))
      stepAndCollect(adapter, 2)

      const pQui = SUNIT_GetServerUnit113c(m, pGame, 4, qui2os.unitId) >>> 0
      expect(getItemFlags(m, pGame, qui2os.unitId) & 0x04000000).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 96, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 105, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 99, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 2, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 27, 0) | 0).toBe(15)
      expect(STATLIST_GetUnitStat113c(m, pQui, 45, 0) | 0).toBe(30)
    }

    // 2. Magic 2os armor (quality=4) with exact Tal+Eth order -> NOT Stealth!
    {
      const baseBytes = new Uint8Array(
        readFileSync(resolve(SAVES_ROOT, 'sorceress-l40-elemental.d2s')),
      )
      const builtMagic = buildPrereqSaveBytes(
        baseBytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          mapSeed: 12345,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [
            { code: 'qui', quality: 4, ilvl: 20, totalSockets: 2 },
            { code: 'r07' },
            { code: 'r05' },
          ],
        },
        tables,
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: builtMagic.bytes,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)
      const { m, pGame } = getMemAndPlayer(adapter)
      const inv = readPlayerInventoryItems(adapter)
      const magicQui = inv.find((it) => it.code === 'qui' && it.quality === 4)!
      const tal = inv.find((it) => it.code === 'r07')!
      const eth = inv.find((it) => it.code === 'r05')!
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(tal.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(tal.unitId, magicQui.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(eth.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(eth.unitId, magicQui.unitId))
      stepAndCollect(adapter, 2)

      const pQui = SUNIT_GetServerUnit113c(m, pGame, 4, magicQui.unitId) >>> 0
      expect(getItemFlags(m, pGame, magicQui.unitId) & 0x04000000).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 96, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 105, 0) | 0).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 27, 0) | 0).toBe(15)
      expect(STATLIST_GetUnitStat113c(m, pQui, 45, 0) | 0).toBe(30)
    }

    // 3. Exact 8-stat Stealth + invalid Cube recipe (2x gcv)
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: sockD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)
      const { m, pGame } = getMemAndPlayer(adapter)
      const inv = readPlayerInventoryItems(adapter)
      const qui2os = inv.find((it) => it.code === 'qui' && (getItemFlags(m, pGame, it.unitId) & 0x800) !== 0)!
      const tal = inv.find((it) => it.code === 'r07')!
      const eth = inv.find((it) => it.code === 'r05')!
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(tal.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(tal.unitId, qui2os.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(eth.unitId))
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSocketItem(eth.unitId, qui2os.unitId))
      stepAndCollect(adapter, 2)

      const pQui = SUNIT_GetServerUnit113c(m, pGame, 4, qui2os.unitId) >>> 0
      expect(getItemFlags(m, pGame, qui2os.unitId) & 0x04000000).not.toBe(0)
      expect(STATLIST_GetUnitStat113c(m, pQui, 96, 0) | 0).toBe(25)
      expect(STATLIST_GetUnitStat113c(m, pQui, 105, 0) | 0).toBe(25)
      expect(STATLIST_GetUnitStat113c(m, pQui, 99, 0) | 0).toBe(25)
      expect(STATLIST_GetUnitStat113c(m, pQui, 2, 0) | 0).toBe(6)
      expect(STATLIST_GetUnitStat113c(m, pQui, 27, 0) | 0).toBe(15)
      expect(STATLIST_GetUnitStat113c(m, pQui, 11, 0) | 0).toBe(3840)
      expect(STATLIST_GetUnitStat113c(m, pQui, 45, 0) | 0).toBe(30)
      expect(STATLIST_GetUnitStat113c(m, pQui, 35, 0) | 0).toBe(3)

      const box = inv.find((it) => it.code === 'box')!
      for (const g of inv.filter((it) => it.code === 'gcv').slice(0, 2)) {
        adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodePickupInventoryToCursor(g.unitId))
        stepAndCollect(adapter, 2)
        adapter.bridge.feedC2SPacket(
          adapter.handle.clientId,
          encodeC2sPlaceCursorInContainer(g.unitId, box.unitId),
        )
        stepAndCollect(adapter, 2)
      }
      const plr = new BotDriver(adapter).observePlayer()
      adapter.bridge.feedC2SPacket(
        adapter.handle.clientId,
        encodeUseInventoryItem(box.unitId, plr.x, plr.y),
      )
      stepAndCollect(adapter, 2)
      adapter.bridge.feedC2SPacket(
        adapter.handle.clientId,
        encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE),
      )
      stepAndCollect(adapter, 3)
      expect(
        readPlayerInventoryItems(adapter).filter(
          (it) => it.code === 'gcv' && it.invPage === C2S_INV_PAGE_CUBE,
        ),
      ).toHaveLength(2)
    }
  }, 60_000)

  it('handles corpse recovery edge cases: self/invalid click, empty corpse, full-inv partial recovery, and multiple deaths', async () => {
    const resolveAreaBootstrap = await getResolver()
    const tables = getDefault113cItemDataTables()
    const deathBase = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-core-death-corpse.d2s')))

    // 1. Alive self, invalid GUID, and empty corpse in Blood Moor
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: deathBase,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const assigned: number[] = []
      const unassigned: number[] = []
      adapter.onEvent((ev) => {
        if (ev.type === 'CorpseAssign') {
          if (ev.assign === 1) assigned.push(ev.corpseId)
          else if (ev.assign === 0) unassigned.push(ev.corpseId)
        }
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      const { m, pGame, plrId, pPlayer } = getMemAndPlayer(adapter)

      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, plrId))
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, 0xdeadbeef))
      driver.stepFrames(2)

      for (const it of readPlayerInventoryItems(adapter).filter((i) => i.isEquipped)) {
        driver.sendC2S(encodeC2sUnequipBodyLoc(it.bodyLoc))
        driver.stepFrames(2)
        const dropPkt = new Uint8Array(5)
        dropPkt[0] = 0x17
        new DataView(dropPkt.buffer).setUint32(1, it.unitId, true)
        driver.sendC2S(dropPkt)
        driver.stepFrames(2)
      }
      expect(driver.navigateToAdjacentOutdoorLevel(2)).toBe(true)
      const deathPos = driver.observePlayer()
      const pDmg = m.alloc(0x70) >>> 0
      m.fill(pDmg, 0x70, 0)
      m.setU16((pDmg + 0x04) >>> 0, 0x03)
      STATLIST_SetUnitStat113c(m, pPlayer, 0x06, 0, 0)
      SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pPlayer, pDmg)
      driver.stepFrames(25)
      driver.sendC2S(encodeResurrectPlayer())
      driver.stepFrames(5)
      const corpseId = assigned[0]!
      expect(corpseId).toBeGreaterThan(0)

      driver.walkTo(deathPos.x, deathPos.y, { arrivalRadius: 4, maxFrames: 600 })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseId))
      driver.stepFrames(15)
      expect(unassigned).toContain(corpseId)
      expect(SUNIT_GetServerUnit113c(m, pGame, 0, corpseId)).toBe(0)
    }

    // 2. Full-inventory partial recovery + multiple deaths (0 item loss)
    {
      const parsedDeath = readD2sSave113c(deathBase, tables)
      const existingInvCells = parsedDeath.items
        .filter((i) => i.location === 0 && (i.storagePage === 0 || i.storagePage === 1))
        .reduce((s, i) => s + (i.invWidth || 1) * (i.invHeight || 1), 0)
      const pots = Array.from({ length: 40 - existingInvCells - 4 }, () => ({
        code: 'hp1' as const,
      }))
      const partialSave = buildPrereqSaveBytes(
        deathBase,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          mapSeed: 12345,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'cap', quality: 2, ilvl: 1 }, ...pots],
        },
        tables,
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: partialSave.bytes,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const assigned: number[] = []
      const unassigned: number[] = []
      adapter.onEvent((ev) => {
        if (ev.type === 'CorpseAssign') {
          if (ev.assign === 1) assigned.push(ev.corpseId)
          else if (ev.assign === 0) unassigned.push(ev.corpseId)
        }
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      const beltPot = readPlayerInventoryItems(adapter).find((it) => it.isBelt)!
      const spareCap = readPlayerInventoryItems(adapter).find(
        (it) => it.isInventory && it.code === 'cap',
      )!

      expect(driver.navigateToAdjacentOutdoorLevel(2)).toBe(true)
      const deathPos = driver.observePlayer()
      const pDmg = m.alloc(0x70) >>> 0
      m.fill(pDmg, 0x70, 0)
      m.setU16((pDmg + 0x04) >>> 0, 0x03)
      STATLIST_SetUnitStat113c(m, pPlayer, 0x06, 0, 0)
      SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pPlayer, pDmg)
      driver.stepFrames(25)
      driver.sendC2S(encodeResurrectPlayer())
      driver.stepFrames(5)
      const corpse1Id = assigned[0]!

      driver.sendC2S(encodePickupInventoryToCursor(spareCap.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(spareCap.unitId, 1))
      driver.stepFrames(2)
      const rmBelt = new Uint8Array(5)
      rmBelt[0] = 0x24
      new DataView(rmBelt.buffer).setUint32(1, beltPot.unitId, true)
      driver.sendC2S(rmBelt)
      driver.stepFrames(2)
      driver.sendC2S(
        encodeC2sPlaceCursorInBuffer(
          beltPot.unitId,
          spareCap.gridX,
          spareCap.gridY,
          C2S_INV_PAGE_INVENTORY,
        ),
      )
      driver.stepFrames(2)

      driver.walkTo(deathPos.x, deathPos.y, { arrivalRadius: 4, maxFrames: 600 })
      adapter.bridge.drainUncompressedS2CPackets()
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpse1Id))
      driver.stepFrames(15)
      const partialPkts = adapter.bridge.drainUncompressedS2CPackets()
      const pCorpse1 = SUNIT_GetServerUnit113c(m, pGame, 0, corpse1Id) >>> 0
      expect(pCorpse1).toBeGreaterThan(0)
      expect(countUnitInventoryItemClassIds(m, pCorpse1)).toEqual([306]) // cap left on corpse
      expect(unassigned).not.toContain(corpse1Id)
      expect(
        partialPkts.some(
          (p) =>
            p.opcode === 0x2c &&
            new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint16(6, true) === 0x17,
        ),
      ).toBe(true)

      // Death #2 -> distinct corpse2 while corpse1 remains preserved
      const countBefore2 = assigned.length
      STATLIST_SetUnitStat113c(m, pPlayer, 0x06, 0, 0)
      SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pPlayer, pDmg)
      driver.stepFrames(25)
      driver.sendC2S(encodeResurrectPlayer())
      driver.stepFrames(5)
      const corpse2Id = assigned.slice(countBefore2).find((id) => id !== corpse1Id)!
      expect(corpse2Id).toBeGreaterThan(0)
      expect(corpse2Id).not.toBe(corpse1Id)

      for (const pot of readPlayerInventoryItems(adapter)
        .filter((it) => it.isInventory && it.code === 'hp1')
        .slice(0, 10)) {
        driver.sendC2S(encodePickupInventoryToCursor(pot.unitId))
        driver.stepFrames(1)
        const dropPkt = new Uint8Array(5)
        dropPkt[0] = 0x17
        new DataView(dropPkt.buffer).setUint32(1, pot.unitId, true)
        driver.sendC2S(dropPkt)
        driver.stepFrames(1)
      }
      driver.walkTo(deathPos.x, deathPos.y, { arrivalRadius: 4, maxFrames: 600 })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpse2Id))
      driver.stepFrames(15)
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpse1Id))
      driver.stepFrames(15)
      expect(SUNIT_GetServerUnit113c(m, pGame, 0, corpse1Id)).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 0, corpse2Id)).toBe(0)
      expect(readPlayerInventoryItems(adapter).filter((it) => it.code === 'cap')).toHaveLength(2)
      expect(readPlayerInventoryItems(adapter).filter((it) => it.isEquipped)).toHaveLength(5)
    }
  }, 60_000)

  it('verifies mercenary reload (alive & dead), melee/DoT/deferred kill paths, revive, and re-hire while alive or dead', async () => {
    const resolveAreaBootstrap = await getResolver()
    const tables = getDefault113cItemDataTables()
    const baseMercD2s = new Uint8Array(
      readFileSync(resolve(SAVES_K9, 'k9-core-merc-a5-prehired.d2s')),
    )

    // 1. Dead pre-hired merc reload -> no living merc, dead flag set, S2C 0x9B emitted
    {
      const parsed = readD2sSave113c(baseMercD2s, tables)
      const deadBytes = writeD2sSave113c(
        { ...parsed, merc: { ...parsed.merc!, dead: 1, flags: 1, isDead: true } },
        tables,
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: deadBytes,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const joinPkts = adapter.bridge.drainUncompressedS2CPackets()
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      expect(PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0).toBe(0)
      expect(getMercPetNodeFlags(m, pPlayer) & 1).toBe(1)
      expect(joinPkts.some((p) => p.opcode === 0x9b)).toBe(true)
    }

    // 2. Outdoor melee/missile kill (`SUNITDMG_ApplySideEffectsAndKill113c`)
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: baseMercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      driver.useWaypoint(1)
      driver.stepFrames(5)
      expect(driver.navigateToAdjacentOutdoorLevel(2)).toBe(true)
      driver.stepFrames(15)
      adapter.bridge.drainUncompressedS2CPackets()
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      const units = readActiveUnits(adapter)
      const mercUid = m.u32((pMerc + 0x0c) >>> 0) >>> 0
      const hostile = units.monsters.find((u) => u.unitId !== mercUid)
      const pAtt = hostile !== undefined ? (SUNIT_GetServerUnit113c(m, pGame, 1, hostile.unitId) >>> 0) : pPlayer
      const pDmg = m.alloc(0x70) >>> 0
      m.fill(pDmg, 0x70, 0)
      m.setU16((pDmg + 0x04) >>> 0, 0x03)
      SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pAtt, pMerc, pDmg)
      const pkts = stepAndCollect(adapter, 2)
      expect(pkts.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
      expect(pkts.filter((p) => p.opcode === 0x7a)).toHaveLength(1)
      expect(getMercPetNodeFlags(m, pPlayer) & 1).toBe(1)
    }

    // 3. Deferred death-delay (`STATE_UNINTERRUPTABLE` 0x36 + DoT -> `0x5C` -> `MONSTER_RefreshAiEvent113c`)
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: baseMercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      STATES_ToggleGfxStateFlag113c(m, pMerc, 0x36, 1)
      STATLIST_SetUnitStat113c(m, pMerc, 0x06, 0x100, 0)
      STATLIST_SetUnitStat113c(m, pMerc, 0x4a, -0x400, 0)
      MONSTER_Event03_RegenAndPoisonTick113c(m, pGame, pMerc)
      expect(stepAndCollect(adapter, 1).filter((p) => p.opcode === 0x9b)).toHaveLength(0)
      MONSTER_RefreshAiEvent113c(m, pMerc, 0)
      const afterClear = stepAndCollect(adapter, 1)
      expect(afterClear.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
      expect(afterClear.filter((p) => p.opcode === 0x7a)).toHaveLength(1)
      expect(getMercPetNodeFlags(m, pPlayer) & 1).toBe(1)
    }

    // 4. Direct deferred kill helper (`SUNITDMG_ExecuteDeferredDeathDelayKill113c(..., 0)`)
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: baseMercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      SUNITDMG_ExecuteDeferredDeathDelayKill113c(m, pGame, pMerc, 0)
      const pkts = stepAndCollect(adapter, 2)
      expect(pkts.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
      expect(pkts.filter((p) => p.opcode === 0x7a)).toHaveLength(1)
    }

    // 5. DoT kill -> Revive at Kashya (`C2S 0x62`) -> Re-hire while alive -> DoT kill -> Re-hire while dead
    {
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: baseMercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      driver.useWaypoint(1)
      driver.stepFrames(5)
      adapter.bridge.drainUncompressedS2CPackets()
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      STATLIST_SetUnitStat113c(m, pMerc, 0x06, 0x100, 0)
      STATLIST_SetUnitStat113c(m, pMerc, 0x4a, -0x400, 0)
      MONSTER_Event03_RegenAndPoisonTick113c(m, pGame, pMerc)
      const dotPkts = stepAndCollect(adapter, 2)
      expect(dotPkts.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
      expect(dotPkts.filter((p) => p.opcode === 0x7a)).toHaveLength(1)

      expect(driver.talkToNpc(150, { closeAfter: false })).toBe(true)
      const kashya = readActiveUnits(adapter).npcs.find((u) => u.classId === 150)!
      adapter.bridge.drainUncompressedS2CPackets()
      driver.sendC2S(encodeMercRevive(kashya.unitId))
      driver.stepFrames(5)
      const revPkts = adapter.bridge.drainUncompressedS2CPackets()
      expect(revPkts.some((p) => p.opcode === 0x9b && p.bytes[1] === 0xff && p.bytes[2] === 0xff)).toBe(true)
      expect(revPkts.some((p) => p.opcode === 0x81)).toBe(true)
      const revived = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      expect(revived).toBeGreaterThan(0)

      const hireNames: number[] = []
      adapter.onEvent((ev) => {
        if (ev.type === 'Merc' && ev.kind === 'hireList' && ev.nameId !== undefined) {
          hireNames.push(ev.nameId)
        }
      })
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, kashya.unitId))
      driver.stepFrames(5)
      const prevId = m.u32((revived + 0x0c) >>> 0) >>> 0
      driver.sendC2S(encodeHireMercenary(kashya.unitId, hireNames[0]!))
      driver.stepFrames(5)
      const replaced = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0
      expect(replaced).toBeGreaterThan(0)
      expect(m.u32((replaced + 0x0c) >>> 0) >>> 0).not.toBe(prevId)

      STATLIST_SetUnitStat113c(m, replaced, 0x06, 0x100, 0)
      STATLIST_SetUnitStat113c(m, replaced, 0x4a, -0x400, 0)
      MONSTER_Event03_RegenAndPoisonTick113c(m, pGame, replaced)
      driver.stepFrames(3)
      hireNames.length = 0
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, kashya.unitId))
      driver.stepFrames(5)
      driver.sendC2S(encodeHireMercenary(kashya.unitId, hireNames[0]!))
      driver.stepFrames(5)
      expect(PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer, 7, 0, pGame) >>> 0).toBeGreaterThan(0)
      expect(getMercPetNodeFlags(m, pPlayer) & 1).toBe(0)
    }
  }, 60_000)

  it('preserves /players command, hover overwrite/expiry, silent hotkey save/reload, and 0-gold economy rejections', async () => {
    const resolveAreaBootstrap = await getResolver()
    const tables = getDefault113cItemDataTables()

    // 1. /players, hover overwrite + expiry, hotkey persistence, invalid drop gold
    {
      const statsD2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-core-stats-misc.d2s')))
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: statsD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      stepAndCollect(adapter, 2)

      // #2243: D2Game:0x6FCEDBB0 never intercepts raw C2S 0x15 `/players`; D2Client calls
      // D2Game.#10049 (`setPlayersX`) directly and echoes `"players set to %d"` as ordinary 0x26.
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeChatMessage('/players 8'))
      const p8Pkts = stepAndCollect(adapter, 2)
      expect(adapter.bridge.getPlayersX()).toBe(1)
      expect(p8Pkts.some((p) => p.opcode === 0x26 && p.bytes[1] === 0x01)).toBe(true)
      expect(adapter.bridge.setPlayersX(8)).toBe(8)
      expect(adapter.bridge.getPlayersX()).toBe(8)
      expect(adapter.bridge.setPlayersX(9)).toBe(8)
      expect(adapter.bridge.getPlayersX()).toBe(8)
      expect(adapter.bridge.setPlayersX(1)).toBe(1)
      expect(adapter.bridge.getPlayersX()).toBe(1)

      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeOverheadChat('first'))
      expect(stepAndCollect(adapter, 2).some((p) => p.opcode === 0x26 && p.bytes[1] === 0x05)).toBe(true)
      expect(stepAndCollect(adapter, 80).some((p) => p.opcode === 0x76)).toBe(false)
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeOverheadChat('second'))
      expect(stepAndCollect(adapter, 2).some((p) => p.opcode === 0x26 && p.bytes[1] === 0x05)).toBe(true)
      let saw76 = false
      for (let f = 0; f < 200; f++) {
        if (stepAndCollect(adapter, 1).some((p) => p.opcode === 0x76)) {
          saw76 = true
          break
        }
      }
      expect(saw76).toBe(true)

      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSetSkillHotkey(0, 'right', 36))
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSetSkillHotkey(1, 'left', 38))
      expect(stepAndCollect(adapter, 2).some((p) => p.opcode === 0x7b)).toBe(false)
      const reloaded = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: adapter.exportD2s(),
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const hk7b = reloaded.bridge.drainUncompressedS2CPackets().filter((p) => p.opcode === 0x7b)
      expect(
        new DataView(
          hk7b.find((p) => p.bytes[1] === 0)!.bytes.buffer,
          hk7b.find((p) => p.bytes[1] === 0)!.bytes.byteOffset,
        ).getUint16(2, true),
      ).toBe(36)
      expect(
        new DataView(
          hk7b.find((p) => p.bytes[1] === 1)!.bytes.buffer,
          hk7b.find((p) => p.bytes[1] === 1)!.bytes.byteOffset,
        ).getUint16(2, true),
      ).toBe(0x8000 | 38)

      const { m, pPlayer, plrId } = getMemAndPlayer(adapter)
      const goldBefore = STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) >>> 0
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeDropPlayerGold(plrId, 0))
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeDropPlayerGold(plrId, goldBefore + 1))
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeDropPlayerGold(plrId, 0xffffffff))
      stepAndCollect(adapter, 3)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) >>> 0).toBe(goldBefore)
    }

    // 2. Repair single + repair-all & Gamble buy with 0 gold -> rejected, 0 underflow
    {
      const econD2s = new Uint8Array(
        readFileSync(resolve(SAVES_K9, 'k9-core-economy-belt-gold.d2s')),
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: econD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      const { m, pGame, pPlayer } = getMemAndPlayer(adapter)
      STATLIST_SetUnitStat113c(m, pPlayer, 14, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 15, 0, 0)

      const dmgQui = readPlayerInventoryItems(adapter).find((it) => it.code === 'qui')!
      const pQui = SUNIT_GetServerUnit113c(m, pGame, 4, dmgQui.unitId) >>> 0
      const durBefore = STATLIST_GetUnitStat113c(m, pQui, 72, 0) | 0
      expect(durBefore).toBeLessThan(STATLIST_GetUnitStat113c(m, pQui, 73, 0) | 0)

      expect(driver.talkToNpc(154, { closeAfter: false })).toBe(true)
      const charsi = readActiveUnits(adapter).npcs.find((u) => u.classId === 154)!
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, charsi.unitId))
      driver.stepFrames(3)
      driver.sendC2S(encodeNpcRepairItem(charsi.unitId, dmgQui.unitId, 0, 1))
      driver.stepFrames(3)
      driver.sendC2S(encodeNpcRepairAll(charsi.unitId))
      driver.stepFrames(3)
      driver.sendC2S(encodeNpcCancel(charsi.unitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(3)
      expect(STATLIST_GetUnitStat113c(m, pQui, 72, 0) | 0).toBe(durBefore)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) >>> 0).toBe(0)
    }

    // 3. Gamble buy with 0 gold -> rejected, item not granted, 0 underflow
    {
      const econD2s = new Uint8Array(
        readFileSync(resolve(SAVES_K9, 'k9-core-economy-belt-gold.d2s')),
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: econD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      const { m, pPlayer } = getMemAndPlayer(adapter)
      STATLIST_SetUnitStat113c(m, pPlayer, 14, 0, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 15, 0, 0)

      const invBefore = readPlayerInventoryItems(adapter).length
      const gambleItems: number[] = []
      adapter.onEvent((ev) => {
        if (ev.type === 'ItemEvent' && ev.action === 0x0b) gambleItems.push(ev.itemId)
      })
      expect(driver.talkToNpc(147, { closeAfter: false, maxFrames: 600 })).toBe(true)
      const gheed = readActiveUnits(adapter).npcs.find((u) => u.classId === 147)!
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_GAMBLE, gheed.unitId))
      driver.stepFrames(5)
      expect(gambleItems.length).toBeGreaterThan(0)
      driver.sendC2S(encodeNpcBuyItem(gheed.unitId, gambleItems[0]!, { gamble: true, cost: 0 }))
      driver.stepFrames(3)
      expect(readPlayerInventoryItems(adapter).length).toBe(invBefore)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) >>> 0).toBe(0)
    }
  }, 60_000)
})
