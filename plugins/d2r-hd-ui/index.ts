/**
 * Diablo II: Resurrected HD Static UI & Icons Plugin (`plugins/d2r-hd-ui/index.ts`).
 *
 * Pure Canvas2D / CPU opt-in visual upgrade backed by local `/d2r-ui/` asset packs:
 * - Default disabled (`defaultEnabled: false`): zero network requests and zero memory when off.
 * - Independent from the dynamic 3D models & VFX plugin (`d2r-hd-assets`): zero WebGL2 or VRAM cost.
 * - Replaces 4x item icons, HD skill icons, D2R horizontal 3-tab skill tree panel, bottom HUD bar,
 *   globes, belt, cursors, portraits, quest icons, all in-game panels, pause/death/loading screens,
 *   automap atlases, and pre-game frontend screens.
 * - Disabling immediately releases cached images and restores 100% vanilla 1.13c UI.
 */

import {
  type D2WebPlugin,
  type PluginContext,
  type PluginInstance,
  type PluginStatus,
} from '../../src/client/plugin-host/api.ts'

const D2R_UI_SETTING_KEYS = new Set<string>([
  'itemIconsEnabled',
  'skillIconsEnabled',
  'skillPanelEnabled',
  'hudEnabled',
  'panelsEnabled',
  'cursorsEnabled',
  'portraitsEnabled',
  'frontendEnabled',
  'automapEnabled',
])

export function createD2rHdUiPlugin(): D2WebPlugin {
  return {
    id: 'd2r-hd-ui',
    name: {
      zh: '暗黑2重制版高清界面与图标 (D2R HD UI)',
      en: 'Diablo II: Resurrected HD UI & Icons',
    },
    description: {
      zh: '纯 2D 静态界面高清增强（零 3D/WebGL 显存开销）：启用暗黑2重制版 4× 物品图标、高清技能图标、横向三页签技能树、底部 HUD 与血蓝球、光标、头像、任务图标、全部游戏内面板及登录前界面。默认关闭；关闭后立刻恢复原版 1.13c 界面；与 3D 模型/特效插件完全独立。',
      en: 'Pure 2D static UI visual upgrade (zero 3D/WebGL VRAM cost): enables Diablo II: Resurrected 4x item icons, HD skill icons, horizontal 3-tab skill tree, bottom HUD & globes, cursors, portraits, quest icons, all in-game panels, and pre-game frontend UI. Off by default; disabling immediately restores vanilla 1.13c UI; completely independent from the 3D models & VFX plugin.',
    },
    defaultEnabled: false,
    settings: [
      { kind: 'boolean', key: 'itemIconsEnabled', label: { zh: '4× 高清物品图标', en: '4x HD Item Icons' }, default: true },
      { kind: 'boolean', key: 'skillIconsEnabled', label: { zh: '高清技能图标', en: 'HD Skill Icons' }, default: true },
      { kind: 'boolean', key: 'skillPanelEnabled', label: { zh: '重制版横向技能树面板', en: 'D2R Skill Tree Panel' }, default: true },
      { kind: 'boolean', key: 'hudEnabled', label: { zh: '底部控制栏、血蓝球与边框', en: 'Bottom HUD, Globes & Borders' }, default: true },
      { kind: 'boolean', key: 'panelsEnabled', label: { zh: '全部游戏内面板与菜单', en: 'All In-Game Panels & Menus' }, default: true },
      { kind: 'boolean', key: 'cursorsEnabled', label: { zh: '重制版高清光标', en: 'D2R HD Cursors' }, default: true },
      { kind: 'boolean', key: 'portraitsEnabled', label: { zh: '高清头像与任务图标', en: 'HD Portraits & Quest Icons' }, default: true },
      { kind: 'boolean', key: 'frontendEnabled', label: { zh: '登录/主菜单/选人/大厅界面', en: 'Pre-Game Frontend & Lobby UI' }, default: true },
      { kind: 'boolean', key: 'automapEnabled', label: { zh: '高清小地图（自动地图）', en: 'HD Automap' }, default: true },
    ],
    activate(ctx: PluginContext): PluginInstance {
      const flag = (key: string): boolean => ctx.settings.get(key) !== false
      const applyFromSettings = (): void => {
        ctx.d2rUi.setConfig({
          enabled: true,
          itemIconsEnabled: flag('itemIconsEnabled'),
          skillIconsEnabled: flag('skillIconsEnabled'),
          skillPanelEnabled: flag('skillPanelEnabled'),
          hudEnabled: flag('hudEnabled'),
          panelsEnabled: flag('panelsEnabled'),
          cursorsEnabled: flag('cursorsEnabled'),
          portraitsEnabled: flag('portraitsEnabled'),
          frontendEnabled: flag('frontendEnabled'),
          automapEnabled: flag('automapEnabled'),
        })
      }

      applyFromSettings()
      void ctx.d2rUi.ensureCatalogLoaded()

      const unsubSettings = ctx.settings.subscribe((key) => {
        if (!D2R_UI_SETTING_KEYS.has(key)) return
        applyFromSettings()
        ctx.notifyStatusChanged()
      })

      const unsubService = ctx.d2rUi.subscribe(() => {
        ctx.notifyStatusChanged()
      })

      const getStatus = (): PluginStatus => {
        const st = ctx.d2rUi.getCatalogStatus()
        if (st.state === 'error') {
          const detail = st.error ? ` (${st.error})` : ''
          return {
            level: 'warn',
            text: { zh: `D2R UI 资源清单加载失败${detail}`, en: `D2R UI catalog failed to load${detail}` },
          }
        }
        if (st.failedAssets > 0) {
          return {
            level: 'warn',
            text: { zh: `部分 D2R UI 资源加载失败（${st.failedAssets} 项）`, en: `Some D2R UI assets failed (${st.failedAssets})` },
          }
        }
        if (st.state === 'loading' || st.state === 'idle') {
          return {
            level: 'ok',
            text: { zh: '正在加载 D2R UI 资源清单…', en: 'Loading D2R UI catalog…' },
          }
        }
        return {
          level: 'ok',
          text: {
            zh: `已启用：物品 ${st.itemIconCount} / 技能 ${st.skillIconCount} / 贴图 ${st.loadedSheets}/${st.availableSheets}`,
            en: `Active: ${st.itemIconCount} items / ${st.skillIconCount} skills / ${st.loadedSheets}/${st.availableSheets} sheets`,
          },
        }
      }

      return {
        getStatus,
        deactivate(): void {
          unsubSettings()
          unsubService()
          ctx.d2rUi.resetToVanilla()
        },
      }
    },
  }
}

export const d2rHdUiPlugin: D2WebPlugin = createD2rHdUiPlugin()
export default d2rHdUiPlugin
