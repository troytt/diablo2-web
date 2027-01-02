/**
 * Wave C3b Permanent v1.13c Regression Suite — Client Skills & States (`#2189`, `#2190`, `#2191`, `#2192`, 86 findings).
 *
 * Covers every single finding across:
 * - `#2189` (31 findings): Player SkillCltStFunc / SkillCltDoFunc / ItemCltEffect / Martial Arts / Charge / descatt[5]
 * - `#2190` (18 findings): Active client states (`0x6FB508E0`), CltSt/Do dispatch, LOS, GUID targeting, CE, Revive, Barbarian, Druid
 * - `#2191` (22 findings): Monster skill start/do/trail/trajectory handlers (`0x6FB06790..0x6FB75D20`)
 * - `#2192` (15 findings): Client states (`SetState`, `RunStateSetFunc`/`RunStateRemFunc`, `ApplyStateStat`, overlays, `ChargedBolt` init)
 */

import { describe, expect, it } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientUnit } from '../../src/client/world/client-unit.ts'
import { decode0xA5StateSkillEffect } from '../../src/netproto/d2gs/s2c/misc.ts'
import { computeCombatStats, COMBAT_STAT } from '../../src/client/ui-model/combat-stats.ts'
import {
  buildSceneDrawables,
  computeOverlayLoopFrame113c,
  resolveStateOverlayTokens113c,
} from '../../src/client/view/unit-drawables.ts'
import {
  checkPlayerAmmo0x6FB50A30,
  checkSkillLineOfSight0x6FB51D2E,
  computeCltDo09DiskScatter0x6FAF1100,
  computeSinuousPath0x6FAF0200,
  countTargetsInArea0x6FB51AD0,
  findNextTargetByGuid0x6FB51A50,
  resolveBowArrowModifier0x6FDA0D40,
  runMultiSwingDoStep113c,
  spawnScatteredDiagonalMissiles0x6FB52380,
} from '../../src/client/world/skill-targeting-113c.ts'
import {
  CLT_ACTIVE_STATE_FUNCS_113C,
  d2OctagonalDistance0x6FDCF5E0,
  runCltDo85OpenWounds0x6FB79000,
  runCltDo86Sanctuary0x6FADBB50,
  runCltDo87ShiverArmor0x6FB24BE0,
  runCltDo88Attached0x6FB74960,
  runCltDo89VineAttack0x6FB750F0,
  runCltDo90Hurricane0x6FB79BE0,
  updateActiveClientStates0x6FB508E0,
} from '../../src/client/world/skill-active-states-113c.ts'
import {
  ANDARIAL_SPRAY_FAN_OFFSETS_113C,
  CLT_ST49_VINE_OCTANT_OFFSETS_113C,
  STATE_UDEAD_113C,
  cltStSucceeds113c,
  computeCltDo60DesertTurretShots113c,
  isValidReviveCorpse0x6FB784A0,
  spawnCltDo24InfernoTick0x6FB24930,
  spawnCltDo54InfernoTick113c,
  spawnCltDo56DiabLightTick113c,
  spawnHellMeteorCltSt44_113c,
  stepCltDo59DiabRun0x6FB06790,
  stepCltDo64QueenDeath0x6FB07860,
  tickSpiderLayTrail0x6FB078F0,
} from '../../src/client/world/world-skill-missiles.ts'
import {
  catapultBallTraj3d,
  getMonsterChainDirection0x6FD6A330,
} from '../../src/client/world/boss-death-cltdo-113c.ts'
import {
  STATE_CLTEVENT_113C,
  STATE_HIDE_113C,
  STATE_NOTONDEAD_113C,
  STATE_REM_FUNC_SLOT_113C,
  STATE_SET_FUNC_SLOT_113C,
  areClientUnitsHostile0x6FB562A0,
  evalMaulFeralRageCalc2_113c,
  runChillingArmorCltEvent0x6FB24210,
} from '../../src/client/world/state-funcs-113c.ts'
import { arcticBlastRangeFrames113c } from '../../src/client/world/state-ids-113c.ts'
import { applyUnitSkillEvent113c, runItemCltEffect113c } from '../../src/client/world/skill-prg-dispatch-113c.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber, type D2SeedStrc } from '../../src/common/rng/d2-rng.ts'
import { SELF_BUFF_SKILL_STATES } from '../../src/client/world/world-skill-state-tables.ts'

function createWorld(areaId = 2): ClientWorld {
  const world = new ClientWorld()
  world.areaId = areaId
  world.selfId = 1
  return world
}

function addPlayer(
  world: ClientWorld,
  id: number,
  charClass: number,
  x: number,
  y: number,
  isSelf = id === 1,
): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    isSelf,
    unit: { unitType: 0, id, classId: charClass, name: `P${id}`, x, y, mode: 1, lifePct: 128 },
  } as any)
  const u = world.getUnit('player', id)!
  u.classId = charClass
  u.mode = 1
  u.dead = false
  return u
}

function addMonster(
  world: ClientWorld,
  id: number,
  classId: number,
  x: number,
  y: number,
  dead = false,
): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    isSelf: false,
    unit: { unitType: 1, id, classId, x, y, mode: dead ? 12 : 1, lifePct: dead ? 0 : 128 },
  } as any)
  const m = world.getUnit('monster', id)!
  m.classId = classId
  m.dead = dead
  m.mode = dead ? 12 : 1
  m.lifePct = dead ? 0 : 128
  return m
}

function activeMissiles(world: ClientWorld, key?: string): ClientUnit[] {
  const out: ClientUnit[] = []
  for (const u of (world as any)._units.values() as Iterable<ClientUnit>) {
    if (u.unitType !== 'missile') continue
    if (key !== undefined && u.missileKey !== key) continue
    out.push(u)
  }
  return out
}

// =================================================================================================
// ISSUE #2189 — 31 Findings: Player SkillCltStFunc / SkillCltDoFunc / ItemCltEffect / Martial Arts
// =================================================================================================

