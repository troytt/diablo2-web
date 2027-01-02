/**
 * Degenerate-stitched ribbon triangle-strip staged ring-VBO batching for {@link D2rVfxRenderer}.
 */
import type { PkfxRendererDecl, PkfxRenderParticle } from '../../../common/d2r-vfx/pkfx-types.ts'
import { bindMaterialTextures } from './vfx-asset-cache.ts'
import {
  CAM_FWD_X,
  CAM_FWD_Y,
  CAM_FWD_Z,
  CAM_SIDE_X,
  CAM_SIDE_Y,
  CAM_SIDE_Z,
} from './vfx-camera.ts'
import {
  INITIAL_RIBBON_VERTS,
  RIBBON_FLOATS_PER_VERT,
  RIBBON_VBO_RING_VERTS,
  applyBlendState,
  bindArrayBufferCached,
  bindVaoCached,
  computeExposure,
  setCullState,
  uploadMaterialUniforms,
  useProgramCached,
} from './vfx-gl-state.ts'
import type { D2rVfxRendererContext, DrawItem, RibbonPackResult } from './vfx-renderer-context.ts'

const RIBBON_VBO_MAX_RING_VERTS = 65536

/** Phase 1: pack degenerate-stitched ribbon chains into `ctx.ribbonData` at `dstVertOffset` (0 GL calls). */
export function packRibbonBatch(
  ctx: D2rVfxRendererContext,
  items: readonly DrawItem[],
  start: number,
  end: number,
  dstVertOffset: number,
  out: RibbonPackResult,
  stride = 1,
): void {
  const effStride = stride > 1 ? stride | 0 : 1
  const minDecimateLen = effStride > 1 ? effStride * 2 + 2 : Number.POSITIVE_INFINITY
  let batchVerts = 0
  let chainCount = 0
  for (let bi = start; bi < end; bi += 1) {
    const it = items[bi]!
    const len = it.ribbonEnd - it.ribbonStart
    if (len < 2) continue
    const s = len >= minDecimateLen ? effStride : 1
    const sampleCount = s === 1 ? len : Math.floor((len - 2) / s) + 2
    if (chainCount > 0) batchVerts += 2
    batchVerts += sampleCount * 2
    chainCount += 1
  }
  if (chainCount === 0) {
    out.verts = 0
    out.chains = 0
    return
  }

  const totalVerts = dstVertOffset + batchVerts
  const neededFloats = totalVerts * RIBBON_FLOATS_PER_VERT
  if (neededFloats > ctx.ribbonData.length) {
    let next = ctx.ribbonCapVerts || INITIAL_RIBBON_VERTS
    while (next < totalVerts) next *= 2
    const grown = new Float32Array(next * RIBBON_FLOATS_PER_VERT)
    if (dstVertOffset > 0) {
      grown.set(ctx.ribbonData.subarray(0, dstVertOffset * RIBBON_FLOATS_PER_VERT))
    }
    ctx.ribbonData = grown
    ctx.ribbonCapVerts = next
  }

  const data = ctx.ribbonData
  let writeVert = dstVertOffset
  let writtenChains = 0

  for (let bi = start; bi < end; bi += 1) {
    const it = items[bi]!
    const verts = it.ribbonVerts!
    const ir = it.renderer!
    const mode = ir.props.billboardingMode
    const hasCustomU = ir.props.hasCustomTextureU
    const sIdx = it.ribbonStart
    const eIdx = it.ribbonEnd
    const len = eIdx - sIdx
    if (len < 2) continue
    const step = len >= minDecimateLen ? effStride : 1
    // Skip completely invisible zero-width chains under heavy load.
    let anyVisible = false
    for (let check = 0; check < len; check += step) {
      const cp = verts[sIdx + check]!
      if (cp.size > 0.002 && cp.a * cp.fade > 1e-4) {
        anyVisible = true
        break
      }
    }
    if (!anyVisible) {
      const lastP = verts[eIdx - 1]!
      if (lastP.size <= 0.002 || lastP.a * lastP.fade <= 1e-4) continue
    }
    if (writtenChains > 0) {
      const prevOff = (writeVert - 1) * RIBBON_FLOATS_PER_VERT
      const degOff = writeVert * RIBBON_FLOATS_PER_VERT
      data.copyWithin(degOff, prevOff, prevOff + RIBBON_FLOATS_PER_VERT)
      writeVert += 2
    }
    const chainFirstVert = writeVert
    const invN = 1 / (len - 1)
    const chainFirst = verts[sIdx]!
    const blUv0 = chainFirst.blendUv0
    const blUv1 = chainFirst.blendUv1
    const blUv2 = chainFirst.blendUv2
    const blUv3 = chainFirst.blendUv3

    let lastTx = 1
    let lastTy = 0
    let lastTz = 0
    let hasValidTangent = false
    let forwardProbe = sIdx + 1
    const lastIdx = len - 1
    let prevLocal = 0
    let curLocal = 0

    for (;;) {
      const nextLocal = curLocal === lastIdx ? lastIdx : Math.min(lastIdx, curLocal + step)
      const cur = verts[sIdx + curLocal]!
      const prev = verts[sIdx + prevLocal]!
      const next = verts[sIdx + nextLocal]!
      let tx = next.x - prev.x
      let ty = next.y - prev.y
      let tz = next.z - prev.z
      let tlSq = tx * tx + ty * ty + tz * tz
      if (tlSq <= 1e-10 && !hasValidTangent) {
        if (forwardProbe <= sIdx + curLocal) forwardProbe = sIdx + curLocal + 1
        while (forwardProbe < eIdx) {
          const cand = verts[forwardProbe]!
          const fx = cand.x - cur.x
          const fy = cand.y - cur.y
          const fz = cand.z - cur.z
          const flSq = fx * fx + fy * fy + fz * fz
          if (flSq > 1e-10) {
            tx = fx; ty = fy; tz = fz; tlSq = flSq
            break
          }
          forwardProbe += 1
        }
      }
      if (tlSq > 1e-10) {
        const invTl = 1 / Math.sqrt(tlSq)
        tx *= invTl; ty *= invTl; tz *= invTl
        lastTx = tx; lastTy = ty; lastTz = tz
        hasValidTangent = true
      } else {
        tx = lastTx; ty = lastTy; tz = lastTz
      }

      let sx: number; let sy: number; let sz: number
      if (mode === 1) {
        const alSq = cur.axisX * cur.axisX + cur.axisY * cur.axisY + cur.axisZ * cur.axisZ
        const invAl = alSq > 1e-10 ? 1 / Math.sqrt(alSq) : 1e5
        sx = cur.axisX * invAl; sy = cur.axisY * invAl; sz = cur.axisZ * invAl
      } else if (mode === 2) {
        sx = cur.axisY * tz - cur.axisZ * ty
        sy = cur.axisZ * tx - cur.axisX * tz
        sz = cur.axisX * ty - cur.axisY * tx
        const slSq = sx * sx + sy * sy + sz * sz
        const invSl = slSq > 1e-10 ? 1 / Math.sqrt(slSq) : 1e5
        sx *= invSl; sy *= invSl; sz *= invSl
      } else {
        sx = CAM_FWD_Y * tz - CAM_FWD_Z * ty
        sy = CAM_FWD_Z * tx - CAM_FWD_X * tz
        sz = CAM_FWD_X * ty - CAM_FWD_Y * tx
        const slSq = sx * sx + sy * sy + sz * sz
        if (slSq > 1e-10) {
          const invSl = 1 / Math.sqrt(slSq)
          sx *= invSl; sy *= invSl; sz *= invSl
        } else {
          sx = CAM_SIDE_X; sy = CAM_SIDE_Y; sz = CAM_SIDE_Z
        }
      }

      const halfW = cur.size > 0.002 ? Math.max(cur.size, Math.min(0.18, cur.size * 6 + 0.05)) : 0
      const u = hasCustomU ? cur.customTexU : curLocal * invN
      const alpha = Math.max(0, Math.min(1, cur.a * cur.fade))
      const exp = computeExposure(cur)

      const o0 = writeVert * RIBBON_FLOATS_PER_VERT
      const dx = sx * halfW
      const dy = sy * halfW
      const dz = sz * halfW
      data[o0] = cur.x - dx
      data[o0 + 1] = cur.y - dy
      data[o0 + 2] = cur.z - dz
      data[o0 + 3] = u
      data[o0 + 4] = 0
      data[o0 + 5] = cur.r
      data[o0 + 6] = cur.g
      data[o0 + 7] = cur.b
      data[o0 + 8] = alpha
      data[o0 + 9] = exp
      data[o0 + 10] = cur.gradCursorX
      data[o0 + 11] = cur.gradCursorY
      data[o0 + 12] = cur.alphaCursorX
      data[o0 + 13] = cur.alphaCursorY
      data[o0 + 14] = cur.blendDistortIntensity
      data[o0 + 15] = cur.maskDistortIntensity
      data[o0 + 16] = blUv0
      data[o0 + 17] = blUv1
      data[o0 + 18] = blUv2
      data[o0 + 19] = blUv3

      const o1 = o0 + RIBBON_FLOATS_PER_VERT
      data[o1] = cur.x + dx
      data[o1 + 1] = cur.y + dy
      data[o1 + 2] = cur.z + dz
      data[o1 + 3] = u
      data[o1 + 4] = 1
      data[o1 + 5] = cur.r
      data[o1 + 6] = cur.g
      data[o1 + 7] = cur.b
      data[o1 + 8] = alpha
      data[o1 + 9] = exp
      data[o1 + 10] = cur.gradCursorX
      data[o1 + 11] = cur.gradCursorY
      data[o1 + 12] = cur.alphaCursorX
      data[o1 + 13] = cur.alphaCursorY
      data[o1 + 14] = cur.blendDistortIntensity
      data[o1 + 15] = cur.maskDistortIntensity
      data[o1 + 16] = blUv0
      data[o1 + 17] = blUv1
      data[o1 + 18] = blUv2
      data[o1 + 19] = blUv3
      writeVert += 2

      if (curLocal === lastIdx) break
      prevLocal = curLocal
      curLocal = nextLocal
    }

    if (writtenChains > 0) {
      const firstOff = chainFirstVert * RIBBON_FLOATS_PER_VERT
      const degOff = (chainFirstVert - 1) * RIBBON_FLOATS_PER_VERT
      data.copyWithin(degOff, firstOff, firstOff + RIBBON_FLOATS_PER_VERT)
    }
    writtenChains += 1
  }

  out.verts = writeVert - dstVertOffset
  out.chains = writtenChains
}

