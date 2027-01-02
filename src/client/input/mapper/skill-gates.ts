/** Skill, mana, town, weapon, object, modal, and unit-targeting gates for `CommandMapper`. */

import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { getMonsterPathRecord, MONSTATS2FLAG_REVIVE } from '../../../common/path/units.ts'
import { calculateManaCost } from '../../../common/skills/skill-calc-engine.ts'
import { canUseSkillInMorphState, isAuraSkill, isPassiveSkill } from '../../../common/skills/skills-meta.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { getMonsterKindByHcIdx, MONSTATS_113C_ROWS } from '../../../common/units/monsters-data.ts'
import { getTownNpcDescriptorByHcIdx, isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import { PET_TYPE_UNSUMMON_IDX_113C } from '../../../common/units/pet-type-table.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { PLAYER_SOUND_TABLE_0x6FBA7694 } from '../../audio/d2gs-play-sound-113c.ts'
import { matchesKeyBinding } from '../../settings/client-settings.ts'
import { type ControlActionId, SAY_MESSAGE_PHRASE_113C } from '../../settings/key-bindings.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import { type ClientUnit, isUnitTargetableCleared113c } from '../../world/client-unit.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import { resolveClientWeaponGateRejectHint113c } from '../../world/quest-item-difficulty-qol.ts'
import { isValidIronGolemItem0x6FB782A0 } from '../../world/skill-targeting-113c.ts'
import { hasUdeadState113c } from '../../world/world-skill-missiles.ts'
import {
  busyGate113c,
  getSkillFailSpeechEventCode113c,
  TARGET_ALLY_SKILL_IDS_113C,
  TARGET_CORPSE_SKILL_IDS_113C,
  TARGET_PET_SKILL_IDS_113C,
} from '../click-rules-113c.ts'
import type { CommandMapperContext } from './mapper-context.ts'
import { CORPSE_TARGET_SKILL_IDS, isPlayerSummonClassId } from './mapper-shared.ts'

export function isTownArea(ctx: CommandMapperContext, world: ClientWorld = ctx.world): boolean {
  return isTownLevel(world.areaId)
}

export function isSkillSelectable113c(ctx: CommandMapperContext, skillId: number, itemId = 0xffffffff): boolean {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
    return false
  }
  if (skillId === 0) return true
  const self = ctx.world?.self
  const available = (ctx.hudModel?.hudManager?.hotkeys ?? ctx.hudManager?.hotkeys)?.availableSkills
  if (available && available.length > 0) {
    const match = available.find(
      (s) =>
        s.skillId === skillId &&
        (s.charges !== undefined ? s.charges > 0 : (s.level ?? 0) > 0),
    )
    if (match) return true
    if (
      self?.skillEntries?.has(skillId) ||
      self?.skillCharges?.has(skillId) ||
      self?.skillQuantities?.has(skillId)
    ) {
      return false
    }
  }
  if (self?.skillCharges?.has(skillId) || self?.skillQuantities?.has(skillId)) {
    const ch = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
    if (ch > 0) return true
    const entry = self?.skillEntries?.get(skillId)
    const eff = entry ? (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0) : 0
    if (eff <= 0) return false
  }
  if (self?.skillEntries?.has(skillId)) {
    const entry = self.skillEntries.get(skillId)!
    const eff = (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)
    const charges = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
    if (eff <= 0 && charges <= 0 && (itemId === undefined || itemId === 0xffffffff)) {
      return false
    }
  }
  return true
}

export function isSkillWeaponUsable(ctx: CommandMapperContext, skillId: number, world: ClientWorld = ctx.world): boolean {
  if (!canUseSkillInMorphState(skillId, world.self?.states)) {
    return false
  }
  const hotkeys = (ctx.hudModel?.hudManager?.hotkeys ?? ctx.hudManager?.hotkeys) as
    | { isSkillWeaponUsable?: (id: number) => boolean }
    | undefined
  if (typeof hotkeys?.isSkillWeaponUsable === 'function') {
    return hotkeys.isSkillWeaponUsable(skillId)
  }
  return true
}

/**
 * 1.13c `D2Common.#10787` (`0x6fda2340`, `SKILLS_CheckSkill`) -> `0x6fda0af0` (`SKILLS_CheckSkillMana`)
 * & `0x6fd9fdc0` (`wStartMana` check):
 * Returns `false` when the player's current mana is constrained and lower than `skillId`'s mana cost.
 */