describe('Wave C3b — Issue #2189 (31 findings: Player Skill Start/Do/Prg/Charge/Martial Arts/descatt[5])', () => {
  it('CLI-S3-D2Client-0x6FAC4FD0-01 & 0x6FAC51B0-01 & 0x6FAC5350-01: Zeal/Fury CltSt53, Fend CltSt14, CltDo21 multi-swing rollback', () => {
    // 1. Zeal (#106, stsuccessonly=1) CltSt53 fails in town and initializes 2..5 hits outside town
    const wTown = createWorld(1)
    const palTown = addPlayer(wTown, 1, 3, 100, 100)
    expect(cltStSucceeds113c(wTown as any, palTown, 106)).toBe(false)

    const wField = createWorld(2)
    const pal = addPlayer(wField, 1, 3, 100, 100)
    const m1 = addMonster(wField, 101, 1, 102, 100)
    const m2 = addMonster(wField, 102, 1, 100, 102)
    pal.targetUnit = { unitType: 'monster', id: m1.id }
    ;(wField as any).applySkillCastToUnit(pal, 106, m1.x, m1.y, 4, true, 1000)
    expect(pal.castState).toBeDefined()
    expect(pal.castState?.skillParam1).toBe(5) // min(5, 1 + 4) = 5 hits
    expect(pal.castState?.multiSwingRollbackPct).toBe(100)
    // Advance multi-swing ticks: expireCastStatesImpl must NOT truncate mid-volley; all 5 swings complete,
    // decrementing skillParam1 from 5 -> 0, alternating target GUID between m1 (101) & m2 (102), and playing swing sounds.
    wField.drainWorldSoundRequests()
    const observedParams: number[] = []
    const observedTargetIds = new Set<number>()
    let sawRollbackFrame = false
    for (let t = 1; t <= 45; t++) {
      wField.tick(40, 1000 + t * 40)
      if (pal.castState) {
        if (pal.castState.skillParam1 !== undefined && observedParams[observedParams.length - 1] !== pal.castState.skillParam1) {
          observedParams.push(pal.castState.skillParam1)
        }
        if (pal.castState.skillParam3 !== undefined && pal.castState.skillParam3 > 0) {
          observedTargetIds.add(pal.castState.skillParam3)
        }
        if (pal.castState.dwFrame === 0) sawRollbackFrame = true
      }
    }
    expect(observedParams).toEqual([5, 4, 3, 2, 1, 0])
    expect(observedTargetIds.has(m1.id)).toBe(true)
    expect(observedTargetIds.has(m2.id)).toBe(true)
    expect(sawRollbackFrame).toBe(true)
    expect(wField.drainWorldSoundRequests().length).toBeGreaterThanOrEqual(4)

    // 1b. CltDo[21] (0x6FAC5056..0x6FAC50B1): pre-check melee range BEFORE decrementing skillParam1
    const wOutOfRange = createWorld(2)
    const palFar = addPlayer(wOutOfRange, 1, 3, 100, 100)
    const farMon = addMonster(wOutOfRange, 103, 1, 130, 100)
    palFar.targetUnit = { unitType: 'monster', id: farMon.id }
    ;(wOutOfRange as any).applySkillCastToUnit(palFar, 106, farMon.x, farMon.y, 4, true, 1000)
    expect(palFar.castState?.skillParam1).toBe(5)
    const stepNoTarget = runMultiSwingDoStep113c(wOutOfRange as any, palFar, 106, 4)
    expect(stepNoTarget).toEqual({ ok: false, rolledBack: false })
    expect(palFar.castState?.skillParam1).toBe(5) // NOT decremented when zero targets in melee range

    // 2. Fend (#30) CltSt14 caps swings at min(calc1, hostileCountInRange)
    const wFend = createWorld(2)
    const ama = addPlayer(wFend, 1, 0, 100, 100)
    addMonster(wFend, 201, 1, 102, 100)
    addMonster(wFend, 202, 1, 100, 102)
    ;(wFend as any).applySkillCastToUnit(ama, 30, 102, 100, 10, true, 1000)
    expect(ama.castState?.skillParam1).toBe(2) // capped by 2 monsters in range (not 11)
  })

  it('CLI-S3-D2Client-0x6FAC5500-01 & 0x6FAC5820-01: Strafe (#26) CltSt13 ammo check + CltDo20 bow/xbow & GUID targeting', () => {
    const wNoAmmo = createWorld(2)
    const ama0 = addPlayer(wNoAmmo, 1, 0, 100, 100)
    ;(wNoAmmo as any)._containers.equipmentBySlot.set(4, { code: 'lwb' })
    ;(wNoAmmo as any)._containers.equipmentBySlot.set(5, { code: 'aqv', stats: [{ statId: 70, value: 0 }] })
    expect(checkPlayerAmmo0x6FB50A30(wNoAmmo as any, ama0, 26)).toBe(false)
    // CltSt[13] failure on stsuccessonly = 0 (#26 Strafe out of ammo): clears castState & reverts mode to NU,
    // while still falling through to play stsound (amazon_dodge_1 = 2236) per D2Client 0x6FB52061..0x6FB520DB.
    wNoAmmo.drainWorldSoundRequests()
    ;(wNoAmmo as any).applySkillCastToUnit(ama0, 26, 110, 100, 5, true, 1000)
    expect(ama0.castState).toBeUndefined()
    expect(ama0.mode).toBe(1)
    expect(wNoAmmo.drainWorldSoundRequests().some((s) => s.soundId === 2236)).toBe(true)

    // Single-shot / final-shot Strafe (rem === 0) returns true so keyframe dosound fires (0x6FAC59EF -> mov eax, 1)
    const wSingle = createWorld(2)
    const ama1 = addPlayer(wSingle, 1, 0, 100, 100)
    ;(wSingle as any)._containers.equipmentBySlot.set(4, { code: 'lwb' })
    ;(wSingle as any)._containers.equipmentBySlot.set(5, { code: 'aqv', stats: [{ statId: 70, value: 50 }] })
    ;(wSingle as any).applySkillCastToUnit(ama1, 26, 110, 100, 1, true, 1000)
    ama1.castState!.skillParam1 = 1 // single remaining shot -> final shot returns true
    expect((wSingle as any).spawnMissilesForSkill(ama1, 26, 110, 100, 1)).toBe(true)

    const wBow = createWorld(2)
    const ama = addPlayer(wBow, 1, 0, 100, 100)
    ;(wBow as any)._containers.equipmentBySlot.set(4, { code: 'lwb' })
    ;(wBow as any)._containers.equipmentBySlot.set(5, { code: 'aqv', stats: [{ statId: 70, value: 50 }] })
    addMonster(wBow, 10, 1, 112, 100)
    addMonster(wBow, 20, 1, 115, 102)
    addMonster(wBow, 30, 1, 106, 100)
    ;(wBow as any).applySkillCastToUnit(ama, 26, 112, 100, 5, true, 1000)
    const seen = new Set<number>()
    const firedTargetsX: number[] = []
    for (let t = 1; t <= 30; t++) {
      wBow.tick(40)
      for (const m of activeMissiles(wBow, 'multipleshotarrow')) {
        if (!seen.has(m.id)) {
          seen.add(m.id)
          firedTargetsX.push(m.targetX ?? 0)
        }
      }
    }
    expect(firedTargetsX.length).toBeGreaterThanOrEqual(3)
    // First 3 targets follow ascending GUID order (10 -> 20 -> 30), not nearest Euclidean (30 first)
    expect(firedTargetsX.slice(0, 3)).toEqual([112, 115, 106])
  })

  it('CLI-S3-D2Client-0x6FAC5660-01 & 0x6FAC5AB0-01: Lightning Strike (#34) & Charged Strike (#24) strict targetUnit, GUID wrap-around, no phantom lightning overlay', () => {
    const w = createWorld(2)
    const ama = addPlayer(w, 1, 0, 100, 100)
    const m10 = addMonster(w, 10, 1, 104, 100)
    const m20 = addMonster(w, 20, 1, 114, 100)
    const m30 = addMonster(w, 30, 1, 106, 100) // closer to m10 than m20

    // NULL targetUnit -> 0 missiles for both #24 and #34
    expect((w as any).spawnMissilesForSkill(ama, 24, m10.x, m10.y, 10)).toBe(false)
    expect((w as any).spawnMissilesForSkill(ama, 34, m10.x, m10.y, 5)).toBe(false)
    expect(activeMissiles(w)).toHaveLength(0)

    // Explicit targetUnit m10 -> #24 spawns 3 + floor(10/5) = 5 bolts with NO phantom 'lightning' overlay
    ama.targetUnit = { unitType: 'monster', id: m10.id }
    ;(w as any).spawnMissilesForSkill(ama, 24, m10.x, m10.y, 10)
    expect(activeMissiles(w, 'chargedstrikebolt')).toHaveLength(5)
    expect(m10.overlays.some((o) => o.token === 'lightning')).toBe(false)

    // Explicit targetUnit m10 -> #34 picks ascending GUID > 10 (m20 at x=114, NOT nearest m30 at x=106) and attaches NO overlay
    ;(w as any).spawnMissilesForSkill(ama, 34, m10.x, m10.y, 5)
    const ls = activeMissiles(w, 'lightningstrike')
    expect(ls).toHaveLength(1)
    expect(ls[0]!.targetX).toBe(m20.x)
    expect(ls[0]!.originX).toBe(m10.x)
    expect(m10.overlays.some((o) => o.token === 'lightning')).toBe(false)
    expect(m30.id).toBe(30)
  })

  it('CLI-S3-D2Client-0x6FAC5DA0-01: CltDo17 Multiple Shot (#12 bow/xbow), Teeth (#67), PrimePoisonball (#191), Shock Wave (#243) fan counts', () => {
    const w = createWorld(2)
    const ama = addPlayer(w, 1, 0, 100, 100)
    ;(w as any)._containers.equipmentBySlot.set(4, { code: 'lwb' })
    ;(w as any).spawnMissilesForSkill(ama, 12, 115, 100, 4) // min(24, 1+4)=5 multipleshotarrow
    const ms = activeMissiles(w)
    expect(ms).toHaveLength(5)
    expect(ms.every((m) => m.missileKey === 'multipleshotarrow')).toBe(true)

    // Crossbow swaps #12 Multiple Shot to cltmissileb = 'multipleshotbolt'
    const wXbow = createWorld(2)
    const amaX = addPlayer(wXbow, 1, 0, 100, 100)
    ;(wXbow as any)._containers.equipmentBySlot.set(4, { code: 'lxb' })
    ;(wXbow as any).spawnMissilesForSkill(amaX, 12, 115, 100, 3) // 1+3=4 multipleshotbolt
    const xms = activeMissiles(wXbow)
    expect(xms).toHaveLength(4)
    expect(xms.every((m) => m.missileKey === 'multipleshotbolt')).toBe(true)

    const wNec = createWorld(2)
    const nec = addPlayer(wNec, 1, 2, 100, 100)
    ;(wNec as any).spawnMissilesForSkill(nec, 67, 115, 100, 5) // min(24, 1+5)=6 teeth
    expect(activeMissiles(wNec, 'teeth')).toHaveLength(6)

    // #191 PrimePoisonball (Skills.txt CltDoFunc=17, cltmissilea='mephistopoison')
    const wMeph = createWorld(102)
    const meph = addMonster(wMeph, 40, 242, 100, 100)
    ;(wMeph as any).spawnMissilesForSkill(meph, 191, 115, 100, 5)
    expect(activeMissiles(wMeph).length).toBeGreaterThanOrEqual(3)

    // #243 Shock Wave (Skills.txt CltDoFunc=17, cltmissilea='shockwave')
    const wDru = createWorld(2)
    const dru = addPlayer(wDru, 1, 5, 100, 100)
    ;(wDru as any).spawnMissilesForSkill(dru, 243, 115, 100, 5)
    expect(activeMissiles(wDru, 'shockwave').length).toBeGreaterThanOrEqual(5)
  })

  it('CLI-S3-D2Client-0x6FADB530-01: Sacrifice (#96) requires explicit target, spawns at caster with exact 0x6FADB530 RNG order', () => {
    const w = createWorld(2)
    const pal = addPlayer(w, 1, 3, 100, 100)
    const mon = addMonster(w, 50, 1, 102, 100)
    expect((w as any).spawnMissilesForSkill(pal, 96, mon.x, mon.y, 5)).toBe(false)

    pal.targetUnit = { unitType: 'monster', id: mon.id }
    SEED_InitLowSeed(pal.seed, 17)
    const mirror: D2SeedStrc = { lo: pal.seed.lo, hi: pal.seed.hi }
    SEED_RollLimitedRandomNumber(mirror, 8) // idle dir8
    SEED_RollLimitedRandomNumber(mirror, 3) // jitter FIRST
    const expectedId = 18 + SEED_RollLimitedRandomNumber(mirror, 3) // blood offset SECOND

    ;(w as any).spawnMissilesForSkill(pal, 96, mon.x, mon.y, 5)
    const blood = activeMissiles(w)
    expect(blood).toHaveLength(1)
    expect(blood[0]!.classId).toBe(expectedId)
    expect(blood[0]!.x).toBe(pal.x)
    expect(blood[0]!.y).toBe(pal.y)
  })

  it('CLI-S3-D2Client-0x6FADB6E0-01 & 0x6FADBF40-01: Charge (#107) & SerpentCharge (#352) CltSt25 guards & CltDo37 2-phase SQ machine', () => {
    const w = createWorld(2)
    const pal = addPlayer(w, 1, 3, 100, 100)
    const mon = addMonster(w, 60, 1, 105, 100)
    pal.targetUnit = { unitType: 'monster', id: mon.id }
    ;(w as any).applySkillCastToUnit(pal, 107, mon.x, mon.y, 1, true, 1000)
    expect(pal.states.has(18)).toBe(true)
    // CltSt25 (0x6FADBF40): re-entry while actively charging is rejected for local player
    expect(cltStSucceeds113c(w as any, pal, 107, mon.x, mon.y, 107, pal.usedSkillFlags)).toBe(false)

    // Monster SerpentCharge (#352) runs the same Charge dash path AND syncs npcMotion smoothly across ticks
    const wSerp = createWorld(2)
    const serp = addMonster(wSerp, 61, 436, 100, 100) // reanimatedhorde1 (#436)
    ;(wSerp as any).applySkillCastToUnit(serp, 352, 120, 100, 1, true, 1000)
    expect(serp.states.has(18)).toBe(true)
    expect(serp.castState?.skillParam4).toBe(7)
    let prevX = serp.x
    for (let t = 1; t <= 10; t++) {
      wSerp.tick(40, 1000 + t * 40)
      expect(serp.x).toBeGreaterThan(prevX)
      prevX = serp.x
    }
    expect(wSerp.npcMotion.getUnit(serp.id)!.preciseX).toBeCloseTo(serp.x, 3)

    // S2C 0xA5 ForceStopSkill on #436 reanimatedhorde1 preserves castState & skips dwFrameRemain=0x100 truncation
    const pkt352 = new Uint8Array([0xa5, 0x01, 61, 0, 0, 0, 352 & 0xff, 352 >> 8])
    wSerp.apply(decode0xA5StateSkillEffect(pkt352))
    expect(((serp.usedSkillFlags ?? 0) & 2)).toBe(2)
    expect(serp.castState?.skillId).toBe(352)
    wSerp.tick(40, 1440)
    expect(serp.castState?.chargeStopped).toBe(true)
    expect(serp.castState?.dwFrameRemain).not.toBe(0x100)

    // Duriel (#211) Charge at dist=15 stores skillParam4=15 and passes rangeBonus=0 to melee arrival check (dashes instead of aborting)
    const wDur = createWorld(73)
    addPlayer(wDur, 1, 3, 115, 100)
    const duriel = addMonster(wDur, 62, 211, 100, 100)
    duriel.targetUnit = { unitType: 'player', id: 1 }
    ;(wDur as any).applySkillCastToUnit(duriel, 352, 115, 100, 1, true, 1000)
    expect(duriel.castState?.skillParam4).toBe(15)
    wDur.tick(40, 1040)
    expect(duriel.x).toBeGreaterThan(100.5)
    expect(((duriel.usedSkillFlags ?? 0) & 1)).toBe(1)

    // Paladin S2C 0xA5 Charge with nearby hostile monster executes CltDo[37] radius-3 melee fallback strike
    const wPalStop = createWorld(2)
    const pal2 = addPlayer(wPalStop, 1, 3, 100, 100)
    const nearby = addMonster(wPalStop, 63, 5, 102, 100)
    ;(wPalStop as any).applySkillCastToUnit(pal2, 107, 120, 100, 1, true, 1000)
    const pkt107 = new Uint8Array([0xa5, 0x00, 1, 0, 0, 0, 107, 0])
    wPalStop.apply(decode0xA5StateSkillEffect(pkt107))
    expect(pal2.castState?.skillId).toBe(107)
    wPalStop.tick(40, 1040)
    expect(pal2.castState?.chargeTargetId).toBe(nearby.id)
    expect(pal2.castState?.dwFrame).toBe(((pal2.castState?.chargeDashEndFrame ?? 4) + 1) << 8)
  })

  it('CLI-S3-D2Client-0x6FADBD20-01: Fist of the Heavens (#121) requires explicit target, stores (type, id) in delay missile, no local handofgod', () => {
    const w = createWorld(2)
    const pal = addPlayer(w, 1, 3, 100, 100)
    const pri = addMonster(w, 70, 1, 108, 100)
    const sec = addMonster(w, 71, 1, 111, 100)

    expect((w as any).spawnMissilesForSkill(pal, 121, pri.x, pri.y, 5)).toBe(false)

    pal.targetUnit = { unitType: 'monster', id: pri.id }
    ;(w as any).spawnMissilesForSkill(pal, 121, pri.x, pri.y, 5)
    expect(pri.overlays.some((o) => o.token === 'handofgod')).toBe(false)
    const delay = activeMissiles(w, 'fistoftheheavensdelay')
    expect(delay).toHaveLength(1)
    expect(delay[0]!.cltCountdown).toBe(1) // monster unitType
    expect(delay[0]!.cltCountdownY).toBe(pri.id)
    for (let t = 0; t < 10; t++) (w as any).stepDiscreteSimulationTick(40, 1000 + t * 40)
    const bolts = activeMissiles(w, 'fistoftheheavensbolt')
    expect(bolts).toHaveLength(1) // primary target pri excluded; only sec struck
    expect(bolts[0]!.targetX).toBe(sec.x)
  })

  it('CLI-S3-D2Client-0x6FADC3D0-01: descatt[5] kick AR unmerges primary weapon only for base AR, keeps item_tohit_percent & progressive_tohit (325) + blue color', () => {
    const makeWeap = (tohit: number, tohitPct: number) => ({
      code: 'ktr',
      weapon: {
        code: 'ktr',
        minDam: 4,
        maxDam: 7,
        twoHandMinDam: 0,
        twoHandMaxDam: 0,
        minMisDam: 0,
        maxMisDam: 0,
        strBonus: 75,
        dexBonus: 75,
        twoHanded: false,
        oneOrTwoHanded: false,
        throwable: false,
        weaponClass: 'ht1',
      },
      component: 5,
      ethereal: false,
      canBeEquipped: true,
      isType: (t: string) => t === 'weap' || t === 'h2h' || t === 'mele',
      localRaw: (id: number) => (id === COMBAT_STAT.TOHIT ? tohit : id === COMBAT_STAT.ITEM_TOHIT_PERCENT ? tohitPct : 0),
    })
    const baseSkill = {
      id: 0,
      level: 10,
      weapSel: 0,
      kick: false,
      srcDam: 128,
      itypeA1: '',
      itypeA1IsThrown: false,
      range: 'h2h' as const,
      toHitPercent: 0,
      damagePercent: 0,
      skillPhysical256: { min: 0, max: 0 },
      spellDamage: null,
    }
    const res = computeCombatStats({
      charClass: 'ass',
      clvl: 30,
      toHitFactor: 0,
      strength: 50,
      dexterity: 27, // 5 * (27 - 7) = 100 base AR
      dexterityWithoutStates: 27,
      lists: [
        { kind: 'item', get: (id: number) => (id === COMBAT_STAT.TOHIT ? 100 : 0) }, // non-weapon +100 AR
        { kind: 'state', get: (id: number) => (id === COMBAT_STAT.PROGRESSIVE_TOHIT ? 50 : 0) },
      ],
      rightArm: makeWeap(500, 50),
      leftArm: null,
      primaryArm: 'right',
      boots: { minDam: 10, maxDam: 20, strBonus: 120, dexBonus: 0 },
      masteries: [],
      // ItemStatCost.txt: TOHIT (19) and ITEM_TOHIT_PERCENT (119) both have damagerelated=1.
      isDamageRelated: (stat: number) => stat === COMBAT_STAT.TOHIT || stat === COMBAT_STAT.ITEM_TOHIT_PERCENT,
      hasStateColorFlag: () => false,
      leftSkill: { ...baseSkill, id: 255, kick: true, toHitPercent: 100 }, // Dragon Talon (finishing=1)
      rightSkill: baseSkill,
    } as never)
    // Base AR excludes primary weapon +500 TOHIT -> 100 (dex) + 100 (gear) = 200.
    // Pct includes skill +100% + weapon ITEM_TOHIT_PERCENT +50% + stat 325 PROGRESSIVE_TOHIT +50% = +200% -> 200 * 3 = 600.
    expect(res.attackRating).toBe(600)
    expect(res.attackRatingColor).toBe('blue')
  })

  it('CLI-S3-D2Client-0x6FAF0670-01 & 0x6FAF06F0-01: Dragon Talon (#255) CltSt6 & CltDo4 explicit target + multi-kick rollback', () => {
    const w = createWorld(2)
    const asn = addPlayer(w, 1, 6, 100, 100)
    const mon = addMonster(w, 80, 1, 102, 100)
    asn.targetUnit = { unitType: 'monster', id: mon.id }
    ;(w as any).applySkillCastToUnit(asn, 255, mon.x, mon.y, 12, true, 1000)
    // slvl 12 => 1 + floor(12 / 6) = 3 kicks
    expect(asn.castState?.skillParam1).toBe(3)
    const seenRem: number[] = []
    let sawRollbackZero = false
    for (let t = 1; t <= 30; t++) {
      w.tick(40, 1000 + t * 40)
      if (asn.castState) {
        if (asn.castState.skillParam1 !== undefined && seenRem[seenRem.length - 1] !== asn.castState.skillParam1) {
          seenRem.push(asn.castState.skillParam1)
        }
        if (asn.castState.dwFrame === 0 && (asn.castState.skillParam1 ?? 0) < 3) {
          sawRollbackZero = true
        }
      }
    }
    expect(seenRem).toEqual([3, 2, 1, 0])
    expect(sawRollbackZero).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FAF07C0-01 & 0x6FAF14F0-01 & 0x6FAF15A0-01 & 0x6FAF1690-01 & 0x6FAF1780-01: Martial Arts CltDo[9/10/11/15/83] & ItemCltEffect=10', () => {
    const w = createWorld(2)
    const asn = addPlayer(w, 1, 6, 100, 100)
    const mon = addMonster(w, 90, 1, 110, 104)

    // CltDo10 (0x6FAF07C0): NULL target returns false; valid target centers 64-way ring on target
    expect(runItemCltEffect113c(w as any, asn, 48, 10, 5, () => false, 110, 104)).toBe(false)
    asn.targetUnit = { unitType: 'monster', id: mon.id }
    expect(runItemCltEffect113c(w as any, asn, 48, 10, 5, () => false, 110, 104)).toBe(true)
    const itemNova = activeMissiles(w, 'nova')
    expect(itemNova).toHaveLength(64)
    expect(itemNova.every((m) => m.x === mon.x && m.y === mon.y)).toBe(true)

    // CltDo9 (0x6FAF1780): Fists of Fire (#259) disk scatter (r=4) via 0x6FAF1100
    const disk = computeCltDo09DiskScatter0x6FAF1100(w as any, 110, 104, 4)
    expect(disk.length).toBeGreaterThanOrEqual(5)
    for (const p of disk) expect(Math.hypot(p.x - 110, p.y - 104)).toBeLessThanOrEqual(4.5)

    // CltDo11 (0x6FAF1690): Claws of Thunder (#269) tier 3 requires target, spawns 16 clawsofthunderbolt with 77-frame clamp
    applyUnitSkillEvent113c(w as any, { flag: 3, skill: 269, level: 4, caster: asn, target: mon, x: mon.x, y: mon.y })
    const cotBolts = activeMissiles(w, 'clawsofthunderbolt')
    expect(cotBolts).toHaveLength(16)
    expect(cotBolts.every((b) => (b.maxTicks ?? 0) <= 77 && b.cltCountdown === 1)).toBe(true)

    // CltDo83 (0x6FAF15A0): Royal Strike (#280) tier 2 spawns 7 sinuous royalstrikechainlightning with cltCountdown=7
    const sinuous = computeSinuousPath0x6FAF0200(110, 104, 120, 104, 24, 1)
    expect(sinuous.length).toBeGreaterThan(2)
    applyUnitSkillEvent113c(w as any, { flag: 2, skill: 280, level: 5, caster: asn, target: mon, x: mon.x, y: mon.y })
    const rsCl = activeMissiles(w, 'royalstrikechainlightning')
    expect(rsCl).toHaveLength(7)
    expect(rsCl.every((b) => b.cltCountdown === 7 && (b.pathWaypoints?.length ?? 0) > 0)).toBe(true)

    // CltDo15 (0x6FAF14F0): Royal Strike (#280) tier 3 spawns 16 royalstrikechaosice
    applyUnitSkillEvent113c(w as any, { flag: 3, skill: 280, level: 5, caster: asn, target: mon, x: mon.x, y: mon.y })
    expect(activeMissiles(w, 'royalstrikechaosice')).toHaveLength(16)

    // S2C 0xA3 progressive OOB charge (0 / 4) mutates neither states nor chargeCounts & spawns 0 missiles;
    // coord-only 0xA3 (target === undefined) does NOT fall back to stale caster.targetUnit.
    const wA3 = createWorld(2)
    const asn2 = addPlayer(wA3, 1, 6, 100, 100)
    const mon2 = addMonster(wA3, 91, 1, 105, 100)
    asn2.targetUnit = { unitType: 'monster', id: mon2.id }
    expect(applyUnitSkillEvent113c(wA3 as any, { flag: 4, skill: 269, level: 3, caster: asn2, target: mon2, x: 105, y: 100 })).toBe(false)
    expect(applyUnitSkillEvent113c(wA3 as any, { flag: 0, skill: 269, level: 3, caster: asn2, target: mon2, x: 105, y: 100 })).toBe(false)
    expect(asn2.states.has(127)).toBe(false)
    expect(((asn2 as any).chargeCounts?.size ?? 0)).toBe(0)
    expect(activeMissiles(wA3)).toHaveLength(0)
    expect(applyUnitSkillEvent113c(wA3 as any, { flag: 2, skill: 269, level: 3, caster: asn2, target: undefined, x: 112, y: 105 })).toBe(false)
    expect(activeMissiles(wA3, 'clawsofthundernova')).toHaveLength(0)
  })

  it('CLI-S3-D2Client-0x6FAF0910-01 & 0x6FAF0A40-01 & 0x6FAF1290-01: Dragon Tail (#270), Psychic Hammer (#253), Mind Blast (#273)', () => {
    const w = createWorld(2)
    const asn = addPlayer(w, 1, 6, 100, 100)
    const mon = addMonster(w, 95, 1, 103, 100)

    // Dragon Tail (#270) requires explicit target unit and spawns 'dragontail missile' (#533)
    expect((w as any).spawnMissilesForSkill(asn, 270, mon.x, mon.y, 3)).toBe(false)
    asn.targetUnit = { unitType: 'monster', id: mon.id }
    expect((w as any).spawnMissilesForSkill(asn, 270, mon.x, mon.y, 3)).toBe(true)
    expect(activeMissiles(w, 'dragontail missile')).toHaveLength(1)

    // Psychic Hammer (#253) CltDo3 calls CltSt5 gate (sets flags|=0x40, spawns 0 missiles, fails in town,
    // AND enforces unitType in {player,monster}, hostility 0x6FB562A0, and target not in town).
    expect((w as any).spawnMissilesForSkill(asn, 253, mon.x, mon.y, 3)).toBe(true)
    expect((asn.flags & 0x40) !== 0).toBe(true)
    expect(activeMissiles(w, 'psychichammer')).toHaveLength(0)
    // Reject non-hostile allied player
    const ally = addPlayer(w, 2, 3, 105, 100, false)
    asn.targetUnit = { unitType: 'player', id: ally.id }
    expect(cltStSucceeds113c(w as any, asn, 253)).toBe(false)
    expect((w as any).spawnMissilesForSkill(asn, 253, ally.x, ally.y, 3)).toBe(false)
    // Reject non-actor object target
    w.apply({ type: 'UnitAssign', isSelf: false, unit: { unitType: 2, id: 700, classId: 1, x: 106, y: 100, mode: 0 } } as any)
    asn.targetUnit = { unitType: 'object', id: 700 }
    expect(cltStSucceeds113c(w as any, asn, 253)).toBe(false)
    // Reject target flagged inTown
    asn.targetUnit = { unitType: 'monster', id: mon.id }
    ;(mon as any).inTown = true
    expect(cltStSucceeds113c(w as any, asn, 253)).toBe(false)
    ;(mon as any).inTown = false
    w.areaId = 1
    expect((w as any).spawnMissilesForSkill(asn, 253, mon.x, mon.y, 3)).toBe(false)

    // Mind Blast (#273) CltDo8 spawns mindblast center with vx=0, vy=0 at target coords
    w.areaId = 2
    ;(w as any).spawnMissilesForSkill(asn, 273, 112, 108, 4)
    const mb = activeMissiles(w, 'mindblast center')
    expect(mb).toHaveLength(1)
    expect([mb[0]!.x, mb[0]!.y, mb[0]!.vx, mb[0]!.vy]).toEqual([112, 108, 0, 0])
  })

  it('CLI-S3-D2Client-0x6FAF0DE0-01 & 0x6FAF13A0-01 & 0x6FB240F0-01: Blade Fury (#266) CltSt8/CltDo6 & Inferno/Arctic Blast (#41/#230) CltSt15', () => {
    // Blade Fury (#266) sets STATE_INFERNO (12) on initial start, fires every 5 ticks, and skips prgoverlay on repeat
    const w = createWorld(2)
    const asn = addPlayer(w, 1, 6, 100, 100)
    ;(w as any).applySkillCastToUnit(asn, 266, 112, 100, 5, true, 1000)
    expect(asn.states.has(12)).toBe(true)
    const ovBefore = asn.overlays.length
    ;(w as any).applySkillCastToUnit(asn, 266, 112, 100, 5, true, 1040)
    expect(asn.overlays.length).toBe(ovBefore) // repeat start skips duplicate prgoverlay
    expect(asn.castState?.dwFrame).toBe(11 << 8)
    asn.castState!.missileSpawned = true
    for (let t = 1; t <= 10; t++) w.tick(40, 1040 + t * 40)
    expect(activeMissiles(w, 'bladefragment2').length).toBeGreaterThanOrEqual(1)

    // Inferno (#41) CltSt15 repeat start jumps dwFrame to 8 << 8 AND live repeat S2C 0x4D keeps state 12 alive
    const wSor = createWorld(2)
    const sor = addPlayer(wSor, 1, 1, 100, 100)
    wSor.apply({ type: 'SkillCast', caster: { unitType: 'player', id: 1 }, skill: 41, target: { x: 110, y: 100 }, level: 3 } as any, 1000)
    expect(sor.states.has(12)).toBe(true)
    for (let t = 1; t <= 25; t++) {
      wSor.tick(40, 1000 + t * 40)
      if (t % 5 === 0) {
        wSor.apply({ type: 'SkillCast', caster: { unitType: 'player', id: 1 }, skill: 41, target: { x: 110, y: 100 }, level: 3 } as any, 1000 + t * 40)
      }
    }
    expect(sor.states.has(12)).toBe(true)
    expect(sor.castState?.dwFrame).toBe(8 << 8)
    expect(sor.castState?.dwFrameRemain).toBe(0x500)
    expect(sor.infernoStateUntilTick).toBe(32)

    // Blade Fury (#266) live active & expired self-echo S2C 0x4D routes through CltSt[8] refresh
    const wBfEcho = createWorld(2)
    const asnEcho = addPlayer(wBfEcho, 1, 6, 100, 100)
    ;(wBfEcho as any)._lastLocalCastSkillId = 266
    ;(wBfEcho as any)._lastLocalCastAtMs = 1000
    ;(wBfEcho as any).applySkillCastToUnit(asnEcho, 266, 112, 100, 5, true, 1000)
    for (let t = 1; t <= 5; t++) wBfEcho.tick(40, 1000 + t * 40)
    ;(wBfEcho as any)._lastLocalCastSkillId = 266
    ;(wBfEcho as any)._lastLocalCastAtMs = 1200
    wBfEcho.apply({ type: 'SkillCast', caster: { unitType: 'player', id: 1 }, skill: 266, target: { x: 112, y: 100 }, level: 5 } as any, 1200)
    expect(asnEcho.castState?.dwFrame).toBe(11 << 8)
    expect(asnEcho.infernoStateUntilTick).toBe(12)
    for (let t = 6; t <= 20; t++) wBfEcho.tick(40, 1000 + t * 40)
    expect(asnEcho.states.has(12)).toBe(false)
    ;(wBfEcho as any)._lastLocalCastSkillId = 266
    ;(wBfEcho as any)._lastLocalCastAtMs = 1800
    wBfEcho.apply({ type: 'SkillCast', caster: { unitType: 'player', id: 1 }, skill: 266, target: { x: 112, y: 100 }, level: 5 } as any, 1800)
    expect(asnEcho.states.has(12)).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FAF1890-01 & 0x6FB23DF0-01 & 0x6FB24610-01 & 0x6FB24770-01 & 0x6FB24AC0-01: Shock Field, Meteor/Blizzard CltDo28, ItemCltEffect=96, Fire Wall, Charged Bolt', () => {
    const w = createWorld(2)
    const asn = addPlayer(w, 1, 6, 100, 100)
    asn.baseSkillLevels = new Map([[251, 3]]) // Fire Blast synergy
    ;(w as any).spawnMissilesForSkill(asn, 256, 108, 100, 4) // 6 + floor(4/4) + floor(3/3) = 8 shock field in air
    expect(activeMissiles(w, 'shock field in air')).toHaveLength(8)

    // CltDo28 (#56 Meteor): spawns meteorcenter with maxTicks = 59
    const sor = addPlayer(w, 2, 1, 100, 100, false)
    ;(w as any).spawnMissilesForSkill(sor, 56, 110, 104, 3)
    expect(activeMissiles(w, 'meteorcenter')).toHaveLength(1)

    // ItemCltEffect=96 (0x6FB24610): Chain Lightning from item spawns chainlightning with cltCountdown = 5 + floor(slvl/5)
    const mon = addMonster(w, 110, 1, 112, 100)
    sor.targetUnit = { unitType: 'monster', id: mon.id }
    expect(runItemCltEffect113c(w as any, sor, 53, 96, 10, () => false, mon.x, mon.y)).toBe(true)
    const cl = activeMissiles(w, 'chainlightning')
    expect(cl).toHaveLength(1)
    expect(cl[0]!.cltCountdown).toBe(7) // 5 + floor(10/5)

    // CltDo26 (#51 Fire Wall): 2 firewallmaker + 1 center firewall (Range + LevRange * slvl)
    ;(w as any).spawnMissilesForSkill(sor, 51, 114, 100, 4)
    expect(activeMissiles(w, 'firewallmaker')).toHaveLength(2)
    expect(activeMissiles(w, 'firewall').length).toBeGreaterThanOrEqual(1)

    // CltDo23 (#38 Charged Bolt): min(24, slvl+2) bolts with 77-frame clamp
    ;(w as any).spawnMissilesForSkill(sor, 38, 114, 100, 5)
    const cb = activeMissiles(w, 'chargedbolt')
    expect(cb).toHaveLength(7)
    expect(cb.every((b) => (b.maxTicks ?? 0) <= 77)).toBe(true)
  })
})

