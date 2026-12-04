/**
 * @file tools/oracle/kern-replay/snapshot-loader.ts
 * Standalone 1.13c memory-snapshot hydration helper for unit tests that inspect or validate
 * kernel memory structures without driving the replay loop.
 */

import { hydrateSnapshotKernelTables113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { D2GameStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  REPO_ROOT_113C,
  ensureReplayHydrationAssetsLoaded113c,
  loadSnapshotFile113c,
  snapshotPath113c,
  type Snapshot113c,
} from './replay-113c.ts'

export interface HydratedSnapshotWorld113c {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly bootFrame: number
}

/**
 * Hydrates every recorded block of `snap` into a fresh `SparseMemory113c` at its original
 * virtual address and initializes the kernel data tables without creating a replay runner.
 */
export function loadHydratedSnapshotMemory113c(
  snap: Snapshot113c,
  saveBytes?: Uint8Array,
): HydratedSnapshotWorld113c {
  ensureReplayHydrationAssetsLoaded113c()
  const m = new SparseMemory113c()
  let loaded = 0
  for (const rec of snap.records) {
    for (const b of rec.blocks) {
      if (b.h === null) continue
      m.loadBlock(b.a >>> 0, Uint8Array.from(Buffer.from(b.h, 'hex')))
      loaded++
    }
  }
  if (loaded === 0) throw new Error('snapshot has no readable blocks')
  const pGame = snap.game >>> 0
  const frame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
  if (frame !== snap.frame) {
    throw new Error(`snapshot pGame->dwGameFrame ${frame} != recorded frame ${snap.frame}`)
  }
  hydrateSnapshotKernelTables113c(m, pGame, snap.d2game >>> 0, saveBytes)
  return { m, pGame, bootFrame: frame }
}

export { REPO_ROOT_113C, loadSnapshotFile113c, snapshotPath113c, type Snapshot113c }
