/**
 * Client world sound queue, weapon swing sound resolution, and unit/monster/footstep audio.
 */
import {
  resolvePlayerHitClassIndex113c,
  stSoundDelayFrames113c,
} from '../../../common/audio/hit-class-sound-113c.ts'
import {
  convertMonsterSoundMode113c,
  isUnshippedMonsterSoundId113c,
  type MonSoundRow113c,
  resolveUnitMonSoundRow113c,
} from '../../../common/audio/mon-sounds-113c.ts'
import {
  getMissileSoundEntry113c,
  getSkillSoundEntry113c,
  normalizePlayerClassCode113c,
} from '../../../common/audio/skill-sounds-113c.ts'
import { getMonsterSequenceSteps113c } from '../../../common/path/index.ts'
import { SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../../common/rng/d2-rng.ts'
import { getSkillAnimModes, PLAYER_SEQUENCES_113C } from '../../../common/skills/skill-anim-modes.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { resolveEquippedWeaponClass } from '../../../common/units/char-anim-speed.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { type UnitType, unitTypeFromId } from '../../../netproto/index.ts'
import {
  PLAYER_SOUND_TABLE_0x6FBA7694,
  resolveBlockSoundId113c,
  resolveHitClassSoundIds113c,
  type WorldSoundRequest,
} from '../../audio/d2gs-play-sound-113c.ts'
import {
  computeFootstepDebounceTicks113c,
  computeFootstepVolume113c,
  decodeDt1TileFootstepMaterial0x6FAD1E80,
  isFootstepStepFrame113c,
  isMonsterFootstepMode113c,
  isMonsterNeutralSoundMode113c,
  isPlayerFootstepMode113c,
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../../audio/footstep-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'

export function pushSoundRequestImpl(this: ClientWorldInternal, req: WorldSoundRequest): void {
  const soundId = req.soundId
  if (soundId !== undefined && isUnshippedMonsterSoundId113c(soundId)) {
    return
  }
  const needsStinger =
    req.stingerSoundId === undefined && soundId !== undefined && soundId >= 4685 && soundId <= 4698
  let clean: WorldSoundRequest
  if (req.unit !== undefined) {
    const uType = req.unit.unitType
    const uId = req.unit.id
    const isLocalPlayer =
      req.unit.isLocalPlayer ??
      (uType === 'player' && (uId === this.selfId || this.selfId === 0))
    let resolvedX = req.unit.x ?? req.x
    let resolvedY = req.unit.y ?? req.y
    if (resolvedX === undefined || resolvedY === undefined) {
      const unitObj = this.getUnit(uType, uId)
      if (resolvedX === undefined) resolvedX = unitObj ? unitObj.x : isLocalPlayer ? this._self.x : 0
      if (resolvedY === undefined) resolvedY = unitObj ? unitObj.y : isLocalPlayer ? this._self.y : 0
    }
    const resolvedUnit = {
      unitType: uType,
      id: uId,
      x: resolvedX,
      y: resolvedY,
      ...(isLocalPlayer ? { isLocalPlayer: true } : {}),
    }
    clean = needsStinger
      ? { ...req, stingerSoundId: soundId, unit: resolvedUnit, x: req.x ?? resolvedX, y: req.y ?? resolvedY }
      : { ...req, unit: resolvedUnit, x: req.x ?? resolvedX, y: req.y ?? resolvedY }
  } else {
    clean = needsStinger ? { ...req, stingerSoundId: soundId } : { ...req }
  }
  const queue: WorldSoundRequest[] = this._soundRequests
  const entityId = req.entityId
  const kind = req.kind
  if (kind === 'missile-tick' && entityId !== undefined) {
    // A travel-sound position update supersedes the previous one for the same missile (#991): keep one per id
    // so a crowd of looping missiles (Andariel's death fire) cannot flood the queue.
    for (let i = 0; i < queue.length; i++) {
      const q = queue[i]!
      if (q.kind === 'missile-tick' && q.entityId === entityId) {
        queue[i] = clean
        return
      }
    }
  }
  if (kind === 'unit-loop-start' && soundId !== undefined) {
    const cleanUnit = clean.unit as { readonly unitType?: string; readonly id?: number } | undefined
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!
      const sameUnitOrLocal =
        cleanUnit !== undefined
          ? q.unit?.unitType === cleanUnit.unitType && q.unit?.id === cleanUnit.id
          : q.unit === undefined && Boolean(q.local) === Boolean(clean.local)
      if (!sameUnitOrLocal) continue
      if (
        (q.kind === 'unit-sound-stop' && q.soundId === soundId) ||
        q.kind === 'unit-loop-stop'
      ) {
        break
      }
      if (q.kind === 'unit-loop-start' && q.soundId === soundId) {
        queue[i] = clean
        return
      }
    }
  }
  if (entityId !== undefined) {
    const tracked = this._soundMissileIds as Set<number> | undefined
    if (kind === 'missile-spawn') tracked?.add(entityId)
    else if (kind === 'missile-destroy') tracked?.delete(entityId)
  }
  if (req.unit !== undefined && req.unit.unitType === 'object') {
    const trackedObjects = this._soundLoopObjectIds as Set<number> | undefined
    if (kind === 'unit-loop-start') trackedObjects?.add(req.unit.id)
    else if (kind === 'unit-loop-stop') trackedObjects?.delete(req.unit.id)
  }
  queue.push(clean)
  while (queue.length > WORLD_SOUND_QUEUE_CAP) {
    // Evict the oldest droppable request. Lifecycle requests (missile-destroy stops a looping travel sound,
    // speech-stop / npc-cancel stop speech) are never dropped, or the sound they stop would play forever (#991).
    let victim = -1
    for (let i = 0; i < queue.length; i++) {
      if (!isLifecycleSoundRequest(queue[i]!)) {
        victim = i
        break
      }
    }
    if (victim < 0) break
    queue.splice(victim, 1)
  }
}

/** Soft cap of the per-frame world sound queue (droppable requests only). */
const WORLD_SOUND_QUEUE_CAP = 64

/** Requests that stop a running sound; dropping them leaks the sound (e.g. a looping travel or object sound). */
function isLifecycleSoundRequest(req: WorldSoundRequest): boolean {
  return (
    req.kind === 'missile-destroy' ||
    req.kind === 'unit-loop-stop' ||
    req.kind === 'unit-sound-stop' ||
    req.kind === 'skill-cast-stop' ||
    req.kind === 'speech-stop' ||
    req.kind === 'npc-cancel'
  )
}

export function emitSkillCastSoundImpl(this: ClientWorldInternal, opts: {
  readonly skillId?: number | undefined
  readonly charclass?: string | number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly unitId?: number | undefined
  readonly local?: boolean | undefined
  readonly unitType?: UnitType | undefined
  readonly itemOrigin?: boolean | undefined
}): void {
  const skillId = Number(opts.skillId ?? 0)
  if (!Number.isFinite(skillId) || skillId <= 0) return
  const entry = getSkillSoundEntry113c(skillId)
  if (!entry) return
  // 1.13c 0x6FB52141..0x6FB52158: stsoundclass only for a player unit (`[unit] == 0`) whose classId equals the
  // skill's charclass (`byte [skill+0xC]`); callers pass `charclass` only for player casters (no self fallback).
  const cls = opts.charclass !== undefined ? normalizePlayerClassCode113c(opts.charclass) : undefined
  // 0x6FB52077..0x6FB52095 / 0x6FB52137: an item cast (nSkillOrigin != -1) replaces stsound with ItemCastSound
  // (+0x122) when set, and then plays no stsoundclass.
  const itemCastSound = opts.itemOrigin ? (getSkillClientRow113c(skillId)?.itemCastSound ?? 0) : 0
  const soundId =
    itemCastSound > 0
      ? itemCastSound
      : cls && entry.charclass === cls && entry.stsoundclass > 0
        ? entry.stsoundclass
        : entry.stsound
  if (soundId <= 0) return
  // 1.13c 0x6FB5209C..0x6FB520CC: Skills.txt `stsounddelay` is a flag; the delay is
  // max(0, (frames[hitClass] * 256 + 128) / unit->animSpeed - 3) frames (0x6FAD2220, table 0x6FBA5538).
  let stDelay = 0
  if (entry.stsounddelay > 0 && opts.unitId !== undefined) {
    const caster =
      (opts.unitType !== undefined ? this.getUnit(opts.unitType, Number(opts.unitId)) : undefined) ??
      this.getUnit('player', Number(opts.unitId))
    if (caster) {
      const hitClass =
        caster.unitType === 'monster'
          ? (MONSTATS_113C_ROWS[caster.classId]?.hitClass ?? 0)
          : resolvePlayerHitClassIndex113c(
              caster.id === this.selfId || this.selfId === 0
                ? Array.from(this._containers.equipment.values())
                : Array.from(this.resolvePlayerActiveEquipment(caster.id, false) ?? []),
            )
      stDelay = stSoundDelayFrames113c(hitClass, caster.animStepSpeed256 ?? 256)
    }
  }
  const isLocal =
    opts.local ??
    (opts.unitId !== undefined
      ? opts.unitId === this.selfId || (this.selfId === 0 && opts.unitId === 1)
      : true)
  const numUnitId = opts.unitId !== undefined ? Number(opts.unitId) : undefined
  const unitRef =
    numUnitId !== undefined && Number.isFinite(numUnitId)
      ? {
          unitType: opts.unitType !== undefined ? unitTypeFromId(opts.unitType) : ('player' as const),
          id: numUnitId,
          ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
          ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
          isLocalPlayer: isLocal,
        }
      : undefined
  if (skillId === 151 && unitRef !== undefined) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 2531,
      skillId: 151,
      unitId: numUnitId,
      unit: unitRef,
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      local: isLocal,
    })
  }
  this.pushSoundRequest({
    kind: 'skill-cast',
    soundId,
    skillId,
    ...(cls ? { charclass: cls } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(numUnitId !== undefined ? { unitId: numUnitId } : {}),
    ...(unitRef !== undefined ? { unit: unitRef } : {}),
    local: isLocal,
    ...(stDelay > 0 ? { delayTicks: stDelay } : {}),
  })
}

