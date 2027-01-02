/**
 * Character-sheet damage color resolution, formula breakdown builder, and per-hand stat aggregation.
 */

import { S, assertInt, idiv } from './combat-stats-types.ts'
import type {
  CombatColor,
  CombatDamageComponents,
  CombatDamageFormulaBreakdown,
  CombatHandStats,
  CombatInput,
  CombatSkillInput,
  CombatSpellDamageBreakdown,
  CombatStateColorFlag,
  Side,
  StatReader,
} from './combat-stats-types.ts'
import {
  arm,
  attackRatingFor,
  canDualWield,
  equippedWeaponSide,
  isThrowAttack,
  isWeaponItem,
  makeUnitHas,
  makeUnitView,
  mergedArms,
  primaryWeaponSide,
  readMinEdPct,
  resolveAttackRatingColor113c,
  resolveDualWieldArArms,
  resolveDualWieldArms,
  secondaryWeaponSide,
  selectSkillWeapon,
  weaponLocalDamage,
  weaponMasteryBonus,
  wieldType,
} from './combat-weapon-view.ts'
import {
  composeDamageText,
  computeDragonTailExplosion113c,
  computeVengeanceElemental113c,
  damageFor,
  effectiveSkillPhys256,
  effectiveSrcDam,
  isWeaponSkill,
  kickRange256,
  resolveSkillElemChannel,
} from './combat-damage-calc.ts'

/** Rule 16: red if any active state has the red column, else blue if any has the blue column. */
function flagColor(input: CombatInput, red: CombatStateColorFlag, blue: CombatStateColorFlag): CombatColor {
  if (input.hasStateColorFlag(red)) return 'red'
  return input.hasStateColorFlag(blue) ? 'blue' : 'white'
}

