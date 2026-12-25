/**
 * Diablo II v1.13c `Fog.dll` `#10211` / `#10215` (`D2TxtLinkStrc`) and `D2Common.dll`
 * `0x6FDCA8BB..0x6FDCAAC9` (`ItemsTxt` linker `0x6FDEFF6C`) pure-kernel primitives.
 *
 * Ground truth: `kb/monsters/d2game-monster-create-0xac-113c.md` §3.
 * - `Fog.#10211` (`0x6FF62720`, `FOG_AllocLinker`): allocates 16-byte zeroed `D2TxtLinkStrc`.
 * - `Fog.#10215` (`0x6FF62930..0x6FF62A5D`, `FOG_AddCodeToLinker`): grows `pEntries` in
 *   `+0x40`-entry chunks, unsigned 32-bit binary search, duplicate-code collision rule
 *   `dwCode = (dwCode + 1) >>> 0` with search restart (`0x6FF62A1A`), shift-right insertion.
 * - `D2Common:0x6FDCA8BB..0x6FDCAAC9`: hydrates `0x6FDEFF6C` from `0x6FDEFB98` (`pItemsTxt`,
 *   stride `0x1A8`, `dwCode` at `+0x80`) for `i = 0 .. *0x6FDEFB94 - 1`.
 */

import { imul32 } from './int-math.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'

export const D2COMMON_ITEMS_TXT_COUNT_VA_113C = 0x6fdefb94
export const D2COMMON_ITEMS_TXT_PTR_VA_113C = 0x6fdefb98
export const D2COMMON_ITEMS_LINKER_PTR_VA_113C = 0x6fdeff6c

const D2_ITEMS_TXT_STRIDE_113C = 0x1a8
const D2_ITEMS_TXT_CODE_OFF_113C = 0x80
const FOG_LINKER_GROW_STEP_113C = 0x40

/**
 * Checks whether all 4 bytes of `[addr, addr + 4)` are readable in `m`.
 * `SparseMemory113c` (and subclasses such as copy-on-write snapshot images) fault on bytes that
 * were never loaded or written; `Heap113c` faults outside its buffer; page-image memories define
 * every address. The probe performs the same byte reads the caller is about to make and reports
 * whether any of them faults.
 */
export function hasLoadedU32_113c(m: Memory113c, addr: number): boolean {
  const base = addr >>> 0
  if (base === 0) return false
  for (let i = 0; i < 4; i++) {
    if (!hasLoadedByte113c(m, (base + i) >>> 0)) return false
  }
  return true
}

/**
 * Checks whether the single byte at `addr` is readable in `m` (see `hasLoadedU32_113c`).
 */
export function hasLoadedByte113c(m: Memory113c, addr: number): boolean {
  const a = addr >>> 0
  if (a === 0) return false
  try {
    m.u8(a)
    return true
  } catch (e) {
    if (
      e instanceof RangeError ||
      (e instanceof Error &&
        !(e instanceof TypeError) &&
        /(?:unloaded byte|outside the heap)/.test(e.message))
    ) {
      return false
    }
    throw e
  }
}

/**
 * `Fog.#10211` (`0x6FF62720` `FOG_AllocLinker`): allocates a 16-byte zeroed `D2TxtLinkStrc`
 * (`{ +0x00: i32 nCount, +0x04: i32 nCapacity, +0x08: u32 pEntries, +0x0C: u32 pTree }`).
 */
export function FOG_AllocLinker113c(m: Memory113c): number {
  const pLinker = m.alloc(0x10) >>> 0
  m.setU32(pLinker, 0)
  m.setU32((pLinker + 0x04) >>> 0, 0)
  m.setU32((pLinker + 0x08) >>> 0, 0)
  m.setU32((pLinker + 0x0c) >>> 0, 0)
  return pLinker
}

/**
 * `Fog.#10215` (`0x6FF62930..0x6FF62A5D` `FOG_AddCodeToLinker`):
 * Inserts `dwCode` into `pLinker` using unsigned 32-bit binary search and shift-right
 * insertion, growing capacity by `+0x40` slots when full and incrementing colliding codes
 * (`dwCode = (dwCode + 1) >>> 0`, restarting search from `[0, nCount)` per `0x6FF62A1A`).
 *
 * Returns the assigned row index (`old nCount`).
 */
