import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_NODE_MPQ_DIR,
  getSharedMountedArchives,
  mountNodeArchives,
} from '../../src/baker/mpq-archive-source.ts'
import { numberCell, parseTable, textCell } from '../../src/common/items/tables.ts'
import { WAYPOINT_AREA_IDS_113C } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

export type ActScope = 1 | 2 | 3 | 4 | 5 | 'cow'

export const ALL_ACT_SCOPES: readonly ActScope[] = [1, 2, 3, 4, 5, 'cow']

/**
 * Exact 1.13c Normal-difficulty playable `Levels.txt` ID ranges per Act scope (`132` levels total):
 * - Act 1: `L1..L38` (38 levels; L39 Moo Moo Farm tracked separately in `'cow'`)
 * - Act 2: `L40..L74` (35 levels)
 * - Act 3: `L75..L102` (28 levels)
 * - Act 4: `L103..L108` (6 levels)
 * - Act 5: `L109..L132` (24 levels)
 * - Cow:   `L39..L39` (1 level)
 */
export const ACT_NORMAL_LEVEL_RANGES: Readonly<Record<ActScope, readonly [number, number]>> = {
  1: [1, 38],
  2: [40, 74],
  3: [75, 102],
  4: [103, 108],
  5: [109, 132],
  cow: [39, 39],
} as const

/** Hell-only Pandemonium/Uber levels (`L133..L136`), strictly excluded from Normal scope. */
export const EXCLUDED_HELL_ONLY_LEVEL_IDS: readonly number[] = [133, 134, 135, 136] as const

/**
 * Authoritative 1.13c per-Act preset / scripted boss `MonStats.txt` `hcIdx` classes not present in
 * that Act's `Levels.txt` `mon1..10 ∪ umon1..10` pools:
 * - Act 1 (5): `156:andariel`, `267:bloodraven`, `276:skmage_pois3` (Bone Ash), `365:griswold`, `402:smith`
 * - Act 2 (4): `211:duriel`, `229:radament`, `250:summoner`, `284:maggotqueen1`
 * - Act 3 (4): `242:mephisto`, `345:councilmember1`, `346:councilmember2`, `347:councilmember3`
 * - Act 4 (3): `243:diablo`, `256:izual`, `409:hephasto`
 * - Act 5 (7): `443:siegebeast3`, `494:imp3`, `526:nihlathakboss`, `543:baalthrone`,
 *              `544:baalcrab`, `562:baaltentacle1`, `571:baalminion1`
 * - Cow   (0): `391:hellbovine` is already in `L39` `Levels.txt`
 *
 * Total: 23 per-Act boss slots (22 unique outside `L1..L132` `Levels.txt` because `276` also appears
 * in Act 2 `L59` Stony Tomb Level 2).
 */
export const PRESET_SCRIPTED_BOSS_CLASSES_BY_ACT: Readonly<Record<ActScope, readonly number[]>> = {
  1: [156, 267, 276, 365, 402],
  2: [211, 229, 250, 284],
  3: [242, 345, 346, 347],
  4: [243, 256, 409],
  5: [443, 494, 526, 543, 544, 562, 571],
  cow: [],
} as const

/**
 * Additional Act 5 scripted Baal Throne wave SuperUnique classes (`62`, `105`, `557`, `558`) and
 * attackable destructibles (`434:prisondoor`, `435:barricadetower`) encountered in A5Q2 / A5Q6.
 */
export const ACT5_SCRIPTED_WAVE_AND_DESTRUCTIBLE_CLASSES: readonly number[] = [
  62, 105, 434, 435, 557, 558,
] as const

/**
 * Normal-unspawnable Act 5 `L110` Bloody Foothills `Levels.txt` classes (`MonDen[Normal] = 0`,
 * `kb/monsters/a5-l110-normal-monden0-113c.md`) that unlock in Nightmare & Hell Act 5 `nmon1..10`:
 * - `575:sk_archer6` (`L110`, `L111` `nmon`)
 * - `580:bighead6` (`L116`, `L118` `nmon`)
 * - `605:quillrat6` (`L110` `nmon`)
 */
export const ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS: readonly number[] = [575, 580, 605] as const

/**
 * The 7 Act 5 NM/Hell guest-monster minion classes (`MonStats.txt` `minion1`/`minion2`) outside
 * BOTH Normal `L1..L132` `mon ∪ umon` AND Act 5 `nmon1..10`:
 * - `642:fallen6` (`645:fallenshaman6` in `L112, L118`)
 * - `643:fallen7` (`646:fallenshaman7` in `L122`)
 * - `644:fallen8` (`647:fallenshaman8` in `L125`)
 * - `671:zealot4` (`673:cantor5` in `L123`)
 * - `672:zealot5` (`674:cantor6` in `L128`)
 * - `699:dkfig1` (`701:dkmag1` in `L127`)
 * - `700:dkfig2` (`702:dkmag2` in `L130, L131`)
 */
export const ACT5_GUEST_MINION_IDS: readonly number[] = [
  642, 643, 644, 671, 672, 699, 700,
] as const

/** Non-spawnable (`isSpawn=0`) Act 5 `L120` Ancients entries listed in `Levels.txt` `nmon1..3`. */
export const ACT5_NON_SPAWNABLE_NMON_IDS: readonly number[] = [540, 541, 542] as const

export interface Act5GuestLevelPoolRecord {
  readonly id: number
  readonly name: string
  readonly act: number
  readonly waypoint: number | null
  readonly numMon: number
  readonly monDenNm: number
  readonly monDenHell: number
  readonly rangedSpawn: boolean
  /** Distinct non-NPC `hcIdx` values from `Levels.txt` `nmon1..10` (`isSpawn === true`), sorted ascending. */
  readonly nmonClasses: readonly number[]
  /** Distinct guest minion `hcIdx` values spawned by `nmonClasses` on this level, sorted ascending. */
  readonly guestMinionClasses: readonly number[]
  /** Union of `nmonClasses` and `guestMinionClasses`, sorted ascending. */
  readonly allGuestClasses: readonly number[]
}

export interface Act5GuestMinionRecord {
  readonly hcIdx: number
  readonly id: string
  readonly parentHcIdxIds: readonly number[]
  readonly parentLevelIds: readonly number[]
}

export interface Act5GuestMonsterPoolData {
  readonly actScope: 5
  readonly difficulties: readonly [1, 2]
  readonly mpqDir: string
  /** All 20 active random-population Act 5 NM/Hell levels (`L110..L119, L122..L131`). */
  readonly activeLevels: readonly Act5GuestLevelPoolRecord[]
  readonly activeLevelIds: readonly number[]
  readonly levelById: ReadonlyMap<number, Act5GuestLevelPoolRecord>
  readonly waypointAreaIds: readonly number[]
  /** All 146 distinct non-NPC `nmon1..10` classes in `L109..L132` (including `isSpawn=0` `[540,541,542]`). */
  readonly rawAct5NmonIds: readonly number[]
  /** Non-spawnable (`isSpawn=0`) `nmon` classes excluded from random population (`[540, 541, 542]`). */
  readonly nonSpawnableAct5NmonIds: readonly number[]
  /** All 143 spawnable (`isSpawn=1`) non-NPC `nmon1..10` classes across the 20 active Act 5 NM/Hell levels (incl. `[575, 580, 605]`). */
  readonly spawnableAct5NmonIds: readonly number[]
  /** Subset of `spawnableAct5NmonIds` absent from Normal `L1..L132` `mon ∪ umon` (`109` classes). */
  readonly nmonOnlyOutsideNormalIds: readonly number[]
  /** Normal-unspawnable `L110` classes unlocked in Act 5 NM/Hell (`[575, 580, 605]`). */
  readonly normalUnspawnableUnlockedIds: readonly number[]
  /** The 7 guest-monster `MonStats.txt` `minion1`/`minion2` classes outside Normal `mon ∪ umon` and Act 5 `nmon`. */
  readonly guestMinionIds: readonly number[]
  readonly guestMinions: readonly Act5GuestMinionRecord[]
  /** Parent `hcIdx` -> guest minion `hcIdx[]` mapping for Act 5 NM/Hell guest spawners. */
  readonly guestMinionIdsByParent: ReadonlyMap<number, readonly number[]>
  /**
   * Complete required Act 5 NM/Hell guest monster pool (`150` classes = `143` spawnable `nmon`
   * incl. `[575, 580, 605]` + `7` guest minions `[642..644, 671..672, 699..700]`).
   */
  readonly allRequiredGuestMonsterIds: readonly number[]
  readonly allRequiredGuestMonsterIdSet: ReadonlySet<number>
  readonly townNpcClassIds: readonly number[]
  readonly townNpcClassIdSet: ReadonlySet<number>
  readonly monsterByHcIdx: ReadonlyMap<number, MonsterClassRecord>
  readonly validSkillIdSet: ReadonlySet<number>
}

