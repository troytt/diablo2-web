/**
 * Minimal Standalone GLB v2 Static Mesh Parser for D2R VFX (`src/client/render/d2r-vfx/vfx-glb.ts`).
 *
 * Extracts `POSITION`, `NORMAL`, `TEXCOORD_0`, optional normalized `COLOR_0` (RGBA),
 * and `indices` (uint16/uint32) in exact D2R Y-up feet without centering or unit-normalization.
 * Strictly decoupled from `d2r-ui`.
 */

export interface ParsedVfxMesh {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly uvs: Float32Array
  readonly colors: Float32Array | null // RGBA float32 in [0, 1]
  readonly indices: Uint16Array | Uint32Array
  readonly vertexCount: number
  readonly indexCount: number
  readonly isUint32Index: boolean
}

const GLB_MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'

interface GltfAccessor {
  readonly bufferView?: number
  readonly byteOffset?: number
  readonly componentType: number
  readonly count: number
  readonly type: string
  readonly normalized?: boolean
}

interface GltfBufferView {
  readonly byteOffset?: number
  readonly byteLength: number
  readonly byteStride?: number
}

interface GltfPrimitive {
  readonly attributes: Readonly<Record<string, number>>
  readonly indices?: number
}

interface GltfJson {
  readonly accessors?: readonly GltfAccessor[]
  readonly bufferViews?: readonly GltfBufferView[]
  readonly meshes?: readonly { readonly primitives?: readonly GltfPrimitive[] }[]
}

function readFloatAccessor(
  dv: DataView,
  binOff: number,
  acc: GltfAccessor,
  bvs: readonly GltfBufferView[],
  compCount: number,
): Float32Array {
  const out = new Float32Array(acc.count * compCount)
  if (acc.bufferView === undefined) return out
  const bv = bvs[acc.bufferView]
  if (!bv) return out
  const base = binOff + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const elemSize = acc.componentType === 5126 ? 4 : acc.componentType === 5123 || acc.componentType === 5122 ? 2 : 1
  const stride = bv.byteStride ?? compCount * elemSize
  const norm = acc.normalized === true
  for (let i = 0; i < acc.count; i += 1) {
    const row = base + i * stride
    const dst = i * compCount
    for (let c = 0; c < compCount; c += 1) {
      const off = row + c * elemSize
      if (acc.componentType === 5126) {
        out[dst + c] = dv.getFloat32(off, true)
      } else if (acc.componentType === 5121) {
        const v = dv.getUint8(off)
        out[dst + c] = norm ? v / 255 : v
      } else if (acc.componentType === 5123) {
        const v = dv.getUint16(off, true)
        out[dst + c] = norm ? v / 65535 : v
      } else if (acc.componentType === 5120) {
        const v = dv.getInt8(off)
        out[dst + c] = norm ? Math.max(-1, v / 127) : v
      } else if (acc.componentType === 5122) {
        const v = dv.getInt16(off, true)
        out[dst + c] = norm ? Math.max(-1, v / 32767) : v
      }
    }
  }
  return out
}

const UTF8_DECODER = new TextDecoder('utf-8')

export function parseVfxGlb(bytes: Uint8Array): ParsedVfxMesh {
  if (bytes.byteLength < 20) {
    throw new Error(`Truncated VFX GLB (${String(bytes.byteLength)} bytes)`)
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid VFX GLB magic')
  }
  const version = dv.getUint32(4, true)
  if (version !== 2) {
    throw new Error(`Unsupported VFX GLB version ${String(version)}`)
  }

  let json: GltfJson | null = null
  let binOff = -1
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const chunkLen = dv.getUint32(offset, true)
    const chunkType = dv.getUint32(offset + 4, true)
    const dataStart = offset + 8
    if (dataStart + chunkLen > bytes.byteLength) break
    if (chunkType === CHUNK_JSON) {
      const text = UTF8_DECODER.decode(bytes.subarray(dataStart, dataStart + chunkLen))
      json = JSON.parse(text) as GltfJson
    } else if (chunkType === CHUNK_BIN) {
      binOff = dataStart
    }
    offset = dataStart + chunkLen
  }
  if (!json || binOff < 0) {
    throw new Error('VFX GLB missing JSON or BIN chunk')
  }
  const prim = json.meshes?.[0]?.primitives?.[0]
  const accessors = json.accessors ?? []
  const bvs = json.bufferViews ?? []
  if (!prim) {
    throw new Error('VFX GLB contains no mesh primitive')
  }
  const posIdx = prim.attributes.POSITION
  if (posIdx === undefined || !accessors[posIdx]) {
    throw new Error('VFX GLB primitive missing POSITION attribute')
  }
  const posAcc = accessors[posIdx]!
  const vertexCount = posAcc.count
  const positions = readFloatAccessor(dv, binOff, posAcc, bvs, 3)

  const nrmIdx = prim.attributes.NORMAL
  let normals: Float32Array
  if (nrmIdx !== undefined && accessors[nrmIdx]) {
    normals = readFloatAccessor(dv, binOff, accessors[nrmIdx]!, bvs, 3)
  } else {
    normals = new Float32Array(vertexCount * 3)
    for (let i = 0; i < vertexCount; i += 1) normals[i * 3 + 1] = 1
  }

  const uvIdx = prim.attributes.TEXCOORD_0
  const uvs =
    uvIdx !== undefined && accessors[uvIdx]
      ? readFloatAccessor(dv, binOff, accessors[uvIdx]!, bvs, 2)
      : new Float32Array(vertexCount * 2)

  let colors: Float32Array | null = null
  const colIdx = prim.attributes.COLOR_0
  if (colIdx !== undefined && accessors[colIdx]) {
    const colAcc = accessors[colIdx]!
    const comps = colAcc.type === 'VEC3' ? 3 : 4
    const raw = readFloatAccessor(dv, binOff, colAcc, bvs, comps)
    if (comps === 4) {
      colors = raw
    } else {
      colors = new Float32Array(vertexCount * 4)
      for (let i = 0; i < vertexCount; i += 1) {
        colors[i * 4] = raw[i * 3]!
        colors[i * 4 + 1] = raw[i * 3 + 1]!
        colors[i * 4 + 2] = raw[i * 3 + 2]!
        colors[i * 4 + 3] = 1
      }
    }
  }

  let indices: Uint16Array | Uint32Array
  let isUint32Index = false
  if (prim.indices !== undefined && accessors[prim.indices]) {
    const idxAcc = accessors[prim.indices]!
    const bv = idxAcc.bufferView !== undefined ? bvs[idxAcc.bufferView] : undefined
    const base = binOff + (bv?.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0)
    if (idxAcc.componentType === 5125) {
      isUint32Index = true
      indices = new Uint32Array(idxAcc.count)
      for (let i = 0; i < idxAcc.count; i += 1) indices[i] = dv.getUint32(base + i * 4, true)
    } else if (idxAcc.componentType === 5123) {
      indices = new Uint16Array(idxAcc.count)
      for (let i = 0; i < idxAcc.count; i += 1) indices[i] = dv.getUint16(base + i * 2, true)
    } else {
      indices = new Uint16Array(idxAcc.count)
      for (let i = 0; i < idxAcc.count; i += 1) indices[i] = dv.getUint8(base + i)
    }
  } else {
    isUint32Index = vertexCount > 65535
    indices = isUint32Index ? new Uint32Array(vertexCount) : new Uint16Array(vertexCount)
    for (let i = 0; i < vertexCount; i += 1) indices[i] = i
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    indices,
    vertexCount,
    indexCount: indices.length,
    isUint32Index,
  }
}
