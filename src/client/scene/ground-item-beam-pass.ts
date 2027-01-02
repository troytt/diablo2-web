/**
 * WebGL2 `SpriteRenderer` pass for Unique/Set ground-item loot beams (Issue #957).
 *
 * Lazily bakes the 4 beam variants (unique/set × normal/hovered) and 1 white hollow
 * ripple ring into a single premultiplied-alpha `320×256` RGBA8 atlas per renderer.
 * Premultiplication is required because `renderer-shaders.ts` ignores fractional
 * `texel.a` when `v_additive == 1` (`texel.a > 0.0 ? 1.0 : 0.0`) and accumulates
 * `texel.rgb * v_tint.rgb * v_tint.a` with `outColor.a = 0` inside blend group 0.
 *
 * Visual math mirrors `src/client/ui/hud-overlays/ground-item-labels.ts` 1:1 while
 * keeping this module free of value imports from `src/client/ui/` (layering DAG).
 */

import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import type { AtlasHandle, DrawOptions, SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import { resolveGroundItemLootBeamQuality } from './automap-markers.ts'

export interface SceneGroundItemBeam {
  readonly id: number
  readonly quality: 'unique' | 'set'
  readonly worldX: number
  readonly worldY: number
  readonly screenX: number
  readonly screenY: number
  readonly isHovered: boolean
}

interface MutableSceneGroundItemBeam {
  id: number
  quality: 'unique' | 'set'
  worldX: number
  worldY: number
  screenX: number
  screenY: number
  isHovered: boolean
}

interface BakedBeamSlot {
  readonly frame: AtlasFrame
  readonly anchorX: number
  readonly anchorY: number
  readonly baseHeight: number
}

interface BeamAtlasCache {
  readonly handle: AtlasHandle
}

const BEAM_ATLAS_WIDTH = 320
const BEAM_ATLAS_HEIGHT = 256
const BEAM_CELL_WIDTH = 64
const RING_CELL_X = 256
const RING_CELL_SIZE = 64
const RING_CELL_HALF = RING_CELL_SIZE / 2
const RING_BAKE_RADIUS = 24
const RING_BAKE_LINE_WIDTH = 1.8

const UNIQUE_RING_RGB: readonly [number, number, number] = Object.freeze([255 / 255, 184 / 255, 64 / 255])
const SET_RING_RGB: readonly [number, number, number] = Object.freeze([64 / 255, 255 / 255, 112 / 255])
const UNIQUE_CORE_RGB: readonly [number, number, number] = Object.freeze([255 / 255, 246 / 255, 210 / 255])
const SET_CORE_RGB: readonly [number, number, number] = Object.freeze([220 / 255, 255 / 255, 232 / 255])

function makeBeamSlot(slotIndex: number, baseHeight: number): BakedBeamSlot {
  const height = baseHeight + 24
  return Object.freeze({
    frame: Object.freeze({
      x: slotIndex * BEAM_CELL_WIDTH,
      y: 0,
      width: BEAM_CELL_WIDTH,
      height,
    }),
    anchorX: 32,
    anchorY: baseHeight + 4,
    baseHeight,
  })
}

// Slot order: 0 = unique normal, 1 = unique hovered, 2 = set normal, 3 = set hovered.
const BEAM_SLOTS: readonly [BakedBeamSlot, BakedBeamSlot, BakedBeamSlot, BakedBeamSlot] = [
  makeBeamSlot(0, 152),
  makeBeamSlot(1, 172),
  makeBeamSlot(2, 152),
  makeBeamSlot(3, 172),
]

const RING_FRAME: AtlasFrame = Object.freeze({
  x: RING_CELL_X,
  y: 0,
  width: RING_CELL_SIZE,
  height: RING_CELL_SIZE,
})

const atlasCacheByRenderer = new WeakMap<SpriteRenderer, BeamAtlasCache | null>()

const scratchBeamPool: MutableSceneGroundItemBeam[] = []
const scratchBeamTint: [number, number, number, number] = [1, 1, 1, 1]
const scratchBeamOpts: {
  atlas: AtlasHandle | undefined
  width: number
  height: number
  tint: readonly [number, number, number, number]
  readonly blendMode: 'additive'
  readonly floorFilter: true
} = {
  atlas: undefined,
  width: BEAM_CELL_WIDTH,
  height: 176,
  tint: scratchBeamTint,
  blendMode: 'additive',
  floorFilter: true,
}

const scratchRingTint: [number, number, number, number] = [1, 1, 1, 1]
const scratchRingOpts: {
  atlas: AtlasHandle | undefined
  width: number
  height: number
  tint: readonly [number, number, number, number]
  readonly blendMode: 'additive'
  readonly floorFilter: true
} = {
  atlas: undefined,
  width: RING_CELL_SIZE,
  height: RING_CELL_SIZE,
  tint: scratchRingTint,
  blendMode: 'additive',
  floorFilter: true,
}

const scratchMoteColor: [number, number, number, number] = [1, 1, 1, 1]
const ADDITIVE_SOLID_OPTS: { readonly blendMode: 'additive' } = Object.freeze({
  blendMode: 'additive',
})

/** Resolve the normalized lowercase item code for a ground-item drawable. */
export function resolveGroundItemRawCode(u: SceneUnitDrawable): string {
  return (
    u.code?.trim().toLowerCase() ||
    u.itemCode?.trim().toLowerCase() ||
    (u.token && !u.token.startsWith('ITM_') ? u.token.trim().toLowerCase() : '') ||
    BAKED_UI_MANIFEST.itemClassIdToCode[u.unitKind === 'item' ? u.classId : -1] ||
    ''
  )
}

/**
 * Collect landed, viewport-visible Unique/Set ground items into `out` without
 * allocating per-item objects once warmed. Callers must not alias `out` across frames.
 */
export function collectGroundItemBeams(
  units: readonly SceneUnitDrawable[],
  camX: number,
  camY: number,
  vpW: number,
  vpH: number,
  bothSidePanelsOpen: boolean,
  externalHoveredId: number | undefined,
  out: SceneGroundItemBeam[],
): readonly SceneGroundItemBeam[] {
  const halfW = vpW / 2
  const halfH = vpH / 2
  let count = 0
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!
    if (u.unitKind !== 'item' || u.mode === 5) continue
    const screenX = Math.round(u.worldX - camX + halfW)
    const screenY = Math.round(u.worldY - camY + halfH)
    if (screenX < -60 || screenX > vpW + 60 || screenY < -20 || screenY > vpH + 160) {
      continue
    }
    const rawCode = resolveGroundItemRawCode(u)
    const quality = resolveGroundItemLootBeamQuality(u, rawCode)
    if (quality === null) continue
    const isHovered =
      !bothSidePanelsOpen &&
      (u.isHovered || (externalHoveredId !== undefined && u.unitId === externalHoveredId))
    let entry = scratchBeamPool[count]
    if (entry === undefined) {
      entry = { id: u.unitId, quality, worldX: u.worldX, worldY: u.worldY, screenX, screenY, isHovered }
      scratchBeamPool[count] = entry
    } else {
      entry.id = u.unitId
      entry.quality = quality
      entry.worldX = u.worldX
      entry.worldY = u.worldY
      entry.screenX = screenX
      entry.screenY = screenY
      entry.isHovered = isHovered
    }
    out[count] = entry
    count += 1
  }
  out.length = count
  return out
}

