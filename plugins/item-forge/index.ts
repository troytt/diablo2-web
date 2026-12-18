/**
 * Single-Player Item Forge Built-in Plugin (`plugins/item-forge/index.ts`).
 *
 * Strictly gated to Single-Player (`singlePlayerOnly: true`): automatically hidden from
 * ModMenu and deactivated in online/multiplayer sessions. Provides a floating in-game button,
 * toolbar shortcut, and Plugins menu action to craft any 1.13c item and drop it on the ground.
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
import { createItemForgeController, type ItemForgeController } from './forge-modal.ts'

export function createItemForgePlugin(): D2WebPlugin {
  let activeController: ItemForgeController | null = null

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
          activeController?.open()
        },
      },
    ],
    activate(ctx: PluginContext): PluginInstance {
      const controller = createItemForgeController(ctx)
      activeController = controller

      let toolbarHandle: ToolbarContributionHandle | null = null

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
              controller.open()
            },
          })
        } else if (!wantButton && toolbarHandle) {
          toolbarHandle.dispose()
          toolbarHandle = null
        }
      }

      const syncAll = (): void => {
        controller.syncVisibility()
        syncToolbar()
        ctx.notifyStatusChanged()
      }

      syncAll()

      const unsubSettings = ctx.settings.subscribe(() => {
        syncAll()
      })
      const unsubLang = ctx.lang.subscribe(() => {
        controller.syncVisibility()
      })
      const unsubDrop = ctx.localItemDrop.subscribe(() => {
        syncAll()
      })
      const unsubSession = ctx.session.onStateChange(() => {
        syncAll()
      })

      return {
        deactivate(): void {
          unsubSettings()
          unsubLang()
          unsubDrop()
          unsubSession()
          if (toolbarHandle) {
            toolbarHandle.dispose()
            toolbarHandle = null
          }
          controller.destroy()
          if (activeController === controller) {
            activeController = null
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
