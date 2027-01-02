import type { CharacterClassCode } from '../units/classes.ts'
import type { CombatPlayer } from '../units/unit-types.ts'
import { OVERLAY_TXT_ROWS } from '../data/overlay-txt-rows.ts'
import { SKILLS_BY_ID } from '../data/skills-catalog.ts'
import { MISSILE_CLT_COLS_113C } from './missile-clt-cols-113c.ts'
import { calculateManaCost } from './skill-calc-engine.ts'
import { SKILL_OVERLAY_ROWS_113C, type SkillOverlayRow113c } from './skill-state-overlays-113c.ts'

/** One castable skill, read from a table row. */
export interface SkillDef {
  /** Table id. */
  readonly id: string
  /** Display name, resolved through the text table when the row names an index. */
  readonly name: string
  /** Mana spent per cast. */
  readonly manaCost: number
  /** Ticks between casts. */
  readonly cooldownTicks: number
  /** Maximum cast distance; also the projectile's lifetime in pixels. */
  readonly range: number
  /** Whether the skill spawns a projectile (as opposed to striking instantly). */
  readonly projectile: boolean
  /** Projectile speed in pixels per second. */
  readonly speed: number
  /** Damage at skill level 1. */
  readonly baseMinDamage: number
  /** Damage at skill level 1. */
  readonly baseMaxDamage: number
  /** Radius of the instant effect, for non-projectile skills. */
  readonly radius: number
  /** Cast overlay identifier from Skills.txt castoverlay column (e.g. 'fire_cast_1'). */
  readonly castOverlay?: string | undefined
}

/** A projectile in flight. */
export interface Projectile {
  /** Skill it came from. */
  readonly skillId: string
  /** World x. */
  readonly x: number
  /** World y. */
  readonly y: number
  /** Velocity x, pixels per tick. */
  readonly vx: number
  /** Velocity y, pixels per tick. */
  readonly vy: number
  /** Damage on hit. */
  readonly damage: number
  /** Ticks left before it expires. */
  readonly ttl: number
  /** Whether the player fired it (projectiles hit the other side). */
  readonly fromPlayer: boolean
  /** Optional missile type / token (e.g. 'firebolt'). */
  readonly missileType?: string | undefined
  /** Pierces through enemies without expiring until range or wall hit. */
  readonly pierce?: boolean | undefined
  /**
   * Owner `item_pierce + skill_pierce` total. 1.13c rolls it ONCE into the missile's `pierce_idx`
   * (`D2Game.dll` `0x6FC8F660`: consecutive `rand % 100 < total`, at most 4) — never per hit (Issue #1420).
   */
  readonly pierceChancePct?: number | undefined
  /** Remaining pierces (`pierce_idx`, stat #328) once rolled; decremented per hit (`D2Game.dll` `0x6FC58F40`). */
  readonly pierceIdx?: number | undefined
  /** Number of times this projectile has already pierced a target. */
  readonly pierceCount?: number | undefined
  /** Maximum number of pierces allowed before expiring (1.13c cap = 4 pierces / 5 total hits). */
  readonly maxPierceCount?: number | undefined
  /** Set of monster indices already hit by this projectile (for pierce/nextHit). */
  readonly hitTargets?: Set<number> | undefined
  /** Area of effect splash radius in pixels upon impact. */
  readonly aoeRadius?: number | undefined
  /** Area of effect splash damage upon impact (if distinct from direct hit damage, e.g. Exploding/Immolation/Freezing Arrow). */
  readonly aoeDamage?: number | undefined
  /** Elemental status effect applied on hit: chill, freeze, poison. */
  readonly statusEffect?: 'chill' | 'freeze' | 'poison' | undefined
  /** Duration in ticks of the status effect. */
  readonly statusDuration?: number | undefined
  /** Stun duration in ticks on hit (e.g. Twister 10 frames = 0.4s). */
  readonly stunDuration?: number | undefined
  /** Knockback on hit (e.g. Molten Boulder). */
  readonly knockback?: boolean | undefined
  /** Homing missile: steers towards nearest alive monster. */
  readonly homing?: boolean | undefined
  /** Archimedean spiral trajectory (e.g. Blessed Hammer). */
  readonly spiral?: {
    readonly originX: number
    readonly originY: number
    readonly angle: number
    readonly radius: number
  } | undefined
  /** Random perpendicular trajectory wobble (e.g. Charged Bolt). */
  readonly jitter?: boolean | undefined
  /** PRNG seed for projectile variance (e.g. Charged Bolt). */
  readonly seed?: number | undefined
  /** Current index in the discrete orthogonal jitter table (0-31). */
  readonly jitterIndex?: number | undefined
  /** Target restriction: only hits undead monsters. */
  readonly isUndeadOnly?: boolean | undefined
  /** Sub-missile emission index along the 64-point discrete circle table (e.g. Frozen Orb). */
  readonly subMissileIdx?: number | undefined
  /** Affine curl damping trajectory in last 6 frames (e.g. Frozen Orb Nova). */
  readonly isNovaCurl?: boolean | undefined
  /** Stationary turret emitter (e.g. Hydra, Skill 62). */
  readonly isTurret?: boolean | undefined
  /** Fire cadence interval in ticks for turret emitters (e.g. 25). */
  readonly fireCadenceTicks?: number | undefined
  /** Head index within multi-head cluster (e.g. 0, 1, 2). */
  readonly headIndex?: number | undefined
  /** Pre-configured target world coordinate when targets array is empty. */
  readonly targetX?: number | undefined
  readonly targetY?: number | undefined
  /** Missile type spawned by turret (defaults to 'hydra'). */
  readonly spawnMissileType?: string | undefined
  /** Number of elapsed ticks this projectile has lived. */
  readonly ageTicks?: number | undefined
  /** Altitude above ground in pixels for falling missiles (e.g. Blizzard shards). */
  readonly altitude?: number | undefined
  /** Skill level of the source skill (for dynamic duration/damage scaling). */
  readonly slvl?: number | undefined
  /** Residual ground fire duration in ticks. */
  readonly fireDuration?: number | undefined
  /** Residual ground fire damage per tick. */
  readonly residualDamage?: number | undefined
  /** Authentic 1.13c NextHit flag and NextDelay immunity window in frames. */
  readonly nextHit?: boolean | number | undefined
  readonly nextDelay?: number | undefined
  /** Number of jumps remaining for chaining projectiles (e.g. Chain Lightning). */
  readonly chainRemaining?: number | undefined
  /** Previous target index hit by this chain projectile to avoid immediately retargeting it. */
  readonly lastHitTargetIndex?: number | undefined
  /** Previous position before last tick step (for client-side trail generation). */
  readonly prevX?: number | undefined
  readonly prevY?: number | undefined
}

/**
 * In Diablo II's 2:1 isometric projection (orthogonal diamond grid: 80x40 cells, 16x8 sub-tiles),
 * any horizontal circular curve on the map ground plane projects into scene-pixel coordinates
 * as an ellipse with a 2:1 aspect ratio (vertical scale / horizontal scale = 8 / 16 = 0.5).
 *
 * NOTE: The calculated coordinates (x, y) are physical MAP coordinates on the level plane,
 * NOT the rendered sprite icon offsets. Rendered icons are pre-rendered 2.5D DCC billboards
 * positioned via sprite frame anchors, while map coordinates govern physical trajectory and collision.
 */
export const ISO_GROUND_ASPECT_RATIO = 0.5

/** What a cast produced. */
export type CastResult =
  | { readonly kind: 'mana'; readonly cost: number }
  | { readonly kind: 'cooldown'; readonly ticksLeft: number }
  | { readonly kind: 'projectile'; readonly projectile: Projectile }
  | { readonly kind: 'instant'; readonly radius: number; readonly damage: number }

/** A caster's position and facing. */
export interface Caster {
  /** World x. */
  readonly x: number
  /** World y. */
  readonly y: number
  /** Facing index (0 = south, turning west). */
  readonly facing: number
}

/** Direction vectors, in the same order as sprite groups (0 = south, turning west). */
export const FACING_VECTORS: readonly (readonly [number, number])[] = [
  [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1],
]

/**
 * Data extracted from Diablo II 1.13c Missiles.txt for projectile physics.
 */
export interface MissileTxtData {
  readonly name: string
  readonly id: number
  readonly vel: number
  readonly maxVel: number
  readonly velLev?: number | undefined
  readonly accel?: number | undefined
  readonly range: number
  readonly levRange: number
  readonly celFile: string
  readonly animLen: number
  readonly animSpeed: number
  readonly loopAnim: number
  readonly numDirections: number
  readonly explosionMissile: string
  readonly light: number
  readonly red: number
  readonly green: number
  readonly blue: number
  /** Calculated speed in pixels per second: vel * 25 */
  readonly speedPxPerSec: number
  /** Calculated flight distance in pixels: vel * range */
  readonly distancePx: number
  readonly nextHit?: number | boolean | undefined
  readonly nextDelay?: number | undefined
  readonly trans?: number | undefined
  readonly subLoop?: number | undefined
  readonly subStart?: number | undefined
  readonly subStop?: number | undefined
  readonly alwaysExplode?: number | boolean | undefined
  readonly pierce?: number | boolean | undefined
  readonly pCltDoFunc?: number | undefined
  readonly pCltHitFunc?: number | undefined
  readonly pSrvDoFunc?: number | undefined
  readonly pSrvHitFunc?: number | undefined
  readonly param1?: number | undefined
  readonly param2?: number | undefined
  readonly param3?: number | undefined
  readonly param4?: number | undefined
  readonly param5?: number | undefined
  readonly cltParam1?: number | undefined
  readonly cltParam2?: number | undefined
  readonly cltParam3?: number | undefined
  readonly cltParam4?: number | undefined
  readonly cltParam5?: number | undefined
  readonly cHitPar1?: number | undefined
  readonly cHitPar2?: number | undefined
  readonly cHitPar3?: number | undefined
  readonly cltCalc1?: string | undefined
  readonly sHitCalc1?: string | undefined
  readonly cHitCalc1?: string | undefined
  readonly hitSubMissile1?: string | undefined
  readonly cltSubMissile1?: string | undefined
  readonly cltSubMissile2?: string | undefined
  readonly cltSubMissile3?: string | undefined
  readonly cltHitSubMissile1?: string | undefined
  readonly cltHitSubMissile2?: string | undefined
  readonly cltHitSubMissile3?: string | undefined
  readonly cltHitSubMissile4?: string | undefined
  readonly progOverlay?: string | undefined
  readonly collideFriend?: number | boolean | undefined
  readonly holy?: number | undefined
  readonly canSlow?: boolean | undefined
  readonly randStart?: number | undefined
  readonly lastCollide?: boolean | number | undefined
  readonly clientSend?: boolean | number | undefined
  readonly town?: boolean | number | undefined
  readonly srcTown?: boolean | number | undefined
  readonly cltSrcTown?: number | undefined
  readonly initSteps?: number | undefined
  readonly activate?: number | undefined
  readonly collideType?: number | undefined
  readonly collision?: number | boolean | undefined
  readonly clientCol?: number | boolean | undefined
  readonly collideKill?: number | boolean | undefined
  readonly size?: number | undefined
  readonly localBlood?: number | undefined
  readonly xoffset?: number | undefined
  readonly yoffset?: number | undefined
  readonly zoffset?: number | undefined
}

export type MissilesDataPayload = Readonly<Record<string, MissileTxtData>>

/**
 * Exact 1.13c Missiles.txt rows where `CanSlow` != 1 (211 of 684 rows; `D2Client.dll 0x6FB6323D..0x6FB6324D`
 * checks `D2MissilesTxt+0x04 & Fog!gdwBitMasks[3]` = bit 3 before applying Slow Missiles state 87).
 */
