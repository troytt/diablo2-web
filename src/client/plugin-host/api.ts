/**
 * Public Plugin API Contract (`src/client/plugin-host/api.ts`).
 *
 * Architectural Rule 9: This is the SOLE `src/client/` module that `plugins/**` may import.
 * It defines the plugin descriptor contract, runtime context, status reporting, fail-fast
 * registry validation, and the standalone plugin page bootstrapper (`bootPluginPage`).
 */

import {
  getGameLang,
  initLangFromBrowser,
  onLangChange,
  setLang,
  type GameLang,
} from '../i18n/lang.ts'
import {
  CLIENT_LIGHTING_PRESET_ORDER,
  LIGHTING_PRESETS,
  type LightingPresetConfig,
} from '../../client/scene/lighting-presets.ts'
import {
  DuplicateCharacterLoginError,
  OnlineSession,
  formatLobbyGameEnterError,
  isOnlineSessionSnapshot,
  parseMcpGameErrorStatus,
  type OnlineSessionLobbySnapshot,
  type OnlineSessionLoginParams,
  type OnlineSessionOptions,
} from '../session/online-session.ts'
import {
  closeModalDomOverlay,
  openModalDomOverlay,
  removeStaleModalOverlayById,
} from '../ui/dom-overlay.ts'
import { HudManager } from '../ui/hud-manager.ts'
import {
  INV_COLS,
  INV_ROWS,
  findFreeGridSlot,
  getInventoryGoldLimit,
  getStashGoldLimit,
  type GridPlacement,
  type UiInventoryItem,
} from '../ui/inventory.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import type { ChatLogEntry, ClientWorld } from '../world/client-world.ts'
import {
  DEFAULT_VIEWPORT_RESOLUTION,
  VALID_AUTOMAP_REVEAL_MODES,
  VALID_LIGHTING_PRESETS,
  VALID_VIEWPORT_RESOLUTIONS,
  VALID_WEATHER_OVERRIDES,
  type AutomapRadarConfig,
  type AutomapRevealMode,
  type ClientLightingPreset,
  type GroundItemEnhancementsConfig,
  type HudEnhancementsConfig,
  type ViewportResolution,
  type WeatherOverrideSetting,
} from '../settings/client-settings.ts'
import { getGlobalSettingsStore } from '../settings/settings-store.ts'
import {
  DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS,
  EXTENDED_VIEWPORT_RESOLUTIONS,
  NATIVE_113C_VIEWPORT_RESOLUTIONS,
  VIEWPORT_PROFILES,
  formatViewportLabel,
  getViewportProfile,
  isExtendedViewport,
  type ViewportProfile,
} from '../view/viewport-profile.ts'
import {
  PluginConfigStore,
} from './plugin-config-store.ts'
import {
  isValidLocalizedText,
  validatePluginDefinition,
  type D2WebPlugin,
  type LocalizedText,
  type PluginContext,
  type PluginPageContext,
  type PluginStatus,
  type PluginTogglePort,
} from './types.ts'

export type {
  AutoLootRules,
  AutoPotionThresholds,
  CharacterSkinCatalogEntry,
  CharacterSkinMorphPolicy,
  CharacterSkinRuntimeConfig,
  CharacterSkinScope,
  D2rUiCatalogLoadStatus,
  D2rUiRuntimeConfig,
  D2rVfxCatalogLoadStatus,
  D2rVfxQualityPreset,
  D2rVfxRuntimeConfig,
  GuideMode,
  InventoryCareConfig,
  ItemInfoConfig,
  LootCategories,
  LootFilter,
  MenuLayout,
  PlayerClassToken,
} from './types.ts'

export {
  isRelativePluginHref,
  isValidLocalizedText,
  isValidPluginSettingValue,
  validatePluginDefinition,
  validatePluginRegistry,
  type D2WebPlugin,
  type LocalizedText,
  type PluginActionSpec,
  type PluginAutoCombatPort,
  type PluginAutoLootPort,
  type PluginAutoPotionPort,
  type PluginCharacterSkinPort,
  type PluginClientCapabilities,
  type PluginContext,
  type PluginD2rUiPort,
  type PluginD2rVfxPort,
  type PluginHotkeyPort,
  type PluginInstance,
  type PluginInventoryCarePort,
  type PluginItemInfoPort,
  type PluginLocalItemDropPort,
  type PluginLogger,
  type PluginModalOverlayOwnerHandle,
  type PluginNotifyPort,
  type PluginPageContext,
  type PluginPathGuidePort,
  type PluginQuickCastPort,
  type PluginSessionView,
  type PluginSettingCondition,
  type PluginSettingSpec,
  type PluginStatus,
  type PluginToast,
  type PluginToastColor,
  type PluginTogglePort,
  type PluginToolbarContributionSpec,
  type PluginToolbarSelectOption,
  type PluginToolbarSelectSpec,
  type ToolbarContributionHandle,
  type ToolbarContributionPatch,
} from './types.ts'

