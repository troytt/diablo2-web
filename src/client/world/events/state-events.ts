/**
 * `StateSkillEffect`, `StateSet`, and `StateEnd` event handlers.
 */

import { D2COMMON_10160_PathUpdateDirection } from '../../../common/path/index.ts'
import { monsterLight113c } from '../../../common/units/light-sources-113c.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { STATE_OVERLAYS, STATE_PGSV_OVERLAYS } from '../../../common/data/overlays-meta.ts'
import { removeOverlayVariantsByName0x6FB227F0 } from '../bone-armor-overlays-113c.ts'
import { applyClientMonsterChangeClassOverlays113c } from '../monster-overlays-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { SKILLS_TXT_ROW_COUNT } from '../quest-fx-data-113c.ts'
import {
  playStateCastOverlay113c,
  playStateRemOverlay113c,
  removeStateCastOverlay113c,
} from '../state-cast-overlay-113c.ts'
import {
  BLAZE_STATE_ID_113C,
  isPredictedState113c,
  releasePredictedState113c,
  removeUnitStateAndStats113c,
} from '../state-ids-113c.ts'
import { stateOffSoundRequest113c, stateOnSoundRequest113c } from '../state-on-sound-113c.ts'
import {
  applyTransformRefresh0x6FB234D0,
  dispatchStateRemFunc0x6FB220B0,
  dispatchStateSetFunc0x6FB22530,
  isUnitInDeadMode113c,
  readStateListStatParam0,
  STATE_HIDE_113C,
  STATE_NOTONDEAD_113C,
  STATE_TRANSFORM_113C,
  updateMonsterAllegiance0x6FB559E0,
} from '../state-funcs-113c.ts'
import {
  forceStopLeap0x6FB77290,
  runCltDo45Whirlwind0x6FB764B0,
  updateUnitDwFlags113c,
} from '../world-skill-missiles.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type {
  StateEndEventInput,
  StateSetEventInput,
  StateSkillEffectEventInput,
} from './event-types.ts'
import {
  applyMonsterModifierEffects0x6FAD0F20,
  seedMonsterInitStatsAndSkills0x6FAFD160,
  syncMonsterNpcMotionState113c,
} from './shared-monster-helpers.ts'
import {
  clearRevivedCorpseMarks113c,
  isUnitDead0x6FB55440,
  UNITFLAG_SELECTABLE,
} from './shared-unit-helpers.ts'

/** v1.13c `States.txt` / `states.bin` record count (`gnStates`, valid IDs `0..184`, checked at `0x6fb2377f`/`0x6fb220c5`). */

const STATES_TXT_ROW_COUNT_113C = 185

/**
 * v1.13c `States.txt` rows with `noclear = 1` (`D2Common.dll 0x6fdafd8d`: bit 36 = `0x24` ->
 * byte `+0x14` bit `0x10` = `gdwBitMasks[4]`, tested at `D2Client.dll 0x6fb237ec..0x6fb237f5`).
 * Re-setting an already-active state clears its existing StatList via `D2Common.#10343` unless `noclear = 1`.
 */
const STATE_NOCLEAR_113C: ReadonlySet<number> = new Set([14, 151])

/** `D2Client.dll 0x6fb5f841..0x6fb5f8af`: all v1.13c `Skills.txt` rows (0..356) whose `srvdofunc` (`+0x2e`) hits a non-default jump-table slot in `0x6fb5f894`. */

const SKILL_FORCE_STOP_SRVDOFUNC_113C: Readonly<Record<number, number>> = {
  107: 0x43, // Charge -> 0x6fadb4c0
  132: 0x4d, // Leap -> 0x6fb77290
  143: 0x4e, // Leap Attack -> 0x6fb77290
  151: 0x4c, // Whirlwind -> 0x6fb76450
  352: 0x43, // SerpentCharge -> 0x6fadb4c0
}

const STATE_SKILL_MOVE_113C = 0x12

const STATE_UNINTERRUPTABLE_113C = 0x36

const WHIRLWIND_LOOP_SOUND_ID_113C = 0x9e3

/** `D2Client.dll 0x6fb76472..0x6fb764a1`: stop looping Whirlwind sound `0x9e3` (2531) bound to `unit`. */

