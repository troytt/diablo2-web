/**
 * Generic Hot-Swappable Plugin Host (`src/client/plugin-host/plugin-host.ts`).
 *
 * Responsibilities:
 * - Fail-fast startup validation via `validatePluginRegistry`.
 * - Per-plugin serialized `setEnabled(id, enabled)` lifecycle queue so rapid toggles
 *   converge deterministically to the final state.
 * - Automatic teardown of toolbar contributions (`addLink` / `addButton` / `addSelect`),
 *   client capability claims (`automapReveal`, `lightingPreset`, `allowedViewports`,
 *   `weatherOverride`), and setting/language subscriptions registered via `PluginContext` on
 *   deactivate.
 * - Runtime error isolation in `activate`, `deactivate`, setting callbacks, action
 *   runners, and `ctx.log.error` (`console.error` + plugin status set to `level: 'error'`
 *   + toolbar plugin button displays `⚠`).
 */


import { DEFAULT_CHARACTER_SKIN_CONFIG } from '../../common/units/character-skin.ts'
import { DEFAULT_D2R_UI_CONFIG } from '../../common/ui/d2r-ui-assets.ts'
import { getGlobalD2rUiAssetsService } from '../ui/d2r-ui-service.ts'
import { DEFAULT_D2R_VFX_CONFIG } from '../../common/d2r-vfx/vfx-manifest.ts'
import { getGlobalD2rVfxService } from '../render/d2r-vfx/d2r-vfx-service.ts'
import type { ViewportResolution } from '../settings/client-settings.ts'
import {
  getGlobalSettingsStore,
  type SettingsStore,
} from '../settings/settings-store.ts'
import { DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS } from '../view/viewport-profile.ts'
import {
  isOnlineSessionSnapshot,
  isRelativePluginHref,
  isValidLocalizedText,
  validatePluginRegistry,
  type D2WebPlugin,
  type PluginCharacterSkinPort,
  type PluginClientCapabilities,
  type PluginContext,
  type PluginD2rUiPort,
  type PluginD2rVfxPort,
  type PluginInstance,
  type PluginLocalItemDropPort,
  type PluginLogger,
  type PluginModalOverlayOwnerHandle,
  type PluginNotifyPort,
  type PluginQuickCastPort,
  type PluginSessionView,
  type PluginStatus,
  type PluginTogglePort,
} from './api.ts'
import {
  PluginConfigStore,
  type PluginConfigStoreOptions,
} from './plugin-config-store.ts'
import {
  createClientCapabilities,
  reconcileUnclaimedClientCapabilities,
} from './client-capabilities.ts'
import type {
  PluginHostLifecycleContext,
  PluginHostToolbarPort,
  PluginRecordBase,
  ToolbarContributionSpec,
} from './plugin-host-context.ts'
import {
  activatePluginRecord,
  createPluginLangPort,
  createPluginSettingsPort,
  createPluginToolbarPort,
  deactivatePluginRecord,
  notifyPluginSettingSubscribers,
  recordPluginHostError,
} from './plugin-lifecycle.ts'

export type { PluginHostToolbarPort, ToolbarContributionSpec }

export interface PluginDescriptorSnapshot {
  readonly id: string
  readonly plugin: D2WebPlugin
  readonly enabled: boolean
  readonly active: boolean
  readonly status: PluginStatus
  readonly settings: Readonly<Record<string, boolean | string>>
  readonly error: string | null
}

export interface PluginHostOptions {
  readonly plugins: readonly D2WebPlugin[]
  readonly session: PluginSessionView
  readonly toolbar?: PluginHostToolbarPort | null | undefined
  readonly settingsStore?: SettingsStore | undefined
  readonly enforceClientDefaults?: boolean | undefined
  readonly configStore?: PluginConfigStore | undefined
  readonly storageOptions?: PluginConfigStoreOptions | undefined
  readonly autoStart?: boolean | undefined
  /**
   * NOT 1.13c: Quick Cast capability port (Issue #952). Wired by the composition root
   * (`main.ts`); when absent, `ctx.quickCast.setEnabled` throws fail-fast (no silently dead
   * toggle).
   */
  readonly quickCast?: PluginQuickCastPort | null | undefined
  readonly notify?: PluginNotifyPort | null | undefined
  /** Optional host gate for `singlePlayerOnly` plugins (defaults to `true` when not online). */
  readonly isSinglePlayerAvailable?: (() => boolean) | undefined
}

