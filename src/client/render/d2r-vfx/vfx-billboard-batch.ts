/**
 * Billboard axis calculation, staged instanced billboard/decal batching, and
 * single-quad fallback rendering for {@link D2rVfxRenderer}.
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
  CAM_UP_X,
  CAM_UP_Y,
  CAM_UP_Z,
  quatRot,
} from './vfx-camera.ts'
import {
  INITIAL_INST_ITEMS,
  INST_FLOATS_PER_ITEM,
  INST_STRIDE_BYTES,
  INST_VBO_RING_ITEMS,
  applyBlendState,
  bindArrayBufferCached,
  bindInstancedAttribPointers,
  bindVaoCached,
  buildRendererFlags,
  computeExposure,
  getMaterialKey,
  setCullState,
  uploadMaterialUniforms,
  uploadSharedMaterialUniforms,
  useProgramCached,
} from './vfx-gl-state.ts'
import type { D2rVfxRendererContext, DrawItem } from './vfx-renderer-context.ts'

export function computeBillboardAxes(
  p: PkfxRenderParticle,
  outR: Float32Array,
  outU: Float32Array,
): void {
  const mode = p.renderer.props.billboardingMode
  const sx = p.renderer.props.enableSize2D ? p.scaleX : p.size
  const sy = p.renderer.props.enableSize2D ? p.scaleY : p.size
  let rx = CAM_SIDE_X; let ry = CAM_SIDE_Y; let rz = CAM_SIDE_Z
  let ux = CAM_UP_X; let uy = CAM_UP_Y; let uz = CAM_UP_Z
  let finalSy = sy

  if (mode === 2 || mode === 3 || mode === 4) {
    // AxisAligned / AxisAlignedSpheroidal / AxisAlignedCapsule: Axis carries the full streak vector.
    const al = Math.hypot(p.axisX, p.axisY, p.axisZ)
    if (al > 1e-5) {
      ux = p.axisX / al; uy = p.axisY / al; uz = p.axisZ / al
      rx = CAM_FWD_Y * uz - CAM_FWD_Z * uy
      ry = CAM_FWD_Z * ux - CAM_FWD_X * uz
      rz = CAM_FWD_X * uy - CAM_FWD_Y * ux
      const rl = Math.hypot(rx, ry, rz)
      if (rl > 1e-5) {
        rx /= rl; ry /= rl; rz /= rl
      } else {
        rx = CAM_SIDE_X; ry = CAM_SIDE_Y; rz = CAM_SIDE_Z
      }
      finalSy = mode === 4 ? al * 0.5 + sy : Math.max(al * 0.5, sy)
    }
  } else if (mode === 5) {
    // PlaneAlignedQuad: axis = unit UP in plane, axis2 = normalize(planeNormal) * (height / width).
    const a1l = Math.hypot(p.axisX, p.axisY, p.axisZ)
    const a2l = Math.hypot(p.axis2X, p.axis2Y, p.axis2Z)
    if (a1l > 1e-5 && a2l > 1e-5) {
      ux = p.axisX / a1l; uy = p.axisY / a1l; uz = p.axisZ / a1l
      const nx = p.axis2X / a2l; const ny = p.axis2Y / a2l; const nz = p.axis2Z / a2l
      rx = ny * uz - nz * uy
      ry = nz * ux - nx * uz
      rz = nx * uy - ny * ux
      const rl = Math.hypot(rx, ry, rz)
      if (rl > 1e-5) {
        rx /= rl; ry /= rl; rz /= rl
      } else {
        // Fallback when axis || axis2 (normal-only horizontal/plane billboard)
        const refX = Math.abs(ny) < 0.9 ? 0 : 1
        const refY = Math.abs(ny) < 0.9 ? 1 : 0
        rx = refY * nz
        ry = -refX * nz
        rz = refX * ny - refY * nx
        const rl2 = Math.max(1e-6, Math.hypot(rx, ry, rz))
        rx /= rl2; ry /= rl2; rz /= rl2
        ux = ny * rz - nz * ry
        uy = nz * rx - nx * rz
        uz = nx * ry - ny * rx
      }
      finalSy = sy * Math.min(12.0, Math.max(0.05, a2l))
    }
  }

  if (Math.abs(p.rotation) > 1e-5 && (mode === 0 || mode === 1 || mode === 5)) {
    const c = Math.cos(p.rotation)
    const s = Math.sin(p.rotation)
    const nrx = rx * c + ux * s
    const nry = ry * c + uy * s
    const nrz = rz * c + uz * s
    ux = ux * c - rx * s
    uy = uy * c - ry * s
    uz = uz * c - rz * s
    rx = nrx; ry = nry; rz = nrz
  }

  outR[0] = rx * sx; outR[1] = ry * sx; outR[2] = rz * sx
  outU[0] = ux * finalSy; outU[1] = uy * finalSy; outU[2] = uz * finalSy
}

/** Phase 1: pack `items[start..end)` into `ctx.instData` starting at `dstItemOffset` (0 GL calls). */
export function packBillboardBatch(
  ctx: D2rVfxRendererContext,
  items: readonly DrawItem[],
  start: number,
  end: number,
  dstItemOffset: number,
): number {
  const count = end - start
  if (count <= 0) return 0
  const totalItems = dstItemOffset + count
  const neededFloats = totalItems * INST_FLOATS_PER_ITEM
  if (neededFloats > ctx.instData.length) {
    let next = Math.max(INITIAL_INST_ITEMS, ctx.instData.length / INST_FLOATS_PER_ITEM)
    while (next < totalItems) next *= 2
    const grown = new Float32Array(next * INST_FLOATS_PER_ITEM)
    if (dstItemOffset > 0) {
      grown.set(ctx.instData.subarray(0, dstItemOffset * INST_FLOATS_PER_ITEM))
    }
    ctx.instData = grown
  }
  const data = ctx.instData
  for (let idx = 0; idx < count; idx += 1) {
    const p = items[start + idx]!.particle!
    const pr = p.renderer
    const isDecal = pr.type === 5 && pr.material === 'Diablo_Decal'
    const alpha = Math.max(0, Math.min(1, p.a * p.fade))
    const exp = computeExposure(p)
    const o = (dstItemOffset + idx) * INST_FLOATS_PER_ITEM
    if (isDecal) {
      const weight = Number.isFinite(p.decalWeight) ? Math.max(0, Math.min(1, p.decalWeight)) : 1
      const qx = p.qx; const qy = p.qy; const qz = p.qz; const qw = p.qw
      const hx = p.decalSizeX * 0.5
      const hz = p.decalSizeZ * 0.5
      const rty = 2 * qz * hx; const rtz = -2 * qy * hx
      let rx = hx + (qy * rtz - qz * rty)
      let rz = qw * rtz + qx * rty
      const utx = 2 * qy * hz; const uty = -2 * qx * hz
      let ux = qw * utx + -qz * uty
      let uz = hz + (qx * uty - qy * utx)
      if (Math.abs(p.rotation) > 1e-5) {
        const c = Math.cos(p.rotation)
        const s = Math.sin(p.rotation)
        const nrx = rx * c - rz * s
        const nrz = rx * s + rz * c
        const nux = ux * c - uz * s
        const nuz = ux * s + uz * c
        rx = nrx; rz = nrz; ux = nux; uz = nuz
      }
      data[o] = p.x; data[o + 1] = Math.max(0.05, p.y); data[o + 2] = p.z; data[o + 3] = exp
      data[o + 4] = rx; data[o + 5] = 0; data[o + 6] = rz; data[o + 7] = p.atlasTexId
      data[o + 8] = ux; data[o + 9] = 0; data[o + 10] = uz; data[o + 11] = p.baseContrib
      data[o + 12] = p.r; data[o + 13] = p.g; data[o + 14] = p.b; data[o + 15] = alpha * weight
    } else {
      computeBillboardAxes(p, ctx.axisR, ctx.axisU)
      data[o] = p.x; data[o + 1] = p.y; data[o + 2] = p.z; data[o + 3] = exp
      data[o + 4] = ctx.axisR[0]!; data[o + 5] = ctx.axisR[1]!; data[o + 6] = ctx.axisR[2]!; data[o + 7] = p.atlasTexId
      data[o + 8] = ctx.axisU[0]!; data[o + 9] = ctx.axisU[1]!; data[o + 10] = ctx.axisU[2]!; data[o + 11] = p.baseContrib
      data[o + 12] = p.r; data[o + 13] = p.g; data[o + 14] = p.b; data[o + 15] = alpha
    }
    data[o + 16] = p.gradCursorX; data[o + 17] = p.gradCursorY
    data[o + 18] = p.alphaCursorX; data[o + 19] = p.alphaCursorY
    data[o + 20] = p.blendDistortIntensity; data[o + 21] = p.maskDistortIntensity
    data[o + 22] = p.blendContrib; data[o + 23] = p.alphaThreshold
    data[o + 24] = p.baseUv0; data[o + 25] = p.baseUv1; data[o + 26] = p.baseUv2; data[o + 27] = p.baseUv3
    data[o + 28] = p.blendUv0; data[o + 29] = p.blendUv1; data[o + 30] = p.blendUv2; data[o + 31] = p.blendUv3
    data[o + 32] = p.blendMaskUv0; data[o + 33] = p.blendMaskUv1; data[o + 34] = p.blendMaskUv2; data[o + 35] = p.blendMaskUv3
    data[o + 36] = p.alphaMaskUv0; data[o + 37] = p.alphaMaskUv1; data[o + 38] = p.alphaMaskUv2; data[o + 39] = p.alphaMaskUv3
    data[o + 40] = p.blendDistortUv0; data[o + 41] = p.blendDistortUv1; data[o + 42] = p.blendDistortUv2; data[o + 43] = p.blendDistortUv3
    data[o + 44] = p.maskDistortUv0; data[o + 45] = p.maskDistortUv1; data[o + 46] = p.maskDistortUv2; data[o + 47] = p.maskDistortUv3
    data[o + 48] = p.dissolveUv0; data[o + 49] = p.dissolveUv1; data[o + 50] = p.dissolveUv2; data[o + 51] = p.dissolveUv3
  }
  return count
}