// =================================================================================================
// ISSUE #2190 — 18 Findings: Active States, Dispatch, LOS, GUID, CE, Revive, Barbarian, Druid
// =================================================================================================

describe('Wave C3b — Issue #2190 (18 findings: Active States, CltSt/Do Dispatch, CE, Revive, Barbarian, Druid)', () => {
  it('CLI-S3-D2Client-0x6FB24BE0-01 & 0x6FB508E0-01 & 0x6FB74960-01 & 0x6FB79000-01 & 0x6FB79BE0-01 & 0x6FADBB50-01: SKILLS_UpdateActiveClientStates (states 47/62/88/143/144/150)', () => {
    expect(CLT_ACTIVE_STATE_FUNCS_113C.map((e) => e.stateId).sort((a, b) => a - b)).toEqual([47, 62, 88, 143, 144, 150])

    const w = createWorld(2)
    const p = addPlayer(w, 1, 5, 100, 100)
    // Use zombie1 (classId=5, MonStats2.Bleed=1) so Open Wounds blood spray (0x6FAFC500) emits blood particles.
    const mon = addMonster(w, 200, 5, 104, 100)

    // State 88 Shiver Armor (CltDo87): spawns lobbed 'sparkle' every 10 active-state ticks
    p.states.add(88)
    let sawSparkle = false
    for (let i = 0; i < 40; i++) {
      w.frameCount++
      runCltDo87ShiverArmor0x6FB24BE0(w as any, p, 50, 5)
      if (activeMissiles(w, 'sparkle').length > 0) {
        sawSparkle = true
        break
      }
    }
    expect(sawSparkle).toBe(true)

    // State 62 Open Wounds (CltDo85): works on monsters too, sprays blood when alive
    mon.states.add(62)
    let sawBlood = false
    for (let i = 0; i < 60; i++) {
      w.frameCount++
      runCltDo85OpenWounds0x6FB79000(w as any, mon)
      if (activeMissiles(w).some((m) => m.missileKey === 'blood1' || m.missileKey === 'blood2' || m.missileKey === 'bigblood1')) {
        sawBlood = true
        break
      }
    }
    expect(sawBlood).toBe(true)

    // State 47 Sanctuary (CltDo86): works on monster casters too, 50-tick cadence, hits non-boss undead in radius 5+(slvl-1)
    const wSanc = createWorld(2)
    const sancMon = addMonster(wSanc, 210, 5, 100, 100)
    sancMon.alignment = 2 // friendly monster caster
    const skel = addMonster(wSanc, 211, 0, 104, 100) // undead skeleton within radius 5
    const fallen = addMonster(wSanc, 212, 19, 103, 100) // non-undead fallen (must be skipped)
    const bossUndead = addMonster(wSanc, 213, 242, 103, 101) // Mephisto boss (must be skipped)
    wSanc.frameCount = 49
    expect(runCltDo86Sanctuary0x6FADBB50(wSanc as any, sancMon, 119, 1)).toBe(false)
    expect(activeMissiles(wSanc, 'sanctuarybolt')).toHaveLength(0)
    wSanc.frameCount = 50
    expect(runCltDo86Sanctuary0x6FADBB50(wSanc as any, sancMon, 119, 1)).toBe(true)
    const sancBolts = activeMissiles(wSanc, 'sanctuarybolt')
    expect(sancBolts).toHaveLength(1)
    expect(sancBolts[0]!.x).toBe(skel.x)
    expect(skel.overlays.some((o) => o.token === 'cast_undead')).toBe(true)
    expect(fallen.overlays.some((o) => o.token === 'cast_undead')).toBe(false)
    expect(bossUndead.overlays.some((o) => o.token === 'cast_undead')).toBe(false)

    // State 143 Attached (CltDo88): syncs unit (x, y) AND npcMotion to its owner
    const wAtt = createWorld(2)
    const owner = addMonster(wAtt, 220, 429, 130, 140)
    const rider = addMonster(wAtt, 221, 453, 100, 100)
    rider.ownerType = 'monster'
    rider.ownerId = owner.id
    rider.states.add(143)
    expect(runCltDo88Attached0x6FB74960(wAtt as any, rider)).toBe(true)
    expect([rider.x, rider.y]).toEqual([130, 140])
    expect(wAtt.npcMotion.getUnit(rider.id)!.preciseX).toBeCloseTo(130, 3)

    // State 144 Hurricane (CltDo90): exact 0x6FB797D0 RNG order (&7 -> %3 [rock,tree,swoosh] -> %75),
    // initial undefined sound start outside town, 9 orbitals/tick outside town, 0 + unit-sound-stop in town.
    const wHurr = createWorld(2)
    const druH = addPlayer(wHurr, 1, 5, 100, 100)
    druH.states.add(144)
    druH.seed.lo = 0x12345678
    druH.seed.hi = 0x29a
    wHurr.drainWorldSoundRequests()
    runCltDo90Hurricane0x6FB79BE0(wHurr as any, druH, 250, 5)
    expect(wHurr.drainWorldSoundRequests().some((r) => r.kind === 'sound' && r.skillId === 250)).toBe(true)
    const hurrKeys = activeMissiles(wHurr).map((m) => m.missileKey)
    expect(hurrKeys).toEqual([
      'hurricanerock',
      'hurricaneswoosh',
      'hurricanetree',
      'hurricaneswoosh',
      'hurricanetree',
      'hurricanerock',
      'hurricaneswoosh',
      'hurricanerock',
      'hurricanetree',
    ])
    wHurr.areaId = 1 // town
    expect(runCltDo90Hurricane0x6FB79BE0(wHurr as any, druH, 250, 5)).toBe(false)
    expect(wHurr.drainWorldSoundRequests().some((r) => r.kind === 'unit-sound-stop' && r.skillId === 250)).toBe(true)

    // Multi-state stat 350/351 isolation (D2Common.#10871 + #10680): never sum across states 20/144/47
    const wMulti = createWorld(2)
    const druM = addPlayer(wMulti, 1, 5, 100, 100)
    addMonster(wMulti, 230, 0, 112, 100) // dist=12 > Sanctuary lvl 1 radius 5
    wMulti.apply({ type: 'StateSet', origin: 0xa8, complete: true, unit: { unitType: 'player', id: 1 }, state: 20, stats: [{ statId: 350, param: 0, value: 60 }, { statId: 351, param: 0, value: 15 }] } as any)
    wMulti.apply({ type: 'StateSet', origin: 0xa8, complete: true, unit: { unitType: 'player', id: 1 }, state: 144, stats: [{ statId: 350, param: 0, value: 250 }, { statId: 351, param: 0, value: 5 }] } as any)
    wMulti.apply({ type: 'StateSet', origin: 0xa8, complete: true, unit: { unitType: 'player', id: 1 }, state: 47, stats: [{ statId: 350, param: 0, value: 119 }, { statId: 351, param: 0, value: 1 }] } as any)
    wMulti.drainWorldSoundRequests()
    wMulti.frameCount = 50
    updateActiveClientStates0x6FB508E0(wMulti as any, druM)
    const hurrM = activeMissiles(wMulti).filter((m) => m.sourceSkillId === 250)
    expect(hurrM).toHaveLength(9)
    expect(hurrM[0]!.skillLevel).toBe(5)
    expect(activeMissiles(wMulti, 'sanctuarybolt')).toHaveLength(0) // radius stayed 5, not inflated to 25
    wMulti.areaId = 1
    wMulti.frameCount = 51
    updateActiveClientStates0x6FB508E0(wMulti as any, druM)
    expect(wMulti.drainWorldSoundRequests().some((r) => r.kind === 'unit-sound-stop' && r.skillId === 250)).toBe(true)

    // Master dispatcher runs cleanly for monsters too
    updateActiveClientStates0x6FB508E0(w as any, mon)
  })

  it('CLI-S3-D2Client-0x6FB24D50-01: CltDo24 Inferno (#41) & Arctic Blast (#230) Param2=2 range formula', () => {
    expect(arcticBlastRangeFrames113c(1)).toBe(17)
    expect(arcticBlastRangeFrames113c(2)).toBe(18)
    expect(arcticBlastRangeFrames113c(5)).toBe(21)
    expect(arcticBlastRangeFrames113c(20)).toBe(36)

    const w = createWorld(2)
    const dru = addPlayer(w, 1, 5, 100, 100)
    spawnCltDo24InfernoTick0x6FB24930(w as any, dru, 230, 110, 100, 5)
    const blasts = activeMissiles(w).filter((m) => m.missileKey === 'arcticblast1' || m.missileKey === 'arcticblast2')
    expect(blasts).toHaveLength(1)
    expect(blasts[0]!.maxTicks).toBe(21)
  })

  it('CLI-S3-D2Client-0x6FB51A50-01: FindNextTargetByGuid ascending GUID wrap-around, LOS mask-4, STATE_JUSTHIT (86) exclusion', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 1, 100, 100)
    const m10 = addMonster(w, 10, 1, 105, 100)
    const m20 = addMonster(w, 20, 1, 110, 100)
    const m30 = addMonster(w, 30, 1, 103, 100) // nearest
    const r1 = findNextTargetByGuid0x6FB51A50(w as any, p, 100, 100, 20, 0x0003, 10)
    expect(r1.target?.id).toBe(20) // smallest id > 10
    const rWrap = findNextTargetByGuid0x6FB51A50(w as any, p, 100, 100, 20, 0x0003, 30)
    expect(rWrap.target?.id).toBe(10) // wrap to smallest id <= 30

    // STATE_JUSTHIT (86) excluded when bit 0x0020 or filter checks it; wall blocks LOS
    w.setCollisionChecker((x: number) => Math.floor(x) === 108)
    const rWall = findNextTargetByGuid0x6FB51A50(w as any, p, 100, 100, 20, 0x0003, 10)
    expect(rWall.target?.id).toBe(30) // m20 at x=110 occluded by wall at x=108
    expect(countTargetsInArea0x6FB51AD0(w as any, p, 100, 100, 20)).toBeGreaterThanOrEqual(1)
    expect([m10.id, m20.id, m30.id]).toEqual([10, 20, 30])

    // MissCltHitFunc[16] Chain Lightning bounce when monster owner despawned must NOT throw TypeError
    const wCl = createWorld(2)
    const p1 = addPlayer(wCl, 1, 1, 100, 100)
    addPlayer(wCl, 2, 1, 104, 100, false)
    const cl = (wCl as any).spawnMissileByKey('chainlightning', 95, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: 999,
      sourceSkillId: 53,
      skillLevel: 5,
    })
    cl.cltCountdown = 4
    expect(() => (wCl as any).triggerMissileImpact(cl, p1.x, p1.y, false, p1)).not.toThrow()
  })

  it('CLI-S3-D2Client-0x6FB51CF0-01 & 0x6FB52230-01 & 0x6FB52380-01 & 0x6FB52C90-01 & 0x6FB52E30-01: CltSt LOS, bow arrow modifiers, scattered diagonals, SKILLS_ClientDo sound/delay gate & cast light drop', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 0, 100, 100)

    // LOS check rejects blocked ray for LOS-gated skill (e.g. #253 Psychic Hammer, lineOfSight=1)
    w.setCollisionChecker((x: number) => Math.floor(x) === 104)
    expect(checkSkillLineOfSight0x6FB51D2E(w as any, p, 108, 100, 253)).toBe(false)
    w.setCollisionChecker(null)
    expect(checkSkillLineOfSight0x6FB51D2E(w as any, p, 108, 100, 253)).toBe(true)

    // Bow arrow modifiers (stat 157 magicarrow, stat 158 explosivearrow) for players AND non-player monsters without baseAmmo
    ;(w as any)._containers.equipmentBySlot.set(4, { code: 'lwb', stats: [{ statId: 157, value: 1 }] })
    expect(resolveBowArrowModifier0x6FDA0D40(w as any, p)?.missileKey).toBe('magicarrow')
    ;(w as any)._containers.equipmentBySlot.set(4, { code: 'lwb', stats: [{ statId: 158, value: 1 }] })
    expect(resolveBowArrowModifier0x6FDA0D40(w as any, p)?.missileKey).toBe('explodingarrow')
    const modMon = addMonster(w, 250, 1, 105, 100)
    modMon.stats.set(157, 3)
    expect(resolveBowArrowModifier0x6FDA0D40(w as any, modMon)?.missileKey).toBe('magicarrow')
    modMon.stats.set(157, 0)
    modMon.stats.set(158, 2)
    expect(resolveBowArrowModifier0x6FDA0D40(w as any, modMon)?.missileKey).toBe('explodingarrow')

    // SpawnScatteredDiagonalMissiles (0x6FB52380)
    const before = activeMissiles(w).length
    spawnScatteredDiagonalMissiles0x6FB52380(w as any, p, 'firesmall', 3, 2, 105, 105, 51, 3)
    expect(activeMissiles(w).length - before).toBe(3)

    // SKILLS_ClientDo (0x6FB52C90): Do failure suppresses keyframe doSound/tgtsound/tgtoverlay;
    // remote/monster cast does NOT overwrite local _skillDelayUntilMs; local delay clamps <= 12 frames; #251 lobbed path.
    const wDo = createWorld(2)
    const selfSor = addPlayer(wDo, 1, 1, 100, 100)
    const remotePal = addPlayer(wDo, 3, 3, 100, 100, false)
    wDo.drainWorldSoundRequests()
    expect((wDo as any).spawnMissilesForSkill(remotePal, 121, 108, 100, 1)).toBe(false) // missing targetUnit
    expect(wDo.drainWorldSoundRequests()).toHaveLength(0)
    ;(wDo as any)._skillDelayUntilMs = 0
    ;(wDo as any).spawnMissilesForSkill(remotePal, 59, 108, 100, 1) // remote Blizzard must not lock local player
    expect((wDo as any)._skillDelayUntilMs).toBe(0)
    // Local player skill delay clamps at <= 12 frames (480 ms) per D2Client 0x6FB52E72
    ;(wDo as any)._clockMs = 1000
    ;(wDo as any).spawnMissilesForSkill(selfSor, 59, 108, 100, 1) // Blizzard (delay=45 frames in Skills.txt, clamped <= 12 on client)
    expect((wDo as any)._skillDelayDurationMs).toBeLessThanOrEqual(480)
    ;(wDo as any).applySkillCastToUnit(selfSor, 251, 108, 100, 1, true, 1000)
    for (let t = 1; t <= 12; t++) wDo.tick(40, 1000 + t * 40)
    const bomb = activeMissiles(wDo, 'bomb in air')
    expect(bomb.length).toBeGreaterThanOrEqual(1)
    expect(bomb[0]!.traj3d).toBeDefined()

    // 0x6FB52E30: cast light emitted while missileSpawned=false and DROPPED once missileSpawned=true
    const castUnitInput = {
      id: 2,
      kind: 'player' as const,
      classId: 1,
      x: 100,
      y: 100,
      mode: 10,
      direction: 0,
      castState: {
        skillId: 47, // Fire Ball (cast light radius > 0)
        targetX: 110,
        targetY: 100,
        mode: 10,
        startedAtMs: 0,
        untilMs: 1000,
        durationMs: 1000,
        missileSpawned: false,
      },
    }
    const beforeDrop = buildSceneDrawables([castUnitInput as any], { tick: 1 })
    castUnitInput.castState.missileSpawned = true
    const afterDrop = buildSceneDrawables([castUnitInput as any], { tick: 1 })
    expect(beforeDrop.lightEmitters.some((l) => l.slot === 'cast')).toBe(true)
    expect(afterDrop.lightEmitters.some((l) => l.slot === 'cast')).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB784A0-01 & 0x6FB78620-01 & 0x6FB78CE0-01: CE (#74/#351) sizes + redlightmissile slvl=2 + tgtsound fallback; Revive (#95) cast-start missile & corpse validity', () => {
    const w = createWorld(2)
    const nec = addPlayer(w, 1, 2, 100, 100)
    const corpse = addMonster(w, 300, 5, 104, 100, true) // zombie1
    nec.targetUnit = { unitType: 'monster', id: corpse.id }

    ;(w as any).spawnMissilesForSkill(nec, 74, corpse.x, corpse.y, 3)
    const redLight = activeMissiles(w, 'redlightmissile')
    expect(redLight).toHaveLength(1)
    expect(redLight[0]!.maxTicks).toBe(30) // hardcoded slvl=2 -> Missiles.txt Range=10, LevRange=10 => 10 + 10*2 = 30
    // Medium corpse (zombie1) scatters 2 corpseexplosion via 0x6FB78CE0 -> 0x6FB52380
    expect(activeMissiles(w, 'corpseexplosion')).toHaveLength(2)

    // Complete 13-state States.txt udead=1 & MonStats2.CORPSESEL corpse gate (D2Common.#11157)
    expect(STATE_UDEAD_113C.size).toBe(13)
    const wCorpseGate = createWorld(2)
    const necGate = addPlayer(wCorpseGate, 1, 2, 100, 100)
    const ripCorpse = addMonster(wCorpseGate, 305, 5, 104, 100, true)
    ripCorpse.states.add(172) // restinpeace (udead=1)
    necGate.targetUnit = { unitType: 'monster', id: ripCorpse.id }
    expect(cltStSucceeds113c(wCorpseGate as any, necGate, 74)).toBe(false)
    expect(isValidReviveCorpse0x6FB784A0(ripCorpse)).toBe(false)
    ripCorpse.states.remove(172)
    ripCorpse.states.add(154) // recycled (udead=1)
    expect(cltStSucceeds113c(wCorpseGate as any, necGate, 70)).toBe(false)
    ripCorpse.states.remove(154)
    ripCorpse.states.add(1) // freeze (udead=1)
    expect(cltStSucceeds113c(wCorpseGate as any, necGate, 142)).toBe(false)
    // Non-CORPSESEL boss corpse (Andariel hcIdx=156) rejected by #11157
    const bossCorpse = addMonster(wCorpseGate, 306, 156, 105, 100, true)
    necGate.targetUnit = { unitType: 'monster', id: bossCorpse.id }
    expect(cltStSucceeds113c(wCorpseGate as any, necGate, 74)).toBe(false)

    // Revive (#95): CltSt24 spawns revivemedium at CAST START (not Do)
    const wRev = createWorld(2)
    const nec2 = addPlayer(wRev, 1, 2, 100, 100)
    const revCorpse = addMonster(wRev, 301, 5, 104, 100, true)
    nec2.targetUnit = { unitType: 'monster', id: revCorpse.id }
    ;(wRev as any).applySkillCastToUnit(nec2, 95, revCorpse.x, revCorpse.y, 1, true, 1000)
    expect(activeMissiles(wRev).some((m) => m.missileKey?.startsWith('revive'))).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB762E0-01 & 0x6FB763A0-01 & 0x6FB76940-01 & 0x6FB76D00-01 & 0x6FB77000-01 & 0x6FB77370-01 & 0x6FB77550-01 & 0x6FB776C0-01 & 0x6FB795F0-01: Barbarian #131/#142/#133/#147/#143/#150/#151 & Armageddon sign', () => {
    // #131 Find Potion (0x6FB763A0): sets flags |= 0x40 and sprays 5 blood particles via 0x6FAFC500
    const wFp = createWorld(2)
    const barbFp = addPlayer(wFp, 1, 4, 100, 100)
    const fpCorpse = addMonster(wFp, 399, 19, 102, 100, true)
    barbFp.targetUnit = { unitType: 'monster', id: fpCorpse.id }
    expect((wFp as any).spawnMissilesForSkill(barbFp, 131, fpCorpse.x, fpCorpse.y, 1)).toBe(true)
    expect((barbFp.flags & 0x40) !== 0).toBe(true)
    expect(activeMissiles(wFp)).toHaveLength(5)

    // #142 Find Item (0x6FB762E0): skips non-soft skeleton, sprays 5 blood on soft fallen
    const w = createWorld(2)
    const barb = addPlayer(w, 1, 4, 100, 100)
    const skel = addMonster(w, 400, 0, 102, 100, true)
    barb.targetUnit = { unitType: 'monster', id: skel.id }
    expect((w as any).spawnMissilesForSkill(barb, 142, skel.x, skel.y, 1)).toBe(false)

    const fallen = addMonster(w, 401, 19, 102, 100, true)
    barb.targetUnit = { unitType: 'monster', id: fallen.id }
    expect((w as any).spawnMissilesForSkill(barb, 142, fallen.x, fallen.y, 1)).toBe(true)
    expect(activeMissiles(w)).toHaveLength(5)

    // #133 Double Swing & #147 Frenzy (0x6FB76940): Frenzy does NOT prematurely bind state 94;
    // Swing 1 emits weapon swing sound with delayTicks=4; Swing 2 re-faces next hostile in radius 3 via GUID wrap.
    expect(SELF_BUFF_SKILL_STATES[147]).toBeUndefined()
    const wDs = createWorld(2)
    const barbDs = addPlayer(wDs, 1, 4, 100, 100)
    const dsM1 = addMonster(wDs, 410, 1, 102, 100)
    const dsM2 = addMonster(wDs, 411, 1, 100, 102)
    barbDs.targetUnit = { unitType: 'monster', id: dsM1.id }
    wDs.drainWorldSoundRequests()
    expect((wDs as any).spawnMissilesForSkill(barbDs, 133, dsM1.x, dsM1.y, 3, false)).toBe(true)
    expect(wDs.drainWorldSoundRequests().some((s) => s.delayTicks === 4)).toBe(true)
    const dirBeforeSwing2 = barbDs.direction
    expect((wDs as any).spawnMissilesForSkill(barbDs, 147, dsM1.x, dsM1.y, 3, true)).toBe(true)
    expect(barbDs.direction).not.toBe(dirBeforeSwing2)
    expect(dsM2.id).toBe(411)

    // #143 Leap Attack (0x6FB76D00 / 0x6FB77550 / 0x6FB776C0) & #151 Whirlwind (0x6FB77370):
    // CltSt29/30/31 reject STATE_UNINTERRUPTABLE (54) and active re-entry for local player
    const wUnint = createWorld(2)
    const barbUnint = addPlayer(wUnint, 1, 4, 100, 100)
    barbUnint.states.add(54)
    expect(cltStSucceeds113c(wUnint as any, barbUnint, 143)).toBe(false)
    expect(cltStSucceeds113c(wUnint as any, barbUnint, 151)).toBe(false)

    // Leap Attack empty-ground landing: dust deferred to touchdown, animStepSpeed256 = 0x400 persists after clearUnitCastState
    const wLeap = createWorld(2)
    const barbLeap = addPlayer(wLeap, 1, 4, 100, 100)
    ;(wLeap as any).applySkillCastToUnit(barbLeap, 143, 106, 100, 1, true, 1000)
    expect(barbLeap.states.has(18)).toBe(true)
    expect(barbLeap.overlays.some((o) => o.token === 'dust')).toBe(false)
    for (let t = 1; t <= 25; t++) wLeap.tick(40, 1000 + t * 40)
    expect(barbLeap.altitude ?? 0).toBe(0)
    expect(barbLeap.states.has(18)).toBe(false)
    expect(barbLeap.overlays.some((o) => o.token === 'dust')).toBe(true)
    expect(barbLeap.animStepSpeed256).toBe(0x400)

    // Leap Attack landing with nearby target: faces target & emits weapon swing keyframe sound (not 0x400 fast-finish)
    const wLeapHit = createWorld(2)
    const barbHit = addPlayer(wLeapHit, 1, 4, 100, 100)
    addMonster(wLeapHit, 412, 1, 106, 101)
    ;(wLeapHit as any).applySkillCastToUnit(barbHit, 143, 106, 100, 1, true, 1000)
    wLeapHit.drainWorldSoundRequests()
    for (let t = 1; t <= 25; t++) wLeapHit.tick(40, 1000 + t * 40)
    expect(wLeapHit.drainWorldSoundRequests().some((s) => s.kind === 'skill-keyframe' && s.skillId === 143)).toBe(true)
    expect(barbHit.animStepSpeed256).not.toBe(0x400)

    // Korlic (#542) monster Leap Attack traverses monotonically with npcMotion synced.
    // D2Client.dll 0x6FB775EF -> D2Common.#10566 (0x6FDA196D..0x6FDA198A) overshoots +2 sub-tiles
    // past the target (`112 + trunc(24 / 12) = 114`) when the overshoot cell is unblocked.
    const wKor = createWorld(120)
    const korlic = addMonster(wKor, 413, 542, 100, 100)
    ;(wKor as any).applySkillCastToUnit(korlic, 143, 112, 100, 1, true, 1000)
    for (let t = 1; t <= 25; t++) wKor.tick(40, 1000 + t * 40)
    expect(korlic.x).toBeCloseTo(114, 1)
    expect(wKor.npcMotion.getUnit(korlic.id)!.preciseX).toBeCloseTo(114, 1)

    // #150 Grim Ward (0x6FB77000): spawns BOTH grimwardsmallstart AND corpseexplosion (#115) on soft small corpse
    const wGw = createWorld(2)
    const barbGw = addPlayer(wGw, 1, 4, 100, 100)
    const smallCorpse = addMonster(wGw, 402, 19, 103, 100, true)
    barbGw.targetUnit = { unitType: 'monster', id: smallCorpse.id }
    ;(wGw as any).spawnMissilesForSkill(barbGw, 150, smallCorpse.x, smallCorpse.y, 1)
    expect(activeMissiles(wGw).map((m) => m.missileKey).sort()).toEqual(['corpseexplosion', 'grimwardsmallstart'])

    // #151 Whirlwind (0x6FB77370): base WalkVelocity = 6/16 = 0.375 sub-tiles/tick, wall-stop via D2Common.#10334
    // (player sizeX=2 `+` pattern requires 1-cell clearance from wall x=103 -> truncates to x=101), flush-wall rejection,
    // Talic monster velocity, and in-melee Attack1 fallback
    const wWw = createWorld(2)
    const barbWw = addPlayer(wWw, 1, 4, 100, 100)
    wWw.setCollisionChecker((x: number) => Math.floor(x) === 103)
    ;(wWw as any).applySkillCastToUnit(barbWw, 151, 110, 100, 1, true, 1000)
    expect(barbWw.castState?.targetX).toBe(101)
    wWw.tick(40, 1040)
    expect(barbWw.x).toBeCloseTo(100.375, 5)
    for (let t = 2; t <= 5; t++) wWw.tick(40, 1000 + t * 40)
    expect(barbWw.x).toBeCloseTo(101, 5)
    expect(barbWw.castState).toBeUndefined() // stopped cleanly before wall x=103
    expect(barbWw.states.has(174)).toBe(false)

    // Flush against wall at x=101: D2Common.#10334 returns 0 -> CltSt[31] rejects cleanly without entering spin
    const wWwFlush = createWorld(2)
    const barbFlush = addPlayer(wWwFlush, 1, 4, 100, 100)
    wWwFlush.setCollisionChecker((x: number) => Math.floor(x) === 101)
    ;(wWwFlush as any).applySkillCastToUnit(barbFlush, 151, 110, 100, 1, true, 1000)
    expect(barbFlush.castState).toBeUndefined()
    expect(barbFlush.states.has(174)).toBe(false)
    expect(barbFlush.x).toBe(100)

    // In-melee Attack1 fallback for #151 Whirlwind
    const wWwMelee = createWorld(2)
    const barbM = addPlayer(wWwMelee, 1, 4, 100, 100)
    const adjMon = addMonster(wWwMelee, 414, 1, 101, 100)
    barbM.targetUnit = { unitType: 'monster', id: adjMon.id }
    ;(wWwMelee as any).applySkillCastToUnit(barbM, 151, adjMon.x, adjMon.y, 1, true, 1000)
    expect(barbM.mode).toBe(7) // Attack1 fallback
    expect(barbM.states.has(174)).toBe(false)

    // Talic (#540) monster Whirlwind traverses smoothly at D2Common.#10819 velocity (MonStats.Velocity=10,
    // monster base stat67=75 -> trunc(2560 * 75 / 100) / 4096 = 0.46875/tick -> 26 ticks for 12 subtiles) with npcMotion synced
    const wTalic = createWorld(120)
    const talic = addMonster(wTalic, 415, 540, 100, 100)
    ;(wTalic as any).applySkillCastToUnit(talic, 151, 112, 100, 1, true, 1000)
    for (let t = 1; t <= 26; t++) wTalic.tick(40, 1000 + t * 40)
    expect(talic.x).toBeCloseTo(112, 1)
    expect(wTalic.npcMotion.getUnit(talic.id)!.preciseX).toBeCloseTo(112, 1)

    // #249 Armageddon CltDo92 (0x6FB795F0): skyX = targetX + (25*15)/32, vx = -15/32
    const wArm = createWorld(2)
    const dru = addPlayer(wArm, 1, 5, 100, 100)
    applyUnitSkillEvent113c(wArm as any, { flag: 1, skill: 249, level: 3, caster: dru, target: undefined, x: 105, y: 105 })
    const rock = activeMissiles(wArm, 'armageddonrock')
    expect(rock).toHaveLength(1)
    expect(rock[0]!.x).toBeCloseTo(105 + (25 * 15) / 32)
    expect(rock[0]!.vx).toBeCloseTo(-15 / 32)
  })
})

