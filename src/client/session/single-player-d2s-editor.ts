/**
 * Pure Diablo II v1.13c Single-Player `.d2s` Save Editor Engine
 * (`src/client/session/single-player-d2s-editor.ts`).
 *
 * Strictly pure TypeScript (zero DOM, zero Node built-ins, zero server/d2kern imports):
 * - Loads any valid 1.13c v96 `.d2s` save via `readD2sSave113c` while preserving all
 *   unmodified binary sections losslessly (items, corpse, mercenary + merc items,
 *   iron golem, hotkeys, hand skills, menu appearance, mapSeed, npcIntro, timestamps).
 * - Enforces exact 1.13c binary widths (`ItemStatCost.txt` `CSvBits`):
 *     - str / ene / dex / vit / statPts: 10-bit (`0..1023`)
 *     - skillPts (`newskills`): 8-bit (`0..255`)
 *     - hp / maxHp / mana / maxMana / stamina / maxStamina: 21-bit fixed-point (`<< 8`, `0..8191` display)
 *     - level: 7-bit (`1..99`, synced with header `0x2B` and `Experience.txt`)
 *     - experience: 32-bit (`0..3,837,739,017`)
 *     - gold: `0 .. clvl * 10,000` (`D2Common.#10459`), goldBank: `0 .. 2,500,000` (`D2Common.#11060`)
 * - Enforces `D2Common.#10795` (`0x6FD7D140`) quest-word load normalization and
 *   `D2Common.#10979` (`0x6FDB7D60`) waypoint invariants (`0x02 0x01` header + WP 0 always ON),
 *   and avoids `+0xD4` inventory-item wipeout flags (e.g. A2Q1 bit 5 without `'ass '`).
 */

import { CANONICAL_QUESTS_BY_ACT, onCanonicalQuestDataHydrated, type CanonicalQuestItem } from '../../common/data/canonical-quest-data.ts'
import { formatUint32WithCommas113c } from '../../common/ui/d2lang-text-113c.ts'
import { getInventoryGoldLimit, STASH_GOLD_CAP } from '../../common/items/inventory-model.ts'
import {
  getExpThreshold113c,
  MAX_CHARACTER_LEVEL_113C,
} from '../../common/progression/experience-113c.ts'
import {
  CANONICAL_SKILL_TREE,
  getSkillsForClass,
  type SkillNode,
} from '../../common/skills/skill-tree.ts'
import { getSkillName } from '../../common/skills/skills-meta.ts'
import {
  CANONICAL_CHARSTATS,
  type CharacterClassCode,
} from '../../common/units/classes.ts'
import {
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type CharClassId,
  type D2sDecodedCharacterSave,
} from '../../netproto/index.ts'
import {
  ACT_WAYPOINTS,
  questFlagWordIndex,
  type WaypointEntry,
} from '../ui/panels/quest-waypoint-data.ts'
import { characterTitle113c } from './game-completion-113c.ts'
import type { BilingualMessage } from './single-player-d2s.ts'

export const D2S_MAX_CORE_STAT_113C = 1023 // 10-bit CSvBits
export const D2S_MAX_STAT_PTS_113C = 1023 // 10-bit CSvBits
export const D2S_MAX_SKILL_PTS_113C = 255 // 8-bit CSvBits
export const D2S_MAX_VITAL_DISPLAY_113C = 8191 // floor(0x1fffff / 256)
export const D2S_MAX_EXPERIENCE_113C = 3_837_739_017 // Experience.txt row 99
export const D2S_STANDARD_SKILL_CAP_113C = 20
export const D2S_UNLOCKED_SKILL_CAP = 99
export const D2S_WAYPOINT_COUNT_113C = 39
export const D2S_QUEST_WORD_COUNT_113C = 48
export const D2S_FIXED_POINT_SHIFT = 8

export type DifficultyIndex = 0 | 1 | 2
export type ActIndex = 0 | 1 | 2 | 3 | 4

export const CLASS_ID_TO_CODE_113C: Readonly<Record<CharClassId, CharacterClassCode>> = {
  0: 'ama',
  1: 'sor',
  2: 'nec',
  3: 'pal',
  4: 'bar',
  5: 'dru',
  6: 'ass',
}

export const CLASS_ID_TO_EXP_NAME_113C: Readonly<Record<CharClassId, string>> = {
  0: 'Amazon',
  1: 'Sorceress',
  2: 'Necromancer',
  3: 'Paladin',
  4: 'Barbarian',
  5: 'Druid',
  6: 'Assassin',
}

export const CLASS_SKILL_BASE_113C: Readonly<Record<CharacterClassCode, number>> = {
  ama: 6,
  sor: 36,
  nec: 66,
  pal: 96,
  bar: 126,
  dru: 221,
  ass: 251,
}

export const CLASS_SKILL_TAB_LABELS: Readonly<
  Record<CharacterClassCode, readonly [BilingualMessage, BilingualMessage, BilingualMessage]>
> = {
  ama: [
    { zh: '弓与十字弓技能', en: 'Bow and Crossbow' },
    { zh: '被动与魔法技能', en: 'Passive and Magic' },
    { zh: '标枪与长矛技能', en: 'Javelin and Spear' },
  ],
  sor: [
    { zh: '火焰法术', en: 'Fire Spells' },
    { zh: '闪电法术', en: 'Lightning Spells' },
    { zh: '冰冷法术', en: 'Cold Spells' },
  ],
  nec: [
    { zh: '诅咒', en: 'Curses' },
    { zh: '毒素与白骨法术', en: 'Poison and Bone' },
    { zh: '召唤法术', en: 'Summoning Spells' },
  ],
  pal: [
    { zh: '作战技能', en: 'Combat Skills' },
    { zh: '攻击灵气', en: 'Offensive Auras' },
    { zh: '防御灵气', en: 'Defensive Auras' },
  ],
  bar: [
    { zh: '战斗技能', en: 'Combat Skills' },
    { zh: '战斗专家', en: 'Combat Masteries' },
    { zh: '呐喊', en: 'Warcries' },
  ],
  dru: [
    { zh: '召唤技能', en: 'Summoning' },
    { zh: '变形技能', en: 'Shape Shifting' },
    { zh: '元素技能', en: 'Elemental' },
  ],
  ass: [
    { zh: '陷阱', en: 'Traps' },
    { zh: '影子训练', en: 'Shadow Disciplines' },
    { zh: '武学艺术', en: 'Martial Arts' },
  ],
}

export const ACT_LABELS_113C: readonly BilingualMessage[] = [
  { zh: '第一幕 · 罗格营地', en: 'Act I · Rogue Encampment' },
  { zh: '第二幕 · 鲁·高因', en: 'Act II · Lut Gholein' },
  { zh: '第三幕 · 库拉斯特海港', en: 'Act III · Kurast Docks' },
  { zh: '第四幕 · 群魔堡垒', en: 'Act IV · Pandemonium Fortress' },
  { zh: '第五幕 · 哈洛加斯', en: 'Act V · Harrogath' },
]

export const DIFFICULTY_LABELS_113C: readonly [BilingualMessage, BilingualMessage, BilingualMessage] = [
  { zh: '普通', en: 'Normal' },
  { zh: '噩梦', en: 'Nightmare' },
  { zh: '地狱', en: 'Hell' },
]

/** Town waypoint index (`0..38`) of each Act (`0..4`). */
export const ACT_TOWN_WAYPOINT_INDEX_113C: readonly [number, number, number, number, number] = [
  0, 9, 18, 27, 30,
]

/** Inclusive `[startWpIdx, endWpIdx]` range for each Act (`0..4`) inside the 39-waypoint bitmask. */
export const ACT_WAYPOINT_RANGES_113C: readonly (readonly [number, number])[] = [
  [0, 8],
  [9, 17],
  [18, 26],
  [27, 29],
  [30, 38],
]

/**
 * `D2Game.dll` `0x6FD0BB00` canonical `Woo!` act-unlock words required to spawn in Act `0..4`.
 * Stored in post-`D2Common.#10795` fixed-point form (`0x0001`, bit 13 already cleared).
 */
export const ACT_UNLOCK_QUEST_WORDS_113C: Readonly<Record<ActIndex, Readonly<Record<number, number>>>> = {
  0: {},
  1: { 6: 0x0001, 7: 0x0001 },
  2: { 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001 },
  3: { 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001 },
  4: {
    6: 0x0001,
    7: 0x0001,
    14: 0x0001,
    15: 0x0001,
    22: 0x0001,
    23: 0x0001,
    26: 0x0001,
    28: 0x0001,
  },
}

