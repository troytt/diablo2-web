/**
 * Character-sheet attribute, defense, resistance, block, and lazy combat-stat synchronization.
 */

import {
  resolveCompositWeapon0x6FD70320,
  resolveDefaultActiveWeapon0x6FD70700,
} from '../../../common/items/active-weapon-113c.ts'
import { computeDiminishingReturns } from '../../../common/data/calc-ast.ts'
import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'
import { evaluateLevelBand } from '../../../common/skills/skill-calc-engine.ts'
import { CANONICAL_CHARSTATS } from '../../../common/units/classes.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { lookupTbl } from '../../i18n/lang.ts'
import {
  DEFAULT_LAST_MONSTER_CLASS_ID_113C,
  computeMonsterHoverCombatStats113c,
} from '../character-sheet-helpers.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import { readArmInventory113c } from '../../world/inventory.ts'
import { D2StatId } from '../../world/stat-list.ts'
import {
  computeActiveWeaponStatGainInfo,
  computeCombatStats,
  resolveWeaponBlock0x6FB6C430,
} from '../combat-stats.ts'
import type {
  CombatArmItem,
  CombatInput,
  CombatSkillInput,
  CombatStatList,
  CombatStateColorFlag,
  LayeredStatEntry113c,
} from '../combat-stats.ts'
import { nextLevelExperience, resolveClassCode } from '../hud-item-adapter.ts'
import {
  aggregateUnit,
  getIscRow,
  getItemTypeCodeById,
  itemCodeIsA,
  stateColorFlags,
  type UnitAggregate,
} from '../../world/stat-engine.ts'
import type { HudModelContext } from '../hud-model-context.ts'
import {
  ensureLazyCombatAttrs,
  flushDeferredCombatStatsForAttrs,
  lazyCombatAttrsMap,
} from './sync-shared.ts'
import type { DirtyCombatSyncState, HudCharAttrs, HudPlayerStats, HudWorldSelf } from './sync-shared.ts'
import { hashPlayerSkillsAndStates } from './sync-fast-path.ts'
import { buildCombatArm, buildCombatSkillInput } from './sync-character-sheet-b.ts'

interface CachedHardSkillLevels {
  hash: number
  skillsRef: unknown
  entriesRef: unknown
  skillsSize: number
  entriesSize: number
  readonly map: Map<number, number>
}

const hardSkillLevelsCache = new WeakMap<HudModelContext, CachedHardSkillLevels>()

function getCachedHardSkillLevels(
  model: HudModelContext,
  self: HudWorldSelf,
  statesAndSkillsHash: number,
): Map<number, number> {
  const skills = self.skills
  const entries = self.skillEntries
  const skillsSize = skills.size
  const entriesSize = entries.size
  const cached = hardSkillLevelsCache.get(model)
  if (
    cached !== undefined &&
    cached.hash === statesAndSkillsHash &&
    cached.skillsRef === skills &&
    cached.entriesRef === entries &&
    cached.skillsSize === skillsSize &&
    cached.entriesSize === entriesSize
  ) {
    return cached.map
  }
  const map = cached !== undefined ? cached.map : new Map<number, number>()
  if (map.size > 0) map.clear()
  for (const [id, lvl] of skills) {
    if (lvl > 0) map.set(id, lvl)
  }
  for (const [id, sl] of entries) {
    const b = Math.max(0, Number(sl.baseLevel ?? sl.level ?? 0))
    if (b > 0) map.set(id, b)
    else map.delete(id)
  }
  if (cached !== undefined) {
    cached.hash = statesAndSkillsHash
    cached.skillsRef = skills
    cached.entriesRef = entries
    cached.skillsSize = skillsSize
    cached.entriesSize = entriesSize
  } else {
    hardSkillLevelsCache.set(model, {
      hash: statesAndSkillsHash,
      skillsRef: skills,
      entriesRef: entries,
      skillsSize,
      entriesSize,
      map,
    })
  }
  return map
}

function isGenericAttackSkill(id: number): boolean {
  return id === 0 || id === 1 || id === 2 || id === 4 || id === 5
}

function readHardSkillLevel(self: HudWorldSelf, id: number): number {
  const entry = self.skillEntries?.get(id)
  if (entry !== undefined) {
    return Math.max(0, Number(entry.baseLevel ?? entry.level ?? 0))
  }
  return Math.max(0, Number(self.skills?.get(id) ?? 0))
}

function resolveAttrColor(
  playerAgg: UnitAggregate,
  stat: number,
  isBaseAttr: boolean,
): 'blue' | 'red' | 'white' {
  const t = playerAgg.total(stat)
  const w = isBaseAttr ? playerAgg.base(stat) : playerAgg.withoutStates(stat)
  return t > w ? 'blue' : t < w ? 'red' : 'white'
}

