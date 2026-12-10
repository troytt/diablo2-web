/**
 * Official Diablo II: Lord of Destruction v1.13c compiled binary item/drop tables
 * (`UniqueItems`, `SetItems`, `Sets` with dynamic `pSetItem[6]` pointer linking, `Runes`,
 * `Gems`, `Inventory`, `Belts`, compiled `Gamble` + level buckets, `pItemsCode`, `ArmType`,
 * `Composit`, `MonItemPercent`, `UniqueTitle/Prefix/Suffix/Appellation`, `sgpt+0xC6C/+0xC70`,
 * 45 Chest TC pointers) and `D2Common.dll` static `.data`/`.bss` item/grid tables
 * (`0x6FDED354`, `0x6FDED378`, `0x6FDED390`, `0x6FDED888`, `0x6FDEEFA0`, `0x6FDEEFE4`,
 * `0x6FDEF068`, `0x6FDF13A0`, `0x6FDF1488`).
 *
 * Pure browser-isomorphic TypeScript:
 * - Zero Node built-ins (`node:*`), zero external imports outside `src/d2kern-113c/`.
 * - Zero `Array.prototype.sort` / `toSorted` calls (Rule 12 compliant).
 * - Byte-for-byte identical to the compiled 1.13c MPQ tables (`Patch_D2.mpq`, `d2exp.mpq`)
 *   and `D2Common.dll`.
 */

import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { DATATABLES_OFF_113C } from '../common/inline-helpers.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'

export const UNIQUEITEMS_TXT_COUNT_113C = 402
export const SETITEMS_TXT_COUNT_113C = 127
export const SETS_TXT_COUNT_113C = 32
export const RUNES_TXT_COUNT_113C = 169
export const GEMS_TXT_COUNT_113C = 68
export const INVENTORY_TXT_COUNT_113C = 32
export const BELTS_TXT_COUNT_113C = 14
export const GAMBLE_ITEMS_COUNT_113C = 125
export const GAMBLE_LEVEL_BUCKETS_COUNT_113C = 100
export const ITEMS_CODE_SIZE_113C = 158
export const ARMTYPE_TXT_COUNT_113C = 3
export const COMPOSIT_TXT_COUNT_113C = 16
export const MONITEMPERCENT_TXT_COUNT_113C = 2
export const UNIQUETITLE_TXT_COUNT_113C = 16
export const UNIQUEPREFIX_TXT_COUNT_113C = 53
export const UNIQUESUFFIX_TXT_COUNT_113C = 69
export const UNIQUEAPPELLATION_TXT_COUNT_113C = 25
export const CHEST_TC_COUNT_113C = 45
export const CHEST_TC_FIRST_ROW_113C = 385
export const CHEST_TC_TABLE_VA_113C = 0x6fdf089c

export const ITEM_CALC_CB_TABLE_VA_113C = 0x6fded354
export const GRID0_INFO_VA_113C = 0x6fded378
export const GRID1_INFO_VA_113C = 0x6fded390
export const ITEM_GFX_DEF_TABLE_VA_113C = 0x6fded888
export const ITEM_GFX_DEF_TABLE_SIZE_113C = 2268
export const ITEM_GRAPHIC_CELL_TABLE_VA_113C = 0x6fdeefa0
export const CHAR_INV_REC_TABLE_VA_113C = 0x6fdeefe4
export const STACKABLE_POTION_GROUPS_VA_113C = 0x6fdef068
export const ITEM_GFX_CACHE_COUNT_VA_113C = 0x6fdf13a0
export const ITEM_GFX_INIT_FLAG_VA_113C = 0x6fdf1488

/** Compiled `sgGambleDataTables.nLevelBuckets[100]` (`0x6FDEFBF8..0x6FDEFD84`). */
export const GAMBLE_LEVEL_BUCKETS_113C: readonly number[] = [
  2, 10, 11, 17, 18, 25, 27, 32, 36, 39,
  41, 48, 54, 58, 58, 66, 68, 71, 74, 78,
  84, 88, 90, 95, 101, 103, 103, 110, 111, 114,
  115, 116, 118, 120, 121, 122, 122, 123, 123, 123,
  124, 124, 124, 124, 124, 124, 124, 124, 124, 124,
  124, 124, 125, 125, 125, 125, 125, 125, 125, 125,
  125, 125, 125, 125, 125, 125, 125, 125, 125, 125,
  125, 125, 125, 125, 125, 125, 125, 125, 125, 125,
  125, 125, 125, 125, 125, 125, 125, 125, 125, 125,
  125, 125, 125, 125, 125, 125, 125, 125, 125, 125,
]

/** `D2Common.dll` `.data` `ItemCalcCallbackTable` (`0x6FDED354..0x6FDED377`, 36 B = 4×8B + count `4`). */
const D2COMMON_ITEM_CALC_CB_TABLE_113C: readonly number[] = [
  0x6fd73d60, 0x00000002,
  0x6fd73d50, 0x00000002,
  0x6fd767c0, 0x00000002,
  0x6fd77120, 0x00000002,
  0x00000004,
]

/** `D2Common.dll` `.data` `ItemGraphicCellCount=6` + `[0,1,2,3,9,7]` (`0x6FDEEFA0..0x6FDEEFBB`, 28 B). */
const D2COMMON_ITEM_GRAPHIC_CELLS_113C: readonly number[] = [
  6, 0, 1, 2, 3, 9, 7,
]

/** `D2Common.dll` `.data` `CharInvRecCount=7` + 7 `{cls, invRec}` pairs (`0x6FDEEFE4..0x6FDEF01F`, 60 B). */
const D2COMMON_CHAR_INV_RECS_113C: readonly number[] = [
  7,
  0, 0,
  1, 1,
  2, 2,
  3, 3,
  4, 4,
  5, 14,
  6, 15,
]