/** Word 41 (`0x29`) = Akara Stat/Skill Respec state per difficulty. */
export const AKARA_RESPEC_WORD_INDEX_113C = 41
/** Word 4 (`a1q3` Search for Cain) bit 10 (`0x0400`) = Cow King killed flag per difficulty. */
export const COW_KING_WORD_INDEX_113C = 4
export const COW_KING_KILLED_BIT_113C = 0x0400

export type AkaraRespecState = 'locked' | 'available' | 'used'

export interface QuestStageOption113c {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
  /** Canonical post-`D2Common.#10795` 16-bit quest word value. */
  readonly wordValue: number
}

export interface QuestEditorDescriptor113c {
  readonly questId: string
  readonly act: 1 | 2 | 3 | 4 | 5
  readonly slotIndex: number
  readonly wordIndex: number
  readonly titleZh: string
  readonly titleEn: string
  readonly rewardSummaryZh: string
  readonly rewardSummaryEn: string
  /** Optional bits on this word that belong to a separate mechanic and must be preserved when switching stages (e.g. Cow King bit 10 on word 4). */
  readonly preserveMask: number
  /** Inter-act travel word paired with this Act boss quest (e.g. A1Q6 -> word 7, A2Q6 -> word 15, A3Q6 -> word 23, A4Q3 -> word 28). */
  readonly travelWordIndex?: number | undefined
  readonly stages: readonly QuestStageOption113c[]
}

export interface EditorSkillSlot {
  readonly slotIndex: number // 0..29 in .d2s "if" block
  readonly skillId: number
  readonly tabIndex: 0 | 1 | 2
  readonly row: number // 1..6
  readonly col: number // 1..3
  readonly reqlevel: number
  readonly reqskills: readonly number[]
  readonly nameZh: string
  readonly nameEn: string
}

export interface EditorSkillTabGroup {
  readonly tabIndex: 0 | 1 | 2
  readonly labelZh: string
  readonly labelEn: string
  readonly skills: readonly EditorSkillSlot[]
}

export interface DerivedVitals113c {
  readonly maxHp: number
  readonly maxMana: number
  readonly maxStamina: number
  readonly goldenBirdCount: number
}

export interface ExpectedPointBudgets113c {
  readonly totalStatPoints: number
  readonly spentStatPoints: number
  readonly expectedRemainingStatPoints: number
  readonly totalSkillPoints: number
  readonly spentSkillPoints: number
  readonly expectedRemainingSkillPoints: number
  readonly questStatBonus: number
  readonly questSkillBonus: number
}

export type WaypointScopePreset =
  | 'reset'
  | 'towns'
  | 'act1'
  | 'act2'
  | 'act3'
  | 'act4'
  | 'act5'
  | 'all_diff'
  | 'all_3_diffs'

export type StoryProgressPreset =
  | 'fresh'
  | 'start_act_2'
  | 'start_act_3'
  | 'start_act_4'
  | 'start_act_5'
  | 'clear_diff'
  | 'clear_all_hell'

export interface D2sEditorDraft {
  readonly originalSave: D2sDecodedCharacterSave
  readonly name: string
  readonly classId: CharClassId
  readonly classCode: CharacterClassCode
  isExpansion: boolean
  isHardcore: boolean
  isDead: boolean
  progression: number
  activeDifficulty: DifficultyIndex
  difficultyActs: [ActIndex, ActIndex, ActIndex]
  level: number
  experience: number
  strength: number
  dexterity: number
  vitality: number
  energy: number
  statPts: number
  skillPts: number
  hp: number
  maxHp: number
  mana: number
  maxMana: number
  stamina: number
  maxStamina: number
  /** Fractional low 8 bits (`0..255`) preserved when integer display vital was not edited. */
  hpFrac: number
  maxHpFrac: number
  manaFrac: number
  maxManaFrac: number
  staminaFrac: number
  maxStaminaFrac: number
  gold: number
  goldBank: number
  /** 30 class skill levels (`0..99`, standard 1.13c `0..20`). */
  skillLevels: number[]
  /** 3 difficulties × 39 waypoint unlocked flags (`wpIdx = 0..38`). */
  waypoints: [boolean[], boolean[], boolean[]]
  /** 3 difficulties × 48 16-bit quest words (`Woo!`). */
  quests: [Uint16Array, Uint16Array, Uint16Array]
  /** Optional sandbox override allowing skill hard points above 20 (up to 99). */
  allowUnlockedSkillCap: boolean
}

export interface D2sEditorApplyResult {
  readonly ok: boolean
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly checksumValid: boolean
  readonly warnings: readonly BilingualMessage[]
  readonly parsed: D2sDecodedCharacterSave
}

/**
 * Exact `D2Common.#10795` (`0x6FD7D140`, `bResetSessionBits = 1`) quest-word normalization:
 * For `wordIdx in 0..41`: clears bits 13 & 14 (`0x6000`), and sets bit 15 (`0x8000`) when bit 1
 * (`0x0002`, `QFLAG_REWARDPENDING`) is set.
 */
export function normalizeQuestWord113c(wordIdx: number, rawWord: number): number {
  const w = rawWord & 0xffff
  if (wordIdx < 0 || wordIdx >= 42) return w
  let normalized = w & ~0x6000
  if ((normalized & 0x0002) !== 0) {
    normalized |= 0x8000
  }
  return normalized & 0xffff
}

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min
  return Math.max(min, Math.min(max, Math.trunc(val)))
}

