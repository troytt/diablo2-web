/**
 * Cast-state expiry, overhead/chat expiration, and in-place unit overlay stepping (`src/client/world/sim/expire-states.ts`).
 */

import { CHAT_LINE_TTL_MS } from '../../../common/chat/chat-113c.ts'
import { computeOverlayLoopFrame113c } from '../../../common/data/state-light-and-overlay-loop.ts'
import { shouldFreezeMonsterSequenceAtEnd113c } from '../../../common/units/monai-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { createOverlayFromTxtRow113c } from '../bone-armor-overlays-113c.ts'
import type { ClientUnit, ClientUnitOverlay } from '../client-unit.ts'
import { advanceCltDo16JabSeqEvents0x6FAC4F40 } from '../world-skill-missiles.ts'
import { type ClientWorldInternal, isMonsterOneShotMode } from '../world-skill-state-tables.ts'

/**
 * Helper for 0x6FADB1E0 step (2): advance unit overlays in place BEFORE per-unit motion/mode tick.
 * Allocates zero arrays on ticks when no overlay expires or spawns chained `onExpire` overlays.
 */
export function stepUnitOverlays0x6FB1C130(world: ClientWorldInternal, unit: ClientUnit): void {
  const overlays = unit.overlays
  const len = overlays.length
  if (len === 0) return
  let writeIdx = 0
  let appended: ClientUnitOverlay[] | null = null
  for (let i = 0; i < len; i += 1) {
    const ov = overlays[i]!
    ov.ageTicks += 1
    const rawFrame = Math.floor((ov.ageTicks * ov.animRate) / 16)
    if (ov.staticHold) {
      ov.frame = 0
      if (writeIdx !== i) overlays[writeIdx] = ov
      writeIdx += 1
    } else if (ov.loop) {
      if ((ov.loopWaitTime ?? 0) > 0) {
        const nextFrame = computeOverlayLoopFrame113c(
          ov.ageTicks,
          Math.max(1, ov.totalFrames),
          ov.animRate,
          ov.loopWaitTime,
        )
        if (nextFrame === null) {
          ov.loopWaiting = true
        } else {
          ov.loopWaiting = false
          ov.frame = nextFrame
        }
      } else {
        ov.loopWaiting = false
        ov.frame = rawFrame % Math.max(1, ov.totalFrames)
      }
      if (writeIdx !== i) overlays[writeIdx] = ov
      writeIdx += 1
    } else if (ov.ageTicks < ov.maxTicks) {
      ov.frame = Math.min(Math.max(0, ov.totalFrames - 1), rawFrame)
      if (writeIdx !== i) overlays[writeIdx] = ov
      writeIdx += 1
    } else if (ov.onExpire !== undefined) {
      // 1.13c overlay completion switch (D2Client 0x6FB1C1D7): chained overlays replace this one in place order.
      if (appended === null) {
        appended = overlays.slice(0, writeIdx)
      }
      for (const step of ov.onExpire) {
        appended.push(
          createOverlayFromTxtRow113c(
            world._nextOverlayId++,
            step.overlayIndex,
            step.loop,
            step.onExpire,
            step.overlayType,
          ),
        )
      }
      continue
    } else {
      continue
    }
    if (appended !== null) {
      appended.push(ov)
    }
  }
  if (appended !== null) {
    unit.overlays = appended
  } else if (writeIdx !== len) {
    overlays.length = writeIdx
  }
}

