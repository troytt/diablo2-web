/**
 * Session audio skill-pack preloading and world SFX request draining
 * (`src/client/session/events/session-ev-audio.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import { unitTypeToId } from '../../../netproto/index.ts'
import type { LocalMovementPredictor } from '../../../common/path/movement-predictor.ts'
import { unitSoundPosition113c } from '../../audio/sound-records-113c.ts'
import type { SessionEventProcessorHost } from '../session-context.ts'

const DEFERRED_SKILL_PACK_PRELOAD_DELAY_MS = 1500
const pendingSkillPackPreloads = new WeakMap<
  object,
  { readonly classes: Set<number | string> }
>()

export function syncAudioSkillPacks(host: SessionEventProcessorHost): void {
  if (host.hudManager?.tradeHallMode) return
  const classes: Array<number | string> = []
  const selfClass = host.world.self.charClass
  if (selfClass !== null && selfClass >= 0 && selfClass <= 6) {
    classes.push(selfClass)
  }
  for (const unit of host.world.getUnitsByType('player')) {
    if (unit.classId >= 0 && unit.classId <= 6 && !classes.includes(unit.classId)) {
      classes.push(unit.classId)
    }
  }
  for (const member of host.world.party.values()) {
    const mClass = member.charClass
    if (mClass !== undefined && mClass >= 0 && mClass <= 6 && !classes.includes(mClass)) {
      classes.push(mClass)
    }
  }
  const runtime = host.audioRuntime
  if (classes.length === 0 || !runtime) return
  let pending = pendingSkillPackPreloads.get(runtime)
  if (pending === undefined) {
    const classSet = new Set<number | string>(classes)
    pending = { classes: classSet }
    pendingSkillPackPreloads.set(runtime, pending)
    const timer = setTimeout(() => {
      pendingSkillPackPreloads.delete(runtime)
      try {
        void runtime.preloadSkillPacksForClasses([...classSet])
      } catch {
        // Ignore post-dispose preload errors.
      }
    }, DEFERRED_SKILL_PACK_PRELOAD_DELAY_MS)
    ;(timer as { unref?: () => void }).unref?.()
  } else {
    for (let i = 0; i < classes.length; i += 1) {
      pending.classes.add(classes[i]!)
    }
  }
}

export function drainWorldSoundRequests(
  host: Pick<SessionEventProcessorHost, 'world' | 'audioRuntime' | 'resolveTargetUnitWorldPos'> & {
    readonly predictor?: LocalMovementPredictor | undefined
    readonly hudManager?: SessionEventProcessorHost['hudManager'] | undefined
  },
): void {
  const reqs = host.world.drainWorldSoundRequests()
  if (reqs.length === 0 || host.hudManager?.tradeHallMode) return
  const runtime = host.audioRuntime
  const predSnap = host.predictor?.getSnapshot()
  const selfPos = host.world?.self
  const listenerPos = {
    x: predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (selfPos?.x ?? 0),
    y: predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (selfPos?.y ?? 0),
  }
  const toRelPos = (
    worldX: number | undefined,
    worldY: number | undefined,
    soundId = 0,
  ): { readonly x?: number; readonly y?: number } => {
    if (worldX === undefined || worldY === undefined) return {}
    if (listenerPos.x === 0 && listenerPos.y === 0) {
      return { x: Math.round(worldX), y: Math.round(worldY) }
    }
    return unitSoundPosition113c(
      { x: worldX, y: worldY },
      listenerPos,
      soundId,
    )
  }
  for (const req of reqs) {
    if (req.kind === 'skill-cast' && req.skillId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onSkillCastStart({
        skillId: req.skillId,
        ...(req.charclass !== undefined ? { charclass: req.charclass } : {}),
        ...(req.unitId !== undefined ? { unitId: req.unitId } : {}),
        ...(req.unit !== undefined ? { unit: req.unit } : {}),
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
      })
      continue
    }
    if (req.kind === 'skill-keyframe' && req.skillId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onAnimKeyframe({
        skillId: req.skillId,
        flag: req.flag ?? 1,
        ...(req.doSoundId !== undefined ? { doSoundId: req.doSoundId } : {}),
        ...(req.weaponSoundId !== undefined ? { weaponSoundId: req.weaponSoundId } : {}),
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
      })
      continue
    }
    if (req.kind === 'missile-spawn' && req.missileId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onMissileSpawn({
        missileId: req.missileId,
        ...(req.entityId !== undefined ? { entityId: req.entityId } : {}),
        ...rel,
      })
      continue
    }
    if (req.kind === 'missile-tick' && req.entityId !== undefined) {
      const rel = toRelPos(req.x ?? 0, req.y ?? 0)
      runtime?.onMissileTick({
        entityId: req.entityId,
        x: rel.x ?? 0,
        y: rel.y ?? 0,
      })
      continue
    }
    if (req.kind === 'missile-destroy' && req.entityId !== undefined) {
      runtime?.onMissileDestroy({ entityId: req.entityId })
      continue
    }
    if (req.kind === 'missile-impact' && req.missileId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onMissileImpact({
        missileId: req.missileId,
        ...(req.entityId !== undefined ? { entityId: req.entityId } : {}),
        ...rel,
        ...(req.prog !== undefined ? { prog: req.prog } : {}),
      })
      continue
    }
    if (req.kind === 'speech-stop' || req.kind === 'npc-cancel') {
      runtime?.stopSpeech()
      continue
    }
    if (req.kind === 'unit-sounds-detach') {
      if (req.unit !== undefined) {
        runtime?.detachUnitSounds(
          {
            unitType: req.unit.unitType,
            id: req.unit.id,
            ...(req.unit.isLocalPlayer !== undefined ? { isLocalPlayer: req.unit.isLocalPlayer } : {}),
          },
          Boolean(req.forceStop),
        )
      }
      continue
    }
    if (req.kind === 'unit-loop-stop') {
      if (req.unit !== undefined) {
        runtime?.stopUnitLoopSound({
          unitType: req.unit.unitType,
          id: req.unit.id,
        })
      }
      continue
    }
    if (req.kind === 'unit-sound-stop' || req.kind === 'skill-cast-stop') {
      const isLocalStop = Boolean(req.local ?? req.unit?.isLocalPlayer)
      const unitRef =
        req.unit ??
        (req.unitId !== undefined ? { unitType: 'player' as const, id: req.unitId } : undefined)
      const stopSid =
        req.soundId !== undefined && req.soundId > 0
          ? req.soundId
          : req.skillId === 151
            ? 2531
            : 0
      if (stopSid > 0) {
        if (unitRef !== undefined) {
          const stopped =
            runtime?.stopUnitSound(
              {
                unitType: unitRef.unitType,
                id: unitRef.id,
                ...(isLocalStop ? { isLocalPlayer: true } : {}),
              },
              stopSid,
            ) ?? 0
          if (stopped === 0 && isLocalStop) {
            runtime?.stopSoundById?.(stopSid)
          }
        } else {
          runtime?.stopSoundById?.(stopSid)
        }
      }
      runtime?.skillSounds.onSkillCastStop(req)
      continue
    }
    if (req.muteBgmDurationTicks !== undefined && req.muteBgmDurationTicks > 0) {
      runtime?.muteBgmForTicks(req.muteBgmDurationTicks, req.resumeBlock !== false)
    }
    const stingerScheduleOpts =
      req.stingerDelayTicks !== undefined ||
      req.stingerDurationTicks !== undefined ||
      req.resumeBlock !== undefined
        ? {
            ...(req.stingerDelayTicks !== undefined ? { delayTicks: req.stingerDelayTicks } : {}),
            ...(req.stingerDurationTicks !== undefined ? { durationTicks: req.stingerDurationTicks } : {}),
            ...(req.resumeBlock !== undefined ? { resumeBlock: req.resumeBlock } : {}),
          }
        : undefined
    const hasStinger =
      req.stingerSoundId !== undefined &&
      req.stingerSoundId >= 4685 &&
      req.stingerSoundId <= 4698
    if (req.speechSoundId !== undefined && req.speechSoundId > 0) {
      if (
        req.eventCode === 18 &&
        (Boolean(host.hudManager?.worldPanels.npcSpeech) ||
          Boolean(host.hudManager?.worldPanels.npcMenu) ||
          host.world.npcInteraction.npcId !== null)
      ) {
        if (hasStinger) {
          runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
        }
        continue
      }
      // 0x6FAD3200 / 0x6FAD3F20: preserve delayTicks, unit attachment, and a2 flag when calling playSpeech!
      const spUnit = req.unit
      const spLocal =
        req.local ??
        spUnit?.isLocalPlayer ??
        (spUnit !== undefined &&
          unitTypeToId(spUnit.unitType) === 0 &&
          (spUnit.id === host.world.selfId || host.world.selfId === 0))
      const speechPlayOpts = {
        ...(spUnit !== undefined
          ? {
              unit: {
                unitType: spUnit.unitType,
                id: spUnit.id,
                x: req.x ?? spUnit.x ?? 0,
                y: req.y ?? spUnit.y ?? 0,
                ...(spLocal ? { isLocalPlayer: true } : {}),
              },
            }
          : {}),
        ...(req.x !== undefined ? { x: req.x } : {}),
        ...(req.y !== undefined ? { y: req.y } : {}),
        ...(spLocal !== undefined ? { local: spLocal, isLocalPlayer: spLocal } : {}),
        ...(req.volumeOverride !== undefined || req.volume !== undefined
          ? { volume: req.volumeOverride ?? req.volume }
          : {}),
        ...(req.a2 !== undefined ? { a2: req.a2 } : {}),
      }
      if (hasStinger && req.delayTicks !== undefined && req.delayTicks > 0) {
        // D2Client.dll 0x6FAD32A9..0x6FAD3470 -> 0x6FAF5570 -> 0x6FAF57D3..0x6FAF5813:
        // record CJK subtitle immediately (`0x6FAD3460`), and schedule delayed quest monologue
        // inside MusicTick with `!IsUnitDead(gpPlayer)` guard.
        const speechSid = req.speechSoundId
        if (req.cjkSubtitleCode !== undefined) {
          runtime?.recordCjkSubtitle(req.cjkSubtitleCode, speechSid)
        }
        runtime?.playQuestStinger(req.stingerSoundId!, {
          ...stingerScheduleOpts,
          speechId: speechSid,
          speechDelayTicks: req.delayTicks,
          enableSpeech: true,
          onOverrideSpeech: (sid) => {
            runtime?.playSpeech(sid, speechPlayOpts)
          },
        })
        continue
      }
      if (hasStinger) {
        runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
      }
      if (req.cjkSubtitleCode !== undefined) {
        runtime?.recordCjkSubtitle(req.cjkSubtitleCode, req.speechSoundId)
      }
      runtime?.playSpeech(req.speechSoundId, {
        ...speechPlayOpts,
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
      })
      continue
    }
    if (hasStinger) {
      runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
    }
    const soundId = req.soundId
    if (soundId === undefined || soundId <= 0) continue
    if (soundId >= 4685 && soundId <= 4698) {
      if (req.stingerSoundId === undefined) {
        runtime?.playQuestStinger(soundId, stingerScheduleOpts)
      }
      continue
    }
    const volume = req.volumeOverride ?? req.volume
    if (req.unit !== undefined) {
      const uTypeId = unitTypeToId(req.unit.unitType)
      const isLocalPlayer =
        req.unit.isLocalPlayer ??
        (uTypeId === 0 && (req.unit.id === host.world.selfId || host.world.selfId === 0))
      const livePos = host.resolveTargetUnitWorldPos(req.unit.unitType, req.unit.id)
      const fallbackX = req.x ?? req.unit.x ?? 0
      const fallbackY = req.y ?? req.unit.y ?? 0
      const unitX = livePos?.x ?? fallbackX
      const unitY = livePos?.y ?? fallbackY
      const unitRef = req.unit
      const existedInWorld =
        isLocalPlayer || host.world.getUnit(unitRef.unitType, unitRef.id) !== undefined
      const playOpts = {
        unit: {
          unitType: unitRef.unitType,
          id: unitRef.id,
          x: unitX,
          y: unitY,
          isLocalPlayer,
          getPos: () => {
            if (existedInWorld && !isLocalPlayer && !host.world.getUnit(unitRef.unitType, unitRef.id)) {
              return null
            }
            const p = host.resolveTargetUnitWorldPos(unitRef.unitType, unitRef.id)
            return p ?? { x: unitX, y: unitY }
          },
        },
        x: unitX,
        y: unitY,
        ...(req.local !== undefined ? { local: req.local } : {}),
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
        ...(volume !== undefined ? { volume } : {}),
      }
      if (req.kind === 'unit-loop-start') {
        runtime?.startUnitLoopSound(soundId, playOpts)
      } else {
        runtime?.playSound(soundId, playOpts)
      }
    } else {
      const rel = req.local ? {} : toRelPos(req.x, req.y, soundId)
      const noUnitOpts = {
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
        ...(volume !== undefined ? { volume } : {}),
      }
      if (req.kind === 'unit-loop-start' && runtime?.startUnitLoopSound) {
        runtime.startUnitLoopSound(soundId, noUnitOpts)
      } else {
        runtime?.playSound(soundId, noUnitOpts)
      }
    }
  }
}