function buildStagesForQuest(quest: CanonicalQuestItem): readonly QuestStageOption113c[] {
  switch (quest.id) {
    case 'a1q1':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 探索邪恶洞穴', labelEn: 'Started · Find Den', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已清空洞穴 · 找阿卡拉领奖', labelEn: 'Cleared · Return to Akara', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (+1 技能点)', labelEn: 'Completed (+1 Skill)', wordValue: 0x0001 },
      ]
    case 'a1q2':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找血鸟', labelEn: 'Started · Find Blood Raven', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀血鸟 · 找卡夏领奖', labelEn: 'Killed · Return to Kashya', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (罗格佣兵)', labelEn: 'Completed (Rogue Merc)', wordValue: 0x0001 },
      ]
    case 'a1q3':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找艾尼弗斯之树', labelEn: 'Started · Find Inifuss Tree', wordValue: 0x0004 },
        { id: 'portal_open', labelZh: '已激活石塚 · 前往崔斯特瑞姆', labelEn: 'Portal Open · Rescue Cain', wordValue: 0x0014 },
        { id: 'reward_pending', labelZh: '已救凯恩 · 找阿卡拉领戒指', labelEn: 'Rescued · Talk to Akara', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (免费辨识)', labelEn: 'Completed (Free ID)', wordValue: 0x0001 },
      ]
    case 'a1q4':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找遗忘之塔', labelEn: 'Started · Find Tower', wordValue: 0x0004 },
        { id: 'cellar', labelZh: '进行中 · 探索高塔地窖', labelEn: 'In Progress · Tower Cellar', wordValue: 0x0024 },
        { id: 'level5', labelZh: '进行中 · 讨伐女伯爵', labelEn: 'In Progress · Kill Countess', wordValue: 0x0064 },
        { id: 'completed', labelZh: '已完成', labelEn: 'Completed', wordValue: 0x0001 },
      ]
    case 'a1q5':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找赫拉迪克铁锤', labelEn: 'Started · Find Malus', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待恰西灌魔 (可用)', labelEn: 'Imbue Ready (Charsi)', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (灌魔已用)', labelEn: 'Completed (Imbue Used)', wordValue: 0x0001 },
      ]
    case 'a1q6':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀安达利尔', labelEn: 'Started · Kill Andariel', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀安达利尔 · 找瓦瑞夫东行', labelEn: 'Killed · Talk to Warriv', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (解锁第二幕)', labelEn: 'Completed (Act II Open)', wordValue: 0x0001 },
      ]
    case 'a2q1':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀罗达门特', labelEn: 'Started · Kill Radament', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀罗达门特 · 找亚特玛领奖', labelEn: 'Killed · Return to Atma', wordValue: 0x8002 },
        // Note: strictly 0x0001 (bit 5 MUST be 0 so D2Game +0xD4 does not require 'ass ' in inventory!)
        { id: 'completed', labelZh: '已完成 (+1 技能点)', labelEn: 'Completed (+1 Skill)', wordValue: 0x0001 },
      ]
    case 'a2q2':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 收集方块/法杖部件', labelEn: 'Started · Gather Staff Parts', wordValue: 0x0004 },
        { id: 'completed', labelZh: '已完成 (已开启督瑞尔密室)', labelEn: 'Completed (Chamber Open)', wordValue: 0x0001 },
      ]
    case 'a2q3':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 摧毁蛇形祭坛', labelEn: 'Started · Destroy Altar', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '祭坛已毁 · 找卓格南复命', labelEn: 'Destroyed · Talk to Drognan', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (恢复光明)', labelEn: 'Completed (Sun Restored)', wordValue: 0x0001 },
      ]
    case 'a2q4':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 探索神秘避难所', labelEn: 'Started · Find Sanctuary', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已读日记 · 回城复命', labelEn: 'Journal Found · Return to Town', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成', labelEn: 'Completed', wordValue: 0x0001 },
      ]
    case 'a2q5':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀召唤者', labelEn: 'Started · Kill Summoner', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀召唤者 · 找卓格南', labelEn: 'Killed · Talk to Drognan', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (术士峡谷开启)', labelEn: 'Completed (Canyon Open)', wordValue: 0x0001 },
      ]
    case 'a2q6':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找塔·拉夏古墓', labelEn: 'Started · Find True Tomb', wordValue: 0x0004 },
        { id: 'duriel_killed', labelZh: '已杀督瑞尔 · 探索密室对话泰瑞尔', labelEn: 'Duriel Slain · Talk to Tyrael', wordValue: 0x1004 },
        { id: 'talk_jerhyn', labelZh: '已见泰瑞尔 · 找杰海因', labelEn: 'Spoke to Tyrael · Talk to Jerhyn', wordValue: 0x000c },
        { id: 'talk_meshif', labelZh: '已见杰海因 · 找马席夫起航', labelEn: 'Spoke to Jerhyn · Talk to Meshif', wordValue: 0x001c },
        { id: 'completed', labelZh: '已完成 (解锁第三幕)', labelEn: 'Completed (Act III Open)', wordValue: 0x0001 },
      ]
    case 'a3q1':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 询问凯恩/马席夫', labelEn: 'Started · Ask Cain / Meshif', wordValue: 0x0004 },
        { id: 'golden_bird', labelZh: '进行中 · 将黄金鸟交给艾柯', labelEn: 'In Progress · Give Bird to Alkor', wordValue: 0x0014 },
        { id: 'reward_pending', labelZh: '待向艾柯领取生命药剂', labelEn: 'Return to Alkor for Potion', wordValue: 0x8002 },
        // Note: strictly 0x0001 (bit 5 = 0 so +0xD4 does not require 'xyz ' in inventory)
        { id: 'completed', labelZh: '已完成 (+20 永久生命)', labelEn: 'Completed (+20 Max Life)', wordValue: 0x0001 },
      ]
    case 'a3q2':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找吉得宾', labelEn: 'Started · Find Gidbinn', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待找奥玛斯/艾席拉领奖', labelEn: 'Return to Ormus / Asheara', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (铁狼佣兵 + 戒指)', labelEn: 'Completed (Iron Wolf + Ring)', wordValue: 0x0001 },
      ]
    case 'a3q3':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 收集克林姆遗骸', labelEn: 'Started · Gather Relics', wordValue: 0x0004 },
        { id: 'completed', labelZh: '已完成 (已击碎强制之球)', labelEn: 'Completed (Orb Smashed)', wordValue: 0x0001 },
      ]
    case 'a3q4':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 寻找蓝·依森古书', labelEn: 'Started · Find Tome', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待找艾柯领取 +5 属性点', labelEn: 'Return to Alkor (+5 Stats)', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (+5 属性点)', labelEn: 'Completed (+5 Stats)', wordValue: 0x0001 },
      ]
    case 'a3q5':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 讨伐最高评议会', labelEn: 'Started · Kill High Council', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已清评议会 · 找凯恩/奥玛斯', labelEn: 'Council Slain · Talk to Cain', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (憎恨囚牢解封)', labelEn: 'Completed (Durance Open)', wordValue: 0x0001 },
      ]
    case 'a3q6':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀墨菲斯托', labelEn: 'Started · Kill Mephisto', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀墨菲斯托 · 穿过红门', labelEn: 'Slain · Enter Red Portal', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (解锁第四幕)', labelEn: 'Completed (Act IV Open)', wordValue: 0x0001 },
      ]
    case 'a4q1':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀衣卒尔', labelEn: 'Started · Kill Izual', wordValue: 0x0004 },
        { id: 'talk_spirit', labelZh: '已杀衣卒尔 · 对话灵魂', labelEn: 'Slain · Talk to Spirit', wordValue: 0x8002 },
        { id: 'reward_pending', labelZh: '已对话灵魂 · 找泰瑞尔领奖', labelEn: 'Return to Tyrael (+2 Skills)', wordValue: 0x8022 },
        { id: 'completed', labelZh: '已完成 (+2 技能点)', labelEn: 'Completed (+2 Skills)', wordValue: 0x0001 },
      ]
    case 'a4q2':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 前往地狱熔炉', labelEn: 'Started · Go to Hellforge', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '进行中 · 敲碎灵魂之石', labelEn: 'In Progress · Smash Soulstone', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (敲石头已领)', labelEn: 'Completed (Forge Done)', wordValue: 0x0001 },
      ]
    case 'a4q3':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 混沌避难所讨伐大菠萝', labelEn: 'Started · Kill Diablo', wordValue: 0x0004 },
        { id: 'primary_done', labelZh: '已杀暗黑破坏神 · 对话泰瑞尔', labelEn: 'Diablo Slain · Talk to Tyrael', wordValue: 0x1004 },
        { id: 'completed', labelZh: '已完成 (解锁第五幕)', labelEn: 'Completed (Act V Open)', wordValue: 0x0001 },
      ]
    case 'a5q1':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀督军山克', labelEn: 'Started · Kill Shenk', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待拉苏克打孔 (可用)', labelEn: 'Larzuk Socket Ready', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (打孔已用)', labelEn: 'Completed (Socket Used)', wordValue: 0x0001 },
      ]
    case 'a5q2':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 营救 15 名野蛮人', labelEn: 'Started · Rescue Soldiers', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已营救 · 找夸尔凯克领符文', labelEn: 'Rescued · Talk to Qual-Kehk', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (Ral/Ort/Tal 符文)', labelEn: 'Completed (Ral/Ort/Tal)', wordValue: 0x0001 },
      ]
    case 'a5q3':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 冰冻之河寻找安亚', labelEn: 'Started · Find Anya', wordValue: 0x000c },
        { id: 'found_anya', labelZh: '已发现安亚 · 回城找马拉拿药水', labelEn: 'Found Anya · Talk to Malah', wordValue: 0x001c },
        { id: 'reward_malah', labelZh: '已解救安亚 · 找马拉领抗性卷轴', labelEn: 'Freed · Talk to Malah (Scroll)', wordValue: 0x8002 },
        { id: 'reward_anya', labelZh: '已领卷轴 · 找安亚领亮金装备', labelEn: 'Talk to Anya (Rare Item)', wordValue: 0x8102 },
        // 0x0081 = bit 0 (completed) + bit 7 (Scroll of Resistance +10 All Resist permanently active)
        { id: 'completed', labelZh: '已完成 (+10 全抗生效)', labelEn: 'Completed (+10 All Res Active)', wordValue: 0x0081 },
      ]
    case 'a5q4':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 击杀尼拉塞克', labelEn: 'Started · Kill Nihlathak', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待安亚刻名 (可用)', labelEn: 'Anya Personalize Ready', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (刻名已用)', labelEn: 'Completed (Personalize Used)', wordValue: 0x0001 },
      ]
    case 'a5q5':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 亚瑞特山顶挑战三野蛮人', labelEn: 'Started · Defeat Ancients', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '待完成仪式', labelEn: 'Rite Pending', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (解锁世界之石要塞)', labelEn: 'Completed (WSK Unlocked)', wordValue: 0x0001 },
      ]
    case 'a5q6':
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '已接取 · 毁灭王座讨伐巴尔', labelEn: 'Started · Kill Baal', wordValue: 0x0004 },
        { id: 'reward_pending', labelZh: '已杀巴尔 · 进入泰瑞尔传送门', labelEn: 'Baal Slain · Take Portal', wordValue: 0x8002 },
        { id: 'completed', labelZh: '已完成 (通关本难度)', labelEn: 'Completed (Difficulty Cleared)', wordValue: 0x0001 },
      ]
    default:
      return [
        { id: 'not_started', labelZh: '未开始', labelEn: 'Not Started', wordValue: 0x0000 },
        { id: 'started', labelZh: '进行中', labelEn: 'In Progress', wordValue: 0x0004 },
        { id: 'completed', labelZh: '已完成', labelEn: 'Completed', wordValue: 0x0001 },
      ]
  }
}

