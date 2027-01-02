/**
 * Tick update, channel allocation/stealing, conflict resolution, fading, and variant-pick
 * helpers for {@link SoundRecords113c}.
 */
import { D9_UNSHIPPED_SOUND_IDS_SET_113C } from '../../common/audio/speech-index-113c.ts'
import {
  F32_0P05,
  LOCAL_PLAYER_PRIORITY_BOOST_113C,
  LOCAL_SPEECH_SOUND_RANGE_113C,
  RESUME_FADE_TICKS,
  SOUND_TICKS_PER_SECOND,
  channelOutput113c,
  compareActive113c,
  falloffMaxDist,
  falloffMinDist,
  isPauseDuckExempt113c,
  normalizeUnitType,
  sameUnit,
  setPos,
  tdiv,
  unitPresent,
  unitSoundPosition113c,
} from './sound-records-tables.ts'
import type {
  NormalizedSoundRow113c,
  SoundChannel113c,
  SoundRecord,
  SoundRecordsContext,
  SoundSampleFacts113c,
  SoundUnitRef113c,
} from './sound-records-types.ts'

export function detachOneUnitFromRecord(ctx: SoundRecordsContext, r: SoundRecord, unit: SoundUnitRef113c, forceStop: boolean): boolean {
  const idx = r.units.findIndex((u) => sameUnit(u, unit))
  if (idx < 0) return false
  // D2sound!#10062 (0x6f9b86c0): unlink only the FIRST matching unit node.
  r.units.splice(idx, 1)
  if (r.units.length > 0) return true // 0x6fb38cb6: shared/duplicate attachment keeps record alive
  if (forceStop) {
    // 0x6fb38cc0..0x6fb38cca: bForceStop != 0 forces StopWithFade even on one-shots
    ctx.stopWithFade(r)
    return true
  }
  const row = ctx.row(r.id)
  const keepsPlaying = !row.loop || (r.fading && r.ft === 0) // 0x6fb38c98..0x6fb38cb1
  if (!keepsPlaying) ctx.stopWithFade(r)
  return true
}

