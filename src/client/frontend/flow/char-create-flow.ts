/** Initial flow state construction and 7-class campfire character creation transitions. */

import {
  CAMPFIRE_CLASS_ORDER,
  CAMPFIRE_CLASS_SPECS,
  CAMPFIRE_TO_CHAR_CLASS_ID,
  D2LAUNCH_CAMPFIRE_DESCRIPTORS,
  createInitialHeroAvatarAnims,
  getCampfireSlotHitBox,
  resetHeroAvatarAnims,
} from './campfire-layout.ts'
import { closeConfirmDialog } from './confirm-dialogs.ts'
import { resolveClassNameByTbl } from './localization.ts'
import { isValidCharacterName } from './shared.ts'
import type {
  BnetFlowState,
  CampfireAnimPhase,
  CampfireClassId,
  CampfireClassSlotState,
  CampfireFrame0Bounds,
  RosterCharacter,
} from './types.ts'
import { parseMcpAvatarStatstring } from '../statstring-avatar.ts'

export function createInitialFlowState(initialRoster: RosterCharacter[] = []): BnetFlowState {
  const campfireClasses = {} as Record<CampfireClassId, CampfireClassSlotState>
  for (const id of CAMPFIRE_CLASS_ORDER) {
    const desc = D2LAUNCH_CAMPFIRE_DESCRIPTORS[id]
    const frame0Bounds: Record<CampfireAnimPhase, CampfireFrame0Bounds> = {
      nu1: { ...desc.frame0Bounds.nu1 },
      nu2: { ...desc.frame0Bounds.nu2 },
      fw: { ...desc.frame0Bounds.fw },
      nu3: { ...desc.frame0Bounds.nu3 },
      bw: { ...desc.frame0Bounds.bw },
    }
    campfireClasses[id] = {
      id: desc.id,
      heroToken: desc.heroToken,
      classTblId: desc.classTblId,
      nameEn: resolveClassNameByTbl(id),
      anchorX: desc.anchorX,
      anchorY: desc.anchorY,
      frame0Bounds,
      hitBox: getCampfireSlotHitBox({
        anchorX: desc.anchorX,
        anchorY: desc.anchorY,
        phase: 'nu1',
        frame0Bounds,
      }),
      phase: 'nu1',
      frameIndex: 0,
      phaseTicks: 0,
      frameCount: { ...desc.frameCount },
      frameRate: { ...desc.frameRate },
    }
  }

  return {
    stage: 'main_menu',
    playMode: 'bnet',
    singlePlayerEnabled: false,
    gateway: '',
    stageTicks: 0,
    globalTick: 0,
    tickAccumulatorMs: 0,
    lastFrameTimeMs: null,
    bnetConnectStage: 0,

    // No prefilled credentials: the user (or a configured bot) must type them.
    accountName: '',
    accountPassword: '',
    accountVerifyPassword: '',
    loginError: null,
    termsScrollLine: 0,
    termsScrollOffset: 0,
    popupModal: null,
    popup: null,

    campfireClasses,
    hoveredClass: null,
    selectedClass: null,
    charName: '',
    isExpansion: true,
    isHardcore: false,
    isLadder: true,
    charCreateError: null,

    roster: [...initialRoster],
    avatarAnims: createInitialHeroAvatarAnims(),
    selectedSlotIndex: 0,
    charSelectScrollOffset: 0,
    deleteConfirmOpen: false,
    confirmDialog: null,

    lobbySubPanel: 'create',
    gemActivated: false,
    channelName: '',
    chatMessages: [],
    chatEntries: [],
    lobbyChatScroll: 0,
    chatInput: '',
    gameName: '',
    gamePassword: '',
    gameDescription: '',
    maxPlayers: '8',
    charDifferenceEnabled: false,
    charDifference: '99',
    recordSinglePlayer: false,
    singlePlayerDifficultyDialogOpen: false,
    difficulty: 'normal',
    createGameError: null,
    realmGames: [],
    selectedGameName: '',
    selectedGameInfo: null,
    joinGameListScroll: 0,
    joinGameDetailsScroll: 0,
    lastError: null,
    statusText: '',

    doorFrame: 0,
    sceneReady: false,

    endGame: null,
    disconnectError: null,

    activeInput: null,
  }
}

/**
 * Enter Stage 3 (`char_create`) and reset all 7 classes to campfire back idle (`nu1`).
 */
export function enterCharCreate(state: BnetFlowState): void {
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.stage = 'char_create'
  state.stageTicks = 0
  state.hoveredClass = null
  state.selectedClass = null
  state.charName = ''
  state.isExpansion = true
  state.isHardcore = false
  state.isLadder = state.playMode !== 'single'
  state.charCreateError = null
  state.activeInput = null
  for (const id of CAMPFIRE_CLASS_ORDER) {
    const slot = state.campfireClasses[id]
    slot.phase = 'nu1'
    slot.frameIndex = 0
    slot.phaseTicks = 0
    slot.hitBox = getCampfireSlotHitBox(slot)
  }
}

/**
 * Hover a class at the campfire (`nu1` <-> `nu2`) per `D2Win.dll` `0x6f8f0966` (`ANIMIMAGE_OnMouseMove`):
 * Toggling between `nu1` and `nu2` preserves continuous `frameIndex` and `phaseTicks` without resetting to 0.
 */
