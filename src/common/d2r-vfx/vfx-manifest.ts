/**
 * D2R HD Skill & Spell VFX Pack Contracts & Fail-Fast Manifest Validators (Schema v2)
 * (`src/common/d2r-vfx/vfx-manifest.ts`).
 *
 * Strictly decoupled from `d2r-ui` (zero cross-imports).
 * Pure deterministic module (zero DOM globals, zero `node:*` imports, zero wall-clock/RNG).
 */

import {
  asPlainObject,
  requireFiniteNumber,
  requireNonEmptyString,
  requirePositiveInt,
  requireRelativeFile,
} from '../ui/d2r-path-utils.ts'

export const D2R_VFX_DEFAULT_BASE_URL = '/d2r-vfx'

export type D2rVfxQualityPreset = 'auto' | '1x' | '2x'

export interface D2rVfxRuntimeConfig {
  readonly enabled: boolean
  readonly qualityPreset: D2rVfxQualityPreset
  readonly bloomEnabled: boolean
  readonly lightsEnabled: boolean
  readonly assetBaseUrl?: string | undefined
}

export const DEFAULT_D2R_VFX_CONFIG: D2rVfxRuntimeConfig = Object.freeze({
  enabled: false,
  qualityPreset: 'auto',
  bloomEnabled: true,
  lightsEnabled: true,
})

export interface D2rVfxCatalogLoadStatus {
  readonly state: 'idle' | 'loading' | 'ready' | 'error'
  readonly error?: string | undefined
  readonly loadedPacks: number
  readonly availablePacks: number
  readonly loadedEffects: number
  readonly failedAssets: number
}

export type D2rVfxTextureColorSpace = 'srgb' | 'linear'

export interface D2rVfxTextureMeta {
  readonly file: string
  readonly width: number
  readonly height: number
  readonly colorSpace: D2rVfxTextureColorSpace
  readonly isGradient?: boolean | undefined
  readonly clamp?: boolean | undefined
  readonly subDiv?: readonly [number, number] | undefined
}

export interface D2rVfxMeshMeta {
  readonly file: string
  readonly vertexCount: number
  readonly indexCount: number
  readonly hasVertexColor?: boolean | undefined
}

export interface D2rVfxTransform3D {
  readonly position: readonly [number, number, number]
  readonly orientation: readonly [number, number, number, number]
  readonly scale: readonly [number, number, number]
}

export interface D2rVfxUnitPartFilter {
  readonly part: string
  readonly variant: string
}

export interface D2rVfxEntityBinding {
  readonly effectId: string
  readonly hardKillOnDestroy: boolean
  readonly transform: D2rVfxTransform3D
  readonly inheritOnlyPosition?: boolean | undefined
  /**
   * D2R `UnitSourceSkillFilterComponent.sourceSkill` (lower-cased Skills.txt `skill` name). `undefined` = the
   * entity is unfiltered and always spawns; `''` = default variant, used only when no other filtered entity
   * (nor `suppressedSkills`) names the unit's source skill.
   */
  readonly sourceSkill?: string | undefined
  /**
   * Optional D2R `UnitPartComponent` filter (`part` + `variant`, lower-cased) for monsters whose elemental
   * VFX depends on composite part variants (e.g. `necromage` `special4`/`special5`, `doomknight2`/`3` `special3`/`special4`).
   */
  readonly unitPart?: D2rVfxUnitPartFilter | undefined
  /** Optional timeline start delay in seconds (`>= 0`) for staged death/skill timeline events. */
  readonly delaySec?: number | undefined
  /** Optional timeline duration in seconds (`>= 0`) used to stop detached timeline emitters cleanly. */
  readonly durationSec?: number | undefined
}

/**
 * Select which entity bindings of `entry` apply to a unit created by `sourceSkill` (lower-cased Skills.txt
 * `skill` name, or `undefined` when unknown), mirroring D2R's `UnitSourceSkillFilterComponent`.
 */
