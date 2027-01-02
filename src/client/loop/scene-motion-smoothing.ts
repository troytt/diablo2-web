/**
 * PD2 `d2fps.dll` motion smoothing applied to the rendered scene.
 *
 * `ClientWorldSceneSource` reads the session state (`buildSceneSnapshot`) once per frame. Unit and local
 * player positions only change on simulated 25 Hz ticks (`tickSessionFrame`, numbered by
 * `ClientWorld.frameCount` = `ClientSceneWorldAdapter.tick`). This filter records each unit's previous and
 * current tick position ({@link TickPositionHistory}) whenever the tick number changes, and draws every
 * frame at `lerp(prev, curr, alpha)` with `alpha = MotionSmoothing.renderAlpha(logicClock, nowMs)`.
 * The camera follows because it is derived from the smoothed `playerSubX/Y`.
 *
 * With smoothing off (an explicit `'113c'`, or a d2fps config without `game-fps` / `motion-smoothing`)
 * the state passes through untouched, which is the 1.13c draw-the-latest-tick behaviour.
 *
 * Positions are snapped (no interpolation) on the first tick seen, for units that appear, and whenever
 * the level changes.
 */

import type { ClientSceneWorldAdapter } from '../view/scene-source.ts'
import type { RenderableUnitInput } from '../view/unit-drawables.ts'
import type { LogicClock } from './logic-clock.ts'
import { MotionSmoothing, TickPositionHistory, type MutablePoint2 } from './motion-smoothing.ts'

/** History key of the local player's camera anchor (`playerSubX/Y`); negative so it never collides with packed unit keys (`>= 0`). */
const PLAYER_ANCHOR_KEY = -1
const PLAYER_ANCHOR_STRING_KEY = '@player'
/** Multiplier placing the 3-bit kind tag above the 32-bit unsigned unit id (35 bits total, exact in IEEE-754 number). */
const UNIT_KEY_KIND_STRIDE = 0x100000000
const PLAYER_KIND_ID = 1
/** Single-tick displacement (sub-tiles) above which `SceneMotionSmoother` snaps instead of lerping (teleport/reassign). */
const DEFAULT_MAX_STEP_SUBTILES = 12

function unitKindId(kind: string): number {
  switch (kind) {
    case 'player':
      return PLAYER_KIND_ID
    case 'monster':
      return 2
    case 'object':
      return 3
    case 'missile':
      return 4
    case 'item':
      return 5
    case 'tile':
      return 6
    case 'warp':
      return 7
    default:
      return 0
  }
}

function packUnitKey(kindId: number, id: number): number {
  return kindId * UNIT_KEY_KIND_STRIDE + (id >>> 0)
}

function unitKey(unit: RenderableUnitInput): number {
  return packUnitKey(unitKindId(unit.kind), unit.id)
}

export class SceneMotionSmoother {
  private readonly history = new TickPositionHistory<number>()
  private readonly smoothedUnits: RenderableUnitInput[] = []
  private readonly seenKeys = new Set<number>()
  private readonly snappedNumericKeys = new Set<number>()
  private readonly staleKeys: number[] = []
  private readonly pooledKeys: number[] = []
  private readonly scratchAnchor: MutablePoint2 = { x: 0, y: 0 }
  private readonly scratchPos: MutablePoint2 = { x: 0, y: 0 }
  private readonly scratchLight: MutablePoint2 = { x: 0, y: 0 }
  private committedTick: number | null = null
  private committedLevel: number | undefined = undefined
  private alpha = 1

  constructor(
    readonly smoothing: MotionSmoothing,
    private readonly clock: LogicClock,
    private readonly maxStepSubTiles = DEFAULT_MAX_STEP_SUBTILES,
  ) {}

  /** Fix this frame's interpolation factor. Call after the owed logic ticks have run. */
  beginFrame(nowMs: number): number {
    this.alpha = this.smoothing.renderAlpha(this.clock, nowMs)
    return this.alpha
  }

  getAlpha(): number {
    return this.alpha
  }

  /** Forget all tick positions (the next tick snaps). */
  reset(): void {
    this.history.clear()
    this.committedTick = null
    this.committedLevel = undefined
  }

