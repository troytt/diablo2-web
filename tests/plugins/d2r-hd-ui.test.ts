import { describe, expect, it, vi } from 'vitest'
import { createD2rHdUiPlugin, d2rHdUiPlugin } from '../../plugins/d2r-hd-ui/index.ts'
import { BUILTIN_PLUGINS, PLUGIN_MENU_LAYOUT } from '../../plugins/index.ts'
import {
  containsCjkCharacters,
  isValidLocalizedText,
  validatePluginRegistry,
  type PluginSessionView,
} from '../../src/client/plugin-host/api.ts'
import { PluginConfigStore } from '../../src/client/plugin-host/plugin-config-store.ts'
import { PluginHost, type PluginHostToolbarPort } from '../../src/client/plugin-host/plugin-host.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { D2rUiAssetsService } from '../../src/client/ui/d2r-ui-service.ts'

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

describe('d2r-hd-ui plugin', () => {
  it('is registered as disabled by default with bilingual labels and performs zero fetches while off', async () => {
    expect(BUILTIN_PLUGINS).toContain(d2rHdUiPlugin)
    expect(d2rHdUiPlugin.defaultEnabled).toBe(false)
    expect(() => validatePluginRegistry([d2rHdUiPlugin])).not.toThrow()
    expect(isValidLocalizedText(d2rHdUiPlugin.name)).toBe(true)
    expect(isValidLocalizedText(d2rHdUiPlugin.description)).toBe(true)
    expect(containsCjkCharacters(d2rHdUiPlugin.name.en)).toBe(false)
    expect(containsCjkCharacters(d2rHdUiPlugin.description.en)).toBe(false)

    const settingKeys = (d2rHdUiPlugin.settings ?? []).map((s) => s.key)
    expect(settingKeys).toEqual([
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
    expect(PLUGIN_MENU_LAYOUT.groupOf['d2r-hd-ui']).toBe('interface')
    const plain = PLUGIN_MENU_LAYOUT.plain['d2r-hd-ui']
    expect(plain).toBeDefined()
    for (const key of settingKeys) {
      expect(isValidLocalizedText(plain?.settings?.[key])).toBe(true)
    }

    const fetchSpy = vi.fn<typeof fetch>(async () => {
      throw new Error('fetch must not be called while disabled')
    })
    const svc = new D2rUiAssetsService({ fetchImpl: fetchSpy })
    const plugin = createD2rHdUiPlugin()
    const host = new PluginHost({
      plugins: [plugin],
      configStore: new PluginConfigStore([plugin], { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rUi: svc,
      autoStart: false,
    })
    await host.start()
    expect(host.isEnabled('d2r-hd-ui')).toBe(false)
    expect(svc.isActive()).toBe(false)
    expect(svc.resolveUiSheet('ctrlPnl')).toBeNull()
    expect(svc.resolveHdItemIcon('hax', null)).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
    await host.destroy()
  })

  it('activates, loads /d2r-ui/index.json, toggles sub-flags, and cleanly resets on deactivate', async () => {
    const urls: string[] = []
    const fetchSpy = vi.fn<typeof fetch>(async (input) => {
      const u = String(input)
      urls.push(u)
      if (u.endsWith('/d2r-ui/index.json')) {
        return new Response(
          JSON.stringify({ schema: 1, version: '1.0.0', generatedAt: '2026-12-18T00:00:00Z' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })
    const svc = new D2rUiAssetsService({ fetchImpl: fetchSpy })
    const plugin = createD2rHdUiPlugin()
    const host = new PluginHost({
      plugins: [plugin],
      configStore: new PluginConfigStore([plugin], { storage: new MemoryStorage() }),
      session: makeMockSession(),
      toolbar: makeMockToolbar(),
      d2rUi: svc,
      autoStart: false,
    })
    await host.start()
    await host.setEnabled('d2r-hd-ui', true)
    await Promise.resolve()

    expect(svc.isActive()).toBe(true)
    expect(urls.some((u) => u.endsWith('/d2r-ui/index.json'))).toBe(true)
    expect(urls.some((u) => u.includes('/d2r/index.json'))).toBe(false)

    host.setSetting('d2r-hd-ui', 'hudEnabled', false)
    expect(svc.getConfig().hudEnabled).toBe(false)
    host.setSetting('d2r-hd-ui', 'automapEnabled', false)
    expect(svc.getConfig().automapEnabled).toBe(false)

    await host.setEnabled('d2r-hd-ui', false)
    expect(svc.isActive()).toBe(false)
    expect(svc.getCatalogStatus().state).toBe('idle')
    await host.destroy()
  })
})