export function isD2rVfxBindingActive(
  entry: D2rVfxCatalogEntry,
  binding: D2rVfxEntityBinding,
  sourceSkill: string | undefined,
): boolean {
  if (binding.sourceSkill === undefined) return true
  const skill = sourceSkill ?? ''
  let hasSpecific = false
  if (skill !== '') {
    if (entry.suppressedSkills !== undefined && entry.suppressedSkills.includes(skill)) {
      hasSpecific = true
    } else {
      for (let i = 0; i < entry.entities.length; i += 1) {
        if (entry.entities[i]!.sourceSkill === skill) {
          hasSpecific = true
          break
        }
      }
    }
  }
  return hasSpecific ? binding.sourceSkill === skill : binding.sourceSkill === ''
}

/**
 * Maps a normalized 1.13c missile key, overlay token, monster `hcIdx`, player state, or timeline mode
 * to one or more D2R PopcornFX effect attachments (`UnitDefinition`), or `hideVanillaOnly: true` when
 * D2R explicitly maps the entry to `null` (e.g., `blizzardcenter -> null`).
 */
export interface D2rVfxCatalogEntry {
  readonly pack: string
  readonly hideVanillaOnly?: boolean | undefined
  /** True when the classic 2D sprite should remain visible underneath the D2R particle trail (e.g. elemental arrows). */
  readonly keepVanillaSprite?: boolean | undefined
  readonly rotationOverride?: readonly [number, number, number, number] | undefined
  readonly doNotInheritRotation?: boolean | undefined
  readonly entities: readonly D2rVfxEntityBinding[]
  /** Source skills (lower-cased) for which D2R binds an explicitly empty effect: nothing spawns for them. */
  readonly suppressedSkills?: readonly string[] | undefined
}

export interface D2rVfxCatalogManifest {
  readonly schema: 2
  readonly version: string
  readonly generatedAt: string
  readonly packs: Readonly<Record<string, string>>
  readonly missiles: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly overlays: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly monsters?: Readonly<Record<string, D2rVfxCatalogEntry>> | undefined
  /** Monster timeline VFX keyed by `String(hcIdx)` -> uppercase 1.13c mode token (`DT`, `SC`, `S1`..`S4`, etc.). */
  readonly monsterTimelines?: Readonly<Record<string, Readonly<Record<string, D2rVfxCatalogEntry>>>> | undefined
  /** Player state-attached VFX keyed by `String(stateId)` (e.g. `'101'` Holy Shield). */
  readonly playerStates?: Readonly<Record<string, D2rVfxCatalogEntry>> | undefined
  /** Player timeline VFX keyed by class token (`ama`..`sor`) -> uppercase 1.13c mode token (`S2`, `DT`, etc.). */
  readonly playerTimelines?: Readonly<Record<string, Readonly<Record<string, D2rVfxCatalogEntry>>>> | undefined
}

export interface D2rVfxPackManifest {
  readonly schema: 2
  readonly group: string
  readonly pvfxFile: string
  readonly effectIds: readonly string[]
  readonly textures: Readonly<Record<string, D2rVfxTextureMeta>>
  readonly meshes: Readonly<Record<string, D2rVfxMeshMeta>>
}

const VALID_PLAYER_TIMELINE_CLASSES = new Set(['ama', 'ass', 'bar', 'dru', 'nec', 'pal', 'sor'])
const TIMELINE_MODE_TOKEN_RE = /^[A-Z0-9]{2,4}$/
const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const ALLOWED_CATALOG_KEYS = new Set([
  'schema',
  'version',
  'generatedAt',
  'packs',
  'missiles',
  'overlays',
  'monsters',
  'monsterTimelines',
  'playerStates',
  'playerTimelines',
])

const MAX_NORMALIZE_KEY_CACHE = 2048
const NORMALIZE_KEY_CACHE = new Map<string, string>()

