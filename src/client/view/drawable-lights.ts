import type { OverlayTxtRow } from '../../common/data/overlay-txt-row-type.ts'
import { d2Rand, LIGHT_SEED_HI, lightPos8 } from '../../common/drlg/light-grid.ts'
import type { StatListReaderLike } from '../../common/units/char-anim-speed.ts'
import { missileLight113c, monsterLight113c, skillCastLight113c } from '../../common/units/light-sources-113c.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import type { LightEmitterInput } from '../scene/lighting-presets.ts'
import type { RenderableUnitInput, SceneUnitKind } from './drawable-types.ts'
import { OVERLAY_ROW_BY_NAME } from './state-overlay-tokens.ts'

/** 1.13c unit type of a scene unit: the owner type of its light records (0x6fb58c20 stores it at +0x00). */
function lightOwnerType(kind: SceneUnitKind): number {
  switch (kind) {
    case 'player':
      return 0
    case 'monster':
      return 1
    case 'object':
      return 2
    case 'missile':
      return 3
    case 'item':
      return 4
    case 'tile':
    case 'warp':
      return 5
  }
}

/**
 * Light position of a unit in x8 units. Dynamic units (players, monsters, missiles) keep a continuous position in
 * the port convention (D2 precise − 0.5): `(precise >> 13) + 4` (0x6fb59b9d). Static units stand on their sub-tile
 * (logical N.0), which 1.13c places at `sub * 8 + 4` (#827).
 */
export const lightSub = (unit: RenderableUnitInput) => (unit.lightX === undefined || unit.lightY === undefined ? {} : { lightSubX: unit.lightX, lightSubY: unit.lightY })

const scratchUnitLightPos8 = { x8: 0, y8: 0 }
const overlaySlotCache = new Map<number, string>()
const innateOverlaySlotCache = new Map<number, string>()
const stateOverlaySlotCache = new Map<number, Map<string, string>>()

export function overlayLightSlot(overlayId: number): string {
  let slot = overlaySlotCache.get(overlayId)
  if (slot === undefined) {
    slot = `ov:${String(overlayId)}`
    overlaySlotCache.set(overlayId, slot)
  }
  return slot
}

export function innateOverlayLightSlot(overlayId: number): string {
  let slot = innateOverlaySlotCache.get(overlayId)
  if (slot === undefined) {
    slot = `innate:${String(overlayId)}`
    innateOverlaySlotCache.set(overlayId, slot)
  }
  return slot
}

export function stateOverlayLightSlot(stateId: number, normToken: string): string {
  let byToken = stateOverlaySlotCache.get(stateId)
  if (byToken === undefined) {
    byToken = new Map<string, string>()
    stateOverlaySlotCache.set(stateId, byToken)
  }
  let slot = byToken.get(normToken)
  if (slot === undefined) {
    slot = `state:${String(stateId)}:${normToken}`
    byToken.set(normToken, slot)
  }
  return slot
}

/**
 * Writes the unit's x8 light position into a shared scratch object and returns it.
 * Callers must read `x8`/`y8` immediately before the next `unitLightPos8` call.
 */
export function unitLightPos8(
  unit: RenderableUnitInput,
  shiftX = 0,
  shiftY = 0,
): { readonly x8: number; readonly y8: number } {
  if (unit.kind === 'player' || unit.kind === 'monster' || unit.kind === 'missile') {
    scratchUnitLightPos8.x8 = lightPos8((unit.lightX ?? unit.x) - shiftX + 0.5)
    scratchUnitLightPos8.y8 = lightPos8((unit.lightY ?? unit.y) - shiftY + 0.5)
    return scratchUnitLightPos8
  }
  scratchUnitLightPos8.x8 = Math.floor((unit.x - shiftX) * 8) + 4
  scratchUnitLightPos8.y8 = Math.floor((unit.y - shiftY) * 8) + 4
  return scratchUnitLightPos8
}

