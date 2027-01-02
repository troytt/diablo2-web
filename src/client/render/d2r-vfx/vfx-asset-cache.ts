/**
 * Asynchronous GPU texture/mesh loading, material slot binding, and LRU eviction
 * for {@link D2rVfxRenderer}.
 */
import type { PkfxRendererDecl } from '../../../common/d2r-vfx/pkfx-types.ts'
import { CancelledLoadError, type FetchPriority } from '../d2r-fetch-queue.ts'
import { parseVfxGlb } from './vfx-glb.ts'
import {
  BLACK_TEX_KEY,
  FLAT_DISTORT_KEY,
  GPU_LRU_IDLE_FRAMES,
  GPU_LRU_LONG_IDLE_FRAMES,
  MAX_GPU_MESHES,
  MAX_GPU_TEXTURES,
  MAX_MESH_RETRY_ATTEMPTS,
  MESH_RETRY_BASE_MS,
  WHITE_TEX_KEY,
  bindTextureCached,
} from './vfx-gl-state.ts'
import type {
  D2rVfxGpuMesh,
  D2rVfxRendererContext,
  GpuTexEntry,
  PendingTexUpload,
} from './vfx-renderer-context.ts'
import {
  VFX_FLAG_ALPHA_MASK,
  VFX_FLAG_ALPHA_REMAP,
  VFX_FLAG_BLEND,
  VFX_FLAG_BLEND_MASK,
  VFX_FLAG_FRESNEL,
  VFX_FLAG_GRADIENT_REMAP,
  VFX_FLAG_HAS_EMISSIVE,
  VFX_FLAG_UBER,
  VFX_FLAG_UV_DISTORT,
  VFX_FLAG_VERTEX_DISP,
} from './vfx-shaders.ts'

export const MAX_TEX_UPLOADS_PER_FRAME = 2
export const MAX_TEX_UPLOAD_BUDGET_MS = 1.5

function closeDecodedSource(source: ImageBitmap | HTMLImageElement, shouldClose: boolean): void {
  if (shouldClose && 'close' in source && typeof source.close === 'function') {
    source.close()
  }
}

function clearCachedVfxTexture(ctx: D2rVfxRendererContext, tex: WebGLTexture): void {
  for (let u = 0; u < ctx.glBoundTextures.length; u += 1) {
    if (ctx.glBoundTextures[u] === tex) {
      ctx.glBoundTextures[u] = null
      ctx.glBoundTexGen[u] = 0
    }
  }
}

function uploadDecodedTexture(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  entry: GpuTexEntry,
  source: ImageBitmap | HTMLImageElement,
  shouldClose: boolean,
): void {
  const wrap = entry.clamp || entry.isGradient ? gl.CLAMP_TO_EDGE : gl.REPEAT
  const glUnit = ctx.texUnitBase
  gl.activeTexture(gl.TEXTURE0 + glUnit)
  gl.bindTexture(gl.TEXTURE_2D, entry.tex)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  if (entry.isGradient) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  } else {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  gl.bindTexture(gl.TEXTURE_2D, null)
  ctx.glActiveUnit = glUnit
  ctx.glBoundTextures[0] = null
  ctx.glBoundTexGen[0] = 0
  ctx.renderer.invalidateGlBindings?.((1 << glUnit) >>> 0)
  closeDecodedSource(source, shouldClose)
  entry.ready = true
}

function dropPendingTexUpload(ctx: D2rVfxRendererContext, texKey: string, entry: GpuTexEntry): void {
  const queue = ctx.pendingTexUploads
  for (let i = ctx.pendingTexUploadHead; i < queue.length; i += 1) {
    const item = queue[i]!
    if (item.texKey === texKey && item.entry === entry) {
      closeDecodedSource(item.source, item.shouldClose)
      queue.splice(i, 1)
      i -= 1
    }
  }
  if (ctx.pendingTexUploadHead >= queue.length) {
    queue.length = 0
    ctx.pendingTexUploadHead = 0
  }
}

