/**
 * Unit State Set (`src/client/world/states.ts`).
 *
 * Tracks active 1.13c `States.txt` IDs (`0..183`) on a unit from `0xA7` (DelayedState),
 * `0xA8` (SetState), `0xA9` (EndState), and `0xAA` (AddUnit state bitmasks).
 */

import type { ItemStat } from '../../netproto/index.ts'

export class UnitStateSet {
  private readonly active = new Set<number>()
  private readonly stateStatLists = new Map<number, readonly ItemStat[]>()
  private revisionValue = 0

  /** Monotonic stamp incremented whenever active states or attached state stat lists change. */
  get revision(): number {
    return this.revisionValue
  }

  has(stateId: number): boolean {
    return this.active.has(stateId)
  }

  add(stateId: number, stats?: readonly ItemStat[]): void {
    const had = this.active.has(stateId)
    if (!had) {
      this.active.add(stateId)
      this.revisionValue += 1
    }
    if (stats !== undefined) {
      const prev = this.stateStatLists.get(stateId)
      if (prev !== stats) {
        this.stateStatLists.set(stateId, stats)
        if (had) this.revisionValue += 1
      }
    }
  }

  /** Clears only the attached state stat list while keeping `stateId` active (`D2Common.#10343` at `0x6fb237f5`). */
  removeStateStats(stateId: number): void {
    if (this.stateStatLists.delete(stateId)) {
      this.revisionValue += 1
    }
  }

  remove(stateId: number): void {
    const removedActive = this.active.delete(stateId)
    const removedStats = this.stateStatLists.delete(stateId)
    if (removedActive || removedStats) {
      this.revisionValue += 1
    }
  }

  replaceAll(states: readonly number[]): void {
    if (this.active.size === 0 && this.stateStatLists.size === 0 && states.length === 0) {
      return
    }
    this.active.clear()
    this.stateStatLists.clear()
    for (const s of states) {
      this.active.add(s)
    }
    this.revisionValue += 1
  }

  getStateStats(stateId: number): readonly ItemStat[] | undefined {
    return this.stateStatLists.get(stateId)
  }

  values(): ReadonlySet<number> {
    return this.active
  }

  list(): number[] {
    return Array.from(this.active).sort((a, b) => a - b)
  }

  [Symbol.iterator](): IterableIterator<number> {
    return this.active.values()
  }

  get size(): number {
    return this.active.size
  }

  clear(): void {
    if (this.active.size === 0 && this.stateStatLists.size === 0) return
    this.active.clear()
    this.stateStatLists.clear()
    this.revisionValue += 1
  }
}