const TOGGLE_PORT_NAMES = ['dragInteract', 'stashDepositAll', 'xpBar', 'autoGoldPickup', 'beltRefill', 'upgradeHints', 'monsterResists', 'lowLifeWarning', 'smartSkills', 'spendPoints'] as const
type TogglePortName = (typeof TOGGLE_PORT_NAMES)[number]
type SettingPortName = 'autoCombat' | 'townPortal' | 'autopilot' | 'autoPotion' | 'autoLoot' | 'inventoryCare' | 'itemInfo' | 'pathGuide' | 'characterSkins' | 'd2rUi' | 'd2rVfx' | 'localItemDrop'
type WiredPortOptions = { readonly [K in TogglePortName | SettingPortName]?: PluginContext[K] | null | undefined }

export interface PluginHostOptions extends WiredPortOptions {}

const requireWiredPort = <T>(port: T, name: string, pluginId: string): NonNullable<T> => {
  if (!port) throw new Error(`[plugin-host] ${name} port is not wired by the composition root (plugin "${pluginId}")`)
  return port
}

interface InternalPluginRecord {
  readonly plugin: D2WebPlugin
  instance: PluginInstance | null
  ctx: PluginContext | null
  active: boolean
  error: string | null
  queue: Promise<void>
  disposers: Set<() => void>
  settingSubscribers: Set<(key: string) => void>
}

const LIFECYCLE_VALIDATORS = {
  isValidLocalizedText,
  isRelativePluginHref,
} as const

export class PluginHost implements PluginHostLifecycleContext {
  private readonly session: PluginSessionView
  /** @internal */ readonly toolbar: PluginHostToolbarPort | null
  /** @internal */ readonly settingsStore: SettingsStore
  private readonly enforceClientDefaults: boolean
  /** @internal */ readonly configStore: PluginConfigStore
  private readonly records = new Map<string, InternalPluginRecord>()
  private readonly listeners = new Set<() => void>()
  /** @internal */ readonly automapClaims = new Set<string>()
  /** @internal */ readonly automapRadarClaims = new Set<string>()
  /** @internal */ readonly lightingClaims = new Set<string>()
  /** @internal */ readonly viewportClaims = new Set<string>()
  /** @internal */ readonly hudEnhancementsClaims = new Set<string>()
  /** @internal */ readonly groundItemEnhancementsClaims = new Set<string>()
  /** @internal */ readonly weatherClaims = new Set<string>()
  /** @internal */ fallbackAllowedViewports: readonly ViewportResolution[] =
    DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS
  private readonly unsubConfig: () => void
  private readonly unsubSessionState: () => void
  private readonly isSinglePlayerAvailableFn: (() => boolean) | null
  private readonly quickCastPort: PluginQuickCastPort | null
  private readonly notifyPort: PluginNotifyPort | null
  /** Plugins currently claiming Quick Cast (Issue #952); empty set = vanilla behavior. */
  private readonly quickCastClaims = new Set<string>()
  private readonly characterSkinClaims = new Set<string>()
  private readonly d2rUiClaims = new Set<string>()
  private readonly d2rVfxClaims = new Set<string>()
  private readonly settingPorts: Pick<WiredPortOptions, SettingPortName>
  private readonly togglePorts: ReadonlyMap<TogglePortName, { readonly port: PluginTogglePort | null; readonly claims: Set<string> }>
  private ready = false
  private destroyed = false
  private startPromise: Promise<void> | null = null