/** Drain queued decoded textures up to `MAX_TEX_UPLOADS_PER_FRAME` or `MAX_TEX_UPLOAD_BUDGET_MS`. */
export function flushPendingTexUploads(ctx: D2rVfxRendererContext, allowLowPriority = true): void {
  if (ctx.disposed || ctx.renderer.isDisposed || !ctx.gpuInitialized) return
  const queue = ctx.pendingTexUploads
  if (ctx.pendingTexUploadHead >= queue.length) return
  if (ctx.texUploadsThisFrame >= MAX_TEX_UPLOADS_PER_FRAME) return
  const gl = ctx.renderer.gl
  const hasPerf = typeof performance !== 'undefined' && typeof performance.now === 'function'
  const startMs = hasPerf ? performance.now() : 0
  let uploadedNow = 0
  while (ctx.pendingTexUploadHead < queue.length && ctx.texUploadsThisFrame < MAX_TEX_UPLOADS_PER_FRAME) {
    if (uploadedNow > 0 && hasPerf && performance.now() - startMs >= MAX_TEX_UPLOAD_BUDGET_MS) {
      break
    }
    const item: PendingTexUpload = queue[ctx.pendingTexUploadHead]!
    if (!allowLowPriority && item.priority === 'low') {
      break
    }
    ctx.pendingTexUploadHead += 1
    if (ctx.textures.get(item.texKey) !== item.entry || item.entry.ready) {
      closeDecodedSource(item.source, item.shouldClose)
      continue
    }
    uploadDecodedTexture(ctx, gl, item.entry, item.source, item.shouldClose)
    ctx.texUploadsThisFrame += 1
    uploadedNow += 1
  }
  if (ctx.pendingTexUploadHead >= queue.length) {
    queue.length = 0
    ctx.pendingTexUploadHead = 0
  } else if (ctx.pendingTexUploadHead >= 32 && ctx.pendingTexUploadHead * 2 >= queue.length) {
    queue.copyWithin(0, ctx.pendingTexUploadHead)
    queue.length -= ctx.pendingTexUploadHead
    ctx.pendingTexUploadHead = 0
  }
}

/** Close and discard all queued decoded `ImageBitmap`s (called on renderer disposal). */
export function clearPendingTexUploads(ctx: D2rVfxRendererContext): void {
  const queue = ctx.pendingTexUploads
  for (let i = ctx.pendingTexUploadHead; i < queue.length; i += 1) {
    const item = queue[i]!
    closeDecodedSource(item.source, item.shouldClose)
  }
  queue.length = 0
  ctx.pendingTexUploadHead = 0
}

export function resolveTextureEntry(
  ctx: D2rVfxRendererContext,
  texKey: string,
  initialClamp: boolean,
  priority: FetchPriority = 'high',
): GpuTexEntry | null {
  const existing = ctx.textures.get(texKey)
  if (existing !== undefined) {
    existing.lastUsedFrame = ctx.frameCounter
    if (!existing.ready && priority === 'high' && ctx.fetchingTex.has(texKey) && ctx.provider) {
      const found = ctx.provider.findTextureMeta(texKey)
      if (found !== null) {
        if (ctx.provider.promoteFetch) {
          ctx.provider.promoteFetch(found.url)
        } else {
          void ctx.provider.fetchBytes(found.url, 'high').catch(() => {})
        }
      }
    } else if (!existing.ready && priority === 'high' && ctx.pendingTexUploadHead < ctx.pendingTexUploads.length) {
      const queue = ctx.pendingTexUploads
      for (let i = ctx.pendingTexUploadHead; i < queue.length; i++) {
        const queued = queue[i]!
        if (queued.texKey === texKey && queued.entry === existing) {
          if (queued.priority !== 'high') {
            queued.priority = 'high'
            if (i > ctx.pendingTexUploadHead) {
              queue.splice(i, 1)
              queue.splice(ctx.pendingTexUploadHead, 0, queued)
            }
          }
          break
        }
      }
    }
    return existing
  }
  if (!ctx.provider || ctx.inflightTex.has(texKey)) return null
  const found = ctx.provider.findTextureMeta(texKey)
  if (found === null) return null

  const gl = ctx.renderer.gl
  const tex = gl.createTexture()
  if (!tex) return null
  const isGradient = found.meta.isGradient === true
  const entry: GpuTexEntry = {
    tex,
    isGradient,
    clamp: initialClamp || isGradient,
    ready: false,
    lastUsedFrame: ctx.frameCounter,
  }
  ctx.textures.set(texKey, entry)
  ctx.inflightTex.add(texKey)
  void loadTextureAsync(ctx, texKey, found.url, entry, priority)
  return entry
}