/**
 * Maps a 1.13c weapon class (`hth`, `bow`, `xbw`, `1hs`, `2hs`, `1ht`, `2ht`, `stf`, `ht1`, `ht2`)
 * or skill ID (`1` Kick, `2`/`4` Throw) to its canonical `Sounds.txt` swing/release sound ID (`D2Client.dll` `0x6fb39a10`).
 */
export function resolveWeaponClassSwingSoundId113c(wclass?: string, skillId?: number): number {
  if (skillId === 1) return 255 // weapon_kick_1
  if (skillId === 2 || skillId === 4) return 259 // weapon_throw_1
  const wc = (wclass ?? 'hth').trim().toLowerCase()
  switch (wc) {
    case 'bow':
      return 309 // weapon_bow_1
    case 'xbw':
      return 317 // weapon_xbow_1
    case '1ht':
      return 286 // weapon_1ht_1
    case '2ht':
      return 292 // weapon_2ht_1
    case 'stf':
      return 298 // weapon_staff_1
    case '2hs':
      return 274 // weapon_2hs_small_1
    case '1hs':
    case '1ss':
    case '1js':
    case '1jt':
    case '1st':
    case 'ht1':
    case 'ht2':
    case 'orb':
    case 'wnd':
      return 262 // weapon_1hs_small_1
    case 'hth':
    default:
      return 251 // weapon_punch_1
  }
}