export function normalizeD2rVfxKey(key: string): string {
  const cached = NORMALIZE_KEY_CACHE.get(key)
  if (cached !== undefined) return cached
  const norm = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
  if (NORMALIZE_KEY_CACHE.size >= MAX_NORMALIZE_KEY_CACHE) {
    NORMALIZE_KEY_CACHE.clear()
  }
  NORMALIZE_KEY_CACHE.set(key, norm)
  return norm
}

function requireSchema2(obj: Record<string, unknown>, label: string): void {
  if (obj.schema !== 2) {
    throw new Error(`Unsupported ${label} schema=${String(obj.schema)} (expected 2)`)
  }
}

function requireVec3(raw: unknown, label: string): readonly [number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error(`Invalid ${label}: expected [x, y, z]`)
  }
  return [
    requireFiniteNumber(raw[0], `${label}[0]`),
    requireFiniteNumber(raw[1], `${label}[1]`),
    requireFiniteNumber(raw[2], `${label}[2]`),
  ]
}

function requireVec4(raw: unknown, label: string): readonly [number, number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 4) {
    throw new Error(`Invalid ${label}: expected [x, y, z, w]`)
  }
  return [
    requireFiniteNumber(raw[0], `${label}[0]`),
    requireFiniteNumber(raw[1], `${label}[1]`),
    requireFiniteNumber(raw[2], `${label}[2]`),
    requireFiniteNumber(raw[3], `${label}[3]`),
  ]
}

function optionalBool(raw: unknown, label: string): boolean | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'boolean') {
    throw new Error(`Invalid ${label}: expected boolean`)
  }
  return raw
}

function optionalNonNegativeNumber(raw: unknown, label: string): number | undefined {
  if (raw === undefined) return undefined
  const n = requireFiniteNumber(raw, label)
  if (n < 0) {
    throw new Error(`Invalid ${label}: expected non-negative finite number, got ${String(n)}`)
  }
  return n
}

function parseUnitPart(raw: unknown, label: string): D2rVfxUnitPartFilter | undefined {
  if (raw === undefined) return undefined
  const up = asPlainObject(raw, label)
  const part = requireNonEmptyString(up.part, `${label}.part`).trim().toLowerCase()
  const variant = requireNonEmptyString(up.variant, `${label}.variant`).trim().toLowerCase()
  return { part, variant }
}

