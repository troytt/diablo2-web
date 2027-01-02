/**
 * Browser entry point for `plugins/kill-stats/index.html`.
 */

import canonicalDropDataUrl from '../../src/common/data/canonical-drop-data.json?url'
import {
  hydrateCanonicalDropData,
  isCanonicalDropDataHydrated,
  type CanonicalDropDataPayload,
} from '../../src/common/data/canonical-drop-data.ts'
import canonicalTblChiUrl from '../../src/common/data/canonical-tbl-chi.json?url'
import canonicalTblEngUrl from '../../src/common/data/canonical-tbl-eng.json?url'
import {
  hydrateCanonicalTblChi,
  hydrateCanonicalTblEng,
  isCanonicalTblLangHydrated,
} from '../../src/common/data/canonical-tbl-strings.ts'
import skillsCatalogUrl from '../../src/common/data/skills-catalog.json?url'
import {
  hydrateSkillsCatalog,
  isSkillsCatalogHydrated,
  type SkillsCatalogPayload,
} from '../../src/common/data/skills-catalog.ts'
import tooltipI18nUrl from '../../src/common/i18n/tooltip-i18n.json?url'
import {
  hydrateTooltipI18n,
  isTooltipI18nHydrated,
  type TooltipI18nPayload,
} from '../../src/common/i18n/tooltip-i18n.ts'
import monstatsDataUrl from '../../src/common/units/monstats-113c-data.json?url'
import {
  hydrateMonstats113cData,
  isMonstats113cDataHydrated,
  type MonStats113cDataPayload,
} from '../../src/common/units/monstats-113c-data.ts'
import { bootPluginPage } from '../../src/client/plugin-host/api.ts'
import { killStatsPlugin } from './index.ts'
import type { KillStatsRepository } from './kill-stats-store.ts'
import type { KillStatsViewModel } from './kill-stats-view.ts'
import { tStats } from './stats-i18n.ts'
import { KillStatsPage } from './stats-page.ts'

export interface StatsAppController {
  readonly ready: boolean
  readonly page: KillStatsPage
  readonly repository: KillStatsRepository
  refresh(): Promise<void>
  getViewModel(): KillStatsViewModel | null
  getLastExportJson(): string | null
}

declare global {
  interface Window {
    __d2StatsApp?: StatsAppController
  }
}

async function fetchKillStatsJson<T>(label: string, url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to load ${label} (${String(res.status)} ${res.statusText})`)
  }
  return (await res.json()) as T
}

async function ensureKillStatsDataLoaded(): Promise<void> {
  if (typeof fetch !== 'function') return
  const tasks: Promise<void>[] = []
  if (!isMonstats113cDataHydrated()) {
    tasks.push(
      fetchKillStatsJson<MonStats113cDataPayload>('monster stats metadata', monstatsDataUrl).then(
        hydrateMonstats113cData,
      ),
    )
  }
  if (!isCanonicalDropDataHydrated()) {
    tasks.push(
      fetchKillStatsJson<CanonicalDropDataPayload>(
        'canonical drop tables',
        canonicalDropDataUrl,
      ).then(hydrateCanonicalDropData),
    )
  }
  if (!isSkillsCatalogHydrated()) {
    tasks.push(
      fetchKillStatsJson<SkillsCatalogPayload>('skills catalog', skillsCatalogUrl).then(
        hydrateSkillsCatalog,
      ),
    )
  }
  if (!isTooltipI18nHydrated()) {
    tasks.push(
      fetchKillStatsJson<TooltipI18nPayload>(
        'tooltip localization dictionaries',
        tooltipI18nUrl,
      ).then(hydrateTooltipI18n),
    )
  }
  if (!isCanonicalTblLangHydrated('ENG')) {
    tasks.push(
      fetchKillStatsJson<Readonly<Record<string, string>>>(
        'canonical ENG TBL dictionary',
        canonicalTblEngUrl,
      ).then(hydrateCanonicalTblEng),
    )
  }
  if (!isCanonicalTblLangHydrated('CHI')) {
    tasks.push(
      fetchKillStatsJson<Readonly<Record<string, string>>>(
        'canonical CHI TBL dictionary',
        canonicalTblChiUrl,
      ).then(hydrateCanonicalTblChi),
    )
  }
  if (tasks.length > 0) {
    await Promise.all(tasks)
  }
}

export async function bootStatsApp(): Promise<void> {
  const root =
    document.getElementById('d2-stats-app') ??
    (() => {
      const el = document.createElement('div')
      el.id = 'd2-stats-app'
      document.body.appendChild(el)
      return el
    })()

  let page: KillStatsPage | null = null
  const pageContext = bootPluginPage(killStatsPlugin)

  try {
    await ensureKillStatsDataLoaded()
    page = new KillStatsPage({
      root,
      pageContext,
    })

    await page.init()

    const controller: StatsAppController = {
      ready: true,
      page,
      repository: page.repository,
      refresh: () => page!.refresh(),
      getViewModel: () => page!.getViewModel(),
      getLastExportJson: () => page!.getLastExportJson(),
    }

    window.__d2StatsApp = controller
  } catch (err) {
    console.error('[kill-stats] Failed to initialize KillStatsPage:', err)
    const detail = err instanceof Error ? err.message : String(err)
    const message = `${tStats('stats.error.idbUnavailable', pageContext.getLang())} (${detail})`
    if (page) {
      page.showError(message)
      if (typeof window !== 'undefined') {
        window.__d2StatsApp = {
          ready: false,
          page,
          repository: page.repository,
          refresh: () => page!.refresh(),
          getViewModel: () => page!.getViewModel(),
          getLastExportJson: () => page!.getLastExportJson(),
        }
      }
    } else {
      const banner = document.createElement('div')
      banner.id = 'd2-stats-error-banner'
      banner.className = 'd2-stats__banner d2-stats__banner--error'
      banner.setAttribute('role', 'alert')
      banner.textContent = message
      root.appendChild(banner)
    }
  }
}

if (typeof document !== 'undefined') {
  void bootStatsApp()
}
