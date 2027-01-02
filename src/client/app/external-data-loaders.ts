/**
 * Browser loaders for externalized static data JSON assets.
 * Each loader deduplicates concurrent calls, resets its slot on failure so callers
 * can retry, and populates the corresponding pure-TS backing holder in-place.
 */

import sfxPackIndexUrl from '../../common/audio/sfx-pack-index-113c.json?url'
import {
  hydrateSfxPackIndex113c,
  isSfxPackIndex113cHydrated,
  type SfxPackIndex113cPayload,
} from '../../common/audio/sfx-pack-index-113c.ts'
import sounds113cUrl from '../../common/audio/sounds-113c.json?url'
import {
  hydrateSounds113c,
  isSounds113cHydrated,
  type Sounds113cPayload,
} from '../../common/audio/sounds-113c.ts'
import speechIndexUrl from '../../common/audio/speech-index-113c.json?url'
import {
  hydrateSpeechIndex113c,
  isSpeechIndex113cHydrated,
  type SpeechIndex113cPayload,
} from '../../common/audio/speech-index-113c.ts'
import canonicalDropDataUrl from '../../common/data/canonical-drop-data.json?url'
import {
  hydrateCanonicalDropData,
  isCanonicalDropDataHydrated,
  type CanonicalDropDataPayload,
} from '../../common/data/canonical-drop-data.ts'
import canonicalQuestDataUrl from '../../common/data/canonical-quest-data.json?url'
import {
  hydrateCanonicalQuestData,
  isCanonicalQuestDataHydrated,
  type CanonicalQuestDataPayload,
} from '../../common/data/canonical-quest-data.ts'
import canonicalTblChiUrl from '../../common/data/canonical-tbl-chi.json?url'
import canonicalTblEngUrl from '../../common/data/canonical-tbl-eng.json?url'
import canonicalTblIscUrl from '../../common/data/canonical-tbl-isc.json?url'
import {
  hydrateCanonicalTblChi,
  hydrateCanonicalTblEng,
  hydrateCanonicalTblIsc,
  isCanonicalTblIscHydrated,
  isCanonicalTblLangHydrated,
  type CanonicalIscDescEntry,
} from '../../common/data/canonical-tbl-strings.ts'
import overlaysMetaUrl from '../../common/data/overlays-meta.json?url'
import {
  hydrateOverlayMetas,
  isOverlayMetasHydrated,
  type OverlayMetaPayload,
} from '../../common/data/overlays-meta.ts'
import skillDescTableUrl from '../../common/data/skilldesc-table.json?url'
import {
  hydrateSkillDescTable,
  isSkillDescTableHydrated,
  type SkillDescTablePayload,
} from '../../common/data/skilldesc-table.ts'
import skillsCatalogUrl from '../../common/data/skills-catalog.json?url'
import {
  hydrateSkillsCatalog,
  isSkillsCatalogHydrated,
  type SkillsCatalogPayload,
} from '../../common/data/skills-catalog.ts'
import tooltipI18nUrl from '../../common/i18n/tooltip-i18n.json?url'
import {
  hydrateTooltipI18n,
  isTooltipI18nHydrated,
  type TooltipI18nPayload,
} from '../../common/i18n/tooltip-i18n.ts'
import missilesDataUrl from '../../common/skills/missiles-data.json?url'
import {
  hydrateMissilesData,
  isMissilesDataHydrated,
  type MissilesDataPayload,
} from '../../common/skills/missiles-data.ts'
import skillAnimModesUrl from '../../common/skills/skill-anim-modes.json?url'
import {
  hydrateSkillAnimModes,
  isSkillAnimModesHydrated,
  type SkillAnimModesPayload,
} from '../../common/skills/skill-anim-modes.ts'
import monstatsDataUrl from '../../common/units/monstats-113c-data.json?url'
import {
  hydrateMonstats113cData,
  isMonstats113cDataHydrated,
  type MonStats113cDataPayload,
} from '../../common/units/monstats-113c-data.ts'
import missilesMetaUrl from '../render/missiles-meta.json?url'
import {
  hydrateMissileMetas,
  isMissileMetasHydrated,
  type MissileMetaPayload,
} from '../render/missiles-meta.ts'

function createJsonLoader<T>(
  label: string,
  url: string,
  isHydrated: () => boolean,
  hydrate: (payload: T) => void,
): () => Promise<void> {
  let inflight: Promise<void> | null = null
  return (): Promise<void> => {
    if (isHydrated()) return Promise.resolve()
    if (inflight !== null) return inflight
    inflight = (async (): Promise<void> => {
      const res = await fetch(url)
      if (!res.ok) {
        throw new Error(`Failed to load ${label} (${String(res.status)} ${res.statusText})`)
      }
      const payload = (await res.json()) as T
      hydrate(payload)
    })().catch((err: unknown) => {
      inflight = null
      throw err
    })
    return inflight
  }
}

export const ensureMissileMetasLoaded = createJsonLoader<MissileMetaPayload>(
  'missile metadata',
  missilesMetaUrl,
  isMissileMetasHydrated,
  hydrateMissileMetas,
)