export function hasEnoughManaForSkill(ctx: CommandMapperContext, skillId: number, world: ClientWorld = ctx.world, ownerItemId?: number): boolean {
  if (skillId <= 0 || isPassiveSkill(skillId) || isAuraSkill(skillId)) {
    return true
  }
  if (skillId === 217 || skillId === 218 || skillId === 219 || skillId === 220) {
    return true
  }
  const self = world?.self as
    | {
        readonly mana?: number
        readonly maxMana?: number
        readonly hasManaState?: boolean
        readonly states?: ReadonlySet<number>
        readonly skills?: ReadonlyMap<number, number>
        readonly skillEntries?: ReadonlyMap<
          number,
          { readonly level?: number; readonly baseLevel?: number; readonly bonus?: number }
        >
        readonly skillCharges?: ReadonlyMap<number, number>
        readonly skillQuantities?: ReadonlyMap<number, number>
        readonly castState?: { readonly skillId?: number } | undefined
      }
    | undefined
  const hotkeys = (ctx.hudModel?.hudManager?.hotkeys ?? ctx.hudManager?.hotkeys) as
    | {
        readonly currentMana?: number | null
        readonly availableSkills?: readonly {
          readonly skillId: number
          readonly manaCost?: number
          readonly isItemSkill?: boolean
          readonly charges?: number
        }[]
        readonly getSkillCharges?: (id: number, itemId?: number) => number | undefined
      }
    | undefined
  // 1.13c 0x6fda0b17: item-granted charged skills (`pSkill->dwItemId != -1`) bypass mana check.
  // Issue #289: only the item's charged node is free; the player's own skill of the same id still costs mana.
  // The owner is the item GUID of the hand currently holding `skillId` (`0x23 AssignSkill`), else resolved.
  const handSelf = world?.self as
    | {
        readonly leftSkill?: number
        readonly rightSkill?: number
        readonly leftSkillItemId?: number | undefined
        readonly rightSkillItemId?: number | undefined
      }
    | undefined
  const handOwner =
    ownerItemId !== undefined
      ? ownerItemId
      : handSelf?.rightSkill === skillId
        ? handSelf.rightSkillItemId
        : handSelf?.leftSkill === skillId
          ? handSelf.leftSkillItemId
          : undefined
  if (handOwner !== undefined && handOwner !== 0xffffffff) {
    return true
  }
  const nativeEntry = self?.skillEntries?.get(skillId)
  const nativeLevel = nativeEntry
    ? (nativeEntry.baseLevel ?? nativeEntry.level ?? 0) + (nativeEntry.bonus ?? 0)
    : 0
  if (nativeLevel <= 0) {
    if (
      self?.skillCharges?.has(skillId) ||
      self?.skillQuantities?.has(skillId) ||
      hotkeys?.getSkillCharges?.(skillId) !== undefined
    ) {
      return true
    }
  } else if (hotkeys?.getSkillCharges?.(skillId, 0xffffffff) !== undefined) {
    // Scroll / tome style native counts.
    return true
  }
  // 1.13c 0x6fda0beb (`nocostinstate = 1` in `Skills.txt`): unshifting from Werewolf (#223 in state 139)
  // or Werebear (#228 in state 140) costs 0 mana.
  if (
    (skillId === 223 && self?.states?.has(139)) ||
    (skillId === 228 && self?.states?.has(140))
  ) {
    return true
  }
  let currentMana: number | null = null
  if (self && (self.hasManaState || (self.maxMana ?? 0) > 0 || (self.mana ?? 0) > 0)) {
    currentMana = self.mana ?? 0
  } else if (hotkeys && typeof hotkeys.currentMana === 'number') {
    currentMana = hotkeys.currentMana
  } else if (
    ctx.hudManager &&
    ((ctx.hudManager.maxMana ?? 0) > 0 || (ctx.hudManager.mana ?? 0) > 0)
  ) {
    currentMana = ctx.hudManager.mana ?? 0
  }
  if (currentMana === null) {
    return true
  }
  const entry = hotkeys?.availableSkills?.find(s => s.skillId === skillId)
  if (entry?.isItemSkill || entry?.charges !== undefined) {
    return true
  }
  let manaCost: number
  if (entry !== undefined && typeof entry.manaCost === 'number') {
    manaCost = entry.manaCost
  } else {
    const sl = self?.skillEntries?.get(skillId)
    const effectiveLevel =
      sl !== undefined
        ? (sl.baseLevel ?? sl.level ?? 0) + (sl.bonus ?? 0)
        : (self?.skills?.get(skillId) ?? 1)
    const cat = SKILLS_BY_ID[skillId]
    manaCost = cat ? calculateManaCost(cat, Math.max(1, effectiveLevel)) : 0
  }
  // 1.13c 0x6fd9fdc0 (`wStartMana` in `Skills.txt`): initial Inferno (#41), Arctic Blast (#230),
  // and Blade Fury (#266) casts require `startmana` (6) when not already channeling (`STATE_INFERNO` = 12).
  const startMana =
    SKILLS_BY_ID[skillId]?.startmana ??
    (skillId === 41 || skillId === 230 || skillId === 266 ? 6 : 0)
  if (startMana > 0 && self?.castState?.skillId !== skillId && !self?.states?.has(12)) {
    manaCost = Math.max(manaCost, startMana)
  }
  if (manaCost <= 0) {
    return true
  }
  return currentMana >= manaCost
}

function resolveSelfClassId(ctx: CommandMapperContext, skillId = 0, world: ClientWorld = ctx.world): number {
  const codeToClassId: Readonly<Record<string, number>> = {
    ama: 0,
    amazon: 0,
    sor: 1,
    sorceress: 1,
    nec: 2,
    necromancer: 2,
    pal: 3,
    paladin: 3,
    bar: 4,
    barbarian: 4,
    dru: 5,
    druid: 5,
    ass: 6,
    assassin: 6,
  }
  let classId: number | null =
    typeof world?.self?.charClass === 'number' &&
    world.self.charClass >= 0 &&
    world.self.charClass <= 6
      ? world.self.charClass
      : null
  if (classId === null) {
    const hudClass =
      (ctx.hudManager as { currentClass?: string | null } | undefined)?.currentClass ??
      ctx.hudManager?.inventory?.playerContext?.classCode ??
      SKILLS_BY_ID[skillId]?.classCode
    if (typeof hudClass === 'string') {
      const mapped = codeToClassId[hudClass.trim().toLowerCase()]
      if (mapped !== undefined) {
        classId = mapped
      }
    }
  }
  return classId ?? 1
}

