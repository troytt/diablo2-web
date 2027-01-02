/**
 * Opt-in Battle.net server-side ruleset for Diablo II: LoD v1.13c:
 *  - Hell Pandemonium Event (`L133..L136`, Keyset & Organ-set Horadric Cube portals,
 *    preset-anchor Uber Boss auto-spawning, and Uber Prime Evil AI decision planning).
 *  - World Event (SoJ merchant-sale counter, `S2C 0x5A` events `0x11` & `0x12`, and
 *    one-shot SuperUnique replacement with `333:diabloclone`).
 *
 * Strictly opt-in (`enableBattleNetEvents === true`, default `false`). When disabled,
 * every entry point is a pure no-op so shipped 1.13c client-DLL parity (where
 * `0x6FC90180`, `0x6FC90170`, `0x6FCD6C80`, `0x6FC9B4E0`, `0x6FCC39D0`, boss preset
 * spawning, and `pGame+0x1DCC` SoJ tracking are stripped) stays bit-exact.
 *
 * Binary & MPQ ground truth: `kb/quests/d2game-pandemonium-and-world-event-113c.md`.
 */

// ─── Minimal Kernel Memory Surface ───────────────────────────────────────────

/** Minimal structural slice of 1.13c kernel linear memory for `pGame+0x1DCC..0x1DF0` sync. */
export interface PandemoniumGameMemory113c {
  u32(addr: number): number
  setU32(addr: number, value: number): void
}

/** Standard 64-bit 1.13c LCG seed (`D2Common:0x6FD52600`, multiplier `0x6AC690C5`). */
export interface PandemoniumSeed113c {
  low: number
  high: number
}

/** Deterministic integer roller returning an integer in `[0, max - 1]` for `max >= 1`. */
export type RollLimitedFn113c = (max: number) => number

/** Advances a 1.13c `D2SeedStrc` (`0x6AC690C5 * low + high`) and returns the new 32-bit `low`. */
export function advancePandemoniumSeed113c(seed: PandemoniumSeed113c): number {
  const product = 0x6ac690c5n * BigInt(seed.low >>> 0) + BigInt(seed.high >>> 0)
  const low = Number(product & 0xffffffffn) >>> 0
  const high = Number((product >> 32n) & 0xffffffffn) >>> 0
  seed.low = low
  seed.high = high
  return low
}

/** Creates a deterministic `RollLimitedFn113c` backed by a 1.13c `D2SeedStrc`. */
export function createSeedRoller113c(seed: PandemoniumSeed113c): RollLimitedFn113c {
  return (max: number): number => {
    if (!Number.isInteger(max) || max <= 0) {
      throw new RangeError(`rollLimited requires positive integer max, got ${String(max)}`)
    }
    if (max === 1) return 0
    return (advancePandemoniumSeed113c(seed) >>> 0) % max
  }
}

// ─── Verified Binary Constants (`D2Game.dll` & `Patch_D2.mpq`) ───────────────

/** `D2GameStrc` offsets verified via exhaustive `D2Game.dll` `.text` scan & `0x6FC4C727..0x6FC4C756`. */
export const PGAME_OFFSETS_PANDEMONIUM_113C = {
  /** `uint32_t dwInitSeed` — used by `L134` Duriel anchor `(seed >>> 0) % 3 + 3` (`0x6FD014FE`). */
  INIT_SEED: 0x7c,
  /** `int32_t nClients` — controls Standard of Heroes drop count (`0x6FD0AADF`). */
  NUM_CLIENTS: 0x8c,
  /** `uint32_t` World Event SoJ counter (0 client-DLL `.text` refs; zeroed on init). */
  WORLD_EVENT_SOJ_COUNT: 0x1dcc,
  /** `uint32_t` World Event auxiliary state (0 client-DLL `.text` refs). */
  WORLD_EVENT_STATE: 0x1dd0,
  /** `uint32_t` non-zero once Matron's Den (`L133`) portal has been opened in this game. */
  PORTAL_OPENED_L133: 0x1dd4,
  /** `uint32_t` non-zero once Forgotten Sands (`L134`) portal has been opened in this game. */
  PORTAL_OPENED_L134: 0x1dd8,
  /** `uint32_t` non-zero once Furnace of Pain (`L135`) portal has been opened in this game. */
  PORTAL_OPENED_L135: 0x1ddc,
  /** `uint32_t` non-zero once Uber Tristram (`L136`) portal has been opened in this game. */
  PORTAL_OPENED_L136: 0x1de0,
  /** `uint32_t` `L134` non-waypoint preset object counter (`0x6FD014EF..0x6FD014F8`). */
  L134_OBJECT_COUNTER: 0x1de4,
  /** `uint32_t` `709:uberbaal` killed flag (`0x6FD0AA6E`). */
  KILLED_UBER_BAAL: 0x1de8,
  /** `uint32_t` `705:uberdiablo` killed flag (`0x6FD0AA7A`). */
  KILLED_UBER_DIABLO: 0x1dec,
  /** `uint32_t` `704:ubermephisto` killed flag (`0x6FD0AA86`). */
  KILLED_UBER_MEPHISTO: 0x1df0,
} as const

export const PANDEMONIUM_LEVELS_113C = {
  HARROGATH: 109,
  MATRONS_DEN: 133,
  FORGOTTEN_SANDS: 134,
  FURNACE_OF_PAIN: 135,
  UBER_TRISTRAM: 136,
} as const

export type MiniUberLevelId113c = 133 | 134 | 135
export type PandemoniumLevelId113c = 133 | 134 | 135 | 136

export const MINI_UBER_LEVEL_ORDER_113C: readonly MiniUberLevelId113c[] = [133, 134, 135]

/** Hell difficulty index (`0=Normal, 1=Nightmare, 2=Hell`). */
export const DIFFICULTY_HELL_113C = 2

/** `Objects.txt` permanent red portal class ID (`InitFn=12, OperateFn=15 -> 0x6FC8D0F0`). */
export const PERMANENT_RED_PORTAL_OBJECT_ID_113C = 0x3c

/** Preset anchor / suppressed object class IDs in `ROOM_SpawnPresetUnits` (`0x6FD01486..0x6FD01562`). */
export const PANDEMONIUM_PRESET_OBJECTS_113C = {
  /** `L136` Gibbet (`Cain's Been Captured`) — suppressed & spawns 704/705/709 (`0x6FD0149D`). */
  L136_GIBBET: 0x1a,
  /** `L136` Wirt's body — suppressed (`0x6FD01496`). */
  L136_WIRTS_BODY: 0x10c,
  /** `L136` gold placeholder dummy — suppressed (`0x6FD014A2`). */
  L136_DUMMY: 0x10d,
  /** `L133` & `L135` sparklychest — suppressed & spawns 707 (`L133`) / 706 (`L135`) (`0x6FD014C9`). */
  L133_L135_SPARKLY_CHEST: 0x18d,
  /** `L134` Waypoint — suppressed without incrementing `pGame+0x1DE4` (`0x6FD014E6`). */
  L134_WAYPOINT: 0x192,
} as const

/** Exact `MonStats.txt` row indices for all Pandemonium & World Event bosses and summons. */
export const UBER_MONSTER_IDS_113C = {
  DIABLO_CLONE: 333,
  UBER_MEPHISTO: 704,
  UBER_DIABLO: 705,
  UBER_IZUAL: 706,
  UBER_ANDARIEL: 707,
  UBER_DURIEL: 708,
  UBER_BAAL: 709,
  DEMON_SPAWNER: 710,
  DEMON_HOLE: 711,
  PIT_LORD: 712,
  SKELETON_8: 725,
  SK_ARCHER_11: 726,
  SKMAGE_FIRE_7: 727,
  SKMAGE_LTNG_7: 728,
  SKMAGE_COLD_6: 729,
  SKMAGE_POIS_7: 730,
  VAMPIRE_9: 731,
  WRAITH_9: 732,
  WILLOWISP_8: 733,
} as const

export type UberPrimeEvilClassId113c = 704 | 705 | 709

/** Complete list of all 31 Uber / Diablo Clone `MonStats.txt` class IDs (`333`, `704..733`). */
export const ALL_UBER_AND_DCLONE_CLASS_IDS_113C: readonly number[] = [
  333,
  704, 705, 706, 707, 708, 709,
  710, 711, 712, 713, 714, 715, 716, 717, 718, 719, 720, 721, 722, 723, 724,
  725, 726, 727, 728, 729, 730, 731, 732, 733,
]

/**
 * Compiled `Patch_D2.mpq` `levels.bin` monster pools for `L133..L136`.
 * Note the duplicate `"cr_lancer8"` (`617` vs `723`) compiler shift: `L133` resolves to `617`,
 * `L135` resolves `"overseer6"` to `723`, and `724:overseer6` never spawns via REGPOP.
 */
export const COMPILED_PANDEMONIUM_LEVEL_POOLS_113C: Readonly<Record<PandemoniumLevelId113c, readonly number[]>> = {
  133: [719, 720, 721, 722, 617],
  134: [715, 716, 717, 718],
  135: [723, 713, 712, 714],
  136: [],
}

/** Uber Mephisto (`704`) summoned skeleton pool (`MonStats` `725..730`). */
export const UBER_MEPHISTO_SUMMON_POOL_113C: readonly number[] = [725, 726, 727, 728, 729, 730]

/**
 * Uber Baal (`709`) summoned minion pool (`rand % 2`: `0 -> 732 wraith9`, `1 -> 731 vampire9`).
 * `733:willowisp8` is counted by `0x6FCD0CC7` alongside `731/732` but is never rolled by `rand % 2`.
 */
