/**
 * Per-`Memory113c` DRLG file-loader hook registry.
 *
 * Isolates DS1 / DT1 loaders by kernel memory instance via a `WeakMap` so
 * concurrent browser/server `Memory113c` instances never collide on global
 * `globalThis.__d2LoadMpq*` slots. Existing MPQ/snapshot harnesses that set
 * `globalThis.__d2LoadMpqDs1` / `__d2LoadMpqDt1Hash` continue to work as a
 * secondary fallback when no per-instance hooks are registered.
 */
import type { Memory113c } from '../../mem/sparse-memory.ts'

export interface DrlgMemoryHooks113c {
  loadMpqDs1?: (m: Memory113c, relPath: string) => Uint8Array | null
  loadMpqDt1Hash?: (m: Memory113c, path: string) => number
}

const DRLG_MEMORY_HOOKS_BY_MEM = new WeakMap<Memory113c, DrlgMemoryHooks113c>()

export function registerDrlgMemoryHooks113c(
  m: Memory113c,
  hooks: DrlgMemoryHooks113c,
): void {
  DRLG_MEMORY_HOOKS_BY_MEM.set(m, hooks)
}

export function getDrlgMemoryHooks113c(
  m: Memory113c,
): DrlgMemoryHooks113c | undefined {
  let cur: (Memory113c & { readonly inner?: Memory113c }) | undefined = m
  for (let depth = 0; cur !== undefined && depth < 16; depth++) {
    const found = DRLG_MEMORY_HOOKS_BY_MEM.get(cur)
    if (found !== undefined) {
      return found
    }
    cur = cur.inner
  }
  return undefined
}

export function unregisterDrlgMemoryHooks113c(m: Memory113c): void {
  DRLG_MEMORY_HOOKS_BY_MEM.delete(m)
}