/**
 * 1.13c `D2Client.dll` `0x6fac8f90` -> `0x6fac8f40(1, pPlayer)` -> `0x6fad3200(pPlayer, 21)`:
 * Plays the local player's class `<class>_needmana_1` speech (`eventCode = 21` / `0x15` in
 * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
 * (`0x6fad34ba..0x6fad34f6`).
 */
export function triggerNeedManaSpeech(
  ctx: CommandMapperContext,
  nowMs = performance.now(),
  skillId = 0,
  world: ClientWorld = ctx.world,
): void {
  const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
  if (resolvedNow - ctx.lastNeedManaSpeechAtMs < 3000) {
    return
  }
  ctx.lastNeedManaSpeechAtMs = resolvedNow
  const classId = resolveSelfClassId(ctx, skillId, world)
  const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
  const soundId = entry.needMana1
  // D2Client.dll 0x6FAC8F40 / table 0x6FBA8508: fail reason 1 -> eventCode 21 (needMana1).
  const eventCode = getSkillFailSpeechEventCode113c(1)
  world?.pushSoundRequest?.({
    soundId,
    speechSoundId: soundId,
    eventCode,
    local: true,
  })
  if (!ctx.hudModel) {
    ctx.hudManager?.onPlayUiSound?.(soundId)
  }
}

/**
 * 1.13c `D2Client.dll` `0x6fadadac` -> `0x6fad3200(pPlayer, 19)`:
 * Plays the local player's class `<class>_impossible_1` speech (`eventCode = 19` / `0x13` in
 * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
 * (`0x6fad34ba..0x6fad34f6`, Issue #1707).
 */
export function triggerImpossibleSpeech(
  ctx: CommandMapperContext,
  nowMs = performance.now(),
  world: ClientWorld = ctx.world,
): void {
  const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
  if (resolvedNow - ctx.lastImpossibleSpeechAtMs < 3000) {
    return
  }
  ctx.lastImpossibleSpeechAtMs = resolvedNow
  const classId = resolveSelfClassId(ctx, 0, world)
  const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
  const soundId = entry.impossible1
  // D2Client.dll 0x6FAC8F40 / table 0x6FBA8508: fail reasons 2/3/4 -> eventCode 19 (impossible1).
  const eventCode = getSkillFailSpeechEventCode113c(2)
  world?.pushSoundRequest?.({
    soundId,
    speechSoundId: soundId,
    eventCode,
    local: true,
  })
  if (!ctx.hudModel) {
    ctx.hudManager?.onPlayUiSound?.(soundId)
  }
}

/**
 * 1.13c `D2Client.dll` `0x6fac938d..0x6fac93a4` -> `0x6fad3200(pPlayer, 24)` (Issue #2024):
 * Plays the local player's class `<class>_not_in_town_1` speech (`eventCode = 24` / `0x18` in
 * `PLAYER_SOUND_TABLE_0x6FBA7694`) with the 75-tick (`3000ms`) duplicate suppression cooldown
 * (`0x6fad34ba..0x6fad34f6`).
 */
export function triggerNotInTownSpeech(
  ctx: CommandMapperContext,
  nowMs = performance.now(),
  skillId = 0,
  world: ClientWorld = ctx.world,
): void {
  const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
  if (resolvedNow - ctx.lastNotInTownSpeechAtMs < 3000) {
    return
  }
  ctx.lastNotInTownSpeechAtMs = resolvedNow
  const classId = resolveSelfClassId(ctx, skillId, world)
  const entry = PLAYER_SOUND_TABLE_0x6FBA7694[classId] ?? PLAYER_SOUND_TABLE_0x6FBA7694[1]!
  const soundId = entry.notInTown1
  world?.pushSoundRequest?.({
    soundId,
    speechSoundId: soundId,
    eventCode: 24,
    local: true,
  })
  if (!ctx.hudModel) {
    ctx.hudManager?.onPlayUiSound?.(soundId)
  }
}

/**
 * 1.13c `D2Common.#10061` (`INVENTORY_GetLeftHandWeapon`) + `D2Common.#10802` (`ITEMS_GetItemCode`):
 * Checks whether the local player's active wielded weapon (slot 4 / 5) matches `requiredCode`.
 */
function hasEquippedPrimaryWeaponCode113c(
  ctx: CommandMapperContext,
  requiredCode: string,
  world: ClientWorld = ctx.world,
): boolean {
  const target = requiredCode.trim().toLowerCase()
  const matchCode = (code: unknown): boolean =>
    typeof code === 'string' && code.trim().toLowerCase() === target

  const bySlot = world?.containers?.equipmentBySlot
  if (bySlot) {
    if (matchCode(bySlot.get(4)?.code) || matchCode(bySlot.get(5)?.code)) {
      return true
    }
  }
  const eqMap = world?.containers?.equipment
  if (eqMap) {
    for (const item of eqMap.values()) {
      const rec = item as {
        bodyLoc?: number
        slot?: number
        equippedSlot?: number
        equipSlot?: number
      }
      const slot = rec.bodyLoc ?? rec.slot ?? rec.equippedSlot ?? rec.equipSlot
      if (slot === undefined || slot === 0 || slot === 4 || slot === 5) {
        if (matchCode(item.code)) {
          return true
        }
      }
    }
  }
  const hudEquipped = ctx.hudManager?.inventory?.equipped
  if (hudEquipped) {
    if (
      matchCode(hudEquipped.get('rarm')?.code) ||
      matchCode(hudEquipped.get('larm')?.code) ||
      matchCode(hudEquipped.get('weapon')?.code) ||
      matchCode(hudEquipped.get('weapon1')?.code)
    ) {
      return true
    }
  }
  const selfAny = world?.self as
    | { weaponCode?: string | undefined; equippedWeaponCode?: string | undefined }
    | undefined
  if (matchCode(selfAny?.weaponCode) || matchCode(selfAny?.equippedWeaponCode)) {
    return true
  }
  return false
}