function paintBeamVariant(
  bctx: CanvasRenderingContext2D,
  slot: BakedBeamSlot,
  isUnique: boolean,
  isHovered: boolean,
): void {
  const xOff = slot.frame.x
  const anchorX = xOff + slot.anchorX
  const anchorY = slot.anchorY
  const baseHeight = slot.baseHeight
  const outerRgb = isUnique ? '255, 138, 24' : '0, 216, 64'
  const midRgb = isUnique ? '255, 196, 84' : '96, 255, 136'
  const coreRgb = isUnique ? '255, 246, 210' : '220, 255, 232'
  const hoverBoost = isHovered ? 1.18 : 1.0

  bctx.save()
  if (typeof bctx.beginPath === 'function' && typeof bctx.rect === 'function' && typeof bctx.clip === 'function') {
    bctx.beginPath()
    bctx.rect(xOff, 0, slot.frame.width, slot.frame.height)
    bctx.clip()
  }
  try {
    bctx.globalCompositeOperation = 'lighter'
  } catch {
    // ignore
  }

  // 1. 2:1 isometric hollow ground halo at nominal radius 28.
  bctx.save()
  bctx.translate(anchorX, anchorY - 3)
  bctx.scale(1, 0.5)
  const radGrad = bctx.createRadialGradient(0, 0, 1, 0, 0, 28)
  radGrad.addColorStop(0, `rgba(${coreRgb}, 0)`)
  radGrad.addColorStop(0.42, `rgba(${midRgb}, 0.04)`)
  radGrad.addColorStop(0.68, `rgba(${midRgb}, ${(0.28 * hoverBoost).toFixed(3)})`)
  radGrad.addColorStop(1, `rgba(${outerRgb}, 0)`)
  bctx.fillStyle = radGrad
  bctx.beginPath()
  bctx.arc(0, 0, 28, 0, Math.PI * 2)
  bctx.fill()
  bctx.restore()

  // 2. Vertical skyward multi-layered light pillar (outer 22px, mid 8px, core 2px starting 12px above anchor).
  const topY = anchorY - baseHeight
  const gOuter = bctx.createLinearGradient(anchorX, anchorY, anchorX, topY)
  gOuter.addColorStop(0, `rgba(${outerRgb}, 0.04)`)
  gOuter.addColorStop(0.12, `rgba(${outerRgb}, ${(0.24 * hoverBoost).toFixed(3)})`)
  gOuter.addColorStop(0.5, `rgba(${outerRgb}, ${(0.12 * hoverBoost).toFixed(3)})`)
  gOuter.addColorStop(1, `rgba(${outerRgb}, 0)`)
  bctx.fillStyle = gOuter
  bctx.fillRect(anchorX - 11, topY, 22, baseHeight)

  const gMid = bctx.createLinearGradient(anchorX, anchorY, anchorX, topY)
  gMid.addColorStop(0, `rgba(${midRgb}, 0.03)`)
  gMid.addColorStop(0.12, `rgba(${midRgb}, ${(0.34 * hoverBoost).toFixed(3)})`)
  gMid.addColorStop(0.55, `rgba(${midRgb}, ${(0.18 * hoverBoost).toFixed(3)})`)
  gMid.addColorStop(1, `rgba(${midRgb}, 0)`)
  bctx.fillStyle = gMid
  bctx.fillRect(anchorX - 4, topY, 8, baseHeight)

  const coreBaseY = anchorY - 12
  const coreHeight = Math.max(16, Math.round(baseHeight * 0.88) - 12)
  const coreTopY = coreBaseY - coreHeight
  const gCore = bctx.createLinearGradient(anchorX, coreBaseY, anchorX, coreTopY)
  gCore.addColorStop(0, `rgba(${coreRgb}, 0)`)
  gCore.addColorStop(0.08, `rgba(${coreRgb}, ${(0.48 * hoverBoost).toFixed(3)})`)
  gCore.addColorStop(0.65, `rgba(${coreRgb}, ${(0.24 * hoverBoost).toFixed(3)})`)
  gCore.addColorStop(1, `rgba(${coreRgb}, 0)`)
  bctx.fillStyle = gCore
  bctx.fillRect(anchorX - 1, coreTopY, 2, coreHeight)
  bctx.restore()
}

