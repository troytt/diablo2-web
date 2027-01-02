import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { MONSTER_ART_MAP } from '../../common/units/monster-mapping.ts'
import { getTownNpcDescriptorByHcIdx } from '../../common/units/npc-table.ts'
import {
  resolveMorphMonsterClassId113c,
  resolveUnitStateTransformFromStates113c,
  type UnitStatesLike113c,
} from '../../common/units/unit-transform-mode-113c.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import type { LoadedMonsterArt } from '../render/monster-art.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'

export function resolveOnlineMonsterArt(
  unit: SceneUnitDrawable,
  monsterArtMap: ReadonlyMap<string, LoadedMonsterArt> | undefined,
): LoadedMonsterArt | undefined {
  if (!monsterArtMap || monsterArtMap.size === 0) return undefined
  const rawToken = unit.token.trim().toLowerCase()
  const direct =
    monsterArtMap.get(rawToken) ??
    (rawToken ? monsterArtMap.get(`token:${rawToken}`) : undefined)
  if (direct) return direct

  const byHcIdxKey = monsterArtMap.get(`hcidx:${unit.classId}`)
  if (byHcIdxKey) return byHcIdxKey

  const townDesc = getTownNpcDescriptorByHcIdx(unit.classId)
  if (townDesc) {
    const npcKey = townDesc.npcTxtKey.toLowerCase()
    const byNpc = monsterArtMap.get(npcKey) ?? monsterArtMap.get(townDesc.displayName.toLowerCase())
    if (byNpc) return byNpc
    const spec = MONSTER_ART_MAP[npcKey]
    if (spec) {
      const byToken = monsterArtMap.get(`token:${spec.token.toLowerCase()}`)
      if (byToken) return byToken
    }
  }

  return undefined
}

/**
 * D2Client.dll 1.13c @ 0x6fb1aa30 / 0x6fb1ba90 -> D2gfx.#10011 (0x6fa8afd0, vtable +0x90) ->
 * D2Gdi 0x6f876360 -> D2CMP.#10072 (0x6fe22480):
 * Foot-pivoted isometric ground shadow projection:
 * - `offsetY = (drawY + height) - unitWorldY` (DC6/DCC frame bottom offset relative to ground foot)
 * - `halfOffY = Math.trunc(offsetY / 2)` (`cdq; sub eax, edx; sar eax, 1` @ `0x6fe224f8..0x6fe224fb`)
 * - `blX = drawX + halfOffY`, `bottomY = unitWorldY + halfOffY` (`0x6fe224fd..0x6fe2250b`)
 * - `shadowHeight = height >>> 1` (`shr esi, 1` @ `0x6fe2251a`), `shearX = -shadowHeight`.
 * When `unitWorldY` is omitted, defaults to `offsetY = 0` (`bottomY = drawY + height`, `blX = drawX`).
 */
export const SHADOW_TINT: readonly [number, number, number, number] = [0, 0, 0, 0.5]

const scratchShadowOpts: {
  atlas: AtlasHandle | undefined
  readonly tint: readonly [number, number, number, number]
  readonly blendMode: 'normal'
  readonly elevationY: 0
} = { atlas: undefined, tint: SHADOW_TINT, blendMode: 'normal', elevationY: 0 }

export function computeUnitShadowQuad(
  drawX: number,
  drawY: number,
  width: number,
  height: number,
  unitWorldY?: number,
): {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly x3: number
  readonly y3: number
  readonly tlX: number
  readonly tlY: number
  readonly trX: number
  readonly trY: number
  readonly blX: number
  readonly blY: number
  readonly brX: number
  readonly brY: number
} {
  const offsetY = unitWorldY !== undefined ? drawY + height - unitWorldY : 0
  const halfOffY = Math.trunc(offsetY / 2)
  const bottomY = unitWorldY !== undefined ? unitWorldY + halfOffY : drawY + height
  const shadowHeight = Math.max(0, Math.floor(height)) >>> 1
  const topY = bottomY - shadowHeight
  const shearX = -shadowHeight
  const blX = drawX + halfOffY
  const brX = blX + width
  const tlX = blX + shearX
  const trX = brX + shearX
  return {
    x0: tlX,
    y0: topY,
    x1: trX,
    y1: topY,
    x2: blX,
    y2: bottomY,
    x3: brX,
    y3: bottomY,
    tlX,
    tlY: topY,
    trX,
    trY: topY,
    blX,
    blY: bottomY,
    brX,
    brY: bottomY,
  }
}

