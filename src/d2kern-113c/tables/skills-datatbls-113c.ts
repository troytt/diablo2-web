/**
 * Official Diablo II: Lord of Destruction v1.13c compiled binary skill, missile,
 * calc bytecode, monster sequence, derived state-ID, and player-to-monster mode tables
 * hydrated directly onto `sgptDataTables` (`0x6FDEFED8`) and `D2Common` `.rdata` (`0x6FDE3088`).
 *
 * Pure browser-isomorphic TypeScript:
 * - Zero Node built-ins (`node:*`), zero external imports outside `src/d2kern-113c/`.
 * - Zero `Array.prototype.sort` / `toSorted` calls (Rule 12 compliant).
 * - Byte-for-byte identical to the compiled 1.13c MPQ tables (`Patch_D2.mpq`) and `D2Common.dll`.
 */

import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { DATATABLES_OFF_113C } from '../common/inline-helpers.ts'
import { PLR_TO_MON_MODE_TABLE_VA_113C } from '../common/skills.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'

export const SKILLS_TXT_COUNT_113C = 357
export const SKILLDESC_TXT_COUNT_113C = 221
export const MISSILES_TXT_COUNT_113C = 684
export const SKILL_CODE_SIZE_113C = 5891
export const SKILLDESC_CODE_SIZE_113C = 4252
export const MISSILE_CODE_SIZE_113C = 196
export const MONSEQ_TXT_COUNT_113C = 1010
export const MONSEQ_TABLE_COUNT_113C = 60
export const OVERLAY_TXT_COUNT_113C = 293

/** `D2Common.dll` `.rdata` `PLR_TO_MON_MODE` (`0x6FDE3088`, 20 int32 entries). */
export const PLR_TO_MON_MODE_DATA_113C: readonly number[] = [
  0, 1, 2, 15, 3, 1, 2, 4, 5, 6,
  7, 4, 11, 8, 9, 10, 11, 12, 14, 13,
]

/** Derived `sgpt+0xBA4` `pClassSkillCount` (`uint32[7]`, stride `+0xBA8 = 30`). */
const CLASS_SKILL_COUNTS_113C: readonly number[] = [
  30, 30, 30, 30, 30, 30, 30,
]

/** Derived `sgpt+0xBAC` `pClassSkillList` (`uint16[7 * 30]`). */
const CLASS_SKILL_LIST_113C: readonly number[] = [
  6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35,
  36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50,
  51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65,
  66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80,
  81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95,
  96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110,
  111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125,
  126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140,
  141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155,
  221, 222, 223, 224, 225, 226, 227, 228, 229, 230, 231, 232, 233, 234, 235,
  236, 237, 238, 239, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250,
  251, 252, 253, 254, 255, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265,
  266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280,
]

/** Derived `sgpt+0xBB0/+0xBB4` passive/aura skill ID list (`uint16[29]`). */
const PASSIVE_AURA_SKILLS_113C: readonly number[] = [
  9, 13, 18, 23, 29, 33, 37, 61, 63, 65, 69, 79, 89, 100, 105,
  108, 110, 127, 128, 129, 134, 135, 136, 141, 145, 148, 153, 252, 263,
]

/** Derived `States.bin` state-ID arrays (`sgpt+0x16C..+0x190`, `uint16[]`). */
const STATES_PROGRESSIVE_113C: readonly number[] = [
  122, 123, 124, 125, 126, 127,
]
const STATES_AURA_113C: readonly number[] = [
  9, 19, 23, 27, 55, 56, 57, 58, 59, 60, 61, 89, 113,
  114, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 141, 156,
]
const STATES_TRANSFORM_113C: readonly number[] = [
  63, 93, 119, 139, 140, 176, 177,
]
const STATES_CURSE_113C: readonly number[] = [
  47, 62, 88, 143, 144, 150,
]
const STATES_INIT_113C: readonly number[] = [
  16, 31,
]

/** Derived `MonSeqTable` (`sgpt+0xB84/+0xB88` = `0x6FDF0A5C`/`0x6FDF0A60`): `[relByteOffsetIntoMonSeqTxt, nFrames]`. */
const MONSEQ_TABLE_REL_113C: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [6, 15], [96, 14], [180, 8], [228, 10], [288, 13],
  [366, 16], [462, 17], [564, 11], [630, 17], [732, 18], [840, 14],
  [924, 17], [1026, 12], [1098, 12], [1170, 13], [1248, 18], [1356, 20],
  [1476, 8], [1524, 31], [1710, 20], [1830, 7], [1872, 5], [1902, 9],
  [1956, 17], [2058, 13], [2136, 21], [2262, 3], [2280, 22], [2412, 18],
  [2520, 1], [2526, 14], [2610, 20], [2730, 26], [2886, 17], [2988, 31],
  [3174, 13], [3252, 10], [3312, 16], [3408, 54], [3732, 15], [3822, 28],
  [3990, 17], [4092, 14], [4176, 35], [4386, 33], [4584, 15], [4674, 8],
  [4722, 14], [4806, 16], [4902, 17], [5004, 17], [5106, 14], [5190, 23],
  [5328, 22], [5460, 16], [5556, 17], [5658, 12], [5730, 32], [5922, 23],
]