  /** The `ClientWorldSceneSource` state filter. */
  apply(st: ClientSceneWorldAdapter): ClientSceneWorldAdapter {
    if (!this.smoothing.isEnabled()) {
      if (this.committedTick !== null) this.reset()
      return st
    }
    const tick = st.tick
    if (tick === undefined) {
      throw new Error('d2fps motion smoothing needs the scene tick (ClientSceneWorldAdapter.tick)')
    }
    const level = st.levelId ?? st.levelView?.areaId
    if (level !== this.committedLevel) {
      this.history.clear()
      this.committedTick = null
      this.committedLevel = level
    }
    const alpha = this.alpha
    const needCommit = tick !== this.committedTick
    if (!needCommit && alpha === 1) {
      return st
    }
    const units = Array.isArray(st.units) ? (st.units as readonly RenderableUnitInput[]) : Array.from(st.units)
    const keys = this.pooledKeys
    keys.length = units.length
    for (let i = 0; i < units.length; i += 1) {
      keys[i] = unitKey(units[i]!)
    }
    if (needCommit) this.commit(st, units, keys)
    if (alpha === 1) {
      return units === st.units ? st : { ...st, units }
    }

    const anchorOut = this.scratchAnchor
    const hasAnchor = this.history.sampleInto(PLAYER_ANCHOR_KEY, alpha, anchorOut)
    const posOut = this.scratchPos
    const lightOut = this.scratchLight
    let changed = false
    const smoothed = this.smoothedUnits
    smoothed.length = units.length
    for (let i = 0; i < units.length; i += 1) {
      const u = units[i]!
      const key = keys[i]!
      if (!this.history.sampleInto(key, alpha, posOut) || (posOut.x === u.x && posOut.y === u.y)) {
        smoothed[i] = u
        continue
      }
      changed = true
      const hasLight = this.history.sampleInto(key, 0, lightOut)
      smoothed[i] = {
        ...u,
        x: posOut.x,
        y: posOut.y,
        lightX: hasLight ? lightOut.x : posOut.x,
        lightY: hasLight ? lightOut.y : posOut.y,
      }
    }
    const playerSubX = hasAnchor ? anchorOut.x : st.playerSubX
    const playerSubY = hasAnchor ? anchorOut.y : st.playerSubY
    if (!changed && playerSubX === st.playerSubX && playerSubY === st.playerSubY) {
      return units === st.units ? st : { ...st, units }
    }
    const hasAnchorLight = this.history.sampleInto(PLAYER_ANCHOR_KEY, 0, lightOut)
    return hasAnchorLight
      ? { ...st, playerSubX, playerSubY, units: smoothed, lightSubX: lightOut.x, lightSubY: lightOut.y }
      : { ...st, playerSubX, playerSubY, units: smoothed }
  }

  private commit(
    st: ClientSceneWorldAdapter,
    units: readonly RenderableUnitInput[],
    keys: readonly number[],
  ): void {
    const first = this.committedTick === null
    const snapped = st.snappedUnitKeys
    const snappedNums = this.snappedNumericKeys
    let hasSnapped = false
    if (snapped !== undefined && snapped.size > 0) {
      snappedNums.clear()
      for (const sk of snapped) {
        if (sk === PLAYER_ANCHOR_STRING_KEY) {
          snappedNums.add(PLAYER_ANCHOR_KEY)
          hasSnapped = true
          continue
        }
        const colon = sk.indexOf(':')
        if (colon > 0) {
          const idNum = Number(sk.slice(colon + 1))
          if (Number.isInteger(idNum)) {
            snappedNums.add(packUnitKey(unitKindId(sk.slice(0, colon)), idNum))
            hasSnapped = true
          }
        }
      }
    }
    const maxStep = this.maxStepSubTiles
    const maxStepSq = maxStep > 0 ? maxStep * maxStep : -1
    const prevOut = this.scratchPos
    const seen = this.seenKeys
    seen.clear()
    seen.add(PLAYER_ANCHOR_KEY)
    const place = (key: number, x: number, y: number, forceSnap = false): void => {
      if (first || forceSnap || (hasSnapped && snappedNums.has(key))) {
        this.history.snapXY(key, x, y)
        return
      }
      if (maxStepSq >= 0 && this.history.sampleInto(key, 1, prevOut)) {
        const dx = x - prevOut.x
        const dy = y - prevOut.y
        if (dx * dx + dy * dy > maxStepSq) {
          this.history.snapXY(key, x, y)
          return
        }
      }
      this.history.commitXY(key, x, y)
    }
    const snapPlayerAnchor =
      hasSnapped &&
      (snappedNums.has(PLAYER_ANCHOR_KEY) ||
        (st.playerUnitId !== undefined && snappedNums.has(packUnitKey(PLAYER_KIND_ID, st.playerUnitId))))
    // (0, 0) is "no position yet" (`ClientWorldSceneSource.isWorldReady`): never interpolate out of it.
    if (st.playerSubX === 0 && st.playerSubY === 0) {
      this.history.remove(PLAYER_ANCHOR_KEY)
    } else if (!this.history.has(PLAYER_ANCHOR_KEY)) {
      this.history.snapXY(PLAYER_ANCHOR_KEY, st.playerSubX, st.playerSubY)
    } else {
      place(PLAYER_ANCHOR_KEY, st.playerSubX, st.playerSubY, snapPlayerAnchor)
    }
    for (let i = 0; i < units.length; i += 1) {
      const u = units[i]!
      const key = keys[i]!
      seen.add(key)
      place(key, u.x, u.y)
    }
    const stale = this.staleKeys
    stale.length = 0
    for (const key of this.history.keys()) {
      if (!seen.has(key)) stale.push(key)
    }
    for (let i = 0; i < stale.length; i += 1) {
      this.history.remove(stale[i]!)
    }
    this.committedTick = st.tick ?? null
  }
}