/** SoundUpdate 0x6fb38dd0 at the current clock. */
export function updateSoundRecords(ctx: SoundRecordsContext): void {
  const now = ctx.clock
  detachRemovedUnits(ctx)
  // 0x6fb38e00..0x6fb38e6c
  ctx.active.sort(compareActive113c)
  // Stop pass (0x6fb38e6e..0x6fb38ead).
  for (const r of ctx.active) {
    if (r.stop && (!r.fading || r.ft !== 0)) {
      if (r.state === 0) r.state = 2
      if (r.state === 1) stopChannel(ctx, r, now)
    }
  }
  const masterOn = ctx.master() > 0 // 0x6fb38eaf..0x6fb38ebd
  // Local free list [esp+0x14] (D2sound #10034 prepends; iterated in reverse to preserve LIFO order).
  const free = ctx.scratchFree
  const freeSet = ctx.scratchFreeSet
  free.length = 0
  freeSet.clear()
  const addFree = (rec: SoundRecord): void => {
    if (!freeSet.has(rec)) {
      freeSet.add(rec)
      free.push(rec)
    }
  }

  for (const r of ctx.active) {
    const row = ctx.row(r.id)
    // D2Client.dll 0x6FB38EE0..0x6FB38F1A: music range 4657..4684 requires musicVol > 0 (`D2sound.#10011`)
    const isMusicRange = r.id >= 4657 && r.id <= 4684
    const canPlay = masterOn && (!isMusicRange || ctx.musicVolumeOf() > 0)
    if (r.state === 2) {
      // 0x6fb38f28..0x6fb38f6a
      if (r.channel !== -1) throw new Error(`SoundRecords113c: stopped record ${String(r.handle)} holds a channel (assert 0x349)`)
      if (row.loop && row.duration === 0 && !r.stop) {
        // A stopped loop goes back to pending.
        if (r.fading) {
          r.vol = r.ft
          r.fading = false
        }
        r.state = 0
      } else {
        addFree(r)
      }
      continue
    }

    // Tracking 0x6fb38f7b..0x6fb390c8: requires `row.Tracking (+0x51) != 0 && rec->units != NULL`;
    // updates closest attached unit (strict <) + per-unit occlusion average & ±0.05/tick ramp.
    if (row.tracking && r.units.length > 0) {
      let best: { x: number; y: number; z: number } | null = null
      let bestD2 = 0
      let occSum = 0
      for (const u of r.units) {
        const p = unitPosition(ctx, u, r.id)
        const d2 = p.y * p.y + p.x * p.x
        if (best === null || d2 < bestD2) {
          best = p
          bestD2 = Math.fround(d2)
        }
        occSum += ctx.computeOcclusionFor(row, u)
      }
      if (best !== null) setPos(r, best.x, best.y, best.z)
      const targetOcc = Math.fround(occSum / r.units.length)
      if (r.occlusion < targetOcc) {
        r.occlusion = Math.fround(Math.min(targetOcc, r.occlusion + F32_0P05))
      } else if (r.occlusion > targetOcc) {
        r.occlusion = Math.fround(Math.max(targetOcc, r.occlusion - F32_0P05))
      }
    }

    if (r.fading) {
      // 0x6fb390cb..0x6fb3910e (unsigned tick compares)
      if ((now >>> 0) > (r.fe >>> 0)) {
        r.vol = r.ft
        r.fading = false
      } else if ((now >>> 0) < (r.fs >>> 0)) {
        r.vol = r.fsv
      } else {
        r.vol = r.fsv + tdiv((r.ft - r.fsv) * (now - r.fs), r.fe - r.fs)
      }
    }
    const maxDist2 = Math.fround(falloffMaxDist(row.falloff) ** 2) // 0x6fb39136..0x6fb39174
    let playRow = row
    if (r.state === 0 && (now >>> 0) >= (r.start >>> 0) && r.vol !== 0) {
      if (r.asyncPending) continue
      if (!canPlay || r.dist2 > maxDist2) {
        dropOrKeepPending(ctx, r, row, addFree) // 0x6fb39326
      } else {
        if (r.channel !== -1) throw new Error(`SoundRecords113c: pending record ${String(r.handle)} holds a channel (assert 0x3a1)`)
        // Defer Inst / Stop Inst (0x6fb391bd..0x6fb392ac).
        const unit = r.units.length === 1 ? r.units[0]! : null
        const positioned = r.x !== 0 || r.y !== 0 || r.z !== 0 // 0x6fb391cf..0x6fb3920b
        let conflict: SoundRecord | null = null
        if (row.deferInst || row.stopInst) conflict = findGroupConflict(ctx, row.groupBase, unit, r)
        if (unit !== null && r.id >= LOCAL_SPEECH_SOUND_RANGE_113C[0] && r.id <= LOCAL_SPEECH_SOUND_RANGE_113C[1]) {
          conflict = findSpeechConflict(ctx, unit, r) // 0x6fb3922f..0x6fb3924a
        }
        const unchecked = row.deferInst && r.units.length === 0 && positioned // 0x6fb3924c..0x6fb3925c
        if (!unchecked && conflict !== null) {
          if (row.stopInst) {
            // 0x6fb3926d..0x6fb39274: one conflicting record is flagged stop and freed after the pass.
            conflict.stop = true
            addFree(conflict)
          } else {
            // 0x6fb3929e..0x6fb392ac: the new record is flagged stop and freed.
            r.stop = true
            addFree(r)
            continue
          }
        }
        // 0x6fb39279..0x6fb392c9: a saved position restarts with a 3-tick fade, else the row's Fade In.
        let fadeTicks = 0
        let fadeTarget = 0
        if (r.savedPos !== 0) {
          r.a3 = r.savedPos
          r.savedPos = 0
          fadeTicks = RESUME_FADE_TICKS
        } else if (row.fadeIn !== 0 && !r.fading && (r.a2 & 2) === 0) {
          fadeTicks = row.fadeIn
        }
        if (fadeTicks !== 0) {
          fadeTarget = r.vol
          r.vol = 0
        }
        const started = startSound(ctx, r, now) // 0x6fb392cd
        if (started) {
          r.state = 1
          if (fadeTicks !== 0) {
            r.fsv = r.vol
            r.ft = fadeTarget
            r.fs = now
            r.fe = (now + fadeTicks) >>> 0
            r.fading = true
          }
        }
        playRow = ctx.row(r.id) // 0x6fb392fd: the row of the (possibly picked) variant
        if (!started) dropOrKeepPending(ctx, r, playRow, addFree)
      }
    }
    if (r.state === 1) {
      // 0x6fb39359..0x6fb393f7
      if (r.channel === -1) throw new Error(`SoundRecords113c: playing record ${String(r.handle)} has no channel (assert 0x3f3)`)
      if ((playRow.duration !== 0 && ((now - r.start) >>> 0) > playRow.duration) || !canPlay || r.dist2 > maxDist2) {
        stopChannel(ctx, r, now) // 0x6fb393f5
      } else {
        updateChannel(ctx, r, playRow) // 0x6fb3939d
      }
    }
  }
  if (free.length > 0) {
    // Single-pass in-place compaction of active list, then free in LIFO order (0x6fb3940f..0x6fb3943e).
    let writeIdx = 0
    for (let i = 0; i < ctx.active.length; i += 1) {
      const rec = ctx.active[i]!
      if (!freeSet.has(rec)) {
        ctx.active[writeIdx++] = rec
      }
    }
    ctx.active.length = writeIdx
    for (let i = free.length - 1; i >= 0; i -= 1) {
      freeRecord(ctx, free[i]!)
    }
    free.length = 0
    freeSet.clear()
  }
  // Ducks (0x6fb39449..0x6fb3957e), only when the clock moved since the last update.
  let solo = ctx.externalSoloActive
  for (const r of ctx.active) {
    if (ctx.row(r.id).solo && (!r.fading || r.ft !== 0)) {
      solo = true
      break
    }
  }
  if ((now >>> 0) > (ctx.lastDuckNow >>> 0)) {
    ctx.pauseDuckValue = ctx.pausedOf() ? Math.max(ctx.pauseDuckValue - 5, 0) : Math.min(ctx.pauseDuckValue + 5, 100)
    ctx.soloDuckValue = solo ? Math.max(ctx.soloDuckValue - 2, 70) : Math.min(ctx.soloDuckValue + 2, 100)
  }
  ctx.lastDuckNow = now
}