export function hoverCampfireClass(state: BnetFlowState, classId: CampfireClassId | null): void {
  if (state.stage !== 'char_create') return
  const prev = state.hoveredClass
  if (prev === classId) return
  if (prev && state.campfireClasses[prev].phase === 'nu2') {
    const prevSlot = state.campfireClasses[prev]
    prevSlot.phase = 'nu1'
    const loopLen = Math.max(1, (prevSlot.frameCount.nu1 || 1) - 1)
    prevSlot.frameIndex = prevSlot.frameIndex % loopLen
    prevSlot.hitBox = getCampfireSlotHitBox(prevSlot)
  }
  state.hoveredClass = classId
  if (classId && state.campfireClasses[classId].phase === 'nu1') {
    const nextSlot = state.campfireClasses[classId]
    nextSlot.phase = 'nu2'
    const loopLen = Math.max(1, (nextSlot.frameCount.nu2 || 1) - 1)
    nextSlot.frameIndex = nextSlot.frameIndex % loopLen
    nextSlot.hitBox = getCampfireSlotHitBox(nextSlot)
  }
}

/**
 * Click one of the 7 classes at the campfire (`D2Launch.dll` @ `0x6fa5d780`):
 * - Previously selected class (if in `fw` or `nu3`) walks back (`bw` -> `nu1`)
 * - Newly clicked class walks forward (`fw` -> `nu3`) and focuses the `charName` input box.
 */
export function selectCampfireClass(state: BnetFlowState, classId: CampfireClassId): void {
  if (state.stage !== 'char_create') return
  const prev = state.selectedClass
  if (prev === classId) {
    state.activeInput = 'charName'
    return
  }
  if (prev) {
    const prevSlot = state.campfireClasses[prev]
    if (prevSlot.phase === 'fw' || prevSlot.phase === 'nu3') {
      prevSlot.phase = 'bw'
      prevSlot.frameIndex = 0
      prevSlot.phaseTicks = 0
      prevSlot.hitBox = getCampfireSlotHitBox(prevSlot)
    } else {
      prevSlot.phase = 'nu1'
      prevSlot.frameIndex = 0
      prevSlot.phaseTicks = 0
      prevSlot.hitBox = getCampfireSlotHitBox(prevSlot)
    }
  }
  state.selectedClass = classId
  state.charCreateError = null
  const nextSlot = state.campfireClasses[classId]
  nextSlot.phase = 'fw'
  nextSlot.frameIndex = 0
  nextSlot.phaseTicks = 0
  nextSlot.hitBox = getCampfireSlotHitBox(nextSlot)
  state.activeInput = 'charName'
}

/**
 * Confirm Character Creation (`OK` button on Stage 3):
 * Validates class selection & character name (`0x6fa54710`), adds the new character to `state.roster`,
 * and transitions to Stage 4 (`char_select`) with the newly created hero selected in Slot 0.
 */
export function submitCharacterCreate(
  state: BnetFlowState,
  strings?: Readonly<Record<string, unknown>>,
): RosterCharacter | null {
  if (state.stage !== 'char_create') return null
  if (!state.selectedClass) {
    return null
  }
  const trimmedName = state.charName.trim()
  if (!isValidCharacterName(trimmedName)) {
    return null
  }
  const spec = CAMPFIRE_CLASS_SPECS[state.selectedClass]
  const unequippedStatstring = new Uint8Array(33)
  unequippedStatstring.fill(0xff)
  unequippedStatstring[0] = 0x84
  unequippedStatstring[1] = 0x80
  unequippedStatstring[13] = CAMPFIRE_TO_CHAR_CLASS_ID[spec.id] + 1
  unequippedStatstring[25] = 1
  unequippedStatstring[26] =
    (state.isExpansion ? 0x20 : 0) | (state.isHardcore ? 0x04 : 0) | (state.isLadder ? 0x40 : 0)
  unequippedStatstring[27] = 0

  const avatarDesc = parseMcpAvatarStatstring(unequippedStatstring, spec.id)
  const newChar: RosterCharacter = {
    id: `${spec.heroToken}-${Date.now()}`,
    name: trimmedName,
    classId: spec.id,
    heroToken: spec.heroToken,
    className: resolveClassNameByTbl(spec.id, strings),
    level: 1,
    isExpansion: state.isExpansion,
    isHardcore: state.isHardcore,
    isLadder: state.isLadder,
    progression: 0,
    maxDifficulty: 'normal',
    statstring: unequippedStatstring,
    components: avatarDesc.components,
    componentColors: avatarDesc.componentColors,
    weaponClass: avatarDesc.weaponClass,
    avatarDesc,
    createdAt: Date.now(),
  }
  state.roster = [newChar, ...state.roster]
  state.selectedSlotIndex = 0
  state.charSelectScrollOffset = 0
  closeConfirmDialog(state)
  state.stageTicks = 0
  state.activeInput = null
  if (state.playMode === 'single') {
    state.stage = 'door_loading'
    state.doorFrame = 0
    state.sceneReady = false
  } else {
    state.stage = 'char_select'
    resetHeroAvatarAnims(state)
  }
  return newChar
}