/**
 * The light of an overlay (0x6fb1b49f–0x6fb1b4e0): only when the overlay.bin `Radius` (+0x74) is non-zero,
 * CreateLight type 1 with `InitRadius` (+0x70), intensity 255 and Red/Green/Blue (+0x7d..+0x7f), then
 * SetTargetRadius(Radius) when it differs.
 *
 * Fault containment (Issue #955): an unknown `token` or a row with `Radius` but no
 * `InitRadius` is reported once via `reportMissingArt` and contributes no light — it must
 * never throw inside the per-frame drawable build, which would abort the entire render loop
 * for the overlay's whole lifetime (SetTargetRadius 0x6fb58be0 asserts server-side only).
 */
export function pushOverlayLight(
  out: LightEmitterInput[],
  unit: RenderableUnitInput,
  slot: string,
  token: string,
  shiftX = 0,
  shiftY = 0,
  resolvedRow?: OverlayTxtRow,
): void {
  const row = resolvedRow ?? OVERLAY_ROW_BY_NAME.get(token) ?? OVERLAY_ROW_BY_NAME.get(token.trim().toLowerCase())
  if (row === undefined) {
    reportMissingArt('overlay-light', token, `overlay '${token}' not found in overlay.bin`)
    return
  }
  if (row.radius === 0) return
  if (row.initRadius <= 0) {
    reportMissingArt(
      'overlay-light',
      row.name,
      `overlay '${row.name}' has Radius ${String(row.radius)} but InitRadius ${String(row.initRadius)}`,
    )
    return
  }
  const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
  out.push({
    unitType: lightOwnerType(unit.kind),
    unitId: unit.id,
    slot,
    lightType: 1,
    x8,
    y8,
    radius: row.initRadius,
    ...(row.radius !== row.initRadius ? { targetRadius: row.radius } : {}),
    red: row.red,
    green: row.green,
    blue: row.blue,
  })
}

/**
 * The cast light of a unit casting a skill (0x6fb50f60): when the skill's compiled `cltmissile` (+0xe8)
 * points to a Missiles.txt row with `Light` (+0x130) > 0, CreateLight type 1 with radius 1, intensity 255,
 * and Red/Green/Blue (+0x132..+0x134), with targetRadius min(Light, 18).
 * Stored at unit->pSkills+0x14 (#10327), one per unit (old light freed on new cast).
 */
export function pushCastLight(
  out: LightEmitterInput[],
  unit: RenderableUnitInput,
  shiftX = 0,
  shiftY = 0,
): void {
  const cast = unit.castState
  if (!cast) return
  // 0x6FB521E6: no cast light when the SkillCltStFunc failed.
  // 0x6FB52E34: cast light is freed immediately once SKILLS_ClientDo executes on the action frame.
  const castFlags = cast as { cltStFailed?: boolean; missileSpawned?: boolean; castLightFreed?: boolean }
  if (castFlags.cltStFailed === true || castFlags.missileSpawned === true || castFlags.castLightFreed === true) {
    return
  }
  const [lightRadius, r, g, b] = skillCastLight113c(cast.skillId)
  if (lightRadius <= 0) return
  const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
  out.push({
    unitType: lightOwnerType(unit.kind),
    unitId: unit.id,
    slot: 'cast',
    lightType: 1,
    x8,
    y8,
    radius: 1,
    targetRadius: Math.min(lightRadius, 18),
    red: r,
    green: g,
    blue: b,
    allocation: cast,
  })
}

/** MonsterData+0x16 type flags as the 0xAC packet carries them. */
const MONFLAG_CHAMPION = 0x04

const MONFLAG_UNIQUE = 0x08

/** MonUMod whose client handler (table 0x6fbaa340, entry 3 = 0x6fad0510) creates the boss light. */
const UMOD_LIGHT = 3

/** Mod bytes the umod dispatcher 0x6fad0f20 walks (`cmp esi,0x9`). */
const UMOD_SLOTS = 9

/** Radius of the umod-3 light (`push 0x7` at 0x6fad05a1 / 0x6fad05dd). */
const UMOD_LIGHT_RADIUS = 7