function getOrCreateBeamAtlas(renderer: SpriteRenderer): BeamAtlasCache | null {
  const cached = atlasCacheByRenderer.get(renderer)
  if (cached !== undefined) return cached

  const canvas = document.createElement('canvas')
  if (!canvas) {
    atlasCacheByRenderer.set(renderer, null)
    return null
  }
  canvas.width = BEAM_ATLAS_WIDTH
  canvas.height = BEAM_ATLAS_HEIGHT
  const bctx = canvas.getContext('2d')
  if (
    !bctx ||
    typeof bctx.getImageData !== 'function' ||
    typeof bctx.createLinearGradient !== 'function' ||
    typeof bctx.createRadialGradient !== 'function' ||
    typeof bctx.arc !== 'function' ||
    typeof bctx.stroke !== 'function'
  ) {
    atlasCacheByRenderer.set(renderer, null)
    return null
  }

  paintBeamVariant(bctx, BEAM_SLOTS[0], true, false)
  paintBeamVariant(bctx, BEAM_SLOTS[1], true, true)
  paintBeamVariant(bctx, BEAM_SLOTS[2], false, false)
  paintBeamVariant(bctx, BEAM_SLOTS[3], false, true)

  // Hollow white circle ring (tinted per beam quality and squashed 2:1 at draw time).
  bctx.save()
  bctx.strokeStyle = 'rgba(255, 255, 255, 1)'
  bctx.lineWidth = RING_BAKE_LINE_WIDTH
  bctx.beginPath()
  bctx.arc(RING_CELL_X + RING_CELL_HALF, RING_CELL_HALF, RING_BAKE_RADIUS, 0, Math.PI * 2)
  bctx.stroke()
  bctx.restore()

  const imgData = bctx.getImageData(0, 0, BEAM_ATLAS_WIDTH, BEAM_ATLAS_HEIGHT)
  const pixels = imgData.data
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3]!
    if (a === 0) {
      pixels[i] = 0
      pixels[i + 1] = 0
      pixels[i + 2] = 0
    } else if (a < 255) {
      pixels[i] = Math.round((pixels[i]! * a) / 255)
      pixels[i + 1] = Math.round((pixels[i + 1]! * a) / 255)
      pixels[i + 2] = Math.round((pixels[i + 2]! * a) / 255)
    }
  }

  const handle = renderer.addAtlas({ pixels, width: BEAM_ATLAS_WIDTH, height: BEAM_ATLAS_HEIGHT })
  if (!handle) {
    atlasCacheByRenderer.set(renderer, null)
    return null
  }
  const entry: BeamAtlasCache = { handle }
  atlasCacheByRenderer.set(renderer, entry)
  return entry
}

