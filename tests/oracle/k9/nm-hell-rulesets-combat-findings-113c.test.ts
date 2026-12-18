/**
 * `#2104` (`[K9-10]`) Gate 2 Challenger intentionally-red finding tests (Findings F1, F2, F3).
 *
 * Pins three reproducible defects exposed in the kernel combat/movement code modified by
 * commit `dcad7f4a` (`src/server/game/k2-real-s2c-combat-113c.ts` and `replay-kernel-113c.ts`)
 * against authoritative `D2Game.dll` v1.13c disassembly:
 *
 * - **Finding F1 (HIGH — Fix 3, `D2Game:0x6FCFE1B1..0x6FCFE1F6`)**:
 *   `SUNITDMG_ApplyDamage113c` (`k2-real-s2c-combat-113c.ts:3849`) calls
 *   `effHooks.onDamagedInMeleeEvents(...)` without guarding `bApplyResists === 0`. Because
 *   `stepFallenSliceFrame113c` (`replay-kernel-113c.ts:4210`) installs `buildSliceMeleeCombatHooks113c`
 *   as global `k2DefaultSUnitDmgHooks` and Fix 3 (`replay-kernel-113c.ts:2563-2576`) now dispatches
 *   full defender `UNITEVENT_DAMAGEDINMELEE (1)` via `0x6FC57030`, every `bApplyResists = 1`
 *   non-melee caller inheriting default hooks (e.g. `0x6FCBA7C0` aura pulse, `0x6FC6F370` Corpse
 *   Explosion, `0x6FCC10B0` skill/missile damage) falsely fires events `1` (Frozen Armor / ATD)
 *   and `5` (`DOINGMELEEDAMAGE`) and suppresses events `2` (`DAMAGEDBYMISSILE`) and `6`
 *   (`DOINGMISSILEDAMAGE`) on missile hits `(dwHitFlags & 0x20) !== 0`.
 *
 * - **Finding F2 (MEDIUM — Fix 2, `D2Game:0x6FCFC0B0` non-`dllAbi` rewrite)**:
 *   `SUNITDMG_ApplyResistancesAndAbsorb113c` (`k2-real-s2c-combat-113c.ts:8013-8172`) diverges
 *   from `D2Game:0x6FCFC17F..0x6FCFC46E` (and its own `dllAbi = true` sibling):
 *   - **F2a**: dispatches `event 0x0b` (Bone Armor / Energy Shield / Cyclone Armor) at line 8025
 *     BEFORE PvP/pet multiplier scaling (`0x6FCFC17F` scales FIRST, then `0x6FCFC46E` fires `0x0b`).
 *   - **F2b**: scales with `mulDiv113c(pvpMult, v, 1000)` instead of `scaleDivRatio(v, mult, 100)`
 *     (truncating hundreds for all `v > 0x100000` in PvP 17%, Hell Merc-vs-Boss 25%, Boss-vs-Merc
 *     200%, and Boss-vs-Pet 400%), and skips PvP pre-scaling of Rows 9..11 (`+0x38/+0x3C/+0x40`)
 *     when `!bAttNonHireMon`.
 *   - **F2c**: resolves `pResGame` from explicit `pDmgArg` at lines 8013-8020 but does not pass it
 *     to `SUNITDMG_GetEffectiveResistance113c` at line 8113, silently dropping NM/Hell resist
 *     penalties whenever `pDefender + 0x80 === 0`.
 *
 * - **Finding F3 (MINOR/MEDIUM — Fix 5, `D2Game:0x6FC9865E` / `0x6FC99BB8` non-hydrated fallbacks)**:
 *   - `startPlayerWalkOrRun113c` (`replay-kernel-113c.ts:3254, 3281`) downgrades `moveMode` to WALK
 *     via `effRun`, but line 3281 still adds `(isRun ? 50 : 0)` to velocity (WALK mode at RUN speed).
 *   - `stepFallenSliceFrame113c` (`replay-kernel-113c.ts:4377-4378`) sets `dwAnimMode` to WALK on
 *     stamina exhaustion in the non-hydrated branch without lowering path velocity.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { PATH_GetVelocity113c } from '../../../src/server/common/path.ts'
import {
  STATLIST_AllocList113c,
  STATLIST_GetUnitStat113c,
  STATLIST_InsertSubList113c,
  STATLIST_SetStat113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
} from '../../../src/server/common/statlist.ts'
import { registerFrameDmgObserver113c } from '../../../src/server/game/frame-observers-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { UNITEVENT_RegisterTimerOrItemEventNode113c } from '../../../src/server/game/k2-gap-itemdef-113c.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  type SUnitDmgHooks113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PETS_GetFirstPetUnitByType_6FCB6A40_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import {
  buildSliceC2SCallees113c,
  type FallenSliceWorld113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import { D2DynamicPathStrc } from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c, SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  getDefault113cItemDataTables,
  type ItemDataTables,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { readActiveUnits } from '../../../tools/oracle/bot/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVES_K9 = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

let tables: ItemDataTables
let resolveAreaBootstrap: ReturnType<typeof createAreaBootstrapResolver>

function loadTruncatedBundle(name: string, maxFrames: number): PlayRecordingBundle113c {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  return {
    ...bundle,
    scenario: {
      ...bundle.scenario,
      frames: maxFrames,
      inputs: bundle.scenario.inputs.filter((x) => x.frame <= maxFrames),
    },
  }
}

function setEffectiveStat(m: Memory113c, pUnit: number, statId: number, target: number): void {
  STATLIST_SetUnitStat113c(m, pUnit, statId, 0, 0)
  const gearDelta = STATLIST_GetUnitStat113c(m, pUnit, statId, 0) | 0
  STATLIST_SetUnitStat113c(m, pUnit, statId, (target - gearDelta) | 0, 0)
}

beforeAll(async () => {
  tables = getDefault113cItemDataTables()
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
}, 30_000)

describe('[#2104 Finding F1] D2Game:0x6FCFE1B1 bApplyResists=1 must NOT dispatch melee events 1/5 or suppress missile events 2/6', () => {
  it('does not trigger Frozen Armor / ATD (event 1) or attacker event 5 on bApplyResists=1 hits under live k2DefaultSUnitDmgHooks, and dispatches missile events 2 & 6', () => {
    let sliceHooks: SUnitDmgHooks113c | undefined
    registerFrameDmgObserver113c(() => {
      if (sliceHooks === undefined) {
        const h = getDefaultSUnitDmgHooks113c()
        if (h?.onDamagedInMeleeEvents !== undefined) sliceHooks = h
      }
    })

    let checked = false
    let freezeOnMissile = -1
    let freezeOnDirectSpell = -1
    let atdHpDeltaOnMissile = -1
    let ev2FiredOnMissile = -1
    let ev6FiredOnMissile = -1
    let ev5FiredOnMissile = -1

    try {
      replayPlayRecording113c(loadTruncatedBundle('k9-rules-hell-sorc-immunes-chill-static', 385), {
        resolveAreaBootstrap,
        tables,
        onFrame: (adapter) => {
          if (checked || adapter.bridge.frame < 380 || sliceHooks === undefined) return
          checked = true
          const m = adapter.bridge.m
          const g = adapter.bridge.pGame
          const pPlr = adapter.handle.getPlayerPtr()
          const pool = readActiveUnits(adapter)
            .monsters.map((u) => ({ ...u, ptr: SUNIT_GetServerUnit113c(m, g, 1, u.unitId) >>> 0 }))
            .filter(
              (u) =>
                u.ptr !== 0 &&
                u.classId < 140 &&
                m.u32((u.ptr + 0x10) >>> 0) !== 0 &&
                m.u32((u.ptr + 0x10) >>> 0) !== 12 &&
                (STATLIST_GetUnitStat113c(m, u.ptr, 43, 0) | 0) < 100 &&
                STATES_CheckState113c(m, u.ptr, 1) === 0,
            )
          expect(pool.length).toBeGreaterThanOrEqual(6)

          const pD = m.alloc(0x70)
          STATLIST_SetUnitStat113c(m, pPlr, 7, 5000 << 8, 0)
          STATLIST_SetUnitStat113c(m, pPlr, 6, 5000 << 8, 0)
          const origHead = m.u32((pPlr + 0x90) >>> 0) >>> 0
          const prevHooks = getDefaultSUnitDmgHooks113c()
          setDefaultSUnitDmgHooks113c(sliceHooks)
          try {
            // 1. Live Frozen Armor (event 1 -> 0x6FC62C70) vs bApplyResists=1 missile (dwHitFlags=0x20).
            const m0 = pool[0]!.ptr
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m0, pPlr, pD, 1, undefined, 1)
            freezeOnMissile = STATES_CheckState113c(m, m0, 1)

            // 2. Live Frozen Armor vs bApplyResists=1 direct spell / aura pulse / Corpse Explosion (dwHitFlags=0x00).
            const m1 = pool[1]!.ptr
            m.fill(pD, 0x70, 0)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m1, pPlr, pD, 1, undefined, 1)
            freezeOnDirectSpell = STATES_CheckState113c(m, m1, 1)

            // 3. Defender ATD (event 1 -> 0x6FCCD6C0) vs bApplyResists=1 missile must reflect 0 damage.
            const m2 = pool[2]!.ptr
            const m2HpBefore = STATLIST_GetUnitStat113c(m, m2, 6, 0) | 0
            m.setU32((pPlr + 0x90) >>> 0, 0)
            UNITEVENT_RegisterTimerOrItemEventNode113c(m, pPlr, g, 1, 0, 0, 0x6fccd6c0, 1, 910)
            STATLIST_SetUnitStat113c(m, pPlr, 78, 100, 0)
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m2, pPlr, pD, 1, undefined, 1)
            atdHpDeltaOnMissile = m2HpBefore - (STATLIST_GetUnitStat113c(m, m2, 6, 0) | 0)

            // 4. Defender UNITEVENT_DAMAGEDBYMISSILE (event 2) MUST fire on bApplyResists=1, dwHitFlags=0x20.
            const m3 = pool[3]!.ptr
            m.setU32((pPlr + 0x90) >>> 0, 0)
            UNITEVENT_RegisterTimerOrItemEventNode113c(m, pPlr, g, 2, 40, 10, 0x6fc62c70, 1, 911)
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m3, pPlr, pD, 1, undefined, 1)
            ev2FiredOnMissile = STATES_CheckState113c(m, m3, 1)

            // 5. Attacker UNITEVENT_DOINGMISSILEDAMAGE (event 6) MUST fire, while event 5 MUST NOT fire.
            const m4 = pool[4]!.ptr
            m.setU32((pPlr + 0x90) >>> 0, 0)
            UNITEVENT_RegisterTimerOrItemEventNode113c(m, pPlr, g, 6, 40, 10, 0x6fc62c70, 1, 912)
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, pPlr, m4, pD, 1, undefined, 1)
            ev6FiredOnMissile = STATES_CheckState113c(m, m4, 1)

            const m5 = pool[5]!.ptr
            m.setU32((pPlr + 0x90) >>> 0, 0)
            UNITEVENT_RegisterTimerOrItemEventNode113c(m, pPlr, g, 5, 40, 10, 0x6fc62c70, 1, 913)
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x01)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, pPlr, m5, pD, 1, undefined, 1)
            ev5FiredOnMissile = STATES_CheckState113c(m, m5, 1)
          } finally {
            m.setU32((pPlr + 0x90) >>> 0, origHead)
            setDefaultSUnitDmgHooks113c(prevHooks)
          }
        },
      })
    } finally {
      registerFrameDmgObserver113c(null)
    }

    expect(checked).toBe(true)
    expect({
      freezeOnMissile,
      freezeOnDirectSpell,
      atdHpDeltaOnMissile,
      ev2FiredOnMissile: ev2FiredOnMissile !== 0,
      ev6FiredOnMissile: ev6FiredOnMissile !== 0,
      ev5FiredOnMissile,
    }).toEqual({
      freezeOnMissile: 0,
      freezeOnDirectSpell: 0,
      atdHpDeltaOnMissile: 0,
      ev2FiredOnMissile: true,
      ev6FiredOnMissile: true,
      ev5FiredOnMissile: 0,
    })
  }, 30_000)
})

describe('[#2104 Finding F2] D2Game:0x6FCFC0B0 non-dllAbi parity vs dllAbi (event 0x0b order, /100 scaling, Rows 9..11, pResGame)', () => {
  it('F2a: applies PvP/pet multiplier (0x6FCFC17F) BEFORE event 0x0b Bone Armor (0x6FCFC46E)', () => {
    const rawNm = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const setup = () => {
      const ad = new LocalKernelD2gsAdapter113c({
        charName: 'BonePvp',
        d2s: rawNm,
        difficulty: 2,
        mapSeed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const m = ad.bridge.m
      const g = ad.bridge.pGame
      const p = ad.handle.getPlayerPtr()
      setEffectiveStat(m, p, 34, 0)
      setEffectiveStat(m, p, 36, 0)
      const pt = m.u32(m.u32(0x6fd1829c)) >>> 0
      const pSk = (m.u32((pt + 0xb98) >>> 0) + 68 * 0x23c) >>> 0 // Bone Armor
      const auraSt = m.u16((pSk + 0x80) >>> 0)
      const curSt = m.u16((pSk + 0x54) >>> 0)
      const maxSt = m.u16((pSk + 0x56) >>> 0)
      const pSl = STATLIST_AllocList113c(m, 0, 0, 0, 1, 0) >>> 0
      STATLIST_SetState113c(m, pSl, auraSt)
      STATES_ToggleGfxStateFlag113c(m, p, auraSt, 1)
      STATLIST_SetStat113c(m, pSl, maxSt, 100 << 8, 0)
      STATLIST_SetStat113c(m, pSl, curSt, 100 << 8, 0)
      STATLIST_InsertSubList113c(m, m.u32((p + 0x5c) >>> 0) >>> 0, pSl)
      UNITEVENT_RegisterTimerOrItemEventNode113c(m, p, g, 0x0b, 68, 1, 0x6fc6dfe0, 1, 1)
      const att = m.alloc(0x100)
      m.fill(att, 0x100, 0)
      m.setU32(att, 0) // UNIT_PLAYER -> 17% PvP mult
      m.setU32((att + 0x0c) >>> 0, 99)
      m.setU32((att + 0x80) >>> 0, g)
      const dmg = m.alloc(0x70)
      m.fill(dmg, 0x70, 0)
      m.setU32((dmg + 0x08) >>> 0, 200 << 8) // 17% of 200 = 34 << 8 (absorbed by 100 << 8 -> 66 << 8 left)
      return { m, g, p, att, dmg, curSt }
    }

    const dll = setup()
    const non = setup()
    const totDll = SUNITDMG_ApplyResistancesAndAbsorb113c(dll.m, dll.g, dll.att, dll.p, dll.dmg, true) | 0
    const totNon = SUNITDMG_ApplyResistancesAndAbsorb113c(non.m, non.att, non.p, non.dmg, non.g, false) | 0
    const remDll = STATLIST_GetUnitStat113c(dll.m, dll.p, dll.curSt, 0) | 0
    const remNon = STATLIST_GetUnitStat113c(non.m, non.p, non.curSt, 0) | 0

    expect(totDll).toBe(0)
    expect(remDll).toBe(66 << 8)
    expect(totNon, 'non-dllAbi must scale 200->34 before Bone Armor absorbs it').toBe(totDll)
    expect(remNon, 'Bone Armor remaining must be 66<<8 (not shattered to 0)').toBe(remDll)
  })

  it('F2b: uses /100 truncation (not /1000) for v > 0x100000 across PvP (17%), Merc-vs-Boss (25%), Boss-vs-Merc (200%), Boss-vs-Pet (400%) and scales Rows 9..11', () => {
    const mercD2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-core-merc-a5-prehired.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'ScaleDiff',
      d2s: mercD2s,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    ad.bridge.stepFrame()
    const m = ad.bridge.m as SparseMemory113c
    const g = ad.bridge.pGame
    const pPlr = ad.handle.getPlayerPtr()
    const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlr, 7, 0, g) >>> 0
    setEffectiveStat(m, pPlr, 34, 0)
    setEffectiveStat(m, pPlr, 36, 0)
    setEffectiveStat(m, pMerc, 34, 0)
    setEffectiveStat(m, pMerc, 36, 0)

    const pAttPlr = m.alloc(0x100)
    m.fill(pAttPlr, 0x100, 0)
    m.setU32(pAttPlr, 0)
    m.setU32((pAttPlr + 0x0c) >>> 0, 2)
    m.setU32((pAttPlr + 0x80) >>> 0, g)

    const pBoss = m.alloc(0x100)
    m.fill(pBoss, 0x100, 0)
    m.setU32(pBoss, 1)
    m.setU32((pBoss + 0x04) >>> 0, 156) // Andariel (act boss)
    m.setU32((pBoss + 0x0c) >>> 0, 999)
    m.setU32((pBoss + 0x80) >>> 0, g)

    const pPet = m.alloc(0x100)
    m.fill(pPet, 0x100, 0)
    m.setU32(pPet, 1)
    m.setU32((pPet + 0x04) >>> 0, 363)
    m.setU32((pPet + 0x0c) >>> 0, 998)
    m.setU32((pPet + 0x80) >>> 0, g)
    m.setU32((pPet + 0xc4) >>> 0, 0x80000000)

    const pD1 = m.alloc(0x70)
    const pD2 = m.alloc(0x70)
    const dllOut: Record<string, number> = {}
    const nonDllOut: Record<string, number> = {}
    for (const [label, att, def, wantPhys] of [
      ['pvp17_phys', pAttPlr, pPlr, 178_313],
      ['hellMercVsBoss25_phys', pMerc, pBoss, 262_225],
      ['hellBossVsMerc200_phys', pBoss, pMerc, 2_097_800],
      ['hellBossVsPet400_phys', pBoss, pPet, 4_195_600],
    ] as const) {
      m.fill(pD1, 0x70, 0)
      m.fill(pD2, 0x70, 0)
      m.setU32((pD1 + 0x08) >>> 0, 0x100190)
      m.setU32((pD2 + 0x08) >>> 0, 0x100190)
      m.setU32((pD1 + 0x38) >>> 0, 10_000)
      m.setU32((pD2 + 0x38) >>> 0, 10_000)
      m.setU32((pD1 + 0x3c) >>> 0, 10_000)
      m.setU32((pD2 + 0x3c) >>> 0, 10_000)
      m.setU32((pD1 + 0x40) >>> 0, 10_000)
      m.setU32((pD2 + 0x40) >>> 0, 10_000)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, g, att, def, pD1, true)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, att, def, pD2, g, false)
      expect(m.u32((pD1 + 0x08) >>> 0) | 0, `${label} dllAbi`).toBe(wantPhys)
      dllOut[label] = m.u32((pD1 + 0x08) >>> 0) | 0
      nonDllOut[label] = m.u32((pD2 + 0x08) >>> 0) | 0
      if (label === 'pvp17_phys') {
        dllOut['pvp17_row9_ll'] = m.u32((pD1 + 0x38) >>> 0) | 0
        nonDllOut['pvp17_row9_ll'] = m.u32((pD2 + 0x38) >>> 0) | 0
        dllOut['pvp17_row10_ml'] = m.u32((pD1 + 0x3c) >>> 0) | 0
        nonDllOut['pvp17_row10_ml'] = m.u32((pD2 + 0x3c) >>> 0) | 0
        dllOut['pvp17_row11_sl'] = m.u32((pD1 + 0x40) >>> 0) | 0
        nonDllOut['pvp17_row11_sl'] = m.u32((pD2 + 0x40) >>> 0) | 0
      }
    }
    expect(nonDllOut).toEqual(dllOut)
  })

  it('F2c: forwards explicit pGame (pResGame) to SUNITDMG_GetEffectiveResistance113c when pDefender+0x80 == 0', () => {
    const rawNm = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'ResGame',
      d2s: rawNm,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const m = ad.bridge.m
    const g = ad.bridge.pGame
    const pPlr = ad.handle.getPlayerPtr()
    const pMon = SUNIT_GetServerUnit113c(m, g, 1, readActiveUnits(ad).monsters[0]!.unitId) >>> 0
    m.setU32((pMon + 0x04) >>> 0, 0)
    m.setU32((pMon + 0xc4) >>> 0, (m.u32((pMon + 0xc4) >>> 0) & 0x7fffffff) >>> 0)

    const savedDefGame = m.u32((pPlr + 0x80) >>> 0) >>> 0
    const pD1 = m.alloc(0x70)
    const pD2 = m.alloc(0x70)
    m.fill(pD1, 0x70, 0)
    m.fill(pD2, 0x70, 0)
    m.setU32((pD1 + 0x40) >>> 0, 30_078)
    m.setU32((pD2 + 0x40) >>> 0, 30_078)
    try {
      m.setU32((pPlr + 0x80) >>> 0, 0)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, g, pMon, pPlr, pD1, true)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMon, pPlr, pD2, g, false)
    } finally {
      m.setU32((pPlr + 0x80) >>> 0, savedDefGame)
    }
    expect(m.u32((pD1 + 0x40) >>> 0) | 0).toBe(60_156)
    expect(m.u32((pD2 + 0x40) >>> 0) | 0, 'non-dllAbi must use pResGame for Hell 2.0x drain').toBe(60_156)
  })
})

describe('[#2104 Finding F3] Fix 5 non-hydrated stamina==0 RUN->WALK fallbacks must apply WALK velocity', () => {
  it('F3a: startPlayerWalkOrRun113c non-hydrated fallback uses effRun (not isRun) for velocity when stamina == 0', () => {
    const rawNm = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'NonHydStart',
      d2s: rawNm,
      difficulty: 1,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    ad.bridge.stepFrame()
    const m = ad.bridge.m
    const p = ad.handle.getPlayerPtr()
    const pPath = m.u32((p + 0x2c) >>> 0) >>> 0
    const px = m.get(pPath, D2DynamicPathStrc.wPosX)
    const py = m.get(pPath, D2DynamicPathStrc.wPosY)
    const sliceWorld = (ad.bridge as unknown as { sliceWorld: FallenSliceWorld113c }).sliceWorld
    const callees = buildSliceC2SCallees113c(sliceWorld)
    const onStartWalkOrRun = callees.onStartWalkOrRun
    expect(onStartWalkOrRun).toBeDefined()

    const savedAnim = m.u32(0x6fdf0b4c) >>> 0
    let walkVel = 0
    let runZeroMode = 0
    let runZeroVel = 0
    try {
      m.setU32(0x6fdf0b4c, 0)
      STATLIST_SetUnitStat113c(m, p, 10, 0, 0)
      onStartWalkOrRun!(m, ad.bridge.pGame, p, 2, px + 4, py, 0)
      walkVel = PATH_GetVelocity113c(m, pPath)

      STATLIST_SetUnitStat113c(m, p, 10, 0, 0)
      onStartWalkOrRun!(m, ad.bridge.pGame, p, 3, px + 4, py, 0)
      runZeroMode = m.u32((p + 0x10) >>> 0)
      runZeroVel = PATH_GetVelocity113c(m, pPath)
    } finally {
      m.setU32(0x6fdf0b4c, savedAnim)
    }
    expect(runZeroMode).toBe(6)
    expect(runZeroVel, 'downgraded WALK mode must not keep RUN velocity (+50%)').toBe(walkVel)
  })

  it('F3b: stepFallenSliceFrame113c non-hydrated stamina exhaustion lowers path velocity alongside PLRMODE_WALK', () => {
    let preVel = 0
    let postMode = 0
    let postVel = 0
    let savedAnim = 0
    let patched = false
    replayPlayRecording113c(loadTruncatedBundle('k9-rules-nm-death-xp-corpse', 242), {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const m = adapter.bridge.m
        const p = adapter.handle.getPlayerPtr()
        const pPath = m.u32((p + 0x2c) >>> 0) >>> 0
        if (adapter.bridge.frame === 240) {
          preVel = PATH_GetVelocity113c(m, pPath)
          STATLIST_SetUnitStat113c(m, p, 10, 1, 0)
          savedAnim = m.u32(0x6fdf0b4c) >>> 0
          m.setU32(0x6fdf0b4c, 0)
          patched = true
        } else if (adapter.bridge.frame === 241 && patched) {
          postMode = m.u32((p + 0x10) >>> 0)
          postVel = PATH_GetVelocity113c(m, pPath)
          m.setU32(0x6fdf0b4c, savedAnim)
          patched = false
        }
      },
      onAfterReplay: (adapter) => {
        if (patched) adapter.bridge.m.setU32(0x6fdf0b4c, savedAnim)
      },
    })
    expect(postMode).toBe(2)
    expect(postVel, 'non-hydrated RUN->WALK step must reduce velocity below RUN speed').toBeLessThan(preVel)
  }, 30_000)
})