export function resolvePlayerWeaponClassForUnit113c(
  world: ClientWorldInternal,
  unit: ClientUnit | undefined,
): string {
  const resolvedId = unit && unit.id > 0 ? unit.id : world.selfId
  const isSelf = resolvedId === world.selfId || world.selfId === 0
  const unitAny = unit as { readonly weaponClass?: string; readonly wclass?: string } | undefined
  const explicitWclass = unitAny?.weaponClass ?? unitAny?.wclass
  const raw =
    explicitWclass ??
    (isSelf
      ? resolveEquippedWeaponClass(Array.from(world._containers.equipment.values()))
      : resolveEquippedWeaponClass(
          Array.from(world.resolvePlayerActiveEquipment(resolvedId, false) ?? []),
        ))
  return (raw || 'hth').trim().toLowerCase() || 'hth'
}

function resolveUnitWeaponSwingSoundId113c(
  world: ClientWorldInternal,
  unitId?: number,
  skillId?: number,
): number {
  const resolvedId = unitId !== undefined && unitId > 0 ? unitId : world.selfId
  const unit = resolvedId !== 0 ? world.getUnit('player', resolvedId) : undefined
  const wclass = resolvePlayerWeaponClassForUnit113c(world, unit)
  return resolveWeaponClassSwingSoundId113c(wclass, skillId)
}

/**
 * `D2Client.dll 0x6FAC4F40` (`SkillCltDoFunc[16]`, `#10 Jab`) per-sequence-frame event dispatcher:
 * walks newly entered sequence frames (`PLAYER_SEQUENCES_113C[seqNum][wclass]` for player `SQ` mode 18,
 * or `getMonsterSequenceSteps113c` for monster `SQ` mode 14) and emits `emitSkillKeyframeSound` for each
 * frame with `event` in `{1, 2, 3}` (per `0x6FACC22F..0x6FACC258` / `0x6FAFF36B..0x6FAFF3A3`).
 * `emitSkillKeyframeSoundImpl` gates `CltDo[16]` strictly on `flag === 3` (`cmp byte [esi+0x4e], 3`).
 */
export function advanceCltDo16JabSeqEvents0x6FAC4F40(
  world: ClientWorldInternal,
  unit: ClientUnit,
  elapsedMs: number,
): void {
  const cs = unit.castState
  if (!cs || cs.cltStFailed === true || unit.dead) return
  if (getSkillClientRow113c(cs.skillId)?.cltDoFunc !== 16) return
  let steps: readonly { readonly event: number }[] | undefined
  if (unit.unitType === 'player' && cs.mode === 18) {
    const animModes = getSkillAnimModes(cs.skillId)
    const seqByWc = animModes.seqNum > 0 ? PLAYER_SEQUENCES_113C[animModes.seqNum] : undefined
    if (seqByWc) {
      const wclass = resolvePlayerWeaponClassForUnit113c(world, unit)
      steps = seqByWc[wclass] && seqByWc[wclass]!.length > 0 ? seqByWc[wclass] : seqByWc['hth']
    }
  } else if (unit.unitType === 'monster' && cs.mode === 14) {
    steps = getMonsterSequenceSteps113c(unit.classId, cs.skillId)
  }
  if (!steps || steps.length === 0) return
  const stepSpeed =
    cs.stepSpeed256 !== undefined && Number.isFinite(cs.stepSpeed256) && cs.stepSpeed256 > 0
      ? Math.trunc(cs.stepSpeed256)
      : 256
  const safeElapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0)
  const rawFrame = Math.floor(((safeElapsed / 40) * stepSpeed) / 256)
  const endFrame = Math.min(steps.length - 1, rawFrame)
  const prevFrame = cs.lastSeqEventFrame ?? -1
  if (endFrame <= prevFrame) return
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  for (let f = prevFrame + 1; f <= endFrame; f += 1) {
    const ev = steps[f]!.event
    if (ev === 1 || ev === 2 || ev === 3) {
      world.emitSkillKeyframeSound({
        skillId: cs.skillId,
        flag: ev,
        x: unit.x,
        y: unit.y,
        unitId: unit.id,
        unitType: unit.unitType,
        local: isSelf,
      })
    }
  }
  cs.lastSeqEventFrame = endFrame
}

