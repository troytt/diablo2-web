/**
 * Weapon arm and skill input builders for character-sheet combat stat evaluation.
 */

import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'
import {
  calculateDetailedDamage,
  createInitialState,
  evaluateLevelBand,
} from '../../../common/skills/skill-calc-engine.ts'
import { getSkillTableMeta } from '../../../common/skills/skills-meta.ts'
import type { CombatArmItem, CombatSkillInput, CombatSpellDamageBreakdown } from '../combat-stats.ts'
import { resolveClassCode } from '../hud-item-adapter.ts'
import { itemCodeIsA } from '../../world/stat-engine.ts'
import type { HudAggregatedUnit, HudWorldSelf, SkillCatalogEntryWithRange } from './sync-shared.ts'

export function buildCombatArm(playerAgg: HudAggregatedUnit, loc: number): CombatArmItem | null {
  const e = playerAgg.equipment.find((x) => x.bodyLoc === loc)
  if (!e) return null
  let weapon = null
  if (e.baseTable === 'weapons') {
    const r = e.row
    weapon = {
      code: e.item.code,
      minDam: Number(r.text('mindam')) || 0,
      maxDam: Number(r.text('maxdam')) || 0,
      twoHandMinDam: Number(r.text('2handmindam')) || 0,
      twoHandMaxDam: Number(r.text('2handmaxdam')) || 0,
      minMisDam: Number(r.text('minmisdam')) || 0,
      maxMisDam: Number(r.text('maxmisdam')) || 0,
      strBonus: Number(r.text('StrBonus')) || 0,
      dexBonus: Number(r.text('DexBonus')) || 0,
      twoHanded: r.text('2handed') === '1',
      oneOrTwoHanded: r.text('1or2handed') === '1',
      throwable:
        itemCodeIsA(e.item.code, 'tpot') ||
        itemCodeIsA(e.item.code, 'taxe') ||
        itemCodeIsA(e.item.code, 'tkni') ||
        itemCodeIsA(e.item.code, 'jave'),
      weaponClass: r.text('wclass'),
    }
  }
  const parsedComponent = Number(e.row.text('component'))
  const component =
    Number.isFinite(parsedComponent) && e.row.text('component').trim() !== ''
      ? parsedComponent
      : loc === 4
        ? 5
        : loc === 5
          ? 6
          : 7
  return {
    weapon,
    component,
    ethereal: Boolean(e.item.ethereal || (e.item.rawFlags && e.item.rawFlags & 0x400000)),
    lowQuality: e.item.quality === 1 || (e.item.quality as unknown) === 'low',
    canBeEquipped: true,
    isType: (tc: string) => itemCodeIsA(e.item.code, tc),
    localRaw: (statId: number) => {
      let sum = 0
      for (const st of e.localStats) {
        if (st.statId === statId && (st.param ?? 0) === 0) sum += st.value
      }
      return sum
    },
    localHas: (statId: number) =>
      e.localStats.some((st) => st.statId === statId && (st.param ?? 0) === 0),
  }
}

