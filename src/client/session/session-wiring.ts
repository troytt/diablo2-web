/**
 * Constructor wiring and `SettingsStore` subscription helpers for `OnlineSession`
 * (`src/client/session/session-wiring.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import { D2Rng } from '../../common/rng/d2-rng.ts'
import { AudioRuntime113c } from '../audio/audio-runtime-113c.ts'
import { CommandMapper } from '../input/command-mapper.ts'
import { lookupLevelViewFloorMaterialFlags113c, type LevelView } from '../map/level-view.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import type { ClientSettings } from '../settings/client-settings.ts'
import { HudModel } from '../ui-model/hud-model.ts'
import { vendorPrice113c, vendorRepairAll113c } from '../ui-model/vendor-price.ts'
import { getViewportProfile, type ViewportProfile } from '../view/viewport-profile.ts'
import type { OnlineSessionOptions, SessionContext } from './session-context.ts'
import { applySkillCastSessionSideEffects } from './session-event-processor.ts'
import {
  getWorldSubTileCollisionWord,
  isWorldSubTileBlocked,
  isWorldSubTileCollisionMaskBlocked,
  isWorldSubTileMissileBlocked,
} from './session-level-navigation.ts'

export function wireSessionWorldCallbacks(ctx: SessionContext): void {
  ctx.world.skipSelfTurnStep = true
  ctx.world.skipRemoteUnitStep = true
  ctx.world.setTileMaterialGetter((subX, subY) => {
    const roomArea =
      (typeof ctx.world.resolveAreaFromRevealedRooms === 'function'
        ? ctx.world.resolveAreaFromRevealedRooms(subX, subY)
        : 0) || ctx.world.areaId
    let roomView: LevelView | null = null
    if (roomArea > 0 && typeof ctx.mapService?.peekLevelView === 'function') {
      try {
        roomView = ctx.mapService.peekLevelView(roomArea, 'all') ?? null
      } catch {
        roomView = null
      }
    }
    if (roomView) {
      const flags = lookupLevelViewFloorMaterialFlags113c(roomView, subX, subY)
      if (flags !== 0) return flags
    }
    const lv = ctx.levelView ?? ctx.cachedCollisionView ?? null
    return lv && lv !== roomView ? lookupLevelViewFloorMaterialFlags113c(lv, subX, subY) : 0
  })
  ctx.world.setIsSpeechPlayingGetter(() => ctx.audioRuntime?.isSpeechPlaying() ?? false)
  ctx.unsubQueuedUnitPacketDrain = ctx.world.onQueuedUnitPacketDrained((_unit, drainedEv) => {
    if (drainedEv.type === 'SkillCast' && drainedEv.triggered !== true) {
      applySkillCastSessionSideEffects(ctx, drainedEv)
    }
  })
}

export function wireSessionHudInitialState(
  ctx: SessionContext,
  currentSettings: ClientSettings,
  initialViewport: ViewportProfile,
): void {
  // 1.13c D2Client 0x6FB6F850 (UI_InitOnGameJoin): apply persisted "Always Run" & "PopupHireling" prefs.
  if (typeof currentSettings.alwaysRun === 'boolean') {
    ctx.hudManager.isRunning = currentSettings.alwaysRun
    ctx.world.self.runMode = currentSettings.alwaysRun
  }
  if (typeof currentSettings.popupHirelingDisabled === 'boolean') {
    ctx.world.popupHirelingDisabled = currentSettings.popupHirelingDisabled
  }
  // 1.13c D2Client 0x6FAD7E9C / 0x6FAD7EC4 ("Show HP Text" / "Show MP Text"): restore & persist pins.
  if (typeof currentSettings.showHpText === 'boolean' || typeof currentSettings.showMpText === 'boolean') {
    ctx.hudManager.globes.restorePersistedTextPins113c({
      ...(typeof currentSettings.showHpText === 'boolean' ? { showHpText: currentSettings.showHpText } : {}),
      ...(typeof currentSettings.showMpText === 'boolean' ? { showMpText: currentSettings.showMpText } : {}),
    })
  }
  ctx.hudManager.globes.onTextPinChanged = (showHpText, showMpText) => {
    try {
      ctx.settingsStore.set({ showHpText, showMpText })
    } catch {
      // Ignore storage errors
    }
  }
  // Level entry title quest overrides (D2Client 0x6fb8be88) read `g_QuestAvail` (S2C 0x5E).
  ctx.hudManager.levelEntryQuestSource = ctx.questFx
  // 0x6fb6f0d0 reads the player's room level and skips frames without a room (#10331). After an act-changing
  // LoadAct the revealed rooms are pruned, so the interim act-town `areaId` never reaches the title.
  ctx.hudManager.levelEntryLevelSource = () => {
    const world = ctx.world
    if (world.areaId <= 0) return null
    return world.resolveAreaFromRevealedRooms(world.self.x, world.self.y) > 0 ? world.areaId : null
  }
  ctx.hudManager.resize(initialViewport.width, initialViewport.height)
  ctx.hudManager.setHudEnhancements({
    showBasePlusBonusStats: currentSettings.showBasePlusBonusStats,
    showBasePlusBonusSkills: currentSettings.showBasePlusBonusSkills,
    showStatGainTooltips: currentSettings.showStatGainTooltips,
    showWeaponDamageFormula: currentSettings.showWeaponDamageFormula,
    showAdvancedStatsButton: currentSettings.showAdvancedStatsButton,
    showRuneNumbers: currentSettings.showRuneNumbers,
    showItemStatRanges: currentSettings.showItemStatRanges,
  })
  ctx.hudManager.setGroundItemEnhancements({
    showUniqueSetBeams: currentSettings.showUniqueSetBeams,
    alwaysShowUniqueSetLabels: currentSettings.alwaysShowUniqueSetLabels,
  })
  if (
    currentSettings.hudLayoutMode === 'classic' ||
    currentSettings.hudLayoutMode === 'compact-d2r'
  ) {
    ctx.hudManager.touchControls.applyHudLayoutMode(currentSettings.hudLayoutMode)
  } else {
    ctx.hudManager.touchControls.syncFromEnvironment()
  }
  if (currentSettings.skillWheelBankMode !== undefined) {
    ctx.hudManager.touchControls.skillWheelBankMode = currentSettings.skillWheelBankMode
  }
  if (currentSettings.mobileAutoPickupGoldAndPotions !== undefined) {
    ctx.hudManager.touchControls.autoPickupGoldAndPotions =
      currentSettings.mobileAutoPickupGoldAndPotions
  }
  if (currentSettings.mobileHapticsEnabled !== undefined) {
    ctx.hudManager.touchControls.hapticsEnabled = currentSettings.mobileHapticsEnabled
  }
  const initVp = ctx.hudManager.viewportProfile
  ctx.hudManager.touchControls.applyJoystickSettings(
    currentSettings.mobileJoystickMode,
    currentSettings.mobileJoystickAnchorRx,
    currentSettings.mobileJoystickAnchorRy,
    initVp.width,
    initVp.height,
    performance.now(),
    false,
  )
  ctx.hudManager.touchControls.onJoystickLockChange = (ev) => {
    ctx.settingsStore.set({
      mobileJoystickMode: ev.mode,
      ...(ev.anchorRx !== undefined && ev.anchorRy !== undefined
        ? { mobileJoystickAnchorRx: ev.anchorRx, mobileJoystickAnchorRy: ev.anchorRy }
        : {}),
    })
  }
}

export function createSessionAudioRuntime(ctx: SessionContext): AudioRuntime113c {
  const audioRng = new D2Rng((Math.random() * 0x1_0000_0000) >>> 0, 0xa0d10)
  return new AudioRuntime113c({
      rng: audioRng,
      listenerPos: () => {
        const px = ctx.predictor.x
        const py = ctx.predictor.y
        const x = px !== 0 || py !== 0 ? px : ctx.world.self.x
        const y = px !== 0 || py !== 0 ? py : ctx.world.self.y
        return { x, y }
      },
      settings: {
        masterVolume: () => ctx.settingsStore.get().masterVolume,
        musicVolume: () => ctx.settingsStore.get().musicVolume ?? 0.5,
        soundMode: () => ctx.settingsStore.get().soundMode ?? 0,
        positionalBias: () => ctx.settingsStore.get().positionalBias ?? 50,
        npcSpeech: () => ctx.settingsStore.get().npcSpeech ?? 'audioAndText',
        optionsMusic: () => ctx.settingsStore.get().optionsMusic ?? true,
        muted: () => ctx.settingsStore.get().audioMuted,
      },
      isPlayerDead: () => {
        const selfUnit = ctx.world.selfId ? ctx.world.getUnit('player', ctx.world.selfId) : undefined
        const mode = selfUnit?.mode ?? ctx.world.self.mode
        return ctx.world.isSelfDead || mode === 0 || mode === 17
      },
      // D2Client.dll 0x6FB38440 -> D2Common.#10839(gpPlayer, unit, 0x2): full Bresenham LOS check against COLLIDE_VISIBLE (0x0002)
      isLineOfSightBlocked: (unit) => {
        if (unit.isLocalPlayer === true) return false
        const uPos = unit.getPos ? unit.getPos() : unit.x !== undefined && unit.y !== undefined ? { x: unit.x, y: unit.y } : null
        if (uPos === null) return false
        const px = ctx.predictor.x
        const py = ctx.predictor.y
        const rawX0 = px !== 0 || py !== 0 ? px : ctx.world.self.x
        const rawY0 = px !== 0 || py !== 0 ? py : ctx.world.self.y
        if (
          !Number.isFinite(rawX0) ||
          !Number.isFinite(rawY0) ||
          !Number.isFinite(uPos.x) ||
          !Number.isFinite(uPos.y)
        ) {
          return false
        }
        const x0 = Math.round(rawX0)
        const y0 = Math.round(rawY0)
        const x1 = Math.round(uPos.x)
        const y1 = Math.round(uPos.y)
        const dx = Math.abs(x1 - x0)
        const dy = Math.abs(y1 - y0)
        const steps = Math.max(dx, dy)
        // Safe upper bound well beyond v1.13c audible range (~50 subtiles) so real dungeon rays (>64 subtiles)
        // are never truncated while unpositioned (0,0) / cross-map coordinates cannot burn 15k lookups.
        const MAX_LOS_STEPS = 512
        if (steps <= 1 || steps > MAX_LOS_STEPS) return false
        for (let s = 1; s < steps; s += 1) {
          const sx = Math.round(x0 + ((x1 - x0) * s) / steps)
          const sy = Math.round(y0 + ((y1 - y0) * s) / steps)
          if (ctx.world.isSubTileCollisionMaskBlocked(sx, sy, 0x0002)) {
            return true
          }
        }
        return false
      },
    })
}

export function wireSessionAudioAndCollisions(ctx: SessionContext): void {
  ctx.audioRuntime.setAreaSpeechContextProvider(() => {
    const selfId = ctx.world.selfId || 1
    const selfUnit = ctx.world.getUnit('player', selfId)
    const charClass =
      selfUnit && selfUnit.classId >= 0 && selfUnit.classId <= 6
        ? selfUnit.classId
        : (ctx.world.self.charClass ?? 0)
    return {
      charClass,
      unitId: selfId,
      x: selfUnit?.x ?? ctx.world.self.x,
      y: selfUnit?.y ?? ctx.world.self.y,
      mode: selfUnit?.mode ?? ctx.world.self.mode,
      playerLastSoundTick: selfUnit?.lastModeSoundTick ?? 0,
      questAvailability: ctx.world.gameQuestAvailability,
      hasQuestAvailability: ctx.world.hasGameQuestAvailability,
      playerWords: ctx.world.quests,
      gameWords: ctx.world.gameQuests,
      statusBytes: ctx.world.questStatusBytes,
    }
  })

  ctx.world.setNearRoomObjectFinder((subX, subY, classId) =>
    ctx.findObjectNearSubTile(subX, subY, classId),
  )
  ctx.world.setCollisionChecker(
    (subX, subY) => isWorldSubTileBlocked(ctx, subX, subY),
    () => ctx.resolveCollisionLevelView(),
  )
  ctx.world.setMissileCollisionChecker((subX, subY, collideType) =>
    isWorldSubTileMissileBlocked(ctx, subX, subY, collideType),
  )
  ctx.world.setCollisionMaskChecker((subX, subY, maskBits) =>
    isWorldSubTileCollisionMaskBlocked(ctx, subX, subY, maskBits),
  )
  ctx.world.setCollisionWordReader((subX, subY) =>
    getWorldSubTileCollisionWord(ctx, subX, subY),
  )
  ctx.interpolator.setCollisionChecker((x, y) => ctx.world.isSubTileBlocked(x, y))
  ctx.predictor.setCollisionChecker((x, y) => {
    const px = ctx.predictor.x
    const py = ctx.predictor.y
    const selfX = px !== 0 || py !== 0 ? px : ctx.world.self.x
    const selfY = px !== 0 || py !== 0 ? py : ctx.world.self.y
    const targetRef =
      ctx.world.pendingMeleeAttack?.target ?? ctx.commandMapper?.getPendingMoveTargetRef?.()
    const targetUnit = targetRef
      ? ctx.world.getUnit(targetRef.unitType, targetRef.id)
      : undefined
    return ctx.world.isSubTileBlockedForPlayerPattern1(x, y, selfX, selfY, targetUnit)
  }, { includesOrthogonalFootprint: true })
}

export function createAndWireSessionHudModel(ctx: SessionContext): HudModel {
  const hudModel = new HudModel({
    world: ctx.world,
    hudManager: ctx.hudManager,
    predictor: ctx.predictor,
    automap: ctx.automapView,
    skinService: getGlobalCharacterSkinService(),
    ...(ctx.minimap ? { getAutomapVisible: () => Boolean(ctx.minimap?.visible) } : {}),
    onCommand: (cmd, nowMs) => {
      ctx.dispatchCommand(cmd, nowMs)
    },
    vendorPrice: vendorPrice113c,
    vendorRepairAll: vendorRepairAll113c,
    playUiSound: (soundId) => {
      if (ctx.hudManager.tradeHallMode) return
      ctx.audioRuntime.playUi(soundId)
    },
  })
  hudModel.onBncsChatCommand = (command) => {
    if (ctx.flow) {
      ctx.sendBncsChatCommand(command)
    }
  }
  ctx.hudManager.worldPanels.onCloseNpcSpeech = () => {
    if (ctx.hudManager.tradeHallMode) return
    ctx.audioRuntime.onNpcDialogClose()
  }
  ctx.hudManager.worldPanels.onPlayNpcSpeech = (soundId) => {
    if (ctx.hudManager.tradeHallMode) return
    ctx.audioRuntime.playSpeech(soundId, { npcDialog: true })
  }
  ctx.hudManager.onSoundChaosDebug = () => {
    ctx.hudManager.soundChaosDebug = ctx.audioRuntime.toggleSoundChaosDebug()
  }

  if (!ctx.hudManager.onEscapeMenuAction) {
    ctx.hudManager.onEscapeMenuAction = (action) => {
      if (action === 'saveAndExit') {
        void ctx.leaveGame()
      }
    }
  }

  if (!ctx.hudManager.worldPanels.getEscapeMenuSettings) {
    ctx.hudManager.configureEscapeMenuSettings({
      getSettings: () => {
        const s = ctx.settingsStore.get()
        return {
          masterVolume: s.masterVolume,
          musicVolume: s.musicVolume,
          soundMode: s.soundMode,
          positionalBias: s.positionalBias,
          npcSpeech: s.npcSpeech,
          optionsMusic: s.optionsMusic,
          audioMuted: s.audioMuted,
          viewport: s.viewport,
          worldRenderFps: s.worldRenderFps,
          gamma: s.gamma,
          contrast: s.contrast,
          keyBindings: s.keyBindings,
        }
      },
      onUpdateSettings: (patch) => {
        ctx.settingsStore.set(patch)
      },
    })
  }
  return hudModel
}

export function createSessionCommandMapper(
  ctx: SessionContext,
  options: Pick<
    OnlineSessionOptions,
    'isExternalUiIntercepted' | 'onToggleChatInput' | 'onEscapeMenu'
  >,
): CommandMapper {
  return new CommandMapper({
    world: ctx.world,
    camera: ctx.camera,
    hudManager: ctx.hudManager,
    hudModel: ctx.hudModel,
    predictor: ctx.predictor,
    mapService: ctx.mapService ?? undefined,
    automapView: ctx.automapView,
    rateLimiter: ctx.rateLimiter,
    sendCommand: (cmd, nowMs) => {
      ctx.forwardCommandToAdapter(cmd, nowMs)
    },
    isExternalUiIntercepted: options.isExternalUiIntercepted,
    onToggleChatInput: options.onToggleChatInput,
    onEscapeMenu: options.onEscapeMenu,
    isWorldPaused: () => ctx.worldPausedValue,
  })
}

export function subscribeSessionSettings(ctx: SessionContext): () => void {
  // React to viewport, automap reveal, HUD enhancement, weather override & audio settings in SettingsStore
  return ctx.settingsStore.subscribe((next, prev) => {
    if (next.viewport !== prev.viewport) {
      const vp = getViewportProfile(next.viewport)
      ctx.camera.resize(vp)
      ctx.hudManager.resize(vp.width, vp.height)
      ctx.sceneSource.setViewportProfile(vp)
    }
    if (next.automapReveal !== prev.automapReveal) {
      ctx.automapView.setMode(next.automapReveal)
    }
    if (
      next.automapShowMonsters !== prev.automapShowMonsters ||
      next.automapShowShrines !== prev.automapShowShrines ||
      next.automapShowWaypoints !== prev.automapShowWaypoints
    ) {
      ctx.automapView.setRadarConfig({
        automapShowMonsters: next.automapShowMonsters,
        automapShowShrines: next.automapShowShrines,
        automapShowWaypoints: next.automapShowWaypoints,
      })
    }
    if (
      next.showBasePlusBonusStats !== prev.showBasePlusBonusStats ||
      next.showBasePlusBonusSkills !== prev.showBasePlusBonusSkills ||
      next.showStatGainTooltips !== prev.showStatGainTooltips ||
      next.showWeaponDamageFormula !== prev.showWeaponDamageFormula ||
      next.showAdvancedStatsButton !== prev.showAdvancedStatsButton ||
      next.showRuneNumbers !== prev.showRuneNumbers ||
      next.showItemStatRanges !== prev.showItemStatRanges
    ) {
      ctx.hudManager.setHudEnhancements({
        showBasePlusBonusStats: next.showBasePlusBonusStats,
        showBasePlusBonusSkills: next.showBasePlusBonusSkills,
        showStatGainTooltips: next.showStatGainTooltips,
        showWeaponDamageFormula: next.showWeaponDamageFormula,
        showAdvancedStatsButton: next.showAdvancedStatsButton,
        showRuneNumbers: next.showRuneNumbers,
        showItemStatRanges: next.showItemStatRanges,
      })
    }
    if (
      next.showUniqueSetBeams !== prev.showUniqueSetBeams ||
      next.alwaysShowUniqueSetLabels !== prev.alwaysShowUniqueSetLabels
    ) {
      ctx.hudManager.setGroundItemEnhancements({
        showUniqueSetBeams: next.showUniqueSetBeams,
        alwaysShowUniqueSetLabels: next.alwaysShowUniqueSetLabels,
      })
    }
    if (next.weatherOverride !== prev.weatherOverride) {
      ctx.weather.setOverride(next.weatherOverride)
    }
    if (
      next.masterVolume !== prev.masterVolume ||
      next.musicVolume !== prev.musicVolume ||
      next.audioMuted !== prev.audioMuted ||
      next.soundMode !== prev.soundMode ||
      next.positionalBias !== prev.positionalBias ||
      next.npcSpeech !== prev.npcSpeech ||
      next.optionsMusic !== prev.optionsMusic
    ) {
      if (next.soundMode !== prev.soundMode) {
        ctx.audioRuntime.setSoundMode(next.soundMode ?? 0)
      }
      ctx.audioRuntime.applySettings()
    }
    if (next.keyBindings !== prev.keyBindings) {
      ctx.hudManager.syncBeltHotkeyLabels()
    }
    if (
      next.hudLayoutMode !== prev.hudLayoutMode ||
      next.mobileJoystickMode !== prev.mobileJoystickMode ||
      next.mobileJoystickAnchorRx !== prev.mobileJoystickAnchorRx ||
      next.mobileJoystickAnchorRy !== prev.mobileJoystickAnchorRy ||
      next.skillWheelBankMode !== prev.skillWheelBankMode ||
      next.mobileAutoPickupGoldAndPotions !== prev.mobileAutoPickupGoldAndPotions ||
      next.mobileHapticsEnabled !== prev.mobileHapticsEnabled
    ) {
      if (next.hudLayoutMode !== prev.hudLayoutMode) {
        ctx.hudManager.touchControls.applyHudLayoutMode(next.hudLayoutMode ?? 'auto')
      }
      if (
        next.mobileJoystickMode !== prev.mobileJoystickMode ||
        next.mobileJoystickAnchorRx !== prev.mobileJoystickAnchorRx ||
        next.mobileJoystickAnchorRy !== prev.mobileJoystickAnchorRy
      ) {
        const vp = ctx.hudManager.viewportProfile
        const resolved = ctx.hudManager.touchControls.applyJoystickSettings(
          next.mobileJoystickMode,
          next.mobileJoystickAnchorRx,
          next.mobileJoystickAnchorRy,
          vp.width,
          vp.height,
          performance.now(),
          next.mobileJoystickMode !== prev.mobileJoystickMode,
        )
        if (
          resolved.mode === 'fixed' &&
          resolved.anchorRx !== undefined &&
          resolved.anchorRy !== undefined &&
          (resolved.anchorRx !== next.mobileJoystickAnchorRx ||
            resolved.anchorRy !== next.mobileJoystickAnchorRy)
        ) {
          ctx.settingsStore.set({
            mobileJoystickAnchorRx: resolved.anchorRx,
            mobileJoystickAnchorRy: resolved.anchorRy,
          })
        }
      }
      if (next.skillWheelBankMode !== undefined) {
        ctx.hudManager.touchControls.skillWheelBankMode = next.skillWheelBankMode
      }
      if (next.mobileAutoPickupGoldAndPotions !== undefined) {
        ctx.hudManager.touchControls.autoPickupGoldAndPotions =
          next.mobileAutoPickupGoldAndPotions
      }
      if (next.mobileHapticsEnabled !== undefined) {
        ctx.hudManager.touchControls.hapticsEnabled = next.mobileHapticsEnabled
      }
      ctx.hudManager.syncPublishedState()
    }
  })
}
