/**
 * State hashes, fast-path event predicates, InitUI/cancelable-panel reset, vitals, auto-party, and quest apply.
 */

import type { ServerEvent } from '../../../netproto/index.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import type { SelfPlayerState } from '../../world/self.ts'
import { D2StatId } from '../../world/stat-list.ts'
import { resolveClassCode } from '../hud-item-adapter.ts'
import { CLASS_ID_TO_NAMES } from '../../world/hud-skill-bonuses.ts'
import type { AutoPartyEventLike, HudModelContext } from '../hud-model-context.ts'

type HotkeyBindingLike = {
  readonly hand: 'left' | 'right'
  readonly skill: number
  readonly itemId?: number | undefined
}

type SkillEntryLike = {
  readonly baseLevel?: number | undefined
  readonly level?: number | undefined
  readonly bonus?: number | undefined
}

let _hashAcc = 0

function hashStateCb(st: number): void {
  // Exclude state 121 (`skilldelay`), which is updated cheaply without rebuilding combat stats or skill tree.
  if (st === 121) return
  _hashAcc = Math.imul(_hashAcc ^ (st | 0), 16777619) >>> 0
}

function hashNumPairCb(val: number, id: number): void {
  let h = Math.imul(_hashAcc ^ (id | 0), 16777619) >>> 0
  h = Math.imul(h ^ (val | 0), 16777619) >>> 0
  _hashAcc = h
}

function hashSkillEntryCb(sl: SkillEntryLike, id: number): void {
  let h = Math.imul(_hashAcc ^ (id | 0), 16777619) >>> 0
  h = Math.imul(h ^ ((sl.baseLevel ?? sl.level ?? 0) | 0), 16777619) >>> 0
  h = Math.imul(h ^ ((sl.bonus ?? 0) | 0), 16777619) >>> 0
  _hashAcc = h
}

function hashHotkeyCb(b: HotkeyBindingLike, slot: number): void {
  let h = Math.imul(_hashAcc ^ (slot | 0), 16777619) >>> 0
  h = Math.imul(h ^ (b.hand === 'left' ? 1 : 2), 16777619) >>> 0
  h = Math.imul(h ^ (b.skill | 0), 16777619) >>> 0
  h = Math.imul(h ^ ((b.itemId ?? -1) | 0), 16777619) >>> 0
  _hashAcc = h
}

function hashWaypointCb(wp: number): void {
  _hashAcc = Math.imul(_hashAcc ^ (wp | 0), 16777619) >>> 0
}

export function hashPlayerSkillsAndStates(
  self: SelfPlayerState,
  skillHotkeys: ReadonlyMap<number, HotkeyBindingLike> | undefined,
): number {
  _hashAcc = 2166136261 >>> 0
  if (self.states && self.states.size > 0) {
    self.states.forEach(hashStateCb)
  }
  _hashAcc = Math.imul(_hashAcc ^ 0x9e3779b9, 16777619) >>> 0
  if (self.skills && self.skills.size > 0) {
    self.skills.forEach(hashNumPairCb)
  }
  _hashAcc = Math.imul(_hashAcc ^ 0x85ebca6b, 16777619) >>> 0
  if (self.skillEntries && self.skillEntries.size > 0) {
    self.skillEntries.forEach(hashSkillEntryCb)
  }
  _hashAcc = Math.imul(_hashAcc ^ 0xc2b2ae35, 16777619) >>> 0
  if (self.skillCharges && self.skillCharges.size > 0) {
    self.skillCharges.forEach(hashNumPairCb)
  }
  _hashAcc = Math.imul(_hashAcc ^ 0x9e3779b1, 16777619) >>> 0
  if (self.skillQuantities && self.skillQuantities.size > 0) {
    self.skillQuantities.forEach(hashNumPairCb)
  }
  _hashAcc = Math.imul(_hashAcc ^ 0x27d4eb2f, 16777619) >>> 0
  if (skillHotkeys && skillHotkeys.size > 0) {
    skillHotkeys.forEach(hashHotkeyCb)
  }
  return _hashAcc >>> 0
}

export function hashWaypointsSet(waypoints: Iterable<number> | undefined): number {
  if (!waypoints) return 2166136261 >>> 0
  if (waypoints instanceof Set) {
    if (waypoints.size === 0) return 2166136261 >>> 0
    _hashAcc = 2166136261 >>> 0
    waypoints.forEach(hashWaypointCb)
    return _hashAcc >>> 0
  }
  let h = 2166136261 >>> 0
  for (const wp of waypoints) {
    h = Math.imul(h ^ (wp | 0), 16777619) >>> 0
  }
  return h >>> 0
}