function bindResolvedTexture(
  ctx: D2rVfxRendererContext,
  gl: WebGL2RenderingContext,
  unit: number,
  texKey: string | null,
  clamp: boolean,
  fallback: 'white' | 'black' | 'flat',
): void {
  const fb =
    fallback === 'black' ? ctx.blackTex : fallback === 'flat' ? ctx.flatDistortTex : ctx.whiteTex
  if (texKey === null || texKey.length === 0 || texKey === WHITE_TEX_KEY) {
    bindTextureCached(ctx, gl, unit, fb)
    return
  }
  if (texKey === BLACK_TEX_KEY) {
    bindTextureCached(ctx, gl, unit, fallback === 'flat' ? ctx.flatDistortTex : ctx.blackTex)
    return
  }
  if (texKey === FLAT_DISTORT_KEY) {
    bindTextureCached(ctx, gl, unit, ctx.flatDistortTex)
    return
  }
  const pendingFb = fallback === 'flat' ? ctx.flatDistortTex : ctx.transparentTex
  const entry = resolveTextureEntry(ctx, texKey, clamp)
  if (entry === null) {
    const found = ctx.provider?.findTextureMeta(texKey) ?? null
    bindTextureCached(ctx, gl, unit, found === null ? fb : pendingFb)
    return
  }
  if (!entry.ready) {
    bindTextureCached(ctx, gl, unit, pendingFb)
    return
  }
  if (!entry.isGradient && entry.clamp !== clamp) {
    const glUnit = ctx.texUnitBase + unit
    if (ctx.glActiveUnit !== glUnit) {
      gl.activeTexture(gl.TEXTURE0 + glUnit)
      ctx.glActiveUnit = glUnit
    }
    if (ctx.glBoundTexGen[unit] !== ctx.passGen || ctx.glBoundTextures[unit] !== entry.tex) {
      gl.bindTexture(gl.TEXTURE_2D, entry.tex)
      ctx.glBoundTextures[unit] = entry.tex
      ctx.glBoundTexGen[unit] = ctx.passGen
      ctx.passTouchedTexMask = (ctx.passTouchedTexMask | ((1 << glUnit) >>> 0)) >>> 0
    }
    const wrap = clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
    entry.clamp = clamp
    return
  }
  bindTextureCached(ctx, gl, unit, entry.tex)
}

async function loadTextureAsync(
  ctx: D2rVfxRendererContext,
  texKey: string,
  url: string,
  entry: GpuTexEntry,
  priority: FetchPriority = 'high',
): Promise<void> {
  try {
    if (!ctx.provider) return
    ctx.fetchingTex.add(texKey)
    let bytes: Uint8Array
    try {
      bytes = await ctx.provider.fetchBytes(url, priority)
    } finally {
      ctx.fetchingTex.delete(texKey)
    }
    if (ctx.disposed || ctx.renderer.isDisposed || ctx.textures.get(texKey) !== entry) return
    const blob = new Blob([bytes as BlobPart], { type: 'image/webp' })
    let source: ImageBitmap | HTMLImageElement
    let shouldClose = false
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(blob, { colorSpaceConversion: 'none' })
      shouldClose = true
    } else {
      const objUrl = URL.createObjectURL(blob)
      source = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image()
        img.onload = () => {
          URL.revokeObjectURL(objUrl)
          resolve(img)
        }
        img.onerror = (ev) => {
          URL.revokeObjectURL(objUrl)
          reject(ev)
        }
        img.src = objUrl
      })
    }
    if (ctx.disposed || ctx.renderer.isDisposed || ctx.textures.get(texKey) !== entry) {
      closeDecodedSource(source, shouldClose)
      return
    }
    const queue = ctx.pendingTexUploads
    if (
      priority === 'high' &&
      ctx.pendingTexUploadHead >= queue.length &&
      ctx.texUploadsThisFrame < MAX_TEX_UPLOADS_PER_FRAME
    ) {
      uploadDecodedTexture(ctx, ctx.renderer.gl, entry, source, shouldClose)
      ctx.texUploadsThisFrame += 1
    } else if (priority === 'high' && ctx.pendingTexUploadHead < queue.length) {
      queue.splice(ctx.pendingTexUploadHead, 0, { texKey, entry, source, shouldClose, priority })
    } else {
      queue.push({ texKey, entry, source, shouldClose, priority })
    }
  } catch (err) {
    if (err instanceof CancelledLoadError) {
      if (ctx.textures.get(texKey) === entry) {
        ctx.textures.delete(texKey)
        if (!ctx.disposed && !ctx.renderer.isDisposed) {
          ctx.renderer.gl.deleteTexture(entry.tex)
        }
      }
    } else if (!ctx.disposed && ctx.provider) {
      ctx.provider.recordAssetFailure(url, err)
    }
  } finally {
    ctx.fetchingTex.delete(texKey)
    ctx.inflightTex.delete(texKey)
  }
}

