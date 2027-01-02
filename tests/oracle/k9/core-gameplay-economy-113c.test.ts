/**
 * `#2101` (`[K9-7]`): Comprehensive behavioral, protocol, save-integrity, encoder, and kernel
 * regression suite for Single-Player Core Gameplay & Economy C2S/S2C Play Recordings.
 *
 * Verifies:
 * 1. All 7 `K9-CORE` manifest entries (`group: 'K9-CORE'`, `issue: 2101`, `outcome: 'zero-divergence'`),
 *    active `#2098` OOF headers (`s2cOutOfFrame: true`), and deterministic gzip headers (`flg=0x00, mtime=0`).
 * 2. All 7 real-DLL write-back prerequisite `.d2s` saves in `tests/fixtures/oracle/saves/k9/`
 *    against `k9-core-prereq-specs.json` (checksum, non-zero timestamp, no cursor item, `Oracle`,
 *    and `assertSaveMatchesSpecPostWriteback` including `mercItems`).
 * 3. Non-vacuous wire (`in[]`, `s2cPre`/`s2c`/`s2cPost`) and unit-state (`t0`/`t1`/`t4`) proofs
 *    for death/corpse recovery, all 4 Act mercenary lifecycles + `#2091` pre-hired reload,
 *    Stealth runeword + socketing + scroll-to-tome + identify + all 5 non-quest Cube recipes,
 *    belt/stack/swap/repair/gamble/stash/gold economy, and stats/walk/Shift-cast/chat/misc ops.
 * 4. Pure C2S encoders (`tools/oracle/bot/c2s-encoders.ts`) wire sizes against `D2Net:0x6FBFABD8`.
 * 5. Live Functional C2S coverage `>= 65 / 82` (`79 / 80` SP, `81 / 82` combined after `#2107` MP `0x5D`/`0x5E`) and Observable F3+ S2C coverage.
 * 6. Direct live-kernel regression checks for `#2101` Fixes #1 through #8 (Frame-2 pre-hired merc
 *    `S2C 0x81`, `C2S 0x13` corpse recovery, single-fire `PETS_OnPetOrMercKilled_6FCB8120` across
 *    melee/DoT/`pAttacker=0`/`bSuppressS2c`/deferred death-delay, silent `C2S 0x51`, authentic `C2S 0x15`
 *    sender level, `C2S 0x14` hover + `S2C 0x76`, `ROOM_RefreshUnitsAndLoadSaved` corpse reactivation,
 *    merc level-up LIFO flush order `0x69` before `0x9E/0x9F + 0x2C`, and `ITEMS_ApplyItemDurabilityLoss`
 *    already-broken armor `0x3E(0x48,0)` + `0x3E(0x46,0)` fall-through).
 */

import { existsSync, readFileSync } from 'node:fs'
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
import { D2NET_C2S_PACKET_SIZES_6FBFABD8_113C } from '../../../src/server/game/c2s-packet-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { MONSTER_Event03_RegenAndPoisonTick113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import { ITEMS_ApplyItemDurabilityLoss_6FC32EE0_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  SUNITDMG_ApplySideEffectsAndKill113c,
  SUNITDMG_DistributeExperience113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PETS_GetFirstPetUnitByType_6FCB6A40_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import { MONSTER_RefreshAiEvent113c } from '../../../src/server/game/timer-wheel.ts'
import type { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
} from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_PLAYER,
  encodeInteractWithEntity,
  readPlayerInventoryItems,
} from '../../../tools/oracle/bot/index.ts'
import {
  C2S_MERC_BODY_LOC_AUTO,
  C2S_MERC_BODY_LOC_HEAD,
  C2S_NPC_MENU_GAMBLE,
  C2S_NPC_MENU_HIRE,
  C2S_TRADE_BUTTON_DEPOSIT_GOLD,
  C2S_TRADE_BUTTON_WITHDRAW_GOLD,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  encodeAddStatPoint,
  encodeC2sTradeButtonGold,
  encodeChatMessage,
  encodeClearGfxState0C,
  encodeClearNpcIntroFlag,
  encodeDropPlayerGold,
  encodeEquipTwoHandOrDual,
  encodeHireMercenary,
  encodeIdentifyGambledItem,
  encodeIdentifyItem,
  encodeIdentifyOrUseCursorItem,
  encodeInsertScrollIntoTome,
  encodeMarkQuestIntroSeen,
  encodeMercItemAction,
  encodeMercMoveToCoord,
  encodeMercMoveToUnit,
  encodeMercRevive,
  encodeMergeStackableItems,
  encodeNoop1Byte,
  encodeNpcBuyItem,
  encodeNpcMenuRequest,
  encodeNpcRepairAll,
  encodeNpcRepairItem,
  encodeOverheadChat,
  encodePlaceCursorItemIntoBelt,
  encodePlayVoicePhrase,
  encodeRemoveBeltItemToCursor,
  encodeRepeatShiftLeftSkillOnUnit,
  encodeRepeatShiftRightSkillOnUnit,
  encodeRequestUnitRefresh,
  encodeResurrectPlayer,
  encodeSetSkillHotkey,
  encodeShiftLeftSkillOnUnit,
  encodeShiftMoveInventoryItemToBelt,
  encodeShiftRightSkillOnUnit,
  encodeSocketItem,
  encodeSwapCursorItemWithBeltItem,
  encodeSwapCursorWithContainerItem,
  encodeSwapTwoHandedOrDualWeapon,
  encodeSyncObjectCollision,
  encodeTurnOffRunToWalk,
  encodeTurnOnWalkToRun,
  encodeUnstackItem,
  encodeUseQuestScrollItem,
  encodeWalkToLocation,
  encodeWalkToUnit,
} from '../../../tools/oracle/bot/c2s-encoders.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import { extractAct1CatalogData } from '../../../tools/oracle/extract-act1-catalog-data.ts'
import { readPlayRecordingManifest } from '../../../tools/oracle/play-recording-manifest.ts'
import { computeParityMetrics } from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const K9_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-prereq-specs.json')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

const K9_CORE_RECORDINGS = [
  'k9-core-death-corpse',
  'k9-core-merc-a2-lifecycle',
  'k9-core-merc-a1-a3-hire',
  'k9-core-merc-a5-and-reload',
  'k9-core-socket-runeword-cube',
  'k9-core-economy-belt-gold',
  'k9-core-stats-walk-shift-misc',
] as const

interface OracleRow {
  readonly frame: number
  readonly t0?: readonly (readonly number[])[]
  readonly t1?: readonly (readonly number[])[]
  readonly t3?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
  readonly st?: readonly (readonly number[])[]
  readonly in?: readonly (readonly [number, string])[]
  readonly s2cPre?: readonly string[]
  readonly s2c?: readonly string[]
  readonly s2cPost?: readonly string[]
}

function rowAllS2c(row: OracleRow): readonly string[] {
  return [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]
}

