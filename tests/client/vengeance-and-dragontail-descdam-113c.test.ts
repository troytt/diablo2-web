import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { formatCharacterDamageTooltipLines } from '../../src/client/ui/character-sheet.ts'
import { createInitialState, evaluateSkillDescDam } from '../../src/common/skills/skill-calc-engine.ts'
import { SKILLS_BY_ID } from '../../src/common/data/skills-catalog.ts'

interface SetupOptions {
  readonly charClass?: number
  readonly level?: number
  readonly leftSkill?: number
  readonly rightSkill?: number
  readonly str?: number
  readonly dex?: number
  readonly hardSkills?: ReadonlyArray<readonly [number, number]>
  readonly weaponCode?: string | null
  readonly weaponStats?: ReadonlyArray<{ statId: number; param?: number; value: number }>
  readonly armorStats?: ReadonlyArray<{ statId: number; param?: number; value: number }>
  readonly shieldStats?: ReadonlyArray<{ statId: number; param?: number; value: number }>
  readonly helmStats?: ReadonlyArray<{ statId: number; param?: number; value: number }>
  readonly bootCode?: string
  readonly charms?: ReadonlyArray<ReadonlyArray<{ statId: number; param?: number; value: number }>>
  readonly states?: ReadonlyArray<{
    readonly stateId: number
    readonly stats?: ReadonlyArray<{ statId: number; param?: number; value: number }>
  }>
}

function syncCharSheet(opts: SetupOptions) {
  const world = new ClientWorld()
  world.selfId = 1
  world.areaId = 1
  const self = world.self as any
  self.charClass = opts.charClass ?? 3 // Paladin
  self.level = opts.level ?? 85
  self.leftSkill = opts.leftSkill ?? 111 // Vengeance
  self.rightSkill = opts.rightSkill ?? 0 // Attack
  self.stats.set(0, opts.str ?? 100)
  self.stats.set(2, opts.dex ?? 100)
  self.stats.set(12, opts.level ?? 85)
  self.skills.set(0, 1)

  for (const [skillId, lvl] of opts.hardSkills ?? []) {
    self.skills.set(skillId, lvl)
    self.skillEntries.set(skillId, {
      skillId,
      baseLevel: lvl,
      bonus: 0,
      level: lvl,
      charges: 0,
      ownerType: 0,
      ownerId: 1,
    })
  }

  for (const st of opts.states ?? []) {
    self.states.add(st.stateId)
    if (st.stats && st.stats.length > 0) {
      self.stats.setStateStats(
        st.stateId,
        st.stats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      )
    }
  }

  const containers = world.containers as any
  let nextId = 1001
  const equip = (
    bodyLoc: number,
    code: string,
    stats: ReadonlyArray<{ statId: number; param?: number; value: number }> = [],
  ) => {
    const id = nextId++
    const item = {
      id,
      code,
      name: code,
      quality: 2,
      identified: true,
      bodyLoc,
      stats: stats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      runewordStats: [],
      setBonusStats: [],
      flags: { identified: true },
    }
    containers.equipment.set(id, item)
    containers.equipmentBySlot.set(bodyLoc, item)
  }

  if (opts.weaponCode !== null) {
    equip(4, opts.weaponCode ?? '7cr', opts.weaponStats ?? [])
  }
  if (opts.armorStats) {
    equip(3, 'utp', opts.armorStats)
  }
  if (opts.shieldStats) {
    equip(5, 'pab', opts.shieldStats)
  }
  if (opts.helmStats) {
    equip(1, 'ci3', opts.helmStats)
  }
  if (opts.bootCode) {
    equip(9, opts.bootCode, [])
  }
  for (const charmStats of opts.charms ?? []) {
    const id = nextId++
    containers.inventory.set(id, {
      id,
      code: 'cm1',
      name: 'Small Charm',
      quality: 4,
      identified: true,
      container: 'inventory',
      stats: charmStats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      runewordStats: [],
      setBonusStats: [],
      flags: { identified: true },
    })
  }

  const hud = new HudManager()
  const hudModel = new HudModel({ world, hudManager: hud })
  hudModel.syncFromWorld()
  return hud.charSheet.attrs
}

