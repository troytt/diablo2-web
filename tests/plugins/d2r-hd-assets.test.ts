import { describe, expect, it, vi } from 'vitest'
import { d2rHdAssetsPlugin, createD2rHdAssetsPlugin } from '../../plugins/d2r-hd-assets/index.ts'
import { BUILTIN_PLUGINS, PLUGIN_MENU_LAYOUT } from '../../plugins/index.ts'
import {
  containsCjkCharacters,
  isValidLocalizedText,
  validatePluginRegistry,
  type D2WebPlugin,
  type PluginD2rVfxPort,
  type PluginSessionView,
} from '../../src/client/plugin-host/api.ts'
import { PluginConfigStore } from '../../src/client/plugin-host/plugin-config-store.ts'
import { PluginHost, type PluginHostToolbarPort } from '../../src/client/plugin-host/plugin-host.ts'
import {
  D2rVfxService,
  getGlobalD2rVfxService,
} from '../../src/client/render/d2r-vfx/d2r-vfx-service.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import {
  DEFAULT_D2R_VFX_CONFIG,
  type D2rVfxCatalogLoadStatus,
  type D2rVfxRuntimeConfig,
} from '../../src/common/d2r-vfx/vfx-manifest.ts'

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

function makeMockToolbar(): PluginHostToolbarPort {
  return {
    setPluginsButtonState() {},
    addContribution: () => () => {},
  }
}

function makeMockSession(): PluginSessionView {
  return new OnlineSession()
}

function makeSampleVfxCatalogJson(): Record<string, unknown> {
  return {
    schema: 2,
    version: '2.0.0',
    generatedAt: '2026-01-01T00:00:00Z',
    packs: { sor: 'packs/sor.json' },
    missiles: {},
    overlays: {},
  }
}