export function resolveMesh(
  ctx: D2rVfxRendererContext,
  meshKey: string | null,
  priority: FetchPriority = 'high',
): D2rVfxGpuMesh | null {
  if (meshKey === null || meshKey.length === 0) return null
  const existing = ctx.meshes.get(meshKey)
  if (existing !== undefined && !existing.disposed) {
    existing.lastUsedFrame = ctx.frameCounter
    return existing
  }
  if (!ctx.provider) return null
  const failRec = ctx.failedMeshes.get(meshKey)
  if (failRec !== undefined) {
    if (failRec.attempts >= MAX_MESH_RETRY_ATTEMPTS || Date.now() < failRec.retryAfterMs) {
      return null
    }
  }
  if (ctx.inflightMeshes.has(meshKey)) {
    if (priority === 'high' && ctx.fetchingMeshes.has(meshKey)) {
      const found = ctx.provider.findMeshMeta(meshKey)
      if (found !== null) {
        if (ctx.provider.promoteFetch) {
          ctx.provider.promoteFetch(found.url)
        } else {
          void ctx.provider.fetchBytes(found.url, 'high').catch(() => {})
        }
      }
    }
    return null
  }
  const found = ctx.provider.findMeshMeta(meshKey)
  if (found === null) return null
  ctx.inflightMeshes.add(meshKey)
  void loadMeshAsync(ctx, meshKey, found.url, priority)
  return null
}

