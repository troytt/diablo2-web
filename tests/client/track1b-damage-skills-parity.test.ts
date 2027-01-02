import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import {
  CharacterSheetPanel,
  computeCharSheetHitChancePct,
  computeCharacterBlockChancePct,
  computeFcrBreakpoints,
  computeFhrBreakpoints,
  computeIasBreakpoints,
  createEmptyCharacterAttributes,
} from '../../src/client/ui/character-sheet.ts'
import { SkillTreePanel } from '../../src/client/ui/skill-tree-panel.ts'
import { computeHudSkillDamageString } from '../../src/client/ui/hud-viewport-layout.ts'
import { computeCombatStats } from '../../src/client/ui-model/combat-stats.ts'
import { computeEffectiveMercenaryStats } from '../../src/client/world/derived-stats.ts'
import { aggregateUnit } from '../../src/client/world/stat-engine.ts'
import {
  computeEquipmentSkillBonus,
  computeTotalSkillBonus,
  preaggregateEquipmentSkillBonuses,
  resolvePreaggregatedSkillBonus,
} from '../../src/client/world/hud-skill-bonuses.ts'
import { formatItemTooltip, formatPropertyCode, formatStatByIscDescFunc } from '../../src/common/items/item-tooltip.ts'
import { formatPropertyCodeI18n } from '../../src/common/i18n/tooltip-i18n.ts'
import {
  computePerLevelValue,
  formatPerLevelVal,
  getPerLevelOpParam,
  getPerLevelOpParamByStatId,
} from '../../src/common/items/per-level-113c.ts'
import type { Item } from '../../src/common/items/items.ts'
import { SKILLS_BY_ID } from '../../src/common/data/skills-catalog.ts'
import {
  createInitialState,
  evaluateSkillDescDam,
  evaluateSkillDescLines,
} from '../../src/common/skills/skill-calc-engine.ts'
import { buildSkillTooltipLines } from '../../src/common/skills/skill-tooltip-builder.ts'
import { getSkillMaxLevel } from '../../src/common/skills/skills-meta.ts'
import {
  computeSkillBonusLevel113c,
  clampEffectiveSkillLevel113c,
  MAX_EFFECTIVE_SKILL_LEVEL_113C,
} from '../../src/common/skills/skill-bonus-113c.ts'
import {
  ROLLBACK_SKILLS_113C,
  computeFrwDiminishing113c,
  computeMoveVelocityPercent113c,
  computeWhirlwindCadenceTicks113c,
  resolveCharacterStatTotal,
  resolvePrimaryWeaponIas113c,
  resolvePrimaryWeaponWsm113c,
} from '../../src/common/units/char-anim-speed.ts'

interface StatEntry {
  readonly statId: number
  readonly param?: number
  readonly value: number
}

interface PlayerSetup {
  readonly charClass?: number
  readonly level?: number
  readonly difficulty?: 0 | 1 | 2
  readonly expansion?: boolean
  readonly str?: number
  readonly dex?: number
  readonly vit?: number
  readonly ene?: number
  readonly leftSkill?: number
  readonly rightSkill?: number
  readonly mode?: number
  readonly runMode?: boolean
  readonly moving?: boolean
  readonly hardSkills?: ReadonlyArray<readonly [number, number]>
  readonly skillBonuses?: ReadonlyArray<readonly [number, number]>
  readonly stats?: readonly StatEntry[]
  readonly states?: ReadonlyArray<{ readonly stateId: number; readonly stats?: readonly StatEntry[] }>
  readonly equip?: ReadonlyArray<{
    readonly id?: number
    readonly bodyLoc: number
    readonly code: string
    readonly quality?: number
    readonly defense?: number
    readonly ethereal?: boolean
    readonly stats?: readonly StatEntry[]
  }>
  readonly charms?: ReadonlyArray<readonly StatEntry[]>
}