/** PlaySound 0x6fb38b6a..0x6fb38b8a: +80 for the local player (byte add), then the unit is prepended to the record's list. */
export function attachUnit(r: SoundRecord, unit: SoundUnitRef113c | null): void {
  if (unit?.isLocalPlayer === true) r.priority = (r.priority + LOCAL_PLAYER_PRIORITY_BOOST_113C) & 0xff
  if (unit !== null) r.units.unshift(unit)
}

/**
 * Port detection of the 1.13c unit-free path (0x6fb56d61 → 0x6fad3120 → 0x6fb38c20 with flag 0): a removed
 * unit leaves every record; a record left without units keeps playing if it is a one-shot or a fading-out
 * loop, and gets StopWithFade (0x6fb38cc8) otherwise.
 */
function detachRemovedUnits(ctx: SoundRecordsContext): void {
  for (const r of ctx.active) {
    if (r.units.length === 0) continue
    const kept = r.units.filter(unitPresent)
    if (kept.length === r.units.length) continue
    r.units = kept
    if (kept.length > 0) continue // 0x6fb38cb6
    const row = ctx.row(r.id)
    const keepsPlaying = !row.loop || (r.fading && r.ft === 0) // 0x6fb38c98..0x6fb38cb1
    if (!keepsPlaying) ctx.stopWithFade(r)
  }
}