export const UBER_BAAL_SUMMON_POOL_113C: readonly number[] = [732, 731]

/** Item codes & `uniqueitems.bin` indices verified from `Patch_D2.mpq`. */
export const PANDEMONIUM_ITEMS_113C = {
  KEY_OF_TERROR: 'pk1',
  KEY_OF_HATE: 'pk2',
  KEY_OF_DESTRUCTION: 'pk3',
  DIABLOS_HORN: 'dhn',
  BAALS_EYE: 'bey',
  MEPHISTOS_BRAIN: 'mbr',
  STANDARD_OF_HEROES: 'std',
  SMALL_CHARM: 'cm1',
  LARGE_CHARM: 'cm2',
  RING: 'rin',
  UNIQUE_ID_SOJ: 122,
  UNIQUE_ID_ANNIHILUS: 381,
  UNIQUE_ID_HELLFIRE_TORCH: 400,
  ITEM_QUALITY_UNIQUE: 7,
} as const

export const KEYSET_CODES_113C: readonly string[] = ['pk1', 'pk2', 'pk3']
export const ORGAN_SET_CODES_113C: readonly string[] = ['dhn', 'bey', 'mbr']

/** Verified `Skills.txt` & `States.txt` IDs for Uber Prime Evil AI. */
export const UBER_SKILLS_AND_STATES_113C = {
  // Skills.txt IDs
  SKILL_BLIZZARD: 59,
  SKILL_CHILLING_ARMOR: 60,
  SKILL_HYDRA: 62,
  SKILL_CONVICTION: 123,
  SKILL_PRIME_LIGHTNING: 185,
  SKILL_PRIME_BOLT: 186,
  SKILL_PRIME_FIREWALL: 188,
  SKILL_PRIME_POISON_NOVA: 192,
  SKILL_DIAB_LIGHT: 193,
  SKILL_DIAB_COLD: 194,
  SKILL_DIAB_FIRE: 195,
  SKILL_DIAB_WALL: 197,
  SKILL_DIAB_RUN: 198,
  SKILL_DIAB_PRISON: 199,
  SKILL_DEFENSE_CURSE: 309,
  SKILL_BLOOD_MANA: 310,
  SKILL_BAAL_TENTACLE: 315,
  SKILL_BAAL_NOVA: 316,
  SKILL_BAAL_INFERNO: 317,
  SKILL_BAAL_COLD_MISSILES: 318,
  SKILL_BAAL_TELEPORT: 329,
  SKILL_MEPHISTO_MISSILE: 334,
  SKILL_MEPH_FROST_NOVA: 346,
  /** Verified `Skills.txt` row 349 (`aurastate="armageddon"`). */
  SKILL_DIABLOGEDDON: 349,
  // States.txt IDs
  STATE_CHILLING_ARMOR: 20,
  STATE_CONVICTION: 28,
  STATE_DEFENSE_CURSE: 113,
  STATE_BLOOD_MANA: 114,
  /** `D2Game:0x6FCA79C4`: tags Pandemonium summoned minions (no XP/drops; despawned on victory). */
  STATE_UBERMINION: 0xb8,
  /** `D2Game:0x6FCA79D1`: `D2Common.#10689` icon parameter `0xCA`. */
  UBER_MINION_SKILL_ICON: 0xca,
  /** `D2Game:0x6FC44DDA`: Uber Mephisto's forced Conviction skill level (`-125%` res). */
  UBER_MEPHISTO_CONVICTION_SLVL: 20,
  /** Hell difficulty monster skill level bonus (`MonStats` base + 4). */
  HELL_MONSTER_SKILL_BONUS: 4,
} as const

/** Battle.net Uber Prime Evil coordination & cap constants. */
export const UBER_AI_CONSTANTS_113C = {
  /** Proximity radius (subtiles) within which sibling Prime Evils count as "together". */
  TOGETHER_RADIUS: 25,
  /** Minimum frames elapsed before Mephisto/Baal attempt another minion summon roll. */
  MINION_SPAWN_INTERVAL_FRAMES: 50,
  /** Mephisto (`704`) skeleton cap alone vs. together with another Uber Prime Evil. */
  MEPHISTO_MAX_MINIONS_ALONE: 30,
  MEPHISTO_MAX_MINIONS_TOGETHER: 15,
  /** Diablo (`705`) `demonhole` (`711`) and `megademon6` (`712`) caps alone vs. together. */
  DIABLO_MAX_HOLES_ALONE: 2,
  DIABLO_MAX_HOLES_TOGETHER: 1,
  DIABLO_MAX_PIT_LORDS_ALONE: 10,
  DIABLO_MAX_PIT_LORDS_TOGETHER: 4,
  /** Diablo (`705`) melee Red Lightning Hose weight vs. standard Diablo (`30 -> 75`). */
  DIABLO_STANDARD_MELEE_LIGHT_WEIGHT: 30,
  DIABLO_UBER_MELEE_LIGHT_WEIGHT: 75,
  /** Baal (`709`) minion (`731/732/733`) cap alone vs. together. */
  BAAL_MAX_MINIONS_ALONE: 15,
  BAAL_MAX_MINIONS_TOGETHER: 7,
  /** Baal (`709`) self-buff `Chilling Armor` base skill level (`30 + 4 = 34` in Hell). */
  BAAL_CHILLING_ARMOR_BASE_SLVL: 30,
  /** Canonical spawn offsets around `L136` Gibbet (`0x1A`) for `704`, `705`, `709`. */
  L136_BOSS_OFFSETS: [
    { classId: 704, dx: -10, dy: 6 },
    { classId: 705, dx: 0, dy: -8 },
    { classId: 709, dx: 10, dy: 6 },
  ] as readonly { readonly classId: UberPrimeEvilClassId113c; readonly dx: number; readonly dy: number }[],
} as const

/** `S2C 0x5A` EventMessage constants (`D2Game:0x6FC90BF0`, `D2Client:0x6FB2E5BF..0x6FB2E677`). */
export const WORLD_EVENT_CONSTANTS_113C = {
  PACKET_OPCODE_EVENT_MESSAGE: 0x5a,
  PACKET_LENGTH_BYTES: 40,
  /** `patchstring.tbl` `0x2AFC`: `"%d Stones of Jordan Sold to Merchants"`. */
  EVENT_TYPE_SOJ_SOLD: 0x11,
  /** `patchstring.tbl` `0x2AFD`: `"Diablo Walks the Earth"` (+ 4000ms shake + sound `0x1220`). */
  EVENT_TYPE_DIABLO_WALKS: 0x12,
  /** Gold text color byte (`[pkt+0x02]`). */
  DEFAULT_MESSAGE_COLOR: 4,
  /** Canonical Battle.net 1.13c SoJ count delta between World Event triggers (`75..120`). */
  DEFAULT_SOJ_WALK_MIN_DELTA: 75,
  DEFAULT_SOJ_WALK_MAX_DELTA: 120,
} as const

/** Maps each Pandemonium level ID to its `D2GameStrc` opened-flag offset. */
export function getPandemoniumPortalFlagOffset113c(levelId: PandemoniumLevelId113c): number {
  switch (levelId) {
    case 133: return PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L133
    case 134: return PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L134
    case 135: return PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L135
    case 136: return PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136
  }
}

// ─── 1. Pandemonium Portal State & Cube Transmute Evaluator ──────────────────

export interface PandemoniumPortalState113c {
  openedL133: boolean
  openedL134: boolean
  openedL135: boolean
  openedL136: boolean
}

export function createPandemoniumPortalState113c(): PandemoniumPortalState113c {
  return {
    openedL133: false,
    openedL134: false,
    openedL135: false,
    openedL136: false,
  }
}

/** Reads `pGame+0x1DD4..+0x1DE0` portal-opened flags from kernel memory. */
export function readPandemoniumPortalFlagsFromGameMem113c(
  m: PandemoniumGameMemory113c,
  pGame: number,
): PandemoniumPortalState113c {
  return {
    openedL133: m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L133) >>> 0) !== 0,
    openedL134: m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L134) >>> 0) !== 0,
    openedL135: m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L135) >>> 0) !== 0,
    openedL136: m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136) >>> 0) !== 0,
  }
}

/** Writes `1` (or `0`) to the `pGame+0x1DD4..+0x1DE0` flag corresponding to `levelId`. */
export function writePandemoniumPortalFlagToGameMem113c(
  m: PandemoniumGameMemory113c,
  pGame: number,
  levelId: PandemoniumLevelId113c,
  opened = true,
): void {
  const off = getPandemoniumPortalFlagOffset113c(levelId)
  m.setU32((pGame + off) >>> 0, opened ? 1 : 0)
}

export interface PandemoniumCubeItemRef113c {
  readonly id: number
  readonly code: string
}

export type PandemoniumCubeRecipeKind113c = 'keyset' | 'organs'

export type PandemoniumCubeRejectReason113c =
  | 'events_disabled'
  | 'not_pandemonium_recipe'
  | 'requires_hell_difficulty'
  | 'requires_harrogath'
  | 'all_mini_uber_portals_open'
  | 'uber_tristram_portal_already_open'

export type PandemoniumCubeTransmuteResult113c =
  | {
      readonly ok: true
      readonly recipe: PandemoniumCubeRecipeKind113c
      readonly destLevelId: PandemoniumLevelId113c
      readonly portalObjectClassId: typeof PERMANENT_RED_PORTAL_OBJECT_ID_113C
      readonly gameFlagOffset: number
      readonly consumedItemIds: readonly number[]
    }
  | {
      readonly ok: false
      readonly reason: PandemoniumCubeRejectReason113c
      readonly recipe?: PandemoniumCubeRecipeKind113c | undefined
    }

