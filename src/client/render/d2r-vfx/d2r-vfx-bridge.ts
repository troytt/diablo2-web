/**
 * Scene Entity -> PopcornFX World Bridge (`src/client/render/d2r-vfx/d2r-vfx-bridge.ts`).
 *
 * Reconciles `D2rVfxSceneEntity[]` from `world-renderer.ts` into active `PkfxEffectInstance`s:
 *   - Converts `(worldX, worldY, altitude)` to exact D2R Y-up feet (`1 sub-tile = 2.0 ft`).
 *   - Composes unit orientation (from velocity/direction or `rotationOverride`/`doNotInheritRotation`)
 *     with each `D2rVfxEntityBinding.transform` (`TransformDefinitionComponent`).
 *   - Assigns sequential `MissileIndex` (`0..N-1`) to radial burst missiles (`frostnova`, `nova`)
 *     spawned near the same origin within the same time window so D2R's center overdraw gating
 *     (`MissileIndex % 4 == 0`, etc.) distributes particles cleanly around the ring.
 *   - Supplies `MissileCurrentFrame`, `MissileFrames` (never `0` so `frost_nova` never produces NaN),
 *     `MissileSlowFactor = 1`, and `Fade = 1`.
 *   - Stops vanished entities gracefully (or hard-kills when `hardKillOnDestroy === true`).
 *
 * Strictly decoupled from `d2r-ui`.
 */

import {
  isD2rVfxBindingActive,
  normalizeD2rVfxKey,
  type D2rVfxCatalogEntry,
  type D2rVfxEntityBinding,
} from '../../../common/d2r-vfx/vfx-manifest.ts'
import type {
  PkfxEffectDef,
  PkfxLightOutput,
  PkfxViewFrame,
} from '../../../common/d2r-vfx/pkfx-types.ts'
import type { PkfxEffectInstance, PkfxWorld } from '../../../common/d2r-vfx/pkfx-runtime.ts'
import {
  PKFX_FEET_PER_SUBTILE,
  composePkfxTransform,
  composePkfxTransformInto,
  d2DirectionToQuatInto,
  pkfxToSubTile,
  worldPxToPkfxInto,
  type MutablePkfxTransform,
} from './vfx-camera.ts'

export interface D2rVfxBridgeEntity {
  readonly entityKey: string
  readonly kind: 'missile' | 'overlay' | 'monster' | 'player'
  readonly key: string
  readonly unitId: number
  readonly subX: number
  readonly subY: number
  readonly worldX: number
  readonly worldY: number
  readonly originWorldX?: number | undefined
  readonly originWorldY?: number | undefined
  readonly altitude: number
  readonly direction: number
  /** True unpermuted 0..63 isometric direction (preferred over DCC-quantized `direction`). */
  readonly dir64?: number | undefined
  readonly vx: number
  readonly vy: number
  readonly frame: number
  readonly totalFrames: number
  /** 1.13c Overlay.txt `PreDraw != 0` flag (floor auras & beneath-unit effects). */
  readonly preDraw?: boolean | undefined
  /** 1.13c missile `dwFlags & 0x10000` ground-layer flag. */
  readonly groundLayer?: boolean | undefined
  /** True for persistent aura state overlays (uses soft stop on 2s aura cycling). */
  readonly isAura?: boolean | undefined
  /** True when owned by the local player (exempt from high-load simulation throttling). */
  readonly ownerIsLocalPlayer?: boolean | undefined
  /** True for non-colliding decorative missiles (`CollideType === 0`) and non-local one-shot overlays. */
  readonly isDecorative?: boolean | undefined
  /** Grace window (ms) before stopping an overlay that temporarily hides during `loopWaitTime`. */
  readonly vanishGraceMs?: number | undefined
  /** Lower-cased Skills.txt `skill` name of the skill that created a missile (D2R source-skill filter). */
  readonly sourceSkill?: string | undefined
  /** Active composite unit parts (`part -> variant`, e.g. `special3`/`special4`/`special5`) for `unitPart` filtering. */
  readonly activeParts?: Readonly<Record<string, string>> | undefined
  /** When true (e.g. `DT` death timelines), bindings detach on vanish / `DT -> DD` at the last known transform. */
  readonly detachedOnVanish?: boolean | undefined
  /** Optional missile lifetime in seconds (`Missiles.txt Range / 25`, fed to PopcornFX `MissileRange`). */
  readonly missileRangeSec?: number | undefined
  /** Legacy alias for `MissileRange` when explicitly overridden in callers/tests. */
  readonly missileRangeFt?: number | undefined
  /** When true, emit dynamic lights only (suppresses duplicate 3D meshes over animated 2D sprites). */
  readonly lightsOnly?: boolean | undefined
  /** Optional missile splash/radius in D2R feet (`MissileRadius`). */
  readonly missileRadiusFt?: number | undefined
  /** Optional animation playback rate multiplier (`AnimationRate`, default 1.0). */
  readonly animationRate?: number | undefined
  /** Optional color variant LUT index (`ColorVariantIndex`, default 2 = `level0` for monsters whose baked default is 0). */
  readonly colorVariantIndex?: number | undefined
  /** Optional 1.13c monster mode enum (`0=DT, 1=NU, ..., 11=S4, 12=DD`) passed to `MonsterState`. */
  readonly monsterMode?: number | undefined
  /** Optional world-space target bone position for connected effects (`TargetBone`, e.g. Diablo hands, Finger Mage). */
  readonly targetBoneWorldX?: number | undefined
  readonly targetBoneWorldY?: number | undefined
  readonly targetBoneAltitude?: number | undefined
  /** Optional teleport trigger state & target coords (`Teleported`/`TeleportPosition`/`HasOverlay`). */
  readonly teleported?: boolean | undefined
  readonly teleportTargetWorldX?: number | undefined
  readonly teleportTargetWorldY?: number | undefined
  readonly hasOverlay?: boolean | undefined
  readonly entry: D2rVfxCatalogEntry
}