function decodeBase64Bytes113c(b64: string): Uint8Array {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const lut = new Int16Array(128)
  lut.fill(-1)
  for (let i = 0; i < 64; i++) lut[alpha.charCodeAt(i)] = i
  let pad = 0
  if (b64.endsWith('==')) pad = 2
  else if (b64.endsWith('=')) pad = 1
  const outLen = ((b64.length * 3) >>> 2) - pad
  const out = new Uint8Array(outLen)
  let o = 0
  for (let i = 0; i < b64.length; i += 4) {
    const c0 = lut[b64.charCodeAt(i)]!
    const c1 = lut[b64.charCodeAt(i + 1)]!
    const c2 = b64.charCodeAt(i + 2) === 61 ? 0 : lut[b64.charCodeAt(i + 2)]!
    const c3 = b64.charCodeAt(i + 3) === 61 ? 0 : lut[b64.charCodeAt(i + 3)]!
    const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
    if (o < outLen) out[o++] = (v >>> 16) & 0xff
    if (o < outLen) out[o++] = (v >>> 8) & 0xff
    if (o < outLen) out[o++] = v & 0xff
  }
  return out
}

// Pure RFC 1951 raw DEFLATE inflater (zero Node built-ins, zero Array.prototype.sort)
const LEN_BASE_113C = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
])
const LEN_EXTRA_113C = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
])
const DIST_BASE_113C = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
])
const DIST_EXTRA_113C = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
])
const CL_ORDER_113C = new Uint8Array([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
])

interface HuffTree113c {
  readonly counts: Int32Array
  readonly symbols: Uint16Array
}

function buildHuffTree113c(lengths: Uint8Array, offset: number, count: number): HuffTree113c {
  const counts = new Int32Array(16)
  for (let i = 0; i < count; i++) {
    counts[lengths[offset + i]!] = (counts[lengths[offset + i]!]! + 1) | 0
  }
  counts[0] = 0
  const offsets = new Int32Array(16)
  let total = 0
  for (let bits = 1; bits <= 15; bits++) {
    offsets[bits] = total
    total = (total + counts[bits]!) | 0
  }
  const symbols = new Uint16Array(total)
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[offset + sym]!
    if (len !== 0) {
      const idx = offsets[len]!
      symbols[idx] = sym
      offsets[len] = (idx + 1) | 0
    }
  }
  return { counts, symbols }
}

const FIXED_LIT_LENGTHS_113C = (() => {
  const arr = new Uint8Array(288)
  for (let i = 0; i <= 143; i++) arr[i] = 8
  for (let i = 144; i <= 255; i++) arr[i] = 9
  for (let i = 256; i <= 279; i++) arr[i] = 7
  for (let i = 280; i <= 287; i++) arr[i] = 8
  return arr
})()
const FIXED_DIST_LENGTHS_113C = (() => {
  const arr = new Uint8Array(32)
  arr.fill(5)
  return arr
})()
const FIXED_LIT_TREE_113C = buildHuffTree113c(FIXED_LIT_LENGTHS_113C, 0, 288)
const FIXED_DIST_TREE_113C = buildHuffTree113c(FIXED_DIST_LENGTHS_113C, 0, 32)

