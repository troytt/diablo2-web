/**
 * Unit StatList (`src/client/world/stat-list.ts`).
 *
 * Stores base and state-modified stats for a client unit or local player.
 * Note on 1.13c fixed-point life/mana/stamina (stats 6..11):
 * - D2GS `0x1D`/`0x1E`/`0x1F` send raw `ValShift=8` fixed-point values for stats 6..11,
 *   OR `0x95`/`0x18` send integer life/mana/stamina directly.
 */

import type { ItemStat } from '../../netproto/index.ts'

export const STAT_STRENGTH = 0
export const STAT_ENERGY = 1
export const STAT_DEXTERITY = 2
export const STAT_VITALITY = 3
export const STAT_STATPTS = 4
export const STAT_NEW_SKILLS = 5
export const STAT_HITPOINTS = 6
export const STAT_MAXHP = 7
export const STAT_MANA = 8
export const STAT_MAXMANA = 9
export const STAT_STAMINA = 10
export const STAT_MAXSTAMINA = 11
export const STAT_LEVEL = 12
export const STAT_EXPERIENCE = 13
export const STAT_GOLD = 14
export const STAT_GOLDBANK = 15
export const STAT_MANARECOVERY = 26
export const STAT_HPREGEN = 74

export const D2StatId = {
  Strength: STAT_STRENGTH,
  Energy: STAT_ENERGY,
  Dexterity: STAT_DEXTERITY,
  Vitality: STAT_VITALITY,
  StatPts: STAT_STATPTS,
  NewSkills: STAT_NEW_SKILLS,
  HitPoints: STAT_HITPOINTS,
  MaxHp: STAT_MAXHP,
  Mana: STAT_MANA,
  MaxMana: STAT_MAXMANA,
  Stamina: STAT_STAMINA,
  MaxStamina: STAT_MAXSTAMINA,
  Level: STAT_LEVEL,
  Experience: STAT_EXPERIENCE,
  Gold: STAT_GOLD,
  GoldBank: STAT_GOLDBANK,
  ToHit: 19,
  NextExp: 30,
  ArmorClass: 31,
  FireResist: 39,
  LightResist: 41,
  ColdResist: 43,
  PoisonResist: 45,
  SocketCount: 194,
} as const

/** Process-wide mutation sequence: every StatList construction and mutation takes the next value. */
let statListRevisionSeq = 0

const EMPTY_STAT_ARRAY: readonly ItemStat[] = Object.freeze([])

function packStatParamKey(statId: number, param: number): number {
  return statId * 0x100000000 + (param >>> 0)
}

function isNonCombatStat(statId: number): boolean {
  return (
    statId === STAT_HITPOINTS ||
    statId === STAT_MANA ||
    statId === STAT_STAMINA ||
    statId === STAT_EXPERIENCE ||
    statId === STAT_GOLD ||
    statId === STAT_GOLDBANK ||
    statId === STAT_MANARECOVERY ||
    statId === STAT_HPREGEN
  )
}

function statArraysEqual(
  a: readonly ItemStat[] | undefined,
  b: readonly ItemStat[] | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const sa = a[i]!
    const sb = b[i]!
    if (sa.statId !== sb.statId || (sa.param ?? 0) !== (sb.param ?? 0) || sa.value !== sb.value) {
      return false
    }
  }
  return true
}

export class StatList {
  private readonly baseStats = new Map<number, number>()
  private readonly paramStats = new Map<number, ItemStat>()
  private readonly stateStats = new Map<number, readonly ItemStat[]>()
  /** Attached state StatListEx shells (`D2Client 0x6FB22610 -> D2Common.#11013/#10807`): persists even when all stats inside are zeroed until ClearState (`#11111`). */
  private readonly attachedStateLists = new Set<number>()
  private revisionValue = ++statListRevisionSeq
  private combatRevisionValue = this.revisionValue

  /**
   * Mutation stamp: changes only when a stat or state stat list actually changes and is unique
   * across all StatList instances, so callers caching values derived from a StatList (e.g. player
   * light radius / colour, stats 89 / 90) see in-place stat writes immediately.
   */
  get revision(): number {
    return this.revisionValue
  }