export interface MonsterClassRecord {
  readonly hcIdx: number
  readonly id: string
  readonly nameStr: string
  readonly ai: string
  readonly npc: boolean
  readonly enabled: boolean
  readonly boss: boolean
  readonly killable: boolean
  readonly isSpawn: boolean
  readonly source: 'levels-mon' | 'levels-umon' | 'levels-both' | 'preset-boss' | 'other'
}

export interface LevelPoolRecord {
  readonly id: number
  readonly name: string
  readonly act: number
  readonly waypoint: number | null
  readonly numMon: number
  /** Distinct non-NPC `hcIdx` values from `Levels.txt` `mon1..10`, sorted ascending. */
  readonly monClasses: readonly number[]
  /** Distinct non-NPC `hcIdx` values from `Levels.txt` `umon1..10`, sorted ascending. */
  readonly umonClasses: readonly number[]
  /** Distinct non-NPC `hcIdx` values from `mon1..10 ∪ umon1..10`, sorted ascending. */
  readonly allClasses: readonly number[]
}

export interface SuperUniqueRecord {
  readonly superUniqueIdx: number
  readonly name: string
  readonly className: string
  readonly monHcIdx: number
}

export interface SkillRecord {
  readonly id: number
  readonly name: string
  readonly charClass: string
}

export interface QuestWordDescriptor {
  readonly questWordIndex: number
  readonly actScope: ActScope
  readonly questCode: string
  readonly protocolId: number | null
  readonly name: string
  readonly dllInitVa: string
  readonly note: string
}

/**
 * Authoritative 1.13c Normal `Woo!` quest word mapping verified from `D2Game.dll`
 * `.data` quest descriptor table `0x6FD2DBF0` (`src/server/game/quests-join-113c.ts`).
 *
 * Covers all 27 main quests (Acts 1–5), all 4 Act transitions (`Word 7, 15, 23, 28`),
 * Akara respec (`Word 41`), and Cow Level portal (`Word 4` bits 10/11).
 */