function inflateRaw113c(src: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen)
  let outPos = 0
  let bytePos = 0
  let bitBuf = 0
  let bitCnt = 0

  const readBits = (n: number): number => {
    while (bitCnt < n) {
      if (bytePos >= src.length) {
        throw new Error('inflateRaw113c: unexpected EOF in deflate stream')
      }
      bitBuf |= src[bytePos++]! << bitCnt
      bitCnt += 8
    }
    const val = bitBuf & ((1 << n) - 1)
    bitBuf >>>= n
    bitCnt -= n
    return val
  }

  const decodeSym = (tree: HuffTree113c): number => {
    let code = 0
    let first = 0
    let index = 0
    const { counts, symbols } = tree
    for (let len = 1; len <= 15; len++) {
      if (bitCnt === 0) {
        if (bytePos >= src.length) {
          throw new Error('inflateRaw113c: unexpected EOF decoding Huffman symbol')
        }
        bitBuf = src[bytePos++]!
        bitCnt = 8
      }
      code |= bitBuf & 1
      bitBuf >>>= 1
      bitCnt -= 1
      const c = counts[len]!
      if (code - c < first) {
        return symbols[index + (code - first)]!
      }
      index += c
      first = (first + c) << 1
      code <<= 1
    }
    throw new Error('inflateRaw113c: invalid Huffman code')
  }

  let bfinal = 0
  while (bfinal === 0) {
    bfinal = readBits(1)
    const btype = readBits(2)
    if (btype === 0) {
      bitBuf = 0
      bitCnt = 0
      const len = src[bytePos]! | (src[bytePos + 1]! << 8)
      const nlen = src[bytePos + 2]! | (src[bytePos + 3]! << 8)
      bytePos += 4
      if (((len ^ nlen) & 0xffff) !== 0xffff) {
        throw new Error('inflateRaw113c: stored block length mismatch')
      }
      out.set(src.subarray(bytePos, bytePos + len), outPos)
      bytePos += len
      outPos += len
    } else if (btype === 1 || btype === 2) {
      let litTree = FIXED_LIT_TREE_113C
      let distTree = FIXED_DIST_TREE_113C
      if (btype === 2) {
        const hlit = readBits(5) + 257
        const hdist = readBits(5) + 1
        const hclen = readBits(4) + 4
        const clLens = new Uint8Array(19)
        for (let i = 0; i < hclen; i++) {
          clLens[CL_ORDER_113C[i]!] = readBits(3)
        }
        const clTree = buildHuffTree113c(clLens, 0, 19)
        const total = hlit + hdist
        const lengths = new Uint8Array(total)
        let idx = 0
        while (idx < total) {
          const sym = decodeSym(clTree)
          if (sym < 16) {
            lengths[idx++] = sym
          } else if (sym === 16) {
            const rep = readBits(2) + 3
            const prev = idx > 0 ? lengths[idx - 1]! : 0
            for (let r = 0; r < rep; r++) lengths[idx++] = prev
          } else if (sym === 17) {
            const rep = readBits(3) + 3
            for (let r = 0; r < rep; r++) lengths[idx++] = 0
          } else {
            const rep = readBits(7) + 11
            for (let r = 0; r < rep; r++) lengths[idx++] = 0
          }
        }
        litTree = buildHuffTree113c(lengths, 0, hlit)
        distTree = buildHuffTree113c(lengths, hlit, hdist)
      }
      while (true) {
        const sym = decodeSym(litTree)
        if (sym < 256) {
          out[outPos++] = sym
        } else if (sym === 256) {
          break
        } else {
          const li = sym - 257
          const length = LEN_BASE_113C[li]! + (LEN_EXTRA_113C[li]! > 0 ? readBits(LEN_EXTRA_113C[li]!) : 0)
          const di = decodeSym(distTree)
          const dist = DIST_BASE_113C[di]! + (DIST_EXTRA_113C[di]! > 0 ? readBits(DIST_EXTRA_113C[di]!) : 0)
          for (let k = 0; k < length; k++) {
            out[outPos] = out[outPos - dist]!
            outPos++
          }
        }
      }
    } else {
      throw new Error(`inflateRaw113c: invalid block type ${btype}`)
    }
  }
  if (outPos !== expectedLen) {
    throw new Error(`inflateRaw113c: decoded ${outPos} bytes, expected ${expectedLen}`)
  }
  return out
}

function inflateBase64Bytes113c(b64: string, expectedLen: number): Uint8Array {
  return inflateRaw113c(decodeBase64Bytes113c(b64), expectedLen)
}