/** `D2Common.dll` `.data` `StackablePotionGroups` (`0x6FDEF068..0x6FDEF0A3`, 60 B). */
const D2COMMON_STACKABLE_POTION_GROUPS_113C: readonly number[] = [
  2, 0x206c7672, 0x20737672,
  5, 0x2031706d, 0x2032706d, 0x2033706d, 0x2034706d, 0x2035706d,
  5, 0x20317068, 0x20327068, 0x20337068, 0x20347068, 0x20357068,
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

export function inflateBase64Bytes113c(b64: string, expectedLen: number): Uint8Array {
  return inflateRaw113c(decodeBase64Bytes113c(b64), expectedLen)
}

const UNIQUEITEMS_BIN_B64_113C =
  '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'

const SETITEMS_BIN_B64_113C =
  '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' +
  '/wE='

const SETS_RAW_BIN_B64_113C =
  'zVpLT1NBFD4VaHsppTyVN/iIpW5MNCBSwbQChhBJF6KulCgLoq400Whi4gojP8CVOzfuIL7wrRsT' +
  'ExduXLn0j2hJzzR3vtzTye29c+tJvjSHgTtzv/nOY6YQbTvkslH+zDD+ls09bttPwPzX2P/O2M9+' +
  'PyPs+SWL0eGs25/kzxZG1DwNwfy3q+usoFE87aEXjtfPjzGi5gnnL7AfZ9xk/yBjiv0ehi2emuil' +
  'L57Ohbwu9HPw/DH2WxmHwD8A/jj4SZ95RLJmeuV45Qc1Dz4naRgP6hch7nIw3yroqYP9EUbQfZSs' +
  'hV5rPGX4c4kh8WQrzz9mHWf4Pa9DfroDek+EvG+SxemNL57U+AOGLT0lGXPVPFpBAXjJhrxvkiVo' +
  'R+NpwzWvl25t1xu1D6cY8WoerSAH868AbylLcZektxpPjwz7U7TcN0yDnjE/3YL8VAh5PZI59M7x' +
  '4kGKd2VrjLB5Un1uG2MS/CZXvdlFL/t9DFt6aqX3Gk+bZZRqxFXKcr1bhfechzx+A8axv7KlpxR9' +
  '0HhKN7jPvARx18d+B6Of/THGAPw+GepQvTy10UenVr2Jmielp3HGIOg316BzS5o+OX76yJRlvSEP' +
  'VyDu8sDjbMj7Klk7ffbsx6X6YTsuOyHfdFXXWUE31BE8J9viKUNfHC+9SLq2zdNFIU+rfUs1KO46' +
  '6Nn5Na0/r90/EdwH4Xg2YF3OwT7chz5T2RNGEfRWAL8Zzn/xWG39SdZJXzWeVmEd+Jy8QU+m/ssv' +
  'T/cMPBWEflyND7N/OVZBaxlbdfDURRdW1jzODRIPQc9/GYMekaezwFMaeIgDTyYe6o27bjqh8TRh' +
  '0IPSU4GB46WA+QN5WjDoCXmLwd/75U2yHnquxV3CkF+SEO+2+gL1nnPAE+oReUJeSj7XK1kvPdV4' +
  'moU87pQnO8r1uUsYP87rTQvjUz7yFfI0DzyloC/AurLL07aLJ6/1zLieVwRdSLaXvv3XejojxJ3i' +
  'KQN+Hvyw4m4f/dJ4IkO923Tl8KUa3yvVe2+MPK3DPV3K8n2FZH00q+XxGUO9mzDobSOg3kw8Yf+9' +
  'GNH9Uz/90fSUhnswfI7p+72g91PY76P+EkI+UfPlIB/lXXW4FICnAfrpGXfSe5r68aA+6gfz7DLo' +
  'NRdyvpRskH5oPC3DeTzqexV87yLoo7267gqiyk9DtKPxFDUvUn5T+kF9Yf9E0Nfi/yNc9al/yYbp' +
  't8ZT1vJ53OSfhrjHfDRt6AMelnGE176bP0+G1GeO0MKKV37aYkTN0zrUMzxH4fesWB+RV799hGSj' +
  'dNeTp3rPwWHzhPcTeJ+q8lczw1Z++gc='

const RUNES_BIN_B64_113C =
  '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'

const GEMS_BIN_B64_113C =
  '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'

const INVENTORY_BIN_B64_113C =
  '7ZjLK0RxFMfPHdI0pSiasbBSYiVvminUrIwpeaxRrGwm5VEWHiVpJMoKZYGdHaYoFspjQc1GFvwF' +
  'Nh5hwzS+xz23+Q0Wdpqf361v55xv53bvZ+7v/jp3mi2iSRd9HvvIPdlEnYhD8JLwIsiLi4m6EKNQ' +
  'Bbx1qD5CdII6AYXFa+gg8rvsc9W+M+lzo/ZDddVE+egpg0rE8/rQj54YtIv6QjynT/XO0fMO7YhX' +
  'U0QUkOvGUN/xNWqIuuWe9xyvlqjZ8Bpew5uxvHy0WHY8YF4PUR7ySuRNiL3Cm/x2ZKan8t6Q/XwL' +
  'hLcccZn05L11nq/Cq65nXXlzwNuK/BnKRz2tOW8WeEeQX0JRKPEP1jPvVxXIzxAbLcOr1fvrTr2/' +
  'HRry/vQLfPWYl/fsEKXPETOIh5Q+b7whVn2ZS2alT503/orXzJN68y6ijqMvgPpFeDcQj+H5EbeF' +
  'dxPxBhqUOYw5CtEThubEY96oyz5X7fNKXxD1qPD2oR6DesRjjnveP+A98Nq3bM/pUz0f6jboXjzm' +
  'nZfrPsErtWzeLbnnR8czvIbX8GY0bzvyJcvmfZXv317kU8jHEdc0mzdUXq88337hHUCMk568Pkue' +
  'r8Krrmddefn7dwVekOcI6EhzXv7+PeU1rOn30U/rmferCWaHhg2vXu+vO/X+LpB+vL/xmJf37FVK' +
  'nyOuEHOt9HkjJP/xqX3X0qfOG3/FZuZJvXk/AA=='

const BELTS_BIN_B64_113C =
  '7ZWxCQJBEEXnjgsMBMUOrECwEUPBOkTBNkQEGzAXQTAWc00sQIwFK/Bf8NgxdsH12IEP84KXDDs7' +
  'ZmZtZVyYTZWjclNmytLxStk53isXx/gb5eB8GB/Gh/EXytr5MD6MD8eoVgJzSKGqCHNoQnUbsBf4' +
  'E2XufBgfxofzXoTK/2TeC78X9XvYqj8pw9JspJzV3x0/1Jdl4ErpO8bvqR84H8aH8WH8l9JxPowP' +
  '48Ox7uav55DK3fx2Dk25m/++F/hX5VkEH8aH8eG8F593M/+TeS9qfgM='

const GAMBLE_ITEMS_BIN_B64_113C =
  'FdFVUgNREAXQwQMffODu7hIsuCQQSAjusjdYAL4/Tqfq1O07k8pMv6TKk6SO9iRJPpjlgIWyJFmj' +
  '3nwkJ+WpjM+dzHDJqN5AlnW9Q66RJq8vUjBXMcW9fkWJ+LlGNgydMscSY3wyRz+v7nfLDJvmNMd0' +
  '6dfygWrzF4ec6dOyCaslW3pRfsc7sq2fMB/Pkz1ymRkGqGGcn9idHd9Z5YUKvZkVdvVzes2P8oZW' +
  '8y+DsRcF157JxzPkRJwtqThPVvnjzb09hswtVNLHbewqL+SwrOXJvM9KnG+cCcXYSbbF/2cekaXY' +
  'Pc5Ez5LjnX8='

const ITEMS_CODE_BIN_B64_113C =
  'Y2dl4HjHxMDRIQym2Y0Y2LkY2JXBKAWEEKIcBxgY2OVAiGMBkGUDQhyrGWDqgLIcW6CYgZGBwwGK' +
  'G4AqREAIzNIAITArAIRALI5pUAxi/4LiF8wM7JIMAA=='

const ARMTYPE_BIN_B64_113C =
  '88ksSWXAA3IySxTQxXxTUzJLc3HryU1NwdDjkZpYVonHnoyySgw9AA=='

const COMPOSIT_BIN_B64_113C =
  'fdBLCoMwFEbhLMUt+HYaKDSDjKIbCG2qAVuLun+cm5x7hxc+Dvwm+LcSzjyK4v6btv3YBDO51Ngw' +
  'H1LHPlPj4rycev+ScTrX+UhEWQ0d4380hDP5jkCUzZhxiWEV1h5z5h9e0a8lmhJNhaZCU6Op0TRo' +
  'GjQtmhZNh6ZD06Pp0QxohtRc'

const MONITEMPERCENT_BIN_B64_113C =
  'Y2AQYWAAYgA='

const UNIQUETITLE_BIN_B64_113C =
  '4xTlxAsB'

const UNIQUEPREFIX_BIN_B64_113C =
  'BcHXAoEAAADA9/t4OyGEyB5lZcuXuauoqqlraGoJtIU6unoifQNDsZGxicTUTGpuYWllbWNrZ+8g' +
  'kzs6Obu4KtzcPTy9vH18lX7+'

const UNIQUESUFFIX_BIN_B64_113C =
  'BcGJUgEAFABAKTH7/v+LyBXl6nCWo6koikRJ7GblXMgrKCopu1RRdeVaTV1DU8uNW3futXV09fQN' +
  'PHg0NDI28eTZi1dTM2/ezS18+LS08mXt28bWj187f/b+HSTiJJJxGmeRivNIRyaO'

const UNIQUEAPPELLATION_BIN_B64_113C =
  'BcG3AYAgAACwWQMK2BD7/0+adHoE0WCUZMVktlhtql1zOF1uj9fnBw=='

const ITEM_GFX_DEF_TABLE_B64_113C =
  'TZXNstwmEIVvkgewq7Jx/JNgx3a5klXGiwyPI6QRyIIZRjCCe58+0OeoKgvVV900Ag7d9NPT09NP' +
  '7fNLVp3hMgnd/iwch6i+NKYVdD4IZ+eF1sEet6swpBV2vKhfOv0q3G5GeH8sQn8ZhM6DKT8Qd7Ww' +
  'R4/57io0W4I/wh99Fs5+EtrsYD8wbh6j+rmvs1nh2s7XmW8FfuvV675f0pHeZPWq+0lHeuPVr+IH' +
  'HWl4fpOc/DfFVViuk/qt8blchYYcvVEf+vyhqr97fJrU73LeIAzDqD43DvWi3sv5RvF7xs1Nrz7u' +
  'pqD+6Os4cGz6YBy0TaevwiS80b7RnuymVOf370JLTgv8P4Zdfex+D8bFC0ePfdpj33ETf94Wxq3C' +
  'w59MUe9EPzAZQxtMKau3cj5wJM3hbzq9F32e1ae+7gLbZNANXvxheIgOscV/+p/fVaP+7P8h86F7' +
  'HOUektmge1vvs6wT1RvRLVAvMK+z+quv2/JNyf5wfpOK8OSgu2l18FHyA+cdj3MXnpssxzl5PjNs' +
  'OB/tjfsN5ItBfQ4tTuonR9RD8JJvNqM+hvuuvvV1yZ15msmdeZ7Jnfmdybnlp+gRF+7Li17+YkWv' +
  'O+vuxH0W0rb87vrZgPws1Mcu1OXQremo5N4j8oZM7b3o3G8P0aGkUbi2vJL4mJGPzf9GxnFPjjqG' +
  'NAvd7GR97QbZl+b+9Il2iGCh7UlzMIOWtl0Yj/rVzwU0pCXbeyXrcn/6nsBCtv3KOPXRAfmmZ84r' +
  '3HfQoA38H/TTKZC4Hz3jXdAj8lcbxrH+dYH++uQYx/mW40bzP/yfZfxkRW89QXe94j3QLX+EeZU6' +
  '0HmQvNCGtjnD/jHIPemI90AnDVq8H7rlKfwbbdKQKXM+55l/JQ/0fgPTGYwD6DRYkC/nplfPg7Mn' +
  'R9KQhUyow7MjPTmSbR34yVRoH6xSl+dAOnIDK/tmZd+s7JuVfbOyb1T2zcq+WdkfK/tjZX+s7I+V' +
  '/bGyP1b2x8r+WNkfK+u0sj9W9sfK/lj5jlS+I5X9svI9qeyblX2zsm/Wdn9Cb+X9qDsZyEw6sun6' +
  'SuLIQGbSgS8trr9PLzsZyEw6sLb7hl7ot5X99j7/I/Vyn0/Cd+2x/A8='

interface DecodedItemDataTables113c {
  readonly uniqueItems: Uint8Array
  readonly setItems: Uint8Array
  readonly setsRaw: Uint8Array
  readonly runes: Uint8Array
  readonly gems: Uint8Array
  readonly inventory: Uint8Array
  readonly belts: Uint8Array
  readonly gambleItems: Uint8Array
  readonly itemsCode: Uint8Array
  readonly armType: Uint8Array
  readonly composit: Uint8Array
  readonly monItemPercent: Uint8Array
  readonly uniqueTitle: Uint8Array
  readonly uniquePrefix: Uint8Array
  readonly uniqueSuffix: Uint8Array
  readonly uniqueAppellation: Uint8Array
  readonly itemGfxDefTable: Uint8Array
}

let cachedItemDataTables113c: DecodedItemDataTables113c | null = null

function getDecodedItemDataTables113c(): DecodedItemDataTables113c {
  if (cachedItemDataTables113c === null) {
    cachedItemDataTables113c = {
      uniqueItems: inflateBase64Bytes113c(UNIQUEITEMS_BIN_B64_113C, UNIQUEITEMS_TXT_COUNT_113C * 0x14c),
      setItems: inflateBase64Bytes113c(SETITEMS_BIN_B64_113C, SETITEMS_TXT_COUNT_113C * 0x1b8),
      setsRaw: inflateBase64Bytes113c(SETS_RAW_BIN_B64_113C, SETS_TXT_COUNT_113C * 0x128),
      runes: inflateBase64Bytes113c(RUNES_BIN_B64_113C, RUNES_TXT_COUNT_113C * 0x120),
      gems: inflateBase64Bytes113c(GEMS_BIN_B64_113C, GEMS_TXT_COUNT_113C * 0xc0),
      inventory: inflateBase64Bytes113c(INVENTORY_BIN_B64_113C, INVENTORY_TXT_COUNT_113C * 0xf0),
      belts: inflateBase64Bytes113c(BELTS_BIN_B64_113C, BELTS_TXT_COUNT_113C * 0x108),
      gambleItems: inflateBase64Bytes113c(GAMBLE_ITEMS_BIN_B64_113C, GAMBLE_ITEMS_COUNT_113C * 4),
      itemsCode: inflateBase64Bytes113c(ITEMS_CODE_BIN_B64_113C, ITEMS_CODE_SIZE_113C),
      armType: inflateBase64Bytes113c(ARMTYPE_BIN_B64_113C, ARMTYPE_TXT_COUNT_113C * 0x34),
      composit: inflateBase64Bytes113c(COMPOSIT_BIN_B64_113C, COMPOSIT_TXT_COUNT_113C * 0x34),
      monItemPercent: inflateBase64Bytes113c(MONITEMPERCENT_BIN_B64_113C, MONITEMPERCENT_TXT_COUNT_113C * 4),
      uniqueTitle: inflateBase64Bytes113c(UNIQUETITLE_BIN_B64_113C, UNIQUETITLE_TXT_COUNT_113C * 2),
      uniquePrefix: inflateBase64Bytes113c(UNIQUEPREFIX_BIN_B64_113C, UNIQUEPREFIX_TXT_COUNT_113C * 2),
      uniqueSuffix: inflateBase64Bytes113c(UNIQUESUFFIX_BIN_B64_113C, UNIQUESUFFIX_TXT_COUNT_113C * 2),
      uniqueAppellation: inflateBase64Bytes113c(UNIQUEAPPELLATION_BIN_B64_113C, UNIQUEAPPELLATION_TXT_COUNT_113C * 2),
      itemGfxDefTable: inflateBase64Bytes113c(ITEM_GFX_DEF_TABLE_B64_113C, ITEM_GFX_DEF_TABLE_SIZE_113C),
    }
  }
  return cachedItemDataTables113c
}

function allocAndLoadBytes113c(m: Memory113c, data: Uint8Array): number {
  const ptr = m.alloc(data.byteLength) >>> 0
  writeBytesToAddr113c(m, ptr, data)
  return ptr
}

function writeBytesToAddr113c(m: Memory113c, va: number, data: Uint8Array): void {
  const base = va >>> 0
  const maybeBlock = m as unknown as { loadBlock?: (addr: number, buf: Uint8Array) => void }
  if (typeof maybeBlock.loadBlock === 'function') {
    maybeBlock.loadBlock(base, data)
  } else {
    for (let i = 0; i < data.byteLength; i++) {
      m.setU8((base + i) >>> 0, data[i]!)
    }
  }
}

function readU32IfLoaded113c(m: Memory113c, va: number): number {
  const addr = va >>> 0
  return hasLoadedU32_113c(m, addr) ? (m.u32(addr) >>> 0) : 0
}

/**
 * Hydrates all 9 `D2Common.dll` static `.data`/`.bss` item & inventory tables into `m`:
 * - `0x6FDED354..0x6FDED377` (36 B, `ItemCalcCallbackTable`)
 * - `0x6FDED378..0x6FDED38F` (24 B, `Grid0Info` 13x1)
 * - `0x6FDED390..0x6FDED3A7` (24 B, `Grid1Info` 16x1)
 * - `0x6FDED888..0x6FDEE163` (2,268 B, `ItemGfxDefTable`)
 * - `0x6FDEEFA0..0x6FDEEFBB` (28 B, `ItemGraphicCellCount=6`)
 * - `0x6FDEEFE4..0x6FDEF01F` (60 B, `CharInvRecCount=7`)
 * - `0x6FDEF068..0x6FDEF0A3` (60 B, `StackablePotionGroups`)
 * - `0x6FDF13A0..0x6FDF13A3` (4 B `.bss`, `ItemGfxCacheCount`, zero-sentinel past `0x6FDF0BA8[255]`)
 * - `0x6FDF1488..0x6FDF148B` (4 B `.bss`, `ItemGfxInitFlag`)
 *
 * Uses zero-boundary-safe guards so invoking over real 1.13c snapshots (`d2game-datatbls-113c.img.gz`
 * or booted snapshots) performs strictly 0 writes and 0 allocations.
 */
export function hydrateD2CommonItemStaticTables113c(m: Memory113c): void {
  // 1. `0x6FDED354..0x6FDED377` (36 B, `ItemCalcCallbackTable`)
  if (
    !hasLoadedU32_113c(m, ITEM_CALC_CB_TABLE_VA_113C) ||
    m.u32(ITEM_CALC_CB_TABLE_VA_113C) === 0 ||
    !hasLoadedU32_113c(m, 0x6fded374) ||
    m.u32(0x6fded374) === 0
  ) {
    for (let i = 0; i < D2COMMON_ITEM_CALC_CB_TABLE_113C.length; i++) {
      m.setU32((ITEM_CALC_CB_TABLE_VA_113C + i * 4) >>> 0, D2COMMON_ITEM_CALC_CB_TABLE_113C[i]! >>> 0)
    }
  }

  // 2. `0x6FDED378..0x6FDED38F` (24 B, `Grid0Info` 13x1; zero end `0x6FDED37C..0x6FDED38C = 0`)
  if (
    !hasLoadedU32_113c(m, GRID0_INFO_VA_113C) ||
    (m.u32(GRID0_INFO_VA_113C) >>> 0) !== 0x10d ||
    !hasLoadedU32_113c(m, 0x6fded38c)
  ) {
    m.fill(GRID0_INFO_VA_113C, 24, 0)
    m.setU8(GRID0_INFO_VA_113C, 13)
    m.setU8((GRID0_INFO_VA_113C + 1) >>> 0, 1)
  }

  // 3. `0x6FDED390..0x6FDED3A7` (24 B, `Grid1Info` 16x1; zero end `0x6FDED394..0x6FDED3A4 = 0`)
  if (
    !hasLoadedU32_113c(m, GRID1_INFO_VA_113C) ||
    (m.u32(GRID1_INFO_VA_113C) >>> 0) !== 0x110 ||
    !hasLoadedU32_113c(m, 0x6fded3a4)
  ) {
    m.fill(GRID1_INFO_VA_113C, 24, 0)
    m.setU8(GRID1_INFO_VA_113C, 16)
    m.setU8((GRID1_INFO_VA_113C + 1) >>> 0, 1)
  }

  // 4. `0x6FDED888..0x6FDEE163` (2,268 B, `ItemGfxDefTable`; zero start `0x6FDED888 = 0`, NEVER check `0x6FDED888 === 0`!)
  if (
    !hasLoadedU32_113c(m, ITEM_GFX_DEF_TABLE_VA_113C) ||
    !hasLoadedU32_113c(m, 0x6fded88c) ||
    m.u32(0x6fded88c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fdee160) ||
    m.u32(0x6fdee160) === 0
  ) {
    const t = getDecodedItemDataTables113c()
    writeBytesToAddr113c(m, ITEM_GFX_DEF_TABLE_VA_113C, t.itemGfxDefTable)
  }

  // 5. `0x6FDEEFA0..0x6FDEEFBB` (28 B, `ItemGraphicCellCount=6`)
  if (
    !hasLoadedU32_113c(m, ITEM_GRAPHIC_CELL_TABLE_VA_113C) ||
    m.u32(ITEM_GRAPHIC_CELL_TABLE_VA_113C) === 0 ||
    !hasLoadedU32_113c(m, 0x6fdeefb8) ||
    m.u32(0x6fdeefb8) === 0
  ) {
    for (let i = 0; i < D2COMMON_ITEM_GRAPHIC_CELLS_113C.length; i++) {
      m.setU32((ITEM_GRAPHIC_CELL_TABLE_VA_113C + i * 4) >>> 0, D2COMMON_ITEM_GRAPHIC_CELLS_113C[i]! >>> 0)
    }
  }

  // 6. `0x6FDEEFE4..0x6FDEF01F` (60 B, `CharInvRecCount=7`)
  if (
    !hasLoadedU32_113c(m, CHAR_INV_REC_TABLE_VA_113C) ||
    m.u32(CHAR_INV_REC_TABLE_VA_113C) === 0 ||
    !hasLoadedU32_113c(m, 0x6fdef01c) ||
    m.u32(0x6fdef01c) === 0
  ) {
    for (let i = 0; i < D2COMMON_CHAR_INV_RECS_113C.length; i++) {
      m.setU32((CHAR_INV_REC_TABLE_VA_113C + i * 4) >>> 0, D2COMMON_CHAR_INV_RECS_113C[i]! >>> 0)
    }
  }

  // 7. `0x6FDEF068..0x6FDEF0A3` (60 B, `StackablePotionGroups`)
  if (
    !hasLoadedU32_113c(m, STACKABLE_POTION_GROUPS_VA_113C) ||
    m.u32(STACKABLE_POTION_GROUPS_VA_113C) === 0 ||
    !hasLoadedU32_113c(m, 0x6fdef0a0) ||
    m.u32(0x6fdef0a0) === 0
  ) {
    for (let i = 0; i < D2COMMON_STACKABLE_POTION_GROUPS_113C.length; i++) {
      m.setU32((STACKABLE_POTION_GROUPS_VA_113C + i * 4) >>> 0, D2COMMON_STACKABLE_POTION_GROUPS_113C[i]! >>> 0)
    }
  }

  // 8. `0x6FDF13A0..0x6FDF13A3` (4 B `.bss`, `ItemGfxCacheCount = 0`; NEVER check `=== 0`!)
  // `INVENTORY_InitItemGfxCodeTable` (`D2Common.dll:0x6FD6E920`) scans `[s*8 + 0x6FDF0BA8]`
  // at `0x6FD6EBAB` up to `s = 0xFF` (`0x6FDF13A0`), relying on this `.bss` zero-terminator
  // immediately after the 255-slot cache (`0x6FDF0BA8..0x6FDF139F`) to exit the loop and
  // clamp `s >= 0xFF` back to `nextFree` (`0x6FD6EBBF`) before writing `0xFF` at `0x6FD6EC1D`.
  if (!hasLoadedU32_113c(m, ITEM_GFX_CACHE_COUNT_VA_113C)) {
    m.setU32(ITEM_GFX_CACHE_COUNT_VA_113C, 0)
  }

  // 9. `0x6FDF1488..0x6FDF148B` (4 B `.bss`, `ItemGfxInitFlag = 0`; NEVER check `=== 0`!)
  if (!hasLoadedU32_113c(m, ITEM_GFX_INIT_FLAG_VA_113C)) {
    m.setU32(ITEM_GFX_INIT_FLAG_VA_113C, 0)
  }
}

/**
 * Hydrates authentic compiled 1.13c item/drop binary tables onto `sgpt` (`0x6FDEFED8`)
 * and `D2Common` static globals, dynamically relocating `Sets.pSetItem[6]` (`+0x110..+0x127`)
 * and `Sets.nSetItems` (`+0x0C`) against live `SetItems` memory.
 *
 * Strictly preserves any table already hydrated by a snapshot (each slot is guarded individually
 * so invoking over `d2game-datatbls-113c.img.gz` or any real 1.13c snapshot performs 0 writes
 * and 0 allocations). NEVER populates `0x6FDD908C` or `0x6FDE3D00`.
 */
export function hydrateD2GameItemTablesIntoMemory113c(m: Memory113c, sgptPtr: number): void {
  const sgpt = sgptPtr >>> 0
  if (sgpt === 0) return

  const t = getDecodedItemDataTables113c()

  // 1. `UniqueItems` (`sgpt+0xC24` ptr, `sgpt+0xC28` cnt = 402, stride 0x14C)
  if (
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pUniqueItemsTxt) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nUniqueItemsTxtRecordCount) >>> 0) === 0
  ) {
    const pUniqueItems = allocAndLoadBytes113c(m, t.uniqueItems)
    m.setU32((sgpt + DATATABLES_OFF_113C.pUniqueItemsTxt) >>> 0, pUniqueItems)
    m.setU32((sgpt + DATATABLES_OFF_113C.nUniqueItemsTxtRecordCount) >>> 0, UNIQUEITEMS_TXT_COUNT_113C)
  }

  // 2. `SetItems` (`sgpt+0xC18` ptr, `sgpt+0xC1C` cnt = 127, stride 0x1B8) — MUST allocate BEFORE `Sets`!
  let pSetItems = readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0)
  let nSetItems = readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nSetItemsTxtRecordCount) >>> 0)
  let setItemsReallocated = false
  if (pSetItems === 0 || nSetItems === 0) {
    pSetItems = allocAndLoadBytes113c(m, t.setItems)
    m.setU32((sgpt + DATATABLES_OFF_113C.pSetItemsTxt) >>> 0, pSetItems)
    m.setU32((sgpt + DATATABLES_OFF_113C.nSetItemsTxtRecordCount) >>> 0, SETITEMS_TXT_COUNT_113C)
    nSetItems = SETITEMS_TXT_COUNT_113C
    setItemsReallocated = true
  }
  const nSetItemsEffective = Math.min(nSetItems, SETITEMS_TXT_COUNT_113C)

  // 3. `Sets` (`sgpt+0xC0C` ptr, `sgpt+0xC10` cnt = 32, stride 0x128) with live `pSetItem[6]` relocation
  let pSets = readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.pSetsTxt) >>> 0)
  const nSets = readU32IfLoaded113c(m, (sgpt + DATATABLES_OFF_113C.nSetsTxtRecordCount) >>> 0)
  if (pSets === 0 || nSets === 0) {
    const setsBuf = new Uint8Array(t.setsRaw)
    const setsDv = new DataView(setsBuf.buffer, setsBuf.byteOffset, setsBuf.byteLength)
    for (let i = 0; i < nSetItemsEffective; i++) {
      const pItemRec = (pSetItems + i * 0x1b8) >>> 0
      const wSetId = (m.u16((pItemRec + 0x2c) >>> 0) << 16) >> 16
      if (wSetId >= 0 && wSetId < SETS_TXT_COUNT_113C) {
        const setOff = wSetId * 0x128
        const curN = setsDv.getUint32(setOff + 0x0c, true) | 0
        if (curN >= 0 && curN < 6) {
          setsDv.setUint32(setOff + 0x110 + curN * 4, pItemRec >>> 0, true)
          setsDv.setUint32(setOff + 0x0c, (curN + 1) >>> 0, true)
        }
      }
    }
    pSets = allocAndLoadBytes113c(m, setsBuf)
    m.setU32((sgpt + DATATABLES_OFF_113C.pSetsTxt) >>> 0, pSets)
    m.setU32((sgpt + DATATABLES_OFF_113C.nSetsTxtRecordCount) >>> 0, SETS_TXT_COUNT_113C)
  } else if (
    setItemsReallocated ||
    readU32IfLoaded113c(m, (pSets + 0x0c) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (pSets + 0x110) >>> 0) === 0
  ) {
    const nSetsEffective = Math.min(nSets, SETS_TXT_COUNT_113C)
    for (let s = 0; s < nSetsEffective; s++) {
      const setVa = (pSets + s * 0x128) >>> 0
      m.setU32((setVa + 0x0c) >>> 0, 0)
      for (let j = 0; j < 6; j++) {
        m.setU32((setVa + 0x110 + j * 4) >>> 0, 0)
      }
    }
    for (let i = 0; i < nSetItemsEffective; i++) {
      const pItemRec = (pSetItems + i * 0x1b8) >>> 0
      const wSetId = (m.u16((pItemRec + 0x2c) >>> 0) << 16) >> 16
      if (wSetId >= 0 && wSetId < nSetsEffective) {
        const setVa = (pSets + wSetId * 0x128) >>> 0
        const curN = m.u32((setVa + 0x0c) >>> 0) | 0
        if (curN >= 0 && curN < 6) {
          m.setU32((setVa + 0x110 + curN * 4) >>> 0, pItemRec >>> 0)
          m.setU32((setVa + 0x0c) >>> 0, (curN + 1) >>> 0)
        }
      }
    }
  }

  // 4. `Runes` (`0x6FDEFBD4` cnt = 169, `0x6FDEFBD8` ptr, stride 0x120)
  if (readU32IfLoaded113c(m, 0x6fdefbd4) === 0 || readU32IfLoaded113c(m, 0x6fdefbd8) === 0) {
    const pRunes = allocAndLoadBytes113c(m, t.runes)
    m.setU32(0x6fdefbd4, RUNES_TXT_COUNT_113C)
    m.setU32(0x6fdefbd8, pRunes)
  }

  // 5. `Gems` (`0x6FDEFBCC` cnt = 68, `0x6FDEFBD0` ptr, stride 0xC0)
  if (readU32IfLoaded113c(m, 0x6fdefbcc) === 0 || readU32IfLoaded113c(m, 0x6fdefbd0) === 0) {
    const pGems = allocAndLoadBytes113c(m, t.gems)
    m.setU32(0x6fdefbcc, GEMS_TXT_COUNT_113C)
    m.setU32(0x6fdefbd0, pGems)
  }

  // 6. `Inventory` (`0x6FDEFA58` cnt = 32, `0x6FDEFA5C` ptr, stride 0xF0)
  if (readU32IfLoaded113c(m, 0x6fdefa58) === 0 || readU32IfLoaded113c(m, 0x6fdefa5c) === 0) {
    const pInventory = allocAndLoadBytes113c(m, t.inventory)
    m.setU32(0x6fdefa58, INVENTORY_TXT_COUNT_113C)
    m.setU32(0x6fdefa5c, pInventory)
  }

  // 7. `Belts` (`0x6FDF13DC` ptr, 14 × 0x108)
  if (readU32IfLoaded113c(m, 0x6fdf13dc) === 0) {
    const pBelts = allocAndLoadBytes113c(m, t.belts)
    m.setU32(0x6fdf13dc, pBelts)
  }

  // 8. Compiled `Gamble` (`0x6FDEFBF0` cnt = 125, `0x6FDEFBF4` ptr `uint32[125]`, `0x6FDEFBF8..0x6FDEFD84` `nLevelBuckets[100]`)
  if (
    readU32IfLoaded113c(m, 0x6fdefbf0) === 0 ||
    readU32IfLoaded113c(m, 0x6fdefbf4) === 0 ||
    readU32IfLoaded113c(m, 0x6fdefbf8) === 0 ||
    readU32IfLoaded113c(m, 0x6fdefd84) === 0
  ) {
    const pGambleItems = allocAndLoadBytes113c(m, t.gambleItems)
    m.setU32(0x6fdefbf0, GAMBLE_ITEMS_COUNT_113C)
    m.setU32(0x6fdefbf4, pGambleItems)
    for (let i = 0; i < GAMBLE_LEVEL_BUCKETS_113C.length; i++) {
      m.setU32((0x6fdefbf8 + i * 4) >>> 0, GAMBLE_LEVEL_BUCKETS_113C[i]! >>> 0)
    }
  }

  // 9. `pItemsCode` (`sgpt+0x98` ptr, `+0x9C` len = 158, `+0xA0` cap = 158)
  if (
    readU32IfLoaded113c(m, (sgpt + 0x98) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0x9c) >>> 0) === 0
  ) {
    const pItemsCode = allocAndLoadBytes113c(m, t.itemsCode)
    m.setU32((sgpt + 0x98) >>> 0, pItemsCode)
    m.setU32((sgpt + 0x9c) >>> 0, ITEMS_CODE_SIZE_113C)
    m.setU32((sgpt + 0xa0) >>> 0, ITEMS_CODE_SIZE_113C)
  }

  // 10. `ArmType` (`0x6FDF13D4` ptr, 3 × 0x34) & `Composit` (`0x6FDF13D8` ptr, 16 × 0x34)
  if (readU32IfLoaded113c(m, 0x6fdf13d4) === 0) {
    m.setU32(0x6fdf13d4, allocAndLoadBytes113c(m, t.armType))
  }
  if (readU32IfLoaded113c(m, 0x6fdf13d8) === 0) {
    m.setU32(0x6fdf13d8, allocAndLoadBytes113c(m, t.composit))
  }

  // 11. `MonItemPercent` (`sgpt+0xC84` cnt = 2, `sgpt+0xC88` ptr, 2 × 4 B)
  if (
    readU32IfLoaded113c(m, (sgpt + 0xc84) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xc88) >>> 0) === 0
  ) {
    m.setU32((sgpt + 0xc84) >>> 0, MONITEMPERCENT_TXT_COUNT_113C)
    m.setU32((sgpt + 0xc88) >>> 0, allocAndLoadBytes113c(m, t.monItemPercent))
  }

  // 12. `UniqueTitle` (`+0xC8C/+0xC9C`), `UniquePrefix` (`+0xC90/+0xCA0`), `UniqueSuffix` (`+0xC94/+0xCA4`), `UniqueAppellation` (`+0xC98/+0xCA8`)
  if (
    readU32IfLoaded113c(m, (sgpt + 0xc8c) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xc9c) >>> 0) === 0
  ) {
    m.setU32((sgpt + 0xc8c) >>> 0, allocAndLoadBytes113c(m, t.uniqueTitle))
    m.setU32((sgpt + 0xc9c) >>> 0, UNIQUETITLE_TXT_COUNT_113C)
  }
  if (
    readU32IfLoaded113c(m, (sgpt + 0xc90) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xca0) >>> 0) === 0
  ) {
    m.setU32((sgpt + 0xc90) >>> 0, allocAndLoadBytes113c(m, t.uniquePrefix))
    m.setU32((sgpt + 0xca0) >>> 0, UNIQUEPREFIX_TXT_COUNT_113C)
  }
  if (
    readU32IfLoaded113c(m, (sgpt + 0xc94) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xca4) >>> 0) === 0
  ) {
    m.setU32((sgpt + 0xc94) >>> 0, allocAndLoadBytes113c(m, t.uniqueSuffix))
    m.setU32((sgpt + 0xca4) >>> 0, UNIQUESUFFIX_TXT_COUNT_113C)
  }
  if (
    readU32IfLoaded113c(m, (sgpt + 0xc98) >>> 0) === 0 ||
    readU32IfLoaded113c(m, (sgpt + 0xca8) >>> 0) === 0
  ) {
    m.setU32((sgpt + 0xc98) >>> 0, allocAndLoadBytes113c(m, t.uniqueAppellation))
    m.setU32((sgpt + 0xca8) >>> 0, UNIQUEAPPELLATION_TXT_COUNT_113C)
  }

  // 13. Charged/proc skill param shift (`sgpt+0xC6C = 6`) & mask (`sgpt+0xC70 = 0x3F`)
  if (readU32IfLoaded113c(m, (sgpt + 0xc6c) >>> 0) === 0) {
    m.setU32((sgpt + 0xc6c) >>> 0, 6)
  }
  if (readU32IfLoaded113c(m, (sgpt + 0xc70) >>> 0) === 0) {
    m.setU32((sgpt + 0xc70) >>> 0, 0x3f)
  }

  // 14. 45 Chest TC pointers (`sgpt+0x9C4..+0xA74` = `0x6FDF089C..0x6FDF094F`, `pTcEx + (385 + i) * 44`)
  const pTcEx = readU32IfLoaded113c(m, (sgpt + 0x9bc) >>> 0)
  const nTcEx = readU32IfLoaded113c(m, (sgpt + 0x9c0) >>> 0) | 0
  if (pTcEx !== 0 && nTcEx >= CHEST_TC_FIRST_ROW_113C + CHEST_TC_COUNT_113C) {
    for (let i = 0; i < CHEST_TC_COUNT_113C; i++) {
      const slotVa = (sgpt + 0x9c4 + i * 4) >>> 0
      if (readU32IfLoaded113c(m, slotVa) === 0) {
        m.setU32(slotVa, (pTcEx + (CHEST_TC_FIRST_ROW_113C + i) * 44) >>> 0)
      }
    }
  }

  // 15. `D2Common.dll` static `.data`/`.bss` item & inventory tables (incl. `ItemGfxDefTable` `0x6FDED888`)
  hydrateD2CommonItemStaticTables113c(m)
}