export interface D2rVfxBridgeLight {
  readonly subX: number
  readonly subY: number
  readonly worldX: number
  readonly worldY: number
  readonly radiusSubTiles: number
  readonly color: readonly [number, number, number]
  readonly power: number
  /** Unscaled light colour of the effect data (linear rgb). */
  readonly linearRgb: readonly [number, number, number]
  /** Unclamped light range of the effect data, in feet. */
  readonly rangeFt: number
  /** Height of the light above the ground plane, in feet. */
  readonly heightFt: number
  /** Owning scene entity key (e.g. `m:42`) for selective vanilla-light replacement. */
  readonly ownerEntityKey?: string | undefined
}

export type EffectDefResolver = (pack: string, effectId: string) => PkfxEffectDef | null

interface TrackedBindingSlot {
  readonly effectId: string
  readonly instKey: string
  inst: PkfxEffectInstance | undefined
  instUid: number
  keyRegistered: boolean
  readonly txA: MutablePkfxTransform
  readonly txB: MutablePkfxTransform
  curTx: MutablePkfxTransform
  txValid: boolean
}

interface TrackedEntity {
  entry: D2rVfxCatalogEntry
  readonly instanceKeys: string[]
  readonly slots: (TrackedBindingSlot | undefined)[]
  readonly missileIndex: number
  readonly basePos: [number, number, number]
  readonly baseQuat: [number, number, number, number]
  poseValid: boolean
  lastWorldX: number
  lastWorldY: number
  lastAltitude: number
  lastDirection: number
  lastDir64: number
  lastVx: number
  lastVy: number
  isAura: boolean
  vanishGraceMs: number
  lastSeenMs: number
  lastSeenSeq: number
}

interface KnownAttrIndices {
  readonly anyPresent: boolean
  readonly missileIndex: number
  readonly weaponState: number
  readonly missileFrames: number
  readonly missileCurrentFrame: number
  readonly missileSlowFactor: number
  readonly missileRange: number
  readonly missileRadius: number
  readonly animationRate: number
  readonly fade: number
  readonly monsterState: number
  readonly colorVariantIndex: number
  readonly colorVariantDefaultZero: boolean
  readonly targetBone: number
  readonly teleported: number
  readonly teleportPosition: number
  readonly hasOverlay: number
}

interface PendingTimelineBinding {
  readonly bi: number
  readonly binding: D2rVfxEntityBinding
  readonly instKey: string
  readonly delaySec: number
  readonly durationSec: number
  spawned: boolean
  stopped: boolean
  spawnedAtSec: number
}

interface PendingTimelineSequence {
  readonly entityKey: string
  readonly pack: string
  readonly startMs: number
  readonly missileIndex: number
  readonly bindings: PendingTimelineBinding[]
  readonly basePos: [number, number, number]
  readonly baseQuat: [number, number, number, number]
  lastEntity: D2rVfxBridgeEntity
  safeTotalFrames: number
  safeCurFrame: number
  lastSeenSeq: number
}

interface BurstGroup {
  readonly normKey: string
  readonly subX: number
  readonly subY: number
  readonly createdMs: number
  nextIndex: number
}

export const MAX_DETACHED_TIMELINE_SEC = 18.0
const MAX_DETACHED_SEQUENCES = 128
const BURST_WINDOW_MS = 120
const BURST_RADIUS_SQ = 4.0 * 4.0
const IDENTITY_QUAT: readonly [number, number, number, number] = [0, 0, 0, 1]
const KNOWN_ATTR_CACHE = new WeakMap<PkfxEffectDef, KnownAttrIndices>()
const scratchBasePos: [number, number, number] = [0, 0, 0]
const scratchBaseQuat: [number, number, number, number] = [0, 0, 0, 1]
const scratchOriginPos: [number, number, number] = [0, 0, 0]
const scratchAuxPos: [number, number, number] = [0, 0, 0]

function makeIdentityMutableTransform(): MutablePkfxTransform {
  return { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, sx: 1, sy: 1, sz: 1 }
}

