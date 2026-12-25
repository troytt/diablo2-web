/**
 * HUD World Synchronization (`src/client/ui-model/hud-world-sync.ts`).
 *
 * Synchronizes `ClientWorld` state into `HudManager` (`syncFromWorldImpl`, `syncNpcInteractionImpl`,
 * `refreshHoveredItemsImpl`, `decoratePlayerItemPricesImpl`, fast-path monster & vitals updates,
 * auto-party handling, and quest flag application).
 *
 * Zero imports from `src/netproto/{bncs,mcp,d2gs,crypto}/**` — consumes only `src/netproto/index.ts`.
 */

import { isTownLevel } from '../../common/world/scene-population.ts'
import { buildEndgameQuestHudSyncState113c } from '../world/quest-log-state.ts'
import {
  CANONICAL_NPC_MSG_ID_TO_TBL_KEY,
  isNpcIntroMessageId,
  resolveNpcIntroMsgIdByTblKey,
  resolveQuestTitleKeyForMsgId,
} from '../../common/data/canonical-npc-dialog-table.ts'
import {
  doesNpcOwnIntroStringId113c,
  isForeignNpcTalkStringId113c,
  resolveNpcIntroStringId113c,
  resolveNpcIntroTblKey113c,
} from '../../common/audio/npc-speech-113c.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { isItemInactive113c } from '../../common/items/item-types.ts'
import {
  extractItemChargedSkills113c,
  type DecodedChargedSkillEntry,
} from '../../common/items/charged-skill.ts'
import { computeDiminishingReturns } from '../../common/data/calc-ast.ts'
import {
  calculateDetailedDamage,
  calculateManaCost,
  createInitialState,
  evaluateLevelBand,
} from '../../common/skills/skill-calc-engine.ts'
import {
  canUseSkillWithWeapon,
  handsGrantThrowSkill113c,
  getSkillName,
  getSkillTableMeta,
} from '../../common/skills/skills-meta.ts'
import { CANONICAL_CHARSTATS } from '../../common/units/classes.ts'
import { resolveHirelingCandidates, resolveHirelingName } from '../../common/units/hireling-table.ts'
import { getMonsterKindByHcIdx } from '../../common/units/monsters-data.ts'
import {
  isTownNpcHcIdx,
  NPC_CANONICAL_INTRO_KEYS,
  resolveNpcDialogueTblText,
  type TownNpcServiceDescriptor,
} from '../../common/units/npc-table.ts'
import {
  resolveMercPortraitIcon,
  resolvePetPortraitInfo,
  resolvePlayerClassPortraitIcon,
} from '../../common/units/pet-type-table.ts'
import {
  resolveMinionKeyForMonsterClassId,
  resolvePlayerClassTokenForUnit,
  shouldMinionSkinApply,
} from '../../common/units/character-skin.ts'
import {
  getGlobalCharacterSkinService,
  type MinionPortraitDrawable,
} from '../render/character-skin-cache.ts'
import { resolveOverheadBubbleText113c } from '../../common/chat/chat-113c.ts'
import type { ItemData } from '../../netproto/index.ts'
import { lookupTbl, requireTbl } from '../i18n/lang.ts'
import { BELT_COLS, BELT_ROWS, itemToBeltPotion } from '../ui/belt.ts'
import {
  computeMonsterHoverCombatStats113c,
  DEFAULT_LAST_MONSTER_CLASS_ID_113C,
  getCharSheetSkillBlockName,
  shouldTrackDefenseMonster113c,
  shouldTrackHoveredMonster113c,
} from '../ui/character-sheet.ts'
import type { D2ColorCode } from '../ui/font.ts'
import {
  createCanonicalGenericSkillEntry,
  isAuraSkill,
  isLeftUsableSkill,
  isPassiveSkill,
  type GrantedSkillEntry,
} from '../ui/hotkeys.ts'
import {
  CAIN_NPC_CLASS_IDS_113C,
  NON_MENU_NPC_CLASS_IDS_113C,
} from '../world/client-world.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../ui/inventory.ts'
import { computeNpcMenuAnchor } from '../ui/world-panels.ts'
import {
  VIEWPORT_800x600,
  computePanelCameraShift,
  panelDockWidth,
  subTileToScreen,
} from '../view/viewport-profile.ts'
import type { NpcInteractionState } from '../world/client-world.ts'
import { D2StatId } from '../world/stat-list.ts'
import {
  computeActiveWeaponStatGainInfo,
  computeCombatStats,
  resolveWeaponBlock0x6FB6C430,
  type CombatSpellDamageBreakdown,
  type CombatStatList,
  type LayeredStatEntry113c,
} from './combat-stats.ts'
import { computeEffectiveMercenaryStats } from './derived-stats.ts'
import { NPC_SELL_SOUND_ID, npcTransactionMessageKey } from './hud-command-actions.ts'
import {
  clientUnitToMonsterTargetInfo,
  computeEquippedItemsSignature,
  nextLevelExperience,
  resolveClassCode,
} from './hud-item-adapter.ts'
import {
  BODY_LOC_TO_EQUIP_SLOT,
  CLASS_ID_TO_NAMES,
  computeTotalSkillBonus,
  preaggregateEquipmentSkillBonuses,
  resolvePreaggregatedSkillBonus,
} from './hud-skill-bonuses.ts'
import {
  aggregateUnit,
  getIscRow,
  getItemTypeCodeById,
  itemCodeIsA,
  stateColorFlags,
} from './stat-engine.ts'
import type { VendorPriceContext, VendorPriceFn } from './vendor-price.ts'
import { itemNeedsRepairFromWorld113c } from './transaction-cost-input.ts'

export const NPC_STATE_CLOSED: NpcInteractionState = {
  npcId: null,
  window: 'none',
  stashOpen: false,
  cubeOpen: false,
}

const EMPTY_HIRE_CANDIDATES: readonly any[] = []

