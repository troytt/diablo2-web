/**
 * World tick driver and 8-phase 25Hz discrete simulation tick (`src/client/world/sim/world-tick.ts`).
 */

import { overheadSpeechByteLength113c, overheadSpeechTtlMs113c } from '../../../common/chat/chat-113c.ts'
import { resolveCjkVoiceSubtitle113c } from '../../../common/chat/cjk-voice-subtitles-113c.ts'
import { MONMODE_KNOCKBACK, MONMODE_NEUTRAL } from '../../../common/path/index.ts'
import { getObjectsTxtRecord113c, OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import { removeUnitOverlay113c } from '../bone-armor-overlays-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { tickObjectAnimWithEffects113c } from '../object-light.ts'
import { checkCainGibbetSound0x6FAD3803, updateObjectModeSound113c } from '../object-sound-113c.ts'
import { stepTraj3dZ } from '../quest-fx-horadric-113c.ts'
import { updateActiveClientStates0x6FB508E0 } from '../skill-active-states-113c.ts'
import { dispatchStateRemFunc0x6FB220B0 } from '../state-funcs-113c.ts'
import { BLAZE_STATE_ID_113C, expirePredictedStates113c } from '../state-ids-113c.ts'
import { tickUnitFootsteps25Hz113cImpl } from '../world-skill-missiles.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { stepUnitOverlays0x6FB1C130 } from './expire-states.ts'
import { getOrCreateMissileTickCache, populateMissileTickCache } from './missile-collision.ts'
import { runObjectClientFnStep } from './object-client-step.ts'
import {
  stepDiscreteChannelingSkills,
  stepDiscreteChargeSkill,
  stepDiscreteMovementSkills,
  stepDiscretePlayerMonsterTimers,
  stepDiscreteUnitSkillTimers,
} from './world-tick-units.ts'

export function tickWorldImpl(this: ClientWorldInternal, dtMs = 40, nowMs?: number): void {
  if (!Number.isFinite(dtMs)) {
    throw new RangeError(`dtMs must be a finite number, got ${String(dtMs)}`)
  }
  const safeDt = Math.min(200, Math.max(0, dtMs))
  this._tickAccumulatorMs = Math.min(200, this._tickAccumulatorMs + safeDt)
  this._simTimeMs += safeDt
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    this._timeMs = nowMs
  } else {
    this._timeMs += safeDt
  }

  this.expireCastStates(nowMs, safeDt)
  this.refreshSelfLocomotionAnimSpeed()

  const D2_TICK_MS = 40
  const EPSILON = 1e-4
  while (this._tickAccumulatorMs >= D2_TICK_MS - EPSILON) {
    this._tickAccumulatorMs = Math.max(0, this._tickAccumulatorMs - D2_TICK_MS)
    this.stepDiscreteSimulationTick(D2_TICK_MS, nowMs)
  }
  this.updateScreenShake()

  for (const unit of this._units.values()) {
    if (unit.dead || unit.unitType === 'item' || unit.unitType === 'tile') continue
    if (unit.unitType === 'monster' && this.npcMotion.getUnit(unit.id) !== undefined) {
      continue
    }
    if (this.skipSelfTurnStep && unit.unitType === 'player' && (unit.id === this.selfId || (this.selfId === 0 && unit.id === 1))) {
      continue
    }
    unit.advanceTurn(safeDt)
  }

  if (!this.skipSelfTurnStep && this._pendingMeleeAttack !== null && this.selfId !== 0) {
    const targetUnit = this.getUnit(
      this._pendingMeleeAttack.target.unitType,
      this._pendingMeleeAttack.target.id,
    )
    const selfUnit = this.getUnit('player', this.selfId)
    if (targetUnit && selfUnit) {
      selfUnit.targetX = targetUnit.x
      selfUnit.targetY = targetUnit.y
      selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
    }
  }

  // Continuous unit movement interpolation across display frames (standalone mode, non-monster units)
  if (safeDt > 0 && !this.skipRemoteUnitStep) {
    const inTown = isTownLevel(this.areaId)
    for (const unit of this._units.playerUnits()) {
      if (unit.dead || unit.castState) {
        continue
      }
      if (unit.targetX === undefined || unit.targetY === undefined) {
        unit.moving = false
        continue
      }
      const dx = unit.targetX - unit.x
      const dy = unit.targetY - unit.y
      const dist = Math.hypot(dx, dy)
      if (dist === 0) {
        unit.moving = false
        continue
      }
      const speedSubTilesPerSec = 10
      const step = (safeDt / 1000) * speedSubTilesPerSec
      if (step <= 0) continue

      const moveDist = Math.min(step, dist)
      const ux = dx / dist
      const uy = dy / dist
      const samples = Math.max(1, Math.ceil(moveDist / 0.125))
      let lastSafeX = unit.x
      let lastSafeY = unit.y
      let hitWall = false

      for (let i = 1; i <= samples; i++) {
        const stepFrac = (moveDist * i) / samples
        const sx = i === samples && dist <= step ? unit.targetX : unit.x + ux * stepFrac
        const sy = i === samples && dist <= step ? unit.targetY : unit.y + uy * stepFrac
        if (this.isSubTileBlocked(sx, sy)) {
          hitWall = true
          break
        }
        lastSafeX = sx
        lastSafeY = sy
      }

      if (hitWall) {
        unit.x = lastSafeX
        unit.y = lastSafeY
        unit.targetX = lastSafeX
        unit.targetY = lastSafeY
        unit.moving = false
        unit.moveMode = 'stop'
        if (
          unit.unitType === 'player' &&
          (unit.mode === 2 || unit.mode === 3 || unit.mode === 6 || unit.mode === 19)
        ) {
          unit.mode = inTown ? 5 : 1
        }
        continue
      }

      if (dist <= step) {
        unit.x = unit.targetX
        unit.y = unit.targetY
        unit.moving = false
        if (
          unit.unitType === 'player' &&
          (unit.mode === 2 || unit.mode === 3 || unit.mode === 6 || unit.mode === 19)
        ) {
          unit.mode = inTown ? 5 : 1
          unit.moveMode = 'stop'
          if (unit.id === this.selfId || this.selfId === 0) {
            this._self.mode = unit.mode
            this._self.moving = false
          }
        }
      } else {
        unit.x = lastSafeX
        unit.y = lastSafeY
        unit.moving = true
      }
    }
  }

  if (!this.skipSelfTurnStep && this._pendingMeleeAttack !== null) {
    this.checkPendingMeleeAttack(nowMs)
  }
}