function buildFormulaBreakdown(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
  unitWithoutStates: StatReader,
  damage: CombatDamageComponents,
  options?: {
    readonly suppressSkillPhys?: boolean
    readonly suppressSkillElem?: boolean
    readonly unitHas?: ((statId: number) => boolean) | undefined
  },
): CombatDamageFormulaBreakdown {
  const finalMin = damage.physMin + damage.fireMin + damage.coldMin + damage.lightMin + damage.magicMin + damage.poisonMin
  const finalMax = damage.physMax + damage.fireMax + damage.coldMax + damage.lightMax + damage.magicMax + damage.poisonMax

  if (damage.kind === 'none') {
    return {
      kind: 'none',
      skillId: skill.id,
      weaponMin: 0,
      weaponMax: 0,
      offWeaponFlatMin: 0,
      offWeaponFlatMax: 0,
      physBaseMin: 0,
      physBaseMax: 0,
      strEdPct: 0,
      dexEdPct: 0,
      masteryEdPct: 0,
      skillEdPct: 0,
      gearEdPct: 0,
      auraEdPct: 0,
      totalMinEdPct: 0,
      totalMaxEdPct: 0,
      skillPhysMin: 0,
      skillPhysMax: 0,
      srcDam: 128,
      magicConversionPct: 0,
      physMin: 0,
      physMax: 0,
      fireMin: 0,
      fireMax: 0,
      coldMin: 0,
      coldMax: 0,
      lightMin: 0,
      lightMax: 0,
      magicMin: 0,
      magicMax: 0,
      poisonMin: 0,
      poisonMax: 0,
      skillElemMin: 0,
      skillElemMax: 0,
      skillElemType: undefined,
      finalMin: 0,
      finalMax: 0,
    }
  }

  if (damage.kind === 'spell') {
    const sb: CombatSpellDamageBreakdown = skill.spellBreakdown ?? {
      spellType: 'magic',
      baseMin: damage.physMin,
      baseMax: damage.physMax,
      synergyBonusPct: 0,
      withSynergyMin: damage.physMin,
      withSynergyMax: damage.physMax,
      masteryBonusPct: 0,
      equipSpellDamagePct: 0,
      auraBonusPct: 0,
      finalMin: damage.physMin,
      finalMax: damage.physMax,
    }
    return {
      kind: 'spell',
      skillId: skill.id,
      weaponMin: 0,
      weaponMax: 0,
      offWeaponFlatMin: 0,
      offWeaponFlatMax: 0,
      physBaseMin: sb.baseMin,
      physBaseMax: sb.baseMax,
      strEdPct: 0,
      dexEdPct: 0,
      masteryEdPct: sb.masteryBonusPct,
      skillEdPct: sb.synergyBonusPct,
      gearEdPct: sb.equipSpellDamagePct,
      auraEdPct: sb.auraBonusPct,
      totalMinEdPct: sb.masteryBonusPct + sb.equipSpellDamagePct + sb.auraBonusPct,
      totalMaxEdPct: sb.masteryBonusPct + sb.equipSpellDamagePct + sb.auraBonusPct,
      skillPhysMin: 0,
      skillPhysMax: 0,
      srcDam: 128,
      magicConversionPct: 0,
      physMin: damage.physMin,
      physMax: damage.physMax,
      fireMin: 0,
      fireMax: 0,
      coldMin: 0,
      coldMax: 0,
      lightMin: 0,
      lightMax: 0,
      magicMin: 0,
      magicMax: 0,
      poisonMin: 0,
      poisonMax: 0,
      skillElemMin: 0,
      skillElemMax: 0,
      skillElemType: undefined,
      spellBreakdown: sb,
      finalMin,
      finalMax,
    }
  }

  const skillPhys256 = options?.suppressSkillPhys ? { min: 0, max: 0 } : effectiveSkillPhys256(skill)
  const skillElemMin = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMin ?? 0))
  const skillElemMax = options?.suppressSkillElem ? 0 : Math.max(0, Math.trunc(skill.skillElemMax ?? 0))
  const skillElemType = skill.skillElemType
  const elemChannel = resolveSkillElemChannel(skillElemType)
  const vengeanceBreakdown =
    skill.id === 111 ? computeVengeanceElemental113c(input, skill, selected, unit) : undefined
  const dragonTailBreakdown =
    skill.id === 270
      ? (() => {
          const kickPhys256 = kickRange256(input, { ...skill, damagePercent: 0 }, unit)
          return computeDragonTailExplosion113c(skill, kickPhys256.min, kickPhys256.max, unit(S.PASSIVE_FIRE_MASTERY))
        })()
      : undefined
  const eqFireMin = Math.max(
    0,
    damage.fireMin -
      (vengeanceBreakdown?.fireMin ?? 0) -
      (dragonTailBreakdown?.fireMin ?? 0) -
      (skillElemMax > 0 && elemChannel === 'fire' ? skillElemMin : 0),
  )
  const eqFireMax = Math.max(
    0,
    damage.fireMax -
      (vengeanceBreakdown?.fireMax ?? 0) -
      (dragonTailBreakdown?.fireMax ?? 0) -
      (skillElemMax > 0 && elemChannel === 'fire' ? skillElemMax : 0),
  )
  const eqColdMin = Math.max(
    0,
    damage.coldMin -
      (vengeanceBreakdown?.coldMin ?? 0) -
      (skillElemMax > 0 && elemChannel === 'cold' ? skillElemMin : 0),
  )
  const eqColdMax = Math.max(
    0,
    damage.coldMax -
      (vengeanceBreakdown?.coldMax ?? 0) -
      (skillElemMax > 0 && elemChannel === 'cold' ? skillElemMax : 0),
  )
  const eqLightMin = Math.max(
    0,
    damage.lightMin -
      (vengeanceBreakdown?.lightMin ?? 0) -
      (skillElemMax > 0 && elemChannel === 'light' ? skillElemMin : 0),
  )
  const eqLightMax = Math.max(
    0,
    damage.lightMax -
      (vengeanceBreakdown?.lightMax ?? 0) -
      (skillElemMax > 0 && elemChannel === 'light' ? skillElemMax : 0),
  )
  const eqMagicMin = Math.max(0, damage.magicMin - (skillElemMax > 0 && elemChannel === 'magic' ? skillElemMin : 0))
  const eqMagicMax = Math.max(0, damage.magicMax - (skillElemMax > 0 && elemChannel === 'magic' ? skillElemMax : 0))
  const eqPoisonMin = Math.max(0, damage.poisonMin - (skillElemMax > 0 && elemChannel === 'poison' ? skillElemMin : 0))
  const eqPoisonMax = Math.max(0, damage.poisonMax - (skillElemMax > 0 && elemChannel === 'poison' ? skillElemMax : 0))

  const gearMaxEd = unitWithoutStates(S.DAMAGEPERCENT) + unitWithoutStates(S.ITEM_MAXDAMAGE_PERCENT)
  const auraMaxEd = unit(S.DAMAGEPERCENT) + unit(S.ITEM_MAXDAMAGE_PERCENT) - gearMaxEd

  if (skill.id === 97 && input.shield) {
    const sh = input.shield
    const hsMin = input.holyShieldFlatBonus?.min ?? 0
    const hsMax = input.holyShieldFlatBonus?.max ?? 0
    const normal = unit(S.ITEM_NORMALDAMAGE)
    const physBaseMin = sh.minDam + hsMin + normal
    const physBaseMax = sh.maxDam + hsMax + normal
    const strEdPct = sh.strBonus !== 0 ? idiv(sh.strBonus * input.strength, 100) : 0
    const dexEdPct = sh.dexBonus !== 0 ? idiv(sh.dexBonus * input.dexterity, 100) : 0
    const baseEd = Math.max(-90, skill.damagePercent + strEdPct + dexEdPct + unit(S.DAMAGEPERCENT))
    const totalMaxEdPct = baseEd + unit(S.ITEM_MAXDAMAGE_PERCENT)
    const unitMinPct = readMinEdPct(unit, options?.unitHas)
    const totalMinEdPct = baseEd + unitMinPct
    return {
      kind: 'weapon',
      skillId: skill.id,
      weaponMin: sh.minDam,
      weaponMax: sh.maxDam,
      offWeaponFlatMin: hsMin + normal,
      offWeaponFlatMax: hsMax + normal,
      physBaseMin,
      physBaseMax,
      strEdPct,
      dexEdPct,
      masteryEdPct: 0,
      skillEdPct: skill.damagePercent,
      gearEdPct: gearMaxEd,
      auraEdPct: auraMaxEd,
      totalMinEdPct,
      totalMaxEdPct,
      skillPhysMin: hsMin,
      skillPhysMax: hsMax,
      srcDam: 128,
      magicConversionPct: 0,
      physMin: damage.physMin,
      physMax: damage.physMax,
      fireMin: 0,
      fireMax: 0,
      coldMin: 0,
      coldMax: 0,
      lightMin: 0,
      lightMax: 0,
      magicMin: 0,
      magicMax: 0,
      poisonMin: 0,
      poisonMax: 0,
      skillElemMin: 0,
      skillElemMax: 0,
      skillElemType: undefined,
      finalMin,
      finalMax,
    }
  }

  if (skill.kick) {
    const n = Math.max(input.dexterity + input.strength - 20, 1)
    const kickStat = unit(S.ITEM_KICKDAMAGE)
    const bootsMin = input.boots ? input.boots.minDam + kickStat * 2 : kickStat
    const bootsMax = input.boots ? input.boots.maxDam + kickStat * 2 : kickStat
    const weaponMin = idiv(n, 4) + bootsMin
    const weaponMax = idiv(n, 3) + bootsMax
    const strEdPct = input.boots && input.boots.strBonus !== 0 ? idiv(input.boots.strBonus * input.strength, 100) : 0
    const dexEdPct = input.boots && input.boots.dexBonus !== 0 ? idiv(input.boots.dexBonus * input.dexterity, 100) : 0
    const kickSkillEdPct = skill.id === 270 ? 0 : skill.damagePercent
    const kickGearEd = input.boots ? gearMaxEd : 0
    const kickAuraEd = input.boots ? auraMaxEd : 0
    const totalEd = kickSkillEdPct + strEdPct + dexEdPct + kickGearEd + kickAuraEd
    return {
      kind: 'kick',
      skillId: skill.id,
      weaponMin,
      weaponMax,
      offWeaponFlatMin: 0,
      offWeaponFlatMax: 0,
      physBaseMin: weaponMin,
      physBaseMax: weaponMax,
      strEdPct,
      dexEdPct,
      masteryEdPct: 0,
      skillEdPct: kickSkillEdPct,
      gearEdPct: kickGearEd,
      auraEdPct: kickAuraEd,
      totalMinEdPct: totalEd,
      totalMaxEdPct: totalEd,
      skillPhysMin: 0,
      skillPhysMax: 0,
      srcDam: 128,
      magicConversionPct: Math.max(0, Math.min(100, skill.magicConversionPct ?? 0)),
      physMin: damage.physMin,
      physMax: damage.physMax,
      fireMin: eqFireMin,
      fireMax: eqFireMax,
      coldMin: eqColdMin,
      coldMax: eqColdMax,
      lightMin: eqLightMin,
      lightMax: eqLightMax,
      magicMin: eqMagicMin,
      magicMax: eqMagicMax,
      poisonMin: eqPoisonMin,
      poisonMax: eqPoisonMax,
      skillElemMin,
      skillElemMax,
      skillElemType,
      dragonTailBreakdown,
      finalMin,
      finalMax,
    }
  }

  const item = selected === null ? null : arm(input, selected)
  const normal = unit(S.ITEM_NORMALDAMAGE)
  let weaponMin: number
  let weaponMax: number
  let rawMin: number
  let rawMax: number
  let strEdPct = 0
  let dexEdPct = 0
  let masteryEdPct = 0

  if (isWeaponItem(item)) {
    let minStat: number = S.MINDAMAGE
    let maxStat: number = S.MAXDAMAGE
    if (isThrowAttack(item, skill)) {
      minStat = S.ITEM_THROW_MINDAMAGE
      maxStat = S.ITEM_THROW_MAXDAMAGE
    } else if (wieldType(input) === 2) {
      minStat = S.SECONDARY_MINDAMAGE
      maxStat = S.SECONDARY_MAXDAMAGE
    }
    weaponMin = weaponLocalDamage(item, minStat, input.clvl)
    weaponMax = weaponLocalDamage(item, maxStat, input.clvl)
    rawMin = unit(minStat)
    rawMax = unit(maxStat)
    if (item.weapon.strBonus !== 0) strEdPct = idiv(item.weapon.strBonus * input.strength, 100)
    if (item.weapon.dexBonus !== 0) dexEdPct = idiv(item.weapon.dexBonus * input.dexterity, 100)
    masteryEdPct = weaponMasteryBonus(input, item, skill, 'damage')
  } else {
    weaponMin = 1
    weaponMax = 2
    rawMin = Math.max(unit(S.MINDAMAGE), 1)
    rawMax = Math.max(unit(S.MAXDAMAGE), 2)
    strEdPct = input.strength
  }

  const physBaseMin = Math.max(1, rawMin + normal)
  const physBaseMax = Math.max(physBaseMin + 1, rawMax + normal)
  const offWeaponFlatMin = physBaseMin - weaponMin
  const offWeaponFlatMax = physBaseMax - weaponMax
  const skillEdPct = skill.id === 111 ? 0 : skill.damagePercent
  const basePct = Math.max(skillEdPct + unit(S.DAMAGEPERCENT) + strEdPct + dexEdPct + masteryEdPct, -90)
  const unitMinPct = readMinEdPct(unit, options?.unitHas)
  const unitMaxPct = unit(S.ITEM_MAXDAMAGE_PERCENT)

  return {
    kind: 'weapon',
    skillId: skill.id,
    weaponMin,
    weaponMax,
    offWeaponFlatMin,
    offWeaponFlatMax,
    physBaseMin,
    physBaseMax,
    strEdPct,
    dexEdPct,
    masteryEdPct,
    skillEdPct,
    gearEdPct: gearMaxEd,
    auraEdPct: auraMaxEd,
    totalMinEdPct: basePct + unitMinPct,
    totalMaxEdPct: basePct + unitMaxPct,
    skillPhysMin: skillPhys256.min >> 8,
    skillPhysMax: skillPhys256.max >> 8,
    srcDam:
      isWeaponItem(item) && item.weapon.twoHanded && wieldType(input) === 2 && skill.id === 257 && effectiveSrcDam(skill) === 48
        ? 24
        : isWeaponItem(item) && item.weapon.twoHanded && wieldType(input) === 2 && skill.id === 266 && effectiveSrcDam(skill) === 96
          ? 48
          : effectiveSrcDam(skill),
    magicConversionPct: Math.max(0, Math.min(100, skill.magicConversionPct ?? 0)),
    physMin: damage.physMin,
    physMax: damage.physMax,
    fireMin: eqFireMin,
    fireMax: eqFireMax,
    coldMin: eqColdMin,
    coldMax: eqColdMax,
    lightMin: eqLightMin,
    lightMax: eqLightMax,
    magicMin: eqMagicMin,
    magicMax: eqMagicMax,
    poisonMin: eqPoisonMin,
    poisonMax: eqPoisonMax,
    skillElemMin,
    skillElemMax,
    skillElemType,
    isMultiComponent: skill.isMultiComponentSkill === true && skillElemMax > 0 ? true : undefined,
    multiComponentOrder:
      skill.isMultiComponentSkill === true && skillElemMax > 0
        ? (skill.multiComponentOrder ?? 'weapon-first')
        : undefined,
    weaponHitMin:
      skill.isMultiComponentSkill === true && skillElemMax > 0
        ? Math.max(0, finalMin - skillElemMin)
        : undefined,
    weaponHitMax:
      skill.isMultiComponentSkill === true && skillElemMax > 0
        ? Math.max(0, finalMax - skillElemMax)
        : undefined,
    attachedSkillBreakdown: skill.skillElemBreakdown ?? undefined,
    vengeanceBreakdown,
    finalMin,
    finalMax,
  }
}