const MISSILE_CAN_SLOW_DISABLED_IDS_113C: ReadonlySet<number> = new Set([
  18, 19, 20, 21, 29, 30, 33, 34, 42, 51, 52, 53, 54, 68, 69, 81, 82, 83, 84, 88, 89, 90, 92, 97,
  100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 115, 116, 117, 118, 119,
  130, 131, 132, 133, 134, 148, 149, 151, 152, 153, 154, 158, 159, 160, 161, 162, 163, 164, 165,
  166, 167, 168, 169, 173, 174, 191, 201, 202, 204, 216, 219, 233, 235, 236, 237, 240, 250, 251,
  253, 254, 256, 257, 260, 261, 262, 263, 265, 284, 291, 293, 294, 295, 296, 297, 298, 299, 302,
  303, 304, 305, 306, 307, 311, 312, 313, 314, 315, 316, 317, 318, 319, 333, 334, 335, 336, 337,
  342, 354, 359, 360, 361, 362, 368, 369, 373, 374, 375, 376, 377, 378, 380, 385, 386, 388, 405,
  407, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 419, 420, 421, 422, 423, 426, 427, 428,
  430, 435, 442, 445, 454, 459, 460, 461, 462, 463, 464, 465, 466, 467, 468, 481, 482, 496, 501,
  519, 522, 529, 533, 541, 542, 543, 551, 555, 556, 559, 560, 561, 562, 563, 564, 565, 566, 567,
  576, 578, 579, 587, 588, 640, 643, 654, 655, 656, 657, 671, 672, 678, 679, 681,
])

/** Exact 1.13c Missiles.txt non-zero `Param1..5` columns by row id (read by D2Client CltDo/CltHit handlers). */
const MISSILE_PARAMS_113C: Readonly<Record<number, readonly number[]>> = {
  32: [193, 103], 39: [2, 4], 47: [30], 48: [60], 49: [90], 51: [2], 60: [8, 7], 61: [8, 7],
  85: [3], 86: [5, 15], 91: [4], 103: [2], 106: [5, 8, 4], 134: [2], 144: [0, 7], 145: [0, 7],
  149: [2], 155: [2, 4], 156: [2, 4], 172: [0, 30], 177: [5, 20, 2], 193: [5, 15], 217: [2, 4],
  220: [2, 4], 221: [2, 4], 222: [2, 4], 223: [2, 4], 224: [2, 4], 239: [40], 250: [6, 30],
  253: [6, 30], 256: [6, 30], 260: [1, 19], 262: [6, 2], 288: [40, 2, 17, 38, 100], 329: [5],
  332: [150, 2, 5], 379: [25, 150], 391: [60], 398: [8, 16], 399: [8, 16], 420: [2, 4], 431: [3],
  438: [3], 441: [3], 452: [3], 453: [3], 459: [8, 7], 460: [8, 7], 466: [1, 3], 467: [1, 3],
  468: [1, 3], 469: [1, 3], 470: [1, 3], 471: [9], 474: [9], 479: [0, 0, 2, 128, 30], 493: [8, 7],
  494: [8, 7], 498: [45], 499: [100, 15], 503: [6, 4], 504: [6, 4], 515: [4, 7], 520: [5],
  523: [8, 12], 524: [8, 12], 540: [45], 546: [25, 3, 45], 547: [10], 549: [4, 8], 554: [0, 12],
  566: [2], 569: [3], 575: [8, 7], 580: [5], 642: [4], 649: [2, 4], 673: [5], 675: [0, 7], 677: [2, 4],
}

/** Exact 1.13c Missiles.txt non-empty `CltCalc1` (`+0x84`) and `SHitCalc1` (`+0x88`) columns by row id. */
const MISSILE_CLT_CALC1_113C: Readonly<Record<number, string>> = {
  245: 'lvl*2',
  246: 'lvl*2',
}
const MISSILE_SHIT_CALC1_113C: Readonly<Record<number, string>> = {
  85: '100',
}

/** Exact 1.13c Missiles.txt `HitSubMissile1` (`+0x24`) column by row id (read by CltHit[46] `0x6FB6AAC0`). */
const MISSILE_HIT_SUB1_113C: Readonly<Record<number, string>> = {
  41: 'explodingarrowexp2', 43: 'plaguejavcloud', 47: 'rancidgascloud', 48: 'chokinggascloud',
  49: 'stranglinggascloud', 85: 'immolationfire', 87: 'freezingarrowexp3', 101: 'meteorfire',
  133: 'vampiremeteorfire', 143: 'spidergoo', 206: 'furylightning', 233: 'fistoftheheavensbolt',
  239: 'rancidgascloud', 249: 'grimwardsmall', 252: 'grimwardmedium', 255: 'grimwardlarge',
  260: 'frozenorbnova', 385: 'bomb on ground', 388: 'shock field on ground',
  407: 'catapultchargedballbolt', 411: 'catapult spike in air', 412: 'catapult spike on ground',
  419: 'catapult plague cloud', 422: 'catapult meteor fire', 431: 'lightjavalinexplosion',
  436: 'plaguejavlinexplode', 438: 'advlightjavexplode', 452: 'moltenboulderfirepath',
  453: 'moltenboulder', 481: 'volcano small fire', 496: 'sentryspikeonground',
  505: 'bladefragment1', 507: 'bladefragment2', 509: 'bladefragment3', 563: 'royalstrikemeteorfire',
  564: 'royalstrikemeteor', 577: 'armageddonfire', 654: 'baal taunt lightning',
  655: 'baal taunt poison', 670: 'diablogeddonfire',
}

/**
 * Canonical 1.13c Missiles.txt rows: all 684 rows of the compiled `missiles.bin` / `Missiles.txt` table,
 * keyed by the lower-case `Missile` name, enriched from `MISSILE_CLT_COLS_113C` so every client column
 * (`pCltDoFunc`, `pCltHitFunc`, `CltSubMissile1..3`, `CltHitSubMissile1..4`, `CltParam1..5`, `cHitPar1..3`,
 * `Range`, `LevRange`, `AnimLen`, `SubLoop`, `SubStart`, `SubStop`, `RandStart`, `CollideType`, `Collision`,
 * `ClientCol`, `CollideKill`, `CollideFriend`, `LastCollide`, `NextHit`, `NextDelay`, `ClientSend`, `Town`,
 * `SrcTown`, `CltSrcTown`, `InitSteps`, `Activate`, `Size`, `LocalBlood`, `xoffset`/`yoffset`/`zoffset`)
 * matches the 1.13c binary table with 0 discrepancies (Issues #1089, #1511, #1512, #1513, #1618).
 */
const canonicalMissilesBacking: Record<string, MissileTxtData> = {}
const missileClassIdToKeyBacking: Record<number, string> = {}
const missilesHydrateListeners = new Set<() => void>()
let missilesDataHydrated = false

export const CANONICAL_113C_MISSILES: Readonly<Record<string, MissileTxtData>> =
  canonicalMissilesBacking

/** Alias of CANONICAL_113C_MISSILES for direct Missiles.txt table lookup. */
export const MISSILE_DATA: Readonly<Record<string, MissileTxtData>> = CANONICAL_113C_MISSILES

/**
 * Lookup from 1.13c Missiles.txt numeric `Id` to canonical missile key.
 */
export const MISSILE_CLASS_ID_TO_KEY: Readonly<Record<number, string>> =
  missileClassIdToKeyBacking

export function isMissilesDataHydrated(): boolean {
  return missilesDataHydrated
}

export function onMissilesDataHydrated(listener: () => void): () => void {
  missilesHydrateListeners.add(listener)
  return () => {
    missilesHydrateListeners.delete(listener)
  }
}

export function hydrateMissilesData(payload: MissilesDataPayload): void {
  for (const key of Object.keys(canonicalMissilesBacking)) {
    delete canonicalMissilesBacking[key]
  }
  for (const key of Object.keys(missileClassIdToKeyBacking)) {
    delete missileClassIdToKeyBacking[Number(key)]
  }
  const out = canonicalMissilesBacking
  for (const [key, raw] of Object.entries(payload)) {
      const clt = MISSILE_CLT_COLS_113C[raw.id]
      if (!clt) {
        out[key] = Object.freeze(raw)
        continue
      }
      const resolveSubName = (subId: number): string | undefined =>
        subId >= 0 && subId < MISSILE_CLT_COLS_113C.length
          ? MISSILE_CLT_COLS_113C[subId]!.name
          : undefined
      const expName = resolveSubName(clt.explosionMissile) ?? ''
      const sub1 = resolveSubName(clt.cltSubMissile[0])
      const sub2 = resolveSubName(clt.cltSubMissile[1])
      const sub3 = resolveSubName(clt.cltSubMissile[2])
      const hitSub1 = resolveSubName(clt.cltHitSubMissile[0])
      const hitSub2 = resolveSubName(clt.cltHitSubMissile[1])
      const hitSub3 = resolveSubName(clt.cltHitSubMissile[2])
      const hitSub4 = resolveSubName(clt.cltHitSubMissile[3])
      const yoffset = raw.id === 664 ? -10 : raw.id === 665 ? -15 : 0
      const zoffset = raw.id === 193 || raw.id === 329 ? -30 : 0
      const merged: Record<string, unknown> = {
        ...raw,
        range: clt.range,
        levRange: clt.levRange,
        animLen: clt.animLen,
        explosionMissile: expName,
        distancePx: raw.vel * clt.range,
        lastCollide: clt.lastCollide,
        clientSend: clt.clientSend,
        town: clt.town,
        srcTown: clt.srcTown,
        cltSrcTown: clt.cltSrcTown,
        initSteps: clt.initSteps,
        activate: clt.activate,
        collideType: clt.collideType,
        collision: clt.collision,
        clientCol: clt.clientCol,
        collideKill: clt.collideKill,
        size: clt.size,
        localBlood: clt.localBlood,
        xoffset: 0,
        yoffset,
        zoffset,
        canSlow: !MISSILE_CAN_SLOW_DISABLED_IDS_113C.has(raw.id),
      }
      const pRow = MISSILE_PARAMS_113C[raw.id]
      if (pRow) {
        for (let i = 0; i < pRow.length; i++) {
          const pv = pRow[i]!
          if (pv !== 0) merged[`param${i + 1}`] = pv
        }
      }
      const cltC1 = MISSILE_CLT_CALC1_113C[raw.id]
      if (cltC1 !== undefined) merged.cltCalc1 = cltC1
      const sHitC1 = MISSILE_SHIT_CALC1_113C[raw.id]
      if (sHitC1 !== undefined) merged.sHitCalc1 = sHitC1
      const hSub1 = MISSILE_HIT_SUB1_113C[raw.id]
      if (hSub1 !== undefined) merged.hitSubMissile1 = hSub1
      if (clt.pCltDoFunc !== 0) {
        merged.pCltDoFunc = clt.pCltDoFunc
      } else {
        delete merged.pCltDoFunc
      }
      if (clt.pCltHitFunc !== 0) {
        merged.pCltHitFunc = clt.pCltHitFunc
      } else {
        delete merged.pCltHitFunc
      }
      if (sub1 !== undefined) merged.cltSubMissile1 = sub1
      else delete merged.cltSubMissile1
      if (sub2 !== undefined) merged.cltSubMissile2 = sub2
      else delete merged.cltSubMissile2
      if (sub3 !== undefined) merged.cltSubMissile3 = sub3
      else delete merged.cltSubMissile3
      if (hitSub1 !== undefined) merged.cltHitSubMissile1 = hitSub1
      else delete merged.cltHitSubMissile1
      if (hitSub2 !== undefined) merged.cltHitSubMissile2 = hitSub2
      else delete merged.cltHitSubMissile2
      if (hitSub3 !== undefined) merged.cltHitSubMissile3 = hitSub3
      else delete merged.cltHitSubMissile3
      if (hitSub4 !== undefined) merged.cltHitSubMissile4 = hitSub4
      else delete merged.cltHitSubMissile4
      for (let i = 0; i < 5; i++) {
        const k = `cltParam${i + 1}`
        const v = clt.cltParam[i]!
        if (v !== 0 || k in raw) merged[k] = v
      }
      for (let i = 0; i < 3; i++) {
        const k = `cHitPar${i + 1}`
        const v = clt.cHitPar[i]!
        if (v !== 0 || k in raw) merged[k] = v
      }
      if (clt.subLoop !== 0) {
        merged.subLoop = clt.subLoop
        if (clt.subStart !== 0 || 'subStart' in raw) {
          merged.subStart = clt.subStart
        } else {
          delete merged.subStart
        }
        merged.subStop = clt.subStop
      } else {
        delete merged.subLoop
        delete merged.subStart
        delete merged.subStop
      }
      if (clt.randStart !== 0) {
        merged.randStart = clt.randStart
      } else {
        delete merged.randStart
      }
      if (clt.nextHit !== 0 || 'nextHit' in raw) {
        merged.nextHit = clt.nextHit
      }
      if (clt.nextDelay !== 0 || 'nextDelay' in raw) {
        merged.nextDelay = clt.nextDelay
      }
      if (clt.collideFriend !== 0) {
        merged.collideFriend = clt.collideFriend
      } else {
        delete merged.collideFriend
      }
      out[key] = Object.freeze(merged as unknown as MissileTxtData)
  }
  for (const [key, data] of Object.entries(canonicalMissilesBacking)) {
    missileClassIdToKeyBacking[data.id] = key
  }
  missilesDataHydrated = true
  for (const listener of missilesHydrateListeners) {
    listener()
  }
}


