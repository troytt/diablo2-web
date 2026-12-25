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
  d2DirectionToQuat,
  pkfxToSubTile,
  worldPxToPkfx,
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
  readonly vx: number
  readonly vy: number
  readonly frame: number
  readonly totalFrames: number
  /** Lower-cased Skills.txt `skill` name of the skill that created a missile (D2R source-skill filter). */
  readonly sourceSkill?: string | undefined
  /** Active composite unit parts (`part -> variant`, e.g. `special3`/`special4`/`special5`) for `unitPart` filtering. */
  readonly activeParts?: Readonly<Record<string, string>> | undefined
  /** When true (e.g. `DT` death timelines), bindings detach on vanish / `DT -> DD` at the last known transform. */
  readonly detachedOnVanish?: boolean | undefined
  /** Optional missile total range in D2R feet (`MissileRange`). */
  readonly missileRangeFt?: number | undefined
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
}

export type EffectDefResolver = (pack: string, effectId: string) => PkfxEffectDef | null

interface TrackedEntity {
  readonly instanceKeys: string[]
  readonly missileIndex: number
  lastSeenSeq: number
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
  basePos: readonly [number, number, number]
  baseQuat: readonly [number, number, number, number]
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

function resolveEntityBaseQuat(
  ent: D2rVfxBridgeEntity,
  entry: D2rVfxCatalogEntry,
): readonly [number, number, number, number] {
  if (entry.doNotInheritRotation) {
    return entry.rotationOverride ?? IDENTITY_QUAT
  }
  if (ent.kind === 'missile') {
    if (Math.hypot(ent.vx, ent.vy) <= 1e-4 && entry.rotationOverride !== undefined) {
      return entry.rotationOverride
    }
    return d2DirectionToQuat(ent.direction, ent.vx, ent.vy, 32)
  }
  if (ent.kind === 'monster' || ent.kind === 'player') {
    return d2DirectionToQuat(ent.direction, 0, 0, 64)
  }
  return entry.rotationOverride ?? IDENTITY_QUAT
}

function rotateVecByQuat(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
): readonly [number, number, number] {
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ]
}