/** 0x6fb37f30 for one attached unit, relative to the local player. */
export function unitPosition(ctx: SoundRecordsContext, unit: SoundUnitRef113c, soundId: number): { x: number; y: number; z: number } {
  if (ctx.listenerPosOf === undefined) {
    throw new Error('SoundRecords113c: a unit-attached sound needs listenerPos (the local player, D2Client 0x6fb37f30)')
  }
  const pos = unit.getPos !== undefined ? unit.getPos() : unit.x !== undefined && unit.y !== undefined ? { x: unit.x, y: unit.y } : null
  if (pos === null) {
    throw new Error(`SoundRecords113c: unit ${normalizeUnitType(unit.unitType)} ${String(unit.id)} has no position`)
  }
  return unitSoundPosition113c(pos, ctx.listenerPosOf(), soundId)
}

/** StopWithFade 0x6fb38550: stop flag, then a Fade Out fade for a playing record. */
export function stopWithFade(ctx: SoundRecordsContext, r: SoundRecord): void {
  r.stop = true // 0x6fb3857a
  const fadeOut = ctx.row(r.id).fadeOut
  if (fadeOut !== 0 && r.state === 1) fadeRecord(ctx, r, fadeOut, 0) // 0x6fb3857d..0x6fb38594
}

/** Fade 0x6fb38230 on a found record. */
export function fadeRecord(ctx: SoundRecordsContext, r: SoundRecord, duration: number, target: number): void {
  if (r.units.length >= 2) return // 0x6fb38266 → 0x6fb37e90: records with two or more units are not faded
  const row = ctx.row(r.id)
  let dur = duration
  if (target === 255) dur = Math.max(dur, row.fadeIn)
  else if (target === 0) dur = Math.max(dur, row.fadeOut)
  const now = ctx.clock
  if (r.fading) {
    if (target === r.ft && ((now + dur) >>> 0) >= (r.fe >>> 0)) return // keep a fade that ends no later
    if (r.ft === 0 && target !== 0) return // a fade-out cannot be overridden
  }
  if (target === 0) r.stop = true
  if (dur === 0) {
    r.vol = target
    return
  }
  r.fs = now
  r.fsv = r.vol
  r.ft = target
  r.fe = (now + dur) >>> 0
  r.fading = true
}

/**
 * 0x6fb3932a..0x6fb3934e: a due record that could not start is freed, unless it holds a channel, is a loop,
 * or is an Async Only row whose sample is still loading (row +0x86 == 1).
 */
function dropOrKeepPending(ctx: SoundRecordsContext, r: SoundRecord, row: NormalizedSoundRow113c, addFree: (rec: SoundRecord) => void): void {
  if (r.channel !== -1 || row.loop) return
  if (row.asyncOnly && ctx.sampleStateOf?.(r.id) === 'loading') return
  addFree(r)
}

/** FindGroupConflict 0x6fb37c30: the earliest-start playing record of the group (unit-filtered when a unit is given). */
function findGroupConflict(ctx: SoundRecordsContext, groupBase: number, unit: SoundUnitRef113c | null, rec: SoundRecord): SoundRecord | null {
  let best: SoundRecord | null = null
  for (const other of ctx.active) {
    if (ctx.row(other.id).groupBase !== groupBase || other === rec || other.state !== 1) continue
    if (unit !== null && !other.units.some((u) => sameUnit(u, unit))) continue // #10053
    if (best === null || (other.start >>> 0) < (best.start >>> 0)) best = other
  }
  return best
}

/** FindSpeechConflict 0x6fb37bd0: the first playing local-speech record (2934..4656) that carries the unit. */
function findSpeechConflict(ctx: SoundRecordsContext, unit: SoundUnitRef113c, rec: SoundRecord): SoundRecord | null {
  const [lo, hi] = LOCAL_SPEECH_SOUND_RANGE_113C
  for (const other of ctx.active) {
    if (other === rec || other.state !== 1) continue
    if (!other.units.some((u) => sameUnit(u, unit))) continue
    if (other.id >= lo && other.id <= hi) return other
  }
  return null
}