export function FOG_AddCodeToLinker113c(
  m: Memory113c,
  pLinker: number,
  dwCode: number,
): number {
  const linker = pLinker >>> 0
  if (linker === 0) {
    throw new Error('FOG_AddCodeToLinker113c: NULL pLinker (Fog.dll 0x6FF62938)')
  }
  if ((m.u32((linker + 0x0c) >>> 0) >>> 0) !== 0) {
    throw new Error('FOG_AddCodeToLinker113c: non-NULL pTree (Fog.dll 0x6FF62971)')
  }

  const nCount = m.u32(linker) | 0
  let nCapacity = m.u32((linker + 0x04) >>> 0) | 0
  let pEntries = m.u32((linker + 0x08) >>> 0) >>> 0

  if (nCapacity <= nCount) {
    const newCapacity = (nCapacity + FOG_LINKER_GROW_STEP_113C) | 0
    const newEntries = m.alloc(imul32(newCapacity, 8)) >>> 0
    for (let i = 0; i < nCount; i++) {
      const srcOff = (pEntries + imul32(i, 8)) >>> 0
      const dstOff = (newEntries + imul32(i, 8)) >>> 0
      m.setU32(dstOff, m.u32(srcOff) >>> 0)
      m.setU32((dstOff + 4) >>> 0, m.u32((srcOff + 4) >>> 0) >>> 0)
    }
    const tailByteOff = (newEntries + imul32(nCapacity, 8)) >>> 0
    m.fill(tailByteOff, FOG_LINKER_GROW_STEP_113C * 8, 0)
    pEntries = newEntries
    nCapacity = newCapacity
    m.setU32((linker + 0x08) >>> 0, pEntries)
    m.setU32((linker + 0x04) >>> 0, nCapacity >>> 0)
  }

  let code = dwCode >>> 0
  let lo = 0
  let hi = nCount
  while (lo < hi) {
    const diff = (hi - lo) | 0
    const mid = (lo + (((diff - (diff >> 31)) | 0) >> 1)) | 0
    const entryCode = m.u32((pEntries + imul32(mid, 8)) >>> 0) >>> 0
    if (code > entryCode) {
      lo = (mid + 1) | 0
    } else if (code < entryCode) {
      hi = mid
    } else {
      // 0x6FF62A1A: inc ebp; jmp 0x6FF629F0 (collision resolution)
      code = (code + 1) >>> 0
      lo = 0
      hi = nCount
    }
  }

  // 0x6FF62A25..0x6FF62A3E: shift entries [lo..nCount) right by 1 slot (memmove)
  for (let i = nCount; i > lo; i--) {
    const srcOff = (pEntries + imul32(i - 1, 8)) >>> 0
    const dstOff = (pEntries + imul32(i, 8)) >>> 0
    m.setU32(dstOff, m.u32(srcOff) >>> 0)
    m.setU32((dstOff + 4) >>> 0, m.u32((srcOff + 4) >>> 0) >>> 0)
  }

  const insOff = (pEntries + imul32(lo, 8)) >>> 0
  m.setU32(insOff, code)
  m.setU32((insOff + 4) >>> 0, nCount >>> 0)
  m.setU32(linker, ((nCount + 1) | 0) >>> 0)
  return nCount
}

/**
 * `D2Common.dll:0x6FDCA8BB..0x6FDCAAC9`:
 * Hydrates `0x6FDEFF6C` (`sgptDataTables_pItemsCodeIndex`) from `0x6FDEFB98` (`pItemsTxt`)
 * and `0x6FDEFB94` (`nItemsTxt`) via `FOG_AllocLinker113c` + `FOG_AddCodeToLinker113c`
 * when `0x6FDEFF6C` is absent, unmapped, or empty (`nCount === 0`).
 *
 * Preserves any already-populated linker (non-zero pointer with loaded `nCount > 0` and
 * loaded `pEntries`). Returns the active `pLinker` VA or `0` if `ItemsTxt` is unloaded.
 */
export function DATATBLS_HydrateItemsLinkerFromItemsTxt113c(m: Memory113c): number {
  if (hasLoadedU32_113c(m, D2COMMON_ITEMS_LINKER_PTR_VA_113C)) {
    const pExisting = m.u32(D2COMMON_ITEMS_LINKER_PTR_VA_113C) >>> 0
    if (pExisting !== 0 && hasLoadedU32_113c(m, pExisting) && hasLoadedU32_113c(m, (pExisting + 0x08) >>> 0)) {
      const existingCount = m.u32(pExisting) | 0
      const existingEntries = m.u32((pExisting + 0x08) >>> 0) >>> 0
      if (existingCount > 0 && existingEntries !== 0 && hasLoadedU32_113c(m, existingEntries)) {
        return pExisting
      }
    }
  }

  if (
    !hasLoadedU32_113c(m, D2COMMON_ITEMS_TXT_COUNT_VA_113C) ||
    !hasLoadedU32_113c(m, D2COMMON_ITEMS_TXT_PTR_VA_113C)
  ) {
    return 0
  }

  const nItems = m.u32(D2COMMON_ITEMS_TXT_COUNT_VA_113C) | 0
  const pItemsTxt = m.u32(D2COMMON_ITEMS_TXT_PTR_VA_113C) >>> 0
  if (nItems <= 0 || pItemsTxt === 0 || !hasLoadedU32_113c(m, (pItemsTxt + D2_ITEMS_TXT_CODE_OFF_113C) >>> 0)) {
    return 0
  }

  const pLinker = FOG_AllocLinker113c(m)
  for (let i = 0; i < nItems; i++) {
    const codeAddr = (pItemsTxt + imul32(i, D2_ITEMS_TXT_STRIDE_113C) + D2_ITEMS_TXT_CODE_OFF_113C) >>> 0
    if (!hasLoadedU32_113c(m, codeAddr)) {
      throw new Error(
        `DATATBLS_HydrateItemsLinkerFromItemsTxt113c: unloaded ItemsTxt record ${i} at 0x${codeAddr.toString(16)}`,
      )
    }
    const dwCode = m.u32(codeAddr) >>> 0
    FOG_AddCodeToLinker113c(m, pLinker, dwCode)
  }

  m.setU32(D2COMMON_ITEMS_LINKER_PTR_VA_113C, pLinker)
  return pLinker
}