// Packed raw-DEFLATE base64 official 1.13c compiled binary payloads
const SKILLS_BIN_B64_113C =
  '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' +
  'zzopL3aSCRX6WZeZez+e7MNtkvujpxLi+0nYsRMDo8ad9mt6AjsP8ewE5OyMh6VSdjYo38/aYI6km+CR3WlEjDUTzpI90O78hGcn' +
  'Ymd3luWwO32gPPVOb+gD7tjpg5hpZ+xTEnLPU1lp7PyvC3Z2rAitPKSqlT1iZzPpZ2ngpG7wsApgx5r1636/ZXeq7Lhn52EXefTK' +
  '9VlVu5MPOz91pXdOrIj4zvQqO56w84grdpZXVGzwQrOPPqrqs/Jg52eu8lkyrXy/8vU79wvqd5LBqt0phJ1HXcR3AOqldudV5eM7' +
  '1ryGNKObKICdoYnq+Kyfu2JHnkefIWFnVI6Ycm2J5oybIbA7d2ve2p3JPYydx1yxU1l1g16z09PszuOu2JHpnaQm0ztjkd3ZQYF8' +
  'VuYWGo87PWQnQJa39KB81hOu2GmS2p3Vyuud1Vlzxt1ZtTsFsfMLV+xEpOxsUp4dawup4q8rQCtPQLZ050TPHtu3xRU7h0vZeVN5' +
  'dqwt3MmD2OBkxM30Hs7Ok/ifoLP6nfHGTN5Cdh5Qnh26hR0wkezD1z4xO7Mc1u/sgT43l3y2owey8xTPTtTO7qyoqLjylz5v9c5W' +
  'xdjBqV4613xU0OKChr+Hz3In02TsPM2zE8lPK/9Yebvz4yyt/H8es9PT7M4zrvJZR0jZ+R/mt3sz7+5FbPo+0n76/iUaY2Nt4c40' +
  'H+PPn52FCf4OtkbfvLkHsfOsK7tzpJSdnyhvd6wtnOSB3TnUdU5Cc8zOnVAe7DzHs5NINcl+dwIcVQF6ZxjsQvbhG9fsWBWlh3Hs' +
  '4POLbw6OP4Fv5YDnHA55aHdwXGGARLeIWinYeZ5nJ2Znd45Wip39NShIK/+7qncKYmcrp3dikXzugfSF8jUYX5T5HCr4rNB7TDhp' +
  'pWDnl57ks15Unp0Xq/PveM7OC67YqdacVtmxHi/y7CRSveW/fIyUnT6a6uxYWzjZA3ZWVGu/4FfZ7PSR//KxUnbW+VRnx9rCXck+' +
  '/C1QtTuFsPOSq9igfN6vY5WP7xybNe+XVYPRX5Fad39ZsfNytt0ZKPvdneC4CtA7w2GKBz7rKOSzjkXtBOK74kW2OzicECDPThr9' +
  'Ffo9v8OGv7fVITu/5vvo0Xz66P9Wvp/17wrpoxcyb6DXdmebJ+x8rjw7n1fZ8Zyd3/A+y3b+nZQjn7WJeX0ysekrJbnQGJTaZ1l7' +
  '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' +
  'rsdnfVOd9wv+Hw=='

const SKILLDESC_BIN_B64_113C =
  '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' +
  'L/lX/JDp8WdHgPnT8vhQGn/WG3n2xIdf8PLRjcDx4TUqPtfh8w3QAGigBez2gA/i58zD/Gv+DT/izZ8fhN+6vUJI6/O39fJxecZ/' +
  '5otaPqXoXZTqEPLwOczXqeZ3huiU91HVvnH4/Dj0JDQNekZ1fGSIzJ4IcN5eOX+j7lH+Lf+Of2/CfhxOqX23iT4VjPjmbuhm+waN' +
  'sJ/F9T4f4JoXRMFOFob4HWVy/kb+Mf4D/5H/pPHPCQkJwuv4rmXQamgptAIq9X6/ze7UGd9oVtS0qElY4xvH+GqVf16P33gX2gBt' +
  'ClCeLdi/zUKftE9e/6fgZ/4LP85PmBt/FvTGnyNf3+ZjlHt3hdj2w/bL+Rvir/w3/js/aco/15f8T657/Nnbf/e0W+lFX7o8/fcv' +
  'AvTft7nP/ZVv0Xl+U5mKzw/4fNpnXyrqtROqIIbH0Rbi+Z+AD/oX9BT/g//JT5vh4+yWqo2f97siz2+hKEOWGLn9ZEfwHQfk/I3q' +
  'f/H/8b/5GVP9i0yd5zNG4/73amLsxzg+BR84kNpn+T9cKLIVRad/sTcq/YuauJbWUIcYcvpMzt9oZS9yFCUUJYIP9RvfQOmFbri+' +
  'XtBV0CVQb6gIOs/eyt7a3b/Iba/OD5dapxNieftU4lrKl/J9/Jg3Pzy3qH7R22KO9wx70SrXQXig1d74py9+ox90EzQYmqDDaQr2' +
  'TYWehmZCz+mc0x/7boFGQpPCZP25/L/cPsclv8K3H83wYVTXl4j19n8='

const MISSILES_BIN_B64_113C =
  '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' +
  'XeeaF/QRB6OrccyoOaObRuWjoy3Y3kEY/X8='

const SKILL_CODE_B64_113C =
  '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'

