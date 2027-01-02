/**
 * Internal shared context and structural contract types for `PluginHost` helpers.
 *
 * Intentionally avoids importing `./api.ts`, `./types.ts`, `./plugin-config-store.ts`,
 * `./plugin-host.ts`, `./mod-menu-text.ts`, or `./plugin-menu-model.ts` so these helper
 * modules stay completely outside the existing `plugin-host` type SCC.
 */

import type { ViewportResolution } from '../settings/client-settings.ts'
import type { SettingsStore } from '../settings/settings-store.ts'

export interface PluginLocalizedText {
  readonly zh: string
  readonly en: string
}

export interface PluginToolbarSelectOptionLike {
  readonly value: string
  readonly label: PluginLocalizedText
}

export interface PluginToolbarSelectSpecLike {
  readonly id: string
  readonly selectDomId?: string | undefined
  readonly label: PluginLocalizedText
  readonly options: readonly PluginToolbarSelectOptionLike[]
  getValue(): string
  onChange(value: string): void
}

export interface PluginToolbarContributionPatchLike {
  readonly label?: PluginLocalizedText | undefined
  readonly tooltip?: PluginLocalizedText | undefined
  readonly iconSvg?: string | undefined
}

export interface PluginToolbarContributionHandleLike {
  (): void
  readonly dispose: () => void
  readonly update?: (patch: PluginToolbarContributionPatchLike) => void
}

export interface PluginToolbarContributionSpecLike {
  readonly id: string
  readonly slot?: 'left' | 'center' | 'right' | undefined
  readonly order?: number | undefined
  readonly kind?: 'link' | 'button' | undefined
  readonly label: PluginLocalizedText
  readonly tooltip?: PluginLocalizedText | undefined
  readonly iconSvg?: string | undefined
  readonly href?: string | undefined
  readonly onClick?: (() => void) | undefined
}

export type ToolbarContributionSpec =
  | {
      readonly domId: string
      readonly kind: 'link'
      readonly label: PluginLocalizedText
      readonly tooltip?: PluginLocalizedText | undefined
      readonly iconSvg?: string | undefined
      readonly href: string
    }
  | {
      readonly domId: string
      readonly kind: 'button'
      readonly label: PluginLocalizedText
      readonly tooltip?: PluginLocalizedText | undefined
      readonly iconSvg?: string | undefined
      readonly onClick: () => void
    }
  | {
      readonly domId: string
      readonly selectDomId: string
      readonly kind: 'select'
      readonly label: PluginLocalizedText
      readonly tooltip?: PluginLocalizedText | undefined
      readonly options: readonly PluginToolbarSelectOptionLike[]
      readonly getValue: () => string
      readonly onChange: (value: string) => void
    }

export interface PluginHostToolbarPort {
  setPluginsButtonState(state: {
    readonly ready: boolean
    readonly hasWarning: boolean
    readonly open?: boolean | undefined
  }): void
  addContribution(
    spec: ToolbarContributionSpec,
  ): PluginToolbarContributionHandleLike | (() => void)
  getAllowedViewports?(): readonly ViewportResolution[]
  setAllowedViewports?(resolutions: readonly ViewportResolution[]): void
}

export interface PluginInstanceLike {
  deactivate(): void | Promise<void>
}

export interface PluginRecordBase {
  readonly plugin: { readonly id: string }
  error: string | null
  disposers: Set<() => void>
  settingSubscribers: Set<(key: string) => void>
}

export interface PluginLifecycleRecordLike<
  TContext,
  TInstance extends PluginInstanceLike,
> extends PluginRecordBase {
  readonly plugin: {
    readonly id: string
    activate(ctx: TContext): TInstance | Promise<TInstance>
  }
  instance: TInstance | null
  ctx: TContext | null
  active: boolean
}

export interface PluginHostCapabilitiesContext {
  readonly settingsStore: SettingsStore
  readonly toolbar: PluginHostToolbarPort | null
  fallbackAllowedViewports: readonly ViewportResolution[]
  readonly automapClaims: Set<string>
  readonly automapRadarClaims: Set<string>
  readonly lightingClaims: Set<string>
  readonly viewportClaims: Set<string>
  readonly hudEnhancementsClaims: Set<string>
  readonly groundItemEnhancementsClaims: Set<string>
  readonly weatherClaims: Set<string>
  recordPluginError(record: PluginRecordBase, phase: string, err: unknown): void
  syncToolbarState(): void
  notifyListeners(): void
}

export interface PluginHostLifecycleContext extends PluginHostCapabilitiesContext {
  readonly configStore: {
    getSetting(pluginId: string, key: string): boolean | string
    setSetting(pluginId: string, key: string, value: boolean | string): void
  }
}

export interface PluginLifecycleValidators {
  readonly isValidLocalizedText: (value: unknown) => value is PluginLocalizedText
  readonly isRelativePluginHref: (href: string) => boolean
}