function matchExactRecipeCodes(
  items: readonly PandemoniumCubeItemRef113c[],
  required: readonly string[],
): readonly number[] | null {
  if (items.length !== required.length) return null
  const byCode = new Map<string, number>()
  for (const item of items) {
    const c = item.code.trim()
    if (byCode.has(c)) return null
    byCode.set(c, item.id)
  }
  const ids: number[] = []
  for (const req of required) {
    const id = byCode.get(req)
    if (id === undefined) return null
    ids.push(id)
  }
  return ids
}

/** Identifies whether `items` is an exact Pandemonium keyset (`pk1+pk2+pk3`) or organ set (`dhn+bey+mbr`). */
export function matchPandemoniumCubeRecipe113c(
  items: readonly PandemoniumCubeItemRef113c[],
): { readonly recipe: PandemoniumCubeRecipeKind113c; readonly consumedItemIds: readonly number[] } | null {
  const keyIds = matchExactRecipeCodes(items, KEYSET_CODES_113C)
  if (keyIds !== null) return { recipe: 'keyset', consumedItemIds: keyIds }
  const organIds = matchExactRecipeCodes(items, ORGAN_SET_CODES_113C)
  if (organIds !== null) return { recipe: 'organs', consumedItemIds: organIds }
  return null
}

/** Returns all mini-Uber levels (`133, 134, 135`) not yet opened in `state`. */
export function getRemainingMiniUberLevels113c(
  state: Readonly<PandemoniumPortalState113c>,
): readonly MiniUberLevelId113c[] {
  const out: MiniUberLevelId113c[] = []
  if (!state.openedL133) out.push(133)
  if (!state.openedL134) out.push(134)
  if (!state.openedL135) out.push(135)
  return out
}

export interface EvaluatePandemoniumCubeInput113c {
  readonly enabled: boolean
  readonly difficulty: number
  readonly levelId: number
  readonly cubeItems: readonly PandemoniumCubeItemRef113c[]
  readonly state: PandemoniumPortalState113c
  readonly rollLimited: RollLimitedFn113c
  /** When both `memory` and `pGame` are supplied, syncs the opened flag to `pGame+0x1DD4..0x1DE0`. */
  readonly memory?: PandemoniumGameMemory113c | undefined
  readonly pGame?: number | undefined
  /** If `false`, validates and picks destination without mutating `state` or `memory`. Default `true`. */
  readonly commit?: boolean | undefined
}

/**
 * Evaluates a Battle.net Pandemonium Horadric Cube transmute (`cubemain.bin` `[148]` / `[149]`,
 * corresponding to stripped client-DLL ops `0x6FC90180` and `0x6FC90170`).
 * Never mutates `state` or consumes items on failure.
 */
export function evaluatePandemoniumCubeTransmute113c(
  input: EvaluatePandemoniumCubeInput113c,
): PandemoniumCubeTransmuteResult113c {
  if (!input.enabled) {
    return { ok: false, reason: 'events_disabled' }
  }
  const matched = matchPandemoniumCubeRecipe113c(input.cubeItems)
  if (matched === null) {
    return { ok: false, reason: 'not_pandemonium_recipe' }
  }
  if (input.difficulty !== DIFFICULTY_HELL_113C) {
    return { ok: false, reason: 'requires_hell_difficulty', recipe: matched.recipe }
  }
  if (input.levelId !== PANDEMONIUM_LEVELS_113C.HARROGATH) {
    return { ok: false, reason: 'requires_harrogath', recipe: matched.recipe }
  }

  const commit = input.commit ?? true
  const hasGameMem = input.memory !== undefined && input.pGame !== undefined && input.pGame !== 0
  const effectiveState: PandemoniumPortalState113c = hasGameMem
    ? (() => {
        const memFlags = readPandemoniumPortalFlagsFromGameMem113c(input.memory!, input.pGame!)
        return {
          openedL133: input.state.openedL133 || memFlags.openedL133,
          openedL134: input.state.openedL134 || memFlags.openedL134,
          openedL135: input.state.openedL135 || memFlags.openedL135,
          openedL136: input.state.openedL136 || memFlags.openedL136,
        }
      })()
    : input.state
  if (commit && hasGameMem) {
    input.state.openedL133 = effectiveState.openedL133
    input.state.openedL134 = effectiveState.openedL134
    input.state.openedL135 = effectiveState.openedL135
    input.state.openedL136 = effectiveState.openedL136
  }
  if (matched.recipe === 'keyset') {
    const remaining = getRemainingMiniUberLevels113c(effectiveState)
    if (remaining.length === 0) {
      return { ok: false, reason: 'all_mini_uber_portals_open', recipe: 'keyset' }
    }
    const idx = remaining.length === 1 ? 0 : (input.rollLimited(remaining.length) >>> 0) % remaining.length
    const destLevelId = remaining[idx]!
    const gameFlagOffset = getPandemoniumPortalFlagOffset113c(destLevelId)
    if (commit) {
      if (destLevelId === 133) input.state.openedL133 = true
      else if (destLevelId === 134) input.state.openedL134 = true
      else input.state.openedL135 = true
      if (hasGameMem) {
        writePandemoniumPortalFlagToGameMem113c(input.memory!, input.pGame!, destLevelId, true)
      }
    }
    return {
      ok: true,
      recipe: 'keyset',
      destLevelId,
      portalObjectClassId: PERMANENT_RED_PORTAL_OBJECT_ID_113C,
      gameFlagOffset,
      consumedItemIds: matched.consumedItemIds,
    }
  }

  // Organ set -> L136 Uber Tristram
  if (effectiveState.openedL136) {
    return { ok: false, reason: 'uber_tristram_portal_already_open', recipe: 'organs' }
  }
  const destLevelId = PANDEMONIUM_LEVELS_113C.UBER_TRISTRAM
  const gameFlagOffset = PGAME_OFFSETS_PANDEMONIUM_113C.PORTAL_OPENED_L136
  if (commit) {
    input.state.openedL136 = true
    if (input.memory !== undefined && input.pGame !== undefined && input.pGame !== 0) {
      writePandemoniumPortalFlagToGameMem113c(input.memory, input.pGame, destLevelId, true)
    }
  }
  return {
    ok: true,
    recipe: 'organs',
    destLevelId,
    portalObjectClassId: PERMANENT_RED_PORTAL_OBJECT_ID_113C,
    gameFlagOffset,
    consumedItemIds: matched.consumedItemIds,
  }
}

// ─── 2. Automatic Uber Boss Spawn Planner (`L133..L136` Preset Anchors) ──────

/** Returns the exact 1-based non-waypoint `L134` object index that anchors `708:uberduriel` (`0x6FD014FE`). */
export function computeL134DurielAnchorIndex113c(gameInitSeed: number): 3 | 4 | 5 {
  return (((gameInitSeed >>> 0) % 3) + 3) as 3 | 4 | 5
}

export interface PandemoniumPresetUnit113c {
  /** `1 = UNIT_MONSTER`, `2 = UNIT_OBJECT`, `5 = UNIT_TILE`. */
  readonly unitType: number
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly flags?: number | undefined
}

export interface PlannedUberBossSpawn113c {
  readonly levelId: PandemoniumLevelId113c
  readonly classId: number
  readonly x: number
  readonly y: number
  /** Recommended `D2MonsterCreateStrc.nMaxRadius` (always `>= 1` or `-1`; never `0`). */
  readonly maxRadius: number
}

export interface PandemoniumAnchorTrackerState113c {
  /** Mirrors `pGame+0x1DE4` (`L134` non-waypoint preset objects encountered so far). */
  l134ObjectCount: number
  spawnedL133Lilith: boolean
  spawnedL134Duriel: boolean
  spawnedL135Izual: boolean
  spawnedL136PrimeEvils: boolean
}

export function createPandemoniumAnchorTracker113c(): PandemoniumAnchorTrackerState113c {
  return {
    l134ObjectCount: 0,
    spawnedL133Lilith: false,
    spawnedL134Duriel: false,
    spawnedL135Izual: false,
    spawnedL136PrimeEvils: false,
  }
}

export interface PandemoniumPresetDecision113c {
  /** Mirrors client-DLL `0x6FD01430` suppression (active for `L133..L136` even when BNet events are off). */
  readonly suppressPreset: boolean
  /** Non-empty only when `enabled === true` and the anchor triggers for the first time in this game. */
  readonly bossSpawns: readonly PlannedUberBossSpawn113c[]
}

/**
 * Evaluates a single preset unit from `ROOM_SpawnPresetUnits` (`0x6FD01430..0x6FD01566`).
 * When `enabled === false`, returns only exact client-DLL suppression with zero boss spawns.
 * When `enabled === true`, emits one-shot Battle.net Uber Boss spawns at the verified anchors.
 */