function hashPlayerSkillsAndStates(self: any, skillHotkeys: ReadonlyMap<number, any> | undefined): number {
  let h = 2166136261 >>> 0
  if (self.states) {
    for (const st of self.states) {
      h = Math.imul(h ^ (st | 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x9e3779b9, 16777619) >>> 0
  if (self.skills) {
    for (const [id, lvl] of self.skills.entries()) {
      h = Math.imul(h ^ (id | 0), 16777619) >>> 0
      h = Math.imul(h ^ (lvl | 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x85ebca6b, 16777619) >>> 0
  if (self.skillEntries) {
    for (const [id, sl] of self.skillEntries.entries()) {
      h = Math.imul(h ^ (id | 0), 16777619) >>> 0
      h = Math.imul(h ^ ((sl.baseLevel ?? sl.level ?? 0) | 0), 16777619) >>> 0
      h = Math.imul(h ^ ((sl.bonus ?? 0) | 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0xc2b2ae35, 16777619) >>> 0
  if (self.skillCharges) {
    for (const [id, ch] of self.skillCharges.entries()) {
      h = Math.imul(h ^ (id | 0), 16777619) >>> 0
      h = Math.imul(h ^ (ch | 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x9e3779b1, 16777619) >>> 0
  if (self.skillQuantities) {
    for (const [id, qty] of self.skillQuantities.entries()) {
      h = Math.imul(h ^ (id | 0), 16777619) >>> 0
      h = Math.imul(h ^ (qty | 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x27d4eb2f, 16777619) >>> 0
  if (skillHotkeys) {
    for (const [slot, b] of skillHotkeys.entries()) {
      h = Math.imul(h ^ (slot | 0), 16777619) >>> 0
      h = Math.imul(h ^ (b.hand === 'left' ? 1 : 2), 16777619) >>> 0
      h = Math.imul(h ^ (b.skill | 0), 16777619) >>> 0
      h = Math.imul(h ^ ((b.itemId ?? -1) | 0), 16777619) >>> 0
    }
  }
  return h >>> 0
}

function hashWaypointsSet(waypoints: Iterable<number> | undefined): number {
  let h = 2166136261 >>> 0
  if (waypoints) {
    for (const wp of waypoints) {
      h = Math.imul(h ^ (wp | 0), 16777619) >>> 0
    }
  }
  return h >>> 0
}

function hashQuestState(world: any): number {
  let h = 2166136261 >>> 0
  const q1 = world.quests as ArrayLike<number> | undefined
  if (q1) {
    for (let i = 0; i < q1.length; i++) {
      h = Math.imul(h ^ (q1[i] ?? 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x9e3779b9, 16777619) >>> 0
  const q2 = world.gameQuests as ArrayLike<number> | undefined
  if (q2) {
    for (let i = 0; i < q2.length; i++) {
      h = Math.imul(h ^ (q2[i] ?? 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ 0x85ebca6b, 16777619) >>> 0
  const q3 = world.questStatusBytes as ArrayLike<number> | undefined
  if (q3) {
    for (let i = 0; i < q3.length; i++) {
      h = Math.imul(h ^ (q3[i] ?? 0), 16777619) >>> 0
    }
  }
  h = Math.imul(h ^ ((world.denMonstersRemaining ?? 0) | 0), 16777619) >>> 0
  h = Math.imul(h ^ ((world.questBarbsRemaining ?? 0) | 0), 16777619) >>> 0
  h = Math.imul(h ^ ((world.questLog?.tombOffset ?? -1) | 0), 16777619) >>> 0
  return h >>> 0
}

export function handleAutoPartyEventImpl(model: any, ev: any): void {
  if (!ev || ev.type !== 'Party') return
  if (ev.source === 0x65 || ev.source === 0x5c) return
  if (ev.kind === 'memberState' && ev.isPlayer === false) return
  const rawUnitId = ev.unitId ?? ev.playerId ?? ev.id
  const rawOtherId = ev.otherId ?? ev.targetId
  const pid =
    model.world.selfId !== 0 && rawUnitId === model.world.selfId && rawOtherId !== undefined
      ? Number(rawOtherId)
      : Number(rawUnitId ?? rawOtherId ?? 0)
  if (!Number.isFinite(pid) || pid <= 0) return

  if (model.world.selfId !== 0 && pid === model.world.selfId) return
  if (model.world.selfId === 0) {
    if (ev.charName && model.world.self.name && ev.charName === model.world.self.name) return
    if (pid === 1 && (!model.world.self.name || model.world.self.name === 'Hero') && model.world.party.size <= 1) {
      return
    }
  }

  const member = model.world.party.get(pid)
  if (!member) return

  const rawRel = ev.relation !== undefined ? Number(ev.relation) : undefined
  const inPartyHi = rawRel !== undefined ? (rawRel >>> 16) & 0xffff : 0
  const relLo = rawRel !== undefined ? rawRel & 0xffff : 0
  const evPartyState = ev.partyState

  const isIncomingInvite =
    evPartyState === 2 ||
    evPartyState === 3 ||
    evPartyState === 'invited_me' ||
    evPartyState === 'invited_by' ||
    (ev.kind === 'relation' && rawOtherId === undefined && (rawRel === 2 || rawRel === 3)) ||
    (ev.kind === 'roster' &&
      (inPartyHi === 2 ||
        inPartyHi === 3 ||
        ((ev.partyId === undefined || ev.partyId === 0xffff) && (relLo === 2 || relLo === 3)))) ||
    member.partyState === 2 ||
    member.partyState === 3

  if (isIncomingInvite) {
    member.partyState = 1
    if (member.partyId === undefined || member.partyId === 0xffff) {
      const selfParty = model.world.selfId !== 0 ? model.world.party.get(model.world.selfId)?.partyId : undefined
      member.partyId = selfParty !== undefined && selfParty !== 0xffff ? selfParty : 1
    }
    model.emitCommand({
      type: 'PartyAction',
      action: 0x08,
      targetPlayerId: pid >>> 0,
    })
    return
  }

  const isRosterJoinOrSync =
    ev.kind === 'roster' &&
    ev.source !== 0x8d &&
    (ev.partyId === 0xffff || ev.partyState === 0 || ev.partyState === 'none') &&
    member.partyState !== 1
  const isUnpartiedRelation =
    ev.kind === 'relation' &&
    rawOtherId === undefined &&
    rawRel === 0 &&
    member.partyState !== 1

  if (isRosterJoinOrSync || isUnpartiedRelation) {
    model.emitCommand({
      type: 'PartyAction',
      action: 0x06,
      targetPlayerId: pid >>> 0,
    })
  }
}

export function isFastPathMonsterEventImpl(
  model: any,
  ev:
    | {
        readonly type?: string | undefined
        readonly kind?: string | undefined
        readonly unitType?: unknown
        readonly id?: number | undefined
        readonly unitId?: number | undefined
        readonly npcId?: number | undefined
        readonly npcUnitId?: number | undefined
        readonly isSelf?: boolean | undefined
        readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
      }
    | undefined,
): boolean {
  if (!ev) {
    return false
  }
  const type = ev.type
  if (
    type === 'PlaySound' ||
    type === 'Pong' ||
    type === 'Warden' ||
    type === 'SaveChunk' ||
    type === 'Opaque' ||
    type === 'EnvironmentSync' ||
    type === 'GameLoading' ||
    type === 'GameLogonSuccess' ||
    type === 'CompressionInfo' ||
    type === 'GameFlags' ||
    type === 'GameLogonAck'
  ) {
    return true
  }
  const activeNpcId = model.world.npcInteraction.npcId
  const uType = ev.unitType ?? ev.unit?.unitType
  const id = Number(
    ev.id ?? ev.unitId ?? ev.npcId ?? ev.npcUnitId ?? ev.unit?.id ?? 0,
  )
  // S2C 0x7C clears state 0x36 on self._states/_stats when targeting the local player, so only skip non-self units.
  if (type === 'UseSpecialItem') {
    const isSelfTarget =
      (uType === 0 || uType === 'player') && model.world.selfId !== 0 && id === model.world.selfId
    return !isSelfTarget
  }
  if (activeNpcId !== null && id > 0 && id === activeNpcId) {
    return false
  }
  const isMercOrPet = (): boolean => {
    if (id <= 0) return false
    const mercId =
      model.world.merc?.mercId ?? (model.world.merc as { unitId?: number } | null)?.unitId
    if (mercId !== undefined && id === mercId) return true
    if (model.world.pets && model.world.pets.has(id)) return true
    return false
  }
  if (type === 'Npc') {
    if (ev.kind === 'heal' || ev.kind === 'wantsInteract') {
      return id > 0 && !isMercOrPet()
    }
    return false
  }
  if (
    type === 'UnitMove' ||
    type === 'UnitMode' ||
    type === 'UnitOverlay' ||
    type === 'StateSet' ||
    type === 'StateEnd' ||
    type === 'StatSet' ||
    type === 'UnitReassign' ||
    type === 'SkillCast' ||
    type === 'UnitSkillEvent'
  ) {
    if (uType !== 'monster' && uType !== 1) {
      return false
    }
    return !isMercOrPet()
  }
  if (type === 'UnitAssign') {
    if (ev.isSelf) return false
    if (uType === 'monster' || uType === 1) {
      return !isMercOrPet()
    }
    return (
      uType === 'object' ||
      uType === 2 ||
      uType === 'missile' ||
      uType === 3 ||
      uType === 'tile' ||
      uType === 5
    )
  }
  if (type === 'UnitRemove') {
    if (uType === 'monster' || uType === 1) {
      return !isMercOrPet()
    }
    if (uType === 'object' || uType === 2) {
      return !model.world.npcInteraction.stashOpen && model.hudManager?.leftPanel !== 'stash'
    }
    return (
      uType === 'missile' ||
      uType === 3 ||
      uType === 'item' ||
      uType === 4 ||
      uType === 'tile' ||
      uType === 5
    )
  }
  return false
}

export function isFastPathVitalsEventImpl(
  model: any,
  ev:
    | {
        readonly type?: string | undefined
        readonly stat?: number | undefined
        readonly value?: number | undefined
        readonly life?: number | undefined
        readonly at?: { readonly x?: number | undefined; readonly y?: number | undefined } | undefined
        readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
      }
    | undefined,
): boolean {
  if (!ev) return false
  const hud = model.hudManager
  if (!hud || hud.maxHp <= 0) return false
  if (model.world.isDead || Boolean((hud as { isDead?: boolean }).isDead)) {
    return false
  }
  if (ev.type === 'LifeMana') {
    if ((ev.life ?? model.world.self.life) <= 0) return false
    const moved = Boolean(ev.at && ((ev.at.x ?? 0) !== 0 || (ev.at.y ?? 0) !== 0))
    if (
      moved &&
      (model.world.npcInteraction.npcId !== null ||
        Boolean(hud.worldPanels.npcMenu) ||
        hud.overheadSpeechBubbles.length > 0)
    ) {
      return false
    }
    return true
  }
  if (ev.type === 'StatSet') {
    const isSelfUnit =
      !ev.unit ||
      ((ev.unit.unitType === 'player' || ev.unit.unitType === 0) &&
        (ev.unit.id === model.world.selfId || model.world.selfId === 0))
    if (!isSelfUnit) return false
    const stat = ev.stat
    if (stat === 6) {
      if ((ev.value ?? 0) <= 0) return false
      return true
    }
    return stat === 8 || stat === 10 || stat === 26 || stat === 74
  }
  return false
}

export function syncVitalsFromWorldImpl(model: any): void {
  const hud = model.hudManager
  if (!hud) return
  const self = model.world.self
  const stats = self.stats
  if (self.charClass === null) {
    hud.maxHp = self.maxLife
    hud.maxMana = self.maxMana
    hud.maxStamina = self.maxStamina
  }
  const maxHp = hud.maxHp > 0 ? hud.maxHp : self.maxLife
  const maxMana = hud.maxMana > 0 ? hud.maxMana : self.maxMana
  const maxStamina = hud.maxStamina > 0 ? hud.maxStamina : self.maxStamina
  hud.hp = Math.max(0, Math.min(maxHp, self.life))
  hud.mana = Math.max(0, Math.min(maxMana, self.mana))
  if (hud.hotkeys && (self.hasManaState || maxMana > 0 || self.mana > 0)) {
    hud.hotkeys.currentMana = hud.mana
  }
  // D2Client.dll 0x6FAD78B0: remove `Math.min(maxStamina, self.stamina)` clamp so `cur > max` overflow
  // triggers blue bar & tooltip; split bar blue (136|180) from shrine-only tooltip blue (136).
  hud.stamina = Math.max(0, self.stamina)
  hud.isStaminaBlue = Boolean(self.states.has(136) || self.states.has(180))
  hud.isStaminaShrine = Boolean(self.states.has(136))
  hud.poisoned = self.states.has(2 /* STATE_POISON */)
  hud.healthPotActive = self.states.has(100 /* STATE_HEALTHPOT */)
  // D2Client.dll 0x6FAD7C54 & 0x6FAD7B04: D2Common#10973 reads TOTAL stat 74/26 (including state modifiers).
  hud.potionLifePercent = stats.get(74 /* STAT_HPREGEN */)
  hud.manaPotActive = self.states.has(106 /* STATE_MANAPOT */)
  hud.potionManaPercent = stats.get(26 /* STAT_MANARECOVERY */)
  ;(hud as any).isDead = model.world.isDead
  ;(hud.worldPanels as any).isDead = model.world.isDead
  hud.syncPublishedState()
}

export function applyQuestEventToPlayerQuestsImpl(
  model: any,
  ev: {
    readonly type?: string | undefined
    readonly source?: number | undefined
    readonly updateType?: number | undefined
    readonly unitId?: number | undefined
    readonly quests?: ArrayLike<number> | undefined
    readonly flags?: ArrayLike<number> | number | undefined
  },
): void {
  if (!ev || ev.type !== 'QuestState') return
  if (ev.source !== undefined && ev.source !== 0x28) return
  if (ev.source === 0x28 && ev.updateType !== undefined && ev.updateType !== 6) {
    const uType = ev.updateType === 4 || ev.updateType === 5 ? 'object' : 'monster'
    if (ev.unitId === undefined || !model.world.getUnit(uType, ev.unitId)) return
  }
  const incoming = (typeof ev.flags === 'object' && ev.flags !== null ? ev.flags : undefined) ?? ev.quests
  if (!incoming) return
  const copy = new Uint16Array(Math.max(48, model._playerQuests.length, incoming.length))
  copy.set(model._playerQuests)
  for (let i = 0; i < incoming.length; i++) {
    copy[i] = (incoming[i] ?? 0) & 0xffff
  }
  model._playerQuests = copy
}

export function syncFromWorldImpl(model: any, hud: HudManager): void {
  // D2Client.dll 0x6FB73540 (`InitUI`, tail-called by S2C 0x01 GameFlags handler `0x6FB5FA90`):
  // consume `world.gameFlagsInitUiSeq` on every game join to reset HUD panels, help overlay,
  // miniPanel, vital smoothers, reopen guard, and reload persisted Show HP/MP Text flags.
  const initUiSeq = Number(model.world.gameFlagsInitUiSeq ?? 0)
  const lastInitUiSeq = Number(model.lastConsumedGameFlagsInitUiSeq ?? 0)
  if (initUiSeq === 0 && lastInitUiSeq !== 0) {
    model.lastConsumedGameFlagsInitUiSeq = 0
  } else if (initUiSeq > 0 && initUiSeq !== lastInitUiSeq) {
    model.lastConsumedGameFlagsInitUiSeq = initUiSeq
    if (Array.isArray(model._pendingBeltUseByCol)) {
      model._pendingBeltUseByCol.fill(null)
    }
    if (model.lastItemGrantedSkills instanceof Set) {
      model.lastItemGrantedSkills.clear()
    }
    hud.resetForInitUi?.()
  }

  // S2C 0x62 InteractionStop unitType 2/4/6 (D2Client.dll 0x6faf941a -> push 0; push 1; call 0x6fb6e350):
  // __stdcall CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0) closes all cancelable HUD panels
  // (table 0x6fb809d8: Help 0x21, ShowItems 0x0d, Chat 0x05, side panels, NPC menus) AND Automap (0x0a).
  // Detach server-backed panel markers first so HudManager.closeAllPanels({ closeAutomap: true }) hides
  // them silently without emitting duplicate C2S cancel commands for an ended interaction.
  if (model.world.consumePendingCloseCancelablePanels?.()) {
    model.escapeMenuOpen = false
    model.activeWaypointUnitId = null
    model.waypointPacketSent = false
    model.pendingArtisanConfirmNpcId = null
    model.prevTradeActive = false
    model.prevTradeSessionActive = false
    model.prevNpc = model.world.npcInteraction
    model.playedAutoQuestStringIds?.clear?.()
    const prevLeft = hud.leftPanel as string
    const prevRight = hud.rightPanel as string
    hud.worldPanels.cancelCloseButton()
    if (prevLeft === 'vendor') {
      hud.worldPanels.clearVendorShop()
      model.lastSyncedVendorKey = null
    }
    if (
      prevLeft === 'vendor' ||
      prevLeft === 'stash' ||
      prevLeft === 'cube' ||
      prevLeft === 'orifice' ||
      prevLeft === 'waypoint' ||
      prevLeft === 'trade' ||
      prevLeft === 'imbue' ||
      prevLeft === 'add_sockets' ||
      prevLeft === 'personalize' ||
      prevLeft === 'hire'
    ) {
      hud.leftPanel = 'none'
    }
    // D2Client.dll 0x6fb6e38d..0x6fb6e3d5: reset hover/grid slot state if Stash (0x19) or Inventory (0x01) was open
    if (prevLeft === 'stash' || prevRight === 'inv') {
      hud.inventory.resetHoverAndGridState113c()
      hud.worldPanels.resetContainerHoverState113c()
    }
    // D2Client.dll 0x6fb809d8[0x21] === 1 (Help overlay), [0x0d] === 1 (ShowItems), [0x05] === 1 (Chat),
    // and arg1 bCloseAutomap === 1 closes Automap (0x0a).
    hud.helpOverlayOpen = false
    hud.worldPanels.npcMenu = null
    hud.worldPanels.closeNpcSpeech()
    hud.worldPanels.npcSpeech = null
    ;(hud.worldPanels as any).activeNpcId = null
    model.closeAutomap?.()
    // D2Client.dll 0x6FAF941A -> CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0):
    // model.closeAutomap() already closed Automap (0x0A) once; close remaining panels with setUiArg=false.
    hud.closeAllPanels({ closeAutomap: false, setUiArg: false })
  }

  const self = model.world.self
  const stats = self.stats

  // 0. Class: not ready until the server assigns it. No class-dependent panel state is synthesized before that.
  if (self.charClass !== null) {
    hud.setCharacterClass(resolveClassCode(self.charClass))
    const classNames = CLASS_ID_TO_NAMES[self.charClass as keyof typeof CLASS_ID_TO_NAMES]
    hud.charSheet.attrs.classNameEn = classNames.en
    hud.charSheet.attrs.classNameZh = classNames.zh
  }
  // #940 R2: mirror the container revision so the HUD repaint skip-gate can
  // tell "nothing any drawer reads has changed" without walking containers.
  hud.hudRevision =
    (model.world.containers as { hudRevision?: number }).hudRevision ??
    (model.world.containers as { revision?: number }).revision ??
    -1
  hud.inventory.updatePlayerContext({
    level: self.level,
    str: stats.get(D2StatId.Strength),
    dex: stats.get(D2StatId.Dexterity),
    classCode: self.charClass !== null ? resolveClassCode(self.charClass) : undefined,
    gameDifficulty: model.world.difficulty,
  })

  // 1. Vitals (globes & stamina bar): verbatim server values (0x18 / 0x95 / stats 6-11), absent = 0.
  hud.maxHp = self.maxLife
  hud.hp = Math.max(0, Math.min(self.maxLife, self.life))
  hud.maxMana = self.maxMana
  hud.mana = Math.max(0, Math.min(self.maxMana, self.mana))
  if (hud.hotkeys && (self.hasManaState || self.maxMana > 0 || self.mana > 0)) {
    hud.hotkeys.currentMana = hud.mana
  }
  hud.maxStamina = self.maxStamina
  hud.stamina = Math.max(0, self.stamina)
  hud.isStaminaBlue = Boolean(self.states.has(136) || self.states.has(180))
  hud.isStaminaShrine = Boolean(self.states.has(136))
  hud.poisoned = self.states.has(2 /* STATE_POISON */)
  hud.healthPotActive = self.states.has(100 /* STATE_HEALTHPOT */)
  hud.potionLifePercent = stats.get(74 /* STAT_HPREGEN */)
  hud.manaPotActive = self.states.has(106 /* STATE_MANAPOT */)
  hud.potionManaPercent = stats.get(26 /* STAT_MANARECOVERY */)

  // 2. Gold (stat 14 inventory gold, stat 15 stash gold).
  hud.inventory.gold = stats.get(D2StatId.Gold)
  hud.worldPanels.stashGold = stats.get(D2StatId.GoldBank)

  // 3. Containers (equipment, inventory, stash, cube, belt, cursor, merc equipment, trade items):
  // #940: Only rebuild container arrays/maps when container revision, in-place item digest,
  // player level, weapon swap set, artisan slot state, or store state actually changed.
  const containersRev =
    (model.world.containers as { hudRevision?: number; revision?: number }).hudRevision ??
    (model.world.containers as { revision?: number }).revision ??
    -1
  const containersDigest = model.computeHudContainersDigest()
  const isArtisanPanelOpen =
    hud.leftPanel === 'imbue' ||
    hud.leftPanel === 'add_sockets' ||
    hud.leftPanel === 'personalize' ||
    hud.leftPanel === 'orifice' ||
    (hud.worldPanels as any).activePanel === 'imbue' ||
    (hud.worldPanels as any).activePanel === 'add_sockets' ||
    (hud.worldPanels as any).activePanel === 'personalize' ||
    (hud.worldPanels as any).activePanel === 'orifice'
  const activeSlotItem = (hud.worldPanels as any).questRewardItem as UiInventoryItem | null
  const questRewardId = activeSlotItem ? activeSlotItem.id : null
  const npcInteractionForContainers = model.world.npcInteraction
  const npcWinForContainers = (
    npcInteractionForContainers.window !== 'none'
      ? npcInteractionForContainers.window
      : (npcInteractionForContainers.activeWindow ?? 'none')
  ) as string
  const storeOpen =
    npcInteractionForContainers.npcId !== null &&
    (npcWinForContainers === 'trade' || npcWinForContainers === 'gamble')
  const containersDirty =
    model.lastSyncedHudRef !== hud ||
    containersRev < 0 ||
    containersRev !== model.lastSyncedContainersRev ||
    containersDigest !== model.lastSyncedContainersDigest ||
    self.level !== model.lastSyncedPlayerLevel ||
    self.weaponSet !== model.lastSyncedWeaponSet ||
    isArtisanPanelOpen !== model.lastSyncedArtisanOpen ||
    questRewardId !== model.lastSyncedQuestRewardId ||
    storeOpen !== model.lastSyncedStoreOpen ||
    hud.inventory.gridItems !== model.lastSyncedGridItemsRef ||
    hud.worldPanels.stashItems !== model.lastSyncedStashItemsRef ||
    hud.worldPanels.cubeItems !== model.lastSyncedCubeItemsRef ||
    hud.inventory.cursorItem !== model.lastSyncedCursorItemRef ||
    model.cachedMercEquipped === null ||
    model.cachedMercEquipment === null

  if (containersDirty) {
    hud.inventory.weaponSwapSet = self.weaponSet === 1 ? 1 : 0
    for (const key of Object.keys(hud.inventory.equipped) as EquipSlotId[]) {
      delete hud.inventory.equipped[key]
    }
    hud.inventory.swapWeapons.weapon1 = null
    hud.inventory.swapWeapons.weapon2 = null
    for (const item of model.world.containers.equipment.values()) {
      const bodyLoc = item.bodyLoc || item.equippedSlot
      if (bodyLoc === 11) {
        hud.inventory.swapWeapons.weapon1 = model.toUiItem(item)
        continue
      }
      if (bodyLoc === 12) {
        hud.inventory.swapWeapons.weapon2 = model.toUiItem(item)
        continue
      }
      const slot = BODY_LOC_TO_EQUIP_SLOT[bodyLoc]
      if (slot) {
        hud.inventory.equipped[slot] = model.toUiItem(item)
      }
    }

    const placements: GridPlacement[] = [...model.world.containers.inventory.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.inventory.gridItems = placements
    model.lastSyncedGridItemsRef = placements
    model.lastSyncedVendorKey = null
  }

  // 4. Character Sheet attributes (server StatList + equipped armor & charm defense; absent stat = 0 in 1.13c).
  const attrs = hud.charSheet.attrs
  attrs.name = self.name
  attrs.level = self.level
  attrs.xp = self.experience
  attrs.nextLevelXp = nextLevelExperience(self.level)

  const predSnap = model.predictor?.getSnapshot()
  const isActivelyRunning = Boolean(
    (self.moving &&
      self.mode !== 2 &&
      (self.mode === 3 ||
        (model.hudManager ? model.hudManager.isRunning : self.runMode) ||
        self.mode === 1)) ||
      (predSnap?.moving && predSnap.running),
  )
  const combatStatRev =
    (stats as { combatRevision?: number; revision?: number }).combatRevision ??
    (stats as { revision?: number }).revision ??
    -1
  const statesAndSkillsHash = hashPlayerSkillsAndStates(self, model.world.skillHotkeys)
  const eqW1 = hud.inventory.equipped.weapon1
  const eqW2 = hud.inventory.equipped.weapon2
  const combatSkillsDirty =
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
    model.lastCombatSyncedRunning !== isActivelyRunning ||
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

  if (!combatSkillsDirty) {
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
  } else {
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
    const hardSkillLevels = new Map<number, number>()
    for (const [id, lvl] of self.skills.entries()) {
      if (lvl > 0) hardSkillLevels.set(id, lvl)
    }
    for (const [id, sl] of self.skillEntries.entries()) {
      const b = Math.max(0, Number((sl as any).baseLevel ?? sl.level ?? 0))
      if (b > 0) hardSkillLevels.set(id, b)
      else hardSkillLevels.delete(id)
    }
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

    const tot = (id: number) => playerAgg.total(id)
    const wost = (id: number) => playerAgg.withoutStates(id)
    const base = (id: number) => (typeof playerAgg.base === 'function' ? playerAgg.base(id) : ((self as any).stats?.getBase?.(id) ?? tot(id)))

    attrs.str = tot(0)
    attrs.baseStr = base(0)
    attrs.dex = tot(2)
    attrs.baseDex = base(2)
    attrs.vit = tot(3)
    attrs.baseVit = base(3)
    attrs.ene = tot(1)
    attrs.baseEne = base(1)

    const baseRawHp = base(7)
    attrs.baseMaxHp = baseRawHp > 0 ? Math.floor(baseRawHp / 256) : self.maxLife
    const hpBase =
      baseRawHp > 0
        ? Math.max(1, Math.floor(tot(7) / 256))
        : self.maxLife + Math.max(0, Math.floor(tot(7) / 256))
    attrs.maxHp = hpBase
    const baseRawMana = base(9)
    attrs.baseMaxMana = baseRawMana > 0 ? Math.floor(baseRawMana / 256) : self.maxMana
    const manaBase =
      baseRawMana > 0
        ? Math.max(0, Math.floor(tot(9) / 256))
        : self.maxMana + Math.max(0, Math.floor(tot(9) / 256))
    attrs.maxMana = manaBase
    const baseRawStamina = base(11)
    attrs.baseMaxStamina = baseRawStamina > 0 ? Math.floor(baseRawStamina / 256) : self.maxStamina
    const stamBase =
      baseRawStamina > 0
        ? Math.max(0, Math.floor(tot(11) / 256))
        : self.maxStamina + Math.max(0, Math.floor(tot(11) / 256))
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

    const finalBaseDef = tot(31) + Math.floor(attrs.dex / 4)

    let injectedSkinArmorPct = 0
    if (self.states.has(101)) {
      const list = self.stats.getStateStats(101) || []
      const lvl = list.find((s: any) => s.statId === 351)?.value || self.skillEntries?.get(117)?.level || 1
      const dLvl = self.skillEntries?.get(104)?.baseLevel || 0
      injectedSkinArmorPct = 25 + 15 * (lvl - 1) + dLvl * 15
    }

    // D2Client.dll 0x6FB6D994..0x6FB6D9CD: GetEquippedShield checks either hand (bodyLoc 4 or 5),
    // applies blue for armblue or (shield + Holy Shield state 101), then overrides with red for armred.
    const hasShield = playerAgg.equipment.some(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'armor',
    )
    if (!hasShield && self.states.has(101) && self.charClass === 3) injectedSkinArmorPct = 0
    const totalPct = injectedSkinArmorPct + tot(171)
    const overridePct = tot(182)

    let finalDef = finalBaseDef + Math.trunc((finalBaseDef * totalPct) / 100)
    if (overridePct < 0) {
      finalDef = finalDef + Math.trunc((finalDef * overridePct) / 100)
    }
    if (isActivelyRunning) finalDef = 0
    attrs.defense = Math.max(0, finalDef)
    // D2Client.dll 0x6FB6C520: STAT_ARMORCLASS_VS_HTH (33 / 0x21) added to defense hover hit calculation,
    // and [0x6FBA2188]/[0x6FBA218C] (both init to 0x13 fallen1) supply hover monster AR/defense/name/level.
    attrs.defenseVsHth = tot(33)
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
    attrs.lastMonsterClassId = trackedHoverId
    attrs.lastDefenseMonsterClassId = trackedDefId
    if (hoverMonStats) {
      attrs.lastMonsterName = lookupTbl(hoverMonStats.nameKey, sheetLang) ?? ''
      attrs.lastMonsterLevel = hoverMonStats.level
      attrs.lastMonsterDefense = hoverMonStats.defense
    }
    if (defMonStats) {
      attrs.lastDefenseMonsterName = lookupTbl(defMonStats.nameKey, sheetLang) ?? ''
      attrs.lastDefenseMonsterLevel = defMonStats.level
      attrs.lastMonsterAttackRating = defMonStats.attackRating
    }

    const isDefBlue = selfColorFlags.has('armblue') || (hasShield && self.states.has(101))
    attrs.defenseColor = selfColorFlags.has('armred') ? 'red' : isDefBlue ? 'blue' : 'white'
    attrs.baseDefense = wost(31) + Math.floor((attrs.baseDex ?? 0) / 4)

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
    attrs.maxFireRes = Math.min(95, 75 + tot(40))
    attrs.maxLightRes = Math.min(95, 75 + tot(42))
    attrs.maxColdRes = Math.min(95, 75 + tot(44))
    attrs.maxPoisonRes = Math.min(95, 75 + tot(46))

    attrs.fireRes = Math.max(-100, Math.min(tot(39) + diffPenalty, attrs.maxFireRes))
    attrs.coldRes = Math.max(-100, Math.min(tot(43) + diffPenalty, attrs.maxColdRes))
    attrs.lightRes = Math.max(-100, Math.min(tot(41) + diffPenalty, attrs.maxLightRes))
    attrs.poisRes = Math.max(-100, Math.min(tot(45) + diffPenalty, attrs.maxPoisonRes))
    attrs.uncappedFireRes = tot(39) + diffPenalty
    attrs.uncappedColdRes = tot(43) + diffPenalty
    attrs.uncappedLightRes = tot(41) + diffPenalty
    attrs.uncappedPoisonRes = tot(45) + diffPenalty
    attrs.poisonLengthPct = Math.max(25, 100 - diffPenalty - tot(110))
    attrs.curseRes = tot(109)
    attrs.maxCurseRes = 50
    attrs.curseLengthPct = Math.max(25, 100 - tot(109))
    attrs.baseFireRes = wost(39) + diffPenalty
    attrs.baseColdRes = wost(43) + diffPenalty
    attrs.baseLightRes = wost(41) + diffPenalty
    attrs.basePoisonRes = wost(45) + diffPenalty

    const setAttrColor = (stat: number, isBaseAttr: boolean): 'blue' | 'red' | 'white' => {
      const t = tot(stat)
      const w = isBaseAttr ? base(stat) : wost(stat)
      return t > w ? 'blue' : t < w ? 'red' : 'white'
    }

    attrs.fireResColor = selfColorFlags.has('rfred') ? 'red' : selfColorFlags.has('rfblue') ? 'blue' : undefined
    attrs.coldResColor = selfColorFlags.has('rcred') ? 'red' : selfColorFlags.has('rcblue') ? 'blue' : undefined
    attrs.lightResColor = selfColorFlags.has('rlred') ? 'red' : selfColorFlags.has('rlblue') ? 'blue' : undefined
    attrs.poisResColor = selfColorFlags.has('rpred') ? 'red' : selfColorFlags.has('rpblue') ? 'blue' : undefined
    attrs.strColor = setAttrColor(0, true)
    attrs.dexColor = setAttrColor(2, true)
    attrs.vitColor = setAttrColor(3, true)
    attrs.eneColor = setAttrColor(1, true)
    attrs.maxHpColor = setAttrColor(7, true)
    attrs.maxManaColor = setAttrColor(9, true)
    attrs.maxStaminaColor = setAttrColor(11, true)

    const buildArm = (loc: number): any => {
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
      return {
        weapon,
        component: loc === 4 ? 5 : loc === 5 ? 6 : 7,
        ethereal: Boolean(e.item.ethereal || (e.item.rawFlags && e.item.rawFlags & 0x400000)),
        canBeEquipped: true,
        isType: (tc: string) => itemCodeIsA(e.item.code, tc),
        localRaw: (statId: number) => {
          let sum = 0
          for (const st of e.localStats) {
            if (st.statId === statId && (st.param ?? 0) === 0) sum += st.value
          }
          return sum
        },
      }
    }

    const getHardLvl = (id: number): number => {
      const entry = self.skillEntries?.get(id)
      if (entry !== undefined) {
        return Math.max(0, Number(entry.baseLevel ?? entry.level ?? 0))
      }
      return Math.max(0, Number(self.skills?.get(id) ?? 0))
    }

    const isGenericAttackSkill = (id: number): boolean =>
      id === 0 || id === 1 || id === 2 || id === 4 || id === 5

    const resolveEffectiveSkillLvl = (id: number): number => {
      if (isGenericAttackSkill(id)) return 1
      const sl = playerAgg.effectiveSkillLevel(id)
      const serverBonus = Number(self.skillEntries?.get(id)?.bonus ?? 0)
      return Math.max(sl.effective ?? 0, (sl.hard ?? 0) + Math.max(0, serverBonus))
    }

    const buildSkill = (skillId: number): any => {
      const lvl = resolveEffectiveSkillLvl(skillId)
      const def = SKILLS_BY_ID[skillId] as any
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
          // #14 Power Strike: +20 + 18*(lvl-1)% AR
          toHitPercent = 20 + 18 * (lvl - 1)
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
          // #111 Vengeance: +20 + 10*(lvl-1)% AR, tri-elemental % of base weapon damage
          toHitPercent = 20 + 10 * (lvl - 1)
          const baseElem = 70 + 6 * (lvl - 1)
          const salvSynergy = 2 * getHardLvl(125)
          const firePct = baseElem + 10 * getHardLvl(100) + salvSynergy
          const coldPct = baseElem + 10 * getHardLvl(105) + salvSynergy
          const ltngPct = baseElem + 10 * getHardLvl(110) + salvSynergy
          damagePercent = firePct + coldPct + ltngPct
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
          // #270 Dragon Tail: +20 + 15*(lvl-1)% AR, +50 + 10*(lvl-1)% Fire Explosion (kick physical ED = 0)
          toHitPercent = 20 + 15 * (lvl - 1)
          damagePercent = 50 + 10 * (lvl - 1)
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
        skillId === 12 || skillId === 15 || skillId === 20 || skillId === 26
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
        // D2Client.dll 0x6FAE5167 (`descdam[24]` #266 Blade Fury): uses `Skills.txt SrcDam` (96)
        // unmodified even for 2-handed weapons (no 2H halving on client LCS; only #257 halves).
        if (skillId === 257) {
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
          const equipFirePct = playerAgg.flatSum(329, 0, ['item', 'charm', 'state'])
          const withSynMin = Math.floor((rawMin * (100 + fofSyn)) / 100)
          const withSynMax = Math.floor((rawMax * (100 + fofSyn)) / 100)
          skillElemMin = Math.floor((withSynMin * (100 + equipFirePct)) / 100)
          skillElemMax = Math.floor((withSynMax * (100 + equipFirePct)) / 100)
          skillElemType = 'fire'
          skillElemBreakdown = {
            spellType: 'fire',
            baseMin: rawMin,
            baseMax: rawMax,
            synergyBonusPct: fofSyn,
            withSynergyMin: withSynMin,
            withSynergyMax: withSynMax,
            masteryBonusPct: 0,
            equipSpellDamagePct: equipFirePct,
            auraBonusPct: 0,
            finalMin: skillElemMin,
            finalMax: skillElemMax,
          }
        } else if (def.eType && def.eType !== '') {
          const calcState = createInitialState(
            (resolveClassCode(self.charClass) ?? def.classCode ?? 'ama') as any,
          )
          for (const id of hardSkillLevels.keys()) {
            const h = getHardLvl(id)
            if (h > 0) calcState.hardPoints[id] = h
          }
          if (def.classCode === 'sor') {
            for (const mId of [61, 63]) {
              const effM = resolveEffectiveSkillLvl(mId)
              if (effM > 0) {
                const h = getHardLvl(mId)
                calcState.hardPoints[mId] = h
                calcState.specificSoftPoints[mId] = Math.max(0, effM - h)
              }
            }
          }
          const dmg = calculateDetailedDamage(calcState, def, lvl)
          if (dmg.hasDamage && dmg.finalMax > 0) {
            const masteryBonusPct = dmg.masteryMultiplier > 1 ? dmg.masteryBonusPct : 0
            const elemStatId = elemStatMap[def.eType]
            const equipSpellDamagePct =
              elemStatId !== undefined
                ? playerAgg.flatSum(elemStatId, 0, ['item', 'charm', 'state'])
                : 0
            const totalElemPct = masteryBonusPct + equipSpellDamagePct
            if (dmg.withSynergyMin256 !== undefined && dmg.withSynergyMax256 !== undefined) {
              const postMin256 = dmg.withSynergyMin256 + Math.trunc((dmg.withSynergyMin256 * totalElemPct) / 100)
              const postMax256 = dmg.withSynergyMax256 + Math.trunc((dmg.withSynergyMax256 * totalElemPct) / 100)
              if (dmg.streamFramesFactor !== undefined) {
                const div = dmg.streamDivisor ?? 1
                skillElemMin = Math.trunc((postMin256 * dmg.streamFramesFactor) / div) >> 8
                skillElemMax = Math.trunc((postMax256 * dmg.streamFramesFactor) / div) >> 8
              } else {
                skillElemMin = Math.floor(postMin256 / 256)
                skillElemMax = Math.floor(postMax256 / 256)
              }
            } else {
              skillElemMin = Math.floor((dmg.withSynergyMin * (100 + totalElemPct)) / 100)
              skillElemMax = Math.floor((dmg.withSynergyMax * (100 + totalElemPct)) / 100)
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
          const calcState = createInitialState((resolveClassCode(self.charClass) ?? def.classCode ?? 'sor') as any)
          for (const id of hardSkillLevels.keys()) {
            const h = getHardLvl(id)
            if (h > 0) calcState.hardPoints[id] = h
          }
          if (def.classCode === 'sor') {
            for (const mId of [61, 63]) {
              const effM = resolveEffectiveSkillLvl(mId)
              if (effM > 0) {
                const h = getHardLvl(mId)
                calcState.hardPoints[mId] = h
                calcState.specificSoftPoints[mId] = Math.max(0, effM - h)
              }
            }
          }
          const dmg = calculateDetailedDamage(calcState, def, lvl)
          if (dmg.hasDamage && dmg.finalMax > 0) {
            const masteryBonusPct = dmg.masteryMultiplier > 1 ? dmg.masteryBonusPct : 0
            const elemStatMap: Record<string, number> = {
              fire: 329,
              ltng: 330,
              cold: 331,
              pois: 332,
              mag: 357,
            }
            const elemStatId = def.eType ? elemStatMap[def.eType] : undefined
            const equipSpellDamagePct =
              elemStatId !== undefined ? playerAgg.flatSum(elemStatId, 0, ['item', 'charm', 'state']) : 0
            let auraBonusPct = 0
            if (skillId === 112 && (self.states.has(42) || self.rightSkill === 113)) {
              const list42 = self.stats.getStateStats(42) || []
              const state42Ed = list42.find((s: any) => s.statId === 25)?.value
              if (typeof state42Ed === 'number' && state42Ed > 0) {
                auraBonusPct = Math.floor(state42Ed / 2)
              } else {
                const concLvl = resolveEffectiveSkillLvl(113) || (self.states.has(42) ? 1 : 0)
                if (concLvl > 0) {
                  auraBonusPct = Math.floor((60 + 15 * (concLvl - 1)) / 2)
                }
              }
            }
            const totalSpellPct = masteryBonusPct + equipSpellDamagePct
            let afterMasteryMin: number
            let afterMasteryMax: number
            if (dmg.withSynergyMin256 !== undefined && dmg.withSynergyMax256 !== undefined) {
              // D2Client.dll 0x6FAE07B0 (`descdam[8]`): mastery + equip %elem stay in 256ths BEFORE
              // multiplying by `(ddamCalc1 || 1) * 25 / (ddamCalc2 || 1)` and shifting `>> 8`.
              const postMin256 = dmg.withSynergyMin256 + Math.trunc((dmg.withSynergyMin256 * totalSpellPct) / 100)
              const postMax256 = dmg.withSynergyMax256 + Math.trunc((dmg.withSynergyMax256 * totalSpellPct) / 100)
              if (dmg.streamFramesFactor !== undefined) {
                const div = dmg.streamDivisor ?? 1
                afterMasteryMin = Math.trunc((postMin256 * dmg.streamFramesFactor) / div) >> 8
                afterMasteryMax = Math.trunc((postMax256 * dmg.streamFramesFactor) / div) >> 8
              } else {
                afterMasteryMin = Math.floor(postMin256 / 256)
                afterMasteryMax = Math.floor(postMax256 / 256)
              }
            } else {
              afterMasteryMin = Math.floor((dmg.withSynergyMin * (100 + totalSpellPct)) / 100)
              afterMasteryMax = Math.floor((dmg.withSynergyMax * (100 + totalSpellPct)) / 100)
            }
            const finalMin = Math.floor((afterMasteryMin * (100 + auraBonusPct)) / 100)
            const finalMax = Math.floor((afterMasteryMax * (100 + auraBonusPct)) / 100)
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
        physToElemConvertPct: skillId === 20 ? 100 : 0,
        physToElemConvertType: skillId === 20 ? 'ltng' : undefined,
        spellDamage,
        spellBreakdown,
        magicConversionPct,
      }
    }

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
      { skillId: 127, itemType: 'swor', arStatId: 342, dmgStatId: 343, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 128, itemType: 'axe', arStatId: 342, dmgStatId: 343, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 129, itemType: 'blun', arStatId: 342, dmgStatId: 343, arBase: 28, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 134, itemType: 'pole', arStatId: 342, dmgStatId: 343, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 135, itemType: 'thro', arStatId: 345, dmgStatId: 346, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 136, itemType: 'spea', arStatId: 342, dmgStatId: 343, arBase: 30, arPerLvl: 8, dmgBase: 28, dmgPerLvl: 5 },
      { skillId: 252, itemType: 'h2h', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 10, dmgBase: 35, dmgPerLvl: 4, critMin: 0, critMax: 25 },
      { skillId: 252, itemType: 'h2h2', arStatId: 342, dmgStatId: 343, critStatId: 344, arBase: 30, arPerLvl: 10, dmgBase: 35, dmgPerLvl: 4, critMin: 0, critMax: 25 },
    ]
    const masteries: Array<{ statId: 342 | 343 | 344 | 345 | 346 | 347; itemType: string; value: number }> = []
    for (const m of masteryDefs) {
      if ((hardSkillLevels.get(m.skillId) ?? 0) <= 0) continue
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
          get: (st: number) => s.stats.get(st),
          entries: (st: number) =>
            s.stats
              .entries()
              .filter((e) => e.statId === st)
              .map((e) => ({ layer: e.param ?? 0, value: e.value })),
        }
      })
    if (self.states.has(31) && !combatLists.some((l) => l.kind === 'state' && l.get(101) > 0 && l.get(58) > 0)) {
      const venomLvl = Math.max(1, resolveEffectiveSkillLvl(278) || 1)
      const bandAdd =
        Math.min(Math.max(0, venomLvl - 1), 7) * 6 +
        Math.min(Math.max(0, venomLvl - 8), 8) * 8 +
        Math.min(Math.max(0, venomLvl - 16), 6) * 10 +
        Math.min(Math.max(0, venomLvl - 22), 6) * 12 +
        Math.max(0, venomLvl - 28) * 14
      const vMinRate = (24 + bandAdd) << 6
      const vMaxRate = (32 + bandAdd) << 6
      combatLists.push({
        kind: 'state',
        get: (st: number) => (st === 57 ? vMinRate : st === 58 ? vMaxRate : st === 101 ? 10 : 0),
      })
    }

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
        list101.find((s: any) => s.statId === 351)?.value || resolveEffectiveSkillLvl(117) || 1,
      )
      // Skills.txt #117 Holy Shield: MinDam=3, MaxDam=6, MinLevDam=[2,3,4,4,4], MaxLevDam=[2,3,4,4,4]
      holyShieldFlatBonus = {
        min: evaluateLevelBand(3, [2, 3, 4, 4, 4], hsLvl),
        max: evaluateLevelBand(6, [2, 3, 4, 4, 4], hsLvl),
      }
    }

    const cInput: any = {
      charClass: resolveClassCode(self.charClass),
      clvl: playerAgg.level,
      toHitFactor: CANONICAL_CHARSTATS[resolveClassCode(self.charClass)]?.toHitFactor ?? 0,
      strength: tot(0),
      dexterity: tot(2),
      dexterityWithoutStates: wost(2),
      lists: combatLists,
      rightArm: buildArm(4),
      leftArm: buildArm(5),
      primaryArm: buildArm(4)?.weapon ? 'right' : buildArm(5)?.weapon ? 'left' : null,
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
      hasStateColorFlag: (flag: any) => selfColorFlags.has(flag),
      hasState: (stateId: number) => self.states.has(stateId),
      leftSkill: buildSkill(self.leftSkill),
      rightSkill: buildSkill(self.rightSkill),
    }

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

    attrs.leftSkillId = self.leftSkill
    attrs.rightSkillId = self.rightSkill
    attrs.attackRating = cStats?.left?.attackRating ?? 0
    attrs.leftAttackRating = cStats?.left?.attackRating ?? 0
    attrs.baseAttackRating = cStats?.left?.baseAttackRating ?? 0
    attrs.rightAttackRating = cStats?.right?.attackRating ?? 0
    attrs.baseRightAttackRating = cStats?.right?.baseAttackRating ?? 0

    // 1.13c Block Chance (`D2Common.dll #10212` `UNITS_GetBlockRate` @ `0x6FD87BE0` & `0x6FB6C430` Weapon Block `#263`)
    const shieldEq = playerAgg.equipment.find(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'armor',
    )
    if (shieldEq) {
      const classBlockFactor = CANONICAL_CHARSTATS[resolveClassCode(self.charClass)].blockFactor
      const armorBlock = Number(shieldEq.row.text('block')) || 0
      let holyShieldBlock = 0
      if (self.states.has(101)) {
        const hsLvl = Math.max(1, resolveEffectiveSkillLvl(117) || 1)
        holyShieldBlock = computeDiminishingReturns(10, 40, hsLvl)
      }
      const totalShieldBlock = armorBlock + classBlockFactor + tot(20) + holyShieldBlock
      const clvl = Math.max(1, playerAgg.level || 1)
      attrs.shieldBaseBlock = totalShieldBlock
      attrs.blockChance =
        model.world.expansion === false
          ? Math.min(75, Math.max(0, totalShieldBlock))
          : Math.min(
              75,
              Math.max(0, Math.floor((totalShieldBlock * Math.max(0, attrs.dex - 15)) / (clvl * 2))),
            )
    } else {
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
    attrs.fireAbsorbFlat = tot(143)
    attrs.fireAbsorbPct = tot(142)
    attrs.coldAbsorbFlat = tot(149)
    attrs.coldAbsorbPct = tot(148)
    attrs.lightAbsorbFlat = tot(145)
    attrs.lightAbsorbPct = tot(144)
    attrs.magicAbsorbFlat = tot(147)
    attrs.magicAbsorbPct = tot(146)

    attrs.drFlat = tot(34)
    attrs.drPct = tot(36)
    attrs.mdrFlat = tot(35)
    attrs.mdrPct = tot(37)
    attrs.atdPhys = tot(78)
    attrs.atdLight = tot(128)

    attrs.fireMasteryPct = tot(329)
    attrs.coldMasteryPct = tot(331)
    attrs.lightMasteryPct = tot(330)
    attrs.poisonMasteryPct = tot(332)
    attrs.magicMasteryPct = tot(357)
    attrs.firePiercePct = tot(333)
    attrs.coldPiercePct = tot(335)
    attrs.lightPiercePct = tot(334)
    attrs.poisonPiercePct = tot(336)
    attrs.magicPiercePct = tot(358)

    const toHitFactor = CANONICAL_CHARSTATS[resolveClassCode(self.charClass)]?.toHitFactor ?? 0
    attrs.baseArDex = Math.max(0, (attrs.dex - 7) * 5 + toHitFactor)
    attrs.baseArEquip = tot(19)
    attrs.baseDefDex = Math.floor(attrs.dex / 4)
    attrs.baseDefEquip = tot(31)
    attrs.baseDmg1hMin = tot(21)
    attrs.baseDmg1hMax = tot(22)
    attrs.baseDmg2hMin = tot(23)
    attrs.baseDmg2hMax = tot(24)

    attrs.fcr = tot(105)
    attrs.fbr = tot(102) + (self.states.has(101) ? 50 : 0)
    attrs.fhr = tot(99)
    attrs.frw = tot(96)
    attrs.arPct = tot(119)
    attrs.ias = tot(93)

    const activeWeaponEq = playerAgg.equipment.find(
      (x) => (x.bodyLoc === 4 || x.bodyLoc === 5) && x.baseTable === 'weapons',
    )
    const hitClass = activeWeaponEq ? (activeWeaponEq.row.text('hit class') || '').trim().toLowerCase() : ''
    attrs.weaponWsm = activeWeaponEq ? Number(activeWeaponEq.row.text('speed')) || 0 : 0
    attrs.weaponClass = activeWeaponEq ? (activeWeaponEq.row.text('wclass') || '').trim().toLowerCase() : ''
    attrs.isOneHandSwinging = hitClass === '1hss' || hitClass === '1hsl'
    attrs.isSpearOrStaff = activeWeaponEq
      ? itemCodeIsA(activeWeaponEq.item.code, 'spea') || itemCodeIsA(activeWeaponEq.item.code, 'staf')
      : false
    attrs.werewolfState = self.states.has(139)
    attrs.werebearState = self.states.has(140)
    // States.txt 176 `monsterset` (Vampire morph); 65 is the Amazon `dodge` passive state.
    attrs.vampireState = self.states.has(176)
    attrs.skillEias = tot(68)

    attrs.crushingBlow = tot(136)
    attrs.openWounds = tot(135)
    attrs.openWoundsFlat = 0
    attrs.deadlyStrike = tot(141)

    const csLvl = (hardSkillLevels.get(9) ?? 0) > 0 ? resolveEffectiveSkillLvl(9) : 0
    const amaCrit =
      csLvl > 0 ? computeDiminishingReturns(5, 80, csLvl) : 0
    let masteryCrit = 0
    if (activeWeaponEq) {
      for (const m of masteries) {
        if ((m.statId === 344 || m.statId === 347) && itemCodeIsA(activeWeaponEq.item.code, m.itemType)) {
          masteryCrit = Math.max(masteryCrit, m.value)
        }
      }
    }
    attrs.criticalStrike = amaCrit + Math.trunc(((100 - amaCrit) * masteryCrit) / 100)

    attrs.lifeLeech = tot(60)
    attrs.manaLeech = tot(62)
    // Pierce is Skills.txt #33 (dm12 10..100); #23 is Penetrate.
    const pierceLvl = (hardSkillLevels.get(33) ?? 0) > 0 ? resolveEffectiveSkillLvl(33) : 0
    const amaPierce = pierceLvl > 0 ? computeDiminishingReturns(10, 100, pierceLvl) : 0
    attrs.projectilePierce = tot(156) + amaPierce
    attrs.lifeAfterKill = tot(86)
    attrs.manaAfterKill = tot(138)

    attrs.addedPhysDmg = tot(111)
    attrs.addedMagicMin = tot(52)
    attrs.addedMagicMax = tot(53)
    attrs.addedFireMin = tot(48)
    attrs.addedFireMax = tot(49)
    attrs.addedColdMin = tot(54)
    attrs.addedColdMax = tot(55)
    attrs.addedLightMin = tot(50)
    attrs.addedLightMax = tot(51)
    const poisMinRate = tot(57)
    const poisMaxRate = tot(58)
    const poisLenFrames = tot(59)
    const poisCount = Math.max(1, tot(326))
    const avgPoisFrames = poisLenFrames > 0 ? Math.trunc(poisLenFrames / poisCount) : 0
    attrs.addedPoisonMin = avgPoisFrames > 0 ? Math.trunc((poisMinRate * avgPoisFrames + 128) / 256) : 0
    attrs.addedPoisonMax = avgPoisFrames > 0 ? Math.trunc((poisMaxRate * avgPoisFrames + 128) / 256) : 0
    attrs.addedPoisonSec = avgPoisFrames > 0 ? Number((avgPoisFrames / 25).toFixed(1)) : 0

    attrs.magicFind = tot(80)
    attrs.goldFind = tot(79)
    attrs.stashGold = stats.get(D2StatId.GoldBank)
  } else {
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
  const eqW1 = hud.inventory.equipped.weapon1
  const eqW2 = hud.inventory.equipped.weapon2
  const readEqItemStat = (eqItem: any, statId: number): number => {
    const statsList = eqItem?.rawItem?.stats ?? eqItem?.stats
    if (!Array.isArray(statsList)) return 0
    let sum = 0
    for (const s of statsList) {
      if ((s?.statId ?? s?.id) === statId) sum += Number(s.value) || 0
    }
    return sum
  }
  const readEqItemQty = (eqItem: any): number | undefined => {
    if (!eqItem) return undefined
    const statsList = eqItem?.rawItem?.stats ?? eqItem?.stats
    if (Array.isArray(statsList)) {
      const q = statsList.find((s: any) => (s?.statId ?? s?.id) === 70)
      if (q !== undefined) return Number(q.value) || 0
    }
    if (typeof eqItem.quantity === 'number') return eqItem.quantity
    if (typeof eqItem.rawItem?.quantity === 'number') return eqItem.rawItem.quantity
    return undefined
  }
  const weaponState = {
    rightHandCode: eqW1?.code ?? null,
    rightHandType: ((eqW1 as any)?.rawItem?.base?.type ?? (eqW1 as any)?.subType ?? null) as string | null,
    leftHandCode: eqW2?.code ?? null,
    leftHandType: ((eqW2 as any)?.rawItem?.base?.type ?? (eqW2 as any)?.subType ?? null) as string | null,
    rightHandQuantity: readEqItemQty(eqW1),
    leftHandQuantity: readEqItemQty(eqW2),
    rightHandHasMagicArrow: readEqItemStat(eqW1, 157) > 0,
    leftHandHasMagicArrow: readEqItemStat(eqW2, 157) > 0,
    rightHandHasThrowableStat: readEqItemStat(eqW1, 125) > 0,
    leftHandHasThrowableStat: readEqItemStat(eqW2, 125) > 0,
    charClass: self.charClass,
  }

  if (containersDirty) {
    const scrollCounts = new Map<number, number>()
    const carriedContainers = [
      ...model.world.containers.inventory.values(),
      ...model.world.containers.belt.values(),
    ]
    for (const item of carriedContainers) {
      const code = (item.code ?? '').trim().toLowerCase()
      const scrollSkillId =
        code === 'isc' ? 217 : code === 'ibk' ? 218 : code === 'tsc' ? 219 : code === 'tbk' ? 220 : null
      if (scrollSkillId === null) continue
      const statQty = item.stats?.find((s: any) => (s.statId ?? (s as any).id) === 70)?.value
      const qty =
        typeof (item as any).quantity === 'number'
          ? (item as any).quantity
          : typeof (item as any).stack === 'number'
            ? (item as any).stack
            : statQty !== undefined
              ? statQty
              : 1
      if (qty > 0) {
        scrollCounts.set(scrollSkillId, (scrollCounts.get(scrollSkillId) ?? 0) + qty)
      }
    }
    model.cachedScrollCounts = scrollCounts
  }
  const scrollCounts: Map<number, number> = model.cachedScrollCounts

  const prevUnspent = hud.skillTree.unspentSkillPoints
  const nextUnspent = stats.get(D2StatId.NewSkills)
  hud.skillTree.unspentSkillPoints = nextUnspent
  if (nextUnspent !== prevUnspent && model.world?.waitingForSkillUpdate) {
    model.world.waitingForSkillUpdate = false
  }
  hud.skillTree.characterLevel = self.level
  hud.skillTree.hardPoints.clear()
  hud.skillTree.bonusLevels.clear()
  hud.hotkeys.setAvailableSkills([])
  hud.hotkeys.weaponEquipState = weaponState
  hud.hotkeys.setActiveStates?.(self.states)
  hud.hotkeys.clearWeaponUsability?.()
  const selfDeactivatedSkills =
    typeof model.world.getUnit === 'function' && model.world.selfId !== 0
      ? model.world.getUnit('player', model.world.selfId)?.deactivatedItemIds
      : undefined
  const preaggSkillBonuses =
    classCode &&
    (self.skillEntries.size > 0 ||
      (self.defaultSkills?.size ?? 0) > 0 ||
      model.world.containers.equipment.size > 0 ||
      model.world.containers.inventory.size > 0)
      ? preaggregateEquipmentSkillBonuses(
          model.world.containers,
          stats,
          self.weaponSet === 1 ? 1 : 0,
          self.level,
          classCode,
          selfDeactivatedSkills,
        )
      : null

  // 1.13c Equipment Charged Skills (`stat 204` / `Properties.txt` `charged`, `D2Client.dll` `0x6FAC8D31` / `0x6FAEE7F0`):
  // Player stat-giving body locations are 1..10; 11/12 (inactive weapon-swap set) never grant charged skills.
  // Per `D2Client.dll 0x6FAEE7F0`, 0-charge equipped item skills remain on the skill list and render
  // red-tinted in Speedbar Row 4 (`0x6FAEDA60`), while `depletedChargedSkillIds` tracks 0-charge skills.
  const activeChargedBySkill = new Map<number, DecodedChargedSkillEntry>()
  const depletedChargedBySkill = new Map<number, DecodedChargedSkillEntry>()
  const depletedChargedSkillIds = new Set<number>()
  const collectChargedFromItem = (item: ItemData): void => {
    for (const cs of extractItemChargedSkills113c(item)) {
      if (cs.charges <= 0) {
        if (!activeChargedBySkill.has(cs.skillId)) {
          depletedChargedSkillIds.add(cs.skillId)
          const prevDep = depletedChargedBySkill.get(cs.skillId)
          if (!prevDep || cs.level > prevDep.level) {
            depletedChargedBySkill.set(cs.skillId, cs)
          }
        }
        continue
      }
      depletedChargedSkillIds.delete(cs.skillId)
      depletedChargedBySkill.delete(cs.skillId)
      const prev = activeChargedBySkill.get(cs.skillId)
      if (!prev || cs.level > prev.level || (cs.level === prev.level && cs.charges > prev.charges)) {
        activeChargedBySkill.set(cs.skillId, cs)
      }
    }
  }
  for (const item of model.world.containers.equipment.values()) {
    if (item.identified === false || isItemInactive113c(item) || selfDeactivatedSkills?.has(item.id)) continue
    const bodyLoc = item.bodyLoc || item.equippedSlot || 0
    if (bodyLoc === 11 || bodyLoc === 12) continue
    collectChargedFromItem(item)
    const socketChildren = model.world.containers.sockets?.get(item.id)
    if (socketChildren) {
      for (const child of socketChildren) {
        if (child.identified === false || isItemInactive113c(child)) continue
        collectChargedFromItem(child)
      }
    }
  }

  const prevEquipmentChargedSkills: Set<number> =
    model.lastEquipmentChargedSkills instanceof Set
      ? new Set(model.lastEquipmentChargedSkills)
      : new Set<number>()
  for (const oldSkillId of prevEquipmentChargedSkills) {
    if (!activeChargedBySkill.has(oldSkillId)) {
      if (self.skillCharges instanceof Map) {
        self.skillCharges.delete(oldSkillId)
      }
      hud.hotkeys.deleteSkillCharges?.(oldSkillId)
    }
  }
  for (const depSkillId of depletedChargedSkillIds) {
    if (!activeChargedBySkill.has(depSkillId)) {
      if (self.skillCharges instanceof Map) {
        self.skillCharges.delete(depSkillId)
      }
      hud.hotkeys.deleteSkillCharges?.(depSkillId)
    }
  }
  const nextEquipmentChargedSkills = new Set<number>()
  for (const [chgSkillId, cs] of activeChargedBySkill.entries()) {
    nextEquipmentChargedSkills.add(chgSkillId)
    if (self.skillCharges instanceof Map) {
      self.skillCharges.set(chgSkillId, cs.charges)
    }
  }
  model.lastEquipmentChargedSkills = nextEquipmentChargedSkills

  const prevItemGrantedSkills: Set<number> =
    model.lastItemGrantedSkills instanceof Set
      ? new Set(model.lastItemGrantedSkills)
      : new Set<number>()
  const nextItemGrantedSkills = new Set<number>()
  const mergedSkillEntries = new Map<number, { level: number; baseLevel?: number; bonus?: number }>()
  for (const [skillId, sl] of self.skillEntries.entries()) {
    mergedSkillEntries.set(skillId, sl)
  }
  if (preaggSkillBonuses && classCode) {
    for (const [oskillId, val] of preaggSkillBonuses.oskills.entries()) {
      if (val > 0 && SKILLS_BY_ID[oskillId]) {
        nextItemGrantedSkills.add(oskillId)
        if (!mergedSkillEntries.has(oskillId)) {
          mergedSkillEntries.set(oskillId, { level: 0, baseLevel: 0, bonus: 0 })
        }
      }
    }
    for (const [singleId, val] of preaggSkillBonuses.singleSkills.entries()) {
      if (val > 0 && SKILLS_BY_ID[singleId]?.classCode === classCode) {
        nextItemGrantedSkills.add(singleId)
        if (!mergedSkillEntries.has(singleId)) {
          mergedSkillEntries.set(singleId, { level: 0, baseLevel: 0, bonus: 0 })
        }
      }
    }
  }
  for (const [scrollSkillId, qty] of scrollCounts.entries()) {
    if (qty > 0) nextItemGrantedSkills.add(scrollSkillId)
  }
  model.lastItemGrantedSkills = nextItemGrantedSkills

  // Enhancement row (display only): equipment-granted non-class passives (oskill, stat 97) and item auras
  // (stat 151) that the 1.13c Speedbar never lists. See `GrantedSkillEntry` in ui/hotkeys.ts.
  // State +All Skills not mirrored in the stat list: Skill Shrine (+2) and Battle Command (+1), as for default skills.
  const grantedStateAllSkills =
    (self.states.has(134) ? 2 : 0) +
    (self.states.has(51) && !(self.stats.getStateStats(51)?.some((s: any) => s.statId === 127)) ? 1 : 0)
  const grantedPassives: GrantedSkillEntry[] = []
  for (const [skillId, sl] of mergedSkillEntries.entries()) {
    const tableMeta = getSkillTableMeta(skillId)
    if (!tableMeta || !tableMeta.skilldesc) {
      throw new Error(`[hud-model] Missing canonical skills.txt/skilldesc.txt metadata for skillId=${skillId}`)
    }
    const hard = Math.max(0, sl.baseLevel ?? sl.level)
    const hasDirectSkillGrant =
      (sl.bonus ?? 0) > 0 ||
      Boolean(
        preaggSkillBonuses &&
          ((classCode &&
            SKILLS_BY_ID[skillId]?.classCode === classCode &&
            (preaggSkillBonuses.singleSkills.get(skillId) ?? 0) > 0) ||
            (preaggSkillBonuses.oskills.get(skillId) ?? 0) > 0),
      ) ||
      Boolean(
        stats &&
          ((classCode &&
            SKILLS_BY_ID[skillId]?.classCode === classCode &&
            stats.get(107, skillId) > 0) ||
            stats.get(97, skillId) > 0),
      )
    const equipBonus =
      classCode && preaggSkillBonuses && (hard > 0 || hasDirectSkillGrant || skillId < 6)
        ? resolvePreaggregatedSkillBonus(skillId, classCode, preaggSkillBonuses, stats)
        : 0
    const bonus =
      hard > 0 || hasDirectSkillGrant || skillId < 6
        ? computeTotalSkillBonus(sl.bonus, equipBonus)
        : 0
    if (hard > 0) hud.skillTree.hardPoints.set(skillId, hard)
    if (bonus > 0) hud.skillTree.bonusLevels.set(skillId, bonus)
    if (isPassiveSkill(skillId)) {
      // Non-class passive granted by equipment (`item_nonclassskill`): level = hard + all equipment / state
      // bonuses (`+All Skills`, tab, elemental, oskill) exactly as SKILLS_GetSkillLevel resolves oskills.
      const oskillGrant = (preaggSkillBonuses?.oskills.get(skillId) ?? 0) + Math.max(0, stats?.get(97, skillId) ?? 0)
      const grantedLevel = hard + bonus + (oskillGrant > 0 ? grantedStateAllSkills : 0)
      if (grantedLevel > 0 && oskillGrant > 0 && SKILLS_BY_ID[skillId]?.classCode !== classCode) {
        grantedPassives.push({
          skillId,
          level: grantedLevel,
          kind: 'item-passive',
          name: getSkillName(skillId, 'ENG'),
          nameZh: getSkillName(skillId, 'CHI'),
        })
      }
      continue
    }
    if (tableMeta.listRow < 0) continue
    const weaponOnlyUsable = canUseSkillWithWeapon(skillId, weaponState)
    const weaponUsable = canUseSkillWithWeapon(skillId, weaponState, self.states)
    hud.hotkeys.setSkillWeaponUsable?.(skillId, weaponUsable)
    if ((skillId === 2 || skillId === 4) && !weaponOnlyUsable) continue
    const effSkillLevel = hard + bonus
    if (effSkillLevel <= 0 && activeChargedBySkill.has(skillId)) continue
    // Equipment charges (`stat 204`) belong to the item's own skill node, never to the player's learned skill:
    // the native entry only carries scroll/tome counts, the charged copy is emitted separately below (issue #289).
    const isEquipmentChargedSkill =
      activeChargedBySkill.has(skillId) ||
      depletedChargedSkillIds.has(skillId) ||
      prevEquipmentChargedSkills.has(skillId)
    const charges =
      self.skillQuantities?.get(skillId) ??
      (isEquipmentChargedSkill ? undefined : self.skillCharges?.get(skillId)) ??
      scrollCounts.get(skillId)
    if (effSkillLevel <= 0 && (charges === undefined || charges <= 0)) continue
    const genericEntry = createCanonicalGenericSkillEntry(skillId, charges)
    if (genericEntry) {
      hud.hotkeys.addOrUpdateSkill(genericEntry)
      if (charges !== undefined) {
        hud.hotkeys.setSkillCharges(skillId, charges)
      }
      continue
    }
    const catalogEntry = SKILLS_BY_ID[skillId]
    if (!catalogEntry) continue
    const isStandaloneCharged = effSkillLevel <= 0 && charges !== undefined && charges > 0
    hud.hotkeys.addOrUpdateSkill({
      skillId,
      name: getSkillName(skillId, 'ENG'),
      nameZh: getSkillName(skillId, 'CHI'),
      level: effSkillLevel > 0 ? effSkillLevel : 1,
      manaCost: effSkillLevel > 0 ? calculateManaCost(catalogEntry, effSkillLevel) : 0,
      leftUsable: isLeftUsableSkill(skillId),
      rightUsable: true,
      isAura: isAuraSkill(skillId),
      listRow: isStandaloneCharged ? 4 : tableMeta.listRow,
      reqlevel: catalogEntry.reqlevel,
      ...(isStandaloneCharged ? { isItemSkill: true } : {}),
      ...(charges !== undefined ? { charges } : {}),
    })
    if (charges !== undefined) {
      hud.hotkeys.setSkillCharges(skillId, charges)
    }
  }

  // D2Common.#10506 (0x6FDA2660) + #10306 (0x6FDA05C0): client default skills (0..5, 217..220)
  // are initialized with nSkillLevel = 1 and nCharges = -1, so SKILLS_GetSkillLevel(bTotal = 1)
  // adds item_allskills (127, incl. Battle Command state 51) + Skill Shrine state 134 (+2) + oskill/singleSkill.
  if (self.defaultSkills) {
    const shrineBonus = self.states.has(134) ? 2 : 0
    const bcFallbackBonus =
      self.states.has(51) && !(self.stats.getStateStats(51)?.some((s: any) => s.statId === 127))
        ? 1
        : 0
    for (const [defId, defLvl] of self.defaultSkills.entries()) {
      if (defLvl <= 0 || hud.skillTree.hardPoints.has(defId)) continue
      hud.skillTree.hardPoints.set(defId, defLvl)
      const defEquipBonus =
        classCode && preaggSkillBonuses
          ? resolvePreaggregatedSkillBonus(defId, classCode, preaggSkillBonuses, stats)
          : 0
      const defBonus = Math.max(0, defEquipBonus + shrineBonus + bcFallbackBonus)
      if (defBonus > 0) {
        hud.skillTree.bonusLevels.set(defId, defBonus)
      }
    }
  }

  // 1.13c keeps an item's charged skill as its own `D2SkillStrc` node (`dwOwnerGUID` = item GUID), separate from
  // the player's learned skill of the same id. Per `D2Client.dll 0x6FAEE7F0`, ALL equipped charged skills
  // (including 0-charge depleted items, which `0x6FAEDA60` tints red) render in Speedbar Row 4.
  const allEquippedChargedEntries: DecodedChargedSkillEntry[] = [
    ...activeChargedBySkill.values(),
    ...depletedChargedBySkill.values(),
  ]
  for (const cs of allEquippedChargedEntries) {
    if (isPassiveSkill(cs.skillId)) continue
    const tableMeta = getSkillTableMeta(cs.skillId)
    if (tableMeta && tableMeta.listRow < 0) continue
    const weaponUsable = canUseSkillWithWeapon(cs.skillId, weaponState, self.states)
    hud.hotkeys.setSkillWeaponUsable?.(cs.skillId, weaponUsable)
    hud.hotkeys.deleteSkillCharges?.(cs.skillId)
    // A charged copy without a real owner GUID would alias the native `(skillId, 0xFFFFFFFF)` key.
    if (((cs.itemId ?? 0xffffffff) >>> 0) === 0xffffffff && hud.hotkeys.findNativeSkillEntry?.(cs.skillId)) continue
    const catalogEntry = SKILLS_BY_ID[cs.skillId]
    if (!catalogEntry) continue
    hud.hotkeys.addOrUpdateSkill({
      skillId: cs.skillId,
      name: getSkillName(cs.skillId, 'ENG'),
      nameZh: getSkillName(cs.skillId, 'CHI'),
      level: cs.level,
      manaCost: 0,
      leftUsable: isLeftUsableSkill(cs.skillId),
      rightUsable: true,
      isAura: isAuraSkill(cs.skillId),
      charges: cs.charges,
      maxCharges: cs.maxCharges,
      listRow: 4,
      reqlevel: catalogEntry.reqlevel,
      isItemSkill: true,
      itemId: cs.itemId,
    })
  }

  // Item auras (`item_aura`, stat 151): same-aura grants from several items stack, and the level is the item
  // level only — never raised by +All Skills / +Class Skills / oskill bonuses.
  const grantedAuras: GrantedSkillEntry[] = []
  for (const [auraSkillId, auraLevel] of preaggSkillBonuses?.itemAuras ?? new Map<number, number>()) {
    if (auraLevel <= 0) continue
    grantedAuras.push({
      skillId: auraSkillId,
      level: auraLevel,
      kind: 'item-aura',
      name: getSkillName(auraSkillId, 'ENG'),
      nameZh: getSkillName(auraSkillId, 'CHI'),
    })
  }
  grantedAuras.sort((a, b) => a.skillId - b.skillId)
  grantedPassives.sort((a, b) => a.skillId - b.skillId)
  hud.hotkeys.setGrantedSkills?.([...grantedAuras, ...grantedPassives])

  const hasEquippedThrowing =
    Boolean(weaponState.rightHandCode || weaponState.leftHandCode) &&
    handsGrantThrowSkill113c(2, weaponState)
  if (
    mergedSkillEntries.size > 0 ||
    activeChargedBySkill.size > 0 ||
    scrollCounts.size > 0 ||
    hasEquippedThrowing
  ) {
    if (!hud.hotkeys.availableSkills.some((s) => s.skillId === 0)) {
      const atkEntry = createCanonicalGenericSkillEntry(0)
      if (atkEntry) hud.hotkeys.addOrUpdateSkill(atkEntry)
    }
    if (hasEquippedThrowing) {
      // D2Client.dll 0x6FAEE6AC..0x6FAEE757: read STAT_QUANTITY (70 / 0x46) from equipped throwing weapon
      const equippedItems113c = Array.from(
        (model.world.containers.equipment as ReadonlyMap<number, ItemData>).values(),
      )
      const rhThrowItem = equippedItems113c.find(
        (it: ItemData) => (it.bodyLoc === 4 || it.equippedSlot === 4) && it.code,
      )
      const lhThrowItem = equippedItems113c.find(
        (it: ItemData) => (it.bodyLoc === 5 || it.equippedSlot === 5) && it.code,
      )
      const getItemQty = (it: ItemData | undefined): number | undefined => {
        if (!it) return undefined
        const qStat = it.stats?.find((s) => s.statId === 70)?.value
        const q = qStat ?? it.quantity
        return typeof q === 'number' && q >= 0 ? q : undefined
      }
      const primaryThrowQty = getItemQty(rhThrowItem) ?? getItemQty(lhThrowItem)
      const throwEntry = createCanonicalGenericSkillEntry(2, primaryThrowQty)
      if (throwEntry) {
        hud.hotkeys.addOrUpdateSkill(throwEntry)
        if (primaryThrowQty !== undefined) hud.hotkeys.setSkillCharges(2, primaryThrowQty)
      }
    }
    if (
      self.charClass === 4 &&
      Boolean(weaponState.leftHandCode) &&
      handsGrantThrowSkill113c(4, weaponState)
    ) {
      const lhThrowItem = Array.from(
        (model.world.containers.equipment as ReadonlyMap<number, ItemData>).values(),
      ).find((it: ItemData) => (it.bodyLoc === 5 || it.equippedSlot === 5) && it.code)
      const lhQtyStat = lhThrowItem?.stats?.find((s) => s.statId === 70)?.value
      const lhQty = lhQtyStat ?? lhThrowItem?.quantity
      const lhtEntry = createCanonicalGenericSkillEntry(4, typeof lhQty === 'number' && lhQty >= 0 ? lhQty : undefined)
      if (lhtEntry) {
        hud.hotkeys.addOrUpdateSkill(lhtEntry)
        if (typeof lhQty === 'number' && lhQty >= 0) hud.hotkeys.setSkillCharges(4, lhQty)
      }
    }
    for (const [scrollSkillId, qty] of scrollCounts.entries()) {
      const scrollEntry = createCanonicalGenericSkillEntry(scrollSkillId, qty)
      if (scrollEntry) {
        hud.hotkeys.addOrUpdateSkill(scrollEntry)
        hud.hotkeys.setSkillCharges(scrollSkillId, qty)
      }
    }
  }

  // D2Client.dll 0x6FAD8CFC..0x6FAD8D98 (`DrawSkillIcons`): any active hand whose skill level drops to <= 0
  // (including unequipped/weapon-swapped oskills stat 97, staffmods stat 107, and exhausted scroll skills 217..220)
  // must reset to `SKILL_ATTACK (0)` with owner `0xFFFFFFFF`.
  const isScrollSkillId = (skillId: number): boolean =>
    skillId === 217 || skillId === 218 || skillId === 219 || skillId === 220
  const isTrackedSkillForAvailability = (skillId: number): boolean =>
    mergedSkillEntries.has(skillId) ||
    prevEquipmentChargedSkills.has(skillId) ||
    prevItemGrantedSkills.has(skillId) ||
    isScrollSkillId(skillId) ||
    depletedChargedSkillIds.has(skillId) ||
    activeChargedBySkill.has(skillId)
  const hasTrackedSkills =
    mergedSkillEntries.size > 0 ||
    prevEquipmentChargedSkills.size > 0 ||
    prevItemGrantedSkills.size > 0 ||
    scrollCounts.size > 0 ||
    depletedChargedSkillIds.size > 0 ||
    activeChargedBySkill.size > 0 ||
    isScrollSkillId(self.leftSkill) ||
    isScrollSkillId(self.rightSkill)
  // Only positive-charge / native skills count as active selectable IDs for hand availability
  // (0-charge equipped skills stay visible red-tinted in Speedbar Row 4 per 0x6FAEE7F0,
  // but a hand pointing at a depleted charged skill still resets to Attack or native fallback).
  const availableIds = hasTrackedSkills
    ? new Set<number>(
        hud.hotkeys.availableSkills
          .filter((s) => !(s.isItemSkill && s.charges !== undefined && s.charges <= 0))
          .map((s) => s.skillId),
      )
    : null
  // Only prune hotkey slots when an explicitly tracked learned skill was zeroed out (e.g. Akara respec),
  // NEVER when an off-swap oskill or temporarily depleted charged-item skill is absent (`0x6FAED5B0`).
  const isRespeccedLearnedSkill = (skillId: number): boolean =>
    mergedSkillEntries.has(skillId) &&
    !activeChargedBySkill.has(skillId) &&
    !prevEquipmentChargedSkills.has(skillId) &&
    !prevItemGrantedSkills.has(skillId) &&
    !nextItemGrantedSkills.has(skillId) &&
    !depletedChargedSkillIds.has(skillId)
  if (availableIds && model.world.skillHotkeys.size > 0) {
    for (const [slot, binding] of model.world.skillHotkeys.entries()) {
      if (
        binding.skill > 0 &&
        (binding.itemId === undefined || (binding.itemId >>> 0) === 0xffffffff) &&
        isRespeccedLearnedSkill(binding.skill) &&
        !availableIds.has(binding.skill)
      ) {
        model.world.skillHotkeys.delete(slot)
        model.emitCommand?.({
          type: 'AssignSkillHotkey',
          slot,
          hand: binding.hand,
          skill: 0xffff,
          itemId: 0xffffffff,
        })
      }
    }
  }
  if (model.world.skillHotkeys.size > 0 || model.hadWorldSkillHotkeys) {
    model.hadWorldSkillHotkeys = true
    hud.hotkeys.bindings.clear()
    for (const [slot, binding] of model.world.skillHotkeys.entries()) {
      const fKey = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
      // Pass deduplicate=false so multi-slot S2C 0x7B (0x6fb5c6d0) bindings survive HUD sync.
      hud.hotkeys.bindHotkey(fKey, binding.hand, binding.skill, binding.itemId, false)
    }
  }
  if (availableIds && hud.hotkeys.bindings.size > 0) {
    for (const [fKey, binding] of Array.from(hud.hotkeys.bindings.entries())) {
      if (
        binding.skillId > 0 &&
        (binding.itemId === undefined || (binding.itemId >>> 0) === 0xffffffff) &&
        isRespeccedLearnedSkill(binding.skillId) &&
        !availableIds.has(binding.skillId)
      ) {
        hud.hotkeys.bindings.delete(fKey)
      }
    }
  }
  if (availableIds) {
    // Issue #289: a hand still pointing at an item's charged copy that ran dry / was unequipped falls back to the
    // player's own learned skill of the same id (`0xFFFFFFFF` owner) instead of going dead.
    for (const hand of ['left', 'right'] as const) {
      const handSkill = hand === 'left' ? self.leftSkill : self.rightSkill
      const handItemId = hand === 'left' ? self.leftSkillItemId : self.rightSkillItemId
      if (handSkill <= 0 || handItemId === undefined || (handItemId >>> 0) === 0xffffffff) continue
      if (hud.hotkeys.findChargedSkillEntry?.(handSkill, handItemId)) continue
      if (!hud.hotkeys.findNativeSkillEntry?.(handSkill)) continue
      if (hand === 'left') self.leftSkillItemId = undefined
      else self.rightSkillItemId = undefined
      model.emitCommand?.({ type: 'SelectSkill', hand, skill: handSkill, itemId: 0xffffffff })
    }
    if (
      self.leftSkill > 0 &&
      isTrackedSkillForAvailability(self.leftSkill) &&
      !availableIds.has(self.leftSkill)
    ) {
      self.leftSkill = 0
      self.leftSkillItemId = undefined
    }
    if (
      self.rightSkill > 0 &&
      isTrackedSkillForAvailability(self.rightSkill) &&
      !availableIds.has(self.rightSkill)
    ) {
      self.rightSkill = 0
      self.rightSkillItemId = undefined
    }
  }
  // D2Client.dll 0x6FAD8C0E..0x6FAD8C1A: D2Common.#10057(GetRoom(pUnit)) (`IsTownLevel`)
  hud.hotkeys.inTown = isTownLevel(model.world.areaId)
  hud.hotkeys.leftSkillId = self.leftSkill
  hud.hotkeys.rightSkillId = self.rightSkill
  hud.hotkeys.leftSkillItemId = self.leftSkillItemId
  hud.hotkeys.rightSkillItemId = self.rightSkillItemId
  hud.hotkeys.setSkillWeaponUsable?.(0, canUseSkillWithWeapon(0, weaponState, self.states))
  hud.hotkeys.setSkillWeaponUsable?.(self.leftSkill, canUseSkillWithWeapon(self.leftSkill, weaponState, self.states))
  hud.hotkeys.setSkillWeaponUsable?.(self.rightSkill, canUseSkillWithWeapon(self.rightSkill, weaponState, self.states))
  if (self.states.has(121)) {
    const remMs = model.world.getSkillCooldownRemainingMs(self.rightSkill) || model.world.getSkillCooldownRemainingMs(self.leftSkill) || 1000
    hud.hotkeys.setGlobalSkillDelay(remMs)
  } else {
    hud.hotkeys.setGlobalSkillDelay(0)
  }

  const tblLang = (hud.charSheet.lang as string) === 'en' || hud.charSheet.lang === 'ENG' ? 'ENG' : 'CHI'
  // D2Client.dll 0x6FADFD30: SkillDesc `str alt`, upper-cased (0x6FB6E800).
  attrs.leftSkillName = getCharSheetSkillBlockName(self.leftSkill, tblLang)
  attrs.rightSkillName = getCharSheetSkillBlockName(self.rightSkill, tblLang)
  // D2Client.dll 0x6FADFD30 -> D2Common.#10787 (`CanUseSkill`) switch table `0x6FAE0258`:
  // suppresses BOTH descdam and descatt for ALL weapon-mismatched, shape-restricted,
  // 0-charge, passive, or level-0 skills (allowing only return codes {0, 1, 6, 8}).
  const isSkillBlockEmpty113c = (skillId: number, itemId?: number): boolean => {
    if (isPassiveSkill(skillId)) return true
    if (!canUseSkillWithWeapon(skillId, weaponState, self.states)) return true
    const hasOwner = itemId !== undefined && (itemId >>> 0) !== 0xffffffff
    if (hasOwner) {
      const charged = Array.from(activeChargedBySkill.values()).find(
        (c) => c.skillId === skillId && (c.itemId >>> 0) === (itemId >>> 0),
      )
      if (!charged || charged.charges <= 0) return true
      return false
    }
    if (skillId > 5 && skillId !== 217 && skillId !== 218 && skillId !== 219 && skillId !== 220) {
      const hardLvl = hud.skillTree.hardPoints.get(skillId) ?? 0
      const bonusLvl = hud.skillTree.bonusLevels.get(skillId) ?? 0
      const effLvl = Math.max(hardLvl + bonusLvl, mergedSkillEntries.get(skillId)?.level ?? 0)
      const hasCharges =
        (self.skillQuantities?.get(skillId) ?? self.skillCharges?.get(skillId) ?? scrollCounts.get(skillId) ?? 0) > 0
      if (effLvl <= 0 && !hasCharges) return true
    }
    return false
  }
  attrs.leftSkillBlockEmpty = isSkillBlockEmpty113c(self.leftSkill, self.leftSkillItemId)
  attrs.rightSkillBlockEmpty = isSkillBlockEmpty113c(self.rightSkill, self.rightSkillItemId)
  if (!attrs.leftSkillBlockEmpty && (!attrs.leftSkillDmg || attrs.leftSkillDmg === '--')) {
    attrs.leftSkillDmg = model.computeSkillDamageString(self.leftSkill, hud)
  }
  if (!attrs.rightSkillBlockEmpty && (!attrs.rightSkillDmg || attrs.rightSkillDmg === '--')) {
    attrs.rightSkillDmg = model.computeSkillDamageString(self.rightSkill, hud)
  }
  model.lastCombatSyncedHudRef = hud
  model.lastCombatSyncedStatRev = combatStatRev
  model.lastCombatSyncedCharClass = self.charClass
  model.lastCombatSyncedLevel = self.level
  model.lastCombatSyncedMaxLife = self.maxLife
  model.lastCombatSyncedMaxMana = self.maxMana
  model.lastCombatSyncedMaxStamina = self.maxStamina
  model.lastCombatSyncedWeaponSet = self.weaponSet
  model.lastCombatSyncedLeftSkill = self.leftSkill
  model.lastCombatSyncedRightSkill = self.rightSkill
  model.lastCombatSyncedDifficulty = model.world.difficulty
  model.lastCombatSyncedRunning = isActivelyRunning
  model.lastCombatSyncedLang = hud.charSheet.lang
  model.lastCombatSyncedStatesSkillsHash = statesAndSkillsHash
  model.lastCombatSyncedEqW1 = eqW1
  model.lastCombatSyncedEqW2 = eqW2
  }

  if (containersDirty) {
    const nextStashItems: GridPlacement[] = [...model.world.containers.stash.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.worldPanels.stashItems = nextStashItems
    model.lastSyncedStashItemsRef = nextStashItems

    const nextCubeItems: GridPlacement[] = [...model.world.containers.cube.values()].map((item: ItemData) => ({
      item: model.toUiItem(item),
      col: item.gridX ?? item.x ?? 0,
      row: item.gridY ?? item.y ?? 0,
    }))
    hud.worldPanels.cubeItems = nextCubeItems
    model.lastSyncedCubeItemsRef = nextCubeItems
  }

  // S2C 0x3F AssignCursorItem (D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
  // - Cancel strictly on `skillId === 0xFFFF && icon === 0xFF` (`cancelled === true`).
  // - Auto-open inventory ONLY for `icon` in `{0, 2}` (`0x6FBA9E94`/`0x6FBA9E98`), respecting blocking
  //   panels and canceling active NPC dialog menus (`0x6FB36FE0`/`0x6FB36FF4` panel type 4).
  // - Look up item globally across all containers (`allById`, matching `0x6FBBAE08`) including cube/stash.
  // - Always store generic cursor target mode 6 + icon (`[0x6FBCB854/58]`), and also enter identify
  //   UI mode when the referenced item is a Scroll/Tome of Identify (`isc`/`ibk`).
  const pendingCursor = model.world.consumePendingCursorItemAssign?.()
  if (pendingCursor) {
    if (pendingCursor.cancelled) {
      hud.clearCursorTargetState()
      if (hud.pendingIdentifyScrollId !== null || hud.inventory.isIdentifyMode()) {
        hud.pendingIdentifyScrollId = null
        hud.inventory.cancelIdentifyMode()
      }
    } else {
      // D2Client.dll 0x6FB36A40 (`0x6FB36AB4..0x6FB36B36`, `0x6FB36DA3..0x6FB36F82`):
      // block auto-open while scrolling NPC speech is active (`[0x6FBC3A68] != 0`), and evaluate
      // UI policy column `0x01` (Inventory) without forcibly dismissing `npcMenu` (`UI[0x08]` has
      // policy 2 = REFUSE in column `0x01`, NOT policy 4 = cancel NPC).
      if (
        pendingCursor.autoOpenInventory &&
        hud.rightPanel !== 'inv' &&
        !model.world.isSelfDead &&
        !hud.worldPanels?.npcSpeech &&
        !hud.worldPanels?.escapeMenuOpen &&
        !hud.escapeMenuOpen &&
        !hud.helpOverlayOpen
      ) {
        hud.toggleRightPanel('inv')
      }
      if (pendingCursor.itemFound) {
        const containers = model.world.containers
        const worldItem =
          containers.allById.get(pendingCursor.itemId) ??
          containers.inventory.get(pendingCursor.itemId) ??
          containers.belt.get(pendingCursor.itemId) ??
          containers.cube.get(pendingCursor.itemId) ??
          containers.stash.get(pendingCursor.itemId) ??
          containers.equipment.get(pendingCursor.itemId)
        if (worldItem) {
          hud.cursorTargetMode = 6
          hud.cursorTargetIcon = pendingCursor.icon
          hud.cursorTargetItemId = pendingCursor.itemId
          hud.cursorTargetSkillId = pendingCursor.skillId
          const matchPlaced = hud.inventory.gridItems.find(
            (p) =>
              String(p.item.id) === String(pendingCursor.itemId) ||
              (p.item as { serverId?: number }).serverId === pendingCursor.itemId,
          )
          const srcContainer: 'inventory' | 'stash' | 'cube' | 'belt' = containers.belt.has(
            pendingCursor.itemId,
          )
            ? 'belt'
            : containers.cube.has(pendingCursor.itemId)
              ? 'cube'
              : containers.stash.has(pendingCursor.itemId)
                ? 'stash'
                : 'inventory'
          const codeLower = (worldItem.code ?? '').trim().toLowerCase()
          if (codeLower === 'isc' || codeLower === 'ibk') {
            const uiSource =
              matchPlaced?.item ??
              ({
                id: String(worldItem.id),
                code: worldItem.code,
                name: worldItem.code.toUpperCase(),
                invWidth: worldItem.invWidth ?? 1,
                invHeight: worldItem.invHeight ?? 1,
                quantity:
                  worldItem.quantity ??
                  worldItem.stats?.find((s: { statId: number; value: number }) => s.statId === 70)?.value ??
                  1,
              } as any)
            if (hud.inventory.startIdentifyMode(uiSource, matchPlaced ? 'inventory' : srcContainer)) {
              hud.pendingIdentifyScrollId = pendingCursor.itemId
            }
          } else if (hud.pendingIdentifyScrollId !== null || hud.inventory.isIdentifyMode()) {
            hud.pendingIdentifyScrollId = null
            hud.inventory.cancelIdentifyMode()
          }
        }
      }
    }
  }

  if (containersDirty) {
    for (let r = 0; r < BELT_ROWS; r++) {
      for (let c = 0; c < BELT_COLS; c++) {
        hud.belt.grid[r]![c] = null
      }
    }
    for (const item of model.world.containers.belt.values()) {
      const slotIndex = item.gridX ?? item.x ?? 0
      if (slotIndex < 0 || slotIndex >= BELT_ROWS * BELT_COLS) continue
      const row = Math.floor(slotIndex / BELT_COLS)
      const col = slotIndex % BELT_COLS
      const pot = itemToBeltPotion({ id: String(item.id), code: item.code }) ?? {
        id: String(item.id),
        code: item.code,
        name: item.code.toUpperCase(),
        nameZh: item.code.toUpperCase(),
        kind: 'hp' as const,
        healHp: 0,
        healMana: 0,
        invFile: 'invpotr',
      }
      hud.belt.grid[row]![col] = pot
    }
    if (Array.isArray(model._pendingBeltUseByCol)) {
      const nowMs = typeof model.now === 'function' ? model.now() : performance.now()
      for (let c = 0; c < BELT_COLS; c++) {
        const entry = model._pendingBeltUseByCol[c]
        if (entry !== null && entry !== undefined) {
          const pendingId = typeof entry === 'number' ? entry : entry.itemId
          const expired = typeof entry === 'object' && nowMs >= entry.expiresAtMs
          const curBottom = model.world.containers.beltBySlot?.get(c)
          if (expired || !curBottom || curBottom.id !== pendingId) {
            model._pendingBeltUseByCol[c] = null
          }
        }
      }
    }

    const cursorItem = model.world.containers.cursor
    if (
      isArtisanPanelOpen &&
      cursorItem &&
      activeSlotItem &&
      String(activeSlotItem.id) === String(cursorItem.id)
    ) {
      ;(hud.worldPanels as any).questRewardItem = model.toUiItem(cursorItem)
      hud.inventory.cursorItem = null
    } else {
      hud.inventory.cursorItem = cursorItem ? model.toUiItem(cursorItem) : null
    }
    model.lastSyncedCursorItemRef = hud.inventory.cursorItem
  }

  // 5b. Death state & 0x6FB6EE60 / 0x6FAD8DC0 / 0x6FB28C50 flags
  hud.isDead = model.world.isDead
  hud.selfMode = model.world.self?.mode
  ;(hud.worldPanels as any).isDead = model.world.isDead
  hud.isHardcore = Boolean((model.world as any).hardcore ?? (hud.worldPanels as any).gameHardcore)
  hud.difficulty = Number((model.world as any).difficulty ?? 0) || 0
  hud.goldLost = Number((model.world.self as any)?.stats?.get?.(175) ?? 0) || 0
  const selfUninterruptable = Boolean((model.world.self as any)?.states?.has?.(54))
  hud.uninterruptableState = selfUninterruptable
  hud.skillTree.uninterruptableState = selfUninterruptable
  hud.skillTree.pendingAllocationLock = Boolean(model.world.waitingForSkillUpdate)
  hud.inventory.uninterruptableState = selfUninterruptable
  hud.worldPanels.uninterruptableState = selfUninterruptable
  hud.inventory.questFlags = model.world.quests
  const prevSimFrame = hud.simFrame
  hud.simFrame = model.world.frameCount
  if (
    prevSimFrame !== undefined &&
    model.world.frameCount <= 1 &&
    prevSimFrame > model.world.frameCount
  ) {
    hud.resetVitalSmoothers?.()
    model.resetTrackedMonsters?.()
  }
  // D2Client.dll 0x6FB6E350: `hud.automapOpen` tracks Automap overlay visibility (`UI 0x0A` / `minimap.visible`),
  // NEVER the `automap-reveal` plugin mode (`automap.getMode()`).
  if (
    typeof model.getAutomapVisible === 'function' &&
    !(model.automap as { hasPendingVisibilityCommand?: () => boolean } | null)?.hasPendingVisibilityCommand?.()
  ) {
    hud.automapOpen = model.getAutomapVisible()
  }
  hud.syncBeltHotkeyLabels?.()
  if (model.world.isDead) {
    model.world.questLog.notePlayerDead()
    // D2Client.dll 0x6FB4FB10..0x6FB4FB27: auto-close UseItem panel via local UseItem_Close (0x6FB4F9E0)
    // whenever pPlayer is dead (`mode == 0x11`).
    const lp = hud.leftPanel as string
    const wpa = (hud.worldPanels as any).activePanel as string
    const hasOpenUseItem =
      lp === 'orifice' ||
      lp === 'imbue' ||
      lp === 'add_sockets' ||
      lp === 'personalize' ||
      wpa === 'orifice' ||
      wpa === 'imbue' ||
      wpa === 'add_sockets' ||
      wpa === 'personalize' ||
      model.world.itemAcceptState > 0
    if (hasOpenUseItem) {
      model.world.noteItemAcceptWindowClosed?.()
      model.pendingArtisanConfirmNpcId = null
      ;(hud.worldPanels as any).itemAcceptWaiting = false
      ;(hud.worldPanels as any).questRewardItem = null
      ;(hud.worldPanels as any).hoveredQuestRewardItem = null
      if (lp === 'orifice' || lp === 'imbue' || lp === 'add_sockets' || lp === 'personalize') {
        hud.leftPanel = 'none'
      }
      if (wpa === 'orifice' || wpa === 'imbue' || wpa === 'add_sockets' || wpa === 'personalize') {
        ;(hud.worldPanels as any).activePanel = 'none'
      }
      if (hud.rightPanel === 'inv') {
        hud.rightPanel = 'none'
        if (hud.inventory) hud.inventory.visible = false
      }
    }
  }

  // 5c. Mercenary state & equipment (slots 1=head/helm, 3=torso/armor, 4=rightHand/weapon1, 5=leftHand/weapon2)
  const mercRaw = model.world.merc as any
  const mUnit = model.world.getUnit ? model.world.getUnit('monster', mercRaw?.mercId) : undefined
  const mercStats = mUnit?.stats ?? (mercRaw?.stats ?? { get: () => 0, getBase: () => 0, has: () => false, entries: () => [] })
  const mercIconKey = resolveMercPortraitIcon(model.world.merc?.classId ?? mercRaw?.classId)
  const mercLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  const effectiveMerc = model.world.merc ? computeEffectiveMercenaryStats(model.world, mercLang) : null
  const mercUnitLevel = Math.max(
    1,
    Math.trunc(
      Number(
        effectiveMerc?.level ||
          (typeof mercStats.get === 'function' ? mercStats.get(12) : 0) ||
          mercRaw?.level ||
          model.world.self.level ||
          (model.world.self as any).stats?.get?.(12) ||
          1,
      ) || 1,
    ),
  )

  if (
    containersDirty ||
    !model.cachedMercEquipped ||
    !model.cachedMercEquipment ||
    model.lastSyncedMercLevel !== mercUnitLevel
  ) {
    const findMercSlotItem = (slotNum: number): ItemData | undefined => {
      const bySlot = model.world.containers.mercBySlot?.get(slotNum) ?? model.world.containers.merc.get(slotNum)
      if (bySlot && (bySlot.bodyLoc || bySlot.equippedSlot || slotNum) === slotNum) {
        return bySlot
      }
      for (const it of model.world.containers.merc.values()) {
        if ((it.bodyLoc || it.equippedSlot) === slotNum) return it
      }
      return undefined
    }
    const rawMerc1 = findMercSlotItem(1)
    const rawMerc3 = findMercSlotItem(3)
    const rawMerc4 = findMercSlotItem(4)
    const rawMerc5 = findMercSlotItem(5)
    const mercEquippedRawItems = [rawMerc1, rawMerc3, rawMerc4, rawMerc5].filter(
      (x): x is ItemData => Boolean(x),
    )
    const mercEquippedSig = 'merc:' + computeEquippedItemsSignature(mercEquippedRawItems)
    const mercUiOpts = {
      unitLevel: mercUnitLevel,
      equippedItems: mercEquippedRawItems,
      equippedSig: mercEquippedSig,
    }
    const uiMerc1 = rawMerc1 ? model.toUiItem(rawMerc1, mercUiOpts) : null
    const uiMerc3 = rawMerc3 ? model.toUiItem(rawMerc3, mercUiOpts) : null
    const uiMerc4 = rawMerc4 ? model.toUiItem(rawMerc4, mercUiOpts) : null
    const uiMerc5 = rawMerc5 ? model.toUiItem(rawMerc5, mercUiOpts) : null
    const mapMercNumericItem = (ui: UiInventoryItem | null, it: ItemData | undefined) =>
      ui && it ? { ...ui, id: it.id as unknown as string } : null
    const mapMercStringItem = (ui: UiInventoryItem | null, it: ItemData | undefined) =>
      ui && it ? { ...ui, id: String(it.id) } : null
    const mercHeadNum = mapMercNumericItem(uiMerc1, rawMerc1)
    const mercTorsoNum = mapMercNumericItem(uiMerc3, rawMerc3)
    const mercRightNum = mapMercNumericItem(uiMerc4, rawMerc4)
    const mercLeftNum = mapMercNumericItem(uiMerc5, rawMerc5)
    model.cachedMercEquipped = {
      head: mercHeadNum,
      helm: mercHeadNum,
      torso: mercTorsoNum,
      armor: mercTorsoNum,
      rightHand: mercRightNum,
      weapon1: mercRightNum,
      leftHand: mercLeftNum,
      weapon2: mercLeftNum,
    }
    const mercHeadUi = mapMercStringItem(uiMerc1, rawMerc1)
    const mercTorsoUi = mapMercStringItem(uiMerc3, rawMerc3)
    const mercRightUi = mapMercStringItem(uiMerc4, rawMerc4)
    const mercLeftUi = mapMercStringItem(uiMerc5, rawMerc5)
    model.cachedMercEquipment = {
      head: mercHeadUi,
      helm: mercHeadUi,
      torso: mercTorsoUi,
      armor: mercTorsoUi,
      rightHand: mercRightUi,
      weapon1: mercRightUi,
      leftHand: mercLeftUi,
      weapon2: mercLeftUi,
    }
    model.lastSyncedMercLevel = mercUnitLevel
  }
  const mercEquipped = model.cachedMercEquipped!
  const mercEquipment = model.cachedMercEquipment!
  const mercHeadUi = mercEquipment.head
  const mercTorsoUi = mercEquipment.torso
  const mercRightUi = mercEquipment.rightHand
  const mercLeftUi = mercEquipment.leftHand

  const rawMercClassId = Number(mercRaw?.classId ?? mercRaw?.hcIdx ?? 0)
  const normMercClassId = rawMercClassId === 560 ? 561 : (rawMercClassId || 338)
  const hasMercNameId =
    typeof mercRaw?.nameId === 'number' &&
    mercRaw.nameId >= 0 &&
    (rawMercClassId > 0 || mercRaw.nameId >= 1000)
  const tblMercNameEn = hasMercNameId
    ? resolveHirelingName(normMercClassId, mercRaw.nameId, 'ENG')
    : ''
  const tblMercNameZh = hasMercNameId
    ? resolveHirelingName(normMercClassId, mercRaw.nameId, 'CHI')
    : ''
  const isRealMercName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
  const mercNameEn: string | undefined =
    (isRealMercName(mercRaw?.name) ? mercRaw.name : undefined) ||
    (isRealMercName(tblMercNameEn) ? tblMercNameEn : undefined)
  const mercNameZh: string | undefined =
    (isRealMercName(mercRaw?.nameZh) ? mercRaw.nameZh : undefined) ||
    (isRealMercName(tblMercNameZh) ? tblMercNameZh : undefined)

  if (model.world.merc && mercStats.has(12) && mercStats.has(0) && mercStats.has(2)) {
    const mercAgg = aggregateUnit({
      kind: 'merc',
      stats: mercStats as any,
      activeStates: mUnit?.states ?? (mercRaw?.states ?? new Set<number>()),
      classId: null as any,
      hardSkillLevels: null as any,
      containers: model.world.containers,
      deactivatedItemIds: mUnit?.deactivatedItemIds,
    })

    const mercLifePct = Number(mercRaw?.lifePct ?? 0)
    const isMercDead = Boolean(mercRaw?.isDead || mercLifePct <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && mercLifePct === 0))

    const aggMaxHp = Math.floor(mercAgg.total(7) / 256)
    const aggHp = Math.floor(mercAgg.total(6) / 256)
    const hasExplicitMercHpStats = mercAgg.base(7) > 0 && mercStats.has(6)
    const mercMaxHp = isMercDead
      ? 0
      : hasExplicitMercHpStats
        ? aggMaxHp
        : (effectiveMerc?.maxHp ?? aggMaxHp)
    const mercHp = isMercDead
      ? 0
      : hasExplicitMercHpStats
        ? aggHp
        : (effectiveMerc?.hp ?? aggHp)

    const diffPenalty = model.world.difficulty === 2 ? -100 : model.world.difficulty === 1 ? -40 : 0
    const fireRes = Math.min(mercAgg.total(40) + 75, mercAgg.total(39) + diffPenalty)
    const lightRes = Math.min(mercAgg.total(42) + 75, mercAgg.total(41) + diffPenalty)
    const coldRes = Math.min(mercAgg.total(44) + 75, mercAgg.total(43) + diffPenalty)
    const poisonRes = Math.min(mercAgg.total(46) + 75, mercAgg.total(45) + diffPenalty)

    const mercName =
      mercLang === 'CHI'
        ? (mercNameZh ||
            effectiveMerc?.name ||
            mercNameEn ||
            (mercRaw?.mercId ? `佣兵 #${mercRaw.mercId}` : '佣兵'))
        : (mercNameEn ||
            effectiveMerc?.name ||
            (mercRaw?.mercId ? `Merc #${mercRaw.mercId}` : 'Mercenary'))

    const getColor = (id: number): D2ColorCode => {
      const total = (id === 6 || id === 7) ? Math.floor(mercAgg.total(id) / 256) : mercAgg.total(id)
      const base = (id === 6 || id === 7) ? Math.floor(mercAgg.base(id) / 256) : mercAgg.base(id)
      if (total > base) return 'blue'
      if (total < base) return 'red'
      return 'white'
    }
    const getResColor = (val: number, maxCap: number): D2ColorCode => (val < 0 ? 'red' : val >= maxCap ? 'gold' : 'white')
    const mercActiveStates = mUnit?.states ?? (mercRaw?.states ?? new Set<number>())
    const mercColorFlags = stateColorFlags(mercActiveStates)
    const hasFlag = (flag: string): boolean => mercColorFlags.has(flag as any)

    const syncedMerc = {
      ...model.world.merc,
      unitId: mercRaw.unitId ?? model.world.merc.mercId,
      iconKey: mercIconKey,
      name: mercName,
      ...(mercNameEn !== undefined ? { nameEn: mercNameEn } : {}),
      ...(mercNameZh !== undefined ? { nameZh: mercNameZh } : {}),
      level: mercAgg.total(12),
      hp: mercHp,
      maxHp: mercMaxHp,
      life: mercHp,
      maxLife: mercMaxHp,
      lifePct: isMercDead ? 0 : mercLifePct,
      isDead: isMercDead,
      experience: mercStats.has(13) ? mercAgg.total(13) : (effectiveMerc?.experience ?? 0),
      nextExp: mercStats.has(30) ? mercAgg.total(30) : (effectiveMerc?.nextLevelXp ?? 0),
      hpColor: hasFlag('hpred') ? 'red' : hasFlag('hpblue') ? 'blue' : getColor(7),
      strength: mercAgg.total(0),
      baseStrength: mercAgg.base(0),
      dexterity: mercAgg.total(2),
      baseDexterity: mercAgg.base(2),
      strengthColor: getColor(0),
      dexterityColor: getColor(2),
      minDamage: effectiveMerc ? effectiveMerc.minDamage : (mercAgg.total(21) || 0),
      maxDamage: effectiveMerc ? effectiveMerc.maxDamage : (mercAgg.total(22) || 0),
      damageColor: hasFlag('damblue') ? 'blue' : hasFlag('damred') ? 'red' : (effectiveMerc?.damageColor ?? (mercAgg.total(21) > mercAgg.base(21) ? 'blue' : 'white')),
      defense: effectiveMerc ? effectiveMerc.defense : (mercAgg.total(31) || 0),
      defenseColor: getColor(31) !== 'white' ? getColor(31) : (effectiveMerc?.defenseColor ?? 'white'),
      fireResist: fireRes,
      lightResist: lightRes,
      coldResist: coldRes,
      poisonResist: poisonRes,
      fireResistColor: hasFlag('rfred') ? 'red' : hasFlag('rfblue') ? 'blue' : getResColor(fireRes, mercAgg.total(40) + 75),
      lightResistColor: hasFlag('rlred') ? 'red' : hasFlag('rlblue') ? 'blue' : getResColor(lightRes, mercAgg.total(42) + 75),
      coldResistColor: hasFlag('rcred') ? 'red' : hasFlag('rcblue') ? 'blue' : getResColor(coldRes, mercAgg.total(44) + 75),
      poisonResistColor: hasFlag('rpred') ? 'red' : hasFlag('rpblue') ? 'blue' : getResColor(poisonRes, mercAgg.total(46) + 75),
      equipped: mercEquipment,
      equipment: mercEquipped,
      headItem: mercHeadUi,
      bodyItem: mercTorsoUi,
      weaponItem: mercRightUi,
      shieldItem: mercLeftUi,
      stats: mercStats,
    }
    ;(hud as any).merc = syncedMerc
    ;(hud.worldPanels as any).merc = syncedMerc
  } else if (model.world.merc && effectiveMerc) {
    const mercLifePct = Number(mercRaw?.lifePct ?? effectiveMerc.lifePct ?? 128)
    const isMercDead = Boolean(mercRaw?.isDead || mercLifePct <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && mercLifePct === 0))
    const mercActiveStates = mUnit?.states ?? (mercRaw?.states ?? new Set<number>())
    const mercColorFlags = stateColorFlags(mercActiveStates)
    const hasFlag = (flag: string): boolean => mercColorFlags.has(flag as any)
    const fallbackMercName =
      mercLang === 'CHI'
        ? (mercNameZh || effectiveMerc.name || mercNameEn || '佣兵')
        : (mercNameEn || effectiveMerc.name || 'Mercenary')
    const syncedMerc = {
      ...model.world.merc,
      unitId: mercRaw.unitId ?? model.world.merc.mercId,
      iconKey: mercIconKey,
      name: fallbackMercName,
      ...(mercNameEn !== undefined ? { nameEn: mercNameEn } : {}),
      ...(mercNameZh !== undefined ? { nameZh: mercNameZh } : {}),
      level: effectiveMerc.level,
      hp: isMercDead ? 0 : effectiveMerc.hp,
      maxHp: isMercDead ? 0 : effectiveMerc.maxHp,
      life: isMercDead ? 0 : effectiveMerc.hp,
      maxLife: isMercDead ? 0 : effectiveMerc.maxHp,
      lifePct: isMercDead ? 0 : mercLifePct,
      isDead: isMercDead,
      experience: effectiveMerc.experience,
      nextExp: effectiveMerc.nextLevelXp,
      hpColor: hasFlag('hpred') ? 'red' : hasFlag('hpblue') ? 'blue' : 'white',
      strength: effectiveMerc.str,
      baseStrength: effectiveMerc.baseStr,
      dexterity: effectiveMerc.dex,
      baseDexterity: effectiveMerc.baseDex,
      strengthColor: effectiveMerc.strColor,
      dexterityColor: effectiveMerc.dexColor,
      minDamage: effectiveMerc.minDamage,
      maxDamage: effectiveMerc.maxDamage,
      damageColor: hasFlag('damblue') ? 'blue' : hasFlag('damred') ? 'red' : effectiveMerc.damageColor,
      defense: effectiveMerc.defense,
      baseDefense: effectiveMerc.baseDefense,
      defenseColor: effectiveMerc.defenseColor,
      fireResist: effectiveMerc.fireResist,
      lightResist: effectiveMerc.lightResist,
      coldResist: effectiveMerc.coldResist,
      poisonResist: effectiveMerc.poisonResist,
      fireResistColor: hasFlag('rfred') ? 'red' : hasFlag('rfblue') ? 'blue' : effectiveMerc.fireResistColor,
      lightResistColor: hasFlag('rlred') ? 'red' : hasFlag('rlblue') ? 'blue' : effectiveMerc.lightResistColor,
      coldResistColor: hasFlag('rcred') ? 'red' : hasFlag('rcblue') ? 'blue' : effectiveMerc.coldResistColor,
      poisonResistColor: hasFlag('rpred') ? 'red' : hasFlag('rpblue') ? 'blue' : effectiveMerc.poisonResistColor,
      equipped: mercEquipment,
      equipment: mercEquipped,
      headItem: mercHeadUi,
      bodyItem: mercTorsoUi,
      weaponItem: mercRightUi,
      shieldItem: mercLeftUi,
      stats: mercStats,
    }
    ;(hud as any).merc = syncedMerc
    ;(hud.worldPanels as any).merc = syncedMerc
  } else {
    ;(hud as any).merc = null
    ;(hud.worldPanels as any).merc = null
  }
  if (!model.world.merc || Boolean((hud as any).merc?.isDead)) {
    hud.mercPortraitIconOpen113c = false
    if ((hud.leftPanel as string) === 'merc') {
      hud.leftPanel = 'none'
    }
  } else if (hud.worldPanels.gameExpansion === false) {
    hud.mercPortraitIconOpen113c = false
  } else {
    hud.mercPortraitIconOpen113c = true
  }

  // 5c2. Summoned Minions (PetType.txt & Hireables.cpp)
  const summonPortraits: Array<{
    readonly petType: number
    readonly iconKey: string
    readonly label: string
    readonly count: number
    readonly lifePct: number
    readonly drawHp: boolean
    readonly iconType: number
    readonly customPortrait?: MinionPortraitDrawable | undefined
    readonly customSkinKey?: string | undefined
  }> = []

  if (model.world.pets && model.world.pets.size > 0) {
    const activePets = [...model.world.pets.values()].filter(
      (p: any) => !p.isDead && (p.ownerId === model.world.selfId || model.world.selfId === 0),
    )
    const byType = new Map<number, typeof activePets>()
    for (const p of activePets) {
      if (p.petType === 7) continue // Mercenary handled separately
      const arr = byType.get(p.petType) ?? []
      arr.push(p)
      byType.set(p.petType, arr)
    }
    const selfClassTok =
      typeof model.world.self?.charClass === 'number'
        ? resolvePlayerClassTokenForUnit(model.world.self.charClass, '')
        : null
    const skinService = getGlobalCharacterSkinService()
    const isChi = (hud as any).lang === 'CHI' || (hud as any)._lang === 'CHI'
    for (const [petTypeIdx, pets] of byType.entries()) {
      const first = pets[0]!
      const effectiveMonClassId =
        typeof first.classId === 'number' && first.classId > 0
          ? first.classId
          : petTypeIdx === 4
            ? 363
            : petTypeIdx === 5
              ? 364
              : petTypeIdx === 3
                ? 289
                : undefined
      const portInfo = resolvePetPortraitInfo(petTypeIdx, effectiveMonClassId)
      if (!portInfo) continue
      const count = pets.length
      const avgLifePct = Math.round(
        pets.reduce((sum: number, p: any) => {
          const rawPct = typeof p.lifePct === 'number' ? p.lifePct : 100
          const scale =
            p.lifePctScale === 100
              ? 100
              : p.lifePctScale === 128 || rawPct > 100
                ? 128
                : 100
          const pct100 = Math.max(0, Math.min(100, Math.round((rawPct * 100) / scale)))
          return sum + pct100
        }, 0) / count,
      )
      const minionKey =
        petTypeIdx !== 6 && selfClassTok !== null && effectiveMonClassId !== undefined
          ? resolveMinionKeyForMonsterClassId(selfClassTok, effectiveMonClassId)
          : null
      const minionSpec =
        minionKey && selfClassTok ? skinService.getSelectedMinionSpec(selfClassTok, minionKey) : null
      const customPortrait =
        minionKey && selfClassTok ? skinService.getMinionPortraitImage(selfClassTok, minionKey) : null
      const selectedSkinId = selfClassTok ? skinService.getSelectedSkinId(selfClassTok) : null
      const label = minionSpec
        ? (isChi ? minionSpec.name.zh : minionSpec.name.en)
        : (isChi ? portInfo.nameZh : portInfo.nameEn)
      summonPortraits.push({
        petType: petTypeIdx,
        iconKey: portInfo.iconKey,
        label,
        count,
        lifePct: avgLifePct,
        drawHp: portInfo.meta.drawHp,
        iconType: portInfo.meta.iconType,
        ...(customPortrait ? { customPortrait } : {}),
        ...(minionSpec || customPortrait
          ? { customSkinKey: `${selectedSkinId ?? ''}:${minionKey ?? ''}:${customPortrait ? 1 : 0}` }
          : {}),
      })
    }
  }
  ;(hud as any).summonPortraits = summonPortraits

  const rawHireList =
    (model.world.mercHireList && model.world.mercHireList.length > 0
      ? model.world.mercHireList
      : (model.world.merc as any)?.hireList) ?? []
  const playerLevel = Math.max(1, model.world.self.level ?? (model.world.self as any).stats?.get?.(12) ?? 1)
  const difficulty = model.world.difficulty ?? 0
  const activeNpcDesc = (hud.worldPanels as any).npcMenu?.descriptor ?? (model.world.npcInteraction.npcId ? model.tryNpcDescriptor(model.world.npcInteraction.npcId) : undefined)
  const actIndex = activeNpcDesc ? activeNpcDesc.actIndex : model.world.act ?? 0
  const hireLang = (hud.lang === 'ENG' || (hud as any).language === 'en') ? 'ENG' : 'CHI'
  const hireCandidates =
    rawHireList.length > 0
      ? resolveHirelingCandidates(
          rawHireList,
          playerLevel,
          difficulty,
          actIndex,
          model.world.expansion ?? true,
          hireLang,
        )
      : EMPTY_HIRE_CANDIDATES
  ;(hud as any).hireList = hireCandidates
  ;(hud as any).mercHireList = hireCandidates
  ;(hud.worldPanels as any).hireList = hireCandidates
  ;(hud.worldPanels as any).mercHireList = hireCandidates
  ;(hud.worldPanels as any).playerGold = model.world.self.gold ?? 0
  ;(hud.worldPanels as any).stashGold = model.world.self.stashGold ?? 0
  ;(hud.worldPanels as any).hireMercPanel = {
    open: (hud.leftPanel as string) === 'hire' || (hud.worldPanels as any).activePanel === 'hire',
    candidates: hireCandidates,
  }
  // D2Client.dll 0x6fafa603..0x6fafa6a2: NPC Resurrect is gated only by the 0x9B dead-hireling record.
  const hasDeadMercenary = model.world.hasDeadMercenary
  const deadMercenaryReviveCost = model.world.deadMercReviveCost
  ;(hud.worldPanels as any).hasDeadMercenary = hasDeadMercenary
  ;(hud.worldPanels as any).deadMercenaryReviveCost = deadMercenaryReviveCost
  const deadMercName =
    hireLang === 'ENG'
      ? (model.world.merc?.name ??
          (model.world.merc?.nameId !== undefined
            ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'ENG')
            : undefined))
      : (model.world.merc?.nameZh ??
          (model.world.merc?.nameId !== undefined
            ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'CHI')
            : undefined))
  ;(hud.worldPanels as any).deadMercenaryName = deadMercName
  if (containersDirty) {
    model.cachedHasUnidentifiedItems = model.hasUnidentifiedItems()
  }
  ;(hud.worldPanels as any).hasUnidentifiedItems = model.cachedHasUnidentifiedItems

  // 5d. Party state (1.13c D2Client.dll 0x6fb4e5ae: ONLY 0xFFFF is no-party; partyId === 0 is valid!)
  const hasSelfPlayer = model.world.selfId !== 0 || model.world.controlledUnit !== null
  const selfRoster = hasSelfPlayer ? model.world.findRosterEntry(model.world.selfId) : undefined
  const selfPartyId =
    selfRoster?.partyId !== undefined && selfRoster.partyId !== 0xffff && selfRoster.partyId >= 0
      ? selfRoster.partyId
      : 0xffff
  const selfDisplayName = hasSelfPlayer ? model.world.getPlayerDisplayName(model.world.selfId) : undefined
  ;(hud.worldPanels as any).localPlayerId = hasSelfPlayer ? model.world.selfId : 1
  ;(hud.worldPanels as any).localPlayerName =
    selfDisplayName || model.world.self.name || hud.charSheet?.attrs?.name || 'Hero'
  ;(hud.worldPanels as any).localPlayerClass =
    selfRoster?.charClass ?? model.world.self.charClass ?? 0
  ;(hud.worldPanels as any).localPlayerLevel =
    selfRoster?.charLevel ?? Math.max(1, model.world.self.level || 1)
  ;(hud.worldPanels as any).localPartyId = selfPartyId
  hud.worldPanels.arenaFlags = model.world.arenaFlags
  ;(hud.worldPanels as any).isHardcore = Boolean(model.world.hardcore)
  hud.worldPanels.isInTown = isTownLevel(model.world.areaId)
  hud.worldPanels.partySelfLevel = selfRoster?.charLevel

  const prevPartyUiById = new Map<number, any>()
  for (const prevEntry of ((hud.worldPanels as any).partyMembers ?? []) as any[]) {
    const id = prevEntry?.unitId ?? prevEntry?.playerId
    if (typeof id === 'number' && id !== 0xffffffff) prevPartyUiById.set(id >>> 0, prevEntry)
  }

  const partyList = [...model.world.party.values()]
    .filter((m: any) => {
      const rawPid = m.unitId ?? m.playerId
      if (typeof rawPid !== 'number') return false
      const pid = rawPid >>> 0
      if (pid === 0xffffffff) return false
      if (hasSelfPlayer && pid === (model.world.selfId >>> 0)) return false
      return true
    })
    .map((m: any) => {
      const pid = (m.unitId ?? m.playerId ?? 0) >>> 0
      const prevUi = prevPartyUiById.get(pid)
      const playerUnit = model.world.getUnit('player', pid)
      const prevValidName =
        typeof prevUi?.charName === 'string' &&
        prevUi.charName.length > 0 &&
        !prevUi.charName.startsWith('Player #')
          ? prevUi.charName
          : typeof prevUi?.name === 'string' &&
              prevUi.name.length > 0 &&
              !prevUi.name.startsWith('Player #')
            ? prevUi.name
            : undefined
      const resolvedDisplayName =
        model.world.getPlayerDisplayName(pid) ||
        m.displayName ||
        m.name ||
        m.charName ||
        playerUnit?.name ||
        prevValidName ||
        `Player #${pid}`
      const resolvedCharName =
        m.charName || m.name || playerUnit?.name || prevValidName || resolvedDisplayName
      const unitClass =
        playerUnit && playerUnit.classId >= 0 && playerUnit.classId <= 6
          ? playerUnit.classId
          : undefined
      const resolvedClass = m.charClass ?? unitClass ?? prevUi?.charClass ?? 0
      const unitLevel = playerUnit?.stats?.get(12)
      const resolvedLevel =
        m.level ??
        m.charLevel ??
        (unitLevel !== undefined && unitLevel > 0 ? unitLevel : undefined) ??
        prevUi?.charLevel ??
        prevUi?.level ??
        1
      // D2Client.dll 0x6FB26850 / 0x6FB4E120: preserve explicit `partyId === 0xffff` (including after
      // local hostile leave where `partyState === 1, partyId === 0xffff`) instead of rewriting to 1.
      const resolvedPartyId =
        m.partyId !== undefined
          ? m.partyId
          : (m.partyState === 'in_party' || m.relationship === 'in_party') && selfPartyId !== 0xffff
            ? selfPartyId
            : 0xffff
      let normalizedState: string
      if (typeof m.partyState === 'string' && m.partyState.length > 0) {
        normalizedState = m.partyState === 'hostile' ? 'none' : m.partyState
      } else if (typeof m.relationship === 'string' && m.relationship.length > 0) {
        normalizedState = m.relationship === 'hostile' ? 'none' : m.relationship
      } else if (m.partyState === 2 || m.partyState === 3) {
        normalizedState = 'invited_me'
      } else if (m.partyState === 4) {
        normalizedState = 'invited'
      } else if (m.partyState === 1) {
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId === selfPartyId
            ? 'in_party'
            : 'none'
      } else if (m.partyState === 0) {
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId === selfPartyId ? 'in_party' : 'none'
      } else {
        // D2Client.dll 0x6FB0BA90: another player in a DIFFERENT party is NOT 'in_party' when selfPartyId == 0xFFFF
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId !== 0xffff && resolvedPartyId === selfPartyId
            ? 'in_party'
            : 'none'
      }
      const resolvedPartyState = normalizedState
      const resolvedRelationship = normalizedState
      const mx = m.x ?? playerUnit?.x ?? prevUi?.x ?? 0
      const my = m.y ?? playerUnit?.y ?? prevUi?.y ?? 0
      let resolvedAreaId = m.levelId ?? m.areaId ?? 0
      if (!resolvedAreaId || resolvedAreaId === 0) {
        if (mx > 0 || my > 0) {
          const roomArea = model.world.resolveAreaFromRevealedRooms(mx, my)
          if (roomArea > 0) {
            resolvedAreaId = roomArea
          }
        }
        if ((!resolvedAreaId || resolvedAreaId === 0) && playerUnit && model.world.areaId > 0) {
          resolvedAreaId = model.world.areaId
        }
        if (!resolvedAreaId || resolvedAreaId === 0) {
          resolvedAreaId = prevUi?.areaId ?? prevUi?.levelId ?? 0
        }
      }
      // D2Client.dll 0x6FAFFD90: directed relation flags self -> member (`roster+0x34`)
      const relMask: number =
        model.world.selfId !== 0 ? model.world.getPlayerRelationFlags(model.world.selfId, pid) : 0
      const incomingRelMask: number =
        model.world.selfId !== 0 ? model.world.getPlayerRelationFlags(pid, model.world.selfId) : 0
      // Drive directly from roster fields / directed relation mask (no sticky-true prevUi fallback,
      // and do not fold `m.ignored` into `squelchedFlag` per D2Client.dll 0x6FB4DD80 / 0x6FB4DDD0).
      const lootFlag = Boolean(m.lootPermit ?? m.lootAllowed ?? (relMask & 0x01) !== 0)
      const mutedFlag = Boolean(m.muted ?? (relMask & 0x02) !== 0)
      const squelchedFlag = Boolean(m.squelched ?? (relMask & 0x04) !== 0)
      return {
        unitId: pid,
        playerId: pid,
        name: resolvedDisplayName,
        displayName: resolvedDisplayName,
        charName: resolvedCharName,
        killCount: m.killCount ?? 0,
        charClass: resolvedClass,
        portraitIcon: resolvePlayerClassPortraitIcon(resolvedClass),
        level: resolvedLevel,
        charLevel: resolvedLevel,
        partyId: resolvedPartyId,
        relationship: resolvedRelationship,
        partyState: resolvedPartyState,
        // Relation bit 8 of the local player towards this member (D2Client.dll 0x6FB4E56D..0x6FB4E573).
        hostile: (relMask & 0x08) !== 0,
        // Incoming relation bit 8 (member -> local player), used for row red color (D2Client.dll 0x6FB268B8..0x6FB268FA).
        incomingHostile: (incomingRelMask & 0x08) !== 0,
        // Incoming relation bit 1 (member -> local player), used for HC name-hover loot line (D2Client.dll 0x6FB26518).
        incomingLootPermit: (incomingRelMask & 0x01) !== 0,
        lootPermit: lootFlag,
        lootAllowed: lootFlag,
        muted: mutedFlag,
        squelched: squelchedFlag,
        ignored: squelchedFlag,
        lifePct: m.lifePct ?? 100,
        areaId: resolvedAreaId,
        levelId: resolvedAreaId,
        x: mx,
        y: my,
      }
    })
  ;(hud as any).partyMembers = partyList
  ;(hud.worldPanels as any).partyMembers = partyList

  // 5d-2. 1.13c Chat Overlay, Message Log (`M`), and Unit Overhead Speech Bubbles
  model.world.expireChatAndOverhead()
  hud.chatOverlayMessages = model.world.activeChatOverlayEntries
  hud.messageLogEntries = model.world.messageLogEntries
  hud.worldPanels.messageLogEntries = model.world.messageLogEntries
  // D2Client.dll [0x6FBC9854] (S2C 0x01 GameFlags): read by merc filter 0x6FB3C766,
  // hireling screen 0x6FAEAEE0, and SelectSkill10..16 (0x6FAEAB70..0x6FAEA9F0).
  hud.worldPanels.gameExpansion = model.world.expansion
  hud.hotkeys.gameExpansion = model.world.expansion !== false
  hud.isMultiplayerGame113c =
    model.world.gameType !== undefined ? model.world.gameType !== 0 : partyList.length > 1
  const predSnapForBubbles = model.predictor?.getSnapshot()
  const selfUnitForBubbles =
    model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
  const camSubXForBubbles =
    predSnapForBubbles && (predSnapForBubbles.x !== 0 || predSnapForBubbles.y !== 0)
      ? predSnapForBubbles.x
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.x
        : (selfUnitForBubbles?.x ?? 0)
  const camSubYForBubbles =
    predSnapForBubbles && (predSnapForBubbles.x !== 0 || predSnapForBubbles.y !== 0)
      ? predSnapForBubbles.y
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.y
        : (selfUnitForBubbles?.y ?? 0)
  const bubbleProfile = hud.viewportProfile ?? VIEWPORT_800x600
  const bubblePanelShiftX = computePanelCameraShift(
    hud.leftPanel !== 'none',
    hud.rightPanel !== 'none',
    panelDockWidth(bubbleProfile),
  )
  const bubbleLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  // Keep ClientWorld.lang aligned with HUD language for CJK voice subtitles (D2Client.dll 0x6FB2C270).
  model.world.lang = bubbleLang
  const bothPanelsOpen = hud.leftPanel !== 'none' && hud.rightPanel !== 'none'
  const overheadBubbles: Array<{
    readonly unitType: string
    readonly unitId: number
    readonly unitKey: string
    readonly screenX: number
    readonly screenY: number
    readonly text: string
    readonly color?: number | undefined
  }> = []
  // D2Client.dll 0x6FB2DB0F..0x6FB2DB10 & 0x6FB2DC6F..0x6FB2DC70: skip overhead bubbles when both panels are open (side == 3).
  if (!bothPanelsOpen) {
    for (const unit of model.world.units.values()) {
      if (unit.overheadText && unit.overheadText.length > 0 && !unit.dead) {
        const resolvedText = resolveOverheadBubbleText113c(
          unit.overheadText,
          unit.unitType,
          bubbleLang,
        )
        if (!resolvedText) continue
        const screenPos = subTileToScreen(
          unit.x,
          unit.y,
          camSubXForBubbles,
          camSubYForBubbles,
          bubbleProfile,
          bubblePanelShiftX,
        )
        // D2Client.dll 0x6FB2DC4C (-30 = -0x1E for players) & 0x6FB2DAEC (-10 = -0x0A for monsters/objects).
        const yOffset = unit.unitType === 'player' ? -30 : -10
        overheadBubbles.push({
          unitType: unit.unitType,
          unitId: unit.id,
          unitKey: `${unit.unitType}:${unit.id}`,
          screenX: screenPos.x,
          screenY: screenPos.y + yOffset,
          text: resolvedText,
          ...(unit.overheadColor !== undefined ? { color: unit.overheadColor } : {}),
        })
      }
    }
  }
  hud.overheadSpeechBubbles = overheadBubbles
  {
    // D2Client.dll 0x6FB2C8F0: S2C 0x27 object menu==3 banner ([0x6FBC3A60]).
    const banner = model.world.standaloneObjectBanner
    hud.standaloneObjectBanner = banner
      ? { seq: banner.seq, text: hud.lang === 'ENG' ? banner.textEn : banner.textZh }
      : null
  }

  // 5e. Player-to-player Trade state
  if (containersDirty) {
    model.cachedSelfTradeItems =
      model.world.containers.tradeSelf.size > 0
        ? model.world.containers.tradeGrid.map((item: ItemData) => model.toUiItem(item))
        : []
    model.cachedPartnerTradeItems =
      model.world.containers.tradePartner.size > 0
        ? model.world.containers.partnerTradeGrid.map((item: ItemData) => model.toUiItem(item))
        : []
    model.lastSyncedHudRef = hud
    model.lastSyncedContainersRev = containersRev
    model.lastSyncedContainersDigest = containersDigest
    model.lastSyncedPlayerLevel = self.level
    model.lastSyncedWeaponSet = self.weaponSet
    model.lastSyncedArtisanOpen = isArtisanPanelOpen
    model.lastSyncedQuestRewardId = questRewardId
    model.lastSyncedStoreOpen = storeOpen
  }
  // D2Client.dll 0x6FB09830: poll 30-second (`0x7530` ms) trade-cancel timeout while tradeState === 7.
  if (model.world.pollTradeCancelTimeout113c?.(Date.now())) {
    model.emitCommand?.({ type: 'LeaveGame' })
  }
  const selfTradeItems = model.cachedSelfTradeItems
  const partnerTradeItems = model.cachedPartnerTradeItems
  const selfGold = Number((model.world.trade as any).selfGold ?? (model.world.trade as any).myGold ?? 0) || 0
  const partnerGold = Number(model.world.trade.partnerGold ?? 0) || 0
  const selfAccepted = Boolean((model.world.trade as any).selfAccepted ?? (model.world.trade as any).myAccepted)
  const partnerAccepted = Boolean(model.world.trade.partnerAccepted)
  const pendingModal = model.world.trade.pendingModal ?? null
  const tradeState = {
    ...model.world.trade,
    pendingModal,
    selfName: model.world.self.name || 'Player',
    selfGold,
    myGold: selfGold,
    partnerGold,
    selfAccepted,
    myAccepted: selfAccepted,
    partnerAccepted,
    selfItems: selfTradeItems,
    myItems: selfTradeItems,
    partnerItems: partnerTradeItems,
  }
  ;(hud as any).trade = tradeState
  ;(hud.worldPanels as any).trade = tradeState
  const tradeUiOpen = Boolean(model.world.trade.active || pendingModal)
  const tradeSessionActive = Boolean(model.world.trade.active)
  if (tradeSessionActive) {
    hud.leftPanel = 'trade' as any
    ;(hud.worldPanels as any).activePanel = 'trade'
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
  } else if (pendingModal) {
    hud.leftPanel = 'trade' as any
    ;(hud.worldPanels as any).activePanel = 'trade'
  } else if (model.prevTradeActive && (hud.leftPanel as string) === 'trade') {
    hud.leftPanel = 'none'
    ;(hud.worldPanels as any).activePanel = 'none'
    if (model.prevTradeSessionActive) {
      // D2Client.dll 0x6FB09740 (0x6FB097AC..0x6FB097C3): when a trade completes (`bCompleted = 1`,
      // S2C 0x77 0x0D) while local player is alive (`mode != 0x11`), call SetUIState(0x01, 2, 0) to
      // open Inventory so received items are immediately visible; cancelled trades close Inventory.
      const selfUnitForTrade =
        model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
      const playerAliveForTrade = !model.world.isSelfDead && selfUnitForTrade?.mode !== 17
      if (model.world.trade.lastCloseResult === 1 && playerAliveForTrade) {
        hud.rightPanel = 'inv'
        hud.inventory.visible = true
      } else {
        hud.rightPanel = 'none'
        hud.inventory.visible = false
      }
      if (hud.goldDialog?.mode === 2) {
        hud.goldDialog = null
      }
    }
    // D2Client.dll 0x6FB097C8..0x6FB097DB: close Chat Input UI 0x05 when open on trade close.
    if (hud.chatInputOpen) {
      hud.chatInputOpen = false
      hud.chatInputText = ''
      hud.onCloseChatInput?.()
    }
  }
  model.prevTradeActive = tradeUiOpen
  model.prevTradeSessionActive = tradeSessionActive

  // 6. Area, Waypoints & Quests
  if (model.world.areaId > 0) {
    hud.worldPanels.setCurrentLevel(model.world.areaId)
    if (model.prevAct !== model.world.act) {
      if (model.prevAct === -1) {
        hud.resetVitalSmoothers?.()
      }
      hud.worldPanels.selectedActTab = model.resolveActTabForArea(model.world.areaId, model.world.act)
      model.prevAct = model.world.act
    }
  }
  const waypointsHash = hashWaypointsSet(model.world.waypoints)
  if (
    model.lastSyncedWaypointsHudRef !== hud ||
    model.lastSyncedWaypointsHash !== waypointsHash ||
    hud.worldPanels.waypointUnlockedOverrides.size === 0
  ) {
    hud.worldPanels.setUnlockedWaypoints([...model.world.waypoints])
    model.lastSyncedWaypointsHudRef = hud
    model.lastSyncedWaypointsHash = waypointsHash
  }
  if (model.world.waypointMenuSeq !== model.handledWaypointMenuSeq) {
    model.handledWaypointMenuSeq = model.world.waypointMenuSeq
    if (model.world.waypointOpen && model.world.waypointUnitId !== null) {
      model.activeWaypointUnitId = model.world.waypointUnitId
      model.waypointPacketSent = false
      hud.worldPanels.selectedActTab = model.resolveActTabForArea(model.world.areaId, model.world.act)
      if (model.world.areaId > 0) {
        hud.worldPanels.setCurrentLevel(model.world.areaId)
      }
      if (hud.leftPanel !== 'waypoint') {
        hud.openLeftPanel('waypoint')
      }
    }
  } else if (model.activeWaypointUnitId !== null && !model.world.waypointOpen) {
    // `ClientWorld` dropped the waypoint menu (e.g. the player walked into another level with the
    // UI open). 1.13c closes the waypoint UI through `0x6fb5a380` on every path: unless 0x49 was
    // already sent (`0x6fbacdd5`), it sends `0x49 { [0x6fbacdcd] waypoint, level 0 }` — the stored
    // GUID survives level changes. Closing silently left D2Game's waypoint interact info set
    // (`SUNIT_SetInteractInfo` in the waypoint operate fn), so `PLAYER_IsBusy` kept refusing every
    // ground pick-up (0x16) and object operate (0x13) while walking still worked (#920).
    model.closeWaypoint()
  }
  const selReq = model.world.questLog.selectRequest
  let fallbackSelectAct: number | null = null
  if (selReq && selReq.seq !== model.handledQuestSelectSeq) {
    model.handledQuestSelectSeq = selReq.seq
    if (hud.worldPanels.selectedActTab - 1 === selReq.act) {
      if (selReq.local >= 0) {
        hud.worldPanels.selectedQuestIdx = selReq.local
      } else {
        // `0x6facda90` icon-animation-flag fallback (second half): the `S2C 0x52` reply after
        // `RequestQuestData` consumes the highlights and returns -1, which would clobber the
        // default selection made when the panel opened. Defer to after the status refresh and
        // re-select the act's first started, unfinished quest.
        fallbackSelectAct = selReq.act
      }
    }
  }
  const questStateHash = hashQuestState(model.world)
  if (
    model.lastSyncedQuestHudRef !== hud ||
    model.lastSyncedQuestStateHash !== questStateHash ||
    !hud.worldPanels.hasServerQuestState ||
    hud.worldPanels.questStatuses.size === 0 ||
    fallbackSelectAct !== null
  ) {
    hud.worldPanels.applyServerQuestState({
      quests: model.world.quests,
      gameQuests: model.world.gameQuests,
      questStatusBytes: model.world.questStatusBytes,
      denMonstersRemaining: model.world.denMonstersRemaining,
      questBarbsRemaining: model.world.questBarbsRemaining,
      tombOffset: model.world.questLog.tombOffset,
    })
    model.lastSyncedQuestHudRef = hud
    model.lastSyncedQuestStateHash = questStateHash
  }
  if (fallbackSelectAct !== null && hud.worldPanels.selectedActTab - 1 === fallbackSelectAct) {
    // D2Client.dll 0x6FACDBFC..0x6FACDC7F: animFlag/displayState==0 wins first, then remembered slot, then first active quest.
    const priority = model.world.questLog.findPriorityQuestSlot(
      fallbackSelectAct,
      model.world.quests,
      model.world.gameQuests,
      model.world.gameType !== 0,
    )
    hud.worldPanels.selectedQuestIdx =
      priority >= 0
        ? priority
        : model.world.questLog.resolveTabDefaultSelection(
            fallbackSelectAct,
            model.firstActiveQuestIndex(fallbackSelectAct),
          )
  }
  if (
    model.world.questLog.cairnStoneOrder !== null &&
    hud.worldPanels.cairnStoneOrder !== model.world.questLog.cairnStoneOrder
  ) {
    hud.worldPanels.cairnStoneOrder = model.world.questLog.cairnStoneOrder
    hud.worldPanels.barkscrollAnimFrame = 0
    hud.worldPanels.barkscrollLastTickMs = null
  }
  const diabloDeathId = model.world.questLog.diabloDeathUnitId
  const diabloUnit = diabloDeathId !== -1 ? model.world.getUnit('monster', diabloDeathId) : undefined
  const diabloMode =
    diabloUnit !== undefined && (diabloUnit.flags & 0x200000) === 0 ? diabloUnit.mode : null
  const nextEndgame = buildEndgameQuestHudSyncState113c(model.world.questLog, diabloMode)
  const prevEndgame = hud.endgameQuestState113c
  if (
    prevEndgame !== undefined &&
    (prevEndgame.countdownDeadlineSec !== nextEndgame.countdownDeadlineSec ||
      prevEndgame.countdownSec !== nextEndgame.countdownSec ||
      prevEndgame.classicEndgameCompleted !== nextEndgame.classicEndgameCompleted ||
      prevEndgame.classicEndgameTitleFlag !== nextEndgame.classicEndgameTitleFlag ||
      prevEndgame.classicEndgameTitleBits !== nextEndgame.classicEndgameTitleBits ||
      prevEndgame.expansionDiabloCompleted !== nextEndgame.expansionDiabloCompleted ||
      prevEndgame.baalQuestCompletedFlag !== nextEndgame.baalQuestCompletedFlag ||
      prevEndgame.diabloDeathUnitId !== nextEndgame.diabloDeathUnitId ||
      prevEndgame.diabloStillDying !== nextEndgame.diabloStillDying)
  ) {
    hud.syncEndgameQuestState113c?.(nextEndgame)
  }

  // 7. Target monster plaque
  model.syncHoveredMonsterTarget()

  // 8. NPC menu / store / stash panels and S2C 0x2A replies.
  model.syncNpcInteraction(hud)

  // 9. Refresh hovered items AFTER syncNpcInteraction so vendor-decorated player prices
  // (`sellCost`, `sellPrice`, `repairCost`) and vendor shop items (`buyCost`) are preserved.
  model.refreshHoveredItems(hud)

  hud.syncPublishedState()
}

export function refreshHoveredItemsImpl(hud: HudManager): void {
  const findFreshUiItem = (prevItem: UiInventoryItem): UiInventoryItem | null => {
    const prevId = String(prevItem.id)
    const prevServerId = (prevItem as { serverId?: number }).serverId
    const matchId = (cand: UiInventoryItem): boolean => {
      if (String(cand.id) === prevId) return true
      const candSid = (cand as { serverId?: number }).serverId
      return prevServerId !== undefined && candSid !== undefined && candSid === prevServerId
    }
    const rawPrev = prevItem.rawItem as
      | { gridX?: number; gridY?: number; x?: number; y?: number; storePage?: number; container?: string }
      | undefined
    const isShopItem = rawPrev?.container === 'shop' || prevItem.buyCost !== undefined
    if (isShopItem) {
      for (const p of hud.worldPanels.getActiveVendorPlacements()) {
        if (matchId(p.item)) return p.item
      }
      return null
    }
    for (const p of hud.inventory.gridItems) {
      if (matchId(p.item)) return p.item
    }
    for (const eq of Object.values(hud.inventory.equipped)) {
      if (eq && typeof eq === 'object' && matchId(eq)) return eq
    }
    if (hud.inventory.swapWeapons.weapon1 && matchId(hud.inventory.swapWeapons.weapon1)) {
      return hud.inventory.swapWeapons.weapon1
    }
    if (hud.inventory.swapWeapons.weapon2 && matchId(hud.inventory.swapWeapons.weapon2)) {
      return hud.inventory.swapWeapons.weapon2
    }
    if (hud.worldPanels.merc?.equipped) {
      for (const eq of Object.values(
        hud.worldPanels.merc.equipped as Record<string, UiInventoryItem | null | undefined>,
      )) {
        if (eq && typeof eq === 'object' && matchId(eq)) return eq
      }
    }
    if (hud.worldPanels.merc?.equipment) {
      for (const eq of Object.values(
        hud.worldPanels.merc.equipment as Record<string, UiInventoryItem | null | undefined>,
      )) {
        if (eq && typeof eq === 'object' && matchId(eq)) return eq
      }
    }
    for (const p of hud.worldPanels.stashItems) {
      if (matchId(p.item)) return p.item
    }
    for (const p of hud.worldPanels.cubeItems) {
      if (matchId(p.item)) return p.item
    }
    for (const p of hud.worldPanels.getActiveVendorPlacements()) {
      if (matchId(p.item)) return p.item
    }
    const prevCol = rawPrev?.gridX ?? rawPrev?.x
    const prevRow = rawPrev?.gridY ?? rawPrev?.y
    if (typeof prevCol === 'number' && typeof prevRow === 'number') {
      const list =
        rawPrev?.container === 'stash' || rawPrev?.storePage === 5
          ? hud.worldPanels.stashItems
          : rawPrev?.container === 'cube' || rawPrev?.storePage === 4
            ? hud.worldPanels.cubeItems
            : hud.inventory.gridItems
      const slotMatch = list.find(
        (p) => p.col === prevCol && p.row === prevRow && p.item.code === prevItem.code,
      )
      if (slotMatch) return slotMatch.item
    }
    return null
  }
  if (hud.inventory.hoveredItem) {
    const fresh = findFreshUiItem(hud.inventory.hoveredItem.item)
    if (fresh) {
      hud.inventory.hoveredItem = { ...hud.inventory.hoveredItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredVendorItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredVendorItem.item)
    if (fresh) {
      hud.worldPanels.hoveredVendorItem = { ...hud.worldPanels.hoveredVendorItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredStashItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredStashItem.item)
    if (fresh) {
      hud.worldPanels.hoveredStashItem = { ...hud.worldPanels.hoveredStashItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredCubeItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredCubeItem.item)
    if (fresh) {
      hud.worldPanels.hoveredCubeItem = { ...hud.worldPanels.hoveredCubeItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredMercItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredMercItem.item)
    if (fresh) {
      hud.worldPanels.hoveredMercItem = { ...hud.worldPanels.hoveredMercItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredQuestRewardItem) {
    const fresh =
      findFreshUiItem(hud.worldPanels.hoveredQuestRewardItem.item) ??
      (hud.worldPanels.questRewardItem &&
      hud.worldPanels.questRewardItem.id === hud.worldPanels.hoveredQuestRewardItem.item.id
        ? hud.worldPanels.questRewardItem
        : null)
    if (fresh) {
      hud.worldPanels.hoveredQuestRewardItem = {
        ...hud.worldPanels.hoveredQuestRewardItem,
        item: fresh,
      }
    }
  }
  const wpAny = hud.worldPanels as {
    hoveredItem?: { item: UiInventoryItem; x: number; y: number } | null
  }
  if (wpAny.hoveredItem) {
    const fresh = findFreshUiItem(wpAny.hoveredItem.item)
    if (fresh) {
      wpAny.hoveredItem = { ...wpAny.hoveredItem, item: fresh }
    }
  }
}

export function resolveNpcScreenPositionImpl(
  model: any,
  npcId: number,
  hud: HudManager | null = model.hudManager,
): { x: number; y: number } | null {
  const npcUnit = model.world.getUnit('monster', npcId)
  if (!npcUnit || (npcUnit.x === 0 && npcUnit.y === 0)) {
    return null
  }
  const predSnap = model.predictor?.getSnapshot()
  const selfUnit =
    model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
  const camSubX =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0)
      ? predSnap.x
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.x
        : (selfUnit?.x ?? 0)
  const camSubY =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0)
      ? predSnap.y
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.y
        : (selfUnit?.y ?? 0)
  if (camSubX === 0 && camSubY === 0) {
    return null
  }
  const profile = hud?.viewportProfile ?? VIEWPORT_800x600
  const tradeState = (hud as any)?.trade ?? (hud?.worldPanels as any)?.trade
  const isPendingTradeOnly =
    hud?.leftPanel === 'trade' &&
    !tradeState?.active &&
    (tradeState?.pendingModal === 'wait' || tradeState?.pendingModal === 'request')
  const leftOpen = hud ? hud.leftPanel !== 'none' && !isPendingTradeOnly : false
  const rightOpen = hud ? hud.rightPanel !== 'none' : false
  const panelShiftX = computePanelCameraShift(leftOpen, rightOpen, panelDockWidth(profile))
  return subTileToScreen(npcUnit.x, npcUnit.y, camSubX, camSubY, profile, panelShiftX)
}

/**
 * `D2Client.dll 0x6FAF5FF0` + `0x6FBA42F4` (count `[0x6FBA4304] = 2`):
 * 2-entry chained auto-play NPC speech follow-up table:
 * - `123` (`0x7B`, `A1Q4QuestSuccessfulCain`) -> `126` (`0x7E`, `A1Q4TragedyOfTristramCain`)
 * - `125` (`0x7D`, `A1Q4RescuedByRoguesCain`) -> `126` (`0x7E`, `A1Q4TragedyOfTristramCain`)
 */
export const CHAINED_AUTO_NPC_SPEECH_113C: Readonly<Record<number, number>> = {
  123: 126,
  125: 126,
}

export function resolveChainedNpcSpeechId113c(prevStringId: number): number | null {
  return CHAINED_AUTO_NPC_SPEECH_113C[prevStringId] ?? null
}

/**
 * `D2Client.dll 0x6FB2D389..0x6FB2D3B1`: exact 5 standalone object scroll stringIds that set
 * `[0x6FBC3AF0] = 1` so closing sends 9-byte `C2S 0x31 [0x31, 0xFFFFFFFF, stringId]` (`0x6FB2CF6B`).
 */
export const STANDALONE_SPEECH_CLOSE_ACK_IDS_113C: ReadonlySet<number> = new Set([
  0x7f, // 127 A1Q5InitQuestTome (Moldy Tome)
  0x18c, // 396 A2Q4SuccessfulNarrator (Horazon's Journal)
  0x4e22, // 20002 AncientsAct5IntroGossip1
  0x4ea3, // 20131 A5Q3FoundAnyaAnya
  0x4ec9, // 20169 A5Q6InitAncients
])

export function syncNpcInteractionImpl(model: any, hud: HudManager): void {
  // D2Client.dll 0x6FAF6E00: initialize per-game randomized gossip rotation once per game seed.
  if (model.world.mapSeed !== 0) {
    hud.worldPanels.ensureNpcGossipRotationForGame?.(model.world.mapSeed, model.world.selfId ?? 0)
  }
  const pendingGambleIds = model.world.consumePendingGambleIdentifyItems()
  for (const gambleItemId of pendingGambleIds) {
    model.emitCommand({ type: 'NpcIdentifyGamble', itemId: gambleItemId >>> 0 })
  }
  const npc = model.world.npcInteraction
  const prev = model.prevNpc
  model.prevNpc = npc
  const wp = hud.worldPanels

  if (npc.npcId !== prev.npcId || npc.npcId === null || (!wp.npcMenu && !wp.npcSpeech)) {
    model.playedAutoQuestStringIds.clear()
  }

  const npcMessages =
    (npc.npcId !== null ? model.world.getNpcMessages(npc.npcId) : undefined) ?? npc.messages

  // Wait popup of the item-accept window follows [0x6FBBB214] == 3 (D2Client.dll 0x6FB4F8D4; cleared by
  // S2C 0x58 actions 1 / 4 / 5 / 6 / 7 through 0x6FB5027B and 0x6FB4F9E0).
  ;(wp as any).itemAcceptWaiting = model.world.itemAcceptState === 3
  const activeWin = npc.activeWindow ?? npc.window
  const isHireOpen = ((hud.leftPanel as string) === 'hire' || (wp as any).activePanel === 'hire') && activeWin === 'hire'
  const isArtisanOpenOrPending =
    hud.leftPanel === 'imbue' ||
    hud.leftPanel === 'add_sockets' ||
    hud.leftPanel === 'personalize' ||
    hud.leftPanel === 'orifice' ||
    model.pendingArtisanConfirmNpcId !== null ||
    (model.world as any).awaitingArtisanConfirmNpcId != null
  if (activeWin === 'none') {
    if ((hud.leftPanel as string) === 'hire') hud.leftPanel = 'none'
    if ((wp as any).activePanel === 'hire') (wp as any).activePanel = 'none'
  }

  // a. NpcInit noted without a window: open the NPC menu for service NPCs (npc-table descriptors).
  let speechRefused = false
  if (
    npc.npcId !== null &&
    activeWin === 'none' &&
    !isHireOpen &&
    !isArtisanOpenOrPending &&
    (npc.npcId !== prev.npcId || !wp.npcMenu || wp.npcMenu.npcId === npc.npcId)
  ) {
    const desc = model.tryNpcDescriptor(npc.npcId)
    const npcScreen = model.resolveNpcScreenPosition(npc.npcId, hud)
    // D2Client.dll 0x6FAF5C50 (IsNonMenuNpc): never open a stone menu for the 13 non-menu NPCs.
    if (desc && npcScreen && !NON_MENU_NPC_CLASS_IDS_113C.has(desc.hcIdx)) {
      const anchor = computeNpcMenuAnchor(npcScreen.x, npcScreen.y)
      // D2Client.dll 0x6fafa603..0x6fafa6a2: NPC Resurrect is gated only by the 0x9B dead-hireling record.
      const hasDeadMercenary = model.world.hasDeadMercenary
      const deadMercenaryReviveCost = model.world.deadMercReviveCost
      const unidentifiedItemCount = model.getUnidentifiedItemCount()
      const deadMercLang = (hud.lang === 'ENG' || (hud as any).language === 'en') ? 'ENG' : 'CHI'
      const deadMercenaryName =
        deadMercLang === 'ENG'
          ? (model.world.merc?.name ??
              (model.world.merc?.nameId !== undefined
                ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'ENG')
                : ''))
          : (model.world.merc?.nameZh ??
              (model.world.merc?.nameId !== undefined
                ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'CHI')
                : ''))
      const playerLevel = Math.max(1, model.world.self.level ?? (model.world.self as any).stats?.get?.(12) ?? 1)
      const hasUnid = model.hasUnidentifiedItems()
      const introPlayed = model.world.hasNpcIntroPlayed(model.world.act, desc.hcIdx)
      const hasWelcomeBackPending = Boolean(model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx))
      const hasWelcomeBackThisGame =
        hasWelcomeBackPending || Boolean(model.world._npcWelcomeBackConsumedIds?.has?.(desc.hcIdx))
      const hasAutoNpcMsg =
        npcMessages?.some(
          (m: any) =>
            m &&
            m.menu === 0 &&
            m.stringId > 0 &&
            !isForeignNpcTalkStringId113c(desc.hcIdx, m.stringId, model.world.act) &&
            ((isNpcIntroMessageId(m.stringId) &&
              doesNpcOwnIntroStringId113c(desc.hcIdx, m.stringId, model.world.act) &&
              !introPlayed) ||
              (!isNpcIntroMessageId(m.stringId) &&
                resolveQuestTitleKeyForMsgId(m.stringId) !== undefined)) &&
            !model.playedAutoQuestStringIds.has(m.stringId),
        ) === true
      // D2Client.dll 0x6FAF5DD0 / 0x6FAFA805: when S2C 0x91 flagged welcome-back (+0x12) without a
      // menu===0 auto-speech, do NOT suppress the mode=2 ("Welcome back!") return greeting.
      const willAutoPopSpeech =
        hasAutoNpcMsg ||
        (!introPlayed && !hasWelcomeBackThisGame) ||
        Boolean((model.world as any).npcInitWantsInteract)
      const menuCtx = {
        unidentifiedItemCount,
        hasUnidentifiedItems: hasUnid,
        hasMerc: Boolean(model.world.merc && !model.world.merc.isDead),
        hasDeadMercenary,
        deadMercenaryReviveCost,
        deadMercenaryName,
        playerLevel,
        playerClass: model.world.self.charClass ?? model.world.self.classId ?? undefined,
        act: model.world.act,
        suppressGreeting: willAutoPopSpeech,
        questFlags: model.world.quests,
        questMessages: npcMessages,
        introPlayed,
        canGoToAct: (act: number) => model.world.canGoToAct(act),
        expansion: model.world.expansion,
        difficulty: model.world.difficulty,
        respecAvailable:
          (model.world as any).respecAvailable ??
          (((model.world.quests[1] ?? 0) & 1) !== 0 &&
            ((model.world.quests[41] ?? 0) & 1) === 0 &&
            (((model.world.quests[41] ?? 0) & 2) !== 0 || model.world.difficulty === 2)),
      }
      if (wp.npcMenu && wp.npcMenu.npcId === npc.npcId && npc.npcId === prev.npcId) {
        wp.npcMenu.x = anchor.x
        wp.npcMenu.y = anchor.y
        wp.npcMenu.questMessages = npcMessages ? [...npcMessages] : []
        ;(wp.npcMenu as any).context = menuCtx
        if (typeof (wp as any).buildNpcMenuOptions === 'function') {
          const nextPrimaryOptions = (wp as any).buildNpcMenuOptions(desc, menuCtx)
          wp.npcMenu.primaryOptions = nextPrimaryOptions
          if (!wp.npcMenu.talking && wp.npcMenu.submenu !== 'respec') {
            // The Akara respec confirm submenu (D2Client.dll 0x6faf9c80) owns its options until confirm/cancel.
            const nextOptions =
              wp.npcMenu.submenu === 'talk' && typeof (wp as any).buildNpcTalkSubmenuOptions === 'function'
                ? (wp as any).buildNpcTalkSubmenuOptions(desc, menuCtx)
                : nextPrimaryOptions
            wp.npcMenu.options = nextOptions
            if ((wp.npcMenu.hoveredOptionIdx ?? -1) >= nextOptions.length) {
              wp.npcMenu.hoveredOptionIdx = Math.max(-1, nextOptions.length - 1)
            }
          }
        }
      } else if (wp.npcSpeech != null && !wp.npcMenu) {
        // D2Client.dll 0x6FAFA6DE -> 0x6FAFA7B2: refuse opening a new NPC menu while speech is active.
        // Emit 9-byte C2S 0x30 (NpcCancel) once (and clear pending npcInteraction via noteOutgoingCommand),
        // and never fall through to openNpcMenu on subsequent syncs while speech remains active.
        speechRefused = true
        if (npc.npcId !== prev.npcId) {
          const cancelCmd = {
            type: 'NpcCancel' as const,
            target: { unitType: 1 as const, id: npc.npcId >>> 0 },
            npcId: npc.npcId >>> 0,
          }
          model.world.noteOutgoingCommand?.(cancelCmd)
          model.emitCommand(cancelCmd)
        }
      } else {
        // D2Client.dll 0x6FAFA805..0x6FAFA872: consume welcome-back flag (+0x12, set by S2C 0x91 at
        // 0x6FAF5E10), promoting greeting mode edi = 2; then consume greeting-pending (+0x15, starts 1)
        // and emit 3-byte C2S 0x4D (PlayNpcMessage) whenever edi == 2 and +0x15 was 1.
        const hasWelcomeBack = Boolean(model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx))
        if (hasWelcomeBack) {
          model.world._npcWelcomeBackFlags.delete(desc.hcIdx)
          model.world._npcWelcomeBackConsumedIds?.add?.(desc.hcIdx)
          ;(menuCtx as { returnGreeting?: boolean }).returnGreeting = true
        }
        const greetingPending = !model.world._npcGreetingConsumedIds?.has?.(desc.hcIdx)
        if (greetingPending) {
          model.world._npcGreetingConsumedIds?.add?.(desc.hcIdx)
          if (hasWelcomeBack) {
            model.emitCommand({
              type: 'PlayNpcMessage',
              classId: desc.hcIdx & 0xffff,
            })
          }
        }
        ;(wp as any).openNpcMenu(desc, anchor.x, anchor.y, npc.npcId, menuCtx)
      }
    }
  }

  // D2Client.dll 0x6fafba20 -> 0x6faf5ff0 / 0x6fafb230:
  // Auto-pop speech on menu === 0 from S2C 0x27 and dispatch C2S 0x31 (+ 0x40 for quest topics).
  const isAutoQuestMessage = (
    m: { readonly menu: number; readonly stringId: number },
    desc?: TownNpcServiceDescriptor,
  ): boolean =>
    m.menu === 0 &&
    m.stringId > 0 &&
    (desc === undefined || !isForeignNpcTalkStringId113c(desc.hcIdx, m.stringId, model.world.act)) &&
    !isNpcIntroMessageId(m.stringId) &&
    resolveQuestTitleKeyForMsgId(m.stringId) !== undefined
  const isAutoIntroMessage = (
    m: { readonly menu: number; readonly stringId: number },
    desc?: TownNpcServiceDescriptor,
  ): boolean =>
    m.menu === 0 &&
    m.stringId > 0 &&
    isNpcIntroMessageId(m.stringId) &&
    (desc === undefined || doesNpcOwnIntroStringId113c(desc.hcIdx, m.stringId, model.world.act))
  const playNextAutoNpcSpeech = (
    npcUnitId: number,
    desc: TownNpcServiceDescriptor,
    prevStringId?: number,
  ): void => {
    const chainClose = (finishedStringId: number): void => {
      if (model.world.npcInteraction.npcId === npcUnitId) {
        playNextAutoNpcSpeech(npcUnitId, desc, finishedStringId)
      }
    }
    // D2Client.dll 0x6FAF5FF0 -> 0x6FBA42F4: check 2-entry chained follow-up table
    // (`123 -> 126`, `125 -> 126`) BEFORE scanning S2C 0x27 menu===0 entries.
    if (prevStringId !== undefined) {
      const chainedId = resolveChainedNpcSpeechId113c(prevStringId)
      if (chainedId !== null && !model.playedAutoQuestStringIds.has(chainedId)) {
        ;(wp as any).activeNpcId = npcUnitId
        model.playedAutoQuestStringIds.add(chainedId)
        model.questMessage(npcUnitId, chainedId)
        model.requestQuestData()
        wp.openNpcSpeech(desc, undefined, 'quest', chainedId, () => chainClose(chainedId))
        return
      }
    }
    const currentMsgs = model.world.getNpcMessages(npcUnitId) ?? model.world.npcInteraction.messages
    const introPlayed = model.world.hasNpcIntroPlayed(model.world.act, desc.hcIdx)
    const nextMsg =
      !introPlayed
        ? currentMsgs?.find(
            (m: any) => isAutoIntroMessage(m, desc) && !model.playedAutoQuestStringIds.has(m.stringId),
          )
        : undefined
    const nextQuestMsg = currentMsgs?.find(
      (m: any) => isAutoQuestMessage(m, desc) && !model.playedAutoQuestStringIds.has(m.stringId),
    )
    if (nextMsg) {
      ;(wp as any).activeNpcId = npcUnitId
      const stringId = nextMsg.stringId
      model.playedAutoQuestStringIds.add(stringId)
      model.world.markNpcIntroPlayed(model.world.act, desc.hcIdx)
      model.questMessage(npcUnitId, stringId)
      const introText = resolveNpcDialogueTblText(desc, {
        topic: 'quest',
        questStringId: stringId,
        lang: wp.lang,
      })
      wp.openNpcSpeech(desc, introText, 'intro', stringId, () => chainClose(stringId))
      return
    }
    if (nextQuestMsg) {
      ;(wp as any).activeNpcId = npcUnitId
      const stringId = nextQuestMsg.stringId
      model.playedAutoQuestStringIds.add(stringId)
      model.questMessage(npcUnitId, stringId)
      model.requestQuestData()
      wp.openNpcSpeech(desc, undefined, 'quest', stringId, () => chainClose(stringId))
    }
  }
  if (
    !speechRefused &&
    npc.npcId !== null &&
    activeWin === 'none' &&
    !isHireOpen &&
    !isArtisanOpenOrPending &&
    wp.npcSpeech === null
  ) {
    const desc = model.tryNpcDescriptor(npc.npcId)
    const introPlayed = desc
      ? model.world.hasNpcIntroPlayed(model.world.act, desc.hcIdx)
      : true
    const hasPendingAutoNpcMessage =
      npcMessages?.some(
        (m: any) =>
          ((isAutoIntroMessage(m, desc) && !introPlayed) || isAutoQuestMessage(m, desc)) &&
          !model.playedAutoQuestStringIds.has(m.stringId),
      ) === true
    const npcUnitForNonMenu = (npc.unitType ?? 1) === 1 ? model.world.getUnit('monster', npc.npcId) : undefined
    const isNonMenuNpc = Boolean(
      npcUnitForNonMenu && NON_MENU_NPC_CLASS_IDS_113C.has(npcUnitForNonMenu.classId),
    )
    if (desc && hasPendingAutoNpcMessage) {
      playNextAutoNpcSpeech(npc.npcId, desc)
    } else if (isNonMenuNpc) {
      // D2Client.dll 0x6FAFBBC7 -> 0x6FAF5C50 (IsNonMenuNpc) -> 0x6FAFBBEC (0x6FAF7B20):
      // Auto-cancel non-menu NPCs (13 exact IDs in 0x6FAF5C50) via C2S 0x30 when no menu 0/1 speech exists.
      const hasMenu01Speech =
        npcMessages?.some((m: any) => m && (m.menu === 0 || m.menu === 1) && m.stringId > 0) === true
      if (!hasMenu01Speech) {
        model.cancelNpcSession(npc.npcId)
      }
    } else if (
      desc &&
      !hasPendingAutoNpcMessage &&
      (model.world.consumeNpcInitWantsInteract() ||
        (!introPlayed &&
          !model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx) &&
          !model.world._npcWelcomeBackConsumedIds?.has?.(desc.hcIdx)))
    ) {
      const playerClass = model.world.self.charClass ?? model.world.self.classId ?? undefined
      const classIntroStrId = resolveNpcIntroStringId113c(desc.hcIdx, model.world.act, playerClass)
      const introTblKey =
        resolveNpcIntroTblKey113c(desc.hcIdx, model.world.act, playerClass, desc.npcTxtKey) ??
        NPC_CANONICAL_INTRO_KEYS[desc.npcTxtKey] ??
        desc.npcTxtKey
      const introText =
        resolveNpcDialogueTblText(introTblKey, { lang: wp.lang }) ??
        resolveNpcDialogueTblText(desc, { topic: 'intro', lang: wp.lang })
      const c2sIntroMsgId = resolveNpcIntroMsgIdByTblKey(
        NPC_CANONICAL_INTRO_KEYS[desc.npcTxtKey] ?? desc.npcTxtKey,
      )
      const speechIntroMsgId =
        classIntroStrId !== undefined && classIntroStrId > 0 ? classIntroStrId : c2sIntroMsgId
      model.world.markNpcIntroPlayed(model.world.act, desc.hcIdx)
      if (c2sIntroMsgId !== undefined) {
        model.questMessage(npc.npcId, c2sIntroMsgId)
      }
      ;(wp as any).activeNpcId = npc.npcId
      wp.openNpcSpeech(desc, introText, 'intro', speechIntroMsgId, undefined)
    }
  }

  // D2Client.dll 0x6fafba20 -> 0x6fb21460 -> 0x6fb212c0:
  // Object speech boxes (`unitType === 2`, e.g. Tower Tome `127`, Horadric Orifice `396`, Ancients Altar `20002`, etc.)
  if (
    npc.unitType === 2 &&
    npc.npcId !== null &&
    (wp.npcSpeech === null || !wp.npcMenu?.talking)
  ) {
    const objId = npc.npcId
    const nextObjMsg = npcMessages?.find((m: any) => m.stringId > 0 && !model.playedAutoQuestStringIds.has(m.stringId))
    if (nextObjMsg) {
      const stringId = nextObjMsg.stringId
      model.playedAutoQuestStringIds.add(stringId)
      const tblKey = CANONICAL_NPC_MSG_ID_TO_TBL_KEY[stringId]
      const text =
        (tblKey ? lookupTbl(tblKey, wp.lang) : undefined) ??
        lookupTbl(`string#${stringId}`, wp.lang) ??
        ''
      if (text) {
        wp.openStandaloneSpeech('', text, {
          stringId,
          mode: 0,
          onClose: () => {
            model.world.clearObjectNpcInteraction(objId)
            model.playedAutoQuestStringIds.delete(stringId)
            // D2Client.dll 0x6FB2D389..0x6FB2D3B1 -> 0x6FB2CF6B:
            // Only the 5 whitelisted object scroll stringIds emit C2S 0x31(0xffffffff, stringId) on close.
            if (STANDALONE_SPEECH_CLOSE_ACK_IDS_113C.has(stringId)) {
              model.questMessage(0xffffffff, stringId)
            }
          },
        })
      } else {
        model.world.clearObjectNpcInteraction(objId)
      }
    }
  }

  if ((npc.npcId === null || isHireOpen) && wp.npcMenu && wp.npcMenu.npcId !== null) {
    if (npc.npcId === null || isHireOpen) {
      wp.npcMenu = null
    }
  }
  if (npc.npcId === null && prev.npcId !== null) {
    if (wp.npcSpeech && wp.npcSpeech.npcId === prev.npcId) {
      wp.npcSpeech = null
    }
    ;(wp as any).activeNpcId = null
  }

  // b. Trade / gamble window: store items come from 0x9C AddToShop (`containers.shop`).
  // D2Client.dll 0x6FAF6150 (D2CLIENT_GetCurrentInteractingNPC) & 0x6FAF8C80 (D2CLIENT_OpenNPCStore):
  // if the interacted monster NPC unit is absent from the client unit table (unloaded via 0x0A / 0x08 RoomHide),
  // GetCurrentInteractingNPC returns NULL and closes/skips the store cleanly without crashing (#2009).
  const npcWin = (npc.window !== 'none' ? npc.window : (npc.activeWindow ?? 'none')) as string
  const prevWin = (prev.window !== 'none' ? prev.window : (prev.activeWindow ?? 'none')) as string
  const hasMonsterNpcUnit =
    npc.npcId !== null && (npc.unitType ?? 1) !== 2
      ? model.world.getUnit('monster', npc.npcId) !== undefined
      : true
  if ((npcWin === 'trade' || npcWin === 'gamble') && npc.npcId !== null && hasMonsterNpcUnit) {
    const npcId = npc.npcId
    const desc = model.tryNpcDescriptor(npcId)
    if (!desc) throw new Error(`HudModel: store opened for NPC #${npcId} without a service descriptor`)
    let questHash = 0
    const qArr = model.world.quests
    if (Array.isArray(qArr)) {
      for (let i = 0; i < qArr.length; i++) {
        questHash = ((questHash * 31) + (qArr[i] ?? 0)) | 0
      }
    }
    const vendorKey = `${npcId}:${npcWin}:${model.lastSyncedContainersRev}:${model.lastSyncedContainersDigest}:${model.world.self.level}:${model.world.self.weaponSet}:${model.world.difficulty}:${model.world.self.stats.get(87)}:${questHash}`
    if (model.lastSyncedVendorKey !== vendorKey) {
      const ctx = model.priceContext(npcId)
      const price = model.requireVendorPrice()
      const gamble = npcWin === 'gamble'
      const items = [...model.world.containers.shop.values()].map((item: ItemData) => ({
        storePage: item.storePage,
        placement: {
          item: { ...model.toUiItem(item), buyCost: price(item, gamble ? 2 : 0, ctx) },
          col: item.gridX,
          row: item.gridY,
        },
      }))
      wp.setVendorShop({ npcId, descriptor: desc, mode: npcWin as 'trade' | 'gamble', items })
      const canRepair = desc.canRepair && !gamble
      wp.vendorRepairAllCost = canRepair ? model.requireVendorRepairAll()(ctx) : null
      model.decoratePlayerItemPrices(hud, price, ctx, canRepair)
      model.lastSyncedVendorKey = vendorKey
    }
    if (prevWin !== npcWin || prev.npcId !== npcId) hud.showVendorPanel()
  } else if (
    npc.npcId !== null &&
    (npcWin === 'orifice' || hasMonsterNpcUnit) &&
    (npcWin === 'hire' ||
      activeWin === 'hire' ||
      npcWin === 'imbue' ||
      npcWin === 'add_sockets' ||
      npcWin === 'personalize' ||
      npcWin === 'orifice')
  ) {
    const targetWin = (npcWin === 'hire' || activeWin === 'hire') ? 'hire' : npcWin
    hud.releaseReplacedServerPanel113c(targetWin as any)
    hud.leftPanel = targetWin as any
    ;(wp as any).activePanel = targetWin
    if (targetWin === 'hire') {
      wp.npcMenu = null
    }
    if (
      targetWin === 'imbue' ||
      targetWin === 'add_sockets' ||
      targetWin === 'personalize' ||
      targetWin === 'orifice'
    ) {
      hud.rightPanel = 'inv'
      hud.inventory.visible = true
    }
  } else if (
    (npc.npcId !== null && !hasMonsterNpcUnit) ||
    prevWin !== 'none' ||
    (npc.npcId === null && prev.npcId !== null)
  ) {
    if (npc.npcId !== null && !hasMonsterNpcUnit) {
      wp.npcMenu = null
      if (wp.npcSpeech && wp.npcSpeech.npcId === npc.npcId) {
        wp.npcSpeech = null
      }
      ;(wp as any).activeNpcId = null
      model.lastSyncedVendorKey = null
      if (hud.leftPanel === 'vendor') {
        wp.clearVendorShop()
        hud.hideLeftPanelFromWorld('vendor')
      } else if (
        hud.leftPanel === 'hire' ||
        hud.leftPanel === 'imbue' ||
        hud.leftPanel === 'add_sockets' ||
        hud.leftPanel === 'personalize'
      ) {
        hud.leftPanel = 'none'
        ;(wp as any).activePanel = 'none'
        if (hud.rightPanel === 'inv' && hud.inventory.cursorItem === null) {
          hud.rightPanel = 'none'
          hud.inventory.visible = false
        }
        hud.syncPublishedState()
      }
    } else if (
      prevWin === 'trade' ||
      prevWin === 'gamble' ||
      (npc.npcId === null && prev.npcId !== null && hud.leftPanel === 'vendor')
    ) {
      model.lastSyncedVendorKey = null
      wp.clearVendorShop()
      hud.hideLeftPanelFromWorld('vendor')
    } else if (
      (prevWin !== 'none' && (hud.leftPanel as string) === prevWin) ||
      (npc.npcId === null &&
        prev.npcId !== null &&
        (hud.leftPanel === 'hire' ||
          hud.leftPanel === 'imbue' ||
          hud.leftPanel === 'add_sockets' ||
          hud.leftPanel === 'personalize' ||
          hud.leftPanel === 'orifice'))
    ) {
      if ((wp as any).questRewardItem) {
        if (!hud.inventory.cursorItem) {
          hud.inventory.cursorItem = (wp as any).questRewardItem
        } else {
          hud.inventory.autoPlaceInGrid((wp as any).questRewardItem)
        }
        ;(wp as any).questRewardItem = null
      }
      ;(wp as any).hoveredQuestRewardItem = null
      const keepInvOpenForArtisanCursor =
        (prevWin === 'imbue' || prevWin === 'add_sockets' || prevWin === 'personalize') &&
        hud.inventory.cursorItem !== null
      hud.leftPanel = 'none'
      ;(wp as any).activePanel = 'none'
      if (hud.rightPanel === 'inv' && !keepInvOpenForArtisanCursor) {
        hud.rightPanel = 'none'
        hud.inventory.visible = false
      }
      hud.syncPublishedState()
    }
  }

  // c. Stash: opened by S2C 0x77 action 0x10, closed when 0x4F 0x12 is sent.
  if (npc.stashOpen && !prev.stashOpen) hud.showStashPanel()
  else if (!npc.stashOpen && prev.stashOpen) hud.hideLeftPanelFromWorld('stash')

  // c2. Horadric Cube: opened by S2C 0x77 action 0x15 (UPDATEUI_OPENCUBE), closed when 0x4F 0x17 is sent.
  // D2Client.dll 0x6FB48070..0x6FB48130: if showCubePanel() is rejected (speech, policy, or dead),
  // clear cubeOpen so world state does not claim the cube UI is open.
  if (npc.cubeOpen && !prev.cubeOpen) {
    if (!hud.showCubePanel()) {
      ;(model.world.npcInteraction as { cubeOpen: boolean }).cubeOpen = false
    }
  } else if (!npc.cubeOpen && prev.cubeOpen) {
    hud.hideLeftPanelFromWorld('cube')
  }

  // d. S2C 0x2A NPCTransaction: react once per reply (`D2Client.dll 0x6FAFB420` non-shop & `0x6FAFB5D0` shop).
  const txn = model.world.lastNpcTransaction
  if (txn && txn.seq !== model.handledNpcTransactionSeq) {
    model.handledNpcTransactionSeq = txn.seq
    const fromShop = activeWin === 'trade' || activeWin === 'gamble' || hud.leftPanel === 'vendor'
    const msgKey = npcTransactionMessageKey(txn.result)
    if (msgKey !== null) {
      const text = requireTbl(msgKey, hud.lang)
      model.lastNpcTransactionMessage = { tblKey: msgKey, text }
      // D2Client.dll 0x6FAFB514/0x6FAFB819: red (color=1) modal popup with TBL 0x0D4B ('Continue') button.
      wp.openNpcTransactionErrorModal(text, { fromShop })
      wp.showVendorStatus(text, 'red')
    } else if (txn.result === 1) {
      model.uiSound?.(NPC_SELL_SOUND_ID)
    } else if (txn.result === 0) {
      // D2Client.dll 0x6fafb694..0x6fafb6ae: buy success plays [0x6fbc9753] (the bought item's dropsound,
      // stored by the 0x32 request) and clears it (#991).
      const buySound = model.pendingVendorBuySoundId
      model.pendingVendorBuySoundId = 0
      if (buySound > 0) model.uiSound?.(buySound)
    } else {
      // D2Client.dll 0x6FAFB43D/0x6FAFB5FB -> 0x6FB0AC00..0x6FB0AC45:
      // result === 5 (hire) unconditionally resets gPortraitDisplayMode ([0x6FBCC284] = 0), calls
      // SetUIState(0x23, 0, 0) (`portraitUiOpen113c = true`, no bExpansion check — never clobber via
      // showPartyPortraits setter in Classic), and flags gShowHirelingTip ([0x6FBCC29C] = 1).
      if (txn.result === 5) {
        wp.hirelingTipPending = true
        hud.portraitDisplayMode113c = 0
        hud.portraitUiOpen113c = true
      }
      // D2Client.dll 0x6FAFB54A..0x6FAFB597 (non-shop eNpcUiState == 0x0A, result in {3, 5, 6}):
      // If active NPC is any of the 5 Deckard Cain IDs (244, 245, 246, 265, 520), hide Identify Items
      // and reopen the NPC menu via 0x6FAF8B20 (without replaying greeting).
      if (!fromShop && (txn.result === 3 || txn.result === 5 || txn.result === 6) && npc.npcId !== null) {
        const desc = model.tryNpcDescriptor(npc.npcId)
        if (desc) {
          const isCain = CAIN_NPC_CLASS_IDS_113C.has(desc.hcIdx)
          const npcScreen = model.resolveNpcScreenPosition(npc.npcId, hud)
          const anchor = npcScreen ? computeNpcMenuAnchor(npcScreen.x, npcScreen.y) : { x: 400, y: 220 }
          const prevCtx = (wp.npcMenu as any)?.context ?? (wp._hireOriginNpc as any)?.context ?? {}
          ;(wp as any).openNpcMenu(desc, anchor.x, anchor.y, npc.npcId, {
            ...prevCtx,
            suppressGreeting: true,
            ...(isCain ? { hasUnidentifiedItems: false, unidentifiedItemCount: 0 } : {}),
          })
        }
      }
    }
  }
  // d2. D2Client.dll 0x6FAF7AB0 -> 0x6FAF7920: on shop tx completion (`world.npcShopRefreshSeq`),
  // clear vendor hover/tooltip state and restore active shop trade UI state.
  const shopRefreshSeq = model.world.npcShopRefreshSeq ?? 0
  if (shopRefreshSeq !== model.handledNpcShopRefreshSeq) {
    model.handledNpcShopRefreshSeq = shopRefreshSeq
    if (hud.inventory) {
      hud.inventory.hoveredItem = null
      if ('hoveredSource' in hud.inventory) {
        ;(hud.inventory as { hoveredSource?: unknown }).hoveredSource = null
      }
    }
    if ((wp as any).hoveredVendorItem !== undefined) {
      ;(wp as any).hoveredVendorItem = null
    }
  }
}

export function decoratePlayerItemPricesImpl(
  model: any,
  hud: HudManager,
  price: VendorPriceFn,
  ctx: VendorPriceContext,
  canRepair: boolean,
): void {
  const decorate = (ui: UiInventoryItem, raw: ItemData): UiInventoryItem => {
    const sellCost = price(raw, 1, ctx)
    // D2Client.dll 0x6FAF635C..0x6FAF63EA (repair cursor mode at a repairing NPC): an unidentified
    // item gets TBL 0x0FB6 in red instead of a price (0x6FAF6365..0x6FAF6395); otherwise the repair
    // price (type 3, label 0x0D02) is shown only when 0x6FAF5B40 says the item needs repair.
    const repairUnidentified = canRepair && raw.identified === false
    const needsRepair = canRepair && !repairUnidentified && itemNeedsRepairFromWorld113c(ctx.world, raw)
    return {
      ...ui,
      sellCost,
      sellPrice: sellCost,
      ...(needsRepair ? { repairCost: price(raw, 3, ctx) } : {}),
      ...(repairUnidentified ? { repairUnidentified: true } : {}),
    }
  }
  hud.inventory.gridItems = hud.inventory.gridItems.map((pl) => {
    const raw = model.world.containers.inventory.get(Number(pl.item.id))
    if (!raw) throw new Error(`HudModel: inventory item ${pl.item.id} missing from ClientWorld`)
    return { ...pl, item: decorate(pl.item, raw) }
  })
  for (const raw of model.world.containers.equipment.values()) {
    const bodyLoc = raw.bodyLoc || raw.equippedSlot
    if (bodyLoc === 11) {
      if (hud.inventory.swapWeapons.weapon1) {
        hud.inventory.swapWeapons.weapon1 = decorate(hud.inventory.swapWeapons.weapon1, raw)
      }
      continue
    }
    if (bodyLoc === 12) {
      if (hud.inventory.swapWeapons.weapon2) {
        hud.inventory.swapWeapons.weapon2 = decorate(hud.inventory.swapWeapons.weapon2, raw)
      }
      continue
    }
    const slot = BODY_LOC_TO_EQUIP_SLOT[bodyLoc]
    const ui = slot ? hud.inventory.equipped[slot] : undefined
    if (slot && ui) hud.inventory.equipped[slot] = decorate(ui, raw)
  }
  if (model.world.containers.cursor && hud.inventory.cursorItem) {
    hud.inventory.cursorItem = decorate(hud.inventory.cursorItem, model.world.containers.cursor)
  }
  model.lastSyncedGridItemsRef = hud.inventory.gridItems
  model.lastSyncedCursorItemRef = hud.inventory.cursorItem
}

export function syncHoveredMonsterTargetImpl(model: any): void {
  const hud = model.hudManager
  if (!hud) return
  if (model.hoveredMonsterId === null) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  const unit = model.world.getUnit('monster', model.hoveredMonsterId)
  // D2Client.dll 0x6FB70986..0x6FB70ABD: dead monster corpses (mode === 12) show a red hover bar outside town.
  const isCorpse = Boolean(unit && unit.mode === 12 && !isTownLevel(model.world.areaId))
  if (
    !unit ||
    unit.isNpc ||
    isTownNpcHcIdx(unit.classId) ||
    ((unit.flags ?? 0) & 0x200000) !== 0 ||
    (!isCorpse && (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12))
  ) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  // D2Client.dll 0x6FB01A2A..0x6FB01A75: update [0x6FBA2188] (last hovered) and [0x6FBA218C] (last defense),
  // and immediately refresh characterSheet.attrs so Defense/AR tooltips do not read stale monster stats.
  if (!isCorpse && shouldTrackHoveredMonster113c(unit.classId)) {
    const hoverChanged = model.lastHoveredMonsterClassId !== unit.classId
    model.lastHoveredMonsterClassId = unit.classId
    const trackDef = shouldTrackDefenseMonster113c(unit.classId)
    const defChanged = trackDef && model.lastDefenseMonsterClassId !== unit.classId
    if (trackDef) {
      model.lastDefenseMonsterClassId = unit.classId
    }
    const sheetAttrs = (hud.charSheet ?? (hud as { characterSheet?: HudManager['charSheet'] }).characterSheet)?.attrs
    if ((hoverChanged || defChanged) && sheetAttrs) {
      const sheetLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
      const monOpts = {
        expansion: model.world.expansion !== false,
        ladder: Boolean(model.world.ladder),
        gameType: model.world.gameType,
      }
      if (hoverChanged) {
        const hs = computeMonsterHoverCombatStats113c(unit.classId, model.world.difficulty, monOpts)
        sheetAttrs.lastMonsterClassId = unit.classId
        if (hs) {
          sheetAttrs.lastMonsterName = lookupTbl(hs.nameKey, sheetLang) ?? ''
          sheetAttrs.lastMonsterLevel = hs.level
          sheetAttrs.lastMonsterDefense = hs.defense
        }
      }
      if (defChanged) {
        const ds = computeMonsterHoverCombatStats113c(unit.classId, model.world.difficulty, monOpts)
        sheetAttrs.lastDefenseMonsterClassId = unit.classId
        if (ds) {
          sheetAttrs.lastDefenseMonsterName = lookupTbl(ds.nameKey, sheetLang) ?? ''
          sheetAttrs.lastDefenseMonsterLevel = ds.level
          sheetAttrs.lastMonsterAttackRating = ds.attackRating
        }
      }
    }
  }
  let customMinionName: { readonly zh: string; readonly en: string } | undefined
  const skinService = getGlobalCharacterSkinService()
  const skinCfg = skinService.getConfig()
  if (skinCfg.enabled && skinCfg.minionsEnabled && !unit.states.has(96)) {
    const petState = model.world.pets?.get?.(unit.id)
    const resolvedOwnerType = unit.ownerType ?? (petState ? 'player' : undefined)
    const resolvedOwnerId = unit.ownerId ?? petState?.ownerId
    const selfId: number | undefined =
      model.world.selfId > 0 ? model.world.selfId : petState?.ownerId
    let ownerClassTok = null
    if (resolvedOwnerType === 'player' && typeof resolvedOwnerId === 'number' && resolvedOwnerId > 0) {
      if (selfId !== undefined && resolvedOwnerId === selfId && typeof model.world.self?.charClass === 'number') {
        ownerClassTok = resolvePlayerClassTokenForUnit(model.world.self.charClass, '')
      } else {
        const ownerPlayer = model.world.getUnit?.('player', resolvedOwnerId)
        if (ownerPlayer) {
          ownerClassTok = resolvePlayerClassTokenForUnit(ownerPlayer.classId, '')
        }
      }
    }
    const match = shouldMinionSkinApply({
      config: skinCfg,
      monsterClassId: unit.classId,
      ownerType: resolvedOwnerType,
      ownerId: resolvedOwnerId,
      localPlayerId: selfId,
      ownerClassToken: ownerClassTok,
      isRevive: false,
    })
    if (match) {
      const minionSpec = skinService.getSelectedMinionSpec(match.ownerClassToken, match.minionKey)
      if (minionSpec) {
        customMinionName = minionSpec.name
      }
    }
  }

  // D2Client.dll 0x6fb708a3..0x6fb708c4: skip town NPCs, non-killable units, and empty NameStr
  // (Skinned player summons have `MonStats.inTown = 1` so they can walk in town; allow them when skinned.)
  const kind = getMonsterKindByHcIdx(unit.classId, model.world.difficulty)
  if (
    kind &&
    ((kind.inTown && !customMinionName) || kind.npc || kind.interact || !kind.killable || !kind.nameKey)
  ) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  let targetInfo = clientUnitToMonsterTargetInfo(unit, model.world.difficulty)
  if (customMinionName) {
    const isChi = (hud as any).lang === 'CHI' || (hud as any)._lang === 'CHI'
    targetInfo = {
      ...targetInfo,
      name: isChi ? customMinionName.zh : customMinionName.en,
      customDisplayName: customMinionName,
    }
  }
  hud.targetMonster = targetInfo
  hud.worldPanels.hoveredMonster = hud.targetMonster
}