  /**
   * Combat/attribute mutation stamp: changes whenever any stat other than runtime vitals / regen /
   * XP / gold (`6`=HitPoints, `8`=Mana, `10`=Stamina, `13`=Experience, `14`=Gold, `15`=GoldBank,
   * `26`=ManaRecovery, `74`=HpRegen) or any state stat list is actually modified.
   */
  get combatRevision(): number {
    return this.combatRevisionValue
  }

  has(statId: number, param = 0): boolean {
    if (param === 0) {
      return this.baseStats.size > 0 && this.baseStats.has(statId)
    }
    return this.paramStats.size > 0 && this.paramStats.has(packStatParamKey(statId, param))
  }

  get(statId: number, param = 0): number {
    let total = 0
    if (param === 0) {
      if (this.baseStats.size > 0) {
        total = this.baseStats.get(statId) ?? 0
      }
    } else if (this.paramStats.size > 0) {
      total = this.paramStats.get(packStatParamKey(statId, param))?.value ?? 0
    }
    if (this.stateStats.size > 0) {
      for (const list of this.stateStats.values()) {
        for (let i = 0; i < list.length; i += 1) {
          const s = list[i]!
          if (s.statId === statId && s.param === param) {
            total += s.value
          }
        }
      }
    }
    return total
  }

  getBase(statId: number, param = 0): number {
    if (param === 0) {
      return this.baseStats.size > 0 ? (this.baseStats.get(statId) ?? 0) : 0
    }
    return this.paramStats.size > 0
      ? (this.paramStats.get(packStatParamKey(statId, param))?.value ?? 0)
      : 0
  }

