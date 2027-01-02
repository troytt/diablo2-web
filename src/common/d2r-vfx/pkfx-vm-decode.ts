/**
 * Lazy flat `Int32Array` bytecode pre-decoder for PopcornFX v2 `CPU/CPU_VM` blobs.
 *
 * Packs instruction headers as `(op | (sub << 8) | (lanes << 16) | (flags << 20))`,
 * operand words as `((regIdx << 2) << 2) | bank` (so `w >>> 2` is the `regIdx * 4`
 * word offset and `w & 3` selects bank `0=cp, 1=u, 2=e, 3=v`), pre-resolves
 * `LOAD_STREAM`/`STORE_STREAM`/`ZERO_STREAM` binding metadata, pre-extracts 24-bit
 * `0x6E` swizzle selectors, and pre-resolves `CALL` intrinsic IDs.
 *
 * Pure deterministic module (zero DOM/WebGL/Node imports, zero dynamic codegen).
 */

import {
  PkfxStreamKind,
  pkfxOperandTypeIsBool,
  pkfxOperandTypeIsFloat,
  pkfxOperandTypeLanes,
  type PkfxCompiledBlob,
} from './pkfx-types.ts'

export interface DecodedPkfxBlob {
  readonly code: Int32Array
}

const DECODED_BLOB_CACHE = new WeakMap<PkfxCompiledBlob, DecodedPkfxBlob>()

function encodeBank(bank: number): number {
  if (bank === 0x60) return 3
  if (bank === 0x40) return 2
  if (bank === 0x20) return 1
  return 0
}

function packOp(regIdx: number, bank: number): number {
  return (regIdx << 4) | encodeBank(bank)
}

function packHeader(op: number, sub: number, lanes: number, flags: number): number {
  return (op & 0xff) | ((sub & 0xff) << 8) | ((lanes & 0x0f) << 16) | ((flags & 0x7ff) << 20)
}

