/**
 * PluginHost, ModMenu, PathGuide/Autopilot port wiring, and modal overlay reconciliation.
 */

import type { Autopilot } from '../guide/autopilot.ts'
import type { PathGuide } from '../guide/path-guide.ts'
import type { GuideMode } from '../guide/route.ts'
import type { Pilot } from '../input/play-assists.ts'
import {
  isOnlineSessionSnapshot,
  type D2WebPlugin,
  type PluginModalOverlayOwnerHandle,
  type PluginQuickCastPort,
} from '../plugin-host/api.ts'
import { ModMenu } from '../plugin-host/mod-menu.ts'
import type { MenuLayout } from '../plugin-host/mod-menu-text.ts'
import { PluginHost } from '../plugin-host/plugin-host.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import type { OnlineSession } from '../session/online-session.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import {
  closeCharacterSkinManagerModal,
  openCharacterSkinManagerModal,
} from '../ui/character-skin-manager-modal.ts'
import {
  dismissAllModalDomOverlays,
  reconcileModalDomOverlays,
  type ModalOverlayOwner,
} from '../ui/dom-overlay.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import type { SinglePlayerSaveEditorController } from '../ui/single-player-save-editor-modal.ts'
import type { SinglePlayerSaveModalController } from '../ui/single-player-save-modal.ts'
import type { PlayAppState, PluginWiring } from './app-types.ts'

const togglePortFor = <K extends PropertyKey>(target: Record<K, boolean>, key: K) => ({
  isEnabled: () => target[key],
  setEnabled: (enabled: boolean) => void (target[key] = enabled),
})

export interface CreatePluginWiringDeps {
  readonly state: PlayAppState
  readonly isChildSlot: boolean
  readonly plugins: readonly D2WebPlugin[]
  readonly menuLayout?: MenuLayout | undefined
  readonly session: OnlineSession
  readonly toolbar: Toolbar
  readonly settingsStore: SettingsStore
  readonly hudManager: HudManager
  readonly minimap: Minimap
  readonly getSinglePlayerSaveModal: () => SinglePlayerSaveModalController | null
  readonly getSinglePlayerSaveEditorModal: () => SinglePlayerSaveEditorController | null
  readonly bootDisposers: (() => void)[]
}