/**
 * Safely parse an RGB color channel (0..255) with fallback (default 255).
 * Preserves authentic 0 values while mapping empty/unspecified cells to fallback.
 */
export function parseColorChannel(raw: string | undefined, fallback = 255): number {
  if (raw === undefined) return fallback
  const trimmed = raw.trim()
  if (trimmed === '') return fallback
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Parses raw Missiles.txt text into a Map of missile records.
 */
export function parseMissilesTxt(content: string): Map<string, MissileTxtData> {
  const map = new Map<string, MissileTxtData>()
  const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (lines.length < 2) return map
  const headers = lines[0]!.split('\t').map(h => h.trim())
  const col = (name: string) => headers.indexOf(name)

  const missileIdx = col('Missile')
  const idIdx = col('Id')
  const velIdx = col('Vel')
  const maxVelIdx = col('MaxVel')
  const velLevIdx = col('VelLev')
  const accelIdx = col('Accel')
  const rangeIdx = col('Range')
  const levRangeIdx = col('LevRange')
  const celFileIdx = col('CelFile')
  const animLenIdx = col('AnimLen')
  const animSpeedIdx = col('AnimSpeed')
  const loopAnimIdx = col('LoopAnim')
  const subLoopIdx = col('SubLoop')
  const subStartIdx = col('SubStart')
  const subStopIdx = col('SubStop')
  const numDirIdx = col('NumDirections')
  const explIdx = col('ExplosionMissile')
  const lightIdx = col('Light')
  const redIdx = col('Red')
  const greenIdx = col('Green')
  const blueIdx = col('Blue')
  const nextHitIdx = col('NextHit')
  const nextDelayIdx = col('NextDelay')
  const transIdx = col('Trans')
  const progOverlayIdx = col('ProgOverlay')
  const pCltDoFuncIdx = col('pCltDoFunc')
  const pCltHitFuncIdx = col('pCltHitFunc')
  const cltParam1Idx = col('CltParam1')
  const cltParam2Idx = col('CltParam2')
  const cltParam3Idx = col('CltParam3')
  const cltParam4Idx = col('CltParam4')
  const cltParam5Idx = col('CltParam5')
  const cHitPar1Idx = col('cHitPar1')
  const cHitPar2Idx = col('cHitPar2')
  const cHitPar3Idx = col('cHitPar3')
  const cltSubMissile1Idx = col('CltSubMissile1')
  const cltSubMissile2Idx = col('CltSubMissile2')
  const cltSubMissile3Idx = col('CltSubMissile3')
  const cltHitSubMissile1Idx = col('CltHitSubMissile1')
  const cltHitSubMissile2Idx = col('CltHitSubMissile2')
  const cltHitSubMissile3Idx = col('CltHitSubMissile3')
  const cltHitSubMissile4Idx = col('CltHitSubMissile4')
  const collideFriendIdx = col('CollideFriend')
  const holyIdx = col('Holy')
  const canSlowIdx = col('CanSlow')
  const cltCalc1Idx = col('CltCalc1')
  const sHitCalc1Idx = col('SHitCalc1')
  const hitSubMissile1Idx = col('HitSubMissile1')
  const param1Idx = col('Param1')
  const param2Idx = col('Param2')
  const param3Idx = col('Param3')
  const param4Idx = col('Param4')
  const param5Idx = col('Param5')
  const randStartIdx = col('RandStart')
  const lastCollideIdx = col('LastCollide')
  const clientSendIdx = col('ClientSend')
  const townIdx = col('Town')
  const srcTownIdx = col('SrcTown')
  const cltSrcTownIdx = col('CltSrcTown')
  const initStepsIdx = col('InitSteps')
  const activateIdx = col('Activate')
  const collideTypeIdx = col('CollideType')
  const collisionIdx = col('Collision')
  const clientColIdx = col('ClientCol')
  const collideKillIdx = col('CollideKill')
  const sizeIdx = col('Size')
  const localBloodIdx = col('LocalBlood')
  const xoffsetIdx = col('xoffset')
  const yoffsetIdx = col('yoffset')
  const zoffsetIdx = col('zoffset')

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split('\t')
    const name = (cells[missileIdx] ?? '').trim().toLowerCase()
    if (!name || name === 'expansion') continue

    const vel = Number(cells[velIdx] ?? 0) || 0
    const maxVel = Number(cells[maxVelIdx] ?? 0) || vel
    const velLev = velLevIdx !== -1 ? Number(cells[velLevIdx] ?? 0) || 0 : 0
    const accel = accelIdx !== -1 ? Number(cells[accelIdx] ?? 0) || 0 : 0
    const range = Number(cells[rangeIdx] ?? 0) || 0
    const levRange = Number(cells[levRangeIdx] ?? 0) || 0
    const celFile = (cells[celFileIdx] ?? '').trim()
    const animLen = Number(cells[animLenIdx] ?? 0) || 0
    const animSpeed = Number(cells[animSpeedIdx] ?? 0) || 0
    const loopAnim = Number(cells[loopAnimIdx] ?? 0) || 0
    const subLoop = subLoopIdx !== -1 ? Number(cells[subLoopIdx] ?? 0) || 0 : 0
    const subStart = subStartIdx !== -1 ? Number(cells[subStartIdx] ?? 0) || 0 : 0
    const subStop = subStopIdx !== -1 ? Number(cells[subStopIdx] ?? 0) || 0 : 0
    const numDirections = Number(cells[numDirIdx] ?? 0) || 1
    const explosionMissile = (cells[explIdx] ?? '').trim().toLowerCase()
    const light = Number(cells[lightIdx] ?? 0) || 0
    const red = parseColorChannel(cells[redIdx])
    const green = parseColorChannel(cells[greenIdx])
    const blue = parseColorChannel(cells[blueIdx])
    const nextHit = Number(cells[nextHitIdx] ?? 0) || 0
    const nextDelay = Number(cells[nextDelayIdx] ?? 0) || 0
    const trans = Number(cells[transIdx] ?? 0) || 0
    const progOverlay = progOverlayIdx !== -1 ? (cells[progOverlayIdx] ?? '').trim().toLowerCase() : ''
    const pCltDoFunc = pCltDoFuncIdx !== -1 ? Number(cells[pCltDoFuncIdx] ?? 0) || 0 : 0
    const pCltHitFunc = pCltHitFuncIdx !== -1 ? Number(cells[pCltHitFuncIdx] ?? 0) || 0 : 0
    const cltParam1 = cltParam1Idx !== -1 ? Number(cells[cltParam1Idx] ?? 0) || 0 : 0
    const cltParam2 = cltParam2Idx !== -1 ? Number(cells[cltParam2Idx] ?? 0) || 0 : 0
    const cltParam3 = cltParam3Idx !== -1 ? Number(cells[cltParam3Idx] ?? 0) || 0 : 0
    const cltParam4 = cltParam4Idx !== -1 ? Number(cells[cltParam4Idx] ?? 0) || 0 : 0
    const cltParam5 = cltParam5Idx !== -1 ? Number(cells[cltParam5Idx] ?? 0) || 0 : 0
    const cHitPar1 = cHitPar1Idx !== -1 ? Number(cells[cHitPar1Idx] ?? 0) || 0 : 0
    const cHitPar2 = cHitPar2Idx !== -1 ? Number(cells[cHitPar2Idx] ?? 0) || 0 : 0
    const cHitPar3 = cHitPar3Idx !== -1 ? Number(cells[cHitPar3Idx] ?? 0) || 0 : 0
    const cltSubMissile1 = cltSubMissile1Idx !== -1 ? (cells[cltSubMissile1Idx] ?? '').trim().toLowerCase() : ''
    const cltSubMissile2 = cltSubMissile2Idx !== -1 ? (cells[cltSubMissile2Idx] ?? '').trim().toLowerCase() : ''
    const cltSubMissile3 = cltSubMissile3Idx !== -1 ? (cells[cltSubMissile3Idx] ?? '').trim().toLowerCase() : ''
    const cltHitSubMissile1 = cltHitSubMissile1Idx !== -1 ? (cells[cltHitSubMissile1Idx] ?? '').trim().toLowerCase() : ''
    const cltHitSubMissile2 = cltHitSubMissile2Idx !== -1 ? (cells[cltHitSubMissile2Idx] ?? '').trim().toLowerCase() : ''
    const cltHitSubMissile3 = cltHitSubMissile3Idx !== -1 ? (cells[cltHitSubMissile3Idx] ?? '').trim().toLowerCase() : ''
    const cltHitSubMissile4 = cltHitSubMissile4Idx !== -1 ? (cells[cltHitSubMissile4Idx] ?? '').trim().toLowerCase() : ''
    const collideFriend = collideFriendIdx !== -1 ? Number(cells[collideFriendIdx] ?? 0) || 0 : 0
    const holy = holyIdx !== -1 ? Number(cells[holyIdx] ?? 0) || 0 : 0
    const canSlow = canSlowIdx !== -1 ? Number(cells[canSlowIdx] ?? 0) !== 0 : true
    const cltCalc1 = cltCalc1Idx !== -1 ? (cells[cltCalc1Idx] ?? '').trim() : ''
    const sHitCalc1 = sHitCalc1Idx !== -1 ? (cells[sHitCalc1Idx] ?? '').trim() : ''
    const hitSubMissile1 = hitSubMissile1Idx !== -1 ? (cells[hitSubMissile1Idx] ?? '').trim().toLowerCase() : ''
    const param1 = param1Idx !== -1 ? Number(cells[param1Idx] ?? 0) || 0 : 0
    const param2 = param2Idx !== -1 ? Number(cells[param2Idx] ?? 0) || 0 : 0
    const param3 = param3Idx !== -1 ? Number(cells[param3Idx] ?? 0) || 0 : 0
    const param4 = param4Idx !== -1 ? Number(cells[param4Idx] ?? 0) || 0 : 0
    const param5 = param5Idx !== -1 ? Number(cells[param5Idx] ?? 0) || 0 : 0
    const randStart = randStartIdx !== -1 ? Number(cells[randStartIdx] ?? 0) || 0 : 0
    const lastCollide = lastCollideIdx !== -1 ? Number(cells[lastCollideIdx] ?? 0) !== 0 : false
    const clientSend = clientSendIdx !== -1 ? Number(cells[clientSendIdx] ?? 0) !== 0 : false
    const town = townIdx !== -1 ? Number(cells[townIdx] ?? 0) !== 0 : false
    const srcTown = srcTownIdx !== -1 ? Number(cells[srcTownIdx] ?? 0) !== 0 : false
    const cltSrcTown = cltSrcTownIdx !== -1 ? Number(cells[cltSrcTownIdx] ?? 0) || 0 : 0
    const initSteps = initStepsIdx !== -1 ? Number(cells[initStepsIdx] ?? 0) || 0 : 0
    const activate = activateIdx !== -1 ? Number(cells[activateIdx] ?? 0) || 0 : 0
    const collideType = collideTypeIdx !== -1 ? Number(cells[collideTypeIdx] ?? 0) || 0 : 0
    const collision = collisionIdx !== -1 ? Number(cells[collisionIdx] ?? 0) || 0 : 0
    const clientCol = clientColIdx !== -1 ? Number(cells[clientColIdx] ?? 0) || 0 : 0
    const collideKill = collideKillIdx !== -1 ? Number(cells[collideKillIdx] ?? 0) || 0 : 0
    const size = sizeIdx !== -1 ? Number(cells[sizeIdx] ?? 0) || 0 : 0
    const localBlood = localBloodIdx !== -1 ? Number(cells[localBloodIdx] ?? 0) || 0 : 0
    const xoffset = xoffsetIdx !== -1 ? Number(cells[xoffsetIdx] ?? 0) || 0 : 0
    const yoffset = yoffsetIdx !== -1 ? Number(cells[yoffsetIdx] ?? 0) || 0 : 0
    const zoffset = zoffsetIdx !== -1 ? Number(cells[zoffsetIdx] ?? 0) || 0 : 0

    const rec: MissileTxtData = {
      name,
      id: Number(cells[idIdx] ?? 0) || 0,
      vel,
      maxVel,
      ...(velLev !== 0 ? { velLev } : {}),
      ...(accel !== 0 ? { accel } : {}),
      range,
      levRange,
      celFile,
      animLen,
      animSpeed,
      loopAnim,
      ...(subLoop !== 0 ? { subLoop } : {}),
      ...(subStart !== 0 ? { subStart } : {}),
      ...(subStop !== 0 ? { subStop } : {}),
      numDirections,
      explosionMissile,
      light,
      red,
      green,
      blue,
      nextHit,
      nextDelay,
      trans,
      ...(progOverlay !== '' ? { progOverlay } : {}),
      ...(pCltDoFunc !== 0 ? { pCltDoFunc } : {}),
      ...(pCltHitFunc !== 0 ? { pCltHitFunc } : {}),
      ...(cltParam1 !== 0 ? { cltParam1 } : {}),
      ...(cltParam2 !== 0 ? { cltParam2 } : {}),
      ...(cltParam3 !== 0 ? { cltParam3 } : {}),
      ...(cltParam4 !== 0 ? { cltParam4 } : {}),
      ...(cltParam5 !== 0 ? { cltParam5 } : {}),
      ...(cHitPar1 !== 0 ? { cHitPar1 } : {}),
      ...(cHitPar2 !== 0 ? { cHitPar2 } : {}),
      ...(cHitPar3 !== 0 ? { cHitPar3 } : {}),
      ...(cltSubMissile1 !== '' ? { cltSubMissile1 } : {}),
      ...(cltSubMissile2 !== '' ? { cltSubMissile2 } : {}),
      ...(cltSubMissile3 !== '' ? { cltSubMissile3 } : {}),
      ...(cltHitSubMissile1 !== '' ? { cltHitSubMissile1 } : {}),
      ...(cltHitSubMissile2 !== '' ? { cltHitSubMissile2 } : {}),
      ...(cltHitSubMissile3 !== '' ? { cltHitSubMissile3 } : {}),
      ...(cltHitSubMissile4 !== '' ? { cltHitSubMissile4 } : {}),
      ...(collideFriend !== 0 ? { collideFriend } : {}),
      ...(holy !== 0 ? { holy } : {}),
      canSlow,
      ...(cltCalc1 !== '' ? { cltCalc1 } : {}),
      ...(sHitCalc1 !== '' ? { sHitCalc1 } : {}),
      ...(hitSubMissile1 !== '' ? { hitSubMissile1 } : {}),
      ...(param1 !== 0 ? { param1 } : {}),
      ...(param2 !== 0 ? { param2 } : {}),
      ...(param3 !== 0 ? { param3 } : {}),
      ...(param4 !== 0 ? { param4 } : {}),
      ...(param5 !== 0 ? { param5 } : {}),
      ...(randStart !== 0 ? { randStart } : {}),
      lastCollide,
      clientSend,
      town,
      srcTown,
      cltSrcTown,
      initSteps,
      activate,
      collideType,
      collision,
      clientCol,
      collideKill,
      size,
      localBlood,
      xoffset,
      yoffset,
      zoffset,
      speedPxPerSec: vel * 25,
      distancePx: vel * range,
    }
    map.set(name, rec)
  }
  return map
}

