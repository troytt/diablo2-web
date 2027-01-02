/**
 * Canonical 1.13c skill/state/missile tables, types, and pure helpers for ClientWorld (`src/client/world/world-skill-state-tables.ts`).
 */

import {
  unitTypeFromId,
  type UnitType,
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
import type {
  ClientUnit,
  ClientUnitIndexHooks,
} from './client-unit.ts'
import type { ClientUnitMap, PartyMemberState } from './world-context.ts'

export {
  MONSTER_MODE_MISSILES_113C,
  MONSTER_MODE_MISSILES_BY_ID_113C,
  getMonsterModeMissile113c,
  getMonsterModeMissileById113c,
  type MonsterModeMissiles113c,
}

export type {
  ChatLogEntry,
  MercHireEntry,
  MercenaryState,
  NpcInteractionState,
  NpcInteractionWindow,
  NpcTransactionRecord,
  ObjectSpeechDialogState,
  PartyMemberState,
  PortalState,
  RosterPetState,
  SaveChunkReassemblyState,
  ScreenShakeState,
  SpawnMissileOptions,
  StandaloneObjectBannerState,
  TradeSessionState,
  WorldEnvironmentState,
} from './world-context.ts'

/**
 * 1.13c `D2Client.dll` dead-hireling name-id sentinel. S2C 0x9B (`0x6fb5e1e0 -> 0x6fafa350`) stores the
 * name id at `word [0x6fba23e8]` (reset to `0xFFFF` at `0x6faf6a20`); `0xFFFF` means "no dead hireling".
 */
export const DEAD_MERC_NAME_ID_NONE = 0xffff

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
  // Note: #144 Concentrate (15), #147 Frenzy (94), and #152 Berserk (95) are melee-hit-gated / server-applied (S2C 0xA8),
  // never applied speculatively at cast start (otherwise a whiffed Berserk swing forces defense=0).
  149: 32, // Battle Orders -> state 32
  // Note: #151 Whirlwind state 174 is active ONLY while Whirlwind castState is active (Issue #1272).
  155: 51, // Battle Command -> state 51
  223: 139, // Werewolf -> state 139
  228: 140, // Werebear -> state 140
  // Note: #232 Feral Rage (120) and #233 Maul (117) are melee-hit-gated (SrvDo017), never applied at cast start.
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

const UNIT_PREFIXES = ['player', 'monster', 'object', 'missile', 'item', 'tile'] as const

let parsedUnitKeyRank = -1
let parsedUnitKeyId = 0

function parsePrefixedNumericUnitKey(key: string): boolean {
  const colonIdx = key.indexOf(':')
  let rank = -1
  if (colonIdx === 4) {
    const c0 = key.charCodeAt(0)
    if (c0 === 105 && key.startsWith('item:')) rank = 4
    else if (c0 === 116 && key.startsWith('tile:')) rank = 5
  } else if (colonIdx === 6) {
    const c0 = key.charCodeAt(0)
    if (c0 === 112 && key.startsWith('player:')) rank = 0
    else if (c0 === 111 && key.startsWith('object:')) rank = 2
  } else if (colonIdx === 7) {
    if (key.startsWith('monster:')) rank = 1
    else if (key.startsWith('missile:')) rank = 3
  }
  if (rank < 0) return false
  const rest = key.slice(colonIdx + 1)
  if (rest.length === 0) return false
  const num = Number(rest)
  if (String(num) !== rest) return false
  parsedUnitKeyRank = rank
  parsedUnitKeyId = num
  return true
}

export class UnitMap extends Map<string, ClientUnit> implements ClientUnitIndexHooks, ClientUnitMap {
  /**
   * Bumped whenever a non-missile unit is added, replaced or removed. Missiles come and go many times per tick, the
   * other unit types rarely, so the per-type lists below stay valid across a whole burst of missile steps.
   */
  private nonMissileRevision = 0
  private cachedListsRevision = -1
  private cachedPlayerUnits: readonly ClientUnit[] = []
  private cachedPlayerAndMonsterUnits: readonly ClientUnit[] = []
  private cachedObjectUnits: readonly ClientUnit[] = []
  private cachedPlayersOrIdRevision = -1
  private cachedPlayersOrIdKey: number | undefined = undefined
  private cachedPlayersOrId: readonly ClientUnit[] = []
  private missileCountValue = 0
  /** Units currently carrying an active `castState` (maintained incrementally on membership & `castState` writes). */
  readonly castingUnits = new Set<ClientUnit>()
  /** Units currently carrying an active `modeUntilMs` timer (maintained incrementally). */
  readonly timedModeUnits = new Set<ClientUnit>()
  /** Union of `castingUnits` and `timedModeUnits` (maintained incrementally for `expireCastStatesImpl`). */
  readonly activeCastOrModeUnits = new Set<ClientUnit>()
  /** Units currently carrying non-undefined `overheadText` (maintained incrementally). */
  readonly overheadUnits = new Set<ClientUnit>()
  private readonly _lightedObjectUnits = new Set<ClientUnit>()
  private readonly byNumericId = new Map<number, ClientUnit>()
  private readonly byNumericIdMask = new Map<number, number>()

  get missileCount(): number {
    return this.missileCountValue
  }

  onCastStateChange(unit: ClientUnit, hasCast: boolean): void {
    if (hasCast) {
      this.castingUnits.add(unit)
      this.activeCastOrModeUnits.add(unit)
    } else {
      this.castingUnits.delete(unit)
      if (!this.timedModeUnits.has(unit)) {
        this.activeCastOrModeUnits.delete(unit)
      }
    }
  }

  onModeUntilChange(unit: ClientUnit, hasTimedMode: boolean): void {
    if (hasTimedMode) {
      this.timedModeUnits.add(unit)
      this.activeCastOrModeUnits.add(unit)
    } else {
      this.timedModeUnits.delete(unit)
      if (!this.castingUnits.has(unit)) {
        this.activeCastOrModeUnits.delete(unit)
      }
    }
  }

  onObjectLightChange(unit: ClientUnit, hasLight: boolean): void {
    if (unit.unitType !== 'object') return
    if (hasLight) this._lightedObjectUnits.add(unit)
    else this._lightedObjectUnits.delete(unit)
  }

  onOverheadTextChange(unit: ClientUnit, hasOverhead: boolean): void {
    if (hasOverhead) this.overheadUnits.add(unit)
    else this.overheadUnits.delete(unit)
  }

  private detachUnit(unit: ClientUnit): void {
    if (unit._indexHooks === this) unit._indexHooks = undefined
    if (unit.unitType === 'missile') this.missileCountValue = Math.max(0, this.missileCountValue - 1)
    this.castingUnits.delete(unit)
    this.timedModeUnits.delete(unit)
    this.activeCastOrModeUnits.delete(unit)
    this._lightedObjectUnits.delete(unit)
    this.overheadUnits.delete(unit)
  }

  override set(key: string, unit: ClientUnit): this {
    const prev = super.get(key)
    if (unit.unitType !== 'missile' || (prev !== undefined && prev.unitType !== 'missile')) {
      this.nonMissileRevision++
    }
    if (prev !== undefined && prev !== unit) {
      this.detachUnit(prev)
    }
    if (prev !== unit) {
      if (unit.unitType === 'missile') this.missileCountValue += 1
      unit._indexHooks = this
      if (unit.castState !== undefined) {
        this.castingUnits.add(unit)
        this.activeCastOrModeUnits.add(unit)
      }
      if (unit.modeUntilMs !== undefined) {
        this.timedModeUnits.add(unit)
        this.activeCastOrModeUnits.add(unit)
      }
      if (unit.unitType === 'object' && unit.objectLight !== null) {
        this._lightedObjectUnits.add(unit)
      }
      if (unit.overheadText !== undefined) {
        this.overheadUnits.add(unit)
      }
    }
    super.set(key, unit)
    if (parsePrefixedNumericUnitKey(key)) {
      const rank = parsedUnitKeyRank
      const id = parsedUnitKeyId
      const bit = 1 << rank
      const prevMask = this.byNumericIdMask.get(id) ?? 0
      if ((prevMask & (bit - 1)) === 0) {
        this.byNumericId.set(id, unit)
      }
      const nextMask = prevMask | bit
      if (nextMask !== prevMask) {
        this.byNumericIdMask.set(id, nextMask)
      }
    }
    return this
  }

  override delete(key: string): boolean {
    const prev = super.get(key)
    if (prev !== undefined) {
      if (prev.unitType !== 'missile') {
        this.nonMissileRevision++
      }
      this.detachUnit(prev)
    }
    const deleted = super.delete(key)
    if (deleted && parsePrefixedNumericUnitKey(key)) {
      const rank = parsedUnitKeyRank
      const id = parsedUnitKeyId
      const prevMask = this.byNumericIdMask.get(id)
      const bit = 1 << rank
      if (prevMask !== undefined && (prevMask & bit) !== 0) {
        const nextMask = prevMask & ~bit
        if (nextMask === 0) {
          this.byNumericIdMask.delete(id)
          this.byNumericId.delete(id)
        } else {
          this.byNumericIdMask.set(id, nextMask)
          if ((prevMask & (bit - 1)) === 0) {
            for (let r = rank + 1; r < UNIT_PREFIXES.length; r += 1) {
              if ((nextMask & (1 << r)) !== 0) {
                const nextUnit = super.get(`${UNIT_PREFIXES[r]!}:${id}`)
                if (nextUnit !== undefined) {
                  this.byNumericId.set(id, nextUnit)
                }
                break
              }
            }
          }
        }
      }
    }
    return deleted
  }

  override clear(): void {
    for (const u of super.values()) {
      if (u._indexHooks === this) u._indexHooks = undefined
    }
    this.missileCountValue = 0
    this.castingUnits.clear()
    this.timedModeUnits.clear()
    this.activeCastOrModeUnits.clear()
    this._lightedObjectUnits.clear()
    this.overheadUnits.clear()
    this.byNumericId.clear()
    this.byNumericIdMask.clear()
    this.nonMissileRevision++
    super.clear()
  }

  private refreshCachedLists(): void {
    if (this.cachedListsRevision === this.nonMissileRevision) return
    const players: ClientUnit[] = []
    const playersAndMonsters: ClientUnit[] = []
    const objects: ClientUnit[] = []
    for (const u of this.values()) {
      if (u.unitType === 'player') {
        players.push(u)
        playersAndMonsters.push(u)
      } else if (u.unitType === 'monster') {
        playersAndMonsters.push(u)
      } else if (u.unitType === 'object') {
        objects.push(u)
      }
    }
    this.cachedPlayerUnits = players
    this.cachedPlayerAndMonsterUnits = playersAndMonsters
    this.cachedObjectUnits = objects
    this.cachedListsRevision = this.nonMissileRevision
  }

  /** Every `object` unit, in map order (cached across missile churn, see {@link playerUnits}). */
  objectUnits(): readonly ClientUnit[] {
    this.refreshCachedLists()
    return this.cachedObjectUnits
  }

  /** Live set of `object` units with `objectLight !== null` (maintained incrementally). */
  lightedObjectUnits(): ReadonlySet<ClientUnit> {
    return this._lightedObjectUnits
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
      return this.byNumericId.get(key)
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
        return this.byNumericId.get(num)
      }
    }
    return undefined
  }

  override has(key: string | number): boolean {
    if (typeof key === 'number') {
      return this.byNumericId.has(key)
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
        return this.byNumericId.has(num)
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

export type { ClientWorldContext as ClientWorldInternal } from './world-context.ts'