export function validateD2rVfxCatalogManifest(raw: unknown): D2rVfxCatalogManifest {
  const obj = asPlainObject(raw, 'D2R VFX catalog')
  requireSchema2(obj, 'D2R VFX catalog')
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_CATALOG_KEYS.has(key) && obj[key] !== undefined) {
      throw new Error(`Invalid D2R VFX catalog: unsupported field "${key}" in Schema v2`)
    }
  }

  const version = requireNonEmptyString(obj.version, 'D2R VFX catalog.version')
  const generatedAt = requireNonEmptyString(obj.generatedAt, 'D2R VFX catalog.generatedAt')

  const rawPacks = asPlainObject(obj.packs, 'D2R VFX catalog.packs')
  const packs: Record<string, string> = {}
  const knownPackNames = new Set<string>()
  for (const [k, v] of Object.entries(rawPacks)) {
    const key = requireNonEmptyString(k, 'D2R VFX catalog.packs key')
    if (FORBIDDEN_MAP_KEYS.has(key)) {
      throw new Error(`Invalid D2R VFX catalog.packs key "${key}"`)
    }
    packs[key] = requireRelativeFile(v, `D2R VFX catalog.packs.${key}`)
    knownPackNames.add(key)
  }

  const parseCatalogEntry = (rawVal: unknown, entryLabel: string): D2rVfxCatalogEntry => {
    const e = asPlainObject(rawVal, entryLabel)
    const pack = requireNonEmptyString(e.pack, `${entryLabel}.pack`)
    if (!knownPackNames.has(pack)) {
      throw new Error(`Invalid ${entryLabel}: unknown pack "${pack}"`)
    }
    const hideVanillaOnly = optionalBool(e.hideVanillaOnly, `${entryLabel}.hideVanillaOnly`)
    const keepVanillaSprite = optionalBool(e.keepVanillaSprite, `${entryLabel}.keepVanillaSprite`)
    if (hideVanillaOnly === true && keepVanillaSprite === true) {
      throw new Error(`Invalid ${entryLabel}: hideVanillaOnly and keepVanillaSprite cannot both be true`)
    }
    const doNotInheritRotation = optionalBool(
      e.doNotInheritRotation,
      `${entryLabel}.doNotInheritRotation`,
    )
    const rotationOverride =
      e.rotationOverride !== undefined
        ? requireVec4(e.rotationOverride, `${entryLabel}.rotationOverride`)
        : undefined
    if (!Array.isArray(e.entities)) {
      throw new Error(`Invalid ${entryLabel}.entities: expected array`)
    }
    const entities: D2rVfxEntityBinding[] = []
    for (let i = 0; i < e.entities.length; i += 1) {
      const bindLabel = `${entryLabel}.entities[${String(i)}]`
      const eb = asPlainObject(e.entities[i], bindLabel)
      const effectId = requireNonEmptyString(eb.effectId, `${bindLabel}.effectId`)
      const hardKillOnDestroy = eb.hardKillOnDestroy === true
      const tr = asPlainObject(eb.transform, `${bindLabel}.transform`)
      const inheritOnlyPosition = optionalBool(
        eb.inheritOnlyPosition,
        `${bindLabel}.inheritOnlyPosition`,
      )
      if (eb.sourceSkill !== undefined && typeof eb.sourceSkill !== 'string') {
        throw new Error(`Invalid ${bindLabel}.sourceSkill: expected string`)
      }
      const unitPart = parseUnitPart(eb.unitPart, `${bindLabel}.unitPart`)
      const delaySec = optionalNonNegativeNumber(eb.delaySec, `${bindLabel}.delaySec`)
      const durationSec = optionalNonNegativeNumber(eb.durationSec, `${bindLabel}.durationSec`)
      entities.push({
        effectId,
        hardKillOnDestroy,
        transform: {
          position: requireVec3(tr.position, `${bindLabel}.transform.position`),
          orientation: requireVec4(tr.orientation, `${bindLabel}.transform.orientation`),
          scale: requireVec3(tr.scale, `${bindLabel}.transform.scale`),
        },
        ...(inheritOnlyPosition !== undefined ? { inheritOnlyPosition } : {}),
        ...(typeof eb.sourceSkill === 'string' ? { sourceSkill: eb.sourceSkill.trim().toLowerCase() } : {}),
        ...(unitPart !== undefined ? { unitPart } : {}),
        ...(delaySec !== undefined ? { delaySec } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
      })
    }
    let suppressedSkills: string[] | undefined
    if (e.suppressedSkills !== undefined) {
      if (!Array.isArray(e.suppressedSkills)) {
        throw new Error(`Invalid ${entryLabel}.suppressedSkills: expected array`)
      }
      suppressedSkills = []
      for (let i = 0; i < e.suppressedSkills.length; i += 1) {
        suppressedSkills.push(
          requireNonEmptyString(e.suppressedSkills[i], `${entryLabel}.suppressedSkills[${String(i)}]`)
            .trim()
            .toLowerCase(),
        )
      }
    }
    if (entities.length === 0 && hideVanillaOnly !== true) {
      throw new Error(`Invalid ${entryLabel}: empty entities without hideVanillaOnly=true`)
    }
    return {
      pack,
      ...(hideVanillaOnly !== undefined ? { hideVanillaOnly } : {}),
      ...(keepVanillaSprite !== undefined ? { keepVanillaSprite } : {}),
      ...(rotationOverride !== undefined ? { rotationOverride } : {}),
      ...(doNotInheritRotation !== undefined ? { doNotInheritRotation } : {}),
      entities,
      ...(suppressedSkills !== undefined ? { suppressedSkills } : {}),
    }
  }

  const parseMap = (src: unknown, label: string): Record<string, D2rVfxCatalogEntry> => {
    const m = asPlainObject(src ?? {}, label)
    const out: Record<string, D2rVfxCatalogEntry> = {}
    for (const [rawKey, rawVal] of Object.entries(m)) {
      const key = normalizeD2rVfxKey(rawKey)
      if (key.length === 0 || FORBIDDEN_MAP_KEYS.has(rawKey) || FORBIDDEN_MAP_KEYS.has(key)) {
        throw new Error(`Invalid ${label} key "${rawKey}"`)
      }
      out[key] = parseCatalogEntry(rawVal, `${label}.${rawKey}`)
    }
    return out
  }

  const parseTimelineMap = (
    src: unknown,
    label: string,
    allowedOuterKeys?: ReadonlySet<string>,
  ): Record<string, Record<string, D2rVfxCatalogEntry>> => {
    const outer = asPlainObject(src, label)
    const out: Record<string, Record<string, D2rVfxCatalogEntry>> = {}
    for (const [rawOuterKey, rawModes] of Object.entries(outer)) {
      const outerKey = normalizeD2rVfxKey(rawOuterKey)
      if (outerKey.length === 0 || FORBIDDEN_MAP_KEYS.has(rawOuterKey) || FORBIDDEN_MAP_KEYS.has(outerKey)) {
        throw new Error(`Invalid ${label} key "${rawOuterKey}"`)
      }
      if (allowedOuterKeys !== undefined && !allowedOuterKeys.has(outerKey)) {
        throw new Error(`Invalid ${label} class key "${rawOuterKey}"`)
      }
      const modeObj = asPlainObject(rawModes, `${label}.${rawOuterKey}`)
      const modeOut: Record<string, D2rVfxCatalogEntry> = {}
      for (const [rawMode, rawEntry] of Object.entries(modeObj)) {
        const modeToken = rawMode.trim().toUpperCase()
        if (!TIMELINE_MODE_TOKEN_RE.test(modeToken)) {
          throw new Error(`Invalid ${label}.${rawOuterKey} mode token "${rawMode}"`)
        }
        modeOut[modeToken] = parseCatalogEntry(rawEntry, `${label}.${rawOuterKey}.${rawMode}`)
      }
      out[outerKey] = modeOut
    }
    return out
  }

  const monsters =
    obj.monsters !== undefined ? parseMap(obj.monsters, 'D2R VFX catalog.monsters') : undefined
  const monsterTimelines =
    obj.monsterTimelines !== undefined
      ? parseTimelineMap(obj.monsterTimelines, 'D2R VFX catalog.monsterTimelines')
      : undefined
  const playerStates =
    obj.playerStates !== undefined
      ? parseMap(obj.playerStates, 'D2R VFX catalog.playerStates')
      : undefined
  const playerTimelines =
    obj.playerTimelines !== undefined
      ? parseTimelineMap(
          obj.playerTimelines,
          'D2R VFX catalog.playerTimelines',
          VALID_PLAYER_TIMELINE_CLASSES,
        )
      : undefined

  return {
    schema: 2,
    version,
    generatedAt,
    packs,
    missiles: parseMap(obj.missiles, 'D2R VFX catalog.missiles'),
    overlays: parseMap(obj.overlays, 'D2R VFX catalog.overlays'),
    ...(monsters !== undefined ? { monsters } : {}),
    ...(monsterTimelines !== undefined ? { monsterTimelines } : {}),
    ...(playerStates !== undefined ? { playerStates } : {}),
    ...(playerTimelines !== undefined ? { playerTimelines } : {}),
  }
}