export function evaluatePandemoniumPresetUnit113c(
  levelId: number,
  preset: PandemoniumPresetUnit113c,
  gameInitSeed: number,
  tracker: PandemoniumAnchorTrackerState113c,
  enabled: boolean,
  options?: {
    /** If `true`, caller already incremented `pGame+0x1DE4` and passes the post-increment count. */
    readonly externalL134ObjectCount?: number | undefined
  },
): PandemoniumPresetDecision113c {
  if (((preset.flags ?? 0) & 1) !== 0) {
    return { suppressPreset: true, bossSpawns: [] }
  }

  if (levelId === PANDEMONIUM_LEVELS_113C.MATRONS_DEN) {
    if (preset.unitType === 2 && preset.classId === PANDEMONIUM_PRESET_OBJECTS_113C.L133_L135_SPARKLY_CHEST) {
      if (enabled && !tracker.spawnedL133Lilith) {
        tracker.spawnedL133Lilith = true
        return {
          suppressPreset: true,
          bossSpawns: [{ levelId: 133, classId: UBER_MONSTER_IDS_113C.UBER_ANDARIEL, x: preset.x, y: preset.y, maxRadius: 4 }],
        }
      }
      return { suppressPreset: true, bossSpawns: [] }
    }
    return { suppressPreset: false, bossSpawns: [] }
  }

  if (levelId === PANDEMONIUM_LEVELS_113C.FORGOTTEN_SANDS) {
    if (preset.unitType === 2) {
      if (preset.classId === PANDEMONIUM_PRESET_OBJECTS_113C.L134_WAYPOINT) {
        return { suppressPreset: true, bossSpawns: [] }
      }
      const count =
        options?.externalL134ObjectCount !== undefined
          ? options.externalL134ObjectCount
          : ++tracker.l134ObjectCount
      tracker.l134ObjectCount = count
      if (count === computeL134DurielAnchorIndex113c(gameInitSeed)) {
        if (enabled && !tracker.spawnedL134Duriel) {
          tracker.spawnedL134Duriel = true
          return {
            suppressPreset: true,
            bossSpawns: [{ levelId: 134, classId: UBER_MONSTER_IDS_113C.UBER_DURIEL, x: preset.x, y: preset.y, maxRadius: 4 }],
          }
        }
        return { suppressPreset: true, bossSpawns: [] }
      }
    }
    return { suppressPreset: false, bossSpawns: [] }
  }

  if (levelId === PANDEMONIUM_LEVELS_113C.FURNACE_OF_PAIN) {
    if (preset.unitType === 2 && preset.classId === PANDEMONIUM_PRESET_OBJECTS_113C.L133_L135_SPARKLY_CHEST) {
      if (enabled && !tracker.spawnedL135Izual) {
        tracker.spawnedL135Izual = true
        return {
          suppressPreset: true,
          bossSpawns: [{ levelId: 135, classId: UBER_MONSTER_IDS_113C.UBER_IZUAL, x: preset.x, y: preset.y, maxRadius: 4 }],
        }
      }
      return { suppressPreset: true, bossSpawns: [] }
    }
    return { suppressPreset: false, bossSpawns: [] }
  }

  if (levelId === PANDEMONIUM_LEVELS_113C.UBER_TRISTRAM) {
    if (preset.unitType === 1) {
      return { suppressPreset: true, bossSpawns: [] }
    }
    if (preset.unitType === 2) {
      const cid = preset.classId
      if (
        cid === PANDEMONIUM_PRESET_OBJECTS_113C.L136_WIRTS_BODY ||
        cid === PANDEMONIUM_PRESET_OBJECTS_113C.L136_DUMMY
      ) {
        return { suppressPreset: true, bossSpawns: [] }
      }
      if (cid === PANDEMONIUM_PRESET_OBJECTS_113C.L136_GIBBET) {
        if (enabled && !tracker.spawnedL136PrimeEvils) {
          tracker.spawnedL136PrimeEvils = true
          return {
            suppressPreset: true,
            bossSpawns: UBER_AI_CONSTANTS_113C.L136_BOSS_OFFSETS.map((o) => ({
              levelId: 136 as const,
              classId: o.classId,
              x: preset.x + o.dx,
              y: preset.y + o.dy,
              maxRadius: 4,
            })),
          }
        }
        return { suppressPreset: true, bossSpawns: [] }
      }
    }
    return { suppressPreset: false, bossSpawns: [] }
  }

  return { suppressPreset: false, bossSpawns: [] }
}

/** Batch helper mirroring `ROOM_SpawnPresetUnits` Pass 1 (non-monsters) + Pass 2 (monsters). */
export function planPandemoniumPresetBossSpawns113c(
  levelId: number,
  presets: readonly PandemoniumPresetUnit113c[],
  gameInitSeed: number,
  tracker: PandemoniumAnchorTrackerState113c,
  enabled: boolean,
): {
  readonly keptPresets: readonly PandemoniumPresetUnit113c[]
  readonly bossSpawns: readonly PlannedUberBossSpawn113c[]
} {
  const keptPresets: PandemoniumPresetUnit113c[] = []
  const bossSpawns: PlannedUberBossSpawn113c[] = []
  for (const p of presets) {
    if (p.unitType === 1) continue
    const d = evaluatePandemoniumPresetUnit113c(levelId, p, gameInitSeed, tracker, enabled)
    if (!d.suppressPreset) keptPresets.push(p)
    for (const s of d.bossSpawns) bossSpawns.push(s)
  }
  for (const p of presets) {
    if (p.unitType !== 1) continue
    const d = evaluatePandemoniumPresetUnit113c(levelId, p, gameInitSeed, tracker, enabled)
    if (!d.suppressPreset) keptPresets.push(p)
  }
  return { keptPresets, bossSpawns }
}

/** Uber Tristram kill state mirroring `pGame+0x1DE8/+0x1DEC/+0x1DF0` (`0x6FD0AA30`). */
export interface UberTristramKillState113c {
  readonly killedMephisto: boolean
  readonly killedDiablo: boolean
  readonly killedBaal: boolean
  readonly allDead: boolean
}

/** Reads `pGame+0x1DE8/+0x1DEC/+0x1DF0` and reports whether all three Uber Prime Evils are defeated. */
export function readUberTristramKillState113c(
  m: PandemoniumGameMemory113c,
  pGame: number,
): UberTristramKillState113c {
  const killedBaal = m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_BAAL) >>> 0) !== 0
  const killedDiablo = m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_DIABLO) >>> 0) !== 0
  const killedMephisto = m.u32((pGame + PGAME_OFFSETS_PANDEMONIUM_113C.KILLED_UBER_MEPHISTO) >>> 0) !== 0
  return {
    killedMephisto,
    killedDiablo,
    killedBaal,
    allDead: killedMephisto && killedDiablo && killedBaal,
  }
}

/** Returns `true` when `STATE_UBERMINION (0xB8)` minions in `L136` should be despawned on victory. */
export function shouldDespawnUberMinions113c(kills: UberTristramKillState113c): boolean {
  return kills.allDead
}

// ─── 3. Battle.net Uber Prime Evil AI Decision Planner (`704, 705, 709`) ─────

export interface UberAiEntityPos113c {
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly alive: boolean
}

export interface UberPrimeEvilAiContext113c {
  readonly enabled: boolean
  readonly classId: UberPrimeEvilClassId113c
  readonly difficulty: number
  readonly x: number
  readonly y: number
  readonly targetX: number
  readonly targetY: number
  readonly targetMaxLife: number
  readonly targetMaxMana: number
  readonly inMeleeRange: boolean
  readonly hasLineOfSight: boolean
  /** Current server frame tick (`pGame+0xA8`). */
  readonly currentFrame: number
  /** Last frame on which this boss performed a summon roll (`-Infinity` or `0` if none yet). */
  readonly lastSummonFrame: number
  /** Whether `704` already has `Conviction (123)` activated, or `709` has `STATE_CHILLING_ARMOR (20)`. */
  readonly hasSelfBuffOrAura: boolean
  /** All nearby active monsters in `L136` (used for proximity "together" check + minion caps, matching `0x6FCD0C40`). */
  readonly nearbyMonsters: readonly UberAiEntityPos113c[]
  readonly rollLimited: RollLimitedFn113c
}

export interface UberMinionCounts113c {
  /** Number of living Uber Prime Evils (`704, 705, 709`) within `radius` (including self if listed). */
  readonly primeEvilsInRadius: number
  readonly isTogether: boolean
  /** `725..730` (Uber Mephisto skeletons). */
  readonly skeletonCount: number
  /** `711:demonhole`. */
  readonly demonHoleCount: number
  /** `712:megademon6` (Pit Lords). */
  readonly pitLordCount: number
  /** `731:vampire9` + `732:wraith9` + `733:willowisp8` (matches `0x6FCD0CB7..0x6FCD0CD6`). */
  readonly baalMinionCount: number
}

export type UberPrimeEvilAiAction113c =
  | { readonly kind: 'noop' }
  | {
      readonly kind: 'assign_aura'
      readonly skillId: typeof UBER_SKILLS_AND_STATES_113C.SKILL_CONVICTION
      readonly skillLevel: typeof UBER_SKILLS_AND_STATES_113C.UBER_MEPHISTO_CONVICTION_SLVL
    }
  | {
      readonly kind: 'cast_skill'
      readonly skillId: number
      readonly skillLevel: number
      readonly targetX: number
      readonly targetY: number
      readonly selfCast: boolean
    }
  | {
      readonly kind: 'teleport_onto_target'
      readonly skillId: typeof UBER_SKILLS_AND_STATES_113C.SKILL_BAAL_TELEPORT
      readonly skillLevel: number
      readonly destX: number
      readonly destY: number
    }
  | {
      readonly kind: 'spawn_minion'
      readonly classId: number
      readonly x: number
      readonly y: number
      readonly maxRadius: number
      readonly stateUberMinion: typeof UBER_SKILLS_AND_STATES_113C.STATE_UBERMINION
      readonly skillIconParam: typeof UBER_SKILLS_AND_STATES_113C.UBER_MINION_SKILL_ICON
      readonly noXp: true
      readonly noDrop: true
      readonly nextSummonFrame: number
    }
  | {
      readonly kind: 'melee'
      readonly targetX: number
      readonly targetY: number
    }