function emitWhirlwindLoopStop113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  isSelf: boolean,
): void {
  world.pushSoundRequest({
    kind: 'unit-sound-stop',
    soundId: WHIRLWIND_LOOP_SOUND_ID_113C,
    skillId: 151,
    unitId: unit.id,
    unit: {
      unitType: unit.unitType,
      id: unit.id,
      x: unit.x,
      y: unit.y,
      ...(isSelf ? { isLocalPlayer: true } : {}),
    },
    x: unit.x,
    y: unit.y,
    local: isSelf,
  })
}

export function handleStateSkillEffect(world: ClientWorldInternal, ev: StateSkillEffectEventInput): void {
  // D2Client.dll 0x6fb5f7f0 (S2C 0xA5 ForceStopSkill):
  // 1. Lookup existing unit via 0x6fb54e20; NULL -> return (never fabricate phantom unit).
  // 2. Bounds-check 0 <= u16@6 (skillId) < [sgptDataTables+0xba0] (357).
  // 3. Dispatch on i16 [SkillsTxt+0x2e] (srvdofunc) via jump table 0x6fb5f894 / index table 0x6fb5f8a4:
  //    - 0x43 (67: Charge #107, SerpentCharge #352) -> 0x6fadb4c0: skillFlags bit0=>|=2, clear STATE_UNINTERRUPTABLE (0x36=54)
  //    - 0x4c (76: Whirlwind #151) -> 0x6fb76450: skillFlags bit0=>|=2, stop loop sound 0x9e3 (2531)
  //    - 0x4d/0x4e (77: Leap #132, 78: Leap Attack #143) -> 0x6fb77290 -> 0x6fb76060: restore landing collision
  // 4. Unconditionally clear STATE_SKILL_MOVE (0x12=18) via D2Common.#10945.
  const unitRef = ev.unit ?? ev.target
  if (!unitRef) return
  const unit = world.getUnit(unitRef.unitType, unitRef.id)
  if (!unit) return
  if (!Number.isInteger(ev.skillId) || ev.skillId < 0 || ev.skillId >= SKILLS_TXT_ROW_COUNT) {
    return
  }
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  const prevCastSkillId = unit.castState?.skillId
  const srvDoFunc = SKILL_FORCE_STOP_SRVDOFUNC_113C[ev.skillId] ?? 0
  switch (srvDoFunc) {
    case 0x43: {
      // 0x6fadb4c0: Charge (#107) / SerpentCharge (#352) — set bit 1 of usedSkillFlags (when bit 0 set)
      // and clear STATE_UNINTERRUPTABLE (54) WITHOUT clearing castState, so CltDo[37] (0x6FADB6E0)
      // executes radius-3 melee fallback & #436/#441 non-truncation on live 0xA5 packets.
      if (unit.usedSkillFlags !== undefined && (unit.usedSkillFlags & 0x01) !== 0) {
        unit.usedSkillFlags |= 0x02
      }
      removeUnitStateAndStats113c(unit, STATE_UNINTERRUPTABLE_113C, isSelf ? world._self : undefined)
      break
    }
    case 0x4c: {
      // 0x6fb76450: Whirlwind (#151) — always stop looping sound 0x9e3 (2531) even without active castState
      if (unit.usedSkillFlags !== undefined && (unit.usedSkillFlags & 0x01) !== 0) {
        unit.usedSkillFlags |= 0x02
      }
      // Run CltDo[45] stop-phase cleanup before clearing an active Whirlwind castState (or a
      // still-reserved 0x0401 WW state without castState) so the destination collision pattern,
      // collisionMask (0x0401), and usedSkillFlags are never leaked (0x6FB764B0). When no WW
      // cast/reservation is active, leave usedSkillFlags at 0x03 per raw 0x6FB76450.
      // emitStopSound=false avoids double-stopping sound 2531 alongside clearUnitCastState / emitWhirlwindLoopStop113c.
      const hasActiveWhirlwind =
        prevCastSkillId === 151 ||
        (prevCastSkillId === undefined &&
          unit.usedSkillParams?.skillId === 151 &&
          unit.collisionMask === 0x0401)
      if (hasActiveWhirlwind && ((unit.usedSkillFlags ?? 0) & 0x03) === 0x03) {
        runCltDo45Whirlwind0x6FB764B0(world, unit, 151, false)
      }
      world.clearUnitCastState(unit)
      removeUnitStateAndStats113c(unit, 174, isSelf ? world._self : undefined)
      if (prevCastSkillId !== 151) {
        emitWhirlwindLoopStop113c(world, unit, isSelf)
      }
      break
    }
    case 0x4d:
    case 0x4e: {
      // 0x6fb77290 -> 0x6fb57e20 + 0x6fb76060: Leap (#132) / Leap Attack (#143) force-stop.
      // Clears reserved destination collision, repositions living unit to saved (Param1, Param2),
      // and restores footprint/move mask/pathType. Does NOT attach a 'dust' overlay.
      forceStopLeap0x6FB77290(world, unit)
      unit.altitude = 0
      unit.traj3d = undefined
      world.clearUnitCastState(unit)
      break
    }
    default: {
      // D2Client.dll 0x6fb5f854..0x6fb5f886: non-0x43/0x4C/0x4D/0x4E srvdofunc only clears STATE_SKILL_MOVE (0x12).
      break
    }
  }
  removeUnitStateAndStats113c(unit, STATE_SKILL_MOVE_113C, isSelf ? world._self : undefined)
}