function getKnownAttrIndices(effect: PkfxEffectDef): KnownAttrIndices {
  let cached = KNOWN_ATTR_CACHE.get(effect)
  if (cached !== undefined) return cached
  const attrs = effect.attribIndexByName
  const missileIndex = attrs.get('MissileIndex') ?? -1
  const weaponState = attrs.get('WeaponState') ?? -1
  const missileFrames = attrs.get('MissileFrames') ?? -1
  const missileCurrentFrame = attrs.get('MissileCurrentFrame') ?? -1
  const missileSlowFactor = attrs.get('MissileSlowFactor') ?? -1
  const missileRange = attrs.get('MissileRange') ?? -1
  const missileRadius = attrs.get('MissileRadius') ?? -1
  const animationRate = attrs.get('AnimationRate') ?? -1
  const fade = attrs.get('Fade') ?? -1
  const monsterState = attrs.get('MonsterState') ?? -1
  const colorVariantIndex = attrs.get('ColorVariantIndex') ?? -1
  const colorDecl = colorVariantIndex >= 0 ? effect.attributes[colorVariantIndex] : undefined
  const colorVariantDefaultZero = colorDecl !== undefined && colorDecl.defaultI32[0] === 0
  const targetBone = attrs.get('TargetBone') ?? -1
  const teleported = attrs.get('Teleported') ?? -1
  const teleportPosition = attrs.get('TeleportPosition') ?? -1
  const hasOverlay = attrs.get('HasOverlay') ?? -1
  const anyPresent =
    missileIndex >= 0 ||
    weaponState >= 0 ||
    missileFrames >= 0 ||
    missileCurrentFrame >= 0 ||
    missileSlowFactor >= 0 ||
    missileRange >= 0 ||
    missileRadius >= 0 ||
    animationRate >= 0 ||
    fade >= 0 ||
    monsterState >= 0 ||
    colorVariantIndex >= 0 ||
    targetBone >= 0 ||
    teleported >= 0 ||
    teleportPosition >= 0 ||
    hasOverlay >= 0
  cached = {
    anyPresent,
    missileIndex,
    weaponState,
    missileFrames,
    missileCurrentFrame,
    missileSlowFactor,
    missileRange,
    missileRadius,
    animationRate,
    fade,
    monsterState,
    colorVariantIndex,
    colorVariantDefaultZero,
    targetBone,
    teleported,
    teleportPosition,
    hasOverlay,
  }
  KNOWN_ATTR_CACHE.set(effect, cached)
  return cached
}
const BURST_MISSILE_KEYS = new Set([
  'frostnova',
  'nova',
  'frozenorbnova',
  'chargedbolt',
  'monchargedbolt',
  'poisonnova',
  'mephistopoisonnova',
  'baalnova',
  'diabfire',
  'diabfirenova',
  'howl',
  'shout',
  'battleorders',
  'battlecommand',
  'warcry',
])

export function isD2rVfxUnitPartActive(
  binding: D2rVfxEntityBinding,
  activeParts: Readonly<Record<string, string>> | undefined,
): boolean {
  if (binding.unitPart === undefined) return true
  if (activeParts === undefined) return false
  const active = activeParts[binding.unitPart.part]
  if (typeof active !== 'string') return false
  return active.trim().toLowerCase() === binding.unitPart.variant
}

function hashString(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h | 0
}

function resolveEntityBaseQuatInto(
  ent: D2rVfxBridgeEntity,
  entry: D2rVfxCatalogEntry,
  out: [number, number, number, number],
): void {
  if (entry.doNotInheritRotation) {
    const q = entry.rotationOverride ?? IDENTITY_QUAT
    out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; out[3] = q[3]
    return
  }
  if (ent.kind === 'missile') {
    if (Math.hypot(ent.vx, ent.vy) > 1e-4) {
      d2DirectionToQuatInto(ent.dir64 ?? ent.direction, ent.vx, ent.vy, 64, out)
      return
    }
    if (ent.dir64 !== undefined) {
      d2DirectionToQuatInto(ent.dir64, 0, 0, 64, out)
      return
    }
    if (entry.rotationOverride !== undefined) {
      const q = entry.rotationOverride
      out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; out[3] = q[3]
      return
    }
    d2DirectionToQuatInto(ent.direction, ent.vx, ent.vy, 32, out)
    return
  }
  if (ent.kind === 'monster' || ent.kind === 'player') {
    d2DirectionToQuatInto(ent.dir64 ?? ent.direction, 0, 0, 64, out)
    return
  }
  const q = entry.rotationOverride ?? IDENTITY_QUAT
  out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; out[3] = q[3]
}

