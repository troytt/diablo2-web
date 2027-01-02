/**
 * Per-hand physical, elemental, kick, poison, Vengeance, and Dragon Tail damage calculations.
 */

import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'
import { S, assertInt, calculatePercentage, idiv } from './combat-stats-types.ts'
import type {
  CombatDamageComponents,
  CombatDragonTailBreakdown,
  CombatInput,
  CombatSkillInput,
  CombatVengeanceBreakdown,
  Side,
  StatReader,
} from './combat-stats-types.ts'
import {
  arm,
  isThrowAttack,
  isWeaponItem,
  readMinEdPct,
  weaponMasteryBonus,
  wieldType,
} from './combat-weapon-view.ts'

// ─── Damage ───────────────────────────────────────────────────────────────────────────────────────

/** Weapon attack vs spell: Skills.txt `Kick`, `SrcDam` or `itypea1` set (damage goes through SUNITDMG). */
export function isWeaponSkill(skill: CombatSkillInput): boolean {
  return (
    skill.kick ||
    skill.srcDam > 0 ||
    skill.itypeA1 !== '' ||
    (skill.flatPhysMax ?? 0) > 0 ||
    (skill.skillElemMax ?? 0) > 0
  )
}

/** SUnitDmg.cpp:256-259. */
export function effectiveSrcDam(skill: CombatSkillInput): number {
  return skill.srcDam === 0 ? 128 : skill.srcDam
}

export function effectiveSkillPhys256(skill: CombatSkillInput): { min: number; max: number } {
  const min256 =
    skill.skillPhysical256.min !== 0
      ? skill.skillPhysical256.min
      : Math.max(0, Math.trunc(skill.flatPhysMin ?? 0)) << 8
  const max256 =
    skill.skillPhysical256.max !== 0
      ? skill.skillPhysical256.max
      : Math.max(0, Math.trunc(skill.flatPhysMax ?? 0)) << 8
  return { min: min256, max: max256 }
}

export function resolveSkillElemChannel(
  type: string | undefined,
): 'fire' | 'cold' | 'light' | 'magic' | 'poison' {
  switch ((type ?? '').toLowerCase()) {
    case 'fire':
      return 'fire'
    case 'cold':
      return 'cold'
    case 'pois':
    case 'poison':
      return 'poison'
    case 'mag':
    case 'magic':
      return 'magic'
    case 'ltng':
    case 'light':
    case 'lightning':
    default:
      return 'light'
  }
}

/** SUNITDMG_ApplyDamageBonuses (SUnitDmg.cpp:146-246) bounds, before srcdam; 1/256 units. */
function physicalRange256(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
  unitHas?: ((statId: number) => boolean) | undefined,
): { min: number; max: number } {
  const item = selected === null ? null : arm(input, selected)
  let min: number
  let max: number
  let pct = skill.damagePercent + unit(S.DAMAGEPERCENT)
  if (isWeaponItem(item)) {
    if (isThrowAttack(item, skill)) {
      // Thrown weapons: STATLIST_GetMin/MaxThrowDamageFromUnit (D2StatList.cpp:2121-2134), rule 17.
      min = unit(S.ITEM_THROW_MINDAMAGE) << 8
      max = unit(S.ITEM_THROW_MAXDAMAGE) << 8
    } else if (wieldType(input) === 2) {
      min = unit(S.SECONDARY_MINDAMAGE) << 8
      max = unit(S.SECONDARY_MAXDAMAGE) << 8
    } else {
      min = unit(S.MINDAMAGE) << 8
      max = unit(S.MAXDAMAGE) << 8
    }
    if (item.weapon.strBonus !== 0) pct += idiv(item.weapon.strBonus * input.strength, 100)
    if (item.weapon.dexBonus !== 0) pct += idiv(item.weapon.dexBonus * input.dexterity, 100)
    pct += weaponMasteryBonus(input, item, skill, 'damage')
  } else {
    // Unarmed (SUnitDmg.cpp:172-179, 219-222): at least 1-2, + strength %.
    min = Math.max(unit(S.MINDAMAGE), 1) << 8
    max = Math.max(unit(S.MAXDAMAGE), 2) << 8
    pct += input.strength
  }
  const normal = unit(S.ITEM_NORMALDAMAGE) << 8
  let totalMin = normal + min
  let totalMax = normal + max
  if (totalMin < 1) totalMin = 256
  if (totalMax <= totalMin) totalMax = totalMin + 256
  pct = Math.max(pct, -90)
  if (totalMax > 0) {
    const unitMinPct = readMinEdPct(unit, unitHas)
    totalMin += mulDiv113c(pct + unitMinPct, totalMin, 100)
    totalMax += mulDiv113c(pct + unit(S.ITEM_MAXDAMAGE_PERCENT), totalMax, 100)
  }
  return { min: totalMin, max: totalMax }
}