export {
  CLIENT_LIGHTING_PRESET_ORDER,
  DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS,
  DEFAULT_VIEWPORT_RESOLUTION,
  DuplicateCharacterLoginError,
  EXTENDED_VIEWPORT_RESOLUTIONS,
  HudManager,
  INV_COLS,
  INV_ROWS,
  LIGHTING_PRESETS,
  NATIVE_113C_VIEWPORT_RESOLUTIONS,
  OnlineSession,
  VALID_AUTOMAP_REVEAL_MODES,
  VALID_LIGHTING_PRESETS,
  VALID_VIEWPORT_RESOLUTIONS,
  VALID_WEATHER_OVERRIDES,
  VIEWPORT_PROFILES,
  closeModalDomOverlay,
  findFreeGridSlot,
  formatLobbyGameEnterError,
  formatViewportLabel,
  getInventoryGoldLimit,
  getStashGoldLimit,
  getViewportProfile,
  isExtendedViewport,
  isOnlineSessionSnapshot,
  openModalDomOverlay,
  parseMcpGameErrorStatus,
  removeStaleModalOverlayById,
  type AutomapRadarConfig,
  type AutomapRevealMode,
  type ChatLogEntry,
  type ClientLightingPreset,
  type ClientUnit,
  type ClientWorld,
  type GameLang,
  type GridPlacement,
  type GroundItemEnhancementsConfig,
  type HudEnhancementsConfig,
  type LightingPresetConfig,
  type OnlineSessionLobbySnapshot,
  type OnlineSessionLoginParams,
  type OnlineSessionOptions,
  type UiInventoryItem,
  type ViewportProfile,
  type ViewportResolution,
  type WeatherOverrideSetting,
}

const ACTIVE_STATUS: PluginStatus = { level: 'ok', text: { zh: '已开启', en: 'Active' } }
const INACTIVE_STATUS: PluginStatus = { level: 'warn', text: { zh: '未开启', en: 'Inactive' } }

export function createTogglePlugin({
  port,
  defaultEnabled = true,
  ...meta
}: Pick<D2WebPlugin, 'id' | 'name' | 'description' | 'author'> & { readonly port: (ctx: PluginContext) => PluginTogglePort; readonly defaultEnabled?: boolean }): D2WebPlugin {
  return {
    ...meta,
    defaultEnabled,
    activate: (ctx) => {
      port(ctx).setEnabled(true)
      return {
        getStatus: () => (port(ctx).isEnabled() ? ACTIVE_STATUS : INACTIVE_STATUS),
        deactivate: () => port(ctx).setEnabled(false),
      }
    },
  }
}

export const TOOLBAR_KILL_STATS_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M2.5 13.5L13 3M10 2.5h3.5V6M13.5 13.5L3 3M6 2.5H2.5V6"/></svg>'

export const TOOLBAR_DROP_TRACKER_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="currentColor" focusable="false" aria-hidden="true"><path d="M8 1.5L13.5 7 8 14.5 2.5 7 8 1.5Z"/></svg>'

export const TOOLBAR_TRADE_HALL_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M2.5 5.5h11l-2.5-2.5M13.5 10.5h-11l2.5 2.5"/></svg>'

export const TOOLBAR_ITEM_FORGE_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M3 7h10l-1.5 3H5.5L3 7Z"/><path d="M6 10v3h4v-3"/><path d="M4.5 13h7"/><path d="M6.5 4.5L9.5 2l2 2-3 2.5"/></svg>'

export function resolveLocalizedText(text: LocalizedText, lang: GameLang): string {
  return lang === 'en' ? text.en : text.zh
}

export type PluginI18nDictionary<K extends string = string> = Readonly<
  Record<K, LocalizedText>
>

export type PluginI18nParams = Readonly<Record<string, string | number>>

const CJK_CHAR_RE = /[\u4e00-\u9fff]/

export function containsCjkCharacters(text: string): boolean {
  return CJK_CHAR_RE.test(text)
}

export function validatePluginI18nDictionary<K extends string>(
  pluginId: string,
  dict: PluginI18nDictionary<K>,
): void {
  if (!dict || typeof dict !== 'object') {
    throw new Error(
      `[PluginHost] Plugin "${pluginId}" i18n dictionary must be a non-null object`,
    )
  }
  const keys = Object.keys(dict) as K[]
  if (keys.length === 0) {
    throw new Error(
      `[PluginHost] Plugin "${pluginId}" i18n dictionary must contain at least one key`,
    )
  }
  for (const key of keys) {
    const entry = dict[key]
    if (!isValidLocalizedText(entry)) {
      throw new Error(
        `[PluginHost] Plugin "${pluginId}" i18n key "${key}" must provide non-empty zh and en strings`,
      )
    }
    if (containsCjkCharacters(entry.en)) {
      throw new Error(
        `[PluginHost] Plugin "${pluginId}" i18n key "${key}" has CJK characters in en translation: "${entry.en}"`,
      )
    }
  }
}