  constructor(options: PluginHostOptions) {
    validatePluginRegistry(options.plugins)
    this.session = options.session
    this.toolbar = options.toolbar ?? null
    this.quickCastPort = options.quickCast ?? null
    this.notifyPort = options.notify ?? null
    this.isSinglePlayerAvailableFn = options.isSinglePlayerAvailable ?? null
    this.settingPorts = { autoCombat: options.autoCombat, townPortal: options.townPortal, autopilot: options.autopilot, autoPotion: options.autoPotion, autoLoot: options.autoLoot, inventoryCare: options.inventoryCare, itemInfo: options.itemInfo, pathGuide: options.pathGuide, characterSkins: options.characterSkins, d2rUi: options.d2rUi, d2rVfx: options.d2rVfx, localItemDrop: options.localItemDrop }
    this.togglePorts = new Map(TOGGLE_PORT_NAMES.map((name) => [name, { port: options[name] ?? null, claims: new Set<string>() }]))
    this.settingsStore = options.settingsStore ?? getGlobalSettingsStore()
    this.enforceClientDefaults = options.enforceClientDefaults ?? false
    this.configStore =
      options.configStore ??
      new PluginConfigStore(options.plugins, options.storageOptions)
    this.configStore.attachStorageListener()

    for (const plugin of options.plugins) {
      this.records.set(plugin.id, {
        plugin,
        instance: null,
        ctx: null,
        active: false,
        error: null,
        queue: Promise.resolve(),
        disposers: new Set(),
        settingSubscribers: new Set(),
      })
    }

    this.unsubConfig = this.configStore.subscribe((event) => {
      if (this.destroyed) return
      if (event.kind === 'setting' && event.pluginId && event.settingKey) {
        const record = this.records.get(event.pluginId)
        if (record && record.active) {
          this.notifySettingSubscribers(record, event.settingKey)
        }
        this.syncToolbarState()
        this.notifyListeners()
      } else if (event.kind === 'reload') {
        for (const [pluginId, record] of this.records.entries()) {
          const next = record.queue.then(async () => {
            if (this.destroyed) return
            const desired = this.configStore.isEnabled(pluginId) && this.isPluginAvailable(pluginId)
            if (desired !== record.active) {
              if (desired) {
                await this.activateRecord(record)
              } else {
                await this.deactivateRecord(record)
              }
            } else if (record.active) {
              for (const spec of record.plugin.settings ?? []) {
                this.notifySettingSubscribers(record, spec.key)
              }
            }
          })
          record.queue = next.catch(() => {
            // Errors are isolated inside activateRecord / deactivateRecord
          })
        }
        this.syncToolbarState()
        this.notifyListeners()
      }
    })

    this.unsubSessionState = this.session.onStateChange(() => {
      this.refreshAvailability()
    })

    this.syncToolbarState()

    if (options.autoStart !== false) {
      this.startPromise = this.start()
    }
  }

  isPluginAvailable(id: string): boolean {
    const record = this.records.get(id)
    if (!record) return false
    if (record.plugin.singlePlayerOnly !== true) return true
    if (this.isSinglePlayerAvailableFn && !this.isSinglePlayerAvailableFn()) {
      return false
    }
    return !isOnlineSessionSnapshot(this.session.getSnapshot())
  }

  refreshAvailability(): Promise<void> {
    if (this.destroyed) return Promise.resolve()
    let changed = false
    const tasks: Promise<void>[] = []
    for (const [pluginId, record] of this.records.entries()) {
      if (record.plugin.singlePlayerOnly !== true) continue
      const available = this.isPluginAvailable(pluginId)
      const desired = this.configStore.isEnabled(pluginId) && available
      if (desired !== record.active) {
        changed = true
        if (this.ready || !desired) {
          tasks.push(this.enqueueTransition(record, desired))
        }
      }
    }
    this.syncToolbarState()
    if (changed || this.listeners.size > 0) {
      this.notifyListeners()
    }
    return Promise.all(tasks).then(() => undefined)
  }