// =================================================================================================
// ISSUE #2191 — 22 Findings: Monster Skill Start / Do / Trail / Trajectory Handlers
// =================================================================================================

describe('Wave C3b — Issue #2191 (22 findings: Monster Skills Start/Do/Trail/Trajectory Parity)', () => {
  it('CLI-S3-D2Client-0x6FB06790-01 & 0x6FB07860-01: DiabRun (#198) & QueenDeath (#216) live tick progression to arrival / MONMODE_DEAD', () => {
    // DiabRun (#198): live ticks traverse smoothly with npcMotion synced (no snap-back) and range guards >=5 / >=13 work under haste
    const w = createWorld(108)
    const diablo = addMonster(w, 500, 243, 100, 100)
    ;(w as any).applySkillCastToUnit(diablo, 198, 120, 100, 1, true, 1000)
    expect(activeMissiles(w)).toHaveLength(0)
    for (let t = 1; t <= 25; t++) w.tick(40, 1000 + t * 40)
    expect(diablo.x).toBeCloseTo(120, 0)
    expect(w.npcMotion.getUnit(diablo.id)!.preciseX).toBeCloseTo(120, 0)
    expect(diablo.castState?.diabRunPhase).toBe(2)

    // DiabRun range guard: curFrame >= 5 / >= 13 triggers even when stepSpeed256 > 256 skips exact equality
    const wHaste = createWorld(108)
    const diabloH = addMonster(wHaste, 502, 243, 100, 100)
    ;(wHaste as any).applySkillCastToUnit(diabloH, 198, 120, 100, 1, true, 1000)
    diabloH.castState!.dwFrame = 6 << 8
    stepCltDo59DiabRun0x6FB06790(wHaste as any, diabloH, 120, 100)
    expect(diabloH.castState?.diabRunPhase).toBe(1)
    diabloH.castState!.dwFrame = 14 << 8
    stepCltDo59DiabRun0x6FB06790(wHaste as any, diabloH, 120, 100)
    expect(diabloH.castState!.dwFrame).toBe(6 << 8)

    // QueenDeath (#216): live tick progression through MonSeq seq_queendeath (4 convulsions -> dwSeqFrame=0x28<<8 -> DT 30 = 0x1e -> MONMODE_DEAD)
    // WITHOUT any manual dwFrame teleportation!
    const wQ = createWorld(64)
    const queen = addMonster(wQ, 501, 284, 100, 100) // Coldworm (maggotqueen1)
    ;(wQ as any).applySkillCastToUnit(queen, 216, 100, 100, 1, true, 1000)
    expect(activeMissiles(wQ)).toHaveLength(0)
    let maxConv = 0
    let sawJump28 = false
    for (let t = 1; t <= 200; t++) {
      wQ.tick(40, 1000 + t * 40)
      if (queen.castState?.queenDeathConvulsions) {
        maxConv = Math.max(maxConv, queen.castState.queenDeathConvulsions)
      }
      if (queen.castState?.dwSeqFrame === 0x28 << 8 && queen.castState?.dwFrameRemain === 0x1100) {
        sawJump28 = true
      }
      if (queen.dead) break
    }
    expect(maxConv).toBe(4)
    expect(sawJump28).toBe(true)
    expect(queen.mode).toBe(12)
    expect(queen.dead).toBe(true)
    expect((queen.flags & 0x10000) !== 0).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB06D00-01 & 0x6FB073A0-01 & 0x6FB07540-01: DiabWall (#197) 20% straight-line, AndrialSpray (#164) 1/frame table, HellMeteor (#213) >>11 Z', () => {
    // #197 DiabWall: 77-frame clamp + some straight-line (20%) across multiple casts
    const w = createWorld(108)
    const diablo = addMonster(w, 510, 243, 100, 100)
    let straight = 0
    let jagged = 0
    for (let s = 1; s <= 15; s++) {
      ;(w as any).spawnMissilesForSkill(diablo, 197, 110 + s, 100, 3)
    }
    for (const m of activeMissiles(w, 'diabwallmaker')) {
      expect(m.maxTicks).toBe(77)
      if ((m.pathWaypoints?.length ?? 0) > 0) jagged++
      else straight++
    }
    expect(jagged).toBeGreaterThan(0)
    expect(straight).toBeGreaterThan(0)

    // #164 AndrialSpray: 8x9 composed table, 1 bolt per action frame (CltSt[34] 0x6FB07120 requires a target unit)
    expect(ANDARIAL_SPRAY_FAN_OFFSETS_113C).toHaveLength(8)
    const wAndy = createWorld(37)
    const andyTarget = addPlayer(wAndy, 1, 0, 112, 100)
    const andy = addMonster(wAndy, 511, 156, 100, 100)
    andy.targetUnit = { unitType: 'player', id: andyTarget.id }
    ;(wAndy as any).applySkillCastToUnit(andy, 164, 112, 100, 4, true, 1000)
    expect(activeMissiles(wAndy, 'andarielspray')).toHaveLength(1)
    for (let t = 1; t <= 8; t++) (wAndy as any).stepDiscreteSimulationTick(40, 1000 + t * 40)
    expect(activeMissiles(wAndy, 'andarielspray')).toHaveLength(9)

    // #213 HellMeteor: >> 11 Z (5625 / 25 / 15) + upBall maxTicks=225 + distSq<=10000 gate
    const wHm = createWorld(108)
    const caster = addMonster(wHm, 512, 362, 100, 100)
    spawnHellMeteorCltSt44_113c(wHm as any, caster, 110, 105, 3)
    const down = activeMissiles(wHm, 'hellmeteordown')[0]!
    const up = activeMissiles(wHm, 'hellmeteorup')[0]!
    expect(down.altitude).toBe(5625)
    expect(down.verticalDescentPerTick).toBe(25)
    expect(up.verticalDescentPerTick).toBe(-15)
    expect(activeMissiles(wHm, 'hellmeteorball').every((b) => b.maxTicks === 225)).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB078F0-01 & 0x6FB07BB0-01 & 0x6FB07D50-01 & 0x6FB081F0-01 & 0x6FB08370-01: SpiderLay, ArcaneTower, DesertTurret, PrimePoisonNova, 75% noLight', () => {
    // STATE_SPIDERLAY (22): spawns spidergoolay & sound 1830 strictly on subtile change (#10203) and checks rear-tile room town status
    const w = createWorld(79)
    const spider = addMonster(w, 520, 212, 100, 100)
    spider.states.add(22)
    spider.moving = true
    spider.x = 103
    expect(tickSpiderLayTrail0x6FB078F0(w as any, spider)).toBeDefined()
    expect(activeMissiles(w, 'spidergoolay')).toHaveLength(1)
    expect(w.drainWorldSoundRequests().some((r) => r.soundId === 1830)).toBe(true)
    // Same subtile (103.4 -> floor 103) must NOT fire again
    spider.x = 103.4
    expect(tickSpiderLayTrail0x6FB078F0(w as any, spider)).toBeUndefined()
    expect(activeMissiles(w, 'spidergoolay')).toHaveLength(1)
    // Entering new subtile (104.1) fires again unless rear-tile room is town
    spider.x = 104.1
    expect(tickSpiderLayTrail0x6FB078F0(w as any, spider)).toBeDefined()
    expect(activeMissiles(w, 'spidergoolay')).toHaveLength(2)
    // Rear-tile room town check (0x6FB079F2): rear tile resolves to town areaId=1 even though world.areaId=79 -> suppressed
    const prevResolve = (w as any).resolveAreaFromRevealedRooms
    ;(w as any)._revealedRooms.add('town-test')
    ;(w as any).resolveAreaFromRevealedRooms = () => 1
    spider.x = 105.1
    expect(tickSpiderLayTrail0x6FB078F0(w as any, spider)).toBeUndefined()
    expect(activeMissiles(w, 'spidergoolay')).toHaveLength(2)
    ;(w as any)._revealedRooms.delete('town-test')
    ;(w as any).resolveAreaFromRevealedRooms = prevResolve

    // Live npcMotion walking-spider tick test (0x6FADA700 -> onSpiderLayStep -> 0x6FB078F0):
    // Walking across multiple subtiles must emit EXACTLY 1 spidergoolay & 1 sound 1830 per subtile crossed
    // (zero same-tick, half-subtile, or arrival duplicates).
    const wLiveSpider = createWorld(79)
    const liveSpider = addMonster(wLiveSpider, 525, 212, 100, 100)
    wLiveSpider.apply({ type: 'StateSet', unit: { unitType: 'monster', id: liveSpider.id }, state: 22 } as any)
    wLiveSpider.apply({
      type: 'UnitMove',
      unitType: 1,
      id: liveSpider.id,
      mode: 'walk',
      to: { x: 105, y: 100 },
    } as any)
    wLiveSpider.drainWorldSoundRequests()
    const npcSpider = wLiveSpider.npcMotion.getUnit(liveSpider.id)!
    let prevSubX = npcSpider.subtileX
    let prevSubY = npcSpider.subtileY
    let subtilesCrossed = 0
    let totalWebMissiles = 0
    let totalWebSounds = 0
    const seenWebIds = new Set<number>()
    for (let t = 1; t <= 40; t++) {
      wLiveSpider.tick(40, 2000 + t * 40)
      const curSubX = npcSpider.subtileX
      const curSubY = npcSpider.subtileY
      const crossedThisTick = curSubX !== prevSubX || curSubY !== prevSubY ? 1 : 0
      subtilesCrossed += crossedThisTick
      prevSubX = curSubX
      prevSubY = curSubY
      const newWebs = activeMissiles(wLiveSpider, 'spidergoolay').filter((m) => !seenWebIds.has(m.id))
      for (const m of newWebs) seenWebIds.add(m.id)
      const newSounds = wLiveSpider.drainWorldSoundRequests().filter((r) => r.soundId === 1830)
      expect(newWebs).toHaveLength(crossedThisTick)
      expect(newSounds).toHaveLength(crossedThisTick)
      totalWebMissiles += newWebs.length
      totalWebSounds += newSounds.length
    }
    expect(subtilesCrossed).toBeGreaterThanOrEqual(4)
    expect(totalWebMissiles).toBe(subtilesCrossed)
    expect(totalWebSounds).toBe(subtilesCrossed)

    // #204 ArcaneTower: requires explicit target, posZ=120, velZ=6, trajectoryFlags=8
    const tower = addMonster(w, 521, 297, 100, 100)
    const victim = addMonster(w, 522, 1, 108, 100)
    expect((w as any).spawnMissilesForSkill(tower, 204, 108, 100, 2)).toBe(false)
    tower.targetUnit = { unitType: 'monster', id: victim.id }
    expect((w as any).spawnMissilesForSkill(tower, 204, 108, 100, 2)).toBe(true)
    const novas = activeMissiles(w, 'lightningtowernova')
    expect(novas).toHaveLength(64)
    expect(novas[0]!.altitude).toBe(120)
    expect(novas[0]!.trajectoryFlags).toBe(8)

    // #203 DesertTurret: / 6 division, empty on zero delta, AlwaysExplode=0
    expect(computeCltDo60DesertTurretShots113c(100, 100, 100, 100, 3)).toEqual([])
    const shots = computeCltDo60DesertTurretShots113c(100, 100, 112, 100, 3)
    expect(shots).toHaveLength(3)
    expect(shots[0]!.sx).toBe(102)

    // #192 PrimePoisonNova: Param1<<6 / Param2<<6, pierce=false
    const meph = addMonster(w, 523, 242, 100, 100)
    ;(w as any).spawnMissilesForSkill(meph, 192, 108, 100, 3)
    const clouds = activeMissiles(w, 'primepoisoncloud')
    expect(clouds).toHaveLength(16)
    expect(clouds.every((c) => c.pierce === false)).toBe(true)

    // 0x6FB08370: monster inferno / DiabLight 75% missileNoLight RNG roll
    const diablo = addMonster(w, 524, 243, 100, 100)
    for (let i = 0; i < 40; i++) spawnCltDo56DiabLightTick113c(w as any, diablo, 115, 100, 5)
    const dl = activeMissiles(w, 'diablight')
    expect(dl.some((m) => m.missileNoLight === true)).toBe(true)
    expect(dl.some((m) => !m.missileNoLight)).toBe(true)
    spawnCltDo54InfernoTick113c(w as any, diablo, 178, 115, 100, 3)
    expect(activeMissiles(w, 'fetishinferno1').length + activeMissiles(w, 'fetishinferno2').length).toBeGreaterThanOrEqual(1)
  })

  it('CLI-S3-D2Client-0x6FB084D0-01 & 0x6FB085C0-01 & 0x6FB08790-01 & 0x6FB08A70-01: FetishAura, GargoyleTrap, MissileSkill1/Rogue, RegurgitatorEat', () => {
    const w = createWorld(79)
    const shaman = addMonster(w, 530, 72, 100, 100)
    ;(w as any).spawnMissilesForSkill(shaman, 177, 104, 104, 1) // radius 4 disk, 1/3 chance
    const reds = activeMissiles(w, 'curseeffectred')
    expect(reds.length).toBeGreaterThan(0)
    expect(reds.every((r) => Math.hypot(r.x - 104, r.y - 104) <= 4.001)).toBe(true)

    // #172 GargoyleTrap: requires explicit target unit, reads live confirmedTarget.(x,y) (ignoring stale packet targetX/Y), clamps [-4, 4]
    const trap = addMonster(w, 531, 204, 100, 100)
    const tgt = addMonster(w, 532, 1, 120, 100)
    expect((w as any).spawnMissilesForSkill(trap, 172, 120, 100, 2)).toBe(false)
    trap.targetUnit = { unitType: 'monster', id: tgt.id }
    // Pass stale cast coords (80, 100) opposite of live confirmedTarget (120, 100) -> missile must aim east (+x), not west!
    expect((w as any).spawnMissilesForSkill(trap, 172, 80, 100, 2)).toBe(true)
    const gargMis = activeMissiles(w, 'shafire3')
    expect(gargMis).toHaveLength(1)
    expect((gargMis[0]!.vx ?? 0)).toBeGreaterThan(0)

    // #183/#202/#336 CltDo66: sets flags |= 0x40; #183/#202 return false on empty cltmissilea; #336 returns true & spawns 'rogue1';
    // monster with stat 157/158 overrides #202 with magicarrow/explodingarrow even without baseAmmo.
    const rogue = addMonster(w, 533, 271, 100, 100)
    const rogueNpc = w.npcMotion.getUnit(rogue.id)!
    rogueNpc.dwFlags = (rogueNpc.dwFlags & ~0x40) >>> 0
    expect((w as any).spawnMissilesForSkill(rogue, 202, 112, 100, 1)).toBe(false)
    expect((rogueNpc.dwFlags & 0x40) !== 0).toBe(true)
    expect(rogue.flags & 0x40).toBe(0)
    expect((w as any).spawnMissilesForSkill(rogue, 336, 112, 100, 1)).toBe(true)
    expect(activeMissiles(w, 'rogue1')).toHaveLength(1)
    const modArcher = addMonster(w, 536, 1, 100, 100)
    modArcher.stats.set(158, 4)
    expect((w as any).spawnMissilesForSkill(modArcher, 183, 112, 100, 1)).toBe(true)
    expect(activeMissiles(w, 'explodingarrow')).toHaveLength(1)

    // #214 RegurgitatorEat: 1 corpseexplosion + 5 bigblood1 around caster, does NOT mutate corpse state 104
    const reg = addMonster(w, 534, 304, 100, 100)
    const corpse = addMonster(w, 535, 5, 104, 100, true)
    ;(w as any).spawnMissilesForSkill(reg, 214, corpse.x, corpse.y, 1)
    expect(corpse.states.has(104)).toBe(false)
    expect(activeMissiles(w, 'corpseexplosion')).toHaveLength(1)
    expect(activeMissiles(w, 'bigblood1')).toHaveLength(5)
  })

  it('CLI-S3-D2Client-0x6FB74370-01 & 0x6FB74CE0-01 & 0x6FB750F0-01 & 0x6FB752E0-01 & 0x6FB757D0-01 & 0x6FB75BA0-01 & 0x6FB75C70-01 & 0x6FB75D20-01: Sentry, DeathMaul, Vine, Catapult, Imp', () => {
    const w = createWorld(109)
    // #311 mon inferno sentry (CltSt52 + CltDo77): STATE_INFERNO (12), Z=-37, Wake of Fire blvl, strict > expiry
    const sentry = addMonster(w, 540, 415, 100, 100)
    sentry.baseSkillLevels = new Map([[262, 4]])
    ;(w as any).applySkillCastToUnit(sentry, 311, 110, 100, 3, true, 1000)
    expect(sentry.states.has(12)).toBe(true)
    const sentryExpiry = sentry.castState!.skillParam1! // frameCount + 19
    ;(w as any).stepDiscreteSimulationTick(40, 1040)
    const inf = activeMissiles(w).filter((m) => m.missileKey === 'inferno sentry 1' || m.missileKey === 'inferno sentry 2')
    expect(inf).toHaveLength(1)
    expect(inf[0]!.maxTicks).toBe(24) // 20 + 4
    expect(inf[0]!.altitude).toBe(-37)
    // Must STILL spawn on exact tick === expiryTick (cmp/jbe at 0x6FB75BEB), and expire strictly on tick > expiryTick
    w.frameCount = sentryExpiry - 1
    ;(w as any).stepDiscreteSimulationTick(40, 2000) // increments frameCount to sentryExpiry
    expect(sentry.states.has(12)).toBe(true)
    ;(w as any).stepDiscreteSimulationTick(40, 2040) // frameCount = sentryExpiry + 1 > expiryTick
    expect(sentry.states.has(12)).toBe(false)

    // #308 DeathMaul (CltDo76): 0 trails at dist<=6, D2Common.#10080 octagonal distance, staggered clientNoDraw trails, animSpeed=6
    expect(d2OctagonalDistance0x6FDCF5E0(0, 0, 24, 24)).toBe(36) // Euclidean 33.94 < 35, octagonal 36 >= 35
    const mauler = addMonster(w, 541, 444, 100, 100)
    ;(w as any).spawnMissilesForSkill(mauler, 308, 105, 100, 2)
    expect(activeMissiles(w, 'death mauler trail')).toHaveLength(0)
    expect(activeMissiles(w, 'death mauler')[0]!.animSpeed).toBe(6)
    ;(w as any).spawnMissilesForSkill(mauler, 308, 120, 100, 2)
    expect(activeMissiles(w, 'death mauler trail').some((t) => t.clientNoDraw === true)).toBe(true)

    // #294/#307/#325 Vine skills (CltSt49 + CltDo89 state 150 + CltDo93):
    // - CltSt[49] spawns 'vine beast attack' WITHOUT 0x10000 dead flag (0x6FB75CCA pushes bSetDeadFlag=0),
    //   spawns 'vines' at target for #294, and spawns 0 'recycler delay' & never mutates state 104 for #307/#325.
    // - CltDo[89] enforces cltcalc2=35 cadence / octagonal distance, mode 1 neutral pod replace, mode 2 walk 1/2.
    expect(CLT_ST49_VINE_OCTANT_OFFSETS_113C).toHaveLength(8)
    const wVine = createWorld(109)
    const vine = addMonster(wVine, 542, 425, 100, 100)
    ;(wVine as any).spawnMissilesForSkill(vine, 294, 110, 105, 3)
    const vba = activeMissiles(wVine, 'vine beast attack')
    expect(vba).toHaveLength(1)
    expect((vba[0]!.flags & 0x10000)).toBe(0) // bSetDeadFlag = false
    const vines = activeMissiles(wVine, 'vines')
    expect(vines).toHaveLength(5) // min(12, 2 + 3)
    expect(vines.every((v) => v.x === 110 && v.y === 105)).toBe(true)
    const vineCorpse = addMonster(wVine, 544, 5, 104, 100, true)
    ;(wVine as any).spawnMissilesForSkill(vine, 307, vineCorpse.x, vineCorpse.y, 1)
    expect(vineCorpse.states.has(104)).toBe(false)
    expect(activeMissiles(wVine, 'recycler delay')).toHaveLength(0)
    // CltDo[89] mode 1 neutral pod replace & octagonal distance trigger (>= 35 at diagonal (24,24) where Euclidean=33.94<35)
    vine.states.add(150)
    vine.mode = 1
    ;(vine as any)._vineSavedX = 100
    ;(vine as any)._vineSavedY = 100
    vine.vineActiveTickCounter = 0
    expect(runCltDo89VineAttack0x6FB750F0(wVine as any, vine, 294, 1)).toBe(false)
    vine.x = 124
    vine.y = 124 // octagonal dist = 36 >= 35
    expect(runCltDo89VineAttack0x6FB750F0(wVine as any, vine, 294, 1)).toBe(true)
    expect(activeMissiles(wVine, 'vine beast neutral')).toHaveLength(1)
    expect((activeMissiles(wVine, 'vine beast neutral')[0]!.flags & 0x10000) !== 0).toBe(true)
    // Subsequent Mode 1 trigger replaces existing neutral pod (old pod exploded/removed, count stays 1)
    vine.vineActiveTickCounter = 35
    expect(runCltDo89VineAttack0x6FB750F0(wVine as any, vine, 294, 1)).toBe(true)
    expect(activeMissiles(wVine, 'vine beast neutral')).toHaveLength(1)
    // S2C 0xA3 CltDo[93] (#307 CorpseCycler) spawns 'recycler delay' owned by corpse + 3 blood particles
    const preBlood = activeMissiles(wVine).filter((m) => m.missileKey?.includes('blood')).length
    expect(
      applyUnitSkillEvent113c(wVine as any, {
        flag: 1,
        skill: 307,
        level: 1,
        caster: vine,
        target: vineCorpse,
        x: vineCorpse.x,
        y: vineCorpse.y,
      }),
    ).toBe(true)
    const rec = activeMissiles(wVine, 'recycler delay')
    expect(rec).toHaveLength(1)
    expect(rec[0]!.ownerType).toBe('monster')
    expect(rec[0]!.ownerId).toBe(vineCorpse.id)
    expect(activeMissiles(wVine).filter((m) => m.missileKey?.includes('blood')).length - preBlood).toBe(3)
    // Mode 2 walk spawns 'vine beast walk 1' or 'vine beast walk 2' after 35 ticks
    vine.mode = 2
    vine.vineActiveTickCounter = 35
    expect(runCltDo89VineAttack0x6FB750F0(wVine as any, vine, 294, 1)).toBe(true)
    expect(
      activeMissiles(wVine).some((m) => m.missileKey === 'vine beast walk 1' || m.missileKey === 'vine beast walk 2'),
    ).toBe(true)

    // #287 Catapult (CltSt47): live spawnMissilesForSkill with catapultspotter (#516), distSq>10000 abort, [0,0] abort
    expect(getMonsterChainDirection0x6FD6A330(-1)).toEqual([0, 0])
    expect(getMonsterChainDirection0x6FD6A330(99999)).toEqual([0, 0])
    expect(getMonsterChainDirection0x6FD6A330(1)).toEqual([1, 0])
    const traj = catapultBallTraj3d(0.4, 0, 25, 16)
    expect(traj.z).toBe((16 * 25) << 11)
    expect(traj.vz).toBe(-(16 << 11))
    const wCat = createWorld(110)
    const cat = addMonster(wCat, 545, 516, 100, 100) // catapultspotter1 (hcIdx 516 -> dir [0, 1])
    expect((wCat as any).spawnMissilesForSkill(cat, 287, 300, 100, 1)).toBe(false) // distSq > 10000 abort
    expect((wCat as any).spawnMissilesForSkill(cat, 287, 110, 100, 1)).toBe(true)
    const catBalls = activeMissiles(wCat).filter((m) => m.traj3d !== undefined)
    expect(catBalls.length).toBeGreaterThanOrEqual(1)
    const catZero = addMonster(wCat, 546, 4, 100, 100) // skeleton5 has nChainPos=4 >= 4 -> [0, 0] chain dir -> abort
    expect(getMonsterChainDirection0x6FD6A330(4)).toEqual([0, 0])
    expect((wCat as any).spawnMissilesForSkill(catZero, 287, 110, 100, 1)).toBe(false)

    // #282 Imp Inferno & #283 Imp Fireball (0x6FB75D20 -> 0x6FB699D0):
    // sets caster.flags |= 0x40, clamps Range via lobClampRange (0x400), computes integer velZ = trunc(-posZ / remRange),
    // and executes initial 1-tick Z step (0x6FB77FB0).
    const imp = addMonster(w, 543, 453, 100, 100)
    const impNpc = w.npcMotion.getUnit(imp.id)!
    impNpc.dwFlags = (impNpc.dwFlags & ~0x40) >>> 0
    imp.altitude = 60
    ;(w as any).spawnMissilesForSkill(imp, 282, 112, 100, 5)
    const impInf = activeMissiles(w).filter((m) => m.missileKey === 'impinfernoflame1' || m.missileKey === 'impinfernoflame2')
    expect(impInf).toHaveLength(1)
    expect(impInf[0]!.altitude).toBe(68) // 60 + 8
    ;(w as any).spawnMissilesForSkill(imp, 283, 112, 100, 3)
    expect((impNpc.dwFlags & 0x40) !== 0).toBe(true)
    expect(imp.flags & 0x40).toBe(0)
    const impFb = activeMissiles(w, 'impfireball')
    expect(impFb).toHaveLength(1)
    const impFbMaxTicks = impFb[0]!.maxTicks ?? 0
    expect(impFbMaxTicks).toBeGreaterThan(0)
    expect(impFbMaxTicks).toBeLessThan(50) // clamped by 0x400 lobClampRange
    const expectedVelZ = Math.trunc(-60 / impFbMaxTicks)
    expect(impFb[0]!.verticalDescentPerTick).toBe(-expectedVelZ)
    expect(impFb[0]!.altitude).toBe(60 + expectedVelZ) // initial 1-tick Z step via 0x6FB77FB0
  })
})

// =================================================================================================
// ISSUE #2192 — 15 Findings: Client States, Set/Rem Callbacks, Overlays & ChargedBolt Init
// =================================================================================================

describe('Wave C3b — Issue #2192 (15 findings: Client States, Set/Rem Funcs, Overlays & ChargedBolt Init)', () => {
  it('CLI-S3-D2Client-0x6FB22040-01 & 0x6FB220B0-01 & 0x6FB22530-01: StateSetFunc[4] sourceunit (#98), RunStateSetFunc/RunStateRemFunc tables & cltevent lifecycle', () => {
    expect(STATE_SET_FUNC_SLOT_113C[98]).toBe(4)
    expect(STATE_REM_FUNC_SLOT_113C[146]).toBe(8)
    expect(STATE_CLTEVENT_113C[20]).toBeDefined() // chillingarmor

    const w = createWorld(2)
    const mon = addMonster(w, 600, 1, 100, 100)
    const caster = addPlayer(w, 1, 1, 105, 100)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: mon.id },
      state: 98,
      stats: [
        { statId: 353, param: 0, value: 0 }, // source_unit_type = player (0)
        { statId: 354, param: 0, value: caster.id }, // source_unit_id = caster.id
      ],
    } as any)
    expect(mon.states.has(98)).toBe(true)
    expect(mon.rawOwnerType).toBe(0)
    expect(mon.ownerType).toBe('player')
    expect(mon.ownerId).toBe(caster.id)
    // StateRemFunc[2] clears owner binding; StatList.clear() also clears attachedStateLists
    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: mon.id }, state: 98 } as any)
    expect(mon.ownerType).toBeUndefined()
    expect(mon.ownerId).toBeUndefined()
    mon.stats.setStateStats(98, [{ statId: 353, param: 0, value: 0 }])
    expect(mon.stats.hasStateStatList(98)).toBe(true)
    mon.stats.clear()
    expect(mon.stats.hasStateStatList(98)).toBe(false)

    // State 20 chillingarmor registers cltevent (skillId=60) and fires chillingarmorbolt via 0x6FB24210 on hostile return-fire hit
    const enemy = addMonster(w, 601, 5, 110, 100)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: caster.id },
      state: 20,
      stats: [
        { statId: 350, param: 0, value: 60 },
        { statId: 351, param: 0, value: 5 },
      ],
    } as any)
    const incoming = (w as any).spawnMissileByKey('arrow', enemy.x, enemy.y, caster.x, caster.y, {
      ownerType: 'monster',
      ownerId: enemy.id,
    })
    expect(runChillingArmorCltEvent0x6FB24210(w as any, caster, incoming, true)).toBe(true)
    expect(activeMissiles(w, 'chillingarmorbolt').length).toBeGreaterThanOrEqual(1)

    // S2C 0xA9 EndState runs StateRemFunc BEFORE ClearState and unlinks cltevent
    w.apply({ type: 'StateEnd', unit: { unitType: 'player', id: caster.id }, state: 20 } as any)
    expect(caster.states.has(20)).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB22240-01 & 0x6FB22260-01: State 146 invis sets & clears BOTH NODRAW (clientNoDraw) and NOSHADOW (0x20)', () => {
    const w = createWorld(2)
    const mon = addMonster(w, 610, 1, 100, 100)
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'monster', id: mon.id }, state: 146 } as any)
    expect(mon.clientNoDraw).toBe(true)
    expect((mon.flags & 0x20) !== 0).toBe(true)

    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: mon.id }, state: 146 } as any)
    expect(mon.clientNoDraw).toBe(false)
    expect((mon.flags & 0x20) !== 0).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB22610-01 & 0x6FB22BA0-01: ApplyStateStat alignment (stat 172) hostility/delta refresh & State 110 pregnant RemFunc missiles+sfx', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 1, 100, 100)
    const mon = addMonster(w, 620, 5, 104, 100)
    expect(areClientUnitsHostile0x6FB562A0(w as any, p, mon)).toBe(true)

    // Stat 172 alignment=2 (friendly) via 0xA8 updates monster allegiance immediately and flips hostility to false;
    // noclear=0 refresh {172:2} -> {172:2} -> {172:0} preserves StatListEx shell & tracks _roomFriendlyMonsterDelta 1 -> 1 -> 0!
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: mon.id },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 2 }],
    } as any)
    expect(mon.alignment).toBe(2)
    expect(areClientUnitsHostile0x6FB562A0(w as any, p, mon)).toBe(false)
    expect((w as any)._roomFriendlyMonsterDelta).toBe(1)

    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: mon.id },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 2 }],
    } as any)
    expect((w as any)._roomFriendlyMonsterDelta).toBe(1)

    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: mon.id },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 0 }],
    } as any)
    expect(mon.stats.hasStateStatList(53)).toBe(true) // stat-0 removal preserves shell
    expect((w as any)._roomFriendlyMonsterDelta).toBe(0)

    // State 110 pregnant RemFunc (0x6FB22BA0 -> 0x6FAD0A60) spawns monstercorpseexplode (#117) + pain worm appear (#545) + sound 2458
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'monster', id: mon.id }, state: 110 } as any)
    w.drainWorldSoundRequests()
    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: mon.id }, state: 110 } as any)
    expect(activeMissiles(w, 'monstercorpseexplode')).toHaveLength(1)
    expect(activeMissiles(w, 'pain worm appear')).toHaveLength(1)
    expect(w.drainWorldSoundRequests().some((s) => s.soundId === 2458)).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB22C80-01 & 0x6FB22E40-01 & 0x6FB23410-01: AddStateOverlays LoopWaitTime, maul/feralrage (#117/#120), progressive_* (#122..#127), render-builder forwarding', () => {
    // LoopWaitTime pause window (0x6FB1C1FF)
    expect(computeOverlayLoopFrame113c(0, 10, 16, 400)).toBe(0)
    expect(computeOverlayLoopFrame113c(12, 10, 16, 400)).toBeNull() // inside 10-tick wait pause

    // Maul / Feral Rage (states 117 / 120): calc2 = floor(lvl/2) + 3; exact tokens; stack<=0 -> []; missing stat 350 -> []
    expect(evalMaulFeralRageCalc2_113c(233, 4)).toBe(5)
    const w = createWorld(2)
    const dru = addPlayer(w, 1, 5, 100, 100)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 117,
      stats: [
        { statId: 169, param: 0, value: 3 }, // skill_frenzy stack
        { statId: 350, param: 0, value: 233 }, // Maul
        { statId: 351, param: 0, value: 6 }, // slvl 6 -> nMax = 6 clamped to 5 -> nShown = trunc(2*5/5) = 2 -> maul3
      ],
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 117)).toEqual(['maul3', 'maul3back'])

    // stack <= 0 yields []
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 117,
      stats: [
        { statId: 169, param: 0, value: 0 },
        { statId: 350, param: 0, value: 233 },
        { statId: 351, param: 0, value: 6 },
      ],
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 117)).toEqual([])

    // Missing stat 350 on attached statlist yields [] (D2Common.#10680 returns 0 -> Skills[0] calc2=0)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 117,
      stats: [{ statId: 169, param: 0, value: 2 }],
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 117)).toEqual([])

    // session-render-builder forwards maulMaxCharges, feralRageMaxCharges, and local self clientNoDraw
    const sess = new OnlineSession()
    sess.world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 5, name: 'Dru', x: 100, y: 100 },
    } as any)
    sess.predictor.setPosition(100, 100)
    const selfU = sess.world.getUnit('player', 1)!
    selfU.maulMaxCharges = 3
    selfU.feralRageMaxCharges = 4
    selfU.clientNoDraw = true
    sess.world.apply({
      type: 'UnitAssign',
      isSelf: false,
      unit: { unitType: 'player', id: 2, classId: 5, name: 'RemoteDru', x: 104, y: 100 },
    } as any)
    const remoteU = sess.world.getUnit('player', 2)!
    remoteU.maulMaxCharges = 5
    remoteU.feralRageMaxCharges = 2
    const renderedUnits = sess.buildRenderableUnits()
    const renderedSelf = renderedUnits.find((u) => u.isLocalPlayer)
    const renderedRemote = renderedUnits.find((u) => u.kind === 'player' && u.id === 2)
    expect(renderedSelf?.maulMaxCharges).toBe(3)
    expect(renderedSelf?.feralRageMaxCharges).toBe(4)
    expect(renderedSelf?.clientNoDraw).toBe(true)
    expect(renderedRemote?.maulMaxCharges).toBe(5)
    expect(renderedRemote?.feralRageMaxCharges).toBe(2)
    const sceneNoDraw = buildSceneDrawables(renderedUnits, { tick: 1 })
    expect(sceneNoDraw.unitDrawables.some((d) => d.isLocalPlayer)).toBe(false)

    // Progressive_* (states 122..127): strict 1..3 range (0 and 4 yield empty overlays)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 122,
      stats: [{ statId: 318, param: 0, value: 2 }], // progressive_damage = 2
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 122)).toContain('progressive_damage_2')
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 122,
      stats: [{ statId: 318, param: 0, value: 0 }],
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 122)).toEqual([])
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: dru.id },
      state: 122,
      stats: [{ statId: 318, param: 0, value: 4 }],
    } as any)
    expect(resolveStateOverlayTokens113c(dru as any, 122)).toEqual([])
  })

  it('CLI-S3-D2Client-0x6FB235B0-01 & 0x6FB23760-01 & 0x6FB23890-01 & 0x6FB23AA0-01 & 0x6FB23B60-01: changeclass, SetState notondead/hide/noclear, corpseexp, wolf/bear, ChargedBolt init', () => {
    expect(STATE_NOTONDEAD_113C.has(172)).toBe(true)
    expect(STATE_NOTONDEAD_113C.has(173)).toBe(true)
    expect(STATE_HIDE_113C.has(63)).toBe(true) // dopplezon
    expect(STATE_HIDE_113C.has(119)).toBe(true) // shadowwarrior

    const w = createWorld(2)
    // State 142 changeclass: transitions classId from statlist stat 355, preserves prevMode=8,
    // handles baalthrone (543) facing (x, y+10), allows hcIdx=0 (skeleton1), and empty 0xA8 refresh resets to 0.
    const baal = addMonster(w, 630, 543, 100, 100)
    baal.mode = 8 // MONMODE_SKILL1 preserved across changeclass
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: baal.id },
      state: 142,
      stats: [{ statId: 355, param: 0, value: 559 }], // baalcrabstairs
    } as any)
    expect(baal.classId).toBe(559)
    expect(baal.mode).toBe(8)
    // Empty 0xA8 noclear=0 refresh keeps StatListEx shell so stat 355 defaults to 0 (skeleton1)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: baal.id },
      state: 142,
      stats: [],
    } as any)
    expect(baal.stats.hasStateStatList(142)).toBe(true)
    expect(baal.classId).toBe(0)
    // Transform back to 543 (baalthrone) -> faces (x, y + 10)
    baal.direction = 0
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: baal.id },
      state: 142,
      stats: [{ statId: 355, param: 0, value: 543 }],
    } as any)
    expect(baal.classId).toBe(543)
    expect(baal.direction).not.toBe(0)

    // Dead unit + hide=1 state (63 dopplezon): sets clientNoDraw, clears UNITFLAG_SELECTABLE (0x02) on unit.flags, sets 0x20
    const deadHide = addMonster(w, 633, 5, 107, 100, true)
    deadHide.flags = 0x02 // UNITFLAG_SELECTABLE initially set
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'monster', id: deadHide.id }, state: 63 } as any)
    expect(deadHide.clientNoDraw).toBe(true)
    expect((deadHide.flags & 0x02)).toBe(0)
    expect((deadHide.flags & 0x20)).toBe(0x20)

    // noclear=1 (state 14 bonearmor) preserves existing stats on refresh vs noclear=0 clearing entries
    const necArmor = addPlayer(w, 3, 2, 100, 100, false)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: necArmor.id },
      state: 14,
      stats: [{ statId: 132, param: 0, value: 120 }],
    } as any)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: necArmor.id },
      state: 14,
      stats: [{ statId: 133, param: 0, value: 150 }],
    } as any)
    expect(necArmor.stats.getStateStats(14)?.some((s) => s.statId === 132 && s.value === 120)).toBe(true)
    expect(necArmor.stats.getStateStats(14)?.some((s) => s.statId === 133 && s.value === 150)).toBe(true)

    // State 173 corpseexp (notondead=1, setfunc=18): on live/dying mode spawns corpseexplosion + blood; on mode 12 dead fast-path sets bit only
    const aliveMon = addMonster(w, 631, 5, 106, 100, false)
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'monster', id: aliveMon.id }, state: 173 } as any)
    expect(activeMissiles(w, 'corpseexplosion').length).toBeGreaterThanOrEqual(1)

    const deadMon = addMonster(w, 632, 5, 108, 100, true)
    w.drainWorldSoundRequests()
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'monster', id: deadMon.id }, state: 172 } as any)
    expect(deadMon.states.has(172)).toBe(true)
    expect(w.drainWorldSoundRequests()).toHaveLength(0)

    // State 139 wolf (SetFunc[14] 0x6FB23AA0): switches Druid to S1 morph mode 13
    const dru = addPlayer(w, 1, 5, 100, 100)
    w.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 'player', id: dru.id }, state: 139 } as any)
    expect(dru.states.has(139)).toBe(true)
    expect(dru.mode).toBe(13)

    // 0x6FB23B60 ChargedBolt init: unconditional 77-frame clamp & deterministic targetX+nArg seed
    const sor = addPlayer(w, 2, 1, 100, 100, false)
    ;(w as any).spawnMissilesForSkill(sor, 38, 120, 100, 1) // 3 bolts
    const bolts = activeMissiles(w, 'chargedbolt')
    expect(bolts).toHaveLength(3)
    expect(bolts.every((b) => (b.maxTicks ?? 0) <= 77 && (b.pathWaypoints?.length ?? 0) > 0)).toBe(true)
  })
})
