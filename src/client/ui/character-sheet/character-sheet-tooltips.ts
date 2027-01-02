import type { BaseStatKey } from '../../../common/units/unit-types.ts'
import { CANONICAL_CHARSTATS, type CharacterClassCode } from '../../../common/units/classes.ts'
import type { CharacterSheetAttributes, DamageHandKey, StatGainTooltipLine } from './character-sheet-context.ts'
import type { CombatDamageFormulaBreakdown } from '../../ui-model/combat-stats.ts'
import { getTblLang, requireTbl, type TblLang } from '../../i18n/lang.ts'
import { getSkillName } from '../../../common/skills/skills-meta.ts'

export function formatStatGainNumber(val: number): string {
  return Number(val.toFixed(2)).toString()
}

/**
 * Computes the 1-point attribute gain tooltip lines for a primary attribute (`str`, `dex`, `vit`, `ene`)
 * per Diablo II v1.13c (`CharStats.txt`, `Weapons.txt`, `D2Common.dll` `UNITS_GetAttackRate` / `UNITS_GetDefense`,
 * and `D2Game.dll` `SUNITDMG_ApplyDamageBonuses`).
 */
export function formatStatGainTooltipLines(
  statKey: BaseStatKey,
  classCode: CharacterClassCode | null,
  attrs: CharacterSheetAttributes,
  lang: TblLang = 'CHI',
): StatGainTooltipLine[] {
  if (classCode === null) return []
  const classStats = CANONICAL_CHARSTATS[classCode]
  const isEn = lang === 'ENG'
  const tblKeyByStat: Readonly<Record<BaseStatKey, string>> = {
    str: 'strchrstr',
    dex: 'strchrdex',
    vit: 'strchrvit',
    ene: 'strchreng',
  }
  const lines: StatGainTooltipLine[] = [
    {
      text: requireTbl(tblKeyByStat[statKey], lang),
      color: 'gold',
      font: 'fontexocet10',
      align: 'center',
    },
    {
      text: isEn ? 'Per +1 Attribute Point' : '每 1 点属性增益',
      color: 'tan',
      font: 'font8',
      align: 'center',
    },
  ]

  switch (statKey) {
    case 'vit': {
      const lifeGain = formatStatGainNumber(classStats.perStatPoint.lifePerVitality)
      const stamGain = formatStatGainNumber(classStats.perStatPoint.staminaPerVitality)
      lines.push({
        text: isEn ? `+${lifeGain} Life` : `+${lifeGain} 生命`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
      lines.push({
        text: isEn ? `+${stamGain} Stamina` : `+${stamGain} 耐力`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
      break
    }
    case 'ene': {
      const manaGain = formatStatGainNumber(classStats.perStatPoint.manaPerEnergy)
      lines.push({
        text: isEn ? `+${manaGain} Mana` : `+${manaGain} 法力`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
      break
    }
    case 'str': {
      const strBonus = attrs.weaponStrBonus ?? 100
      const baseMin = attrs.weaponPhysBaseMin ?? 1
      const baseMax = attrs.weaponPhysBaseMax ?? 2
      const isRanged = attrs.weaponIsRanged === true
      if (strBonus > 0) {
        const pct = formatStatGainNumber(strBonus / 100)
        const minGain = formatStatGainNumber((baseMin * strBonus) / 10000)
        const maxGain = formatStatGainNumber((baseMax * strBonus) / 10000)
        const rangeStr = minGain === maxGain ? minGain : `${minGain}-${maxGain}`
        const dmgLabel = isEn
          ? isRanged
            ? 'Ranged Damage'
            : 'Melee Damage'
          : isRanged
            ? '远程伤害'
            : '近战伤害'
        lines.push({
          text: `+${rangeStr} ${dmgLabel} (+${pct}%)`,
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      } else {
        lines.push({
          text: isEn ? '+0 Current Ranged Weapon Damage' : '+0 当前远程武器伤害',
          color: 'white',
          font: 'font8',
          align: 'center',
        })
        lines.push({
          text: isEn ? '(Unarmed/Melee: +1% Melee Damage)' : '(空手/常规近战: +1% 近战伤害)',
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      }
      break
    }
    case 'dex': {
      const arPct = attrs.arPctBonus ?? 0
      if (arPct !== 0) {
        const effAr = formatStatGainNumber(5 * (1 + arPct / 100))
        lines.push({
          text: isEn ? `+${effAr} Attack Rating (+5 Base)` : `+${effAr} 攻击准确率 (基础 +5)`,
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      } else {
        lines.push({
          text: isEn ? '+5 Attack Rating' : '+5 攻击准确率',
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      }
      lines.push({
        text: isEn ? '+0.25 Base Defense (+1 per 4 pts)' : '+0.25 基础防御力 (每 4 点 +1)',
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
      const dexBonus = attrs.weaponDexBonus ?? 0
      if (dexBonus > 0) {
        const pct = formatStatGainNumber(dexBonus / 100)
        const baseMin = attrs.weaponPhysBaseMin ?? 1
        const baseMax = attrs.weaponPhysBaseMax ?? 2
        const minGain = formatStatGainNumber((baseMin * dexBonus) / 10000)
        const maxGain = formatStatGainNumber((baseMax * dexBonus) / 10000)
        const rangeStr = minGain === maxGain ? minGain : `${minGain}-${maxGain}`
        const dmgLabel = isEn
          ? attrs.weaponIsRanged
            ? 'Ranged Damage'
            : 'Melee Damage'
          : attrs.weaponIsRanged
            ? '远程伤害'
            : '近战伤害'
        lines.push({
          text: `+${rangeStr} ${dmgLabel} (+${pct}%)`,
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      }
      break
    }
  }

  return lines
}

function fmtSignedPct(v: number): string {
  return v >= 0 ? `+${v}%` : `${v}%`
}

/**
 * Formats the 1.13c character-sheet damage formula breakdown tooltip lines for the left or right skill hand.
 * Uses `~` for all damage ranges (`308~424`, `1755~2416`).
 */
export function formatCharacterDamageTooltipLines(
  hand: DamageHandKey,
  attrs: CharacterSheetAttributes,
  lang: TblLang = getTblLang(),
): StatGainTooltipLine[] {
  const isEn = (lang as string) === 'en' || lang === 'ENG'
  const defaultAtkName = getSkillName(0, lang)
  const dmgLabel = isEn ? 'Damage' : '伤害'

  let formula: CombatDamageFormulaBreakdown | undefined =
    hand === 'left' ? attrs.leftDamageFormula : attrs.rightDamageFormula

  const rawSkillName = hand === 'left' ? attrs.leftSkillName : attrs.rightSkillName
  const skillLabel =
    formula?.skillId !== undefined && (!rawSkillName || (isEn && /[^\x00-\x7f]/.test(rawSkillName)))
      ? getSkillName(formula.skillId, lang)
      : rawSkillName || defaultAtkName

  if (!formula) {
    const rawDmgStr = (hand === 'left' ? attrs.leftSkillDmg : attrs.rightSkillDmg) || '1-2'
    if (rawDmgStr === '--') return []
    const m = /(\d+)\s*[-~]\s*(\d+)/.exec(rawDmgStr)
    const weaponMin = attrs.weaponPhysBaseMin ?? 1
    const weaponMax = attrs.weaponPhysBaseMax ?? 2
    const strBonus = attrs.weaponStrBonus ?? 100
    const dexBonus = attrs.weaponDexBonus ?? 0
    const strEdPct = strBonus !== 0 ? Math.trunc((strBonus * (attrs.str || 0)) / 100) : 0
    const dexEdPct = dexBonus !== 0 ? Math.trunc((dexBonus * (attrs.dex || 0)) / 100) : 0
    const totalEd = strEdPct + dexEdPct
    const finalMin = m ? Number(m[1]) : Math.max(1, Math.floor((weaponMin * (100 + totalEd)) / 100))
    const finalMax = m ? Number(m[2]) : Math.max(finalMin + 1, Math.floor((weaponMax * (100 + totalEd)) / 100))
    formula = {
      kind: 'weapon',
      weaponMin,
      weaponMax,
      offWeaponFlatMin: 0,
      offWeaponFlatMax: 0,
      physBaseMin: weaponMin,
      physBaseMax: weaponMax,
      strEdPct,
      dexEdPct,
      masteryEdPct: 0,
      skillEdPct: 0,
      gearEdPct: 0,
      auraEdPct: 0,
      totalMinEdPct: totalEd,
      totalMaxEdPct: totalEd,
      skillPhysMin: 0,
      skillPhysMax: 0,
      srcDam: 128,
      magicConversionPct: 0,
      physMin: finalMin,
      physMax: finalMax,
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
      finalMin,
      finalMax,
    }
  }

  if (formula.kind === 'none') return []

  const lines: StatGainTooltipLine[] = [
    {
      text: `${skillLabel} ${dmgLabel}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    },
  ]

  if (formula.kind === 'spell') {
    const sb = formula.spellBreakdown ?? {
      spellType: 'magic',
      baseMin: formula.physBaseMin,
      baseMax: formula.physBaseMax,
      synergyBonusPct: formula.skillEdPct,
      withSynergyMin: formula.physBaseMin,
      withSynergyMax: formula.physBaseMax,
      masteryBonusPct: formula.masteryEdPct,
      equipSpellDamagePct: formula.gearEdPct,
      auraBonusPct: formula.auraEdPct,
      finalMin: formula.finalMin,
      finalMax: formula.finalMax,
    }

    lines.push({
      text: isEn
        ? `Skill Base Damage: ${sb.baseMin}~${sb.baseMax}`
        : `技能基础伤害: ${sb.baseMin}~${sb.baseMax}`,
      color: 'white',
      font: 'font8',
      align: 'center',
    })

    if (sb.synergyBonusPct > 0) {
      lines.push({
        text: isEn
          ? `Synergy Bonus: +${sb.synergyBonusPct}% (→ ${sb.withSynergyMin}~${sb.withSynergyMax})`
          : `技能协同增伤: +${sb.synergyBonusPct}% (→ ${sb.withSynergyMin}~${sb.withSynergyMax})`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    const totalSpellPct = sb.masteryBonusPct + sb.equipSpellDamagePct + sb.auraBonusPct
    const spellParts: string[] = [
      isEn ? `Mastery +${sb.masteryBonusPct}%` : `法术精通 +${sb.masteryBonusPct}%`,
      isEn ? `Equip +${sb.equipSpellDamagePct}%` : `装备法伤 +${sb.equipSpellDamagePct}%`,
    ]
    if (sb.auraBonusPct > 0) {
      spellParts.push(isEn ? `Aura +${sb.auraBonusPct}%` : `光环 +${sb.auraBonusPct}%`)
    }
    lines.push({
      text: isEn
        ? `Spell Bonus (+${totalSpellPct}%): ${spellParts.join(' + ')}`
        : `法术增伤 (+${totalSpellPct}%): ${spellParts.join(' + ')}`,
      color: 'blue',
      font: 'font8',
      align: 'center',
    })

    let spellExpr: string
    const masteryAndEquipPct = sb.masteryBonusPct + sb.equipSpellDamagePct
    if (sb.synergyBonusPct > 0 && totalSpellPct > 0) {
      if (sb.auraBonusPct > 0 && masteryAndEquipPct > 0) {
        spellExpr = `⌊⌊${sb.baseMin}~${sb.baseMax} × (1+${sb.synergyBonusPct}%)⌋ × (1+${masteryAndEquipPct}%)⌋ × (1+${sb.auraBonusPct}%)`
      } else {
        spellExpr = `⌊${sb.baseMin}~${sb.baseMax} × (1+${sb.synergyBonusPct}%)⌋ × (1+${totalSpellPct}%)`
      }
    } else if (sb.synergyBonusPct > 0) {
      spellExpr = `${sb.baseMin}~${sb.baseMax} × (1+${sb.synergyBonusPct}%)`
    } else if (totalSpellPct > 0) {
      spellExpr = `${sb.baseMin}~${sb.baseMax} × (1+${totalSpellPct}%)`
    } else {
      spellExpr = `${sb.baseMin}~${sb.baseMax} × (1+0%)`
    }

    lines.push({
      text: isEn
        ? `Formula: ${spellExpr} = ${sb.finalMin}~${sb.finalMax}`
        : `公式: ${spellExpr} = ${sb.finalMin}~${sb.finalMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    return lines
  }

  const appendWeaponBreakdownLines = (
    targetFormula: CombatDamageFormulaBreakdown,
    formulaLabelEn = 'Formula',
    formulaLabelZh = '公式',
    includeSkillElem = true,
  ): void => {
    const hasFlat = targetFormula.offWeaponFlatMin !== 0 || targetFormula.offWeaponFlatMax !== 0
    if (hasFlat) {
      const flatSignMin =
        targetFormula.offWeaponFlatMin >= 0
          ? `+${targetFormula.offWeaponFlatMin}`
          : `${targetFormula.offWeaponFlatMin}`
      lines.push({
        text: isEn
          ? `Weapon Base: ${targetFormula.weaponMin}~${targetFormula.weaponMax} | Off-Weapon Flat: ${flatSignMin}~${targetFormula.offWeaponFlatMax} (Phys Base ${targetFormula.physBaseMin}~${targetFormula.physBaseMax})`
          : `武器伤害基底: ${targetFormula.weaponMin}~${targetFormula.weaponMax} | 装备点伤: ${flatSignMin}~${targetFormula.offWeaponFlatMax} (物理基底 ${targetFormula.physBaseMin}~${targetFormula.physBaseMax})`,
        color: 'white',
        font: 'font8',
        align: 'center',
      })
    } else {
      lines.push({
        text: isEn
          ? `Weapon Base: ${targetFormula.weaponMin}~${targetFormula.weaponMax}`
          : `武器伤害基底: ${targetFormula.weaponMin}~${targetFormula.weaponMax}`,
        color: 'white',
        font: 'font8',
        align: 'center',
      })
    }

    const edParts: string[] = []
    if (targetFormula.strEdPct !== 0)
      edParts.push(isEn ? `Str ${fmtSignedPct(targetFormula.strEdPct)}` : `力量 ${fmtSignedPct(targetFormula.strEdPct)}`)
    if (targetFormula.dexEdPct !== 0)
      edParts.push(isEn ? `Dex ${fmtSignedPct(targetFormula.dexEdPct)}` : `敏捷 ${fmtSignedPct(targetFormula.dexEdPct)}`)
    if (targetFormula.masteryEdPct !== 0)
      edParts.push(isEn ? `Mastery ${fmtSignedPct(targetFormula.masteryEdPct)}` : `支配 ${fmtSignedPct(targetFormula.masteryEdPct)}`)
    if (targetFormula.skillEdPct !== 0)
      edParts.push(isEn ? `Skill ${fmtSignedPct(targetFormula.skillEdPct)}` : `技能 ${fmtSignedPct(targetFormula.skillEdPct)}`)
    if (targetFormula.gearEdPct !== 0)
      edParts.push(isEn ? `Gear ${fmtSignedPct(targetFormula.gearEdPct)}` : `防具 ${fmtSignedPct(targetFormula.gearEdPct)}`)
    if (targetFormula.auraEdPct !== 0)
      edParts.push(isEn ? `Aura ${fmtSignedPct(targetFormula.auraEdPct)}` : `光环 ${fmtSignedPct(targetFormula.auraEdPct)}`)

    const totalEdLabel =
      targetFormula.totalMinEdPct === targetFormula.totalMaxEdPct
        ? fmtSignedPct(targetFormula.totalMaxEdPct)
        : `${fmtSignedPct(targetFormula.totalMinEdPct)}~${fmtSignedPct(targetFormula.totalMaxEdPct)}`
    const edDetail = edParts.length > 0 ? edParts.join(' + ') : '+0%'

    lines.push({
      text: isEn ? `Phys %ED (${totalEdLabel}): ${edDetail}` : `物理增伤 (${totalEdLabel}): ${edDetail}`,
      color: 'blue',
      font: 'font8',
      align: 'center',
    })

    if (targetFormula.skillPhysMin > 0 || targetFormula.skillPhysMax > 0) {
      lines.push({
        text: isEn
          ? `Skill Flat Phys: +${targetFormula.skillPhysMin}~${targetFormula.skillPhysMax}`
          : `技能附加物理: +${targetFormula.skillPhysMin}~${targetFormula.skillPhysMax}`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    if (targetFormula.vengeanceBreakdown) {
      const vb = targetFormula.vengeanceBreakdown
      lines.push({
        text: isEn
          ? `Vengeance Elem (Base ${vb.baseMin}~${vb.baseMax}, no off-wep ED):`
          : `复仇元素 (基底 ${vb.baseMin}~${vb.baseMax}, 不吃非武器ED):`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
      lines.push({
        text: isEn
          ? `Fire +${vb.effFirePct}% (${vb.fireMin}~${vb.fireMax}) | Cold +${vb.effColdPct}% (${vb.coldMin}~${vb.coldMax}) | Ltng +${vb.effLightPct}% (${vb.lightMin}~${vb.lightMax})`
          : `火+${vb.effFirePct}% (${vb.fireMin}~${vb.fireMax}) | 冰+${vb.effColdPct}% (${vb.coldMin}~${vb.coldMax}) | 电+${vb.effLightPct}% (${vb.lightMin}~${vb.lightMax})`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    if (targetFormula.dragonTailBreakdown) {
      const dt = targetFormula.dragonTailBreakdown
      const pctLabel =
        dt.fireMasteryPct && dt.fireMasteryPct !== 0
          ? `${dt.effFirePct ?? dt.firePct}% = ${dt.firePct}% + ${dt.fireMasteryPct}%`
          : `${dt.firePct}%`
      lines.push({
        text: isEn
          ? `Dragon Tail Fire Explosion (+${pctLabel} Kick Phys): +${dt.fireMin}~${dt.fireMax}`
          : `神龙摆尾火焰爆炸 (+${pctLabel} 踢击物理): +${dt.fireMin}~${dt.fireMax}`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    const elemParts: string[] = []
    if (targetFormula.fireMax > 0)
      elemParts.push(isEn ? `Fire ${targetFormula.fireMin}~${targetFormula.fireMax}` : `火焰 ${targetFormula.fireMin}~${targetFormula.fireMax}`)
    if (targetFormula.lightMax > 0)
      elemParts.push(isEn ? `Ltng ${targetFormula.lightMin}~${targetFormula.lightMax}` : `闪电 ${targetFormula.lightMin}~${targetFormula.lightMax}`)
    if (targetFormula.coldMax > 0)
      elemParts.push(isEn ? `Cold ${targetFormula.coldMin}~${targetFormula.coldMax}` : `冰冷 ${targetFormula.coldMin}~${targetFormula.coldMax}`)
    if (targetFormula.magicMax > 0)
      elemParts.push(isEn ? `Magic ${targetFormula.magicMin}~${targetFormula.magicMax}` : `魔法 ${targetFormula.magicMin}~${targetFormula.magicMax}`)
    if (targetFormula.poisonMax > 0)
      elemParts.push(isEn ? `Pois ${targetFormula.poisonMin}~${targetFormula.poisonMax}` : `毒素 ${targetFormula.poisonMin}~${targetFormula.poisonMax}`)

    if (elemParts.length > 0) {
      lines.push({
        text: isEn ? `Elemental/Magic: ${elemParts.join(' + ')}` : `元素/魔法附加: ${elemParts.join(' + ')}`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    const skillElemMin = includeSkillElem ? (targetFormula.skillElemMin ?? 0) : 0
    const skillElemMax = includeSkillElem ? (targetFormula.skillElemMax ?? 0) : 0
    if (skillElemMax > 0) {
      lines.push({
        text: isEn
          ? `Skill Elemental: +${skillElemMin}-${skillElemMax}`
          : `技能元素附加: +${skillElemMin}-${skillElemMax}`,
        color: 'blue',
        font: 'font8',
        align: 'center',
      })
    }

    const baseTerm = hasFlat
      ? `(${targetFormula.weaponMin}~${targetFormula.weaponMax} + ${targetFormula.offWeaponFlatMin}~${targetFormula.offWeaponFlatMax})`
      : `${targetFormula.weaponMin}~${targetFormula.weaponMax}`
    const edTerm =
      targetFormula.totalMinEdPct === targetFormula.totalMaxEdPct
        ? targetFormula.totalMaxEdPct >= 0
          ? ` × (1+${targetFormula.totalMaxEdPct}%)`
          : ` × (1-${Math.abs(targetFormula.totalMaxEdPct)}%)`
        : ` × (1+${targetFormula.totalMinEdPct}%~${targetFormula.totalMaxEdPct}%)`
    let expr = `${baseTerm}${edTerm}`
    if (targetFormula.skillPhysMin > 0 || targetFormula.skillPhysMax > 0) {
      expr = `(${expr} + ${targetFormula.skillPhysMin}~${targetFormula.skillPhysMax})`
    }
    if (targetFormula.srcDam !== 128) {
      const srcPct = Math.round((targetFormula.srcDam * 100) / 128)
      expr = `⌊${expr}⌋ × ${srcPct}%`
    }
    if (targetFormula.magicConversionPct === 100) {
      expr += isEn ? ' (100% Magic)' : ' (100%转魔法)'
    }
    if (targetFormula.vengeanceBreakdown) {
      const vb = targetFormula.vengeanceBreakdown
      const vMin = vb.fireMin + vb.coldMin + vb.lightMin
      const vMax = vb.fireMax + vb.coldMax + vb.lightMax
      expr = isEn ? `${expr} + Vengeance(${vMin}~${vMax})` : `${expr} + 复仇元素(${vMin}~${vMax})`
    }
    if (targetFormula.dragonTailBreakdown) {
      const dt = targetFormula.dragonTailBreakdown
      expr = isEn
        ? `${expr} + FireExpl(${dt.fireMin}~${dt.fireMax})`
        : `${expr} + 火焰爆炸(${dt.fireMin}~${dt.fireMax})`
    }
    const extraElemMin =
      targetFormula.fireMin +
      targetFormula.lightMin +
      targetFormula.coldMin +
      targetFormula.poisonMin +
      (targetFormula.magicConversionPct > 0 ? 0 : targetFormula.magicMin)
    const extraElemMax =
      targetFormula.fireMax +
      targetFormula.lightMax +
      targetFormula.coldMax +
      targetFormula.poisonMax +
      (targetFormula.magicConversionPct > 0 ? 0 : targetFormula.magicMax)
    if (extraElemMax > 0) {
      expr = `${expr} + (${extraElemMin}~${extraElemMax})`
    }
    if (skillElemMax > 0) {
      expr = `${expr} + (${skillElemMin}-${skillElemMax})`
    }

    const displayedMin = includeSkillElem
      ? targetFormula.finalMin
      : (targetFormula.weaponHitMin ?? Math.max(0, targetFormula.finalMin - (targetFormula.skillElemMin ?? 0)))
    const displayedMax = includeSkillElem
      ? targetFormula.finalMax
      : (targetFormula.weaponHitMax ?? Math.max(0, targetFormula.finalMax - (targetFormula.skillElemMax ?? 0)))

    lines.push({
      text: isEn
        ? `${formulaLabelEn}: ${expr} = ${displayedMin}~${displayedMax}`
        : `${formulaLabelZh}: ${expr} = ${displayedMin}~${displayedMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
  }

  if (formula.secondaryWeaponBreakdown) {
    const sec = formula.secondaryWeaponBreakdown
    lines.push({
      text: isEn
        ? `Primary Weapon Damage: ${formula.finalMin}~${formula.finalMax}`
        : `主手武器伤害: ${formula.finalMin}~${formula.finalMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    appendWeaponBreakdownLines(formula, 'Primary Formula', '主手公式', true)

    lines.push({
      text: isEn
        ? `Secondary Weapon Damage: ${sec.finalMin}~${sec.finalMax}`
        : `副手武器伤害: ${sec.finalMin}~${sec.finalMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    appendWeaponBreakdownLines(sec, 'Secondary Formula', '副手公式', true)
    return lines
  }

  if (formula.isMultiComponent && (formula.skillElemMax ?? 0) > 0) {
    const weaponHitMin = formula.weaponHitMin ?? Math.max(0, formula.finalMin - (formula.skillElemMin ?? 0))
    const weaponHitMax = formula.weaponHitMax ?? Math.max(0, formula.finalMax - (formula.skillElemMax ?? 0))
    const skillElemMin = formula.skillElemMin ?? 0
    const skillElemMax = formula.skillElemMax ?? 0

    lines.push({
      text: isEn
        ? `Weapon Hit Damage: ${weaponHitMin}~${weaponHitMax}`
        : `武器命中伤害: ${weaponHitMin}~${weaponHitMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    appendWeaponBreakdownLines(formula, 'Weapon Hit Formula', '武器命中公式', false)

    lines.push({
      text: isEn
        ? `Attached Skill Damage: ${skillElemMin}~${skillElemMax}`
        : `附带技能伤害: ${skillElemMin}~${skillElemMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    const ab = formula.attachedSkillBreakdown
    if (ab) {
      lines.push({
        text: isEn
          ? `Skill Base Damage: ${ab.baseMin}~${ab.baseMax}`
          : `技能基础伤害: ${ab.baseMin}~${ab.baseMax}`,
        color: 'white',
        font: 'font8',
        align: 'center',
      })
      if (ab.synergyBonusPct > 0) {
        lines.push({
          text: isEn
            ? `Synergy Bonus: +${ab.synergyBonusPct}% (→ ${ab.withSynergyMin}~${ab.withSynergyMax})`
            : `技能协同增伤: +${ab.synergyBonusPct}% (→ ${ab.withSynergyMin}~${ab.withSynergyMax})`,
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      }
      const totalElemPct = ab.masteryBonusPct + ab.equipSpellDamagePct + ab.auraBonusPct
      if (totalElemPct !== 0) {
        lines.push({
          text: isEn
            ? `Elemental Bonus (+${totalElemPct}%): Mastery +${ab.masteryBonusPct}% + Equip +${ab.equipSpellDamagePct}%`
            : `元素增伤 (+${totalElemPct}%): 精通 +${ab.masteryBonusPct}% + 装备 +${ab.equipSpellDamagePct}%`,
          color: 'blue',
          font: 'font8',
          align: 'center',
        })
      }
    }
    lines.push({
      text: isEn
        ? `Skill Elemental: +${skillElemMin}-${skillElemMax}`
        : `技能元素附加: +${skillElemMin}-${skillElemMax}`,
      color: 'blue',
      font: 'font8',
      align: 'center',
    })
    lines.push({
      text: isEn
        ? `Formula: (${weaponHitMin}~${weaponHitMax}) + (${skillElemMin}-${skillElemMax}) = ${formula.finalMin}~${formula.finalMax}`
        : `公式: (${weaponHitMin}~${weaponHitMax}) + (${skillElemMin}-${skillElemMax}) = ${formula.finalMin}~${formula.finalMax}`,
      color: 'gold',
      font: 'font8',
      align: 'center',
    })
    return lines
  }

  appendWeaponBreakdownLines(formula, 'Formula', '公式', true)

  return lines
}