export const ALL_QUEST_WORD_MAP: readonly QuestWordDescriptor[] = [
  // Act 1 (note 1.13c Word 3/4/5 reorder)
  {
    questWordIndex: 1,
    actScope: 1,
    questCode: 'A1Q1',
    protocolId: 1,
    name: 'Den of Evil',
    dllInitVa: '0x6FC85990',
    note: 'bit 4 (0x0010) entered Den; bit 1+13 (0x2002) cleared Den; bit 0+13 (0x2001) Akara +1 skill point',
  },
  {
    questWordIndex: 2,
    actScope: 1,
    questCode: 'A1Q2',
    protocolId: 2,
    name: "Sisters' Burial Grounds",
    dllInitVa: '0x6FC89130',
    note: 'bit 4 (0x0010) entered Burial Grounds; bit 1+13 (0x2002) Blood Raven killed; bit 0+13 (0x2001) Kashya merc',
  },
  {
    questWordIndex: 3,
    actScope: 1,
    questCode: 'A1Q5',
    protocolId: 3,
    name: 'Tools of the Trade',
    dllInitVa: '0x6FC87210',
    note: 'bit 6 (0x0040) Malus picked up; bit 1+13 (0x2002) Malus turned in; bit 0+13 (0x2001) Charsi Imbue',
  },
  {
    questWordIndex: 4,
    actScope: 1,
    questCode: 'A1Q3',
    protocolId: 4,
    name: 'The Search for Cain',
    dllInitVa: '0x6FC887D0',
    note: 'bit 3 (0x0008) Inifuss scroll / Akara decode; bit 4 (0x0010) Cairn Stones; bit 1+13 (0x2002) Cain rescued; bit 0+13 (0x2001) Akara ring',
  },
  {
    questWordIndex: 5,
    actScope: 1,
    questCode: 'A1Q4',
    protocolId: 5,
    name: 'The Forgotten Tower',
    dllInitVa: '0x6FC89200',
    note: 'bit 2 (0x0004) Moldy Tome or Tower entered; bit 0+13 (0x2001) Countess killed & chest burst',
  },
  {
    questWordIndex: 6,
    actScope: 1,
    questCode: 'A1Q6',
    protocolId: 6,
    name: 'Sisters to the Slaughter',
    dllInitVa: '0x6FC88060',
    note: 'bit 1+13 (0x2002) Andariel killed; bit 0+13 (0x2001) Warriv dialogue complete',
  },
  {
    questWordIndex: 7,
    actScope: 1,
    questCode: 'A2P0',
    protocolId: null,
    name: 'Act 2 Unlocked / Travel East',
    dllInitVa: '0x6FC56890',
    note: 'bit 0+13 (0x2001) Warriv travelToAct -> L40 Lut Gholein',
  },
  {
    questWordIndex: 41,
    actScope: 1,
    questCode: 'A1Q1-RESPEC',
    protocolId: null,
    name: 'Akara Skill/Stat Respec',
    dllInitVa: '0x6FC82FA0',
    note: 'Word 0x29: bit 1+13 (0x2002) unlocked with A1Q1; bit 0 (0x0001) consumed',
  },
  // Act 2
  {
    questWordIndex: 9,
    actScope: 2,
    questCode: 'A2Q1',
    protocolId: 8,
    name: "Radament's Lair",
    dllInitVa: '0x6FCE7B40',
    note: 'bit 1+5+13 (0x2022) Radament killed + Book of Skill; bit 5 cleared on ass use; bit 0 (0x0001) Atma reward',
  },
  {
    questWordIndex: 10,
    actScope: 2,
    questCode: 'A2Q2',
    protocolId: 9,
    name: 'The Horadric Staff',
    dllInitVa: '0x6FCE7ED0',
    note: 'Cube box, Staff msf, Amulet vip -> transmute hst -> Orifice C2S 0x44 -> 0x2001 + S2C 0x89 0x03',
  },
  {
    questWordIndex: 11,
    actScope: 2,
    questCode: 'A2Q3',
    protocolId: 10,
    name: 'Tainted Sun',
    dllInitVa: '0x6FCE7480',
    note: 'Enter L44 eclipse; smash Obj 149 Altar -> 0x2002; Drognan 0x15C -> 0x0001',
  },
  {
    questWordIndex: 12,
    actScope: 2,
    questCode: 'A2Q4',
    protocolId: 11,
    name: 'Arcane Sanctuary',
    dllInitVa: '0x6FCE9400',
    note: 'Drognan 0x175 + Jerhyn 0x179; enter L74 -> 0x0020; Horazon Journal Obj 357 + C2S 0x31 0x18C -> 0x2001',
  },
  {
    questWordIndex: 13,
    actScope: 2,
    questCode: 'A2Q5',
    protocolId: 12,
    name: 'The Summoner',
    dllInitVa: '0x6FCE7080',
    note: 'Kill 250:summoner -> 0x2002; town NPC scroll -> 0x0001',
  },
  {
    questWordIndex: 14,
    actScope: 2,
    questCode: 'A2Q6',
    protocolId: 13,
    name: 'The Seven Tombs',
    dllInitVa: '0x6FCE9F60',
    note: 'Kill 211:duriel -> 0x0020; Tyrael 0x12E -> 0x2008; Jerhyn 0x1BA -> 0x0010; Meshif 0x1C2 -> 0x2001',
  },
  {
    questWordIndex: 15,
    actScope: 2,
    questCode: 'A3P0',
    protocolId: null,
    name: 'Act 3 Unlocked / Sail East',
    dllInitVa: '0x6FCE8050',
    note: 'Meshif C2S 0x38 -> L75 Kurast Docks, w15 & 0x2001 + S2C 0x61 0x03',
  },
  // Act 3 (note 1.13c Word 17..20 reorder: 17=Q4, 18=Q3, 19=Q2, 20=Q1)
  {
    questWordIndex: 17,
    actScope: 3,
    questCode: 'A3Q4',
    protocolId: 15,
    name: "Lam Esen's Tome",
    dllInitVa: '0x6FD093C0',
    note: 'Obj 193 L94 -> bbb; Alkor 0x234 -> +5 stats + 0x2001',
  },
  {
    questWordIndex: 18,
    actScope: 3,
    questCode: 'A3Q3',
    protocolId: 16,
    name: "Khalim's Will",
    dllInitVa: '0x6FD07CE0',
    note: 'qey + qbr + qhr + qf1 -> transmute qf2 -> 2x C2S 0x13 Obj 404 -> 0x2001 + S2C 0x89 0x0A',
  },
  {
    questWordIndex: 19,
    actScope: 3,
    questCode: 'A3Q2',
    protocolId: 17,
    name: 'Blade of the Old Religion',
    dllInitVa: '0x6FD09DC0',
    note: 'Obj 252 L78 -> g33 (w19 & 0x0200); Ormus 0x24B/0x251 -> 0x2101; Asheara 0x24D -> 0x0080',
  },
  {
    questWordIndex: 20,
    actScope: 3,
    questCode: 'A3Q1',
    protocolId: 18,
    name: 'The Golden Bird',
    dllInitVa: '0x6FD092D0',
    note: 'j34 (w20 & 0x0040) -> Meshif 0x211 g34 -> Alkor 0x216/0x21A xyz (0x2021) -> drink xyz clears bit 5',
  },
  {
    questWordIndex: 21,
    actScope: 3,
    questCode: 'A3Q5',
    protocolId: 19,
    name: 'The Blackened Temple',
    dllInitVa: '0x6FD09200',
    note: 'Kill Travincal Council -> 0x2010 / 0x2001; Cain 0x272 -> 0x2001',
  },
  {
    questWordIndex: 22,
    actScope: 3,
    questCode: 'A3Q6',
    protocolId: 20,
    name: 'The Guardian',
    dllInitVa: '0x6FD0A080',
    note: 'Kill 242:mephisto -> mss + 0x2001 + Obj 342 red portal',
  },
  {
    questWordIndex: 23,
    actScope: 3,
    questCode: 'A4P0',
    protocolId: null,
    name: 'Act 4 Unlocked / Infernal Gate',
    dllInitVa: '0x6FD0A080',
    note: 'Enter Obj 342 -> L103 Pandemonium Fortress, w23 & 0x2001 + S2C 0x61 0x04',
  },
  // Act 4 (note 1.13c Word 26/27 swap: 25=Q1, 26=Q3, 27=Q2)
  {
    questWordIndex: 25,
    actScope: 4,
    questCode: 'A4Q1',
    protocolId: 22,
    name: 'The Fallen Angel',
    dllInitVa: '0x6FCDAE40',
    note: 'Kill 256:izual -> 0x2002; izualghost 0x2A3 -> 0x0020; Tyrael 0x2A4 -> +2 skills + 0x0001',
  },
  {
    questWordIndex: 26,
    actScope: 4,
    questCode: 'A4Q3',
    protocolId: 23,
    name: "Terror's End",
    dllInitVa: '0x6FCDC5F0',
    note: 'Open 5 Chaos Seals + kill 3 seal bosses -> spawn/kill 243:diablo -> Expansion w26 & 0x2001',
  },
  {
    questWordIndex: 27,
    actScope: 4,
    questCode: 'A4Q2',
    protocolId: 24,
    name: "Hell's Forge",
    dllInitVa: '0x6FCDAD40',
    note: 'Kill 409:hephasto hfh -> place mss Obj 376 -> 3x smash -> w27 & 0x2002 + S2C 0x89 0x0E; Cain 0x2A8 -> 0x0001',
  },
  {
    questWordIndex: 28,
    actScope: 4,
    questCode: 'A5P0',
    protocolId: null,
    name: 'Act 5 Unlocked / Harrogath Portal',
    dllInitVa: '0x6FCDB1B0',
    note: 'Tyrael spawns Obj 566 -> enter to L109 Harrogath, w28 & 0x2001 + S2C 0x61 0x05',
  },
  // Act 5
  {
    questWordIndex: 35,
    actScope: 5,
    questCode: 'A5Q1',
    protocolId: 31,
    name: 'Siege on Harrogath',
    dllInitVa: '0x6FC7BEA0',
    note: 'Kill Shenk 479 (SU#42) -> 0x2002; Larzuk 0x4E7A + C2S 0x38 socket -> 0x0001',
  },
  {
    questWordIndex: 36,
    actScope: 5,
    questCode: 'A5Q2',
    protocolId: 32,
    name: 'Rescue on Mount Arreat',
    dllInitVa: '0x6FC7CC70',
    note: 'Destroy 3x 434:prisondoor -> 0x2002 + tier bit (0x0020/0x0040/0x0080); Qual-Kehk 0x4E8E -> 0x0001',
  },
  {
    questWordIndex: 37,
    actScope: 5,
    questCode: 'A5Q3',
    protocolId: 33,
    name: 'Prison of Ice',
    dllInitVa: '0x6FC7FC20',
    note: 'Obj 558 -> 0x0010; Malah 0x4E9F ice; thaw Obj 558 -> 0x2002; Malah 0x4EA4 (0x0100)+tr2 + Anya 0x4EA8 (0x0601)',
  },
  {
    questWordIndex: 38,
    actScope: 5,
    questCode: 'A5Q4',
    protocolId: 34,
    name: 'Betrayal of Harrogath',
    dllInitVa: '0x6FC7D5C0',
    note: 'Kill 526:nihlathakboss -> 0x2002; Anya 0x4EB4 + C2S 0x38 personalize -> 0x0001',
  },
  {
    questWordIndex: 39,
    actScope: 5,
    questCode: 'A5Q5',
    protocolId: 35,
    name: 'Rite of Passage',
    dllInitVa: '0x6FC7FB50',
    note: 'Obj 546 + C2S 0x31 0x4E22 (no TP) -> kill 540..542 -> 0x2001 + unlocks Obj 547',
  },
  {
    questWordIndex: 40,
    actScope: 5,
    questCode: 'A5Q6',
    protocolId: 36,
    name: 'Eve of Destruction',
    dllInitVa: '0x6FC80080',
    note: '5 Throne waves -> kill 544:baalcrab -> 0x2001; Obj 565 -> S2C 0x61 0x07 + w40 & 0x0400',
  },
  // Cow Level
  {
    questWordIndex: 4,
    actScope: 'cow',
    questCode: 'COW',
    protocolId: 4,
    name: 'Secret Cow Level Portal',
    dllInitVa: '0x6FC874A0',
    note: 'Cube leg + tbk in L1 (req w40 & 0x0001, w4 & 0x0400 === 0) -> global w4 & 0x0800 + Obj 60 -> L39 (391:hellbovine)',
  },
]

export interface GlobalMonStatsSummary {
  readonly totalRows: number
  readonly enabledRows: number
  readonly enabledNonNpcRows: number
  readonly npcRows: number
}

export interface SkillsSummary {
  readonly totalRows: number
  readonly allPlayerSkills: number
  readonly classicPlayerSkills: number
}

export interface ActCatalogData {
  readonly actScope: ActScope
  readonly difficulty: 0
  readonly mpqDir: string
  readonly levelRange: readonly [number, number]
  readonly levels: readonly LevelPoolRecord[]
  readonly levelById: ReadonlyMap<number, LevelPoolRecord>
  readonly levelIds: readonly number[]
  readonly waypointAreaIds: readonly number[]
  readonly levelsTxtMonIds: readonly number[]
  readonly levelsTxtUmonIds: readonly number[]
  readonly levelsTxtMonOnlyIds: readonly number[]
  readonly levelsTxtUmonOnlyIds: readonly number[]
  readonly levelsTxtMonsterClasses: readonly MonsterClassRecord[]
  readonly levelsTxtMonsterIds: readonly number[]
  readonly presetBossClasses: readonly MonsterClassRecord[]
  readonly presetBossIds: readonly number[]
  readonly allHostileMonsterClasses: readonly MonsterClassRecord[]
  readonly allHostileMonsterIds: readonly number[]
  readonly superUniques: readonly SuperUniqueRecord[]
  readonly townNpcClassIds: readonly number[]
  readonly townNpcClassIdSet: ReadonlySet<number>
  readonly monsterByHcIdx: ReadonlyMap<number, MonsterClassRecord>
  readonly globalMonStatsSummary: GlobalMonStatsSummary
  readonly globalEnabledNonNpcMonsterIdSet: ReadonlySet<number>
  readonly skillsSummary: SkillsSummary
  readonly skillById: ReadonlyMap<number, SkillRecord>
  readonly validSkillIdSet: ReadonlySet<number>
  readonly questWordMap: readonly QuestWordDescriptor[]
}