async function loadMeshAsync(
  ctx: D2rVfxRendererContext,
  meshKey: string,
  url: string,
  priority: FetchPriority = 'high',
): Promise<void> {
  try {
    if (!ctx.provider) return
    ctx.fetchingMeshes.add(meshKey)
    let bytes: Uint8Array
    try {
      bytes = await ctx.provider.fetchBytes(url, priority)
    } finally {
      ctx.fetchingMeshes.delete(meshKey)
    }
    if (ctx.disposed || ctx.renderer.isDisposed) return
    const parsed = parseVfxGlb(bytes)
    const gl = ctx.renderer.gl
    const vao = gl.createVertexArray()
    const posBuf = gl.createBuffer()
    const nrmBuf = gl.createBuffer()
    const uvBuf = gl.createBuffer()
    const idxBuf = gl.createBuffer()
    if (!vao || !posBuf || !nrmBuf || !uvBuf || !idxBuf) {
      if (vao) gl.deleteVertexArray(vao)
      if (posBuf) gl.deleteBuffer(posBuf)
      if (nrmBuf) gl.deleteBuffer(nrmBuf)
      if (uvBuf) gl.deleteBuffer(uvBuf)
      if (idxBuf) gl.deleteBuffer(idxBuf)
      return
    }
    let colorBuf: WebGLBuffer | null = null
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
    gl.bufferData(gl.ARRAY_BUFFER, parsed.positions, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)

    gl.bindBuffer(gl.ARRAY_BUFFER, nrmBuf)
    gl.bufferData(gl.ARRAY_BUFFER, parsed.normals, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0)

    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf)
    gl.bufferData(gl.ARRAY_BUFFER, parsed.uvs, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(2)
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0)

    if (parsed.colors !== null) {
      colorBuf = gl.createBuffer()
      if (colorBuf) {
        gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf)
        gl.bufferData(gl.ARRAY_BUFFER, parsed.colors, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(3)
        gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0)
      }
    } else {
      gl.disableVertexAttribArray(3)
      gl.vertexAttrib4f(3, 1, 1, 1, 1)
    }

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, parsed.indices, gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    ctx.glVao = null
    ctx.glArrayBuffer = null
    ctx.renderer.invalidateGlBindings?.(0)

    const vramBytes =
      parsed.positions.byteLength +
      parsed.normals.byteLength +
      parsed.uvs.byteLength +
      (parsed.colors ? parsed.colors.byteLength : 0) +
      parsed.indices.byteLength

    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (let vi = 1; vi < parsed.positions.length; vi += 3) {
      const y = parsed.positions[vi]!
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    if (!Number.isFinite(minY)) minY = 0
    if (!Number.isFinite(maxY)) maxY = 0

    ctx.failedMeshes.delete(meshKey)
    ctx.meshes.set(meshKey, {
      vao,
      instVao: null,
      instVaoBaseOffset: -1,
      posBuf,
      nrmBuf,
      uvBuf,
      colorBuf,
      idxBuf,
      indexCount: parsed.indexCount,
      indexType: parsed.isUint32Index ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      hasVertexColor: colorBuf !== null,
      vramBytes,
      minY,
      maxY,
      lastUsedFrame: ctx.frameCounter,
      disposed: false,
    })
  } catch (err) {
    if (!ctx.disposed && !(err instanceof CancelledLoadError)) {
      const prev = ctx.failedMeshes.get(meshKey)
      const attempts = (prev?.attempts ?? 0) + 1
      const delayMs = MESH_RETRY_BASE_MS * Math.pow(3, attempts - 1)
      ctx.failedMeshes.set(meshKey, { attempts, retryAfterMs: Date.now() + delayMs })
      if (ctx.provider) {
        ctx.provider.recordAssetFailure(url, err)
      }
    }
  } finally {
    ctx.fetchingMeshes.delete(meshKey)
    ctx.inflightMeshes.delete(meshKey)
  }
}

export function evictStaleGpuResources(ctx: D2rVfxRendererContext): void {
  if (ctx.disposed || ctx.renderer.isDisposed || !ctx.gpuInitialized) return
  const gl = ctx.renderer.gl

  while (ctx.textures.size > MAX_GPU_TEXTURES) {
    let victimKey: string | null = null
    let victimEntry: GpuTexEntry | null = null
    let oldestFrame = Number.POSITIVE_INFINITY
    for (const [k, entry] of ctx.textures.entries()) {
      if (ctx.inflightTex.has(k)) continue
      if (ctx.frameCounter - entry.lastUsedFrame < GPU_LRU_IDLE_FRAMES) continue
      if (entry.lastUsedFrame < oldestFrame) {
        oldestFrame = entry.lastUsedFrame
        victimKey = k
        victimEntry = entry
      }
    }
    if (victimKey === null || victimEntry === null) break
    dropPendingTexUpload(ctx, victimKey, victimEntry)
    clearCachedVfxTexture(ctx, victimEntry.tex)
    gl.deleteTexture(victimEntry.tex)
    ctx.textures.delete(victimKey)
  }

  while (ctx.meshes.size > MAX_GPU_MESHES) {
    let victimKey: string | null = null
    let victimMesh: D2rVfxGpuMesh | null = null
    let oldestFrame = Number.POSITIVE_INFINITY
    for (const [k, mesh] of ctx.meshes.entries()) {
      if (ctx.inflightMeshes.has(k)) continue
      if (ctx.frameCounter - mesh.lastUsedFrame < GPU_LRU_IDLE_FRAMES) continue
      if (mesh.lastUsedFrame < oldestFrame) {
        oldestFrame = mesh.lastUsedFrame
        victimKey = k
        victimMesh = mesh
      }
    }
    if (victimKey === null || victimMesh === null) break
    ctx.deleteMesh(victimMesh)
    ctx.meshes.delete(victimKey)
  }

  // Periodically reclaim ultra-idle resources (e.g. previous Act's textures/meshes after waypoint travel).
  if ((ctx.frameCounter % 120) === 0) {
    for (const [k, entry] of ctx.textures.entries()) {
      if (ctx.inflightTex.has(k)) continue
      if (ctx.frameCounter - entry.lastUsedFrame >= GPU_LRU_LONG_IDLE_FRAMES) {
        dropPendingTexUpload(ctx, k, entry)
        clearCachedVfxTexture(ctx, entry.tex)
        gl.deleteTexture(entry.tex)
        ctx.textures.delete(k)
      }
    }
    for (const [k, mesh] of ctx.meshes.entries()) {
      if (ctx.inflightMeshes.has(k)) continue
      if (ctx.frameCounter - mesh.lastUsedFrame >= GPU_LRU_LONG_IDLE_FRAMES) {
        ctx.deleteMesh(mesh)
        ctx.meshes.delete(k)
      }
    }
  }
}