export function createPluginWiring(deps: CreatePluginWiringDeps): PluginWiring {
  const {
    state,
    isChildSlot,
    plugins: pluginList,
    menuLayout,
    session,
    toolbar,
    settingsStore,
    hudManager,
    minimap,
    getSinglePlayerSaveModal,
    getSinglePlayerSaveEditorModal,
    bootDisposers,
  } = deps

  let pluginMenuRef: ModMenu | null = null

  // NOT 1.13c: Quick Cast toggle port (Issue #952, PD2/D2R parity). Flips
  // CommandMapper.quickCastMode so bound skill-hotkey presses cast at the cursor instead
  // of switching the skill selection; the plugin host releases the claim automatically
  // when the quick-cast plugin is disabled, restoring vanilla select-on-press.
  const quickCastPort: PluginQuickCastPort = {
    isEnabled: () => session.commandMapper.quickCastMode,
    setEnabled: (enabled) => {
      session.commandMapper.quickCastMode = enabled
    },
  }
  let disposed = false
  let guideInstance: PathGuide | null = null
  let guideLoadPromise: Promise<PathGuide> | null = null
  let pilotInstance: Autopilot | null = null
  let pilotLoadPromise: Promise<Autopilot> | null = null
  let pendingGuideMode: GuideMode | null = null
  let pendingPilotToggle = false
  let spendPointsEnabled = false
  bootDisposers.push(() => {
    disposed = true
    pendingPilotToggle = false
  })

  const assists = () => session.commandMapper.assists
  const ensureGuideLoaded = (): Promise<PathGuide> => {
    if (guideInstance !== null) return Promise.resolve(guideInstance)
    if (guideLoadPromise === null) {
      guideLoadPromise = import('../guide/session-guide.ts')
        .then((mod) => {
          const inst = mod.createSessionGuide(session, minimap)
          if (pendingGuideMode !== null) {
            Object.assign(inst, { enabled: true, mode: pendingGuideMode })
          }
          guideInstance = inst
          return inst
        })
        .catch((err: unknown) => {
          guideLoadPromise = null
          throw err
        })
    }
    return guideLoadPromise
  }

  const ensurePilotLoaded = (): Promise<Autopilot> => {
    if (pilotInstance !== null) return Promise.resolve(pilotInstance)
    if (pilotLoadPromise === null) {
      pilotLoadPromise = Promise.all([ensureGuideLoaded(), import('../guide/autopilot.ts')])
        .then(([loadedGuide, mod]) => {
          const inst = new mod.Autopilot({
            get world() { return session.world },
            get hudModel() { return session.hudModel },
            get assists() { return assists() },
            hudManager,
            guide: loadedGuide,
            levelView: () => session.mapService?.getLoadedLevelView(session.world.areaId) ?? null,
          })
          inst.spendPoints = spendPointsEnabled
          pilotInstance = inst
          return inst
        })
        .catch((err: unknown) => {
          pilotLoadPromise = null
          pendingPilotToggle = false
          throw err
        })
    }
    return pilotLoadPromise
  }

  const lazyPilot: Pilot = {
    get active(): boolean {
      return pilotInstance?.active ?? false
    },
    toggle(): void {
      if (disposed) return
      if (pilotInstance !== null) {
        pilotInstance.toggle()
        return
      }
      pendingPilotToggle = !pendingPilotToggle
      if (pendingPilotToggle) {
        void ensurePilotLoaded().then(
          (loadedPilot) => {
            if (pendingPilotToggle && !loadedPilot.active && !disposed) {
              pendingPilotToggle = false
              loadedPilot.toggle()
            }
          },
          (err: unknown) => {
            console.error('[guide] Failed to load autopilot module:', err)
          },
        )
      }
    },
    tick(nowMs: number): void {
      pilotInstance?.tick(nowMs)
    },
  }
  assists().pilot = lazyPilot
  const pluginModalOwners = new Set<PluginModalOverlayOwnerHandle>()
  const localItemDropSubscribers = new Set<() => void>()
  const notifyLocalItemDropSubscribers = (): void => {
    for (const fn of [...localItemDropSubscribers]) {
      fn()
    }
  }
  const closeRegisteredPluginModals = (): void => {
    for (const owner of [...pluginModalOwners]) {
      owner.close()
    }
  }
  const plugins = new PluginHost({
    plugins: pluginList,
    session,
    toolbar,
    settingsStore,
    enforceClientDefaults: true,
    isSinglePlayerAvailable: () => state.singlePlayerAllowed,
    quickCast: quickCastPort,
    dragInteract: togglePortFor(session.commandMapper, 'dragInteractMode'),
    stashDepositAll: togglePortFor(hudManager.worldPanels, 'stashDepositAllEnabled'),
    xpBar: togglePortFor(hudManager, 'showXpBar'),
    autoGoldPickup: togglePortFor(session.commandMapper.assists, 'autoGoldPickup'),
    beltRefill: togglePortFor(session.commandMapper.assists, 'beltRefill'),
    upgradeHints: togglePortFor(hudManager, 'upgradeHints'),
    monsterResists: togglePortFor(hudManager.worldPanels, 'showMonsterResists'),
    lowLifeWarning: togglePortFor(hudManager, 'lowLifeWarning'),
    smartSkills: togglePortFor(session.commandMapper.assists, 'smartSkills'),
    spendPoints: {
      isEnabled: () => (pilotInstance !== null ? pilotInstance.spendPoints : spendPointsEnabled),
      setEnabled: (enabled) => {
        spendPointsEnabled = enabled
        if (pilotInstance !== null) {
          pilotInstance.spendPoints = enabled
        }
      },
    },
    notify: { show: (toast) => hudManager.toasts.push(toast, performance.now()) },
    itemInfo: { getConfig: () => hudManager.itemInfo, setConfig: (config) => hudManager.setItemInfo(config) },
    pathGuide: {
      getMode: () =>
        guideInstance !== null
          ? guideInstance.enabled
            ? guideInstance.mode
            : null
          : pendingGuideMode,
      setMode: (mode) => {
        pendingGuideMode = mode
        if (guideInstance !== null) {
          Object.assign(guideInstance, mode ? { enabled: true, mode } : { enabled: false })
        } else if (mode !== null && !disposed) {
          void ensureGuideLoaded().catch((err: unknown) => {
            console.error('[guide] Failed to load path guide module:', err)
          })
        }
      },
    },
    autoCombat: { getKey: () => session.commandMapper.assists.autoCombatKey, setKey: (key) => void (session.commandMapper.assists.autoCombatKey = key) },
    townPortal: { getKey: () => session.commandMapper.assists.townPortalKey, setKey: (key) => void (session.commandMapper.assists.townPortalKey = key) },
    autopilot: {
      getKey: () => assists().pilotKey,
      setKey: (key) => {
        assists().pilotKey = key
        if (key === null) {
          pendingPilotToggle = false
          if (pilotInstance?.active) pilotInstance.stop('Autopilot off')
        }
      },
    },
    autoLoot: { getRules: () => session.commandMapper.assists.autoLootRules, setRules: (rules) => void (session.commandMapper.assists.autoLootRules = rules) },
    inventoryCare: { getConfig: () => session.commandMapper.assists.inventoryCare.config, setConfig: (config) => void (session.commandMapper.assists.inventoryCare.config = config) },
    autoPotion: {
      getThresholds: () => session.commandMapper.assists.autoPotionThresholds,
      setThresholds: (thresholds) => void (session.commandMapper.assists.autoPotionThresholds = thresholds),
    },
    characterSkins: (() => {
      const skinService = getGlobalCharacterSkinService()
      bootDisposers.push(
        skinService.subscribe(() => {
          if (state.inGameView) {
            session.hudModel.syncFromWorld()
          }
        }),
      )
      return {
        getConfig: () => skinService.getConfig(),
        setConfig: (patch) => skinService.setConfig(patch),
        resetToVanilla: () => skinService.resetToVanilla(),
        getCatalog: () => skinService.getCatalog(),
        ensureCatalogLoaded: () => skinService.ensureCatalogLoaded(),
        importSkinZip: (zipBytes, opts) => skinService.importSkinZip(zipBytes, opts),
        removeCustomSkin: (skinId) => skinService.removeCustomSkin(skinId),
        subscribe: (fn) => skinService.subscribe(fn),
        openManagerModal: () => {
          pluginMenuRef?.close()
          openCharacterSkinManagerModal(skinService, (msg, isErr) => {
            const lang = settingsStore.get().lang
            hudManager.toasts.push(
              {
                title: lang === 'en' ? msg.en : msg.zh,
                color: isErr ? 'red' : 'gold',
              },
              performance.now(),
            )
          })
        },
      }
    })(),
    localItemDrop: {
      isSinglePlayerInGame: () => {
        const snap = session.getSnapshot()
        return state.singlePlayerAllowed && snap.phase === 'ingame' && snap.isSinglePlayer === true
      },
      isSinglePlayerMode: () => state.singlePlayerAllowed && !isOnlineSessionSnapshot(session.getSnapshot()),
      spawnGroundItem: (item) => session.spawnSinglePlayerGroundItem(item),
      spawnGroundItemAsync: (item) => session.spawnSinglePlayerGroundItemAsync(item),
      getPlayerContext: () => ({
        level: session.world.self.level || 1,
        charClass: session.world.self.charClass || 0,
        areaId: session.world.areaId || 1,
      }),
      subscribe: (fn) => {
        localItemDropSubscribers.add(fn)
        return () => {
          localItemDropSubscribers.delete(fn)
        }
      },
      registerModalOwner: (owner) => {
        pluginModalOwners.add(owner)
        return () => {
          pluginModalOwners.delete(owner)
        }
      },
      closeOtherModals: () => {
        closeCharacterSkinManagerModal()
        getSinglePlayerSaveModal()?.close()
        getSinglePlayerSaveEditorModal()?.close()
        pluginMenuRef?.close()
        toolbar.closeModals()
      },
    },
  })
  const pluginMenu = new ModMenu({
    host: plugins,
    toolbar,
    container: isChildSlot ? null : undefined,
    layout: menuLayout,
    onOpen: () => {
      getSinglePlayerSaveModal()?.close()
      getSinglePlayerSaveEditorModal()?.close()
      closeRegisteredPluginModals()
      toolbar.closeModals()
    },
  })
  pluginMenuRef = pluginMenu

  const getModalOverlayOwners = (): readonly ModalOverlayOwner[] => [
    {
      element: pluginMenu.getElement(),
      isOpen: () => pluginMenu.isOpen(),
      close: () => pluginMenu.close(),
    },
    ...(getSinglePlayerSaveModal()
      ? [
          {
            element: getSinglePlayerSaveModal()!.getElement(),
            isOpen: () => getSinglePlayerSaveModal()?.isOpen() ?? false,
            close: () => getSinglePlayerSaveModal()?.close(),
          },
        ]
      : []),
    ...(getSinglePlayerSaveEditorModal()
      ? [
          {
            element: getSinglePlayerSaveEditorModal()!.getElement(),
            isOpen: () => getSinglePlayerSaveEditorModal()?.isOpen() ?? false,
            close: () => getSinglePlayerSaveEditorModal()?.close(),
          },
        ]
      : []),
    {
      element: toolbar.getConfigModalOverlayElement(),
      isOpen: () => toolbar.isConfigModalOpen(),
      close: () => toolbar.closeConfigModal(),
    },
    {
      element: toolbar.getBugModalOverlayElement(),
      isOpen: () => toolbar.isBugModalOpen(),
      close: () => toolbar.closeBugModal(),
    },
    ...[...pluginModalOwners].map((owner) => ({
      element: owner.element(),
      isOpen: () => owner.isOpen(),
      close: () => owner.close(),
    })),
  ]

  const closeAllModals = (): void => {
    closeCharacterSkinManagerModal()
    getSinglePlayerSaveModal()?.close()
    getSinglePlayerSaveEditorModal()?.close()
    closeRegisteredPluginModals()
    pluginMenu.close()
    toolbar.closeModals()
    if (!isChildSlot) {
      dismissAllModalDomOverlays(
        typeof document !== 'undefined' ? document : null,
        getModalOverlayOwners(),
      )
    }
  }

  const reconcileModalOverlays = (): void => {
    if (isChildSlot) return
    reconcileModalDomOverlays({
      doc: typeof document !== 'undefined' ? document : null,
      owners: getModalOverlayOwners(),
    })
  }
  reconcileModalOverlays()

  return {
    plugins,
    pluginMenu,
    getGuide: () => guideInstance,
    getPilot: () => pilotInstance,
    notifyLocalItemDropSubscribers,
    closeRegisteredPluginModals,
    getModalOverlayOwners,
    closeAllModals,
    reconcileModalOverlays,
  }
}