export function stepDiscreteSimulationTickImpl(this: ClientWorldInternal, _tickDtMs = 40, nowMs?: number): void {
  this.frameCount++
  // 1.13c 0x6FACBE90 (PlayerOnRoomChanged) -> 0x6FB032C0 (worldstone shake once per visit of levels 131 / 132).
  this.onPlayerRoomChanged0x6FACBE90(this.areaId)
  this.updateWorldstoneShakeTrigger(this.areaId)

  // 0x6FAD41C5..0x6FAD41F5: step deferred Forgotten Tower speech timers set by 0x2C code 92 after code 37.
  if (this._towerDeferredSpeechArmed) {
    const tick1 = this._towerDeferredSpeechTick1
    const pendingSid = this._pendingTowerSpeechSoundId
    if (pendingSid && tick1 !== undefined && this.frameCount >= tick1) {
      this._towerDeferredSpeechArmed = false
      this._pendingTowerSpeechSoundId = 0
      this.pushSoundRequest({
        speechSoundId: pendingSid,
        eventCode: 37,
        unit: { unitType: 'player', id: this.selfId, x: this._self.x, y: this._self.y },
        x: this._self.x,
        y: this._self.y,
      })
      // D2Client.dll 0x6FB2C270: emit deferred Forgotten Tower CJK subtitle when speech actually fires.
      const selfUnit = this.selfId ? this.getUnit('player', this.selfId) : undefined
      if (selfUnit) {
        const cjkSubtitle = resolveCjkVoiceSubtitle113c(
          'player',
          selfUnit.classId ?? this._self.charClass ?? 0,
          pendingSid,
          this.lang,
        )
        if (cjkSubtitle !== null) {
          const tNow = this.resolveEventNowMs()
          const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cjkSubtitle))
          selfUnit.overheadText = cjkSubtitle
          selfUnit.overheadExpireMs = tNow + ttlMs
          ;(selfUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          ;(selfUnit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
          selfUnit.overheadColor = 0
        }
      }
    }
  }

  // D2Client.dll 0x6FB58110 (`TickAllClientUnits`): strict 8-table deterministic 25 Hz phase order:
  // (1) server items -> (2) client missiles -> (3) client objects -> (4) server players ->
  // (5) server monsters -> (6) server objects -> (7) server tiles -> (8) client monsters.
  const phaseBuckets = this._tickPhaseBuckets as Array<Array<ClientUnit | undefined>>
  const phase1Items = phaseBuckets[0]!
  const phase2Missiles = phaseBuckets[1]!
  const phase3ClientObjects = phaseBuckets[2]!
  const phase4Players = phaseBuckets[3]!
  const phase5ServerMonsters = phaseBuckets[4]!
  const phase6ServerObjects = phaseBuckets[5]!
  const phase7Tiles = phaseBuckets[6]!
  const phase8ClientMonsters = phaseBuckets[7]!
  let c0 = 0
  let c1 = 0
  let c2 = 0
  let c3 = 0
  let c4 = 0
  let c5 = 0
  let c6 = 0
  let c7 = 0

  for (const u of this._units.values()) {
    const isClientOnly = (u.flags & 0x200000) !== 0
    switch (u.unitType) {
      case 'item':
        phase1Items[c0++] = u
        break
      case 'missile':
        phase2Missiles[c1++] = u
        break
      case 'object':
        if (isClientOnly) phase3ClientObjects[c2++] = u
        else phase6ServerObjects[c5++] = u
        break
      case 'player':
        phase4Players[c3++] = u
        break
      case 'monster':
        if (isClientOnly) phase8ClientMonsters[c7++] = u
        else phase5ServerMonsters[c4++] = u
        break
      case 'tile':
        phase7Tiles[c6++] = u
        break
    }
  }
  let phaseCounts = tickPhaseCountsByBuckets.get(phaseBuckets)
  if (phaseCounts === undefined) {
    phaseCounts = new Int32Array(8)
    tickPhaseCountsByBuckets.set(phaseBuckets, phaseCounts)
  }
  phaseCounts[0] = c0
  phaseCounts[1] = c1
  phaseCounts[2] = c2
  phaseCounts[3] = c3
  phaseCounts[4] = c4
  phaseCounts[5] = c5
  phaseCounts[6] = c6
  phaseCounts[7] = c7

  this.npcMotion.beginWorldTick()
  const missileTickCache = c1 > 0 ? getOrCreateMissileTickCache(this) : null
  if (missileTickCache !== null) {
    populateMissileTickCache(this, missileTickCache)
  }

  let objectNowMs: number | undefined
  try {
    for (let phaseIdx = 0; phaseIdx < 8; phaseIdx += 1) {
      const bucket = phaseBuckets[phaseIdx]!
      const bucketLen = phaseCounts[phaseIdx]!
      for (let unitIdx = 0; unitIdx < bucketLen; unitIdx += 1) {
        const unit = bucket[unitIdx]!
    if (!this._units.has(unit.key)) continue

    // D2Client.dll 0x6FADB1EC..0x6FADB299 (UpdateUnitTick step 1):
    // For non-local units with dwFlags bit 23 (0x800000):
    // - if dwFlagsEx bit 5 (0x20): queue C2S 0x4B RequestEntityUpdate and clear both bits;
    // - if client-only bit 21 (0x200000): unlink/free unit immediately.
    const isSelfUnitTick = unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
    if (!isSelfUnitTick && (unit.flags & 0x800000) !== 0) {
      if ((unit.flagsEx & 0x20) !== 0) {
        this._pendingEntityUpdateRequests.push({
          unitType: unitTypeToId(unit.unitType),
          id: unit.id,
        })
        unit.flags = (unit.flags & ~0x800000) >>> 0
        unit.flagsEx = (unit.flagsEx & ~0x20) >>> 0
      }
      if ((unit.flags & 0x200000) !== 0) {
        this.apply({ type: 'UnitRemove', unitType: unitTypeToId(unit.unitType), id: unit.id })
        continue
      }
      // D2Client.dll 0x6FADB276: je 0x6fadb338 — return early without ticking overlays/unit on this frame.
      continue
    }

    // D2Client.dll 0x6FADB29F..0x6FADB2A5 (UpdateUnitTick step 2):
    // Expire timed client stat sublists (#11093) and advance unit overlays (0x6FB1C130) BEFORE unit-type tick!
    if (unit.predictedStateUntilTick !== undefined && unit.predictedStateUntilTick.size > 0) {
      expirePredictedStates113c(
        unit,
        this.frameCount,
        isSelfUnitTick ? this._self : undefined,
        (expiredStateId) => {
          dispatchStateRemFunc0x6FB220B0(this, unit, expiredStateId, isSelfUnitTick)
          if (expiredStateId === BLAZE_STATE_ID_113C) unit.blazeUntilTick = undefined
          else if (expiredStateId === 144) unit.hurricaneUntilTick = undefined
          else if (expiredStateId === 145) unit.armageddonUntilTick = undefined
          if (isSelfUnitTick && this._predictedSelfAuraState === expiredStateId) {
            this._predictedSelfAuraState = null
          }
        },
      )
    }
    if (unit.overlays.length > 0) stepUnitOverlays0x6FB1C130(this, unit)

    // 1. Step missile units (1 simulation tick)
    if (unit.unitType === 'missile') {
      this.stepMissileUnit(unit)
      continue
    }

    // D2Client.dll 0x6FADB2A5: step non-missile 3D trajectories (e.g. izualghost #406, tyrael3 #521).
    // Leap / Leap Attack (skills 132 / 143) step their own traj3d in the skill block below (avoid double-stepping).
    const isLeapTrajActive =
      !unit.dead &&
      unit.castState !== undefined &&
      !unit.castState.chargeInPlaceAttack &&
      (unit.castState.skillId === 132 || unit.castState.skillId === 143)
    if (unit.traj3d !== undefined && !unit.traj3d.stopped && !isLeapTrajActive) {
      unit.altitude = stepTraj3dZ(unit.traj3d)
      if (unit.trajectory3d !== undefined) {
        unit.trajectory3d.x = unit.traj3d.x ?? 0
        unit.trajectory3d.y = unit.traj3d.y ?? 0
        unit.trajectory3d.z = unit.traj3d.z
      }
    }

    // 1m. Step monster unit motion + mode sync (0x6FAFF4A0 + 0x6FB5BC20) inside phase 5 / phase 8!
    if (unit.unitType === 'monster') {
      if (!unit.dead) {
        const mMode = unit.mode
        unit._wasMovingThisTick = mMode === 2 || Boolean(unit.moving)
        if (
          mMode === 4 ||
          mMode === 5 ||
          mMode === 7 ||
          mMode === 8 ||
          mMode === 9 ||
          mMode === 10 ||
          mMode === 11 ||
          mMode === 14
        ) {
          if (!unit.castState && unit._lastModeMissileMode !== mMode) {
            this.spawnMonsterModeMissile(unit, mMode)
          }
        } else if (unit._lastModeMissileMode !== undefined) {
          unit._lastModeMissileMode = undefined
        }
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit && unit.mode !== npcUnit.dwAnimMode) {
          if (unit.mode === MONMODE_KNOCKBACK && unit.moveMode === 'knockback') {
            const tx = unit.targetX ?? unit.x
            const ty = unit.targetY ?? unit.y
            const dist = Math.hypot(tx - unit.x, ty - unit.y)
            if (dist <= 1.0) {
              unit.x = tx
              unit.y = ty
              unit.moving = false
              unit.moveMode = 'stop'
              unit.mode = MONMODE_NEUTRAL
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, MONMODE_NEUTRAL)
            } else {
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, unit.mode)
            }
          } else {
            this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, unit.mode)
          }
        }
      }
      const monSkillDrivenMotion =
        !unit.dead &&
        unit.castState !== undefined &&
        !unit.castState.chargeInPlaceAttack &&
        (unit.castState.skillId === 107 ||
          unit.castState.skillId === 352 ||
          unit.castState.skillId === 132 ||
          unit.castState.skillId === 143 ||
          unit.castState.skillId === 151 ||
          unit.castState.skillId === 198 ||
          unit.castState.skillId === 216)
      if (monSkillDrivenMotion) {
        // Skill CltDo state machine owns displacement & sequence frames on this tick; drain any queued packets
        // without running npcMotion.tickUnit (which would overwrite unit.x/y or prematurely end the SQ clip).
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit && npcUnit.queue.length > 0) {
          this.npcMotion.drainUnitQueue(npcUnit)
        }
      } else {
        this.npcMotion.tickUnit(unit.id)
      }
      if (!this._units.has(unit.key)) continue
    }

    // 1a. Objects: the 25 Hz animation step 0x6fad5660 (run by the per-object update 0x6fad5b40 before ClientFn),
    // which owns the client auto transition 1 → 2 and its `SetObjectLight(Lit[2])` (object-light.ts).
    if (unit.unitType === 'object') {
      if (!Number.isInteger(unit.classId) || unit.classId < 0 || unit.classId >= OBJECTS_TXT_113C.length) {
        continue
      }
      objectNowMs ??= this.resolveEventNowMs(nowMs)
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      if (
        Number.isInteger(unit.mode) &&
        unit.mode >= 0 &&
        unit.mode < objectRecord.lit.length
      ) {
        const animRes = tickObjectAnimWithEffects113c(unit, objectRecord, objectNowMs)
        if (animRes.transitionedToMode2 || animRes.doorFinalizedMode !== undefined) {
          this.updateObjectCollisionFootprint(unit)
        }
        if (animRes.removeOverlayId === 0x47) {
        // 0x6fb19660: remove only the first matching overlay node (incl. chained follow-ups).
        removeUnitOverlay113c(unit, 'multigleam')
        }
        if (animRes.spawnCritterClassId !== undefined && (animRes.spawnCritterCount ?? 0) > 0) {
          // 0x6FAD5660 -> 0x6FAC6EB0: Objects.bin Parm7 ambient client-only critters (flags |= 0x200000).
          const critterClassId = animRes.spawnCritterClassId
          const count = animRes.spawnCritterCount ?? 4
          for (let ci = 0; ci < count; ci++) {
            const clientId = 950000 + ((this._nextOverlayId++ & 0x7fff))
            const ox = unit.x + ((ci & 1) === 0 ? -1 : 1)
            const oy = unit.y + ((ci & 2) === 0 ? -1 : 1)
            this.apply({
              type: 'UnitAssign',
              unit: {
                unitType: 'monster',
                id: clientId,
                classId: critterClassId,
                x: ox,
                y: oy,
                mode: 1,
                lifePct: 128,
                flags: 0x200000,
              },
            })
            const spawned = this.getUnit('monster', clientId)
            if (spawned) {
              spawned.flags = (spawned.flags | 0x200000) >>> 0
            }
          }
        }
      }
      // 0x6fad5b4d..0x6fad5b5b: step (2) runs ClientFn BEFORE 0x6fad37e0 mode sound!
      // On server-synced objects, only ClientFn > 3 runs here (`cmp BYTE PTR [ecx+0x1b4], 0x3; jbe`);
      // ClientFn 1..3 run only on client-only objects (`(unit.flags & 0x200000) !== 0`, 0x6fb580bd).
      // When ClientFn returns 0 (unit removed OR ClientFn 4/5/6 handled audio directly), bail out.
      const isClientOnlyObj = (unit.flags & 0x200000) !== 0
      const shouldRunClientFn =
        objectRecord.clientFn > 3 || (isClientOnlyObj && objectRecord.clientFn >= 1 && objectRecord.clientFn <= 3)
      let suppressModeSound = false
      if (shouldRunClientFn) {
        const cfOutcome = runObjectClientFnStep.call(this, unit, objectRecord, objectNowMs)
        if (cfOutcome === 'removed') continue
        if (cfOutcome === 'suppressModeSound') suppressModeSound = true
      }
      // 0x6fad5b60: step (3) runs object mode sound handler 0x6fad37e0 (#991 / #998) unless ClientFn returned 0.
      // Control ALWAYS continues to step (4) unit.queuedPackets drain (0x6FADB333) when the unit survives!
      if (!suppressModeSound) {
        const cainHelpSoundId = checkCainGibbetSound0x6FAD3803(
          unit,
          Math.hypot(unit.x - this._self.x, unit.y - this._self.y),
        )
        if (cainHelpSoundId > 0) {
          this.pushSoundRequest({
            soundId: cainHelpSoundId,
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
          })
        }
        for (const snd of updateObjectModeSound113c(unit, objectRecord)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
      }
    }

    // 1a'. Locally predicted timed states already expired in step 2 (0x6FADB29F) above.
    // Expire STATE_INFERNO (12) timed statlist (CltSt15 21/7 ticks, CltSt8 20/7 ticks, CltSt52 15+wofBlvl ticks).
    if (
      (unit.unitType === 'player' || unit.unitType === 'monster') &&
      unit.infernoStateUntilTick !== undefined &&
      this.frameCount > unit.infernoStateUntilTick
    ) {
      unit.infernoStateUntilTick = undefined
      unit.states.remove(12)
      if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
        this._self.states.delete(12)
      }
    }

    stepDiscreteChargeSkill.call(this, unit)

    // 0x6FAD3C00: continuous per-frame 25 Hz footstep scheduler for players & monsters.
    if (unit.unitType === 'player' || unit.unitType === 'monster') {
      tickUnitFootsteps25Hz113cImpl.call(this, unit)
    }

    stepDiscreteMovementSkills.call(this, unit)

    stepDiscreteUnitSkillTimers.call(this, unit)

    if (stepDiscretePlayerMonsterTimers.call(this, unit)) continue

    // 1.5. Unified SKILLS_UpdateActiveClientStates (0x6FB508E0) for BOTH players & monsters
    // Dispatches States.txt cltactivefunc slots 85..90 (47 sanctuary, 62 openwounds, 88 shiverarmor, 143 attached, 144 hurricane, 150 vine_beast).
    if (!unit.dead && (unit.unitType === 'player' || unit.unitType === 'monster')) {
      updateActiveClientStates0x6FB508E0(this, unit)
    }

    stepDiscreteChannelingSkills.call(this, unit)

    // 3. Unit overlays already advanced BEFORE per-unit tick in 0x6FADB1E0 step 2 above.

    // 4. Drain per-unit queued packets (unit+0xd8, 0x6fadb290 -> 0x6fb5bc20, #1708)
    if (this._units.has(unit.key) && unit.hasQueuedPackets) {
      objectNowMs ??= this.resolveEventNowMs(nowMs)
      const prevDraining = this._drainingQueuedUnitPacket
      this._drainingQueuedUnitPacket = true
      try {
        while (unit.hasQueuedPackets && this._units.has(unit.key)) {
          const pkt = unit.queuedPackets.shift()!
          if (pkt.type === 'UnitMode') {
            this.applyUnitModeImmediate(unit, pkt, objectNowMs)
          } else {
            this.apply(pkt, objectNowMs)
          }
          if (this._queuedUnitPacketDrainListeners.size > 0) {
            for (const listener of this._queuedUnitPacketDrainListeners) {
              listener(unit, pkt)
            }
          }
        }
      } finally {
        this._drainingQueuedUnitPacket = prevDraining
      }
    }
      }
      for (let i = 0; i < bucketLen; i += 1) bucket[i] = undefined
      phaseCounts[phaseIdx] = 0
      if (phaseIdx === 1 && missileTickCache !== null) {
        missileTickCache.active = false
      }
    }
  } finally {
    if (missileTickCache !== null) {
      missileTickCache.active = false
    }
    for (let p = 0; p < 8; p += 1) {
      const rem = phaseCounts[p]!
      if (rem > 0) {
        const b = phaseBuckets[p]!
        for (let i = 0; i < rem; i += 1) b[i] = undefined
        phaseCounts[p] = 0
      }
    }
  }
}

const tickPhaseCountsByBuckets = new WeakMap<object, Int32Array>()