export function bindMaterialTextures(ctx: D2rVfxRendererContext, gl: WebGL2RenderingContext, r: PkfxRendererDecl, flags: number): void {
  const pr = r.props
  if ((flags & VFX_FLAG_UBER) !== 0) {
    bindResolvedTexture(ctx, gl, 0, pr.baseTex, pr.baseClamp, 'white')
    if ((flags & VFX_FLAG_BLEND) !== 0) {
      bindResolvedTexture(ctx, gl, 1, pr.blendTex, pr.blendClamp, 'white')
    }
    if ((flags & VFX_FLAG_BLEND_MASK) !== 0) {
      bindResolvedTexture(ctx, gl, 2, pr.blendMaskTex, pr.blendMaskClamp, 'white')
    }
    if ((flags & VFX_FLAG_ALPHA_MASK) !== 0) {
      bindResolvedTexture(ctx, gl, 3, pr.alphaMaskTex, pr.alphaMaskClamp, 'white')
    }
    if ((flags & VFX_FLAG_UV_DISTORT) !== 0) {
      bindResolvedTexture(ctx, gl, 4, pr.blendDistortTex, false, 'flat')
      bindResolvedTexture(ctx, gl, 5, pr.maskDistortTex, false, 'flat')
    }
    if ((flags & VFX_FLAG_ALPHA_REMAP) !== 0) {
      bindResolvedTexture(ctx, gl, 6, pr.alphaRemapTex, pr.alphaRemapClamp, 'white')
    }
    if ((flags & VFX_FLAG_GRADIENT_REMAP) !== 0) {
      bindResolvedTexture(ctx, gl, 7, pr.gradientRemapTex, true, 'white')
    }
    if ((flags & VFX_FLAG_FRESNEL) !== 0) {
      if (pr.fresnelTex !== null) bindResolvedTexture(ctx, gl, 8, pr.fresnelTex, true, 'white')
      else bindTextureCached(ctx, gl, 8, ctx.fresnelFallbackTex ?? ctx.whiteTex)
    }
    if ((flags & VFX_FLAG_VERTEX_DISP) !== 0) {
      bindResolvedTexture(ctx, gl, 9, pr.dispTex, pr.dispClamp, 'flat')
    }
  } else {
    bindResolvedTexture(ctx, gl, 0, pr.diffuseTex, r.material === 'Diablo_Decal', 'white')
    if ((flags & VFX_FLAG_FRESNEL) !== 0) {
      if (pr.fresnelTex !== null) bindResolvedTexture(ctx, gl, 8, pr.fresnelTex, true, 'white')
      else bindTextureCached(ctx, gl, 8, ctx.fresnelFallbackTex ?? ctx.whiteTex)
    }
    if ((flags & VFX_FLAG_HAS_EMISSIVE) !== 0) {
      bindResolvedTexture(ctx, gl, 10, pr.emissiveTex, true, 'black')
    }
  }
}