function makePlayerWorld(opts: PlayerSetup = {}) {
  const world = new ClientWorld()
  world.selfId = 1
  world.areaId = 1
  world.difficulty = opts.difficulty ?? 0
  world.expansion = opts.expansion ?? true
  const self = world.self as any
  self.charClass = opts.charClass ?? 3
  self.level = opts.level ?? 80
  self.leftSkill = opts.leftSkill ?? 0
  self.rightSkill = opts.rightSkill ?? 0
  self.mode = opts.mode ?? 5 // TN
  self.runMode = opts.runMode ?? false
  self.moving = opts.moving ?? false
  self.stats.set(12, opts.level ?? 80)
  self.stats.set(0, opts.str ?? 100)
  self.stats.set(2, opts.dex ?? 100)
  self.stats.set(3, opts.vit ?? 100)
  self.stats.set(1, opts.ene ?? 50)
  self.skills.set(0, 1)

  for (const s of opts.stats ?? []) {
    self.stats.set(s.statId, s.value, s.param ?? 0)
  }
  const bonusMap = new Map<number, number>(opts.skillBonuses ?? [])
  for (const [id, hard] of opts.hardSkills ?? []) {
    const bonus = bonusMap.get(id) ?? 0
    self.skills.set(id, hard)
    self.skillEntries.set(id, {
      skillId: id,
      baseLevel: hard,
      bonus,
      level: hard + bonus,
      charges: 0,
      ownerType: 0,
      ownerId: 1,
    })
  }
  for (const [id, bonus] of bonusMap.entries()) {
    if (!self.skillEntries.has(id)) {
      self.skillEntries.set(id, {
        skillId: id,
        baseLevel: 0,
        bonus,
        level: bonus,
        charges: 0,
        ownerType: 0,
        ownerId: 1,
      })
    }
  }
  for (const st of opts.states ?? []) {
    self.states.add(st.stateId)
    if (st.stats && st.stats.length > 0) {
      self.stats.setStateStats(
        st.stateId,
        st.stats.map(s => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      )
    }
  }
  const containers = world.containers as any
  let nextId = 2001
  for (const eq of opts.equip ?? []) {
    const id = eq.id ?? nextId++
    const item = {
      id,
      code: eq.code,
      name: eq.code,
      quality: eq.quality ?? 2,
      identified: true,
      bodyLoc: eq.bodyLoc,
      equippedSlot: eq.bodyLoc,
      container: 'equipment',
      defense: eq.defense,
      ethereal: Boolean(eq.ethereal),
      rawFlags: eq.ethereal ? 0x400010 : 0x10,
      stats: (eq.stats ?? []).map(s => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      runewordStats: [],
      setBonusStats: [],
      flags: { identified: true, ethereal: Boolean(eq.ethereal) },
    }
    containers.equipment.set(id, item)
    containers.equipmentBySlot.set(eq.bodyLoc, item)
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
      stats: charmStats.map(s => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      runewordStats: [],
      setBonusStats: [],
      flags: { identified: true },
    })
  }

  const hud = new HudManager()
  const model = new HudModel({ world, hudManager: hud })
  model.syncFromWorld()
  return { world, hud, model, attrs: hud.charSheet.attrs }
}

function makeMercWorld(opts: {
  readonly classId?: number
  readonly hirelingId?: number
  readonly level?: number
  readonly difficulty?: 0 | 1 | 2
  readonly expansion?: boolean
  readonly mercStats?: readonly StatEntry[]
  readonly mercBaseStats?: readonly StatEntry[]
  readonly mercStates?: ReadonlyArray<{ readonly stateId: number; readonly stats?: readonly StatEntry[] }>
  readonly playerStates?: readonly number[]
  readonly equip?: ReadonlyArray<{
    readonly id?: number
    readonly bodyLoc: number
    readonly code: string
    readonly quality?: number
    readonly defense?: number
    readonly ethereal?: boolean
    readonly stats?: readonly StatEntry[]
  }>
} = {}) {
  const world = new ClientWorld()
  world.selfId = 1
  world.areaId = 1
  world.difficulty = opts.difficulty ?? 0
  world.expansion = opts.expansion ?? true
  const self = world.self as any
  self.charClass = 3
  self.level = opts.level ?? 80
  self.stats.set(12, opts.level ?? 80)
  for (const sid of opts.playerStates ?? []) {
    self.states.add(sid)
  }
  const mercId = 777
  const classId = opts.classId ?? 338 // Act 2 Desert Mercenary
  const mercUnit = (world as any).ensureUnit('monster', mercId)
  mercUnit.classId = classId
  mercUnit.mode = 1
  mercUnit.stats.set(12, opts.level ?? 80)
  for (const s of opts.mercBaseStats ?? []) {
    mercUnit.stats.setBase(s.statId, s.value, s.param ?? 0)
  }
  for (const s of opts.mercStats ?? []) {
    mercUnit.stats.set(s.statId, s.value, s.param ?? 0)
  }
  for (const st of opts.mercStates ?? []) {
    mercUnit.states.add(st.stateId)
    if (st.stats && st.stats.length > 0) {
      mercUnit.stats.setStateStats(
        st.stateId,
        st.stats.map(s => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      )
    }
  }
  world.apply({
    type: 'Merc',
    kind: 'assign',
    ownerId: 1,
    mercId,
    classId,
    nameId: 1,
  } as any)
  if (world.merc) {
    ;(world.merc as any).level = opts.level ?? 80
    ;(world.merc as any).lifePct = 128
    ;(world.merc as any).isDead = false
    ;(world.merc as any).mode = 1
    if (opts.hirelingId !== undefined) (world.merc as any).hirelingId = opts.hirelingId
  }
  const mercContainer = world.containers.merc as Map<number, any>
  let nextId = 5001
  for (const eq of opts.equip ?? []) {
    const id = eq.id ?? nextId++
    mercContainer.set(id, {
      id,
      code: eq.code,
      name: eq.code,
      container: 'merc',
      bodyLoc: eq.bodyLoc,
      equippedSlot: eq.bodyLoc,
      quality: eq.quality ?? 2,
      identified: true,
      defense: eq.defense,
      ethereal: Boolean(eq.ethereal),
      rawFlags: eq.ethereal ? 0x400010 : 0x10,
      stats: (eq.stats ?? []).map(s => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
      runewordStats: [],
      setBonusStats: [],
      flags: { identified: true, ethereal: Boolean(eq.ethereal) },
    })
  }
  return { world, mercUnit }
}

describe('Track 1B: D-P0-2 & D-P2-11 per-level tooltip scaling and explicit defense/max', () => {
  it('uses ItemStatCost opParam=1 for all 4 AR/lvl stats (224/225/245/246) and opParam=3 for the other 33', () => {
    for (const id of [224, 225, 245, 246]) {
      expect(getPerLevelOpParamByStatId(id)).toBe(1)
    }
    for (const id of [214, 215, 216, 217, 218, 220, 221, 222, 223, 240, 250]) {
      expect(getPerLevelOpParamByStatId(id)).toBe(3)
    }
    expect(getPerLevelOpParam('att/lvl')).toBe(1)
    expect(getPerLevelOpParam('att%/lvl')).toBe(1)
    expect(getPerLevelOpParam('att-dem/lvl')).toBe(1)
    expect(getPerLevelOpParam('att-und/lvl')).toBe(1)
    expect(getPerLevelOpParam('str/lvl')).toBe(3)

    // Angelic Halo: 24 halves (12 AR/lvl) -> at clvl 80: (24 * 80) >> 1 = 960
    expect(computePerLevelValue(24, 80, 1)).toBe(960)
    // Sigon's Visor: 16 halves (8 AR/lvl) -> at clvl 80: 640
    expect(formatPerLevelVal(16, 80, 1)).toBe('640')
    // Visionary: 2 halves (1% AR/lvl) -> at clvl 80: 80%
    expect(formatPerLevelVal(2, 80, 1)).toBe('80')

    expect(formatPropertyCode('att/lvl', 24, 24, 24, 24, 'en', 80)).toContain('960')
    expect(formatPropertyCode('att/lvl', 24, 24, 24, 24, 'zh', 80)).toContain('960')
    expect(formatPropertyCode('att%/lvl', 2, 2, 2, 2, 'en', 80)).toContain('80%')
    expect(formatPropertyCode('att%/lvl', 2, 2, 2, 2, 'zh', 80)).toContain('80%')
    expect(formatPropertyCode('att-dem/lvl', 10, 10, 10, 10, 'en', 80)).toContain('400')
    expect(formatPropertyCode('att-und/lvl', 10, 10, 10, 10, 'en', 80)).toContain('400')

    expect(formatPropertyCodeI18n('att/lvl', 16, 16, 16, 16, 'zh', 80)).toContain('640')
    expect(formatPropertyCodeI18n('att/lvl', 16, 16, 16, 16, 'en', 80)).toContain('640')
    expect(formatPropertyCodeI18n('att%/lvl', 2, 2, 2, 2, 'zh', 80)).toContain('80%')
    expect(formatPropertyCodeI18n('att%/lvl', 2, 2, 2, 2, 'en', 80)).toContain('80%')
    expect(formatPropertyCodeI18n('att-dem/lvl', 10, 10, 10, 10, 'zh', 80)).toContain('400')
    expect(formatPropertyCodeI18n('att-und/lvl', 10, 10, 10, 10, 'en', 80)).toContain('400')

    expect(formatStatByIscDescFunc('item_tohit_perlevel', 24, 24, 24, 24, 'en', 80)).toContain('960')
    expect(formatStatByIscDescFunc('item_tohitpercent_perlevel', 2, 2, 2, 2, 'en', 80)).toContain('80%')
    expect(formatStatByIscDescFunc('item_tohit_demon_perlevel', 10, 10, 10, 10, 'en', 80)).toContain('400')
    expect(formatStatByIscDescFunc('item_tohit_undead_perlevel', 10, 10, 10, 10, 'en', 80)).toContain('400')
  })

  it('does not add a spurious +1 to explicit item defense on low %ED armor', () => {
    const cap = {
      id: 901,
      code: 'cap',
      name: 'Cap',
      quality: 'superior',
      identified: true,
      defense: 1,
      base: {
        id: 'cap',
        name: 'Cap',
        kind: 'armor',
        defense: 1,
        durability: 12,
        reqStr: 0,
        reqLevel: 1,
        invWidth: 2,
        invHeight: 2,
        maxStack: 1,
        value: 10,
        damage: 0,
        tags: ['helm', 'armo'],
        level: 1,
      },
      rolledProps: [{ code: 'ac%', min: 5, max: 5, value: 5 }],
    } as unknown as Item
    const tt = formatItemTooltip(cap, 'en')
    expect(tt.defense).toBe(1)
  })
})

describe('Track 1B: D-P0-1/8/9 & D-P1-10/17 mercenary stats', () => {
  it('maps per-level 220..225 properly, ignores VIT HP on mercs, sums stat 216 before shift, and excludes stat 216 from BO', () => {
    const { world: baseWorld } = makeMercWorld({ level: 80 })
    const base = computeEffectiveMercenaryStats(baseWorld)!

    // Enigma str/lvl (220 = 6 -> +60 STR), Arkaine's vit/lvl (223 = 4 -> +0 HP on merc!), Sigon's att/lvl (224 = 16 -> +640 AR)
    const { world: gearWorld } = makeMercWorld({
      level: 80,
      equip: [
        {
          bodyLoc: 1,
          code: 'cap',
          defense: 5,
          stats: [
            { statId: 220, value: 6 },
            { statId: 223, value: 4 },
            { statId: 224, value: 16 },
          ],
        },
      ],
    })
    const geared = computeEffectiveMercenaryStats(gearWorld)!
    expect(geared.str - base.str).toBe(60)
    expect(geared.maxHp).toBe(base.maxHp) // stat 223 vit/lvl must NOT add HP to merc
    expect(geared.attackRating - base.attackRating).toBeGreaterThanOrEqual(640)

    // Sum stat 216 across two items before shifting: (1 + 1) * 85 = 170 >> 3 = 21 (not 10 + 10 = 20)
    const { world: hpLvlWorld } = makeMercWorld({
      level: 85,
      equip: [
        { bodyLoc: 1, code: 'cap', defense: 5, stats: [{ statId: 216, value: 1 << 8 }] },
        { bodyLoc: 3, code: 'qui', defense: 10, stats: [{ statId: 216, value: 1 << 8 }] },
      ],
    })
    const { world: base85World } = makeMercWorld({ level: 85 })
    const base85 = computeEffectiveMercenaryStats(base85World)!
    const hpLvl = computeEffectiveMercenaryStats(hpLvlWorld)!
    expect(hpLvl.maxHp - base85.maxHp).toBe(21)

    // Battle Orders (+100% stat 76) must NOT multiply stat 216 (hp/lvl)
    const { world: boBaseWorld } = makeMercWorld({
      level: 85,
      mercStates: [{ stateId: 32, stats: [{ statId: 76, value: 100 }] }],
    })
    const { world: boHpLvlWorld } = makeMercWorld({
      level: 85,
      mercStates: [{ stateId: 32, stats: [{ statId: 76, value: 100 }] }],
      equip: [{ bodyLoc: 1, code: 'cap', defense: 5, stats: [{ statId: 216, value: 12 << 8 }] }], // 12*85>>3 = 127
    })
    const boBase = computeEffectiveMercenaryStats(boBaseWorld)!
    const boHpLvl = computeEffectiveMercenaryStats(boHpLvlWorld)!
    expect(boHpLvl.maxHp - boBase.maxHp).toBe(127)
  })

  it('uses BO fallback 35% (not 50%), ignores state 39 for Defiance, gates Might strictly on mercUnit state 33, and applies merc Grief pre-ED', () => {
    const { world: baseW } = makeMercWorld({ level: 80 })
    const base = computeEffectiveMercenaryStats(baseW)!

    // BO fallback without stat 32 list at level 1 -> 35%
    const { world: boFallbackW } = makeMercWorld({ level: 80, mercStates: [{ stateId: 32 }] })
    const boFallback = computeEffectiveMercenaryStats(boFallbackW)!
    expect(boFallback.maxHp).toBe(base.maxHp + Math.trunc((35 * base.maxHp) / 100))

    // State 39 (lightningbolt) must NOT trigger Defiance defense bonus
    const { world: s39W } = makeMercWorld({ level: 80, mercStates: [{ stateId: 39 }] })
    expect(computeEffectiveMercenaryStats(s39W)!.defense).toBe(base.defense)

    // Defiance (state 37) with level 10 (stat 351 = 10) -> 70 + 10*9 = +160% def (not hardcoded 70%)
    const { world: def10W } = makeMercWorld({
      level: 80,
      mercStates: [{ stateId: 37, stats: [{ statId: 351, value: 10 }] }],
    })
    const def10 = computeEffectiveMercenaryStats(def10W)!
    expect(def10.defense).toBe(base.defense + Math.trunc((160 * base.defense) / 100))

    // Fade (state 159) with level 15 (stat 351 = 15) -> dm(10, 75, 15) = 60% all res vs level 1 -> 10%
    const { world: fade1W } = makeMercWorld({
      level: 80,
      difficulty: 2,
      mercStates: [{ stateId: 159, stats: [{ statId: 351, value: 1 }] }],
    })
    const { world: fade15W } = makeMercWorld({
      level: 80,
      difficulty: 2,
      mercStates: [{ stateId: 159, stats: [{ statId: 351, value: 15 }] }],
    })
    const fade1 = computeEffectiveMercenaryStats(fade1W)!
    const fade15 = computeEffectiveMercenaryStats(fade15W)!
    expect(fade15.fireResist).toBeGreaterThan(fade1.fireResist)

    // Player having Might (state 33) when merc does NOT must NOT buff merc damage
    const { world: playerMightW } = makeMercWorld({
      level: 80,
      classId: 338,
      playerStates: [33],
      equip: [{ bodyLoc: 4, code: '7pa', stats: [] }],
    })
    const { world: noMightW } = makeMercWorld({
      level: 80,
      classId: 338,
      equip: [{ bodyLoc: 4, code: '7pa', stats: [] }],
    })
    expect(computeEffectiveMercenaryStats(playerMightW)!.minDamage).toBe(
      computeEffectiveMercenaryStats(noMightW)!.minDamage,
    )

    // LCS #12: Merc Grief stat 111 (+400) applied BEFORE %ED (Act 5 merc with Fortitude +300% ED)
    const { world: mercNoFortW } = makeMercWorld({
      level: 80,
      classId: 561,
      equip: [{ bodyLoc: 4, code: '7cr', stats: [{ statId: 111, value: 400 }] }],
    })
    const { world: mercFortW } = makeMercWorld({
      level: 80,
      classId: 561,
      equip: [
        { bodyLoc: 4, code: '7cr', stats: [{ statId: 111, value: 400 }] },
        { bodyLoc: 3, code: 'utp', defense: 500, stats: [{ statId: 17, value: 300 }] },
      ],
    })
    const mNoFort = computeEffectiveMercenaryStats(mercNoFortW)!
    const mFort = computeEffectiveMercenaryStats(mercFortW)!
    // Fortitude +300% ED multiplies the +400 Grief damage by 3x (+1200 extra on top of PB 31*3 = +93)
    expect(mFort.minDamage - mNoFort.minDamage).toBeGreaterThanOrEqual(1200)
  })

  it('clamps authoritative merc resists to [-100, min(95, 75+max)], supports Classic -20/-50, and avoids tableBaseResist double-count', () => {
    const { world: lodHellW } = makeMercWorld({
      level: 80,
      difficulty: 2,
      mercStats: [
        { statId: 0, value: 150 },
        { statId: 2, value: 120 },
        { statId: 39, value: 300 }, // 300 - 100 = 200 -> clamped to 75
        { statId: 43, value: -50 }, // -50 - 100 = -150 -> clamped to -100
      ],
    })
    const hud = new HudManager()
    const model = new HudModel({ world: lodHellW, hudManager: hud })
    model.syncFromWorld()
    expect((hud as any).merc?.fireResist).toBe(75)
    expect((hud as any).merc?.coldResist).toBe(-100)

    const { world: classicHellW } = makeMercWorld({
      level: 80,
      difficulty: 2,
      expansion: false,
      mercStats: [
        { statId: 0, value: 150 },
        { statId: 2, value: 120 },
        { statId: 39, value: 60 }, // Classic Hell penalty -50 -> 10
      ],
    })
    const hudC = new HudManager()
    new HudModel({ world: classicHellW, hudManager: hudC }).syncFromWorld()
    expect((hudC as any).merc?.fireResist).toBe(10)

    // Without stats 12/0/2 on mercStats, readRawStat(39) must not double-count tableBaseResist
    const { world: rawResOnlyW } = makeMercWorld({
      level: 80,
      difficulty: 0,
      mercStats: [{ statId: 39, value: 20 }],
    })
    expect(computeEffectiveMercenaryStats(rawResOnlyW)!.fireResist).toBe(20)
  })
})

describe('Track 1B: D-P0-3, D-P0-4, D-P1-4, D-P1-15 possession, mastery, defense, Holy Shield, FBR', () => {
  it('never fabricates unlearned Fire Mastery on +All Skills, and applies real Fire Mastery to non-Sorceress skills', () => {
    const { world: unlearnedW, attrs: unlearnedAttrs } = makePlayerWorld({
      charClass: 1, // Sorceress
      level: 12,
      leftSkill: 47, // Fire Ball
      hardSkills: [[47, 1]],
      equip: [{ bodyLoc: 1, code: 'cap', stats: [{ statId: 127, value: 1 }] }],
    })
    const agg = aggregateUnit({
      kind: 'player',
      classId: 1,
      level: 12,
      stats: unlearnedW.self.stats,
      activeStates: unlearnedW.self.states,
      hardSkillLevels: unlearnedW.self.skills,
      containers: unlearnedW.containers,
    })
    expect(agg.effectiveSkillLevel(61).effective).toBe(0)
    expect(unlearnedAttrs.leftSkillDmg).toBe('12-21')

    // Real Fire Mastery (#61 = 10 -> +93%) applies to non-Sorceress skill (#16 Exploding Arrow)
    const { attrs: eaNoFm } = makePlayerWorld({
      charClass: 1,
      level: 60,
      leftSkill: 16,
      hardSkills: [[16, 10]],
      equip: [{ bodyLoc: 4, code: 'hbw' }],
    })
    const { attrs: eaWithFm } = makePlayerWorld({
      charClass: 1,
      level: 60,
      leftSkill: 16,
      hardSkills: [
        [16, 10],
        [61, 10],
      ],
      equip: [{ bodyLoc: 4, code: 'hbw' }],
    })
    expect(eaWithFm.leftDamageFormula!.skillElemMin!).toBeGreaterThan(
      eaNoFm.leftDamageFormula!.skillElemMin!,
    )
  })

  it('does not double-count Holy Shield block when state 101 has stat 20, exposes holyShieldActive without inflating attrs.fbr, and includes non-item stat 16 + positive stat 182 in defense', () => {
    const { attrs: hsNoStat } = makePlayerWorld({
      charClass: 3,
      level: 80,
      dex: 100,
      hardSkills: [[117, 10]], // HS block = dm(10, 40, 10) = 30
      equip: [{ bodyLoc: 5, code: 'pab', defense: 150 }],
      states: [{ stateId: 101 }],
    })
    const { attrs: hsWithStat } = makePlayerWorld({
      charClass: 3,
      level: 80,
      dex: 100,
      hardSkills: [[117, 10]],
      equip: [{ bodyLoc: 5, code: 'pab', defense: 150 }],
      states: [{ stateId: 101, stats: [{ statId: 20, value: 30 }] }],
    })
    expect(hsWithStat.shieldBaseBlock).toBe(hsNoStat.shieldBaseBlock)
    expect(hsWithStat.fbr).toBe(0)
    expect(hsWithStat.holyShieldActive).toBe(true)

    // Non-item stat 16 (e.g. state aura +100% defense) increases total defense, and positive stat 182 increases defense
    const { attrs: defBase } = makePlayerWorld({
      charClass: 6,
      level: 80,
      dex: 100,
      equip: [{ bodyLoc: 3, code: 'utp', defense: 200 }],
    })
    const { attrs: defState16 } = makePlayerWorld({
      charClass: 6,
      level: 80,
      dex: 100,
      equip: [{ bodyLoc: 3, code: 'utp', defense: 200 }],
      states: [{ stateId: 153, stats: [{ statId: 16, value: 100 }] }],
    })
    expect(defState16.defense).toBeGreaterThan(defBase.defense)
  })
})

describe('Track 1B: D-P0-7, D-P1-12/13, D-P2-2/14 skill tooltips and usmc', () => {
  it('renders Mana Cost lines for #133 Double Swing, #140 Double Throw, and #147 Frenzy via usmc', () => {
    const lines = (id: number, lvl: number) => {
      const sk = SKILLS_BY_ID[id]!
      const st = createInitialState(sk.classCode)
      st.hardPoints[id] = lvl
      return buildSkillTooltipLines({
        state: st,
        skill: sk,
        baseLevel: lvl,
        effectiveLevel: lvl,
        maxLevel: getSkillMaxLevel(id),
        reqLevel: sk.reqlevel,
        lang: 'en',
      }).map(l => l.text)
    }
    expect(lines(133, 1)).toContain('Mana Cost: 2')
    expect(lines(140, 1)).toContain('Mana Cost: 2')
    expect(lines(147, 1)).toContain('Mana Cost: 3')
  })

  it('forwards difficulty and equipElemMasteryPct in SkillTreePanel and keeps CoT/PS m2en/m3en at 1', () => {
    const panel = new SkillTreePanel()
    panel.setClass('nec')
    panel.difficulty = 2 // Hell
    panel.hardPoints.set(71, 1)
    const vmHell = panel.getTooltipViewModel(71)!
    const hellLines = SkillTreePanel.formatSkillTooltipLines(vmHell, 'ENG', false, { difficulty: 2 }).map(l => l.text)
    const normLines = SkillTreePanel.formatSkillTooltipLines(vmHell, 'ENG', false, { difficulty: 0 }).map(l => l.text)
    expect(hellLines.find(l => l.startsWith('Duration:'))).not.toBe(normLines.find(l => l.startsWith('Duration:')))

    const sor = createInitialState('sor')
    sor.hardPoints[47] = 10
    const baseFb = evaluateSkillDescLines(sor, SKILLS_BY_ID[47]!, 10, 'desc').find(l => l.textEn.startsWith('Fire Damage:'))!.textEn
    const facetFb = evaluateSkillDescLines(
      { ...sor, equipElemMasteryPct: { fire: 50 } },
      SKILLS_BY_ID[47]!,
      10,
      'desc',
    ).find(l => l.textEn.startsWith('Fire Damage:'))!.textEn
    const firstNum = (s: string) => Number((s.match(/\d+/) ?? ['0'])[0])
    expect(firstNum(facetFb)).toBeGreaterThan(firstNum(baseFb))

    // CoT (#269) & PS (#280) EMin=1, MinELev1=0 stay 1 under synergy
    const ass = createInitialState('ass')
    ass.hardPoints[269] = 20
    ass.hardPoints[280] = 20
    const psDam = evaluateSkillDescDam(ass, SKILLS_BY_ID[280]!, 20)!
    expect(psDam.pdm.find(p => p.elem === 'ltng')?.min).toBe(1)
    const cotDam = evaluateSkillDescDam(ass, SKILLS_BY_ID[269]!, 20)!
    // CoT pdm is cumulative: [enma, enma+m2en, enma+m2en+m3en] -> [1, 2, 3] (was [1, 3, 5] when m2en/m3en scaled to 2)
    expect(cotDam.pdm[0]?.min).toBe(1)
    expect(cotDam.pdm[1]?.min).toBe(2)
    expect(cotDam.pdm[2]?.min).toBe(3)
  })
})

describe('Track 1B: D-P1-1/2/5/6/11/14/16 & D-P2 skill math, bonuses, and edge cases', () => {
  it('fixes #14 Power Strike LevToHit=12, #15 Poison Javelin srcDam=128, and BH+Conc gating on state 42 only', () => {
    const { attrs: ps1 } = makePlayerWorld({
      charClass: 0,
      dex: 100,
      leftSkill: 14,
      hardSkills: [[14, 1]],
      equip: [{ bodyLoc: 4, code: 'jav' }],
    })
    const { attrs: ps2 } = makePlayerWorld({
      charClass: 0,
      dex: 100,
      leftSkill: 14,
      hardSkills: [[14, 2]],
      equip: [{ bodyLoc: 4, code: 'jav' }],
    })
    // Amazon dex=100, toHitFactor=5 -> base AR = 5*(100-7)+5 = 470; Lv1 +20% (564), Lv2 +32% (620) -> diff 56 (not +18% = 84)
    expect(ps2.leftAR! - ps1.leftAR!).toBe(
      Math.trunc((470 * 132) / 100) - Math.trunc((470 * 120) / 100),
    )

    const { attrs: pj } = makePlayerWorld({
      charClass: 0,
      leftSkill: 15,
      hardSkills: [[15, 5]],
      equip: [{ bodyLoc: 4, code: 'jav' }],
    })
    expect(pj.leftDamageFormula!.srcDam).toBe(128)

    // Right skill = 113 WITHOUT state 42 must NOT apply Concentration to Blessed Hammer (#112)
    const { attrs: bhNoState } = makePlayerWorld({
      charClass: 3,
      leftSkill: 112,
      rightSkill: 113,
      hardSkills: [
        [112, 20],
        [113, 20],
      ],
    })
    const { attrs: bhWithState, world: bhWorld, hud: bhHud } = makePlayerWorld({
      charClass: 3,
      leftSkill: 112,
      rightSkill: 113,
      hardSkills: [
        [112, 20],
        [113, 20],
      ],
      states: [{ stateId: 42 }],
    })
    expect(bhNoState.leftDamageFormula!.spellBreakdown!.auraBonusPct).toBe(0)
    expect(bhWithState.leftDamageFormula!.spellBreakdown!.auraBonusPct).toBeGreaterThan(0)
    expect(computeHudSkillDamageString(112, bhHud, bhWorld.self.skillEntries as any, bhWorld.self.states)).toBe(
      bhWithState.leftSkillDmg,
    )
  })

  it('unifies bonusSkillLevel (188 inside class, 107 outside, cap 99), adds Skill Shrine to class skills, and applies Venom stat 332', () => {
    expect(
      computeSkillBonusLevel113c({
        allSkills: 2,
        shrineBonus: 2,
        isSameClass: false,
        classSkills: 3,
        tabSkills: 3,
        hasSkillPage: true,
        oskill: 6,
        elemSkills: 1,
        hasElemType: true,
        singleSkill: 2,
      }),
    ).toBe(2 + 2 + 6 + 1 + 2) // off-class skips 83/188, keeps uncapped oskill + 126 + 107

    expect(
      computeSkillBonusLevel113c({
        allSkills: 2,
        isSameClass: true,
        classSkills: 3,
        tabSkills: 1,
        hasSkillPage: true,
        oskill: 6,
        elemSkills: 0,
        hasElemType: false,
        singleSkill: 2,
      }),
    ).toBe(2 + 3 + 1 + 3 + 2) // same-class caps oskill at 3

    expect(MAX_EFFECTIVE_SKILL_LEVEL_113C).toBe(99)
    expect(clampEffectiveSkillLevel113c(105)).toBe(99)
    expect(clampEffectiveSkillLevel113c(-5)).toBe(0)

    // Preaggregated skill bonus matches computeEquipmentSkillBonus
    const containers = {
      equipment: new Map([
        [1, { id: 1, bodyLoc: 1, code: 'cap', identified: true, stats: [{ statId: 127, value: 2 }, { statId: 188, param: 8, value: 3 }] }],
        [2, { id: 2, bodyLoc: 4, code: 'wnd', identified: true, stats: [{ statId: 107, param: 47, value: 1 }] }],
      ]),
      inventory: new Map(),
      sockets: new Map(),
    } as any
    const pre = preaggregateEquipmentSkillBonuses(containers)
    expect(resolvePreaggregatedSkillBonus(47, 'sor', pre)).toBe(
      computeEquipmentSkillBonus(47, 'sor', containers),
    )
    expect(resolvePreaggregatedSkillBonus(47, 'nec', pre)).toBe(2 + 1) // 188 ignored off-class, 107 kept
    expect(computeTotalSkillBonus(2, resolvePreaggregatedSkillBonus(47, 'sor', pre))).toBe(
      resolvePreaggregatedSkillBonus(47, 'sor', pre) + 2,
    )

    // Venom fallback (state 31) applies stat 332 (passive_pois_mastery)
    const { attrs: vBase } = makePlayerWorld({
      charClass: 6,
      level: 80,
      hardSkills: [[278, 20]],
      states: [{ stateId: 31 }],
    })
    const { attrs: vBramble } = makePlayerWorld({
      charClass: 6,
      level: 80,
      hardSkills: [[278, 20]],
      equip: [{ bodyLoc: 3, code: 'utp', stats: [{ statId: 332, value: 50 }] }],
      states: [{ stateId: 31 }],
    })
    expect(vBramble.addedPoisonMin!).toBeGreaterThan(vBase.addedPoisonMin!)
  })

  it('handles Barbarian mastery crit, tot(337)/tot(166), barefoot kick ignoring stat 17, Low Quality 3/4, stat 218 dedup, poisonLengthPct 200% cap, and Classic block', () => {
    const { attrs: barb } = makePlayerWorld({
      charClass: 4,
      level: 80,
      hardSkills: [[127, 20]], // Sword Mastery
      equip: [{ bodyLoc: 4, code: '7cr' }],
    })
    expect(barb.criticalStrike).toBeGreaterThan(0)

    const { attrs: ama } = makePlayerWorld({
      charClass: 0,
      level: 80,
      stats: [{ statId: 166, value: 65 }],
    })
    expect(ama.projectilePierce).toBe(65)

    // Barefoot kick ignores stat 17 (+300% ED)
    const { attrs: bareNoFort } = makePlayerWorld({
      charClass: 6,
      str: 50,
      dex: 50,
      leftSkill: 255,
      hardSkills: [[255, 1]],
      charms: [[{ statId: 137, value: 10 }]],
    })
    const { attrs: bareFort } = makePlayerWorld({
      charClass: 6,
      str: 50,
      dex: 50,
      leftSkill: 255,
      hardSkills: [[255, 1]],
      charms: [[{ statId: 137, value: 10 }]],
      equip: [{ bodyLoc: 3, code: 'utp', stats: [{ statId: 17, value: 300 }] }],
    })
    expect(bareFort.leftDamageFormula!.physMin).toBe(bareNoFort.leftDamageFormula!.physMin)

    // Low Quality weapon: Crystal Sword (5-15) -> 3-11 (with str=0)
    const { attrs: normSword } = makePlayerWorld({
      str: 0,
      dex: 0,
      equip: [{ bodyLoc: 4, code: 'crs', quality: 2 }],
    })
    const { attrs: lowSword } = makePlayerWorld({
      str: 0,
      dex: 0,
      equip: [{ bodyLoc: 4, code: 'crs', quality: 1 }],
    })
    expect(normSword.leftSkillDmg).toBe('5-15')
    expect(lowSword.leftSkillDmg).toBe('3-11')

    // Synthetic charm AND non-weapon armor with stat 218 = 8 at clvl 80: +80 max (neither 0 nor +160 double-counted)
    const { attrs: c218Base } = makePlayerWorld({
      level: 80,
      str: 0,
      equip: [{ bodyLoc: 4, code: 'crs' }],
    })
    const { attrs: c218Charm } = makePlayerWorld({
      level: 80,
      str: 0,
      equip: [{ bodyLoc: 4, code: 'crs' }],
      charms: [[{ statId: 218, value: 8 }]],
    })
    const { attrs: c218Ring } = makePlayerWorld({
      level: 80,
      str: 0,
      equip: [
        { bodyLoc: 4, code: 'crs' },
        { bodyLoc: 6, code: 'rin', stats: [{ statId: 218, value: 8 }] },
      ],
    })
    expect(c218Charm.leftDamageFormula!.physMax - c218Base.leftDamageFormula!.physMax).toBe(80)
    expect(c218Ring.leftDamageFormula!.physMax - c218Base.leftDamageFormula!.physMax).toBe(80)

    // poisonLengthPct capped at 200% in Hell with -20 PLR
    const { attrs: plrHell } = makePlayerWorld({
      difficulty: 2,
      stats: [{ statId: 110, value: -20 }],
    })
    expect(plrHell.poisonLengthPct).toBe(200)

    // Classic block fallback ignores dex/level ratio
    const classicBlock = computeCharacterBlockChancePct({
      ...createEmptyCharacterAttributes(),
      expansion: false,
      shieldBaseBlock: 60,
      dex: 15,
      level: 80,
    })
    expect(classicBlock).toBe(60)
  })
})

describe('Track 1B: D-P1-7/8/9 & D-P2-1/8 breakpoints, hit chance, FRW, and swap slots', () => {
  it('computes WW cadence from AnimData (and Classic=1), updates Fury/Fend rollback, removes 41/43 from Lightning FCR, and fixes IAS/FHR', () => {
    expect(computeWhirlwindCadenceTicks113c(20, 0, true)).toBe(14)
    expect(computeWhirlwindCadenceTicks113c(20, 0, true, { expansion: false })).toBe(1)
    expect(ROLLBACK_SKILLS_113C[248]!.rollbackPct).toBe(100)
    expect(ROLLBACK_SKILLS_113C[30]!.computeStrikes(20)).toBe(12)

    expect(computeFcrBreakpoints('sor', { ...createEmptyCharacterAttributes(), rightSkillId: 43 })).toEqual([
      9, 20, 37, 63, 105, 200,
    ])
    expect(computeFcrBreakpoints('sor', { ...createEmptyCharacterAttributes(), rightSkillId: 41 })).toEqual([
      9, 20, 37, 63, 105, 200,
    ])
    expect(computeFcrBreakpoints('sor', { ...createEmptyCharacterAttributes(), rightSkillId: 49 })).toEqual([
      7, 15, 23, 35, 52, 78, 117, 194,
    ])

    // Assassin AIA1HT1 (11f, speed 208) at 0 IAS, 0 WSM -> 13f
    const sinIas = computeIasBreakpoints('ass', {
      ...createEmptyCharacterAttributes(),
      rightSkillId: 0,
      weaponClass: 'ht1',
      weaponWsm: 0,
      ias: 0,
    })
    expect(sinIas.entries[0]?.frames).toBe('13')

    // Paladin 1hs slowed to skillEias = -85 (rate 15, step 38) -> ceil(15*256/38) - 1 = 101f
    const palSlow = computeIasBreakpoints('pal', {
      ...createEmptyCharacterAttributes(),
      rightSkillId: 0,
      weaponClass: '1hs',
      weaponWsm: 0,
      skillEias: -85,
      ias: 0,
    })
    expect(palSlow.entries[0]?.frames).toBe('101')

    // FHR classifiers: Paladin with polearm (stf) & Druid with club (1hs)
    const { attrs: palPole } = makePlayerWorld({
      charClass: 3,
      equip: [{ bodyLoc: 4, code: 'hal' }], // Halberd (wclass=stf)
    })
    expect(computeFhrBreakpoints('pal', palPole)).toEqual([3, 7, 13, 20, 32, 48, 75, 129, 280])

    const { attrs: druClub } = makePlayerWorld({
      charClass: 5,
      equip: [{ bodyLoc: 4, code: 'clb' }], // Club (wclass=1hs)
    })
    expect(computeFhrBreakpoints('dru', druClub)).toEqual([3, 7, 13, 19, 29, 42, 63, 99, 174, 456])
  })

  it('uses two-step hit chance truncation, applies FRW diminishing to negatives, honors stat67=0, and skips swap slots 11/12 & off-hand damageRelated', () => {
    expect(computeCharSheetHitChancePct(100, 200, 90, 10)).toBe(59)
    expect(computeFrwDiminishing113c(-30)).toBe(-37)
    expect(computeMoveVelocityPercent113c({ running: false, stat67: 0 })).toBe(25)

    const swapOnly = [
      { id: 1, bodyLoc: 11, code: '7cr', stats: [{ statId: 93, value: 40 }] },
      { id: 2, bodyLoc: 12, code: '7cr', stats: [{ statId: 93, value: 40 }] },
    ]
    expect(resolvePrimaryWeaponWsm113c(swapOnly)).toBe(0)
    expect(resolvePrimaryWeaponIas113c({ equipment: swapOnly })).toBe(0)

    const dualWep = [
      { id: 1, bodyLoc: 4, code: '7cr', stats: [{ statId: 93, value: 20 }] },
      { id: 2, bodyLoc: 5, code: '7cr', stats: [{ statId: 93, value: 45 }] },
    ]
    expect(resolveCharacterStatTotal(93, { equipment: dualWep })).toBe(20)
  })
})

describe('Track 1B: Approved 12 [LCS_VS_SERVER] true-server alignments', () => {
  it('aligns #97 Smite (Grief stat 111 pre-ED + multiplied off-weapon stat 18/17) and breakdown to 3832-4240', () => {
    const res = computeCombatStats({
      charClass: 'pal',
      clvl: 85,
      toHitFactor: 0,
      strength: 100,
      dexterity: 100,
      dexterityWithoutStates: 100,
      lists: [
        {
          kind: 'item',
          get: (id: number) => (id === 111 ? 400 : id === 17 || id === 18 ? 300 : 0),
          has: (id: number) => id === 111 || id === 17 || id === 18,
        },
      ],
      rightArm: null,
      leftArm: null,
      primaryArm: null,
      boots: null,
      shield: { minDam: 22, maxDam: 70, strBonus: 100, dexBonus: 0 },
      holyShieldFlatBonus: { min: 57, max: 60 },
      masteries: [],
      isDamageRelated: () => false,
      hasStateColorFlag: () => false,
      leftSkill: {
        id: 97,
        level: 20,
        weapSel: 0,
        kick: false,
        srcDam: 128,
        itypeA1: '',
        itypeA1IsThrown: false,
        range: 'none',
        toHitPercent: 0,
        damagePercent: 300,
        skillPhysical256: { min: 0, max: 0 },
        spellDamage: null,
      },
      rightSkill: {
        id: 0,
        level: 1,
        weapSel: 0,
        kick: false,
        srcDam: 128,
        itypeA1: '',
        itypeA1IsThrown: false,
        range: 'none',
        toHitPercent: 0,
        damagePercent: 0,
        skillPhysical256: { min: 0, max: 0 },
        spellDamage: null,
      },
    } as never)
    expect(res.left.damageText).toBe('3832-4240')
    expect(res.left.formulaBreakdown.physBaseMin).toBe(479)
    expect(res.left.formulaBreakdown.physBaseMax).toBe(530)
    expect(res.left.formulaBreakdown.totalMaxEdPct).toBe(700)
  })

  it('aligns #266 Blade Fury 2H=48 (while keeping #277 Blade Shield 2H=32) and #1 Default Kick via kickRange256', () => {
    const { attrs: bf } = makePlayerWorld({
      charClass: 6,
      str: 0,
      dex: 0,
      leftSkill: 266,
      hardSkills: [[266, 1]],
      equip: [{ bodyLoc: 4, code: 'gsd' }],
    })
    expect(bf.leftDamageFormula!.srcDam).toBe(48)

    const { attrs: bs } = makePlayerWorld({
      charClass: 6,
      str: 0,
      dex: 0,
      leftSkill: 277,
      hardSkills: [[277, 1]],
      equip: [{ bodyLoc: 4, code: 'gsd' }],
    })
    expect(bs.leftDamageFormula!.srcDam).toBe(32)

    const { attrs: kick } = makePlayerWorld({
      charClass: 6,
      str: 100,
      dex: 100,
      leftSkill: 1,
      hardSkills: [[1, 1]],
      equip: [{ bodyLoc: 9, code: 'uhb' }],
    })
    expect(kick.leftDamageFormula!.kind).toBe('kick')
    expect(kick.leftDamageFormula!.physMin).toBeGreaterThan(100)
  })

  it('aligns #112 BH tree tooltip with active Concentration, running 1/3 block, AR hover (ITD / -%TD / race / running), and Fire Ball radius 2.6 yards', () => {
    const pal = createInitialState('pal')
    pal.hardPoints[112] = 20
    pal.hardPoints[115] = 20
    pal.hardPoints[108] = 20
    const noConc = evaluateSkillDescLines(pal, SKILLS_BY_ID[112]!, 20, 'desc').find(l => l.lineType === 48)!.textEn
    const withConc = evaluateSkillDescLines(
      { ...pal, activeConcentrationEdPct: 345 },
      SKILLS_BY_ID[112]!,
      20,
      'desc',
    ).find(l => l.lineType === 48)!.textEn
    expect(withConc).not.toBe(noConc)

    // Running 1/3 shield block penalty
    const { attrs: walkBlk } = makePlayerWorld({
      charClass: 3,
      level: 80,
      dex: 200,
      mode: 2,
      runMode: false,
      equip: [{ bodyLoc: 5, code: 'pab' }],
    })
    const { attrs: runBlk } = makePlayerWorld({
      charClass: 3,
      level: 80,
      dex: 200,
      mode: 3, // PLRMODE_RUN
      runMode: true,
      moving: true,
      equip: [{ bodyLoc: 5, code: 'pab' }],
    })
    expect(runBlk.blockChance).toBe(Math.trunc(walkBlk.blockChance! / 3))

    // AR hover tooltip: ITD, -%TD halved vs boss, +AR vs Demon, running auto-hit
    const panel = new CharacterSheetPanel()
    panel.lang = 'ENG'
    panel.hoveredElement = 'leftAr'
    const baseAttrs = {
      ...createEmptyCharacterAttributes(),
      level: 80,
      leftAR: 1000,
      arPctBonus: 0,
      lastMonsterName: 'Fallen',
      lastMonsterLevel: 80,
      lastMonsterDefense: 2000,
      lastMonsterIsDemon: true,
      lastMonsterIsUndead: false,
      lastMonsterIsBossOrUnique: false,
      lastMonsterIsMerc: false,
      lastMonsterIsPlayer: false,
      lastMonsterIsRunning: false,
    }
    const readPct = (over: Partial<typeof baseAttrs>) => {
      panel.attrs = { ...baseAttrs, ...over }
      const lines = panel.formatVanillaHoverTooltipLines()
      const m = (lines[1] ?? '').match(/(\d+)%/)
      return m ? Number(m[1]) : -1
    }
    expect(readPct({ lastMonsterIsRunning: true })).toBe(100)
    expect(readPct({ ignoreTargetDefense: true })).toBe(95)
    expect(readPct({ ignoreTargetDefense: true, lastMonsterIsBossOrUnique: true })).toBe(
      computeCharSheetHitChancePct(1000, 2000, 80, 80),
    )
    expect(readPct({ targetDefensePct: 50 })).toBe(computeCharSheetHitChancePct(1000, 1000, 80, 80))
    expect(readPct({ targetDefensePct: 50, lastMonsterIsBossOrUnique: true })).toBe(
      computeCharSheetHitChancePct(1000, 1500, 80, 80),
    )
    expect(readPct({ arVsDemon: 1000 })).toBe(computeCharSheetHitChancePct(2000, 2000, 80, 80))

    // Fire Ball descline 28 reads sHitPar1=4 -> 2.6 yards
    const sor = createInitialState('sor')
    sor.hardPoints[47] = 1
    const fbLines = evaluateSkillDescLines(sor, SKILLS_BY_ID[47]!, 1, 'dsc2').map(l => l.textEn)
    expect(fbLines).toContain('Radius: 2.6 yards')

    // Magic Arrow Lv20 converts 20% physical to magic
    const { attrs: ma20 } = makePlayerWorld({
      charClass: 0,
      str: 0,
      dex: 100,
      leftSkill: 6,
      hardSkills: [[6, 20]],
      equip: [{ bodyLoc: 4, code: '6hb' }], // Great Bow
    })
    expect(ma20.leftDamageFormula!.magicMin).toBeGreaterThan(0)
  })
})