/** Kick physical damage (D2Skills.cpp:2501-2517/2567-2584, SkillAss.cpp:1192-1210, D2Skills.cpp:3540-3630). */
export function kickRange256(input: CombatInput, skill: CombatSkillInput, unit: StatReader): { min: number; max: number } {
  const n = Math.max(input.dexterity + input.strength - 20, 1)
  const baseMin = idiv(n, 4) << 8
  const baseMax = idiv(n, 3) << 8
  let min = baseMin + calculatePercentage(baseMin, skill.damagePercent, 100)
  let max = baseMax + calculatePercentage(baseMax, skill.damagePercent, 100)
  // SKILLS_CalculateKickDamage: kick stats + boots, both weapons un-merged.
  const kick = unit(S.ITEM_KICKDAMAGE)
  let kickMin = kick
  let kickMax = kick
  let pct = skill.damagePercent
  if (input.boots) {
    const b = input.boots
    let nMin = kick + b.minDam
    let nMax = kick + b.maxDam
    let bootsPct = unit(S.DAMAGEPERCENT)
    if (b.strBonus !== 0) bootsPct += idiv(b.strBonus * input.strength, 100)
    if (b.dexBonus !== 0) bootsPct += idiv(b.dexBonus * input.dexterity, 100)
    bootsPct = Math.max(bootsPct, -90)
    if (nMin >= nMax) nMax = nMin
    pct += unit(S.ITEM_MAXDAMAGE_PERCENT) + bootsPct
    // The boots range is added on top of the kick stat already counted above (faithful double count).
    kickMin += nMin
    kickMax += nMax
  }
  min += calculatePercentage(kickMin << 8, pct, 100) + (kickMin << 8)
  max += calculatePercentage(kickMax << 8, pct, 100) + (kickMax << 8)
  return { min, max }
}

/** One element add (SUnitDmg.cpp:351-481): masteries on the 1/256 bounds, srcdam on each bound. */
function elementRange(unit: StatReader, minStat: number, maxStat: number, masteryStat: number, srcDam: number): { min: number; max: number } {
  const max256 = unit(maxStat) << 8
  if (max256 < 8) return { min: 0, max: 0 }
  const min256 = unit(minStat) << 8
  const mastery = unit(masteryStat)
  let lo = Math.max(min256 + calculatePercentage(min256, mastery, 100), 0)
  let hi = Math.max(max256 + calculatePercentage(max256, mastery, 100), 0)
  if (srcDam !== 128) {
    lo = idiv(Math.imul(lo, srcDam), 128)
    hi = idiv(Math.imul(hi, srcDam), 128)
  }
  return { min: lo >> 8, max: hi >> 8 }
}

/** Poison add (SUnitDmg.cpp:593-628) displayed over its duration: floor(rate · length / 256). */
function poisonRange(unit: StatReader, srcDam: number): { min: number; max: number } {
  let lo = unit(S.POISONMINDAM)
  let hi = unit(S.POISONMAXDAM)
  if (hi <= 0) return { min: 0, max: 0 }
  const mastery = unit(S.PASSIVE_POIS_MASTERY)
  lo += calculatePercentage(lo, mastery, 100)
  hi += calculatePercentage(hi, mastery, 100)
  lo = idiv(Math.max(lo, 0) * srcDam, 128)
  hi = idiv(Math.max(hi, 0) * srcDam, 128)
  const override = unit(S.SKILL_POISON_OVERRIDE_LENGTH)
  let length: number
  if (override <= 0) {
    length = unit(S.POISONLENGTH)
    const count = unit(S.POISON_COUNT)
    if (count > 1) length = idiv(length, count)
  } else {
    length = override
  }
  return { min: Math.floor((lo * length) / 256), max: Math.floor((hi * length) / 256) }
}

/**
 * Computes #111 Vengeance (`descdam = 11`, `D2Client.dll 0x6FAE4E50` / `D2Game.dll 0x6FCB8BA0`)
 * tri-elemental conversion strictly from unit base weapon + flat min/max damage (`stat 21/22` or
 * `23/24` for 2H), NEVER including off-weapon `%ED` (`stat 17/18/25`, Str, Dex, Mastery) or
 * `STAT_ITEM_NORMALDAMAGE` (`stat 111`), and applying passive fire/cold/lightning masteries (`329/331/330`).
 */