/**
 * 1.13c `D2Client.dll` `0x6fadacc9..0x6fadadbb` (Issue #1707):
 * Object class gates before sending `C2S 0x13` (`Interact`):
 * - `classId === 404` (`0x194`, `compellingorb`) in `mode === 0`: requires wielded `'qf2'` (`Khalim's Will`),
 *   otherwise plays character speech `19` (`impossible1`) and suppresses `0x13`.
 * - `classId === 376` (`0x178`, `Hellforge`) in `mode === 2`: requires wielded `'hfh'` (`Hellforge Hammer`),
 *   otherwise plays character speech `19` (`impossible1`) and suppresses `0x13`.
 */
export function canOperateObject113c(
  ctx: CommandMapperContext,
  obj: ClientUnit,
  nowMs: number,
  world: ClientWorld = ctx.world,
): boolean {
  const mode = obj.mode ?? 0
  if (obj.classId === 404 && mode === 0) {
    if (!hasEquippedPrimaryWeaponCode113c(ctx, 'qf2', world)) {
      triggerImpossibleSpeech(ctx, nowMs, world)
      const hint = resolveClientWeaponGateRejectHint113c({
        classId: 404,
        gameDifficulty: world?.difficulty ?? 0,
        containers: world?.containers,
        lang: ctx.hudManager?.lang ?? world?.lang,
      })
      world?.emitQuestQolHint?.(hint, nowMs)
      return false
    }
  } else if (obj.classId === 376 && mode === 2) {
    if (!hasEquippedPrimaryWeaponCode113c(ctx, 'hfh', world)) {
      triggerImpossibleSpeech(ctx, nowMs, world)
      const hint = resolveClientWeaponGateRejectHint113c({
        classId: 376,
        gameDifficulty: world?.difficulty ?? 0,
        containers: world?.containers,
        lang: ctx.hudManager?.lang ?? world?.lang,
      })
      world?.emitQuestQolHint?.(hint, nowMs)
      return false
    }
  }
  return true
}

/**
 * Clears any deferred walk-to-NPC interaction target (e.g. once authoritative `S2C 0x28`
 * confirms the server already initiated NPC interaction).
 */
export function clearPendingNpcInteract(ctx: CommandMapperContext, npcId?: number): void {
  if (npcId === undefined || ctx.pendingNpcInteractId === npcId) {
    if (ctx.pendingNpcInteractId !== null) {
      ctx.pendingNpcInteractId = null
      ctx.rateLimiter.clearPendingMove()
    }
  }
}

export function clearPendingItemPickup(ctx: CommandMapperContext): void {
  ctx.pendingItemPickupId = null
  ctx.pendingItemPickupToInventory = false
}

/**
 * Clears all deferred unit interactions and queued client-side action fields, matching
 * `D2Client.dll 0x6fafb8ee..0x6fafb922` (zeroing `pPlayerData+0x150..+0x15C` on S2C 0x28 miss).
 */
export function clearAllPendingInteractions(ctx: CommandMapperContext): void {
  const hadAny =
    ctx.pendingNpcInteractId !== null ||
    ctx.pendingObjectInteractId !== null ||
    ctx.pendingPlayerInteractId !== null ||
    ctx.pendingItemPickupId !== null ||
    ctx.pendingWarpInteractId !== null ||
    ctx.lastMeleeChaseTargetPos !== null ||
    ctx.pendingQuickCastRestoreSkillId !== null
  ctx.pendingNpcInteractId = null
  ctx.pendingObjectInteractId = null
  ctx.pendingPlayerInteractId = null
  clearPendingItemPickup(ctx)
  ctx.pendingWarpInteractId = null
  ctx.lastMeleeChaseTargetPos = null
  ctx.pendingQuickCastRestoreSkillId = null
  ctx.lockedTargetUnit = null
  ctx.selectionLocked = false
  if (hadAny) {
    ctx.rateLimiter.clearPendingMove()
  }
}

/**
 * 1.13c `D2Client.dll` `0x6fadadbc..0x6fadadda` (Issue #1711):
 * Per-monster `unit[+0xD4]` 200ms (`0xC8`) throttle on sending `C2S 0x13` (`Interact`).
 */
export function canSendMonsterInteract113c(ctx: CommandMapperContext, monsterId: number, nowMs: number, record = true): boolean {
  const resolvedNow = Number.isFinite(nowMs) ? nowMs : 0
  const lastAt = ctx.lastMonsterInteractAtMsByUnitId.get(monsterId)
  if (lastAt !== undefined && resolvedNow - lastAt < 200) {
    return false
  }
  if (record) {
    ctx.lastMonsterInteractAtMsByUnitId.set(monsterId, resolvedNow)
  }
  return true
}