export const ensureSpeechIndex113cLoaded = createJsonLoader<SpeechIndex113cPayload>(
  'speech index metadata',
  speechIndexUrl,
  isSpeechIndex113cHydrated,
  hydrateSpeechIndex113c,
)

export const ensureSounds113cLoaded = createJsonLoader<Sounds113cPayload>(
  'sounds table',
  sounds113cUrl,
  isSounds113cHydrated,
  hydrateSounds113c,
)

export const ensureSfxPackIndex113cLoaded = createJsonLoader<SfxPackIndex113cPayload>(
  'SFX pack index',
  sfxPackIndexUrl,
  isSfxPackIndex113cHydrated,
  hydrateSfxPackIndex113c,
)

export async function ensureAudioExternalDataLoaded(): Promise<void> {
  await Promise.all([ensureSounds113cLoaded(), ensureSfxPackIndex113cLoaded()])
}

export const ensureCanonicalDropDataLoaded = createJsonLoader<CanonicalDropDataPayload>(
  'canonical drop tables',
  canonicalDropDataUrl,
  isCanonicalDropDataHydrated,
  hydrateCanonicalDropData,
)

export const ensureCanonicalQuestDataLoaded = createJsonLoader<CanonicalQuestDataPayload>(
  'canonical quest data',
  canonicalQuestDataUrl,
  isCanonicalQuestDataHydrated,
  hydrateCanonicalQuestData,
)

const ensureCanonicalTblEngLoaded = createJsonLoader<Readonly<Record<string, string>>>(
  'canonical ENG TBL dictionary',
  canonicalTblEngUrl,
  () => isCanonicalTblLangHydrated('ENG'),
  hydrateCanonicalTblEng,
)

const ensureCanonicalTblChiLoaded = createJsonLoader<Readonly<Record<string, string>>>(
  'canonical CHI TBL dictionary',
  canonicalTblChiUrl,
  () => isCanonicalTblLangHydrated('CHI'),
  hydrateCanonicalTblChi,
)

export function ensureCanonicalTblLoaded(lang: 'ENG' | 'CHI'): Promise<void> {
  return lang === 'ENG' ? ensureCanonicalTblEngLoaded() : ensureCanonicalTblChiLoaded()
}

export const ensureCanonicalTblIscLoaded = createJsonLoader<
  Readonly<Record<string, CanonicalIscDescEntry>>
>(
  'canonical ISC descriptor table',
  canonicalTblIscUrl,
  isCanonicalTblIscHydrated,
  hydrateCanonicalTblIsc,
)

export const ensureMonstats113cDataLoaded = createJsonLoader<MonStats113cDataPayload>(
  'monster stats metadata',
  monstatsDataUrl,
  isMonstats113cDataHydrated,
  hydrateMonstats113cData,
)

export const ensureOverlayMetasLoaded = createJsonLoader<OverlayMetaPayload>(
  'overlay metadata',
  overlaysMetaUrl,
  isOverlayMetasHydrated,
  hydrateOverlayMetas,
)

export const ensureSkillsCatalogLoaded = createJsonLoader<SkillsCatalogPayload>(
  'skills catalog',
  skillsCatalogUrl,
  isSkillsCatalogHydrated,
  hydrateSkillsCatalog,
)

export const ensureSkillDescTableLoaded = createJsonLoader<SkillDescTablePayload>(
  'skill description table',
  skillDescTableUrl,
  isSkillDescTableHydrated,
  hydrateSkillDescTable,
)

export const ensureTooltipI18nLoaded = createJsonLoader<TooltipI18nPayload>(
  'tooltip localization dictionaries',
  tooltipI18nUrl,
  isTooltipI18nHydrated,
  hydrateTooltipI18n,
)

export const ensureMissilesDataLoaded = createJsonLoader<MissilesDataPayload>(
  'canonical missiles table',
  missilesDataUrl,
  isMissilesDataHydrated,
  hydrateMissilesData,
)

export const ensureSkillAnimModesLoaded = createJsonLoader<SkillAnimModesPayload>(
  'skill animation modes table',
  skillAnimModesUrl,
  isSkillAnimModesHydrated,
  hydrateSkillAnimModes,
)

export async function ensureAllInGameExternalDataLoaded(activeLang: 'ENG' | 'CHI'): Promise<void> {
  const otherLang: 'ENG' | 'CHI' = activeLang === 'ENG' ? 'CHI' : 'ENG'
  await Promise.all([
    ensureMissileMetasLoaded(),
    ensureSpeechIndex113cLoaded(),
    ensureSounds113cLoaded(),
    ensureSfxPackIndex113cLoaded(),
    ensureCanonicalDropDataLoaded(),
    ensureCanonicalQuestDataLoaded(),
    ensureCanonicalTblLoaded(activeLang),
    ensureCanonicalTblLoaded(otherLang),
    ensureCanonicalTblIscLoaded(),
    ensureMonstats113cDataLoaded(),
    ensureOverlayMetasLoaded(),
    ensureSkillsCatalogLoaded(),
    ensureSkillDescTableLoaded(),
    ensureTooltipI18nLoaded(),
    ensureMissilesDataLoaded(),
    ensureSkillAnimModesLoaded(),
  ])
}