/**
 * Extracts missile speed and flight distance from a Missiles.txt table or parsed records.
 */
export function getMissileTxtData(
  missileName: string,
  missilesSource?:
    | Map<string, MissileTxtData>
    | { rows: readonly Readonly<Record<string, string>>[] }
    | { header: readonly string[]; rows: readonly (readonly string[])[] }
    | string
    | undefined,
): MissileTxtData {
  const key = missileName.trim().toLowerCase()
  if (!missilesSource) {
    const canonical = CANONICAL_113C_MISSILES[key]
    if (!canonical) {
      throw new Error(`Unknown missile "${missileName}" in Missiles.txt`)
    }
    return canonical
  }

  if (typeof missilesSource === 'string') {
    const parsed = parseMissilesTxt(missilesSource)
    return parsed.get(key) ?? getMissileTxtData(missileName, undefined)
  }

  if (missilesSource instanceof Map) {
    return missilesSource.get(key) ?? getMissileTxtData(missileName, undefined)
  }

  // D2Table ({ header, rows })
  if ('header' in missilesSource && Array.isArray((missilesSource as any).header)) {
    const t = missilesSource as { header: readonly string[]; rows: readonly (readonly string[])[] }
    const mIdx = t.header.indexOf('Missile')
    if (mIdx !== -1) {
      const row = t.rows.find(r => (r[mIdx] ?? '').trim().toLowerCase() === key)
      if (row) {
        const vel = Number(row[t.header.indexOf('Vel')] ?? 0) || 0
        const maxVel = Number(row[t.header.indexOf('MaxVel')] ?? 0) || vel
        const velLevColIdx = t.header.indexOf('VelLev')
        const velLev = velLevColIdx !== -1 ? Number(row[velLevColIdx] ?? 0) || 0 : 0
        const accelColIdx = t.header.indexOf('Accel')
        const accel = accelColIdx !== -1 ? Number(row[accelColIdx] ?? 0) || 0 : 0
        const range = Number(row[t.header.indexOf('Range')] ?? 0) || 0
        const levRange = Number(row[t.header.indexOf('LevRange')] ?? 0) || 0
        const celFile = (row[t.header.indexOf('CelFile')] ?? '').trim()
        const animLen = Number(row[t.header.indexOf('AnimLen')] ?? 0) || 0
        const animSpeed = Number(row[t.header.indexOf('AnimSpeed')] ?? 0) || 0
        const loopAnim = Number(row[t.header.indexOf('LoopAnim')] ?? 0) || 0
        const numDirections = Number(row[t.header.indexOf('NumDirections')] ?? 0) || 1
        const explosionMissile = (row[t.header.indexOf('ExplosionMissile')] ?? '').trim()
        const light = Number(row[t.header.indexOf('Light')] ?? 0) || 0
        const red = parseColorChannel(row[t.header.indexOf('Red')])
        const green = parseColorChannel(row[t.header.indexOf('Green')])
        const blue = parseColorChannel(row[t.header.indexOf('Blue')])
        const transColIdx = t.header.indexOf('Trans')
        const trans = transColIdx !== -1 ? Number(row[transColIdx] ?? 0) || 0 : 0
        return {
          name: key,
          id: Number(row[t.header.indexOf('Id')] ?? 0) || 0,
          vel,
          maxVel,
          ...(velLev !== 0 ? { velLev } : {}),
          ...(accel !== 0 ? { accel } : {}),
          range,
          levRange,
          celFile,
          animLen,
          animSpeed,
          loopAnim,
          numDirections,
          explosionMissile,
          light,
          red,
          green,
          blue,
          trans,
          speedPxPerSec: vel * 25,
          distancePx: vel * range,
        }
      }
    }
  }

  // DataTable ({ rows: Record<string, string>[] })
  if ('rows' in missilesSource && !('header' in missilesSource)) {
    const tableRows = missilesSource.rows as readonly Readonly<Record<string, string>>[]
    const row = tableRows.find(
      r => (r['Missile'] ?? r['missile'] ?? '').trim().toLowerCase() === key,
    )
    if (row) {
      const vel = Number(row['Vel'] ?? row['vel'] ?? 0) || 0
      const maxVel = Number(row['MaxVel'] ?? row['maxvel'] ?? 0) || vel
      const velLev = Number(row['VelLev'] ?? row['vellev'] ?? 0) || 0
      const accel = Number(row['Accel'] ?? row['accel'] ?? 0) || 0
      const range = Number(row['Range'] ?? row['range'] ?? 0) || 0
      const levRange = Number(row['LevRange'] ?? row['levrange'] ?? 0) || 0
      const celFile = (row['CelFile'] ?? row['celfile'] ?? '').trim()
      const animLen = Number(row['AnimLen'] ?? row['animlen'] ?? 0) || 0
      const animSpeed = Number(row['AnimSpeed'] ?? row['animspeed'] ?? 0) || 0
      const loopAnim = Number(row['LoopAnim'] ?? row['loopanim'] ?? 0) || 0
      const numDirections = Number(row['NumDirections'] ?? row['numdirections'] ?? 0) || 1
      const explosionMissile = (row['ExplosionMissile'] ?? row['explosionmissile'] ?? '').trim()
      const light = Number(row['Light'] ?? row['light'] ?? 0) || 0
      const red = parseColorChannel(row['Red'] ?? row['red'])
      const green = parseColorChannel(row['Green'] ?? row['green'])
      const blue = parseColorChannel(row['Blue'] ?? row['blue'])
      const trans = Number(row['Trans'] ?? row['trans'] ?? 0) || 0
      return {
        name: key,
        id: Number(row['Id'] ?? row['id'] ?? 0) || 0,
        vel,
        maxVel,
        ...(velLev !== 0 ? { velLev } : {}),
        ...(accel !== 0 ? { accel } : {}),
        range,
        levRange,
        celFile,
        animLen,
        animSpeed,
        loopAnim,
        numDirections,
        explosionMissile,
        light,
        red,
        green,
        blue,
        trans,
        speedPxPerSec: vel * 25,
        distancePx: vel * range,
      }
    }
  }

  return getMissileTxtData(missileName, undefined)
}

/**
 * Data extracted from Diablo II 1.13c Overlay.txt for visual overlay effects.
 */
export interface OverlayTxtData {
  readonly id?: number
  readonly overlay: string
  readonly filename: string
  readonly frames: number
  readonly animRate: number
  readonly trans: number
  readonly preDraw: boolean
  readonly initRadius: number
  readonly radius: number
  readonly red: number
  readonly green: number
  readonly blue: number
  readonly numDirections?: number
  readonly xOffset?: number
  readonly yOffset?: number
  readonly height1?: number
  readonly height2?: number
  readonly height3?: number
  readonly height4?: number
}