const BOSS_TRAVEL_WORD_BY_QUEST_ID: Readonly<Record<string, number>> = {
  a1q6: 7,
  a2q6: 15,
  a3q6: 23,
  a4q3: 28,
}

const questEditorCatalogBacking: QuestEditorDescriptor113c[] = []
const questEditorByIdBacking = new Map<string, QuestEditorDescriptor113c>()
const questEditorByActBacking: Record<1 | 2 | 3 | 4 | 5, QuestEditorDescriptor113c[]> = { 1: [], 2: [], 3: [], 4: [], 5: [] }
function rebuildQuestEditorCatalog(): void {
  questEditorCatalogBacking.length = 0
  questEditorByIdBacking.clear()
  for (const act of [1, 2, 3, 4, 5] as const) {
    const actBucket = questEditorByActBacking[act]
    actBucket.length = 0
    for (const q of CANONICAL_QUESTS_BY_ACT[act] ?? []) {
      const wordIndex = questFlagWordIndex(q)
      const desc: QuestEditorDescriptor113c = {
        questId: q.id, act, slotIndex: q.index, wordIndex,
        titleZh: q.titleZh, titleEn: q.titleEn,
        rewardSummaryZh: q.rewardSummaryZh, rewardSummaryEn: q.rewardSummaryEn,
        preserveMask: wordIndex === COW_KING_WORD_INDEX_113C ? COW_KING_KILLED_BIT_113C : 0,
        travelWordIndex: BOSS_TRAVEL_WORD_BY_QUEST_ID[q.id], stages: buildStagesForQuest(q),
      }
      questEditorCatalogBacking.push(desc)
      questEditorByIdBacking.set(q.id, desc)
      actBucket.push(desc)
    }
  }
}
rebuildQuestEditorCatalog()
onCanonicalQuestDataHydrated(rebuildQuestEditorCatalog)
/** Complete catalog of all 27 playable 1.13c quests with exact `.d2s` word indices & safe stages. */
export const QUEST_EDITOR_CATALOG_113C: readonly QuestEditorDescriptor113c[] = questEditorCatalogBacking
export const QUEST_EDITOR_BY_ID_113C: ReadonlyMap<string, QuestEditorDescriptor113c> = questEditorByIdBacking
export const QUEST_EDITOR_BY_ACT_113C: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly QuestEditorDescriptor113c[]>> = questEditorByActBacking

export const EDITOR_WAYPOINTS_BY_ACT_113C: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly WaypointEntry[]>> = {
  1: ACT_WAYPOINTS[1]!,
  2: ACT_WAYPOINTS[2]!,
  3: ACT_WAYPOINTS[3]!,
  4: ACT_WAYPOINTS[4]!,
  5: ACT_WAYPOINTS[5]!,
}

/**
 * Resolve the nearest matching `QuestStageOption113c` ID for a raw 16-bit `.d2s` quest word.
 */
export function resolveQuestStageId113c(
  rawWord: number,
  desc: QuestEditorDescriptor113c,
): string {
  const normalized = normalizeQuestWord113c(desc.wordIndex, rawWord) & ~desc.preserveMask
  // 1. Exact match first
  for (const s of desc.stages) {
    if (s.wordValue === normalized) return s.id
  }
  // 2. Semantic fallback by canonical 1.13c flag priority
  if ((normalized & 0x0001) !== 0) {
    return 'completed'
  }
  if ((normalized & 0x0002) !== 0) {
    if (desc.questId === 'a4q1') {
      return (normalized & 0x0020) !== 0 ? 'reward_pending' : 'talk_spirit'
    }
    if (desc.questId === 'a5q3') {
      return (normalized & 0x0100) !== 0 ? 'reward_anya' : 'reward_malah'
    }
    const rp = desc.stages.find((s) => (s.wordValue & 0x0002) !== 0)
    if (rp) return rp.id
  }
  if (desc.questId === 'a2q6') {
    if ((normalized & 0x0010) !== 0) return 'talk_meshif'
    if ((normalized & 0x0008) !== 0) return 'talk_jerhyn'
    if ((normalized & 0x1000) !== 0) return 'duriel_killed'
  }
  if (desc.questId === 'a1q4') {
    if ((normalized & 0x0040) !== 0) return 'level5'
    if ((normalized & 0x0020) !== 0) return 'cellar'
  }
  if (desc.questId === 'a1q3' && (normalized & 0x0010) !== 0) {
    return 'portal_open'
  }
  if (desc.questId === 'a3q1' && (normalized & 0x0010) !== 0) {
    return 'golden_bird'
  }
  if (desc.questId === 'a4q3' && (normalized & 0x1000) !== 0) {
    return 'primary_done'
  }
  if (desc.questId === 'a5q3' && (normalized & 0x0010) !== 0) {
    return 'found_anya'
  }
  if (normalized !== 0) {
    return 'started'
  }
  return 'not_started'
}

/** Build the 3 class skill tabs (10 skills each) with `.d2s` `"if"` slot indices (`0..29`). */
export function getEditorClassSkillTabs(classCode: CharacterClassCode): readonly EditorSkillTabGroup[] {
  const baseSkillId = CLASS_SKILL_BASE_113C[classCode]
  const tabLabels = CLASS_SKILL_TAB_LABELS[classCode]
  const nodes: readonly SkillNode[] = getSkillsForClass(CANONICAL_SKILL_TREE, classCode)
  const tabs: EditorSkillTabGroup[] = []

  for (const tabIdx of [0, 1, 2] as const) {
    const tabNodes = nodes
      .filter((n) => n.tabIndex === tabIdx)
      .sort((a, b) => a.row - b.row || a.col - b.col || a.id - b.id)
    const slots: EditorSkillSlot[] = tabNodes.map((n) => ({
      slotIndex: n.id - baseSkillId,
      skillId: n.id,
      tabIndex: tabIdx,
      row: n.row,
      col: n.col,
      reqlevel: n.reqlevel,
      reqskills: n.reqskills,
      nameZh: getSkillName(n.id, 'CHI'),
      nameEn: getSkillName(n.id, 'ENG'),
    }))
    tabs.push({
      tabIndex: tabIdx,
      labelZh: tabLabels[tabIdx].zh,
      labelEn: tabLabels[tabIdx].en,
      skills: slots,
    })
  }
  return tabs
}

/**
 * Load a `.d2s` buffer into a mutable `D2sEditorDraft`.
 * All non-edited binary sections are preserved intact inside `draft.originalSave`.
 */