/**
 * Counts nearby Uber Prime Evils and minion buckets using the exact class groupings
 * preserved in `D2Game:0x6FCD0C40..0x6FCD0CDC`.
 */
export function countUberPrimeEvilsAndMinions113c(
  originX: number,
  originY: number,
  monsters: readonly UberAiEntityPos113c[],
  togetherRadius: number = UBER_AI_CONSTANTS_113C.TOGETHER_RADIUS,
): UberMinionCounts113c {
  const rSq = togetherRadius * togetherRadius
  let primeEvilsInRadius = 0
  let skeletonCount = 0
  let demonHoleCount = 0
  let pitLordCount = 0
  let baalMinionCount = 0

  for (const mon of monsters) {
    if (!mon.alive) continue
    const cid = mon.classId
    if (cid === 704 || cid === 705 || cid === 709) {
      const dx = mon.x - originX
      const dy = mon.y - originY
      if (dx * dx + dy * dy <= rSq) {
        primeEvilsInRadius++
      }
    } else if (cid === 711) {
      demonHoleCount++
    } else if (cid === 712) {
      pitLordCount++
    } else if (cid === 731 || cid === 732 || cid === 733) {
      baalMinionCount++
    } else if (cid >= 725 && cid <= 730) {
      skeletonCount++
    }
  }

  return {
    primeEvilsInRadius,
    isTogether: primeEvilsInRadius > 1,
    skeletonCount,
    demonHoleCount,
    pitLordCount,
    baalMinionCount,
  }
}

/** Returns the exact `MonStats` skill level with Hell difficulty bonus (`+4` in Hell, `+2` in NM). */
export function getUberSkillLevel113c(baseLevel: number, difficulty: number): number {
  const bonus = difficulty >= 2 ? UBER_SKILLS_AND_STATES_113C.HELL_MONSTER_SKILL_BONUS : difficulty === 1 ? 2 : 0
  return baseLevel + bonus
}

/** Weighted offensive AI skill entry for Uber Prime Evil decision tables. */
export interface WeightedUberSkillEntry113c {
  readonly skillId: number | 'melee'
  readonly baseLevel: number
  readonly weight: number
}

/** Computes Uber Diablo (`705`) melee Red Lightning Hose vs. melee/skill weights (75 vs. standard 30). */
export function getUberDiabloCombatWeights113c(inMeleeRange: boolean): readonly WeightedUberSkillEntry113c[] {
  const S = UBER_SKILLS_AND_STATES_113C
  if (inMeleeRange) {
    return [
      { skillId: S.SKILL_DIAB_LIGHT, baseLevel: 2, weight: UBER_AI_CONSTANTS_113C.DIABLO_UBER_MELEE_LIGHT_WEIGHT },
      { skillId: S.SKILL_DIAB_COLD, baseLevel: 2, weight: 25 },
      { skillId: S.SKILL_DIAB_FIRE, baseLevel: 4, weight: 15 },
      { skillId: S.SKILL_DIABLOGEDDON, baseLevel: 5, weight: 15 },
      { skillId: 'melee', baseLevel: 1, weight: 30 },
    ]
  }
  return [
    { skillId: S.SKILL_DIAB_LIGHT, baseLevel: 2, weight: 35 },
    { skillId: S.SKILL_DIAB_FIRE, baseLevel: 4, weight: 25 },
    { skillId: S.SKILL_DIAB_WALL, baseLevel: 2, weight: 20 },
    { skillId: S.SKILL_DIABLOGEDDON, baseLevel: 5, weight: 20 },
    { skillId: S.SKILL_PRIME_FIREWALL, baseLevel: 8, weight: 10 },
    { skillId: S.SKILL_DIAB_RUN, baseLevel: 5, weight: 10 },
  ]
}

/** Selects Uber Baal's curse (`Blood Mana #310` if `maxMana >= maxLife`, else `Defense Curse #309`). */
export function selectUberBaalCurseSkillId113c(targetMaxLife: number, targetMaxMana: number): 309 | 310 {
  return targetMaxMana >= targetMaxLife
    ? UBER_SKILLS_AND_STATES_113C.SKILL_BLOOD_MANA
    : UBER_SKILLS_AND_STATES_113C.SKILL_DEFENSE_CURSE
}

function pickWeighted<T extends { readonly weight: number }>(
  entries: readonly T[],
  rollLimited: RollLimitedFn113c,
): T {
  let total = 0
  for (const e of entries) total += e.weight
  let r = rollLimited(total)
  for (const e of entries) {
    if (r < e.weight) return e
    r -= e.weight
  }
  return entries[entries.length - 1]!
}

/**
 * Pure deterministic Battle.net AI planner for the three stripped Uber Prime Evil `pfnThink`
 * slots (`145: UberBaal 709`, `146: UberMephisto 704`, `147: UberDiablo 705`).
 *
 * Returns `{ kind: 'noop' }` whenever `ctx.enabled === false` (matching client-DLL `ret 4`).
 */
export function decideUberPrimeEvilAiAction113c(
  ctx: UberPrimeEvilAiContext113c,
): UberPrimeEvilAiAction113c {
  if (!ctx.enabled) return { kind: 'noop' }
  const S = UBER_SKILLS_AND_STATES_113C
  const C = UBER_AI_CONSTANTS_113C
  const counts = countUberPrimeEvilsAndMinions113c(ctx.x, ctx.y, ctx.nearbyMonsters)
  const canRollSummon = (ctx.currentFrame - ctx.lastSummonFrame) > C.MINION_SPAWN_INTERVAL_FRAMES

  if (ctx.classId === UBER_MONSTER_IDS_113C.UBER_MEPHISTO) {
    if (!ctx.hasSelfBuffOrAura) {
      return {
        kind: 'assign_aura',
        skillId: S.SKILL_CONVICTION,
        skillLevel: S.UBER_MEPHISTO_CONVICTION_SLVL,
      }
    }
    const cap = counts.isTogether ? C.MEPHISTO_MAX_MINIONS_TOGETHER : C.MEPHISTO_MAX_MINIONS_ALONE
    if (canRollSummon && counts.skeletonCount < cap && ctx.rollLimited(100) < 50) {
      const summonClass = UBER_MEPHISTO_SUMMON_POOL_113C[ctx.rollLimited(UBER_MEPHISTO_SUMMON_POOL_113C.length)]!
      return {
        kind: 'spawn_minion',
        classId: summonClass,
        x: ctx.targetX,
        y: ctx.targetY,
        maxRadius: 3,
        stateUberMinion: S.STATE_UBERMINION,
        skillIconParam: S.UBER_MINION_SKILL_ICON,
        noXp: true,
        noDrop: true,
        nextSummonFrame: ctx.currentFrame,
      }
    }
    const mephSkills: readonly WeightedUberSkillEntry113c[] = ctx.inMeleeRange
      ? [
          { skillId: S.SKILL_PRIME_POISON_NOVA, baseLevel: 7, weight: 20 },
          { skillId: S.SKILL_MEPH_FROST_NOVA, baseLevel: 1, weight: 20 },
          { skillId: S.SKILL_PRIME_BOLT, baseLevel: 20, weight: 20 },
          { skillId: S.SKILL_PRIME_LIGHTNING, baseLevel: 6, weight: 15 },
          { skillId: S.SKILL_BLIZZARD, baseLevel: 5, weight: 10 },
          { skillId: 'melee', baseLevel: 1, weight: 25 },
        ]
      : [
          { skillId: S.SKILL_PRIME_LIGHTNING, baseLevel: 6, weight: 25 },
          { skillId: S.SKILL_PRIME_BOLT, baseLevel: 20, weight: 25 },
          { skillId: S.SKILL_MEPHISTO_MISSILE, baseLevel: 5, weight: 25 },
          { skillId: S.SKILL_BLIZZARD, baseLevel: 5, weight: 15 },
          { skillId: S.SKILL_PRIME_POISON_NOVA, baseLevel: 7, weight: 10 },
        ]
    const pick = pickWeighted(mephSkills, ctx.rollLimited)
    if (pick.skillId === 'melee') {
      return { kind: 'melee', targetX: ctx.targetX, targetY: ctx.targetY }
    }
    return {
      kind: 'cast_skill',
      skillId: pick.skillId,
      skillLevel: getUberSkillLevel113c(pick.baseLevel, ctx.difficulty),
      targetX: ctx.targetX,
      targetY: ctx.targetY,
      selfCast: false,
    }
  }

  if (ctx.classId === UBER_MONSTER_IDS_113C.UBER_DIABLO) {
    const holeCap = counts.isTogether ? C.DIABLO_MAX_HOLES_TOGETHER : C.DIABLO_MAX_HOLES_ALONE
    const pitCap = counts.isTogether ? C.DIABLO_MAX_PIT_LORDS_TOGETHER : C.DIABLO_MAX_PIT_LORDS_ALONE
    if (canRollSummon && counts.demonHoleCount < holeCap && counts.pitLordCount < pitCap && ctx.rollLimited(100) < 50) {
      return {
        kind: 'spawn_minion',
        classId: UBER_MONSTER_IDS_113C.DEMON_HOLE,
        x: ctx.targetX,
        y: ctx.targetY,
        maxRadius: 3,
        stateUberMinion: S.STATE_UBERMINION,
        skillIconParam: S.UBER_MINION_SKILL_ICON,
        noXp: true,
        noDrop: true,
        nextSummonFrame: ctx.currentFrame,
      }
    }
    const pick = pickWeighted(getUberDiabloCombatWeights113c(ctx.inMeleeRange), ctx.rollLimited)
    if (pick.skillId === 'melee') {
      return { kind: 'melee', targetX: ctx.targetX, targetY: ctx.targetY }
    }
    return {
      kind: 'cast_skill',
      skillId: pick.skillId,
      skillLevel: getUberSkillLevel113c(pick.baseLevel, ctx.difficulty),
      targetX: ctx.targetX,
      targetY: ctx.targetY,
      selfCast: pick.skillId === S.SKILL_DIABLOGEDDON,
    }
  }

  // 709: Uber Baal
  if (!ctx.hasSelfBuffOrAura) {
    return {
      kind: 'cast_skill',
      skillId: S.SKILL_CHILLING_ARMOR,
      skillLevel: getUberSkillLevel113c(C.BAAL_CHILLING_ARMOR_BASE_SLVL, ctx.difficulty),
      targetX: ctx.x,
      targetY: ctx.y,
      selfCast: true,
    }
  }
  const baalCap = counts.isTogether ? C.BAAL_MAX_MINIONS_TOGETHER : C.BAAL_MAX_MINIONS_ALONE
  if (canRollSummon && counts.baalMinionCount < baalCap && ctx.rollLimited(100) < 50) {
    // Canonical Battle.net `rand() % 2`: 0 -> 732 (wraith9), 1 -> 731 (vampire9); never 733.
    const summonClass = UBER_BAAL_SUMMON_POOL_113C[ctx.rollLimited(2)]!
    return {
      kind: 'spawn_minion',
      classId: summonClass,
      x: ctx.targetX,
      y: ctx.targetY,
      maxRadius: 3,
      stateUberMinion: S.STATE_UBERMINION,
      skillIconParam: S.UBER_MINION_SKILL_ICON,
      noXp: true,
      noDrop: true,
      nextSummonFrame: ctx.currentFrame,
    }
  }
  // Blocked LoS -> 50% direct-onto-target teleport (mirrors live remnant `0x6FCD814D -> 0x6FCD834C`).
  if (!ctx.hasLineOfSight && ctx.rollLimited(100) < 50) {
    return {
      kind: 'teleport_onto_target',
      skillId: S.SKILL_BAAL_TELEPORT,
      skillLevel: getUberSkillLevel113c(1, ctx.difficulty),
      destX: ctx.targetX,
      destY: ctx.targetY,
    }
  }
  const curseSkillId = selectUberBaalCurseSkillId113c(ctx.targetMaxLife, ctx.targetMaxMana)
  const baalSkills: readonly WeightedUberSkillEntry113c[] = ctx.inMeleeRange
    ? [
        { skillId: S.SKILL_BAAL_INFERNO, baseLevel: 1, weight: 25 },
        { skillId: S.SKILL_BAAL_NOVA, baseLevel: 1, weight: 20 },
        { skillId: S.SKILL_BAAL_COLD_MISSILES, baseLevel: 1, weight: 15 },
        { skillId: curseSkillId, baseLevel: 3, weight: 15 },
        { skillId: 'melee', baseLevel: 1, weight: 25 },
      ]
    : [
        { skillId: S.SKILL_BAAL_TELEPORT, baseLevel: 1, weight: 25 },
        { skillId: S.SKILL_BAAL_INFERNO, baseLevel: 1, weight: 20 },
        { skillId: S.SKILL_BAAL_COLD_MISSILES, baseLevel: 1, weight: 20 },
        { skillId: S.SKILL_BAAL_NOVA, baseLevel: 1, weight: 15 },
        { skillId: S.SKILL_BAAL_TENTACLE, baseLevel: 1, weight: 10 },
        { skillId: curseSkillId, baseLevel: 3, weight: 10 },
      ]
  const pick = pickWeighted(baalSkills, ctx.rollLimited)
  if (pick.skillId === 'melee') {
    return { kind: 'melee', targetX: ctx.targetX, targetY: ctx.targetY }
  }
  if (pick.skillId === S.SKILL_BAAL_TELEPORT) {
    return {
      kind: 'teleport_onto_target',
      skillId: S.SKILL_BAAL_TELEPORT,
      skillLevel: getUberSkillLevel113c(1, ctx.difficulty),
      destX: ctx.targetX,
      destY: ctx.targetY,
    }
  }
  return {
    kind: 'cast_skill',
    skillId: pick.skillId,
    skillLevel: getUberSkillLevel113c(pick.baseLevel, ctx.difficulty),
    targetX: ctx.targetX,
    targetY: ctx.targetY,
    selfCast: false,
  }
}