export function emitSkillKeyframeSoundImpl(this: ClientWorldInternal, opts: {
  readonly skillId?: number | undefined
  readonly flag?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly unitId?: number | undefined
  readonly local?: boolean | undefined
  readonly weaponSoundId?: number | undefined
  readonly unitType?: UnitType | undefined
}): void {
  const skillId = Number(opts.skillId ?? 0)
  if (!Number.isFinite(skillId) || skillId < 0) return
  const entry = getSkillSoundEntry113c(skillId)
  if (!entry) return
  const flag = opts.flag ?? 1
  // 1.13c SkillCltDoFunc[16] Jab (D2Client 0x6FAC4F43..0x6FAC4FB2):
  // returns 1 silently on any `bActionFlag (+0x4E) !== 3`; on `flag === 3` plays `dosound a` (+0x102)
  // for players ([esi] == 0) or `dosound b` (+0x104) for monsters ([esi] == 1). `dosound` (+0x100) and
  // `weaponsnd` are 0 for Jab, and `PLRMODE_SEQUENCE` (18) emits no 0x6FAD42B0 swing sound (0x6FAD461C[18]=6).
  // All other skills read only `dosound` (+0x100) in the client Do tail 0x6FB52E5F.
  const isCltDo16 = getSkillClientRow113c(skillId)?.cltDoFunc === 16
  if (isCltDo16 && flag !== 3) return
  const caster =
    opts.unitId !== undefined
      ? ((opts.unitType !== undefined ? this.getUnit(opts.unitType, opts.unitId) : undefined) ??
        this.getUnit('player', opts.unitId) ??
        this._monsters.get(opts.unitId))
      : undefined
  const casterType = opts.unitType ?? caster?.unitType
  const soundId = isCltDo16
    ? casterType === 'player'
      ? entry.dosoundA
      : casterType === 'monster'
        ? entry.dosoundB
        : 0
    : entry.dosound
  const needsWeaponSound =
    !isCltDo16 &&
    (entry.weaponsnd > 0 ||
      skillId === 0 ||
      skillId === 1 ||
      skillId === 2 ||
      skillId === 4 ||
      skillId === 5 ||
      skillId === 6 ||
      skillId === 7 ||
      skillId === 11 ||
      skillId === 12 ||
      skillId === 22)
  const resolvedWeaponSoundId =
    opts.weaponSoundId ??
    (needsWeaponSound ? resolveUnitWeaponSwingSoundId113c(this, opts.unitId, skillId) : undefined)
  const effSoundId = soundId > 0 ? soundId : (resolvedWeaponSoundId ?? 0)
  if (effSoundId <= 0) return
  this.pushSoundRequest({
    kind: 'skill-keyframe',
    soundId: effSoundId,
    doSoundId: soundId,
    skillId,
    flag,
    ...(resolvedWeaponSoundId !== undefined && resolvedWeaponSoundId > 0
      ? { weaponSoundId: resolvedWeaponSoundId }
      : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(opts.unitId !== undefined ? { unitId: Number(opts.unitId) } : {}),
    ...(opts.local !== undefined ? { local: opts.local } : {}),
  })
}

export function emitMissileSpawnSoundImpl(this: ClientWorldInternal, opts: {
  readonly missileId?: number | string | undefined
  readonly entityId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}): void {
  if (opts.missileId === undefined) return
  const entry = getMissileSoundEntry113c(opts.missileId)
  if (!entry || entry.travelSound <= 0) return
  this.pushSoundRequest({
    kind: 'missile-spawn',
    soundId: entry.travelSound,
    missileId: entry.id,
    ...(opts.entityId !== undefined ? { entityId: Number(opts.entityId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
  })
}

export function emitMissileImpactSoundImpl(this: ClientWorldInternal, opts: {
  readonly missileId?: number | string | undefined
  readonly entityId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly prog?: boolean | undefined
}): void {
  if (opts.missileId === undefined) return
  const entry = getMissileSoundEntry113c(opts.missileId)
  if (!entry) return
  // D2Client.dll 0x6FB615E1..0x6FB615F8: ClientHitExplode plays strictly HitSound (+0x14); never falls back to ProgSound.
  const soundId = opts.prog ? entry.progSound : entry.hitSound
  if (soundId <= 0) return
  this.pushSoundRequest({
    kind: 'missile-impact',
    soundId,
    missileId: entry.id,
    ...(opts.entityId !== undefined ? { entityId: Number(opts.entityId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(opts.prog !== undefined ? { prog: Boolean(opts.prog) } : {}),
  })
}

export function emitUnitDeathSoundImpl(this: ClientWorldInternal, opts: {
  readonly unitType?: number | string | undefined
  readonly unitId?: number | undefined
  readonly classId?: number | undefined
  readonly soundId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}): void {
  const unitId = opts.unitId !== undefined ? Number(opts.unitId) : undefined
  if (unitId !== undefined && unitId > 0) {
    if (this._deadSoundUnitIds.has(unitId)) {
      return
    }
    this._deadSoundUnitIds.add(unitId)
  }
  let soundId = opts.soundId !== undefined ? Number(opts.soundId) : 0
  let delayTicks: number | undefined
  if (soundId <= 0) {
    const isPlayer = opts.unitType === 0 || opts.unitType === 'player'
    if (isPlayer) {
      const pUnit = unitId !== undefined ? this.getUnit('player', unitId) : undefined
      // D2Client.dll 0x6FAD364E / 0x6FAD36D0: STATE_INVIS (146) or STATE_FREEZE (1) or hitClass 0xA0 suppresses vocal.
      if (pUnit?.states?.has(146) || pUnit?.states?.has(1) || ((pUnit?.hitClass ?? 0) & 0xf0) === 0xa0) {
        return
      }
      const sndId = pUnit ? resolveSndUnitIdentity113c(pUnit) : undefined
      if (sndId?.transformed) {
        const monRow = resolveUnitMonSoundRow113c({ classId: sndId.classId })
        soundId = monRow?.deathSound && monRow.deathSound > 0 ? monRow.deathSound : 0
        if (monRow && monRow.deaDelay > 0) delayTicks = monRow.deaDelay
      } else {
        const clsIdx = Math.max(0, Math.min(6, Number(opts.classId ?? this._self.charClass ?? 0)))
        soundId = PLAYER_SOUND_TABLE_0x6FBA7694[clsIdx]?.death1 ?? 2883
        delayTicks = 1 // 0x6FAD3630: player death vocal uses delay=1
      }
    } else {
      const mUnit = unitId !== undefined ? this._monsters.get(unitId) : undefined
      // D2Client.dll 0x6FAD364E / 0x6FAD36D0: STATE_INVIS (146) or STATE_FREEZE (1) skips death vocal!
      if (mUnit?.states?.has(146) || mUnit?.states?.has(1)) return
      const explicitClassId = opts.classId !== undefined ? Number(opts.classId) : -1
      if (!mUnit && explicitClassId < 0) return
      const monRow = resolveUnitMonSoundRow113c(
        mUnit ?? { classId: explicitClassId },
      )
      soundId = monRow?.deathSound && monRow.deathSound > 0 ? monRow.deathSound : 0
      if (monRow && monRow.deaDelay > 0) {
        delayTicks = monRow.deaDelay
      }
    }
  }
  if (soundId <= 0) return
  this.pushSoundRequest({
    kind: 'unit-death',
    soundId,
    ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
    ...(unitId !== undefined ? { unitId } : {}),
    ...(opts.classId !== undefined ? { classId: Number(opts.classId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(delayTicks !== undefined && delayTicks > 0 ? { delayTicks } : {}),
  })
  // D2Client.dll 0x6FAD3741..0x6FAD3768: Diablo death follow-ups when deathSound == 0x2E9 (745):
  // 0x2EA (746 diablo_death_schwing, delay 106t) and 0x2EB (747 diablo_death_hit, delay 193t).
  if (soundId === 745) {
    this.pushSoundRequest({
      soundId: 746,
      ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      delayTicks: 106,
    })
    this.pushSoundRequest({
      soundId: 747,
      ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      delayTicks: 193,
    })
  }
}

export function queryUnitTileFootstepMaterial113c(world: ClientWorldInternal, unit: ClientUnit): number | undefined {
  if (typeof world.queryTileFootstepMaterial === 'function') {
    return world.queryTileFootstepMaterial(unit.x, unit.y)
  }
  const getter = world._tileMaterialGetter as ((x: number, y: number) => number) | undefined
  if (typeof getter !== 'function') return undefined
  const flags = getter(Math.trunc(unit.x), Math.trunc(unit.y))
  if (flags > 0) {
    const mat = decodeDt1TileFootstepMaterial0x6FAD1E80(flags)
    if (mat > 0) return mat
  }
  return undefined
}

function emitMonsterHitClassSounds113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  unitRef: WorldSoundRequest['unit'],
  effMode: number,
): void {
  // D2Client.dll 0x6fad364e: STATE_INVIS (146) suppresses entire PlayHitAndDeathSounds.
  if (unit.states?.has(146)) return
  const hitClass = unit.hitClass ?? 0
  if (hitClass <= 0) return
  const isCritter = hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER)
  for (const hitSoundId of resolveHitClassSoundIds113c(hitClass, {
    isCritter,
    mode: effMode,
    unitType: 1,
  })) {
    world.pushSoundRequest({
      soundId: hitSoundId,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
    })
  }
}

function emitMonsterFootstepCycle113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  unitRef: WorldSoundRequest['unit'],
  row: MonSoundRow113c,
  mode: number,
): void {
  // D2Client.dll 0x6FAD3C00:
  // - FsCnt <= 0 -> return without emitting footsteps
  // - Debounce: 2/3 * stepTicks (0x6FAD3D04..0x6FAD3D14)
  // - Scale fsOff by animSpeed (256 / animSpeed)
  // - Main footstep (`row.footstep`) ALWAYS plays on each step with terrain/DT1 material + running (+24 on mode 15)
  // - `FsPrb` (0..100) gates ONLY `row.footstepLayer`
  const fsCnt = row.fsCnt
  if (fsCnt <= 0) return
  const npcUnit = world.npcMotion.getUnit(unit.id)
  const animSpeed256 = Math.max(1, npcUnit?.wAnimSpeed || 256)
  const cycleTicks =
    npcUnit && npcUnit.wFrameCount > 0
      ? Math.max(1, Math.floor(npcUnit.wFrameCount / animSpeed256))
      : Math.max(1, unit.totalFrames || 8)
  const stepInterval = Math.max(1, Math.floor(cycleTicks / fsCnt))
  const debounceTicks = computeFootstepDebounceTicks113c(stepInterval, fsCnt)
  const lastFsTick = unit.lastFootstepTick ?? unit._lastFootstepTick ?? -100
  const firstStepElapsed = Math.max(0, world.frameCount - lastFsTick)
  if (firstStepElapsed < debounceTicks && lastFsTick >= 0) return
  unit.lastFootstepTick = world.frameCount
  unit._lastFootstepTick = world.frameCount
  const isRunning = mode === 15
  const tileMat = queryUnitTileFootstepMaterial113c(world, unit)
  const mainFsId = resolveFootstepSoundId113c(row.footstep, world.areaId, isRunning, tileMat)
  const scaledFsOff = Math.floor((row.fsOff * 256) / animSpeed256)
  // Emit only the entry step here; subsequent steps in the animation cycle are driven by tickUnitFootsteps25Hz113cImpl
  // so mode-entry + 25Hz tick never double-emit footsteps.
  const stepVol = computeFootstepVolume113c(false, firstStepElapsed, stepInterval)
  if (mainFsId > 0) {
    world.pushSoundRequest({
      soundId: mainFsId,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
      volume: stepVol,
      ...(scaledFsOff > 0 ? { delayTicks: scaledFsOff } : {}),
    })
  }
  if (row.footstepLayer > 0 && row.fsPrb > 0) {
    const selfUnit = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
    const pSeed = selfUnit?.seed ?? unit.seed
    const playLayer =
      row.fsPrb >= 100 ||
      ((SEED_RollLimitedRandomNumber(pSeed, 100) >>> 0) < row.fsPrb)
    if (playLayer) {
      world.pushSoundRequest({
        soundId: row.footstepLayer,
        unit: unitRef,
        x: unit.x,
        y: unit.y,
        ...(scaledFsOff > 0 ? { delayTicks: scaledFsOff } : {}),
      })
    }
  }
}

export function emitMonsterModeSoundImpl(this: ClientWorldInternal, unit: ClientUnit, rawMode: number, skillId?: number): void {
  if (unit.unitType !== 'monster') return
  const unitRef = {
    unitType: 'monster' as const,
    id: unit.id,
    x: unit.x,
    y: unit.y,
  }
  const row: MonSoundRow113c | undefined = resolveUnitMonSoundRow113c(unit)
  if (!row) {
    if (rawMode === 0) {
      if (unit.id > 0) {
        if (this._deadSoundUnitIds.has(unit.id)) return
        this._deadSoundUnitIds.add(unit.id)
      }
      if (!unit.states?.has(146)) {
        emitMonsterHitClassSounds113c(this, unit, unitRef, 0)
      }
    } else if (rawMode === 3 || rawMode === 13) {
      if (!unit.states?.has(146)) {
        emitMonsterHitClassSounds113c(this, unit, unitRef, rawMode)
      }
    } else if (rawMode === 6) {
      const blockSnd = resolveBlockSoundId113c(unit.hitClass ?? 0)
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        unit._lastModeSoundTick = this.frameCount
        this._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({ soundId: blockSnd, unit: unitRef, x: unit.x, y: unit.y })
      }
    }
    return
  }
  const effSkillId = skillId ?? unit.castState?.skillId ?? unit.lastSkillId
  const mode = convertMonsterSoundMode113c(row, rawMode, effSkillId)
  switch (mode) {
    case 0: {
      // DT: DeathSound + DeaDelay (deduped per unitId via _deadSoundUnitIds)
      if (unit.id > 0) {
        if (this._deadSoundUnitIds.has(unit.id)) return
        this._deadSoundUnitIds.add(unit.id)
      }
      // D2Client.dll 0x6FAD364E: STATE_INVIS (146) suppresses entire PlayHitAndDeathSounds (impact + vocals).
      if (unit.states?.has(146)) return
      emitMonsterHitClassSounds113c(this, unit, unitRef, 0)
      // D2Client.dll 0x6FAD36B2..0x6FAD36CB: mode === 0 (DT) unconditionally stops prior monster sounds.
      this.pushSoundRequest({ kind: 'unit-loop-stop', unit: unitRef, x: unit.x, y: unit.y })
      // D2Client.dll 0x6FAD36D0..0x6FAD36ED: skip monster death vocal when STATE_FREEZE (1) or hitClass 0xA0 is active!
      if (unit.states?.has(1) || ((unit.hitClass ?? 0) & 0xf0) === 0xa0) return
      if (row.deathSound > 0) {
        unit.lastModeSoundTick = this.frameCount
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          kind: 'unit-death',
          soundId: row.deathSound,
          unit: unitRef,
          unitType: 1,
          unitId: unit.id,
          classId: unit.classId,
          x: unit.x,
          y: unit.y,
          ...(row.deaDelay > 0 ? { delayTicks: row.deaDelay } : {}),
        })
        // 0x6FAD3741..0x6FAD3768: Diablo death follow-ups 746@+106t & 747@+193t when deathSound == 745.
        if (row.deathSound === 745) {
          this.pushSoundRequest({ soundId: 746, unit: unitRef, x: unit.x, y: unit.y, delayTicks: 106 })
          this.pushSoundRequest({ soundId: 747, unit: unitRef, x: unit.x, y: unit.y, delayTicks: 193 })
        }
      }
      break
    }
    case 3:
    case 13: {
      // GH (3) / KB (13): STATE_INVIS (146) suppresses entire function; STATE_FREEZE (1) / 0xA0 suppresses vocal.
      if (unit.states?.has(146)) return
      emitMonsterHitClassSounds113c(this, unit, unitRef, mode)
      // D2Client.dll 0x6FAD371F -> 0x6FB37BD0: suppress GH/KB hit vocal while active speech is playing.
      if (unit.states?.has(1) || ((unit.hitClass ?? 0) & 0xf0) === 0xa0 || this.isSpeechPlaying?.()) return
      if (row.hitSound > 0) {
        unit.lastModeSoundTick = this.frameCount
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.hitSound,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.hitDelay > 0 ? { delayTicks: row.hitDelay } : {}),
        })
      }
      break
    }
    case 6: {
      // D2Client.dll 0x6FAD2D60 -> 0x6FAD21C0: monster BL (mode 6) block sound + timestamp updates.
      const blockSnd = resolveBlockSoundId113c(unit.hitClass ?? 0)
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        unit._lastModeSoundTick = this.frameCount
        this._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: blockSnd,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 4: {
      // A1: Attack1 (Att1Prb / Att1Del) + Weapon1 (Wea1Del / Wea1Vol)
      if (row.attack1 > 0) {
        const playAtt1 =
          row.att1Prb <= 0 ||
          row.att1Prb >= 100 ||
          ((SEED_RollRandomNumber(unit.seed) >>> 0) % 100) < row.att1Prb
        if (playAtt1) {
          unit._lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: row.attack1,
            unit: unitRef,
            x: unit.x,
            y: unit.y,
            ...(row.att1Del > 0 ? { delayTicks: row.att1Del } : {}),
          })
        }
      }
      if (row.weapon1 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.weapon1,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.wea1Del > 0 ? { delayTicks: row.wea1Del } : {}),
          ...(row.wea1Vol > 0 ? { volume: row.wea1Vol } : {}),
        })
      }
      break
    }
    case 5: {
      // A2: Attack2 (Att2Prb / Att2Del) + Weapon2 (Wea2Del / Wea2Vol)
      if (row.attack2 > 0) {
        const playAtt2 =
          row.att2Prb <= 0 ||
          row.att2Prb >= 100 ||
          ((SEED_RollRandomNumber(unit.seed) >>> 0) % 100) < row.att2Prb
        if (playAtt2) {
          unit._lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: row.attack2,
            unit: unitRef,
            x: unit.x,
            y: unit.y,
            ...(row.att2Del > 0 ? { delayTicks: row.att2Del } : {}),
          })
        }
      }
      if (row.weapon2 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.weapon2,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.wea2Del > 0 ? { delayTicks: row.wea2Del } : {}),
          ...(row.wea2Vol > 0 ? { volume: row.wea2Vol } : {}),
        })
      }
      break
    }
    case 8: {
      if (row.skill1 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill1,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      // 0x6FAD3C61: classId 110 (vulture1) emits footsteps in mode 8 (S1)
      if (unit.classId === 110) {
        emitMonsterFootstepCycle113c(this, unit, unitRef, row, mode)
      }
      break
    }
    case 9: {
      if (row.skill2 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill2,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 10: {
      if (row.skill3 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill3,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 11: {
      if (row.skill4 > 0) {
        unit._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill4,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 1: {
      // 0x6FAD3C55: classId 15 (foulcrow1) emits footsteps in mode 1 (NU)
      if (unit.classId === 15) {
        emitMonsterFootstepCycle113c(this, unit, unitRef, row, mode)
      }
      tryEmitMonsterNeutralSound113cImpl.call(this, unit, row)
      break
    }
    case 2:
    case 15: {
      // 0x6FAD3C61: vulture1 (classId 110) ONLY emits footsteps in mode 8, NEVER modes 2 or 15!
      if (isMonsterFootstepMode113c(unit.classId, mode)) {
        emitMonsterFootstepCycle113c(this, unit, unitRef, row, mode)
      }
      break
    }
    default:
      break
  }
}

/**
 * `D2Client.dll 0x6FAD3C00`: Continuous per-frame 25 Hz footstep scheduler for players & monsters,
 * using `0x6FB395D0` circular-distance local-minimum frame sync (`isFootstepStepFrame113c`),
 * `2/3 * stepTicks` debounce (`computeFootstepDebounceTicks113c`), shapeshift identity (`resolveSndUnitIdentity113c`),
 * and DT1 tile material lookup (`0x6FAD26A0`).
 */
export function tickUnitFootsteps25Hz113cImpl(this: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.dead) return
  const sndId = resolveSndUnitIdentity113c(unit)
  const tileMat = queryUnitTileFootstepMaterial113c(this, unit)
  if (sndId.unitType === 'player') {
    if (!isPlayerFootstepMode113c(sndId.mode)) return
    const speed256 = Math.max(1, unit.animStepSpeed256 ?? 256)
    const frameCount256 = Math.max(1, (unit.totalFrames || 8) << 8)
    const stepLen = Math.max(1, Math.floor(frameCount256 / 2))
    const curFrame256 = ((this.frameCount * speed256) % frameCount256) | 0
    if (!isFootstepStepFrame113c(curFrame256, speed256, 0, stepLen)) return
    const stepTicks = Math.max(1, Math.floor(stepLen / speed256))
    const debounce = computeFootstepDebounceTicks113c(stepTicks, 2)
    const lastTick = unit.lastFootstepTick ?? unit._lastFootstepTick ?? -100
    const elapsed = Math.max(0, this.frameCount - lastTick)
    if (elapsed < debounce && lastTick >= 0) return
    unit.lastFootstepTick = this.frameCount
    unit._lastFootstepTick = this.frameCount
    const isLocal = unit.id === this.selfId || this.selfId === 0
    const fsId = resolvePlayerFootstepSoundId113c(sndId.classId, sndId.mode, this.areaId, tileMat)
    if (fsId > 0) {
      this.pushSoundRequest({
        soundId: fsId,
        unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y },
        x: unit.x,
        y: unit.y,
        volume: computeFootstepVolume113c(isLocal, elapsed, stepTicks),
      })
    }
    return
  }
  if (sndId.unitType === 'monster') {
    if (!isMonsterFootstepMode113c(sndId.classId, sndId.mode)) return
    const row = resolveUnitMonSoundRow113c({ classId: sndId.classId })
    if (!row || row.fsCnt <= 0) return
    const npcUnit = unit.unitType === 'monster' ? this.npcMotion.getUnit(unit.id) : undefined
    const speed256 = Math.max(1, npcUnit?.wAnimSpeed || unit.animStepSpeed256 || 256)
    const frameCount256 = Math.max(1, npcUnit?.wFrameCount || ((unit.totalFrames || 8) << 8))
    const stepLen = Math.max(1, Math.floor(frameCount256 / row.fsCnt))
    const curFrame256 = npcUnit ? npcUnit.wFrame : ((this.frameCount * speed256) % frameCount256) | 0
    const fsOff256 = (row.fsOff << 8) % stepLen
    if (!isFootstepStepFrame113c(curFrame256, speed256, fsOff256, stepLen)) return
    const stepTicks = Math.max(1, Math.floor(stepLen / speed256))
    const debounce = computeFootstepDebounceTicks113c(stepTicks, row.fsCnt)
    const lastTick = unit.lastFootstepTick ?? unit._lastFootstepTick ?? -100
    const elapsed = Math.max(0, this.frameCount - lastTick)
    if (elapsed < debounce && lastTick >= 0) return
    unit.lastFootstepTick = this.frameCount
    unit._lastFootstepTick = this.frameCount
    const isLocal = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
    const mainFsId = resolveFootstepSoundId113c(row.footstep, this.areaId, sndId.mode === 15, tileMat)
    const unitRef = { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y }
    if (mainFsId > 0) {
      this.pushSoundRequest({
        soundId: mainFsId,
        unit: unitRef,
        x: unit.x,
        y: unit.y,
        volume: computeFootstepVolume113c(isLocal, elapsed, stepTicks),
      })
    }
    if (row.footstepLayer > 0 && row.fsPrb > 0) {
      const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
      const pSeed = selfUnit?.seed ?? unit.seed
      if (row.fsPrb >= 100 || (SEED_RollLimitedRandomNumber(pSeed, 100) >>> 0) < row.fsPrb) {
        this.pushSoundRequest({
          soundId: row.footstepLayer,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
    }
  }
}

/**
 * D2Client.dll 0x6FAD3905..0x6FAD3A20: per-frame monster Neutral sound check (`#1534`):
 * - Skips town rooms (`D2Common #10057` at `0x6FAD39DB`), NOT owned minions.
 * - Uses 700px isometric ellipse (`0x6FB381B0`: `dx^2 + (2*dy)^2 <= 490000`).
 * - Allows `neuTime >= 0` and does NOT defer the initial check.
 */
export function tryEmitMonsterNeutralSound113cImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  rowArg?: MonSoundRow113c,
): void {
  if (unit.unitType !== 'monster' || unit.dead || isTownNpcHcIdx(unit.classId)) return
  if (!isMonsterNeutralSoundMode113c(unit.classId, unit.mode)) return
  const unitArea = this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId
  if (isTownLevel(unitArea)) return
  const row = rowArg ?? resolveUnitMonSoundRow113c(unit)
  if (!row || row.neutral <= 0 || row.neuTime < 0) return
  if (this._self.x !== 0 || this._self.y !== 0) {
    // 0x6FB381B0: 700px isometric ellipse (isoDx = (dx - dy) * 16, isoDy = (dx + dy) * 8)
    const dSubX = unit.x - this._self.x
    const dSubY = unit.y - this._self.y
    const isoDx = (dSubX - dSubY) * 16
    const isoDy = (dSubX + dSubY) * 8
    if (isoDx * isoDx + 4 * isoDy * isoDy > 490000) return
  }
  const globalDelay = this._globalNeutralSoundDelay ?? 0
  if (this.frameCount - (this._lastGlobalNeutralSoundTick ?? -200) < globalDelay) return
  const lastNeuTick = unit._lastNeutralSoundTick ?? -row.neuTime - 1
  if (this.frameCount - lastNeuTick < row.neuTime) return
  const lastModeTick =
    unit.lastModeSoundTick ??
    unit._lastModeSoundTick ??
    -row.neuTime - 1
  if (this.frameCount - lastModeTick < row.neuTime) return
  const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
  const pSeed = selfUnit?.seed ?? unit.seed
  if ((SEED_RollLimitedRandomNumber(pSeed, 15) >>> 0) !== 0) return
  this._lastGlobalNeutralSoundTick = this.frameCount
  this._globalNeutralSoundDelay = 30 + (SEED_RollLimitedRandomNumber(pSeed, 61) >>> 0)
  unit._lastNeutralSoundTick = this.frameCount
  this.pushSoundRequest({
    soundId: row.neutral,
    unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
    x: unit.x,
    y: unit.y,
  })
}