export function loadD2sEditorDraft(d2sBytes: Uint8Array): D2sEditorDraft {
  const parsed = readD2sSave113c(d2sBytes)
  const classId = (parsed.classId >= 0 && parsed.classId <= 6 ? parsed.classId : 0) as CharClassId
  const classCode = CLASS_ID_TO_CODE_113C[classId]

  const difficultyActs: [ActIndex, ActIndex, ActIndex] = [0, 0, 0]
  for (let d = 0; d < 3; d++) {
    const b = parsed.difficultyLocation?.[d] ?? 0
    difficultyActs[d] = clampInt(b & 0x07, 0, 4) as ActIndex
  }
  const activeDifficulty = clampInt(parsed.activeDifficulty ?? 0, 0, 2) as DifficultyIndex
  difficultyActs[activeDifficulty] = clampInt(parsed.activeAct ?? difficultyActs[activeDifficulty], 0, 4) as ActIndex

  const waypoints: [boolean[], boolean[], boolean[]] = [
    new Array<boolean>(D2S_WAYPOINT_COUNT_113C).fill(false),
    new Array<boolean>(D2S_WAYPOINT_COUNT_113C).fill(false),
    new Array<boolean>(D2S_WAYPOINT_COUNT_113C).fill(false),
  ]
  for (let d = 0; d < 3; d++) {
    const slot = parsed.waypoints[d]
    const target = waypoints[d]!
    for (let wpIdx = 0; wpIdx < D2S_WAYPOINT_COUNT_113C; wpIdx++) {
      const byteIdx = 2 + (wpIdx >> 3)
      const bitMask = 1 << (wpIdx & 7)
      target[wpIdx] = Boolean(slot && byteIdx < slot.byteLength && (slot[byteIdx]! & bitMask) !== 0)
    }
    target[0] = true // D2Common.#10979 invariant: Rogue Encampment WP always unlocked
  }

  const quests: [Uint16Array, Uint16Array, Uint16Array] = [
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
  ]
  for (let d = 0; d < 3; d++) {
    const src = parsed.quests[d]
    if (src) {
      for (let q = 0; q < Math.min(D2S_QUEST_WORD_COUNT_113C, src.length); q++) {
        quests[d]![q] = normalizeQuestWord113c(q, src[q]!)
      }
    }
  }

  const skillLevels: number[] = new Array<number>(30).fill(0)
  let hasAbove20 = false
  for (let i = 0; i < 30; i++) {
    const lv = parsed.skillLevels[i] ?? 0
    skillLevels[i] = lv
    if (lv > D2S_STANDARD_SKILL_CAP_113C) hasAbove20 = true
  }

  const a = parsed.attributes
  const level = clampInt(parsed.level || a.level || 1, 1, MAX_CHARACTER_LEVEL_113C)
  const hpRaw = a.hitpointsFixed >>> 0
  const maxHpRaw = a.maxHpFixed >>> 0
  const manaRaw = a.manaFixed >>> 0
  const maxManaRaw = a.maxManaFixed >>> 0
  const stamRaw = a.staminaFixed >>> 0
  const maxStamRaw = a.maxStaminaFixed >>> 0

  return {
    originalSave: parsed,
    name: parsed.name.trim(),
    classId,
    classCode,
    isExpansion: parsed.isExpansion,
    isHardcore: parsed.isHardcore,
    isDead: parsed.isDead,
    progression: clampInt(parsed.progression ?? 0, 0, 15),
    activeDifficulty,
    difficultyActs,
    level,
    experience: clampInt(a.experience >>> 0, 0, D2S_MAX_EXPERIENCE_113C),
    strength: clampInt(a.strength, 0, D2S_MAX_CORE_STAT_113C),
    dexterity: clampInt(a.dexterity, 0, D2S_MAX_CORE_STAT_113C),
    vitality: clampInt(a.vitality, 0, D2S_MAX_CORE_STAT_113C),
    energy: clampInt(a.energy, 0, D2S_MAX_CORE_STAT_113C),
    statPts: clampInt(a.statPts, 0, D2S_MAX_STAT_PTS_113C),
    skillPts: clampInt(a.skillPts, 0, D2S_MAX_SKILL_PTS_113C),
    hp: clampInt(hpRaw >>> D2S_FIXED_POINT_SHIFT, 0, D2S_MAX_VITAL_DISPLAY_113C),
    maxHp: clampInt(maxHpRaw >>> D2S_FIXED_POINT_SHIFT, 1, D2S_MAX_VITAL_DISPLAY_113C),
    mana: clampInt(manaRaw >>> D2S_FIXED_POINT_SHIFT, 0, D2S_MAX_VITAL_DISPLAY_113C),
    maxMana: clampInt(maxManaRaw >>> D2S_FIXED_POINT_SHIFT, 0, D2S_MAX_VITAL_DISPLAY_113C),
    stamina: clampInt(stamRaw >>> D2S_FIXED_POINT_SHIFT, 0, D2S_MAX_VITAL_DISPLAY_113C),
    maxStamina: clampInt(maxStamRaw >>> D2S_FIXED_POINT_SHIFT, 0, D2S_MAX_VITAL_DISPLAY_113C),
    hpFrac: hpRaw & 0xff,
    maxHpFrac: maxHpRaw & 0xff,
    manaFrac: manaRaw & 0xff,
    maxManaFrac: maxManaRaw & 0xff,
    staminaFrac: stamRaw & 0xff,
    maxStaminaFrac: maxStamRaw & 0xff,
    gold: Math.max(0, a.gold >>> 0),
    goldBank: Math.max(0, a.goldBank >>> 0),
    skillLevels,
    waypoints,
    quests,
    allowUnlockedSkillCap: hasAbove20,
  }
}

/** Count how many difficulties (`0..3`) have a given quest completed (`bit 0`). */
export function countCompletedQuestAcrossDifficulties(
  draft: Pick<D2sEditorDraft, 'quests'>,
  questId: string,
): number {
  const desc = QUEST_EDITOR_BY_ID_113C.get(questId)
  if (!desc) return 0
  let count = 0
  for (let d = 0; d < 3; d++) {
    if (((draft.quests[d]![desc.wordIndex] ?? 0) & 0x0001) !== 0) {
      count++
    }
  }
  return count
}

/**
 * Authentic 1.13c `CharStats.txt` baseline Life / Mana / Stamina formula including Act 3 Q1
 * Golden Bird (+20 Max Life per completed difficulty).
 */
export function computeDerivedVitals113c(
  draft: Pick<D2sEditorDraft, 'classCode' | 'level' | 'vitality' | 'energy' | 'quests'>,
): DerivedVitals113c {
  const stats = CANONICAL_CHARSTATS[draft.classCode]
  const lvl = clampInt(draft.level, 1, MAX_CHARACTER_LEVEL_113C)
  const extraLevels = lvl - 1
  const extraVit = draft.vitality - stats.baseAttributes.vitality
  const extraEne = draft.energy - stats.baseAttributes.energy
  const goldenBirdCount = countCompletedQuestAcrossDifficulties(draft, 'a3q1')

  const maxHpRaw =
    stats.baseVitals.life +
    extraLevels * stats.perLevel.life +
    extraVit * stats.perStatPoint.lifePerVitality +
    goldenBirdCount * 20
  const maxManaRaw =
    stats.baseVitals.mana +
    extraLevels * stats.perLevel.mana +
    extraEne * stats.perStatPoint.manaPerEnergy
  const maxStamRaw =
    stats.baseVitals.stamina +
    extraLevels * stats.perLevel.stamina +
    extraVit * stats.perStatPoint.staminaPerVitality

  return {
    maxHp: clampInt(Math.floor(maxHpRaw), 1, D2S_MAX_VITAL_DISPLAY_113C),
    maxMana: clampInt(Math.floor(maxManaRaw), 0, D2S_MAX_VITAL_DISPLAY_113C),
    maxStamina: clampInt(Math.floor(maxStamRaw), 1, D2S_MAX_VITAL_DISPLAY_113C),
    goldenBirdCount,
  }
}

/** Apply derived vitals (max = current, zero fractional bits) onto `draft`. */
export function applyDerivedVitalsToDraft(draft: D2sEditorDraft): DerivedVitals113c {
  const derived = computeDerivedVitals113c(draft)
  draft.maxHp = derived.maxHp
  draft.hp = derived.maxHp
  draft.maxHpFrac = 0
  draft.hpFrac = 0
  draft.maxMana = derived.maxMana
  draft.mana = derived.maxMana
  draft.maxManaFrac = 0
  draft.manaFrac = 0
  draft.maxStamina = derived.maxStamina
  draft.stamina = derived.maxStamina
  draft.maxStaminaFrac = 0
  draft.staminaFrac = 0
  return derived
}

/**
 * Compute authentic 1.13c Stat & Skill point budgets from character level and completed quest
 * rewards across Normal/Nightmare/Hell:
 * - Stat points: `(level - 1) * 5 + completed(a3q4) * 5`
 * - Skill points: `(level - 1) + completed(a1q1) + completed(a2q1) + completed(a4q1) * 2`
 */
