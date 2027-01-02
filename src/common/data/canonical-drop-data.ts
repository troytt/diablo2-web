// Auto-generated canonical Blizzard 1.13c drop tables
// Pure deterministic types and in-place hydration holder. Entry points load the
// companion `canonical-drop-data.json` payload and call `hydrateCanonicalDropData()`.

export interface RawDifficultyLevel {
  readonly name: string
  readonly uberCodeOddsNormal: number
  readonly uberCodeOddsGood: number
  readonly ultraCodeOddsNormal: number
  readonly ultraCodeOddsGood: number
}

export interface CanonicalDropDataPayload {
  readonly RAW_DIFFICULTY_LEVELS: string
  readonly RAW_TC_EX: string
  readonly RAW_WEAPONS: string
  readonly RAW_ARMOR: string
  readonly RAW_MISC: string
  readonly RAW_ITEM_RATIO: string
  readonly RAW_ITEM_TYPES: string
  readonly RAW_UNIQUE_ITEMS: string
  readonly RAW_SET_ITEMS: string
  readonly RAW_SETS: string
  readonly RAW_MAGIC_PREFIX: string
  readonly RAW_MAGIC_SUFFIX: string
  readonly RAW_RARE_PREFIX: string
  readonly RAW_RARE_SUFFIX: string
  readonly RAW_MONSTATS: string
  readonly RAW_SUPERUNIQUES: string
}

export let RAW_DIFFICULTY_LEVELS: string = ''
export let RAW_TC_EX: string = ''
export let RAW_WEAPONS: string = ''
export let RAW_ARMOR: string = ''
export let RAW_MISC: string = ''
export let RAW_ITEM_RATIO: string = ''
export let RAW_ITEM_TYPES: string = ''
export let RAW_UNIQUE_ITEMS: string = ''
export let RAW_SET_ITEMS: string = ''
export let RAW_SETS: string = ''
export let RAW_MAGIC_PREFIX: string = ''
export let RAW_MAGIC_SUFFIX: string = ''
export let RAW_RARE_PREFIX: string = ''
export let RAW_RARE_SUFFIX: string = ''
export let RAW_MONSTATS: string = ''
export let RAW_SUPERUNIQUES: string = ''

const hydrateListeners = new Set<() => void>()
let dropDataHydrated = false
let dropDataRevision = 0

export function isCanonicalDropDataHydrated(): boolean {
  return dropDataHydrated
}

export function getCanonicalDropDataRevision(): number {
  return dropDataRevision
}

export function onCanonicalDropDataHydrated(listener: () => void): () => void {
  hydrateListeners.add(listener)
  return () => {
    hydrateListeners.delete(listener)
  }
}

export function hydrateCanonicalDropData(payload: CanonicalDropDataPayload): void {
  RAW_DIFFICULTY_LEVELS = payload.RAW_DIFFICULTY_LEVELS
  RAW_TC_EX = payload.RAW_TC_EX
  RAW_WEAPONS = payload.RAW_WEAPONS
  RAW_ARMOR = payload.RAW_ARMOR
  RAW_MISC = payload.RAW_MISC
  RAW_ITEM_RATIO = payload.RAW_ITEM_RATIO
  RAW_ITEM_TYPES = payload.RAW_ITEM_TYPES
  RAW_UNIQUE_ITEMS = payload.RAW_UNIQUE_ITEMS
  RAW_SET_ITEMS = payload.RAW_SET_ITEMS
  RAW_SETS = payload.RAW_SETS
  RAW_MAGIC_PREFIX = payload.RAW_MAGIC_PREFIX
  RAW_MAGIC_SUFFIX = payload.RAW_MAGIC_SUFFIX
  RAW_RARE_PREFIX = payload.RAW_RARE_PREFIX
  RAW_RARE_SUFFIX = payload.RAW_RARE_SUFFIX
  RAW_MONSTATS = payload.RAW_MONSTATS
  RAW_SUPERUNIQUES = payload.RAW_SUPERUNIQUES
  dropDataHydrated = true
  dropDataRevision += 1
  for (const listener of hydrateListeners) {
    listener()
  }
}
