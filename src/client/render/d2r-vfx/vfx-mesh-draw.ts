/**
 * 3D mesh particle draw pass — staged instanced batching and single-mesh fallback
 * (including stencil-portal aperture masking) for {@link D2rVfxRenderer}.
 */
import type { PkfxRendererDecl, PkfxRenderParticle } from '../../../common/d2r-vfx/pkfx-types.ts'
import { bindMaterialTextures, resolveMesh } from './vfx-asset-cache.ts'
import { buildTrsMatrix } from './vfx-camera.ts'
import {
  INITIAL_MESH_INST_ITEMS,
  MESH_INST_FLOATS_PER_ITEM,
  MESH_INST_STRIDE_BYTES,
  MESH_INST_VBO_RING_ITEMS,
  UNSKINNED_MULTI_POSE_MESH_KEYS,
  WHITE_TEX_KEY,
  applyBlendState,
  bindArrayBufferCached,
  bindMeshInstAttribPointers,
  bindVaoCached,
  buildRendererFlags,
  computeExposure,
  getMaterialKey,
  isStencilPortalInteriorMesh,
  meshInstPacksDispUvInAlphaMaskSlot,
  resolveEffectiveTransparentType,
  setCullState,
  setFrontFaceState,
  uploadInstancedMeshExtraUniforms,
  uploadMaterialUniforms,
  uploadSharedMaterialUniforms,
  useProgramCached,
} from './vfx-gl-state.ts'
import type { D2rVfxGpuMesh, D2rVfxRendererContext, DrawItem } from './vfx-renderer-context.ts'

/**
 * Skip subterranean debris/monoliths inside stencil-portal effects that are NOT the portal
 * interior pit itself so they never bleed over surrounding 2D ground outside the crack aperture.
 */
export function shouldSkipSubterraneanMesh(
  p: PkfxRenderParticle,
  r: PkfxRendererDecl,
  mesh: D2rVfxGpuMesh,
  isStencilPit: boolean,
): boolean {
  return (
    !isStencilPit &&
    r.inStencilEffect === true &&
    (r.material === 'Diablo_Standard_Mesh' || r.material === 'Diablo_Default_Mesh') &&
    ((mesh.maxY <= 0.05 && mesh.minY < -2.0) ||
      p.y + mesh.maxY * Math.abs(p.scaleY) <= 0.25 ||
      p.y < -0.5)
  )
}

function ensureMeshInstVao(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  mesh: D2rVfxGpuMesh,
): WebGLVertexArrayObject | null {
  if (mesh.instVao !== null) return mesh.instVao
  if (!ctx.meshInstVbo) return null
  const instVao = gl.createVertexArray()
  if (!instVao) return null
  gl.bindVertexArray(instVao)
  ctx.glVao = instVao

  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
  gl.vertexAttribDivisor(0, 0)

  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.nrmBuf)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0)
  gl.vertexAttribDivisor(1, 0)

  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuf)
  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0)
  gl.vertexAttribDivisor(2, 0)

  if (mesh.colorBuf !== null) {
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.colorBuf)
    gl.enableVertexAttribArray(3)
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0)
    gl.vertexAttribDivisor(3, 0)
  } else {
    gl.disableVertexAttribArray(3)
    gl.vertexAttrib4f(3, 1, 1, 1, 1)
    gl.vertexAttribDivisor(3, 0)
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, ctx.meshInstVbo)
  ctx.glArrayBuffer = ctx.meshInstVbo
  for (let loc = 4; loc <= 15; loc += 1) {
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribDivisor(loc, 1)
  }
  bindMeshInstAttribPointers(gl, 0)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.idxBuf)
  mesh.instVao = instVao
  mesh.instVaoBaseOffset = 0
  return instVao
}