export interface NormalWorldCatalogData {
  readonly difficulty: 0
  readonly mpqDir: string
  readonly byScope: Readonly<Record<ActScope, ActCatalogData>>
  readonly allNormalLevels: readonly LevelPoolRecord[]
  readonly allNormalLevelIds: readonly number[]
  readonly levelById: ReadonlyMap<number, LevelPoolRecord>
  readonly excludedHellOnlyLevelIds: readonly number[]
  readonly waypointAreaIds: readonly number[]
  /** Global Normal unique `Levels.txt` non-NPC union across `L1..L132` (`244` classes). */
  readonly globalNormalLevelsTxtMonsterIds: readonly number[]
  readonly globalNormalLevelsTxtMonsterClasses: readonly MonsterClassRecord[]
  /** Sum of per-Act preset/scripted boss slots across Acts 1–5 + Cow (`5+4+4+3+7+0 = 23`). */
  readonly globalPresetBossSlotsCount: number
  /** Distinct preset/scripted boss IDs across `PRESET_SCRIPTED_BOSS_CLASSES_BY_ACT` (`23` IDs). */
  readonly globalPresetBossUniqueIds: readonly number[]
  /** Distinct preset/scripted boss IDs not present anywhere in `L1..L132` `Levels.txt` (`22` IDs; `276` appears in L59). */
  readonly globalPresetBossOutsideLevelsTxtIds: readonly number[]
  /** Union of `globalNormalLevelsTxtMonsterIds` and `globalPresetBossUniqueIds` (`266` classes). */
  readonly globalAllNormalHostileMonsterIds: readonly number[]
  readonly townNpcClassIds: readonly number[]
  readonly townNpcClassIdSet: ReadonlySet<number>
  readonly monsterByHcIdx: ReadonlyMap<number, MonsterClassRecord>
  readonly globalMonStatsSummary: GlobalMonStatsSummary
  readonly globalEnabledNonNpcMonsterIdSet: ReadonlySet<number>
  readonly skillsSummary: SkillsSummary
  readonly skillById: ReadonlyMap<number, SkillRecord>
  readonly validSkillIdSet: ReadonlySet<number>
  readonly questWordMap: readonly QuestWordDescriptor[]
}

const CLASSIC_CHAR_CLASSES = new Set(['ama', 'sor', 'nec', 'pal', 'bar'])
const ALL_PLAYER_CHAR_CLASSES = new Set(['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'])

function sortNumsAsc(values: Iterable<number>): number[] {
  return [...values].sort((a, b) => a - b)
}

function readUniqueLevelColumnMonsters(
  row: Readonly<Record<string, string>>,
  prefix: 'mon' | 'umon' | 'nmon',
  monByIdLower: ReadonlyMap<string, MonsterClassRecord>,
  levelId: number,
): number[] {
  const found = new Set<number>()
  for (let i = 1; i <= 10; i++) {
    const rawName = textCell(row, `${prefix}${String(i)}`).trim()
    if (!rawName) continue
    const rec = monByIdLower.get(rawName.toLowerCase())
    if (!rec) {
      throw new Error(
        `Levels.txt level ${String(levelId)} references unknown ${prefix}${String(i)}="${rawName}" not found in MonStats.txt`,
      )
    }
    if (rec.npc) continue
    found.add(rec.hcIdx)
  }
  return sortNumsAsc(found)
}

interface ParsedMpqTables {
  readonly mpqDir: string
  readonly monByIdLower: ReadonlyMap<string, MonsterClassRecord>
  readonly monsterByHcIdx: ReadonlyMap<number, MonsterClassRecord>
  readonly monMinionNamesByHcIdx: ReadonlyMap<number, readonly string[]>
  readonly townNpcClassIds: readonly number[]
  readonly townNpcClassIdSet: ReadonlySet<number>
  readonly globalEnabledNonNpcMonsterIdSet: ReadonlySet<number>
  readonly globalMonStatsSummary: GlobalMonStatsSummary
  readonly levelsTable: ReturnType<typeof parseTable>
  readonly monPresetTable: ReturnType<typeof parseTable>
  readonly superUniqueByNameLower: ReadonlyMap<string, SuperUniqueRecord>
  readonly superUniqueByIdx: ReadonlyMap<number, SuperUniqueRecord>
  readonly skillById: ReadonlyMap<number, SkillRecord>
  readonly validSkillIdSet: ReadonlySet<number>
  readonly skillsSummary: SkillsSummary
}

function parseSharedMpqTables(mpqDir: string): ParsedMpqTables {
  const archives =
    mpqDir === DEFAULT_NODE_MPQ_DIR ? getSharedMountedArchives(mpqDir) : mountNodeArchives(mpqDir)

  const levelsTable = parseTable(archives.readText('data\\global\\excel\\Levels.txt'))
  const monStatsTable = parseTable(archives.readText('data\\global\\excel\\MonStats.txt'))
  const monPresetTable = parseTable(archives.readText('data\\global\\excel\\MonPreset.txt'))
  const superUniquesTable = parseTable(archives.readText('data\\global\\excel\\SuperUniques.txt'))
  const skillsTable = parseTable(archives.readText('data\\global\\excel\\Skills.txt'))

  // 1. Parse MonStats.txt (skipping blank lines and Expansion separator rows).
  const monByIdLower = new Map<string, MonsterClassRecord>()
  const monsterByHcIdx = new Map<number, MonsterClassRecord>()
  const monMinionNamesByHcIdx = new Map<number, readonly string[]>()
  const townNpcClassIdSet = new Set<number>()
  const globalEnabledNonNpcMonsterIdSet = new Set<number>()
  let totalRows = 0
  let enabledRows = 0
  let enabledNonNpcRows = 0
  let npcRows = 0

  for (const row of monStatsTable.rows) {
    const id = textCell(row, 'Id').trim()
    if (!id || id === 'Expansion') continue
    const hcIdx = numberCell(row, 'hcIdx', -1)
    if (hcIdx < 0) continue

    totalRows += 1
    const npc = numberCell(row, 'npc', 0) === 1
    const enabled = numberCell(row, 'enabled', 0) === 1
    const boss = numberCell(row, 'boss', 0) === 1
    const killable = numberCell(row, 'killable', 0) === 1
    const isSpawn = numberCell(row, 'isSpawn', 0) === 1
    if (npc) {
      npcRows += 1
      townNpcClassIdSet.add(hcIdx)
    }
    if (enabled) {
      enabledRows += 1
      if (!npc) {
        enabledNonNpcRows += 1
        globalEnabledNonNpcMonsterIdSet.add(hcIdx)
      }
    }

    const rec: MonsterClassRecord = {
      hcIdx,
      id,
      nameStr: textCell(row, 'NameStr').trim(),
      ai: textCell(row, 'AI').trim(),
      npc,
      enabled,
      boss,
      killable,
      isSpawn,
      source: 'other',
    }
    // Blizzard's 1.13c `D2Common` linker resolves duplicate `MonStats.txt` `Id` strings by first
    // occurrence (specifically `"cr_lancer8"` exists at both `hcIdx=617` and `hcIdx=723`;
    // `Patch_D2.mpq` `levels.bin` compiles `L128 nmon6` at offset `+0x72` to `617`, never `723`).
    const idLower = id.toLowerCase()
    if (!monByIdLower.has(idLower)) {
      monByIdLower.set(idLower, rec)
    }
    monsterByHcIdx.set(hcIdx, rec)
    const minionNames: string[] = []
    for (const col of ['minion1', 'minion2'] as const) {
      const mn = textCell(row, col).trim()
      if (mn.length > 0) minionNames.push(mn)
    }
    if (minionNames.length > 0) {
      monMinionNamesByHcIdx.set(hcIdx, minionNames)
    }
  }

  // 2. Parse SuperUniques.txt
  const superUniqueByNameLower = new Map<string, SuperUniqueRecord>()
  const superUniqueByIdx = new Map<number, SuperUniqueRecord>()
  for (const row of superUniquesTable.rows) {
    const suName = textCell(row, 'Superunique').trim()
    if (!suName || suName === 'Expansion') continue
    const superUniqueIdx = numberCell(row, 'hcIdx', -1)
    if (superUniqueIdx < 0) continue
    const className = textCell(row, 'Class').trim()
    const monRec = monByIdLower.get(className.toLowerCase())
    if (!monRec) {
      throw new Error(
        `SuperUniques.txt "${suName}" references unknown Class="${className}" not found in MonStats.txt`,
      )
    }
    const suRec: SuperUniqueRecord = {
      superUniqueIdx,
      name: suName,
      className: monRec.id,
      monHcIdx: monRec.hcIdx,
    }
    superUniqueByNameLower.set(suName.toLowerCase(), suRec)
    superUniqueByIdx.set(superUniqueIdx, suRec)
  }

  // 3. Parse Skills.txt
  const skillById = new Map<number, SkillRecord>()
  const validSkillIdSet = new Set<number>()
  let totalSkills = 0
  let allPlayerSkills = 0
  let classicPlayerSkills = 0

  for (const row of skillsTable.rows) {
    const skillName = textCell(row, 'skill').trim()
    if (!skillName || skillName === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < 0) continue

    totalSkills += 1
    const charClass = textCell(row, 'charclass').trim().toLowerCase()
    if (ALL_PLAYER_CHAR_CLASSES.has(charClass)) {
      allPlayerSkills += 1
    }
    if (CLASSIC_CHAR_CLASSES.has(charClass)) {
      classicPlayerSkills += 1
    }
    skillById.set(id, { id, name: skillName, charClass })
    validSkillIdSet.add(id)
  }

  return {
    mpqDir,
    monByIdLower,
    monsterByHcIdx,
    monMinionNamesByHcIdx,
    townNpcClassIds: sortNumsAsc(townNpcClassIdSet),
    townNpcClassIdSet,
    globalEnabledNonNpcMonsterIdSet,
    globalMonStatsSummary: {
      totalRows,
      enabledRows,
      enabledNonNpcRows,
      npcRows,
    },
    levelsTable,
    monPresetTable,
    superUniqueByNameLower,
    superUniqueByIdx,
    skillById,
    validSkillIdSet,
    skillsSummary: {
      totalRows: totalSkills,
      allPlayerSkills,
      classicPlayerSkills,
    },
  }
}