export function syncCharacterSheet(
  model: HudModelContext,
  hud: HudManager,
  self: HudWorldSelf,
  stats: HudPlayerStats,
  attrs: HudCharAttrs,
  containersDirty: boolean,
): DirtyCombatSyncState | null {
  attrs.name = self.name
  attrs.level = self.level
  attrs.xp = self.experience
  attrs.nextLevelXp = nextLevelExperience(self.level)

  const pred = model.predictor
  const predMoving = pred ? (typeof pred.x === 'number' ? pred.isMoving : pred.getSnapshot().moving) : false
  const predRunning = pred ? (typeof pred.x === 'number' ? pred.isRunning : pred.getSnapshot().running) : false
  const isActivelyRunning = Boolean(
    (self.moving &&
      self.mode !== 2 &&
      (self.mode === 3 ||
        (model.hudManager ? model.hudManager.isRunning : self.runMode) ||
        self.mode === 1)) ||
      (predMoving && predRunning),
  )
  const combatStatRev =
    (stats as { combatRevision?: number; revision?: number }).combatRevision ??
    (stats as { revision?: number }).revision ??
    -1
  const statesAndSkillsHash = hashPlayerSkillsAndStates(self, model.world.skillHotkeys)
  const eqW1 = hud.inventory.equipped.weapon1
  const eqW2 = hud.inventory.equipped.weapon2
  const coreCombatOrSkillsDirty =
    containersDirty ||
    model.lastCombatSyncedHudRef !== hud ||
    combatStatRev < 0 ||
    model.lastCombatSyncedStatRev !== combatStatRev ||
    model.lastCombatSyncedCharClass !== self.charClass ||
    model.lastCombatSyncedLevel !== self.level ||
    model.lastCombatSyncedMaxLife !== self.maxLife ||
    model.lastCombatSyncedMaxMana !== self.maxMana ||
    model.lastCombatSyncedMaxStamina !== self.maxStamina ||
    model.lastCombatSyncedWeaponSet !== self.weaponSet ||
    model.lastCombatSyncedLeftSkill !== self.leftSkill ||
    model.lastCombatSyncedRightSkill !== self.rightSkill ||
    model.lastCombatSyncedDifficulty !== model.world.difficulty ||
    model.lastCombatSyncedLang !== hud.charSheet.lang ||
    model.lastCombatSyncedStatesSkillsHash !== statesAndSkillsHash ||
    model.lastCombatSyncedEqW1 !== eqW1 ||
    model.lastCombatSyncedEqW2 !== eqW2 ||
    hud.hotkeys.leftSkillId !== self.leftSkill ||
    hud.hotkeys.rightSkillId !== self.rightSkill ||
    hud.skillTree.characterLevel !== self.level ||
    hud.skillTree.unspentSkillPoints !== stats.get(D2StatId.NewSkills) ||
    ((self.skillEntries.size > 0 || model.world.containers.equipment.size > 0) &&
      hud.hotkeys.availableSkills.length === 0)
  const runningOnlyChanged = !coreCombatOrSkillsDirty && model.lastCombatSyncedRunning !== isActivelyRunning
  const combatSkillsDirty = coreCombatOrSkillsDirty || (runningOnlyChanged && model.cachedStandingDefense === undefined)

  if (!combatSkillsDirty) {
    if (runningOnlyChanged && self.charClass !== null) {
      attrs.defense = isActivelyRunning ? 0 : Math.max(0, model.cachedStandingDefense ?? 0)
      if (model.cachedHasShieldBlock) {
        const rawBlock = model.cachedStandingBlockChance ?? 0
        attrs.blockChance = isActivelyRunning ? Math.trunc(rawBlock / 3) : rawBlock
      }
      model.lastCombatSyncedRunning = isActivelyRunning
    }
    if ((hud.leftPanel as string) === 'char' && model.combatStatsDeferred) {
      flushDeferredCombatStatsForAttrs(attrs)
      model.combatStatsDeferred = false
    }
    if (self.charClass !== null) {
      const hpBase = (attrs.maxHp ?? 0) > 0 ? (attrs.maxHp ?? self.maxLife) : self.maxLife
      const manaBase = (attrs.maxMana ?? -1) >= 0 ? (attrs.maxMana ?? self.maxMana) : self.maxMana
      const stamBase = (attrs.maxStamina ?? -1) >= 0 ? (attrs.maxStamina ?? self.maxStamina) : self.maxStamina
      hud.maxHp = hpBase
      hud.hp = Math.max(0, Math.min(hpBase, self.life))
      hud.maxMana = manaBase
      hud.mana = Math.max(0, Math.min(manaBase, self.mana))
      hud.maxStamina = stamBase
      hud.stamina = Math.max(0, Math.min(stamBase, self.stamina))
    }
    if (self.states.has(121)) {
      const remMs =
        model.world.getSkillCooldownRemainingMs(self.rightSkill) ||
        model.world.getSkillCooldownRemainingMs(self.leftSkill) ||
        1000
      hud.hotkeys.setGlobalSkillDelay(remMs)
    } else {
      hud.hotkeys.setGlobalSkillDelay(0)
    }
    return null
  }
  attrs.str = stats.get(D2StatId.Strength)
  attrs.baseStr = stats.getBase(D2StatId.Strength)
  attrs.dex = stats.get(D2StatId.Dexterity)
  attrs.baseDex = stats.getBase(D2StatId.Dexterity)
  attrs.vit = stats.get(D2StatId.Vitality)
  attrs.baseVit = stats.getBase(D2StatId.Vitality)
  attrs.ene = stats.get(D2StatId.Energy)
  attrs.baseEne = stats.getBase(D2StatId.Energy)
  attrs.statPoints = stats.get(D2StatId.StatPts)
  const rawBaseMaxHp = stats.getBase(D2StatId.MaxHp)
  attrs.baseMaxHp = rawBaseMaxHp > 0 ? Math.floor(rawBaseMaxHp / 256) : self.maxLife
  const rawBaseMaxMana = stats.getBase(D2StatId.MaxMana)
  attrs.baseMaxMana = rawBaseMaxMana > 0 ? Math.floor(rawBaseMaxMana / 256) : self.maxMana
  const rawBaseMaxStamina = stats.getBase(D2StatId.MaxStamina)
  attrs.baseMaxStamina = rawBaseMaxStamina > 0 ? Math.floor(rawBaseMaxStamina / 256) : self.maxStamina

  const classCode = self.charClass === null ? null : resolveClassCode(self.charClass)
  if (self.charClass !== null) {
    const selfColorFlags = stateColorFlags(self.states)
    const hardSkillLevels = getCachedHardSkillLevels(model, self, statesAndSkillsHash)
    const selfDeactivated =
      typeof model.world.getUnit === 'function' && model.world.selfId !== 0
        ? model.world.getUnit('player', model.world.selfId)?.deactivatedItemIds
        : undefined
    const playerAgg = aggregateUnit({
      kind: 'player',
      stats: self.stats,
      level: self.level > 0 ? self.level : undefined,
      activeStates: self.states,
      classId: self.charClass!,
      hardSkillLevels,
      containers: model.world.containers,
      deactivatedItemIds: selfDeactivated,
    })

    attrs.str = playerAgg.total(0)
    attrs.baseStr = playerAgg.base(0)
    attrs.dex = playerAgg.total(2)
    attrs.baseDex = playerAgg.base(2)
    attrs.vit = playerAgg.total(3)
    attrs.baseVit = playerAgg.base(3)
    attrs.ene = playerAgg.total(1)
    attrs.baseEne = playerAgg.base(1)

    const baseRawHp = playerAgg.base(7)
    attrs.baseMaxHp = baseRawHp > 0 ? Math.floor(baseRawHp / 256) : self.maxLife
    const hpBase =
      baseRawHp > 0
        ? Math.max(1, Math.floor(playerAgg.total(7) / 256))
        : self.maxLife + Math.max(0, Math.floor(playerAgg.total(7) / 256))
    attrs.maxHp = hpBase
    const baseRawMana = playerAgg.base(9)
    attrs.baseMaxMana = baseRawMana > 0 ? Math.floor(baseRawMana / 256) : self.maxMana
    const manaBase =
      baseRawMana > 0
        ? Math.max(0, Math.floor(playerAgg.total(9) / 256))
        : self.maxMana + Math.max(0, Math.floor(playerAgg.total(9) / 256))
    attrs.maxMana = manaBase
    const baseRawStamina = playerAgg.base(11)
    attrs.baseMaxStamina = baseRawStamina > 0 ? Math.floor(baseRawStamina / 256) : self.maxStamina
    const stamBase =
      baseRawStamina > 0
        ? Math.max(0, Math.floor(playerAgg.total(11) / 256))
        : self.maxStamina + Math.max(0, Math.floor(playerAgg.total(11) / 256))
    attrs.maxStamina = stamBase

    // 1.13c D2Client.dll 0x6fad7bd0 (DrawLifeGlobe -> D2Common #10913 GetMaxLifeFromUnit),
    // 0x6fad7a90 (DrawManaGlobe -> D2Common #10186 GetMaxManaFromUnit), and stamina bar
    // (D2Common #10578 GetMaxStaminaFromUnit): bottom globes and runtime vitals read the same
    // StatOpEngine unit-aggregated maximums as the Character Sheet (never unequipped base stats).
    const isDeadSelf = Boolean(model.world.isSelfDead || self.mode === 17 || self.mode === 0)
    // D2Client.dll 0x6FB6D75C: alive life [0, 1] -> 1 clamp exempts ONLY mode === 17 (PLRMODE_DEAD),
    // NOT mode === 0 (PLRMODE_DEATH animation).
    const isDeadMode17 = self.mode === 17 || Boolean(model.world.isSelfDead && self.mode !== 0)
    hud.maxHp = hpBase
    const rawCurHp = Math.max(0, Math.min(hpBase, Math.floor(self.life)))
    hud.hp = !isDeadMode17 && rawCurHp <= 1 && hpBase > 0 ? 1 : rawCurHp
    attrs.isDead = isDeadSelf
    hud.maxMana = manaBase
    hud.mana = Math.max(0, Math.min(manaBase, Math.floor(self.mana)))
    hud.maxStamina = stamBase
    hud.stamina = Math.max(0, Math.min(stamBase, Math.floor(self.stamina)))

    const getHardLvl = (id: number): number => readHardSkillLevel(self, id)

    const resolveEffectiveSkillLvl = (id: number): number => {
      if (isGenericAttackSkill(id)) return 1
      const serverBonus = Number(self.skillEntries?.get(id)?.bonus ?? 0)
      return playerAgg.effectiveSkillLevel(id, serverBonus).effective
    }

    const finalBaseDef = playerAgg.total(31) + Math.floor(attrs.dex / 4)

    let injectedSkinArmorPct = 0
    if (self.states.has(101)) {
      const list = self.stats.getStateStats(101) || []
      const lvl = list.find((s) => s.statId === 351)?.value || resolveEffectiveSkillLvl(117) || 1
      const dLvl = self.skillEntries?.get(104)?.baseLevel || 0
      injectedSkinArmorPct = 25 + 15 * (lvl - 1) + dLvl * 15
    }

    // D2Client.dll 0x6FB6D994..0x6FB6D9CD & D2Common:0x6FD82890:
    // GetEquippedShield checks either hand (bodyLoc 4 or 5) regardless of class;
    // sum stat 171 + non-item stat 16 (e.g. CoS state 153), and apply stat 182 whenever non-zero.
    const hasShield = playerAgg.equipment.some(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'armor',
    )
    if (!hasShield && self.states.has(101)) injectedSkinArmorPct = 0
    let nonItemStat16 = playerAgg.base(16)
    for (const src of playerAgg.sources) {
      if (src.kind === 'item' || src.kind === 'charm') continue
      const s16 = src.stats.get(16, 0)
      if (s16 === 0) continue
      // Guard against double-counting if CoS fallback (state 153) still emits both 16 and 171.
      if (src.kind === 'state' && src.id === 153 && src.detail === 264 && src.stats.get(171, 0) === s16) {
        continue
      }
      nonItemStat16 += s16
    }
    const totalPct = injectedSkinArmorPct + playerAgg.total(171) + nonItemStat16
    const overridePct = playerAgg.total(182)

    let finalDef = finalBaseDef + mulDiv113c(totalPct, finalBaseDef, 100)
    if (overridePct !== 0) {
      finalDef = finalDef + mulDiv113c(overridePct, finalDef, 100)
    }
    const standingDef = Math.max(0, finalDef)
    model.cachedStandingDefense = standingDef
    if (isActivelyRunning) finalDef = 0
    attrs.defense = Math.max(0, finalDef)
    // D2Client.dll 0x6FB6C520: STAT_ARMORCLASS_VS_HTH (33 / 0x21) added to defense hover hit calculation,
    // and [0x6FBA2188]/[0x6FBA218C] (both init to 0x13 fallen1) supply hover monster AR/defense/name/level.
    attrs.defenseVsHth = playerAgg.total(33)
    const trackedHoverId =
      typeof model.lastHoveredMonsterClassId === 'number'
        ? model.lastHoveredMonsterClassId
        : DEFAULT_LAST_MONSTER_CLASS_ID_113C
    const trackedDefId =
      typeof model.lastDefenseMonsterClassId === 'number'
        ? model.lastDefenseMonsterClassId
        : DEFAULT_LAST_MONSTER_CLASS_ID_113C
    const monStatsOpts = {
      expansion: model.world.expansion !== false,
      ladder: Boolean(model.world.ladder),
      gameType: model.world.gameType,
    }
    const hoverMonStats = computeMonsterHoverCombatStats113c(trackedHoverId, model.world.difficulty, monStatsOpts)
    const defMonStats = computeMonsterHoverCombatStats113c(trackedDefId, model.world.difficulty, monStatsOpts)
    const sheetLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
    attrs.difficulty = model.world.difficulty
    attrs.expansion = model.world.expansion !== false
    attrs.ladder = Boolean(model.world.ladder)
    attrs.gameType = model.world.gameType
    const prevHoverId = attrs.lastMonsterClassId
    attrs.lastMonsterClassId = trackedHoverId
    attrs.lastDefenseMonsterClassId = trackedDefId
    if (hoverMonStats) {
      attrs.lastMonsterName = lookupTbl(hoverMonStats.nameKey, sheetLang) ?? ''
      attrs.lastMonsterLevel = hoverMonStats.level
      attrs.lastMonsterDefense = hoverMonStats.defense
    }
    const hoverMonRow = MONSTATS_113C_ROWS[trackedHoverId]
    if (hoverMonRow) {
      const hoverChanged = prevHoverId !== trackedHoverId
      if (hoverChanged || attrs.lastMonsterIsDemon === undefined) {
        attrs.lastMonsterIsDemon = Boolean(hoverMonRow.isDemon)
      }
      if (hoverChanged || attrs.lastMonsterIsUndead === undefined) {
        attrs.lastMonsterIsUndead = Boolean(hoverMonRow.isLUndead || hoverMonRow.isHUndead)
      }
      if (hoverChanged || attrs.lastMonsterIsBossOrUnique === undefined) {
        attrs.lastMonsterIsBossOrUnique = Boolean(hoverMonRow.boss || hoverMonRow.primeevil)
      }
      if (hoverChanged) {
        attrs.lastMonsterIsMerc = false
        attrs.lastMonsterIsPlayer = false
        attrs.lastMonsterIsRunning = false
      }
    }
    if (defMonStats) {
      attrs.lastDefenseMonsterName = lookupTbl(defMonStats.nameKey, sheetLang) ?? ''
      attrs.lastDefenseMonsterLevel = defMonStats.level
      attrs.lastMonsterAttackRating = defMonStats.attackRating
    }

    const isDefBlue = selfColorFlags.has('armblue') || (hasShield && self.states.has(101))
    attrs.defenseColor = selfColorFlags.has('armred') ? 'red' : isDefBlue ? 'blue' : 'white'
    attrs.baseDefense = playerAgg.withoutStates(31) + Math.floor((attrs.baseDex ?? 0) / 4)

    // D2Client.dll 0x6FB6D8F5..0x6FB6D919: Classic (`!isExpansion`) applies -20 (NM) / -50 (Hell);
    // Expansion applies -40 (NM) / -100 (Hell).
    const isExpansion = model.world.expansion !== false
    const diffPenalty =
      model.world.difficulty === 2
        ? isExpansion
          ? -100
          : -50
        : model.world.difficulty === 1
          ? isExpansion
            ? -40
            : -20
          : 0
    attrs.maxFireRes = Math.min(95, 75 + playerAgg.total(40))
    attrs.maxLightRes = Math.min(95, 75 + playerAgg.total(42))
    attrs.maxColdRes = Math.min(95, 75 + playerAgg.total(44))
    attrs.maxPoisonRes = Math.min(95, 75 + playerAgg.total(46))

    attrs.fireRes = Math.max(-100, Math.min(playerAgg.total(39) + diffPenalty, attrs.maxFireRes))
    attrs.coldRes = Math.max(-100, Math.min(playerAgg.total(43) + diffPenalty, attrs.maxColdRes))
    attrs.lightRes = Math.max(-100, Math.min(playerAgg.total(41) + diffPenalty, attrs.maxLightRes))
    attrs.poisRes = Math.max(-100, Math.min(playerAgg.total(45) + diffPenalty, attrs.maxPoisonRes))
    attrs.uncappedFireRes = playerAgg.total(39) + diffPenalty
    attrs.uncappedColdRes = playerAgg.total(43) + diffPenalty
    attrs.uncappedLightRes = playerAgg.total(41) + diffPenalty
    attrs.uncappedPoisonRes = playerAgg.total(45) + diffPenalty
    attrs.poisonLengthPct = Math.min(200, Math.max(25, 100 - diffPenalty - playerAgg.total(110)))
    attrs.curseRes = playerAgg.total(109)
    attrs.curseLengthPct = Math.max(25, 100 - playerAgg.total(109))
    attrs.baseFireRes = playerAgg.withoutStates(39) + diffPenalty
    attrs.baseColdRes = playerAgg.withoutStates(43) + diffPenalty
    attrs.baseLightRes = playerAgg.withoutStates(41) + diffPenalty
    attrs.basePoisonRes = playerAgg.withoutStates(45) + diffPenalty

    attrs.fireResColor = selfColorFlags.has('rfred') ? 'red' : selfColorFlags.has('rfblue') ? 'blue' : undefined
    attrs.coldResColor = selfColorFlags.has('rcred') ? 'red' : selfColorFlags.has('rcblue') ? 'blue' : undefined
    attrs.lightResColor = selfColorFlags.has('rlred') ? 'red' : selfColorFlags.has('rlblue') ? 'blue' : undefined
    attrs.poisResColor = selfColorFlags.has('rpred') ? 'red' : selfColorFlags.has('rpblue') ? 'blue' : undefined
    attrs.strColor = resolveAttrColor(playerAgg, 0, true)
    attrs.dexColor = resolveAttrColor(playerAgg, 2, true)
    attrs.vitColor = resolveAttrColor(playerAgg, 3, true)
    attrs.eneColor = resolveAttrColor(playerAgg, 1, true)
    attrs.maxHpColor = resolveAttrColor(playerAgg, 7, true)
    attrs.maxManaColor = resolveAttrColor(playerAgg, 9, true)
    attrs.maxStaminaColor = resolveAttrColor(playerAgg, 11, true)

    const buildArm = (loc: number): CombatArmItem | null => buildCombatArm(playerAgg, loc)
    const buildSkill = (skillId: number): CombatSkillInput =>
      buildCombatSkillInput(
        self,
        playerAgg,
        hardSkillLevels,
        getHardLvl,
        isGenericAttackSkill,
        resolveEffectiveSkillLvl,
        buildArm,
        skillId,
      )

    const masteryDefs: ReadonlyArray<{
      readonly skillId: number
      readonly itemType: string
      readonly arStatId: 342 | 345
      readonly dmgStatId: 343 | 346
      readonly critStatId?: 344 | 347
      readonly arBase: number
      readonly arPerLvl: number
      readonly dmgBase: number
      readonly dmgPerLvl: number
      readonly critMin?: number
      readonly critMax?: number
    }> = [
      { skillId: 127, itemType: 'swor', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 128, itemType: 'axe', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 129, itemType: 'blun', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 134, itemType: 'pole', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 135, itemType: 'thro', arStatId: 345, dmgStatId: 346, critStatId: 347, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 136, itemType: 'spea', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5, critMin: 0, critMax: 35 },
      { skillId: 252, itemType: 'h2h', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 10, dmgBase: 35, dmgPerLvl: 4, critMin: 0, critMax: 25 },
      { skillId: 252, itemType: 'h2h2', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 10, dmgBase: 35, dmgPerLvl: 4, critMin: 0, critMax: 25 },
    ]
    const masteries: Array<{ statId: 342 | 343 | 344 | 345 | 346 | 347; itemType: string; value: number }> = []
    for (const m of masteryDefs) {
      const mLvl = resolveEffectiveSkillLvl(m.skillId)
      if (mLvl <= 0) continue
      masteries.push({
        statId: m.arStatId,
        itemType: m.itemType,
        value: m.arBase + m.arPerLvl * (mLvl - 1),
      })
      masteries.push({
        statId: m.dmgStatId,
        itemType: m.itemType,
        value: m.dmgBase + m.dmgPerLvl * (mLvl - 1),
      })
      if (m.critStatId !== undefined && m.critMax !== undefined) {
        const cMin = m.critMin ?? 0
        const cVal = computeDiminishingReturns(cMin, m.critMax, mLvl)
        masteries.push({
          statId: m.critStatId,
          itemType: m.itemType,
          value: cVal,
        })
      }
    }

    const bootsEq = playerAgg.equipment.find((x) => x.bodyLoc === 9 && x.baseTable === 'armor')
    const boots = bootsEq
      ? {
          minDam: Number(bootsEq.row.text('mindam')) || 0,
          maxDam: Number(bootsEq.row.text('maxdam')) || 0,
          strBonus: Number(bootsEq.row.text('StrBonus')) || 120,
          dexBonus: Number(bootsEq.row.text('DexBonus')) || 0,
        }
      : null

    const combatLists: CombatStatList[] = playerAgg.sources
      .filter((s) => !(s.kind === 'item' && (s.detail === 4 || s.detail === 5)))
      .map((s) => {
        const cKind: CombatStatList['kind'] =
          s.kind === 'charm' ? 'item' : s.kind === 'passive' ? 'other' : s.kind
        return {
          kind: cKind,
          // `buildEquipmentItem` (`s.kind === 'item'`) expands `opStats` (baking stat 218 into 22/24/160);
          // `charmFlatList` (`s.kind === 'charm'`) leaves only raw `local.entries()`, so only `'item'` is pre-baked.
          isFullStats: s.kind === 'item',
          get: (st: number) => s.stats.get(st),
          has: (st: number) => s.stats.has(st),
          entries: (st: number) =>
            s.stats
              .entries()
              .filter((e) => e.statId === st)
              .map((e) => ({ layer: e.param ?? 0, value: e.value })),
        }
      })

    const smiteShieldEq = playerAgg.equipment.find(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'armor',
    )
    const shield = smiteShieldEq
      ? {
          minDam: Number(smiteShieldEq.row.text('mindam')) || 0,
          maxDam: Number(smiteShieldEq.row.text('maxdam')) || 0,
          // Blank StrBonus in Armor.txt (e.g. Necromancer heads) is 0, NEVER 100 (`0x6FAE05D0`).
          strBonus:
            smiteShieldEq.row.text('StrBonus').trim() !== ''
              ? Number(smiteShieldEq.row.text('StrBonus')) || 0
              : 0,
          dexBonus: Number(smiteShieldEq.row.text('DexBonus')) || 0,
        }
      : null
    let holyShieldFlatBonus: { readonly min: number; readonly max: number } | null = null
    if (self.states.has(101)) {
      const list101 = self.stats.getStateStats(101) || []
      const hsLvl = Math.max(
        1,
        list101.find((s) => s.statId === 351)?.value || resolveEffectiveSkillLvl(117) || 1,
      )
      // Skills.txt #117 Holy Shield: MinDam=3, MaxDam=6, MinLevDam=[2,3,4,4,4], MaxLevDam=[2,3,4,4,4]
      holyShieldFlatBonus = {
        min: evaluateLevelBand(3, [2, 3, 4, 4, 4], hsLvl),
        max: evaluateLevelBand(6, [2, 3, 4, 4, 4], hsLvl),
      }
    }

    const builtRightArm = buildArm(4)
    const builtLeftArm = buildArm(5)
    const armInv = readArmInventory113c(model.world.containers.equipmentBySlot)
    const activePrimaryItem =
      resolveCompositWeapon0x6FD70320(armInv) ?? resolveDefaultActiveWeapon0x6FD70700(armInv)
    const primaryArmSide: 'right' | 'left' | null =
      activePrimaryItem && builtLeftArm?.weapon && armInv.leftArm?.id === activePrimaryItem.id
        ? 'left'
        : activePrimaryItem && builtRightArm?.weapon && armInv.rightArm?.id === activePrimaryItem.id
          ? 'right'
          : builtRightArm?.weapon
            ? 'right'
            : builtLeftArm?.weapon
              ? 'left'
              : null

    const cInput: CombatInput = {
      charClass: resolveClassCode(self.charClass),
      clvl: playerAgg.level,
      toHitFactor: CANONICAL_CHARSTATS[resolveClassCode(self.charClass)]?.toHitFactor ?? 0,
      strength: playerAgg.total(0),
      dexterity: playerAgg.total(2),
      dexterityWithoutStates: playerAgg.withoutStates(2),
      lists: combatLists,
      rightArm: builtRightArm,
      leftArm: builtLeftArm,
      primaryArm: primaryArmSide,
      boots,
      shield,
      holyShieldFlatBonus,
      masteries,
      isDamageRelated: (statId: number) => {
        try {
          return getIscRow(statId).damageRelated
        } catch {
          return statId >= 17 && statId <= 24
        }
      },
      hasStateColorFlag: (flag: CombatStateColorFlag) => selfColorFlags.has(flag),
      hasState: (stateId: number) => self.states.has(stateId),
      leftSkill: buildSkill(self.leftSkill),
      rightSkill: buildSkill(self.rightSkill),
    }

    const applyDeferredCombatStats = (): void => {
      const cStats = computeCombatStats(cInput)
      const statGainInfo = computeActiveWeaponStatGainInfo(cInput)

      attrs.weaponStrBonus = statGainInfo.strBonus
      attrs.weaponDexBonus = statGainInfo.dexBonus
      attrs.weaponPhysBaseMin = statGainInfo.basePhysMin
      attrs.weaponPhysBaseMax = statGainInfo.basePhysMax
      attrs.weaponIsRanged = statGainInfo.isRanged
      attrs.arPctBonus = statGainInfo.arPctBonus

      attrs.leftSkillDmg = cStats.left.damageText
      attrs.leftSkillDmgColor = cStats.left.damageColor
      attrs.leftSkillDmgTop = cStats.left.damageTopText
      attrs.leftSkillDmgBottom = cStats.left.damageBottomText
      attrs.leftSkillDmgTopColor = cStats.left.damageTopColor
      attrs.leftSkillDmgBottomColor = cStats.left.damageBottomColor
      attrs.leftDamageFormula = cStats.left.formulaBreakdown
      attrs.leftAR = cStats.left.attackRating
      attrs.leftARColor = cStats.left.attackRatingColor
      attrs.leftARTop = cStats.left.attackRatingTop
      attrs.leftARBottom = cStats.left.attackRatingBottom

      attrs.rightSkillDmg = cStats.right.damageText
      attrs.rightSkillDmgColor = cStats.right.damageColor
      attrs.rightSkillDmgTop = cStats.right.damageTopText
      attrs.rightSkillDmgBottom = cStats.right.damageBottomText
      attrs.rightSkillDmgTopColor = cStats.right.damageTopColor
      attrs.rightSkillDmgBottomColor = cStats.right.damageBottomColor
      attrs.rightDamageFormula = cStats.right.formulaBreakdown
      attrs.rightAR = cStats.right.attackRating
      attrs.rightARColor = cStats.right.attackRatingColor
      attrs.rightARTop = cStats.right.attackRatingTop
      attrs.rightARBottom = cStats.right.attackRatingBottom

      attrs.attackRating = cStats?.left?.attackRating ?? 0
      attrs.leftAttackRating = cStats?.left?.attackRating ?? 0
      attrs.baseAttackRating = cStats?.left?.baseAttackRating ?? 0
      attrs.rightAttackRating = cStats?.right?.attackRating ?? 0
      attrs.baseRightAttackRating = cStats?.right?.baseAttackRating ?? 0
      model.combatStatsDeferred = false
    }
    const lazyAttrsState = ensureLazyCombatAttrs(attrs)
    attrs.leftSkillId = self.leftSkill
    attrs.rightSkillId = self.rightSkill
    if ((hud.leftPanel as string) === 'char') {
      lazyAttrsState.flush = null
      applyDeferredCombatStats()
    } else {
      lazyAttrsState.flush = applyDeferredCombatStats
      model.combatStatsDeferred = true
    }

    // 1.13c Block Chance (`D2Common.dll #10212` `UNITS_GetBlockRate` @ `0x6FD87BE0` & `0x6FB6C430` Weapon Block `#263`)
    const shieldEq = playerAgg.equipment.find(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'armor',
    )
    if (shieldEq) {
      const classBlockFactor = CANONICAL_CHARSTATS[resolveClassCode(self.charClass)].blockFactor
      const armorBlock = Number(shieldEq.row.text('block')) || 0
      let holyShieldBlock = 0
      if (self.states.has(101) && !self.stats.getStateStats(101)?.some((s) => s.statId === 20)) {
        const hsLvl = Math.max(
          1,
          self.stats.getStateStats(101)?.find((s) => s.statId === 351)?.value ||
            resolveEffectiveSkillLvl(117) ||
            1,
        )
        holyShieldBlock = computeDiminishingReturns(10, 40, hsLvl)
      }
      const totalShieldBlock = armorBlock + classBlockFactor + playerAgg.total(20) + holyShieldBlock
      const clvl = Math.max(1, playerAgg.level || 1)
      attrs.shieldBaseBlock = totalShieldBlock
      const rawBlock =
        model.world.expansion === false
          ? Math.min(75, Math.max(0, totalShieldBlock))
          : Math.min(
              75,
              Math.max(0, Math.floor((totalShieldBlock * Math.max(0, attrs.dex - 15)) / (clvl * 2))),
            )
      model.cachedHasShieldBlock = true
      model.cachedStandingBlockChance = rawBlock
      // True server running 1/3 block penalty (`D2Game.dll 0x6FCFB790`).
      attrs.blockChance = isActivelyRunning ? Math.trunc(rawBlock / 3) : rawBlock
    } else {
      model.cachedHasShieldBlock = false
      model.cachedStandingBlockChance = 0
      attrs.shieldBaseBlock = 0
      const rWep = cInput.rightArm
      const lWep = cInput.leftArm
      const isDualClaw =
        Boolean(rWep && (rWep.isType('h2h') || rWep.isType('h2h2'))) &&
        Boolean(lWep && (lWep.isType('h2h') || lWep.isType('h2h2')))
      // D2Client.dll 0x6FB6C430: copies up to 32 layered `(layer = itemTypeId, value)` entries of stat 348
      // (`passive_weaponblock`) via `D2Common.#10702`, checking `ITEMS_CheckItemTypeId` against bodyLoc 4 & 5
      // and taking MAX across matching layers (overwriting on `layer <= 0`, never adding stat 20 `toBlock`).
      const wbEntries: LayeredStatEntry113c[] = []
      if (isDualClaw) {
        for (const e of self.stats.entries()) {
          if (e.statId === 348 && e.value !== 0) {
            wbEntries.push({ layer: e.param ?? 0, value: e.value })
          }
        }
        for (const src of playerAgg.sources) {
          for (const e of src.stats.entries()) {
            if (e.statId === 348 && e.value !== 0) {
              wbEntries.push({ layer: e.param ?? 0, value: e.value })
            }
          }
        }
      }
      const wbStat = isDualClaw
        ? resolveWeaponBlock0x6FB6C430(wbEntries, rWep, lWep, getItemTypeCodeById)
        : 0
      // 1.13c D2Client.dll 0x6FB6C430 / D2Common SKILLS_RefreshSkill: generic +All/+Class/+Tab/Battle Command
      // never grant an unlearned skill; only fall back to effective skill level when no stat 348 entries were
      // present and skill #263 is actually possessed (hard points > 0, +Weapon Block staffmod stat 107, or oskill stat 97).
      const hasWbSkill =
        getHardLvl(263) > 0 || playerAgg.total(107, 263) > 0 || playerAgg.total(97, 263) > 0
      const wbLvl =
        isDualClaw && wbEntries.length === 0 && hasWbSkill ? resolveEffectiveSkillLvl(263) : 0
      const wbPct =
        wbStat > 0
          ? Math.min(75, wbStat)
          : wbLvl > 0
            ? Math.min(75, computeDiminishingReturns(20, 65, wbLvl))
            : 0
      if (wbPct > 0) {
        attrs.weaponBlockChance = wbPct
        attrs.blockChance = wbPct
      } else {
        attrs.weaponBlockChance = 0
        attrs.blockChance = 0
      }
    }

    // Advanced Character Stats (`hud-enhancements` / `StatsDisplay::Draw`)
    attrs.fireAbsorbFlat = playerAgg.total(143)
    attrs.fireAbsorbPct = playerAgg.total(142)
    attrs.coldAbsorbFlat = playerAgg.total(149)
    attrs.coldAbsorbPct = playerAgg.total(148)
    attrs.lightAbsorbFlat = playerAgg.total(145)
    attrs.lightAbsorbPct = playerAgg.total(144)
    attrs.magicAbsorbFlat = playerAgg.total(147)
    attrs.magicAbsorbPct = playerAgg.total(146)

    attrs.drFlat = playerAgg.total(34)
    attrs.drPct = playerAgg.total(36)
    attrs.mdrFlat = playerAgg.total(35)
    attrs.mdrPct = playerAgg.total(37)
    attrs.atdPhys = playerAgg.total(78)
    attrs.atdLight = playerAgg.total(128)

    attrs.fireMasteryPct = playerAgg.total(329)
    attrs.coldMasteryPct = playerAgg.total(331)
    attrs.lightMasteryPct = playerAgg.total(330)
    attrs.poisonMasteryPct = playerAgg.total(332)
    attrs.magicMasteryPct = playerAgg.total(357)
    attrs.firePiercePct = playerAgg.total(333)
    attrs.coldPiercePct = playerAgg.total(335)
    attrs.lightPiercePct = playerAgg.total(334)
    attrs.poisonPiercePct = playerAgg.total(336)
    attrs.magicPiercePct = playerAgg.total(358)

    const toHitFactor = CANONICAL_CHARSTATS[resolveClassCode(self.charClass)]?.toHitFactor ?? 0
    attrs.baseArDex = Math.max(0, (attrs.dex - 7) * 5 + toHitFactor)
    attrs.baseArEquip = playerAgg.total(19)
    attrs.baseDefDex = Math.floor(attrs.dex / 4)
    attrs.baseDefEquip = playerAgg.total(31)
    attrs.baseDmg1hMin = playerAgg.total(21)
    attrs.baseDmg1hMax = playerAgg.total(22)
    attrs.baseDmg2hMin = playerAgg.total(23)
    attrs.baseDmg2hMax = playerAgg.total(24)

    attrs.fcr = playerAgg.total(105)
    attrs.fbr = playerAgg.total(102)
    attrs.holyShieldActive = self.states.has(101)
    attrs.fhr = playerAgg.total(99)
    attrs.frw = playerAgg.total(96)
    attrs.arPct = playerAgg.total(119)
    attrs.ias = playerAgg.total(93)
    attrs.ignoreTargetDefense = playerAgg.total(115) > 0
    attrs.targetDefensePct = playerAgg.total(116)
    attrs.arVsDemon = playerAgg.total(123)
    attrs.arVsUndead = playerAgg.total(124)

    const primaryLoc = primaryArmSide === 'left' ? 5 : 4
    const secondaryLoc = primaryLoc === 4 ? 5 : 4
    const activeWeaponEq =
      playerAgg.equipment.find((x) => x.bodyLoc === primaryLoc && x.baseTable === 'weapons') ??
      playerAgg.equipment.find((x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'weapons')
    const secondaryWeaponEq = playerAgg.equipment.find(
      (x) => x.bodyLoc === secondaryLoc && x.baseTable === 'weapons',
    )
    const primaryWsm = activeWeaponEq ? Number(activeWeaponEq.row.text('speed')) || 0 : 0
    const secondaryWsm = secondaryWeaponEq ? Number(secondaryWeaponEq.row.text('speed')) || 0 : 0
    const canDualWieldClass = self.charClass === 4 || self.charClass === 6
    const isDualWieldWeapons = Boolean(canDualWieldClass && activeWeaponEq && secondaryWeaponEq)
    attrs.primaryWeaponWsm = primaryWsm
    attrs.primaryWeaponIas = activeWeaponEq
      ? activeWeaponEq.localStats.reduce((sum, st) => (st.statId === 93 ? sum + st.value : sum), 0)
      : 0
    attrs.weaponWsm = isDualWieldWeapons ? Math.trunc((primaryWsm + secondaryWsm) / 2) : primaryWsm
    const rawWclass = activeWeaponEq ? (activeWeaponEq.row.text('wclass') || '').trim().toLowerCase() : ''
    const twoHandWclass = activeWeaponEq ? (activeWeaponEq.row.text('2handedwclass') || '').trim().toLowerCase() : ''
    const is2HWeapon = activeWeaponEq ? activeWeaponEq.row.text('2handed') === '1' : false
    const is1or2HWeapon = activeWeaponEq ? activeWeaponEq.row.text('1or2handed') === '1' : false
    const hasOtherHandItem = Boolean(
      activeWeaponEq && playerAgg.equipment.some((x) => x.bodyLoc === secondaryLoc),
    )
    const activeAnimWclass =
      is2HWeapon && !(is1or2HWeapon && hasOtherHandItem) ? (twoHandWclass || rawWclass) : rawWclass
    attrs.weaponBaseWclass = rawWclass || 'hth'
    attrs.weaponClass = activeAnimWclass
    attrs.isOneHandSwinging = activeAnimWclass === '1hs'
    attrs.isSpearOrStaff = activeAnimWclass === 'stf' || activeAnimWclass === '2ht'
    attrs.werewolfState = self.states.has(139)
    attrs.werebearState = self.states.has(140)
    // States.txt 176 `monsterset` (Vampire morph); 65 is the Amazon `dodge` passive state.
    attrs.vampireState = self.states.has(176)
    attrs.skillEias = playerAgg.total(68)

    attrs.crushingBlow = playerAgg.total(136)
    attrs.openWounds = playerAgg.total(135)
    attrs.openWoundsFlat = 0
    attrs.deadlyStrike = playerAgg.total(141)

    const statCs = playerAgg.total(337)
    const csLvl = statCs === 0 ? resolveEffectiveSkillLvl(9) : 0
    const amaCrit =
      statCs !== 0 ? statCs : csLvl > 0 ? computeDiminishingReturns(5, 80, csLvl) : 0
    let masteryCrit = 0
    if (activeWeaponEq) {
      for (const m of masteries) {
        if ((m.statId === 344 || m.statId === 347) && itemCodeIsA(activeWeaponEq.item.code, m.itemType)) {
          masteryCrit = Math.max(masteryCrit, m.value)
        }
      }
    }
    attrs.criticalStrike = amaCrit + Math.trunc(((100 - amaCrit) * masteryCrit) / 100)

    attrs.lifeLeech = playerAgg.total(60)
    attrs.manaLeech = playerAgg.total(62)
    // Pierce is Skills.txt #33 (stat 166 skill_pierce, dm12 10..100); stat 156 is item_pierce.
    const statPierce = playerAgg.total(166)
    const pierceLvl = statPierce === 0 ? resolveEffectiveSkillLvl(33) : 0
    const amaPierce = statPierce !== 0 ? statPierce : pierceLvl > 0 ? computeDiminishingReturns(10, 100, pierceLvl) : 0
    attrs.projectilePierce = playerAgg.total(156) + amaPierce
    attrs.lifeAfterKill = playerAgg.total(86)
    attrs.manaAfterKill = playerAgg.total(138)

    attrs.addedPhysDmg = playerAgg.total(111)
    attrs.addedMagicMin = playerAgg.total(52)
    attrs.addedMagicMax = playerAgg.total(53)
    attrs.addedFireMin = playerAgg.total(48)
    attrs.addedFireMax = playerAgg.total(49)
    attrs.addedColdMin = playerAgg.total(54)
    attrs.addedColdMax = playerAgg.total(55)
    attrs.addedLightMin = playerAgg.total(50)
    attrs.addedLightMax = playerAgg.total(51)
    const poisMastery = playerAgg.total(332)
    const rawPoisMinRate = playerAgg.total(57)
    const rawPoisMaxRate = playerAgg.total(58)
    const poisMinRate = Math.max(0, rawPoisMinRate + mulDiv113c(poisMastery, rawPoisMinRate, 100))
    const poisMaxRate = Math.max(0, rawPoisMaxRate + mulDiv113c(poisMastery, rawPoisMaxRate, 100))
    const overridePoisFrames = playerAgg.total(101)
    const poisLenFrames = playerAgg.total(59)
    const poisCount = Math.max(1, playerAgg.total(326))
    const avgPoisFrames =
      overridePoisFrames > 0
        ? overridePoisFrames
        : poisLenFrames > 0
          ? Math.trunc(poisLenFrames / poisCount)
          : 0
    attrs.addedPoisonMin = avgPoisFrames > 0 ? Math.floor((poisMinRate * avgPoisFrames) / 256) : 0
    attrs.addedPoisonMax = avgPoisFrames > 0 ? Math.floor((poisMaxRate * avgPoisFrames) / 256) : 0
    attrs.addedPoisonSec = avgPoisFrames > 0 ? Number((avgPoisFrames / 25).toFixed(1)) : 0

    attrs.magicFind = playerAgg.total(80)
    attrs.goldFind = playerAgg.total(79)
    attrs.stashGold = stats.get(D2StatId.GoldBank)

    hud.skillTree.equipElemMasteryPct = {
      fire: playerAgg.total(329) - playerAgg.flatSum(329, 0, ['passive']),
      ltng: playerAgg.total(330) - playerAgg.flatSum(330, 0, ['passive']),
      cold: playerAgg.total(331) - playerAgg.flatSum(331, 0, ['passive']),
      pois: playerAgg.total(332) - playerAgg.flatSum(332, 0, ['passive']),
      mag: playerAgg.total(357) - playerAgg.flatSum(357, 0, ['passive']),
    }
    let treeConcEdPct = 0
    if (self.states.has(42)) {
      const list42 = self.stats.getStateStats(42) || []
      const state42Ed = list42.find((s) => s.statId === 25)?.value
      if (typeof state42Ed === 'number' && state42Ed > 0) {
        treeConcEdPct = state42Ed
      } else {
        const concLvl = resolveEffectiveSkillLvl(113) || 1
        treeConcEdPct = 60 + 15 * (concLvl - 1)
      }
    }
    hud.skillTree.activeConcentrationEdPct = treeConcEdPct
  } else {
    const lazyAttrsState = lazyCombatAttrsMap.get(attrs)
    if (lazyAttrsState !== undefined) lazyAttrsState.flush = null
    model.combatStatsDeferred = false
    hud.skillTree.equipElemMasteryPct = {}
    hud.skillTree.activeConcentrationEdPct = 0
    attrs.weaponStrBonus = 100
    attrs.weaponDexBonus = 0
    attrs.weaponPhysBaseMin = 1
    attrs.weaponPhysBaseMax = 2
    attrs.weaponIsRanged = false
    attrs.arPctBonus = 0
    attrs.defense = 0
    attrs.baseDefense = 0
    attrs.attackRating = 0
    attrs.baseAttackRating = 0
    attrs.rightAttackRating = 0
    attrs.baseRightAttackRating = 0
    attrs.fireRes = 0
    attrs.coldRes = 0
    attrs.lightRes = 0
    attrs.poisRes = 0
    attrs.maxFireRes = Math.min(95, 75 + stats.get(40))
    attrs.maxLightRes = Math.min(95, 75 + stats.get(42))
    attrs.maxColdRes = Math.min(95, 75 + stats.get(44))
    attrs.maxPoisonRes = Math.min(95, 75 + stats.get(46))
  }
  return {
    classCode,
    combatStatRev,
    statesAndSkillsHash,
    isActivelyRunning,
  }
}