/** Variant pick 0x6fb0ee70 (RNG 0x6fb39640 on the local player's seed). */
export function pickVariant(ctx: SoundRecordsContext, id: number): number {
  const g = ctx.row(id).groupSize // byte +0x3d (0x6fb0eea1)
  if (g <= 1) return id
  const rng = ctx.rng
  if (rng === undefined) {
    throw new Error(`SoundRecords113c: variant group ${String(id)} needs the local player's RNG (D2Client 0x6fb39640)`)
  }
  let avoid = Math.min(g - 1, 2) // 0x6fb0eeb8..0x6fb0eec4
  if (g <= 3 && rng.rand(g + 1) === 0) avoid -= 1 // 0x6fb0eec9..0x6fb0eeda
  const recent = ctx.recentOf(id)
  let pick: number
  do pick = id + rng.rand(g) // 0x6fb0eedb..0x6fb0ef2c
  while (recent.slice(0, avoid).includes(pick)) // 0x6fb0ef35..0x6fb0ef42
  return pick
}

/**
 * The sample facts of `id` at its start (0x6fb0d83a–0x6fb0d86f). `none.wav` is derived from the table;
 * anything else must come from the injected source, which fails fast when missing.
 */
function resolveFacts(ctx: SoundRecordsContext, id: number, row: NormalizedSoundRow113c): SoundSampleFacts113c {
  if (row.isNoneWav) return { kind: 'unavailable', reason: 'none.wav' }
  if (D9_UNSHIPPED_SOUND_IDS_SET_113C.has(id)) return { kind: 'unavailable', reason: 'unshipped' }
  if (ctx.sampleFactsOf === undefined) {
    throw new Error(`SoundRecords113c: no sampleFacts source injected (starting Sounds.txt row ${String(id)} ${row.sound})`)
  }
  const facts = ctx.sampleFactsOf(id)
  if (facts === undefined) {
    throw new Error(`SoundRecords113c: no sample facts for Sounds.txt row ${String(id)} (${row.sound}); bake its pack or list it as unshipped`)
  }
  const rawKind = (facts as { readonly kind?: string }).kind
  if (rawKind === 'pcm' || rawKind === undefined) {
    const pcm = facts as {
      readonly sampleRate: number
      readonly frames: number
      readonly channels: 1 | 2
    }
    if (
      !Number.isInteger(pcm.frames) ||
      pcm.frames <= 0 ||
      !Number.isInteger(pcm.sampleRate) ||
      pcm.sampleRate <= 0 ||
      (pcm.channels !== 1 && pcm.channels !== 2)
    ) {
      throw new Error(`SoundRecords113c: invalid PCM facts for Sounds.txt row ${String(id)}: ${JSON.stringify(facts)}`)
    }
    return {
      kind: 'pcm',
      sampleRate: pcm.sampleRate,
      frames: pcm.frames,
      channels: pcm.channels,
    }
  }
  if (facts.kind === 'unavailable' && (facts.reason === 'unshipped' || facts.reason === 'streamed')) return facts
  throw new Error(`SoundRecords113c: invalid sample facts for Sounds.txt row ${String(id)}: ${JSON.stringify(facts)}`)
}

/**
 * StartSound 0x6fb0d7a0: variant pick, same-id debounce (FindChannel 0x6fb0cc10), recent picks, sample check,
 * channel allocation in the row's partition (AllocChannel 0x6fb0ce70) and channel start.
 */