/** `D2Client.dll` `0x6FADE190` jump table `0x6FADE254`: `Skills.txt` `EType` 1 fire -> 1, 2 ltng -> 9, 3 mag / 4 cold -> 3, 5 pois -> 2. */
function skillElemTypeColor113c(type: string | undefined): CombatColor | null {
  switch ((type ?? '').toLowerCase()) {
    case 'fire':
      return 'red'
    case 'ltng':
    case 'light':
    case 'lightning':
      return 'yellow'
    case 'mag':
    case 'magic':
    case 'cold':
      return 'blue'
    case 'pois':
    case 'poison':
      return 'green'
    default:
      return null
  }
}

function resolveDamageColor113c(
  input: CombatInput,
  skill: CombatSkillInput,
  damage: CombatDamageComponents,
  skillElemAdded: boolean,
  unit?: StatReader,
): CombatColor {
  if (damage.kind !== 'weapon') {
    // D2Client.dll 0x6FAE0810 (`descdam[8]`: #41 Inferno, #230 Arctic Blast, #272 Wake of Inferno)
    // and 0x6FAE50D7 (`descdam[9]`: #46 Blaze, #51 Fire Wall, #225 Firestorm) color spell damage
    // directly via `0x6FADC830(EType)`.
    if (
      damage.kind === 'spell' &&
      (skill.id === 41 ||
        skill.id === 46 ||
        skill.id === 51 ||
        skill.id === 225 ||
        skill.id === 230 ||
        skill.id === 272)
    ) {
      return skillElemTypeColor113c(skill.skillElemType ?? skill.spellBreakdown?.spellType) ?? 'white'
    }
    return flagColor(input, 'damred', 'damblue')
  }
  // #20 Lightning Bolt (`0x6FAE08C0`): the only colour write is `0x6FADE190` at `0x6FAE0AA2`
  // (EType ltng -> 9); neither the poison nor the damblue/damred helpers run on this path.
  if (skill.id === 20) return 'yellow'
  // `0x6FAE0B40` (`0x6FAE0BA6`): with `bAddSkillElem`, `0x6FADE190` seeds the colour from the skill EType.
  // `0x6FAE4E50` (`descdam[11]` #111 Vengeance): `0x6FADC830(EType=4 cold)` seeds `3` (`blue`) before `0x6FAE4D70`
  // (`0x6FAE1220`/`0x6FAE0E30`) and falls back to `3` (`blue`) at `0x6FAE5049`.
  // `0x6FAE2BF0` (`descdam[16]` #270 Dragon Tail): `0x6FADC830(EType=1 fire)` seeds `1` (`red`) before `0x6FAE0E30`.
  let color: CombatColor =
    skill.id === 111
      ? 'blue'
      : skill.id === 270
        ? 'red'
        : skillElemAdded
          ? (skillElemTypeColor113c(skill.skillElemType) ?? 'white')
          : 'white'
  // `0x6FAE0E34..0x6FAE0FDD` iterates table `0x6FB869B4`: [1 fire (48/49), 9 ltng (50/51),
  // 3 cold (54/55), 3 magic (52/53)] whenever either gear stat is non-zero (distinct from skill-only
  // elemental damage on single-wield `0x6FAE4C00`), BEFORE poison / damblue / damred.
  if (unit && skill.id !== 97) {
    if (unit(S.FIREMINDAM) !== 0 || unit(S.FIREMAXDAM) !== 0) color = 'red'
    if (unit(S.LIGHTMINDAM) !== 0 || unit(S.LIGHTMAXDAM) !== 0) color = 'yellow'
    if (unit(S.COLDMINDAM) !== 0 || unit(S.COLDMAXDAM) !== 0) color = 'blue'
    if (unit(S.MAGICMINDAM) !== 0 || unit(S.MAGICMAXDAM) !== 0) color = 'blue'
  }
  // `0x6FAE0E30`: gear poison (stats 57/58, `0x6FAE0FE3..0x6FAE1180`) -> 2 green, then the damblue
  // state check (`0x6FAE11F1`) -> 3 blue, then the damred state check (`0x6FAE1202`) -> 1 red.
  if (damage.poisonMax > 0) color = 'green'
  if (input.hasStateColorFlag('damblue')) color = 'blue'
  if (input.hasStateColorFlag('damred')) color = 'red'
  return color
}