export function validateD2rVfxPackManifest(raw: unknown): D2rVfxPackManifest {
  const obj = asPlainObject(raw, 'D2R VFX pack')
  requireSchema2(obj, 'D2R VFX pack')
  const group = requireNonEmptyString(obj.group, 'D2R VFX pack.group')
  const pvfxFile = requireRelativeFile(obj.pvfxFile, 'D2R VFX pack.pvfxFile')

  if (!Array.isArray(obj.effectIds)) {
    throw new Error('Invalid D2R VFX pack.effectIds: expected array')
  }
  const effectIds: string[] = []
  for (let i = 0; i < obj.effectIds.length; i += 1) {
    effectIds.push(requireNonEmptyString(obj.effectIds[i], `D2R VFX pack.effectIds[${String(i)}]`))
  }

  const rawTex = asPlainObject(obj.textures ?? {}, 'D2R VFX pack.textures')
  const textures: Record<string, D2rVfxTextureMeta> = {}
  for (const [k, v] of Object.entries(rawTex)) {
    const key = requireNonEmptyString(k, 'D2R VFX pack.textures key')
    if (FORBIDDEN_MAP_KEYS.has(key)) {
      throw new Error(`Invalid D2R VFX pack.textures key "${key}"`)
    }
    const e = asPlainObject(v, `D2R VFX pack.textures.${key}`)
    const file = requireRelativeFile(e.file, `textures.${key}.file`)
    const width = requirePositiveInt(e.width, `textures.${key}.width`, 8192)
    const height = requirePositiveInt(e.height, `textures.${key}.height`, 8192)
    if (e.colorSpace !== 'srgb' && e.colorSpace !== 'linear') {
      throw new Error(`Invalid textures.${key}.colorSpace="${String(e.colorSpace)}"`)
    }
    const isGradient = optionalBool(e.isGradient, `textures.${key}.isGradient`)
    const clamp = optionalBool(e.clamp, `textures.${key}.clamp`)
    let subDiv: readonly [number, number] | undefined
    if (e.subDiv !== undefined) {
      if (!Array.isArray(e.subDiv) || e.subDiv.length !== 2) {
        throw new Error(`Invalid textures.${key}.subDiv: expected [cols, rows]`)
      }
      subDiv = [
        requirePositiveInt(e.subDiv[0], `textures.${key}.subDiv[0]`, 64),
        requirePositiveInt(e.subDiv[1], `textures.${key}.subDiv[1]`, 64),
      ]
    }
    textures[key] = {
      file,
      width,
      height,
      colorSpace: e.colorSpace,
      ...(isGradient !== undefined ? { isGradient } : {}),
      ...(clamp !== undefined ? { clamp } : {}),
      ...(subDiv !== undefined ? { subDiv } : {}),
    }
  }

  const rawMeshes = asPlainObject(obj.meshes ?? {}, 'D2R VFX pack.meshes')
  const meshes: Record<string, D2rVfxMeshMeta> = {}
  for (const [k, v] of Object.entries(rawMeshes)) {
    const key = requireNonEmptyString(k, 'D2R VFX pack.meshes key')
    if (FORBIDDEN_MAP_KEYS.has(key)) {
      throw new Error(`Invalid D2R VFX pack.meshes key "${key}"`)
    }
    const e = asPlainObject(v, `D2R VFX pack.meshes.${key}`)
    const hasVertexColor = optionalBool(e.hasVertexColor, `meshes.${key}.hasVertexColor`)
    meshes[key] = {
      file: requireRelativeFile(e.file, `meshes.${key}.file`),
      vertexCount: requirePositiveInt(e.vertexCount, `meshes.${key}.vertexCount`, 2_000_000),
      indexCount: requirePositiveInt(e.indexCount, `meshes.${key}.indexCount`, 6_000_000),
      ...(hasVertexColor !== undefined ? { hasVertexColor } : {}),
    }
  }

  return {
    schema: 2,
    group,
    pvfxFile,
    effectIds,
    textures,
    meshes,
  }
}