export function getDecodedPkfxBlob(blob: PkfxCompiledBlob): DecodedPkfxBlob {
  let cached = DECODED_BLOB_CACHE.get(blob)
  if (cached !== undefined) return cached

  const bc = blob.bytecode
  const streams = blob.streams
  const intrIds = blob.intrinsicIds
  const len = bc.byteLength
  const words: number[] = []
  let pos = 0

  while (pos < len) {
    const op = bc[pos]!
    switch (op) {
      case 0x7c: {
        // ENTER flags1 (no-op at runtime)
        pos += 2
        break
      }
      case 0x7d: {
        // RET
        words.push(0x7d)
        pos = len
        break
      }
      case 0x69: {
        // LOAD_STREAM dst4 stream2
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 4]!)
        const sIdx = bc[pos + 5]! | (bc[pos + 6]! << 8)
        pos += 7
        const sb = streams[sIdx]
        if (sb === undefined) {
          words.push(packHeader(0x69, PkfxStreamKind.None, lanes, 0), dOp, 0)
        } else {
          const isIndexed = sb.kind === PkfxStreamKind.Field || sb.kind === PkfxStreamKind.Attrib
          const flags = sb.isLayerAttrib ? 1 : 0
          words.push(packHeader(0x69, sb.kind, lanes, flags), dOp, isIndexed ? sb.index : sIdx)
        }
        break
      }
      case 0x6a: {
        // STORE_STREAM src4 stream2
        const sOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 4]!)
        const stIdx = bc[pos + 5]! | (bc[pos + 6]! << 8)
        pos += 7
        const sb = streams[stIdx]
        if (sb !== undefined && sb.kind === PkfxStreamKind.Field) {
          words.push(packHeader(0x6a, 0, lanes, 0), sOp, sb.index)
        }
        break
      }
      case 0x6b: {
        // ZERO_STREAM stream2
        const stIdx = bc[pos + 1]! | (bc[pos + 2]! << 8)
        pos += 3
        const sb = streams[stIdx]
        if (sb !== undefined && sb.kind === PkfxStreamKind.Field) {
          words.push(packHeader(0x6b, 0, 0, 0), sb.index)
        }
        break
      }
      case 0x6c: {
        // CAST dst4 src4
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const dTyp = bc[pos + 4]!
        const sOp = packOp(bc[pos + 5]! | (bc[pos + 6]! << 8), bc[pos + 7]!)
        const sTyp = bc[pos + 8]!
        pos += 9
        const lanes = pkfxOperandTypeLanes(dTyp)
        const sLanes = pkfxOperandTypeLanes(sTyp)
        const flags =
          (pkfxOperandTypeIsFloat(sTyp) ? 1 : 0) |
          (pkfxOperandTypeIsBool(sTyp) ? 2 : 0) |
          (pkfxOperandTypeIsFloat(dTyp) ? 4 : 0) |
          (pkfxOperandTypeIsBool(dTyp) ? 8 : 0) |
          ((sLanes & 7) << 4)
        words.push(packHeader(0x6c, 0, lanes, flags), dOp, sOp)
        break
      }
      case 0x6d: {
        // PACK (n-1) dst4 src4[n]
        const cnt = bc[pos + 1]! + 1
        const dOp = packOp(bc[pos + 2]! | (bc[pos + 3]! << 8), bc[pos + 4]!)
        words.push(packHeader(0x6d, 0, 0, cnt), dOp)
        for (let i = 0; i < cnt; i += 1) {
          const base = pos + 6 + i * 4
          const sOp = packOp(bc[base]! | (bc[base + 1]! << 8), bc[base + 2]!)
          const sLanes = pkfxOperandTypeLanes(bc[base + 3]!)
          words.push(sOp | ((sLanes & 7) << 20))
        }
        pos += 6 + cnt * 4
        break
      }
      case 0x6e: {
        // SWIZZLE b1 b2 b3 dst4 src4
        const b2 = bc[pos + 2]!
        const b3 = bc[pos + 3]!
        const dOp = packOp(bc[pos + 4]! | (bc[pos + 5]! << 8), bc[pos + 6]!)
        const dTyp = bc[pos + 7]!
        const sOp = packOp(bc[pos + 8]! | (bc[pos + 9]! << 8), bc[pos + 10]!)
        pos += 12
        const lanes = pkfxOperandTypeLanes(dTyp)
        const oneMode = pkfxOperandTypeIsFloat(dTyp) ? 2 : pkfxOperandTypeIsBool(dTyp) ? 1 : 0
        const c0 = b2 & 7
        const c1 = (b2 >> 3) & 7
        const c2 = ((b2 >> 6) & 3) | (((b3 >> 4) & 1) << 2)
        const c3 = (b3 >> 5) & 7
        const swizMask = c0 | (c1 << 3) | (c2 << 6) | (c3 << 9)
        words.push(packHeader(0x6e, oneMode, lanes, 0), dOp, sOp, swizMask)
        break
      }
      case 0x6f: {
        // SPLAT dst4 src4
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 4]!)
        const sOp = packOp(bc[pos + 5]! | (bc[pos + 6]! << 8), bc[pos + 7]!)
        pos += 9
        words.push(packHeader(0x6f, 0, lanes, 0), dOp, sOp)
        break
      }
      case 0x70: {
        // ALU_CMP sub dst4 a4 b4
        const sub = bc[pos + 1]!
        const dOp = packOp(bc[pos + 2]! | (bc[pos + 3]! << 8), bc[pos + 4]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 5]!)
        const aOp = packOp(bc[pos + 6]! | (bc[pos + 7]! << 8), bc[pos + 8]!)
        const aFloat = pkfxOperandTypeIsFloat(bc[pos + 9]!) ? 1 : 0
        const bOp = packOp(bc[pos + 10]! | (bc[pos + 11]! << 8), bc[pos + 12]!)
        pos += 14
        words.push(packHeader(0x70, sub, lanes, aFloat), dOp, aOp, bOp)
        break
      }
      case 0x71:
      case 0x72:
      case 0x73:
      case 0x74: {
        // ADD, SUB, MUL, DIV
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const dTyp = bc[pos + 4]!
        const aOp = packOp(bc[pos + 5]! | (bc[pos + 6]! << 8), bc[pos + 7]!)
        const bOp = packOp(bc[pos + 9]! | (bc[pos + 10]! << 8), bc[pos + 11]!)
        pos += 13
        const lanes = pkfxOperandTypeLanes(dTyp)
        const isFloat = pkfxOperandTypeIsFloat(dTyp) ? 1 : 0
        words.push(packHeader(op, 0, lanes, isFloat), dOp, aOp, bOp)
        break
      }
      case 0x75: {
        // MAD dst4 a4 b4 c4
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 4]!)
        const aOp = packOp(bc[pos + 5]! | (bc[pos + 6]! << 8), bc[pos + 7]!)
        const bOp = packOp(bc[pos + 9]! | (bc[pos + 10]! << 8), bc[pos + 11]!)
        const cOp = packOp(bc[pos + 13]! | (bc[pos + 14]! << 8), bc[pos + 15]!)
        pos += 17
        words.push(packHeader(0x75, 0, lanes, 0), dOp, aOp, bOp, cOp)
        break
      }
      case 0x77: {
        // MATH_UNARY sub dst4 src4
        const sub = bc[pos + 1]!
        const dOp = packOp(bc[pos + 2]! | (bc[pos + 3]! << 8), bc[pos + 4]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 5]!)
        const sOp = packOp(bc[pos + 6]! | (bc[pos + 7]! << 8), bc[pos + 8]!)
        const sFloat = pkfxOperandTypeIsFloat(bc[pos + 9]!) ? 1 : 0
        pos += 10
        words.push(packHeader(0x77, sub, lanes, sFloat), dOp, sOp)
        break
      }
      case 0x78: {
        // MATH_BINARY sub dst4 a4 b4
        const sub = bc[pos + 1]!
        const dOp = packOp(bc[pos + 2]! | (bc[pos + 3]! << 8), bc[pos + 4]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 5]!)
        const aOp = packOp(bc[pos + 6]! | (bc[pos + 7]! << 8), bc[pos + 8]!)
        const aTyp = bc[pos + 9]!
        const bOp = packOp(bc[pos + 10]! | (bc[pos + 11]! << 8), bc[pos + 12]!)
        pos += 14
        const flags =
          (pkfxOperandTypeIsFloat(aTyp) ? 1 : 0) | ((pkfxOperandTypeLanes(aTyp) & 7) << 1)
        words.push(packHeader(0x78, sub, lanes, flags), dOp, aOp, bOp)
        break
      }
      case 0x79: {
        // MATH_TERNARY sub dst4 a4 b4 c4
        const sub = bc[pos + 1]!
        const dOp = packOp(bc[pos + 2]! | (bc[pos + 3]! << 8), bc[pos + 4]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 5]!)
        const aOp = packOp(bc[pos + 6]! | (bc[pos + 7]! << 8), bc[pos + 8]!)
        const bOp = packOp(bc[pos + 10]! | (bc[pos + 11]! << 8), bc[pos + 12]!)
        const bScalar = pkfxOperandTypeLanes(bc[pos + 13]!) === 1 ? 1 : 0
        const cOp = packOp(bc[pos + 14]! | (bc[pos + 15]! << 8), bc[pos + 16]!)
        const cScalar = pkfxOperandTypeLanes(bc[pos + 17]!) === 1 ? 2 : 0
        pos += 18
        words.push(packHeader(0x79, sub, lanes, bScalar | cScalar), dOp, aOp, bOp, cOp)
        break
      }
      case 0x7a: {
        // SELECT dst4 a4 b4 cond4
        const dOp = packOp(bc[pos + 1]! | (bc[pos + 2]! << 8), bc[pos + 3]!)
        const lanes = pkfxOperandTypeLanes(bc[pos + 4]!)
        const aOp = packOp(bc[pos + 5]! | (bc[pos + 6]! << 8), bc[pos + 7]!)
        const bOp = packOp(bc[pos + 9]! | (bc[pos + 10]! << 8), bc[pos + 11]!)
        const cOp = packOp(bc[pos + 13]! | (bc[pos + 14]! << 8), bc[pos + 15]!)
        const cScalar = pkfxOperandTypeLanes(bc[pos + 16]!) === 1 ? 1 : 0
        pos += 17
        words.push(packHeader(0x7a, 0, lanes, cScalar), dOp, aOp, bOp, cOp)
        break
      }
      case 0x7b: {
        // CALL rflg1 this2 intr2 k1 ret4 (aflg1 arg4)[k]
        const thisIdx = bc[pos + 2]! | (bc[pos + 3]! << 8)
        const intrIdx = bc[pos + 4]! | (bc[pos + 5]! << 8)
        const nargs = bc[pos + 6]!
        const r0 = bc[pos + 7]!
        const r1 = bc[pos + 8]!
        const r2 = bc[pos + 9]!
        const r3 = bc[pos + 10]!
        const hasRet = !(r0 === 0xff && r1 === 0xff && r2 === 0xff && r3 === 0xff)
        const rOp = hasRet ? packOp(r0 | (r1 << 8), r2) : -1
        const iid = intrIds[intrIdx] ?? 0
        words.push(packHeader(0x7b, iid, 0, nargs), thisIdx, rOp)
        for (let k = 0; k < nargs; k += 1) {
          const ab = pos + 12 + k * 5
          words.push(packOp(bc[ab]! | (bc[ab + 1]! << 8), bc[ab + 2]!))
        }
        pos += 11 + nargs * 5
        break
      }
      default:
        throw new Error(`Unknown PopcornFX VM opcode 0x${op.toString(16)} at offset ${String(pos)}`)
    }
  }

  cached = { code: Int32Array.from(words) }
  DECODED_BLOB_CACHE.set(blob, cached)
  return cached
}