function startSound(ctx: SoundRecordsContext, r: SoundRecord, now: number): boolean {
  const requested = r.id
  if (r.prePickedVariantId !== undefined) {
    r.id = r.prePickedVariantId
    r.prePickedVariantId = undefined
  } else if ((r.a2 & 1) === 0) {
    r.id = pickVariant(ctx, requested) // 0x6fb0d7d1..0x6fb0d7dd
  }

  // 0x6fb0d7e4..0x6fb0d808
  const other = findPlayingRecordOf(ctx, r.id, now)
  if (other !== null && !other.stop && ((r.start - other.start) >>> 0) < 2 && other.priority >= r.priority) return false

  const recent = ctx.recentOf(requested) // 0x6fb0d82e..0x6fb0d837
  recent[1] = recent[0]
  recent[0] = r.id

  const row = ctx.row(r.id)
  const facts = resolveFacts(ctx, r.id, row)
  if (facts.kind === 'unavailable') {
    ctx.unavailable[facts.reason] += 1
    ctx.onUnavailable?.(r.id, facts.reason)
    return false
  }
  if (ctx.sampleStateOf?.(r.id) === 'loading') return false // row +0x86 != 2 after LoadSound (0x6fb0d85e)

  const flags: 0 | 1 = row.stereo !== 0 ? 1 : 0 // 0x6fb0d87c..0x6fb0d8a7 (2D sound mode)
  const ch = allocChannel(ctx, r, flags, now) // 0x6fb0d8ac
  if (ch === null) return false

  ch.record = r // 0x6fb0d8fe
  r.channel = ch.index
  r.voice = ctx.nextVoice
  ctx.nextVoice += 1
  r.facts = facts
  r.playTick = now
  // A non-streamed buffer starts at 0 (#10005 / #10069); a stream opens at rec+0x24 (#10039, 0x6fb0d97c).
  r.playOffset = row.stream ? r.a3 : 0
  // nBlocks == 1: the buffer loops from Block 1 (#10050(handle, Block1 << 1), a byte offset of 16-bit PCM).
  const loopStartFrames = row.nBlocks === 1 ? Math.floor((row.block1 * 2) / (2 * facts.channels)) : 0
  if (ctx.getSoundMode() === 2 && row.stereo === 0) {
    // 0x6fb0d8fb..0x6fb0d921: EAX channel (bl & 4) -> D2sound.#10026(channel, row.reverb ? 1.0f : 0.0f)
    const reverbMix = row.reverb ? 1 : 0
    ctx.voiceReverbMix.set(r.voice, reverbMix)
    ctx.voicesValue.setReverbMix?.(r.voice, reverbMix)
  } else {
    ctx.voiceReverbMix.set(r.voice, 0)
  }
  ctx.voicesValue.setOcclusion?.(r.voice, r.occlusion)
  ctx.voicesValue.start(r.voice, r.id, row.loop, r.playOffset, loopStartFrames)
  return true
}

/**
 * FindChannel 0x6fb0cc10: among the channels whose buffer is playing (#10044) the record of `id` with the
 * earliest start (unsigned; the first channel wins ties).
 */
function findPlayingRecordOf(ctx: SoundRecordsContext, id: number, now: number): SoundRecord | null {
  let best: SoundRecord | null = null
  for (const ch of ctx.channels) {
    const rec = ch.record
    if (rec === null || rec.id !== id || !isPlaying(ctx, rec, now)) continue
    if (best === null || (rec.start >>> 0) < (best.start >>> 0)) best = rec
  }
  return best
}

/** D2sound #10044: a looped buffer plays until stopped; a one-shot until its last frame. */
function isPlaying(ctx: SoundRecordsContext, r: SoundRecord, now: number): boolean {
  return ctx.row(r.id).loop || !bufferEnded(r, now)
}

export function bufferEnded(r: SoundRecord, now: number): boolean {
  const facts = r.facts
  if (facts === null) throw new Error(`SoundRecords113c: playing record ${String(r.handle)} has no sample facts`)
  return ((now - r.playTick) >>> 0) * facts.sampleRate >= (facts.frames - r.playOffset) * SOUND_TICKS_PER_SECOND
}

