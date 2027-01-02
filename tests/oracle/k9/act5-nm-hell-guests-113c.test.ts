/**
 * `#2105` (`[K9-11]`): Act 5 Nightmare & Hell Guest Monster Sweep (`K9-A5NMH`) verification &
 * permanent kernel regression tests.
 *
 * Covers:
 * 1. 100% zero-divergence F3+ real-DLL coverage of all 150 required Act 5 NM/Hell guest monsters
 *    (`143` spawnable `L110..L131` `nmon1..10` incl. Normal-unspawnable `L110 [575, 580, 605]` and
 *    Blizzard first-match `617:cr_lancer8`, excl. `isSpawn=0` `[540..542]`, plus all `7` guest
 *    minions `[642:fallen6, 643:fallen7, 644:fallen8, 671:zealot4, 672:zealot5, 699:dkfig1,
 *    700:dkfig2]`), across both Nightmare (`difficulty=1`) and Hell (`difficulty=2`) traces and all
 *    20 active Act 5 NM/Hell levels, plus global enabled non-NPC monster lift (`>= 470 / 644`).
 * 2. Strict `requireComplete: true` gate (`checkAct5GuestCoverageGate`) fails closed when any
 *    required guest monster, L110 unlocked class, guest minion, difficulty, or cell is missing or
 *    diverged, and never credits Normal-only (`difficulty=0`) traces.
 * 3. Permanent kernel parity regressions for the bugs discovered and fixed during `#2105`:
 *    - RC1 (`D2Game:0x6FCFE1A5..0x6FCFE1F6` + `0x6FC62C70`): replay-kernel `onDamagedInMeleeEvents`
 *      dispatches ALL defender `event=1` (`damagedinmelee`) callbacks (incl. Frozen Armor
 *      `0x6FC62C70`) via `0x6FC57030`, honors `(wResultFlags & 0x20) === 0`, and routes missile
 *      `bApplyResists != 0 && (dwHitFlags & 0x20) != 0` to `event=6`/`event=2`.
 *    - RC2 (`D2Game:0x6FCFC0B0` + `0x6FCFBD00` + `0x6FCFAD00` + `0x6FCFE242`): independent per-channel
 *      flat DR/MDR subtraction without clamping to `0`, skip `% resist` when `<= 0`, signed negative
 *      pass-through in `ApplyElementalAbsorb`, signed `dwDmgTotal` stored & returned without clamp,
 *      no HP subtraction when `dwDmgTotal <= 0`, and `dwAbsorbLife` healed in `ApplyDamage` rather
 *      than inside `ApplyResistancesAndAbsorb`.
 *    - RC4 (`D2Game:0x6FC8FE97` / `0x6FCC1C03..0x6FCC1C3D`): single `MONUMOD` event-5 (`0x6FC41880`)
 *      dispatch per monster missile creation (no duplicate `pMissile->tSeed` step on Spectral Hit).
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DRLGROOMTILE_AddLinkedWarpTileData113c,
  DRLGROOMTILE_FindPresetRoomTile113c,
  DRLGROOMTILE_UpdateTileData113c,
} from '../../../src/server/common/drlg/room-tile.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyElementalAbsorb113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c } from '../../../src/server/game/k2-w6b2-113c.ts'
import { getOrHydrateSliceWorld113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { D2DamageStrc, D2DamageStrc_SIZE } from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import {
  ACT5_GUEST_GROUP_ID,
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  loadAndValidateAct5GuestCatalog,
} from '../../../tools/oracle/act5-guest-catalog-schema.ts'
import {
  ACT5_GUEST_MINION_IDS,
  ACT5_NON_SPAWNABLE_NMON_IDS,
  ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS,
  extractAct5GuestMonsterPool,
} from '../../../tools/oracle/extract-act-catalog-data.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  type PlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  checkAct5GuestCoverageGate,
  computeParityMetrics,
  type DllFunctionCoverageTier,
} from '../../../tools/oracle/report-parity-metrics.ts'

const STUB_TIER3: DllFunctionCoverageTier = {
  d2CommonExecuted: 1000,
  d2CommonTotal: 1200,
  d2CommonPct: 83.33,
  d2CommonRegisteredUnreached: 0,
  d2GameExecuted: 2600,
  d2GameTotal: 3610,
  d2GamePct: 72.02,
  d2GameRegisteredUnreached: 0,
  combinedExecuted: 3600,
  combinedTotal: 4810,
  combinedPct: 74.84,
  floorExecuted: 3516,
  floorPct: 73.1,
  floorPassed: true,
}

describe('[#2105] Act 5 Nightmare & Hell Guest Monster Sweep (K9-A5NMH)', () => {
  const pool = extractAct5GuestMonsterPool()
  const catalog = loadAndValidateAct5GuestCatalog(DEFAULT_ACT5_GUEST_CATALOG_PATH, pool, {
    requireComplete: true,
  })
  const botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)

  it('achieves 100% zero-divergence F3+ real-DLL coverage of all 150 guest monsters (143 nmon incl. [575,580,605] + 7 minions) across both NM & Hell and lifts global non-NPC >= 470/644', () => {
    const nmCells = catalog.cells.filter((c) => c.difficulty === 1)
    const hellCells = catalog.cells.filter((c) => c.difficulty === 2)
    expect(nmCells.length).toBeGreaterThan(0)
    expect(hellCells.length).toBeGreaterThan(0)

    const k9Entries = botManifest.recordings.filter((r) => r.group === ACT5_GUEST_GROUP_ID)
    expect(k9Entries.length).toBe(catalog.cells.length)
    for (const entry of k9Entries) {
      expect(entry.outcome, `${entry.name} outcome`).toBe('zero-divergence')
      expect(entry.dllFirstDivergence, `${entry.name} S2C div`).toBeNull()
      expect(entry.dllFirstStateDivergence, `${entry.name} state div`).toBeNull()
    }

    const report = computeParityMetrics({
      act5GuestPool: pool,
      dllCoverageOverride: STUB_TIER3,
    })
    const g = report.tier2.combined.act5Guests
    expect(g.nmRecordingCount).toBeGreaterThanOrEqual(nmCells.length)
    expect(g.hellRecordingCount).toBeGreaterThanOrEqual(hellCells.length)
    expect(g.activeLevelCoveredCount).toBe(20)
    expect(g.missingActiveLevelIds).toEqual([])
    expect(g.nmonCoveredCount).toBe(143)
    expect(g.missingNmonIds).toEqual([])
    expect(g.l110UnlockedCoveredIds).toEqual([...ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS])
    expect(g.missingL110UnlockedIds).toEqual([])
    expect(g.guestMinionCoveredIds).toEqual([...ACT5_GUEST_MINION_IDS])
    expect(g.missingGuestMinionIds).toEqual([])
    expect(g.requiredCoveredCount).toBe(150)
    expect(g.requiredDenominator).toBe(150)
    expect(g.requiredPct).toBe(100)
    expect(g.missingRequiredIds).toEqual([])
    expect(g.complete).toBe(true)

    // Non-spawnable Ancients (540..542) and duplicate-Id 723 are excluded from the random nmon pool.
    for (const id of ACT5_NON_SPAWNABLE_NMON_IDS) {
      expect(pool.allRequiredGuestMonsterIdSet.has(id)).toBe(false)
    }
    expect(pool.allRequiredGuestMonsterIdSet.has(617)).toBe(true)
    expect(pool.allRequiredGuestMonsterIdSet.has(723)).toBe(false)

    // Global enabled non-NPC monster coverage lift: 366/644 -> 484/644 (>= 470 target).
    expect(report.tier2.combined.monsters.globalEnabledNonNpcCoveredCount).toBeGreaterThanOrEqual(470)

    // Gate passes cleanly on real repository corpus.
    const gate = checkAct5GuestCoverageGate(report, {
      botManifest,
      catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
      guestPool: pool,
    })
    expect(gate.applicable).toBe(true)
    expect(gate.violations).toEqual([])
  }, 60_000)

  it('checkAct5GuestCoverageGate fails closed on incomplete catalog, missing monster, missing minion, or diverged cell', () => {
    const report = computeParityMetrics({
      act5GuestPool: pool,
      dllCoverageOverride: STUB_TIER3,
    })

    // 1. Throwaway catalog missing one cell fails requireComplete: true.
    const tmp = mkdtempSync(join(tmpdir(), 'a5-guest-gate-'))
    try {
      const brokenCatPath = join(tmp, 'broken-catalog.json')
      writeFileSync(
        brokenCatPath,
        JSON.stringify({ ...catalog, cells: catalog.cells.slice(0, catalog.cells.length - 1) }),
      )
      const res = checkAct5GuestCoverageGate(report, {
        botManifest,
        catalogPath: brokenCatPath,
        guestPool: pool,
      })
      expect(res.violations.some((v) => v.includes('validation failed'))).toBe(true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }

    // 2. Diverged K9-A5NMH cell fails gate.
    const firstGuestId = catalog.cells[0]!.cellId
    const divergedManifest: PlayRecordingManifest = {
      ...botManifest,
      recordings: botManifest.recordings.map((r) =>
        (r.cellId ?? r.name) === firstGuestId
          ? { ...r, outcome: 'diverged' as const, dllFirstDivergence: 42 }
          : r,
      ),
    }
    const divRes = checkAct5GuestCoverageGate(report, {
      botManifest: divergedManifest,
      catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
      guestPool: pool,
    })
    expect(divRes.violations.some((v) => v.includes(firstGuestId) && v.includes('not zero-divergence'))).toBe(
      true,
    )

    // 3. Missing guest minion (e.g. 699:dkfig1) and missing L110 unlocked class (575) fail gate.
    const missingReport = {
      ...report,
      tier2: {
        ...report.tier2,
        combined: {
          ...report.tier2.combined,
          act5Guests: {
            ...report.tier2.combined.act5Guests,
            missingNmonIds: [575],
            missingL110UnlockedIds: [575],
            missingGuestMinionIds: [699],
            missingRequiredIds: [575, 699],
            complete: false,
          },
        },
      },
    }
    const missRes = checkAct5GuestCoverageGate(missingReport, {
      botManifest,
      catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
      guestPool: pool,
    })
    expect(missRes.violations.some((v) => v.includes('575'))).toBe(true)
    expect(missRes.violations.some((v) => v.includes('699'))).toBe(true)
  }, 60_000)

  it('RC2 regression (D2Game:0x6FCFC0B0 / 0x6FCFBD00 / 0x6FCFAD00 / 0x6FCFE242): independent full MDR subtraction, signed negative overflow, signed dwDmgTotal, no HP loss when total <= 0', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 4502,
      y: 4500,
      hp: 5000,
      maxHp: 5000,
    })

    // Configure defender with MDR=10 (2560 fixed-pt), zero resists, zero absorb, HP=100000.
    STATLIST_SetUnitStat113c(m, pPlayer, 35, 10, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 34, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 39, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 41, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 43, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 37, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 45, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 100000, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 100000, 0)

    // Case A: multi-element hit (phys=13556, fire=3638, cold=2352) -> full MDR=2560 subtracted
    // independently from BOTH fire (1078) and cold (-208), signed sum = 14426 (matches nm-throne-s1 F283).
    const pDmg = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x05)
    m.set(pDmg, D2DamageStrc.dwPhysDamage, 13556)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 3638)
    m.set(pDmg, D2DamageStrc.dwColdDamage, 2352)
    const retA = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg, pGame) | 0
    expect(m.get(pDmg, D2DamageStrc.dwFireDamage) | 0).toBe(1078)
    expect(m.get(pDmg, D2DamageStrc.dwColdDamage) | 0).toBe(-208)
    expect(m.get(pDmg, D2DamageStrc.dwLtngDamage) | 0).toBe(0) // initial 0 stays 0
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(14426)
    expect(retA).toBe(14426)

    // Case B: negative total (ltng=2229 -> -331, pois=55 -> total=-276, matches nm-pain-anguish-s1 F307).
    // ApplyElementalAbsorb preserves negative values, and ApplyDamage does not subtract HP or heal.
    expect(SUNITDMG_ApplyElementalAbsorb113c(m, pPlayer, -331, 144, 145, pDmg) | 0).toBe(-331)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x05)
    m.set(pDmg, D2DamageStrc.dwLtngDamage, 2229)
    m.set(pDmg, D2DamageStrc.dwPoisDamage, 55)
    const retB = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg, pGame) | 0
    expect(retB).toBe(-276)
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(-276)
    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmg, 0, undefined, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(100000)
    expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(-276)

    // Case C: ColdRes=50% must NOT scale negative post-MDR cold damage (-208 stays -208, not -104).
    STATLIST_SetUnitStat113c(m, pPlayer, 43, 50, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwColdDamage, 2352)
    const retC = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg, pGame) | 0
    expect(m.get(pDmg, D2DamageStrc.dwColdDamage) | 0).toBe(-208)
    expect(retC).toBe(-208)

    // Case D: dwAbsorbLife is recorded in 0x6FCFC0B0 and NOT healed until 0x6FCFE23D ApplyDamage.
    STATLIST_SetUnitStat113c(m, pPlayer, 35, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 142, 20, 0) // 20% fire absorb
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 50000, 0)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 1000)
    SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg, pGame)
    expect(m.get(pDmg, D2DamageStrc.dwAbsorbLife) | 0).toBe(200)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(50000)
    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmg, 0, undefined, 1)
    // +200 absorb heal, -800 remaining fire damage = 49400
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(49400)

    // Case E (F4, D2Game:0x6FCFAD07): absPctStatId === -1 returns dmgVal immediately (skips flat absorb).
    STATLIST_SetUnitStat113c(m, pPlayer, 142, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 143, 5, 0) // flat fire absorb = 5 (1280)
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    expect(SUNITDMG_ApplyElementalAbsorb113c(m, pPlayer, 2000, -1, 143, pDmg, false) | 0).toBe(2000)
    expect(m.get(pDmg, D2DamageStrc.dwAbsorbLife) | 0).toBe(0)
    expect(SUNITDMG_ApplyElementalAbsorb113c(m, pPlayer, 2000, -1, 143, pDmg, true) | 0).toBe(2000)
    expect(m.get(pDmg, D2DamageStrc.dwAbsorbLife) | 0).toBe(0)
    STATLIST_SetUnitStat113c(m, pPlayer, 143, 0, 0)
  })

  it('RC1 regression (D2Game:0x6FCFE1A5..0x6FCFE1F6 + 0x6FC62C70): replay-kernel default melee hook dispatches Frozen Armor event=1 callback on physical melee hit and freezes attacker', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    // Ensure replay-kernel default SUnitDmg hooks (buildSliceMeleeCombatHooks113c) are installed.
    getOrHydrateSliceWorld113c(m, pGame)
    const pPlayer = adapter.handle.getPlayerPtr()
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0, // zombie (freezable normal monster)
      x: 4502,
      y: 4500,
      hp: 50000,
      maxHp: 50000,
    })
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 100000, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 100000, 0)
    STATLIST_SetUnitStat113c(m, pMonster, 43, 0, 0)

    // Link Frozen Armor (skillId=40, slvl=10, event=1 damagedinmelee -> 0x6FC62C70) node at pPlayer+0x90.
    const pEvNode = m.alloc(0x20)
    m.fill(pEvNode, 0x20, 0)
    m.setU8(pEvNode, 1) // nEventType = 1 (damagedinmelee)
    m.setU32((pEvNode + 0x04) >>> 0, 2) // fnType = 2 (skill event)
    m.setU32((pEvNode + 0x0c) >>> 0, 40) // dwArg1 = nSkillId (Frozen Armor)
    m.setU32((pEvNode + 0x10) >>> 0, 10) // dwArg2 = nSkillLevel
    m.setU32((pEvNode + 0x14) >>> 0, 0x6fc62c70) // pfn = SKILLS_SrvEvent02_ApplyCalcFreezeAndState
    const prevHead = m.u32((pPlayer + 0x90) >>> 0) >>> 0
    m.setU32((pEvNode + 0x1c) >>> 0, prevHead)
    if (prevHead !== 0) m.setU32((prevHead + 0x18) >>> 0, pEvNode)
    m.setU32((pPlayer + 0x90) >>> 0, pEvNode)

    // 1. Missile hit (bApplyResists=1) must NOT trigger melee event=1 Frozen Armor.
    const pDmgMis = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmgMis, D2DamageStrc_SIZE, 0)
    m.set(pDmgMis, D2DamageStrc.dwHitFlags, 0x20)
    m.set(pDmgMis, D2DamageStrc.wResultFlags, 0x05)
    m.set(pDmgMis, D2DamageStrc.dwPhysDamage, 512)
    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmgMis, 1, undefined, 1)
    expect(STATES_CheckState113c(m, pMonster, 1)).toBe(0)

    // 2. Reflected hit (wResultFlags & 0x20) must NOT trigger event=1.
    const pDmgRefl = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmgRefl, D2DamageStrc_SIZE, 0)
    m.set(pDmgRefl, D2DamageStrc.wResultFlags, 0x21)
    m.set(pDmgRefl, D2DamageStrc.dwPhysDamage, 512)
    m.set(pDmgRefl, D2DamageStrc.dwDmgTotal, 512)
    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmgRefl, 0, undefined, 1)
    expect(STATES_CheckState113c(m, pMonster, 1)).toBe(0)

    // 3. Real physical melee hit (bApplyResists=0, wResultFlags=0x05) dispatches 0x6FC62C70 and
    // applies STATE_FREEZE (1) + SkillsTxt +0x110 overlay (42 = 0x2A, S2C 0x11) on attacking monster.
    const pDmgMelee = m.alloc(D2DamageStrc_SIZE)
    m.fill(pDmgMelee, D2DamageStrc_SIZE, 0)
    m.set(pDmgMelee, D2DamageStrc.dwHitFlags, 0x20)
    m.set(pDmgMelee, D2DamageStrc.wResultFlags, 0x05)
    m.set(pDmgMelee, D2DamageStrc.dwPhysDamage, 1024)
    m.set(pDmgMelee, D2DamageStrc.dwDmgTotal, 1024)
    SUNITDMG_ApplyDamage113c(m, pGame, pMonster, pPlayer, pDmgMelee, 0, undefined, 1)
    expect(STATES_CheckState113c(m, pMonster, 1)).not.toBe(0)
  })

  it('RC4 regression (D2Game:0x6FC8FE97 / 0x6FCC1C03..0x6FCC1C3D): k3-p52-sorc-handlers has zero duplicate MONUMOD event-5 calls outside 0x6FC8F930', () => {
    // Structural invariant matching D2Game.dll (sole xref to 0x6FC41880 is 0x6FC8FE97 inside 0x6FC8F930).
    const src = readFileSync('src/server/game/k3-p52-sorc-handlers-113c.ts', 'utf8')
    expect(src).not.toContain('MONUMOD_DispatchOnKillEvent5_113c')

    // Functional check: 0x6FCC28F0 spawns missile calling 0x6FC8F930 once (sanity check export intact).
    expect(typeof SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c).toBe('function')
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m as SparseMemory113c
    const pGame = adapter.bridge.pGame
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 4505,
      y: 4500,
      hp: 5000,
      maxHp: 5000,
    })
    // Give monster Spectral Hit (monUMod id 27 -> slot 5 = 0x6FC43650) in pMonData->anMods[0] (+0x1C) and flag unique (+0x16 |= 0x08).
    const pMonData = m.u32((pMonster + 0x14) >>> 0) >>> 0
    m.setU8((pMonData + 0x16) >>> 0, (m.u8((pMonData + 0x16) >>> 0) | 0x08) & 0xff)
    m.setU8((pMonData + 0x1c) >>> 0, 27) // MONUMOD_SPECTRALHIT (table idx 27*6+5 = 167 -> 0x6FC43650)
    m.setU8((pMonData + 0x1d) >>> 0, 0)
    const pMis =
      SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c(
        m,
        pGame,
        12, // firearrow
        pMonster,
        7, // firearrow skill
        1,
        0,
        0,
        4500,
        4500,
        0,
      ) >>> 0
    expect(pMis).not.toBe(0)
    const initSeed = m.u32((pMis + 0x28) >>> 0) >>> 0
    const curLo = m.u32((pMis + 0x20) >>> 0) >>> 0
    const curHi = m.u32((pMis + 0x24) >>> 0) >>> 0
    // Exactly 1 LCG step from (initSeed, 666) for Spectral Hit (not 2!).
    const step1 = BigInt(initSeed) * 0x6ac690c5n + 666n
    expect(curLo).toBe(Number(step1 & 0xffffffffn) >>> 0)
    expect(curHi).toBe(Number((step1 >> 32n) & 0xffffffffn) >>> 0)
  })

  it('RC3 regression (D2Common:0x6FDB91C0 & 0x6FDB95D0): AddLinkedWarpTileData matches baseStyle (not nLayer), reproducing intrusive pMapLinks truncation behind border warp floor tiles', () => {
    // Construct a minimal roomEx with 3 border floor tiles prepended to pMapLinks:
    //   head -> T2(x=5, style=1, seq=0) -> T1(x=3, style=21, seq=0) -> T0(x=1, style=1, seq=0) -> 0
    // Calling AddLinkedWarpTileData with dwFlags having baseStyle = 21 ((21 << 8) | 0x80000000) and
    // nLayer = 10 must match T1 via baseStyle (21), NOT nLayer (10), relink T1->pNext = NULL onto
    // pWarp->pOpenTileList (+0x0C), and thereby sever T0(x=1) from pMapLinks while keeping T2 & T1.
    const m = new SparseMemory113c()
    const pDrlg = m.alloc(0x100)
    const pLevel = m.alloc(0x200)
    const pPresetNode = m.alloc(0x60)
    const pRoomEx = m.alloc(0x100)
    const pTileGrid = m.alloc(0x40)
    const pLink = m.alloc(0x10)
    const pFloors = m.alloc(0x30 * 8) // room for 3 existing + 4 lit warp tiles
    const pWarp = m.alloc(0x20)
    const pLvlWarpTxt = m.alloc(0x40)
    const pHash = m.alloc(0x200)
    const pEntryNormal = m.alloc(0x40)
    const pEntryWarp0 = m.alloc(0x40)
    const pEntryFallback = m.alloc(0x40)
    const pFallbackNode = m.alloc(0x14)
    const pFallbackBlock = m.alloc(0x08)

    // D2CMP.#10045 (style) @ +0x18, #10036 (seq) @ +0x1C, #10051 (flags) @ +0x06.
    // D2CMP.#10059 fallback (orient=10, style=0, seq=0): bucket = (((0<<1) - 10 + 0) & 0x7f) = 118.
    // Node: +0x00=style, +0x04=seq, +0x08=orient, +0x0c=pBlock, +0x10=pNext; Block: +0x00=pEntry.
    m.setU32((pEntryNormal + 0x18) >>> 0, 1) // style=1
    m.setU32((pEntryNormal + 0x1c) >>> 0, 0) // seq=0
    m.setU32((pEntryWarp0 + 0x18) >>> 0, 21) // style=21 (baseStyle, != nLayer=10)
    m.setU32((pEntryWarp0 + 0x1c) >>> 0, 0) // seq=0 (< 4)
    m.setU32((pEntryFallback + 0x18) >>> 0, 0) // style=0
    m.setU32((pEntryFallback + 0x1c) >>> 0, 0) // seq=0
    m.setU32(pFallbackBlock, pEntryFallback)
    m.setU32(pFallbackNode, 0) // style=0
    m.setU32((pFallbackNode + 0x04) >>> 0, 0) // seq=0
    m.setU32((pFallbackNode + 0x08) >>> 0, 10) // orient=10
    m.setU32((pFallbackNode + 0x0c) >>> 0, pFallbackBlock)
    m.setU32((pHash + 118 * 4) >>> 0, pFallbackNode)

    // Level 122 warp table (DRLGROOMTILE_GetWarpLevelsArray113c walks pDrlg->pPreset at +0x90): nDir=0 -> warpId=77
    m.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
    m.setU32((pLevel + 0x1d0) >>> 0, 122)
    m.setU32((pDrlg + 0x90) >>> 0, pPresetNode)
    m.setU32(pPresetNode, 122)
    m.setU32((pPresetNode + 0x24) >>> 0, 77)

    // pWarp: +0x10 = pLvlWarpTxt (warpId=77, bLitVersion @ +0x24 = 1, cDirection @ +0x2c = 'b' (0x62))
    m.setU32(pLvlWarpTxt, 77)
    m.setU32((pLvlWarpTxt + 0x24) >>> 0, 1)
    m.setU8((pLvlWarpTxt + 0x2c) >>> 0, 0x62)
    m.setU32((pWarp + 0x10) >>> 0, pLvlWarpTxt)

    // 3 floor tiles at y=0, x=1 (T0), x=3 (T1, warp style 21:0), x=5 (T2)
    const t0 = pFloors
    const t1 = (pFloors + 0x30) >>> 0
    const t2 = (pFloors + 0x60) >>> 0
    m.setU32((t0 + 0x08) >>> 0, 1)
    m.setU32((t0 + 0x18) >>> 0, pEntryNormal)
    m.setU32((t0 + 0x20) >>> 0, 0)
    m.setU32((t1 + 0x08) >>> 0, 3)
    m.setU32((t1 + 0x18) >>> 0, pEntryWarp0)
    m.setU32((t1 + 0x20) >>> 0, t0)
    m.setU32((t2 + 0x08) >>> 0, 5)
    m.setU32((t2 + 0x18) >>> 0, pEntryNormal)
    m.setU32((t2 + 0x20) >>> 0, t1)

    m.setU32(pLink, 1) // bFloor = 1
    m.setU32((pLink + 0x04) >>> 0, t2)
    m.setU32(pTileGrid, pLink)
    m.setU32((pTileGrid + 0x0c) >>> 0, 3)
    m.setU32((pTileGrid + 0x1c) >>> 0, pFloors)

    m.setU32((pRoomEx + 0x34) >>> 0, 100)
    m.setU32((pRoomEx + 0x38) >>> 0, 200)
    m.setU32((pRoomEx + 0x3c) >>> 0, 8)
    m.setU32((pRoomEx + 0x40) >>> 0, 8)
    m.setU32((pRoomEx + 0x4c) >>> 0, pWarp)
    m.setU32((pRoomEx + 0x54) >>> 0, pTileGrid)
    m.setU32((pRoomEx + 0x58) >>> 0, pLevel)
    m.setU32((pRoomEx + 0x68) >>> 0, pHash)

    // Before 0x6FDB91C0, all 3 border tiles are reachable in pMapLinks.
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 101, 200)).toBe(t0)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 103, 200)).toBe(t1)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 105, 200)).toBe(t2)

    // Run 0x6FDB91C0 with nDir=0, baseStyle=21 (0x15 << 8), nLayer=10.
    DRLGROOMTILE_AddLinkedWarpTileData113c(m, (0x80000000 | (21 << 8)) >>> 0, pRoomEx, 104, 201, 10)

    // T1 (style=21, seq=0) must be linked onto pWarp+0x0C with T1->pNext=0, severing T0(101,200).
    expect(m.u32((pWarp + 0x0c) >>> 0)).toBe(t1)
    expect(m.u32((t1 + 0x20) >>> 0)).toBe(0)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 105, 200)).toBe(t2)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 103, 200)).toBe(t1)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(m, pRoomEx, 0, 1, 101, 200)).toBe(0)

    // Sibling sweep check (D2Common:0x6FDB9624..0x6FDB9642): UpdateTileData with mapped=-1 (tileType=15)
    // and curType=8 returns early when (x === adjX || y === adjY), and updates nTileType when neither matches.
    const pAdj = m.alloc(0x100)
    const pTd = m.alloc(0x30)
    m.setU32((pAdj + 0x34) >>> 0, 100)
    m.setU32((pAdj + 0x38) >>> 0, 200)
    m.setU32((pAdj + 0x68) >>> 0, pHash)
    m.setU32((pTd + 0x14) >>> 0, 0)
    m.setU32((pTd + 0x18) >>> 0, pEntryNormal)
    m.setU32((pTd + 0x1c) >>> 0, 8) // curType = 8 (door)
    DRLGROOMTILE_UpdateTileData113c(m, 15, pTd, 0, pRoomEx, pAdj, 0, 100, 205) // x === adjX -> early return
    expect(m.u32((pTd + 0x1c) >>> 0)).toBe(8)
    DRLGROOMTILE_UpdateTileData113c(m, 15, pTd, 0, pRoomEx, pAdj, 0, 105, 205) // x !== adjX && y !== adjY -> updates
    expect(m.u32((pTd + 0x1c) >>> 0)).toBe(15)
  })
})