/**
 * Draw collected Unique/Set loot beams in world space via `SpriteRenderer`.
 * Returns `true` when rendered by WebGL2, or `false` so callers fall back to inline Canvas2D.
 */
export function renderSceneGroundItemBeams(
  renderer: SpriteRenderer | null,
  beams: readonly SceneGroundItemBeam[],
  nowMs: number,
): boolean {
  if (
    beams.length === 0 ||
    renderer === null ||
    renderer.isDisposed === true ||
    typeof renderer.addAtlas !== 'function' ||
    typeof renderer.draw !== 'function' ||
    typeof renderer.drawSolid !== 'function' ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function'
  ) {
    return false
  }
  const atlas = getOrCreateBeamAtlas(renderer)
  if (atlas === null) return false

  const safeNow = Math.max(0, nowMs)
  const handle = atlas.handle
  scratchBeamOpts.atlas = handle
  scratchRingOpts.atlas = handle

  for (let i = 0; i < beams.length; i += 1) {
    const beam = beams[i]!
    const bx = Math.round(beam.worldX)
    const by = Math.round(beam.worldY)
    const isUnique = beam.quality === 'unique'
    const isHovered = beam.isHovered
    const slot = BEAM_SLOTS[(isUnique ? 0 : 2) + (isHovered ? 1 : 0)]!

    const phase = ((beam.id * 2654435761) >>> 0) % 1000
    const t = (safeNow + phase) * 0.0035
    const pulse = 0.88 + 0.12 * Math.sin(t)
    const hoverBoost = isHovered ? 1.18 : 1.0
    const heightScale = 0.96 + 0.04 * Math.sin(t * 0.8)
    const beamHeight = Math.round(slot.baseHeight * heightScale)

    // 1. Halo + multi-layered skyward light pillar.
    const dstH = Math.round(slot.frame.height * heightScale)
    const dstAnchorY = Math.round(slot.anchorY * heightScale)
    scratchBeamTint[3] = pulse
    scratchBeamOpts.width = slot.frame.width
    scratchBeamOpts.height = dstH
    renderer.draw(slot.frame, bx - slot.anchorX, by - dstAnchorY, scratchBeamOpts as DrawOptions)

    // 2. 1800 ms expanding 2:1 isometric ripple ring.
    const ringProgress = ((safeNow + phase) % 1800) / 1800
    const ringAlpha = Math.min(1, (1 - ringProgress) * 0.42 * hoverBoost)
    if (ringAlpha > 0.001) {
      const ringRadiusX = 12 + ringProgress * 18
      const dstHalfW = ringRadiusX * (RING_CELL_HALF / RING_BAKE_RADIUS)
      const dstHalfH = dstHalfW * 0.5
      const ringRgb = isUnique ? UNIQUE_RING_RGB : SET_RING_RGB
      scratchRingTint[0] = ringRgb[0]
      scratchRingTint[1] = ringRgb[1]
      scratchRingTint[2] = ringRgb[2]
      scratchRingTint[3] = ringAlpha
      scratchRingOpts.width = dstHalfW * 2
      scratchRingOpts.height = dstHalfH * 2
      renderer.draw(RING_FRAME, bx - dstHalfW, by - 3 - dstHalfH, scratchRingOpts as DrawOptions)
    }

    // 3. Four rising light motes starting above the ground item sprite.
    const coreRgb = isUnique ? UNIQUE_CORE_RGB : SET_CORE_RGB
    scratchMoteColor[0] = coreRgb[0]
    scratchMoteColor[1] = coreRgb[1]
    scratchMoteColor[2] = coreRgb[2]
    for (let m = 0; m < 4; m += 1) {
      const motePeriod = 1500 + m * 230
      const motePhase = ((safeNow + phase + m * 410) % motePeriod) / motePeriod
      const moteY = Math.round(by - 16 - motePhase * (beamHeight * 0.76))
      const moteDriftX = Math.round(Math.sin(t * 1.4 + m * 1.9) * 3.5)
      scratchMoteColor[3] = Math.min(1, Math.sin(motePhase * Math.PI) * 0.55 * hoverBoost)
      renderer.drawSolid(bx + moteDriftX - 1, moteY - 1, 2, 3, scratchMoteColor, ADDITIVE_SOLID_OPTS)
    }
  }
  return true
}