/** AllocChannel 0x6fb0ce70: a free channel of the partition, else priority voice stealing inside it. */
function allocChannel(ctx: SoundRecordsContext, r: SoundRecord, flags: 0 | 1, now: number): SoundChannel113c | null {
  for (const ch of ctx.channels) {
    if (ch.flags === flags && ch.record === null) return ch // 0x6fb0ce80..0x6fb0ce95
  }
  let victim: SoundChannel113c | null = null
  for (const ch of ctx.channels) {
    // 0x6fb0ceb0..0x6fb0cf03: min priority → max dist² → min start (u32) → min record address
    const cand = ch.record
    if (ch.flags !== flags || cand === null) continue
    const worst = victim?.record ?? null
    if (worst === null) {
      victim = ch
      continue
    }
    if (worst.priority !== cand.priority) {
      if (worst.priority > cand.priority) victim = ch
      continue
    }
    if (worst.dist2 !== cand.dist2) {
      if (worst.dist2 < cand.dist2) victim = ch
      continue
    }
    if ((worst.start >>> 0) !== (cand.start >>> 0)) {
      if ((worst.start >>> 0) > (cand.start >>> 0)) victim = ch
      continue
    }
    if (cand.slot < worst.slot) victim = ch
  }
  const v = victim?.record ?? null
  if (victim === null || v === null) return null
  // 0x6fb0cf14..0x6fb0cf33: steal iff higher priority, or equal priority and a lower victim address.
  if (r.priority > v.priority || (r.priority === v.priority && v.slot < r.slot)) {
    stopChannel(ctx, v, now) // 0x6fb0cf35..0x6fb0cf65: position saved, channel stopped, victim state 2
    return victim
  }
  return null
}

/** StopChannel 0x6fb380e0: saves the position (#10032: streams only, else 0), stops the channel, state 2. */
function stopChannel(ctx: SoundRecordsContext, r: SoundRecord, now: number): void {
  if (r.state !== 1) return
  const ch = ctx.channels[r.channel]
  if (ch === undefined) throw new Error(`SoundRecords113c: playing record ${String(r.handle)} has no channel (assert 0x93)`)
  const facts = r.facts
  if (ctx.row(r.id).stream && facts !== null) {
    r.savedPos = (r.playOffset + Math.floor((((now - r.playTick) >>> 0) * facts.sampleRate) / SOUND_TICKS_PER_SECOND)) % facts.frames
  } else {
    r.savedPos = 0
  }
  ctx.voiceReverbMix.delete(r.voice)
  ctx.voicesValue.stop(r.voice)
  ch.record = null
  r.channel = -1
  r.voice = 0
  r.state = 2
}

export function freeRecord(ctx: SoundRecordsContext, r: SoundRecord): void {
  stopChannel(ctx, r, ctx.clock)
  r.units = [] // 0x6fb38150
  ctx.pool[r.slot] = null
}

export function updateChannel(ctx: SoundRecordsContext, r: SoundRecord, row: NormalizedSoundRow113c): void {
  // D2Client.dll 0x6FB0D1D0: push occlusion to D2sound.#10051 immediately before SetVolume (`#10008`).
  ctx.voicesValue.setOcclusion?.(r.voice, r.occlusion)
  const soundMode = ctx.getSoundMode()
  const stereoChannel = ctx.channels[r.channel]?.flags === 1
  const out = channelOutput113c({
    vol: r.vol,
    volume: row.volume,
    master: ctx.master(),
    musicVol: ctx.musicVolumeOf(),
    musicVolRow: row.musicVol,
    pauseDuck: ctx.pauseDuckValue,
    soloDuck: ctx.soloDuckValue,
    pauseExempt: isPauseDuckExempt113c(r.id),
    soloRow: row.solo,
    x: r.x,
    y: r.y,
    z: r.z,
    minDist: falloffMinDist(row.falloff),
    maxDist: falloffMaxDist(row.falloff),
    stereoChannel,
    occlusion: r.occlusion,
    soundMode,
    positionalBias: ctx.positionalBiasOf(),
    // D2Client.dll 0x6FB0D576..0x6FB0D5B1 & 0x6FB0D87C..0x6FB0D8AA: all non-stereo channels
    // carry 3D flag 0x2 (mode 1) or 0x6 (mode 2) regardless of `(r.x, r.y)`.
    is3DChannel: !stereoChannel && soundMode >= 1,
  })
  ctx.voicesValue.setGains(r.voice, out.left, out.right)
}