export function computeExpectedPointBudgets113c(
  draft: Pick<
    D2sEditorDraft,
    'classCode' | 'level' | 'strength' | 'dexterity' | 'vitality' | 'energy' | 'skillLevels' | 'quests'
  >,
): ExpectedPointBudgets113c {
  const base = CANONICAL_CHARSTATS[draft.classCode].baseAttributes
  const lvl = clampInt(draft.level, 1, MAX_CHARACTER_LEVEL_113C)

  const questStatBonus = countCompletedQuestAcrossDifficulties(draft, 'a3q4') * 5
  const totalStatPoints = (lvl - 1) * 5 + questStatBonus
  const spentStatPoints =
    Math.max(0, draft.strength - base.strength) +
    Math.max(0, draft.dexterity - base.dexterity) +
    Math.max(0, draft.vitality - base.vitality) +
    Math.max(0, draft.energy - base.energy)

  const questSkillBonus =
    countCompletedQuestAcrossDifficulties(draft, 'a1q1') +
    countCompletedQuestAcrossDifficulties(draft, 'a2q1') +
    countCompletedQuestAcrossDifficulties(draft, 'a4q1') * 2
  const totalSkillPoints = lvl - 1 + questSkillBonus
  let spentSkillPoints = 0
  for (const lv of draft.skillLevels) {
    spentSkillPoints += Math.max(0, Math.trunc(lv))
  }

  return {
    totalStatPoints,
    spentStatPoints,
    expectedRemainingStatPoints: clampInt(totalStatPoints - spentStatPoints, 0, D2S_MAX_STAT_PTS_113C),
    totalSkillPoints,
    spentSkillPoints,
    expectedRemainingSkillPoints: clampInt(totalSkillPoints - spentSkillPoints, 0, D2S_MAX_SKILL_PTS_113C),
    questStatBonus,
    questSkillBonus,
  }
}

/** Update character level (`1..99`) and synchronize `Experience.txt` threshold, gold cap, and optional vitals. */
export function setDraftLevelWithExp(
  draft: D2sEditorDraft,
  rawLevel: number,
  options?: { readonly recalculateVitals?: boolean | undefined },
): void {
  const nextLevel = clampInt(rawLevel, 1, MAX_CHARACTER_LEVEL_113C)
  draft.level = nextLevel
  const expClassName = CLASS_ID_TO_EXP_NAME_113C[draft.classId]
  draft.experience = getExpThreshold113c(nextLevel - 1, expClassName)
  const invGoldCap = getInventoryGoldLimit(nextLevel)
  if (draft.gold > invGoldCap) {
    draft.gold = invGoldCap
  }
  if (options?.recalculateVitals) {
    applyDerivedVitalsToDraft(draft)
  }
}

/** Reset the 4 core attributes to `CharStats.txt` starting values and optionally refund into `statPts`. */
export function resetDraftAttributes(draft: D2sEditorDraft, refundToStatPts = true): void {
  const base = CANONICAL_CHARSTATS[draft.classCode].baseAttributes
  draft.strength = base.strength
  draft.dexterity = base.dexterity
  draft.vitality = base.vitality
  draft.energy = base.energy
  if (refundToStatPts) {
    const budgets = computeExpectedPointBudgets113c(draft)
    draft.statPts = clampInt(budgets.totalStatPoints, 0, D2S_MAX_STAT_PTS_113C)
  }
  applyDerivedVitalsToDraft(draft)
}

/** Compute live 1.13c character title (e.g. `Slayer`, `Patriarch`, `Guardian`) with Chinese translation. */
export function getEditorCharacterTitle(
  draft: Pick<D2sEditorDraft, 'classId' | 'progression' | 'isHardcore' | 'isExpansion'>,
): BilingualMessage {
  const en = characterTitle113c(
    draft.classId,
    draft.progression,
    draft.isHardcore,
    draft.isExpansion,
  ).trim()
  if (!en) {
    return { zh: '无称号', en: 'None' }
  }
  const zhMap: Readonly<Record<string, string>> = {
    Slayer: '杀手',
    Champion: '勇士',
    Patriarch: '大君',
    Matriarch: '女族长',
    Destroyer: '毁灭者',
    Conqueror: '征服者',
    Guardian: '守护者',
    Sir: '爵士',
    Dame: '女爵',
    Lord: '领主',
    Lady: '贵妇',
    Baron: '男爵',
    Baroness: '女男爵',
    Count: '伯爵',
    Countess: '女伯爵',
    Duke: '公爵',
    Duchess: '女公爵',
    King: '国王',
    Queen: '女王',
  }
  return { zh: zhMap[en] ?? en, en }
}

/** Active maximum skill hard-point cap for `draft`. */
export function getDraftSkillCap(draft: Pick<D2sEditorDraft, 'allowUnlockedSkillCap'>): number {
  return draft.allowUnlockedSkillCap ? D2S_UNLOCKED_SKILL_CAP : D2S_STANDARD_SKILL_CAP_113C
}

/** Reset all 30 class skills to 0 and optionally refund points to `skillPts`. */
export function resetDraftSkills(draft: D2sEditorDraft, refundToSkillPts = true): void {
  let spent = 0
  for (let i = 0; i < 30; i++) {
    spent += Math.max(0, Math.trunc(draft.skillLevels[i] ?? 0))
    draft.skillLevels[i] = 0
  }
  if (refundToSkillPts) {
    draft.skillPts = clampInt(draft.skillPts + spent, 0, D2S_MAX_SKILL_PTS_113C)
  }
}

/** Ensure every skill with level > 0 has all transitive prerequisites set to at least level 1. */
export function autoFillSkillPrerequisites(draft: D2sEditorDraft): number {
  const baseId = CLASS_SKILL_BASE_113C[draft.classCode]
  const nodes = getSkillsForClass(CANONICAL_SKILL_TREE, draft.classCode)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  let added = 0

  const ensurePrereq = (skillId: number): void => {
    const node = byId.get(skillId)
    if (!node) return
    for (const reqId of node.reqskills) {
      const slot = reqId - baseId
      if (slot >= 0 && slot < 30 && (draft.skillLevels[slot] ?? 0) < 1) {
        draft.skillLevels[slot] = 1
        added++
      }
      ensurePrereq(reqId)
    }
  }

  for (let slot = 0; slot < 30; slot++) {
    if ((draft.skillLevels[slot] ?? 0) > 0) {
      ensurePrereq(baseId + slot)
    }
  }
  return added
}

/** Set every skill inside `tabIndex` (`0..2`) to `targetLevel` (clamped to current cap). */
export function setSkillTabLevel(
  draft: D2sEditorDraft,
  tabIndex: 0 | 1 | 2,
  targetLevel: number,
): void {
  const cap = getDraftSkillCap(draft)
  const clamped = clampInt(targetLevel, 0, cap)
  const tabs = getEditorClassSkillTabs(draft.classCode)
  const tab = tabs[tabIndex]
  if (!tab) return
  for (const slot of tab.skills) {
    if (slot.slotIndex >= 0 && slot.slotIndex < 30) {
      draft.skillLevels[slot.slotIndex] = clamped
    }
  }
}

/** Set all 30 class skills to `targetLevel` (clamped to current cap). */
export function setAllSkillsLevel(draft: D2sEditorDraft, targetLevel: number): void {
  const cap = getDraftSkillCap(draft)
  const clamped = clampInt(targetLevel, 0, cap)
  for (let i = 0; i < 30; i++) {
    draft.skillLevels[i] = clamped
  }
}

/** Count unlocked waypoints (`1..39`) for a difficulty. */
export function countUnlockedWaypoints(
  draft: Pick<D2sEditorDraft, 'waypoints'>,
  diff: DifficultyIndex,
): number {
  const arr = draft.waypoints[diff]
  let n = 0
  for (let i = 0; i < D2S_WAYPOINT_COUNT_113C; i++) {
    if (arr[i]) n++
  }
  return n
}

/** Toggle all waypoints in a single Act (`1..5`); Act 1 Town (`wpIdx = 0`) stays locked ON. */
export function setActWaypoints(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  act: 1 | 2 | 3 | 4 | 5,
  unlocked: boolean,
): void {
  const arr = draft.waypoints[diff]
  const [start, end] = ACT_WAYPOINT_RANGES_113C[act - 1]!
  for (let i = start; i <= end; i++) {
    arr[i] = i === 0 ? true : unlocked
  }
}

/** Apply a waypoint unlock scope preset to `diff` (or all 3 difficulties for `'all_3_diffs'`). */
export function applyWaypointScopePreset(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  preset: WaypointScopePreset,
): void {
  if (preset === 'all_3_diffs') {
    for (const d of [0, 1, 2] as const) {
      draft.waypoints[d].fill(true)
    }
    return
  }

  const arr = draft.waypoints[diff]
  if (preset === 'reset') {
    arr.fill(false)
    arr[0] = true
    return
  }
  if (preset === 'towns') {
    arr.fill(false)
    for (const townWp of ACT_TOWN_WAYPOINT_INDEX_113C) {
      arr[townWp] = true
    }
    return
  }
  if (preset === 'all_diff') {
    arr.fill(true)
    return
  }
  const actMap: Readonly<Record<'act1' | 'act2' | 'act3' | 'act4' | 'act5', 1 | 2 | 3 | 4 | 5>> = {
    act1: 1,
    act2: 2,
    act3: 3,
    act4: 4,
    act5: 5,
  }
  const targetAct = actMap[preset]
  const maxWpIdx = ACT_WAYPOINT_RANGES_113C[targetAct - 1]![1]
  for (let i = 0; i < D2S_WAYPOINT_COUNT_113C; i++) {
    arr[i] = i <= maxWpIdx
  }
  arr[0] = true
}

