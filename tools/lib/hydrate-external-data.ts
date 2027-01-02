/**
 * Synchronous Node-side hydration for all externalized static JSON tables.
 * Used by standalone Node/tsx drivers that run outside Vitest's `tests/setup-data-registry.ts`.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hydrateMissileMetas,
  isMissileMetasHydrated,
  type MissileMetaPayload,
} from '../../src/client/render/missiles-meta.ts'
import {
  hydrateSfxPackIndex113c,
  isSfxPackIndex113cHydrated,
  type SfxPackIndex113cPayload,
} from '../../src/common/audio/sfx-pack-index-113c.ts'
import {
  hydrateSounds113c,
  isSounds113cHydrated,
  type Sounds113cPayload,
} from '../../src/common/audio/sounds-113c.ts'
import {
  hydrateSpeechIndex113c,
  isSpeechIndex113cHydrated,
  type SpeechIndex113cPayload,
} from '../../src/common/audio/speech-index-113c.ts'
import {
  hydrateCanonicalDropData,
  isCanonicalDropDataHydrated,
  type CanonicalDropDataPayload,
} from '../../src/common/data/canonical-drop-data.ts'
import {
  hydrateCanonicalQuestData,
  isCanonicalQuestDataHydrated,
  type CanonicalQuestDataPayload,
} from '../../src/common/data/canonical-quest-data.ts'
import {
  hydrateCanonicalTblChi,
  hydrateCanonicalTblEng,
  hydrateCanonicalTblIsc,
  isCanonicalTblIscHydrated,
  isCanonicalTblLangHydrated,
  type CanonicalIscDescEntry,
} from '../../src/common/data/canonical-tbl-strings.ts'
import {
  hydrateOverlayMetas,
  isOverlayMetasHydrated,
  type OverlayMetaPayload,
} from '../../src/common/data/overlays-meta.ts'
import {
  hydrateSkillDescTable,
  isSkillDescTableHydrated,
  type SkillDescTablePayload,
} from '../../src/common/data/skilldesc-table.ts'
import {
  hydrateSkillsCatalog,
  isSkillsCatalogHydrated,
  type SkillsCatalogPayload,
} from '../../src/common/data/skills-catalog.ts'
import {
  hydrateTooltipI18n,
  isTooltipI18nHydrated,
  type TooltipI18nPayload,
} from '../../src/common/i18n/tooltip-i18n.ts'
import {
  hydrateBakedUiManifest,
  isBakedUiManifestHydrated,
  type BakedUiMetaPayload,
} from '../../src/common/items/baked-ui-meta.ts'
import {
  hydrateMissilesData,
  isMissilesDataHydrated,
  type MissilesDataPayload,
} from '../../src/common/skills/missiles-data.ts'
import {
  hydrateSkillAnimModes,
  isSkillAnimModesHydrated,
  type SkillAnimModesPayload,
} from '../../src/common/skills/skill-anim-modes.ts'
import {
  hydrateMonstats113cData,
  isMonstats113cDataHydrated,
  type MonStats113cDataPayload,
} from '../../src/common/units/monstats-113c-data.ts'

const libDir = dirname(fileURLToPath(import.meta.url))
const readJson = <T>(relPath: string): T =>
  JSON.parse(readFileSync(resolve(libDir, relPath), 'utf8')) as T

export function hydrateNodeExternalData(): void {
  if (!isBakedUiManifestHydrated()) {
    hydrateBakedUiManifest(readJson<BakedUiMetaPayload>('../../src/common/items/baked-ui-meta.json'))
  }
  if (!isMissileMetasHydrated()) {
    hydrateMissileMetas(readJson<MissileMetaPayload>('../../src/client/render/missiles-meta.json'))
  }
  if (!isSfxPackIndex113cHydrated()) {
    hydrateSfxPackIndex113c(
      readJson<SfxPackIndex113cPayload>('../../src/common/audio/sfx-pack-index-113c.json'),
    )
  }
  if (!isSounds113cHydrated()) {
    hydrateSounds113c(readJson<Sounds113cPayload>('../../src/common/audio/sounds-113c.json'))
  }
  if (!isSpeechIndex113cHydrated()) {
    hydrateSpeechIndex113c(
      readJson<SpeechIndex113cPayload>('../../src/common/audio/speech-index-113c.json'),
    )
  }
  if (!isCanonicalDropDataHydrated()) {
    hydrateCanonicalDropData(
      readJson<CanonicalDropDataPayload>('../../src/common/data/canonical-drop-data.json'),
    )
  }
  if (!isCanonicalQuestDataHydrated()) {
    hydrateCanonicalQuestData(
      readJson<CanonicalQuestDataPayload>('../../src/common/data/canonical-quest-data.json'),
    )
  }
  if (!isCanonicalTblLangHydrated('ENG')) {
    hydrateCanonicalTblEng(
      readJson<Readonly<Record<string, string>>>('../../src/common/data/canonical-tbl-eng.json'),
    )
  }
  if (!isCanonicalTblLangHydrated('CHI')) {
    hydrateCanonicalTblChi(
      readJson<Readonly<Record<string, string>>>('../../src/common/data/canonical-tbl-chi.json'),
    )
  }
  if (!isCanonicalTblIscHydrated()) {
    hydrateCanonicalTblIsc(
      readJson<Readonly<Record<string, CanonicalIscDescEntry>>>(
        '../../src/common/data/canonical-tbl-isc.json',
      ),
    )
  }
  if (!isMonstats113cDataHydrated()) {
    hydrateMonstats113cData(
      readJson<MonStats113cDataPayload>('../../src/common/units/monstats-113c-data.json'),
    )
  }
  if (!isOverlayMetasHydrated()) {
    hydrateOverlayMetas(readJson<OverlayMetaPayload>('../../src/common/data/overlays-meta.json'))
  }
  if (!isSkillsCatalogHydrated()) {
    hydrateSkillsCatalog(
      readJson<SkillsCatalogPayload>('../../src/common/data/skills-catalog.json'),
    )
  }
  if (!isSkillDescTableHydrated()) {
    hydrateSkillDescTable(
      readJson<SkillDescTablePayload>('../../src/common/data/skilldesc-table.json'),
    )
  }
  if (!isTooltipI18nHydrated()) {
    hydrateTooltipI18n(readJson<TooltipI18nPayload>('../../src/common/i18n/tooltip-i18n.json'))
  }
  if (!isMissilesDataHydrated()) {
    hydrateMissilesData(readJson<MissilesDataPayload>('../../src/common/skills/missiles-data.json'))
  }
  if (!isSkillAnimModesHydrated()) {
    hydrateSkillAnimModes(
      readJson<SkillAnimModesPayload>('../../src/common/skills/skill-anim-modes.json'),
    )
  }
}
