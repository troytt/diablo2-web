import { isVaTraceActive113c } from '../src/server/va-trace-113c.ts'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hydrateMissileMetas,
  type MissileMetaPayload,
} from '../src/client/render/missiles-meta.ts'
import {
  hydrateSfxPackIndex113c,
  type SfxPackIndex113cPayload,
} from '../src/common/audio/sfx-pack-index-113c.ts'
import {
  hydrateSounds113c,
  type Sounds113cPayload,
} from '../src/common/audio/sounds-113c.ts'
import {
  hydrateSpeechIndex113c,
  type SpeechIndex113cPayload,
} from '../src/common/audio/speech-index-113c.ts'
import {
  hydrateCanonicalDropData,
  type CanonicalDropDataPayload,
} from '../src/common/data/canonical-drop-data.ts'
import {
  hydrateCanonicalQuestData,
  type CanonicalQuestDataPayload,
} from '../src/common/data/canonical-quest-data.ts'
import {
  hydrateCanonicalTblChi,
  hydrateCanonicalTblEng,
  hydrateCanonicalTblIsc,
  type CanonicalIscDescEntry,
} from '../src/common/data/canonical-tbl-strings.ts'
import { getSharedMountedArchives } from '../src/common/data/data-registry.ts'
import {
  hydrateOverlayMetas,
  type OverlayMetaPayload,
} from '../src/common/data/overlays-meta.ts'
import {
  hydrateSkillDescTable,
  type SkillDescTablePayload,
} from '../src/common/data/skilldesc-table.ts'
import {
  hydrateSkillsCatalog,
  type SkillsCatalogPayload,
} from '../src/common/data/skills-catalog.ts'
import {
  hydrateTooltipI18n,
  type TooltipI18nPayload,
} from '../src/common/i18n/tooltip-i18n.ts'
import {
  hydrateBakedUiManifest,
  type BakedUiMetaPayload,
} from '../src/common/items/baked-ui-meta.ts'
import {
  hydrateMissilesData,
  type MissilesDataPayload,
} from '../src/common/skills/missiles-data.ts'
import {
  hydrateSkillAnimModes,
  type SkillAnimModesPayload,
} from '../src/common/skills/skill-anim-modes.ts'
import {
  hydrateMonstats113cData,
  type MonStats113cDataPayload,
} from '../src/common/units/monstats-113c-data.ts'
import { createNodeMpqArchiveSource, DEFAULT_NODE_MPQ_DIR } from '../src/baker/mpq-archive-source.ts'
import '../tools/lib/node-map-loader.ts'

void isVaTraceActive113c()

const setupDir = dirname(fileURLToPath(import.meta.url))
const readJson = <T>(relPath: string): T =>
  JSON.parse(readFileSync(resolve(setupDir, relPath), 'utf8')) as T

hydrateBakedUiManifest(readJson<BakedUiMetaPayload>('../src/common/items/baked-ui-meta.json'))
hydrateMissileMetas(readJson<MissileMetaPayload>('../src/client/render/missiles-meta.json'))
hydrateSfxPackIndex113c(readJson<SfxPackIndex113cPayload>('../src/common/audio/sfx-pack-index-113c.json'))
hydrateSounds113c(readJson<Sounds113cPayload>('../src/common/audio/sounds-113c.json'))
hydrateSpeechIndex113c(readJson<SpeechIndex113cPayload>('../src/common/audio/speech-index-113c.json'))
hydrateCanonicalDropData(readJson<CanonicalDropDataPayload>('../src/common/data/canonical-drop-data.json'))
hydrateCanonicalQuestData(readJson<CanonicalQuestDataPayload>('../src/common/data/canonical-quest-data.json'))
hydrateCanonicalTblEng(readJson<Readonly<Record<string, string>>>('../src/common/data/canonical-tbl-eng.json'))
hydrateCanonicalTblChi(readJson<Readonly<Record<string, string>>>('../src/common/data/canonical-tbl-chi.json'))
hydrateCanonicalTblIsc(readJson<Readonly<Record<string, CanonicalIscDescEntry>>>('../src/common/data/canonical-tbl-isc.json'))
hydrateMonstats113cData(readJson<MonStats113cDataPayload>('../src/common/units/monstats-113c-data.json'))
hydrateOverlayMetas(readJson<OverlayMetaPayload>('../src/common/data/overlays-meta.json'))
hydrateSkillsCatalog(readJson<SkillsCatalogPayload>('../src/common/data/skills-catalog.json'))
hydrateSkillDescTable(readJson<SkillDescTablePayload>('../src/common/data/skilldesc-table.json'))
hydrateTooltipI18n(readJson<TooltipI18nPayload>('../src/common/i18n/tooltip-i18n.json'))
hydrateMissilesData(readJson<MissilesDataPayload>('../src/common/skills/missiles-data.json'))
hydrateSkillAnimModes(readJson<SkillAnimModesPayload>('../src/common/skills/skill-anim-modes.json'))

if (existsSync(DEFAULT_NODE_MPQ_DIR)) {
  getSharedMountedArchives(createNodeMpqArchiveSource(DEFAULT_NODE_MPQ_DIR))
}
