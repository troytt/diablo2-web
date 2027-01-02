// Auto-generated Diablo II 1.13c 210-Skill Catalog
// Ground truth parsed from Skills.txt, SkillDesc.txt, string.tbl, and MPQs.
// Pure deterministic types and in-place hydration holder. Entry points load the
// companion `skills-catalog.json` payload and call `hydrateSkillsCatalog()`.

import type { CharacterClassCode } from '../units/classes.ts'

export interface SynergyBonusInfo {
  readonly providerId: number
  readonly providerName: string
  readonly percentPerLevel: number
  readonly type: 'damage' | 'elemental' | 'duration' | 'attack' | 'life' | 'defense' | 'toHit' | 'magic'
  readonly labelEn?: string | undefined
  readonly labelZh?: string | undefined
}

export interface SynergyGivenInfo {
  readonly targetId: number
  readonly targetName: string
  readonly targetNameZh: string
  readonly percentPerLevel: number
}

export interface DescLineDefinition {
  readonly lineType: number
  readonly textaKey?: string | undefined
  readonly textbKey?: string | undefined
  readonly textaEn?: string | undefined
  readonly textaZh?: string | undefined
  readonly textbEn?: string | undefined
  readonly textbZh?: string | undefined
  readonly calca?: string | undefined
  readonly calcb?: string | undefined
}

export interface MinionBaseStats {
  readonly code: string
  readonly minHP: number
  readonly maxHP: number
  readonly minDam: number
  readonly maxDam: number
}

export interface SkillCatalogEntry {
  readonly id: number
  readonly name: string
  readonly nameZh: string
  readonly classCode: CharacterClassCode
  readonly classNameZh: string
  readonly tabIndex: number
  readonly tabName: string
  readonly tabNameZh: string
  readonly row: number
  readonly col: number
  readonly reqlevel: number
  readonly reqskills: readonly number[]
  readonly dependents: readonly number[]
  readonly mana: number
  readonly lvlmana: number
  readonly minmana: number
  readonly manashift: number
  readonly delay: number
  readonly descdam?: string | undefined
  readonly hitshift: number
  readonly srcDamage: number
  readonly minDam: number
  readonly maxDam: number
  readonly minLevDam: readonly number[]
  readonly maxLevDam: readonly number[]
  readonly eType: string
  readonly eMin: number
  readonly eMax: number
  readonly eMinLev: readonly number[]
  readonly eMaxLev: readonly number[]
  readonly eLen: number
  readonly eLevLen: readonly number[]
  readonly toHit: number
  readonly toHitLev: number
  readonly toHitCalc?: string | undefined
  readonly auraLenCalc?: string | undefined
  readonly startmana: number
  readonly params: Readonly<Record<string, number | undefined>>
  readonly synergyFormulas: {
    readonly physical?: string | undefined
    readonly elemental?: string | undefined
    readonly duration?: string | undefined
  }
  readonly synergiesReceived: readonly SynergyBonusInfo[]
  readonly synergiesGiven: readonly SynergyGivenInfo[]
  readonly masteries: readonly number[]
  readonly descLines?: readonly DescLineDefinition[] | undefined
  readonly dsc2Lines?: readonly DescLineDefinition[] | undefined
  readonly minionStats?: MinionBaseStats | undefined
  readonly shortDesc: string
  readonly shortDescZh: string
  readonly longDesc: string
  readonly longDescZh: string
  readonly icon: string
  readonly iconActive: string
}

export type SkillsCatalogPayload = readonly SkillCatalogEntry[]

const skillsCatalogBacking: SkillCatalogEntry[] = []
const skillsByIdBacking: Record<number, SkillCatalogEntry> = {}
const skillsByClassBacking: Record<CharacterClassCode, SkillCatalogEntry[]> = {
  ama: [],
  sor: [],
  nec: [],
  pal: [],
  bar: [],
  dru: [],
  ass: [],
}
const hydrateListeners = new Set<() => void>()
let skillsCatalogHydrated = false
let skillsCatalogRevision = 0

export const SKILLS_CATALOG: readonly SkillCatalogEntry[] = skillsCatalogBacking

export const SKILLS_BY_ID: Readonly<Record<number, SkillCatalogEntry>> = skillsByIdBacking

export const CANONICAL_113C_SKILLS: Readonly<Record<number, SkillCatalogEntry>> = SKILLS_BY_ID

export const SKILLS_BY_CLASS: Readonly<Record<CharacterClassCode, readonly SkillCatalogEntry[]>> = Object.freeze({
  ama: skillsByClassBacking.ama,
  sor: skillsByClassBacking.sor,
  nec: skillsByClassBacking.nec,
  pal: skillsByClassBacking.pal,
  bar: skillsByClassBacking.bar,
  dru: skillsByClassBacking.dru,
  ass: skillsByClassBacking.ass,
})

export function isSkillsCatalogHydrated(): boolean {
  return skillsCatalogHydrated
}

export function getSkillsCatalogRevision(): number {
  return skillsCatalogRevision
}

export function onSkillsCatalogHydrated(listener: () => void): () => void {
  hydrateListeners.add(listener)
  return () => {
    hydrateListeners.delete(listener)
  }
}

export function hydrateSkillsCatalog(payload: SkillsCatalogPayload): void {
  skillsCatalogBacking.length = 0
  for (const key of Object.keys(skillsByIdBacking)) {
    delete skillsByIdBacking[Number(key)]
  }
  skillsByClassBacking.ama.length = 0
  skillsByClassBacking.sor.length = 0
  skillsByClassBacking.nec.length = 0
  skillsByClassBacking.pal.length = 0
  skillsByClassBacking.bar.length = 0
  skillsByClassBacking.dru.length = 0
  skillsByClassBacking.ass.length = 0
  for (let i = 0; i < payload.length; i += 1) {
    const entry = payload[i]!
    skillsCatalogBacking.push(entry)
    skillsByIdBacking[entry.id] = entry
    skillsByClassBacking[entry.classCode]?.push(entry)
  }
  skillsCatalogHydrated = true
  skillsCatalogRevision += 1
  for (const listener of hydrateListeners) {
    listener()
  }
}

/**
 * Evaluates 1.13c canonical skill mana cost (24.8 fixed-point `manaCost256` and `manaCost`)
 * and casting delay (`delayFrames`) directly from `CANONICAL_113C_SKILLS` (`Skills.txt`).
 * Formula (`D2Common.dll` / `D2Game.dll`):
 * `manaCost256 = Math.max(minmana << 8, (mana + lvlmana * (slvl - 1)) << manashift)`
 */
export function evaluateCanonicalSkillMana113c(
  skillId: number,
  slvl: number,
): {
  readonly manaCost256: number
  readonly manaCost: number
  readonly delayFrames: number
} {
  const entry = CANONICAL_113C_SKILLS[skillId]
  if (!entry) {
    return { manaCost256: 0, manaCost: 0, delayFrames: 0 }
  }
  const lvl = Math.max(1, Math.trunc(slvl))
  if (entry.mana === 0 && entry.lvlmana === 0) {
    return { manaCost256: 0, manaCost: 0, delayFrames: entry.delay }
  }
  const raw256 = (entry.mana + entry.lvlmana * (lvl - 1)) << entry.manashift
  const min256 = entry.minmana << 8
  const manaCost256 = Math.max(0, Math.max(min256, raw256))
  const manaCost = manaCost256 / 256
  return {
    manaCost256,
    manaCost,
    delayFrames: entry.delay,
  }
}