/**
 * The monster's own light (unit+0x64, type 0).
 * - MonUMods (0x6fad0f20): when the first mod byte is non-zero, the handlers of the fixed list {1, 2, 3, 4}
 *   (0x6fb86d2c) run, then those of the 9 mod bytes. Handler 3 (0x6fad0510) needs the unique type flag (0x08, its
 *   argument), frees the light and creates radius 7: a champion (0x04) takes B, G, R = RAND(unit seed, 256) in that
 *   order on every run (the last run wins), any other monster MonStats2 light-r/g/b.
 * - Otherwise the base light (0x6fafc24e): radius MonStats2 `Light` (+0x11e), none when 0. The 1.13c radius is the
 *   max of that and #11077 (component items' light, not modelled: UNVERIFIED gap).
 * The unit seed is the port's stand-in `{ unitId, 666 }` (SPEC §11 Q8, UNVERIFIED).
 */
function readOptionalStatFromUnitInput(
  stats: RenderableUnitInput['stats'],
  statId: number,
): number | undefined {
  if (!stats) return undefined
  const reader = stats as StatListReaderLike
  if (typeof reader.has === 'function' && typeof reader.get === 'function') {
    return reader.has(statId) ? reader.get(statId) : undefined
  }
  if (stats instanceof Map) {
    return stats.has(statId) ? stats.get(statId) : undefined
  }
  const rec = stats as Record<number, number | undefined>
  return Object.prototype.hasOwnProperty.call(rec, statId) ? rec[statId] : undefined
}

function applyStatOverrides(
  unit: RenderableUnitInput,
  shiftX: number,
  shiftY: number,
  stat89: number | undefined,
  stat90: number | undefined,
  radius: number,
  r: number,
  g: number,
  b: number,
): LightEmitterInput | null {
  const effRadius = Math.max(0, radius + (stat89 ?? 0))
  if (effRadius <= 0) return null
  let red = r
  let green = g
  let blue = b
  if (stat90 !== undefined) {
    const c = stat90 >>> 0
    if (c === 0) {
      red = 255
      green = 255
      blue = 255
    } else {
      red = (c >>> 16) & 0xff
      green = (c >>> 8) & 0xff
      blue = c & 0xff
    }
  }
  const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
  return {
    unitType: 1,
    unitId: unit.id,
    slot: 'unit',
    lightType: 0,
    x8,
    y8,
    radius: effRadius,
    red,
    green,
    blue,
    ...(stat89 !== undefined ? { playerLightRadiusBonus: 0 } : {}),
    ...(stat90 !== undefined ? { playerLightColor: stat90 } : {}),
  }
}

export function monsterLightEmitter(
  unit: RenderableUnitInput,
  shiftX = 0,
  shiftY = 0,
): LightEmitterInput | null {
  const unitStats =
    (unit as { readonly hasStats?: boolean | undefined }).hasStats === false ? undefined : unit.stats
  const stat89 = unit.playerLightRadiusBonus ?? readOptionalStatFromUnitInput(unitStats, 89)
  if (unit.monsterLight !== undefined) {
    const base = Math.max(unit.monsterLight.radius, unit.componentLightRadius ?? 0)
    if (base + (stat89 ?? 0) <= 0) return null
    const stat90 = unit.playerLightColor ?? readOptionalStatFromUnitInput(unitStats, 90)
    return applyStatOverrides(unit, shiftX, shiftY, stat89, stat90, base, unit.monsterLight.r, unit.monsterLight.g, unit.monsterLight.b)
  }
  const [monStats2Radius, red, green, blue] = monsterLight113c(unit.classId)
  const baseRadius = Math.max(monStats2Radius, unit.componentLightRadius ?? 0)
  const mods = unit.bossMods
  const hasMods = mods !== undefined && mods.length > 0 && mods[0] !== 0
  if (baseRadius <= 0 && !hasMods && (stat89 ?? 0) <= 0) return null
  const flags = unit.flags ?? 0
  const unique = (flags & MONFLAG_UNIQUE) !== 0 || unit.isUnique === true
  const stat90 = unit.playerLightColor ?? readOptionalStatFromUnitInput(unitStats, 90)
  if (hasMods && unique) {
    let runs = 1
    const modLen = Math.min(mods.length, UMOD_SLOTS)
    for (let i = 0; i < modLen; i += 1) {
      if (mods[i] === UMOD_LIGHT) runs += 1
    }
    const umodRadius = Math.max(UMOD_LIGHT_RADIUS, unit.componentLightRadius ?? 0)
    if ((flags & MONFLAG_CHAMPION) !== 0 || unit.isChampion === true) {
      const seed = unit.seed
        ? { lo: unit.seed.lo >>> 0, hi: unit.seed.hi >>> 0 }
        : { lo: unit.id >>> 0, hi: LIGHT_SEED_HI }
      let r = 0
      let g = 0
      let b = 0
      for (let run = 0; run < runs; run += 1) {
        b = d2Rand(seed, 256)
        g = d2Rand(seed, 256)
        r = d2Rand(seed, 256)
      }
      return applyStatOverrides(unit, shiftX, shiftY, stat89, stat90, umodRadius, r, g, b)
    }
    return applyStatOverrides(unit, shiftX, shiftY, stat89, stat90, umodRadius, red, green, blue)
  }
  if (baseRadius <= 0 && (stat89 ?? 0) <= 0) return null
  return applyStatOverrides(unit, shiftX, shiftY, stat89, stat90, baseRadius, red, green, blue)
}