function applyEntityAttributes(
  inst: PkfxEffectInstance,
  ent: D2rVfxBridgeEntity,
  missileIndex: number,
  basePos: readonly [number, number, number],
  baseQuat: readonly [number, number, number, number],
  originPos: readonly [number, number, number] | null,
  safeTotalFrames: number,
  safeCurFrame: number,
): void {
  const attrs = inst.effect.attribIndexByName
  if (attrs.has('MissileIndex')) {
    inst.setAttrInt('MissileIndex', missileIndex)
  }
  if (attrs.has('WeaponState')) {
    inst.setAttrInt('WeaponState', missileIndex)
  }
  if (attrs.has('MissileFrames')) {
    inst.setAttrFloat('MissileFrames', safeTotalFrames)
  }
  if (attrs.has('MissileCurrentFrame')) {
    inst.setAttrFloat('MissileCurrentFrame', safeCurFrame)
  }
  if (attrs.has('MissileSlowFactor')) {
    inst.setAttrFloat('MissileSlowFactor', 1.0)
  }
  if (attrs.has('MissileRange')) {
    let rangeFt = 16.0
    if (ent.missileRangeFt !== undefined && Number.isFinite(ent.missileRangeFt) && ent.missileRangeFt > 0) {
      rangeFt = ent.missileRangeFt
    } else if (originPos !== null) {
      rangeFt = Math.max(4.0, Math.hypot(basePos[0] - originPos[0], basePos[2] - originPos[2]))
    } else {
      const speed = Math.hypot(ent.vx, ent.vy)
      if (speed > 1e-4) {
        rangeFt = Math.max(4.0, safeTotalFrames * speed * PKFX_FEET_PER_SUBTILE)
      }
    }
    inst.setAttrFloat('MissileRange', rangeFt)
  }
  if (attrs.has('MissileRadius')) {
    const radiusFt =
      ent.missileRadiusFt !== undefined && Number.isFinite(ent.missileRadiusFt) && ent.missileRadiusFt > 0
        ? ent.missileRadiusFt
        : 4.0
    inst.setAttrFloat('MissileRadius', radiusFt)
  }
  if (attrs.has('AnimationRate')) {
    const rate =
      ent.animationRate !== undefined && Number.isFinite(ent.animationRate) && ent.animationRate > 0
        ? ent.animationRate
        : 1.0
    inst.setAttrFloat('AnimationRate', rate)
  }
  if (attrs.has('Fade')) {
    inst.setAttrFloat('Fade', 1.0)
  }
  if (attrs.has('MonsterState')) {
    const state =
      ent.monsterMode !== undefined
        ? ent.monsterMode | 0
        : ent.detachedOnVanish === true
          ? 0
          : 1
    inst.setAttrInt('MonsterState', state)
  }
  const colorVarIdx = attrs.get('ColorVariantIndex')
  if (colorVarIdx !== undefined) {
    if (ent.colorVariantIndex !== undefined) {
      inst.setAttrInt('ColorVariantIndex', ent.colorVariantIndex | 0)
    } else if (ent.kind === 'monster') {
      // D2R monster VariantTransformTables use 0=cold, 1=poison, 2=level0 (normal), 3..6=level1..4.
      // Preserve non-zero baked defaults (e.g. 4 on Spirit of Barbs), and map 0 -> 2 (`level0`).
      const decl = inst.effect.attributes[colorVarIdx]
      if (decl !== undefined && decl.defaultI32[0] === 0) {
        inst.setAttrInt('ColorVariantIndex', 2)
      }
    }
  }
  if (attrs.has('TargetBone')) {
    if (ent.targetBoneWorldX !== undefined && ent.targetBoneWorldY !== undefined) {
      const tb = worldPxToPkfx(
        ent.targetBoneWorldX,
        ent.targetBoneWorldY,
        ent.targetBoneAltitude ?? ent.altitude,
      )
      inst.setAttrFloat('TargetBone', tb[0], tb[1], tb[2])
    } else {
      // Anchor connected bone effects (Diablo hands, Finger Mage, Foot Energy, Duriel) in world
      // space relative to the owning entity rather than letting TargetBone default to world (0,0,0).
      const off = rotateVecByQuat(baseQuat[0], baseQuat[1], baseQuat[2], baseQuat[3], 0, 4.5, 2.5)
      inst.setAttrFloat('TargetBone', basePos[0] + off[0], basePos[1] + off[1], basePos[2] + off[2])
    }
  }
  if (attrs.has('Teleported')) {
    inst.setAttrInt('Teleported', ent.teleported === true ? 1 : 0)
  }
  if (attrs.has('TeleportPosition')) {
    if (ent.teleportTargetWorldX !== undefined && ent.teleportTargetWorldY !== undefined) {
      const tp = worldPxToPkfx(ent.teleportTargetWorldX, ent.teleportTargetWorldY, ent.altitude)
      inst.setAttrFloat('TeleportPosition', tp[0], tp[1], tp[2])
    } else {
      inst.setAttrFloat('TeleportPosition', basePos[0], basePos[1], basePos[2])
    }
  }
  if (attrs.has('HasOverlay')) {
    inst.setAttrInt('HasOverlay', ent.hasOverlay === false ? 0 : 1)
  }
}

export class D2rVfxBridge {
  private readonly tracked = new Map<string, TrackedEntity>()
  private readonly detachedSequences = new Map<string, PendingTimelineSequence>()
  private readonly bursts: BurstGroup[] = []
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
    this.syncSeq += 1
    const seq = this.syncSeq