/** Phase 2: upload all ribbon vertices packed for the pass in a single `bufferSubData`, returning ring base vert. */
export function uploadRibbonStaging(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  totalVerts: number,
): number {
  if (totalVerts <= 0 || !ctx.ribbonVbo) return 0
  const stride = RIBBON_FLOATS_PER_VERT * 4
  bindArrayBufferCached(ctx, gl, ctx.ribbonVbo)
  const targetCap = Math.max(totalVerts, Math.min(totalVerts * 4, RIBBON_VBO_MAX_RING_VERTS))
  if (
    totalVerts > ctx.ribbonVboCapVerts ||
    (ctx.ribbonVboVertOffset + totalVerts > ctx.ribbonVboCapVerts && ctx.ribbonVboCapVerts < targetCap)
  ) {
    let next = ctx.ribbonVboCapVerts || RIBBON_VBO_RING_VERTS
    while (next < targetCap) next *= 2
    ctx.ribbonVboCapVerts = next
    ctx.ribbonVboVertOffset = 0
    gl.bufferData(gl.ARRAY_BUFFER, next * stride, gl.DYNAMIC_DRAW)
  } else if (ctx.ribbonVboVertOffset + totalVerts > ctx.ribbonVboCapVerts) {
    gl.bufferData(gl.ARRAY_BUFFER, ctx.ribbonVboCapVerts * stride, gl.DYNAMIC_DRAW)
    ctx.ribbonVboVertOffset = 0
  }
  const startVert = ctx.ribbonVboVertOffset
  gl.bufferSubData(
    gl.ARRAY_BUFFER,
    startVert * stride,
    ctx.ribbonData,
    0,
    totalVerts * RIBBON_FLOATS_PER_VERT,
  )
  ctx.ribbonVboVertOffset = startVert + totalVerts
  return startVert
}

/** Phase 3: draw one previously uploaded ribbon batch. */
export function flushRibbonBatch(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  ringStartVert: number,
  vertCount: number,
  r: PkfxRendererDecl,
  flags: number,
  materialKey: number,
  firstVert: PkfxRenderParticle,
  chainCount: number,
): number {
  if (vertCount <= 0 || chainCount <= 0 || !ctx.ribbonVao) return 0
  const prog = ctx.shaders?.getRibbon()
  if (!prog) return 0
  useProgramCached(ctx, gl, prog)
  applyBlendState(ctx, gl, r)
  setCullState(ctx, gl, false)
  bindMaterialTextures(ctx, gl, r, flags)
  uploadMaterialUniforms(ctx, gl, prog, firstVert, flags, materialKey, true)
  bindVaoCached(ctx, gl, ctx.ribbonVao)
  gl.drawArrays(gl.TRIANGLE_STRIP, ringStartVert, vertCount)
  return chainCount
}