/** Ensure prerequisite Act Boss + inter-act travel words are set so spawning in `act` (`0..4`) is valid in 1.13c. */
export function syncActUnlockWordsForAct(quests: Uint16Array, act: ActIndex): void {
  const required = ACT_UNLOCK_QUEST_WORDS_113C[act]
  for (const [rawWordIdx, mask] of Object.entries(required)) {
    const idx = Number(rawWordIdx)
    quests[idx] = normalizeQuestWord113c(idx, (quests[idx] ?? 0) | mask)
  }
}

/** Apply a specific stage ID to a single playable quest on difficulty `diff`. */
export function applyQuestStage(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  questId: string,
  stageId: string,
): void {
  const desc = QUEST_EDITOR_BY_ID_113C.get(questId)
  if (!desc) return
  const stage = desc.stages.find((s) => s.id === stageId)
  if (!stage) return
  const qWords = draft.quests[diff]
  const preserved = (qWords[desc.wordIndex] ?? 0) & desc.preserveMask
  qWords[desc.wordIndex] = normalizeQuestWord113c(desc.wordIndex, stage.wordValue | preserved)
  // Keep inter-act travel word synced when an Act Boss quest is marked completed
  if (desc.travelWordIndex !== undefined && (stage.wordValue & 0x0001) !== 0) {
    qWords[desc.travelWordIndex] = 0x0001
  }
}

/** Count completed playable quests (`0..27`) on difficulty `diff`. */
export function countCompletedQuests(
  draft: Pick<D2sEditorDraft, 'quests'>,
  diff: DifficultyIndex,
): number {
  const qWords = draft.quests[diff]
  let n = 0
  for (const desc of QUEST_EDITOR_CATALOG_113C) {
    if (((qWords[desc.wordIndex] ?? 0) & 0x0001) !== 0) n++
  }
  return n
}

export function getAkaraRespecState(
  draft: Pick<D2sEditorDraft, 'quests'>,
  diff: DifficultyIndex,
): AkaraRespecState {
  const w = normalizeQuestWord113c(
    AKARA_RESPEC_WORD_INDEX_113C,
    draft.quests[diff][AKARA_RESPEC_WORD_INDEX_113C] ?? 0,
  )
  if ((w & 0x0002) !== 0) return 'available'
  if ((w & 0x0001) !== 0) return 'used'
  return 'locked'
}

export function setAkaraRespecState(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  state: AkaraRespecState,
): void {
  const value = state === 'available' ? 0x8002 : state === 'used' ? 0x0001 : 0x0000
  draft.quests[diff][AKARA_RESPEC_WORD_INDEX_113C] = value
}

export function getCowKingKilled(
  draft: Pick<D2sEditorDraft, 'quests'>,
  diff: DifficultyIndex,
): boolean {
  return ((draft.quests[diff][COW_KING_WORD_INDEX_113C] ?? 0) & COW_KING_KILLED_BIT_113C) !== 0
}

export function setCowKingKilled(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  killed: boolean,
): void {
  const prev = draft.quests[diff][COW_KING_WORD_INDEX_113C] ?? 0
  draft.quests[diff][COW_KING_WORD_INDEX_113C] = killed
    ? (prev | COW_KING_KILLED_BIT_113C) & 0xffff
    : prev & ~COW_KING_KILLED_BIT_113C
}

/**
 * Apply a macro story/quest progression preset on difficulty `diff` (or all 3 difficulties for
 * `'clear_all_hell'`). Also syncs inter-act travel words, town waypoints, starting act, and
 * `progression` (`0x25`) so Nightmare/Hell difficulty selection works seamlessly on `char_select`.
 */
export function applyStoryProgressPreset(
  draft: D2sEditorDraft,
  diff: DifficultyIndex,
  preset: StoryProgressPreset,
): void {
  const clearSingleDifficulty = (d: DifficultyIndex): void => {
    const qWords = draft.quests[d]
    for (const desc of QUEST_EDITOR_CATALOG_113C) {
      if (!draft.isExpansion && desc.act === 5) continue
      const completedStage = desc.stages.find((s) => s.id === 'completed')
      if (completedStage) {
        const preserved = (qWords[desc.wordIndex] ?? 0) & desc.preserveMask
        qWords[desc.wordIndex] = normalizeQuestWord113c(
          desc.wordIndex,
          completedStage.wordValue | preserved,
        )
      }
      if (desc.travelWordIndex !== undefined) {
        qWords[desc.travelWordIndex] = 0x0001
      }
    }
    // Keep Akara respec available if not yet consumed
    if (getAkaraRespecState(draft, d) === 'locked') {
      setAkaraRespecState(draft, d, 'available')
    }
    // Unlock all Act town waypoints in this difficulty
    const maxAct: ActIndex = draft.isExpansion ? 4 : 3
    for (let a = 0; a <= maxAct; a++) {
      draft.waypoints[d][ACT_TOWN_WAYPOINT_INDEX_113C[a]!] = true
    }
    draft.difficultyActs[d] = maxAct
  }

  if (preset === 'fresh') {
    draft.quests[diff].fill(0)
    draft.difficultyActs[diff] = 0
    return
  }

  if (preset === 'clear_all_hell') {
    for (const d of [0, 1, 2] as const) {
      clearSingleDifficulty(d)
    }
    draft.progression = draft.isExpansion ? 15 : 12
    draft.activeDifficulty = 2
    draft.difficultyActs[2] = draft.isExpansion ? 4 : 3
    return
  }

  if (preset === 'clear_diff') {
    clearSingleDifficulty(diff)
    const step = draft.isExpansion ? 5 : 4
    const requiredProg = Math.min(15, (diff + 1) * step)
    if (draft.progression < requiredProg) {
      draft.progression = requiredProg
    }
    return
  }

  const targetActMap: Readonly<
    Record<'start_act_2' | 'start_act_3' | 'start_act_4' | 'start_act_5', ActIndex>
  > = {
    start_act_2: 1,
    start_act_3: 2,
    start_act_4: 3,
    start_act_5: 4,
  }
  let targetAct = targetActMap[preset]
  if (!draft.isExpansion && targetAct > 3) {
    targetAct = 3
  }
  const qWords = draft.quests[diff]
  // Complete all prerequisite Act Bosses + inter-act travel words up to targetAct
  syncActUnlockWordsForAct(qWords, targetAct)
  // Unlock town waypoints up through targetAct
  for (let a = 0; a <= targetAct; a++) {
    draft.waypoints[diff][ACT_TOWN_WAYPOINT_INDEX_113C[a]!] = true
  }
  draft.difficultyActs[diff] = targetAct
  // Ensure difficulty itself is unlocked in progression if editing Nightmare/Hell
  const step = draft.isExpansion ? 5 : 4
  const minDiffProg = diff * step
  if (draft.progression < minDiffProg) {
    draft.progression = minDiffProg
  }
}

/**
 * Apply a quick level/character build template (preserving items, skills, and existing quests unless
 * progression needs raising).
 */
export function applyCharacterQuickPreset(
  draft: D2sEditorDraft,
  preset: 'lv85_mf' | 'lv99_max',
): void {
  const targetLevel = preset === 'lv99_max' ? 99 : 85
  setDraftLevelWithExp(draft, targetLevel, { recalculateVitals: false })
  draft.isDead = false
  draft.gold = getInventoryGoldLimit(targetLevel)
  draft.goldBank = STASH_GOLD_CAP
  if (preset === 'lv99_max') {
    applyStoryProgressPreset(draft, 2, 'clear_all_hell')
    applyWaypointScopePreset(draft, 0, 'all_3_diffs')
  } else {
    // Lv.85 Hell-ready: clear Normal & Nightmare, unlock Hell Act 1..5 waypoints
    applyStoryProgressPreset(draft, 0, 'clear_diff')
    applyStoryProgressPreset(draft, 1, 'clear_diff')
    applyStoryProgressPreset(draft, 2, 'start_act_5')
    applyWaypointScopePreset(draft, 0, 'all_3_diffs')
    draft.activeDifficulty = 2
  }
  const budgets = computeExpectedPointBudgets113c(draft)
  draft.statPts = budgets.expectedRemainingStatPoints
  draft.skillPts = budgets.expectedRemainingSkillPoints
  applyDerivedVitalsToDraft(draft)
}