    // Prune stale burst trackers
    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      if (nowMs - this.bursts[i]!.createdMs > BURST_WINDOW_MS * 2) {
        this.bursts.splice(i, 1)
      }
    }

    for (let i = 0; i < entities.length; i += 1) {
      const ent = entities[i]!
      const entry = ent.entry
      if (entry.hideVanillaOnly || entry.entities.length === 0) continue

      const basePos = worldPxToPkfx(ent.worldX, ent.worldY, ent.altitude)
      const baseQuat = resolveEntityBaseQuat(ent, entry)
      const safeTotalFrames = ent.totalFrames > 0 ? ent.totalFrames : 25
      const safeCurFrame = Math.max(0, ent.frame)

      const hasDisplacedOrigin =
        ent.kind === 'missile' &&
        ent.originWorldX !== undefined &&
        ent.originWorldY !== undefined &&
        Math.hypot(ent.worldX - ent.originWorldX, ent.worldY - ent.originWorldY) > 4
      const originPos = hasDisplacedOrigin
        ? worldPxToPkfx(ent.originWorldX!, ent.originWorldY!, ent.altitude)
        : null

      let tr = this.tracked.get(ent.entityKey)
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
      const existingSeq = this.detachedSequences.get(ent.entityKey)
      if (existingSeq !== undefined) {
        existingSeq.basePos = basePos
        existingSeq.baseQuat = baseQuat
        existingSeq.lastEntity = ent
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
        const instKey = `${ent.entityKey}#${String(bi)}:${binding.effectId}`
        const isDetached = ent.detachedOnVanish === true || delaySec > 0

        if (isDetached) {
          if (existingSeq === undefined) {
            if (pendingDetached === null) pendingDetached = []
            pendingDetached.push({
              bi,
              binding,
              instKey,
              delaySec,
              durationSec,
              spawned: false,
              stopped: false,
              spawnedAtSec: 0,
            })
          }
          continue
        }

        if (tr === undefined) {
          tr = { instanceKeys: [], missileIndex: getMissileIndex(), lastSeenSeq: seq }
          this.tracked.set(ent.entityKey, tr)
        } else {
          tr.lastSeenSeq = seq
        }

        const transform = composePkfxTransform(
          basePos,
          baseQuat,
          binding.transform,
          binding.inheritOnlyPosition === true,
        )

        let inst = world.getInstance(instKey)
        let newlyPrimed = false
        if (inst === undefined) {
          const def = resolveEffect(entry.pack, binding.effectId)
          if (def === null) continue
          const seed = hashString(instKey) ^ Math.imul(ent.unitId | 0, 2654435761)
          const initialTransform =
            originPos !== null
              ? composePkfxTransform(
                  originPos,
                  baseQuat,
                  binding.transform,
                  binding.inheritOnlyPosition === true,
                )
              : transform
          inst = world.spawnEffect(instKey, def, initialTransform, binding.hardKillOnDestroy, seed) ?? undefined
          if (inst === undefined) continue
          if (!tr.instanceKeys.includes(instKey)) {
            tr.instanceKeys.push(instKey)
          }
          newlyPrimed = originPos !== null
        } else {
          inst.curTransform = transform
        }

        applyEntityAttributes(
          inst,
          ent,
          tr.missileIndex,
          basePos,
          baseQuat,
          originPos,
          safeTotalFrames,
          safeCurFrame,
        )
        if (newlyPrimed) {
          world.primeInstanceAtOrigin(inst, transform, view)
        }
      }

      if (pendingDetached !== null && pendingDetached.length > 0 && existingSeq === undefined) {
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
          basePos,
          baseQuat,
          lastEntity: ent,
          safeTotalFrames,
          safeCurFrame,
          lastSeenSeq: seq,
        })
      }
    }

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
              applyEntityAttributes(
                inst,
                pseq.lastEntity,
                pseq.missileIndex,
                pseq.basePos,
                pseq.baseQuat,
                null,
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
              null,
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

    // Stop non-detached instances whose owning entity disappeared this frame
    for (const [ek, tr] of this.tracked.entries()) {
      if (tr.lastSeenSeq === seq) continue
      for (let i = 0; i < tr.instanceKeys.length; i += 1) {
        world.stopEffect(tr.instanceKeys[i]!)
      }
      this.tracked.delete(ek)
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
      })
    }
    return out
  }

  clear(): void {
    this.tracked.clear()
    this.detachedSequences.clear()
    this.bursts.length = 0
    this.syncSeq = 0
  }
}
