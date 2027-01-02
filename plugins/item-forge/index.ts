/**
 * Single-Player Item Forge Built-in Plugin (`plugins/item-forge/index.ts`).
 *
 * Strictly gated to Single-Player (`singlePlayerOnly: true`): automatically hidden from
 * ModMenu and deactivated in online/multiplayer sessions. Provides a floating in-game button,
 * toolbar shortcut, and Plugins menu action to craft any 1.13c item and drop it on the ground.
 *
 * The heavy modal/catalog/engine chunk (`./forge-modal.ts`) is loaded lazily via a literal
 * dynamic `import()` on modal open (or once inside a Single-Player game when the floating
 * button is enabled) so `play.html` stays lean on cold boot.
 */

import {
  TOOLBAR_ITEM_FORGE_ICON_SVG,
  type D2WebPlugin,
  type PluginContext,
  type PluginInstance,
  type PluginStatus,
  type ToolbarContributionHandle,
} from '../../src/client/plugin-host/api.ts'
import { localizedForgeText } from './forge-i18n.ts'
import type { ItemForgeController } from './forge-modal.ts'

export function createItemForgePlugin(): D2WebPlugin {
  let activeOpen: (() => void) | null = null

  return {
    id: 'item-forge',
    name: localizedForgeText('pluginName'),
    description: localizedForgeText('pluginDesc'),
    defaultEnabled: true,
    singlePlayerOnly: true,
    settings: [
      {
        kind: 'boolean',
        key: 'showFloatingButton',
        label: localizedForgeText('settingShowFloating'),
        default: true,
      },
      {
        kind: 'boolean',
        key: 'showToolbarShortcut',
        label: localizedForgeText('settingShowToolbar'),
        default: true,
      },
    ],
    actions: [
      {
        kind: 'button',
        id: 'open-forge',
        label: localizedForgeText('actionOpenForge'),
        run(): void {
          activeOpen?.()
        },
      },
    ],
    activate(ctx: PluginContext): PluginInstance {
      let controller: ItemForgeController | null = null
      let loadPromise: Promise<ItemForgeController | null> | null = null
      let disposed = false
      let toolbarHandle: ToolbarContributionHandle | null = null

      const ensureController = (): Promise<ItemForgeController | null> => {
        if (disposed) return Promise.resolve(null)
        if (controller !== null) return Promise.resolve(controller)
        if (loadPromise !== null) return loadPromise
        loadPromise = import('./forge-modal.ts').then(
          (mod) => {
            loadPromise = null
            if (disposed) return null
            controller = mod.createItemForgeController(ctx)
            controller.syncVisibility()
            return controller
          },
          (err: unknown) => {
            loadPromise = null
            console.error('[item-forge] Failed to load forge modal module:', err)
            return null
          },
        )
        return loadPromise
      }

      const openForge = (): void => {
        if (disposed) return
        if (controller !== null) {
          controller.open()
          return
        }
        void ensureController().then((loaded) => {
          if (!disposed && loaded !== null) {
            loaded.open()
          }
        })
      }
      activeOpen = openForge

      const syncToolbar = (): void => {
        const wantButton =
          ctx.settings.get('showToolbarShortcut') !== false &&
          ctx.localItemDrop.isSinglePlayerInGame()
        if (wantButton && !toolbarHandle) {
          toolbarHandle = ctx.toolbar.addButton({
            id: 'open-forge',
            label: localizedForgeText('toolbarLabel'),
            tooltip: localizedForgeText('toolbarTooltip'),
            iconSvg: TOOLBAR_ITEM_FORGE_ICON_SVG,
            onClick(): void {
              openForge()
            },
          })
        } else if (!wantButton && toolbarHandle) {
          toolbarHandle.dispose()
          toolbarHandle = null
        }
      }

      const syncAll = (): void => {
        if (controller !== null) {
          controller.syncVisibility()
        } else if (
          ctx.localItemDrop.isSinglePlayerInGame() &&
          ctx.settings.get('showFloatingButton') !== false
        ) {
          void ensureController()
        }
        syncToolbar()
        ctx.notifyStatusChanged()
      }

      syncAll()

      const unsubSettings = ctx.settings.subscribe(() => {
        syncAll()
      })
      const unsubLang = ctx.lang.subscribe(() => {
        controller?.syncVisibility()
      })
      const unsubDrop = ctx.localItemDrop.subscribe(() => {
        syncAll()
      })
      const unsubSession = ctx.session.onStateChange(() => {
        syncAll()
      })

      return {
        deactivate(): void {
          disposed = true
          unsubSettings()
          unsubLang()
          unsubDrop()
          unsubSession()
          if (toolbarHandle) {
            toolbarHandle.dispose()
            toolbarHandle = null
          }
          if (controller !== null) {
            controller.destroy()
            controller = null
          }
          if (activeOpen === openForge) {
            activeOpen = null
          }
        },
        getStatus(): PluginStatus {
          if (ctx.localItemDrop.isSinglePlayerInGame()) {
            return {
              level: 'ok',
              text: localizedForgeText('statusReadyInGame'),
            }
          }
          if (!ctx.localItemDrop.isSinglePlayerMode()) {
            return {
              level: 'warn',
              text: localizedForgeText('statusOnlineDisabled'),
            }
          }
          return {
            level: 'ok',
            text: localizedForgeText('statusStandby'),
          }
        },
      }
    },
  }
}

export const itemForgePlugin: D2WebPlugin = createItemForgePlugin()