/**
 * The light of a missile unit (0x6fb63647–0x6fb636a7): type 1, Missiles.txt `Light` at full radius (or the immediate
 * SetRadius override), intensity 255, Red/Green/Blue, `Flicker` (0x6fb60df0). It exists only at Light Quality High
 * and fades out (Kill) when the missile ends. `Light` 0 → none (the `params+0x50` alternative is not modelled).
 *
 * @returns the emitter (or null) and the drawn radius / colour of the missile drawable.
 */
export function missileLightEmitter(
  unit: RenderableUnitInput,
  missileId: number,
  shiftX = 0,
  shiftY = 0,
): { readonly emitter: LightEmitterInput | null; readonly radius: number; readonly color: readonly [number, number, number] } {
  const custom = unit.missileLight
  if (custom !== undefined) {
    const radius = Math.min(Math.max(1, Math.trunc(custom.radius)), 18)
    const targetRadius = Math.min(Math.max(1, Math.trunc(custom.targetRadius)), 18)
    const customColor = [custom.red, custom.green, custom.blue] as const
    const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
    return {
      emitter: {
        unitType: 3,
        unitId: unit.id,
        slot: 'unit',
        lightType: 1,
        x8,
        y8,
        radius,
        ...(targetRadius !== radius ? { targetRadius } : {}),
        red: custom.red,
        green: custom.green,
        blue: custom.blue,
        fadeOnRemove: true,
        ...(custom.requiresHighQuality === true ? { requiresHighQuality: true } : {}),
      },
      radius,
      color: customColor,
    }
  }
  const [light, flicker, red, green, blue] = missileLight113c(missileId)
  const color = [red, green, blue] as const
  if (light <= 0 || unit.missileNoLight === true) return { emitter: null, radius: 0, color }
  const override = unit.missileLightRadius
  if (override !== undefined && (!Number.isInteger(override) || override <= 0)) {
    throw new RangeError(`missile ${String(unit.id)} light radius override ${String(override)} is not a positive integer`)
  }
  const radius = override ?? light
  const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
  return {
    emitter: {
      unitType: 3,
      unitId: unit.id,
      slot: 'unit',
      lightType: 1,
      x8,
      y8,
      radius,
      red,
      green,
      blue,
      ...(flicker !== 0
        ? {
            flicker,
            ...(unit.frame !== undefined ? { flickerFrame: Math.floor(unit.frame) } : {}),
            ...(unit.seed !== undefined ? { seed: unit.seed } : {}),
          }
        : {}),
      fadeOnRemove: true,
      requiresHighQuality: true,
    },
    radius,
    color,
  }
}