describe('1.13c descdam[11] Vengeance & descdam[16] Dragon Tail off-weapon ED parity', () => {
  it('excludes off-weapon %ED (Str, Fortitude, Phoenix, Fanaticism) from Vengeance elemental damage', () => {
    const baseAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
    })
    const fortAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      armorStats: [{ statId: 17, value: 300 }],
    })
    const phoenixAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      shieldStats: [{ statId: 17, value: 400 }],
    })
    const fanaAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      armorStats: [{ statId: 17, value: 300 }],
      states: [{ stateId: 49, stats: [{ statId: 25, value: 373 }] }],
    })

    // Phase Blade 31-35, Vengeance Lv1 (70% Fire/Cold/Ltng):
    // Each element trunc(31*70/100)=21 .. trunc(35*70/100)=24 -> 63..72 elemental across ALL off-weapon ED levels.
    for (const attrs of [baseAttrs, fortAttrs, phoenixAttrs, fanaAttrs]) {
      const vb = attrs.leftDamageFormula!.vengeanceBreakdown!
      expect(vb).toBeDefined()
      expect(vb.baseMin).toBe(31)
      expect(vb.baseMax).toBe(35)
      expect(vb.effFirePct).toBe(70)
      expect(vb.effColdPct).toBe(70)
      expect(vb.effLightPct).toBe(70)
      expect(vb.fireMin).toBe(21)
      expect(vb.fireMax).toBe(24)
      expect(vb.coldMin).toBe(21)
      expect(vb.coldMax).toBe(24)
      expect(vb.lightMin).toBe(21)
      expect(vb.lightMax).toBe(24)
      expect(attrs.leftDamageFormula!.skillEdPct).toBe(0)
      expect(attrs.leftSkillDmgColor).toBe('blue')
    }

    // Physical component alone scales with off-weapon ED:
    // Base (Str 100%): phys 62-70 + elem 63-72 = 125-142
    expect(baseAttrs.leftSkillDmg).toBe('125-142')
    expect(baseAttrs.rightSkillDmg).toBe('62-70')
    // Fortitude (+300%): phys 155-175 + elem 63-72 = 218-247 (not 220-248!)
    expect(fortAttrs.leftSkillDmg).toBe('218-247')
    expect(fortAttrs.rightSkillDmg).toBe('155-175')
    // Phoenix (+400%): phys 186-210 + elem 63-72 = 249-282
    expect(phoenixAttrs.leftSkillDmg).toBe('249-282')
    expect(phoenixAttrs.rightSkillDmg).toBe('186-210')
    // Fortitude (+300%) + Fanaticism (+373%): phys (100+300+373=+773%) = 270-305 + elem 63-72 = 333-377
    expect(fanaAttrs.leftDamageFormula!.physMin).toBe(270)
    expect(fanaAttrs.leftDamageFormula!.physMax).toBe(305)
    expect(fanaAttrs.leftSkillDmg).toBe('333-377')
  })

  it('includes weapon local %ED and off-weapon flat +min/+max charms in Vengeance base, but excludes Grief stat 111', () => {
    const griefAttrs = syncCharSheet({
      str: 100,
      hardSkills: [
        [111, 20],
        [100, 20],
        [105, 20],
        [110, 20],
        [125, 20],
      ],
      weaponStats: [{ statId: 111, value: 400 }],
      armorStats: [{ statId: 17, value: 300 }],
    })
    // Lv20 base = 70 + 6*19 = 184; Resist syn = +200; Salvation syn = +40 => 424% each.
    // Physical: (31+400..35+400) * (1 + 400%) = 2155..2175
    // Vengeance base MUST be 31..35 (NO +400 stat 111!): trunc(31*424/100)=131 .. trunc(35*424/100)=148 => 393..444
    expect(griefAttrs.leftDamageFormula!.physMin).toBe(2155)
    expect(griefAttrs.leftDamageFormula!.physMax).toBe(2175)
    expect(griefAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMin).toBe(31)
    expect(griefAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMax).toBe(35)
    expect(griefAttrs.leftSkillDmg).toBe('2548-2619')

    const charmAndWepEdAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      weaponStats: [{ statId: 17, value: 200 }], // PB 31-35 + 200% local ED = 93-105
      armorStats: [{ statId: 17, value: 300 }],
      charms: [
        [
          { statId: 21, value: 10 },
          { statId: 22, value: 15 },
        ],
      ],
    })
    // Unit stat 21/22 = (93+10, 105+15) = (103, 120)
    // Phys: 103*5 = 515 .. 120*5 = 600
    // Vengeance Lv1 (70% each): trunc(103*70/100)=72 .. trunc(120*70/100)=84 => 216..252
    const vb = charmAndWepEdAttrs.leftDamageFormula!.vengeanceBreakdown!
    expect(vb.baseMin).toBe(103)
    expect(vb.baseMax).toBe(120)
    expect(vb.fireMin).toBe(72)
    expect(vb.fireMax).toBe(84)
    expect(charmAndWepEdAttrs.leftDamageFormula!.physMin).toBe(515)
    expect(charmAndWepEdAttrs.leftDamageFormula!.physMax).toBe(600)
    expect(charmAndWepEdAttrs.leftSkillDmg).toBe('731-852')
  })

  it('applies passive Fire/Cold/Lightning Masteries (stats 329/331/330) independently per channel', () => {
    const attrs = syncCharSheet({
      str: 100,
      hardSkills: [
        [111, 20],
        [100, 20], // Resist Fire +200%
        [105, 10], // Resist Cold +100%
        [110, 0], // Resist Ltng +0%
        [125, 20], // Salvation +40%
      ],
      weaponStats: [{ statId: 17, value: 300 }], // PB 124-140
      armorStats: [{ statId: 17, value: 300 }],
      helmStats: [
        { statId: 329, value: 15 }, // +15% Fire Mastery
        { statId: 331, value: 20 }, // +20% Cold Mastery
        { statId: 330, value: 10 }, // +10% Ltng Mastery
      ],
    })
    const vb = attrs.leftDamageFormula!.vengeanceBreakdown!
    // Pre-mastery: Fire = 184+200+40 = 424; Cold = 184+100+40 = 324; Ltng = 184+0+40 = 224
    // Effective: Fire = 424 + trunc(15*424/100) = 487; Cold = 324 + trunc(20*324/100) = 388; Ltng = 224 + trunc(10*224/100) = 246
    expect(vb.firePct).toBe(424)
    expect(vb.coldPct).toBe(324)
    expect(vb.lightPct).toBe(224)
    expect(vb.effFirePct).toBe(487)
    expect(vb.effColdPct).toBe(388)
    expect(vb.effLightPct).toBe(246)
    expect(vb.fireMin).toBe(Math.trunc((487 * 124) / 100))
    expect(vb.fireMax).toBe(Math.trunc((487 * 140) / 100))
    expect(vb.coldMin).toBe(Math.trunc((388 * 124) / 100))
    expect(vb.coldMax).toBe(Math.trunc((388 * 140) / 100))
    expect(vb.lightMin).toBe(Math.trunc((246 * 124) / 100))
    expect(vb.lightMax).toBe(Math.trunc((246 * 140) / 100))
    expect(attrs.leftDamageFormula!.finalMin).toBe(620 + vb.fireMin + vb.coldMin + vb.lightMin)
    expect(attrs.leftDamageFormula!.finalMax).toBe(700 + vb.fireMax + vb.coldMax + vb.lightMax)
  })

  it('clamps negative physical ED (Weaken) at -90% without reducing Vengeance elemental damage', () => {
    const attrs = syncCharSheet({
      str: 0,
      hardSkills: [[111, 1]],
      states: [{ stateId: 19, stats: [{ statId: 25, value: -100 }] }], // STATE_WEAKEN
    })
    // PB 31-35 with -90% clamped physical ED:
    // min = (31*256 + trunc(31*256 * -90 / 100)) >> 8 = (7936 - 7142) >> 8 = 3
    // max = (35*256 + trunc(35*256 * -90 / 100)) >> 8 = (8960 - 8064) >> 8 = 3
    // Vengeance Lv1 elemental stays full 21..24 x3 = 63..72 -> total 66..75!
    expect(attrs.leftDamageFormula!.totalMinEdPct).toBe(-90)
    expect(attrs.leftDamageFormula!.physMin).toBe(3)
    expect(attrs.leftDamageFormula!.physMax).toBe(3)
    expect(attrs.leftDamageFormula!.vengeanceBreakdown!.fireMin).toBe(21)
    expect(attrs.leftDamageFormula!.vengeanceBreakdown!.fireMax).toBe(24)
    expect(attrs.leftSkillDmg).toBe('66-75')
  })

  it('handles 2H weapons (stat 23/24), unarmed (1-2 clamp), color overrides, and CHI/ENG tooltips without double-counting', () => {
    const twoHandAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      weaponCode: '7gd', // Colossus Blade 2H: 58-115
      armorStats: [{ statId: 17, value: 300 }],
    })
    expect(twoHandAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMin).toBe(58)
    expect(twoHandAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMax).toBe(115)
    expect(twoHandAttrs.leftSkillDmg).toBe('410-815')

    const unarmedAttrs = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      weaponCode: null,
      armorStats: [{ statId: 17, value: 300 }],
    })
    expect(unarmedAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMin).toBe(1)
    expect(unarmedAttrs.leftDamageFormula!.vengeanceBreakdown!.baseMax).toBe(2)
    expect(unarmedAttrs.leftSkillDmg).toBe('5-13')

    // Gear fire charm overrides default blue to red (D2Client.dll 0x6FAE0E30) and shows separately from Vengeance Elem
    const withFireCharm = syncCharSheet({
      str: 100,
      hardSkills: [[111, 1]],
      armorStats: [{ statId: 17, value: 300 }],
      charms: [
        [
          { statId: 48, value: 10 },
          { statId: 49, value: 20 },
        ],
      ],
    })
    expect(withFireCharm.leftSkillDmgColor).toBe('red')
    expect(withFireCharm.leftDamageFormula!.fireMin).toBe(10)
    expect(withFireCharm.leftDamageFormula!.fireMax).toBe(20)
    expect(withFireCharm.leftSkillDmg).toBe('228-267')

    const zhLines = formatCharacterDamageTooltipLines('left', withFireCharm, 'CHI').map((l) => l.text)
    expect(zhLines.some((l) => l.includes('技能'))).toBe(false)
    expect(zhLines.some((l) => l.includes('复仇元素 (基底 31~35, 不吃非武器ED)'))).toBe(true)
    expect(zhLines.some((l) => l.includes('火+70% (21~24) | 冰+70% (21~24) | 电+70% (21~24)'))).toBe(true)
    expect(zhLines.some((l) => l.includes('元素/魔法附加: 火焰 10~20'))).toBe(true)
    expect(zhLines[zhLines.length - 1]).toContain('复仇元素(63~72)')
    expect(zhLines[zhLines.length - 1]).toContain('= 228~267')

    const enLines = formatCharacterDamageTooltipLines('left', withFireCharm, 'ENG').map((l) => l.text)
    expect(enLines.some((l) => l.includes('Skill +'))).toBe(false)
    expect(enLines.some((l) => l.includes('Vengeance Elem (Base 31~35, no off-wep ED)'))).toBe(true)
    expect(enLines.some((l) => l.includes('Fire +70% (21~24) | Cold +70% (21~24) | Ltng +70% (21~24)'))).toBe(true)
    expect(enLines.some((l) => l.includes('Elemental/Magic: Fire 10~20'))).toBe(true)
    expect(enLines[enLines.length - 1]).toContain('Vengeance(63~72)')
    expect(enLines[enLines.length - 1]).toContain('= 228~267')
  })

  it('computes #270 Dragon Tail (descdam=16) as multiplicative Fire Explosion on kick physical damage with skillEd=0', () => {
    const attrs = syncCharSheet({
      charClass: 6, // Assassin
      leftSkill: 270,
      str: 150,
      dex: 100,
      hardSkills: [[270, 20]], // Fire Explosion = 50 + 10*19 = 240%
      bootCode: 'uhb', // Myrmidon Greaves: 83-149, StrBonus 120
      armorStats: [{ statId: 17, value: 300 }],
    })
    const f = attrs.leftDamageFormula!
    // Kick phys with skillEd=0 (256ths): base (57..76) + boots (83..149)*(1+180%+300%) = 137830..240691 (538..940)
    // Fire Explosion (+240%, D2Game:0x6FCB3110 in 256ths):
    //   trunc(240*137830/100)>>8 = 1292 .. trunc(240*240691/100)>>8 = 2256 -> total 1830..3196
    expect(f.kind).toBe('kick')
    expect(f.skillEdPct).toBe(0)
    expect(f.physMin).toBe(538)
    expect(f.physMax).toBe(940)
    expect(f.fireMin).toBe(0) // Gear fire not double-counted
    expect(f.fireMax).toBe(0)
    expect(f.dragonTailBreakdown).toEqual({ firePct: 240, fireMin: 1292, fireMax: 2256 })
    expect(attrs.leftSkillDmg).toBe('1830-3196')
    expect(attrs.leftSkillDmgColor).toBe('red')

    const zhLines = formatCharacterDamageTooltipLines('left', attrs, 'CHI').map((l) => l.text)
    expect(zhLines.some((l) => l.includes('神龙摆尾火焰爆炸 (+240% 踢击物理): +1292~2256'))).toBe(true)
    expect(zhLines[zhLines.length - 1]).toContain('火焰爆炸(1292~2256)')
    expect(zhLines[zhLines.length - 1]).toContain('= 1830~3196')

    const enLines = formatCharacterDamageTooltipLines('left', attrs, 'ENG').map((l) => l.text)
    expect(enLines.some((l) => l.includes('Dragon Tail Fire Explosion (+240% Kick Phys): +1292~2256'))).toBe(true)
    expect(enLines[enLines.length - 1]).toContain('FireExpl(1292~2256)')
    expect(enLines[enLines.length - 1]).toContain('= 1830~3196')
  })

  it('adds passive Fire Mastery (stat 329) additively to #270 Dragon Tail explosion % in 256ths (D2Game:0x6FCB3110)', () => {
    const attrs = syncCharSheet({
      charClass: 6, // Assassin
      leftSkill: 270,
      str: 150,
      dex: 100,
      hardSkills: [[270, 20]], // calc1 = 240%
      bootCode: 'uhb',
      armorStats: [{ statId: 17, value: 300 }],
      helmStats: [{ statId: 329, value: 20 }], // +20% Fire Mastery -> effFirePct = 260%
    })
    const f = attrs.leftDamageFormula!
    // trunc(260*137830/100)>>8 = 1399, trunc(260*240691/100)>>8 = 2444 -> total 1937..3384
    expect(f.dragonTailBreakdown).toEqual({
      firePct: 240,
      fireMasteryPct: 20,
      effFirePct: 260,
      fireMin: 1399,
      fireMax: 2444,
    })
    expect(attrs.leftSkillDmg).toBe('1937-3384')
  })

  it('reports physDamagePercent = 0 in evaluateSkillDescDam for both descdam=11 (Vengeance) and descdam=16 (Dragon Tail)', () => {
    const palState = createInitialState('pal')
    palState.hardPoints[111] = 20
    palState.hardPoints[100] = 20
    palState.hardPoints[105] = 20
    palState.hardPoints[110] = 20
    palState.hardPoints[125] = 20
    const veng = evaluateSkillDescDam(palState, SKILLS_BY_ID[111]!, 20)
    expect(veng.descdam).toBe(11)
    expect(veng.physDamagePercent).toBe(0)

    const assState = createInitialState('ass')
    assState.hardPoints[270] = 20
    const dtail = evaluateSkillDescDam(assState, SKILLS_BY_ID[270]!, 20)
    expect(dtail.descdam).toBe(16)
    expect(dtail.physDamagePercent).toBe(0)
  })
})