function applyEntityAttributes(
  inst: PkfxEffectInstance,
  ent: D2rVfxBridgeEntity,
  missileIndex: number,
  basePos: readonly [number, number, number],
  baseQuat: readonly [number, number, number, number],
  safeTotalFrames: number,
  safeCurFrame: number,
): void {
  const ka = getKnownAttrIndices(inst.effect)
  if (!ka.anyPresent) return
  if (ka.missileIndex >= 0) {
    inst.setAttrIntByIndex(ka.missileIndex, missileIndex)
  }
  if (ka.weaponState >= 0) {
    inst.setAttrIntByIndex(ka.weaponState, missileIndex)
  }
  if (ka.missileFrames >= 0) {
    inst.setAttrFloatByIndex(ka.missileFrames, safeTotalFrames)
  }
  if (ka.missileCurrentFrame >= 0) {
    inst.setAttrFloatByIndex(ka.missileCurrentFrame, safeCurFrame)
  }
  if (ka.missileSlowFactor >= 0) {
    inst.setAttrFloatByIndex(ka.missileSlowFactor, 1.0)
  }
  if (ka.missileRange >= 0) {
    // D2R's PopcornFX `MissileRange` attribute carries Missiles.txt `Range` converted to seconds
    // (`totalFrames / 25.0`), used directly as `self.invLife = 1.0 / MissileRange` by Hurricane VFX.
    let rangeSec = Math.max(0.2, safeTotalFrames / 25)
    if (ent.missileRangeSec !== undefined && Number.isFinite(ent.missileRangeSec) && ent.missileRangeSec > 0) {
      rangeSec = ent.missileRangeSec
    } else if (ent.missileRangeFt !== undefined && Number.isFinite(ent.missileRangeFt) && ent.missileRangeFt > 0) {
      rangeSec = ent.missileRangeFt
    }
    inst.setAttrFloatByIndex(ka.missileRange, rangeSec)
  }
  if (ka.missileRadius >= 0) {
    const radiusFt =
      ent.missileRadiusFt !== undefined && Number.isFinite(ent.missileRadiusFt) && ent.missileRadiusFt > 0
        ? ent.missileRadiusFt
        : 4.0
    inst.setAttrFloatByIndex(ka.missileRadius, radiusFt)
  }
  if (ka.animationRate >= 0) {
    const rate =
      ent.animationRate !== undefined && Number.isFinite(ent.animationRate) && ent.animationRate > 0
        ? ent.animationRate
        : 1.0
    inst.setAttrFloatByIndex(ka.animationRate, rate)
  }
  if (ka.fade >= 0) {
    inst.setAttrFloatByIndex(ka.fade, 1.0)
  }
  if (ka.monsterState >= 0) {
    const state =
      ent.monsterMode !== undefined
        ? ent.monsterMode | 0
        : ent.detachedOnVanish === true
          ? 0
          : 1
    inst.setAttrIntByIndex(ka.monsterState, state)
  }
  if (ka.colorVariantIndex >= 0) {
    if (ent.colorVariantIndex !== undefined) {
      inst.setAttrIntByIndex(ka.colorVariantIndex, ent.colorVariantIndex | 0)
    } else if (ka.colorVariantDefaultZero) {
      // D2R VariantTransformTables use 0=cold/uninitialized, 1=poison, 2=level0 (normal), 3..6=level1..4.
      // Preserve non-zero baked defaults (e.g. 4 on Spirit of Barbs), and map 0 -> 2 (`level0`).
      inst.setAttrIntByIndex(ka.colorVariantIndex, 2)
    }
  }
  if (ka.targetBone >= 0) {
    if (ent.targetBoneWorldX !== undefined && ent.targetBoneWorldY !== undefined) {
      worldPxToPkfxInto(
        ent.targetBoneWorldX,
        ent.targetBoneWorldY,
        ent.targetBoneAltitude ?? ent.altitude,
        scratchAuxPos,
      )
      inst.setAttrFloatByIndex(ka.targetBone, scratchAuxPos[0], scratchAuxPos[1], scratchAuxPos[2])
    } else {
      // Anchor connected bone effects (Diablo hands, Finger Mage, Foot Energy, Duriel) in world
      // space relative to the owning entity rather than letting TargetBone default to world (0,0,0).
      const qx = baseQuat[0]; const qy = baseQuat[1]; const qz = baseQuat[2]; const qw = baseQuat[3]
      const tx = 2 * (qy * 2.5 - qz * 4.5)
      const ty = 2 * (qz * 0 - qx * 2.5)
      const tz = 2 * (qx * 4.5 - qy * 0)
      inst.setAttrFloatByIndex(
        ka.targetBone,
        basePos[0] + qw * tx + (qy * tz - qz * ty),
        basePos[1] + 4.5 + qw * ty + (qz * tx - qx * tz),
        basePos[2] + 2.5 + qw * tz + (qx * ty - qy * tx),
      )
    }
  }
  if (ka.teleported >= 0) {
    inst.setAttrIntByIndex(ka.teleported, ent.teleported === true ? 1 : 0)
  }
  if (ka.teleportPosition >= 0) {
    if (ent.teleportTargetWorldX !== undefined && ent.teleportTargetWorldY !== undefined) {
      worldPxToPkfxInto(ent.teleportTargetWorldX, ent.teleportTargetWorldY, ent.altitude, scratchAuxPos)
      inst.setAttrFloatByIndex(ka.teleportPosition, scratchAuxPos[0], scratchAuxPos[1], scratchAuxPos[2])
    } else {
      inst.setAttrFloatByIndex(ka.teleportPosition, basePos[0], basePos[1], basePos[2])
    }
  }
  if (ka.hasOverlay >= 0) {
    inst.setAttrIntByIndex(ka.hasOverlay, ent.hasOverlay === false ? 0 : 1)
  }
}

const delayedBindingCache = new WeakMap<D2rVfxCatalogEntry, boolean>()

function hasDelayedBinding(entry: D2rVfxCatalogEntry): boolean {
  let cached = delayedBindingCache.get(entry)
  if (cached === undefined) {
    cached = false
    for (let i = 0; i < entry.entities.length; i += 1) {
      const d = entry.entities[i]!.delaySec
      if (d !== undefined && d > 0) {
        cached = true
        break
      }
    }
    delayedBindingCache.set(entry, cached)
  }
  return cached
}

export class D2rVfxBridge {
  private readonly tracked = new Map<string, TrackedEntity>()
  private readonly detachedSequences = new Map<string, PendingTimelineSequence>()
  private readonly bursts: BurstGroup[] = []
  private readonly newPrimaryScratch: D2rVfxBridgeEntity[] = []
  private readonly newDecorativeScratch: D2rVfxBridgeEntity[] = []
  private lastWorld: PkfxWorld | null = null
  private syncSeq = 0

  get activeDetachedSequenceCount(): number {
    return this.detachedSequences.size
  }

