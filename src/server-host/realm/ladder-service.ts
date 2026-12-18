/**
 * Pure closed-realm 4-mode ladder ranking service (`src/server-host/realm/ladder-service.ts`).
 *
 * Maintains `sc_exp`, `hc_exp`, `sc_classic`, and `hc_classic` rankings sorted deterministically
 * by `(level desc, experience desc, updatedAt asc, lowercase name asc)` per SPEC.md §5.5.
 */

import type { CharClassId, D2sDecodedCharacterSave } from '../../netproto/index.ts'
import {
  compareFileTime113c,
  type D2gsRealmLadderUpdateInfo113c,
  type RealmFileTime113c,
} from '../realm-join-113c.ts'
import {
  compareLadderStoredEntries,
  resolveLadderModeFromStatus,
  type LadderStore,
  type RealmClock,
  type RealmLadderEntry,
  type RealmLadderMode,
  type RealmLadderQuery,
  type RealmLadderQueryResult,
  type RealmLadderStoredEntry,
} from './storage-types.ts'

export const DEFAULT_LADDER_LIMIT = 50
export const MAX_LADDER_LIMIT = 200

const FEMALE_CLASSES = new Set<number>([0, 1, 6]) // Amazon, Sorceress, Assassin

/** Computes the classic/expansion 1.13c progression title from status and progression count. */
export function resolveCharacterTitle113c(
  expansion: boolean,
  hardcore: boolean,
  charClass: CharClassId,
  progression = 0,
): string | undefined {
  const female = FEMALE_CLASSES.has(charClass)
  if (expansion) {
    if (progression >= 15) return hardcore ? 'Guardian' : female ? 'Matriarch' : 'Patriarch'
    if (progression >= 10) return hardcore ? 'Conqueror' : 'Champion'
    if (progression >= 5) return hardcore ? 'Destroyer' : 'Slayer'
    return undefined
  }
  if (progression >= 12) return hardcore ? (female ? 'Queen' : 'King') : female ? 'Baroness' : 'Baron'
  if (progression >= 8) return hardcore ? (female ? 'Duchess' : 'Duke') : female ? 'Lady' : 'Lord'
  if (progression >= 4) return hardcore ? (female ? 'Countess' : 'Count') : female ? 'Dame' : 'Sir'
  return undefined
}

/** Shared deterministic filter + sort + paginate helper used by both memory and file stores. */
export function queryLadderEntries(
  allEntries: readonly RealmLadderStoredEntry[],
  filter: RealmLadderQuery,
): RealmLadderQueryResult {
  const filtered: RealmLadderStoredEntry[] = []
  for (const entry of allEntries) {
    if (entry.mode !== filter.mode) continue
    if (filter.charClass !== undefined && entry.charClass !== filter.charClass) continue
    filtered.push(entry)
  }
  filtered.sort(compareLadderStoredEntries)
  const total = filtered.length
  const offset = Math.max(0, Math.trunc(filter.offset ?? 0))
  const rawLimit = filter.limit ?? DEFAULT_LADDER_LIMIT
  const limit = Math.max(0, Math.min(MAX_LADDER_LIMIT, Math.trunc(rawLimit)))
  const slice = filtered.slice(offset, offset + limit)
  const entries: RealmLadderEntry[] = slice.map((item, idx) => {
    const title = resolveCharacterTitle113c(
      item.expansion,
      item.hardcore,
      item.charClass,
      item.progression ?? 0,
    )
    return {
      rank: offset + idx + 1,
      name: item.name,
      charClass: item.charClass,
      level: item.level,
      experience: item.experience,
      hardcore: item.hardcore,
      dead: item.dead,
      expansion: item.expansion,
      ladder: item.ladder,
      ...(title !== undefined ? { title } : {}),
      updatedAt: item.updatedAt,
    }
  })
  return { entries, total }
}

/** Pure in-memory `LadderStore` implementation. */
export class InMemoryLadderStore implements LadderStore {
  private readonly byKey = new Map<string, RealmLadderStoredEntry>()

  private makeKey(mode: RealmLadderMode, name: string): string {
    return `${mode}:${name.toLowerCase()}`
  }

  async upsertEntry(entry: RealmLadderStoredEntry): Promise<void> {
    this.byKey.set(this.makeKey(entry.mode, entry.name), entry)
  }

  async removeEntry(charName: string, mode?: RealmLadderMode): Promise<number> {
    const target = charName.trim().toLowerCase()
    let removed = 0
    for (const [key, entry] of this.byKey.entries()) {
      if (entry.name.toLowerCase() !== target) continue
      if (mode !== undefined && entry.mode !== mode) continue
      this.byKey.delete(key)
      removed++
    }
    return removed
  }