export function isFriendlySummonOrPet(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (unit.unitType !== 'monster') return false
  // 1.13c D2Client 0x6FB562A0 -> D2Common.#10666: dynamic STAT_ALIGNMENT (172) populated by S2C 0xAC
  // takes precedence over static MonStats.txt align (handles Conversion/Mind Blast/Revive).
  if (unit.stats?.has(172)) {
    const dynAlign = unit.stats.get(172)
    if (dynAlign === 2) return true
    if (dynAlign === 0) {
      // Explicit hostile alignment (unless pet roster / own merc overrides)
      if (!world.pets?.has(unit.id) && !(world.merc && world.merc.mercId === unit.id)) {
        return false
      }
    }
  }
  if (isPlayerSummonClassId(unit.classId)) return true
  if (
    unit.classId === 271 ||
    unit.classId === 338 ||
    unit.classId === 359 ||
    unit.classId === 560 ||
    unit.classId === 561
  ) {
    return true
  }
  if (world.pets?.has(unit.id)) return true
  if (world.merc && world.merc.mercId === unit.id) return true
  if (unit.ownerType === 'player' || (unit as { ownerType?: unknown }).ownerType === 0) return true
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId !== 0 && unit.ownerId === selfId) return true
  if ((unit as { align?: number }).align === 1) return true
  const isExplicitNpc =
    Boolean(unit.isNpc) ||
    isTownNpcHcIdx(unit.classId) ||
    getTownNpcDescriptorByHcIdx(unit.classId) !== undefined
  if ((unit as { killable?: boolean }).killable === false && !isExplicitNpc) {
    return true
  }
  // 1.13c D2Client 0x6FB562A0: consult MonStats.txt Align & MonStats2.txt isAtt/critter
  // for non-NPC monster units when unit.align / unit.killable properties are not attached.
  if (
    !isExplicitNpc &&
    Number.isInteger(unit.classId) &&
    unit.classId >= 0 &&
    unit.classId < MONSTATS_113C_ROWS.length
  ) {
    const monRow = MONSTATS_113C_ROWS[unit.classId]
    if (monRow && !monRow.npc && !monRow.interact) {
      if (monRow.align !== 0) return true
      if (
        !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
        hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER)
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * 1.13c D2Client `0x6FB551F0` (`SkillIsTargetOwnedPet`):
 * Returns true iff `skillId` has `Skills.txt TargetPet` (bit 1: `#3`, `#52`, `#101`) AND
 * `target` is a monster whose roster owner (`0x6FAD16A0` over `g_pRosterPetList`) equals `selfId`.
 */
export function isSkillTargetOwnedPet113c(ctx: CommandMapperContext, unit: ClientUnit, skillId: number, world: ClientWorld = ctx.world): boolean {
  if (unit.unitType !== 'monster') return false
  if (!TARGET_PET_SKILL_IDS_113C.has(skillId)) return false
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId === 0) return false
  const pet = world.pets?.get(unit.id)
  if (pet !== undefined) {
    return pet.ownerId === selfId
  }
  return world.merc !== null && world.merc !== undefined && world.merc.mercId === unit.id
}

/**
 * 1.13c D2Client `0x6FB4D6C0` (`CheckPlayersInSameParty`):
 * Returns true iff both players share a valid `partyId !== 0xFFFF` (`0x6FB55B90` ally check).
 */
export function arePlayersInSameParty113c(ctx: CommandMapperContext, playerIdA: number, playerIdB: number, world: ClientWorld = ctx.world): boolean {
  if (playerIdA === 0 || playerIdB === 0) return false
  const pa = world.party?.get(playerIdA)
  const pb = world.party?.get(playerIdB)
  const partyA = pa?.partyId ?? 0xffff
  const partyB = pb?.partyId ?? 0xffff
  return partyA !== 0xffff && partyA === partyB
}

/**
 * 1.13c D2Client `0x6FB55B90` (`SkillIsTargetAlliedUnit`):
 * Returns true iff `skillId` has `Skills.txt TargetAlly` (bit 2: `#52`, `#101`) AND:
 * - for monster: resolves roster owner via `g_pRosterPetList` (rejecting non-roster `-1`),
 *   then requires same party (`0x6FB4D6C0`) or own pet (`ownerId === selfId`).
 * - for remote player: requires same party (`0x6FB4D6C0`, equal `partyId != 0xFFFF`).
 */
export function isSkillTargetAlliedUnit113c(ctx: CommandMapperContext, unit: ClientUnit, skillId: number, world: ClientWorld = ctx.world): boolean {
  if (!TARGET_ALLY_SKILL_IDS_113C.has(skillId)) return false
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId === 0) return false
  if (unit.unitType === 'monster') {
    const pet = world.pets?.get(unit.id)
    const ownerId =
      pet !== undefined
        ? pet.ownerId
        : world.merc && world.merc.mercId === unit.id
          ? selfId
          : -1
    if (ownerId < 0) return false
    if (ownerId === selfId) return true
    return ctx.arePlayersInSameParty113c(selfId, ownerId, world)
  }
  if (unit.unitType === 'player') {
    if (unit.id === selfId) return false
    return ctx.arePlayersInSameParty113c(selfId, unit.id, world)
  }
  return false
}

/**
 * 1.13c Unsummon client start (`SkillCltStFunc[3]` 0x6FB51110): walks the client pet roster (S2C 0x7A, 0x6FBCC4D4)
 * for `pPet->dwUnitId == target && pPet->dwOwnerId == self`, then requires the pet's PetType.txt `unsummon = 1`.
 */