export function buildCombatSkillInput(
  self: HudWorldSelf,
  playerAgg: HudAggregatedUnit,
  hardSkillLevels: ReadonlyMap<number, number>,
  getHardLvl: (id: number) => number,
  isGenericAttackSkill: (id: number) => boolean,
  resolveEffectiveSkillLvl: (id: number) => number,
  buildArm: (loc: number) => CombatArmItem | null,
  skillId: number,
): CombatSkillInput {
  const lvl = resolveEffectiveSkillLvl(skillId)
  const def = SKILLS_BY_ID[skillId] as SkillCatalogEntryWithRange | undefined
  const meta = getSkillTableMeta(skillId)
  let toHitPercent =
    lvl > 0 && def && typeof def.toHit === 'number'
      ? def.toHit + (lvl - 1) * (typeof def.toHitLev === 'number' ? def.toHitLev : 0)
      : 0
  let damagePercent = 0
  let skillPhysical256 = { min: 0, max: 0 }
  let flatPhysMin = 0
  let flatPhysMax = 0
  let skillElemMin = 0
  let skillElemMax = 0
  let skillElemType: string | undefined = undefined
  let skillElemBreakdown: CombatSpellDamageBreakdown | null = null
  let magicConversionPct = 0
  let vengeancePct: { readonly fire: number; readonly cold: number; readonly light: number } | undefined = undefined
  let dragonTailFirePct: number | undefined = undefined

  if (lvl > 0) {
    if (skillId === 6) {
      // #6 Magic Arrow: +10 + 9*(lvl-1)% AR, +lvl flat physical damage
      toHitPercent = 10 + 9 * (lvl - 1)
      flatPhysMin = lvl
      flatPhysMax = lvl
      skillPhysical256 = { min: lvl << 8, max: lvl << 8 }
    } else if (skillId === 7) {
      // #7 Fire Arrow: +10 + 9*(lvl-1)% AR
      toHitPercent = 10 + 9 * (lvl - 1)
    } else if (skillId === 10) {
      // #10 Jab: +10 + 9*(lvl-1)% AR, -15 + 3*(lvl-1)% ED
      toHitPercent = 10 + 9 * (lvl - 1)
      damagePercent = 3 * (lvl - 1) - 15
    } else if (skillId === 11) {
      // #11 Cold Arrow: +10 + 9*(lvl-1)% AR
      toHitPercent = 10 + 9 * (lvl - 1)
    } else if (skillId === 14) {
      // #14 Power Strike (Skills.txt ToHit=20, LevToHit=12): +20 + 12*(lvl-1)% AR
      toHitPercent = 20 + 12 * (lvl - 1)
    } else if (skillId === 16) {
      // #16 Exploding Arrow: +20 + 9*(lvl-1)% AR
      toHitPercent = 20 + 9 * (lvl - 1)
    } else if (skillId === 19) {
      // #19 Impale: +100 + 25*(lvl-1)% AR, +300 + 25*(lvl-1)% ED
      toHitPercent = 100 + 25 * (lvl - 1)
      damagePercent = 300 + 25 * (lvl - 1)
    } else if (skillId === 21) {
      // #21 Ice Arrow: +20 + 9*(lvl-1)% AR
      toHitPercent = 20 + 9 * (lvl - 1)
    } else if (skillId === 22) {
      // #22 Guided Arrow: +5*(lvl-1)% ED
      damagePercent = 5 * (lvl - 1)
    } else if (skillId === 24) {
      // #24 Charged Strike: weapon melee + charged bolts
      toHitPercent = 0
    } else if (skillId === 25) {
      // #25 Plague Javelin: +30 + 9*(lvl-1)% AR
      toHitPercent = 30 + 9 * (lvl - 1)
    } else if (skillId === 26) {
      // #26 Strafe: +5*lvl % ED (srcDam = 96)
      damagePercent = 5 * lvl
    } else if (skillId === 27) {
      // #27 Immolation Arrow: +30 + 9*(lvl-1)% AR
      toHitPercent = 30 + 9 * (lvl - 1)
    } else if (skillId === 30) {
      // #30 Fend: +40 + 10*(lvl-1)% AR, +70 + 10*(lvl-1)% ED
      toHitPercent = 40 + 10 * (lvl - 1)
      damagePercent = 70 + 10 * (lvl - 1)
    } else if (skillId === 31) {
      // #31 Freezing Arrow: +40 + 9*(lvl-1)% AR
      toHitPercent = 40 + 9 * (lvl - 1)
    } else if (skillId === 34 || skillId === 35) {
      // #34 Lightning Strike / #35 Lightning Fury
      toHitPercent = 0
    } else if (skillId === 73) {
      // #73 Poison Dagger: +30 + 20*(lvl-1)% AR
      toHitPercent = 30 + 20 * (lvl - 1)
    } else if (skillId === 96) {
      // #96 Sacrifice: +20 + 7*(lvl-1)% AR, +180 + 15*(lvl-1) + 15*Redemption + 5*Fanaticism % ED
      toHitPercent = 20 + 7 * (lvl - 1)
      damagePercent = 180 + 15 * (lvl - 1) + 15 * getHardLvl(124) + 5 * getHardLvl(122)
    } else if (skillId === 97) {
      // #97 Smite (descdam = 10, D2Client.dll 0x6FAE05D0): +15*lvl % ED; shield base + Holy Shield flat
      // damage are supplied via cInput.shield / cInput.holyShieldFlatBonus so weapon/elemental stats do not mix.
      damagePercent = 15 * lvl
    } else if (skillId === 106) {
      // #106 Zeal: +10*lvl % AR, +6*max(0, lvl-4) + 12*Sacrifice % ED
      toHitPercent = 10 * lvl
      damagePercent = (lvl > 4 ? 6 * (lvl - 4) : 0) + 12 * getHardLvl(96)
    } else if (skillId === 107) {
      // #107 Charge: +50 + 15*(lvl-1)% AR, +100 + 25*(lvl-1) + 20*(Vigor + Might) % ED
      toHitPercent = 50 + 15 * (lvl - 1)
      damagePercent = 100 + 25 * (lvl - 1) + 20 * (getHardLvl(115) + getHardLvl(98))
    } else if (skillId === 111) {
      // #111 Vengeance (`descdam = 11`, D2Client.dll 0x6FAE4E50 / D2Game.dll 0x6FCB8BA0):
      // +20 + 10*(lvl-1)% AR; physical strike uses skill ED = 0 (off-weapon ED & stat 111 apply ONLY to physical).
      // Tri-elemental fire/cold/lightning % scale ONLY off base weapon + flat min/max (excluding off-weapon ED & stat 111),
      // multiplied by passive fire/cold/lightning mastery (stats 329/331/330) inside combat-stats.ts.
      toHitPercent = 20 + 10 * (lvl - 1)
      damagePercent = 0
      const baseElem = 70 + 6 * (lvl - 1)
      const salvSynergy = 2 * getHardLvl(125)
      vengeancePct = {
        fire: baseElem + 10 * getHardLvl(100) + salvSynergy,
        cold: baseElem + 10 * getHardLvl(105) + salvSynergy,
        light: baseElem + 10 * getHardLvl(110) + salvSynergy,
      }
    } else if (skillId === 116) {
      // #116 Conversion: melee attack (SrcDam=128)
      toHitPercent = 0
      damagePercent = 0
    } else if (skillId === 126) {
      // #126 Bash: +20 + 5*(lvl-1) + 5*Concentrate % AR, +50 + 5*(lvl-1) + 5*Stun % ED, +lvl flat phys
      toHitPercent = 20 + 5 * (lvl - 1) + 5 * getHardLvl(144)
      damagePercent = 50 + 5 * (lvl - 1) + 5 * getHardLvl(139)
      skillPhysical256 = { min: lvl << 8, max: lvl << 8 }
    } else if (skillId === 133) {
      // #133 Double Swing: +15 + 5*(lvl-1)% AR, +10*Bash % ED
      toHitPercent = 15 + 5 * (lvl - 1)
      damagePercent = 10 * getHardLvl(126)
    } else if (skillId === 139) {
      // #139 Stun: +15 + 5*(lvl-1) + 5*Concentrate % AR, +8*Bash % ED
      toHitPercent = 15 + 5 * (lvl - 1) + 5 * getHardLvl(144)
      damagePercent = 8 * getHardLvl(126)
    } else if (skillId === 140) {
      // #140 Double Throw: +20 + 10*(lvl-1)% AR, +8*Double Swing % ED
      toHitPercent = 20 + 10 * (lvl - 1)
      damagePercent = 8 * getHardLvl(133)
    } else if (skillId === 143) {
      // #143 Leap Attack: +50 + 15*(lvl-1)% AR, +100 + 30*(lvl-1) + 10*Leap % ED
      toHitPercent = 50 + 15 * (lvl - 1)
      damagePercent = 100 + 30 * (lvl - 1) + 10 * getHardLvl(132)
    } else if (skillId === 144) {
      // #144 Concentrate: +60 + 10*(lvl-1)% AR, +70 + 5*(lvl-1) + 5*Bash + 10*Battle Orders % ED, +1*Berserk % magic conv
      toHitPercent = 60 + 10 * (lvl - 1)
      damagePercent = 70 + 5 * (lvl - 1) + 5 * getHardLvl(126) + 10 * getHardLvl(149)
      magicConversionPct = Math.min(100, getHardLvl(152))
    } else if (skillId === 147) {
      // #147 Frenzy: +100 + 7*(lvl-1)% AR, +90 + 5*(lvl-1) + 8*(Double Swing + Taunt) % ED, +1*Berserk % magic conv
      toHitPercent = 100 + 7 * (lvl - 1)
      damagePercent = 90 + 5 * (lvl - 1) + 8 * (getHardLvl(133) + getHardLvl(137))
      magicConversionPct = Math.min(100, getHardLvl(152))
    } else if (skillId === 151) {
      // #151 Whirlwind: +5*(lvl-1)% AR, -50 + 8*(lvl-1) % ED
      toHitPercent = 5 * (lvl - 1)
      damagePercent = -50 + 8 * (lvl - 1)
    } else if (skillId === 152) {
      // #152 Berserk: +100 + 15*(lvl-1)% AR, +150 + 15*(lvl-1) + 10*(Howl + Shout) % ED, 100% magic conv
      toHitPercent = 100 + 15 * (lvl - 1)
      damagePercent = 150 + 15 * (lvl - 1) + 10 * (getHardLvl(130) + getHardLvl(138))
      magicConversionPct = 100
    } else if (skillId === 232) {
      // #232 Feral Rage: +20 + 10*(lvl-1)% AR, +50 + 5*(lvl-1)% ED
      toHitPercent = 20 + 10 * (lvl - 1)
      damagePercent = 50 + 5 * (lvl - 1)
    } else if (skillId === 233) {
      // #233 Maul: +20 + 10*(lvl-1)% AR (charge ED comes from state 117)
      toHitPercent = 20 + 10 * (lvl - 1)
    } else if (skillId === 238) {
      // #238 Rabies: +50 + 7*(lvl-1)% AR
      toHitPercent = 50 + 7 * (lvl - 1)
    } else if (skillId === 239) {
      // #239 Fire Claws: +50 + 15*(lvl-1)% AR
      toHitPercent = 50 + 15 * (lvl - 1)
    } else if (skillId === 242) {
      // #242 Hunger (`descdam = 14`, D2Client.dll 0x6FAE2E20): +50 + 10*(lvl-1)% AR.
      // The -75% physical multiplier (Skills.txt par1 = -75) is applied multiplicatively AFTER
      // total ED inside combat-stats.ts, NOT as additive off-weapon ED.
      toHitPercent = 50 + 10 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 248) {
      // #248 Fury: +50 + 7*(lvl-1)% AR, +100 + 17*(lvl-1)% ED
      toHitPercent = 50 + 7 * (lvl - 1)
      damagePercent = 100 + 17 * (lvl - 1)
    } else if (skillId === 254) {
      // #254 Tiger Strike: +15 + 7*(lvl-1)% AR (charge ED comes from state 147 on finisher release)
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 255) {
      // #255 Dragon Talon: +20 + 35*(lvl-1)% AR, +5 + 7*(lvl-1)% Kick ED
      toHitPercent = 20 + 35 * (lvl - 1)
      damagePercent = 5 + 7 * (lvl - 1)
    } else if (skillId === 259) {
      // #259 Fists of Fire: +15 + 7*(lvl-1)% AR
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 260) {
      // #260 Dragon Claw: +40 + 25*(lvl-1)% AR, +50 + 5*(lvl-1) + 4*ClawMastery.blvl % ED
      toHitPercent = 40 + 25 * (lvl - 1)
      damagePercent = 50 + 5 * (lvl - 1) + 4 * getHardLvl(252)
    } else if (skillId === 265) {
      // #265 Cobra Strike: +15 + 7*(lvl-1)% AR
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 269) {
      // #269 Claws of Thunder: +15 + 7*(lvl-1)% AR
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 270) {
      // #270 Dragon Tail (`descdam = 16`, D2Client.dll 0x6FAE2BF0): +20 + 15*(lvl-1)% AR;
      // kick physical ED is 0 (only off-weapon ED + Tiger Strike apply to kick physical), and
      // +50 + 10*(lvl-1)% Fire Explosion multiplies the resulting physical kick damage inside combat-stats.ts.
      toHitPercent = 20 + 15 * (lvl - 1)
      damagePercent = 0
      dragonTailFirePct = 50 + 10 * (lvl - 1)
    } else if (skillId === 274) {
      // #274 Blades of Ice: +15 + 7*(lvl-1)% AR
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    } else if (skillId === 275) {
      // #275 Dragon Flight: +60 + 25*(lvl-1)% AR, +100 + 25*(lvl-1)% Kick ED
      toHitPercent = 60 + 25 * (lvl - 1)
      damagePercent = 100 + 25 * (lvl - 1)
    } else if (skillId === 280) {
      // #280 Phoenix Strike: +15 + 7*(lvl-1)% AR
      toHitPercent = 15 + 7 * (lvl - 1)
      damagePercent = 0
    }
  }

  const isKick = skillId === 1 || skillId === 255 || skillId === 270 || skillId === 275
  let srcDam =
    skillId === 12 || skillId === 20 || skillId === 26
      ? 96
      : isGenericAttackSkill(skillId) || skillId === 97
        ? 128
        : def
          ? def.srcDamage || 0
          : 0
  if (lvl > 0 && (skillId === 257 || skillId === 266 || skillId === 277) && def) {
    const flatMin = evaluateLevelBand(def.minDam || 0, def.minLevDam || [0, 0, 0, 0, 0], lvl)
    const flatMax = evaluateLevelBand(def.maxDam || 0, def.maxLevDam || [0, 0, 0, 0, 0], lvl)
    flatPhysMin = flatMin
    flatPhysMax = flatMax
    skillPhysical256 = { min: flatMin << 8, max: flatMax << 8 }
    // Missiles.txt Half2HSrc = 1: both #257 Blade Sentinel (48 -> 24) and #266 Blade Fury (96 -> 48)
    // halve SrcDam for 2H weapons; #277 Blade Shield remains unhalved at 32.
    if (skillId === 257 || skillId === 266) {
      const rArm = buildArm(4)
      const lArm = buildArm(5)
      const mainWep = rArm?.weapon ?? lArm?.weapon
      if (mainWep?.twoHanded && !(mainWep.oneOrTwoHanded && rArm?.weapon && lArm?.weapon)) {
        srcDam = Math.floor(srcDam / 2)
      }
    }
  }
  const itypeA1 = meta ? meta.itypea1 || '' : ''
  const isWeapon = isKick || srcDam > 0 || itypeA1 !== ''

  if (isWeapon && lvl > 0 && def) {
    const elemStatMap: Record<string, number> = {
      fire: 329,
      ltng: 330,
      cold: 331,
      pois: 332,
      mag: 357,
    }
    if (skillId === 280) {
      // #280 Phoenix Strike: Charge 1 meteor fire damage + Fists of Fire (#259) 10%/blvl synergy
      const fofSyn = 10 * getHardLvl(259)
      const rawMin = evaluateLevelBand(20, [10, 19, 29, 38, 46], lvl)
      const rawMax = evaluateLevelBand(40, [10, 21, 33, 42, 50], lvl)
      const totalFirePct = playerAgg.total(329)
      const passiveFirePct = playerAgg.flatSum(329, 0, ['passive'])
      const equipFirePct = totalFirePct - passiveFirePct
      const withSynMin = rawMin + mulDiv113c(fofSyn, rawMin, 100)
      const withSynMax = rawMax + mulDiv113c(fofSyn, rawMax, 100)
      skillElemMin = withSynMin + mulDiv113c(totalFirePct, withSynMin, 100)
      skillElemMax = withSynMax + mulDiv113c(totalFirePct, withSynMax, 100)
      skillElemType = 'fire'
      skillElemBreakdown = {
        spellType: 'fire',
        baseMin: rawMin,
        baseMax: rawMax,
        synergyBonusPct: fofSyn,
        withSynergyMin: withSynMin,
        withSynergyMax: withSynMax,
        masteryBonusPct: passiveFirePct,
        equipSpellDamagePct: equipFirePct,
        auraBonusPct: 0,
        finalMin: skillElemMin,
        finalMax: skillElemMax,
      }
    } else if (def.eType && def.eType !== '') {
      const calcState = createInitialState(
        self.charClass !== null ? resolveClassCode(self.charClass) : (def.classCode ?? 'ama'),
      )
      for (const id of hardSkillLevels.keys()) {
        const h = getHardLvl(id)
        if (h > 0) calcState.hardPoints[id] = h
      }
      const dmg = calculateDetailedDamage(calcState, def, lvl)
      if (dmg.hasDamage && dmg.finalMax > 0) {
        const elemStatId = elemStatMap[def.eType]
        // D2Common:0x6FD9F870 applies stat 329..332 unconditionally by EType regardless of skill classCode.
        // `playerAgg.total(elemStatId)` already contains both passive mastery (only when possessed) and gear/state %.
        const totalElemPct = elemStatId !== undefined ? playerAgg.total(elemStatId) : 0
        const masteryBonusPct = elemStatId !== undefined ? playerAgg.flatSum(elemStatId, 0, ['passive']) : 0
        const equipSpellDamagePct = totalElemPct - masteryBonusPct
        if (dmg.withSynergyMin256 !== undefined && dmg.withSynergyMax256 !== undefined) {
          const postMin256 = dmg.withSynergyMin256 + mulDiv113c(totalElemPct, dmg.withSynergyMin256, 100)
          const postMax256 = dmg.withSynergyMax256 + mulDiv113c(totalElemPct, dmg.withSynergyMax256, 100)
          if (dmg.streamFramesFactor !== undefined) {
            const div = dmg.streamDivisor ?? 1
            skillElemMin = Math.trunc((postMin256 * dmg.streamFramesFactor) / div) >> 8
            skillElemMax = Math.trunc((postMax256 * dmg.streamFramesFactor) / div) >> 8
          } else {
            skillElemMin = Math.floor(postMin256 / 256)
            skillElemMax = Math.floor(postMax256 / 256)
          }
        } else {
          skillElemMin = dmg.withSynergyMin + mulDiv113c(totalElemPct, dmg.withSynergyMin, 100)
          skillElemMax = dmg.withSynergyMax + mulDiv113c(totalElemPct, dmg.withSynergyMax, 100)
        }
        skillElemType = def.eType
        skillElemBreakdown = {
          spellType: dmg.type,
          baseMin: dmg.baseMin,
          baseMax: dmg.baseMax,
          synergyBonusPct: dmg.synergyBonusPct,
          withSynergyMin: dmg.withSynergyMin,
          withSynergyMax: dmg.withSynergyMax,
          masteryBonusPct,
          equipSpellDamagePct,
          auraBonusPct: 0,
          finalMin: skillElemMin,
          finalMax: skillElemMax,
        }
      }
    }
  }

  let spellDamage: { min: number; max: number } | null = null
  let spellBreakdown: CombatSpellDamageBreakdown | null = null
  if (!isWeapon && lvl > 0) {
    if (skillId === 154) {
      // #154 War Cry: 1.13c Skills.txt piecewise physical damage (HitShift=8, +6/+7/+8/+9/+10, +6% per hard level of Howl #130 + Taunt #137 + Battle Cry #146)
      let baseMin = 20
      let baseMax = 30
      for (let i = 2; i <= lvl; i++) {
        const step = i <= 8 ? 6 : i <= 16 ? 7 : i <= 22 ? 8 : i <= 28 ? 9 : 10
        baseMin += step
        baseMax += step
      }
      const synergyPct = 6 * (getHardLvl(130) + getHardLvl(137) + getHardLvl(146))
      const withSynergyMin = Math.floor((baseMin * (100 + synergyPct)) / 100)
      const withSynergyMax = Math.floor((baseMax * (100 + synergyPct)) / 100)
      spellDamage = { min: withSynergyMin, max: withSynergyMax }
      spellBreakdown = {
        spellType: 'physical',
        baseMin,
        baseMax,
        synergyBonusPct: synergyPct,
        withSynergyMin,
        withSynergyMax,
        masteryBonusPct: 0,
        equipSpellDamagePct: 0,
        auraBonusPct: 0,
        finalMin: withSynergyMin,
        finalMax: withSynergyMax,
      }
    } else if (def && def.descdam) {
      const calcState = createInitialState(self.charClass !== null ? resolveClassCode(self.charClass) : (def.classCode ?? 'sor'))
      for (const id of hardSkillLevels.keys()) {
        const h = getHardLvl(id)
        if (h > 0) calcState.hardPoints[id] = h
      }
      const dmg = calculateDetailedDamage(calcState, def, lvl)
      if (dmg.hasDamage && dmg.finalMax > 0) {
        const elemStatMap: Record<string, number> = {
          fire: 329,
          ltng: 330,
          cold: 331,
          pois: 332,
          mag: 357,
        }
        const elemStatId = def.eType ? elemStatMap[def.eType] : undefined
        const totalSpellPct = elemStatId !== undefined ? playerAgg.total(elemStatId) : 0
        const masteryBonusPct = elemStatId !== undefined ? playerAgg.flatSum(elemStatId, 0, ['passive']) : 0
        const equipSpellDamagePct = totalSpellPct - masteryBonusPct
        let auraBonusPct = 0
        if (skillId === 112 && self.states.has(42)) {
          const list42 = self.stats.getStateStats(42) || []
          const state42Ed = list42.find((s) => s.statId === 25)?.value
          if (typeof state42Ed === 'number' && state42Ed > 0) {
            auraBonusPct = Math.floor(state42Ed / 2)
          } else {
            const concLvl = resolveEffectiveSkillLvl(113) || 1
            auraBonusPct = Math.floor((60 + 15 * (concLvl - 1)) / 2)
          }
        }
        let finalMin: number
        let finalMax: number
        if (dmg.withSynergyMin256 !== undefined && dmg.withSynergyMax256 !== undefined) {
          // D2Client.dll 0x6FAE07B0 (`descdam[8]`) & D2Game.dll 0x6FCB94C0 (`#112 BH + #113 Conc`):
          // keep mastery + equip %elem + Concentration scaling in 256ths BEFORE shifting `>> 8`.
          let postMin256 = dmg.withSynergyMin256 + mulDiv113c(totalSpellPct, dmg.withSynergyMin256, 100)
          let postMax256 = dmg.withSynergyMax256 + mulDiv113c(totalSpellPct, dmg.withSynergyMax256, 100)
          if (auraBonusPct !== 0) {
            postMin256 = mulDiv113c(100 + auraBonusPct, postMin256, 100)
            postMax256 = mulDiv113c(100 + auraBonusPct, postMax256, 100)
          }
          if (dmg.streamFramesFactor !== undefined) {
            const div = dmg.streamDivisor ?? 1
            finalMin = Math.trunc((postMin256 * dmg.streamFramesFactor) / div) >> 8
            finalMax = Math.trunc((postMax256 * dmg.streamFramesFactor) / div) >> 8
          } else {
            finalMin = Math.floor(postMin256 / 256)
            finalMax = Math.floor(postMax256 / 256)
          }
        } else {
          const afterMasteryMin = dmg.withSynergyMin + mulDiv113c(totalSpellPct, dmg.withSynergyMin, 100)
          const afterMasteryMax = dmg.withSynergyMax + mulDiv113c(totalSpellPct, dmg.withSynergyMax, 100)
          finalMin = auraBonusPct !== 0 ? mulDiv113c(100 + auraBonusPct, afterMasteryMin, 100) : afterMasteryMin
          finalMax = auraBonusPct !== 0 ? mulDiv113c(100 + auraBonusPct, afterMasteryMax, 100) : afterMasteryMax
        }
        spellDamage = { min: finalMin, max: finalMax }
        if (def.eType && def.eType !== '') {
          skillElemType = def.eType
        }
        spellBreakdown = {
          spellType: dmg.type,
          baseMin: dmg.baseMin,
          baseMax: dmg.baseMax,
          synergyBonusPct: dmg.synergyBonusPct,
          withSynergyMin: dmg.withSynergyMin,
          withSynergyMax: dmg.withSynergyMax,
          masteryBonusPct,
          equipSpellDamagePct,
          auraBonusPct,
          finalMin,
          finalMax,
        }
      }
    }
  }

  const isThrownSkill =
    skillId === 2 ||
    skillId === 4 ||
    skillId === 15 ||
    skillId === 20 ||
    skillId === 25 ||
    skillId === 35 ||
    skillId === 140 ||
    (meta ? meta.itypea1 === 'thro' : false)
  const defaultRange =
    isThrownSkill
      ? 'rng'
      : isGenericAttackSkill(skillId)
        ? 'both'
        : 'none'
  const isMultiComponentSkill =
    skillId === 15 ||
    skillId === 16 ||
    skillId === 24 ||
    skillId === 25 ||
    skillId === 27 ||
    skillId === 31 ||
    skillId === 34 ||
    skillId === 35 ||
    skillId === 238
  const multiComponentOrder: 'elem-first' | 'weapon-first' =
    skillId === 24 || skillId === 34 ? 'elem-first' : 'weapon-first'

  const physToElemConvertPct =
    skillId === 20
      ? 100
      : lvl > 0 && skillId === 6
        ? Math.min(100, lvl)
        : lvl > 0 && (skillId === 7 || skillId === 11)
          ? Math.min(100, 3 + 2 * (lvl - 1))
          : lvl > 0 && skillId === 259
            ? Math.min(100, 3 * lvl)
            : 0
  const physToElemConvertType =
    skillId === 20
      ? 'ltng'
      : skillId === 6
        ? 'mag'
        : skillId === 7 || skillId === 259
          ? 'fire'
          : skillId === 11
            ? 'cold'
            : undefined

  return {
    id: skillId,
    level: lvl,
    weapSel: skillId === 4 || skillId === 5 ? 1 : meta ? meta.weapsel || 0 : 0,
    kick: isKick,
    srcDam,
    itypeA1,
    itypeA1IsThrown: isThrownSkill,
    range: isThrownSkill ? 'rng' : def && def.range ? def.range : defaultRange,
    toHitPercent,
    damagePercent,
    skillPhysical256,
    flatPhysMin,
    flatPhysMax,
    skillElemMin,
    skillElemMax,
    skillElemType,
    skillElemBreakdown,
    isMultiComponentSkill,
    multiComponentOrder,
    physToElemConvertPct,
    physToElemConvertType,
    spellDamage,
    spellBreakdown,
    magicConversionPct,
    vengeancePct,
    dragonTailFirePct,
  }
}