function expectedLevelsTxtActNumber(scope: ActScope): number {
  return scope === 'cow' ? 0 : scope - 1
}

function buildActCatalogDataFromParsed(
  parsed: ParsedMpqTables,
  actScope: ActScope,
  difficulty: 0,
): ActCatalogData {
  const levelRange = ACT_NORMAL_LEVEL_RANGES[actScope]
  const [minId, maxId] = levelRange
  const expectedActCol = expectedLevelsTxtActNumber(actScope)

  const levels: LevelPoolRecord[] = []
  const levelById = new Map<number, LevelPoolRecord>()
  const monSet = new Set<number>()
  const umonSet = new Set<number>()

  for (const row of parsed.levelsTable.rows) {
    const name = textCell(row, 'Name').trim()
    if (!name || name === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < minId || id > maxId) continue

    const act = numberCell(row, 'Act', -1)
    if (act !== expectedActCol) {
      throw new Error(
        `Expected Act scope "${String(actScope)}" level ${String(id)} (${name}) to have Act=${String(expectedActCol)}, got ${String(act)}`,
      )
    }

    const monClasses = readUniqueLevelColumnMonsters(row, 'mon', parsed.monByIdLower, id)
    const umonClasses = readUniqueLevelColumnMonsters(row, 'umon', parsed.monByIdLower, id)
    const allClasses = sortNumsAsc(new Set([...monClasses, ...umonClasses]))
    const rawWp = numberCell(row, 'Waypoint', 255)
    const rec: LevelPoolRecord = {
      id,
      name,
      act,
      waypoint: rawWp === 255 ? null : rawWp,
      numMon: numberCell(row, 'NumMon', 0),
      monClasses,
      umonClasses,
      allClasses,
    }
    levels.push(rec)
    levelById.set(id, rec)
    for (const hcIdx of monClasses) monSet.add(hcIdx)
    for (const hcIdx of umonClasses) umonSet.add(hcIdx)
  }

  levels.sort((a, b) => a.id - b.id)
  const levelIds = levels.map((lvl) => lvl.id)
  const expectedLevelCount = maxId - minId + 1
  if (levels.length !== expectedLevelCount) {
    throw new Error(
      `Expected ${String(expectedLevelCount)} Levels.txt entries for scope "${String(actScope)}" (${String(minId)}..${String(maxId)}), got ${String(levels.length)}`,
    )
  }

  const levelsUnionSet = new Set<number>([...monSet, ...umonSet])
  const levelsTxtMonIds = sortNumsAsc(monSet)
  const levelsTxtUmonIds = sortNumsAsc(umonSet)
  const levelsTxtMonOnlyIds = sortNumsAsc([...monSet].filter((hcIdx) => !umonSet.has(hcIdx)))
  const levelsTxtUmonOnlyIds = sortNumsAsc([...umonSet].filter((hcIdx) => !monSet.has(hcIdx)))
  const levelsTxtMonsterIds = sortNumsAsc(levelsUnionSet)

  const levelsTxtMonsterClasses: MonsterClassRecord[] = levelsTxtMonsterIds.map((hcIdx) => {
    const base = parsed.monsterByHcIdx.get(hcIdx)
    if (!base) {
      throw new Error(`Missing MonStats record for Levels.txt hcIdx=${String(hcIdx)}`)
    }
    const inMon = monSet.has(hcIdx)
    const inUmon = umonSet.has(hcIdx)
    const source: MonsterClassRecord['source'] =
      inMon && inUmon ? 'levels-both' : inMon ? 'levels-mon' : 'levels-umon'
    return { ...base, source }
  })

  // Extract MonPreset.txt & SuperUniques.txt entries for this Act scope.
  const superUniqueSeen = new Set<number>()
  const superUniques: SuperUniqueRecord[] = []
  const mpqDerivedBossSet = new Set<number>()

  if (actScope === 'cow') {
    const cowKing = parsed.superUniqueByNameLower.get('the cow king')
    if (cowKing) {
      superUniqueSeen.add(cowKing.superUniqueIdx)
      superUniques.push(cowKing)
    }
  } else {
    for (const row of parsed.monPresetTable.rows) {
      const act = numberCell(row, 'Act', -1)
      if (act !== actScope) continue
      const place = textCell(row, 'Place').trim()
      if (!place) continue
      const placeLower = place.toLowerCase()

      const su = parsed.superUniqueByNameLower.get(placeLower)
      if (su) {
        // Exclude The Cow King (`391:hellbovine`) from Act 1 scope (belongs to `'cow'` scope).
        if (actScope === 1 && su.monHcIdx === 391) continue
        const monRec = parsed.monsterByHcIdx.get(su.monHcIdx)
        if (!monRec || monRec.npc) continue
        if (!superUniqueSeen.has(su.superUniqueIdx)) {
          superUniqueSeen.add(su.superUniqueIdx)
          superUniques.push(su)
        }
        if (!levelsUnionSet.has(su.monHcIdx)) {
          mpqDerivedBossSet.add(su.monHcIdx)
        }
        continue
      }

      const candidateId = placeLower.startsWith('place_')
        ? placeLower.slice('place_'.length)
        : placeLower
      const monRec = parsed.monByIdLower.get(candidateId)
      if (
        monRec &&
        !monRec.npc &&
        (monRec.boss || monRec.id === 'baalthrone') &&
        !(actScope === 1 && monRec.hcIdx === 391) &&
        !levelsUnionSet.has(monRec.hcIdx)
      ) {
        mpqDerivedBossSet.add(monRec.hcIdx)
      }
    }

    // Act 5 scripted quest bosses spawned by D2Game quest scripts rather than MonPreset.txt:
    // - SU#60 `Nihlathak Boss` (`526:nihlathakboss`)
    // - SU#61..65 Baal Throne waves (`62, 105, 557, 558, 571:baalminion1`)
    // - `562:baaltentacle1` (Baal Festering Appendages in Worldstone Chamber)
    if (actScope === 5) {
      for (const suIdx of [60, 61, 62, 63, 64, 65]) {
        const su = parsed.superUniqueByIdx.get(suIdx)
        if (su && !superUniqueSeen.has(su.superUniqueIdx)) {
          superUniqueSeen.add(su.superUniqueIdx)
          superUniques.push(su)
        }
      }
      for (const scriptedBossHcIdx of [526, 562, 571]) {
        const monRec = parsed.monsterByHcIdx.get(scriptedBossHcIdx)
        if (!monRec || monRec.npc) {
          throw new Error(
            `Expected Act 5 scripted boss hcIdx=${String(scriptedBossHcIdx)} to exist as non-NPC in MonStats.txt`,
          )
        }
        if (!levelsUnionSet.has(scriptedBossHcIdx)) {
          mpqDerivedBossSet.add(scriptedBossHcIdx)
        }
      }
    }
  }

  superUniques.sort((a, b) => a.superUniqueIdx - b.superUniqueIdx)

  // Strictly cross-check derived preset/scripted bosses against authoritative table.
  const presetBossIds = sortNumsAsc(mpqDerivedBossSet)
  const expectedBossIds = [...PRESET_SCRIPTED_BOSS_CLASSES_BY_ACT[actScope]].sort((a, b) => a - b)
  if (
    presetBossIds.length !== expectedBossIds.length ||
    presetBossIds.some((id, idx) => id !== expectedBossIds[idx])
  ) {
    throw new Error(
      `Preset/scripted boss mismatch for Act scope "${String(actScope)}": MPQ derived [${presetBossIds.join(',')}] vs expected [${expectedBossIds.join(',')}]`,
    )
  }

  const presetBossClasses: MonsterClassRecord[] = presetBossIds.map((hcIdx) => {
    const base = parsed.monsterByHcIdx.get(hcIdx)
    if (!base) {
      throw new Error(
        `Missing MonStats record for Act scope "${String(actScope)}" preset boss hcIdx=${String(hcIdx)}`,
      )
    }
    return { ...base, source: 'preset-boss' }
  })

  const allHostileMonsterIds = sortNumsAsc(new Set([...levelsTxtMonsterIds, ...presetBossIds]))
  const allHostileMonsterClasses: MonsterClassRecord[] = [
    ...levelsTxtMonsterClasses,
    ...presetBossClasses,
  ].sort((a, b) => a.hcIdx - b.hcIdx)

  const waypointAreaIds = WAYPOINT_AREA_IDS_113C.filter((areaId) => levelById.has(areaId))
  const questWordMap = ALL_QUEST_WORD_MAP.filter((q) => q.actScope === actScope)

  return {
    actScope,
    difficulty,
    mpqDir: parsed.mpqDir,
    levelRange,
    levels,
    levelById,
    levelIds,
    waypointAreaIds,
    levelsTxtMonIds,
    levelsTxtUmonIds,
    levelsTxtMonOnlyIds,
    levelsTxtUmonOnlyIds,
    levelsTxtMonsterClasses,
    levelsTxtMonsterIds,
    presetBossClasses,
    presetBossIds,
    allHostileMonsterClasses,
    allHostileMonsterIds,
    superUniques,
    townNpcClassIds: parsed.townNpcClassIds,
    townNpcClassIdSet: parsed.townNpcClassIdSet,
    monsterByHcIdx: parsed.monsterByHcIdx,
    globalMonStatsSummary: parsed.globalMonStatsSummary,
    globalEnabledNonNpcMonsterIdSet: parsed.globalEnabledNonNpcMonsterIdSet,
    skillsSummary: parsed.skillsSummary,
    skillById: parsed.skillById,
    validSkillIdSet: parsed.validSkillIdSet,
    questWordMap,
  }
}