const SKILLDESC_CODE_B64_113C =
  'pVdLjxxFDHZ1e8c1j+2u6Zmd7AKJkksSAhf2wKCQIzmtFLishHIgiIwQXPbCJUJEyg/gzG/iZyBxQSAkLggJOGC7Hl3V07OKhNRT' +
  'U+V62P7ssl00AzLoyCzJdA6o9v1K+hVgC4iAyxNAHhht+VuPrKNTBAM8AYSyNOyOX1iUjoR4IneOsV7KodynXThhsB1XkdJEIXij' +
  'RYfTldtbvI4U0M/hzOG8F06n6Siu4LmuUI6ZSWszlqIszjqlT3XUKXvp0Fv0tqmx7aG4H44bygXjqISpAGBVTqQPaUfnwokeSeuE' +
  'YUc7lrUq6Q0LElg1tHB0tvJaZP0NLyBRc5YhNc+45nDnkjb9mkJEMSfdH0pxjQj98esMlwoXq/LgirX+UPFtoro5is0QVzaxCLOk' +
  'ZwbCxOA8L+X5a2MFJUfIEPNeuBAwTw3sm5ueKK9Pk72yJd7rnDqVQ6vttO8Tzrip+Fev3MYTyPtevew2QI/J8dGPyZq6Y2dmulIc' +
  'LoRNNp6LimG7bGaOG5WjynU4yW5Nq1TL3ABrkahlDrvo7o4t8jEBH02Xqt4ltSyDGod2S15JT1W2p57O14HXo4iSMPB7wC8B+kz/' +
  'gjQYZZr2N+yjwzjWuuMgagmUIWIDAPCAY7cay14MVXoUVKILlewi0hUY1fBiTMOc4556T8bUMwF/3mG/h4jgJ9exL82SC3NZCHN0' +
  'EkQ5pDl9SUhLM/Gdjjt8rwJN/xdmIs7VxfmcaMD+CEPYXvwvuT2W6HpTzsWUaNN4pjtD5AX6LgZm+jaGkIPkdRYMG7B/g0bjPtcs' +
  'tfVeKj7+vAxK1R6pCFJ3Ae9xy35owfDye6kHZWJL7uE5OTry9xaXfJE39HlKNbhAp1np2Fy/Ll3rir5RgL/o/Uy0HiEXcYAFfM4W' +
  'r4NIYSBLvIgSv+kqQfoyR/rrcfJujDwI1E0pxSKC8hoY8ncUc3+t/Yq+6gFJOdZca4ewKOhelbrLF2uNEIKQqpW3n/2BXefEXzAN' +
  'LQEp326jjNvMNsz0DPAG4OlYB2OxZHTXA/sKfImyjfuv2ew96v2kks9r2m7Vz1cGysNYmOPEZZvlOxOE7onbSOHhw6xIMFHzKurs' +
  'j6MW5zhbygXhokwgYcoxLjxl4dRaykCkeJiFJpOVaKrPUBnoQQ1izekKXceXYuJWPVvpGFiW+GukjZe+8MN9RpynjVcuVYW1HGV/' +
  'qe1PoJnRZ08ZVTKieLH7kyfhevMBkrkwFqp8sv1LDwH7O2hYg7n0JEBClrgLbouclRYzB8q8VgFOcmsxLLkPtbToyPIJbKUrbFmY' +
  'ZsXoBdwigbHsvOlsiJmScnkGW9fp4XkZyVfd/gFy9eyf+ucY47J6LcCexAogAbOHiqj+M0gW0f+QbntLrvfy9/SA8v7mmhBb+rq7' +
  'GcuGXrJcrH05gpmijfxbogjTjBbYXyEFvWF1qvO/HZi3Y6+C7O7z28m/zEDKG2ljeBbBJysyTtNYlx5O9h9lJcWSsqqz3M9q2HiJ' +
  'jSL1HuB5avEdOtfIyWee47v9gPnFKUj0TPggkv0XBq8mjptgkjhobetHmIQTL23H0DASfZ9pzJ3EULnOMODvAdAsnjHLlEreEKrv' +
  'aOCo5k3V75bzfbwdhnjHq3ob8A7gTcBbvf+hN3RpLtLXJ96lMwakluyVerpQ5o+i7zXiqCk06xWbu4EBtPVvVZsxU/b2AyOlkPxx' +
  'hRTKdoE0s7dMWnFa/p+GpFbHF45RnEACgW6W+iKPoXL/B4C9AfhmQCKgUsJjtxVtDNKFdwgZ3uiHfrvIwFbigvNYOv8B'