/** Phase 1: pack eligible 3D mesh instances into `ctx.meshInstData` at `dstItemOffset` (0 GL calls). */
export function packMeshBatch(
  ctx: D2rVfxRendererContext,
  items: readonly DrawItem[],
  start: number,
  end: number,
  mesh: D2rVfxGpuMesh,
  dstItemOffset: number,
  flags = 0,
): number {
  const maxCount = end - start
  if (maxCount <= 0) return 0
  const maxTotal = dstItemOffset + maxCount
  const neededFloats = maxTotal * MESH_INST_FLOATS_PER_ITEM
  if (neededFloats > ctx.meshInstData.length) {
    let next = Math.max(INITIAL_MESH_INST_ITEMS, ctx.meshInstData.length / MESH_INST_FLOATS_PER_ITEM)
    while (next < maxTotal) next *= 2
    const grown = new Float32Array(next * MESH_INST_FLOATS_PER_ITEM)
    if (dstItemOffset > 0) {
      grown.set(ctx.meshInstData.subarray(0, dstItemOffset * MESH_INST_FLOATS_PER_ITEM))
    }
    ctx.meshInstData = grown
  }
  const data = ctx.meshInstData
  const packDispInAlphaMask = meshInstPacksDispUvInAlphaMaskSlot(flags)
  let packed = 0
  for (let idx = start; idx < end; idx += 1) {
    const p = items[idx]!.particle!
    const r = p.renderer
    if (shouldSkipSubterraneanMesh(p, r, mesh, false)) continue
    const alpha = Math.max(0, Math.min(1, p.a * p.fade))
    const exp = computeExposure(p)
    const rgbScale = r.material === 'Diablo_Standard_Mesh' && r.props.diffuseTex === null ? 0.25 : 1
    const o = (dstItemOffset + packed) * MESH_INST_FLOATS_PER_ITEM
    data[o] = p.x; data[o + 1] = p.y; data[o + 2] = p.z; data[o + 3] = exp
    data[o + 4] = p.qx; data[o + 5] = p.qy; data[o + 6] = p.qz; data[o + 7] = p.qw
    data[o + 8] = p.scaleX; data[o + 9] = p.scaleY; data[o + 10] = p.scaleZ; data[o + 11] = p.dispDist
    data[o + 12] = p.r * rgbScale; data[o + 13] = p.g * rgbScale; data[o + 14] = p.b * rgbScale; data[o + 15] = alpha
    data[o + 16] = p.gradCursorX; data[o + 17] = p.gradCursorY
    data[o + 18] = p.alphaCursorX; data[o + 19] = p.alphaCursorY
    data[o + 20] = p.blendDistortIntensity; data[o + 21] = p.maskDistortIntensity
    data[o + 22] = p.baseContrib; data[o + 23] = p.blendContrib
    data[o + 24] = p.baseUv0; data[o + 25] = p.baseUv1; data[o + 26] = p.baseUv2; data[o + 27] = p.baseUv3
    data[o + 28] = p.blendUv0; data[o + 29] = p.blendUv1; data[o + 30] = p.blendUv2; data[o + 31] = p.blendUv3
    data[o + 32] = p.blendMaskUv0; data[o + 33] = p.blendMaskUv1; data[o + 34] = p.blendMaskUv2; data[o + 35] = p.blendMaskUv3
    if (packDispInAlphaMask) {
      data[o + 36] = p.dispUv0; data[o + 37] = p.dispUv1; data[o + 38] = p.dispUv2; data[o + 39] = p.dispUv3
    } else {
      data[o + 36] = p.alphaMaskUv0; data[o + 37] = p.alphaMaskUv1; data[o + 38] = p.alphaMaskUv2; data[o + 39] = p.alphaMaskUv3
    }
    data[o + 40] = p.blendDistortUv0; data[o + 41] = p.blendDistortUv1; data[o + 42] = p.blendDistortUv2; data[o + 43] = p.blendDistortUv3
    data[o + 44] = p.maskDistortUv0; data[o + 45] = p.maskDistortUv1; data[o + 46] = p.maskDistortUv2; data[o + 47] = p.maskDistortUv3
    packed += 1
  }
  return packed
}

const MESH_INST_VBO_MAX_RING_ITEMS = 8192

