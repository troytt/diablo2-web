/**
 * Claim-tracked client settings capabilities for activated plugins.
 */

import {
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
import {
  DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS,
  pickFallbackViewport,
} from '../view/viewport-profile.ts'
import type {
  PluginHostCapabilitiesContext,
  PluginRecordBase,
} from './plugin-host-context.ts'

export function createClientCapabilities(
  host: PluginHostCapabilitiesContext,
  record: PluginRecordBase,
  isDisposed: () => boolean,
) {
  const pluginId = record.plugin.id

  const claimAutomap = (): void => {
    if (isDisposed() || host.automapClaims.has(pluginId)) return
    host.automapClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.automapClaims.delete(pluginId)
      if (host.automapClaims.size === 0 && host.settingsStore.get().automapReveal !== 'off') {
        host.settingsStore.set({ automapReveal: 'off' })
      }
    }
    record.disposers.add(release)
  }

  const claimAutomapRadar = (): void => {
    if (isDisposed() || host.automapRadarClaims.has(pluginId)) return
    host.automapRadarClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.automapRadarClaims.delete(pluginId)
      if (host.automapRadarClaims.size === 0) {
        revertAutomapRadarToNative(host)
      }
    }
    record.disposers.add(release)
  }

  const claimLighting = (): void => {
    if (isDisposed() || host.lightingClaims.has(pluginId)) return
    host.lightingClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.lightingClaims.delete(pluginId)
      if (host.lightingClaims.size === 0 && host.settingsStore.get().lightingPreset !== 'auto') {
        host.settingsStore.set({ lightingPreset: 'auto' })
      }
    }
    record.disposers.add(release)
  }

  const claimViewport = (): void => {
    if (isDisposed() || host.viewportClaims.has(pluginId)) return
    host.viewportClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.viewportClaims.delete(pluginId)
      if (host.viewportClaims.size === 0) {
        revertAllowedViewportsToNative(host)
      }
    }
    record.disposers.add(release)
  }

  const claimHudEnhancements = (): void => {
    if (isDisposed() || host.hudEnhancementsClaims.has(pluginId)) return
    host.hudEnhancementsClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.hudEnhancementsClaims.delete(pluginId)
      if (host.hudEnhancementsClaims.size === 0) {
        revertHudEnhancementsToNative(host)
      }
    }
    record.disposers.add(release)
  }

  const claimGroundItemEnhancements = (): void => {
    if (isDisposed() || host.groundItemEnhancementsClaims.has(pluginId)) return
    host.groundItemEnhancementsClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.groundItemEnhancementsClaims.delete(pluginId)
      if (host.groundItemEnhancementsClaims.size === 0) {
        revertGroundItemEnhancementsToNative(host)
      }
    }
    record.disposers.add(release)
  }

  const claimWeather = (): void => {
    if (isDisposed() || host.weatherClaims.has(pluginId)) return
    host.weatherClaims.add(pluginId)
    const release = (): void => {
      record.disposers.delete(release)
      host.weatherClaims.delete(pluginId)
      if (host.weatherClaims.size === 0 && host.settingsStore.get().weatherOverride !== 'off') {
        host.settingsStore.set({ weatherOverride: 'off' })
      }
    }
    record.disposers.add(release)
  }

  return {
    getAutomapReveal: (): AutomapRevealMode => host.settingsStore.get().automapReveal,
    setAutomapReveal: (mode: AutomapRevealMode): void => {
      if (
        typeof mode !== 'string' ||
        !(VALID_AUTOMAP_REVEAL_MODES as readonly string[]).includes(mode)
      ) {
        throw new Error(
          `[PluginHost] Invalid automapReveal mode "${String(mode)}" from plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimAutomap()
      if (host.settingsStore.get().automapReveal !== mode) {
        host.settingsStore.set({ automapReveal: mode })
      }
      host.syncToolbarState()
    },
    subscribeAutomapReveal: (fn: (mode: AutomapRevealMode) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimAutomap()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (!changed.includes('automapReveal') || next.automapReveal === prev.automapReveal) {
          return
        }
        try {
          fn(next.automapReveal)
        } catch (err) {
          host.recordPluginError(record, 'automapReveal subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },

    getAutomapRadar: (): AutomapRadarConfig => {
      const s = host.settingsStore.get()
      return {
        automapShowMonsters: s.automapShowMonsters,
        automapShowShrines: s.automapShowShrines,
        automapShowWaypoints: s.automapShowWaypoints,
      }
    },
    setAutomapRadar: (patch: Partial<AutomapRadarConfig>): void => {
      if (!patch || typeof patch !== 'object') {
        throw new Error(
          `[PluginHost] Invalid AutomapRadarConfig patch from plugin "${pluginId}"`,
        )
      }
      if (
        (patch.automapShowMonsters !== undefined &&
          typeof patch.automapShowMonsters !== 'boolean') ||
        (patch.automapShowShrines !== undefined &&
          typeof patch.automapShowShrines !== 'boolean') ||
        (patch.automapShowWaypoints !== undefined &&
          typeof patch.automapShowWaypoints !== 'boolean')
      ) {
        throw new Error(
          `[PluginHost] AutomapRadarConfig fields must be booleans on plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimAutomapRadar()
      const curr = host.settingsStore.get()
      const nextMonsters = patch.automapShowMonsters ?? curr.automapShowMonsters
      const nextShrines = patch.automapShowShrines ?? curr.automapShowShrines
      const nextWaypoints = patch.automapShowWaypoints ?? curr.automapShowWaypoints
      if (
        nextMonsters !== curr.automapShowMonsters ||
        nextShrines !== curr.automapShowShrines ||
        nextWaypoints !== curr.automapShowWaypoints
      ) {
        host.settingsStore.set({
          automapShowMonsters: nextMonsters,
          automapShowShrines: nextShrines,
          automapShowWaypoints: nextWaypoints,
        })
      }
      host.syncToolbarState()
    },
    subscribeAutomapRadar: (fn: (config: AutomapRadarConfig) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimAutomapRadar()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (
          (!changed.includes('automapShowMonsters') &&
            !changed.includes('automapShowShrines') &&
            !changed.includes('automapShowWaypoints')) ||
          (next.automapShowMonsters === prev.automapShowMonsters &&
            next.automapShowShrines === prev.automapShowShrines &&
            next.automapShowWaypoints === prev.automapShowWaypoints)
        ) {
          return
        }
        try {
          fn({
            automapShowMonsters: next.automapShowMonsters,
            automapShowShrines: next.automapShowShrines,
            automapShowWaypoints: next.automapShowWaypoints,
          })
        } catch (err) {
          host.recordPluginError(record, 'automapRadar subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },

    getLightingPreset: (): ClientLightingPreset => host.settingsStore.get().lightingPreset,
    setLightingPreset: (preset: ClientLightingPreset): void => {
      if (
        typeof preset !== 'string' ||
        !(VALID_LIGHTING_PRESETS as readonly string[]).includes(preset)
      ) {
        throw new Error(
          `[PluginHost] Invalid lightingPreset "${String(preset)}" from plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimLighting()
      if (host.settingsStore.get().lightingPreset !== preset) {
        host.settingsStore.set({ lightingPreset: preset })
      }
      host.syncToolbarState()
    },
    subscribeLightingPreset: (fn: (preset: ClientLightingPreset) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimLighting()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (!changed.includes('lightingPreset') || next.lightingPreset === prev.lightingPreset) {
          return
        }
        try {
          fn(next.lightingPreset)
        } catch (err) {
          host.recordPluginError(record, 'lightingPreset subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },

    getViewport: (): ViewportResolution => host.settingsStore.get().viewport,
    setViewport: (viewport: ViewportResolution): void => {
      if (
        typeof viewport !== 'string' ||
        !(VALID_VIEWPORT_RESOLUTIONS as readonly string[]).includes(viewport)
      ) {
        throw new Error(
          `[PluginHost] Invalid viewport "${String(viewport)}" from plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimViewport()
      if (host.settingsStore.get().viewport !== viewport) {
        host.settingsStore.set({ viewport })
      }
      host.syncToolbarState()
    },
    subscribeViewport: (fn: (viewport: ViewportResolution) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimViewport()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (!changed.includes('viewport') || next.viewport === prev.viewport) {
          return
        }
        try {
          fn(next.viewport)
        } catch (err) {
          host.recordPluginError(record, 'viewport subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },
    getAllowedViewports: (): readonly ViewportResolution[] => {
      if (host.toolbar?.getAllowedViewports) {
        return host.toolbar.getAllowedViewports()
      }
      return host.fallbackAllowedViewports
    },
    setAllowedViewports: (resolutions: readonly ViewportResolution[]): void => {
      if (!Array.isArray(resolutions) || resolutions.length === 0) {
        throw new Error(
          `[PluginHost] setAllowedViewports on plugin "${pluginId}" requires a non-empty array`,
        )
      }
      const unique: ViewportResolution[] = []
      for (const r of resolutions) {
        if (
          typeof r !== 'string' ||
          !(VALID_VIEWPORT_RESOLUTIONS as readonly string[]).includes(r)
        ) {
          throw new Error(
            `[PluginHost] Invalid viewport resolution "${String(r)}" in setAllowedViewports on plugin "${pluginId}"`,
          )
        }
        const vp = r as ViewportResolution
        if (!unique.includes(vp)) {
          unique.push(vp)
        }
      }
      if (isDisposed()) return
      claimViewport()
      host.fallbackAllowedViewports = unique
      if (host.toolbar?.setAllowedViewports) {
        host.toolbar.setAllowedViewports(unique)
      } else if (!unique.includes(host.settingsStore.get().viewport)) {
        host.settingsStore.set({ viewport: pickFallbackViewport(unique) })
      }
    },

    getHudEnhancements: (): HudEnhancementsConfig => {
      const s = host.settingsStore.get()
      return {
        showBasePlusBonusStats: s.showBasePlusBonusStats,
        showBasePlusBonusSkills: s.showBasePlusBonusSkills,
        showStatGainTooltips: s.showStatGainTooltips,
        showWeaponDamageFormula: s.showWeaponDamageFormula,
        showAdvancedStatsButton: s.showAdvancedStatsButton,
        showRuneNumbers: s.showRuneNumbers,
        showItemStatRanges: s.showItemStatRanges,
      }
    },
    setHudEnhancements: (patch: Partial<HudEnhancementsConfig>): void => {
      if (!patch || typeof patch !== 'object') {
        throw new Error(
          `[PluginHost] Invalid HudEnhancementsConfig patch from plugin "${pluginId}"`,
        )
      }
      if (
        (patch.showBasePlusBonusStats !== undefined &&
          typeof patch.showBasePlusBonusStats !== 'boolean') ||
        (patch.showBasePlusBonusSkills !== undefined &&
          typeof patch.showBasePlusBonusSkills !== 'boolean') ||
        (patch.showStatGainTooltips !== undefined &&
          typeof patch.showStatGainTooltips !== 'boolean') ||
        (patch.showWeaponDamageFormula !== undefined &&
          typeof patch.showWeaponDamageFormula !== 'boolean') ||
        (patch.showAdvancedStatsButton !== undefined &&
          typeof patch.showAdvancedStatsButton !== 'boolean') ||
        (patch.showRuneNumbers !== undefined &&
          typeof patch.showRuneNumbers !== 'boolean') ||
        (patch.showItemStatRanges !== undefined &&
          typeof patch.showItemStatRanges !== 'boolean')
      ) {
        throw new Error(
          `[PluginHost] HudEnhancementsConfig fields must be booleans on plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimHudEnhancements()
      const curr = host.settingsStore.get()
      const nextStats = patch.showBasePlusBonusStats ?? curr.showBasePlusBonusStats
      const nextSkills = patch.showBasePlusBonusSkills ?? curr.showBasePlusBonusSkills
      const nextStatTips = patch.showStatGainTooltips ?? curr.showStatGainTooltips
      const nextWeapDmgFormula = patch.showWeaponDamageFormula ?? curr.showWeaponDamageFormula
      const nextAdvStatsBtn = patch.showAdvancedStatsButton ?? curr.showAdvancedStatsButton
      const nextRuneNumbers = patch.showRuneNumbers ?? curr.showRuneNumbers
      const nextItemStatRanges = patch.showItemStatRanges ?? curr.showItemStatRanges
      if (
        nextStats !== curr.showBasePlusBonusStats ||
        nextSkills !== curr.showBasePlusBonusSkills ||
        nextStatTips !== curr.showStatGainTooltips ||
        nextWeapDmgFormula !== curr.showWeaponDamageFormula ||
        nextAdvStatsBtn !== curr.showAdvancedStatsButton ||
        nextRuneNumbers !== curr.showRuneNumbers ||
        nextItemStatRanges !== curr.showItemStatRanges
      ) {
        host.settingsStore.set({
          showBasePlusBonusStats: nextStats,
          showBasePlusBonusSkills: nextSkills,
          showStatGainTooltips: nextStatTips,
          showWeaponDamageFormula: nextWeapDmgFormula,
          showAdvancedStatsButton: nextAdvStatsBtn,
          showRuneNumbers: nextRuneNumbers,
          showItemStatRanges: nextItemStatRanges,
        })
      }
      host.syncToolbarState()
    },
    subscribeHudEnhancements: (fn: (config: HudEnhancementsConfig) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimHudEnhancements()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (
          (!changed.includes('showBasePlusBonusStats') &&
            !changed.includes('showBasePlusBonusSkills') &&
            !changed.includes('showStatGainTooltips') &&
            !changed.includes('showWeaponDamageFormula') &&
            !changed.includes('showAdvancedStatsButton') &&
            !changed.includes('showRuneNumbers') &&
            !changed.includes('showItemStatRanges')) ||
          (next.showBasePlusBonusStats === prev.showBasePlusBonusStats &&
            next.showBasePlusBonusSkills === prev.showBasePlusBonusSkills &&
            next.showStatGainTooltips === prev.showStatGainTooltips &&
            next.showWeaponDamageFormula === prev.showWeaponDamageFormula &&
            next.showAdvancedStatsButton === prev.showAdvancedStatsButton &&
            next.showRuneNumbers === prev.showRuneNumbers &&
            next.showItemStatRanges === prev.showItemStatRanges)
        ) {
          return
        }
        try {
          fn({
            showBasePlusBonusStats: next.showBasePlusBonusStats,
            showBasePlusBonusSkills: next.showBasePlusBonusSkills,
            showStatGainTooltips: next.showStatGainTooltips,
            showWeaponDamageFormula: next.showWeaponDamageFormula,
            showAdvancedStatsButton: next.showAdvancedStatsButton,
            showRuneNumbers: next.showRuneNumbers,
            showItemStatRanges: next.showItemStatRanges,
          })
        } catch (err) {
          host.recordPluginError(record, 'hudEnhancements subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },

    getGroundItemEnhancements: (): GroundItemEnhancementsConfig => {
      const s = host.settingsStore.get()
      return {
        showUniqueSetBeams: s.showUniqueSetBeams,
        alwaysShowUniqueSetLabels: s.alwaysShowUniqueSetLabels,
      }
    },
    setGroundItemEnhancements: (patch: Partial<GroundItemEnhancementsConfig>): void => {
      if (!patch || typeof patch !== 'object') {
        throw new Error(
          `[PluginHost] Invalid GroundItemEnhancementsConfig patch from plugin "${pluginId}"`,
        )
      }
      if (
        (patch.showUniqueSetBeams !== undefined &&
          typeof patch.showUniqueSetBeams !== 'boolean') ||
        (patch.alwaysShowUniqueSetLabels !== undefined &&
          typeof patch.alwaysShowUniqueSetLabels !== 'boolean')
      ) {
        throw new Error(
          `[PluginHost] GroundItemEnhancementsConfig fields must be booleans on plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimGroundItemEnhancements()
      const curr = host.settingsStore.get()
      const nextBeams = patch.showUniqueSetBeams ?? curr.showUniqueSetBeams
      const nextLabels = patch.alwaysShowUniqueSetLabels ?? curr.alwaysShowUniqueSetLabels
      if (
        nextBeams !== curr.showUniqueSetBeams ||
        nextLabels !== curr.alwaysShowUniqueSetLabels
      ) {
        host.settingsStore.set({
          showUniqueSetBeams: nextBeams,
          alwaysShowUniqueSetLabels: nextLabels,
        })
      }
      host.syncToolbarState()
    },
    subscribeGroundItemEnhancements: (
      fn: (config: GroundItemEnhancementsConfig) => void,
    ): (() => void) => {
      if (isDisposed()) return () => {}
      claimGroundItemEnhancements()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (
          (!changed.includes('showUniqueSetBeams') &&
            !changed.includes('alwaysShowUniqueSetLabels')) ||
          (next.showUniqueSetBeams === prev.showUniqueSetBeams &&
            next.alwaysShowUniqueSetLabels === prev.alwaysShowUniqueSetLabels)
        ) {
          return
        }
        try {
          fn({
            showUniqueSetBeams: next.showUniqueSetBeams,
            alwaysShowUniqueSetLabels: next.alwaysShowUniqueSetLabels,
          })
        } catch (err) {
          host.recordPluginError(record, 'groundItemEnhancements subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },

    getWeatherOverride: (): WeatherOverrideSetting => host.settingsStore.get().weatherOverride,
    setWeatherOverride: (mode: WeatherOverrideSetting): void => {
      if (
        typeof mode !== 'string' ||
        !(VALID_WEATHER_OVERRIDES as readonly string[]).includes(mode)
      ) {
        throw new Error(
          `[PluginHost] Invalid weatherOverride "${String(mode)}" from plugin "${pluginId}"`,
        )
      }
      if (isDisposed()) return
      claimWeather()
      if (host.settingsStore.get().weatherOverride !== mode) {
        host.settingsStore.set({ weatherOverride: mode })
      }
      host.syncToolbarState()
    },
    subscribeWeatherOverride: (fn: (mode: WeatherOverrideSetting) => void): (() => void) => {
      if (isDisposed()) return () => {}
      claimWeather()
      const unsub = host.settingsStore.subscribe((next, prev, changed) => {
        if (!changed.includes('weatherOverride') || next.weatherOverride === prev.weatherOverride) {
          return
        }
        try {
          fn(next.weatherOverride)
        } catch (err) {
          host.recordPluginError(record, 'weatherOverride subscriber', err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      })
      let removed = false
      const dispose = (): void => {
        if (removed) return
        removed = true
        record.disposers.delete(dispose)
        unsub()
      }
      record.disposers.add(dispose)
      return dispose
    },
  }
}

export function reconcileUnclaimedClientCapabilities(
  host: PluginHostCapabilitiesContext,
): void {
  if (host.automapClaims.size === 0 && host.settingsStore.get().automapReveal !== 'off') {
    host.settingsStore.set({ automapReveal: 'off' })
  }
  if (host.automapRadarClaims.size === 0) {
    revertAutomapRadarToNative(host)
  }
  if (host.lightingClaims.size === 0 && host.settingsStore.get().lightingPreset !== 'auto') {
    host.settingsStore.set({ lightingPreset: 'auto' })
  }
  if (host.viewportClaims.size === 0) {
    revertAllowedViewportsToNative(host)
  }
  if (host.hudEnhancementsClaims.size === 0) {
    revertHudEnhancementsToNative(host)
  }
  if (host.groundItemEnhancementsClaims.size === 0) {
    revertGroundItemEnhancementsToNative(host)
  }
  if (host.weatherClaims.size === 0 && host.settingsStore.get().weatherOverride !== 'off') {
    host.settingsStore.set({ weatherOverride: 'off' })
  }
}

export function revertAutomapRadarToNative(host: PluginHostCapabilitiesContext): void {
  const curr = host.settingsStore.get()
  if (curr.automapShowMonsters || curr.automapShowShrines || curr.automapShowWaypoints) {
    host.settingsStore.set({
      automapShowMonsters: false,
      automapShowShrines: false,
      automapShowWaypoints: false,
    })
  }
}

export function revertHudEnhancementsToNative(host: PluginHostCapabilitiesContext): void {
  const curr = host.settingsStore.get()
  if (
    curr.showBasePlusBonusStats ||
    curr.showBasePlusBonusSkills ||
    curr.showStatGainTooltips ||
    curr.showWeaponDamageFormula ||
    curr.showAdvancedStatsButton ||
    curr.showRuneNumbers ||
    curr.showItemStatRanges
  ) {
    host.settingsStore.set({
      showBasePlusBonusStats: false,
      showBasePlusBonusSkills: false,
      showStatGainTooltips: false,
      showWeaponDamageFormula: false,
      showAdvancedStatsButton: false,
      showRuneNumbers: false,
      showItemStatRanges: false,
    })
  }
}

export function revertGroundItemEnhancementsToNative(host: PluginHostCapabilitiesContext): void {
  const curr = host.settingsStore.get()
  if (curr.showUniqueSetBeams || curr.alwaysShowUniqueSetLabels) {
    host.settingsStore.set({
      showUniqueSetBeams: false,
      alwaysShowUniqueSetLabels: false,
    })
  }
}

/** Back to the default allowed list (PD2 SGD2FreeRes), once no plugin claims the viewport list. */
export function revertAllowedViewportsToNative(host: PluginHostCapabilitiesContext): void {
  host.fallbackAllowedViewports = DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS
  if (host.toolbar?.setAllowedViewports) {
    host.toolbar.setAllowedViewports(DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS)
  } else if (!DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS.includes(host.settingsStore.get().viewport)) {
    host.settingsStore.set({ viewport: pickFallbackViewport(DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS) })
  }
}