/**
 * Every Diablo II 1.13c `Overlay.txt` row (293 compiled `overlay.bin` records, OVERLAY_TXT_ROWS), keyed by the
 * lower-cased row name. Generated from the table — never hand-written — so frames / AnimRate / Trans / PreDraw /
 * light / offsets always equal the 1.13c data (Issues #1067, #1068).
 */
export const CANONICAL_113C_OVERLAYS: Readonly<Record<string, OverlayTxtData>> = Object.freeze(
  Object.fromEntries(
    OVERLAY_TXT_ROWS.map((r, id): [string, OverlayTxtData] => [
      r.name.trim().toLowerCase(),
      Object.freeze({
        id,
        overlay: r.name,
        filename: r.filename,
        frames: r.frames,
        animRate: r.animRate,
        trans: r.trans,
        preDraw: r.preDraw !== 0,
        initRadius: r.initRadius,
        radius: r.radius,
        red: r.red,
        green: r.green,
        blue: r.blue,
        numDirections: r.numDirections,
        xOffset: r.xOffset,
        yOffset: r.yOffset,
        height1: r.height[0],
        height2: r.height[1],
        height3: r.height[2],
        height4: r.height[3],
      }),
    ]),
  ),
)

/** The 1.13c `Overlay.txt` row for `overlayName` (case-insensitive row name), or `undefined`. */
export function findOverlayTxtData(overlayName: string): OverlayTxtData | undefined {
  return CANONICAL_113C_OVERLAYS[overlayName.trim().toLowerCase()]
}

/**
 * Parses raw Overlay.txt text into a Map of overlay records.
 */
export function parseOverlayTxt(content: string): Map<string, OverlayTxtData> {
  const map = new Map<string, OverlayTxtData>()
  const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (lines.length < 2) return map
  const headers = lines[0]!.split('\t').map(h => h.trim())
  const col = (name: string) => headers.findIndex(h => h.toLowerCase() === name.toLowerCase())

  const overlayIdx = col('overlay')
  const filenameIdx = col('Filename')
  const framesIdx = col('Frames')
  const animRateIdx = col('AnimRate')
  const transIdx = col('Trans')
  const preDrawIdx = col('PreDraw')
  const initRadiusIdx = col('InitRadius')
  const radiusIdx = col('Radius')
  const redIdx = col('Red')
  const greenIdx = col('Green')
  const blueIdx = col('Blue')
  const numDirIdx = col('NumDirections')
  const xOffsetIdx = col('Xoffset')
  const yOffsetIdx = col('Yoffset')

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split('\t')
    const rawName = (cells[overlayIdx] ?? '').trim()
    const name = rawName.toLowerCase()
    if (!name || name === 'expansion') continue

    const filename = (cells[filenameIdx] ?? '').trim()
    const frames = Number(cells[framesIdx] ?? 1) || 1
    const animRate = Number(cells[animRateIdx] ?? 16) || 16
    const trans = Number(cells[transIdx] ?? 0) || 0
    const preDraw = Number(cells[preDrawIdx] ?? 0) !== 0
    const initRadius = Number(cells[initRadiusIdx] ?? 0) || 0
    const radius = Number(cells[radiusIdx] ?? 0) || 0
    const red = parseColorChannel(cells[redIdx])
    const green = parseColorChannel(cells[greenIdx])
    const blue = parseColorChannel(cells[blueIdx])
    const numDirections = Number(cells[numDirIdx] ?? 1) || 1
    const xOffset = Number(cells[xOffsetIdx] ?? 0) || 0
    const yOffset = Number(cells[yOffsetIdx] ?? 0) || 0

    const rec: OverlayTxtData = {
      overlay: rawName,
      filename,
      frames,
      animRate,
      trans,
      preDraw,
      initRadius,
      radius,
      red,
      green,
      blue,
      numDirections,
      xOffset,
      yOffset,
    }
    map.set(name, rec)
    if (filename) {
      map.set(filename.toLowerCase(), rec)
    }
  }
  return map
}

/**
 * Extracts overlay data from an Overlay.txt table or parsed records.
 */
export function getOverlayTxtData(
  overlayName: string,
  overlaySource?:
    | Map<string, OverlayTxtData>
    | { rows: readonly Readonly<Record<string, string>>[] }
    | { header: readonly string[]; rows: readonly (readonly string[])[] }
    | string
    | undefined,
): OverlayTxtData {
  const key = overlayName.trim().toLowerCase()
  if (!overlaySource) {
    const row = CANONICAL_113C_OVERLAYS[key]
    if (row === undefined) {
      // Anti-silent-failure (Issue #1068): an unknown name is an invented token, never a fabricated row.
      throw new Error(`getOverlayTxtData: '${overlayName}' is not a 1.13c Overlay.txt row`)
    }
    return row
  }

  if (typeof overlaySource === 'string') {
    const parsed = parseOverlayTxt(overlaySource)
    return parsed.get(key) ?? getOverlayTxtData(overlayName, undefined)
  }

  if (overlaySource instanceof Map) {
    return overlaySource.get(key) ?? getOverlayTxtData(overlayName, undefined)
  }

  // D2Table ({ header, rows })
  if ('header' in overlaySource && Array.isArray((overlaySource as any).header)) {
    const t = overlaySource as { header: readonly string[]; rows: readonly (readonly string[])[] }
    const oIdx = t.header.indexOf('Overlay')
    const fIdx = t.header.indexOf('Filename')
    const row = t.rows.find(
      r => (oIdx !== -1 && (r[oIdx] ?? '').trim().toLowerCase() === key) ||
           (fIdx !== -1 && (r[fIdx] ?? '').trim().toLowerCase() === key),
    )
    if (row) {
      return {
        overlay: oIdx !== -1 ? (row[oIdx] ?? key).trim() : key,
        filename: fIdx !== -1 ? (row[fIdx] ?? '').trim() : '',
        frames: Number(row[t.header.indexOf('Frames')] ?? 1) || 1,
        animRate: Number(row[t.header.indexOf('AnimRate')] ?? 16) || 16,
        trans: Number(row[t.header.indexOf('Trans')] ?? 0) || 0,
        preDraw: Number(row[t.header.indexOf('PreDraw')] ?? 0) !== 0,
        initRadius: Number(row[t.header.indexOf('InitRadius')] ?? 0) || 0,
        radius: Number(row[t.header.indexOf('Radius')] ?? 0) || 0,
        red: parseColorChannel(row[t.header.indexOf('Red')]),
        green: parseColorChannel(row[t.header.indexOf('Green')]),
        blue: parseColorChannel(row[t.header.indexOf('Blue')]),
        numDirections: Number(row[t.header.indexOf('NumDirections')] ?? 1) || 1,
        xOffset: Number(row[t.header.indexOf('Xoffset')] ?? 0) || 0,
        yOffset: Number(row[t.header.indexOf('Yoffset')] ?? 0) || 0,
      }
    }
  }

  // DataTable ({ rows: Record<string, string>[] })
  if ('rows' in overlaySource && !('header' in overlaySource)) {
    const tableRows = overlaySource.rows as readonly Readonly<Record<string, string>>[]
    const row = tableRows.find(
      r => (r['overlay'] ?? r['Overlay'] ?? '').trim().toLowerCase() === key ||
           (r['Filename'] ?? r['filename'] ?? '').trim().toLowerCase() === key,
    )
    if (row) {
      return {
        overlay: (row['overlay'] ?? row['Overlay'] ?? key).trim(),
        filename: (row['Filename'] ?? row['filename'] ?? '').trim(),
        frames: Number(row['Frames'] ?? row['frames'] ?? 1) || 1,
        animRate: Number(row['AnimRate'] ?? row['animrate'] ?? 16) || 16,
        trans: Number(row['Trans'] ?? row['trans'] ?? 0) || 0,
        preDraw: Number(row['PreDraw'] ?? row['predraw'] ?? 0) !== 0,
        initRadius: Number(row['InitRadius'] ?? row['initradius'] ?? 0) || 0,
        radius: Number(row['Radius'] ?? row['radius'] ?? 0) || 0,
        red: parseColorChannel(row['Red'] ?? row['red']),
        green: parseColorChannel(row['Green'] ?? row['green']),
        blue: parseColorChannel(row['Blue'] ?? row['blue']),
        numDirections: Number(row['NumDirections'] ?? row['numdirections'] ?? 1) || 1,
        xOffset: Number(row['Xoffset'] ?? row['xoffset'] ?? 0) || 0,
        yOffset: Number(row['Yoffset'] ?? row['yoffset'] ?? 0) || 0,
      }
    }
  }

  return getOverlayTxtData(overlayName, undefined)
}

/**
 * An active unit overlay in the world (e.g. cast overlay, aura, buff visual).
 */
export interface ActiveOverlay {
  readonly id: string
  readonly overlayName: string
  readonly casterId: string
  x: number
  y: number
  frame: number
  readonly maxFrames: number
  readonly animRate: number
  readonly preDraw: boolean
  readonly trans: number
  readonly lightRadius: number
  readonly lightColor: readonly [number, number, number]
  expired: boolean
  readonly loop?: boolean | undefined
  readonly targetMonsterIndex?: number | undefined
  readonly isAura?: boolean | undefined
  readonly auraSkillId?: number | undefined
  readonly isCastOverlay?: boolean | undefined
  readonly isStateOverlay?: boolean | undefined
  readonly stateGroup?: number | undefined
}

export interface CreateActiveOverlayOptions {
  readonly id?: string | undefined
  readonly loop?: boolean | undefined
  readonly targetMonsterIndex?: number | undefined
  readonly isAura?: boolean | undefined
  readonly auraSkillId?: number | undefined
  readonly isCastOverlay?: boolean | undefined
  readonly isStateOverlay?: boolean | undefined
  readonly stateGroup?: number | undefined
}

let overlaySeqCounter = 0

export function resetOverlaySeqCounter(): void {
  overlaySeqCounter = 0
}

const reportedInventedOverlayTokens = new Set<string>()

/**
 * Runtime overlay lookup for the attach/spawn paths: the real Overlay.txt row, or — for a legacy invented token that is
 * not an Overlay.txt row (tracked by Issue #1069, which replaces every such call site with the real row) — a loudly
 * reported neutral placeholder (no light, 1-frame-per-tick default timing) so one bad token cannot abort a frame.
 * Callers that need the authoritative row must use {@link getOverlayTxtData}, which throws on unknown names.
 */
export function resolveRuntimeOverlayTxtData(
  overlayName: string,
  overlaySource?: Map<string, OverlayTxtData> | string,
): OverlayTxtData {
  try {
    return getOverlayTxtData(overlayName, overlaySource)
  } catch (err) {
    const key = overlayName.trim().toLowerCase()
    if (!reportedInventedOverlayTokens.has(key)) {
      reportedInventedOverlayTokens.add(key)
      console.error(`[overlay] ${(err as Error).message} (invented token, Issue #1069)`)
    }
    return {
      overlay: overlayName,
      filename: overlayName,
      frames: 14,
      animRate: 16,
      trans: 3,
      preDraw: false,
      initRadius: 0,
      radius: 0,
      red: 255,
      green: 255,
      blue: 255,
    }
  }
}

/**
 * Creates an ActiveOverlay entity initialized at the caster's coordinates.
 */