// ─── 4. World Event (SoJ Counter -> S2C 0x5A -> 333:diabloclone) ─────────────

export interface WorldEventState113c {
  sojCount: number
  walkThreshold: number
  diabloWalks: boolean
  dcloneSpawned: boolean
  replacedSuperUniqueId: number | null
}

export interface WorldEventInitOptions113c {
  readonly initialSojCount?: number | undefined
  /** Explicit threshold; if omitted, rolls `initialSojCount + [minDelta..maxDelta]` via `rollLimited`. */
  readonly walkThreshold?: number | undefined
  readonly minDelta?: number | undefined
  readonly maxDelta?: number | undefined
  readonly rollLimited?: RollLimitedFn113c | undefined
}

export function rollNextSojWalkDelta113c(
  rollLimited: RollLimitedFn113c,
  minDelta: number = WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MIN_DELTA,
  maxDelta: number = WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MAX_DELTA,
): number {
  if (!Number.isInteger(minDelta) || !Number.isInteger(maxDelta) || minDelta < 1 || maxDelta < minDelta) {
    throw new RangeError(`Invalid SoJ walk delta range [${String(minDelta)}..${String(maxDelta)}]`)
  }
  return minDelta + rollLimited(maxDelta - minDelta + 1)
}

export function createWorldEventState113c(options: WorldEventInitOptions113c = {}): WorldEventState113c {
  const initialSojCount = Math.max(0, Math.trunc(options.initialSojCount ?? 0)) >>> 0
  const minDelta = options.minDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MIN_DELTA
  const maxDelta = options.maxDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MAX_DELTA
  const walkThreshold =
    options.walkThreshold !== undefined
      ? Math.max(1, Math.trunc(options.walkThreshold)) >>> 0
      : (initialSojCount +
          (options.rollLimited !== undefined
            ? rollNextSojWalkDelta113c(options.rollLimited, minDelta, maxDelta)
            : minDelta)) >>> 0
  return {
    sojCount: initialSojCount,
    walkThreshold,
    diabloWalks: false,
    dcloneSpawned: false,
    replacedSuperUniqueId: null,
  }
}

/** Exact item check for `UniqueItems #122` ("The Stone of Jordan", `rin`, `quality === 7`). */
export function isStoneOfJordanItem113c(item: {
  readonly code: string
  readonly quality?: number | undefined
  readonly uniqueItemId?: number | undefined
}): boolean {
  return (
    item.code.trim() === PANDEMONIUM_ITEMS_113C.RING &&
    item.quality === PANDEMONIUM_ITEMS_113C.ITEM_QUALITY_UNIQUE &&
    item.uniqueItemId === PANDEMONIUM_ITEMS_113C.UNIQUE_ID_SOJ
  )
}

/**
 * Encodes a canonical 40-byte `S2C 0x5A` EventMessage packet for World Event notifications:
 *  - `0x11`: `"%d Stones of Jordan Sold to Merchants"` (`arg = sojCount`, `color = 4`)
 *  - `0x12`: `"Diablo Walks the Earth"` (`arg = 0`, `color = 4`)
 *
 * Verified against `D2Game:0x6FC90BF0` & `D2Client:0x6FB2E5BF..0x6FB2E677`.
 */
export function encodeWorldEventS2c0x5A113c(
  eventType:
    | typeof WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_SOJ_SOLD
    | typeof WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_DIABLO_WALKS,
  sojCount = 0,
  color: number = WORLD_EVENT_CONSTANTS_113C.DEFAULT_MESSAGE_COLOR,
): Uint8Array {
  const pkt = new Uint8Array(WORLD_EVENT_CONSTANTS_113C.PACKET_LENGTH_BYTES)
  pkt[0] = WORLD_EVENT_CONSTANTS_113C.PACKET_OPCODE_EVENT_MESSAGE
  pkt[1] = eventType & 0xff
  pkt[2] = color & 0xff
  const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength)
  dv.setUint32(3, eventType === WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_SOJ_SOLD ? (sojCount >>> 0) : 0, true)
  pkt[7] = 0
  return pkt
}

export interface WorldEventSaleResult113c {
  readonly accepted: boolean
  readonly sojCount: number
  readonly triggeredWalk: boolean
  readonly packets: readonly Uint8Array[]
}

/**
 * Records one or more Stone of Jordan vendor sales, updates `pGame+0x1DCC` when provided,
 * broadcasts `S2C 0x5A` `0x11`, and arms `diabloWalks` + broadcasts `0x12` once the counter
 * reaches `state.walkThreshold` in Hell difficulty (`difficulty === 2`).
 */