/** Phase 2: upload all staged 3D mesh instances in a single `bufferSubData`, returning ring base item. */
export function uploadMeshStaging(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  totalItems: number,
): number {
  if (totalItems <= 0 || !ctx.meshInstVbo) return 0
  bindArrayBufferCached(ctx, gl, ctx.meshInstVbo)
  const targetCap = Math.max(totalItems, Math.min(totalItems * 4, MESH_INST_VBO_MAX_RING_ITEMS))
  if (
    totalItems > ctx.meshInstVboCapItems ||
    (ctx.meshInstVboItemOffset + totalItems > ctx.meshInstVboCapItems && ctx.meshInstVboCapItems < targetCap)
  ) {
    let next = ctx.meshInstVboCapItems || MESH_INST_VBO_RING_ITEMS
    while (next < targetCap) next *= 2
    ctx.meshInstVboCapItems = next
    ctx.meshInstVboItemOffset = 0
    gl.bufferData(gl.ARRAY_BUFFER, next * MESH_INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
  } else if (ctx.meshInstVboItemOffset + totalItems > ctx.meshInstVboCapItems) {
    gl.bufferData(gl.ARRAY_BUFFER, ctx.meshInstVboCapItems * MESH_INST_STRIDE_BYTES, gl.DYNAMIC_DRAW)
    ctx.meshInstVboItemOffset = 0
  }
  const startItem = ctx.meshInstVboItemOffset
  gl.bufferSubData(
    gl.ARRAY_BUFFER,
    startItem * MESH_INST_STRIDE_BYTES,
    ctx.meshInstData,
    0,
    totalItems * MESH_INST_FLOATS_PER_ITEM,
  )
  ctx.meshInstVboItemOffset = startItem + totalItems
  return startItem
}

/** Phase 3: draw one previously uploaded instanced 3D mesh batch. */
export function flushMeshBatch(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  mesh: D2rVfxGpuMesh,
  ringStartItem: number,
  count: number,
  r: PkfxRendererDecl,
  flags: number,
  materialKey: number,
  first: PkfxRenderParticle,
): number {
  if (count <= 0 || mesh.disposed || !ctx.meshInstVbo) return 0
  const prog = ctx.shaders?.getMeshInstanced()
  if (!prog) return 0
  const instVao = ensureMeshInstVao(ctx, gl, mesh)
  if (!instVao) return 0
  useProgramCached(ctx, gl, prog)
  applyBlendState(ctx, gl, r)
  setFrontFaceState(ctx, gl, false)
  setCullState(
    ctx,
    gl,
    r.props.backfaceCulling || (r.props.alphaOnly && r.props.alphaMaskTex === WHITE_TEX_KEY),
  )
  bindMaterialTextures(ctx, gl, r, flags)
  uploadSharedMaterialUniforms(ctx, gl, prog, r, flags, materialKey, false)
  uploadInstancedMeshExtraUniforms(gl, prog, first, r, flags)
  bindVaoCached(ctx, gl, instVao)
  const ext = ctx.baseInstanceExt
  if (ext !== null) {
    ext.drawElementsInstancedBaseVertexBaseInstanceWEBGL(
      gl.TRIANGLES,
      mesh.indexCount,
      mesh.indexType,
      0,
      count,
      0,
      ringStartItem,
    )
  } else {
    const baseByteOffset = ringStartItem * MESH_INST_STRIDE_BYTES
    if (mesh.instVaoBaseOffset !== baseByteOffset) {
      bindArrayBufferCached(ctx, gl, ctx.meshInstVbo)
      bindMeshInstAttribPointers(gl, baseByteOffset)
      mesh.instVaoBaseOffset = baseByteOffset
    }
    gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, mesh.indexType, 0, count)
  }
  return count
}