/**
 * Deterministically extracts all Normal-difficulty levels, monster pools, preset/scripted bosses,
 * waypoints, town NPC exclusions, global MonStats denominators, and Skills.txt denominators for a
 * single Act scope (`1 | 2 | 3 | 4 | 5 | 'cow'`) directly from the live 1.13c MPQ archives.
 */
export function extractActCatalogData(
  actScope: ActScope,
  difficulty: 0 = 0,
  mpqDir = DEFAULT_NODE_MPQ_DIR,
): ActCatalogData {
  if (difficulty !== 0) {
    throw new Error(`Only Normal difficulty (0) is supported, got ${String(difficulty)}`)
  }
  const parsed = parseSharedMpqTables(mpqDir)
  return buildActCatalogDataFromParsed(parsed, actScope, difficulty)
}

/**
 * Deterministically extracts all 6 Normal-difficulty Act scopes (`1..5` + `'cow'`) in a single
 * shared MPQ parse pass, producing exact global Normal denominators (`132` levels, `244` Normal
 * `Levels.txt` non-NPC monsters, `23` per-Act preset/scripted boss slots, `39` waypoints).
 */
export function extractAllNormalCatalogData(mpqDir = DEFAULT_NODE_MPQ_DIR): NormalWorldCatalogData {
  const parsed = parseSharedMpqTables(mpqDir)

  const byScope = {
    1: buildActCatalogDataFromParsed(parsed, 1, 0),
    2: buildActCatalogDataFromParsed(parsed, 2, 0),
    3: buildActCatalogDataFromParsed(parsed, 3, 0),
    4: buildActCatalogDataFromParsed(parsed, 4, 0),
    5: buildActCatalogDataFromParsed(parsed, 5, 0),
    cow: buildActCatalogDataFromParsed(parsed, 'cow', 0),
  } as const satisfies Record<ActScope, ActCatalogData>

  const allNormalLevels: LevelPoolRecord[] = []
  const levelById = new Map<number, LevelPoolRecord>()
  const globalLevelsTxtSet = new Set<number>()
  const globalPresetBossUniqueSet = new Set<number>()
  let globalPresetBossSlotsCount = 0

  for (const scope of ALL_ACT_SCOPES) {
    const data = byScope[scope]
    for (const lvl of data.levels) {
      allNormalLevels.push(lvl)
      levelById.set(lvl.id, lvl)
    }
    for (const hcIdx of data.levelsTxtMonsterIds) {
      globalLevelsTxtSet.add(hcIdx)
    }
    globalPresetBossSlotsCount += data.presetBossIds.length
    for (const bossId of data.presetBossIds) {
      globalPresetBossUniqueSet.add(bossId)
    }
  }

  allNormalLevels.sort((a, b) => a.id - b.id)
  const allNormalLevelIds = allNormalLevels.map((lvl) => lvl.id)
  const globalNormalLevelsTxtMonsterIds = sortNumsAsc(globalLevelsTxtSet)
  const globalNormalLevelsTxtMonsterClasses: MonsterClassRecord[] =
    globalNormalLevelsTxtMonsterIds.map((hcIdx) => {
      const base = parsed.monsterByHcIdx.get(hcIdx)
      if (!base) {
        throw new Error(`Missing MonStats record for Normal Levels.txt hcIdx=${String(hcIdx)}`)
      }
      return { ...base, source: 'levels-both' }
    })

  const globalPresetBossUniqueIds = sortNumsAsc(globalPresetBossUniqueSet)
  const globalPresetBossOutsideLevelsTxtIds = globalPresetBossUniqueIds.filter(
    (id) => !globalLevelsTxtSet.has(id),
  )
  const globalAllNormalHostileMonsterIds = sortNumsAsc(
    new Set([...globalNormalLevelsTxtMonsterIds, ...globalPresetBossUniqueIds]),
  )

  return {
    difficulty: 0,
    mpqDir: parsed.mpqDir,
    byScope,
    allNormalLevels,
    allNormalLevelIds,
    levelById,
    excludedHellOnlyLevelIds: EXCLUDED_HELL_ONLY_LEVEL_IDS,
    waypointAreaIds: [...WAYPOINT_AREA_IDS_113C],
    globalNormalLevelsTxtMonsterIds,
    globalNormalLevelsTxtMonsterClasses,
    globalPresetBossSlotsCount,
    globalPresetBossUniqueIds,
    globalPresetBossOutsideLevelsTxtIds,
    globalAllNormalHostileMonsterIds,
    townNpcClassIds: parsed.townNpcClassIds,
    townNpcClassIdSet: parsed.townNpcClassIdSet,
    monsterByHcIdx: parsed.monsterByHcIdx,
    globalMonStatsSummary: parsed.globalMonStatsSummary,
    globalEnabledNonNpcMonsterIdSet: parsed.globalEnabledNonNpcMonsterIdSet,
    skillsSummary: parsed.skillsSummary,
    skillById: parsed.skillById,
    validSkillIdSet: parsed.validSkillIdSet,
    questWordMap: ALL_QUEST_WORD_MAP,
  }
}