const MISSILE_CODE_B64_113C =
  'bc5BCoBACAVQJ6e+BFG46greqw7eoht0gNRZDEEg/rf4iNWoGoFiAkdMALDCGJVwplaXpVipKoa/LRdlRZx7SU6d8iU3zp3RXRoX' +
  'p/ZCuyt3xiZPS8CfYnoB'

const MONSEQ_TXT_B64_113C =
  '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' +
  'reVdhHcR3v1u+hz/79d7xgMs8JJ3iCOs9/x/Aw=='


interface DecodedSkillDataTables113c {
  readonly skills: Uint8Array
  readonly skillDesc: Uint8Array
  readonly missiles: Uint8Array
  readonly skillCode: Uint8Array
  readonly skillDescCode: Uint8Array
  readonly missileCode: Uint8Array
  readonly monSeqTxt: Uint8Array
}

let cachedSkillDataTables113c: DecodedSkillDataTables113c | null = null

export function getDecodedSkillDataTables113c(): DecodedSkillDataTables113c {
  if (cachedSkillDataTables113c === null) {
    cachedSkillDataTables113c = {
      skills: inflateBase64Bytes113c(SKILLS_BIN_B64_113C, SKILLS_TXT_COUNT_113C * 0x23c),
      skillDesc: inflateBase64Bytes113c(SKILLDESC_BIN_B64_113C, SKILLDESC_TXT_COUNT_113C * 0x120),
      missiles: inflateBase64Bytes113c(MISSILES_BIN_B64_113C, MISSILES_TXT_COUNT_113C * 0x1a4),
      skillCode: inflateBase64Bytes113c(SKILL_CODE_B64_113C, SKILL_CODE_SIZE_113C),
      skillDescCode: inflateBase64Bytes113c(SKILLDESC_CODE_B64_113C, SKILLDESC_CODE_SIZE_113C),
      missileCode: inflateBase64Bytes113c(MISSILE_CODE_B64_113C, MISSILE_CODE_SIZE_113C),
      monSeqTxt: inflateBase64Bytes113c(MONSEQ_TXT_B64_113C, MONSEQ_TXT_COUNT_113C * 6),
    }
  }
  return cachedSkillDataTables113c
}

function allocAndLoadBytes113c(m: Memory113c, data: Uint8Array): number {
  const ptr = m.alloc(data.byteLength) >>> 0
  const maybeBlock = m as unknown as { loadBlock?: (addr: number, buf: Uint8Array) => void }
  if (typeof maybeBlock.loadBlock === 'function') {
    maybeBlock.loadBlock(ptr, data)
  } else {
    for (let i = 0; i < data.byteLength; i++) {
      m.setU8((ptr + i) >>> 0, data[i]!)
    }
  }
  return ptr
}

function allocAndWriteU16Array113c(m: Memory113c, values: readonly number[]): number {
  const ptr = m.alloc(values.length * 2) >>> 0
  for (let i = 0; i < values.length; i++) {
    m.setU16((ptr + i * 2) >>> 0, values[i]! & 0xffff)
  }
  return ptr
}

function readU32IfLoaded113c(m: Memory113c, va: number): number {
  const addr = va >>> 0
  return hasLoadedU32_113c(m, addr) ? (m.u32(addr) >>> 0) : 0
}

/**
 * Hydrates authentic compiled 1.13c skill, missile, calc bytecode, MonSeq, derived state-ID,
 * class/passive skill, and `PLR_TO_MON_MODE` (`0x6FDE3088`) tables into `sgpt` (`0x6FDEFED8`).
 *
 * Strictly preserves any table already hydrated by a snapshot (each slot is guarded individually
 * so calling this over an already-hydrated 1.13c snapshot is a pure zero-write no-op).
 */