export function isOwnUnsummonablePet113c(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (unit.unitType !== 'monster') return false
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId === 0) return false
  const pet = world.pets?.get(unit.id)
  if (pet === undefined || pet.ownerId !== selfId) return false
  return PET_TYPE_UNSUMMON_IDX_113C.has(pet.petType)
}

export function isTownOrInteractiveNpc(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (unit.unitType !== 'monster') return false
  if (ctx.isFriendlySummonOrPet(unit, world)) return false
  const inTown = isTownArea(ctx, world)
  const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
  return (
    Boolean(unit.isNpc) ||
    Boolean(monKind?.interact || monKind?.npc || monKind?.inTown) ||
    isTownNpcHcIdx(unit.classId) ||
    getTownNpcDescriptorByHcIdx(unit.classId) !== undefined ||
    inTown
  )
}

export function isMonsterCorpse(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (!ctx.isMonsterDead(unit, world)) return false
  if (unit.corpseSuppressed || unit.clientNoDraw) return false
  // 1.13c D2Common_10633_CheckCorpseCanBeSelected & D2Common.#11157:
  // corpses with any States.txt udead=1 state (all 13 states: 1,63,96,99,104,107,118,119,143,154,172,173,184)
  // cannot be targeted by corpse skills.
  if (hasUdeadState113c(unit)) {
    return false
  }
  return true
}

export function isMonsterDead(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  // D2Client.dll 0x6FB55440 (UNIT_IsDead): never uses lifePct <= 0 on living monster modes.
  return (
    unit.unitType === 'monster' &&
    !ctx.isTownOrInteractiveNpc(unit, world) &&
    (unit.dead || unit.mode === 0 || unit.mode === 12 || (unit.flags & 0x10000) !== 0)
  )
}

export function isDeadOutOfReach(ctx: CommandMapperContext, unit: ClientUnit, canTargetCorpse: boolean): boolean {
  return ctx.isMonsterDead(unit) && !(canTargetCorpse && ctx.isMonsterCorpse(unit))
}

/**
 * A dead player-type unit other than the local player: a player body (Issue #922).
 *
 * 1.13c D2Game `D2GAME_CORPSE_Handler_6FC7FBD0` allocates the body as a new `UNIT_PLAYER` (own GUID, owner class and
 * name, `PLRMODE_DEAD`, `UNITFLAG_CANBEATTACKED` cleared); clients get `0x59`, the mode-17 `0x0D` (code `0x09`) and
 * `0x74`. D2Client `0x6fb55440` treats player modes `0` / `0x11` (and `UNITFLAG_ISDEAD`) as dead.
 */
export function isPlayerCorpse(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (unit.unitType !== 'player') return false
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId !== 0 && unit.id === selfId) return false
  return unit.dead
}

/**
 * 1.13c D2Client `0x6FB4DC30`: a dead player corpse is selectable/lootable ONLY if it is the
 * local player's own corpse OR the corpse owner granted directed loot-permit bit `0x01`
 * (`S2C 0x8C`, `0x6FAFFD90(..., 0x01)`).
 */
export function isPlayerCorpseSelectable113c(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  if (!ctx.isPlayerCorpse(unit, world)) return false
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  const corpseOwnerId = world.corpses?.get(unit.id)
  if (corpseOwnerId !== undefined) {
    if (selfId !== 0 && corpseOwnerId === selfId) return true
    if (selfId !== 0 && typeof world.getPlayerRelationFlags === 'function') {
      return (world.getPlayerRelationFlags(corpseOwnerId, selfId) & 0x01) !== 0
    }
    return false
  }
  // Fallback when S2C 0x74/0x8E corpse roster was not populated: check own name or direct relation bit 0x01.
  if (selfId !== 0 && typeof world.getPlayerRelationFlags === 'function') {
    if ((world.getPlayerRelationFlags(unit.id, selfId) & 0x01) !== 0) return true
  }
  const selfName = world.self?.name
  if (selfName && unit.name && unit.name === selfName) return true
  return false
}

/**
 * 1.13c D2Client `0x6FB5646D` -> `0x6FAFFD90(self, targetOwner, 0x08)`:
 * Checks directed hostility bit `0x08` in `_playerRelations` (including resolving monster pet -> owner).
 */
export function isPlayerHostile(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
  if (selfId === 0) return false
  let targetOwnerId = 0
  if (unit.unitType === 'player') {
    if (unit.id === selfId) return false
    targetOwnerId = unit.id
  } else if (unit.unitType === 'monster') {
    const pet = world.pets?.get(unit.id)
    if (pet && pet.ownerId !== selfId) {
      targetOwnerId = pet.ownerId
    } else {
      return false
    }
  } else {
    return false
  }
  if (typeof world.getPlayerRelationFlags === 'function') {
    if (
      (world.getPlayerRelationFlags(selfId, targetOwnerId) & 0x08) !== 0 ||
      (world.getPlayerRelationFlags(targetOwnerId, selfId) & 0x08) !== 0
    ) {
      return true
    }
  }
  return false
}