  /**
   * Reconcile the live scene entity list into `world`. Live entities track their
   * current transform and stop on vanish, while `detachedOnVanish` (`DT`) and
   * `delaySec > 0` bindings run inside `PendingTimelineSequence` so staged deaths
   * survive `DT -> DD` / despawn without leaking.
   */
  syncEntities(
    world: PkfxWorld,
    entities: readonly D2rVfxBridgeEntity[],
    nowMs: number,
    resolveEffect: EffectDefResolver,
    view?: PkfxViewFrame,
  ): void {
    if (this.lastWorld !== world) {
      if (this.lastWorld !== null) this.clear()
      this.lastWorld = world
    }
    this.syncSeq += 1
    const seq = this.syncSeq

    // Prune stale burst trackers
    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      if (nowMs - this.bursts[i]!.createdMs > BURST_WINDOW_MS * 2) {
        this.bursts.splice(i, 1)
      }
    }

    const newPrimary = this.newPrimaryScratch
    const newDecorative = this.newDecorativeScratch
    newPrimary.length = 0
    newDecorative.length = 0
    const hasDetached = this.detachedSequences.size > 0

    // Pass 1: update already-tracked entities and active detached timelines first.
    for (let i = 0; i < entities.length; i += 1) {
      const ent = entities[i]!
      const entry = ent.entry
      if (entry.hideVanillaOnly || entry.entities.length === 0) continue
      const tr = this.tracked.get(ent.entityKey)
      const existingSeq = hasDetached ? this.detachedSequences.get(ent.entityKey) : undefined
      if (tr === undefined && existingSeq === undefined) {
        if (ent.isDecorative === true) {
          newDecorative.push(ent)
        } else {
          newPrimary.push(ent)
        }
        continue
      }
      this.syncSingleEntity(world, ent, tr, existingSeq, seq, nowMs, resolveEffect, view)
    }

    // Stop non-detached instances whose owning entity disappeared this frame BEFORE spawning
    // new entities so freed slots are immediately reusable on the same frame.
    for (const [ek, tr] of this.tracked.entries()) {
      if (tr.lastSeenSeq === seq) continue
      if (tr.vanishGraceMs > 0 && nowMs - tr.lastSeenMs < tr.vanishGraceMs) {
        continue
      }
      for (let i = 0; i < tr.instanceKeys.length; i += 1) {
        if (tr.isAura) {
          world.softStopEffect(tr.instanceKeys[i]!)
        } else {
          world.stopEffect(tr.instanceKeys[i]!)
        }
      }
      this.tracked.delete(ek)
    }

    // Pass 2: spawn untracked entities (primary before decorative so bursts never starve real missiles).
    for (let pass = 0; pass < 2; pass += 1) {
      const list = pass === 0 ? newPrimary : newDecorative
      for (let i = 0; i < list.length; i += 1) {
        const ent = list[i]!
        const tr = this.tracked.get(ent.entityKey)
        const existingSeq = this.detachedSequences.size > 0 ? this.detachedSequences.get(ent.entityKey) : undefined
        if (
          tr === undefined &&
          existingSeq === undefined &&
          ent.detachedOnVanish !== true &&
          !world.canSpawn() &&
          !hasDelayedBinding(ent.entry)
        ) {
          continue
        }
        this.syncSingleEntity(world, ent, tr, existingSeq, seq, nowMs, resolveEffect, view)
      }
    }
    newPrimary.length = 0
    newDecorative.length = 0