export function computeVengeanceElemental113c(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
): CombatVengeanceBreakdown {
  const selectedItem = selected === null ? null : arm(input, selected)
  const useTwoHand = isWeaponItem(selectedItem) && wieldType(input) === 2
  // D2Client.dll 0x6FAE4EA6..0x6FAE4EFE: read stat 23/24 (2H) or 21/22 (1H/unarmed),
  // clamp min >= 1, max >= 2, max >= min; excludes stat 111 and all off-weapon %ED.
  let baseMin = useTwoHand ? unit(S.SECONDARY_MINDAMAGE) : unit(S.MINDAMAGE)
  let baseMax = useTwoHand ? unit(S.SECONDARY_MAXDAMAGE) : unit(S.MAXDAMAGE)
  if (baseMin < 1) baseMin = 1
  if (baseMax < 2) baseMax = 2
  if (baseMax < baseMin) baseMax = baseMin

  const fallbackPct = skill.level > 0 ? 70 + 6 * (skill.level - 1) : 0
  const firePct = skill.vengeancePct?.fire ?? fallbackPct
  const coldPct = skill.vengeancePct?.cold ?? fallbackPct
  const lightPct = skill.vengeancePct?.light ?? fallbackPct

  const fireMasteryPct = unit(S.PASSIVE_FIRE_MASTERY)
  const coldMasteryPct = unit(S.PASSIVE_COLD_MASTERY)
  const lightMasteryPct = unit(S.PASSIVE_LTNG_MASTERY)

  // D2Game.dll 0x6FCB8BA0: mastery scales each element's % before multiplying baseRoll256.
  const effFirePct =
    firePct !== 0 && fireMasteryPct !== 0
      ? firePct + mulDiv113c(fireMasteryPct, firePct, 100)
      : firePct
  const effColdPct =
    coldPct !== 0 && coldMasteryPct !== 0
      ? coldPct + mulDiv113c(coldMasteryPct, coldPct, 100)
      : coldPct
  const effLightPct =
    lightPct !== 0 && lightMasteryPct !== 0
      ? lightPct + mulDiv113c(lightMasteryPct, lightPct, 100)
      : lightPct

  return {
    baseMin,
    baseMax,
    firePct,
    coldPct,
    lightPct,
    fireMasteryPct,
    coldMasteryPct,
    lightMasteryPct,
    effFirePct,
    effColdPct,
    effLightPct,
    fireMin: mulDiv113c(effFirePct, baseMin << 8, 100) >> 8,
    fireMax: mulDiv113c(effFirePct, baseMax << 8, 100) >> 8,
    coldMin: mulDiv113c(effColdPct, baseMin << 8, 100) >> 8,
    coldMax: mulDiv113c(effColdPct, baseMax << 8, 100) >> 8,
    lightMin: mulDiv113c(effLightPct, baseMin << 8, 100) >> 8,
    lightMax: mulDiv113c(effLightPct, baseMax << 8, 100) >> 8,
  }
}

/**
 * Computes #270 Dragon Tail (`descdam = 16`, `D2Game.dll 0x6FCB3110`) multiplicative Fire Explosion
 * in 256ths fixed-point: `mulDiv113c(calc1 + fireMastery, savedPhysDmg256, 100) >> 8`.
 */
export function computeDragonTailExplosion113c(
  skill: CombatSkillInput,
  kickPhysMin256: number,
  kickPhysMax256: number,
  fireMasteryPct = 0,
): CombatDragonTailBreakdown {
  const firePct = skill.dragonTailFirePct ?? (skill.level > 0 ? 50 + 10 * (skill.level - 1) : 0)
  const effFirePct = firePct + fireMasteryPct
  return {
    firePct,
    ...(fireMasteryPct !== 0 ? { fireMasteryPct, effFirePct } : {}),
    fireMin: mulDiv113c(effFirePct, kickPhysMin256, 100) >> 8,
    fireMax: mulDiv113c(effFirePct, kickPhysMax256, 100) >> 8,
  }
}

const NO_DAMAGE: CombatDamageComponents = {
  kind: 'none',
  physMin: 0, physMax: 0, fireMin: 0, fireMax: 0, coldMin: 0, coldMax: 0,
  lightMin: 0, lightMax: 0, magicMin: 0, magicMax: 0, poisonMin: 0, poisonMax: 0,
}