export function handStats(input: CombatInput, skill: CombatSkillInput): CombatHandStats {
  const dualArms = isWeaponSkill(skill) && !skill.kick ? resolveDualWieldArms(input, skill) : null
  const dualArArms = isWeaponSkill(skill) && !skill.kick ? resolveDualWieldArArms(input, skill) : null
  // True server values: show skill elemental on dual-wield #259/#269/#274 and preview
  // skill phys/elem on single-wield #133/#147/#260 (rather than suppressing as in D2Client LCS).
  const suppressDualSkillElem = false
  const isSingleHandDescdam19 = false
  const selected = dualArms
    ? dualArms[0]
    : dualArArms
      ? dualArArms[0]
      : isWeaponSkill(skill) && skill.kick
        ? null
        : selectSkillWeapon(input, skill)
  const merged = mergedArms(input, skill, skill.kick ? null : selected)
  const unit = makeUnitView(input, merged, true)
  const unitHas = makeUnitHas(input, merged, true)
  const unitWithoutStates = makeUnitView(input, merged, false)
  const damage = damageFor(input, skill, selected, unit, {
    suppressSkillElem: suppressDualSkillElem || isSingleHandDescdam19,
    suppressSkillPhys: isSingleHandDescdam19,
    unitHas,
  })
  const primaryText = composeDamageText(damage)
  // D2Client.dll 0x6FADC3D0 (descatt[5], skill.kick):
  // Unmerge primary weapon (`INVENTORY_GetEquippedWeapon` #10061) ONLY around `UNITS_GetAttackRate` (#10621),
  // then restore primary weapon BEFORE reading `ITEM_TOHIT_PERCENT` (0x77) & `PROGRESSIVE_TOHIT` (0x145).
  let arBaseUnit = unit
  let arBaseUnitWithoutStates = unitWithoutStates
  let arPctUnit = unit
  let arPctUnitWithoutStates = unitWithoutStates
  if (skill.kick) {
    const restPrimary = primaryWeaponSide(input)
    const restSecondary = secondaryWeaponSide(input, restPrimary)
    const restMerged: Record<Side, boolean> = { right: true, left: true }
    if (canDualWield(input.charClass) && restSecondary !== null) {
      restMerged[restSecondary] = false
    }
    const eqSide = equippedWeaponSide(input)
    const unmergedForBase: Record<Side, boolean> = { ...restMerged }
    if (eqSide !== null) unmergedForBase[eqSide] = false
    arBaseUnit = makeUnitView(input, unmergedForBase, true)
    arBaseUnitWithoutStates = makeUnitView(input, unmergedForBase, false)
    arPctUnit = makeUnitView(input, restMerged, true)
    arPctUnitWithoutStates = makeUnitView(input, restMerged, false)
  }
  const primaryAr = attackRatingFor(input, skill, selected, unit, input.dexterity, {
    baseUnit: arBaseUnit,
    pctUnit: arPctUnit,
  })
  const primaryBaseAr = attackRatingFor(
    input,
    skill,
    selected,
    unitWithoutStates,
    input.dexterityWithoutStates,
    {
      baseUnit: arBaseUnitWithoutStates,
      pctUnit: arPctUnitWithoutStates,
    },
  )
  const arColor = resolveAttackRatingColor113c(input, skill, selected, arPctUnit)
  const dualSkillElemAdded = (Boolean(dualArms) && !suppressDualSkillElem) || skill.id === 266
  const dmgColor = resolveDamageColor113c(input, skill, damage, dualSkillElemAdded, unit)
  let formulaBreakdown = buildFormulaBreakdown(input, skill, selected, unit, unitWithoutStates, damage, {
    suppressSkillPhys: isSingleHandDescdam19,
    suppressSkillElem: suppressDualSkillElem || isSingleHandDescdam19,
    unitHas,
  })

  let secArForDual: number | undefined
  if (dualArArms) {
    const arSecSide = dualArArms[1]
    const arSecMerged = mergedArms(input, skill, arSecSide)
    const arSecUnit = makeUnitView(input, arSecMerged, true)
    secArForDual = attackRatingFor(input, skill, arSecSide, arSecUnit, input.dexterity)
  }

  if (dualArms && damage.kind !== 'none') {
    const secSide = dualArms[1]
    const secMerged = mergedArms(input, skill, secSide)
    const secUnit = makeUnitView(input, secMerged, true)
    const secUnitHas = makeUnitHas(input, secMerged, true)
    const secUnitWithoutStates = makeUnitView(input, secMerged, false)
    const secDamage = damageFor(input, skill, secSide, secUnit, {
      suppressSkillElem: suppressDualSkillElem,
      unitHas: secUnitHas,
    })
    const secText = composeDamageText(secDamage)
    const secAr = secArForDual ?? attackRatingFor(input, skill, secSide, secUnit, input.dexterity)
    const secColor = resolveDamageColor113c(input, skill, secDamage, dualSkillElemAdded, secUnit)
    const secBreakdown = buildFormulaBreakdown(input, skill, secSide, secUnit, secUnitWithoutStates, secDamage, {
      suppressSkillElem: suppressDualSkillElem,
      unitHas: secUnitHas,
    })
    formulaBreakdown = {
      ...formulaBreakdown,
      secondaryWeaponBreakdown: secBreakdown,
    }
    const usesDualArBox = Boolean(dualArArms)
    return {
      attackRating: primaryAr,
      baseAttackRating: primaryBaseAr,
      attackRatingColor: arColor,
      damage,
      damageText: primaryText,
      damageColor: dmgColor,
      damageTopText: primaryText,
      damageBottomText: secText,
      damageTopColor: dmgColor,
      damageBottomColor: secColor,
      secondaryDamage: secDamage,
      secondaryDamageText: secText,
      secondaryAttackRating: secAr,
      attackRatingTop: usesDualArBox ? primaryAr : undefined,
      attackRatingBottom: usesDualArBox ? secAr : undefined,
      weaponArm: selected,
      formulaBreakdown,
    }
  }

  const skillElemMin = Math.max(0, Math.trunc(skill.skillElemMin ?? 0))
  const skillElemMax = Math.max(0, Math.trunc(skill.skillElemMax ?? 0))
  if (skill.isMultiComponentSkill && skillElemMax > 0 && damage.kind === 'weapon') {
    const totalMin = damage.physMin + damage.fireMin + damage.coldMin + damage.lightMin + damage.magicMin + damage.poisonMin
    const totalMax = damage.physMax + damage.fireMax + damage.coldMax + damage.lightMax + damage.magicMax + damage.poisonMax
    const weaponHitMin = Math.max(0, totalMin - skillElemMin)
    const weaponHitMax = Math.max(0, totalMax - skillElemMax)
    const weaponHitText = `${weaponHitMin}-${weaponHitMax}`
    const skillElemText = `${skillElemMin}-${skillElemMax}`
    const order = skill.multiComponentOrder ?? 'weapon-first'
    return {
      attackRating: primaryAr,
      baseAttackRating: primaryBaseAr,
      attackRatingColor: arColor,
      damage,
      damageText: primaryText,
      damageColor: dmgColor,
      damageTopText: order === 'elem-first' ? skillElemText : weaponHitText,
      damageBottomText: order === 'elem-first' ? weaponHitText : skillElemText,
      damageTopColor: dmgColor,
      damageBottomColor: dmgColor,
      ...(dualArArms && secArForDual !== undefined
        ? {
            secondaryAttackRating: secArForDual,
            attackRatingTop: primaryAr,
            attackRatingBottom: secArForDual,
          }
        : {}),
      weaponArm: selected,
      formulaBreakdown,
    }
  }

  return {
    attackRating: primaryAr,
    baseAttackRating: primaryBaseAr,
    attackRatingColor: arColor,
    damage,
    damageText: primaryText,
    damageColor: dmgColor,
    ...(dualArArms && secArForDual !== undefined
      ? {
          secondaryAttackRating: secArForDual,
          attackRatingTop: primaryAr,
          attackRatingBottom: secArForDual,
        }
      : {}),
    weaponArm: selected,
    formulaBreakdown,
  }
}