    // Advance detached fire-and-forget sequences (DT & delaySec > 0)
    for (const [ek, pseq] of this.detachedSequences.entries()) {
      const elapsedSec = Math.max(0, (nowMs - pseq.startMs) * 0.001)
      const timedOut = elapsedSec >= MAX_DETACHED_TIMELINE_SEC
      const stillVisible = pseq.lastSeenSeq === seq
      let anyPendingOrAlive = false

      for (let j = 0; j < pseq.bindings.length; j += 1) {
        const pb = pseq.bindings[j]!
        if (pb.stopped) continue

        if (!pb.spawned) {
          if (timedOut) {
            pb.stopped = true
            continue
          }
          if (elapsedSec >= pb.delaySec) {
            const def = resolveEffect(pseq.pack, pb.binding.effectId)
            if (def === null) {
              anyPendingOrAlive = true
              continue
            }
            const transform = composePkfxTransform(
              pseq.basePos,
              pseq.baseQuat,
              pb.binding.transform,
              pb.binding.inheritOnlyPosition === true,
            )
            const seed = hashString(pb.instKey) ^ Math.imul(pseq.lastEntity.unitId | 0, 2654435761)
            const inst = world.spawnEffect(
              pb.instKey,
              def,
              transform,
              pb.binding.hardKillOnDestroy,
              seed,
            )
            if (inst !== null) {
              pb.spawned = true
              pb.spawnedAtSec = elapsedSec
              inst.ownerEntityKey = pseq.entityKey
              inst.ownerKind = pseq.lastEntity.kind
              inst.ownerPreDraw = pseq.lastEntity.preDraw === true
              inst.ownerGroundLayer = pseq.lastEntity.groundLayer === true
              inst.ownerIsAura = pseq.lastEntity.isAura === true
              inst.ownerIsLocalPlayer = pseq.lastEntity.ownerIsLocalPlayer === true
              inst.ownerIsDecorative = pseq.lastEntity.isDecorative === true
              applyEntityAttributes(
                inst,
                pseq.lastEntity,
                pseq.missileIndex,
                pseq.basePos,
                pseq.baseQuat,
                pseq.safeTotalFrames,
                pseq.safeCurFrame,
              )
              anyPendingOrAlive = true
            } else {
              pb.stopped = true
            }
          } else {
            anyPendingOrAlive = true
          }
        } else {
          const inst = world.getInstance(pb.instKey)
          if (inst === undefined) {
            pb.stopped = true
            continue
          }
          if (stillVisible) {
            inst.curTransform = composePkfxTransform(
              pseq.basePos,
              pseq.baseQuat,
              pb.binding.transform,
              pb.binding.inheritOnlyPosition === true,
            )
            applyEntityAttributes(
              inst,
              pseq.lastEntity,
              pseq.missileIndex,
              pseq.basePos,
              pseq.baseQuat,
              pseq.safeTotalFrames,
              pseq.safeCurFrame,
            )
          }
          const durationElapsed = pb.durationSec > 0 && elapsedSec >= pb.spawnedAtSec + pb.durationSec
          if (durationElapsed || timedOut) {
            world.stopEffect(pb.instKey)
            pb.stopped = true
          } else {
            anyPendingOrAlive = true
          }
        }
      }

      if (!anyPendingOrAlive && !stillVisible) {
        this.detachedSequences.delete(ek)
      }
    }

  }

  private syncSingleEntity(
    world: PkfxWorld,
    ent: D2rVfxBridgeEntity,
    initialTr: TrackedEntity | undefined,
    existingSeq: PendingTimelineSequence | undefined,
    seq: number,
    nowMs: number,
    resolveEffect: EffectDefResolver,
    view?: PkfxViewFrame,
  ): void {
    const entry = ent.entry
    const safeTotalFrames = ent.totalFrames > 0 ? ent.totalFrames : 25
    const safeCurFrame = Math.max(0, ent.frame)
    const curDir64 = ent.dir64 !== undefined ? ent.dir64 : Number.NEGATIVE_INFINITY

    let tr = initialTr
    let basePos: [number, number, number]
    let baseQuat: [number, number, number, number]
    let poseChanged: boolean
    let poseComputed: boolean
    if (
      tr !== undefined &&
      tr.entry === entry &&
      tr.poseValid &&
      ent.worldX === tr.lastWorldX &&
      ent.worldY === tr.lastWorldY &&
      ent.altitude === tr.lastAltitude &&
      ent.direction === tr.lastDirection &&
      curDir64 === tr.lastDir64 &&
      ent.vx === tr.lastVx &&
      ent.vy === tr.lastVy
    ) {
      poseChanged = false
      poseComputed = true
      basePos = tr.basePos
      baseQuat = tr.baseQuat
    } else {
      poseChanged = true
      if (tr !== undefined) {
        if (tr.entry !== entry) {
          tr.entry = entry
          tr.slots.length = 0
        }
        basePos = tr.basePos
        baseQuat = tr.baseQuat
        tr.lastWorldX = ent.worldX
        tr.lastWorldY = ent.worldY
        tr.lastAltitude = ent.altitude
        tr.lastDirection = ent.direction
        tr.lastDir64 = curDir64
        tr.lastVx = ent.vx
        tr.lastVy = ent.vy
        tr.poseValid = true
        worldPxToPkfxInto(ent.worldX, ent.worldY, ent.altitude, basePos)
        resolveEntityBaseQuatInto(ent, entry, baseQuat)
        poseComputed = true
      } else {
        basePos = scratchBasePos
        baseQuat = scratchBaseQuat
        poseComputed = false
      }
    }
    const ensurePose = (): void => {
      if (!poseComputed) {
        worldPxToPkfxInto(ent.worldX, ent.worldY, ent.altitude, basePos)
        resolveEntityBaseQuatInto(ent, entry, baseQuat)
        poseComputed = true
      }
    }

    let originChecked = false
    let originPos: [number, number, number] | null = null
    let missileIndex = tr !== undefined ? tr.missileIndex : -1
    const getMissileIndex = (): number => {
      if (missileIndex < 0) {
        missileIndex =
          ent.kind === 'missile'
            ? this.allocateMissileIndex(ent.key, ent.subX, ent.subY, nowMs)
            : 0
      }
      return missileIndex
    }

    let pendingDetached: PendingTimelineBinding[] | null = null
    if (existingSeq !== undefined) {
      ensurePose()
      existingSeq.basePos[0] = basePos[0]
      existingSeq.basePos[1] = basePos[1]
      existingSeq.basePos[2] = basePos[2]
      existingSeq.baseQuat[0] = baseQuat[0]
      existingSeq.baseQuat[1] = baseQuat[1]
      existingSeq.baseQuat[2] = baseQuat[2]
      existingSeq.baseQuat[3] = baseQuat[3]
      existingSeq.lastEntity = { ...ent }
      existingSeq.safeTotalFrames = safeTotalFrames
      existingSeq.safeCurFrame = safeCurFrame
      existingSeq.lastSeenSeq = seq
    }

    for (let bi = 0; bi < entry.entities.length; bi += 1) {
      const binding = entry.entities[bi]!
      if (!isD2rVfxBindingActive(entry, binding, ent.sourceSkill)) continue
      if (!isD2rVfxUnitPartActive(binding, ent.activeParts)) continue

      const delaySec = binding.delaySec !== undefined && binding.delaySec > 0 ? binding.delaySec : 0
      const durationSec =
        binding.durationSec !== undefined && binding.durationSec > 0 ? binding.durationSec : 0
      const isDetached = ent.detachedOnVanish === true || delaySec > 0

      if (isDetached) {
        if (existingSeq === undefined) {
          if (pendingDetached === null) pendingDetached = []
          pendingDetached.push({
            bi,
            binding,
            instKey: `${ent.entityKey}#${String(bi)}:${binding.effectId}`,
            delaySec,
            durationSec,
            spawned: false,
            stopped: false,
            spawnedAtSec: 0,
          })
        }
        continue
      }

      if (tr !== undefined) {
        tr.isAura = ent.isAura === true
        tr.vanishGraceMs = ent.vanishGraceMs ?? 0
        tr.lastSeenMs = nowMs
        tr.lastSeenSeq = seq
      }

      let slot = tr !== undefined ? tr.slots[bi] : undefined
      if (slot !== undefined && slot.effectId !== binding.effectId) {
        slot = undefined
      }

      let inst: PkfxEffectInstance | undefined
      let instKey: string
      if (slot !== undefined) {
        instKey = slot.instKey
        inst =
          slot.inst !== undefined && slot.inst.activeInWorld && slot.inst.effectUid === slot.instUid
            ? slot.inst
            : world.getInstance(instKey)
      } else {
        if (!world.canSpawn()) continue
        instKey = `${ent.entityKey}#${String(bi)}:${binding.effectId}`
        inst = world.getInstance(instKey)
      }

      let newlyPrimed = false
      if (inst === undefined) {
        if (!world.canSpawn()) continue
        const def = resolveEffect(entry.pack, binding.effectId)
        if (def === null) continue
        ensurePose()
        if (slot === undefined) {
          const txA = makeIdentityMutableTransform()
          slot = {
            effectId: binding.effectId,
            instKey,
            inst: undefined,
            instUid: 0,
            keyRegistered: false,
            txA,
            txB: makeIdentityMutableTransform(),
            curTx: txA,
            txValid: false,
          }
        }
        const dstTx = slot.txA
        composePkfxTransformInto(
          basePos,
          baseQuat,
          binding.transform,
          binding.inheritOnlyPosition === true,
          dstTx,
        )
        slot.curTx = dstTx
        slot.txValid = true
        if (!originChecked) {
          originChecked = true
          if (
            ent.kind === 'missile' &&
            ent.originWorldX !== undefined &&
            ent.originWorldY !== undefined
          ) {
            const odx = ent.worldX - ent.originWorldX
            const ody = ent.worldY - ent.originWorldY
            if (odx * odx + ody * ody > 16) {
              worldPxToPkfxInto(ent.originWorldX, ent.originWorldY, ent.altitude, scratchOriginPos)
              originPos = scratchOriginPos
            }
          }
        }
        const seed = hashString(instKey) ^ Math.imul(ent.unitId | 0, 2654435761)
        const initialTransform =
          originPos !== null
            ? composePkfxTransform(
                originPos,
                baseQuat,
                binding.transform,
                binding.inheritOnlyPosition === true,
              )
            : dstTx
        inst = world.spawnEffect(instKey, def, initialTransform, binding.hardKillOnDestroy, seed) ?? undefined
        if (inst === undefined) continue
        if (tr === undefined) {
          tr = {
            entry,
            instanceKeys: [],
            slots: [],
            missileIndex: getMissileIndex(),
            basePos: [basePos[0], basePos[1], basePos[2]],
            baseQuat: [baseQuat[0], baseQuat[1], baseQuat[2], baseQuat[3]],
            poseValid: true,
            lastWorldX: ent.worldX,
            lastWorldY: ent.worldY,
            lastAltitude: ent.altitude,
            lastDirection: ent.direction,
            lastDir64: curDir64,
            lastVx: ent.vx,
            lastVy: ent.vy,
            isAura: ent.isAura === true,
            vanishGraceMs: ent.vanishGraceMs ?? 0,
            lastSeenMs: nowMs,
            lastSeenSeq: seq,
          }
          basePos = tr.basePos
          baseQuat = tr.baseQuat
          this.tracked.set(ent.entityKey, tr)
        }
        tr.slots[bi] = slot
        slot.inst = inst
        slot.instUid = inst.effectUid
        if (!slot.keyRegistered) {
          if (!tr.instanceKeys.includes(instKey)) tr.instanceKeys.push(instKey)
          slot.keyRegistered = true
        }
        newlyPrimed = originPos !== null
      } else {
        if (tr === undefined) {
          ensurePose()
          tr = {
            entry,
            instanceKeys: [],
            slots: [],
            missileIndex: getMissileIndex(),
            basePos: [basePos[0], basePos[1], basePos[2]],
            baseQuat: [baseQuat[0], baseQuat[1], baseQuat[2], baseQuat[3]],
            poseValid: true,
            lastWorldX: ent.worldX,
            lastWorldY: ent.worldY,
            lastAltitude: ent.altitude,
            lastDirection: ent.direction,
            lastDir64: curDir64,
            lastVx: ent.vx,
            lastVy: ent.vy,
            isAura: ent.isAura === true,
            vanishGraceMs: ent.vanishGraceMs ?? 0,
            lastSeenMs: nowMs,
            lastSeenSeq: seq,
          }
          basePos = tr.basePos
          baseQuat = tr.baseQuat
          this.tracked.set(ent.entityKey, tr)
        }
        if (slot === undefined) {
          const txA = makeIdentityMutableTransform()
          slot = {
            effectId: binding.effectId,
            instKey,
            inst: undefined,
            instUid: 0,
            keyRegistered: false,
            txA,
            txB: makeIdentityMutableTransform(),
            curTx: txA,
            txValid: false,
          }
          tr.slots[bi] = slot
        }
        slot.inst = inst
        slot.instUid = inst.effectUid
        if (poseChanged || !slot.txValid) {
          ensurePose()
          const dstTx = inst.prevTransform === slot.txA ? slot.txB : slot.txA
          composePkfxTransformInto(
            basePos,
            baseQuat,
            binding.transform,
            binding.inheritOnlyPosition === true,
            dstTx,
          )
          slot.curTx = dstTx
          slot.txValid = true
        }
        if (inst.curTransform !== slot.curTx) {
          inst.curTransform = slot.curTx
        }
        if (!inst.running) {
          // Revive soft-stopped aura/loopWait instance cleanly without resetting from t=0
          world.reviveEffect(inst)
        }
        if (!slot.keyRegistered) {
          if (!tr.instanceKeys.includes(instKey)) tr.instanceKeys.push(instKey)
          slot.keyRegistered = true
        }
      }

      inst.ownerEntityKey = ent.entityKey
      inst.ownerKind = ent.kind
      inst.ownerPreDraw = ent.preDraw === true
      inst.ownerGroundLayer = ent.groundLayer === true
      inst.ownerIsAura = ent.isAura === true
      inst.ownerIsLocalPlayer = ent.ownerIsLocalPlayer === true
      inst.ownerIsDecorative = ent.isDecorative === true
      inst.lightsOnly = ent.lightsOnly === true

      applyEntityAttributes(
        inst,
        ent,
        tr.missileIndex,
        basePos,
        baseQuat,
        safeTotalFrames,
        safeCurFrame,
      )
      if (newlyPrimed) {
        world.primeInstanceAtOrigin(inst, slot.curTx, view)
      }
    }

    if (pendingDetached !== null && pendingDetached.length > 0 && existingSeq === undefined) {
      ensurePose()
      if (this.detachedSequences.size >= MAX_DETACHED_SEQUENCES) {
        const oldestKey = this.detachedSequences.keys().next().value
        if (oldestKey !== undefined) {
          const oldest = this.detachedSequences.get(oldestKey)
          if (oldest !== undefined) {
            for (let j = 0; j < oldest.bindings.length; j += 1) {
              const ob = oldest.bindings[j]!
              if (ob.spawned && !ob.stopped) {
                world.stopEffect(ob.instKey)
              }
            }
          }
          this.detachedSequences.delete(oldestKey)
        }
      }
      this.detachedSequences.set(ent.entityKey, {
        entityKey: ent.entityKey,
        pack: entry.pack,
        startMs: nowMs,
        missileIndex: getMissileIndex(),
        bindings: pendingDetached,
        basePos: [basePos[0], basePos[1], basePos[2]],
        baseQuat: [baseQuat[0], baseQuat[1], baseQuat[2], baseQuat[3]],
        lastEntity: { ...ent },
        safeTotalFrames,
        safeCurFrame,
        lastSeenSeq: seq,
      })
    }
  }

  private allocateMissileIndex(rawKey: string, subX: number, subY: number, nowMs: number): number {
    const norm = normalizeD2rVfxKey(rawKey)
    if (!BURST_MISSILE_KEYS.has(norm)) return 0
    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      const b = this.bursts[i]!
      if (b.normKey !== norm) continue
      if (Math.abs(nowMs - b.createdMs) > BURST_WINDOW_MS) continue
      const dx = subX - b.subX
      const dy = subY - b.subY
      if (dx * dx + dy * dy <= BURST_RADIUS_SQ) {
        const idx = b.nextIndex
        b.nextIndex += 1
        return idx
      }
    }
    this.bursts.push({ normKey: norm, subX, subY, createdMs: nowMs, nextIndex: 1 })
    return 0
  }

  convertLights(
    lights: readonly PkfxLightOutput[],
    isoOriginX: number,
    isoOriginY: number,
  ): D2rVfxBridgeLight[] {
    const out: D2rVfxBridgeLight[] = []
    for (let i = 0; i < lights.length; i += 1) {
      const l = lights[i]!
      const worldX = (l.x - l.z) * 8
      const worldY = (l.x + l.z) * 4
      const [subX, subY] = pkfxToSubTile(l.x, l.z, isoOriginX, isoOriginY)
      const radiusSubTiles = Math.min(18, Math.max(2, Math.round(l.range / PKFX_FEET_PER_SUBTILE)))
      // Scale color gently by normalized power (median sor.pvfx power ≈ 2400)
      const gain = Math.min(1.0, Math.sqrt(Math.max(0, l.power) / 2400))
      const maxC = Math.max(l.r, l.g, l.b, 1e-4)
      const norm = maxC > 1 ? 1 / maxC : 1
      const cr = Math.min(255, Math.max(0, Math.round(l.r * norm * gain * 255)))
      const cg = Math.min(255, Math.max(0, Math.round(l.g * norm * gain * 255)))
      const cb = Math.min(255, Math.max(0, Math.round(l.b * norm * gain * 255)))
      if (cr === 0 && cg === 0 && cb === 0) continue
      out.push({
        subX,
        subY,
        worldX,
        worldY,
        radiusSubTiles,
        color: [cr, cg, cb],
        power: l.power,
        linearRgb: [l.r, l.g, l.b],
        rangeFt: l.range,
        heightFt: l.y,
        ...(l.ownerEntityKey !== undefined ? { ownerEntityKey: l.ownerEntityKey } : {}),
      })
    }
    return out
  }

  clear(): void {
    this.tracked.clear()
    this.detachedSequences.clear()
    this.bursts.length = 0
    this.newPrimaryScratch.length = 0
    this.newDecorativeScratch.length = 0
    this.lastWorld = null
    this.syncSeq = 0
  }
}