function readPlayerStats(header: Record<string, unknown>, t0Row: readonly number[]): Map<number, number> {
  const statIds = (header.statIds as readonly number[] | undefined) ?? []
  const out = new Map<number, number>()
  for (let i = 0; i < statIds.length && 8 + i < t0Row.length; i++) {
    out.set(statIds[i]!, t0Row[8 + i]!)
  }
  return out
}

function loadK9CoreTrace(name: string): {
  readonly rawGz: Buffer
  readonly header: Record<string, unknown>
  readonly rows: readonly OracleRow[]
  readonly acceptedC2s: ReadonlySet<number>
  readonly observedS2c: ReadonlySet<number>
} {
  const gzPath = resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`)
  const rawGz = readFileSync(gzPath)
  const text = gunzipSync(rawGz).toString('utf8')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  const header = JSON.parse(lines[0]!) as Record<string, unknown>
  const rows: OracleRow[] = []
  const acceptedC2s = new Set<number>()
  const observedS2c = new Set<number>()
  for (let i = 1; i < lines.length; i++) {
    const row = JSON.parse(lines[i]!) as OracleRow
    rows.push(row)
    if (row.frame < 3) continue
    for (const [rc, hex] of row.in ?? []) {
      if (rc === 0 && hex.length >= 2) {
        acceptedC2s.add(Number.parseInt(hex.slice(0, 2), 16))
      }
    }
    for (const hex of [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]) {
      if (hex.length >= 2) {
        observedS2c.add(Number.parseInt(hex.slice(0, 2), 16))
      }
    }
  }
  return { rawGz, header, rows, acceptedC2s, observedS2c }
}

function readItemStatPairs(t4Row: readonly number[]): Map<number, number> {
  const out = new Map<number, number>()
  for (let i = 30; i + 2 < t4Row.length; i += 3) {
    out.set(t4Row[i]!, t4Row[i + 2]!)
  }
  return out
}

describe('[#2101] K9-7 Single-Player Core Gameplay & Economy Play Recordings', () => {
  it('registers all 7 K9-CORE recordings at zero-divergence with OOF headers and clean gzip headers', () => {
    const manifest = readPlayRecordingManifest(BOT_DIR)
    const byName = new Map(manifest.recordings.map((r) => [r.name, r]))

    for (const name of K9_CORE_RECORDINGS) {
      const rec = byName.get(name)
      expect(rec, `missing manifest entry ${name}`).toBeDefined()
      expect(rec!.group).toBe('K9-CORE')
      expect(rec!.issue).toBe(2101)
      expect(rec!.outcome).toBe('zero-divergence')
      expect(rec!.dllFirstDivergence).toBeNull()
      expect(rec!.dllFirstStateDivergence).toBeNull()
      expect(rec!.dllFramesCompared).toBeGreaterThan(0)
      expect(rec!.dllMatchingFrames).toBe(rec!.dllFramesCompared)

      const { rawGz, header } = loadK9CoreTrace(name)
      expect(header.s2cOutOfFrame, `${name}: s2cOutOfFrame must be true`).toBe(true)
      // Deterministic gzip header contract: FLG === 0x00 and MTIME === 0
      expect(rawGz[0]).toBe(0x1f)
      expect(rawGz[1]).toBe(0x8b)
      expect(rawGz[3], `${name}: gzip FLG must be 0x00`).toBe(0x00)
      expect(rawGz.readUInt32LE(4), `${name}: gzip MTIME must be 0`).toBe(0)
    }
  })

  it('commits all 7 real-DLL write-back K9-CORE prerequisite saves matching k9-core-prereq-specs.json', () => {
    const tables = getDefault113cItemDataTables()
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K9_SPECS_PATH, 'utf8')))
    expect(specs).toHaveLength(7)

    for (const spec of specs) {
      const fullPath = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(fullPath), `missing save ${spec.outPath}`).toBe(true)
      const raw = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(raw), `${spec.outPath}: valid checksum`).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      expect(parsed.name).toBe('Oracle')
      expect(parsed.timestamp, `${spec.outPath}: real-DLL non-zero timestamp`).toBeGreaterThan(0)
      expect(
        parsed.items.some((it) => it.location === 4),
        `${spec.outPath}: no cursor item`,
      ).toBe(false)

      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)
      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) expectedQuestWordsNormalized[w] = 0
      for (const [k, v] of Object.entries(spec.questWords)) {
        const wIdx = Number(k)
        expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(v))
      }

      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })
    }
  })

  it('verifies non-vacuous wire and unit-state effects across all 7 K9-CORE recordings', () => {
    // 1. k9-core-death-corpse: death (PLRMODE_DEAD=17) -> C2S 0x41 respawn -> walk back -> C2S 0x13 5-item recovery
    {
      const tr = loadK9CoreTrace('k9-core-death-corpse')
      expect(tr.acceptedC2s.has(0x41)).toBe(true)
      expect(tr.acceptedC2s.has(0x13)).toBe(true)
      expect(tr.observedS2c.has(0x74)).toBe(true) // Corpse assign
      expect(tr.observedS2c.has(0x8e)).toBe(true) // Corpse visible
      expect(tr.rows.some((r) => (r.t0 ?? []).some((u) => u[2] === 17))).toBe(true) // PLRMODE_DEAD
      // Non-vacuous corpse-recovery proof on the exact C2S 0x13 frame & final state:
      const lootFrame = tr.rows.find(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('13')),
      )
      expect(lootFrame, 'expected accepted C2S 0x13 corpse-loot frame').toBeDefined()
      const lootS2c = rowAllS2c(lootFrame!)
      expect(lootS2c.some((h) => h.startsWith('8e00'))).toBe(true) // S2C 0x8E corpse unassign/clear
      expect(lootS2c.some((h) => h.startsWith('0a00'))).toBe(true) // S2C 0x0A remove corpse unit
      expect(lootS2c.filter((h) => h.startsWith('9d06'))).toHaveLength(5) // 5x S2C 0x9D re-equip
      const lastRow = tr.rows[tr.rows.length - 1]!
      expect(lastRow.t0 ?? []).toHaveLength(1) // only the living player remains (zero PLRMODE_DEAD corpse!)
      expect((lastRow.t0 ?? []).some((u) => u[2] === 17)).toBe(false)
      const lastEquipped = (lastRow.t4 ?? []).filter((it) => it[2] === 1)
      expect(lastEquipped.map((it) => it[26]).sort((a, b) => a - b)).toEqual([1, 4, 8, 9, 10])
    }

    // 2. k9-core-merc-a2-lifecycle: A2 hire (338), 0x61 equip/swap/unequip (9C/9D), real Prayer aura (34)
    //    on BOTH merc & player, combat XP (0xA1) + real Lv2->Lv3 level-up (0x9E stat 12 + 0x27 + LIFO 0x69
    //    before 0x9E), 0x26 shift-heal (STATE_HEALTHPOT=100), 0x46/0x47 move, death (0x9B), Greiz 0x62 revive
    {
      const tr = loadK9CoreTrace('k9-core-merc-a2-lifecycle')
      for (const op of [0x38, 0x36, 0x61, 0x26, 0x46, 0x47, 0x62]) {
        expect(tr.acceptedC2s.has(op), `merc-a2 missing C2S 0x${op.toString(16)}`).toBe(true)
      }
      expect(tr.observedS2c.has(0x81)).toBe(true)
      expect(tr.observedS2c.has(0x9b)).toBe(true)
      expect(tr.observedS2c.has(0xa1)).toBe(true)
      expect(tr.rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 338))).toBe(true)

      // Real C2S 0x61 equip/swap/unequip wire proof (S2C 0x9C + 0x9D on 0x61 frames)
      const mercEquipFrames = tr.rows.filter(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('61')),
      )
      expect(mercEquipFrames.length).toBeGreaterThanOrEqual(7)
      expect(mercEquipFrames.some((r) => rowAllS2c(r).some((h) => h.startsWith('9d06')))).toBe(true)
      expect(mercEquipFrames.some((r) => rowAllS2c(r).some((h) => h.startsWith('9c12')))).toBe(true)

      // Real C2S 0x26 shift-heal merc -> STATE_HEALTHPOT (100) on merc in both S2C 0xA8 and `st`
      expect(
        tr.rows.some((r) => (r.st ?? []).some((e) => e[0] === 1 && e[1] === 21 && e.slice(2).includes(100))),
      ).toBe(true)

      // Real Act 2 aura activation (`34` Prayer / `37` Defiance / `40` Blessed Aim) on BOTH merc & player!
      const A2_AURA_STATES = new Set([34, 37, 40])
      expect(
        tr.rows.some((r) =>
          (r.st ?? []).some((e) => e[0] === 1 && e[1] === 21 && e.slice(2).some((s) => A2_AURA_STATES.has(s))),
        ),
        'Act 2 merc must activate its aura state (34/37/40) on itself in `st`',
      ).toBe(true)
      expect(
        tr.rows.some((r) =>
          (r.st ?? []).some((e) => e[0] === 0 && e[1] === 1 && e.slice(2).some((s) => A2_AURA_STATES.has(s))),
        ),
        'Act 2 merc aura state (34/37/40) must propagate to player in `st`',
      ).toBe(true)
      const f3S2c = tr.rows.filter((r) => r.frame >= 3).flatMap(rowAllS2c)
      const hasA8AuraFor = (uType: number, uId: number): boolean =>
        f3S2c.some((h) => {
          if (!h.startsWith('a8') || h.length < 16) return false
          const ut = Number.parseInt(h.slice(2, 4), 16)
          const uid =
            (Number.parseInt(h.slice(4, 6), 16) |
              (Number.parseInt(h.slice(6, 8), 16) << 8) |
              (Number.parseInt(h.slice(8, 10), 16) << 16) |
              (Number.parseInt(h.slice(10, 12), 16) << 24)) >>>
            0
          const st = Number.parseInt(h.slice(14, 16), 16)
          return ut === uType && uid === uId && A2_AURA_STATES.has(st)
        })
      expect(hasA8AuraFor(1, 21), 'S2C 0xA8 aura packet on merc').toBe(true)
      expect(hasA8AuraFor(0, 1), 'S2C 0xA8 aura packet on player').toBe(true)

      // Real combat merc level-up (`stat 12` increments `2 -> 3` via S2C 0x9E + S2C 0x27 notify + S2C 0xA1 XP)
      const mercLevels = f3S2c
        .filter((h) => h.startsWith('9e0c15000000') && h.length === 14)
        .map((h) => Number.parseInt(h.slice(12, 14), 16))
      expect(mercLevels.length).toBeGreaterThanOrEqual(2)
      expect(Math.min(...mercLevels)).toBe(2)
      expect(Math.max(...mercLevels)).toBeGreaterThan(Math.min(...mercLevels))
      expect(f3S2c.some((h) => h.startsWith('270115000000010003007c0d'))).toBe(true) // 0x6FC68BA0 level-up 0x27
      // Fix #7 verification on level-up frame: killed monster S2C 0x69 flushes BEFORE leveling merc's S2C 0x9E
      const lvlUpRow = tr.rows.find(
        (r) => r.frame >= 3 && rowAllS2c(r).some((h) => h === '9e0c1500000003') && rowAllS2c(r).some((h) => h.startsWith('a1')),
      )
      expect(lvlUpRow, 'combat merc level-up frame must exist').toBeDefined()
      const lvlUpS2c = rowAllS2c(lvlUpRow!)
      const idx69 = lvlUpS2c.findIndex((h) => h.startsWith('69'))
      const idx9e = lvlUpS2c.findIndex((h) => h === '9e0c1500000003')
      expect(idx69).toBeGreaterThanOrEqual(0)
      expect(idx69).toBeLessThan(idx9e)

      // First 0x9B has non-zero revive cost (death); second 0x9B has 0xFFFF sentinel (revived!)
      const s2c9bPkts = f3S2c.filter((h) => h.startsWith('9b'))
      expect(s2c9bPkts.some((h) => !h.startsWith('9bffff'))).toBe(true)
      expect(s2c9bPkts.some((h) => h.startsWith('9bffff'))).toBe(true)
    }

    // 3. k9-core-merc-a1-a3-hire: Act 1 Rogue (271) & Act 3 Iron Wolf (359) hired via C2S 0x36
    {
      const tr = loadK9CoreTrace('k9-core-merc-a1-a3-hire')
      expect(tr.acceptedC2s.has(0x36)).toBe(true)
      expect(tr.observedS2c.has(0x81)).toBe(true)
      expect(tr.rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 271))).toBe(true)
      expect(tr.rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 359))).toBe(true)
    }

    // 4. k9-core-merc-a5-and-reload: pre-hired equipped Rogue (271) reload (`#2091` F2 `0x9E..0xA0`/`0x81`)
    //    followed by Act 5 Barbarian (561) hire at Qual-Kehk
    {
      const tr = loadK9CoreTrace('k9-core-merc-a5-and-reload')
      expect(tr.acceptedC2s.has(0x36)).toBe(true)
      expect(tr.acceptedC2s.has(0x61)).toBe(true)
      const f2 = tr.rows.find((r) => r.frame === 2)!
      const f2All = [...(f2.s2cPre ?? []), ...(f2.s2c ?? [])]
      expect(f2All.some((h) => h.startsWith('81'))).toBe(true)
      expect(f2All.some((h) => h.startsWith('9e'))).toBe(true)
      expect(f2All.some((h) => h.startsWith('9f'))).toBe(true)
      expect(f2All.some((h) => h.startsWith('a0'))).toBe(true)
      expect(tr.rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 271))).toBe(true)
      expect(tr.rows.some((r) => (r.t1 ?? []).some((m) => m[1] === 561))).toBe(true)
    }

    // 5. k9-core-socket-runeword-cube: Stealth runeword (`qui` + Tal/Eth), gem socket, scroll-to-tome,
    //    identify (`0x4C`/`0x27`), and all 5 non-quest Cube recipes (`0x4F 0x18`)
    {
      const tr = loadK9CoreTrace('k9-core-socket-runeword-cube')
      for (const op of [0x27, 0x28, 0x29, 0x2a, 0x4c, 0x4f]) {
        expect(tr.acceptedC2s.has(op), `socket-cube missing C2S 0x${op.toString(16)}`).toBe(true)
      }
      const lastT4 = tr.rows[tr.rows.length - 1]!.t4 ?? []
      // Stealth runeword (`qui` cls=313, ITEMFLAG_RUNEWORD=0x04000000, +25% FRW/FHR/FCR, +6 dex)
      const stealth = lastT4.find((it) => it[1] === 313 && (it[13]! & 0x04000000) !== 0)
      expect(stealth, 'Stealth runeword qui must exist in final t4').toBeDefined()
      const stealthStats = readItemStatPairs(stealth!)
      expect(stealthStats.get(96)).toBe(25) // +25% FRW
      expect(stealthStats.get(99)).toBe(25) // +25% FHR
      expect(stealthStats.get(105)).toBe(25) // +25% FCR
      expect(stealthStats.get(2)).toBe(6) // +6 Dex
      expect(stealthStats.get(194)).toBe(2) // 2 sockets
      // Gem upgrade (Flawed Amethyst cls=558)
      expect(lastT4.some((it) => it[1] === 558)).toBe(true)
      // Rune upgrade (Eld Rune cls=611)
      expect(lastT4.some((it) => it[1] === 611)).toBe(true)
      // Caster Crafted Amulet (amu cls=520, quality=8, +FCR & mana regen)
      const craftAmu = lastT4.find((it) => it[1] === 520 && it[11] === 8)
      expect(craftAmu, 'Crafted Caster amulet must exist').toBeDefined()
      expect(readItemStatPairs(craftAmu!).get(105)).toBeGreaterThanOrEqual(5)
      // Cube-socketed armor + gem socketed (qui cls=313, non-runeword, socketed, +10 life from gcr)
      const cubeSockQui = lastT4.find(
        (it) => it[1] === 313 && (it[13]! & 0x04000000) === 0 && (it[13]! & 0x800) !== 0,
      )
      expect(cubeSockQui, 'Cube-socketed + gem-socketed qui must exist').toBeDefined()
      expect(readItemStatPairs(cubeSockQui!).get(7)).toBe(2560) // +10 life (10 << 8)
      // Cube rejuv potion (`rvs` cls=515)
      expect(lastT4.some((it) => it[1] === 515)).toBe(true)
      // Identified magic ring (`rin` cls=522, quality=4, IDENTIFIED=0x10)
      expect(lastT4.some((it) => it[1] === 522 && it[11] === 4 && (it[13]! & 0x10) !== 0)).toBe(
        true,
      )
    }

    // 6. k9-core-economy-belt-gold: belt (`0x23/0x24/0x25/0x63`), stack merge (`0x21`), swaps
    //    (`0x1B/0x1E/0x1F`), repair (`0x35`), gamble (`0x38(2)/0x32/0x37`), stash (`0x4F`), gold (`0x50/0x16`)
    {
      const tr = loadK9CoreTrace('k9-core-economy-belt-gold')
      for (const op of [
        0x16, 0x18, 0x19, 0x1b, 0x1e, 0x1f, 0x21, 0x23, 0x24, 0x25, 0x32, 0x35, 0x37, 0x38, 0x4f,
        0x50, 0x63,
      ]) {
        expect(tr.acceptedC2s.has(op), `economy-belt-gold missing C2S 0x${op.toString(16)}`).toBe(
          true,
        )
      }
      expect(tr.observedS2c.has(0x1f)).toBe(true) // OOF gold dword update
      expect(tr.observedS2c.has(0x77)).toBe(true) // UI action (stash / trade)

      const f3Row = tr.rows.find((r) => r.frame === 3)!
      const lastRow = tr.rows[tr.rows.length - 1]!
      // Charsi repair single (`qui` uid=7: 4->12) + repair-all (`lbl` uid=14 bodyLoc=8: 10->12) + 2x S2C 0x2A
      const quiBefore = (f3Row.t4 ?? []).find((it) => it[0] === 7 && it[1] === 313)!
      const quiAfter = (lastRow.t4 ?? []).find((it) => it[0] === 7 && it[1] === 313)!
      expect(readItemStatPairs(quiBefore).get(72)).toBe(4)
      expect(readItemStatPairs(quiAfter).get(72)).toBe(12)
      const lblBefore = (f3Row.t4 ?? []).find((it) => it[0] === 14 && it[1] === 344 && it[26] === 8)!
      const lblAfter = (lastRow.t4 ?? []).find((it) => it[0] === 14 && it[1] === 344 && it[26] === 8)!
      expect(readItemStatPairs(lblBefore).get(72)).toBe(10)
      expect(readItemStatPairs(lblAfter).get(72)).toBe(12)
      const repairFrames = tr.rows.filter(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('35')),
      )
      expect(repairFrames).toHaveLength(2)
      expect(repairFrames.every((r) => rowAllS2c(r).some((h) => h.startsWith('2a')))).toBe(true)

      // Gheed gamble buy (-50,000 gold) + C2S 0x37 IDENTIFIED flag flip (0x0 -> 0x10)
      const gambleFrameIdx = tr.rows.findIndex(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('32')),
      )
      expect(gambleFrameIdx).toBeGreaterThan(0)
      const goldBeforeGamble = readPlayerStats(tr.header, tr.rows[gambleFrameIdx - 1]!.t0![0]!).get(14)!
      const goldAfterGamble = readPlayerStats(tr.header, tr.rows[gambleFrameIdx]!.t0![0]!).get(14)!
      expect(goldBeforeGamble - goldAfterGamble).toBe(50_000)
      const idGambleIdx = tr.rows.findIndex(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('37')),
      )
      expect(idGambleIdx).toBeGreaterThan(gambleFrameIdx)
      const gambledUid = Number.parseInt(
        tr.rows[idGambleIdx]!.in!.find(([rc, h]) => rc === 0 && h.startsWith('37'))![1].slice(2, 4),
        16,
      )
      const gambledBefore = (tr.rows[idGambleIdx - 1]!.t4 ?? []).find((it) => it[0] === gambledUid)!
      const gambledAfter = (tr.rows[idGambleIdx]!.t4 ?? []).find((it) => it[0] === gambledUid)!
      expect(gambledBefore[13]! & 0x10).toBe(0)
      expect(gambledAfter[13]! & 0x10).toBe(0x10)

      // C2S 0x21 javelin stack merge (10 + 10 -> 20)
      const javBefore = (f3Row.t4 ?? []).filter((it) => it[1] === 47)
      expect(javBefore.map((it) => readItemStatPairs(it).get(70))).toEqual([10, 10])
      const mergedJav = (lastRow.t4 ?? []).find((it) => it[0] === 11 && it[1] === 47)!
      expect(readItemStatPairs(mergedJav).get(70)).toBe(20)
      expect((lastRow.t4 ?? []).some((it) => it[0] === 10)).toBe(false)

      // Belt rvl (`cls=516`): moves from inventory (mode=0) to belt (mode=2)
      expect((f3Row.t4 ?? []).some((it) => it[0] === 13 && it[1] === 516 && it[2] === 0)).toBe(true)
      expect((lastRow.t4 ?? []).some((it) => it[0] === 13 && it[1] === 516 && it[2] === 2)).toBe(true)

      // Stash gold (`C2S 0x4F 0x14/0x13`: 0 -> 10,000 -> 6,000) & drop/pickup gold (`0x50` -1234 / `0x16` +1234)
      const stashGoldValues = tr.rows
        .filter((r) => r.frame >= 3 && (r.t0?.length ?? 0) > 0)
        .map((r) => readPlayerStats(tr.header, r.t0![0]!).get(15)!)
      expect(stashGoldValues[0]).toBe(0)
      expect(stashGoldValues).toContain(10_000)
      expect(stashGoldValues[stashGoldValues.length - 1]).toBe(6_000)
      const dropGoldIdx = tr.rows.findIndex(
        (r) => r.frame >= 3 && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('50')),
      )
      const pickupGoldIdx = tr.rows.findIndex(
        (r) => r.frame > tr.rows[dropGoldIdx]!.frame && (r.in ?? []).some(([rc, h]) => rc === 0 && h.startsWith('16')),
      )
      expect(dropGoldIdx).toBeGreaterThan(0)
      expect(pickupGoldIdx).toBeGreaterThan(dropGoldIdx)
      const gPreDrop = readPlayerStats(tr.header, tr.rows[dropGoldIdx - 1]!.t0![0]!).get(14)!
      const gPostDrop = readPlayerStats(tr.header, tr.rows[dropGoldIdx]!.t0![0]!).get(14)!
      const gPostPickup = readPlayerStats(tr.header, tr.rows[pickupGoldIdx]!.t0![0]!).get(14)!
      expect(gPreDrop - gPostDrop).toBe(1_234)
      expect(gPostPickup).toBe(gPreDrop)
    }

    // 7. k9-core-stats-walk-shift-misc: `0x3A`, `0x01/0x02`, `0x53/0x54`, `0x07/0x0A/0x0E/0x11`,
    //    `0x14/0x15`, `0x3F`, `0x51`, `0x4D/0x58`, `0x4B`, `0x0B/0x12/0x3D/0x3E`
    {
      const tr = loadK9CoreTrace('k9-core-stats-walk-shift-misc')
      for (const op of [
        0x01, 0x02, 0x07, 0x0a, 0x0b, 0x0e, 0x11, 0x12, 0x14, 0x15, 0x3a, 0x3d, 0x3e, 0x3f, 0x4b,
        0x4d, 0x51, 0x53, 0x54, 0x58,
      ]) {
        expect(tr.acceptedC2s.has(op), `stats-walk-misc missing C2S 0x${op.toString(16)}`).toBe(true)
      }
      expect(tr.observedS2c.has(0x26)).toBe(true) // Overhead + chat echo
      expect(tr.observedS2c.has(0x76)).toBe(true) // Overhead hover clear (`EVENTTYPE_FREEHOVER`)
      expect(tr.observedS2c.has(0x2c)).toBe(true) // Voice phrase sound (`0x3F`)

      // C2S 0x3A stat spend gains: str (10->11), vit (10->15), maxHp (11264->13824)
      const f3Stats = readPlayerStats(tr.header, tr.rows.find((r) => r.frame === 3)!.t0![0]!)
      const lastStats = readPlayerStats(tr.header, tr.rows[tr.rows.length - 1]!.t0![0]!)
      expect(f3Stats.get(0)).toBe(10)
      expect(lastStats.get(0)).toBe(11)
      expect(f3Stats.get(3)).toBe(10)
      expect(lastStats.get(3)).toBe(15)
      expect(lastStats.get(7)! - f3Stats.get(7)!).toBe(2_560) // +10 HP (fixed-point << 8)
      // XP gain from Shift-cast kills
      expect(lastStats.get(13)!).toBeGreaterThan(f3Stats.get(13)!)

      // C2S 0x15 authentic sender level byte (`0x05` at byte offset 9 of S2C 0x26 chatType=1)
      const f3S2c = tr.rows.filter((r) => r.frame >= 3).flatMap(rowAllS2c)
      const chat26 = f3S2c.find((h) => h.startsWith('2601'))
      expect(chat26, 'normal chat S2C 0x26 must exist').toBeDefined()
      expect(Number.parseInt(chat26!.slice(18, 20), 16)).toBe(5)

      // C2S 0x3E Scroll of Inifuss emits S2C 0x50 Cairn Stone order packet
      expect(f3S2c.some((h) => h.startsWith('5004000000'))).toBe(true)

      // Both Walk (mode=6) and Run (mode=3) observed in t0; Shift-cast Fire Bolt (58) & Charged Bolt (56) in t3
      const playerModes = new Set(tr.rows.filter((r) => r.frame >= 3).flatMap((r) => (r.t0 ?? []).map((u) => u[2]!)))
      expect(playerModes.has(6)).toBe(true)
      expect(playerModes.has(3)).toBe(true)
      const missileClasses = new Set(tr.rows.filter((r) => r.frame >= 3).flatMap((r) => (r.t3 ?? []).map((m) => m[1]!)))
      expect(missileClasses.has(58)).toBe(true) // Fire Bolt
      expect(missileClasses.has(56)).toBe(true) // Charged Bolt
    }
  })

  it('encodes all new pure C2S packets with exact D2Net:0x6FBFABD8 wire sizes and layouts', () => {
    const fixedSamples: readonly [number, Uint8Array][] = [
      [0x01, encodeWalkToLocation(5000, 4500)],
      [0x02, encodeWalkToUnit(C2S_UNIT_TYPE_MONSTER, 12)],
      [0x07, encodeShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 12)],
      [0x0a, encodeRepeatShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 12)],
      [0x0b, encodeNoop1Byte()],
      [0x0e, encodeShiftRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 12)],
      [0x11, encodeRepeatShiftRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, 12)],
      [0x12, encodeClearGfxState0C()],
      [0x1b, encodeEquipTwoHandOrDual(7, 4)],
      [0x1e, encodeSwapTwoHandedOrDualWeapon(7, 4)],
      [0x1f, encodeSwapCursorWithContainerItem(7, 8, 1, 2)],
      [0x21, encodeMergeStackableItems(7, 8)],
      [0x22, encodeUnstackItem(7)],
      [0x23, encodePlaceCursorItemIntoBelt(7, 0)],
      [0x24, encodeRemoveBeltItemToCursor(7)],
      [0x25, encodeSwapCursorItemWithBeltItem(7, 8)],
      [0x27, encodeIdentifyItem(7, 8)],
      [0x28, encodeSocketItem(7, 8)],
      [0x29, encodeInsertScrollIntoTome(7, 8)],
      [0x32, encodeNpcBuyItem(3, 7, { gamble: true, cost: 100 })],
      [0x35, encodeNpcRepairItem(3, 7, 0, 1)],
      [0x35, encodeNpcRepairAll(3)],
      [0x36, encodeHireMercenary(3, 1)],
      [0x37, encodeIdentifyGambledItem(7)],
      [0x38, encodeNpcMenuRequest(C2S_NPC_MENU_GAMBLE, 3)],
      [0x38, encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, 3)],
      [0x3a, encodeAddStatPoint(0, 5)],
      [0x3d, encodeSyncObjectCollision(9)],
      [0x3e, encodeUseQuestScrollItem(9)],
      [0x3f, encodePlayVoicePhrase(0x19)],
      [0x41, encodeResurrectPlayer()],
      [0x46, encodeMercMoveToUnit(2, 10, C2S_UNIT_TYPE_MONSTER)],
      [0x47, encodeMercMoveToCoord(2, 5000, 4500)],
      [0x4b, encodeRequestUnitRefresh(C2S_UNIT_TYPE_OBJECT, 9)],
      [0x4c, encodeIdentifyOrUseCursorItem(7)],
      [0x4d, encodeClearNpcIntroFlag(148)],
      [0x4f, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_DEPOSIT_GOLD, 0x0001_0005)],
      [0x4f, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_WITHDRAW_GOLD, 500)],
      [0x50, encodeDropPlayerGold(1, 250)],
      [0x51, encodeSetSkillHotkey(3, 'right', 47)],
      [0x53, encodeTurnOnWalkToRun()],
      [0x54, encodeTurnOffRunToWalk()],
      [0x58, encodeMarkQuestIntroSeen(1)],
      [0x61, encodeMercItemAction(C2S_MERC_BODY_LOC_AUTO)],
      [0x61, encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD)],
      [0x62, encodeMercRevive(3)],
      [0x63, encodeShiftMoveInventoryItemToBelt(7)],
    ]

    for (const [op, pkt] of fixedSamples) {
      expect(pkt[0]).toBe(op)
      const expectedLen = D2NET_C2S_PACKET_SIZES_6FBFABD8_113C[op]!
      expect(expectedLen, `opcode 0x${op.toString(16)} must be fixed-size`).toBeGreaterThan(0)
      expect(pkt.byteLength, `opcode 0x${op.toString(16)} wire size`).toBe(expectedLen)
    }

    // Variable-length chat encoders (`0x14` overhead, `0x15` normal/whisper)
    const ovh = encodeOverheadChat('hi')
    expect(Array.from(ovh)).toEqual([0x14, 0x00, 0x00, 0x68, 0x69, 0x00, 0x00, 0x00])
    const chat = encodeChatMessage('ok')
    expect(Array.from(chat)).toEqual([0x15, 0x01, 0x00, 0x6f, 0x6b, 0x00, 0x00, 0x00])
    const whisper = encodeChatMessage('yo', 'bob')
    expect(Array.from(whisper)).toEqual([
      0x15, 0x02, 0x00, 0x79, 0x6f, 0x00, 0x62, 0x6f, 0x62, 0x00, 0x00,
    ])

    // Spot-check packed fields (`0x3A` count-1, `0x4F` goldHi/goldLo, `0x51` slot|hand|skill)
    expect(Array.from(encodeAddStatPoint(2, 5))).toEqual([0x3a, 2, 4])
    const goldDep = encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_DEPOSIT_GOLD, 0x0002_1234)
    expect(new DataView(goldDep.buffer).getUint16(3, true)).toBe(0x0002)
    expect(new DataView(goldDep.buffer).getUint16(5, true)).toBe(0x1234)
    const hk = encodeSetSkillHotkey(4, 'left', 0x0024)
    expect(new DataView(hk.buffer).getUint32(1, true)).toBe((4 << 16) | 0x8000 | 0x0024)

    // Invalid ranges throw loudly
    expect(() => encodeAddStatPoint(16, 1)).toThrow(RangeError)
    expect(() => encodeAddStatPoint(0, 0)).toThrow(RangeError)
    expect(() => encodeSwapTwoHandedOrDualWeapon(1, 3)).toThrow(RangeError)
    expect(() => encodeSetSkillHotkey(16, 'right', 36)).toThrow(RangeError)
    expect(() => encodeMarkQuestIntroSeen(42)).toThrow(RangeError)
    expect(() => encodeMercItemAction(11)).toThrow(RangeError)
  })

  it('achieves >= 65 / 82 live accepted functional C2S opcodes (79 / 80 SP, 81 / 82 combined) and >= 90 / 122 observable F3+ S2C opcodes', () => {
    const report = computeParityMetrics({ extractedData: extractAct1CatalogData() })
    const proto = report.tier2.combined.protocol
    expect(proto.c2sFunctionalDenominator).toBe(82)
    expect(proto.c2sFunctionalCoveredCount).toBeGreaterThanOrEqual(65)
    expect(proto.c2sFunctionalCoveredCount).toBe(81)
    expect(proto.c2sSinglePlayerCoveredCount).toBe(79)
    // Only stock-dead 0x22 (always non-zero rc=1 or rc=3 in stock 1.13c) remains unaccepted after #2107 unlocked MP 0x5D/0x5E
    expect(proto.c2sFunctionalMissingOpcodes).toEqual([0x22])
    expect(proto.s2cReachableDenominator).toBe(122)
    expect(proto.s2cReachableCoveredCount).toBeGreaterThanOrEqual(94)
  }, 60_000)

  it('direct live-kernel regressions for Fixes #4 and #5 (silent C2S 0x51, authentic C2S 0x15 level, C2S 0x14 hover + S2C 0x76 expiry)', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const d2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-stats-misc.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
      d2s,
      seed: 12345,
      resolveAreaBootstrap,
      tables: getDefault113cItemDataTables(),
    })
    adapter.bridge.stepFrame() // F3
    adapter.bridge.drainUncompressedS2CPackets()

    // Fix #4a: C2S 0x51 updates pClient+0x3DC silently (ZERO S2C 0x7B echo on wire!)
    expect(
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeSetSkillHotkey(2, 'right', 36)),
    ).toBe(true)
    adapter.bridge.stepFrame()
    const pktsAfter51 = adapter.bridge.drainUncompressedS2CPackets()
    expect(pktsAfter51.some((p) => p.opcode === 0x7b)).toBe(false)

    // Fix #4b: Normal C2S 0x15 falls through to authentic D2Game:0x6FCEDBB0 (`S2C 0x26` byte +9 = real char level, NOT hardcoded 1)
    const tables = getDefault113cItemDataTables()
    const savedLevel = readD2sSave113c(d2s, tables).level
    expect(savedLevel).toBeGreaterThan(1)
    expect(
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeChatMessage('hello')),
    ).toBe(true)
    adapter.bridge.stepFrame()
    const pktsAfter15 = adapter.bridge.drainUncompressedS2CPackets()
    const chat26 = pktsAfter15.find((p) => p.opcode === 0x26 && p.bytes[1] === 0x01)
    expect(chat26, 'C2S 0x15 must emit authentic S2C 0x26').toBeDefined()
    expect(chat26!.bytes[9]).toBe(savedLevel)

    // Fix #5: C2S 0x14 OverheadChat emits S2C 0x26 (chatType=5) via dwFlags&0x100 and later S2C 0x76 via EVENTTYPE_FREEHOVER (evType=6)
    expect(
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeOverheadChat('ovh')),
    ).toBe(true)
    adapter.bridge.stepFrame()
    const pktsAfter14 = adapter.bridge.drainUncompressedS2CPackets()
    expect(pktsAfter14.some((p) => p.opcode === 0x26 && p.bytes[1] === 0x05)).toBe(true)

    let sawHoverClear76 = false
    for (let f = 0; f < 180; f++) {
      adapter.bridge.stepFrame()
      const pkts = adapter.bridge.drainUncompressedS2CPackets()
      if (pkts.some((p) => p.opcode === 0x76)) {
        sawHoverClear76 = true
        break
      }
    }
    expect(sawHoverClear76).toBe(true)
  }, 60_000)

  it('direct live-kernel regressions for Fixes #1, #2, #3, #6, and #8 (F2 merc 0x81, corpse recovery & reactivation, single-fire merc kill, broken armor 0x3E fall-through)', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()

    // Fix #1: Frame-2 pre-hired merc S2C 0x81 via GAME_StepClientJoinStatesAndTimeouts113c
    {
      const mercD2s = new Uint8Array(
        readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-merc-a5-prehired.d2s')),
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: mercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const f2Pkts = adapter.bridge.drainUncompressedS2CPackets()
      expect(f2Pkts.some((p) => p.opcode === 0x81)).toBe(true)
      expect(f2Pkts.some((p) => p.opcode === 0x9e)).toBe(true)
      expect(f2Pkts.some((p) => p.opcode === 0x9f)).toBe(true)
      expect(f2Pkts.some((p) => p.opcode === 0xa0)).toBe(true)
      expect(f2Pkts.some((p) => p.opcode === 0x9d)).toBe(true)
      const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
      const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(b.m, pPlayer, 7, 0, b.pGame) >>> 0
      expect(pMerc).toBeGreaterThan(0)
      expect(b.m.u32((pMerc + 4) >>> 0)).toBe(271)
    }

    // Fixes #2 & #6: Blood Moor death -> town respawn (deactivates corpse room) -> walk back (Fix #6
    // ROOM_RefreshUnitsAndLoadSaved corpse reactivation: dwFlags |= 1, dead collision mask 0x8000,
    // mode=17) -> C2S 0x13 corpse recovery (Fix #2 PLAYER_LootPlayerCorpseUnit_6FC99910: 0x8E + 0x0A + 5x 0x9D)
    {
      const deathD2s = new Uint8Array(
        readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-death-corpse.d2s')),
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: deathD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      let corpseId = 0
      adapter.onEvent((ev) => {
        if (ev.type === 'CorpseAssign' && ev.assign === 1) corpseId = ev.corpseId
      })
      const driver = new BotDriver(adapter)
      driver.stepFrames(2)
      const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
      const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0

      const townSpawn = driver.observePlayer()
      expect(driver.navigateToAdjacentOutdoorLevel(2)).toBe(true)
      // Walk deeper into L2 Blood Moor so the death room is outside L1 town's adjacent-room set
      // and genuinely deactivates (`dwFlagsEx |= 0x100`) upon C2S 0x41 town respawn.
      const l2Entry = driver.observePlayer()
      const dx = l2Entry.x - townSpawn.x
      const dy = l2Entry.y - townSpawn.y
      const norm = Math.hypot(dx, dy) || 1
      driver.walkTo(Math.round(l2Entry.x + (dx / norm) * 45), Math.round(l2Entry.y + (dy / norm) * 45), {
        arrivalRadius: 6,
        maxFrames: 250,
        allowedLevelIds: new Set([2]),
      })
      const deathPos = driver.observePlayer()
      const pDmg = b.m.alloc(0x70) >>> 0
      b.m.fill(pDmg, 0x70, 0)
      b.m.setU16((pDmg + 0x04) >>> 0, 0x03)
      STATLIST_SetUnitStat113c(b.m, pPlayer, 0x06, 0, 0)
      SUNITDMG_ApplySideEffectsAndKill113c(b.m, b.pGame, pPlayer, pPlayer, pDmg)
      driver.stepFrames(25)
      driver.sendC2S(encodeResurrectPlayer())
      driver.stepFrames(5)
      expect(corpseId).toBeGreaterThan(0)
      expect(readPlayerInventoryItems(adapter).filter((it) => it.isEquipped)).toHaveLength(0)

      const pCorpseAfterRespawn = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, corpseId) >>> 0
      expect(pCorpseAfterRespawn).toBeGreaterThan(0)
      const pCorpsePathBeforeDeact = b.m.u32((pCorpseAfterRespawn + 0x2c) >>> 0) >>> 0
      // GAME_DeactivateUnusedRoomsTick (`0x6FC4CF30`, every 12 frames, idleCount > 10 => ~132 frames)
      // deactivates the distant Blood Moor room and saves the corpse (`dwFlagsEx |= 0x100`).
      driver.stepFrames(180, () => (b.m.u32((pCorpseAfterRespawn + 0xc8) >>> 0) & 0x100) !== 0)
      expect((b.m.u32((pCorpseAfterRespawn + 0xc8) >>> 0) & 0x100) !== 0).toBe(true)

      // Walk back to Blood Moor death room -> triggers Fix #6 ROOM_RefreshUnitsAndLoadSaved113c reactivation
      adapter.bridge.drainUncompressedS2CPackets()
      driver.walkTo(deathPos.x, deathPos.y, { arrivalRadius: 4, maxFrames: 600 })
      const walkBackPkts = adapter.bridge.drainUncompressedS2CPackets()
      const corpseReassignPkt = walkBackPkts.find(
        (p) =>
          p.opcode === 0x59 &&
          p.bytes.length >= 5 &&
          ((p.bytes[1]! | (p.bytes[2]! << 8) | (p.bytes[3]! << 16) | (p.bytes[4]! << 24)) >>> 0) === corpseId,
      )
      expect(corpseReassignPkt).toBeDefined() // Fix #6 dwFlags |= 0x01 + 0x10 re-broadcasts corpse via S2C 0x59
      const pCorpse = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, corpseId) >>> 0
      expect(pCorpse).toBeGreaterThan(0)
      expect(b.m.u32((pCorpse + 0xc8) >>> 0) & 0x100).toBe(0) // reactivated out of saved list
      expect(b.m.u32((pCorpse + 0x10) >>> 0)).toBe(17) // PLRMODE_DEAD restored by D2Common.#11090 (0x6FC401AA)
      const pCorpsePath = b.m.u32((pCorpse + 0x2c) >>> 0) >>> 0
      expect(pCorpsePath).toBeGreaterThan(0)
      expect(pCorpsePath).not.toBe(pCorpsePathBeforeDeact) // fresh PATH_AllocDynamicPath (0x6FD00D8C)
      expect(b.m.u32((pCorpsePath + 0x1c) >>> 0)).toBeGreaterThan(0) // linked into reactivated pRoom
      // Matches exact D2Game:0x6FD00D9B..0x6FD00DAA: with pCursorItem == 0, 0x6FC57E20 sets mode=1 before
      // the 0x6FD00DA0 check (leaving fresh dynamic-path mask=0x80, pattern=1), then 0x6FC401AA restores mode=17.
      expect(b.m.u32((pCorpsePath + 0x4c) >>> 0)).toBe(0x80)
      expect(b.m.u32((pCorpsePath + 0x48) >>> 0)).toBe(1)

      // Fix #2: C2S 0x13 corpse recovery emits 0x8E clear + 0x0A remove + 5x 0x9D equip and frees corpse
      adapter.bridge.drainUncompressedS2CPackets()
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseId))
      driver.stepFrames(15)
      const lootPkts = adapter.bridge.drainUncompressedS2CPackets()
      expect(lootPkts.some((p) => p.opcode === 0x8e && p.bytes[1] === 0x00)).toBe(true)
      expect(lootPkts.some((p) => p.opcode === 0x0a && p.bytes[1] === 0x00)).toBe(true)
      expect(lootPkts.filter((p) => p.opcode === 0x9d && p.bytes[1] === 0x06)).toHaveLength(5)
      expect(SUNIT_GetServerUnit113c(b.m, b.pGame, 0, corpseId)).toBe(0)
      expect(
        readPlayerInventoryItems(adapter)
          .filter((it) => it.isEquipped)
          .map((it) => it.bodyLoc)
          .sort((a, z) => a - z),
      ).toEqual([1, 4, 8, 9, 10])
    }

    // Fix #3: PETS_OnPetOrMercKilled_6FCB8120 fires ZERO times under bSuppressS2c or deferred 0x36,
    // and EXACTLY ONCE on pAttacker=0, DoT, or deferred death-delay completion
    {
      const mercD2s = new Uint8Array(
        readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-merc-a5-prehired.d2s')),
      )
      // (a) bSuppressS2c === true does NOT fire merc death; pAttacker === 0 fires exactly once
      const a1 = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: mercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      a1.bridge.stepFrame()
      a1.bridge.drainUncompressedS2CPackets()
      const b1 = a1.bridge as unknown as { m: SparseMemory113c; pGame: number }
      const pPlr1 = SUNIT_GetServerUnit113c(b1.m, b1.pGame, 0, a1.handle.getPlayerUnitId()) >>> 0
      const pMerc1 = PETS_GetFirstPetUnitByType_6FCB6A40_113c(b1.m, pPlr1, 7, 0, b1.pGame) >>> 0
      SUNITDMG_DistributeExperience113c(b1.m, b1.pGame, 0, pMerc1, true)
      a1.bridge.stepFrame()
      expect(a1.bridge.drainUncompressedS2CPackets().filter((p) => p.opcode === 0x9b)).toHaveLength(0)
      SUNITDMG_DistributeExperience113c(b1.m, b1.pGame, 0, pMerc1, false)
      a1.bridge.stepFrame()
      const killPkts1 = a1.bridge.drainUncompressedS2CPackets()
      expect(killPkts1.filter((p) => p.opcode === 0x9b)).toHaveLength(1)
      expect(killPkts1.filter((p) => p.opcode === 0x7a)).toHaveLength(1)

      // (b) DoT under STATE_UNINTERRUPTABLE (0x36) defers death until MONSTER_RefreshAiEvent113c clears 0x36
      const a2 = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: mercD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      a2.bridge.stepFrame()
      a2.bridge.drainUncompressedS2CPackets()
      const b2 = a2.bridge as unknown as { m: SparseMemory113c; pGame: number }
      const pPlr2 = SUNIT_GetServerUnit113c(b2.m, b2.pGame, 0, a2.handle.getPlayerUnitId()) >>> 0
      const pMerc2 = PETS_GetFirstPetUnitByType_6FCB6A40_113c(b2.m, pPlr2, 7, 0, b2.pGame) >>> 0
      STATES_ToggleGfxStateFlag113c(b2.m, pMerc2, 0x36, 1)
      STATLIST_SetUnitStat113c(b2.m, pMerc2, 0x06, 0x100, 0)
      STATLIST_SetUnitStat113c(b2.m, pMerc2, 0x4a, -0x400, 0)
      MONSTER_Event03_RegenAndPoisonTick113c(b2.m, b2.pGame, pMerc2)
      a2.bridge.stepFrame()
      expect(a2.bridge.drainUncompressedS2CPackets().filter((p) => p.opcode === 0x9b)).toHaveLength(0)
      MONSTER_RefreshAiEvent113c(b2.m, pMerc2, 0)
      a2.bridge.stepFrame()
      expect(a2.bridge.drainUncompressedS2CPackets().filter((p) => p.opcode === 0x9b)).toHaveLength(1)
    }

    // Fix #8: ITEMS_ApplyItemDurabilityLoss_6FC32EE0 on already-broken armor (`ITEMFLAG_BROKEN=0x100`)
    // falls through to `0x6FC3300C` emitting `S2C 0x3E(0x48,0)` + `S2C 0x3E(0x46,0)`, NOT spurious `S2C 0x7D`
    {
      const econD2s = new Uint8Array(
        readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-core-economy-belt-gold.d2s')),
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        captureOutboxes: true,
        d2s: econD2s,
        seed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      adapter.bridge.stepFrame()
      adapter.bridge.drainUncompressedS2CPackets()
      const b = adapter.bridge as unknown as { m: SparseMemory113c; pGame: number }
      const pPlayer = SUNIT_GetServerUnit113c(b.m, b.pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0
      const lbl = readPlayerInventoryItems(adapter).find((it) => it.isEquipped && it.code === 'lbl')!
      const pLbl = SUNIT_GetServerUnit113c(b.m, b.pGame, 4, lbl.unitId) >>> 0
      const pLblData = b.m.u32((pLbl + 0x14) >>> 0) >>> 0
      // Mark lbl already broken (`ITEMFLAG_BROKEN = 0x100`) at durability 0 and force roll < 10%
      b.m.setU32((pLblData + 0x18) >>> 0, (b.m.u32((pLblData + 0x18) >>> 0) | 0x100) >>> 0)
      STATLIST_SetUnitStat113c(b.m, pLbl, 0x48, 0, 0)
      let hitRoll = 0
      for (let attempt = 0; attempt < 200; attempt++) {
        if (ITEMS_ApplyItemDurabilityLoss_6FC32EE0_113c(b.m, b.pGame, pPlayer, pLbl) !== 0) {
          hitRoll = 1
          break
        }
      }
      expect(hitRoll).toBe(1)
      adapter.bridge.stepFrame()
      const pkts = adapter.bridge.drainUncompressedS2CPackets()
      expect(pkts.some((p) => p.opcode === 0x7d)).toBe(false)
      expect(pkts.filter((p) => p.opcode === 0x3e).length).toBeGreaterThanOrEqual(2)
    }
  }, 60_000)
})