export function handleStateSet(world: ClientWorldInternal, ev: StateSetEventInput): void {
  const unitRef = ev.unit ?? ev.target
  if (!unitRef) return
  // D2Client.dll 0x6fb5ded1 (0xA7), 0x6fb5dd94 (0xA8), 0x6fb5dbb4 (0xAA): NULL unit -> return immediately (no phantom unit).
  const unit = world.getUnit(unitRef.unitType, unitRef.id)
  if (!unit) return
  // S2C 0xAA lists several states; D2Client 0x6fb5db90 sets each one (0x6fb5dc03), including a
  // state whose stat list bailed out (the packet ends after it without calling StateSetFunc 0x6fb22530).
  const entries = ev.states ?? [{ state: ev.state, stats: ev.stats }]
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  for (const entry of entries) {
    const entryAborted0xAA = ev.origin === 0xaa && (entry as { complete?: boolean }).complete === false
    // D2Client.dll 0x6fb2377f / 0x6fb2254f: reject state IDs outside 0..gnStates-1 (185 in v1.13c).
    if (!Number.isInteger(entry.state) || entry.state < 0 || entry.state >= STATES_TXT_ROW_COUNT_113C) {
      if (entryAborted0xAA) break
      continue
    }
    const wasPredictedOnly = isPredictedState113c(unit, entry.state)
    const predictedSoundAlreadyPlayed = unit.predictedStateOnSoundPlayed?.has(entry.state) ?? false
    const wasAlreadySet = unit.states.has(entry.state)
    // Speculatively added states that stayed silent must not suppress `States.txt` `onsound` on real 0xA7/0xA8.
    const wasAlreadySetForOnSound = wasAlreadySet && (!wasPredictedOnly || predictedSoundAlreadyPlayed)
    const hadStat172Before =
      unit.unitType === 'monster' &&
      readStateListStatParam0(unit.stats.getStateStats(entry.state), 172) !== undefined
    const prevAlign = unit.unitType === 'monster' ? (unit.alignment ?? 4) : 4
    // D2Client.dll 0x6FB237A5..0x6FB237D1: States.txt notondead (+0x14 bit 0x80: #172 restinpeace, #173 corpseexp):
    // when unit is already in MONMODE_DEAD (12) or PLRMODE_DEAD (17), SetState ONLY sets the state bit (#10945)
    // and returns without playing onsound, clearing statlist, adding overlays, or running transform/hide logic.
    const isNotOnDeadFastPath = STATE_NOTONDEAD_113C.has(entry.state) && isUnitInDeadMode113c(unit)
    let clearedExistingEntries = false
    if (isNotOnDeadFastPath) {
      unit.states.add(entry.state)
      releasePredictedState113c(unit, entry.state)
      if (entry.state === BLAZE_STATE_ID_113C) unit.blazeUntilTick = undefined
      else if (entry.state === 144) unit.hurricaneUntilTick = undefined
      else if (entry.state === 145) unit.armageddonUntilTick = undefined
      if (isSelf) {
        if (world._predictedSelfAuraState === entry.state) world._predictedSelfAuraState = null
        world._self.states.add(entry.state)
      }
    } else {
      // D2Client 0x6fb23760: States.txt onsound plays only when the state was not already set (0x6fb237fc).
      const stateOnSound = stateOnSoundRequest113c(unit, entry.state, wasAlreadySetForOnSound)
      if (stateOnSound) world.pushSoundRequest(stateOnSound)
      // D2Client 0x6fb237d6..0x6fb237fa: if already active and States.txt `noclear` (+0x14 bit 4: #14/#151) is 0,
      // clear entries INSIDE the existing StatListEx via D2Common.#10343 WITHOUT freeing/unlinking the shell.
      if (wasAlreadySet && !STATE_NOCLEAR_113C.has(entry.state)) {
        unit.stats.clearStateStatEntries(entry.state)
        unit.states.removeStateStats(entry.state)
        if (isSelf) {
          world._self.stats.clearStateStatEntries(entry.state)
        }
        clearedExistingEntries = true
      }
      unit.states.add(entry.state)
      // 0x6fb2382d -> 0x6FB22C80: States.txt castoverlay runs unconditionally on SetState (even on refresh!).
      playStateCastOverlay113c(world, unit, entry.state)
      releasePredictedState113c(unit, entry.state)
      if (entry.state === BLAZE_STATE_ID_113C) unit.blazeUntilTick = undefined
      else if (entry.state === 144) unit.hurricaneUntilTick = undefined
      else if (entry.state === 145) unit.armageddonUntilTick = undefined
      if (isSelf) {
        if (world._predictedSelfAuraState === entry.state) world._predictedSelfAuraState = null
        world._self.states.add(entry.state)
      }
      // 0x6FB23832..0x6FB2386B: IsDead (0x6FB55440) && HasHideState (D2Common.#10341) ->
      // set UNITFLAGEX_NODRAW (0x40000), clear UNITFLAG_SELECTABLE (0x02), set UNITFLAG_NOSHADOW (0x20).
      if (isUnitDead0x6FB55440(unit)) {
        let hasHide = false
        for (const s of unit.states) {
          if (STATE_HIDE_113C.has(s)) {
            hasHide = true
            break
          }
        }
        if (hasHide) {
          unit.clientNoDraw = true
          unit.selectableCleared = true
          unit.flags = ((unit.flags & ~UNITFLAG_SELECTABLE) | 0x20) >>> 0
          if (unit.unitType === 'monster') {
            const npcUnit = world.npcMotion.getUnit(unit.id)
            if (npcUnit) {
              npcUnit.dwFlags = ((npcUnit.dwFlags & ~UNITFLAG_SELECTABLE) | 0x20) >>> 0
            }
          }
        }
      }
      // 0x6FB23874..0x6FB2387A: States.txt transform (+0x10 bit 0x08) -> refresh unit gfx/mode (0x6FB234D0).
      if (STATE_TRANSFORM_113C.has(entry.state)) {
        applyTransformRefresh0x6FB234D0(world, unit, isSelf)
      }
    }
    let entryHasStat172 = false
    if (entry.stats && entry.stats.length > 0) {
      // D2Client 0x6fb22610 -> D2Common.#10188: merge per `(statId, param)` (removing entries set to 0, keeping shell).
      const merged = unit.stats.mergeStateStats(entry.state, entry.stats)
      if (merged.length > 0) {
        unit.states.add(entry.state, merged)
      } else {
        unit.states.removeStateStats(entry.state)
      }
      if (isSelf) {
        world._self.stats.mergeStateStats(entry.state, entry.stats)
      }
      for (const st of entry.stats) {
        if (st.statId === 172 && (st.param ?? 0) === 0) {
          entryHasStat172 = true
          break
        }
      }
    }
    // 0x6FB22698..0x6FB226A5 -> 0x6FB559E0: derive allegiance after clear + merge so noclear=0 refresh
    // neither leaves stale alignment when stat 172 is dropped nor double-increments the room friendly counter.
    if (unit.unitType === 'monster' && (entryHasStat172 || (clearedExistingEntries && hadStat172Before))) {
      updateMonsterAllegiance0x6FB559E0(world, unit, prevAlign, unit.stats.get(172))
    }
    // D2Client StateSetFunc dispatch (`0x6fb22530`):
    // - `0xA7` (`0x6fb5dee2`): runs unconditionally after `SetState`.
    // - `0xA8` (`0x6fb5dea3`): runs ONLY when stat loop hit `0x1FF` (`ev.complete === true`).
    // - `0xAA` (`0x6fb5dcfa`): runs ONLY when that state's stat list completed (`entry.complete === true`).
    // - `0xA5`: does not call `0x6fb22530`.
    const runsSetFunc =
      ev.origin === undefined ||
      ev.origin === 0xa7 ||
      (ev.origin === 0xa8 && ev.complete === true) ||
      (ev.origin === 0xaa && (entry as { complete?: boolean }).complete === true)
    if (runsSetFunc) {
      dispatchStateSetFunc0x6FB22530(world, unit, entry.state, isSelf, {
        applyChangeClass: (u, stateStats) => {
          // States.txt #142 `changeclass` (StateSetFunc[5] @ 0x6FB235B0 -> 0x6FAFD610):
          // Requires monster + attached state 142 statlist; reads stat 355 (param 0) only (no global fallback),
          // allows hcIdx 0 (skeleton1), preserves prevMode === 8 (MONMODE_SKILL1) else NU (1), and for
          // newClassId === 543 (0x21F baalthrone) faces (x, y + 10) via D2Common.#10739.
          if (u.unitType !== 'monster' || !u.stats.hasStateStatList(142)) return
          // D2Common.#10680 returns 0 when stat 355 is absent from an attached StatListEx (e.g. value=0 skeleton1).
          const newClassId = readStateListStatParam0(stateStats, 355) ?? 0
          if (
            typeof newClassId !== 'number' ||
            !Number.isInteger(newClassId) ||
            newClassId < 0 ||
            newClassId >= MONSTATS_113C_ROWS.length
          ) {
            return
          }
          const prevMode = u.mode
          applyClientMonsterChangeClassOverlays113c(u, newClassId, () => world._nextOverlayId++)
          u.stats.set(67, 100, 0)
          u.stats.set(68, 100, 0)
          u.stats.set(69, 100, 0)
          u.stats.set(7, 0x8000, 0)
          u.stats.set(6, 0x8000, 0)
          seedMonsterInitStatsAndSkills0x6FAFD160(world, u, false)
          const [baseLightRadius, baseLightR, baseLightG, baseLightB] = monsterLight113c(newClassId)
          u.monsterLight =
            baseLightRadius > 0
              ? { radius: baseLightRadius, r: baseLightR, g: baseLightG, b: baseLightB }
              : undefined
          world.initMonsterPaletteIndex(u)
          if (u.bossMods && u.bossMods.length > 0 && u.bossMods[0] !== 0) {
            applyMonsterModifierEffects0x6FAD0F20(world, u, u.bossMods)
          }
          const nextMode = prevMode === 8 ? 8 : 1
          u.mode = nextMode
          const npcUnit = world.npcMotion.changeMonsterClass0x6FAFD610(u.id, newClassId, nextMode)
          // 0x6FB235F9..0x6FB2361A: newClassId === 0x21F (543 baalthrone) -> D2Common.#10739(pPath, x, y + 10, 1)
          if (newClassId === 543) {
            const bx = Math.floor(u.x)
            const by = Math.floor(u.y) + 10
            u.faceToward(bx, by, true)
            if (npcUnit?.pDynamicPath) {
              D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, u.targetDirection)
            }
          }
        },
        applyRevive: (u) => {
          // D2Client.dll 0x6FB23560: clear 0x40, unconditionally force mode 1 (Neutral),
          // set 0x80000000 (UNITFLAG_ISREVIVE), and refresh dynamic path collision (#10704).
          updateUnitDwFlags113c(world, u, 0x40, 0x80000000)
          if (u.unitType !== 'monster') {
            u.mode = 1
            return
          }
          clearRevivedCorpseMarks113c(u)
          const reviveLife = u.lifePct > 0 ? u.lifePct : 128
          u.reviveMonster(reviveLife, 1)
          const revivedNpc = world.npcMotion.reviveMonster(u.id, reviveLife, 1, true)
          if (revivedNpc?.pDynamicPath) {
            u.collisionPattern = revivedNpc.pDynamicPath.dwCollisionPattern
          }
          u.diedAtMs = undefined
          world._deadSoundUnitIds.delete(u.id)
          const existingPet = world._pets.get(u.id)
          if (existingPet) {
            existingPet.isDead = false
            if (existingPet.lifePct <= 0) {
              existingPet.lifePct = u.lifePct
              existingPet.lifePctScale = 128
            }
          }
        },
      })
    }
    // D2Client.dll 0x6fb5db90: a stat-list bail-out terminates the entire 0xAA loop (protects synthetic events too).
    if (entryAborted0xAA) break
  }
  // 0x6FB226D8..0x6FB226EB -> D2Common.#10819: refresh anim speed across ALL player modes (not only locomotion 2/3/6)
  // so attackrate (68) / other_animrate (69) / velocitypercent (67) updates apply immediately in attack/cast/block/gethit.
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
  } else if (unit.unitType === 'monster') {
    syncMonsterNpcMotionState113c(world, unit)
  }
}