const INST_VBO_MAX_RING_ITEMS = 32768

/** Phase 2: upload all billboards packed for the pass in a single `bufferSubData`, returning ring base item. */
export function uploadBillboardStaging(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  totalItems: number,
): number {
  if (totalItems <= 0 || !ctx.instVbo) return 0
  bindArrayBufferCached(ctx, gl, ctx.instVbo)
  const targetCap = Math.max(totalItems, Math.min(totalItems * 4, INST_VBO_MAX_RING_ITEMS))
  if (
    totalItems > ctx.instVboCapItems ||
    (ctx.instVboItemOffset + totalItems > ctx.instVboCapItems && ctx.instVboCapItems < targetCap)
  ) {
    let next = ctx.instVboCapItems || INST_VBO_RING_ITEMS
    while (next < targetCap) next *= 2
    ctx.instVboCapItems = next
    ctx.instVboItemOffset = 0
    gl.bufferData(gl.ARRAY_BUFFER, next * INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
  } else if (ctx.instVboItemOffset + totalItems > ctx.instVboCapItems) {
    gl.bufferData(gl.ARRAY_BUFFER, ctx.instVboCapItems * INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
    ctx.instVboItemOffset = 0
  }
  const startItem = ctx.instVboItemOffset
  gl.bufferSubData(
    gl.ARRAY_BUFFER,
    startItem * INST_STRIDE_BYTES,
    ctx.instData,
    0,
    totalItems * INST_FLOATS_PER_ITEM,
  )
  ctx.instVboItemOffset = startItem + totalItems
  return startItem
}

/** Phase 3: draw one previously uploaded instanced billboard/decal batch. */
export function flushBillboardBatch(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  ringStartItem: number,
  count: number,
  r: PkfxRendererDecl,
  flags: number,
  materialKey: number,
): number {
  if (count <= 0 || !ctx.instQuadVao || !ctx.instVbo) return 0
  const prog = ctx.shaders?.getBillboardInstanced()
  if (!prog) return 0
  useProgramCached(ctx, gl, prog)
  applyBlendState(ctx, gl, r)
  setCullState(ctx, gl, false)
  bindMaterialTextures(ctx, gl, r, flags)
  uploadSharedMaterialUniforms(ctx, gl, prog, r, flags, materialKey, true)
  bindVaoCached(ctx, gl, ctx.instQuadVao)
  const ext = ctx.baseInstanceExt
  if (ext !== null) {
    ext.drawArraysInstancedBaseInstanceWEBGL(gl.TRIANGLE_STRIP, 0, 4, count, ringStartItem)
  } else {
    const baseByteOffset = ringStartItem * INST_STRIDE_BYTES
    if (ctx.instVaoBaseOffset !== baseByteOffset) {
      bindArrayBufferCached(ctx, gl, ctx.instVbo)
      bindInstancedAttribPointers(gl, baseByteOffset)
      ctx.instVaoBaseOffset = baseByteOffset
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
  }
  return count
}

/** Billboard (type 0) or Decal (type 5 projected as flat XZ ground quad) fallback when instancing is unavailable. */
export function drawSingleBillboardOrDecal(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  p: PkfxRenderParticle,
  r: PkfxRendererDecl,
  outputHdr: boolean,
  suppressSoftParticles: boolean,
  alpha: number,
  exp: number,
): boolean {
  if (!ctx.quadVao) return false
  const prog = ctx.shaders?.getBillboard()
  if (!prog) return false
  const flags = buildRendererFlags(r, outputHdr, false, suppressSoftParticles)
  const matKey = getMaterialKey(r, flags)
  useProgramCached(ctx, gl, prog)
  applyBlendState(ctx, gl, r)
  setCullState(ctx, gl, false)
  bindMaterialTextures(ctx, gl, r, flags)
  uploadMaterialUniforms(ctx, gl, prog, p, flags, matKey, true)

  if (r.type === 5 && r.material === 'Diablo_Decal') {
    const weight = Number.isFinite(p.decalWeight) ? Math.max(0, Math.min(1, p.decalWeight)) : 1
    const q: readonly [number, number, number, number] = [p.qx, p.qy, p.qz, p.qw]
    let [rx, , rz] = quatRot(q, p.decalSizeX * 0.5, 0, 0)
    let [ux, , uz] = quatRot(q, 0, 0, p.decalSizeZ * 0.5)
    if (Math.abs(p.rotation) > 1e-5) {
      const c = Math.cos(p.rotation)
      const s = Math.sin(p.rotation)
      const nrx = rx * c - rz * s
      const nrz = rx * s + rz * c
      const nux = ux * c - uz * s
      const nuz = ux * s + uz * c
      rx = nrx; rz = nrz; ux = nux; uz = nuz
    }
    gl.uniform3f(prog.uCenter, p.x, Math.max(0.05, p.y), p.z)
    gl.uniform3f(prog.uRight, rx, 0, rz)
    gl.uniform3f(prog.uUp, ux, 0, uz)
    gl.uniform4f(prog.uColor, p.r, p.g, p.b, alpha * weight)
  } else {
    computeBillboardAxes(p, ctx.axisR, ctx.axisU)
    gl.uniform3f(prog.uCenter, p.x, p.y, p.z)
    gl.uniform3f(prog.uRight, ctx.axisR[0]!, ctx.axisR[1]!, ctx.axisR[2]!)
    gl.uniform3f(prog.uUp, ctx.axisU[0]!, ctx.axisU[1]!, ctx.axisU[2]!)
    gl.uniform4f(prog.uColor, p.r, p.g, p.b, alpha)
  }
  gl.uniform1f(prog.uExposure, exp)
  bindVaoCached(ctx, gl, ctx.quadVao)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  return true
}