export function isValidSkillTargetUnit(
  ctx: CommandMapperContext,
  unit: ClientUnit | null | undefined,
  skillId: number,
  world: ClientWorld = ctx.world,
): boolean {
  if (!unit) return false
  // 1.13c SkillCltStFunc[23] (SKILLS_CltSt23_IronGolem 0x6FB782A0, Iron Golem #90):
  // UNIT_ITEM, strict ITEMMODE_ONGROUND (mode === 3), metallic (bitfield1 & 2), ITEMFLAG_IDENTIFIED (0x10),
  // valid room (#10331 != NULL), and unclaimed (!#11160).
  if (skillId === 90) {
    return isValidIronGolemItem0x6FB782A0(world, unit)
  }
  // 1.13c SkillCltStFunc[3] (Unsummon #3, 0x6FB51110): the target must be in the local pet roster
  // (S2C 0x7A, pPet->dwOwnerId == self) and its PetType.txt row must have `unsummon = 1`.
  if (skillId === 3) {
    return ctx.isOwnUnsummonablePet113c(unit, world)
  }
  if (unit.unitType === 'monster') {
    if (ctx.isTownOrInteractiveNpc(unit, world)) return false
    if (ctx.isFriendlySummonOrPet(unit, world)) {
      if ((unit as { killable?: boolean }).killable === false) return false
      if (
        Number.isInteger(unit.classId) &&
        unit.classId >= 0 &&
        unit.classId < MONSTATS_113C_ROWS.length &&
        (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
          hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER) ||
          MONSTATS_113C_ROWS[unit.classId]?.align === 2)
      ) {
        return false
      }
      // Outside town, hostile player's pet can be attacked per 0x6FB5646D.
      if (!isTownArea(ctx, world) && ctx.isPlayerHostile(unit, world)) {
        return true
      }
      // D2Client.dll 0x6FB551F0 (TargetPet: strict roster owner === selfId) &
      // 0x6FB55B90 (TargetAlly: roster pet whose owner is in the same party).
      return (
        ctx.isSkillTargetOwnedPet113c(unit, skillId, world) ||
        ctx.isSkillTargetAlliedUnit113c(unit, skillId, world)
      )
    }
    if (ctx.isMonsterCorpse(unit, world)) {
      if (!CORPSE_TARGET_SKILL_IDS.has(skillId)) return false
      const validClassId =
        Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
      // 1.13c D2Common.#11157/#10678/#10096/#10444: corpse must carry MonStats2.CORPSESEL (flag index 7).
      if (!validClassId || !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CORPSESEL)) {
        return false
      }
      // 1.13c SkillCltStFunc[20] (0x6FB78410 -> D2Common.#10444, #70 Raise Skeleton & #80 Raise Skeletal Mage):
      // requires MonStats.Velocity (+0x32) != 0 (immobile monsters cannot be raised; note #10444 checks Velocity, not boss).
      if (skillId === 70 || skillId === 80) {
        if ((MONSTATS_113C_ROWS[unit.classId]?.velocity ?? 0) === 0) return false
      }
      // 1.13c SkillCltStFunc[26] (0x6FB76400 -> D2Common.#10096, #131 Find Potion & #150 Grim Ward):
      // requires MonStats2.SOFT (flag index 12) at click/start time.
      if (skillId === 131 || skillId === 150) {
        if (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.SOFT)) return false
      }
      // 1.13c SkillCltStFunc[24] (0x6FB78620) & SKILLS_CanUnitBeRevived (0x6FD13180):
      // Revive (#95) additionally rejects bosses, Unique / Champion / SuperUnique / already-revived (state 96)
      // monsters and requires MonStats2.txt revive == 1.
      if (skillId === 95) {
        const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
        if (monKind?.boss || Boolean((unit as { isBoss?: boolean }).isBoss)) return false
        if (unit.isUnique || unit.isChampion || unit.isSuperUnique || unit.states?.has(96)) {
          return false
        }
        if (Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < 734) {
          const pathRec = getMonsterPathRecord(unit.classId)
          if ((pathRec.monStats2Flags & MONSTATS2FLAG_REVIVE) === 0) {
            return false
          }
        }
      }
      return true
    }
    if (ctx.isMonsterDead(unit, world)) return false
    if (isUnitTargetableCleared113c(unit)) {
      return false
    }
    // Live monster: 1.13c TargetCorpse=1 skills (70/74/80/83/95/131/142/150) cannot target live monsters.
    if (TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) return false
    if ((unit as { killable?: boolean }).killable === false) return false
    const monKind = getMonsterKindByHcIdx(unit.classId, world.difficulty)
    if (monKind !== undefined && !monKind.killable) return false
    if (
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < MONSTATS_113C_ROWS.length &&
      (!hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISATT) ||
        hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER) ||
        MONSTATS_113C_ROWS[unit.classId]?.align === 2)
    ) {
      return false
    }
    return true
  }
  if (unit.unitType === 'player') {
    const selfId = world.selfId || (world.self as { id?: number | undefined })?.id || 0
    if (selfId !== 0 && unit.id === selfId) return false
    // Player bodies have no UNITFLAG_CANBEATTACKED: D2Client click router 0x6facb7f0 sends them (any non-monster
    // that cannot be attacked) to the interact handler 0x6facab20 (@0x6facbb55), never to a skill (Issue #922).
    if (ctx.isPlayerCorpse(unit, world)) return false
    // Outside town, directed hostility (0x8C bit 0x08) permits offensive skills; otherwise
    // TargetAlly (0x6FB55B90) requires same-party membership (partyId != 0xFFFF).
    if (!isTownArea(ctx, world) && ctx.isPlayerHostile(unit, world)) return true
    return ctx.isSkillTargetAlliedUnit113c(unit, skillId, world)
  }
  return false
}

