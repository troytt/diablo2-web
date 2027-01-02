/**
 * Pure 1.13c automap layer mapping (`Levels.txt` `Layer`) and shrine badge metadata.
 * Shared by `src/client/ui/minimap.ts`, `src/client/automap/automap-view.ts`, and
 * `src/client/scene/world-renderer.ts`.
 */

import type { D2ColorCode } from '../skills/skills-meta.ts'

export interface AutomapShrineBadgeSpec {
  readonly code: number
  readonly shortEn: string
  readonly shortZh: string
  readonly labelColor: D2ColorCode
  readonly markerColor: readonly [number, number, number, number]
  readonly overlayToken?: string | undefined
  readonly isDanger?: boolean | undefined
}

/**
 * MapHack-style shrine type badge specifications (`Shrines.txt` `Code 0..22`, Issue #881).
 */
export const AUTOMAP_SHRINE_BADGES: Readonly<Record<number, AutomapShrineBadgeSpec>> = Object.freeze({
  0: { code: 0, shortEn: 'Shrine', shortZh: '神殿', labelColor: 'yellow', markerColor: [1.0, 0.9, 0.25, 1.0] },
  1: { code: 1, shortEn: 'Refill', shortZh: '全满', labelColor: 'red', markerColor: [1.0, 0.3, 0.3, 1.0] },
  2: { code: 2, shortEn: 'HP', shortZh: '生命', labelColor: 'red', markerColor: [1.0, 0.25, 0.25, 1.0] },
  3: { code: 3, shortEn: 'MP', shortZh: '法力', labelColor: 'blue', markerColor: [0.35, 0.55, 1.0, 1.0] },
  4: { code: 4, shortEn: 'HPEx', shortZh: '换血', labelColor: 'red', markerColor: [0.95, 0.35, 0.55, 1.0] },
  5: { code: 5, shortEn: 'MPEx', shortZh: '换蓝', labelColor: 'blue', markerColor: [0.45, 0.45, 0.95, 1.0] },
  6: { code: 6, shortEn: 'Armor', shortZh: '防御', labelColor: 'blue', markerColor: [0.4, 0.85, 1.0, 1.0], overlayToken: 'shrine_armor' },
  7: { code: 7, shortEn: 'Combat', shortZh: '战斗', labelColor: 'blue', markerColor: [0.3, 0.95, 0.95, 1.0], overlayToken: 'shrine_combat' },
  8: { code: 8, shortEn: 'ResF', shortZh: '火抗', labelColor: 'red', markerColor: [1.0, 0.3, 0.2, 1.0], overlayToken: 'shrine_resist_fire' },
  9: { code: 9, shortEn: 'ResC', shortZh: '冰抗', labelColor: 'blue', markerColor: [0.35, 0.7, 1.0, 1.0], overlayToken: 'shrine_resist_cold' },
  10: { code: 10, shortEn: 'ResL', shortZh: '电抗', labelColor: 'yellow', markerColor: [1.0, 1.0, 0.3, 1.0], overlayToken: 'shrine_resist_lightning' },
  11: { code: 11, shortEn: 'ResP', shortZh: '毒抗', labelColor: 'green', markerColor: [0.2, 1.0, 0.3, 1.0], overlayToken: 'shrine_resist_poison' },
  12: { code: 12, shortEn: 'Skill', shortZh: '技能', labelColor: 'orange', markerColor: [1.0, 0.66, 0.0, 1.0], overlayToken: 'shrine_skill' },
  13: { code: 13, shortEn: 'ManaR', shortZh: '回蓝', labelColor: 'blue', markerColor: [0.45, 0.75, 1.0, 1.0], overlayToken: 'shrine_mana_regen' },
  14: { code: 14, shortEn: 'Stam', shortZh: '耐力', labelColor: 'white', markerColor: [0.95, 0.95, 0.95, 1.0], overlayToken: 'shrine_stamina' },
  15: { code: 15, shortEn: 'Exp', shortZh: '经验', labelColor: 'gold', markerColor: [1.0, 0.85, 0.25, 1.0], overlayToken: 'shrine_experience' },
  16: { code: 16, shortEn: 'Enirhs', shortZh: '辨视', labelColor: 'blue', markerColor: [0.3, 0.95, 0.95, 1.0] },
  17: { code: 17, shortEn: 'Portal', shortZh: '传送', labelColor: 'blue', markerColor: [0.25, 0.95, 1.0, 1.0] },
  18: { code: 18, shortEn: 'Gem', shortZh: '宝石', labelColor: 'purple', markerColor: [0.85, 0.25, 1.0, 1.0] },
  19: { code: 19, shortEn: 'Fire!', shortZh: '火焰!', labelColor: 'orange', markerColor: [1.0, 0.45, 0.0, 1.0], isDanger: true },
  20: { code: 20, shortEn: 'Mon!', shortZh: '怪物!', labelColor: 'orange', markerColor: [1.0, 0.5, 0.1, 1.0], isDanger: true },
  21: { code: 21, shortEn: 'Expl!', shortZh: '爆裂!', labelColor: 'red', markerColor: [1.0, 0.2, 0.1, 1.0], isDanger: true },
  22: { code: 22, shortEn: 'Psn!', shortZh: '剧毒!', labelColor: 'red', markerColor: [0.95, 0.25, 0.25, 1.0], isDanger: true },
})

export function resolveAutomapShrineBadge(shrineCode: number): AutomapShrineBadgeSpec {
  return AUTOMAP_SHRINE_BADGES[shrineCode] ?? AUTOMAP_SHRINE_BADGES[0]!
}

export const AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C = 100

/**
 * Exact v1.13c `Levels.txt` `Layer` column (`D2Common.#10749(levelId)->+0x08`, `Id = 0..136`, max Layer = `99`).
 * Eliminates `% 100` collisions across all 136 v1.13c levels (`Level 100 -> 74`, `Level 101 -> 75`, `Level 103 -> 77`,
 * `Level 109 -> 79`, `Level 131 -> 98`, `Level 132 -> 99`, `Level 136 -> 25`).
 */
export const LEVEL_AUTOMAP_LAYER_113C: readonly number[] = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10, 11,
  12, 13, 14, 15, 16, 17, 0, 0, 0, 18, 19, 20, 0, 0, 21, 22, 23, 24, 25, 26,
  27, 27, 27, 27, 27, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
  42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 57, 57, 57, 57,
  57, 57, 57, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73,
  74, 75, 76, 77, 77, 77, 77, 78, 78, 79, 79, 79, 79, 80, 81, 82, 83, 84, 85, 86,
  87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 11, 28, 92, 25,
]

/**
 * Resolve v1.13c `Levels.txt` `dwLayer` (`0..99`) for a level ID (`1..136`).
 */
export function resolveAutomapLayerId113c(levelId: number): number {
  const id = Math.trunc(levelId)
  if (id >= 0 && id < LEVEL_AUTOMAP_LAYER_113C.length) {
    return LEVEL_AUTOMAP_LAYER_113C[id]!
  }
  if (id > 0) {
    return id % AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C
  }
  return 0
}