export function validateInput(input: CombatInput): void {
  assertInt(input.clvl, 'clvl')
  assertInt(input.toHitFactor, 'toHitFactor')
  assertInt(input.strength, 'strength')
  assertInt(input.dexterity, 'dexterity')
  assertInt(input.dexterityWithoutStates, 'dexterityWithoutStates')
  for (const skill of [input.leftSkill, input.rightSkill]) {
    assertInt(skill.level, `skill ${skill.id} level`)
    assertInt(skill.toHitPercent, `skill ${skill.id} toHitPercent`)
    assertInt(skill.damagePercent, `skill ${skill.id} damagePercent`)
    if (skill.srcDam < 0 || skill.srcDam > 255) throw new Error(`combat-stats: skill ${skill.id} SrcDam ${skill.srcDam} out of byte range`)
  }
  for (const side of ['right', 'left'] as const) {
    const item = arm(input, side)
    if (!item || item.weapon === null) continue
    for (const v of [item.weapon.minDam, item.weapon.maxDam, item.weapon.twoHandMinDam, item.weapon.twoHandMaxDam,
      item.weapon.minMisDam, item.weapon.maxMisDam, item.weapon.strBonus, item.weapon.dexBonus]) {
      assertInt(v, `Weapons.txt value of ${item.weapon.code}`)
    }
  }
  // Fail fast on an inconsistent primary weapon (throws when invalid).
  primaryWeaponSide(input)
}