export function drawSingleMeshParticle(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  p: PkfxRenderParticle,
  r: PkfxRendererDecl,
  outputHdr: boolean,
  suppressSoftParticles: boolean,
  alpha: number,
  exp: number,
): boolean {
  if (r.props.meshKey !== null && UNSKINNED_MULTI_POSE_MESH_KEYS.has(r.props.meshKey)) {
    return false
  }
  const isStencilPit = isStencilPortalInteriorMesh(p, ctx.meshes)
  if (isStencilPit && p.instanceUid !== undefined) {
    const preMasks = ctx.stencilMasksByInstance.get(p.instanceUid)
    if (preMasks) {
      for (let mi = 0; mi < preMasks.length; mi += 1) {
        resolveMesh(ctx, preMasks[mi]!.renderer.props.meshKey)
      }
    }
  }
  const mesh = resolveMesh(ctx, r.props.meshKey)
  if (!mesh) return false
  if (shouldSkipSubterraneanMesh(p, r, mesh, isStencilPit)) {
    return false
  }
  const prog = ctx.shaders?.getMesh()
  if (!prog) return false

  let stencilActive = false
  if (isStencilPit) {
    const masks =
      p.instanceUid !== undefined ? ctx.stencilMasksByInstance.get(p.instanceUid) : undefined
    const canStencil =
      masks !== undefined &&
      masks.length > 0 &&
      typeof gl.stencilFunc === 'function' &&
      typeof gl.stencilOp === 'function' &&
      typeof gl.stencilMask === 'function' &&
      typeof gl.colorMask === 'function'
    if (!canStencil) return false
    const maskMeshes = ctx.maskMeshesScratch
    maskMeshes.length = 0
    for (let mi = 0; mi < masks.length; mi += 1) {
      const mm = resolveMesh(ctx, masks[mi]!.renderer.props.meshKey)
      if (!mm) return false
      maskMeshes.push(mm)
    }
    useProgramCached(ctx, gl, prog)
    if (typeof gl.clearStencil === 'function') gl.clearStencil(0)
    if (typeof gl.clearDepth === 'function') gl.clearDepth(1.0)
    gl.clear((gl.STENCIL_BUFFER_BIT ?? 0x0400) | (gl.DEPTH_BUFFER_BIT ?? 0x0100))
    gl.enable(gl.STENCIL_TEST ?? 0x0b90)
    gl.stencilMask(0xff)
    gl.stencilFunc(gl.ALWAYS ?? 0x0207, 1, 0xff)
    gl.stencilOp(gl.KEEP ?? 0x1e00, gl.KEEP ?? 0x1e00, gl.REPLACE ?? 0x1e01)
    gl.colorMask(false, false, false, false)
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
    setCullState(ctx, gl, false)
    gl.disable(gl.BLEND)
    ctx.glBlendKey = 0
    for (let mi = 0; mi < masks.length; mi += 1) {
      const mp = masks[mi]!
      const mm = maskMeshes[mi]!
      const mFlags = buildRendererFlags(mp.renderer, false, mm.hasVertexColor, true)
      const mMatKey = getMaterialKey(mp.renderer, mFlags)
      uploadMaterialUniforms(ctx, gl, prog, mp, mFlags, mMatKey, true)
      buildTrsMatrix(
        mp.x, mp.y, mp.z, mp.qx, mp.qy, mp.qz, mp.qw,
        mp.scaleX, mp.scaleY, mp.scaleZ,
        ctx.modelMat,
      )
      gl.uniformMatrix4fv(prog.uModel, false, ctx.modelMat)
      gl.uniform4f(prog.uColor, 1, 1, 1, 1)
      gl.uniform1f(prog.uExposure, 1)
      gl.uniform1f(prog.uDispDist, 0)
      gl.uniform4f(prog.uDispUvSO, 1, 1, 0, 0)
      bindVaoCached(ctx, gl, mm.vao)
      gl.drawElements(gl.TRIANGLES, mm.indexCount, mm.indexType, 0)
    }
    gl.colorMask(true, true, true, true)
    gl.stencilMask(0x00)
    gl.stencilFunc(gl.EQUAL ?? 0x0202, 1, 0xff)
    gl.stencilOp(gl.KEEP ?? 0x1e00, gl.KEEP ?? 0x1e00, gl.KEEP ?? 0x1e00)
    stencilActive = true
  }

  useProgramCached(ctx, gl, prog)
  applyBlendState(ctx, gl, r)
  const effTt = resolveEffectiveTransparentType(r)
  const useDepthTest = effTt === 4
  if (useDepthTest) {
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    if (typeof gl.depthFunc === 'function') gl.depthFunc(gl.LEQUAL ?? 0x0203)
    if (!stencilActive) {
      if (typeof gl.clearDepth === 'function') gl.clearDepth(1.0)
      gl.clear(gl.DEPTH_BUFFER_BIT ?? 0x0100)
    }
  }
  const negativeScale = p.scaleX * p.scaleY * p.scaleZ < 0
  setFrontFaceState(ctx, gl, negativeScale)
  setCullState(
    ctx,
    gl,
    effTt === 4 ||
      r.props.backfaceCulling ||
      (r.props.alphaOnly && r.props.alphaMaskTex === WHITE_TEX_KEY),
  )
  const meshFlags = buildRendererFlags(
    r,
    outputHdr,
    mesh.hasVertexColor,
    suppressSoftParticles || r.inStencilEffect === true,
  )
  const meshMatKey = getMaterialKey(r, meshFlags)
  bindMaterialTextures(ctx, gl, r, meshFlags)
  uploadMaterialUniforms(ctx, gl, prog, p, meshFlags, meshMatKey, true)
  buildTrsMatrix(p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.scaleX, p.scaleY, p.scaleZ, ctx.modelMat)
  gl.uniformMatrix4fv(prog.uModel, false, ctx.modelMat)
  // Keep neutral dark fallback ONLY if a Diablo_Standard_Mesh model genuinely has no embedded diffuseTex.
  const isUntexturedStdMesh = r.material === 'Diablo_Standard_Mesh' && r.props.diffuseTex === null
  gl.uniform4f(
    prog.uColor,
    isUntexturedStdMesh ? p.r * 0.25 : p.r,
    isUntexturedStdMesh ? p.g * 0.25 : p.g,
    isUntexturedStdMesh ? p.b * 0.25 : p.b,
    alpha,
  )
  gl.uniform1f(prog.uExposure, exp)
  gl.uniform1f(prog.uDispDist, p.dispDist)
  gl.uniform4f(prog.uDispUvSO, p.dispUv0, p.dispUv1, p.dispUv2, p.dispUv3)
  bindVaoCached(ctx, gl, mesh.vao)
  gl.drawElements(gl.TRIANGLES, mesh.indexCount, mesh.indexType, 0)
  if (negativeScale) setFrontFaceState(ctx, gl, false)
  if (useDepthTest) {
    gl.disable(gl.DEPTH_TEST)
    gl.depthMask(false)
  }
  if (stencilActive) {
    gl.stencilMask(0xff)
    gl.disable(gl.STENCIL_TEST ?? 0x0b90)
  }
  return true
}
