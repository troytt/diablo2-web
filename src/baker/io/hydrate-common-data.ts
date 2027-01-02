/**
 * Synchronous Node-side hydration for all externalized `src/common/**` static JSON tables.
 * Used by offline baker scripts (`src/baker/**`) which are isolated from `tools/` and `src/client/`.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hydrateSfxPackIndex113c,
  isSfxPackIndex113cHydrated,
  type SfxPackIndex113cPayload,
} from '../../common/audio/sfx-pack-index-113c.ts'
import {
  hydrateSounds113c,
  isSounds113cHydrated,
  type Sounds113cPayload,
} from '../../common/audio/sounds-113c.ts'
import {
  hydrateSpeechIndex113c,
  isSpeechIndex113cHydrated,
  type SpeechIndex113cPayload,
} from '../../common/audio/speech-index-113c.ts'
import {
  hydrateCanonicalDropData,
  isCanonicalDropDataHydrated,
  type CanonicalDropDataPayload,
} from '../../common/data/canonical-drop-data.ts'
import {
  hydrateCanonicalQuestData,
  isCanonicalQuestDataHydrated,
  type CanonicalQuestDataPayload,
} from '../../common/data/canonical-quest-data.ts'
import {
  hydrateCanonicalTblChi,
  hydrateCanonicalTblEng,
  hydrateCanonicalTblIsc,
  isCanonicalTblIscHydrated,
  isCanonicalTblLangHydrated,
  type CanonicalIscDescEntry,
} from '../../common/data/canonical-tbl-strings.ts'
import {
  hydrateOverlayMetas,
  isOverlayMetasHydrated,
  type OverlayMetaPayload,
} from '../../common/data/overlays-meta.ts'
import {
  hydrateSkillDescTable,
  isSkillDescTableHydrated,
  type SkillDescTablePayload,
} from '../../common/data/skilldesc-table.ts'
import {
  hydrateSkillsCatalog,
  isSkillsCatalogHydrated,
  type SkillsCatalogPayload,
} from '../../common/data/skills-catalog.ts'
import {
  hydrateTooltipI18n,
  isTooltipI18nHydrated,
  type TooltipI18nPayload,
} from '../../common/i18n/tooltip-i18n.ts'
import {
  hydrateBakedUiManifest,
  isBakedUiManifestHydrated,
  type BakedUiMetaPayload,
} from '../../common/items/baked-ui-meta.ts'
import {
  hydrateMissilesData,
  isMissilesDataHydrated,
  type MissilesDataPayload,
} from '../../common/skills/missiles-data.ts'
import {
  hydrateSkillAnimModes,
  isSkillAnimModesHydrated,
  type SkillAnimModesPayload,
} from '../../common/skills/skill-anim-modes.ts'
import {
  hydrateMonstats113cData,
  isMonstats113cDataHydrated,
  type MonStats113cDataPayload,
} from '../../common/units/monstats-113c-data.ts'

const ioDir = dirname(fileURLToPath(import.meta.url))
const readJson = <T>(relPath: string): T =>
  JSON.parse(readFileSync(resolve(ioDir, relPath), 'utf8')) as T

export function ensureBakerCommonDataHydrated(): void {
  if (!isBakedUiManifestHydrated()) {
    hydrateBakedUiManifest(readJson<BakedUiMetaPayload>('../../common/items/baked-ui-meta.json'))
  }
  if (!isSfxPackIndex113cHydrated()) {
    hydrateSfxPackIndex113c(
      readJson<SfxPackIndex113cPayload>('../../common/audio/sfx-pack-index-113c.json'),
    )
  }
  if (!isSounds113cHydrated()) {
    hydrateSounds113c(readJson<Sounds113cPayload>('../../common/audio/sounds-113c.json'))
  }
  if (!isSpeechIndex113cHydrated()) {
    hydrateSpeechIndex113c(
      readJson<SpeechIndex113cPayload>('../../common/audio/speech-index-113c.json'),
    )
  }
  if (!isCanonicalDropDataHydrated()) {
    hydrateCanonicalDropData(
      readJson<CanonicalDropDataPayload>('../../common/data/canonical-drop-data.json'),
    )
  }
  if (!isCanonicalQuestDataHydrated()) {
    hydrateCanonicalQuestData(
      readJson<CanonicalQuestDataPayload>('../../common/data/canonical-quest-data.json'),
    )
  }
  if (!isCanonicalTblLangHydrated('ENG')) {
    hydrateCanonicalTblEng(
      readJson<Readonly<Record<string, string>>>('../../common/data/canonical-tbl-eng.json'),
    )
  }
  if (!isCanonicalTblLangHydrated('CHI')) {
    hydrateCanonicalTblChi(
      readJson<Readonly<Record<string, string>>>('../../common/data/canonical-tbl-chi.json'),
    )
  }
  if (!isCanonicalTblIscHydrated()) {
    hydrateCanonicalTblIsc(
      readJson<Readonly<Record<string, CanonicalIscDescEntry>>>(
        '../../common/data/canonical-tbl-isc.json',
      ),
    )
  }
  if (!isMonstats113cDataHydrated()) {
    hydrateMonstats113cData(
      readJson<MonStats113cDataPayload>('../../common/units/monstats-113c-data.json'),
    )
  }
  if (!isOverlayMetasHydrated()) {
    hydrateOverlayMetas(readJson<OverlayMetaPayload>('../../common/data/overlays-meta.json'))
  }
  if (!isSkillsCatalogHydrated()) {
    hydrateSkillsCatalog(
      readJson<SkillsCatalogPayload>('../../common/data/skills-catalog.json'),
    )
  }
  if (!isSkillDescTableHydrated()) {
    hydrateSkillDescTable(
      readJson<SkillDescTablePayload>('../../common/data/skilldesc-table.json'),
    )
  }
  if (!isTooltipI18nHydrated()) {
    hydrateTooltipI18n(readJson<TooltipI18nPayload>('../../common/i18n/tooltip-i18n.json'))
  }
  if (!isMissilesDataHydrated()) {
    hydrateMissilesData(readJson<MissilesDataPayload>('../../common/skills/missiles-data.json'))
  }
  if (!isSkillAnimModesHydrated()) {
    hydrateSkillAnimModes(
      readJson<SkillAnimModesPayload>('../../common/skills/skill-anim-modes.json'),
    )
  }
}