export function createActiveOverlay(
  overlayName: string,
  caster: { x: number; y: number },
  casterId = 'player',
  overlaySource?: Map<string, OverlayTxtData> | string,
  options?: CreateActiveOverlayOptions,
): ActiveOverlay {
  const data = resolveRuntimeOverlayTxtData(overlayName, overlaySource)
  const cleanName = overlayName.trim().toLowerCase()
  const isColdArmor = ['frozenarmor', 'shiverarmor', 'chillingarmor', 'chillarmor'].includes(cleanName)
  const isKnownState = [
    'frozenarmor',
    'shiverarmor',
    'chillingarmor',
    'chillarmor',
    'energyshield',
    'enchant',
    'thunderstormback',
    'cyclonearmor',
    'cyclone_armor',
    'cyclonearmor1front',
    'cyclonearmor2front',
    'cyclonearmor3front',
  ].includes(cleanName)
  const isStateOverlay = options?.isStateOverlay ?? isKnownState
  const isCastOverlay = options?.isCastOverlay ?? (!isStateOverlay && !options?.isAura)
  const stateGroup = options?.stateGroup ?? (isColdArmor ? 1 : 0)

  return {
    id: options?.id ?? `overlay_${overlayName}_${++overlaySeqCounter}`,
    overlayName: data.overlay,
    casterId,
    x: caster.x,
    y: caster.y,
    frame: 0,
    maxFrames: data.frames,
    animRate: data.animRate,
    preDraw: data.preDraw,
    trans: data.trans,
    lightRadius: data.radius,
    lightColor: [data.red, data.green, data.blue] as const,
    expired: false,
    loop: options?.loop,
    targetMonsterIndex: options?.targetMonsterIndex,
    isAura: options?.isAura,
    auraSkillId: options?.auraSkillId,
    isCastOverlay,
    isStateOverlay,
    stateGroup,
  }
}

/**
 * Authentic Diablo II v1.13c Paladin aura overlay parts, resolved from the data chain
 * Skills.txt `aurastate` -> States.txt `overlay1` / `overlay2` -> Overlay.txt row name.
 * - 13 auras have TWO visible parts: front (Overlay.txt PreDraw=0) + back (PreDraw=1).
 * - 7 auras are a single visible ring. States.txt also lists a second Overlay.txt row whose
 *   Filename is `null` (convictionfront, meditationback, redemptionfront: 2 empty frames) for
 *   Conviction / Meditation / Redemption; those rows draw nothing and are therefore not spawned.
 * Every name here is a real Overlay.txt row (CANONICAL_113C_OVERLAYS), never an invented token (Issue #1069).
 */
export const PALADIN_AURA_OVERLAY_PARTS: Readonly<Record<number, readonly string[]>> = Object.freeze({
  98: ['aura_might_front', 'aura_might_back'], // Might -> state might
  99: ['aura_prayer_front', 'aura_prayer_back'], // Prayer -> state prayer
  100: ['aura_resistfire'], // Resist Fire -> state resistfire
  102: ['aura_holyfire_front', 'aura_holyfire_back'], // Holy Fire -> state holyfire
  103: ['aura_thorns_front', 'aura_thorns_back'], // Thorns -> state thorns
  104: ['aura_defiance_front', 'aura_defiance_back'], // Defiance -> state defiance
  105: ['aura_resistcold'], // Resist Cold -> state resistcold
  108: ['blessedaimfront', 'blessedaimback'], // Blessed Aim -> state blessedaim
  109: ['cleansingfront', 'cleansingback'], // Cleansing -> state cleansing
  110: ['aura_resistlight'], // Resist Lightning -> state resistlight
  113: ['concentrationfront', 'concentrationback'], // Concentration -> state concentration
  114: ['holyfreeze'], // Holy Freeze -> state holywind
  115: ['staminafront', 'staminaback'], // Vigor -> state stamina
  118: ['holyshockfront', 'holyshockback'], // Holy Shock -> state holyshock
  119: ['sanctuaryfront', 'sanctuaryback'], // Sanctuary -> state sanctuary
  120: ['meditationfront'], // Meditation -> state meditation (meditationback Filename=null)
  122: ['fanaticismfront', 'fanaticismback'], // Fanaticism -> state fanaticism
  123: ['convictionback'], // Conviction -> state conviction (convictionfront Filename=null)
  124: ['redemptionback'], // Redemption -> state redemption (redemptionfront Filename=null)
  125: ['aura_resistall_front', 'aura_resistall_back'], // Salvation -> state resistall
})

/** Canonical 1.13c primary (first visible) Overlay.txt row for every Paladin aura skill (IDs 98..125). */
export const PALADIN_AURA_OVERLAYS: Readonly<Record<number, string>> = Object.freeze(
  Object.fromEntries(
    Object.entries(PALADIN_AURA_OVERLAY_PARTS).map(([id, parts]): [string, string] => [id, parts[0]!]),
  ),
)

export const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set(
  Object.keys(PALADIN_AURA_OVERLAYS).map(Number),
)

export function isAuraSkill(skillId: number): boolean {
  return PALADIN_AURA_SKILL_IDS.has(skillId)
}

export function getAuraOverlayName(skillId: number): string | null {
  return PALADIN_AURA_OVERLAYS[skillId] ?? null
}

export function getAuraOverlayNames(skillId: number): readonly string[] {
  return PALADIN_AURA_OVERLAY_PARTS[skillId] ?? (PALADIN_AURA_OVERLAYS[skillId] ? [PALADIN_AURA_OVERLAYS[skillId]] : [])
}

const SKILL_OVERLAY_ROW_BY_ID_113C: ReadonlyMap<number, SkillOverlayRow113c> = new Map(
  SKILL_OVERLAY_ROWS_113C.map(r => [r.id, r] as const),
)

const normalizeSkillName113c = (name: string): string => name.toLowerCase().replace(/[\s_-]/g, '')

const SKILL_OVERLAY_ROW_BY_NAME_113C: ReadonlyMap<string, SkillOverlayRow113c> = new Map(
  SKILL_OVERLAY_ROWS_113C.map(r => [normalizeSkillName113c(r.skill), r] as const),
)

/** The generated 1.13c Skills.txt overlay row (castoverlay / prgoverlay / cltstfunc) for a skill id, if any. */
export function getSkillOverlayRow113c(skillId: number): SkillOverlayRow113c | undefined {
  return SKILL_OVERLAY_ROW_BY_ID_113C.get(skillId)
}

/** Sorceress (Skills.txt ids 36-65) `castoverlay` column, derived from the generated Skills.txt table. */
export const SORCERESS_SKILL_CAST_OVERLAYS: Readonly<Record<number, string>> = Object.freeze(
  Object.fromEntries(
    SKILL_OVERLAY_ROWS_113C.filter(r => r.id >= 36 && r.id <= 65 && r.castOverlay !== '').map(r => [
      r.id,
      r.castOverlay,
    ]),
  ),
)

/**
 * Skills.txt `castoverlay` (+0x106) for a skill id (number or numeric string) or Skills.txt `skill` name
 * (case / space / underscore insensitive). Read straight from the generated 1.13c table for all 357 rows,
 * including monster skills (Issue #1066); `prgoverlay` is NOT a cast overlay (Issue #1065).
 */
export function getSkillCastOverlay(skillId: number | string): string | undefined {
  let row: SkillOverlayRow113c | undefined
  if (typeof skillId === 'number') {
    row = SKILL_OVERLAY_ROW_BY_ID_113C.get(skillId)
  } else {
    const num = parseInt(skillId, 10)
    row = !Number.isNaN(num)
      ? SKILL_OVERLAY_ROW_BY_ID_113C.get(num)
      : SKILL_OVERLAY_ROW_BY_NAME_113C.get(normalizeSkillName113c(skillId.trim()))
  }
  return row !== undefined && row.castOverlay !== '' ? row.castOverlay : undefined
}


export interface SkillExecutionContext {
  readonly caster: CombatPlayer
  readonly target?: { x: number; y: number; id?: string } | undefined
  readonly skillLevel: number       // effective level: hardPoints + softPoints
  readonly hardPoints?: number | undefined       // base points blvl: 0..20 (for synergy evaluation)
  readonly synergyMultiplier?: number | undefined // computed from skill-tree
}

export type SkillType =
  | 'projectile'
  | 'melee'
  | 'area'
  | 'buff'
  | 'curse'
  | 'movement'
  | 'summon'
  | 'aura'
  | 'passive'

export interface Batch1SkillDef {
  readonly id: number
  readonly name: string
  readonly classCode: CharacterClassCode
  readonly charClass: string
  readonly type: SkillType
  readonly mana: number
  readonly lvlmana: number
  readonly minmana: number
  readonly manashift: number
  readonly delay: number
  readonly hitshift: number
  readonly emin: number
  readonly emax: number
  readonly elev1: number
  readonly elev2: number
  readonly elev3: number
  readonly elev4: number
  readonly elev5: number
  readonly emaxlev1?: number
  readonly emaxlev2?: number
  readonly emaxlev3?: number
  readonly emaxlev4?: number
  readonly emaxlev5?: number
  readonly srcDamage: number
  readonly range?: number
  readonly speed?: number
  readonly castOverlay?: string
  readonly srvdofunc?: number | undefined
  readonly castDelay?: number | undefined
}