/**
 * Checks whether `unit` stands in a town room/area (`D2Client.dll 0x6FACBA99..0x6FACBAF6`),
 * resolving via `world.resolveAreaFromRevealedRooms(unit.x, unit.y)` first (falling back to
 * synthetic `unit.areaId` only when no revealed room covers `(unit.x, unit.y)`).
 */
export function isUnitInTownArea113c(ctx: CommandMapperContext, unit: ClientUnit, world: ClientWorld = ctx.world): boolean {
  const revealedArea =
    typeof world.resolveAreaFromRevealedRooms === 'function'
      ? world.resolveAreaFromRevealedRooms(unit.x, unit.y)
      : 0
  if (revealedArea > 0) {
    return isTownLevel(revealedArea)
  }
  const syntheticArea = (unit as { areaId?: number }).areaId
  return typeof syntheticArea === 'number' && syntheticArea > 0 && isTownLevel(syntheticArea)
}

/**
 * 1.13c D2Client `0x6FAD9F30` (`sCanInterruptSkill`): direct busy-gate check via `busyGate113c`.
 * Returns `true` when no skill is active, skillId is out of range, `Skills.txt interrupt=1`,
 * or the local player has returned to mode 1 (NU) / 5 (TN).
 */
export function canInterruptActiveSkill113c(ctx: CommandMapperContext): boolean {
  const selfUnit =
    ctx.world.selfId !== 0 ? ctx.world.getUnit('player', ctx.world.selfId) : undefined
  const castState = selfUnit?.castState ?? ctx.world.self.castState
  const selfMode = selfUnit ? selfUnit.mode : ctx.world.self.mode
  return busyGate113c({
    usedSkillId: castState ? castState.skillId : null,
    selfMode,
  })
}

/**
 * 1.13c D2Client `0x6FAD9F30` (`sCanInterruptSkill`) integrated with active cast animation gating:
 * - If the player has returned to mode 1 (NU) or 5 (TN), never busy (even before `castState.untilMs`).
 * - If `busyGate113c` returns `false` (`Skills.txt interrupt === 0` e.g. Zeal/Whirlwind/Jab/Strafe),
 *   blocks until mode returns to NU/TN.
 * - For `interrupt === 1` skills: channeling sustain (`#41`/`#230`) or switching to a different skill
 *   is allowed; same-skill hold repeats wait for the active cast frame window to complete.
 */
export function isPlayerBusyCasting(ctx: CommandMapperContext, nowMs = performance.now(), activeSkillId?: number): boolean {
  const selfUnit =
    ctx.world.selfId !== 0 ? ctx.world.getUnit('player', ctx.world.selfId) : undefined
  const castState = selfUnit?.castState ?? ctx.world.self.castState
  if (!castState) return false
  const selfMode = selfUnit ? selfUnit.mode : ctx.world.self.mode
  // 1.13c 0x6FAD9F81..0x6FAD9F8C: NU (1) / TN (5) always passes immediately even before untilMs expires.
  if (selfMode === 1 || selfMode === 5) {
    return false
  }
  const canInterrupt = busyGate113c({
    usedSkillId: castState.skillId,
    selfMode,
  })
  if (!canInterrupt) {
    return true
  }
  if (
    activeSkillId !== undefined &&
    (activeSkillId !== castState.skillId || activeSkillId === 41 || activeSkillId === 230)
  ) {
    return false
  }
  if (castState.untilMs !== undefined) {
    return nowMs < castState.untilMs
  }
  const elapsed = castState.elapsedMs ?? 0
  const duration = castState.durationMs ?? 0
  return duration > 0 && elapsed < duration
}

/** Player unit dead check used by the command handlers ([player+0x10] == 0x11, PLRMODE_DEAD). */
export function isSelfDeadForCommands113c(ctx: CommandMapperContext): boolean {
  return Boolean(ctx.world.isSelfDead || ctx.world.isDead)
}

/** Input mode 2 of D2Client.dll (`0x6FBCC434`): NPC shop / stash / cube open or an NPC dialog active. */
export function isModalInputMode113c(ctx: CommandMapperContext): boolean {
  const left = ctx.hudManager.leftPanel as string
  if (left === 'vendor' || left === 'stash' || left === 'cube') return true
  const wp = ctx.hudManager.worldPanels
  return Boolean(wp?.npcMenu || wp?.npcSpeech)
}

/** Commands with `dwAllowInModal = 1` in the D2Client.dll command table `0x6FBA4F10`. */
export function isCommandAllowedInModal113c(
  _ctx: CommandMapperContext,
  kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined,
  event: { key: string; code?: string | undefined },
): boolean {
  if (
    matchesKeyBinding(kb, 'showBelt', event) || // cmd 22
    matchesKeyBinding(kb, 'swapWeapons', event) || // cmd 44
    matchesKeyBinding(kb, 'toggleMiniMap', event) || // cmd 45
    matchesKeyBinding(kb, 'clearMessages', event) || // cmd 41
    event.code === 'PrintScreen' // cmd 42 Screenshot
  ) {
    return true
  }
  for (const actionId of Object.keys(SAY_MESSAGE_PHRASE_113C) as ControlActionId[]) {
    if (matchesKeyBinding(kb, actionId, event)) return true
  }
  return false
}