/**
 * Deterministically extracts the Act 5 Nightmare & Hell guest monster pool directly from live
 * 1.13c MPQ `Levels.txt` (`L109..L132` `nmon1..10`) and `MonStats.txt` (`isSpawn`, `npc`,
 * `minion1`/`minion2`):
 * - Excludes `npc=1` and `isSpawn=0` (`L120` Ancients `[540, 541, 542]`).
 * - Verifies all 20 active random-population Act 5 NM/Hell levels (`L110..L119, L122..L131`) and
 *   all `143` spawnable `nmon1..10` classes (which include `[575:sk_archer6, 580:bighead6, 605:quillrat6]`).
 * - Derives all `7` guest-monster `minion1`/`minion2` classes outside BOTH Normal `L1..L132`
 *   `mon ∪ umon` AND Act 5 `nmon` (`[642, 643, 644, 671, 672, 699, 700]`).
 */
export function extractAct5GuestMonsterPool(
  mpqDir = DEFAULT_NODE_MPQ_DIR,
): Act5GuestMonsterPoolData {
  const parsed = parseSharedMpqTables(mpqDir)

  // Collect global Normal L1..L132 mon ∪ umon (non-NPC) to isolate NM/Hell-only guests & minions.
  const normalGlobalSet = new Set<number>()
  for (const row of parsed.levelsTable.rows) {
    const id = numberCell(row, 'Id', -1)
    if (id < 1 || id > 132) continue
    for (const hcIdx of readUniqueLevelColumnMonsters(row, 'mon', parsed.monByIdLower, id)) {
      normalGlobalSet.add(hcIdx)
    }
    for (const hcIdx of readUniqueLevelColumnMonsters(row, 'umon', parsed.monByIdLower, id)) {
      normalGlobalSet.add(hcIdx)
    }
  }

  const rawAct5NmonSet = new Set<number>()
  const spawnableAct5NmonSet = new Set<number>()
  const nonSpawnableAct5NmonSet = new Set<number>()
  const rawActiveLevels: {
    readonly id: number
    readonly name: string
    readonly act: number
    readonly waypoint: number | null
    readonly numMon: number
    readonly monDenNm: number
    readonly monDenHell: number
    readonly rangedSpawn: boolean
    readonly nmonClasses: readonly number[]
  }[] = []

  const [a5Min, a5Max] = ACT_NORMAL_LEVEL_RANGES[5]
  for (const row of parsed.levelsTable.rows) {
    const name = textCell(row, 'Name').trim()
    if (!name || name === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < a5Min || id > a5Max) continue
    const act = numberCell(row, 'Act', -1)
    if (act !== 4) {
      throw new Error(`Expected Act 5 level ${String(id)} (${name}) to have Act=4, got ${String(act)}`)
    }

    const rowNmon = readUniqueLevelColumnMonsters(row, 'nmon', parsed.monByIdLower, id)
    const spawnableRowNmon: number[] = []
    for (const hcIdx of rowNmon) {
      rawAct5NmonSet.add(hcIdx)
      const rec = parsed.monsterByHcIdx.get(hcIdx)
      if (!rec) {
        throw new Error(`Missing MonStats record for Act 5 nmon hcIdx=${String(hcIdx)}`)
      }
      if (rec.isSpawn) {
        spawnableAct5NmonSet.add(hcIdx)
        spawnableRowNmon.push(hcIdx)
      } else {
        nonSpawnableAct5NmonSet.add(hcIdx)
      }
    }

    const monDenNm = numberCell(row, 'MonDen(N)', 0)
    const monDenHell = numberCell(row, 'MonDen(H)', 0)
    const numMon = numberCell(row, 'NumMon', 0)
    if (spawnableRowNmon.length > 0 && monDenNm > 0 && monDenHell > 0 && numMon > 0) {
      const rawWp = numberCell(row, 'Waypoint', 255)
      rawActiveLevels.push({
        id,
        name,
        act,
        waypoint: rawWp === 255 ? null : rawWp,
        numMon,
        monDenNm,
        monDenHell,
        rangedSpawn: numberCell(row, 'rangedspawn', 0) !== 0,
        nmonClasses: sortNumsAsc(spawnableRowNmon),
      })
    }
  }

  rawActiveLevels.sort((a, b) => a.id - b.id)

  const rawAct5NmonIds = sortNumsAsc(rawAct5NmonSet)
  const nonSpawnableAct5NmonIds = sortNumsAsc(nonSpawnableAct5NmonSet)
  const spawnableAct5NmonIds = sortNumsAsc(spawnableAct5NmonSet)

  // Cross-check non-spawnable Ancients exclusion (`540..542`) and unlocked L110 classes (`575, 580, 605`).
  if (
    nonSpawnableAct5NmonIds.length !== ACT5_NON_SPAWNABLE_NMON_IDS.length ||
    nonSpawnableAct5NmonIds.some((id, idx) => id !== ACT5_NON_SPAWNABLE_NMON_IDS[idx])
  ) {
    throw new Error(
      `Act 5 non-spawnable nmon mismatch: MPQ [${nonSpawnableAct5NmonIds.join(',')}] vs expected [${ACT5_NON_SPAWNABLE_NMON_IDS.join(',')}]`,
    )
  }
  for (const unlockedId of ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS) {
    if (!spawnableAct5NmonSet.has(unlockedId)) {
      throw new Error(
        `Expected Normal-unspawnable Act 5 class ${String(unlockedId)} to appear in spawnable Act 5 NM/Hell nmon1..10`,
      )
    }
  }

  // Derive guest-monster minions (`MonStats.txt` `minion1`/`minion2`) outside Normal mon∪umon and Act 5 nmon.
  const guestMinionParents = new Map<number, Set<number>>()
  const guestMinionIdsByParentMut = new Map<number, Set<number>>()
  for (const parentHcIdx of spawnableAct5NmonIds) {
    const minionNames = parsed.monMinionNamesByHcIdx.get(parentHcIdx)
    if (!minionNames) continue
    for (const mn of minionNames) {
      const mRec = parsed.monByIdLower.get(mn.toLowerCase())
      if (!mRec || mRec.npc || !mRec.enabled || !mRec.isSpawn) continue
      if (normalGlobalSet.has(mRec.hcIdx) || spawnableAct5NmonSet.has(mRec.hcIdx)) continue
      let parents = guestMinionParents.get(mRec.hcIdx)
      if (!parents) {
        parents = new Set<number>()
        guestMinionParents.set(mRec.hcIdx, parents)
      }
      parents.add(parentHcIdx)
      let children = guestMinionIdsByParentMut.get(parentHcIdx)
      if (!children) {
        children = new Set<number>()
        guestMinionIdsByParentMut.set(parentHcIdx, children)
      }
      children.add(mRec.hcIdx)
    }
  }

  const guestMinionIds = sortNumsAsc(guestMinionParents.keys())
  if (
    guestMinionIds.length !== ACT5_GUEST_MINION_IDS.length ||
    guestMinionIds.some((id, idx) => id !== ACT5_GUEST_MINION_IDS[idx])
  ) {
    throw new Error(
      `Act 5 guest minion mismatch: MPQ derived [${guestMinionIds.join(',')}] vs expected [${ACT5_GUEST_MINION_IDS.join(',')}]`,
    )
  }

  const guestMinionIdsByParent = new Map<number, readonly number[]>(
    [...guestMinionIdsByParentMut.entries()]
      .sort(([a], [b]) => a - b)
      .map(([parentId, set]) => [parentId, sortNumsAsc(set)]),
  )

  const activeLevels: Act5GuestLevelPoolRecord[] = []
  const levelById = new Map<number, Act5GuestLevelPoolRecord>()
  const minionLevels = new Map<number, Set<number>>()
  for (const rawLvl of rawActiveLevels) {
    const lvlMinions = new Set<number>()
    for (const parentId of rawLvl.nmonClasses) {
      const children = guestMinionIdsByParent.get(parentId)
      if (!children) continue
      for (const mid of children) {
        lvlMinions.add(mid)
        let lvls = minionLevels.get(mid)
        if (!lvls) {
          lvls = new Set<number>()
          minionLevels.set(mid, lvls)
        }
        lvls.add(rawLvl.id)
      }
    }
    const guestMinionClasses = sortNumsAsc(lvlMinions)
    const rec: Act5GuestLevelPoolRecord = {
      ...rawLvl,
      guestMinionClasses,
      allGuestClasses: sortNumsAsc(new Set([...rawLvl.nmonClasses, ...guestMinionClasses])),
    }
    activeLevels.push(rec)
    levelById.set(rec.id, rec)
  }

  const guestMinions: Act5GuestMinionRecord[] = guestMinionIds.map((hcIdx) => {
    const rec = parsed.monsterByHcIdx.get(hcIdx)
    if (!rec) {
      throw new Error(`Missing MonStats record for guest minion hcIdx=${String(hcIdx)}`)
    }
    return {
      hcIdx,
      id: rec.id,
      parentHcIdxIds: sortNumsAsc(guestMinionParents.get(hcIdx) ?? []),
      parentLevelIds: sortNumsAsc(minionLevels.get(hcIdx) ?? []),
    }
  })

  const nmonOnlyOutsideNormalIds = spawnableAct5NmonIds.filter((id) => !normalGlobalSet.has(id))
  const allRequiredGuestMonsterIds = sortNumsAsc(
    new Set([
      ...spawnableAct5NmonIds,
      ...ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS,
      ...guestMinionIds,
    ]),
  )
  const waypointAreaIds = WAYPOINT_AREA_IDS_113C.filter((areaId) => areaId >= a5Min && areaId <= a5Max)

  return {
    actScope: 5,
    difficulties: [1, 2],
    mpqDir: parsed.mpqDir,
    activeLevels,
    activeLevelIds: activeLevels.map((l) => l.id),
    levelById,
    waypointAreaIds,
    rawAct5NmonIds,
    nonSpawnableAct5NmonIds,
    spawnableAct5NmonIds,
    nmonOnlyOutsideNormalIds,
    normalUnspawnableUnlockedIds: [...ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS],
    guestMinionIds,
    guestMinions,
    guestMinionIdsByParent,
    allRequiredGuestMonsterIds,
    allRequiredGuestMonsterIdSet: new Set(allRequiredGuestMonsterIds),
    townNpcClassIds: parsed.townNpcClassIds,
    townNpcClassIdSet: parsed.townNpcClassIdSet,
    monsterByHcIdx: parsed.monsterByHcIdx,
    validSkillIdSet: parsed.validSkillIdSet,
  }
}