  start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise
    }
    const tasks: Promise<void>[] = []
    for (const [pluginId, record] of this.records.entries()) {
      if (this.configStore.isEnabled(pluginId) && this.isPluginAvailable(pluginId)) {
        tasks.push(this.enqueueTransition(record, true))
      }
    }
    this.startPromise = Promise.all(tasks).then(() => {
      if (this.enforceClientDefaults) {
        this.reconcileUnclaimedClientCapabilities()
      }
      this.ready = true
      this.syncToolbarState()
      this.notifyListeners()
    })
    return this.startPromise
  }

  whenStarted(): Promise<void> {
    return this.start()
  }

  isReady(): boolean {
    return this.ready
  }

  getConfigStore(): PluginConfigStore {
    return this.configStore
  }

  hasCorruptionError(): boolean {
    return this.configStore.hasCorruptionError()
  }

  getCorruptionMessage(): string | null {
    return this.configStore.getCorruptionMessage()
  }

  hasErrorOrCorruption(): boolean {
    if (this.configStore.hasCorruptionError()) {
      return true
    }
    for (const record of this.records.values()) {
      if (record.error !== null) {
        return true
      }
      if (record.active && record.instance?.getStatus) {
        try {
          if (record.instance.getStatus().level === 'error') {
            return true
          }
        } catch (err) {
          this.recordPluginError(record, 'getStatus', err)
          return true
        }
      }
    }
    return false
  }

  list(): readonly PluginDescriptorSnapshot[] {
    const out: PluginDescriptorSnapshot[] = []
    for (const [pluginId, record] of this.records.entries()) {
      out.push({
        id: pluginId,
        plugin: record.plugin,
        enabled: this.configStore.isEnabled(pluginId),
        active: record.active,
        status: this.getStatus(pluginId),
        settings: this.configStore.getAllSettings(pluginId),
        error: record.error,
      })
    }
    return out
  }

  getInstance<T = PluginInstance>(id: string): T | null {
    const record = this.records.get(id)
    if (!record || !record.active || !record.instance) {
      return null
    }
    return record.instance as unknown as T
  }

  isEnabled(id: string): boolean {
    this.requireRecord(id)
    return this.configStore.isEnabled(id)
  }

  setEnabled(id: string, enabled: boolean): Promise<void> {
    const record = this.requireRecord(id)
    this.configStore.setEnabled(id, enabled)
    this.syncToolbarState()
    this.notifyListeners()
    const effectiveEnabled = enabled && this.isPluginAvailable(id)
    return this.enqueueTransition(record, effectiveEnabled)
  }

  getSetting<T extends boolean | string = boolean | string>(
    id: string,
    key: string,
  ): T {
    this.requireRecord(id)
    return this.configStore.getSetting<T>(id, key)
  }

  setSetting(id: string, key: string, value: boolean | string): void {
    this.requireRecord(id)
    this.configStore.setSetting(id, key, value)
  }

  getStatus(id: string): PluginStatus {
    const record = this.requireRecord(id)
    if (record.error !== null) {
      return {
        level: 'error',
        text: {
          zh: `错误: ${record.error}`,
          en: `Error: ${record.error}`,
        },
      }
    }
    if (!this.configStore.isEnabled(id)) {
      return {
        level: 'ok',
        text: {
          zh: '已关闭',
          en: 'Disabled',
        },
      }
    }
    if (record.active && record.instance?.getStatus) {
      try {
        const status = record.instance.getStatus()
        if (
          !status ||
          typeof status !== 'object' ||
          (status.level !== 'ok' && status.level !== 'warn' && status.level !== 'error') ||
          !isValidLocalizedText(status.text)
        ) {
          throw new Error(
            `[PluginHost] Plugin "${id}" getStatus() must return { level: 'ok'|'warn'|'error', text: { zh, en } }`,
          )
        }
        if (status.level === 'error') {
          const zhText = status.text.zh.startsWith('错误')
            ? status.text.zh
            : `错误: ${status.text.zh}`
          const enText = status.text.en.toLowerCase().startsWith('error')
            ? status.text.en
            : `Error: ${status.text.en}`
          return {
            level: 'error',
            text: { zh: zhText, en: enText },
          }
        }
        return status
      } catch (err) {
        this.recordPluginError(record, 'getStatus', err)
        return {
          level: 'error',
          text: {
            zh: `错误: ${record.error}`,
            en: `Error: ${record.error}`,
          },
        }
      }
    }
    return {
      level: 'ok',
      text: {
        zh: '运行中',
        en: 'Active',
      },
    }
  }

  runAction(id: string, actionId: string): void {
    const record = this.requireRecord(id)
    const action = record.plugin.actions?.find((a) => a.id === actionId)
    if (!action) {
      throw new Error(`[PluginHost] Unknown action "${actionId}" on plugin "${id}"`)
    }
    if (action.kind === 'button') {
      if (!record.active || !record.ctx) {
        return
      }
      try {
        action.run(record.ctx)
      } catch (err) {
        this.recordPluginError(record, `action "${actionId}"`, err)
        this.syncToolbarState()
        this.notifyListeners()
      }
    }
  }

  async resetAllToDefaults(): Promise<void> {
    this.configStore.resetAllToDefaults()
    const tasks: Promise<void>[] = []
    for (const [pluginId, record] of this.records.entries()) {
      const targetEnabled = this.configStore.isEnabled(pluginId) && this.isPluginAvailable(pluginId)
      record.error = null
      tasks.push(this.enqueueTransition(record, targetEnabled))
      if (targetEnabled && record.active) {
        for (const spec of record.plugin.settings ?? []) {
          this.notifySettingSubscribers(record, spec.key)
        }
      }
    }
    await Promise.all(tasks)
    if (this.enforceClientDefaults) {
      this.reconcileUnclaimedClientCapabilities()
    }
    this.syncToolbarState()
    this.notifyListeners()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return
    this.destroyed = true
    this.unsubConfig()
    this.unsubSessionState()
    this.configStore.detachStorageListener()
    const tasks: Promise<void>[] = []
    for (const record of this.records.values()) {
      tasks.push(this.enqueueTransition(record, false))
    }
    await Promise.all(tasks)
    this.listeners.clear()
  }

  private enqueueTransition(
    record: InternalPluginRecord,
    targetEnabled: boolean,
  ): Promise<void> {
    const next = record.queue.then(async () => {
      if (targetEnabled && !this.destroyed) {
        await this.activateRecord(record)
      } else {
        await this.deactivateRecord(record)
      }
    })
    record.queue = next.catch(() => {
      // Errors are isolated inside activateRecord / deactivateRecord
    })
    return next
  }

  /**
   * NOT 1.13c: Per-plugin Quick Cast toggle (Issue #952). Claims are host-tracked so the
   * capability is released automatically on deactivate; the last release restores the
   * vanilla select-on-press behavior.
   */
  private createQuickCastPort(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginQuickCastPort {
    const pluginId = record.plugin.id
    const requirePort = (): PluginQuickCastPort => {
      if (!this.quickCastPort) {
        throw new Error(
          `[plugin-host] quickCast port is not wired by the composition root (plugin "${pluginId}")`,
        )
      }
      return this.quickCastPort
    }
    return {
      isEnabled: (): boolean => this.quickCastClaims.size > 0,
      setEnabled: (enabled: boolean): void => {
        if (isDisposed()) return
        requirePort()
        const release = (): void => {
          record.disposers.delete(release)
          this.quickCastClaims.delete(pluginId)
          if (this.quickCastClaims.size === 0 && this.quickCastPort) {
            this.quickCastPort.setEnabled(false)
          }
        }
        if (enabled) {
          if (this.quickCastClaims.has(pluginId)) return
          this.quickCastClaims.add(pluginId)
          record.disposers.add(release)
          this.quickCastPort!.setEnabled(true)
        } else {
          release()
        }
      },
    }
  }

  private createClaimedTogglePort(record: InternalPluginRecord, isDisposed: () => boolean, name: TogglePortName): PluginTogglePort {
    const pluginId = record.plugin.id
    const { port, claims } = this.togglePorts.get(name)!
    return {
      isEnabled: () => claims.size > 0,
      setEnabled: (enabled) => {
        if (isDisposed()) return
        const wiredPort = requireWiredPort(port, name, pluginId)
        const release = (): void => {
          record.disposers.delete(release)
          claims.delete(pluginId)
          if (claims.size === 0) wiredPort.setEnabled(false)
        }
        if (!enabled) return release()
        if (claims.has(pluginId)) return
        claims.add(pluginId)
        record.disposers.add(release)
        wiredPort.setEnabled(true)
      },
    }
  }

  private createCharacterSkinPort(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginCharacterSkinPort {
    const pluginId = record.plugin.id
    const rawPort = this.settingPorts.characterSkins ?? null
    const claim = (): PluginCharacterSkinPort => {
      const wiredPort = requireWiredPort(rawPort, 'characterSkins', pluginId)
      if (!this.characterSkinClaims.has(pluginId)) {
        this.characterSkinClaims.add(pluginId)
        const release = (): void => {
          record.disposers.delete(release)
          this.characterSkinClaims.delete(pluginId)
          if (this.characterSkinClaims.size === 0) {
            wiredPort.resetToVanilla()
          }
        }
        record.disposers.add(release)
      }
      return wiredPort
    }
    return {
      getConfig: () => rawPort?.getConfig() ?? DEFAULT_CHARACTER_SKIN_CONFIG,
      setConfig: (patch) => {
        if (isDisposed()) return
        claim().setConfig(patch)
      },
      resetToVanilla: () => {
        if (!rawPort) return
        rawPort.resetToVanilla()
      },
      getCatalog: () => rawPort?.getCatalog() ?? [],
      ensureCatalogLoaded: () => {
        if (isDisposed()) return Promise.resolve([])
        return claim().ensureCatalogLoaded()
      },
      importSkinZip: (zipBytes, opts) => claim().importSkinZip(zipBytes, opts),
      removeCustomSkin: (skinId) => claim().removeCustomSkin(skinId),
      subscribe: (fn) => {
        if (isDisposed() || !rawPort) return () => {}
        const unsub = rawPort.subscribe(() => {
          try {
            fn()
          } catch (err) {
            this.recordPluginError(record, 'characterSkins subscriber', err)
            this.syncToolbarState()
            this.notifyListeners()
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
      openManagerModal: () => {
        if (isDisposed()) return
        claim().openManagerModal()
      },
    }
  }

  private createD2rUiPort(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginD2rUiPort {
    const pluginId = record.plugin.id
    const resolveRawPort = (): PluginD2rUiPort | null =>
      this.settingPorts.d2rUi === undefined ? getGlobalD2rUiAssetsService() : this.settingPorts.d2rUi
    let releaseClaim: (() => void) | null = null
    const claim = (): PluginD2rUiPort => {
      const wiredPort = requireWiredPort(resolveRawPort(), 'd2rUi', pluginId)
      if (!this.d2rUiClaims.has(pluginId)) {
        this.d2rUiClaims.add(pluginId)
        const release = (): void => {
          record.disposers.delete(release)
          releaseClaim = null
          const wasClaimed = this.d2rUiClaims.delete(pluginId)
          if (wasClaimed && this.d2rUiClaims.size === 0) {
            wiredPort.resetToVanilla()
          }
        }
        releaseClaim = release
        record.disposers.add(release)
      }
      return wiredPort
    }
    return {
      getConfig: () => resolveRawPort()?.getConfig() ?? DEFAULT_D2R_UI_CONFIG,
      setConfig: (patch) => {
        if (isDisposed()) return
        claim().setConfig(patch)
      },
      resetToVanilla: () => {
        const rawPort = resolveRawPort()
        if (!rawPort) return
        if (releaseClaim) {
          releaseClaim()
        } else if (this.d2rUiClaims.size === 0) {
          rawPort.resetToVanilla()
        }
      },
      getCatalogStatus: () =>
        resolveRawPort()?.getCatalogStatus() ?? {
          state: 'idle',
          itemIconCount: 0,
          skillIconCount: 0,
          loadedSheets: 0,
          availableSheets: 0,
          failedAssets: 0,
        },
      ensureCatalogLoaded: () => {
        if (isDisposed()) return Promise.resolve()
        return claim().ensureCatalogLoaded()
      },
      subscribe: (fn) => {
        const rawPort = resolveRawPort()
        if (isDisposed() || !rawPort) return () => {}
        const unsub = rawPort.subscribe(() => {
          try {
            fn()
          } catch (err) {
            this.recordPluginError(record, 'd2rUi subscriber', err)
            this.syncToolbarState()
            this.notifyListeners()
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

  private createD2rVfxPort(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginD2rVfxPort {
    const pluginId = record.plugin.id
    const resolveRawPort = (): PluginD2rVfxPort | null =>
      this.settingPorts.d2rVfx === undefined
        ? getGlobalD2rVfxService()
        : this.settingPorts.d2rVfx
    let releaseClaim: (() => void) | null = null
    const claim = (): PluginD2rVfxPort => {
      const wiredPort = requireWiredPort(resolveRawPort(), 'd2rVfx', pluginId)
      if (!this.d2rVfxClaims.has(pluginId)) {
        this.d2rVfxClaims.add(pluginId)
        const release = (): void => {
          record.disposers.delete(release)
          releaseClaim = null
          const wasClaimed = this.d2rVfxClaims.delete(pluginId)
          if (wasClaimed && this.d2rVfxClaims.size === 0) {
            wiredPort.resetToVanilla()
          }
        }
        releaseClaim = release
        record.disposers.add(release)
      }
      return wiredPort
    }
    return {
      getConfig: () => resolveRawPort()?.getConfig() ?? DEFAULT_D2R_VFX_CONFIG,
      setConfig: (patch) => {
        if (isDisposed()) return
        claim().setConfig(patch)
      },
      resetToVanilla: () => {
        const rawPort = resolveRawPort()
        if (!rawPort) return
        if (releaseClaim) {
          releaseClaim()
        } else if (this.d2rVfxClaims.size === 0) {
          rawPort.resetToVanilla()
        }
      },
      getCatalogStatus: () =>
        resolveRawPort()?.getCatalogStatus() ?? {
          state: 'idle',
          loadedPacks: 0,
          availablePacks: 0,
          loadedEffects: 0,
          failedAssets: 0,
        },
      ensureCatalogLoaded: () => {
        if (isDisposed()) return Promise.resolve()
        return claim().ensureCatalogLoaded()
      },
      subscribe: (fn) => {
        const rawPort = resolveRawPort()
        if (isDisposed() || !rawPort) return () => {}
        const unsub = rawPort.subscribe(() => {
          try {
            fn()
          } catch (err) {
            this.recordPluginError(record, 'd2rVfx subscriber', err)
            this.syncToolbarState()
            this.notifyListeners()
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

  private createLocalItemDropPort(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginLocalItemDropPort {
    const pluginId = record.plugin.id
    const rawPort = this.settingPorts.localItemDrop ?? null
    return {
      isSinglePlayerInGame: () => {
        if (isDisposed()) return false
        if (rawPort) return rawPort.isSinglePlayerInGame()
        const snap = this.session.getSnapshot()
        return snap.phase === 'ingame' && snap.isSinglePlayer === true
      },
      isSinglePlayerMode: () => {
        if (isDisposed()) return false
        if (rawPort) return rawPort.isSinglePlayerMode()
        return this.isPluginAvailable(pluginId)
      },
      spawnGroundItem: (item) => {
        if (isDisposed()) {
          throw new Error(`[plugin-host] Cannot spawn ground item after plugin "${pluginId}" deactivated`)
        }
        return requireWiredPort(rawPort, 'localItemDrop', pluginId).spawnGroundItem(item)
      },
      spawnGroundItemAsync: async (item) => {
        if (isDisposed()) {
          throw new Error(`[plugin-host] Cannot spawn ground item after plugin "${pluginId}" deactivated`)
        }
        const port = requireWiredPort(rawPort, 'localItemDrop', pluginId)
        return port.spawnGroundItemAsync
          ? await port.spawnGroundItemAsync(item)
          : port.spawnGroundItem(item)
      },
      getPlayerContext: () => {
        if (rawPort) return rawPort.getPlayerContext()
        return {
          level: this.session.world.self.level || 1,
          charClass: this.session.world.self.charClass || 0,
          areaId: this.session.world.areaId || 1,
        }
      },
      subscribe: (fn) => {
        if (isDisposed()) return () => {}
        const unsubs: (() => void)[] = []
        const safeNotify = (): void => {
          if (isDisposed()) return
          try {
            fn()
          } catch (err) {
            this.recordPluginError(record, 'localItemDrop subscriber', err)
            this.syncToolbarState()
            this.notifyListeners()
          }
        }
        if (rawPort) {
          unsubs.push(rawPort.subscribe(safeNotify))
        }
        unsubs.push(this.session.onStateChange(safeNotify))
        let removed = false
        const dispose = (): void => {
          if (removed) return
          removed = true
          record.disposers.delete(dispose)
          for (const unsub of unsubs) unsub()
        }
        record.disposers.add(dispose)
        return dispose
      },
      registerModalOwner: (owner: PluginModalOverlayOwnerHandle) => {
        if (isDisposed() || !rawPort) return () => {}
        const unsub = rawPort.registerModalOwner(owner)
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
      closeOtherModals: () => {
        if (isDisposed() || !rawPort) return
        rawPort.closeOtherModals()
      },
    }
  }

  private createWiredPorts(record: InternalPluginRecord, isDisposed: () => boolean): Pick<PluginContext, TogglePortName | SettingPortName> {
    const pluginId = record.plugin.id
    const { autoCombat, townPortal, autopilot, autoPotion, autoLoot, inventoryCare, itemInfo, pathGuide } = this.settingPorts
    const wired = <K extends SettingPortName>(name: K) => requireWiredPort(this.settingPorts[name], name, pluginId)
    return {
      ...(Object.fromEntries(TOGGLE_PORT_NAMES.map((name) => [name, this.createClaimedTogglePort(record, isDisposed, name)])) as Record<TogglePortName, PluginTogglePort>),
      autoCombat: { getKey: () => autoCombat?.getKey() ?? null, setKey: (key) => wired('autoCombat').setKey(key) },
      townPortal: { getKey: () => townPortal?.getKey() ?? null, setKey: (key) => wired('townPortal').setKey(key) },
      autopilot: { getKey: () => autopilot?.getKey() ?? null, setKey: (key) => wired('autopilot').setKey(key) },
      autoPotion: { getThresholds: () => autoPotion?.getThresholds() ?? null, setThresholds: (thresholds) => wired('autoPotion').setThresholds(thresholds) },
      autoLoot: { getRules: () => autoLoot?.getRules() ?? null, setRules: (rules) => wired('autoLoot').setRules(rules) },
      inventoryCare: { getConfig: () => inventoryCare?.getConfig() ?? null, setConfig: (config) => wired('inventoryCare').setConfig(config) },
      itemInfo: { getConfig: () => itemInfo?.getConfig() ?? null, setConfig: (config) => wired('itemInfo').setConfig(config) },
      pathGuide: { getMode: () => pathGuide?.getMode() ?? null, setMode: (mode) => wired('pathGuide').setMode(mode) },
      characterSkins: this.createCharacterSkinPort(record, isDisposed),
      d2rUi: this.createD2rUiPort(record, isDisposed),
      d2rVfx: this.createD2rVfxPort(record, isDisposed),
      localItemDrop: this.createLocalItemDropPort(record, isDisposed),
    }
  }

  private createClientCapabilities(
    record: InternalPluginRecord,
    isDisposed: () => boolean,
  ): PluginClientCapabilities {
    return createClientCapabilities(this, record, isDisposed)
  }

  private reconcileUnclaimedClientCapabilities(): void {
    reconcileUnclaimedClientCapabilities(this)
  }

  private async activateRecord(record: InternalPluginRecord): Promise<void> {
    const pluginId = record.plugin.id
    await activatePluginRecord(this, record, (isDisposed): PluginContext => {
      const logger: PluginLogger = {
        info: (msg: string, ...args: unknown[]): void => {
          console.info(`[plugin:${pluginId}] ${msg}`, ...args)
        },
        warn: (msg: string, ...args: unknown[]): void => {
          console.warn(`[plugin:${pluginId}] ${msg}`, ...args)
        },
        error: (msg: string, ...args: unknown[]): void => {
          console.error(`[plugin:${pluginId}] ${msg}`, ...args)
          record.error = msg
          this.syncToolbarState()
          this.notifyListeners()
        },
      }
      return {
        pluginId,
        session: this.session,
        settings: createPluginSettingsPort(this, record, isDisposed),
        toolbar: createPluginToolbarPort(this, record, isDisposed, LIFECYCLE_VALIDATORS),
        client: this.createClientCapabilities(record, isDisposed),
        quickCast: this.createQuickCastPort(record, isDisposed),
        notify: { show: (toast) => void (isDisposed() || this.notifyPort?.show(toast)) },
        ...this.createWiredPorts(record, isDisposed),
        lang: createPluginLangPort(this, record, isDisposed),
        log: logger,
        notifyStatusChanged: (): void => {
          if (isDisposed()) return
          this.syncToolbarState()
          this.notifyListeners()
        },
      }
    })
  }

  private async deactivateRecord(record: InternalPluginRecord): Promise<void> {
    await deactivatePluginRecord(this, record)
  }

  private notifySettingSubscribers(record: InternalPluginRecord, key: string): void {
    notifyPluginSettingSubscribers(this, record, key)
  }

  /** @internal */
  recordPluginError(record: PluginRecordBase, phase: string, err: unknown): void {
    recordPluginHostError(record, phase, err)
  }

  /** @internal */
  syncToolbarState(): void {
    this.toolbar?.setPluginsButtonState({
      ready: this.ready,
      hasWarning: this.hasErrorOrCorruption(),
    })
  }

  private requireRecord(id: string): InternalPluginRecord {
    const record = this.records.get(id)
    if (!record) {
      throw new Error(`[PluginHost] Unknown plugin id "${id}"`)
    }
    return record
  }

  /** @internal */
  notifyListeners(): void {
    for (const listener of [...this.listeners]) {
      listener()
    }
  }
}