export function handleStateEnd(world: ClientWorldInternal, ev: StateEndEventInput): void {
  const unitRef = ev.unit ?? ev.target
  if (!unitRef) return
  // D2Client.dll 0x6fb5dd51..0x6fb5dd53 (0xA9): NULL unit or state >= gnStates (185, 0x6fb220c5/0x6fb2364f) -> return.
  if (!Number.isInteger(ev.state) || ev.state < 0 || ev.state >= STATES_TXT_ROW_COUNT_113C) return
  const unit = world.getUnit(unitRef.unitType, unitRef.id)
  if (!unit) return
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  const wasActive = unit.states.has(ev.state)
  const prevAlignForEnd = unit.unitType === 'monster' ? (unit.alignment ?? unit.stats.get(172)) : 0
  const shouldRecomputeAlign =
    unit.unitType === 'monster' &&
    (readStateListStatParam0(unit.stats.getStateStats(ev.state), 172) !== undefined ||
      unit.alignment !== undefined)
  // 1. StateRemFunc (`0x6fb220b0` @ `0x6fb5dd5d`) runs strictly BEFORE ClearState (`0x6fb23630` @ `0x6fb5dd65`)
  //    so all 12 remfunc slots & cltevent unlink inspect the still-attached state statlist.
  dispatchStateRemFunc0x6FB220B0(world, unit, ev.state, isSelf)
  // 2. ClearState (`0x6fb23630` @ `0x6fb5dd65`): frees statlist, plays `offsound` (0x6fb2369f),
  //    clears state bit (0x6fb236bb), removes cast/state overlays, plays `removerlay` (0x6fb236cd),
  //    runs transform refresh (0x6fb2373d -> 0x6fb234d0), and refreshes anim speed (#10819 at 0x6fb2374d).
  const offSnd = stateOffSoundRequest113c(unit, ev.state, wasActive)
  if (offSnd) {
    world.pushSoundRequest(offSnd)
  }
  unit.states.remove(ev.state)
  releasePredictedState113c(unit, ev.state)
  if (ev.state === BLAZE_STATE_ID_113C) unit.blazeUntilTick = undefined
  else if (ev.state === 144) unit.hurricaneUntilTick = undefined
  else if (ev.state === 145) unit.armageddonUntilTick = undefined
  unit.stats.removeStateStats(ev.state)
  if (shouldRecomputeAlign) {
    updateMonsterAllegiance0x6FB559E0(world, unit, prevAlignForEnd, unit.stats.get(172))
  }
  removeStateCastOverlay113c(unit, ev.state)
  // D2Client.dll 0x6fb236cd: plays `removerlay` unconditionally (not gated on `wasActive`).
  playStateRemOverlay113c(world, unit, ev.state)
  const stateOverlayTokens = STATE_OVERLAYS[ev.state]
  const pgsvToken = STATE_PGSV_OVERLAYS[ev.state]
  if (stateOverlayTokens || pgsvToken) {
    const tokensToRemove = new Set<string>(
      stateOverlayTokens
        ? (Array.isArray(stateOverlayTokens) ? stateOverlayTokens : [stateOverlayTokens]).map(
            (t) => String(t).toLowerCase(),
          )
        : [],
    )
    if (ev.state === 20) {
      tokensToRemove.add('chillarmor')
      tokensToRemove.add('chillingarmor')
    } else if (ev.state === 151) {
      for (let i = 1; i <= 3; i++) {
        tokensToRemove.add(`cyclonearmor${i}front`)
        tokensToRemove.add(`cyclonearmor${i}back`)
      }
    } else if (pgsvToken) {
      const prefix = pgsvToken.slice(0, -1).toLowerCase()
      for (let i = 1; i <= 3; i++) {
        tokensToRemove.add(`${prefix}${i}`)
      }
    }
    for (const tok of tokensToRemove) {
      removeOverlayVariantsByName0x6FB227F0(unit, tok)
    }
    unit.overlays = unit.overlays.filter(
      (o) => !tokensToRemove.has(o.token.toLowerCase()),
    )
  }
  if (isSelf) {
    if (world._predictedSelfAuraState === ev.state) world._predictedSelfAuraState = null
    world._self.states.delete(ev.state)
    world._self.stats.removeStateStats(ev.state)
  }
  if (STATE_TRANSFORM_113C.has(ev.state)) {
    applyTransformRefresh0x6FB234D0(world, unit, isSelf)
  }
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
  } else if (unit.unitType === 'monster') {
    syncMonsterNpcMotionState113c(world, unit)
  }
}