export function hashQuestState(world: ClientWorld): number {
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

export function handleAutoPartyEventImpl(model: HudModelContext, rawEv: ServerEvent | AutoPartyEventLike | null | undefined): void {
  const ev = rawEv as AutoPartyEventLike | null | undefined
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
  model: HudModelContext,
  ev:
    | {
        readonly type?: string | undefined
        readonly kind?: string | undefined
        readonly action?: number | undefined
        readonly location?: number | undefined
        readonly unitType?: unknown
        readonly id?: number | undefined
        readonly unitId?: number | undefined
        readonly npcId?: number | undefined
        readonly npcUnitId?: number | undefined
        readonly isSelf?: boolean | undefined
        readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
        readonly item?: {
          readonly action?: number | undefined
          readonly location?: number | undefined
          readonly container?: string | undefined
          readonly inSocket?: boolean | undefined
        } | undefined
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
  if (type === 'ItemEvent' || type === 'ItemAction') {
    const action = ev.action ?? ev.item?.action
    const loc = ev.location ?? ev.item?.location
    const container = ev.item?.container
    const isGroundOnlyAction = action === 0x00 || action === 0x02
    const isGroundContainer = container === 'ground' || (container === undefined && loc === 3 && !ev.item?.inSocket)
    if (isGroundOnlyAction && isGroundContainer) {
      const hudRev = (model.world.containers as { hudRevision?: number }).hudRevision
      if (hudRev === undefined || model.lastSyncedContainersRev < 0 || hudRev === model.lastSyncedContainersRev) {
        return true
      }
    }
    return false
  }
  if (
    type === 'UnitMove' ||
    type === 'UnitMode' ||
    type === 'UnitOverlay'
  ) {
    if (uType === 'player' || uType === 0) {
      return (
        id > 0 &&
        model.world.selfId !== 0 &&
        id !== model.world.selfId &&
        !(model.world.party && model.world.party.has(id))
      )
    }
    if (uType === 'monster' || uType === 1) {
      return !isMercOrPet()
    }
    return false
  }
  if (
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

export function isFastPathMercOrPetEventImpl(
  model: HudModelContext,
  ev:
    | {
        readonly type?: string | undefined
        readonly unitType?: unknown
        readonly id?: number | undefined
        readonly unitId?: number | undefined
        readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
      }
    | undefined,
): 'merc' | 'pet' | null {
  if (!ev) return null
  const type = ev.type
  if (type !== 'UnitMove' && type !== 'UnitMode' && type !== 'UnitOverlay') return null
  const hud = model.hudManager
  if (!hud || model.lastSyncedHudRef !== hud) return null
  const uType = ev.unitType ?? ev.unit?.unitType
  if (uType !== 'monster' && uType !== 1) return null
  const id = Number(ev.id ?? ev.unitId ?? ev.unit?.id ?? 0)
  if (id <= 0) return null
  if (model.world.npcInteraction?.npcId === id) return null
  const mercRaw = model.world.merc as { mercId?: number; unitId?: number; isDead?: boolean; lifePct?: number; mode?: number } | null
  const mercId = mercRaw?.mercId ?? mercRaw?.unitId
  if (mercId !== undefined && id === mercId) {
    const hudMerc = hud.merc
    if (!hudMerc) return null
    const lifePct = Number(mercRaw?.lifePct ?? 0)
    const isDead = Boolean(mercRaw?.isDead || lifePct <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && lifePct === 0))
    if (Boolean(hudMerc.isDead) !== isDead) return null
    return 'merc'
  }
  if (model.world.pets && model.world.pets.has(id)) {
    return 'pet'
  }
  return null
}

export function syncMercAndPetsFromWorldImpl(model: HudModelContext): void {
  const hud = model.hudManager
  if (!hud) return
  const mercRaw = model.world.merc as { mercId?: number; lifePct?: number; isDead?: boolean; mode?: number } | null
  const hudMerc = hud.merc
  if (mercRaw && hudMerc) {
    const lifePct = Number(mercRaw.lifePct ?? hudMerc.lifePct ?? 0)
    const isDead = Boolean(mercRaw.isDead || lifePct <= 0 || mercRaw.mode === 12 || (mercRaw.mode === 0 && lifePct === 0))
    if (Boolean(hudMerc.isDead) !== isDead) {
      model.syncFromWorld()
      return
    }
    hudMerc.lifePct = isDead ? 0 : lifePct
    const wpMerc = hud.worldPanels?.merc
    if (wpMerc && wpMerc !== hudMerc) wpMerc.lifePct = hudMerc.lifePct
  }
  const portraits = hud.summonPortraits as Array<{ petType: number; count: number; lifePct: number }> | undefined
  if (portraits && portraits.length > 0 && model.world.pets && model.world.pets.size > 0) {
    for (let i = 0; i < portraits.length; i += 1) {
      const entry = portraits[i]!
      let sum = 0
      let cnt = 0
      for (const p of model.world.pets.values()) {
        if (p.isDead || p.petType !== entry.petType) continue
        if (model.world.selfId !== 0 && p.ownerId !== model.world.selfId) continue
        const rawPct = typeof p.lifePct === 'number' ? p.lifePct : 100
        const scale = p.lifePctScale === 100 ? 100 : p.lifePctScale === 128 || rawPct > 100 ? 128 : 100
        sum += Math.max(0, Math.min(100, Math.round((rawPct * 100) / scale)))
        cnt += 1
      }
      if (cnt !== entry.count) {
        model.syncFromWorld()
        return
      }
      if (cnt > 0) {
        entry.lifePct = Math.round(sum / cnt)
      }
    }
  }
  hud.syncPublishedState()
}

export function isFastPathVitalsEventImpl(
  model: HudModelContext,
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
  if (ev.type === 'Experience' || ev.type === 'ExpGain') {
    const selfLevel = model.world.self.level
    if (
      model.lastSyncedHudRef === hud &&
      selfLevel === model.lastSyncedPlayerLevel &&
      hud.charSheet.attrs.level === selfLevel
    ) {
      return true
    }
    return false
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

export function syncVitalsFromWorldImpl(model: HudModelContext): void {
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
  if (hud.charSheet?.attrs) {
    hud.charSheet.attrs.xp = self.experience
  }
  hud.isDead = model.world.isDead
  hud.worldPanels.isDead = model.world.isDead
  hud.syncPublishedState()
}

export function applyQuestEventToPlayerQuestsImpl(
  model: HudModelContext,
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

export function syncInitAndVitals(model: HudModelContext, hud: HudManager): void {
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
    hud.worldPanels.activeNpcId = null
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
}