export function drawUnitPerspectiveShadow(
  renderer: SpriteRenderer,
  frame: AtlasFrame,
  drawX: number,
  drawY: number,
  atlas?: AtlasHandle,
  overrideWidth?: number,
  overrideHeight?: number,
  unitWorldY?: number,
  altitude = 0,
  trajOffsetX = 0,
  trajOffsetY = 0,
): void {
  if (typeof renderer.drawQuad !== 'function') return
  const w = overrideWidth ?? frame.width
  const h = overrideHeight ?? frame.height
  if (w <= 0 || h <= 0 || (frame.width <= 1 && frame.height <= 1)) return
  // D2Client.dll 0x6FB1BBE0..0x6FB1BC06: in 2D ortho mode, airborne altitude (`screenZ = -altitude`)
  // shifts BOTH shadow X and Y by `trunc(screenZ / 2)` plus any 3D trajectory isometric offset.
  const safeAltitude = Number.isFinite(altitude) ? altitude : 0
  const safeTrajX = Number.isFinite(trajOffsetX) ? trajOffsetX : 0
  const safeTrajY = Number.isFinite(trajOffsetY) ? trajOffsetY : 0
  const halfScreenZ = safeAltitude !== 0 ? Math.trunc(-safeAltitude / 2) : 0
  const shiftX = halfScreenZ + safeTrajX
  const shiftY = halfScreenZ + safeTrajY
  const sx = drawX + shiftX
  const sy = drawY + shiftY
  const offsetY = unitWorldY !== undefined ? sy + h - (unitWorldY + shiftY) : 0
  const halfOffY = Math.trunc(offsetY / 2)
  const bottomY = unitWorldY !== undefined ? unitWorldY + shiftY + halfOffY : sy + h
  const shadowHeight = Math.max(0, Math.floor(h)) >>> 1
  const topY = bottomY - shadowHeight
  const blX = sx + halfOffY
  const brX = blX + w
  const tlX = blX - shadowHeight
  const trX = brX - shadowHeight
  scratchShadowOpts.atlas = atlas
  renderer.drawQuad(frame, tlX, topY, trX, topY, blX, bottomY, brX, bottomY, scratchShadowOpts)
}

export const STATE_INVIS_113C = 146

export function unitHasState113c(unit: SceneUnitDrawable, stateId: number): boolean {
  if (stateId === STATE_INVIS_113C && unit.hasInvisState === true) return true
  const raw = unit as unknown as {
    readonly states?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
    readonly activeStates?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
  }
  const iter = unit.states ?? raw.activeStates
  if (!iter) return false
  if (Array.isArray(iter)) {
    for (let i = 0; i < iter.length; i += 1) {
      if (iter[i] === stateId) return true
    }
    return false
  }
  if (typeof (iter as ReadonlySet<number>).has === 'function') {
    const setLike = iter as ReadonlySet<number>
    return setLike.size !== 0 && setLike.has(stateId)
  }
  for (const s of iter) {
    if (s === stateId) return true
  }
  return false
}

/**
 * 1.13c `D2Client.dll` unit shadow gating (`0x6FB1AA30` / `0x6FB1BA90`, #1722):
 * - `0x6FB1AA3A..0x6FB1AA5D` / `0x6FB1BAA5..0x6FB1BAC8` return without drawing when
 *   `unit+0xC4 & 0x20` is set or `D2Common.#10494(unit, 0x92)` (`STATE_INVIS = 146`) is non-zero.
 * - `0x6FB1AA89..0x6FB1AAA7` resolves state transforms (`D2Common.#10350`) prior to gating.
 * - `UNIT_MONSTER`: gates on `MonStats2.SHADOW` (bit 14); disguised player-model summons (`356/357/417/418`)
 *   cast player shadows while alive.
 * - `UNIT_OBJECT` (`0x6FB1AAF1..0x6FB1AB08`): requires `Objects.txt Draw (+0x150) != 0` and
 *   per-mode `BlocksLight[mode] (+0x118) != 0`.
 */
export function shouldDrawUnitShadow113c(unit: SceneUnitDrawable): boolean {
  if (unit.isCorpse || Boolean((unit as { dead?: boolean }).dead)) return false
  if (typeof unit.flags === 'number' && (unit.flags & 0x20) !== 0) return false
  if (unitHasState113c(unit, STATE_INVIS_113C)) return false
  const unitStates = unit.states ?? (unit as { readonly activeStates?: UnitStatesLike113c }).activeStates
  if (unit.unitKind === 'player') {
    if (unit.mode === 0 || unit.mode === 17) return false
    const tx = resolveUnitStateTransformFromStates113c(unitStates)
    const morphClassId =
      tx !== undefined && tx.gfxType === 1
        ? tx.gfxClass
        : resolveMorphMonsterClassId113c(unit.token)
    if (morphClassId !== undefined) {
      return hasMonStats2Flag(morphClassId, MONSTATS2_FLAGINDEX.SHADOW)
    }
    return true
  }
  if (unit.unitKind === 'monster') {
    if (unit.mode === 0 || unit.mode === 12) return false
    const tx = resolveUnitStateTransformFromStates113c(unitStates)
    if (tx !== undefined && tx.gfxType === 2) return true
    return hasMonStats2Flag(tx !== undefined ? tx.gfxClass : unit.classId, MONSTATS2_FLAGINDEX.SHADOW)
  }
  if (unit.unitKind === 'object') {
    const rec = OBJECTS_TXT_113C[unit.classId]
    if (!rec || rec.draw === 0) return false
    const modeIdx = Math.max(0, Math.min(7, Math.floor(unit.mode || 0)))
    return (rec.blocksLight[modeIdx] ?? 0) !== 0
  }
  if (unit.unitKind === 'item') {
    return unit.mode === 3 || unit.mode === 5
  }
  return false
}