describe('d2r-hd-assets plugin shell & isolated PluginD2rVfxPort', () => {
  it('registers in BUILTIN_PLUGINS & PLUGIN_MENU_LAYOUT with defaultEnabled: false and valid bilingual labels', () => {
    expect(d2rHdAssetsPlugin.id).toBe('d2r-hd-assets')
    expect(d2rHdAssetsPlugin.defaultEnabled).toBe(false)
    expect(BUILTIN_PLUGINS).toContain(d2rHdAssetsPlugin)
    expect(() => validatePluginRegistry([d2rHdAssetsPlugin])).not.toThrow()

    expect(isValidLocalizedText(d2rHdAssetsPlugin.name)).toBe(true)
    expect(isValidLocalizedText(d2rHdAssetsPlugin.description)).toBe(true)
    expect(containsCjkCharacters(d2rHdAssetsPlugin.name.en)).toBe(false)
    expect(containsCjkCharacters(d2rHdAssetsPlugin.description.en)).toBe(false)

    const settingKeys = (d2rHdAssetsPlugin.settings ?? []).map((s) => s.key)
    expect(settingKeys).toEqual([
      'skillVfxEnabled',
      'vfxBloomEnabled',
      'vfxLightsEnabled',
      'qualityPreset',
    ])

    expect(PLUGIN_MENU_LAYOUT.groupOf['d2r-hd-assets']).toBe('interface')
    const plain = PLUGIN_MENU_LAYOUT.plain['d2r-hd-assets']
    expect(plain).toBeDefined()
    expect(isValidLocalizedText(plain?.name)).toBe(true)
    expect(isValidLocalizedText(plain?.description)).toBe(true)
    for (const key of settingKeys) {
      expect(isValidLocalizedText(plain?.settings?.[key])).toBe(true)
    }
  })

  it('performs zero fetches while disabled by default', async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      throw new Error('fetch must not be called while disabled')
    })
    const vfxService = new D2rVfxService({ fetchImpl: fetchSpy })
    const plugin = createD2rHdAssetsPlugin()

    const host = new PluginHost({
      plugins: [plugin],
      configStore: new PluginConfigStore([plugin], { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rVfx: vfxService,
      autoStart: false,
    })

    await host.start()
    expect(host.isEnabled('d2r-hd-assets')).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(vfxService.getConfig()).toEqual(DEFAULT_D2R_VFX_CONFIG)

    await host.destroy()
  })

  it('bridges settings to d2rVfx and supports live toggles', async () => {
    const vfxFetch = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify(makeSampleVfxCatalogJson()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const vfxService = new D2rVfxService({ fetchImpl: vfxFetch })
    const plugin = createD2rHdAssetsPlugin()

    const host = new PluginHost({
      plugins: [plugin],
      configStore: new PluginConfigStore([plugin], { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rVfx: vfxService,
      autoStart: false,
    })

    await host.start()
    await host.setEnabled('d2r-hd-assets', true)
    await Promise.resolve()

    expect(vfxFetch).toHaveBeenCalledTimes(1)
    expect(vfxService.getConfig()).toEqual({
      enabled: true,
      qualityPreset: 'auto',
      bloomEnabled: true,
      lightsEnabled: true,
    })

    host.setSetting('d2r-hd-assets', 'skillVfxEnabled', false)
    expect(vfxService.getConfig().enabled).toBe(false)

    host.setSetting('d2r-hd-assets', 'vfxBloomEnabled', false)
    host.setSetting('d2r-hd-assets', 'vfxLightsEnabled', false)
    host.setSetting('d2r-hd-assets', 'qualityPreset', '2x')
    expect(vfxService.getConfig().bloomEnabled).toBe(false)
    expect(vfxService.getConfig().lightsEnabled).toBe(false)
    expect(vfxService.getConfig().qualityPreset).toBe('2x')

    await host.destroy()
  })

  it('reports loading, ready, and warn statuses for d2rVfx and unsubscribes cleanly', async () => {
    let vCfg: D2rVfxRuntimeConfig = DEFAULT_D2R_VFX_CONFIG
    let vStatus: D2rVfxCatalogLoadStatus = {
      state: 'idle',
      loadedPacks: 0,
      availablePacks: 0,
      loadedEffects: 0,
      failedAssets: 0,
    }
    const vListeners = new Set<() => void>()
    const vReset = vi.fn(() => {
      vCfg = DEFAULT_D2R_VFX_CONFIG
    })
    const mockVfx: PluginD2rVfxPort = {
      getConfig: () => vCfg,
      setConfig: (patch) => {
        vCfg = { ...vCfg, ...patch }
      },
      resetToVanilla: vReset,
      getCatalogStatus: () => vStatus,
      ensureCatalogLoaded: vi.fn(async () => {
        vStatus = { ...vStatus, state: 'loading' }
        for (const fn of [...vListeners]) fn()
      }),
      subscribe: (fn) => {
        vListeners.add(fn)
        return () => {
          vListeners.delete(fn)
        }
      },
    }

    const plugin = createD2rHdAssetsPlugin()
    const host = new PluginHost({
      plugins: [plugin],
      configStore: new PluginConfigStore([plugin], { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rVfx: mockVfx,
      autoStart: false,
    })

    await host.start()
    await host.setEnabled('d2r-hd-assets', true)
    expect(host.getStatus('d2r-hd-assets').level).toBe('ok')

    vStatus = {
      state: 'ready',
      loadedPacks: 3,
      availablePacks: 13,
      loadedEffects: 150,
      failedAssets: 0,
    }
    for (const fn of [...vListeners]) fn()

    const ready = host.getStatus('d2r-hd-assets')
    expect(ready.level).toBe('ok')
    expect(ready.text.en).toContain('3/13')

    vStatus = { ...vStatus, state: 'error', error: 'HTTP 404', failedAssets: 1 }
    for (const fn of [...vListeners]) fn()
    expect(host.getStatus('d2r-hd-assets').level).toBe('warn')

    await host.setEnabled('d2r-hd-assets', false)
    expect(vReset).toHaveBeenCalledTimes(1)
    expect(vListeners.size).toBe(0)

    await host.destroy()
  })

  it('tracks PluginHost d2rVfx claims and resets only when last holder deactivates', async () => {
    const vReset = vi.fn()
    let vCfg: D2rVfxRuntimeConfig = DEFAULT_D2R_VFX_CONFIG

    const mockVfx: PluginD2rVfxPort = {
      getConfig: () => vCfg,
      setConfig: (patch) => {
        vCfg = { ...vCfg, ...patch }
      },
      resetToVanilla: () => {
        vCfg = DEFAULT_D2R_VFX_CONFIG
        vReset()
      },
      getCatalogStatus: () => ({
        state: 'idle',
        loadedPacks: 0,
        availablePacks: 0,
        loadedEffects: 0,
        failedAssets: 0,
      }),
      ensureCatalogLoaded: async () => {},
      subscribe: () => () => {},
    }

    const vfxOne: D2WebPlugin = {
      id: 'd2r-vfx-claim-a',
      name: { zh: '特效A', en: 'VFX A' },
      description: { zh: '特效A', en: 'VFX A' },
      defaultEnabled: false,
      activate(ctx) {
        ctx.d2rVfx.setConfig({ enabled: true })
        return { deactivate() {} }
      },
    }
    const vfxTwo: D2WebPlugin = {
      id: 'd2r-vfx-claim-b',
      name: { zh: '特效B', en: 'VFX B' },
      description: { zh: '特效B', en: 'VFX B' },
      defaultEnabled: false,
      activate(ctx) {
        ctx.d2rVfx.setConfig({ enabled: true, bloomEnabled: false })
        return { deactivate() {} }
      },
    }

    const plugins = [vfxOne, vfxTwo]
    const host = new PluginHost({
      plugins,
      configStore: new PluginConfigStore(plugins, { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rVfx: mockVfx,
      autoStart: false,
    })

    await host.start()
    await host.setEnabled('d2r-vfx-claim-a', true)
    await host.setEnabled('d2r-vfx-claim-b', true)
    expect(vCfg.enabled).toBe(true)

    await host.setEnabled('d2r-vfx-claim-a', false)
    expect(vReset).toHaveBeenCalledTimes(0)
    expect(vCfg.enabled).toBe(true)

    await host.setEnabled('d2r-vfx-claim-b', false)
    expect(vReset).toHaveBeenCalledTimes(1)
    expect(vCfg.enabled).toBe(false)

    await host.destroy()
  })

  it('defaults PluginHostOptions.d2rVfx to wrapping the global singleton when omitted', async () => {
    const globalVfx = getGlobalD2rVfxService()
    const vSpy = vi.spyOn(globalVfx, 'setConfig')

    const claimer: D2WebPlugin = {
      id: 'd2r-global-test',
      name: { zh: '全局', en: 'Global Test' },
      description: { zh: '全局', en: 'Global Test' },
      defaultEnabled: false,
      activate(ctx) {
        ctx.d2rVfx.setConfig({ enabled: true, bloomEnabled: false })
        return { deactivate() {} }
      },
    }

    try {
      const host = new PluginHost({
        plugins: [claimer],
        configStore: new PluginConfigStore([claimer], { storage: new MemoryStorage() }),
        session: makeMockSession(),
        toolbar: makeMockToolbar(),
        autoStart: false,
      })

      await host.start()
      await host.setEnabled('d2r-global-test', true)
      expect(vSpy).toHaveBeenCalledWith({ enabled: true, bloomEnabled: false })

      await host.setEnabled('d2r-global-test', false)
      expect(globalVfx.getConfig().enabled).toBe(false)

      await host.destroy()
    } finally {
      globalVfx.resetToVanilla()
      vSpy.mockRestore()
    }
  })
})