  /** Sum of state-attached statlist deltas (e.g. Conviction / Lower Resist via `S2C 0xA8` `mergeStateStats`). */
  getStateDelta(statId: number, param = 0): number {
    if (this.stateStats.size === 0) return 0
    let delta = 0
    for (const list of this.stateStats.values()) {
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i]!
        if (s.statId === statId && s.param === param) {
          delta += s.value
        }
      }
    }
    return delta
  }

  set(statId: number, value: number, param = 0): void {
    let changed: boolean
    if (param === 0) {
      const prev = this.baseStats.get(statId)
      changed = prev !== value
      if (!changed) return
      this.baseStats.set(statId, value)
    } else {
      const key = packStatParamKey(statId, param)
      const prev = this.paramStats.get(key)
      changed = prev === undefined || prev.value !== value
      if (!changed) return
      this.paramStats.set(key, { statId, param, value })
    }
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    if (param !== 0 || !isNonCombatStat(statId)) {
      this.combatRevisionValue = nextRev
    }
  }

  add(statId: number, delta: number, param = 0): void {
    if (delta === 0 && this.has(statId, param)) return
    const prev = this.getBase(statId, param)
    this.set(statId, prev + delta, param)
  }

  delete(statId: number, param = 0): boolean {
    const existed =
      param === 0
        ? this.baseStats.size > 0 && this.baseStats.delete(statId)
        : this.paramStats.size > 0 && this.paramStats.delete(packStatParamKey(statId, param))
    if (existed) {
      const nextRev = ++statListRevisionSeq
      this.revisionValue = nextRev
      if (param !== 0 || !isNonCombatStat(statId)) {
        this.combatRevisionValue = nextRev
      }
    }
    return existed
  }

  setStateStats(stateId: number, stats: readonly ItemStat[]): void {
    const wasAttached = this.attachedStateLists.has(stateId)
    const prev = this.stateStats.get(stateId)
    if (wasAttached && statArraysEqual(prev, stats)) {
      return
    }
    this.attachedStateLists.add(stateId)
    this.stateStats.set(stateId, stats)
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }

  /**
   * Merges `(statId, param) -> value` entries into the state's stat list, matching
   * `D2Client.dll 0x6fb22610 -> D2Common.#10188` (`0x6fd8a280`: `STATLIST_SetStat`) per-key updates:
   * - non-zero `value` updates the matching `(statId, param)` entry in place or appends it;
   * - `value === 0` removes an existing entry (`0x6fd8a2e9..0x6fd8a2f7`) and skips inserting a missing one (`0x6fd8a2ba`).
   */
  mergeStateStats(stateId: number, stats: readonly ItemStat[]): readonly ItemStat[] {
    const wasAttached = this.attachedStateLists.has(stateId)
    const existing = this.stateStats.get(stateId)
    if (!wasAttached) {
      this.attachedStateLists.add(stateId)
    }
    if (stats.length === 0) {
      if (!wasAttached) {
        const nextRev = ++statListRevisionSeq
        this.revisionValue = nextRev
        this.combatRevisionValue = nextRev
      }
      return existing ?? EMPTY_STAT_ARRAY
    }
    let merged: ItemStat[] | null = null
    let statsChanged = false
    for (let sIdx = 0; sIdx < stats.length; sIdx += 1) {
      const st = stats[sIdx]!
      const param = st.param ?? 0
      const list = merged ?? existing
      let idx = -1
      if (list !== undefined) {
        for (let i = 0; i < list.length; i += 1) {
          const e = list[i]!
          if (e.statId === st.statId && (e.param ?? 0) === param) {
            idx = i
            break
          }
        }
      }
      if (st.value === 0) {
        if (idx >= 0) {
          if (merged === null) {
            merged = existing!.map((e) => ({ statId: e.statId, param: e.param ?? 0, value: e.value }))
          }
          merged.splice(idx, 1)
          statsChanged = true
        }
        continue
      }
      if (idx >= 0 && list![idx]!.value === st.value) {
        continue
      }
      if (merged === null) {
        merged = existing
          ? existing.map((e) => ({ statId: e.statId, param: e.param ?? 0, value: e.value }))
          : []
      }
      const entry: ItemStat = { statId: st.statId, param, value: st.value }
      if (idx >= 0) {
        merged[idx] = entry
      } else {
        merged.push(entry)
      }
      statsChanged = true
    }
    if (statsChanged) {
      if (merged === null || merged.length === 0) {
        this.stateStats.delete(stateId)
      } else {
        this.stateStats.set(stateId, merged)
      }
    }
    if (!wasAttached || statsChanged) {
      const nextRev = ++statListRevisionSeq
      this.revisionValue = nextRev
      this.combatRevisionValue = nextRev
    }
    return merged ?? existing ?? EMPTY_STAT_ARRAY
  }

  /** True when a state StatListEx shell is attached (`D2Common.#10871 !== NULL`), even if all entries were zeroed. */
  hasStateStatList(stateId: number): boolean {
    return this.attachedStateLists.has(stateId) || this.stateStats.has(stateId)
  }

  /**
   * Clears all stat entries inside an existing state StatListEx WITHOUT unlinking the attached shell
   * (`D2Client.dll 0x6FB237F5 -> D2Common.#10343` on `noclear = 0` active-state refresh).
   */
  clearStateStatEntries(stateId: number): void {
    if (this.stateStats.size === 0 || !this.stateStats.delete(stateId)) return
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }

  removeStateStats(stateId: number): void {
    const removedStats = this.stateStats.size > 0 && this.stateStats.delete(stateId)
    const removedShell = this.attachedStateLists.size > 0 && this.attachedStateLists.delete(stateId)
    if (!removedStats && !removedShell) return
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }

  /**
   * State ids that currently carry a stat list (D2GS 0xA8 `SetState` payloads).
   * Used by the shared stat engine to aggregate each state list as its own
   * source (D2Common `sub_6FDB5830` sums every attached StatList once).
   */
  stateIds(): number[] {
    return [...this.stateStats.keys()]
  }

  /** The 0xA8 stat list attached for `stateId`, or `undefined` when none is attached. */
  getStateStats(stateId: number): readonly ItemStat[] | undefined {
    return this.stateStats.get(stateId)
  }

  toMap(): ReadonlyMap<number, number> {
    return this.baseStats
  }

  /** Appends positive-value `oskill` (97) / `singleskill` (107) skill-id params into `out` without scanning `baseStats`. */
  collectSkillGrantParams(out: Set<number>): void {
    if (this.paramStats.size === 0) return
    for (const item of this.paramStats.values()) {
      if ((item.statId === 97 || item.statId === 107) && item.value > 0 && item.param > 0) {
        out.add(item.param)
      }
    }
  }

  entries(): ItemStat[] {
    const out: ItemStat[] = []
    for (const [statId, value] of this.baseStats.entries()) {
      out.push({ statId, param: 0, value })
    }
    for (const item of this.paramStats.values()) {
      out.push(item)
    }
    return out
  }

  clearStateStats(): void {
    if (this.stateStats.size === 0 && this.attachedStateLists.size === 0) return
    this.stateStats.clear()
    this.attachedStateLists.clear()
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }

  copyStateStatsFrom(source: StatList): void {
    if (source === this) return
    let same =
      this.attachedStateLists.size === source.attachedStateLists.size &&
      this.stateStats.size === source.stateStats.size
    if (same) {
      for (const id of source.attachedStateLists) {
        if (!this.attachedStateLists.has(id)) {
          same = false
          break
        }
      }
    }
    if (same) {
      for (const [id, list] of source.stateStats) {
        if (!this.attachedStateLists.has(id) || !statArraysEqual(this.stateStats.get(id), list)) {
          same = false
          break
        }
      }
    }
    if (same) return
    this.stateStats.clear()
    this.attachedStateLists.clear()
    for (const stateId of source.attachedStateLists) {
      this.attachedStateLists.add(stateId)
    }
    for (const [stateId, list] of source.stateStats) {
      this.attachedStateLists.add(stateId)
      this.stateStats.set(
        stateId,
        list.map((e) => ({ statId: e.statId, param: e.param ?? 0, value: e.value })),
      )
    }
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }

  copyFrom(source: StatList): void {
    if (source === this) return
    let baseChanged = this.baseStats.size !== source.baseStats.size
    let combatChanged = false
    if (!baseChanged) {
      for (const [statId, value] of source.baseStats) {
        if (this.baseStats.get(statId) !== value) {
          baseChanged = true
          if (!isNonCombatStat(statId)) combatChanged = true
        }
      }
    } else {
      for (const [statId, value] of this.baseStats) {
        if (!isNonCombatStat(statId) && source.baseStats.get(statId) !== value) {
          combatChanged = true
          break
        }
      }
      if (!combatChanged) {
        for (const [statId, value] of source.baseStats) {
          if (!isNonCombatStat(statId) && this.baseStats.get(statId) !== value) {
            combatChanged = true
            break
          }
        }
      }
    }
    let paramChanged = this.paramStats.size !== source.paramStats.size
    if (!paramChanged) {
      for (const [key, item] of source.paramStats) {
        const cur = this.paramStats.get(key)
        if (cur === undefined || cur.value !== item.value) {
          paramChanged = true
          break
        }
      }
    }
    if (paramChanged) combatChanged = true
    if (baseChanged) {
      this.baseStats.clear()
      for (const [statId, value] of source.baseStats) {
        this.baseStats.set(statId, value)
      }
    }
    if (paramChanged) {
      this.paramStats.clear()
      for (const [key, item] of source.paramStats) {
        this.paramStats.set(key, { statId: item.statId, param: item.param ?? 0, value: item.value })
      }
    }
    const prevRev = this.revisionValue
    this.copyStateStatsFrom(source)
    if (this.revisionValue === prevRev && (baseChanged || paramChanged)) {
      const nextRev = ++statListRevisionSeq
      this.revisionValue = nextRev
      if (combatChanged) {
        this.combatRevisionValue = nextRev
      }
    }
  }

  clear(): void {
    if (
      this.baseStats.size === 0 &&
      this.paramStats.size === 0 &&
      this.stateStats.size === 0 &&
      this.attachedStateLists.size === 0
    ) {
      return
    }
    this.baseStats.clear()
    this.paramStats.clear()
    this.stateStats.clear()
    this.attachedStateLists.clear()
    const nextRev = ++statListRevisionSeq
    this.revisionValue = nextRev
    this.combatRevisionValue = nextRev
  }
}