export const BATCH1_SKILLS: Readonly<Record<number, Batch1SkillDef>> = Object.freeze({
  // Amazon (5 skills)
  6: { id: 6, name: 'Magic Arrow', classCode: 'ama', charClass: 'amazon', type: 'projectile', mana: 12, lvlmana: -1, minmana: 0, manashift: 5, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128, range: 480, speed: 600 },
  7: { id: 7, name: 'Fire Arrow', classCode: 'ama', charClass: 'amazon', type: 'projectile', mana: 24, lvlmana: 1, minmana: 1, manashift: 5, delay: 0, hitshift: 8, emin: 1, emax: 4, elev1: 2, elev2: 3, elev3: 6, elev4: 12, elev5: 24, emaxlev1: 2, emaxlev2: 3, emaxlev3: 7, emaxlev4: 14, emaxlev5: 27, srcDamage: 128, range: 480, speed: 600 },
  10: { id: 10, name: 'Jab', classCode: 'ama', charClass: 'amazon', type: 'melee', mana: 8, lvlmana: 1, minmana: 1, manashift: 6, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  11: { id: 11, name: 'Cold Arrow', classCode: 'ama', charClass: 'amazon', type: 'projectile', mana: 28, lvlmana: 1, minmana: 1, manashift: 5, delay: 0, hitshift: 7, emin: 6, emax: 8, elev1: 4, elev2: 5, elev3: 8, elev4: 16, elev5: 42, emaxlev1: 4, emaxlev2: 5, emaxlev3: 9, emaxlev4: 17, emaxlev5: 44, srcDamage: 128, range: 480, speed: 600 },
  14: { id: 14, name: 'Power Strike', classCode: 'ama', charClass: 'amazon', type: 'melee', mana: 8, lvlmana: 1, minmana: 1, manashift: 6, delay: 0, hitshift: 8, emin: 1, emax: 16, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, emaxlev1: 18, emaxlev2: 36, emaxlev3: 54, emaxlev4: 72, emaxlev5: 90, srcDamage: 128 },

  // Sorceress (6 skills)
  36: { id: 36, name: 'Fire Bolt', classCode: 'sor', charClass: 'sorceress', type: 'projectile', mana: 5, lvlmana: 0, minmana: 1, manashift: 7, delay: 0, hitshift: 7, emin: 6, emax: 12, elev1: 3, elev2: 4, elev3: 8, elev4: 18, elev5: 54, emaxlev1: 3, emaxlev2: 6, emaxlev3: 10, emaxlev4: 20, emaxlev5: 56, srcDamage: 0, range: 1000, speed: 500, castOverlay: 'fire_cast_1' },
  37: { id: 37, name: 'Warmth', classCode: 'sor', charClass: 'sorceress', type: 'passive', mana: 0, lvlmana: 0, minmana: 0, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  39: { id: 39, name: 'Ice Bolt', classCode: 'sor', charClass: 'sorceress', type: 'projectile', mana: 3, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 7, emin: 6, emax: 10, elev1: 2, elev2: 4, elev3: 6, elev4: 8, elev5: 10, emaxlev1: 3, emaxlev2: 5, emaxlev3: 7, emaxlev4: 9, emaxlev5: 11, srcDamage: 0, range: 400, speed: 450, castOverlay: 'ice_cast_1' },
  44: { id: 44, name: 'Frost Nova', classCode: 'sor', charClass: 'sorceress', type: 'area', mana: 9, lvlmana: 1, minmana: 1, manashift: 8, delay: 0, hitshift: 7, emin: 4, emax: 8, elev1: 4, elev2: 6, elev3: 8, elev4: 10, elev5: 12, emaxlev1: 5, emaxlev2: 7, emaxlev3: 9, emaxlev4: 11, emaxlev5: 13, srcDamage: 0, castOverlay: 'ice_cast_2' },
  47: { id: 47, name: 'Fire Ball', classCode: 'sor', charClass: 'sorceress', type: 'projectile', mana: 10, lvlmana: 1, minmana: 1, manashift: 7, delay: 0, hitshift: 7, emin: 12, emax: 28, elev1: 13, elev2: 23, elev3: 28, elev4: 33, elev5: 38, emaxlev1: 15, emaxlev2: 25, emaxlev3: 30, emaxlev4: 35, emaxlev5: 40, srcDamage: 0, range: 450, speed: 450, castOverlay: 'fire_cast_2' },
  54: { id: 54, name: 'Teleport', classCode: 'sor', charClass: 'sorceress', type: 'movement', mana: 24, lvlmana: -1, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0, castOverlay: 'teleport' },

  // Necromancer (5 skills)
  66: { id: 66, name: 'Amplify Damage', classCode: 'nec', charClass: 'necromancer', type: 'curse', mana: 4, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  67: { id: 67, name: 'Teeth', classCode: 'nec', charClass: 'necromancer', type: 'area', mana: 6, lvlmana: 1, minmana: 1, manashift: 7, delay: 0, hitshift: 7, emin: 4, emax: 8, elev1: 2, elev2: 2, elev3: 3, elev4: 4, elev5: 5, emaxlev1: 2, emaxlev2: 3, emaxlev3: 4, emaxlev4: 5, emaxlev5: 6, srcDamage: 0 },
  68: { id: 68, name: 'Bone Armor', classCode: 'nec', charClass: 'necromancer', type: 'buff', mana: 11, lvlmana: 1, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  70: { id: 70, name: 'Raise Skeleton', classCode: 'nec', charClass: 'necromancer', type: 'summon', mana: 6, lvlmana: 1, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 1, elev3: 2, elev4: 3, elev5: 4, srcDamage: 0 },
  74: { id: 74, name: 'Corpse Explosion', classCode: 'nec', charClass: 'necromancer', type: 'area', mana: 15, lvlmana: 1, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },

  // Paladin (6 skills)
  96: { id: 96, name: 'Sacrifice', classCode: 'pal', charClass: 'paladin', type: 'melee', mana: 0, lvlmana: 0, minmana: 0, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  97: { id: 97, name: 'Smite', classCode: 'pal', charClass: 'paladin', type: 'melee', mana: 2, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  98: { id: 98, name: 'Might', classCode: 'pal', charClass: 'paladin', type: 'aura', mana: 0, lvlmana: 0, minmana: 0, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  101: { id: 101, name: 'Holy Bolt', classCode: 'pal', charClass: 'paladin', type: 'projectile', mana: 32, lvlmana: 1, minmana: 1, manashift: 4, delay: 0, hitshift: 8, emin: 8, emax: 16, elev1: 8, elev2: 10, elev3: 13, elev4: 16, elev5: 20, emaxlev1: 8, emaxlev2: 11, emaxlev3: 15, emaxlev4: 18, emaxlev5: 23, srcDamage: 0, range: 450, speed: 450 },
  106: { id: 106, name: 'Zeal', classCode: 'pal', charClass: 'paladin', type: 'melee', mana: 2, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  112: { id: 112, name: 'Blessed Hammer', classCode: 'pal', charClass: 'paladin', type: 'area', mana: 20, lvlmana: 1, minmana: 1, manashift: 6, delay: 0, hitshift: 8, emin: 12, emax: 16, elev1: 8, elev2: 10, elev3: 12, elev4: 13, elev5: 14, srcDamage: 0 },

  // Barbarian (6 skills)
  126: { id: 126, name: 'Bash', classCode: 'bar', charClass: 'barbarian', type: 'melee', mana: 2, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  130: { id: 130, name: 'Howl', classCode: 'bar', charClass: 'barbarian', type: 'curse', mana: 4, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  132: { id: 132, name: 'Leap', classCode: 'bar', charClass: 'barbarian', type: 'movement', mana: 2, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  133: { id: 133, name: 'Double Swing', classCode: 'bar', charClass: 'barbarian', type: 'melee', mana: 8, lvlmana: -1, minmana: 0, manashift: 5, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  138: { id: 138, name: 'Shout', classCode: 'bar', charClass: 'barbarian', type: 'buff', mana: 6, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  143: { id: 143, name: 'Leap Attack', classCode: 'bar', charClass: 'barbarian', type: 'melee', mana: 9, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },

  // Druid (5 skills)
  223: { id: 223, name: 'Werewolf', classCode: 'dru', charClass: 'druid', type: 'buff', mana: 15, lvlmana: 0, minmana: 1, manashift: 8, delay: 25, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  224: { id: 224, name: 'Lycanthropy', classCode: 'dru', charClass: 'druid', type: 'passive', mana: 0, lvlmana: 0, minmana: 0, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  225: { id: 225, name: 'Firestorm', classCode: 'dru', charClass: 'druid', type: 'area', mana: 4, lvlmana: 0, minmana: 1, manashift: 8, delay: 15, hitshift: 2, emin: 3, emax: 6, elev1: 3, elev2: 5, elev3: 7, elev4: 14, elev5: 21, emaxlev1: 3, emaxlev2: 6, emaxlev3: 8, emaxlev4: 15, emaxlev5: 23, srcDamage: 0, castOverlay: 'druid_fire_cast_1' },
  226: { id: 226, name: 'Oak Sage', classCode: 'dru', charClass: 'druid', type: 'summon', mana: 15, lvlmana: 1, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  229: { id: 229, name: 'Molten Boulder', classCode: 'dru', charClass: 'druid', type: 'projectile', mana: 20, lvlmana: 1, minmana: 1, manashift: 7, delay: 50, hitshift: 8, emin: 6, emax: 12, elev1: 4, elev2: 7, elev3: 10, elev4: 13, elev5: 16, emaxlev1: 5, emaxlev2: 8, emaxlev3: 11, emaxlev4: 14, emaxlev5: 17, srcDamage: 0, range: 450, speed: 300, castOverlay: 'druid_fire_cast_1' },

  // Assassin (5 skills)
  251: { id: 251, name: 'Fire Blast', classCode: 'ass', charClass: 'assassin', type: 'projectile', mana: 24, lvlmana: 1, minmana: 1, manashift: 5, delay: 0, hitshift: 7, emin: 6, emax: 8, elev1: 3, elev2: 8, elev3: 20, elev4: 38, elev5: 58, emaxlev1: 5, emaxlev2: 11, emaxlev3: 24, emaxlev4: 44, emaxlev5: 66, srcDamage: 0, range: 350, speed: 400 },
  252: { id: 252, name: 'Claw Mastery', classCode: 'ass', charClass: 'assassin', type: 'passive', mana: 0, lvlmana: 0, minmana: 0, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  254: { id: 254, name: 'Tiger Strike', classCode: 'ass', charClass: 'assassin', type: 'melee', mana: 1, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 128 },
  258: { id: 258, name: 'Burst of Speed', classCode: 'ass', charClass: 'assassin', type: 'buff', mana: 10, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 8, emin: 0, emax: 0, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, srcDamage: 0 },
  261: { id: 261, name: 'Charged Bolt Sentry', classCode: 'ass', charClass: 'assassin', type: 'summon', mana: 13, lvlmana: 0, minmana: 1, manashift: 8, delay: 0, hitshift: 7, emin: 2, emax: 14, elev1: 0, elev2: 0, elev3: 0, elev4: 0, elev5: 0, emaxlev1: 6, emaxlev2: 8, emaxlev3: 12, emaxlev4: 14, emaxlev5: 16, srcDamage: 0 },
})

/**
 * Returns the metadata definition for a Batch 1 combat skill, or undefined if not in Batch 1.
 */
export function getBatch1SkillDef(skillId: number): Batch1SkillDef | undefined {
  return BATCH1_SKILLS[skillId]
}

/**
 * Checks whether a skill ID belongs to the canonical Batch 1 essential combat skills.
 */
export function isBatch1Skill(skillId: number): boolean {
  return skillId in BATCH1_SKILLS
}

/**
 * Computes 1.13c mana cost with 24.8 fixed-point precision scaling and minmana clamping.
 *
 * Formula: Math.max(minmana, (mana + lvlmana * (effectiveLevel - 1)) * 2^(manashift - 8))
 * - Decreasing mana skills reach 0.0 at high levels (Magic Arrow, Double Swing).
 * - Minimum mana clamping prevents dropping below minmana (Teleport clamps at 1).
 * - Resilience: Invalid / NaN / non-positive levels default to level 1.
 */
export function getSkillManaCost(skillId: number, effectiveLevel: number): number {
  if (skillId >= 6 && skillId <= 35) {
    const row = SKILLS_BY_ID[skillId]
    if (!row) return 0
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    return calculateManaCost(row, lvl)
  }
  if (skillId === 38) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 24, lvlmana = 4, manashift = 5 (factor = 0.125)
    // Formula: (24 + 4 * (lvl - 1)) * 0.125 = 3 + 0.5 * (lvl - 1)
    return (24 + 4 * (lvl - 1)) * 0.125
  }
  if (skillId === 40) {
    // 1.13c Skills.txt: mana = 7, lvlmana = 0, manashift = 8
    return 7
  }
  if (skillId === 41) {
    // 1.13c Skills.txt: mana = 6, lvlmana = 0, manashift = 8
    return 6
  }
  if (skillId === 46) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 22, lvlmana = 1, manashift = 7 (factor = 0.5)
    return Math.floor((22 + (lvl - 1)) * 0.5)
  }
  if (skillId === 51) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 22, lvlmana = 1, manashift = 8 (factor = 1.0)
    return 22 + (lvl - 1)
  }
  if (skillId === 52) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 25, lvlmana = 1, manashift = 8 (factor = 1.0)
    return 25 + (lvl - 1)
  }
  if (skillId === 43) {
    // 1.13c Skills.txt: mana = 7, lvlmana = 0, manashift = 8
    return 7
  }
  if (skillId === 48) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 15, lvlmana = 1, manashift = 8
    return 15 + (lvl - 1)
  }
  if (skillId === 42) {
    // 1.13c Skills.txt: mana = 9, lvlmana = 0, manashift = 8
    return 9
  }
  if (skillId === 45) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 12, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (12 + (lvl - 1)) * 0.5
  }
  if (skillId === 49) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 16, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (16 + (lvl - 1)) * 0.5
  }
  if (skillId === 50) {
    // 1.13c Skills.txt: mana = 11, lvlmana = 0, manashift = 8
    return 11
  }
  if (skillId === 53) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 9, lvlmana = 1, manashift = 8 (factor = 1.0)
    return 9 + (lvl - 1)
  }
  if (skillId === 55) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 20, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (20 + (lvl - 1)) * 0.5
  }
  if (skillId === 56) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 34, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (34 + (lvl - 1)) * 0.5
  }
  if (skillId === 57) {
    // 1.13c Skills.txt: mana = 19, lvlmana = 0, manashift = 8
    return 19
  }
  if (skillId === 58) {
    // 1.13c Skills.txt: mana = 5, lvlmana = 0, manashift = 8
    return 5
  }
  if (skillId === 59) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 23, lvlmana = 1, manashift = 8 (factor = 1.0)
    return 23 + (lvl - 1)
  }
  if (skillId === 60) {
    // 1.13c Skills.txt: mana = 17, lvlmana = 0, manashift = 8
    return 17
  }
  if (skillId === 61) {
    // Fire Mastery: passive
    return 0
  }
  if (skillId === 62) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 40, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (40 + (lvl - 1)) * 0.5
  }
  if (skillId === 63) {
    // Lightning Mastery: passive
    return 0
  }
  if (skillId === 64) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // 1.13c Skills.txt: mana = 30, lvlmana = 1, manashift = 8 (factor = 1.0)
    return 30 + (lvl - 1)
  }
  if (skillId === 65) {
    // Cold Mastery: passive
    return 0
  }
  if (skillId === 126) {
    // Bash: mana = 2, lvlmana = 0, manashift = 8
    return 2
  }
  if (skillId === 130) {
    // Howl: mana = 4, lvlmana = 0, manashift = 8
    return 4
  }
  if (skillId === 131) {
    // Find Potion: mana = 2, lvlmana = 0, manashift = 8
    return 2
  }
  if (skillId === 132) {
    // Leap: mana = 2, lvlmana = 0, manashift = 8
    return 2
  }
  if (skillId === 133) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // Double Swing: mana = 8, lvlmana = -1, minmana = 0, manashift = 5 (factor = 0.125)
    return Math.max(0, (8 - (lvl - 1)) * 0.125)
  }
  if (skillId === 137) {
    // Taunt: mana = 3, lvlmana = 0, manashift = 8
    return 3
  }
  if (skillId === 138) {
    // Shout: mana = 6, lvlmana = 0, manashift = 8
    return 6
  }
  if (skillId === 139) {
    // Stun: mana = 2, lvlmana = 0, manashift = 8
    return 2
  }
  if (skillId === 140) {
    // Double Throw: mana = 1, lvlmana = 0, manashift = 8
    return 1
  }
  if (skillId === 142) {
    // Find Item: mana = 7, lvlmana = 0, manashift = 8
    return 7
  }
  if (skillId === 143) {
    // Leap Attack: mana = 9, lvlmana = 0, manashift = 8
    return 9
  }
  if (skillId === 144) {
    // Concentrate: mana = 2, lvlmana = 0, manashift = 8
    return 2
  }
  if (skillId === 146) {
    // Battle Cry: mana = 5, lvlmana = 0, manashift = 8
    return 5
  }
  if (skillId === 147) {
    // Frenzy: mana = 3, lvlmana = 0, manashift = 7 (factor = 0.5)
    return 1.5
  }
  if (skillId === 149) {
    // Battle Orders: mana = 7, lvlmana = 0, manashift = 8
    return 7
  }
  if (skillId === 150) {
    // Grim Ward: mana = 4, lvlmana = 0, manashift = 8
    return 4
  }
  if (skillId === 151) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // Whirlwind: mana = 25, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (25 + (lvl - 1)) * 0.5
  }
  if (skillId === 152) {
    // Berserk: mana = 4, lvlmana = 0, manashift = 8
    return 4
  }
  if (skillId === 154) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // War Cry: mana = 10, lvlmana = 1, manashift = 8
    return 10 + (lvl - 1)
  }
  if (skillId === 155) {
    // Battle Command: mana = 11, lvlmana = 0, manashift = 8
    return 11
  }
  // Druid Elemental Skills (#225-#250) 1.13c Skills.txt
  if (skillId === 225) {
    // Firestorm: mana = 4, lvlmana = 0, manashift = 8
    return 4
  }
  if (skillId === 229) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // Molten Boulder: mana = 20, lvlmana = 1, manashift = 7 (factor = 0.5)
    return (20 + (lvl - 1)) * 0.5
  }
  if (skillId === 230) {
    // Arctic Blast: startmana = 4 (channel drain is 24 * 2^(2-8) = 0.375/tick, or 12.5/s display)
    return 4
  }
  if (skillId === 234) {
    // Fissure (Eruption): mana = 15, lvlmana = 0, manashift = 8
    return 15
  }
  if (skillId === 235) {
    const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
    // Cyclone Armor: mana = 5, lvlmana = 1, manashift = 8
    return 5 + (lvl - 1)
  }
  if (skillId === 240) {
    // Twister: mana = 7, lvlmana = 0, manashift = 8
    return 7
  }
  if (skillId === 244) {
    // Volcano: mana = 25, lvlmana = 0, manashift = 8
    return 25
  }
  if (skillId === 245) {
    // Tornado: mana = 10, lvlmana = 0, manashift = 8
    return 10
  }
  if (skillId === 249) {
    // Armageddon: mana = 35, lvlmana = 0, manashift = 8
    return 35
  }
  if (skillId === 250) {
    // Hurricane: mana = 30, lvlmana = 0, manashift = 8
    return 30
  }
  // Assassin Martial Arts Skills (#254-#280)
  if (skillId === 254) {
    return 1
  }
  if (skillId === 255) {
    return 6
  }
  if (skillId === 259) {
    return 2
  }
  if (skillId === 260) {
    return 2
  }
  if (skillId === 265) {
    return 2
  }
  if (skillId === 269) {
    return 4
  }
  if (skillId === 270) {
    return 10
  }
  if (skillId === 274) {
    return 3
  }
  if (skillId === 275) {
    return 15
  }
  if (skillId === 280) {
    return 4
  }
  // Assassin Traps (#251-#277) 1.13c Skills.txt mana costs
  const assTrapLvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1
  if (skillId === 251) return 3 + 0.125 * (assTrapLvl - 1) // Fire Blast: mana=24, lvlmana=1, manashift=5
  if (skillId === 256) return 6 // Shock Web
  if (skillId === 257) return 7 // Blade Sentinel
  if (skillId === 261 || skillId === 262) return 13 // Charged Bolt Sentry / Wake of Fire
  if (skillId === 266) return 1 + 0.125 * (assTrapLvl - 1) // Blade Fury: mana=8, lvlmana=1, manashift=5
  if (skillId === 271 || skillId === 272 || skillId === 276) return 20 // Lightning / Inferno / Death Sentry
  if (skillId === 277) return 27 + 2 * (assTrapLvl - 1) // Blade Shield: mana=27, lvlmana=2, manashift=8
  const def = getBatch1SkillDef(skillId)
  if (!def) return 0
  if (def.mana === 0 && def.lvlmana === 0) return 0
  const lvl = Number.isFinite(effectiveLevel) ? Math.max(1, Math.floor(effectiveLevel)) : 1

  const shiftFactor = 2 ** ((def.manashift ?? 8) - 8)
  const rawCost = (def.mana + def.lvlmana * (lvl - 1)) * shiftFactor
  return Math.max(def.minmana ?? 0, rawCost)
}