/**
 * Compile `draft` back into a binary-valid 1.13c v96 `.d2s` file with recalculated size (`0x08`)
 * and rotating checksum (`0x0C`), preserving all unedited sections losslessly, and verify round-trip
 * readability before returning.
 */
export function applyD2sEditorDraft(draft: D2sEditorDraft): D2sEditorApplyResult {
  const warnings: BilingualMessage[] = []
  const orig = draft.originalSave

  const level = clampInt(draft.level, 1, MAX_CHARACTER_LEVEL_113C)
  const experience = clampInt(draft.experience, 0, D2S_MAX_EXPERIENCE_113C)
  const strength = clampInt(draft.strength, 0, D2S_MAX_CORE_STAT_113C)
  const dexterity = clampInt(draft.dexterity, 0, D2S_MAX_CORE_STAT_113C)
  const vitality = clampInt(draft.vitality, 0, D2S_MAX_CORE_STAT_113C)
  const energy = clampInt(draft.energy, 0, D2S_MAX_CORE_STAT_113C)
  const statPts = clampInt(draft.statPts, 0, D2S_MAX_STAT_PTS_113C)
  const skillPts = clampInt(draft.skillPts, 0, D2S_MAX_SKILL_PTS_113C)

  const maxHpDisplay = clampInt(draft.maxHp, 1, D2S_MAX_VITAL_DISPLAY_113C)
  const hpDisplay = clampInt(draft.hp, 0, D2S_MAX_VITAL_DISPLAY_113C)
  const maxManaDisplay = clampInt(draft.maxMana, 0, D2S_MAX_VITAL_DISPLAY_113C)
  const manaDisplay = clampInt(draft.mana, 0, D2S_MAX_VITAL_DISPLAY_113C)
  const maxStamDisplay = clampInt(draft.maxStamina, 0, D2S_MAX_VITAL_DISPLAY_113C)
  const stamDisplay = clampInt(draft.stamina, 0, D2S_MAX_VITAL_DISPLAY_113C)

  const invGoldCap = getInventoryGoldLimit(level)
  let gold = Math.max(0, Math.trunc(draft.gold))
  if (gold > invGoldCap) {
    gold = invGoldCap
    const invGoldCapText = formatUint32WithCommas113c(invGoldCap)
    warnings.push({
      zh: `背包金币已按 Lv.${level} 原版上限截断为 ${invGoldCapText}`,
      en: `Inventory gold clamped to 1.13c Lv.${level} cap (${invGoldCapText})`,
    })
  }
  let goldBank = Math.max(0, Math.trunc(draft.goldBank))
  if (goldBank > STASH_GOLD_CAP) {
    goldBank = STASH_GOLD_CAP
    const stashGoldCapText = formatUint32WithCommas113c(STASH_GOLD_CAP)
    warnings.push({
      zh: `储物箱金币已按 1.13c 上限截断为 ${stashGoldCapText}`,
      en: `Stash gold clamped to 1.13c cap (${stashGoldCapText})`,
    })
  }

  // Rebuild statusFlags preserving ladder (0x40) and any other non-edited bits
  let statusFlags = orig.statusFlags & ~(0x04 | 0x08 | 0x20)
  if (draft.isHardcore) statusFlags |= 0x04
  if (draft.isDead) statusFlags |= 0x08
  if (draft.isExpansion) statusFlags |= 0x20

  const maxActAllowed: ActIndex = draft.isExpansion ? 4 : 3
  const progression = clampInt(draft.progression, 0, draft.isExpansion ? 15 : 12)
  const activeDifficulty = clampInt(draft.activeDifficulty, 0, 2) as DifficultyIndex

  const difficultyLocation = new Uint8Array(3)
  const questsOut: [Uint16Array, Uint16Array, Uint16Array] = [
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
    new Uint16Array(D2S_QUEST_WORD_COUNT_113C),
  ]
  const waypointsOut: [Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(24),
    new Uint8Array(24),
    new Uint8Array(24),
  ]

  for (const d of [0, 1, 2] as const) {
    const act = Math.min(maxActAllowed, clampInt(draft.difficultyActs[d], 0, 4)) as ActIndex
    difficultyLocation[d] = (d === activeDifficulty ? 0x80 : 0x00) | (act & 0x07)

    // Normalize quest words per D2Common.#10795 and guarantee spawn-act unlock words
    for (let q = 0; q < D2S_QUEST_WORD_COUNT_113C; q++) {
      questsOut[d][q] = normalizeQuestWord113c(q, draft.quests[d][q] ?? 0)
    }
    if (act > 0) {
      syncActUnlockWordsForAct(questsOut[d], act)
    }

    // Build 24-byte WS waypoint slot with canonical 0x02 0x01 header and WP 0 always set
    const wpBuf = waypointsOut[d]
    wpBuf[0] = 0x02
    wpBuf[1] = 0x01
    for (let wpIdx = 0; wpIdx < D2S_WAYPOINT_COUNT_113C; wpIdx++) {
      if (wpIdx === 0 || draft.waypoints[d][wpIdx]) {
        const byteIdx = 2 + (wpIdx >> 3)
        wpBuf[byteIdx] = (wpBuf[byteIdx] ?? 0) | (1 << (wpIdx & 7))
      }
    }
  }

  const activeAct = (difficultyLocation[activeDifficulty]! & 0x07) as ActIndex

  // Skills ("if" 30 bytes)
  const skillCap = getDraftSkillCap(draft)
  const skillsOut = new Uint8Array(30)
  for (let i = 0; i < 30; i++) {
    skillsOut[i] = clampInt(draft.skillLevels[i] ?? 0, 0, skillCap) & 0xff
  }

  const toFixed = (display: number, frac: number): number =>
    Math.min(0x1fffff, ((display << D2S_FIXED_POINT_SHIFT) | (frac & 0xff)) >>> 0)

  const bytes = writeD2sSave113c({
    version: orig.version,
    name: orig.name,
    classId: orig.classId,
    level,
    statusFlags,
    isExpansion: draft.isExpansion,
    isHardcore: draft.isHardcore,
    isDead: draft.isDead,
    progression,
    activeWeapon: orig.activeWeapon,
    createdTimestamp: orig.createdTimestamp,
    lastPlayedTimestamp: orig.lastPlayedTimestamp,
    hotkeys: orig.hotkeys,
    leftRightSkills: orig.leftRightSkills,
    appearance: orig.appearance,
    difficultyLocation,
    activeDifficulty,
    activeAct,
    mapSeed: orig.mapSeed,
    merc: orig.merc,
    mercItems: orig.mercItems,
    quests: questsOut,
    questsRaw: createDefaultQuestData(),
    waypoints: waypointsOut,
    waypointsRaw: createDefaultWaypointData(),
    npcIntro: orig.npcIntro.byteLength === 52 ? orig.npcIntro : createDefaultNpcIntroData(),
    attributes: {
      strength,
      energy,
      dexterity,
      vitality,
      statPts,
      skillPts,
      hitpointsFixed: toFixed(hpDisplay, draft.hpFrac),
      maxHpFixed: toFixed(maxHpDisplay, draft.maxHpFrac),
      manaFixed: toFixed(manaDisplay, draft.manaFrac),
      maxManaFixed: toFixed(maxManaDisplay, draft.maxManaFrac),
      staminaFixed: toFixed(stamDisplay, draft.staminaFrac),
      maxStaminaFixed: toFixed(maxStamDisplay, draft.maxStaminaFrac),
      level,
      experience,
      gold,
      goldBank,
    },
    skillLevels: skillsOut,
    items: orig.items,
    corpseItems: orig.corpseItems,
    corpseX: orig.corpseX,
    corpseY: orig.corpseY,
    ironGolem: orig.ironGolem,
  })

  const checksumValid = verifyD2sChecksum(bytes)
  const parsed = readD2sSave113c(bytes)

  return {
    ok: checksumValid,
    bytes,
    byteLength: bytes.byteLength,
    checksumValid,
    warnings,
    parsed,
  }
}