export function expireCastStatesImpl(this: ClientWorldInternal, nowMs?: number, dtMs = 0): void {
  const safeDt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0)
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    if (!this._clockExplicit) {
      for (const unit of this._units.values()) {
        if (unit.castState && nowMs < unit.castState.startedAtMs) {
          const elapsed = unit.castState.elapsedMs ?? 0
          const duration =
            unit.castState.durationMs ??
            Math.max(40, unit.castState.untilMs - unit.castState.startedAtMs)
          unit.castState.startedAtMs = nowMs - elapsed
          unit.castState.untilMs = unit.castState.startedAtMs + duration
        }
        if (unit.modeStartedAtMs !== undefined && nowMs < unit.modeStartedAtMs) {
          const elapsed = unit.modeElapsedMs ?? 0
          const duration =
            unit.modeDurationMs ??
            (unit.modeUntilMs !== undefined ? Math.max(40, unit.modeUntilMs - unit.modeStartedAtMs) : 0)
          unit.modeStartedAtMs = nowMs - elapsed
          if (unit.animStartedAtMs !== undefined && nowMs < unit.animStartedAtMs) {
            unit.animStartedAtMs = unit.modeStartedAtMs
          }
          if (unit.modeUntilMs !== undefined) {
            unit.modeUntilMs = unit.modeStartedAtMs + duration
          }
        }
      }
    }
    this._clockMs = nowMs
    this._clockExplicit = true
  } else if (safeDt > 0 && this._clockMs !== null) {
    this._clockMs += safeDt
  }

  const effNow = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : this._clockMs

  for (const unit of this._units.activeCastOrModeUnits) {
    if (unit.castState) {
      if (safeDt > 0) {
        unit.castState.elapsedMs = (unit.castState.elapsedMs ?? 0) + safeDt
      }
      {
        const clockElapsed =
          effNow !== null && effNow >= unit.castState.startedAtMs
            ? effNow - unit.castState.startedAtMs
            : 0
        advanceCltDo16JabSeqEvents0x6FAC4F40(
          this,
          unit,
          Math.max(unit.castState.elapsedMs ?? 0, clockElapsed),
        )
      }
      // Action-frame missile trigger (1.13c AnimData frame events): fire the
      // cast's missiles once the animation reaches its event frame — before
      // expiry processing so a last-frame event still fires on the same tick.
      if (
        unit.castState.missileFireDelayMs !== undefined &&
        unit.castState.missileSpawned !== true &&
        unit.castState.cltStFailed !== true &&
        !unit.dead
      ) {
        const firedByElapsed =
          (unit.castState.elapsedMs ?? 0) >= unit.castState.missileFireDelayMs
        const firedByClock =
          effNow !== null &&
          effNow >= unit.castState.startedAtMs &&
          effNow >= unit.castState.startedAtMs + unit.castState.missileFireDelayMs - 1e-6
        if (firedByElapsed || firedByClock) {
          unit.castState.missileSpawned = true
          // 1.13c D2Client.dll 0x6FB52C90 (SKILLS_ClientDo) -> 0x6FB51340 (SKILLS_GetUseSkillTargetCoordinates):
          // At the animation action frame (Event = 1), if the cast targets a unit (PATH_GetTargetUnit),
          // refresh target coordinates from the target unit's current position rather than Frame-0 coordinates.
          if (unit.castState.skillId !== 164) {
            const targetRef = unit.castState.targetUnit ?? unit.targetUnit
            if (targetRef !== undefined) {
              const liveTarget = this.getUnit(targetRef.unitType, targetRef.id)
              if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
                unit.castState.targetX = liveTarget.x
                unit.castState.targetY = liveTarget.y
              }
            }
          }
          const isSelfUnit =
            unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          // 1.13c SKILLS_ClientDo (0x6FB52E4B..0x6FB52E55): run Do FIRST and gate keyframe sound on Do success.
          const doOk = this.spawnMissilesForSkill(
            unit,
            unit.castState.skillId,
            unit.castState.targetX,
            unit.castState.targetY,
            unit.castState.missileSkillLevel ?? 1,
            false,
          )
          if (doOk !== false) {
            this.emitSkillKeyframeSound({
              skillId: unit.castState.skillId,
              flag: 1,
              x: unit.x,
              y: unit.y,
              unitId: unit.id,
              unitType: unit.unitType,
              local: isSelfUnit,
            })
          }
        }
      }
      if (
        unit.castState.secondMissileFireDelayMs !== undefined &&
        unit.castState.secondMissileSpawned !== true &&
        unit.castState.cltStFailed !== true &&
        !unit.dead
      ) {
        const firedByElapsed =
          (unit.castState.elapsedMs ?? 0) >= unit.castState.secondMissileFireDelayMs
        const firedByClock =
          effNow !== null &&
          effNow >= unit.castState.startedAtMs &&
          effNow >= unit.castState.startedAtMs + unit.castState.secondMissileFireDelayMs - 1e-6
        if (firedByElapsed || firedByClock) {
          unit.castState.secondMissileSpawned = true
          if (unit.castState.skillId !== 164) {
            const targetRef = unit.castState.targetUnit ?? unit.targetUnit
            if (targetRef !== undefined) {
              const liveTarget = this.getUnit(targetRef.unitType, targetRef.id)
              if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
                unit.castState.targetX = liveTarget.x
                unit.castState.targetY = liveTarget.y
              }
            }
          }
          const isSelfUnit =
            unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          const doOk = this.spawnMissilesForSkill(
            unit,
            unit.castState.skillId,
            unit.castState.targetX,
            unit.castState.targetY,
            unit.castState.missileSkillLevel ?? 1,
            true,
          )
          if (doOk !== false) {
            this.emitSkillKeyframeSound({
              skillId: unit.castState.skillId,
              flag: 2,
              x: unit.x,
              y: unit.y,
              unitId: unit.id,
              unitType: unit.unitType,
              local: isSelfUnit,
            })
          }
        }
      }
      const durationMs =
        unit.castState.durationMs ??
        Math.max(40, unit.castState.untilMs - unit.castState.startedAtMs)
      const expiredByClock =
        effNow !== null &&
        effNow >= unit.castState.untilMs &&
        effNow >= unit.castState.startedAtMs
      const expiredByElapsed = (unit.castState.elapsedMs ?? 0) >= durationMs
      const strafeVolleyActive =
        unit.castState.skillId === 26 &&
        (unit.castState.strafeShotsFired ?? 0) < (unit.castState.strafeTotalShots ?? 0)
      const multiSwingVolleyActive =
        (unit.castState.skillId === 30 ||
          unit.castState.skillId === 106 ||
          unit.castState.skillId === 248 ||
          unit.castState.skillId === 255) &&
        unit.castState.multiSwingNextTick !== undefined &&
        (unit.castState.skillParam1 ?? 0) > 0
      const queenDeathActive = unit.castState.skillId === 216 && !unit.dead
      const diabRunActive = unit.castState.skillId === 198 && unit.castState.diabRunPhase === 1

      if (
        (expiredByClock || expiredByElapsed) &&
        !strafeVolleyActive &&
        !multiSwingVolleyActive &&
        !queenDeathActive &&
        !diabRunActive
      ) {
        const castMode = unit.castState.mode
        const castSkillId = unit.castState.skillId
        const freezeMonsterSequence =
          unit.unitType === 'monster' &&
          unit.mode === 14 &&
          (unit.castState.dwSeqSpeed === 0 ||
            this.npcMotion.getUnit(unit.id)?.wSeqSpeed === 0 ||
            shouldFreezeMonsterSequenceAtEnd113c(unit.classId, castSkillId ?? unit.lastSkillId))
        unit.states.remove(18)
        unit.states.remove(174)
        if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
          this._self.states.delete(18)
          this._self.states.delete(174)
        }
        this.clearUnitCastState(unit)
        if (
          !unit.dead &&
          !freezeMonsterSequence &&
          (unit.mode === castMode ||
              (unit.unitType === 'player' &&
                ((unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
              (unit.unitType === 'monster' &&
                (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
        ) {
          unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
          unit.modeStartedAtMs = effNow ?? this._timeMs
          unit.animStartedAtMs = undefined
          if (unit.unitType === 'monster') {
            const npcUnit = this.npcMotion.getUnit(unit.id)
            if (npcUnit && npcUnit.dwAnimMode === castMode) {
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1)
              npcUnit.lastAnimRestarted = false
            }
          }
          if (!unit.moveMode || unit.moveMode === 'stop') {
            unit.targetX = undefined
            unit.targetY = undefined
          }
        }
      }
    } else if (unit.modeUntilMs !== undefined) {
      if (unit.unitType === 'monster' && this.npcMotion.getUnit(unit.id) !== undefined) {
        continue
      }
      if (safeDt > 0) {
        unit.modeElapsedMs = (unit.modeElapsedMs ?? 0) + safeDt
      }
      const durationMs =
        unit.modeDurationMs ??
        Math.max(40, unit.modeUntilMs - (unit.modeStartedAtMs ?? 0))
      const expiredByClock =
        effNow !== null &&
        effNow >= unit.modeUntilMs &&
        effNow >= (unit.modeStartedAtMs ?? 0)
      const expiredByElapsed = (unit.modeElapsedMs ?? 0) >= durationMs

      if (expiredByClock || expiredByElapsed) {
        const freezeMonsterMode =
          unit.unitType === 'monster' &&
          unit.mode === 14 &&
          shouldFreezeMonsterSequenceAtEnd113c(unit.classId, unit.lastSkillId)
        unit.modeUntilMs = undefined
        unit.modeDurationMs = undefined
        unit.modeElapsedMs = undefined
        if (!freezeMonsterMode) {
          unit.activeSeqMode = undefined
          unit.animStepSpeed256 = undefined
        }
        unit.animEffRate = undefined
        if (unit.unitType === 'object' && unit.mode === 1) {
          unit.mode = 2
          const transitionMs = effNow ?? Date.now()
          unit.modeStartedAtMs = transitionMs
          unit.animStartedAtMs = transitionMs
          this.updateObjectCollisionFootprint(unit)
        } else if (unit.unitType === 'item' && unit.mode === 5) {
          // D2Client.dll 0x6fb3286a / 0x6fb328c8: once dwFrame >= wTotalFrames << 8, ITEMMODE_DROPPING (5)
          // transitions to ITEMMODE_ON_GROUND (3) and sets UNITFLAG_TARGETABLE (0x02).
          unit.mode = 3
          unit.flags = (unit.flags | 0x02) >>> 0
          unit.modeStartedAtMs = undefined
          unit.animStartedAtMs = undefined
        } else if (
          !unit.dead &&
          !freezeMonsterMode &&
          ((unit.unitType === 'player' &&
            (unit.mode === 4 || (unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
            (unit.unitType === 'monster' &&
              (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
        ) {
          unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
        }
      }
    }
  }

  if (this._self.castState) {
    const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
    if (!selfUnit || !selfUnit.castState) {
      this._self.castState = undefined
    }
  }

  if (this._skillDelayUntilMs > 0 && effNow !== null && effNow >= this._skillDelayUntilMs) {
    this._skillDelayUntilMs = 0
    this._skillDelayDurationMs = 0
    this._self.states.delete(121)
    if (this.selfId !== 0) {
      const selfUnit = this.getUnit('player', this.selfId)
      selfUnit?.states.remove(121)
    }
  }

  // 1.13c D2Client.dll 0x6fb2b470 (MSG_TickOverheadMessages): expire unit overhead speech (lifetime from D2Common #10454, see overheadSpeechDurationFrames113c)
  if (this._units.overheadUnits.size > 0) {
    for (const unit of this._units.overheadUnits) {
      if (unit.overheadText !== undefined && unit.overheadExpireMs !== undefined) {
        const prevElapsed = (unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs ?? 0
        const nextElapsed = safeDt > 0 ? prevElapsed + safeDt : prevElapsed
        ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = nextElapsed
        const ttlMs = (unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs
        const expiredByElapsed = ttlMs !== undefined && nextElapsed >= ttlMs
        const expiredByClock = effNow !== null && effNow >= unit.overheadExpireMs
        if (expiredByElapsed || expiredByClock) {
          unit.overheadText = undefined
          unit.overheadExpireMs = undefined
          unit.overheadColor = undefined
          ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
          ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = undefined
        }
      }
    }
  }

  // 1.13c D2Client.dll 0x6fb2b730 (MSG_DrawChatOverlay): expire active chat stream lines after 10,000 ms (0x2710)
  for (let i = this._activeChatStream.length - 1; i >= 0; i--) {
    const entry = this._activeChatStream[i]!
    if (safeDt > 0) {
      entry.elapsedMs = (entry.elapsedMs ?? 0) + safeDt
    }
    const expiredByElapsed = (entry.elapsedMs ?? 0) >= CHAT_LINE_TTL_MS
    const expiredByClock =
      effNow !== null &&
      entry.expireAtMs !== undefined &&
      entry.createdAtMs !== undefined &&
      effNow >= entry.expireAtMs &&
      effNow >= entry.createdAtMs
    if (expiredByElapsed || expiredByClock) {
      this._activeChatStream.splice(i, 1)
    }
  }
}
