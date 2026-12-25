/**
 * [#2106] [K9-12] Gate 2 Adversarial Black-Box Regression Suite (GREEN).
 *
 * Exercises boundary contracts beyond the baseline unit suite:
 *  1. RC2 (`D2Game:0x6FCFCC20` `SUNITDMG_ApplyStunEffect`): `fUnique (0x08)` RNG `% 100`
 *     consumption BEFORE boss bit 6 & `Velocity == 0` immunity (exact 64-bit LCG step),
 *     `fUnique=0` seed invariance, exact `rem=89` vs `rem=90` threshold, `stunLen=0/1/500`,
 *     hireling (`13f`) vs player/monster (`250f`) cap, unconditional expireFrame refresh
 *     (both shorter `250 -> 10` and longer `10 -> 80`), non-boss `Velocity == 0` immunity,
 *     and `D2Game:0x6FCFCC20` VA-trace emission.
 *  2. RC3 (`D2Game:0x6FD114F0 -> 0x6FCC19A0`): CtC procs at `mana=0` on Life Tap (`82`),
 *     Firestorm (`225`), and Blizzard (`59`) succeed without draining mana or setting
 *     `STATE_SKILLDELAY (0x79)`, while normal `bConsumeMana=1` still deducts mana and applies
 *     delay (`0x79`).
 *  3. RC4 (`D2Game:0x6FCFE0C0` `SUNITDMG_ApplyDamage`): pure blocked melee (`0x10`, `0x30`,
 *     `0x12`, `0x14` with `bApplyResists=0`, bit `0x01` clear) deals 0 HP damage, 0 melee
 *     events, 0 stun, 0 leech; Paladin Smite (`0x19 = HIT|KNOCKBACK|BLOCK`) deals full HP
 *     damage, fires melee hit events, applies stun, and leeches; `0x39` (`+NO_EVENTS`) deals
 *     damage and stun with 0 melee events.
 *  4. Layer 3 opt-in `enableBattleNetEvents` (default `false` vs `true`) through live
 *     `D2gsKernelBridge113c`:
 *     - Real `C2S 0x4F wButton=0x18`: 3 sequential keysets open 3 distinct portals
 *       `{133, 134, 135}` and set `pGame+0x1DD4..0x1DDC`; 4th keyset refused without consuming
 *       keys; 1st organ set opens `L136` (`+0x1DE0`), 2nd refused without consuming organs;
 *       extra cube item refused; Normal/NM `L109` & Hell `L1`/`L110` refused; blocked-tile
 *       `0x6FCC24C0` failure rolls back flags and keeps keys, and retry succeeds; cube close
 *       (`0x4F 0x17`) + genuine `C2S 0x13` enters the cube-spawned `L136` portal.
 *     - Real `C2S 0x33` merchant SoJ sell: Hell enabled `#122` at `99->100` removes SoJ,
 *       writes `pGame+0x1DCC=100` & `+0x1DD0=1`, emits two 40-byte `S2C 0x5A` packets
 *       (`0x11 arg=100 color=4`, `0x12 arg=0 color=4`); failed sell (invalid NPC), non-SoJ
 *       unique ring (`#120`), and default-`false` emit 0 packets and leave counter at 0;
 *       Normal enabled emits `0x11` only (`+0x1DD0=0`); real 2-client session (`pGame+0x8C=2`)
 *       broadcasts both `0x5A` packets to both clients.
 *     - Live `L134` (`708`) & `L136` (`704/705/709`) DRLG preset-anchor auto-spawn (default
 *       `false` spawns 0), revisit non-duplication, `0x6FD0AA30` multi-client `pGame+0x8C=3`
 *       (`1x cm2 #400` Hydra 10/10 + `3x std`), victory `STATE_UBERMINION (0xB8)` despawn
 *       preserving non-`0xB8` monsters, and concurrent multi-bridge isolation.
 *  5. Adversarial `oracleSpawnPortal`/`oracleSpawnMonster` rejection across
 *     `run-headless-oracle.sh` Python flattener (incl. shell/newline injection, >16/>64,
 *     truncated/extra tuples, floats/bools/strings, `maxRadius=0`, `destLevel=0/137`,
 *     `classId=-1/734`, `flags=-1/0x10000`, `dx=257`, no-OOF) and `parsePlayRecordingBundle113c`.
 *  6. 5/5 `K9-UBERS` recording substance (`FLG=0x00, MTIME=0`, `0` OOF overflows, `0` Flavie,
 *     genuine `C2S 0x13` on `Obj 60`, `L136` preset suppression + TP refusal `S2C 0x2C` sound
 *     24, `31/31` classes in both `t1` and `S2C 0xAC` incl. organic `723`, `7/7` genuine Hell
 *     boss kills from `>600k` HP with exact drops) + 3/3 legal `.d2s` saves (stat sum 555,
 *     skill sum 94, checksum valid) + `136/136` global & `132/132` Normal playable levels.
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../../src/server/common/dungeon.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
} from '../../../src/server/common/inventory.ts'
import {
  ITEMS_GetBaseCode113c,
  ITEMS_GetInvPage113c,
  ITEMS_GetItemCell113c,
  ITEMS_GetItemQuality113c,
  ITEMS_SetInvPage113c,
} from '../../../src/server/common/items.ts'
import { STATLIST_GetStatListFromUnitAndStateMemPort113c } from '../../../src/server/common/k0-d2common-memports.ts'
import {
  ITEMS_SetItemCell113c,
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_GetExpireFrame113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/server/common/unit.ts'
import { SKILLS_ExecuteSkillDoFunc113c } from '../../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { SKILLS_CastTriggeredSkillCore113c } from '../../../src/server/game/k2-gap-itemdef-113c.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyStunEffect113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../../src/server/game/k2-w12b1-113c.ts'
import { QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c } from '../../../src/server/game/k2-w6b6-113c.ts'
import { AI_RunMonsterAI113c } from '../../../src/server/game/monster-events.ts'
import { MONSTATS_GetRecordPtr113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { decode0x5AEventMessage } from '../../../src/netproto/d2gs/s2c/chat.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type ItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  parsePlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import {
  ALL_UBER_AND_DCLONE_CLASS_IDS_113C,
  PGAME_OFFSETS_PANDEMONIUM_113C,
  UBER_SKILLS_AND_STATES_113C,
  readPandemoniumPortalFlagsFromGameMem113c,
} from '../../../src/server-host/pandemonium-world-event-113c.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  computePandemoniumWorldEventCoverage,
  extractTraceEvidence,
} from '../../../tools/oracle/report-parity-metrics.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(THIS_DIR, '../../..')

function decodeFourCc(raw: number): string {
  return String.fromCharCode(
    raw & 0xff,
    (raw >>> 8) & 0xff,
    (raw >>> 16) & 0xff,
    (raw >>> 24) & 0xff,
  ).trimEnd()
}

interface PlayerItemEntry {
  readonly ptr: number
  readonly id: number
  readonly code: string
  readonly mode: number
  readonly page: number
  readonly quality: number
  readonly fileIndex: number
}

function listPlayerItems(bridge: D2gsKernelBridge113c, pPlayer: number): PlayerItemEntry[] {
  const m = bridge.m
  const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  const out: PlayerItemEntry[] = []
  let pItem = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
  let guard = 0
  while (pItem !== 0 && guard++ < 512) {
    out.push({
      ptr: pItem,
      id: m.u32((pItem + 0x0c) >>> 0) >>> 0,
      code: decodeFourCc(ITEMS_GetBaseCode113c(m, pItem) >>> 0),
      mode: m.u32((pItem + 0x10) >>> 0) >>> 0,
      page: ITEMS_GetInvPage113c(m, pItem) & 0xff,
      quality: ITEMS_GetItemQuality113c(m, pItem) | 0,
      fileIndex: ITEMS_GetItemCell113c(m, pItem) | 0,
    })
    pItem = INVENTORY_GetNextItem113c(m, pItem) >>> 0
  }
  return out
}

function listRedPortalsInLevel(
  bridge: D2gsKernelBridge113c,
  levelId: number,
): Array<{ readonly ptr: number; readonly id: number; readonly dest: number; readonly mode: number }> {
  const m = bridge.m
  const out: Array<{ ptr: number; id: number; dest: number; mode: number }> = []
  for (let b = 0; b < 128; b++) {
    let pObj = m.u32((bridge.pGame + 0x1520 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pObj !== 0 && guard++ < 512) {
      if ((m.u32((pObj + 0x04) >>> 0) >>> 0) === 60) {
        const pRoom = UNITS_GetRoom113c(m, pObj) >>> 0
        if (pRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) === levelId) {
          const pData = m.u32((pObj + 0x14) >>> 0) >>> 0
          out.push({
            ptr: pObj,
            id: m.u32((pObj + 0x0c) >>> 0) >>> 0,
            dest: pData !== 0 ? m.u8((pData + 0x04) >>> 0) : 0,
            mode: m.u32((pObj + 0x10) >>> 0) >>> 0,
          })
        }
      }
      pObj = m.u32((pObj + 0xe4) >>> 0) >>> 0
    }
  }
  return out
}

function listMonstersInLevel(
  bridge: D2gsKernelBridge113c,
  levelId: number,
): Array<{ readonly ptr: number; readonly id: number; readonly cls: number; readonly mode: number }> {
  const m = bridge.m
  const out: Array<{ ptr: number; id: number; cls: number; mode: number }> = []
  for (let b = 0; b < 128; b++) {
    let pMon = m.u32((bridge.pGame + 0x1320 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pMon !== 0 && guard++ < 512) {
      const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
      if (pRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) === levelId) {
        out.push({
          ptr: pMon,
          id: m.u32((pMon + 0x0c) >>> 0) >>> 0,
          cls: m.u32((pMon + 0x04) >>> 0) | 0,
          mode: m.u32((pMon + 0x10) >>> 0) | 0,
        })
      }
      pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
    }
  }
  return out
}

describe('[#2106] Gate 2 Challenger Regression Suite — RC2/RC3/RC4, Layer 3, Validation & Artifacts', () => {
  let tables: ItemDataTables
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    tables = getDefault113cItemDataTables()
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  function bootBridge(opts: {
    readonly saveRelPath: string
    readonly areaId: number
    readonly act: 0 | 1 | 2 | 3 | 4
    readonly initSeed: number
    readonly difficulty?: 0 | 1 | 2
    readonly enableBattleNetEvents?: boolean
    readonly initialSojCount?: number
    readonly walkThreshold?: number
    readonly extraItems?: readonly unknown[]
  }) {
    const diff = opts.difficulty ?? 2
    const raw = new Uint8Array(readFileSync(resolve(REPO_ROOT, opts.saveRelPath)))
    const parsed = readD2sSave113c(raw, tables)
    const bootstrap = resolveAreaBootstrap({
      act: opts.act + 1,
      areaId: opts.areaId,
      mapSeed: opts.initSeed,
      difficulty: diff,
    })
    const initialItems =
      opts.extraItems !== undefined
        ? ([...parsed.items, ...opts.extraItems] as typeof parsed.items)
        : parsed.items
    const bridge = new D2gsKernelBridge113c({
      initSeed: opts.initSeed,
      objectSeed: ((opts.initSeed ^ 0x9e3779b9) >>> 0) || 1,
      difficulty: diff,
      expansion: true,
      initialProgression: parsed.progression,
      act: opts.act,
      areaId: opts.areaId,
      ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
      initialPlayerStats: {
        6: 2000 << 8,
        7: 2000 << 8,
        8: 500 << 8,
        9: 500 << 8,
        12: 95,
      },
      initialItems,
      initialSkillLevels: { 97: 20, 117: 20, 122: 20 },
      initialQuestData: parsed.questsRaw,
      initialWaypointData: parsed.waypointsRaw,
      resolveAreaBootstrap,
      tables,
      ...(opts.enableBattleNetEvents !== undefined
        ? { enableBattleNetEvents: opts.enableBattleNetEvents }
        : {}),
      ...(opts.initialSojCount !== undefined || opts.walkThreshold !== undefined
        ? {
            battleNetWorldEvent: {
              ...(opts.initialSojCount !== undefined ? { initialSojCount: opts.initialSojCount } : {}),
              ...(opts.walkThreshold !== undefined ? { walkThreshold: opts.walkThreshold } : {}),
            },
          }
        : {}),
    })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: parsed.name,
      defaultCharClass: parsed.classId,
    })
    for (let i = 0; i < 4; i++) bridge.stepFrame()
    bridge.drainUncompressedS2CPackets()
    return {
      bridge,
      m: bridge.m,
      pGame: bridge.pGame >>> 0,
      pPlayer: conn.handle.getPlayerPtr() >>> 0,
      clientId: conn.handle.clientId,
    }
  }

  it('1. RC2/RC3/RC4 real-DLL differential boundaries (stun RNG order/caps/refresh, CtC mana=0/delay, block 0x10 vs Smite 0x19)', () => {
    const { bridge, m, pGame, pPlayer } = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 3,
      act: 0,
      initSeed: 42,
    })

    // ── RC2 (D2Game:0x6FCFCC20): fUnique RNG BEFORE boss bit 6 & Velocity==0 ──
    const { pMonster: p333 } = bridge.spawnOracleMonster(333, 2, 0, 4, 0)
    const p333Txt = MONSTATS_GetRecordPtr113c(m, 333) >>> 0
    const origVel333 = m.u16((p333Txt + 0x32) >>> 0)
    const p333Md = m.u32((p333 + 0x14) >>> 0) >>> 0
    const origFlags333 = m.u8((p333Md + 0x16) >>> 0)
    expect(origFlags333 & 0x08).toBe(0x08)

    // Pick seeds whose 64-bit LCG low32 % 100 equals 89 (resist) and 90 (pass)
    let seed89 = 0
    let seed90 = 0
    for (let s = 1; s < 10000 && (seed89 === 0 || seed90 === 0); s++) {
      const rem = Number((BigInt(s) * 0x6ac690c5n) & 0xffffffffn) % 100
      if (rem === 89) seed89 = s
      if (rem === 90) seed90 = s
    }
    expect(seed89).toBeGreaterThan(0)
    expect(seed90).toBeGreaterThan(0)

    // Even with boss=1 AND Velocity=0 AND rem=90, fUnique=1 still consumes attacker seed once and stays unstunned
    m.setU16((p333Txt + 0x32) >>> 0, 0)
    m.setU32((pPlayer + 0x20) >>> 0, seed90)
    m.setU32((pPlayer + 0x24) >>> 0, 0)
    beginVaTrace113c()
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, p333, 50, false)
    const vaHits = endVaTrace113c()
    const expectedLcg = BigInt(seed90) * 0x6ac690c5n
    expect(vaHits.has('D2Game:0x6FCFCC20')).toBe(true)
    expect(m.u32((pPlayer + 0x20) >>> 0)).toBe(Number(expectedLcg & 0xffffffffn))
    expect(m.u32((pPlayer + 0x24) >>> 0)).toBe(Number(expectedLcg >> 32n))
    expect(STATES_CheckState113c(m, p333, 21)).toBe(0)

    // fUnique=0 leaves attacker seed completely unchanged
    m.setU8((p333Md + 0x16) >>> 0, origFlags333 & ~0x08)
    const seedLoBefore = m.u32((pPlayer + 0x20) >>> 0)
    const seedHiBefore = m.u32((pPlayer + 0x24) >>> 0)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, p333, 50, false)
    expect(m.u32((pPlayer + 0x20) >>> 0)).toBe(seedLoBefore)
    expect(m.u32((pPlayer + 0x24) >>> 0)).toBe(seedHiBefore)
    m.setU8((p333Md + 0x16) >>> 0, origFlags333)
    m.setU16((p333Txt + 0x32) >>> 0, origVel333)

    // Normal monster (19:fallen1): stunLen=0 ignored, 500->250, unconditional shorter refresh ->10, longer ->80
    const { pMonster: pFallen } = bridge.spawnOracleMonster(19, 3, 2, 6, 0)
    const curFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pFallen, 0, false)
    expect(STATES_CheckState113c(m, pFallen, 21)).toBe(0)

    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pFallen, 500, false)
    const slFallen = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pFallen, 21) >>> 0
    expect(slFallen).toBeGreaterThan(0)
    expect((STATLIST_GetExpireFrame113c(m, slFallen) - curFrame) | 0).toBe(250)

    // 0x6FCFCD52 unconditional refresh (shorter duration replaces longer, no max clamp)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pFallen, 10, false)
    expect((STATLIST_GetExpireFrame113c(m, slFallen) - curFrame) | 0).toBe(10)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pFallen, 80, false)
    expect((STATLIST_GetExpireFrame113c(m, slFallen) - curFrame) | 0).toBe(80)

    // Hireling (271:rogue2) clamps to 13f (0x0D); player clamps to 250f (0xFA)
    const { pMonster: pHire } = bridge.spawnOracleMonster(271, -3, 2, 6, 0)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pHire, 50, false)
    const slHire = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pHire, 21) >>> 0
    expect((STATLIST_GetExpireFrame113c(m, slHire) - curFrame) | 0).toBe(13)

    SUNITDMG_ApplyStunEffect113c(m, pGame, pFallen, pPlayer, 500, false)
    const slPlr = STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pPlayer, 21) >>> 0
    expect((STATLIST_GetExpireFrame113c(m, slPlr) - curFrame) | 0).toBe(250)

    // Non-boss Velocity == 0 monster is immune
    const { pMonster: pVel0 } = bridge.spawnOracleMonster(19, 3, -2, 6, 0)
    const p19Txt = MONSTATS_GetRecordPtr113c(m, 19) >>> 0
    const origVel19 = m.u16((p19Txt + 0x32) >>> 0)
    m.setU16((p19Txt + 0x32) >>> 0, 0)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pVel0, 50, false)
    expect(STATES_CheckState113c(m, pVel0, 21)).toBe(0)
    m.setU16((p19Txt + 0x32) >>> 0, origVel19)

    // Exact 90% resist boundary on non-boss fUnique monster: rem=89 resists, rem=90 stuns
    const { pMonster: pUniqueFallen } = bridge.spawnOracleMonster(19, -3, -2, 6, 0)
    const pUfMd = m.u32((pUniqueFallen + 0x14) >>> 0) >>> 0
    m.setU8((pUfMd + 0x16) >>> 0, m.u8((pUfMd + 0x16) >>> 0) | 0x08)
    m.setU32((pPlayer + 0x20) >>> 0, seed89)
    m.setU32((pPlayer + 0x24) >>> 0, 0)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pUniqueFallen, 20, false)
    expect(STATES_CheckState113c(m, pUniqueFallen, 21)).toBe(0)
    m.setU32((pPlayer + 0x20) >>> 0, seed90)
    m.setU32((pPlayer + 0x24) >>> 0, 0)
    SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pUniqueFallen, 20, false)
    expect(STATES_CheckState113c(m, pUniqueFallen, 21)).not.toBe(0)

    // ── RC3 (D2Game:0x6FD114F0 -> 0x6FCC19A0): CtC mana=0 & no skill delay vs normal cast ──
    STATLIST_SetUnitStat113c(m, pPlayer, 8, 0, 0)
    for (const skillId of [82, 225, 59]) {
      const ok = SKILLS_CastTriggeredSkillCore113c(m, p333, pPlayer, pGame, skillId, 10, 0, 0, 0, 0, 0, 0, 1)
      expect(ok, `CtC skillId=${skillId} at mana=0`).toBe(1)
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0).toBe(0)
      expect(STATES_CheckState113c(m, pPlayer, 0x79)).toBe(0)
    }
    // bConsumeMana=0 with bUseItemEffect=0/1 skips both mana and delay
    STATLIST_SetUnitStat113c(m, pPlayer, 8, 500 << 8, 0)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pPlayer, pGame, 82, 10, 0, 1, 1, () => 1)).toBe(1)
    expect((STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0) >> 8).toBe(500)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pPlayer, pGame, 59, 10, 0, 1, 0, () => 1)).toBe(1)
    expect((STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0) >> 8).toBe(500)
    expect(STATES_CheckState113c(m, pPlayer, 0x79)).toBe(0)

    // Normal bConsumeMana=1 still deducts mana (Life Tap: 500->491, Blizzard: 500->468) and sets skill delay (0x79)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pPlayer, pGame, 82, 10, 1, 0, 0, () => 1)).toBe(1)
    expect((STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0) >> 8).toBe(491)
    STATLIST_SetUnitStat113c(m, pPlayer, 8, 500 << 8, 0)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pPlayer, pGame, 59, 10, 1, 0, 0, () => 1)).toBe(1)
    expect((STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0) >> 8).toBe(468)
    expect(STATES_CheckState113c(m, pPlayer, 0x79)).not.toBe(0)

    // ── RC4 (D2Game:0x6FCFE0C0): pure block (no HIT bit) vs Smite 0x19 / 0x39 ──
    const probeDamage = (resFlags: number) => {
      const { pMonster: pTarget } = bridge.spawnOracleMonster(19, 1, 1, 8, 0)
      STATLIST_SetUnitStat113c(m, pTarget, 6, 5000 << 8, 0)
      STATLIST_SetUnitStat113c(m, pTarget, 7, 5000 << 8, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 6, 1000 << 8, 0)
      const pDmg = m.alloc(0x70)
      m.fill(pDmg, 0x70, 0)
      m.setU32(pDmg, 0x20)
      m.setU16((pDmg + 0x04) >>> 0, resFlags & 0xffff)
      m.setU32((pDmg + 0x08) >>> 0, (1000 << 8) >>> 0)
      m.setU32((pDmg + 0x38) >>> 0, 50) // life leech
      m.setU32((pDmg + 0x44) >>> 0, 30) // stunLen
      m.setU32((pDmg + 0x4c) >>> 0, (1000 << 8) >>> 0)
      let meleeEvents = 0
      SUNITDMG_ApplyDamage113c(m, pGame, pPlayer, pTarget, pDmg, 0, {
        onDamagedInMeleeEvents: () => {
          meleeEvents++
        },
      })
      return {
        hpLoss: 5000 - ((STATLIST_GetUnitStat113c(m, pTarget, 6, 0) | 0) >> 8),
        playerHpGain: ((STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0) >> 8) - 1000,
        stunned: STATES_CheckState113c(m, pTarget, 21) !== 0,
        meleeEvents,
      }
    }
    // Pure blocked attacks (bit 0x01 clear): zero HP damage, zero events, zero stun, zero leech
    for (const flags of [0x10, 0x30, 0x12, 0x14]) {
      expect(probeDamage(flags), `resFlags=0x${flags.toString(16)}`).toEqual({
        hpLoss: 0,
        playerHpGain: 0,
        stunned: false,
        meleeEvents: 0,
      })
    }
    // Smite blocked hit (0x19 = HIT | KNOCKBACK | BLOCK): full HP damage, melee event, stun, leech
    const smite = probeDamage(0x19)
    expect(smite.hpLoss).toBe(1000)
    expect(smite.meleeEvents).toBe(1)
    expect(smite.stunned).toBe(true)
    expect(smite.playerHpGain).toBeGreaterThan(0)
    // Smite + RESULTFLAG_NO_EVENTS (0x39): full damage + stun, zero melee events
    const smiteNoEv = probeDamage(0x39)
    expect(smiteNoEv.hpLoss).toBe(1000)
    expect(smiteNoEv.meleeEvents).toBe(0)
    expect(smiteNoEv.stunned).toBe(true)
  }, 60_000)

  it('2. Layer 3 cube transmute: 3 distinct mini-Uber portals, 4th keyset & 2nd organ refused, diff/level guards, rollback & C2S 0x13 entry', () => {
    const c2s4fTransmute = new Uint8Array([0x4f, 0x18, 0, 0, 0, 0, 0])
    const keyParsed = readD2sSave113c(
      new Uint8Array(readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s'))),
      tables,
    )
    const orgParsed = readD2sSave113c(
      new Uint8Array(readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s'))),
      tables,
    )
    const tpl = (list: typeof keyParsed.items, code: string) =>
      list.find((it) => it.code.trim() === code)! as unknown as Record<string, unknown>
    const stashCopy = (base: Record<string, unknown>, id: number, x: number, y: number) => ({
      ...base,
      id,
      itemId: id,
      x,
      y,
      gridX: x,
      gridY: y,
      container: 'stash',
      storePage: 5,
      storagePage: 4,
    })

    // 4 keysets + 2 organ sets in one Hell L109 game
    const b = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
      areaId: 109,
      act: 4,
      initSeed: 7,
      enableBattleNetEvents: true,
      extraItems: [
        stashCopy(tpl(keyParsed.items, 'pk1'), 9001, 0, 0),
        stashCopy(tpl(keyParsed.items, 'pk2'), 9002, 1, 0),
        stashCopy(tpl(keyParsed.items, 'pk3'), 9003, 2, 0),
        stashCopy(tpl(keyParsed.items, 'pk1'), 9004, 3, 0),
        stashCopy(tpl(keyParsed.items, 'pk2'), 9005, 4, 0),
        stashCopy(tpl(keyParsed.items, 'pk3'), 9006, 5, 0),
        stashCopy(tpl(keyParsed.items, 'pk1'), 9007, 0, 2),
        stashCopy(tpl(keyParsed.items, 'pk2'), 9008, 1, 2),
        stashCopy(tpl(keyParsed.items, 'pk3'), 9009, 2, 2),
        stashCopy(tpl(orgParsed.items, 'dhn'), 9010, 3, 2),
        stashCopy(tpl(orgParsed.items, 'bey'), 9011, 4, 2),
        stashCopy(tpl(orgParsed.items, 'mbr'), 9012, 5, 2),
        stashCopy(tpl(orgParsed.items, 'dhn'), 9013, 3, 3),
        stashCopy(tpl(orgParsed.items, 'bey'), 9014, 4, 3),
        stashCopy(tpl(orgParsed.items, 'mbr'), 9015, 5, 3),
      ],
    })
    const stageCubeSet = (codes: readonly string[]) => {
      const items = listPlayerItems(b.bridge, b.pPlayer).filter((it) => it.mode === 0)
      for (const it of items) {
        if (it.page === 3) ITEMS_SetInvPage113c(b.m, it.ptr, 4)
      }
      const movedIds: number[] = []
      for (const c of codes) {
        const hit = items.find((it) => it.code === c && !movedIds.includes(it.id))
        expect(hit, `expected item ${c}`).toBeDefined()
        ITEMS_SetInvPage113c(b.m, hit!.ptr, 3)
        movedIds.push(hit!.id)
      }
    }
    const cubeItemsCount = () =>
      listPlayerItems(b.bridge, b.pPlayer).filter((it) => it.mode === 0 && it.page === 3).length

    b.m.setU32((b.pPlayer + 0x68) >>> 0, 4)
    b.m.setU8((b.pPlayer + 0x6c) >>> 0, 1)

    // Keysets 1..3 open 3 distinct portals {133, 134, 135}
    for (let k = 1; k <= 3; k++) {
      stageCubeSet(['pk1', 'pk2', 'pk3'])
      b.bridge.feedC2SPacket(b.clientId, c2s4fTransmute)
      b.bridge.stepFrame()
      expect(cubeItemsCount()).toBe(0)
      const dests = listRedPortalsInLevel(b.bridge, 109).map((p) => p.dest)
      expect(dests).toHaveLength(k)
      expect(new Set(dests).size).toBe(k)
    }
    expect(listRedPortalsInLevel(b.bridge, 109).map((p) => p.dest).sort((a, c) => a - c)).toEqual([
      133, 134, 135,
    ])
    expect(readPandemoniumPortalFlagsFromGameMem113c(b.m, b.pGame)).toEqual({
      openedL133: true,
      openedL134: true,
      openedL135: true,
      openedL136: false,
    })

    // 4th keyset MUST be refused without consuming keys
    stageCubeSet(['pk1', 'pk2', 'pk3'])
    b.bridge.feedC2SPacket(b.clientId, c2s4fTransmute)
    b.bridge.stepFrame()
    expect(cubeItemsCount()).toBe(3)
    expect(listRedPortalsInLevel(b.bridge, 109)).toHaveLength(3)

    // Organ set #1 opens L136; extra item refused first
    stageCubeSet(['dhn', 'bey', 'mbr'])
    const extraItem = listPlayerItems(b.bridge, b.pPlayer).find(
      (it) => it.mode === 0 && it.page !== 3 && !['dhn', 'bey', 'mbr'].includes(it.code),
    )!
    const origExtraPage = extraItem.page
    ITEMS_SetInvPage113c(b.m, extraItem.ptr, 3)
    b.bridge.feedC2SPacket(b.clientId, c2s4fTransmute)
    b.bridge.stepFrame()
    expect(cubeItemsCount()).toBe(4)
    expect(listRedPortalsInLevel(b.bridge, 109)).toHaveLength(3)

    ITEMS_SetInvPage113c(b.m, extraItem.ptr, origExtraPage)
    b.bridge.feedC2SPacket(b.clientId, c2s4fTransmute)
    b.bridge.stepFrame()
    expect(cubeItemsCount()).toBe(0)
    expect(readPandemoniumPortalFlagsFromGameMem113c(b.m, b.pGame).openedL136).toBe(true)
    const l136Portal = listRedPortalsInLevel(b.bridge, 109).find((p) => p.dest === 136)
    expect(l136Portal).toBeDefined()

    // 2nd organ set MUST be refused without consuming organs
    stageCubeSet(['dhn', 'bey', 'mbr'])
    b.bridge.feedC2SPacket(b.clientId, c2s4fTransmute)
    b.bridge.stepFrame()
    expect(cubeItemsCount()).toBe(3)
    expect(listRedPortalsInLevel(b.bridge, 109)).toHaveLength(4)

    // Close cube (0x4F 0x17) and traverse into cube-spawned L136 portal via real C2S 0x13
    b.bridge.feedC2SPacket(b.clientId, new Uint8Array([0x4f, 0x17, 0, 0, 0, 0, 0]))
    for (let i = 0; i < 36; i++) b.bridge.stepFrame()
    const c2s13 = new Uint8Array(9)
    const dv13 = new DataView(c2s13.buffer)
    c2s13[0] = 0x13
    dv13.setUint32(1, 2, true)
    dv13.setUint32(5, l136Portal!.id, true)
    b.bridge.feedC2SPacket(b.clientId, c2s13)
    for (let i = 0; i < 30; i++) b.bridge.stepFrame()
    expect(DUNGEON_GetLevelIdFromRoom113c(b.m, UNITS_GetRoom113c(b.m, b.pPlayer) >>> 0)).toBe(136)

    // Normal/NM L109, Hell L1, Hell L110, and default-false Hell L109 all refuse without consuming keys
    const rejectConfigs: Array<{
      readonly label: string
      readonly areaId: number
      readonly act: 0 | 4
      readonly diff: 0 | 1 | 2
      readonly enabled: boolean
    }> = [
      { label: 'Normal L109', areaId: 109, act: 4, diff: 0, enabled: true },
      { label: 'NM L109', areaId: 109, act: 4, diff: 1, enabled: true },
      { label: 'Hell L1', areaId: 1, act: 0, diff: 2, enabled: true },
      { label: 'Hell L110', areaId: 110, act: 4, diff: 2, enabled: true },
      { label: 'Hell L109 disabled', areaId: 109, act: 4, diff: 2, enabled: false },
    ]
    for (const cfg of rejectConfigs) {
      const r = bootBridge({
        saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
        areaId: cfg.areaId,
        act: cfg.act,
        initSeed: 42,
        difficulty: cfg.diff,
        enableBattleNetEvents: cfg.enabled,
      })
      for (const it of listPlayerItems(r.bridge, r.pPlayer)) {
        if (it.mode === 0 && ['pk1', 'pk2', 'pk3'].includes(it.code)) {
          ITEMS_SetInvPage113c(r.m, it.ptr, 3)
        }
      }
      r.m.setU32((r.pPlayer + 0x68) >>> 0, 4)
      r.m.setU8((r.pPlayer + 0x6c) >>> 0, 1)
      r.bridge.feedC2SPacket(r.clientId, c2s4fTransmute)
      r.bridge.stepFrame()
      expect(listRedPortalsInLevel(r.bridge, cfg.areaId), cfg.label).toHaveLength(0)
      expect(
        listPlayerItems(r.bridge, r.pPlayer).filter((it) => ['pk1', 'pk2', 'pk3'].includes(it.code)),
        cfg.label,
      ).toHaveLength(3)
    }

    // Blocked-tile rollback: moving player to (1,1) forces 0x6FCC24C0 -> 0; flags & keys roll back cleanly and retry succeeds
    const rb = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
      areaId: 109,
      act: 4,
      initSeed: 1,
      enableBattleNetEvents: true,
    })
    const pPath = rb.m.u32((rb.pPlayer + 0x2c) >>> 0) >>> 0
    const origX = rb.m.u16((pPath + 2) >>> 0)
    const origY = rb.m.u16((pPath + 6) >>> 0)
    rb.m.setU16((pPath + 2) >>> 0, 1)
    rb.m.setU16((pPath + 6) >>> 0, 1)
    for (const it of listPlayerItems(rb.bridge, rb.pPlayer)) {
      if (it.mode === 0 && ['pk1', 'pk2', 'pk3'].includes(it.code)) {
        ITEMS_SetInvPage113c(rb.m, it.ptr, 3)
      }
    }
    rb.m.setU32((rb.pPlayer + 0x68) >>> 0, 4)
    rb.m.setU8((rb.pPlayer + 0x6c) >>> 0, 1)
    rb.bridge.feedC2SPacket(rb.clientId, c2s4fTransmute)
    rb.bridge.stepFrame()
    expect(listRedPortalsInLevel(rb.bridge, 109)).toHaveLength(0)
    expect(
      listPlayerItems(rb.bridge, rb.pPlayer).filter((it) => ['pk1', 'pk2', 'pk3'].includes(it.code)),
    ).toHaveLength(3)
    expect(readPandemoniumPortalFlagsFromGameMem113c(rb.m, rb.pGame)).toEqual({
      openedL133: false,
      openedL134: false,
      openedL135: false,
      openedL136: false,
    })
    expect(rb.bridge.battleNetEvents.portals).toEqual({
      openedL133: false,
      openedL134: false,
      openedL135: false,
      openedL136: false,
    })
    // Restore valid coords -> retry succeeds
    rb.m.setU16((pPath + 2) >>> 0, origX)
    rb.m.setU16((pPath + 6) >>> 0, origY)
    rb.bridge.feedC2SPacket(rb.clientId, c2s4fTransmute)
    rb.bridge.stepFrame()
    expect(listRedPortalsInLevel(rb.bridge, 109)).toHaveLength(1)
    expect(
      listPlayerItems(rb.bridge, rb.pPlayer).filter((it) => ['pk1', 'pk2', 'pk3'].includes(it.code)),
    ).toHaveLength(0)
  }, 90_000)

  it('3. Layer 3 real C2S 0x33 merchant SoJ sell, failed sell, non-SoJ, Normal vs Hell, default-false, and 2-client broadcast', () => {
    const runMerchantSell = (opts: {
      readonly enabled: boolean
      readonly diff: 0 | 2
      readonly uniqueId: number
      readonly bogusNpc?: boolean
    }) => {
      const b = bootBridge({
        saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
        areaId: 1,
        act: 0,
        initSeed: 42,
        difficulty: opts.diff,
        enableBattleNetEvents: opts.enabled,
        initialSojCount: 99,
        walkThreshold: 100,
      })
      const ring = listPlayerItems(b.bridge, b.pPlayer).find((it) => it.code === 'rin' && it.quality === 7)!
      expect(ring).toBeDefined()
      if (opts.uniqueId !== 122) {
        ITEMS_SetItemCell113c(b.m, ring.ptr, opts.uniqueId)
      }
      const npc = listMonstersInLevel(b.bridge, 1).find((u) => u.cls === 148 || u.cls === 154)!
      expect(npc).toBeDefined()
      const npcId = opts.bogusNpc ? 0x999999 : npc.id
      if (!opts.bogusNpc) {
        b.m.setU32((b.pPlayer + 0x64) >>> 0, npc.id)
        b.m.setU32((b.pPlayer + 0x68) >>> 0, 1)
        b.m.setU8((b.pPlayer + 0x6c) >>> 0, 1)
        const p38 = new Uint8Array(13)
        const dv38 = new DataView(p38.buffer)
        p38[0] = 0x38
        dv38.setUint32(1, 1, true)
        dv38.setUint32(5, npc.id, true)
        b.bridge.feedC2SPacket(b.clientId, p38)
        b.bridge.stepFrame()
      }
      b.bridge.drainUncompressedS2CPackets()
      const p33 = new Uint8Array(17)
      const dv33 = new DataView(p33.buffer)
      p33[0] = 0x33
      dv33.setUint32(1, npcId, true)
      dv33.setUint32(5, ring.id, true)
      b.bridge.feedC2SPacket(b.clientId, p33)
      b.bridge.stepFrame()
      b.bridge.stepFrame()
      const pkts5A = b.bridge
        .drainUncompressedS2CPackets()
        .map((r) => r.bytes)
        .filter((bytes) => bytes[0] === 0x5a && (bytes[1] === 0x11 || bytes[1] === 0x12))
      return {
        stillHas: listPlayerItems(b.bridge, b.pPlayer).some((it) => it.id === ring.id),
        sojCount: b.m.u32((b.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0),
        walkState: b.m.u32((b.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_STATE) >>> 0),
        pkts5A,
      }
    }

    // Hell enabled + real SoJ (#122) -> sold, counter=100, walk=1, 40B 0x11 + 40B 0x12
    const hellSoj = runMerchantSell({ enabled: true, diff: 2, uniqueId: 122 })
    expect(hellSoj.stillHas).toBe(false)
    expect(hellSoj.sojCount).toBe(100)
    expect(hellSoj.walkState).toBe(1)
    expect(hellSoj.pkts5A).toHaveLength(2)
    expect(hellSoj.pkts5A[0]!.length).toBe(40)
    expect(hellSoj.pkts5A[1]!.length).toBe(40)
    const dec11 = decode0x5AEventMessage(hellSoj.pkts5A[0]!) as {
      readonly eventType?: number
      readonly arg?: number
      readonly color?: number
    }
    const dec12 = decode0x5AEventMessage(hellSoj.pkts5A[1]!) as {
      readonly eventType?: number
      readonly arg?: number
      readonly color?: number
    }
    expect(dec11.eventType).toBe(0x11)
    expect(dec11.arg).toBe(100)
    expect(dec11.color).toBe(4)
    expect(dec12.eventType).toBe(0x12)
    expect(dec12.arg).toBe(0)
    expect(dec12.color).toBe(4)

    // Failed C2S 0x33 sell (invalid NPC): ring retained, counter untouched, 0 packets
    const failed = runMerchantSell({ enabled: true, diff: 2, uniqueId: 122, bogusNpc: true })
    expect(failed.stillHas).toBe(true)
    expect(failed.sojCount).toBe(0)
    expect(failed.walkState).toBe(0)
    expect(failed.pkts5A).toHaveLength(0)

    // Non-SoJ unique ring (#120 Nagelring): sold, counter untouched, 0 packets
    const nonSoj = runMerchantSell({ enabled: true, diff: 2, uniqueId: 120 })
    expect(nonSoj.stillHas).toBe(false)
    expect(nonSoj.sojCount).toBe(0)
    expect(nonSoj.walkState).toBe(0)
    expect(nonSoj.pkts5A).toHaveLength(0)

    // Default-false + SoJ: sold, counter untouched, 0 packets
    const disabled = runMerchantSell({ enabled: false, diff: 2, uniqueId: 122 })
    expect(disabled.stillHas).toBe(false)
    expect(disabled.sojCount).toBe(0)
    expect(disabled.walkState).toBe(0)
    expect(disabled.pkts5A).toHaveLength(0)

    // Normal enabled + SoJ: emits 0x11 counter broadcast only; never triggers Hell walk (0x12)
    const normal = runMerchantSell({ enabled: true, diff: 0, uniqueId: 122 })
    expect(normal.stillHas).toBe(false)
    expect(normal.sojCount).toBe(100)
    expect(normal.walkState).toBe(0)
    expect(normal.pkts5A).toHaveLength(1)
    expect(normal.pkts5A[0]![1]).toBe(0x11)

    // Real 2-client session: pGame+0x8C === 2 and both clients receive both 0x5A packets
    const multi = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 1,
      act: 0,
      initSeed: 42,
      enableBattleNetEvents: true,
      initialSojCount: 99,
      walkThreshold: 100,
    })
    const conn2 = multi.bridge.connectD2gsAdapter({ defaultCharName: 'OracleTwo', defaultCharClass: 3 })
    for (let i = 0; i < 4; i++) multi.bridge.stepFrame()
    expect(multi.m.u32((multi.pGame + 0x8c) >>> 0)).toBe(2)
    multi.bridge.drainUncompressedS2CPackets(multi.clientId)
    multi.bridge.drainUncompressedS2CPackets(conn2.handle.clientId)
    const sale = multi.bridge.recordBattleNetSojSale(1)
    expect(sale.triggeredWalk).toBe(true)
    multi.bridge.stepFrame()
    const c1 = multi.bridge.drainUncompressedS2CPackets(multi.clientId).filter((r) => r.bytes[0] === 0x5a)
    const c2 = multi.bridge
      .drainUncompressedS2CPackets(conn2.handle.clientId)
      .filter((r) => r.bytes[0] === 0x5a)
    expect(c1).toHaveLength(2)
    expect(c2).toHaveLength(2)
  }, 90_000)

  it('4. Layer 3 DRLG preset-anchor auto-spawn (L134/L136), 0x6FD0AA30 N*std + Torch Hydra 10/10, selective 0xB8 despawn & concurrent multi-bridge isolation', () => {
    // L134 real DRLG preset anchor (seed=42 -> (42%3)+3 = 3): enabled spawns 708, disabled spawns none
    const l134Off = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 134,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: false,
    })
    const l134On = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 134,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
    })
    expect(listMonstersInLevel(l134Off.bridge, 134).filter((u) => u.cls === 708)).toHaveLength(0)
    expect(listMonstersInLevel(l134On.bridge, 134).filter((u) => u.cls === 708)).toHaveLength(1)

    // L136 real DRLG Gibbet 0x1A anchor + concurrent bridge isolation (bOn active alongside bOff!)
    const bOn = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 136,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
      initialSojCount: 99,
      walkThreshold: 100,
    })
    const bOff = bootBridge({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 136,
      act: 4,
      initSeed: 42,
      // omitted -> default false!
    })
    expect(
      listMonstersInLevel(bOn.bridge, 136)
        .filter((u) => u.cls === 704 || u.cls === 705 || u.cls === 709)
        .map((u) => u.cls)
        .sort((a, c) => a - c),
    ).toEqual([704, 705, 709])
    expect(
      listMonstersInLevel(bOff.bridge, 136).filter((u) => u.cls === 704 || u.cls === 705 || u.cls === 709),
    ).toHaveLength(0)
    // Re-triggering L136 Gibbet does not duplicate spawns
    expect(
      bOn.bridge.battleNetEvents.onPresetUnit(136, { unitType: 2, classId: 0x1a, x: 100, y: 100 }).bossSpawns,
    ).toHaveLength(0)

    // Trigger walk on bOn -> must NOT leak to bOff's SuperUnique spawn or SoJ counter or AI hook
    expect(bOn.bridge.recordBattleNetSojSale(1).triggeredWalk).toBe(true)
    expect(bOff.bridge.recordBattleNetSojSale(1).accepted).toBe(false)
    const offRoom = UNITS_GetRoom113c(bOff.m, bOff.pPlayer) >>> 0
    const offSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
      bOff.m,
      bOff.pGame,
      offRoom,
      (UNITS_GetX113c(bOff.m, bOff.pPlayer) + 2) | 0,
      UNITS_GetY113c(bOff.m, bOff.pPlayer) | 0,
      0,
    )
    expect(offSu).toBeGreaterThan(0)
    expect(bOff.m.u32((offSu + 0x04) >>> 0)).not.toBe(333)

    // Direct AI_RunMonsterAI113c on bOff does NOT invoke bOn's registered Prime Evil AI hook
    const { pMonster: pOff709 } = bOff.bridge.spawnOracleMonster(709, 2, 0, 4, 0)
    const origOnDecide = bOn.bridge.battleNetEvents.decidePrimeEvilAi.bind(bOn.bridge.battleNetEvents)
    let leakedCalls = 0
    bOn.bridge.battleNetEvents.decidePrimeEvilAi = (inp) => {
      leakedCalls++
      return origOnDecide(inp)
    }
    AI_RunMonsterAI113c(bOff.m, bOff.pGame, pOff709, 0, 0)
    bOff.bridge.stepFrame()
    AI_RunMonsterAI113c(bOff.m, bOff.pGame, pOff709, 0, 0)
    expect(leakedCalls).toBe(0)
    expect(bOff.m.u32((pOff709 + 0x10) >>> 0)).toBe(1)

    // 0x6FD0AA30 with pGame+0x8C = 3: drops nothing on kills 1 & 2, then 1x cm2 #400 (Hydra 10/10) + 3x std on kill 3
    const { pMonster: pM } = bOn.bridge.spawnOracleMonster(704, 3, 0, 6, 0)
    const { pMonster: pD } = bOn.bridge.spawnOracleMonster(705, 3, 2, 6, 0)
    const { pMonster: pB } = bOn.bridge.spawnOracleMonster(709, 0, 3, 6, 0)
    const findGroundByCode = (code: string) => {
      const found: Array<{ qual: number; fileIdx: number; hydra: number }> = []
      for (let b = 0; b < 128; b++) {
        let pi = bOn.m.u32((bOn.pGame + 0x1720 + (b << 2)) >>> 0) >>> 0
        let g = 0
        while (pi !== 0 && g++ < 512) {
          if (bOn.m.u32((pi + 0x10) >>> 0) === 3 && decodeFourCc(ITEMS_GetBaseCode113c(bOn.m, pi)) === code) {
            found.push({
              qual: ITEMS_GetItemQuality113c(bOn.m, pi),
              fileIdx: ITEMS_GetItemCell113c(bOn.m, pi),
              hydra: STATLIST_GetUnitStat113c(bOn.m, pi, 204, (62 << 6) | 30) >>> 0,
            })
          }
          pi = bOn.m.u32((pi + 0xe4) >>> 0) >>> 0
        }
      }
      return found
    }
    bOn.m.setU32((bOn.pGame + 0x8c) >>> 0, 3)
    QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c(bOn.m, bOn.pGame, pM)
    QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c(bOn.m, bOn.pGame, pD)
    expect(findGroundByCode('cm2')).toHaveLength(0)
    expect(findGroundByCode('std')).toHaveLength(0)
    QUESTS_OnUberTristramBossKilledDropTorchAndStandards_6FD0AA30_113c(bOn.m, bOn.pGame, pB)
    const torches = findGroundByCode('cm2')
    const standards = findGroundByCode('std')
    expect(torches).toHaveLength(1)
    expect(torches[0]!.qual).toBe(7)
    expect(torches[0]!.fileIdx).toBe(400)
    expect(torches[0]!.hydra & 0xff).toBe(10)
    expect((torches[0]!.hydra >> 8) & 0xff).toBe(10)
    expect(standards).toHaveLength(3)
    expect(standards.every((s) => s.qual === 7)).toBe(true)

    // Victory despawn: tagged 0xB8 dies on bOn, untagged survives on bOn; bOff tagged 0xB8 stays alive even with all 3 kill bits!
    const { pMonster: pPlain } = bOn.bridge.spawnOracleMonster(725, -4, 0, 6, 0)
    const { pMonster: pTagged } = bOn.bridge.spawnOracleMonster(726, -4, 2, 6, 0)
    STATES_ToggleGfxStateFlag113c(bOn.m, pTagged, UBER_SKILLS_AND_STATES_113C.STATE_UBERMINION, 1)
    bOn.bridge.stepFrame()
    expect(bOn.m.u32((pTagged + 0x10) >>> 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(bOn.m, pTagged, 6, 0)).toBe(0)
    expect(bOn.m.u32((pPlain + 0x10) >>> 0)).not.toBe(0)
    expect(STATLIST_GetUnitStat113c(bOn.m, pPlain, 6, 0)).toBeGreaterThan(0)

    const { pMonster: pOffTagged } = bOff.bridge.spawnOracleMonster(726, -4, 2, 6, 0)
    STATES_ToggleGfxStateFlag113c(bOff.m, pOffTagged, UBER_SKILLS_AND_STATES_113C.STATE_UBERMINION, 1)
    bOff.m.setU32((bOff.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_BAAL) >>> 0, 1)
    bOff.m.setU32((bOff.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_DIABLO) >>> 0, 1)
    bOff.m.setU32((bOff.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_MEPHISTO) >>> 0, 1)
    bOff.bridge.stepFrame()
    expect(bOff.m.u32((pOffTagged + 0x10) >>> 0)).not.toBe(0)
    expect(STATLIST_GetUnitStat113c(bOff.m, pOffTagged, 6, 0)).toBeGreaterThan(0)
  }, 90_000)

  it('5. Adversarial run-headless-oracle.sh flattener & bundle parser rejection on malformed spawn directives', () => {
    const work = mkdtempSync(join(tmpdir(), 'k9-chal-neg-'))
    try {
      const script = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
      const base = {
        name: 'chal-neg',
        d2s: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
        difficulty: 2,
        mapSeed: 42,
        frames: 20,
        oracleS2cOutOfFrame: true,
      }
      const malformed: Array<{ readonly label: string; readonly scen: Record<string, unknown> }> = [
        { label: 'mon maxRadius=0', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 0, 0]] } },
        { label: 'mon maxRadius=-2', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, -2, 0]] } },
        { label: 'mon maxRadius=65', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 65, 0]] } },
        { label: 'mon classId=-1', scen: { ...base, oracleSpawnMonster: [[5, -1, 1, 0, 4, 0]] } },
        { label: 'mon classId=734', scen: { ...base, oracleSpawnMonster: [[5, 734, 1, 0, 4, 0]] } },
        {
          label: 'mon >64 entries',
          scen: { ...base, oracleSpawnMonster: Array.from({ length: 65 }, () => [5, 333, 1, 0, 4, 0]) },
        },
        { label: 'mon truncated tuple', scen: { ...base, oracleSpawnMonster: [[5, 333, 1]] } },
        { label: 'mon extra tuple', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 4, 0, 0]] } },
        { label: 'mon shell injection', scen: { ...base, oracleSpawnMonster: [['5;id', 333, 1, 0, 4, 0]] } },
        { label: 'mon newline injection', scen: { ...base, oracleSpawnMonster: [['5\nquit', 333, 1, 0, 4, 0]] } },
        { label: 'mon float dx', scen: { ...base, oracleSpawnMonster: [[5, 333, 1.5, 0, 4, 0]] } },
        { label: 'mon bool flag', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 4, true]] } },
        { label: 'mon flags=-1', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 4, -1]] } },
        { label: 'mon flags=0x10000', scen: { ...base, oracleSpawnMonster: [[5, 333, 1, 0, 4, 0x10000]] } },
        { label: 'mon dx=257', scen: { ...base, oracleSpawnMonster: [[5, 333, 257, 0, 4, 0]] } },
        { label: 'mon frame=2', scen: { ...base, oracleSpawnMonster: [[2, 333, 1, 0, 4, 0]] } },
        { label: 'mon frame>frames', scen: { ...base, oracleSpawnMonster: [[21, 333, 1, 0, 4, 0]] } },
        { label: 'mon unknown key', scen: { ...base, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 0, dy: 0, evil: 1 }] } },
        { label: 'portal destLevel=0', scen: { ...base, oracleSpawnPortal: [[5, 0]] } },
        { label: 'portal destLevel=137', scen: { ...base, oracleSpawnPortal: [[5, 137]] } },
        {
          label: 'portal >16 entries',
          scen: { ...base, oracleSpawnPortal: Array.from({ length: 17 }, () => [5, 133]) },
        },
        { label: 'portal truncated tuple', scen: { ...base, oracleSpawnPortal: [[5]] } },
        { label: 'portal portalClass=58', scen: { ...base, oracleSpawnPortal: [[5, 133, 0, 0, 58, 0]] } },
        { label: 'portal directCoords=2', scen: { ...base, oracleSpawnPortal: [[5, 133, 0, 0, 60, 2]] } },
        { label: 'portal no OOF', scen: { ...base, oracleS2cOutOfFrame: false, oracleSpawnPortal: [[5, 133]] } },
        { label: 'portal non-list', scen: { ...base, oracleSpawnPortal: '5,133' } },
      ]
      for (let i = 0; i < malformed.length; i++) {
        const c = malformed[i]!
        const scenPath = join(work, `bad-${i}.json`)
        const outDir = join(work, `out-${i}`)
        writeFileSync(scenPath, JSON.stringify(c.scen))
        const r = spawnSync('bash', [script, scenPath, outDir], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 15_000,
        })
        expect(r.status, `${c.label}: expected non-zero exit`).not.toBe(0)
        expect((r.stderr + r.stdout).length, `${c.label}: expected diagnostic output`).toBeGreaterThan(0)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }

    // parsePlayRecordingBundle113c rejects malformed spawn arrays & backwards frames
    const sampleBundle = JSON.parse(
      readFileSync(
        resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/k9-uber-diabloclone-annihilus.d2play.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    const sc = sampleBundle.scenario as Record<string, unknown>
    expect(() =>
      parsePlayRecordingBundle113c({
        ...sampleBundle,
        scenario: { ...sc, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 1, dy: 0, maxRadius: 0 }] },
      }),
    ).toThrow(/malformed/i)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...sampleBundle,
        scenario: {
          ...sc,
          oracleSpawnMonster: [
            { frame: 10, classId: 333, dx: 1, dy: 0, maxRadius: 4 },
            { frame: 9, classId: 333, dx: 1, dy: 0, maxRadius: 4 },
          ],
        },
      }),
    ).toThrow(/backwards/i)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...sampleBundle,
        scenario: { ...sc, oracleSpawnPortal: [{ frame: 5, destLevel: 136, directCoords: 2 }] },
      }),
    ).toThrow(/malformed/i)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...sampleBundle,
        scenario: { ...sc, oracleSpawnMonster: [{ frame: 5, classId: 333, dx: 1, dy: 0, flags: 0x10000 }] },
      }),
    ).toThrow(/malformed/i)
  }, 60_000)

  it('6. 5/5 K9-UBERS substance audit (S2C 0xAC 31/31 classes, genuine >600k HP kills, C2S 0x13 Obj 60 entry, L136 TP block, 3/3 legal .d2s saves)', () => {
    const recDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
    const specs = [
      { name: 'k9-uber-l133-matrons-den', lvl: 133, bosses: [707], dropCls: [650], viaObj60: true },
      { name: 'k9-uber-l134-forgotten-sands', lvl: 134, bosses: [708], dropCls: [651], viaObj60: true },
      { name: 'k9-uber-l135-furnace-of-pain', lvl: 135, bosses: [706], dropCls: [652], viaObj60: true },
      { name: 'k9-uber-l136-uber-tristram', lvl: 136, bosses: [704, 705, 709], dropCls: [604, 658], viaObj60: true },
      { name: 'k9-uber-diabloclone-annihilus', lvl: 3, bosses: [333], dropCls: [603], viaObj60: false },
    ] as const

    const seen0xAcClasses = new Set<number>()
    const seenT1Classes = new Set<number>()
    const evidences = []
    let sawL136TpRefusalSound = false

    for (const sp of specs) {
      const bundleRaw = JSON.parse(readFileSync(resolve(recDir, `${sp.name}.d2play.json`), 'utf8')) as unknown
      const bundle = parsePlayRecordingBundle113c(bundleRaw)
      expect(bundle.scenario.difficulty).toBe(2)

      // Confirm genuine C2S 0x13 (unitType=2 object interaction) for L133..L136 red portal entry
      if (sp.viaObj60) {
        const hasObjInteract = bundle.scenario.inputs.some(
          (inp) => inp.c2s.startsWith('1302000000'),
        )
        expect(hasObjInteract, `${sp.name}: expected C2S 0x13 object interact on Obj 60`).toBe(true)
      }

      const gz = readFileSync(resolve(recDir, `${sp.name}.dll-trace.ndjson.gz`))
      expect(gz[0]).toBe(0x1f)
      expect(gz[1]).toBe(0x8b)
      expect(gz[3]).toBe(0) // FLG=0x00
      expect(gz.readUInt32LE(4)).toBe(0) // MTIME=0

      const text = gunzipSync(gz).toString('utf8')
      const lines = text.split('\n').filter((l) => l.trim().length > 0)
      const hdr = JSON.parse(lines[0]!) as { s2cOutOfFrame?: boolean; statIds?: number[]; unitFields?: string[] }
      expect(hdr.s2cOutOfFrame).toBe(true)
      const hpIdx = (hdr.unitFields?.length ?? 8) + (hdr.statIds?.indexOf(6) ?? 0)
      const bossPeakHp = new Map<number, number>()
      const bossDecayFrames = new Map<number, number>()
      const bossPrevHp = new Map<number, number>()
      const seenT4 = new Set<number>()
      const droppedClasses = new Set<number>()
      const droppedRows: number[][] = []
      let inL136 = false
      let sawL136Obj59 = false

      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as {
          frame: number
          s2cOverflow?: boolean
          s2cPreOverflow?: boolean
          s2cPostOverflow?: boolean
          t0?: number[][]
          t1?: number[][]
          t2?: number[][]
          t4?: number[][]
          s2c?: Array<string | { hex?: string }>
        }
        expect(row.s2cOverflow ?? false).toBe(false)
        expect(row.s2cPreOverflow ?? false).toBe(false)
        expect(row.s2cPostOverflow ?? false).toBe(false)
        if (row.frame < 3) {
          for (const it of row.t4 ?? []) seenT4.add(it[0]!)
          continue
        }
        for (const it of row.t4 ?? []) {
          if (!seenT4.has(it[0]!)) {
            seenT4.add(it[0]!)
            if (it[2] === 3 || it[2] === 5) {
              droppedClasses.add(it[1]!)
              droppedRows.push(it)
            }
          }
        }
        if (sp.lvl === 136 && (row.t0 ?? []).some((p) => p[7] === 136)) {
          inL136 = true
        }
        if (inL136) {
          for (const o of row.t2 ?? []) {
            if (o[7] === 136 && o[1] === 59) sawL136Obj59 = true
            // Suppressed L136 preset objects must never appear
            if (o[7] === 136) {
              expect([0x1a, 0x10c, 0x10d]).not.toContain(o[1])
            }
          }
        }
        for (const u of row.t1 ?? []) {
          const cid = u[1]!
          seenT1Classes.add(cid)
          if (sp.lvl === 3) expect(cid).not.toBe(266) // zero Flavie
          if ((sp.bosses as readonly number[]).includes(cid)) {
            const hp = (u[hpIdx] ?? 0) >> 8
            if (hp > (bossPeakHp.get(cid) ?? 0)) bossPeakHp.set(cid, hp)
            const prev = bossPrevHp.get(cid)
            if (prev !== undefined && hp < prev) {
              bossDecayFrames.set(cid, (bossDecayFrames.get(cid) ?? 0) + 1)
            }
            bossPrevHp.set(cid, hp)
          }
        }
        for (const entry of row.s2c ?? []) {
          const hex = typeof entry === 'string' ? entry : (entry.hex ?? '')
          if (hex.startsWith('ac') && hex.length >= 26) {
            const lo = Number.parseInt(hex.slice(10, 12), 16)
            const hi = Number.parseInt(hex.slice(12, 14), 16)
            seen0xAcClasses.add(lo | (hi << 8))
          }
          // L136 Town Portal refusal (0x6FCCF4B5) emits S2C 0x2C "I can't" sound 24 (0x0018)
          if (inL136 && hex.startsWith('2c') && hex.length >= 16) {
            const snd = Number.parseInt(hex.slice(12, 14), 16) | (Number.parseInt(hex.slice(14, 16), 16) << 8)
            if (snd === 24) sawL136TpRefusalSound = true
          }
        }
      }
      if (sp.lvl === 136) {
        expect(sawL136Obj59).toBe(false)
        expect(droppedRows.filter((it) => it[1] === 658)).toHaveLength(1)
        const torch = droppedRows.find((it) => it[1] === 604)!
        expect(torch[11]).toBe(7)
        expect(torch[15]).toBe(400)
        expect(torch[12]).toBe(110)
      }
      if (sp.lvl === 3) {
        const anni = droppedRows.find((it) => it[1] === 603)!
        expect(anni[11]).toBe(7)
        expect(anni[15]).toBe(381)
        expect(anni[12]).toBe(110)
      }
      for (const dc of sp.dropCls) {
        expect(droppedClasses.has(dc), `${sp.name}: expected drop class ${dc}`).toBe(true)
      }
      // Every boss starts from genuine Hell HP (>600k) and decays over >=100 combat frames
      for (const bCid of sp.bosses) {
        expect(bossPeakHp.get(bCid) ?? 0, `${sp.name} boss ${bCid} peak HP`).toBeGreaterThan(600_000)
        expect(bossDecayFrames.get(bCid) ?? 0, `${sp.name} boss ${bCid} decay frames`).toBeGreaterThanOrEqual(100)
      }
      const ev = extractTraceEvidence(text, sp.name, {
        difficulty: bundle.scenario.difficulty,
        playersX: bundle.scenario.playersX,
      })
      for (const bCid of sp.bosses) {
        expect(ev.quest.killedMonsterClassIds).toContain(bCid)
      }
      evidences.push(ev)
    }

    expect(sawL136TpRefusalSound).toBe(true)
    // All 31 classes {333, 704..733} verified in BOTH t1 state AND S2C 0xAC wire packets
    for (const cid of ALL_UBER_AND_DCLONE_CLASS_IDS_113C) {
      expect(seenT1Classes.has(cid), `missing t1 class ${cid}`).toBe(true)
      expect(seen0xAcClasses.has(cid), `missing S2C 0xAC class ${cid}`).toBe(true)
    }
    // 723:cr_lancer8 organically spawned in L135 (not in oracleSpawnMonster!)
    const l135Bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(recDir, 'k9-uber-l135-furnace-of-pain.d2play.json'), 'utf8')),
    )
    expect((l135Bundle.scenario.oracleSpawnMonster ?? []).some((m) => m.classId === 723)).toBe(false)

    // Verify full Pandemonium coverage with explicit 1.13c MonAI map (matches D2Game:0x6FD2F088..0x6FD2F0B8)
    const monByHcIdx = new Map([
      [706, { enabled: true, ai: 'UberIzual' }],
      [709, { enabled: true, ai: 'UberBaal' }],
      [704, { enabled: true, ai: 'UberMephisto' }],
      [705, { enabled: true, ai: 'UberDiablo' }],
    ]) as unknown as Parameters<typeof computePandemoniumWorldEventCoverage>[1]
    const cov = computePandemoniumWorldEventCoverage(evidences, monByHcIdx)
    expect(cov.complete).toBe(true)
    expect(cov.levelCoveredIds).toEqual([133, 134, 135, 136])
    expect(cov.classCoveredCount).toBe(31)
    expect(cov.bossKilledCount).toBe(7)
    expect(cov.summonClassCoveredCount).toBe(11)
    expect(cov.monAiCoveredIds).toEqual([144, 145, 146, 147])

    // 3/3 legal real-DLL .d2s saves (ver=96, checksum, Paladin Lv95 stat budget=555, skill budget=94)
    const saveSpecs = [
      { file: 'k9-uber-pal-keysets.d2s', required: ['pk1', 'pk2', 'pk3', 'box', 'tbk'] },
      { file: 'k9-uber-pal-organs.d2s', required: ['dhn', 'bey', 'mbr', 'box', 'tbk'] },
      { file: 'k9-uber-pal-dclone.d2s', required: ['rin', 'box', 'tbk'] },
    ] as const
    for (const ss of saveSpecs) {
      const bytes = new Uint8Array(readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9', ss.file)))
      expect(verifyD2sChecksum(bytes), ss.file).toBe(true)
      const parsed = readD2sSave113c(bytes, tables)
      expect(parsed.version).toBe(96)
      expect(parsed.classId).toBe(3)
      expect(parsed.level).toBe(95)
      expect(parsed.progression).toBe(15)
      const a = parsed.attributes
      expect(a.strength + a.energy + a.dexterity + a.vitality).toBe(85 + 94 * 5)
      expect(a.strength).toBeGreaterThanOrEqual(25)
      expect(a.energy).toBeGreaterThanOrEqual(15)
      expect(a.dexterity).toBeGreaterThanOrEqual(20)
      expect(a.vitality).toBeGreaterThanOrEqual(25)
      expect(a.gold).toBeGreaterThanOrEqual(0)
      const skillVals: number[] = Array.from(parsed.skills as Iterable<number>)
      expect(skillVals.reduce((acc, v) => acc + v, 0)).toBe(94)
      expect(Math.max(...skillVals)).toBeLessThanOrEqual(20)
      const codes = new Set(parsed.items.map((it) => it.code.trim()))
      for (const req of ss.required) {
        expect(codes.has(req), `${ss.file}: missing ${req}`).toBe(true)
      }
    }
  }, 60_000)
})