/**
 * Returns casting delay cooldown in frames at 25 fps.
 * - Werewolf: 25 frames (1.0s)
 * - Firestorm: 15 frames (0.6s)
 * - Molten Boulder: 50 frames (2.0s)
 * - Meteor: 30 frames (1.2s)
 * - Blizzard: 45 frames (1.8s)
 * - Hydra: 40 frames (1.6s)
 * - Frozen Orb: 25 frames (1.0s)
 * - All other Batch 1 skills: 0 frames
 */
export function getSkillCooldownTicks(skillId: number): number {
  if (
    skillId === 6 ||
    skillId === 7 ||
    skillId === 8 ||
    skillId === 9 ||
    skillId === 10 ||
    skillId === 11 ||
    skillId === 12 ||
    skillId === 13 ||
    skillId === 14 ||
    skillId === 16 ||
    skillId === 17 ||
    skillId === 18 ||
    skillId === 19 ||
    skillId === 20 ||
    skillId === 21 ||
    skillId === 22 ||
    skillId === 23 ||
    skillId === 24 ||
    skillId === 26 ||
    skillId === 28 ||
    skillId === 29 ||
    skillId === 30 ||
    skillId === 31 ||
    skillId === 33 ||
    skillId === 34 ||
    skillId === 35 ||
    skillId === 38 ||
    skillId === 40 ||
    skillId === 41 ||
    skillId === 42 ||
    skillId === 43 ||
    skillId === 44 ||
    skillId === 45 ||
    skillId === 46 ||
    skillId === 48 ||
    skillId === 49 ||
    skillId === 50 ||
    skillId === 52 ||
    skillId === 53 ||
    skillId === 55 ||
    skillId === 57 ||
    skillId === 58 ||
    skillId === 60 ||
    skillId === 61 ||
    skillId === 63 ||
    skillId === 65 ||
    skillId === 126 ||
    skillId === 130 ||
    skillId === 131 ||
    skillId === 132 ||
    skillId === 133 ||
    skillId === 137 ||
    skillId === 138 ||
    skillId === 139 ||
    skillId === 140 ||
    skillId === 142 ||
    skillId === 143 ||
    skillId === 144 ||
    skillId === 146 ||
    skillId === 147 ||
    skillId === 149 ||
    skillId === 150 ||
    skillId === 151 ||
    skillId === 152 ||
    skillId === 154 ||
    skillId === 155
  ) {
    return 0
  }
  if (skillId === 15) {
    return 15 // Poison Javelin: 15 frames (0.6s) casting delay
  }
  if (skillId === 25) {
    return 100 // Plague Javelin: 100 frames (4.0s) casting delay
  }
  if (skillId === 27) {
    return 25 // Immolation Arrow: 25 frames (1.0s)
  }
  if (skillId === 32) {
    return 150 // Valkyrie: 150 frames (6.0s) casting delay
  }
  if (skillId === 51) {
    return 35
  }
  if (skillId === 56) {
    return 30
  }
  if (skillId === 59) {
    return 45
  }
  if (skillId === 62) {
    return 40
  }
  if (skillId === 64) {
    return 25
  }
  if (skillId === 121) {
    return 25
  }
  // Druid Elemental Skills (#225-#250) 1.13c Skills.txt `delay`
  if (skillId === 225) {
    return 15 // Firestorm: 15f (0.6s)
  }
  if (skillId === 229 || skillId === 234) {
    return 50 // Molten Boulder / Fissure: 50f (2.0s)
  }
  if (skillId === 230 || skillId === 235 || skillId === 240 || skillId === 245) {
    return 0 // Arctic Blast / Cyclone Armor / Twister / Tornado: 0f
  }
  if (skillId === 244) {
    return 100 // Volcano: 100f (4.0s)
  }
  if (skillId === 249 || skillId === 250) {
    return 150 // Armageddon / Hurricane: 150f (6.0s)
  }
  // Assassin Martial Arts Skills (#254-#280)
  if (
    skillId === 254 ||
    skillId === 255 ||
    skillId === 259 ||
    skillId === 260 ||
    skillId === 265 ||
    skillId === 269 ||
    skillId === 270 ||
    skillId === 274 ||
    skillId === 280
  ) {
    return 0
  }
  if (skillId === 275) {
    return 25 // Dragon Flight: 25f (1.0s) casting delay
  }
  // Assassin Traps (#251-#277) 1.13c Skills.txt `delay`
  if (skillId === 256) return 15 // Shock Web: 15f (0.6s)
  if (skillId === 257) return 50 // Blade Sentinel: 50f (2.0s)
  if (
    skillId === 251 ||
    skillId === 261 ||
    skillId === 262 ||
    skillId === 266 ||
    skillId === 271 ||
    skillId === 272 ||
    skillId === 276 ||
    skillId === 277
  ) {
    return 0
  }
  const def = getBatch1SkillDef(skillId)
  return def?.delay ?? 0
}