export function recordSojSale113c(input: {
  readonly enabled: boolean
  readonly difficulty: number
  readonly state: WorldEventState113c
  readonly count?: number | undefined
  readonly rollLimited?: RollLimitedFn113c | undefined
  readonly minDelta?: number | undefined
  readonly maxDelta?: number | undefined
  readonly memory?: PandemoniumGameMemory113c | undefined
  readonly pGame?: number | undefined
  readonly color?: number | undefined
}): WorldEventSaleResult113c {
  if (!input.enabled) {
    return { accepted: false, sojCount: input.state.sojCount, triggeredWalk: false, packets: [] }
  }
  const delta = input.count ?? 1
  if (!Number.isInteger(delta) || delta < 1) {
    throw new RangeError(`recordSojSale113c requires positive integer count, got ${String(delta)}`)
  }
  const color = input.color ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_MESSAGE_COLOR
  input.state.sojCount = (input.state.sojCount + delta) >>> 0
  if (input.memory !== undefined && input.pGame !== undefined && input.pGame !== 0) {
    input.memory.setU32(
      (input.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0,
      input.state.sojCount,
    )
  }

  const packets: Uint8Array[] = [
    encodeWorldEventS2c0x5A113c(
      WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_SOJ_SOLD,
      input.state.sojCount,
      color,
    ),
  ]

  let triggeredWalk = false
  if (
    input.difficulty === DIFFICULTY_HELL_113C &&
    !input.state.diabloWalks &&
    input.state.sojCount >= input.state.walkThreshold
  ) {
    input.state.diabloWalks = true
    triggeredWalk = true
    if (input.memory !== undefined && input.pGame !== undefined && input.pGame !== 0) {
      input.memory.setU32((input.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_STATE) >>> 0, 1)
    }
    packets.push(
      encodeWorldEventS2c0x5A113c(WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_DIABLO_WALKS, 0, color),
    )
    const minDelta = input.minDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MIN_DELTA
    const maxDelta = input.maxDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MAX_DELTA
    const nextDelta =
      input.rollLimited !== undefined
        ? rollNextSojWalkDelta113c(input.rollLimited, minDelta, maxDelta)
        : minDelta
    input.state.walkThreshold = (input.state.sojCount + nextDelta) >>> 0
  }

  return {
    accepted: true,
    sojCount: input.state.sojCount,
    triggeredWalk,
    packets,
  }
}

export interface SuperUniqueResolution113c {
  readonly replaced: boolean
  readonly classId: number
  readonly replacedSuperUniqueId?: number | undefined
}

/**
 * Replaces the first SuperUnique spawned after `"Diablo Walks the Earth"` in Hell difficulty
 * with `333:diabloclone` (one-shot per game). Subsequent SuperUniques spawn unmodified.
 */
export function resolveSuperUniqueSpawnClassId113c(
  enabled: boolean,
  difficulty: number,
  state: WorldEventState113c,
  baseClassId: number,
  superUniqueId: number,
): SuperUniqueResolution113c {
  if (
    !enabled ||
    difficulty !== DIFFICULTY_HELL_113C ||
    !state.diabloWalks ||
    state.dcloneSpawned
  ) {
    return { replaced: false, classId: baseClassId }
  }
  state.dcloneSpawned = true
  state.replacedSuperUniqueId = superUniqueId
  return {
    replaced: true,
    classId: UBER_MONSTER_IDS_113C.DIABLO_CLONE,
    replacedSuperUniqueId: superUniqueId,
  }
}

/**
 * Per-memory set of active `pGame` pointers where opt-in Battle.net SoJ merchant resell
 * suppression (`bCanResell = 0` in `D2Game_6FCDF990_113c`) is enabled.
 * Populated ONLY when `enableBattleNetEvents === true && expansion === true`.
 */
const battleNetNoResellSojGames113c = new WeakMap<PandemoniumGameMemory113c, Set<number>>()

/**
 * O(1) kernel-internal gate checked by `D2Game_6FCDF990_113c` BEFORE reading any item attributes,
 * ensuring zero extra `hitD2CommonVa113c` calls and bit-exact stock 1.13c parity when disabled
 * or running in Classic (`!expansion`).
 */
export function hasBattleNetNoResellSoj113c(
  m: PandemoniumGameMemory113c,
  pGame: number,
): boolean {
  const games = battleNetNoResellSojGames113c.get(m)
  return games !== undefined && games.has(pGame >>> 0)
}

/**
 * Returns `true` when the sold item matches `UniqueItems #122` ("The Stone of Jordan":
 * little-endian 4CC `'rin '` = `0x206e6972`, `quality === 7`, `uniqueItemId === 122`).
 */
export function isBattleNetSojResellSuppressed113c(
  baseCodeU32: number,
  quality: number,
  uniqueItemId: number,
): boolean {
  return (
    (baseCodeU32 >>> 0) === 0x206e6972 &&
    quality === PANDEMONIUM_ITEMS_113C.ITEM_QUALITY_UNIQUE &&
    uniqueItemId === PANDEMONIUM_ITEMS_113C.UNIQUE_ID_SOJ
  )
}

// ─── 5. Unified Opt-In Controller (for `D2gsKernelBridge113c` wiring) ─────────

export interface BattleNetEventsConfig113c {
  /** Strictly opt-in; defaults to `false` so client-DLL parity is untouched. */
  readonly enableBattleNetEvents?: boolean | undefined
  readonly difficulty: number
  /** Expansion (`pGame+0x70 !== 0`); defaults to `true` when omitted for K9 compatibility. */
  readonly expansion?: boolean | undefined
  readonly gameInitSeed: number
  readonly rollLimited?: RollLimitedFn113c | undefined
  readonly worldEvent?: WorldEventInitOptions113c | undefined
}

/**
 * Stateful per-game coordinator for opt-in Battle.net Pandemonium & World Event mechanics.
 * Safe to instantiate with `{ enableBattleNetEvents: false }` (default) as a zero-side-effect guard.
 */
export class BattleNetEventsController113c {
  readonly enabled: boolean
  readonly difficulty: number
  readonly expansion: boolean
  readonly gameInitSeed: number
  readonly portals: PandemoniumPortalState113c
  readonly anchors: PandemoniumAnchorTrackerState113c
  readonly worldEvent: WorldEventState113c
  private readonly rollLimited: RollLimitedFn113c
  private readonly sojMinDelta: number
  private readonly sojMaxDelta: number
  private readonly lastSummonFrameByClass = new Map<number, number>()

  constructor(config: BattleNetEventsConfig113c) {
    this.enabled = config.enableBattleNetEvents === true
    this.difficulty = config.difficulty
    this.expansion = config.expansion !== false
    this.gameInitSeed = config.gameInitSeed >>> 0
    this.rollLimited =
      config.rollLimited ?? createSeedRoller113c({ low: this.gameInitSeed || 1, high: 0x29a })
    this.portals = createPandemoniumPortalState113c()
    this.anchors = createPandemoniumAnchorTracker113c()
    this.sojMinDelta = config.worldEvent?.minDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MIN_DELTA
    this.sojMaxDelta = config.worldEvent?.maxDelta ?? WORLD_EVENT_CONSTANTS_113C.DEFAULT_SOJ_WALK_MAX_DELTA
    this.worldEvent = createWorldEventState113c(
      this.enabled
        ? {
            ...config.worldEvent,
            rollLimited: config.worldEvent?.rollLimited ?? this.rollLimited,
          }
        : {
            initialSojCount: config.worldEvent?.initialSojCount,
            minDelta: config.worldEvent?.minDelta,
            maxDelta: config.worldEvent?.maxDelta,
            walkThreshold: config.worldEvent?.walkThreshold,
          },
    )
  }

  tryCubeTransmute(
    levelId: number,
    cubeItems: readonly PandemoniumCubeItemRef113c[],
    memory?: PandemoniumGameMemory113c,
    pGame?: number,
  ): PandemoniumCubeTransmuteResult113c {
    return evaluatePandemoniumCubeTransmute113c({
      enabled: this.enabled,
      difficulty: this.difficulty,
      levelId,
      cubeItems,
      state: this.portals,
      rollLimited: this.rollLimited,
      memory,
      pGame,
    })
  }

  onPresetUnit(
    levelId: number,
    preset: PandemoniumPresetUnit113c,
    externalL134ObjectCount?: number,
  ): PandemoniumPresetDecision113c {
    return evaluatePandemoniumPresetUnit113c(
      levelId,
      preset,
      this.gameInitSeed,
      this.anchors,
      this.enabled && this.difficulty === DIFFICULTY_HELL_113C,
      externalL134ObjectCount !== undefined ? { externalL134ObjectCount } : undefined,
    )
  }

  /** Reverts the one-shot anchor flag for `levelId` if live `MONSTER_Create` failed to place any boss. */
  rollbackPresetAnchorSpawn(levelId: number): void {
    if (levelId === PANDEMONIUM_LEVELS_113C.MATRONS_DEN) {
      this.anchors.spawnedL133Lilith = false
    } else if (levelId === PANDEMONIUM_LEVELS_113C.FORGOTTEN_SANDS) {
      this.anchors.spawnedL134Duriel = false
    } else if (levelId === PANDEMONIUM_LEVELS_113C.FURNACE_OF_PAIN) {
      this.anchors.spawnedL135Izual = false
    } else if (levelId === PANDEMONIUM_LEVELS_113C.UBER_TRISTRAM) {
      this.anchors.spawnedL136PrimeEvils = false
    }
  }

  decidePrimeEvilAi(
    input: Omit<UberPrimeEvilAiContext113c, 'enabled' | 'difficulty' | 'lastSummonFrame' | 'rollLimited'> & {
      readonly lastSummonFrame?: number | undefined
    },
  ): UberPrimeEvilAiAction113c {
    const lastSummonFrame =
      input.lastSummonFrame ??
      this.lastSummonFrameByClass.get(input.classId) ??
      -UBER_AI_CONSTANTS_113C.MINION_SPAWN_INTERVAL_FRAMES - 1
    const action = decideUberPrimeEvilAiAction113c({
      ...input,
      enabled: this.enabled,
      difficulty: this.difficulty,
      lastSummonFrame,
      rollLimited: this.rollLimited,
    })
    if (action.kind === 'spawn_minion') {
      this.lastSummonFrameByClass.set(input.classId, action.nextSummonFrame)
    }
    return action
  }

  /** Registers `(memory, pGame)` for SoJ vendor no-resell suppression when enabled in Expansion. */
  bindKernelNoResellSoj(memory: PandemoniumGameMemory113c, pGame: number): void {
    const gamePtr = pGame >>> 0
    if (!this.enabled || !this.expansion || gamePtr === 0) return
    let games = battleNetNoResellSojGames113c.get(memory)
    if (games === undefined) {
      games = new Set<number>()
      battleNetNoResellSojGames113c.set(memory, games)
    }
    games.add(gamePtr)
  }

  /** Unregisters `(memory, pGame)` from SoJ vendor no-resell suppression on game teardown. */
  unbindKernelNoResellSoj(memory: PandemoniumGameMemory113c, pGame: number): void {
    const gamePtr = pGame >>> 0
    if (gamePtr === 0) return
    const games = battleNetNoResellSojGames113c.get(memory)
    if (games === undefined) return
    games.delete(gamePtr)
    if (games.size === 0) {
      battleNetNoResellSojGames113c.delete(memory)
    }
  }

  /** Checks whether `item` is `UniqueItems #122` ("The Stone of Jordan"). */
  isStoneOfJordan(item: {
    readonly code: string
    readonly quality?: number | undefined
    readonly uniqueItemId?: number | undefined
  }): boolean {
    return isStoneOfJordanItem113c(item)
  }

  /**
   * Applies an externally coordinated Realm-wide SoJ counter update to this Expansion game,
   * syncing `pGame+0x1DCC` and encoding a 40B `S2C 0x5A (0x11)` notification without touching
   * `diabloWalks` or `walkThreshold`.
   */
  applyExternalSojCount(
    sojCount: number,
    memory?: PandemoniumGameMemory113c,
    pGame?: number,
    color?: number,
  ): { readonly accepted: boolean; readonly packet: Uint8Array | null } {
    if (!this.enabled || !this.expansion) {
      return { accepted: false, packet: null }
    }
    const normalized =
      (Number.isFinite(sojCount)
        ? Math.min(0xffffffff, Math.max(0, Math.trunc(sojCount)))
        : 0) >>> 0
    this.worldEvent.sojCount = normalized
    if (memory !== undefined && pGame !== undefined && (pGame >>> 0) !== 0) {
      memory.setU32(
        (pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0,
        normalized,
      )
    }
    return {
      accepted: true,
      packet: encodeWorldEventS2c0x5A113c(
        WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_SOJ_SOLD,
        normalized,
        color,
      ),
    }
  }

  /**
   * Arms `"Diablo Walks the Earth"` from an external Realm-wide trigger in a Hell Expansion game,
   * enforcing authentic 1.13c one-shot protection unless `forceRearm: true` is explicitly supplied.
   */
  armExternalDiabloWalks(options?: {
    readonly sojCount?: number | undefined
    readonly forceRearm?: boolean | undefined
    readonly memory?: PandemoniumGameMemory113c | undefined
    readonly pGame?: number | undefined
    readonly color?: number | undefined
  }): {
    readonly armed: boolean
    readonly alreadyWalked: boolean
    readonly alreadySpawned: boolean
    readonly packet: Uint8Array | null
  } {
    if (!this.enabled || !this.expansion || this.difficulty !== DIFFICULTY_HELL_113C) {
      return {
        armed: false,
        alreadyWalked: this.worldEvent.diabloWalks,
        alreadySpawned: this.worldEvent.dcloneSpawned,
        packet: null,
      }
    }
    if (options?.sojCount !== undefined) {
      const normalized =
        (Number.isFinite(options.sojCount)
          ? Math.min(0xffffffff, Math.max(0, Math.trunc(options.sojCount)))
          : 0) >>> 0
      this.worldEvent.sojCount = normalized
      if (options.memory !== undefined && options.pGame !== undefined && (options.pGame >>> 0) !== 0) {
        options.memory.setU32(
          (options.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_SOJ_COUNT) >>> 0,
          normalized,
        )
      }
    }
    if (this.worldEvent.diabloWalks && options?.forceRearm !== true) {
      return {
        armed: false,
        alreadyWalked: true,
        alreadySpawned: this.worldEvent.dcloneSpawned,
        packet: null,
      }
    }
    const wasWalked = this.worldEvent.diabloWalks
    if (options?.forceRearm === true) {
      this.worldEvent.dcloneSpawned = false
      this.worldEvent.replacedSuperUniqueId = null
    }
    this.worldEvent.diabloWalks = true
    if (options?.memory !== undefined && options.pGame !== undefined && (options.pGame >>> 0) !== 0) {
      options.memory.setU32(
        (options.pGame + PGAME_OFFSETS_PANDEMONIUM_113C.WORLD_EVENT_STATE) >>> 0,
        1,
      )
    }
    return {
      armed: true,
      alreadyWalked: wasWalked,
      alreadySpawned: false,
      packet: encodeWorldEventS2c0x5A113c(
        WORLD_EVENT_CONSTANTS_113C.EVENT_TYPE_DIABLO_WALKS,
        0,
        options?.color,
      ),
    }
  }

  onItemSoldToMerchant(
    item: { readonly code: string; readonly quality?: number | undefined; readonly uniqueItemId?: number | undefined },
    memory?: PandemoniumGameMemory113c,
    pGame?: number,
  ): WorldEventSaleResult113c {
    if (!this.enabled || !this.expansion || !isStoneOfJordanItem113c(item)) {
      return { accepted: false, sojCount: this.worldEvent.sojCount, triggeredWalk: false, packets: [] }
    }
    return this.recordSojSale(1, memory, pGame)
  }

  recordSojSale(
    count = 1,
    memory?: PandemoniumGameMemory113c,
    pGame?: number,
  ): WorldEventSaleResult113c {
    if (!this.enabled || !this.expansion) {
      return { accepted: false, sojCount: this.worldEvent.sojCount, triggeredWalk: false, packets: [] }
    }
    return recordSojSale113c({
      enabled: this.enabled,
      difficulty: this.difficulty,
      state: this.worldEvent,
      count,
      rollLimited: this.rollLimited,
      minDelta: this.sojMinDelta,
      maxDelta: this.sojMaxDelta,
      memory,
      pGame,
    })
  }

  resolveSuperUniqueSpawn(baseClassId: number, superUniqueId: number): SuperUniqueResolution113c {
    if (!this.expansion) {
      return { replaced: false, classId: baseClassId }
    }
    return resolveSuperUniqueSpawnClassId113c(
      this.enabled,
      this.difficulty,
      this.worldEvent,
      baseClassId,
      superUniqueId,
    )
  }

  /** Reverts one-shot Diablo Clone consumption when live `MONSTER_Create` returns `0`. */
  rollbackSuperUniqueSpawn(): void {
    this.worldEvent.dcloneSpawned = false
    this.worldEvent.replacedSuperUniqueId = null
  }
}

// ─── 6. Deterministic OOF Oracle Spawn Directive Contracts (`#2106`) ─────────

/**
 * Deterministic pre-frame portal spawn directive (`#2106`), invoking live
 * `D2Game:0x6FCC24C0` (`PORTAL_SpawnLinkedPortalPair`) on both the OOF Oracle DLL
 * (`spawnportal`) and `D2gsKernelBridge113c` before Queue-1 C2S inputs of step `frame -> frame + 1`.
 */
export interface OracleSpawnPortalSpec113c {
  /** Kernel frame (`>= 2`) before step `frame -> frame + 1` (DLL scenario frame `frame + 1`). */
  readonly frame: number
  /** Destination level ID (`1..136`, same Act as player's current room). */
  readonly destLevel: number
  /** Subtile X offset from player position (`-256..256`, default `0`). */
  readonly dx?: number | undefined
  /** Subtile Y offset from player position (`-256..256`, default `0`). */
  readonly dy?: number | undefined
  /** Portal object class ID (`0x3B` = 59 or `0x3C` = 60, default `0x3C`). */
  readonly portalClass?: 0x3b | 0x3c | undefined
  /** `0` = radius-3 free-position search (default); `1` = direct coordinates. */
  readonly directCoords?: 0 | 1 | undefined
}

/**
 * Deterministic pre-frame monster spawn directive (`#2106`), invoking live
 * `D2Game:0x6FD0EF10` (`MONSTER_Create`) on both the OOF Oracle DLL
 * (`spawnmonster`) and `D2gsKernelBridge113c` before Queue-1 C2S inputs of step `frame -> frame + 1`.
 */
export interface OracleSpawnMonsterSpec113c {
  /** Kernel frame (`>= 2`) before step `frame -> frame + 1` (DLL scenario frame `frame + 1`). */
  readonly frame: number
  /** `MonStats.txt` `hcIdx` (`0..733`). */
  readonly classId: number
  /** Subtile X offset from player position (`-256..256`). */
  readonly dx: number
  /** Subtile Y offset from player position (`-256..256`). */
  readonly dy: number
  /** Search radius (`-1` exact tile, or `1..64` rings; `0` forbidden; default `4`). */
  readonly maxRadius?: number | undefined
  /** `D2MonsterCreateStrc.wFlags` (`0..0xFFFF`, default `0`). */
  readonly flags?: number | undefined
}

export const MAX_ORACLE_SPAWN_PORTALS_113C = 16
export const MAX_ORACLE_SPAWN_MONSTERS_113C = 64