export function getMonsterPoolForLevel(
  data: ActCatalogData | NormalWorldCatalogData,
  levelId: number,
): readonly number[] {
  const rec = data.levelById.get(levelId)
  if (!rec) {
    throw new Error(`Level ${String(levelId)} is outside extracted catalog scope`)
  }
  return rec.allClasses
}

export function formatNormalWorldCatalogSummary(world: NormalWorldCatalogData): string {
  const lines: string[] = []
  lines.push('=== 1.13c Normal World Catalog Denominators (MPQ Ground Truth) ===')
  lines.push(
    `Playable Normal Levels: ${String(world.allNormalLevelIds.length)} (L1..L132; excluded Hell-only [${world.excludedHellOnlyLevelIds.join(', ')}])`,
  )
  lines.push(
    `Global Normal Levels.txt Non-NPC Union: ${String(world.globalNormalLevelsTxtMonsterIds.length)} | Per-Act Preset/Scripted Boss Slots: ${String(world.globalPresetBossSlotsCount)} (${String(world.globalPresetBossOutsideLevelsTxtIds.length)} outside L1..L132 Levels.txt)`,
  )
  lines.push(
    `Global MonStats.txt: ${String(world.globalMonStatsSummary.enabledNonNpcRows)} enabled non-NPC (${String(world.globalMonStatsSummary.enabledRows)} enabled - ${String(world.globalMonStatsSummary.npcRows)} NPCs)`,
  )
  lines.push(
    `Skills.txt: ${String(world.skillsSummary.classicPlayerSkills)} classic / ${String(world.skillsSummary.allPlayerSkills)} LoD / ${String(world.skillsSummary.totalRows)} total`,
  )
  lines.push('')
  for (const scope of ALL_ACT_SCOPES) {
    const d = world.byScope[scope]
    const label = scope === 'cow' ? 'Cow  ' : `Act ${String(scope)}`
    lines.push(
      `  ${label}: levels=${String(d.levels.length).padStart(2, ' ')} (L${String(d.levelRange[0])}..L${String(d.levelRange[1])}) | WPs=${String(d.waypointAreaIds.length)} | Levels.txt=${String(d.levelsTxtMonsterIds.length).padStart(2, ' ')} (mon=${String(d.levelsTxtMonIds.length)}, umon=${String(d.levelsTxtUmonIds.length)}) | bosses=${String(d.presetBossIds.length)} [${d.presetBossIds.join(',')}]`,
    )
  }
  return lines.join('\n')
}

function parseScopeArg(raw: string): ActScope | 'all' {
  if (raw === 'all' || raw === 'cow') return raw
  const n = Number.parseInt(raw, 10)
  if (/^[1-5]$/.test(raw) && (n === 1 || n === 2 || n === 3 || n === 4 || n === 5)) {
    return n
  }
  throw new Error(`Invalid --scope ${JSON.stringify(raw)} (expected 1|2|3|4|5|cow|all)`)
}

function main(): void {
  const args = process.argv.slice(2)
  let asJson = false
  let scopeArg: ActScope | 'all' = 'all'
  let mpqDir = DEFAULT_NODE_MPQ_DIR
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json') {
      asJson = true
    } else if (arg === '--scope') {
      const next = args[++i]
      if (!next) throw new Error('--scope requires a value (1|2|3|4|5|cow|all)')
      scopeArg = parseScopeArg(next)
    } else if (arg === '--mpq-dir') {
      const next = args[++i]
      if (!next) throw new Error('--mpq-dir requires a directory path')
      mpqDir = next
    } else {
      throw new Error(`Unknown CLI flag: ${String(arg)}`)
    }
  }

  if (scopeArg === 'all') {
    const world = extractAllNormalCatalogData(mpqDir)
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            allNormalLevelCount: world.allNormalLevelIds.length,
            excludedHellOnlyLevelIds: world.excludedHellOnlyLevelIds,
            globalNormalLevelsTxtMonsterCount: world.globalNormalLevelsTxtMonsterIds.length,
            globalPresetBossSlotsCount: world.globalPresetBossSlotsCount,
            globalPresetBossOutsideLevelsTxtIds: world.globalPresetBossOutsideLevelsTxtIds,
            globalMonStatsSummary: world.globalMonStatsSummary,
            skillsSummary: world.skillsSummary,
            byScope: Object.fromEntries(
              ALL_ACT_SCOPES.map((s) => [
                String(s),
                {
                  levelRange: world.byScope[s].levelRange,
                  levelCount: world.byScope[s].levels.length,
                  waypointAreaIds: world.byScope[s].waypointAreaIds,
                  levelsTxtMonsterCount: world.byScope[s].levelsTxtMonsterIds.length,
                  levelsTxtMonsterIds: world.byScope[s].levelsTxtMonsterIds,
                  presetBossIds: world.byScope[s].presetBossIds,
                },
              ]),
            ),
          },
          null,
          2,
        ),
      )
    } else {
      console.log(formatNormalWorldCatalogSummary(world))
    }
    return
  }

  const data = extractActCatalogData(scopeArg, 0, mpqDir)
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          actScope: data.actScope,
          levelRange: data.levelRange,
          levelsCount: data.levels.length,
          levelIds: data.levelIds,
          waypointAreaIds: data.waypointAreaIds,
          levelsTxtMonsterCount: data.levelsTxtMonsterIds.length,
          levelsTxtMonIds: data.levelsTxtMonIds,
          levelsTxtUmonIds: data.levelsTxtUmonIds,
          levelsTxtMonsterIds: data.levelsTxtMonsterIds,
          presetBossIds: data.presetBossIds,
          allHostileMonsterIds: data.allHostileMonsterIds,
          superUniques: data.superUniques,
          levels: data.levels,
        },
        null,
        2,
      ),
    )
  } else {
    console.log(
      `Act ${String(data.actScope)} Normal: ${String(data.levels.length)} levels (L${String(data.levelRange[0])}..L${String(data.levelRange[1])}), ${String(data.levelsTxtMonsterIds.length)} Levels.txt monsters, ${String(data.presetBossIds.length)} preset/scripted bosses [${data.presetBossIds.join(', ')}]`,
    )
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  main()
}