  async query(filter: RealmLadderQuery): Promise<RealmLadderQueryResult> {
    return queryLadderEntries(Array.from(this.byKey.values()), filter)
  }

  async replaceAll(entries: readonly RealmLadderStoredEntry[]): Promise<void> {
    this.byKey.clear()
    for (const entry of entries) {
      this.byKey.set(this.makeKey(entry.mode, entry.name), entry)
    }
  }

  async getAll(): Promise<readonly RealmLadderStoredEntry[]> {
    return Array.from(this.byKey.values()).sort(compareLadderStoredEntries)
  }
}

export interface LadderServiceOptions {
  readonly store?: LadderStore | undefined
  readonly clock: RealmClock
  /** Matches kernel callback slot `+0x54` (`getLadderSeasonStart`); defaults to `{ lo: 0, hi: 0 }`. */
  readonly ladderSeasonStart?: RealmFileTime113c | undefined
}

export class LadderService {
  private readonly store: LadderStore
  private readonly clock: RealmClock
  private readonly ladderSeasonStart: RealmFileTime113c

  constructor(options: LadderServiceOptions) {
    this.store = options.store ?? new InMemoryLadderStore()
    this.clock = options.clock
    this.ladderSeasonStart = options.ladderSeasonStart ?? { lo: 0, hi: 0 }
  }

  /** True when the character has ladder bit `0x40` and `playerInfo > ladderSeasonStart`. */
  isActiveLadderCharacter(statusFlags: number, playerInfo: RealmFileTime113c): boolean {
    return (
      (statusFlags & 0x40) !== 0 &&
      compareFileTime113c(playerInfo, this.ladderSeasonStart) > 0
    )
  }

  /** Records a ladder update emitted by kernel callback `UpdateCharacterLadder (+0x28)`. */
  async updateFromKernel(
    info: D2gsRealmLadderUpdateInfo113c,
  ): Promise<RealmLadderStoredEntry | null> {
    const status = info.status & 0xffff
    if (!this.isActiveLadderCharacter(status, info.playerInfo)) {
      return null
    }
    if (!Number.isInteger(info.charClass) || info.charClass < 0 || info.charClass > 6) {
      return null
    }
    const charClass = info.charClass as CharClassId
    const mode = resolveLadderModeFromStatus(status)
    const entry: RealmLadderStoredEntry = {
      mode,
      name: info.charName,
      charClass,
      level: Math.max(1, Math.min(99, Math.trunc(info.level))),
      experience: info.experience >>> 0,
      hardcore: (status & 0x04) !== 0,
      dead: (status & 0x08) !== 0,
      expansion: (status & 0x20) !== 0,
      ladder: true,
      progression: (status >>> 8) & 0x1f,
      updatedAt: this.clock.nowMs(),
    }
    await this.store.upsertEntry(entry)
    return entry
  }

  /** Records a ladder update extracted from a decoded 1.13c `.d2s` save. */
  async updateFromSave(
    save: D2sDecodedCharacterSave,
    playerInfo: RealmFileTime113c,
  ): Promise<RealmLadderStoredEntry | null> {
    if (!this.isActiveLadderCharacter(save.statusFlags, playerInfo)) {
      return null
    }
    const mode = resolveLadderModeFromStatus(save.statusFlags)
    const entry: RealmLadderStoredEntry = {
      mode,
      name: save.name,
      charClass: save.classId,
      level: Math.max(1, Math.min(99, Math.trunc(save.level))),
      experience: save.attributes.experience >>> 0,
      hardcore: save.isHardcore,
      dead: save.isDead,
      expansion: save.isExpansion,
      ladder: true,
      progression: save.progression & 0x1f,
      updatedAt: this.clock.nowMs(),
    }
    await this.store.upsertEntry(entry)
    return entry
  }

  /** Directly upserts a ladder entry (e.g. migration/tests). */
  async upsert(entry: RealmLadderStoredEntry): Promise<void> {
    await this.store.upsertEntry(entry)
  }

  /** Removes a character's ladder entry from one mode or all modes (e.g. delete / Classic->Exp). */
  async removeEntry(charName: string, mode?: RealmLadderMode): Promise<number> {
    return this.store.removeEntry(charName, mode)
  }

  /** Replaces the entire persisted ladder snapshot atomically. */
  async replaceAll(entries: readonly RealmLadderStoredEntry[]): Promise<void> {
    await this.store.replaceAll(entries)
  }

  /** Queries a single ladder mode with optional class filter and pagination. */
  async query(filter: RealmLadderQuery): Promise<RealmLadderQueryResult> {
    return this.store.query(filter)
  }
}