export function formatLocalizedTemplate(
  template: string,
  params?: PluginI18nParams,
): string {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      return String(params[token])
    }
    return match
  })
}

export function createPluginI18n<K extends string>(
  pluginId: string,
  dict: PluginI18nDictionary<K>,
): (key: K, lang: GameLang, params?: PluginI18nParams) => string {
  validatePluginI18nDictionary(pluginId, dict)
  return (key: K, lang: GameLang, params?: PluginI18nParams): string => {
    const entry = dict[key]
    if (!entry) {
      throw new Error(`[PluginHost] Unknown i18n key "${String(key)}" in plugin "${pluginId}"`)
    }
    const raw = resolveLocalizedText(entry, lang)
    return formatLocalizedTemplate(raw, params)
  }
}

function syncPluginDocumentLocale(plugin: D2WebPlugin, lang: GameLang): void {
  if (typeof document === 'undefined' || !document) return
  const htmlLang = lang === 'en' ? 'en' : 'zh-CN'
  if (document.documentElement) {
    document.documentElement.lang = htmlLang
    if (typeof document.documentElement.setAttribute === 'function') {
      document.documentElement.setAttribute('lang', htmlLang)
    }
  }
  document.title = `${resolveLocalizedText(plugin.name, lang)} — Diablo II Web`
}

/**
 * Bootstrap context for a standalone plugin page (e.g. `/plugins/<id>/index.html`).
 * - Resolves language using URL `?lang=` > stored `d2web.settings.v1` > `<html lang>`
 * - Synchronizes `<html lang>` and `document.title` with the plugin's localized name
 * - Synchronizes global language and plugin enabled/settings state across tabs via `storage` events
 */
export function bootPluginPage(plugin: D2WebPlugin): PluginPageContext {
  validatePluginDefinition(plugin)

  initLangFromBrowser({ preferStoredSetting: true })
  const settingsStore = getGlobalSettingsStore()
  settingsStore.reload()
  const currentLang = getGameLang()
  if (settingsStore.get().lang !== currentLang) {
    settingsStore.set({ lang: currentLang })
  }
  syncPluginDocumentLocale(plugin, currentLang)
  const unsubDocLang = onLangChange((nextLang) => {
    syncPluginDocumentLocale(plugin, nextLang)
  })

  const configStore = new PluginConfigStore([plugin])
  configStore.attachStorageListener()

  const enabledListeners = new Set<(enabled: boolean) => void>()
  const settingListeners = new Set<(key: string) => void>()

  const unsubConfig = configStore.subscribe((change) => {
    if (change.pluginId !== null && change.pluginId !== plugin.id) return
    if (change.kind === 'enabled' || change.kind === 'reload' || change.kind === 'reset') {
      const enabled = configStore.isEnabled(plugin.id)
      for (const fn of [...enabledListeners]) {
        fn(enabled)
      }
    }
    if (change.kind === 'setting' && change.settingKey) {
      for (const fn of [...settingListeners]) {
        fn(change.settingKey)
      }
    } else if (change.kind === 'reload' || change.kind === 'reset') {
      for (const spec of plugin.settings ?? []) {
        for (const fn of [...settingListeners]) {
          fn(spec.key)
        }
      }
    }
  })

  const onWindowStorage = (ev: StorageEvent): void => {
    if (ev.key === 'd2web.settings.v1' || ev.key === null) {
      const reloaded = settingsStore.reload()
      if (getGameLang() !== reloaded.lang) {
        setLang(reloaded.lang)
      }
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onWindowStorage)
  }

  return {
    pluginId: plugin.id,
    getLang(): GameLang {
      return getGameLang()
    },
    setLang(lang: GameLang): void {
      settingsStore.set({ lang })
      setLang(lang)
    },
    subscribeLang(fn: (lang: GameLang) => void): () => void {
      return onLangChange(fn)
    },
    isEnabled(): boolean {
      return configStore.isEnabled(plugin.id)
    },
    subscribeEnabled(fn: (enabled: boolean) => void): () => void {
      enabledListeners.add(fn)
      return () => {
        enabledListeners.delete(fn)
      }
    },
    getSetting(key: string): boolean | string {
      return configStore.getSetting(plugin.id, key)
    },
    setSetting(key: string, value: boolean | string): void {
      configStore.setSetting(plugin.id, key, value)
    },
    subscribeSettings(fn: (key: string) => void): () => void {
      settingListeners.add(fn)
      return () => {
        settingListeners.delete(fn)
      }
    },
    destroy(): void {
      unsubDocLang()
      unsubConfig()
      configStore.detachStorageListener()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', onWindowStorage)
      }
      enabledListeners.clear()
      settingListeners.clear()
    },
  }
}