export function damageFor(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
  options?: {
    readonly suppressSkillElem?: boolean | undefined
    readonly suppressSkillPhys?: boolean | undefined
    readonly unitHas?: ((statId: number) => boolean) | undefined
  },
): CombatDamageComponents {
  if (skill.level <= 0) return NO_DAMAGE
  if (!isWeaponSkill(skill)) {
    if (skill.spellDamage === null) return NO_DAMAGE
    return {
      ...NO_DAMAGE,
      kind: 'spell',
      physMin: assertInt(skill.spellDamage.min, 'spell min'),
      physMax: assertInt(skill.spellDamage.max, 'spell max'),
    }
  }
  let srcDam = effectiveSrcDam(skill)
  const selectedItem = selected === null ? null : arm(input, selected)
  const isTwoHandedSelected =
    isWeaponItem(selectedItem) && selectedItem.weapon.twoHanded && wieldType(input) === 2
  // True server values (Missiles.txt Half2HSrc=1): both #257 Blade Sentinel (48 -> 24) and
  // #266 Blade Fury (96 -> 48) halve SrcDam for 2H weapons; #277 Blade Shield remains 32.
  if (isTwoHandedSelected && skill.id === 257 && srcDam === 48) {
    srcDam = 24
  } else if (isTwoHandedSelected && skill.id === 266 && srcDam === 96) {
    srcDam = 48
  }
  let phys: { min: number; max: number }
  const skillPhys256 = options?.suppressSkillPhys ? { min: 0, max: 0 } : effectiveSkillPhys256(skill)
  if (skill.id === 97) {
    // True server #97 Smite (`D2Game.dll 0x6FCB9000` -> `0x6FCFC530`):
    // adds `stat 111` (`item_normaldamage`, e.g. Grief) << 8 before `%ED`, and multiplies
    // `stat 18/17` (`item_min/maxdamage_percent`) against the full base.
    const sh = input.shield
    if (!sh) return NO_DAMAGE
    const rawShieldMin = sh.minDam + (input.holyShieldFlatBonus?.min ?? 0)
    const rawShieldMax = sh.maxDam + (input.holyShieldFlatBonus?.max ?? 0)
    const normal = unit(S.ITEM_NORMALDAMAGE)
    if (rawShieldMin <= 0 && rawShieldMax <= 0 && normal <= 0) return NO_DAMAGE
    let minBase256 = (rawShieldMin + normal) << 8
    let maxBase256 = (rawShieldMax + normal) << 8
    if (minBase256 < 1) minBase256 = 256
    if (maxBase256 <= minBase256) maxBase256 = minBase256 + 256
    const strEd = sh.strBonus !== 0 ? idiv(sh.strBonus * input.strength, 100) : 0
    const dexEd = sh.dexBonus !== 0 ? idiv(sh.dexBonus * input.dexterity, 100) : 0
    const baseEd = Math.max(-90, skill.damagePercent + strEd + dexEd + unit(S.DAMAGEPERCENT))
    const minEd = baseEd + readMinEdPct(unit, options?.unitHas)
    const maxEd = baseEd + unit(S.ITEM_MAXDAMAGE_PERCENT)
    const physMin = Math.max(0, (minBase256 + mulDiv113c(minEd, minBase256, 100)) >> 8)
    let physMax = Math.max(0, (maxBase256 + mulDiv113c(maxEd, maxBase256, 100)) >> 8)
    if (physMin >= physMax) physMax = physMin + 1
    return {
      ...NO_DAMAGE,
      kind: 'weapon',
      physMin,
      physMax,
    }
  }
  if (skill.id === 20) {
    // True server #20 Lightning Bolt (`0x6FCFC530` + `0x6FCFD450`):
    // additive ED pool (including Throwing Mastery), includes `stat 111` & `stat 330` on lightning gear,
    // adds `skillPhys256` before `srcDam / 128` (`96/128`), and adds `skillElemMin/Max`.
    const item = selected === null ? null : arm(input, selected)
    if (!isWeaponItem(item) || !item.weapon.throwable) {
      return NO_DAMAGE
    }
    const physRange = physicalRange256(input, skill, selected, unit, options?.unitHas)
    let lo256 = Math.max(physRange.min + skillPhys256.min, 0)
    let hi256 = Math.max(physRange.max + skillPhys256.max, 0)
    if (srcDam !== 128) {
      lo256 = mulDiv113c(srcDam, lo256, 128)
      hi256 = mulDiv113c(srcDam, hi256, 128)
    }
    const gearLight = elementRange(unit, S.LIGHTMINDAM, S.LIGHTMAXDAM, S.PASSIVE_LTNG_MASTERY, srcDam)
    const sElemMin = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMin ?? 0))
    const sElemMax = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMax ?? 0))
    const lightMin = Math.max(0, (lo256 >> 8) + gearLight.min + sElemMin)
    let lightMax = Math.max(0, (hi256 >> 8) + gearLight.max + sElemMax)
    if (lightMin >= lightMax) lightMax = lightMin + 1
    return {
      ...NO_DAMAGE,
      kind: 'weapon',
      lightMin,
      lightMax,
    }
  }
  if (skill.kick) {
    // Kicks: the physical part is precomputed (SkillAss.cpp:1192-1240, srcdam 128).
    // For #270 Dragon Tail (`descdam = 16`, `0x6FAE2BF0`), physical kick skill ED is 0;
    // the Fire Explosion % multiplies kick physical damage separately below.
    const kickSkill = skill.id === 270 ? { ...skill, damagePercent: 0 } : skill
    phys = kickRange256(input, kickSkill, unit)
  } else if (skill.id === 111) {
    // #111 Vengeance (`descdam = 11`, D2Client.dll `0x6FAE4E50` -> `0x6FAE4D70(skillEd=0)`):
    // Physical hit receives off-weapon %ED (Str/Dex/Mastery/stat 17/18/25) and stat 111 with skill ED = 0.
    // Vengeance's tri-elemental damage is computed separately below from base weapon + flat min/max only.
    const range = physicalRange256(input, { ...skill, damagePercent: 0 }, selected, unit, options?.unitHas)
    let lo = Math.max(range.min + skillPhys256.min, 0)
    let hi = Math.max(range.max + skillPhys256.max, 0)
    if (srcDam !== 128) {
      lo = mulDiv113c(srcDam, lo, 128)
      hi = mulDiv113c(srcDam, hi, 128)
    }
    phys = { min: lo, max: hi }
  } else if (skill.id === 242) {
    // #242 Hunger (`descdam = 14`, D2Client.dll `0x6FAE2E20`):
    // 0x6FAE1220 returns 1x integer weapon physical min/max; 0x6FAE2E20 then applies
    // `phys + trunc(phys * (-75) / 100)` in 1x units and `0x6FADF0A0` enforces `min >= max => max = min + 1`,
    // while gear elemental damage added below remains unreduced.
    const range = physicalRange256(input, skill, selected, unit, options?.unitHas)
    const lo1x = Math.max(range.min, 0) >> 8
    const hi1x = Math.max(range.max, 0) >> 8
    const lo = Math.max(0, lo1x + idiv(lo1x * -75, 100))
    let hi = Math.max(0, hi1x + idiv(hi1x * -75, 100))
    if (lo >= hi) hi = lo + 1
    phys = { min: lo << 8, max: hi << 8 }
  } else {
    // True server `D2Game.dll 0x6FCFC530`: adds `skillPhys256` BEFORE scaling by `srcDam / 128`.
    const range = physicalRange256(input, skill, selected, unit, options?.unitHas)
    let lo = Math.max(range.min + skillPhys256.min, 0)
    let hi = Math.max(range.max + skillPhys256.max, 0)
    if (srcDam !== 128) {
      lo = mulDiv113c(srcDam, lo, 128)
      hi = mulDiv113c(srcDam, hi, 128)
    }
    phys = { min: lo, max: hi }
  }
  const convPct = Math.max(0, Math.min(100, skill.magicConversionPct ?? 0))
  let convMagicMin = 0
  let convMagicMax = 0
  if (convPct > 0) {
    const convMin256 = calculatePercentage(phys.min, convPct, 100)
    const convMax256 = calculatePercentage(phys.max, convPct, 100)
    phys = {
      min: Math.max(0, phys.min - convMin256),
      max: Math.max(0, phys.max - convMax256),
    }
    convMagicMin = convMin256 >> 8
    convMagicMax = convMax256 >> 8
  }
  const elemConvPct = Math.max(0, Math.min(100, skill.physToElemConvertPct ?? 0))
  let convFireMin = 0
  let convFireMax = 0
  let convColdMin = 0
  let convColdMax = 0
  let convLightMin = 0
  let convLightMax = 0
  if (elemConvPct > 0) {
    const convElemMin256 = calculatePercentage(phys.min, elemConvPct, 100)
    const convElemMax256 = calculatePercentage(phys.max, elemConvPct, 100)
    phys = {
      min: Math.max(0, phys.min - convElemMin256),
      max: Math.max(0, phys.max - convElemMax256),
    }
    const convCh = resolveSkillElemChannel(skill.physToElemConvertType ?? skill.skillElemType)
    if (convCh === 'fire') {
      convFireMin = convElemMin256 >> 8
      convFireMax = convElemMax256 >> 8
    } else if (convCh === 'cold') {
      convColdMin = convElemMin256 >> 8
      convColdMax = convElemMax256 >> 8
    } else if (convCh === 'magic') {
      convMagicMin += convElemMin256 >> 8
      convMagicMax += convElemMax256 >> 8
    } else {
      convLightMin = convElemMin256 >> 8
      convLightMax = convElemMax256 >> 8
    }
  }
  const elemSrcDam = skill.kick ? 128 : srcDam
  const fire = elementRange(unit, S.FIREMINDAM, S.FIREMAXDAM, S.PASSIVE_FIRE_MASTERY, elemSrcDam)
  const light = elementRange(unit, S.LIGHTMINDAM, S.LIGHTMAXDAM, S.PASSIVE_LTNG_MASTERY, elemSrcDam)
  const cold = elementRange(unit, S.COLDMINDAM, S.COLDMAXDAM, S.PASSIVE_COLD_MASTERY, elemSrcDam)
  const magic = elementRange(unit, S.MAGICMINDAM, S.MAGICMAXDAM, S.PASSIVE_MAG_MASTERY, elemSrcDam)
  const poison = poisonRange(unit, elemSrcDam)
  const skillElemMin = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMin ?? 0))
  const skillElemMax = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMax ?? 0))
  const elemChannel = resolveSkillElemChannel(skill.skillElemType)
  const physMin = phys.min >> 8
  const physMax = phys.max >> 8
  const veng = skill.id === 111 ? computeVengeanceElemental113c(input, skill, selected, unit) : null
  const dtail =
    skill.id === 270
      ? computeDragonTailExplosion113c(skill, phys.min, phys.max, unit(S.PASSIVE_FIRE_MASTERY))
      : null
  return {
    kind: 'weapon',
    physMin,
    physMax,
    fireMin:
      fire.min +
      convFireMin +
      (veng?.fireMin ?? 0) +
      (dtail?.fireMin ?? 0) +
      (skillElemMax > 0 && elemChannel === 'fire' ? skillElemMin : 0),
    fireMax:
      fire.max +
      convFireMax +
      (veng?.fireMax ?? 0) +
      (dtail?.fireMax ?? 0) +
      (skillElemMax > 0 && elemChannel === 'fire' ? skillElemMax : 0),
    coldMin:
      cold.min +
      convColdMin +
      (veng?.coldMin ?? 0) +
      (skillElemMax > 0 && elemChannel === 'cold' ? skillElemMin : 0),
    coldMax:
      cold.max +
      convColdMax +
      (veng?.coldMax ?? 0) +
      (skillElemMax > 0 && elemChannel === 'cold' ? skillElemMax : 0),
    lightMin:
      light.min +
      convLightMin +
      (veng?.lightMin ?? 0) +
      (skillElemMax > 0 && elemChannel === 'light' ? skillElemMin : 0),
    lightMax:
      light.max +
      convLightMax +
      (veng?.lightMax ?? 0) +
      (skillElemMax > 0 && elemChannel === 'light' ? skillElemMax : 0),
    magicMin: magic.min + convMagicMin + (skillElemMax > 0 && elemChannel === 'magic' ? skillElemMin : 0),
    magicMax: magic.max + convMagicMax + (skillElemMax > 0 && elemChannel === 'magic' ? skillElemMax : 0),
    poisonMin: poison.min + (skillElemMax > 0 && elemChannel === 'poison' ? skillElemMin : 0),
    poisonMax: poison.max + (skillElemMax > 0 && elemChannel === 'poison' ? skillElemMax : 0),
  }
}

/** The one function that composes the displayed damage text from the components (rule 17). */
export function composeDamageText(d: CombatDamageComponents): string {
  if (d.kind === 'none') return '--'
  const min = d.physMin + d.fireMin + d.coldMin + d.lightMin + d.magicMin + d.poisonMin
  const max = d.physMax + d.fireMax + d.coldMax + d.lightMax + d.magicMax + d.poisonMax
  return `${min}-${max}`
}
