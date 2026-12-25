/**
 * Canonical 1.13c skill/state/missile tables, types, and pure helpers for ClientWorld (`src/client/world/world-skill-state-tables.ts`).
 */

import {
  unitTypeFromId,
  type ItemData,
  type Pt,
  type RunewordTableRecord113c,
  type UnitRef,
  type UnitType,
  type UnitTypeName,
} from '../../netproto/index.ts'
import { PALADIN_AURA_STATE_BY_SKILL_ID } from '../../common/skills/paladin-auras.ts'
import { missileCltColsByName113c } from '../../common/skills/missile-clt-cols-113c.ts'
import { getSkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import {
  MONSTER_MODE_MISSILES_113C,
  MONSTER_MODE_MISSILES_BY_ID_113C,
  getMonsterModeMissile113c,
  getMonsterModeMissileById113c,
  type MonsterModeMissiles113c,
} from '../../common/units/monster-mode-missiles-113c.ts'
import type { D2Seed } from '../../common/drlg/light-grid.ts'
import type { ClientUnit, ClientUnitOverlay, QueuedUnitPacket113c } from './client-unit.ts'
import type { ClientInventoryManager } from './inventory.ts'

export {
  MONSTER_MODE_MISSILES_113C,
  MONSTER_MODE_MISSILES_BY_ID_113C,
  getMonsterModeMissile113c,
  getMonsterModeMissileById113c,
  type MonsterModeMissiles113c,
}

export interface PartyMemberState {
  readonly unitId: number
  charName?: string | undefined
  charClass?: number | undefined
  charLevel?: number | undefined
  partyId?: number | undefined
  relation?: number | undefined
  lifePct?: number | undefined
  /** S2C 0x65 signed kill count (roster+0x18, D2Client.dll 0x6fb5d890). */
  killCount?: number | undefined
  /** S2C 0x5B roster display name (`"%s {%s}"` with the first trailing string, D2Client.dll 0x6fb4d37c). */
  displayName?: string | undefined
  nameSuffix?: string | undefined
  /** Second trailing NUL-terminated string from S2C 0x5B (`roster+0x4A`, `D2Client.dll 0x6fb5d90f -> 0x6fb4d36b`). */
  nameSuffix2?: string | undefined
  rosterWord44?: number | undefined
  areaId?: number | undefined
  levelId?: number | undefined
  at?: Pt | undefined
  x?: number | undefined
  y?: number | undefined
  /** 0 = unpartied, 1 = in-party, 2 = invited-by-me, 3 = invited-me */
  partyState?: number | undefined
  hostile?: boolean | undefined
  lootPermit?: boolean | undefined
  /** 1.13c Party Screen Mute / Hear-You (relation bit `0x02`, wire button `2`, `D2Client.dll 0x6FB4DF30`). */
  muted?: boolean | undefined
  /** 1.13c Party Screen Squelch: drops 0x26 normal chat (0x01), overhead speech (0x05), and whispers (0x02). */
  squelched?: boolean | undefined
  /** 1.13c Party Screen Ignore Whispers: drops 0x26 incoming whispers (0x02). */
  ignored?: boolean | undefined
  /** Local portal object GUID (`roster+0x3C`, `S2C 0x82`, `D2Client.dll 0x6fb5d20f`). */
  portalLocalId?: number | undefined
  /** Remote portal object GUID (`roster+0x40`, `S2C 0x82`, `D2Client.dll 0x6fb5d212`). */
  portalRemoteId?: number | undefined
  /** Linked player corpse GUIDs (`roster+0x38`, dedup+prepend on `S2C 0x8E` assign `0x6fb4d760`, unlink on unassign `0x6fb4d700`). */
  corpseIds?: number[] | undefined
}

export interface TradeSessionState {
  active: boolean
  lastAction: number
  /** `D2Client.dll [0x6fbcc2cc]` trade state machine (`0` idle, `1` wait, `2` request, `3` open, `4` selfAccept, `5` partnerAccept, `6` bothAccept, `7` cancelling). */
  tradeState?: number | undefined
  /** `D2Client.dll [0x6fbaaddc]` (`UI 0x17` trade UI flag; open during wait/request modals and active trade). */
  panelOpen?: boolean | undefined
  /** Last `0x6fb09740(bCompleted)` close arg (`0` cancelled/declined via `0x02`/`0x0C`, `1` completed via `0x0D`). */
  lastCloseResult?: 0 | 1 | null | undefined
  pendingModal?: 'wait' | 'request' | null | undefined
  partnerId?: number | undefined
  partnerName?: string | undefined
  /** `D2Client.dll [0x6FBC77F8]`: cancel-pending flag while `tradeState === 7` awaits S2C `0x77 0x0C`. */
  cancelPending?: boolean | undefined
  /** `D2Client.dll [0x6FBC77F4]`: monotonic `GetTickCount()` timestamp when `tradeState === 7` started (`0x7530` = 30s timeout in `0x6FB09830`). */
  cancelStartedAtMs?: number | undefined
  partnerGold: number
  selfGold: number
  selfAccepted: boolean
  partnerAccepted: boolean
  acceptDisabled: boolean
}

/** 1.13c `S2C 0x27` `unitType===2 && slot[0].menu===3` standalone banner (`D2Client.dll 0x6fb2c8f0`, `[0x6fbc3a60]`). */
export interface StandaloneObjectBannerState {
  readonly seq: number
  readonly stringId: number
  readonly text: string
  readonly textEn: string
  readonly textZh: string
}

/** 1.13c `S2C 0x27` `unitType===2 && slot[0].menu!==3` object speech scroll (`D2Client.dll 0x6fb2d200`, `[0x6fbc3ac6]`/`[0x6fbc3af4]`). */
export interface ObjectSpeechDialogState {
  readonly seq: number
  readonly unitId: number
  readonly objectClassId: number
  readonly stringId: number
  readonly menu: number
  readonly text: string
  readonly textEn: string
  readonly textZh: string
}

export interface MercHireEntry {
  readonly nameId: number
  readonly seed: number
}

/**
 * 1.13c `D2Client.dll` dead-hireling name-id sentinel. S2C 0x9B (`0x6fb5e1e0 -> 0x6fafa350`) stores the
 * name id at `word [0x6fba23e8]` (reset to `0xFFFF` at `0x6faf6a20`); `0xFFFF` means "no dead hireling".
 */
export const DEAD_MERC_NAME_ID_NONE = 0xffff

export interface MercenaryState {
  mercId: number
  ownerId: number
  classId: number
  nameId?: number | undefined
  seed?: number | undefined
  name?: string | undefined
  nameZh?: string | undefined
  exp?: number | undefined
  lifePct: number
  lifePctScale?: 100 | 128 | undefined
  /** Last area ID written by S2C 0x7F (`DWORD [pet+0x10]`, `D2Client.dll 0x6fad1972`). */
  areaId?: number | undefined
  isDead: boolean
  reviveCost: number
  deadNameId?: number | undefined
  reviveNameId?: number | undefined
  readonly stats: Map<number, number>
  readonly hireList: readonly MercHireEntry[]
}

export interface RosterPetState {
  readonly unitId: number
  readonly ownerId: number
  readonly petType: number
  readonly classId: number
  /** Level / area ID (`DWORD [pet+0x10]`, updated by S2C 0x7F `D2Client.dll 0x6fad1972`). */
  areaId?: number | undefined
  lifePct: number
  lifePctScale?: 100 | 128 | undefined
  isDead: boolean
  /** Generic pet args copied by S2C 0x81 (`D2Client.dll 0x6fad1dc2..0x6fad1dd0`: +0x24=seed, +0x28=nameDword, +0x2C=0). */
  arg0?: number | undefined
  arg1?: number | undefined
  arg2?: number | undefined
  /** Resolved hireling metadata when `petType === 7` (populated for both local and remote owners). */
  nameId?: number | undefined
  name?: string | undefined
  nameZh?: string | undefined
}

/** 1.13c client act environment parameters set by `D2Common.#10358` (`S2C 0x53` and `S2C 0x5A` event `0x12`). */
export interface WorldEnvironmentState {
  readonly cycleIndex: number
  readonly ticks: number
  readonly eclipse: boolean
}

/** 1.13c `S2C 0xB3 SaveChunk` reassembly state (`D2Client.dll 0x6fb5cd70`, `[0x6fbcbbcc]` / `[0x6fbcbbd0]`). */
export interface SaveChunkReassemblyState {
  readonly inProgress: boolean
  readonly offset: number
  readonly totalSize: number
  readonly completedSeq: number
  readonly lastCompletedSize: number
  readonly lastCompletedValidD2s: boolean
}

export interface ChatLogEntry {
  readonly id?: number | undefined
  readonly kind: 'say' | 'whisper' | 'overhead' | 'system' | 'event'
  /** Protocol origin: Battle.net BNCS (`SID_CHATEVENT 0x0F` / lobby send) vs in-game D2GS (`0x26` / `0x5A`). */
  readonly source?: 'bncs' | 'd2gs' | undefined
  readonly from?: string | undefined
  readonly unit?: UnitRef | undefined
  readonly text: string
  readonly rawText?: string | undefined
  readonly formattedEn?: string | undefined
  readonly formattedZh?: string | undefined
  readonly color?: number | undefined
  readonly eventType?: number | undefined
  readonly subType?: number | undefined
  readonly arg?: number | undefined
  /** Active Battle.net channel name from `SID_CHATEVENT EID_CHANNEL (0x07)`. */
  readonly channelName?: string | undefined
  readonly createdAtMs?: number | undefined
  readonly expireAtMs?: number | undefined
  elapsedMs?: number | undefined
}

/** 1.13c D2Client UpdateScreenShake (0x6fb3afd0) state. */
export interface ScreenShakeState {
  readonly active: boolean
  readonly startMs: number
  readonly rampUpMs: number
  readonly sustainMs: number
  readonly rampDownMs: number
  readonly amplitude: number
  readonly offsetX: number
  readonly offsetY: number
}

export interface PortalState {
  readonly localId: number
  readonly remoteId?: number | undefined
  readonly ownerName?: string | undefined
  readonly ownerId?: number | undefined
  /** Destination level ID (set by `S2C 0x60 TownPortalState`; `undefined` if only `S2C 0x82` received). */
  readonly areaId?: number | undefined
  /** Accumulated portal flags (`S2C 0x60` bitwise-ORs `0x01 | 0x02`). */
  readonly flags?: number | undefined
}

export type NpcInteractionWindow =
  | 'none'
  | 'trade'
  | 'gamble'
  | 'hire'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'
  | 'orifice'

/**
 * Local NPC/stash interaction state. D2Client tracks this itself: the server never
 * reports "window closed" (no RemoveFromShop after 0x30, no reply to 0x4F 0x12;
 * captures 05 and 08). Stash opening is server-driven (0x77 action 0x10, capture 08).
 */
export interface NpcInteractionState {
  /** NPC unit id from the last `NpcInit` (0x2F); `null` after `NpcCancel` (0x30). */
  readonly npcId: number | null
  /** NPC unit id from the last `S2C 0x27 NPCInfo` packet. */
  readonly infoNpcId?: number | null | undefined
  /** Unit type from the last `S2C 0x27 NPCInfo` (`1` = NPC/Monster, `2` = Object). */
  readonly unitType?: number | undefined
  /** Store window opened by 0x38 action 1 (`trade`) or 2 (`gamble`) or quest rewards. */
  readonly window: 'none' | 'trade' | 'gamble' | 'imbue' | 'add_sockets' | 'personalize' | 'orifice'
  /** Extended window kind including `hire` and quest reward windows (`imbue`, `add_sockets`, `personalize`, `orifice`). */
  readonly activeWindow?: NpcInteractionWindow | undefined
  /** Set by S2C 0x77 action 0x10, cleared when the client sends 0x4F button 0x12. */
  readonly stashOpen: boolean
  /** Set by S2C 0x77 action 0x15 (UPDATEUI_OPENCUBE, D2Client.dll 0x6fb48070), cleared when the client sends 0x4F button 0x17. */
  readonly cubeOpen?: boolean | undefined
  /** Last raw payload from S2C 0x27 (`NPCInfo`). */
  readonly npcInfoRaw?: Uint8Array | undefined
  /** Last raw payload from S2C 0x91 (`NPCGetShow`). */
  readonly npcTalkRaw?: Uint8Array | undefined
  /** Parsed D2MessageStrc[8] entries from S2C 0x27 where stringId > 0. */
  readonly messages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
  /** All 8 raw parsed D2MessageStrc entries from S2C 0x27. */
  readonly allMessages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
  /**
   * True when the target unit carried the S2C 0x8A `wantsInteract` (overhead `!`) flag at the
   * moment the client sent `NpcInit` (0x2F) — captured before the optimistic local clear.
   * One-shot: consumed by the HUD via `consumeNpcInitWantsInteract()`.
   */
  readonly hadWantsInteract?: boolean | undefined
}

/** One S2C 0x2A NPCTransaction, numbered so the HUD can react to each reply once. */
export interface NpcTransactionRecord {
  readonly seq: number
  readonly result: number
  readonly flag: number
  readonly itemId: number
  readonly gold: number
}

/** S2C 0x77 ButtonActions action that opens the stash panel (capture 08; D2Client jump table 0x6fb0a520[0x10]). */
export const BUTTON_ACTION_OPEN_STASH = 0x10
/** S2C 0x77 ButtonActions action that closes the stash panel (D2Client jump table 0x6fb0a520[0x11] -> 0x6fb09ed0). */
export const BUTTON_ACTION_CLOSE_STASH = 0x11
/** S2C 0x77 ButtonActions action that opens the Horadric Cube panel (D2Constants.h UPDATEUI_OPENCUBE = 21; D2Client jump table 0x6fb0a520[0x15] -> 0x6fb48070). */
export const BUTTON_ACTION_OPEN_CUBE = 0x15

/**
 * Exact 16 `Levels.txt` levels with `Portal = 1` in v1.13c (`D2Common.#10805` `0x6fd8bc40`,
 * `DUNGEON_GetPortalLevelBit`): bit `1 << index` is stored in `pPlayerData+0x2C` (`S2C 0x5F`).
 */
export const PORTAL_LEVEL_IDS_113C: readonly number[] = Object.freeze([
  1, 3, 5, 7, 27, 29, 33, 36, 40, 43, 45, 46, 53, 54, 74, 134,
])

/**
 * Maps a v1.13c level ID to its `pPlayerData+0x2C` portal bit (`D2Common.#10805` `0x6fd8bc40`).
 * Returns `0` for levels without `Portal = 1`.
 */
export function getPortalLevelBit113c(levelId: number): number {
  const idx = PORTAL_LEVEL_IDS_113C.indexOf(levelId)
  return idx >= 0 ? (1 << idx) >>> 0 : 0
}

/**
 * Act-unload watchdog threshold in ms (`0x2BF20` = 180,000 ms, `D2Client.dll 0x6faf361d..0x6faf3633`),
 * compared against the `GetTickCount()` stamp recorded by `S2C 0x05 UnloadDone` (`0x6fb5cb9d` -> `[0x6fbc9884]`).
 */
export const ACT_UNLOAD_TIMEOUT_MS_113C = 0x2bf20

/** Largest 1.13c stat id: stat ids are 9 bits wide in the stat bitstream (ItemStatCost.txt). */
export const MAX_D2_STAT_ID = 0x1ff

/** 1.13c crossbow item codes (normal, exceptional, elite). */
export const CROSSBOW_ITEM_CODES = new Set([
  'lxb', 'mxb', 'hxb', 'rxb',
  '8lx', '8mx', '8hx', '8rx',
  '6lx', '6mx', '6hx', '6rx',
])

/**
 * Single-bolt linear projectile skills (1.13c Skills.txt cltmissile / cltmissilea).
 * Includes all Skills.txt rows with `cltdofunc === 0` and non-empty `cltmissile` (player and monster skills, Issue #1163),
 * plus single-bolt `cltmissilea` projectile skills.
 * Skills 2/4 (Throw / Left Hand Throw) are intentionally absent: their Skills.txt
 * missile columns are empty (srvdofunc 3/5) and the missile is picked from the
 * equipped throwing weapon — see `resolveThrowMissileKeyForCaster`.
 */
export const LINEAR_SKILL_MISSILES: Readonly<Record<number, { key: string; pierce?: boolean }>> =
  Object.freeze({
    6: { key: 'magicarrow' },
    7: { key: 'firearrow' },
    11: { key: 'coldarrow' },
    15: { key: 'poisonjav' },
    16: { key: 'explodingarrow' },
    20: { key: 'lightningjavelin' },
    21: { key: 'icearrow' },
    22: { key: 'guidedarrow' },
    25: { key: 'plaguejavelin' },
    27: { key: 'immolationarrow' },
    31: { key: 'freezingarrow' },
    35: { key: 'lightningfury' },
    36: { key: 'firebolt' },
    39: { key: 'icebolt' },
    45: { key: 'iceblast' },
    47: { key: 'fireball' },
    49: { key: 'lightningbolt', pierce: true },
    53: { key: 'chainlightning' },
    55: { key: 'glacialspike' },
    84: { key: 'bonespear', pierce: true },
    93: { key: 'bonespirit' },
    101: { key: 'holybolt' },
    // 1.13c Skills.txt monster default client missile rows (cltdofunc=0, non-empty cltmissile, Issue #1163):
    157: { key: 'unholybolt1' }, // UnHolyBolt
    160: { key: 'shafire1' }, // ShamanFire
    169: { key: 'vampirefireball' }, // VampireFireball
    185: { key: 'monsterlight' }, // PrimeLightning
    187: { key: 'blaze' }, // PrimeBlaze
    189: { key: 'monglacialspike' }, // PrimeSpike
    200: { key: 'trap poison ball left' }, // PoisonBallTrap
    201: { key: 'andypoisonbolt' }, // AndyPoisonBolt
    207: { key: 'trap cursed skull right' }, // CursedBallTrapRight
    208: { key: 'trap cursed skull left' }, // CursedBallTrapLeft
    211: { key: 'monbonespirit' }, // MonBoneSpirit (CltDoFunc 18, Missiles.txt #329, Issue #1192)
    286: { key: 'baal spawn monsters' }, // Baal Monster Spawn
    291: { key: 'healing vortex' }, // Healing Vortex
    299: { key: 'impmiss21' }, // Imp Fire Missile
    313: { key: 'sentrylightningbolt', pierce: true }, // sentry lightning
    324: { key: 'sentrylightningbolt2', pierce: true }, // death sentry ltng
    332: { key: 'monsterlight' }, // ZakarumLightning
    333: { key: 'firehead' }, // VampireMissile
    334: { key: 'mephisto' }, // MephistoMissile
    337: { key: 'hydra' }, // HydraMissile
    339: { key: 'cr_arrow6' }, // MonBow
    340: { key: 'firearrow' }, // MonFireArrow
    341: { key: 'coldarrow' }, // MonColdArrow
    342: { key: 'explodingarrow' }, // MonExplodingArrow
    343: { key: 'freezingarrow' }, // MonFreezingArrow
    345: { key: 'succubusmiss' }, // SuccubusBolt
    348: { key: 'glacialspike' }, // ShamanIce
    354: { key: 'unholybolt1' }, // UnHolyBoltEx
    355: { key: 'shafire1' }, // ShamanFireEx
    356: { key: 'impmiss21' }, // Imp Fire Missile Ex
  })

/**
 * 1.13c Skills.txt weapon-dependent client missiles (`cltmissilea` bow / `cltmissileb` crossbow, Issue #1120).
 */
export const SKILL_CLT_MISSILE_AB_113C: Readonly<
  Record<number, { readonly cltMissileA: string; readonly cltMissileB: string }>
> = Object.freeze({
  12: { cltMissileA: 'multipleshotarrow', cltMissileB: 'multipleshotbolt' }, // Multiple Shot
  26: { cltMissileA: 'multipleshotarrow', cltMissileB: 'multipleshotbolt' }, // Strafe
})

/**
 * 1.13c Skills.txt rows with `cltdofunc === 0` and non-empty `cltmissile` (compiled offset `+0xE8`).
 */
export const SKILL_DEFAULT_CLT_MISSILE_113C: Readonly<Record<number, string>> = Object.freeze({
  6: 'magicarrow',
  7: 'firearrow',
  11: 'coldarrow',
  15: 'poisonjav',
  16: 'explodingarrow',
  20: 'lightningjavelin',
  21: 'icearrow',
  25: 'plaguejavelin',
  27: 'immolationarrow',
  31: 'freezingarrow',
  35: 'lightningfury',
  36: 'firebolt',
  39: 'icebolt',
  45: 'iceblast',
  46: 'blaze',
  47: 'fireball',
  49: 'lightningbolt',
  55: 'glacialspike',
  84: 'bonespear',
  101: 'holybolt',
  157: 'unholybolt1',
  160: 'shafire1',
  169: 'vampirefireball',
  185: 'monsterlight',
  187: 'blaze',
  189: 'monglacialspike',
  200: 'trap poison ball left',
  201: 'andypoisonbolt',
  207: 'trap cursed skull right',
  208: 'trap cursed skull left',
  229: 'moltenboulderemerge',
  251: 'bomb in air',
  286: 'baal spawn monsters',
  291: 'healing vortex',
  299: 'impmiss21',
  313: 'sentrylightningbolt',
  324: 'sentrylightningbolt2',
  332: 'monsterlight',
  333: 'firehead',
  334: 'mephisto',
  337: 'hydra',
  339: 'cr_arrow6',
  340: 'firearrow',
  341: 'coldarrow',
  342: 'explodingarrow',
  343: 'freezingarrow',
  345: 'succubusmiss',
  348: 'glacialspike',
  354: 'unholybolt1',
  355: 'shafire1',
  356: 'impmiss21',
})

/** Necromancer curse target overlays (1.13c Skills.txt / Overlay.txt). */
export const CURSE_TARGET_OVERLAYS: Readonly<Record<number, string>> = Object.freeze({
  66: 'curseamplifydamage',
  71: 'cursedimvision',
  72: 'curseweaken',
  76: 'curseironmaiden',
  77: 'curseterror',
  81: 'curseconfuse',
  82: 'cursereversevampire',
  86: 'curseattract',
  87: 'cursedecrepify',
  91: 'curselowerresist',
})

/** Set of all 10 Necromancer curse target overlay tokens for mutual-exclusion cleanup. */
export const ALL_CURSE_TARGET_OVERLAY_SET: ReadonlySet<string> = new Set(
  Object.values(CURSE_TARGET_OVERLAYS),
)

/**
 * 1.13c `Skills.txt` `CltDo30` / `CltSt18` curse client missiles (`cltmissilea`, Issue #1166):
 * - Necromancer curses (#66..#91): #181..#190 (`curseamplifydamage`..`curselowerresist`)
 * - Monster curses (#212 MonCurseCast, #309 Defense Curse, #310 Blood Mana): #142 `curseeffectred`
 */
export const CURSE_CLT_MISSILE_A: Readonly<Record<number, string>> = Object.freeze({
  66: 'curseamplifydamage',
  71: 'cursedimvision',
  72: 'curseweaken',
  76: 'curseironmaiden',
  77: 'curseterror',
  81: 'curseconfuse',
  82: 'cursereversevampire',
  86: 'curseattract',
  87: 'cursedecrepify',
  91: 'curselowerresist',
  212: 'curseeffectred',
  309: 'curseeffectred',
  310: 'curseeffectred',
})

/**
 * Computes the authentic 1.13c Skills.txt aurarangecalc in subtiles for all CltDo30 curses (#66..#91, #212, #309, #310).
 */
export function getCurseRadiusSubtiles113c(skillId: number, slvl: number): number {
  const lvl = Math.max(1, slvl)
  switch (skillId) {
    case 66: // Amplify Damage: ln12 (par1=3, par2=1)
    case 212: // MonCurseCast: ln12 (par1=3, par2=1)
    case 309: // Defense Curse: ln12 (par1=3, par2=1)
    case 310: // Blood Mana: ln12 (par1=3, par2=1)
      return 3 + (lvl - 1)
    case 71: // Dim Vision: ln12 (par1=4, par2=1)
    case 82: // Life Tap: ln12 (par1=4, par2=1)
      return 4 + (lvl - 1)
    case 72: // Weaken: ln12 (par1=9, par2=1)
      return 9 + (lvl - 1)
    case 76: // Iron Maiden: fixed 7
      return 7
    case 77: // Terror: fixed 4
      return 4
    case 81: // Confuse: ln12 (par1=6, par2=1)
      return 6 + (lvl - 1)
    case 86: // Attract: 9 subtiles (6 yards) single-target search radius
      return 9
    case 87: // Decrepify: fixed 6
      return 6
    case 91: // Lower Resist: ln12 (par1=7, par2=1)
      return 7 + (lvl - 1)
    default:
      return 6
  }
}

/** Necromancer curse skill ID to 1.13c States.txt state ID mapping. */
export const CURSE_SKILL_STATES: Readonly<Record<number, number>> = Object.freeze({
  66: 9,  // Amplify Damage -> state 9 (curseamplifydamage)
  71: 23, // Dim Vision -> state 23 (cursedimvision)
  72: 19, // Weaken -> state 19 (curseweaken)
  76: 55, // Iron Maiden -> state 55 (curseironmaiden)
  77: 56, // Terror -> state 56 (curseterror)
  81: 59, // Confuse -> state 59 (curseconfuse)
  82: 58, // Life Tap -> state 58 (cursereversevampire)
  86: 57, // Attract -> state 57 (curseattract, cursetype 2)
  87: 60, // Decrepify -> state 60 (cursedecrepify)
  91: 61, // Lower Resist -> state 61 (curselowerresist)
})


/** All standard type-1 curse states in 1.13c States.txt (mutually exclusive). */
export const ALL_TYPE1_CURSE_STATES: readonly number[] = Object.freeze([
  9, 23, 19, 55, 56, 59, 58, 60, 61,
])

/** All 20 canonical Paladin aura skill ID to States.txt state ID mappings. */
export const PALADIN_AURA_SKILL_STATES: Readonly<Record<number, number>> = PALADIN_AURA_STATE_BY_SKILL_ID

export const ALL_PALADIN_AURA_STATES: readonly number[] = Object.freeze(
  Object.values(PALADIN_AURA_STATE_BY_SKILL_ID),
)

/** Canonical 1.13c self-buff skills that set an active state ID on the caster (States.txt). */
export const SELF_BUFF_SKILL_STATES: Readonly<Record<number, number>> = Object.freeze({
  40: 10, // Frozen Armor -> state 10 (FrozenArmor)
  46: 13, // Blaze -> Skills.txt aurastate=blaze -> state 13 (12 is inferno)
  50: 88, // Shiver Armor -> state 88 (ShiverArmor)
  57: 38, // Thunder Storm -> state 38 (Thunderstorm)
  58: 30, // Energy Shield -> state 30 (EnergyShield)
  60: 20, // Chilling Armor -> state 20 (ChillingArmor)
  68: 14, // Bone Armor -> state 14 (BoneArmor)
  ...PALADIN_AURA_STATE_BY_SKILL_ID,
  117: 101, // Holy Shield -> state 101 (holyshield, component resolver 0x6FB1E289 sh='hsh', Issue #1278)
  138: 26, // Shout -> state 26
  144: 15, // Concentrate -> state 15
  // Note: #147 Frenzy state 94 ('frenzy') is granted ONLY on server melee hit (S2C 0xA8), never in CltDo[39] (0x6FB76940).
  149: 32, // Battle Orders -> state 32
  // Note: #151 Whirlwind state 174 is active ONLY while Whirlwind castState is active (Issue #1272).
  152: 95, // Berserk -> state 95
  155: 51, // Battle Command -> state 51
  223: 139, // Werewolf -> state 139
  228: 140, // Werebear -> state 140
  232: 120, // Feral Rage -> state 120
  233: 117, // Maul -> state 117
  235: 151, // Cyclone Armor -> state 151
  249: 145, // Armageddon -> state 145
  250: 144, // Hurricane -> state 144
  258: 157, // Burst of Speed -> state 157
  267: 159, // Fade -> state 159
  277: 158, // Blade Shield -> state 158
  278: 31, // Venom -> state 31 (venomclaws)
  314: 138, // fenris rage -> state 138 (fenris_rage -> direwolfcharged, Issue #1198)
  349: 145, // Diablogeddon -> state 145 (Issue #1197)
})

export interface SpawnMissileOptions {
  readonly id?: number | undefined
  readonly classId?: number | undefined
  readonly ownerType?: UnitTypeName | undefined
  /** Raw wire `u8` owner type (`S2C 0x73 @0x19`) preserved verbatim even when > 5. */
  readonly rawOwnerType?: number | undefined
  readonly ownerId?: number | undefined
  /** 1.13c `0x73` creation flags (`0x40000021` targeted vs `0x40000001` untargeted). */
  readonly missileCreateFlags?: number | undefined
  readonly sourceSkillId?: number | undefined
  readonly skillLevel?: number | undefined
  readonly pierce?: boolean | undefined
  readonly pierceRemaining?: number | undefined
  readonly loopAnim?: boolean | undefined
  readonly maxTicks?: number | undefined
  readonly altitude?: number | undefined
  readonly verticalDescentPerTick?: number | undefined
  readonly direction?: number | undefined
  readonly initialFrame?: number | undefined
  readonly missileSeed?: D2Seed | undefined
  readonly jitterIndex?: number | undefined
  /** Explicit PATHTYPE_CHARGEDBOLT low-seed (`0x6FB23B60` / `0x6FB60290` `PATH_GetTargetX`). */
  readonly chargedBoltSeed?: number | undefined
  /** Explicit PATHTYPE_CHARGEDBOLT step cap (`0xFF` for `0x6FB60290` vs `0x4D` for `0x6FB23B60`). */
  readonly chargedBoltMaxSteps?: number | undefined
  readonly emitterKind?: 'frozenorb' | 'meteor_controller' | 'blizzard_controller' | undefined
  readonly originX?: number | undefined
  readonly originY?: number | undefined
  readonly expandSubMissiles?: boolean | undefined
  /**
   * Explicit Missiles.txt-unit velocity (missile param flag 4, e.g. CltDoFunc 25 `Vel + VelLev*lvl/8 + cltcalc1`).
   * Replaces `Vel + VelLev*lvl/8` and is not clamped by MaxVel (D2Common 0x6FDCC4C2 has no clamp).
   */
  readonly velocity?: number | undefined
  /**
   * Explicit raw fixed-point velocity before `* 75 / 100` (missile param flag `0x14` = `0x10 | 0x04`,
   * e.g. `0x6FB66BC0` ring16 passes `Param1 << 7` / `Param2 << 7` without extra `<< 8`).
   */
  readonly rawVelocity?: number | undefined
  /** Missile param flag `0x100`: ballistic lob Z trajectory (`0x6FB77C80` + initial `TrajStep` + locked dir `(tx+ty)&0x3f`). */
  readonly lob?: boolean | undefined
  /** Missile param `+0x24`: lob launch height in pixels (defaults to `0x1e` = 30 when `<= 0`, `0x6FB69AFF`). */
  readonly lobHeight?: number | undefined
  /** Optional custom 21.11 fixed-point z gravity (`[traj+0x24]`, defaults to `-0x1000` when `0`/omitted, `0x6FB77CB2..0x6FB77CC5`). */
  readonly lobAz?: number | undefined
  /** Missile param flag `0x400`: override Range/remaining frames from distance `lobFrames(dist, dwVelocity)`. */
  readonly lobClampRange?: boolean | undefined
  /** Missile param flag `0x2000`: roll random 64-way direction via `unit.seed` (`0x6FB63570`). */
  readonly randomDirection?: boolean | undefined
  /** Pin missile path direction (`#10706` + `#10520(path, 0)`). */
  readonly fixedDirection?: boolean | undefined
  /** Target unit (`pParam+0x0C`, e.g. `SKILLS_CltDo18` locked Guided Arrow / Bone Spirit). */
  readonly targetUnit?: UnitRef | undefined
  /**
   * Internal re-entry guard for `D2Client.dll 0x6FAD0180` (`MonUMod 29` multishot):
   * prevents flanking multishot copies from recursively re-dispatching `evIdx = 4`.
   */
  readonly isMultishotCopy?: boolean | undefined
  /** Missile param flag 0x4000: no CreateLight for this missile (0x6FB6365B). */
  readonly noLight?: boolean | undefined
  /**
   * 1.13c D2Client `0x6FB63441` (`dwFlags & 0x08`, `pParam+0x34`): extra SubLoop iterations added to Range
   * (`range += (subStop - subStart) * subLoopCount` when `row.subLoop !== 0`, Issue #1514).
   */
  readonly subLoopCount?: number | undefined
  /**
   * 1.13c D2Client `0x6FB63450..0x6FB6346B` (`nSlowPct` at `[esp+0x24]`): when non-zero and `!== 100`,
   * extends range by `range += Math.trunc((range * 100) / rangePct)` (SlowMissiles range compensation).
   */
  readonly rangePct?: number | undefined
  /**
   * 1.13c D2Client `0x6FB6347D` (`dwFlags & 0x200`, `pParam+0x40`): starting frame offset subtracted from
   * total lifetime (`range -= startFrameOffset`) and applied to initial `unit.frame` (Issue #1514).
   */
  readonly startFrameOffset?: number | undefined
  /**
   * 1.13c D2Client `0x6FB6348D` (`dwFlags & 0x10`, `pParam+0x38`): explicit `Activate` frame override
   * (`cltActivateTicks = range - activate`, Issue #1511).
   */
  readonly activateOverride?: number | undefined
  /** `D2Client.dll 0x6FAF0200` sinuous zigzag path seed (`#280 Royal Strike` tier 2 `royalstrikechainlightning`). */
  readonly sinuousSeed?: number | undefined
  /** When `true`, skips `PATHTYPE_CHARGEDBOLT` random walk (`0x6FB06D00` DiabWall 20% straight-line branch). */
  readonly skipChargedBoltPath?: boolean | undefined
  /** When `true`, applies `D2Common.#10647(0x0E)` + `#10334` (`PATH_ComputePathBlessedHammer` `0x6FDB6920`). */
  readonly blessedHammerPath?: boolean | undefined
  /** Explicit 3D trajectory flag bits (`gfx+0x30` `[+0x00]`). */
  readonly trajectoryFlags?: number | undefined
}

export class UnitMap extends Map<string, ClientUnit> {
  /**
   * Bumped whenever a non-missile unit is added, replaced or removed. Missiles come and go many times per tick, the
   * other unit types rarely, so the per-type lists below stay valid across a whole burst of missile steps.
   */
  private nonMissileRevision = 0
  private cachedListsRevision = -1
  private cachedPlayerUnits: readonly ClientUnit[] = []
  private cachedPlayerAndMonsterUnits: readonly ClientUnit[] = []
  private cachedPlayersOrIdRevision = -1
  private cachedPlayersOrIdKey: number | undefined = undefined
  private cachedPlayersOrId: readonly ClientUnit[] = []

  override set(key: string, unit: ClientUnit): this {
    const prev = super.get(key)
    if (unit.unitType !== 'missile' || (prev !== undefined && prev.unitType !== 'missile')) {
      this.nonMissileRevision++
    }
    return super.set(key, unit)
  }

  override delete(key: string): boolean {
    const prev = super.get(key)
    if (prev !== undefined && prev.unitType !== 'missile') {
      this.nonMissileRevision++
    }
    return super.delete(key)
  }

  override clear(): void {
    this.nonMissileRevision++
    super.clear()
  }

  private refreshCachedLists(): void {
    if (this.cachedListsRevision === this.nonMissileRevision) return
    const players: ClientUnit[] = []
    const playersAndMonsters: ClientUnit[] = []
    for (const u of this.values()) {
      if (u.unitType === 'player') {
        players.push(u)
        playersAndMonsters.push(u)
      } else if (u.unitType === 'monster') {
        playersAndMonsters.push(u)
      }
    }
    this.cachedPlayerUnits = players
    this.cachedPlayerAndMonsterUnits = playersAndMonsters
    this.cachedListsRevision = this.nonMissileRevision
  }

  /**
   * Every `player` unit, in map order. Same units a `values()` scan filtered by `unitType === 'player'` yields,
   * without walking the missiles: a per-missile target scan costs the players, not every unit of the level.
   * The returned array is never mutated (a membership change builds a new one), so it is safe to iterate while
   * units are added or removed.
   */
  playerUnits(): readonly ClientUnit[] {
    this.refreshCachedLists()
    return this.cachedPlayerUnits
  }

  /** Every `player` and `monster` unit, in map order (see {@link playerUnits}). */
  playerAndMonsterUnits(): readonly ClientUnit[] {
    this.refreshCachedLists()
    return this.cachedPlayerAndMonsterUnits
  }

  /**
   * Every non-missile unit that is a `player` or whose id is `id` (the hireling id of the missile-vs-player scans),
   * in map order. `id === undefined` yields the players only.
   */
  playersAndUnitsWithId(id: number | undefined): readonly ClientUnit[] {
    if (id === undefined) return this.playerUnits()
    if (this.cachedPlayersOrIdRevision !== this.nonMissileRevision || this.cachedPlayersOrIdKey !== id) {
      const out: ClientUnit[] = []
      for (const u of this.values()) {
        if (u.unitType === 'missile') continue
        if (u.unitType === 'player' || u.id === id) out.push(u)
      }
      this.cachedPlayersOrId = out
      this.cachedPlayersOrIdKey = id
      this.cachedPlayersOrIdRevision = this.nonMissileRevision
    }
    return this.cachedPlayersOrId
  }

  override get(key: string | number): ClientUnit | undefined {
    if (typeof key === 'number') {
      for (const prefix of ['player', 'monster', 'object', 'missile', 'item', 'tile']) {
        const found = super.get(`${prefix}:${key}`)
        if (found !== undefined) return found
      }
      return undefined
    }
    const direct = super.get(key)
    if (direct !== undefined) return direct
    const colonIdx = key.indexOf(':')
    if (colonIdx > 0) {
      const prefix = key.slice(0, colonIdx)
      const rest = key.slice(colonIdx + 1)
      const num = Number(prefix)
      if (Number.isInteger(num) && num >= 0 && num <= 5) {
        return super.get(`${unitTypeFromId(num as UnitType)}:${rest}`)
      }
    } else {
      const num = Number(key)
      if (Number.isInteger(num)) {
        for (const prefix of ['player', 'monster', 'object', 'missile', 'item', 'tile']) {
          const found = super.get(`${prefix}:${num}`)
          if (found !== undefined) return found
        }
      }
    }
    return undefined
  }

  override has(key: string | number): boolean {
    if (typeof key === 'number') {
      for (const prefix of ['player', 'monster', 'object', 'missile', 'item', 'tile']) {
        if (super.has(`${prefix}:${key}`)) return true
      }
      return false
    }
    if (super.has(key)) return true
    const colonIdx = key.indexOf(':')
    if (colonIdx > 0) {
      const prefix = key.slice(0, colonIdx)
      const rest = key.slice(colonIdx + 1)
      const num = Number(prefix)
      if (Number.isInteger(num) && num >= 0 && num <= 5) {
        return super.has(`${unitTypeFromId(num as UnitType)}:${rest}`)
      }
    } else {
      const num = Number(key)
      if (Number.isInteger(num)) {
        for (const prefix of ['player', 'monster', 'object', 'missile', 'item', 'tile']) {
          if (super.has(`${prefix}:${num}`)) return true
        }
      }
    }
    return false
  }
}

export function isMonsterOneShotMode(mode: number): boolean {
  return (
    mode === 3 ||
    mode === 4 ||
    mode === 5 ||
    mode === 6 ||
    mode === 7 ||
    mode === 8 ||
    mode === 9 ||
    mode === 10 ||
    mode === 11 ||
    mode === 13
  )
}

export function getMonsterOneShotDefaultFrames(mode: number): number {
  if (mode === 3) return 8
  if (mode === 8) return 24
  if (mode === 9) return 18
  return 15
}

/**
 * Overlay.txt indices that D2Client `0x6FB1B300` creates WITHOUT first removing the unit's existing overlay of the
 * same index (`0x6fb1b3ab`-`0x6fb1b3c5`: `0x8C..0x8E` bonearmor_cast/front/back and `0x9E` handofgod). For every
 * other index `0x6FB19660` removes the first existing overlay with that index before the new one is linked.
 */
export const OVERLAY_INDICES_NOT_REPLACED = new Set<number>([0x8c, 0x8d, 0x8e, 0x9e])

/**
 * 1.13c `Skills.txt` `tgtoverlay` column (`D2SkillsTxt +0x108`): overlay the client Do tail (`D2Client.dll`
 * `0x6FB52EA4`) and the S2C 0xA3 tail (`0x6FB51C77`) attach to the skill's target unit.
 */
export function getSkillTgtOverlay113c(skillId: number): string | undefined {
  const name = getSkillClientRow113c(skillId)?.tgtOverlay ?? ''
  return name === '' ? undefined : name
}

/**
 * 1.13c `Missiles.txt` moving missiles with `CollideType === 0` (`D2Client.dll` `0x6FB81340` /
 * `D2Game.dll` `0x6FD2A5B0`): ignore terrain/walls completely (`mask = 0x0000`).
 */
export const MISSILE_COLLIDE_TYPE_0_KEYS_113C = new Set<string>([
  'blood1',
  'blood2',
  'bigblood1',
  'bigblood2',
  'stuckarrow',
  'fistofares',
  'poisonpuff',
  'cursecast',
  'dust',
  'chillbloodpuff',
  'brdeathlightningbolt',
  'cairnstonesground',
  'towermist',
  'towermisttrail',
  'towermistfade',
  'towerchestspawner',
  'mephistofirewallmaker',
  'mephistoflyingrocksbig',
  'mephistoflyingrockssmall',
  'andyfirewallmaker',
  'horadriclightning',
  'taintedsunball',
  'queendeathglob',
  'durieldeathdebris',
  'orbmist',
  'orbmisttrail',
  'orbmistfade',
  'hffragment1',
  'hfspirit1',
  'izual mist loop',
  'explodingjavalinexp',
  'imp teleport',
  'vines',
  'plague vines',
  'volcano debris 2',
  'ancient death center',
  'ancient death cloud',
  'world stone chip 1',
  'world stone chip 2',
  'world stone chip 3',
  'world stone chip 4',
  'hurricaneswoosh',
  'hurricanecart',
  'hurricanerock',
  'hurricanesack',
  'hurricanetree',
  'hurricanevase',
  'erruption center',
  'volcano',
  'armageddonrock',
  'armageddontail',
  'diablogeddonrock',
  'diablogeddontail',
  'nehlithakswoosh',
  'nehlithakdebris1',
  'nehlithakdebris2',
  'nehlithakdebris3',
  'nehlithakdebris4',
  'volcanofiretrail',
  'baalfx spirit 1',
  'baalfx spirit 2',
  'baalfx spirit 3',
  'baalfx spirit 4',
  'baalfx spirit 5',
])

/**
 * 1.13c `Missiles.txt` moving missiles with `CollideType === 8` (`D2Client.dll` `0x6FB81340` /
 * `D2Game.dll` `0x6FD2A5B0`): floor-hugging missiles blocked by
 * `COLLIDE_WALL | COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR` (`0x0805`).
 */
export const MISSILE_COLLIDE_TYPE_8_KEYS_113C = new Set<string>([
  'firewallmaker',
  'vampirefirewallmaker',
  'bonewallmaker',
  'moltenboulder',
  'moltenboulderemerge',
  'moltenboulderfirepath',
  'moltenboulder-flyingrocks',
  'firestormmaker',
  'firestorm',
  'wake of destruction maker',
  'fistsoffirefirewall',
  'royalstrikemeteorfire',
  'armageddonfire',
  'countessfirewallmaker',
  'diablogeddonfire',
])

export function getMissileCollideType113c(missileKey?: string): number {
  if (!missileKey) return 3
  const k = missileKey.toLowerCase()
  const clt = missileCltColsByName113c(k)
  if (clt !== undefined) return clt.collideType
  if (MISSILE_COLLIDE_TYPE_0_KEYS_113C.has(k)) return 0
  if (MISSILE_COLLIDE_TYPE_8_KEYS_113C.has(k)) return 8
  return 3
}

/** Fixed 10-slot merc hire list cap (`D2Client.dll 0x6faf5a56..0x6faf5a70`: `(0x6FBC9725 - 0x6FBC9685) / 0x10`). */
export const MERC_HIRE_LIST_MAX_SLOTS_113C = 10

/**
 * Unsigned code-unit (bytewise ASCII) comparison matching `D2Client.dll 0x6FB4D1C0` (`strcmp(szName)`).
 */
export function compareRosterMemberNames0x6FB4D1C0(aName: string, bName: string): number {
  const len = Math.min(aName.length, bName.length)
  for (let i = 0; i < len; i++) {
    const ca = aName.charCodeAt(i)
    const cb = bName.charCodeAt(i)
    if (ca !== cb) return ca - cb
  }
  return aName.length - bName.length
}

/**
 * In-bucket comparator matching `D2Client.dll 0x6FB4D440`:
 * - When `(arenaFlags & 0x02) !== 0` (`[0x6FB9264C] & 2`): signed 32-bit `killCount` (`+0x18`) descending (`0x6FB4D160`).
 * - Otherwise: unsigned bytewise `szName` (`+0x00`, `charName`) ascending (`0x6FB4D1C0`).
 */
export function compareRosterMembers0x6FB4D440(
  a: { readonly charName?: string | undefined; readonly name?: string | undefined; readonly killCount?: number | undefined },
  b: { readonly charName?: string | undefined; readonly name?: string | undefined; readonly killCount?: number | undefined },
  arenaFlags: number,
): number {
  if (((arenaFlags >>> 0) & 0x02) !== 0) {
    const ka = (a.killCount ?? 0) | 0
    const kb = (b.killCount ?? 0) | 0
    if (kb !== ka) return kb > ka ? 1 : -1
    return 0
  }
  return compareRosterMemberNames0x6FB4D1C0(a.charName ?? a.name ?? '', b.charName ?? b.name ?? '')
}

/**
 * Rebuilds `party` `Map` insertion order to match `D2Client.dll 0x6FB4DA70` (`Roster_SortList`):
 * 1. Bucket by unsigned `u16` `partyId` (`0x6FB4D910`, `0xFFFF` = unpartied).
 * 2. Sort each bucket via `compareRosterMembers0x6FB4D440` (`0x6FB4D440`).
 * 3. Sort buckets by unsigned `u16` `partyId` ascending (`0x6FB4D040`, `0` first, `0xFFFF` last).
 * 4. If `localPartyId !== 0xFFFF`, promote local party bucket to head and `selfId` to head of it (`0x6FB4CFC0`).
 * 5. Flatten buckets; if `localPartyId === 0xFFFF`, promote `selfId` to list head (`0x6FB4CF10`).
 */
export function sortRosterMap0x6FB4DA70(
  party: Map<number, PartyMemberState>,
  selfId: number,
  localPartyId: number,
  arenaFlags: number,
): void {
  if (party.size <= 1) return
  const buckets = new Map<number, Array<[number, PartyMemberState]>>()
  for (const entry of party.entries()) {
    const pid = (entry[1].partyId ?? 0xffff) & 0xffff
    let list = buckets.get(pid)
    if (!list) {
      list = []
      buckets.set(pid, list)
    }
    list.push(entry)
  }
  const sortedPids = Array.from(buckets.keys()).sort((a, b) => a - b)
  for (const pid of sortedPids) {
    buckets.get(pid)!.sort((a, b) => compareRosterMembers0x6FB4D440(a[1], b[1], arenaFlags))
  }
  const localPid16 = localPartyId & 0xffff
  const selfU32 = selfId >>> 0
  if (localPid16 !== 0xffff) {
    const localIdx = sortedPids.indexOf(localPid16)
    if (localIdx > 0) {
      sortedPids.splice(localIdx, 1)
      sortedPids.unshift(localPid16)
    }
    if (localIdx >= 0 && selfU32 !== 0xffffffff) {
      const localList = buckets.get(localPid16)!
      const selfIdx = localList.findIndex((e) => (e[1].unitId >>> 0) === selfU32)
      if (selfIdx > 0) {
        const [selfEntry] = localList.splice(selfIdx, 1)
        localList.unshift(selfEntry!)
      }
    }
  }
  const flattened: Array<[number, PartyMemberState]> = []
  for (const pid of sortedPids) {
    const list = buckets.get(pid)!
    for (let i = 0; i < list.length; i++) {
      flattened.push(list[i]!)
    }
  }
  if (localPid16 === 0xffff && selfU32 !== 0xffffffff) {
    const selfIdx = flattened.findIndex((e) => (e[1].unitId >>> 0) === selfU32)
    if (selfIdx > 0) {
      const [selfEntry] = flattened.splice(selfIdx, 1)
      flattened.unshift(selfEntry!)
    }
  }
  party.clear()
  for (let i = 0; i < flattened.length; i++) {
    const entry = flattened[i]!
    party.set(entry[0], entry[1])
  }
}

export type ClientWorldInternal = Record<string, any> & {
  _units: UnitMap
  _monsters: Map<number, ClientUnit>
  _pendingMercStats: Map<number, Map<number, number>>
  _dynamicRunewordRecords: Map<number, RunewordTableRecord113c>
  _dynamicRunewordCount: number
  _queuedUnitPacketDrainListeners: Set<(unit: ClientUnit, ev: QueuedUnitPacket113c) => void>
  /** Dead-hireling name id from S2C 0x9B (`word [0x6fba23e8]`), `DEAD_MERC_NAME_ID_NONE` when none. */
  _deadMercNameId: number
  /** Dead-hireling revive cost from S2C 0x9B (`dword [0x6fbcc334]`). */
  _deadMercReviveCost: number
  _containers: ClientInventoryManager
  deferUnitPackets113c: boolean
  _drainingQueuedUnitPacket: boolean
  enqueueUnitPacket113c(unitType: UnitType, unitId: number, ev: QueuedUnitPacket113c): boolean
  ensureUnit(unitType: UnitType, id: number): ClientUnit
  ensureWorldOrGroundUnit(unitType: UnitType, id: number): ClientUnit | undefined
  getUnit(unitType: UnitType, id: number): ClientUnit | undefined
  isOwnRosterMercUnitId(unitId: number): boolean
  attachServerOverlay(unit: ClientUnit, overlayIndex: number): ClientUnitOverlay | undefined
  attachUnitOverlay(unit: ClientUnit, overlayToken: string, loop?: boolean): ClientUnitOverlay
  spawnMonsterModeMissile(
    unit: ClientUnit,
    mode?: number,
    targetX?: number,
    targetY?: number,
  ): ClientUnit | undefined
  resolveEventNowMs(nowMs?: number): number
  resolvePlayerActiveEquipment(unitId: number, isSelf: boolean): Iterable<ItemData> | undefined
}