export function hydrateD2GameSkillTablesIntoMemory113c(m: Memory113c, sgptPtr: number): void {
  const sgpt = sgptPtr >>> 0
  if (sgpt === 0) return

  const t = getDecodedSkillDataTables113c()

  // `pSkillCode` (`sgpt+0x040/+0x044/+0x048`, 5,891 B)
  if (readU32IfLoaded113c(m, (sgpt + 0x040) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x044) >>> 0) === 0) {
    const pSkillCode = allocAndLoadBytes113c(m, t.skillCode)
    m.setU32((sgpt + 0x040) >>> 0, pSkillCode)
    m.setU32((sgpt + 0x044) >>> 0, SKILL_CODE_SIZE_113C)
    m.setU32((sgpt + 0x048) >>> 0, SKILL_CODE_SIZE_113C)
  }

  // `pSkillDescCode` (`sgpt+0x04C/+0x050/+0x054`, 4,252 B)
  if (readU32IfLoaded113c(m, (sgpt + 0x04c) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x050) >>> 0) === 0) {
    const pSkillDescCode = allocAndLoadBytes113c(m, t.skillDescCode)
    m.setU32((sgpt + 0x04c) >>> 0, pSkillDescCode)
    m.setU32((sgpt + 0x050) >>> 0, SKILLDESC_CODE_SIZE_113C)
    m.setU32((sgpt + 0x054) >>> 0, SKILLDESC_CODE_SIZE_113C)
  }

  // `pMissileCode` (`sgpt+0x060/+0x064/+0x068`, 196 B)
  if (readU32IfLoaded113c(m, (sgpt + 0x060) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x064) >>> 0) === 0) {
    const pMissileCode = allocAndLoadBytes113c(m, t.missileCode)
    m.setU32((sgpt + 0x060) >>> 0, pMissileCode)
    m.setU32((sgpt + 0x064) >>> 0, MISSILE_CODE_SIZE_113C)
    m.setU32((sgpt + 0x068) >>> 0, MISSILE_CODE_SIZE_113C)
  }

  // Derived `States.bin` state-ID arrays (`sgpt+0x16C..+0x190`)
  if (readU32IfLoaded113c(m, (sgpt + 0x16c) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x170) >>> 0) === 0) {
    m.setU32((sgpt + 0x16c) >>> 0, allocAndWriteU16Array113c(m, STATES_PROGRESSIVE_113C))
    m.setU32((sgpt + 0x170) >>> 0, STATES_PROGRESSIVE_113C.length)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0x174) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x178) >>> 0) === 0) {
    m.setU32((sgpt + 0x174) >>> 0, allocAndWriteU16Array113c(m, STATES_AURA_113C))
    m.setU32((sgpt + 0x178) >>> 0, STATES_AURA_113C.length)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0x17c) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x180) >>> 0) === 0) {
    m.setU32((sgpt + 0x17c) >>> 0, allocAndWriteU16Array113c(m, STATES_TRANSFORM_113C))
    m.setU32((sgpt + 0x180) >>> 0, STATES_TRANSFORM_113C.length)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0x184) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x188) >>> 0) === 0) {
    m.setU32((sgpt + 0x184) >>> 0, allocAndWriteU16Array113c(m, STATES_CURSE_113C))
    m.setU32((sgpt + 0x188) >>> 0, STATES_CURSE_113C.length)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0x18c) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0x190) >>> 0) === 0) {
    m.setU32((sgpt + 0x18c) >>> 0, allocAndWriteU16Array113c(m, STATES_INIT_113C))
    m.setU32((sgpt + 0x190) >>> 0, STATES_INIT_113C.length)
  }

  // `Missiles.bin` (`sgpt+0xB64/+0xB6C` = `0x6FDF0A3C`/`0x6FDF0A44`, 684 × 0x1A4)
  if (
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pMissilesTxt) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nMissilesTxtRecordCount) >>> 0) === 0
  ) {
    const pMissiles = allocAndLoadBytes113c(m, t.missiles)
    m.setU32((sgpt + DATATABLES_OFF_113C.pMissilesTxt) >>> 0, pMissiles)
    m.setU32((sgpt + DATATABLES_OFF_113C.nMissilesTxtRecordCount) >>> 0, MISSILES_TXT_COUNT_113C)
  }

  // `MonSeqTxt` (`sgpt+0xB78/+0xB80`, 1,010 × 6) & `MonSeqTable` (`sgpt+0xB84/+0xB88` = `0x6FDF0A5C`/`0x6FDF0A60`, 60 × 12)
  let pMonSeqTxt = readU32IfLoaded113c(m, (sgpt + 0xb78) >>> 0)
  const nMonSeqTxt = readU32IfLoaded113c(m, (sgpt + 0xb80) >>> 0)
  if (pMonSeqTxt === 0 || (nMonSeqTxt | 0) < MONSEQ_TXT_COUNT_113C) {
    pMonSeqTxt = allocAndLoadBytes113c(m, t.monSeqTxt)
    m.setU32((sgpt + 0xb78) >>> 0, pMonSeqTxt)
    m.setU32((sgpt + 0xb80) >>> 0, MONSEQ_TXT_COUNT_113C)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0xb84) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0xb88) >>> 0) === 0) {
    const pMonSeqTable = m.alloc(MONSEQ_TABLE_COUNT_113C * 12) >>> 0
    for (let i = 0; i < MONSEQ_TABLE_REL_113C.length; i++) {
      const [relOff, nFrames] = MONSEQ_TABLE_REL_113C[i]!
      const rec = (pMonSeqTable + i * 12) >>> 0
      m.setU32(rec, (pMonSeqTxt + relOff) >>> 0)
      m.setU32((rec + 0x04) >>> 0, nFrames >>> 0)
      m.setU32((rec + 0x08) >>> 0, nFrames >>> 0)
    }
    m.setU32((sgpt + 0xb84) >>> 0, pMonSeqTable)
    m.setU32((sgpt + 0xb88) >>> 0, MONSEQ_TABLE_COUNT_113C)
  }

  // `SkillDesc.bin` (`sgpt+0xB8C/+0xB94`, 221 × 0x120)
  if (
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pSkillDescTxt) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nSkillDescTxtRecordCount) >>> 0) === 0
  ) {
    const pSkillDesc = allocAndLoadBytes113c(m, t.skillDesc)
    m.setU32((sgpt + DATATABLES_OFF_113C.pSkillDescTxt) >>> 0, pSkillDesc)
    m.setU32((sgpt + DATATABLES_OFF_113C.nSkillDescTxtRecordCount) >>> 0, SKILLDESC_TXT_COUNT_113C)
  }

  // `Skills.bin` (`sgpt+0xB98/+0xBA0`, 357 × 0x23C)
  if (
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pSkillsTxt) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nSkillsTxtRecordCount) >>> 0) === 0
  ) {
    const pSkills = allocAndLoadBytes113c(m, t.skills)
    m.setU32((sgpt + DATATABLES_OFF_113C.pSkillsTxt) >>> 0, pSkills)
    m.setU32((sgpt + DATATABLES_OFF_113C.nSkillsTxtRecordCount) >>> 0, SKILLS_TXT_COUNT_113C)
  }

  // Derived class skill count/stride/list (`sgpt+0xBA4/+0xBA8/+0xBAC`)
  if (
    readU32IfLoaded113c(m, (sgpt + 0xba4) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xba8) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xbac) >>> 0) === 0
  ) {
    const pClassCounts = m.alloc(CLASS_SKILL_COUNTS_113C.length * 4) >>> 0
    for (let i = 0; i < CLASS_SKILL_COUNTS_113C.length; i++) {
      m.setU32((pClassCounts + i * 4) >>> 0, CLASS_SKILL_COUNTS_113C[i]! >>> 0)
    }
    const pClassList = allocAndWriteU16Array113c(m, CLASS_SKILL_LIST_113C)
    m.setU32((sgpt + 0xba4) >>> 0, pClassCounts)
    m.setU32((sgpt + 0xba8) >>> 0, 30)
    m.setU32((sgpt + 0xbac) >>> 0, pClassList)
  }

  // Derived passive/aura skills (`sgpt+0xBB0/+0xBB4`, 29 × uint16)
  if (readU32IfLoaded113c(m, (sgpt + 0xbb0) >>> 0) === 0 || readU32IfLoaded113c(m, (sgpt + 0xbb4) >>> 0) === 0) {
    m.setU32((sgpt + 0xbb0) >>> 0, PASSIVE_AURA_SKILLS_113C.length)
    m.setU32((sgpt + 0xbb4) >>> 0, allocAndWriteU16Array113c(m, PASSIVE_AURA_SKILLS_113C))
  }

  // `Overlay.bin` record count (`sgpt+0xBC0` = 293, read by `STATES_SetMonsterSkillIconOnUnit113c`)
  if (readU32IfLoaded113c(m, (sgpt + 0xbc0) >>> 0) === 0) {
    m.setU32((sgpt + 0xbc0) >>> 0, OVERLAY_TXT_COUNT_113C)
  }

  // `D2Common.dll` `.rdata` `PLR_TO_MON_MODE` (`0x6FDE3088`, 20 int32 entries)
  let plrToMonLoaded = true
  for (let i = 0; i < PLR_TO_MON_MODE_DATA_113C.length; i++) {
    const va = (PLR_TO_MON_MODE_TABLE_VA_113C + i * 4) >>> 0
    if (!hasLoadedU32_113c(m, va) || (m.u32(va) >>> 0) !== (PLR_TO_MON_MODE_DATA_113C[i]! >>> 0)) {
      plrToMonLoaded = false
      break
    }
  }
  if (!plrToMonLoaded) {
    for (let i = 0; i < PLR_TO_MON_MODE_DATA_113C.length; i++) {
      m.setU32((PLR_TO_MON_MODE_TABLE_VA_113C + i * 4) >>> 0, PLR_TO_MON_MODE_DATA_113C[i]! >>> 0)
    }
  }
}
