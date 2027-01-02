#!/usr/bin/env npx tsx
/**
 * Fail-fast offline validator for Diablo II: Resurrected HD VFX packs (Schema v2)
 * (`tools/d2r-baker/verify-d2r-vfx-packs.ts`).
 *
 * Strictly decoupled from `d2r-ui`. Validates `catalog.json`, all 13 pack manifests,
 * compiled `.pvfx` binaries, WebP/PNG textures, GLB meshes, cross-pack shared texture
 * metadata consistency, effect ID referential integrity, byte budgets, zero legacy
 * `act1_town`/`objects`/`envEffects`/`/warlock/` remnants, and 100% 1.13c x D2R
 * coverage across all 7 classic classes and Act 1–5 monsters/elites/bosses.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OVERLAY_TXT_ROWS } from '../../src/common/data/overlay-txt-rows.ts'
import { parsePvfxPack } from '../../src/common/d2r-vfx/pkfx-loader.ts'
import { PkfxIntr } from '../../src/common/d2r-vfx/pkfx-vm.ts'
import {
  normalizeD2rVfxKey,
  validateD2rVfxCatalogManifest,
  validateD2rVfxPackManifest,
  type D2rVfxCatalogEntry,
  type D2rVfxCatalogManifest,
  type D2rVfxMeshMeta,
  type D2rVfxTextureMeta,
} from '../../src/common/d2r-vfx/vfx-manifest.ts'
import { CANONICAL_113C_MISSILES } from '../../src/common/skills/missiles-data.ts'
import { hydrateNodeExternalData } from '../lib/hydrate-external-data.ts'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'

hydrateNodeExternalData()

export const D2R_VFX_PVFX_SINGLE_MAX_BYTES = 8 * 1024 * 1024
export const D2R_VFX_PVFX_TOTAL_MAX_BYTES = 32 * 1024 * 1024
export const D2R_VFX_MEDIA_TOTAL_MAX_BYTES = 112 * 1024 * 1024
export const D2R_VFX_TEX_MAX_BYTES = 1024 * 1024
export const D2R_VFX_MESH_MAX_BYTES = 1024 * 1024

export const EXPECTED_VFX_PACK_GROUPS: readonly string[] = [
  'common',
  'ama',
  'ass',
  'bar',
  'dru',
  'nec',
  'pal',
  'sor',
  'act1',
  'act2',
  'act3',
  'act4',
  'act5',
]

const PLAYER_CLASS_TOKENS: readonly string[] = ['ama', 'ass', 'bar', 'dru', 'nec', 'pal', 'sor']

// The exact 33 physical weapon-only 1.13c missiles (D2R binds ModelDefinitionComponent only, no particles).
const MODEL_ONLY_PHYSICAL_MISSILES = new Set<string>([
  'arrow',
  'javelin',
  'crarrow1',
  'crarrow2',
  'crarrow3',
  'crarrow4',
  'crarrow5',
  'crarrow6',
  'bolt',
  'throwknife',
  'glaive',
  'poisonjav',
  'plaguejavelin',
  'plaguejavelin2',
  'rogue1',
  'raven1',
  'skbowarrow1',
  'skbowarrow2',
  'skbowarrow3',
  'multipleshotarrow',
  'multipleshotbolt',
  'pantherjav1',
  'pantherjav2',
  'pantherjav3',
  'pantherjav4',
  'pantherjav5',
  'pilum',
  'explodingjavalin',
  'lightingtrailingjavalin',
  'icejavalin',
  'advlighttrailingjav',
  'strafearrow',
  'strafebolt',
])

// The exact 17 elemental arrows / blowdart carrying both a 2D sprite and D2R particle trail.
const KEEP_VANILLA_SPRITE_MISSILES: readonly string[] = [
  'firearrow',
  'magicarrow',
  'icearrow',
  'coldarrow',
  'explodingarrow',
  'immolationarrow',
  'guidedarrow',
  'freezingarrow',
  'rogue2',
  'rogue3',
  'raven2',
  'skbowarrow4',
  'skbowarrow5',
  'skbowarrow6',
  'skbowarrow7',
  'skbowarrow8',
  'blowgun',
]

// The exact 9 null / dev-test 1.13c overlays omitted from catalog.overlays.
const OMITTED_113C_OVERLAY_IDS = new Set<number>([0, 73, 74, 96, 115, 118, 143, 144, 162])

const RENDERER_TEX_PROP_KEYS: readonly string[] = [
  'baseTex',
  'blendTex',
  'blendMaskTex',
  'alphaMaskTex',
  'blendDistortTex',
  'maskDistortTex',
  'alphaRemapTex',
  'gradientRemapTex',
  'fresnelTex',
  'dispTex',
  'diffuseTex',
  'emissiveTex',
]

export interface VerifyD2rVfxOptions {
  readonly requireFullCoverage?: boolean | undefined
}

export interface D2rVfxVerificationReport {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly stats: {
    readonly packCount: number
    readonly effectCount: number
    readonly missileCount: number
    readonly missileVfxCount: number
    readonly missileHideCount: number
    readonly missileKeepVanillaCount: number
    readonly overlayCount: number
    readonly overlayVfxCount: number
    readonly overlayHideCount: number
    readonly monsterCount: number
    readonly monsterTimelineCount: number
    readonly playerStateCount: number
    readonly playerTimelineCount: number
    readonly textureCount: number
    readonly meshCount: number
    readonly pvfxBytes: number
    readonly mediaBytes: number
    readonly totalBytes: number
  }
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function hasPvfxMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 16 &&
    bytes[0] === 0x50 && // P
    bytes[1] === 0x56 && // V
    bytes[2] === 0x46 && // F
    bytes[3] === 0x58 // X
  )
}

function parsePvfxJsonMetadata(bytes: Uint8Array): Record<string, unknown> {
  if (!hasPvfxMagic(bytes)) {
    throw new Error('missing PVFX header')
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ver = dv.getUint16(4, true)
  if (ver !== 1) {
    throw new Error(`unsupported PVFX version ${String(ver)}`)
  }
  const jsonLen = dv.getUint32(8, true)
  const binLen = dv.getUint32(12, true)
  const jsonStart = 16
  const jsonEnd = jsonStart + jsonLen
  const pad = (4 - (jsonEnd & 3)) & 3
  const binStart = jsonEnd + pad
  if (binStart + binLen !== bytes.byteLength) {
    throw new Error(`size mismatch: expected ${String(binStart + binLen)}, got ${String(bytes.byteLength)}`)
  }
  return JSON.parse(Buffer.from(bytes.subarray(jsonStart, jsonEnd)).toString('utf8')) as Record<string, unknown>
}

function hasWebpMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  )
}

function hasPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
}

function hasGlbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x67 && // g
    bytes[1] === 0x6c && // l
    bytes[2] === 0x54 && // T
    bytes[3] === 0x46 // F
  )
}

function resolveContainedPath(rootAbs: string, relPath: string): string {
  const full = resolve(rootAbs, relPath)
  const prefix = rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`
  if (full !== rootAbs && !full.startsWith(prefix)) {
    throw new Error(`Path "${relPath}" escapes VFX pack root "${rootAbs}"`)
  }
  return full
}

function sameTextureMeta(a: D2rVfxTextureMeta, b: D2rVfxTextureMeta): boolean {
  if (
    a.file !== b.file ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.colorSpace !== b.colorSpace ||
    Boolean(a.isGradient) !== Boolean(b.isGradient) ||
    Boolean(a.clamp) !== Boolean(b.clamp)
  ) {
    return false
  }
  const sdA = a.subDiv
  const sdB = b.subDiv
  if (sdA === undefined && sdB === undefined) return true
  if (sdA === undefined || sdB === undefined) return false
  return sdA[0] === sdB[0] && sdA[1] === sdB[1]
}

function sameMeshMeta(a: D2rVfxMeshMeta, b: D2rVfxMeshMeta): boolean {
  return (
    a.file === b.file &&
    a.vertexCount === b.vertexCount &&
    a.indexCount === b.indexCount &&
    Boolean(a.hasVertexColor) === Boolean(b.hasVertexColor)
  )
}

export function verifyD2rVfxPackDir(
  packDir: string,
  options?: VerifyD2rVfxOptions,
): D2rVfxVerificationReport {
  const requireFullCoverage = options?.requireFullCoverage ?? true
  const rootAbs = resolve(packDir)
  const errors: string[] = []
  const countedBytes = new Map<string, number>()
  const countedPvfx = new Map<string, number>()
  const countedMedia = new Map<string, number>()

  let packCount = 0
  let effectCount = 0
  let missileCount = 0
  let missileVfxCount = 0
  let missileHideCount = 0
  let missileKeepVanillaCount = 0
  let overlayCount = 0
  let overlayVfxCount = 0
  let overlayHideCount = 0
  let monsterCount = 0
  let monsterTimelineCount = 0
  let playerStateCount = 0
  let playerTimelineCount = 0
  let textureCount = 0
  let meshCount = 0

  const sumMap = (m: Map<string, number>): number => {
    let total = 0
    for (const v of m.values()) total += v
    return total
  }

  const finalize = (): D2rVfxVerificationReport => {
    const pvfxBytes = sumMap(countedPvfx)
    const mediaBytes = sumMap(countedMedia)
    if (pvfxBytes > D2R_VFX_PVFX_TOTAL_MAX_BYTES) {
      errors.push(`Total .pvfx size exceeds 32 MB budget: ${formatMb(pvfxBytes)}`)
    }
    if (mediaBytes > D2R_VFX_MEDIA_TOTAL_MAX_BYTES) {
      errors.push(`Total VFX textures+meshes size exceeds 112 MB budget: ${formatMb(mediaBytes)}`)
    }
    return {
      ok: errors.length === 0,
      errors,
      stats: {
        packCount,
        effectCount,
        missileCount,
        missileVfxCount,
        missileHideCount,
        missileKeepVanillaCount,
        overlayCount,
        overlayVfxCount,
        overlayHideCount,
        monsterCount,
        monsterTimelineCount,
        playerStateCount,
        playerTimelineCount,
        textureCount,
        meshCount,
        pvfxBytes,
        mediaBytes,
        totalBytes: sumMap(countedBytes),
      },
    }
  }

  const readFileChecked = (absPath: string, label: string): Uint8Array | null => {
    if (!existsSync(absPath)) {
      errors.push(`Missing ${label}: ${absPath}`)
      return null
    }
    try {
      const st = statSync(absPath)
      if (!st.isFile()) {
        errors.push(`Expected regular file for ${label}: ${absPath}`)
        return null
      }
      const bytes = new Uint8Array(readFileSync(absPath))
      if (!countedBytes.has(absPath)) countedBytes.set(absPath, bytes.byteLength)
      return bytes
    } catch (err) {
      errors.push(`Failed reading ${label} (${absPath}): ${formatError(err)}`)
      return null
    }
  }

  const readJsonChecked = (absPath: string, label: string): { raw: unknown; text: string } | null => {
    const bytes = readFileChecked(absPath, label)
    if (bytes === null) return null
    const text = Buffer.from(bytes).toString('utf8')
    try {
      return { raw: JSON.parse(text) as unknown, text }
    } catch (err) {
      errors.push(`Invalid JSON in ${label} (${absPath}): ${formatError(err)}`)
      return null
    }
  }

  if (!existsSync(rootAbs) || !statSync(rootAbs).isDirectory()) {
    errors.push(`D2R VFX directory does not exist: ${rootAbs}`)
    return finalize()
  }

  // Ensure no legacy act1_town/warlock or unexpected pack files survive on disk
  const packsDir = join(rootAbs, 'packs')
  if (existsSync(packsDir) && statSync(packsDir).isDirectory()) {
    const allowedPackFiles = new Set<string>()
    for (let i = 0; i < EXPECTED_VFX_PACK_GROUPS.length; i += 1) {
      const g = EXPECTED_VFX_PACK_GROUPS[i]!
      allowedPackFiles.add(`${g}.json`)
      allowedPackFiles.add(`${g}.pvfx`)
    }
    const diskPackFiles = readdirSync(packsDir)
    for (let i = 0; i < diskPackFiles.length; i += 1) {
      const rawName = diskPackFiles[i]!
      const fn = rawName.toLowerCase()
      if (fn.includes('act1_town') || fn.includes('warlock')) {
        errors.push(`Forbidden legacy/DLC pack file on disk: packs/${rawName}`)
      } else if (
        requireFullCoverage &&
        (fn.endsWith('.json') || fn.endsWith('.pvfx')) &&
        !allowedPackFiles.has(fn)
      ) {
        errors.push(`Unexpected extra pack file on disk: packs/${rawName}`)
      }
    }
  }

  const catalogRes = readJsonChecked(join(rootAbs, 'catalog.json'), 'catalog.json')
  if (catalogRes === null) return finalize()

  const catalogLower = catalogRes.text.toLowerCase()
  if (catalogLower.includes('act1_town')) {
    errors.push('catalog.json contains forbidden legacy "act1_town" remnant')
  }
  if (catalogLower.includes('warlock')) {
    errors.push('catalog.json contains forbidden DLC "warlock" remnant')
  }
  if (typeof catalogRes.raw === 'object' && catalogRes.raw !== null) {
    const rawObj = catalogRes.raw as Record<string, unknown>
    if ('objects' in rawObj) errors.push('catalog.json must not contain legacy "objects" field')
    if ('envEffects' in rawObj) errors.push('catalog.json must not contain legacy "envEffects" field')
  }

  let catalog: D2rVfxCatalogManifest
  try {
    catalog = validateD2rVfxCatalogManifest(catalogRes.raw)
  } catch (err) {
    errors.push(`catalog.json validation failed: ${formatError(err)}`)
    return finalize()
  }

  if (requireFullCoverage) {
    for (let i = 0; i < EXPECTED_VFX_PACK_GROUPS.length; i += 1) {
      const expectedGroup = EXPECTED_VFX_PACK_GROUPS[i]!
      if (!(expectedGroup in catalog.packs)) {
        errors.push(`catalog.packs is missing required pack "${expectedGroup}"`)
      }
    }
    const expectedSet = new Set(EXPECTED_VFX_PACK_GROUPS)
    for (const group of Object.keys(catalog.packs)) {
      if (!expectedSet.has(group)) {
        errors.push(`catalog.packs contains unexpected pack "${group}"`)
      }
    }
  }

  const effectsByPack = new Map<string, Set<string>>()
  const sharedTexMeta = new Map<string, { pack: string; meta: D2rVfxTextureMeta }>()
  const sharedMeshMeta = new Map<string, { pack: string; meta: D2rVfxMeshMeta }>()

  for (const [group, packRel] of Object.entries(catalog.packs)) {
    try {
      const packAbs = resolveContainedPath(rootAbs, packRel)
      const packRes = readJsonChecked(packAbs, `pack "${group}" (${packRel})`)
      if (packRes === null) continue
      const packLower = packRes.text.toLowerCase()
      if (packLower.includes('act1_town') || packLower.includes('warlock')) {
        errors.push(`pack "${group}" (${packRel}) contains forbidden act1_town/warlock reference`)
      }
      const pack = validateD2rVfxPackManifest(packRes.raw)
      if (pack.group !== group) {
        errors.push(`pack "${packRel}" declares group="${pack.group}" but catalog maps "${group}"`)
      }
      packCount += 1
      const packEffectSet = new Set(pack.effectIds)
      effectsByPack.set(group, packEffectSet)
      effectCount += pack.effectIds.length

      const pvfxAbs = resolveContainedPath(rootAbs, pack.pvfxFile)
      const pvfxBytes = readFileChecked(pvfxAbs, `pack "${group}" pvfx (${pack.pvfxFile})`)
      if (pvfxBytes !== null) {
        if (!countedPvfx.has(pvfxAbs)) countedPvfx.set(pvfxAbs, pvfxBytes.byteLength)
        if (pvfxBytes.byteLength > D2R_VFX_PVFX_SINGLE_MAX_BYTES) {
          errors.push(
            `pack "${group}" pvfx (${pack.pvfxFile}) exceeds 8 MB single-pack budget: ${formatMb(pvfxBytes.byteLength)}`,
          )
        }
        try {
          const pvfxMeta = parsePvfxJsonMetadata(pvfxBytes)
          const parsedEffects = parsePvfxPack(pvfxBytes)
          const rawEffects = Array.isArray(pvfxMeta.effects)
            ? (pvfxMeta.effects as Array<Record<string, unknown>>)
            : []
          const pvfxIds = new Set<string>()
          for (let ei = 0; ei < rawEffects.length; ei += 1) {
            const eff = rawEffects[ei]!
            const eid = String(eff.id ?? '')
            pvfxIds.add(eid)
            const layers = Array.isArray(eff.layers)
              ? (eff.layers as Array<Record<string, unknown>>)
              : []
            for (let li = 0; li < layers.length; li += 1) {
              const renderers = Array.isArray(layers[li]!.renderers)
                ? (layers[li]!.renderers as Array<Record<string, unknown>>)
                : []
              for (let ri = 0; ri < renderers.length; ri += 1) {
                const props = (renderers[ri]!.props as Record<string, unknown> | undefined) ?? {}
                for (let ki = 0; ki < RENDERER_TEX_PROP_KEYS.length; ki += 1) {
                  const tval = props[RENDERER_TEX_PROP_KEYS[ki]!]
                  if (
                    typeof tval === 'string' &&
                    tval.length > 0 &&
                    tval !== '__white__' &&
                    tval !== '__black__' &&
                    !(tval in pack.textures)
                  ) {
                    errors.push(
                      `pack "${group}" effect "${eid}" references missing texture "${tval}" in pack.textures`,
                    )
                  }
                }
                const mval = props.meshKey
                if (typeof mval === 'string' && mval.length > 0 && !(mval in pack.meshes)) {
                  errors.push(
                    `pack "${group}" effect "${eid}" references missing mesh "${mval}" in pack.meshes`,
                  )
                }
              }
            }
          }
          for (const [eid, effectDef] of parsedEffects.entries()) {
            for (let li = 0; li < effectDef.layers.length; li += 1) {
              const layer = effectDef.layers[li]!
              const blobs = [layer.spawn, layer.evolve]
              for (let bi = 0; bi < blobs.length; bi += 1) {
                const blob = blobs[bi]
                if (!blob) continue
                for (let ii = 0; ii < blob.intrinsicIds.length; ii += 1) {
                  if (blob.intrinsicIds[ii] === PkfxIntr.Unknown) {
                    const intrName = blob.intrinsics[ii] ?? '<empty>'
                    errors.push(
                      `pack "${group}" effect "${eid}" layer "${layer.name}" stage=${String(blob.stage)} has unknown VM intrinsic "${intrName}"`,
                    )
                  }
                }
              }
            }
          }
          for (const eid of pack.effectIds) {
            if (!pvfxIds.has(eid) || !parsedEffects.has(eid)) {
              errors.push(`pack "${group}" manifest effectId "${eid}" missing from ${pack.pvfxFile}`)
            }
          }
        } catch (err) {
          errors.push(`pack "${group}" pvfx (${pack.pvfxFile}) parse error: ${formatError(err)}`)
        }
      }

      for (const [tkey, tmeta] of Object.entries(pack.textures)) {
        const prevTex = sharedTexMeta.get(tkey)
        if (prevTex === undefined) {
          sharedTexMeta.set(tkey, { pack: group, meta: tmeta })
        } else if (!sameTextureMeta(prevTex.meta, tmeta)) {
          errors.push(
            `Shared texture "${tkey}" metadata drift between packs "${prevTex.pack}" and "${group}"`,
          )
        }
        const tAbs = resolveContainedPath(rootAbs, tmeta.file)
        const bytes = readFileChecked(tAbs, `texture "${tkey}" (${tmeta.file})`)
        if (bytes === null) continue
        if (!countedMedia.has(tAbs)) {
          countedMedia.set(tAbs, bytes.byteLength)
          textureCount += 1
        }
        const lower = tmeta.file.toLowerCase()
        if (lower.endsWith('.webp')) {
          if (!hasWebpMagic(bytes)) {
            errors.push(`texture "${tkey}" (${tmeta.file}) missing RIFF....WEBP header`)
          }
        } else if (lower.endsWith('.png')) {
          if (!hasPngMagic(bytes)) {
            errors.push(`texture "${tkey}" (${tmeta.file}) missing PNG header`)
          }
        } else {
          errors.push(`texture "${tkey}" (${tmeta.file}) has unsupported extension (expected .webp or .png)`)
        }
        if (bytes.byteLength > D2R_VFX_TEX_MAX_BYTES) {
          errors.push(`texture "${tkey}" exceeds 1 MB budget: ${formatMb(bytes.byteLength)}`)
        }
      }

      for (const [mkey, mmeta] of Object.entries(pack.meshes)) {
        const prevMesh = sharedMeshMeta.get(mkey)
        if (prevMesh === undefined) {
          sharedMeshMeta.set(mkey, { pack: group, meta: mmeta })
        } else if (!sameMeshMeta(prevMesh.meta, mmeta)) {
          errors.push(
            `Shared mesh "${mkey}" metadata drift between packs "${prevMesh.pack}" and "${group}"`,
          )
        }
        const mAbs = resolveContainedPath(rootAbs, mmeta.file)
        const bytes = readFileChecked(mAbs, `mesh "${mkey}" (${mmeta.file})`)
        if (bytes === null) continue
        if (!countedMedia.has(mAbs)) {
          countedMedia.set(mAbs, bytes.byteLength)
          meshCount += 1
        }
        if (!hasGlbMagic(bytes)) {
          errors.push(`mesh "${mkey}" (${mmeta.file}) missing glTF binary header`)
        }
        if (bytes.byteLength > D2R_VFX_MESH_MAX_BYTES) {
          errors.push(`mesh "${mkey}" exceeds 1 MB budget: ${formatMb(bytes.byteLength)}`)
        }
      }
    } catch (err) {
      errors.push(`pack "${group}" verification failed: ${formatError(err)}`)
    }
  }

  const checkEntryRefs = (label: string, entry: D2rVfxCatalogEntry): void => {
    if (entry.hideVanillaOnly) return
    const effectSet = effectsByPack.get(entry.pack)
    for (let i = 0; i < entry.entities.length; i += 1) {
      const ent = entry.entities[i]!
      if (!effectSet?.has(ent.effectId)) {
        errors.push(`${label} references missing effect "${entry.pack}:${ent.effectId}"`)
      }
    }
  }

  for (const [mk, entry] of Object.entries(catalog.missiles)) {
    missileCount += 1
    if (entry.hideVanillaOnly) {
      missileHideCount += 1
    } else {
      missileVfxCount += 1
      if (entry.keepVanillaSprite) missileKeepVanillaCount += 1
    }
    checkEntryRefs(`missile "${mk}"`, entry)
  }

  for (const [ok, entry] of Object.entries(catalog.overlays)) {
    overlayCount += 1
    if (entry.hideVanillaOnly) {
      overlayHideCount += 1
    } else {
      overlayVfxCount += 1
    }
    checkEntryRefs(`overlay "${ok}"`, entry)
  }

  const numericKeyRe = /^\d+$/
  const maxHcIdx = MONSTATS_113C_ROWS.length - 1

  for (const [hk, entry] of Object.entries(catalog.monsters ?? {})) {
    monsterCount += 1
    if (!numericKeyRe.test(hk)) {
      errors.push(`catalog.monsters key "${hk}" must be numeric String(hcIdx), never MonStats.Code`)
    } else {
      const hc = Number(hk)
      if (hc < 0 || hc > maxHcIdx) {
        errors.push(`catalog.monsters hcIdx "${hk}" out of 1.13c range 0..${String(maxHcIdx)}`)
      }
    }
    checkEntryRefs(`monster "${hk}"`, entry)
  }

  for (const [hk, modes] of Object.entries(catalog.monsterTimelines ?? {})) {
    monsterTimelineCount += 1
    if (!numericKeyRe.test(hk)) {
      errors.push(`catalog.monsterTimelines key "${hk}" must be numeric String(hcIdx)`)
    } else {
      const hc = Number(hk)
      if (hc < 0 || hc > maxHcIdx) {
        errors.push(`catalog.monsterTimelines hcIdx "${hk}" out of 1.13c range 0..${String(maxHcIdx)}`)
      }
    }
    for (const [modeToken, entry] of Object.entries(modes)) {
      checkEntryRefs(`monsterTimeline "${hk}.${modeToken}"`, entry)
    }
  }

  for (const [sk, entry] of Object.entries(catalog.playerStates ?? {})) {
    playerStateCount += 1
    checkEntryRefs(`playerState "${sk}"`, entry)
  }

  for (const [cls, modes] of Object.entries(catalog.playerTimelines ?? {})) {
    playerTimelineCount += 1
    for (const [modeToken, entry] of Object.entries(modes)) {
      checkEntryRefs(`playerTimeline "${cls}.${modeToken}"`, entry)
    }
  }

  if (requireFullCoverage) {
    // 1. Missiles: all 684 1.13c rows accounted for (510 VFX incl. 17 keepVanillaSprite + 141 hideVanillaOnly = 651; 33 physical omitted)
    let missingMissiles = 0
    for (const rawKey of Object.keys(CANONICAL_113C_MISSILES)) {
      const norm = normalizeD2rVfxKey(rawKey)
      if (MODEL_ONLY_PHYSICAL_MISSILES.has(norm)) {
        if (norm in catalog.missiles) {
          errors.push(`Physical model-only missile "${norm}" must be omitted from catalog.missiles`)
        }
        continue
      }
      if (!(norm in catalog.missiles)) {
        missingMissiles += 1
        if (missingMissiles <= 10) {
          errors.push(`Uncovered 1.13c missile "${rawKey}" (norm="${norm}") missing from catalog.missiles`)
        }
      }
    }
    if (missingMissiles > 10) {
      errors.push(`... and ${String(missingMissiles - 10)} more uncovered 1.13c missiles`)
    }
    if (missileCount !== 651) {
      errors.push(`Expected 651 catalog.missiles entries (510 VFX + 141 hideVanillaOnly), got ${String(missileCount)}`)
    }
    if (missileVfxCount !== 510 || missileHideCount !== 141) {
      errors.push(
        `Expected 510 VFX + 141 hideVanillaOnly missiles, got ${String(missileVfxCount)} VFX + ${String(missileHideCount)} hideVanillaOnly`,
      )
    }
    for (let i = 0; i < KEEP_VANILLA_SPRITE_MISSILES.length; i += 1) {
      const km = KEEP_VANILLA_SPRITE_MISSILES[i]!
      const entry = catalog.missiles[km]
      if (!entry || entry.keepVanillaSprite !== true || entry.entities.length === 0) {
        errors.push(`Elemental arrow/blowdart missile "${km}" must have keepVanillaSprite=true and non-empty entities`)
      }
    }

    // 2. Overlays: all 293 1.13c rows accounted for (205 VFX incl. #120 convictionfront + 79 hideVanillaOnly = 284; 9 null/dev omitted)
    let missingOverlays = 0
    for (let id = 0; id < OVERLAY_TXT_ROWS.length; id += 1) {
      const row = OVERLAY_TXT_ROWS[id]!
      const norm = normalizeD2rVfxKey(row.name)
      if (OMITTED_113C_OVERLAY_IDS.has(id)) {
        if (norm in catalog.overlays) {
          errors.push(`Null/dev overlay #${String(id)} "${row.name}" must be omitted from catalog.overlays`)
        }
        continue
      }
      if (!(norm in catalog.overlays)) {
        missingOverlays += 1
        if (missingOverlays <= 10) {
          errors.push(`Uncovered 1.13c overlay #${String(id)} "${row.name}" missing from catalog.overlays`)
        }
      }
    }
    if (missingOverlays > 10) {
      errors.push(`... and ${String(missingOverlays - 10)} more uncovered 1.13c overlays`)
    }
    if (overlayCount !== 284 || overlayVfxCount !== 205 || overlayHideCount !== 79) {
      errors.push(
        `Expected 284 catalog.overlays (205 VFX + 79 hideVanillaOnly), got ${String(overlayCount)} (${String(overlayVfxCount)} VFX + ${String(overlayHideCount)} hideVanillaOnly)`,
      )
    }
    const conv = catalog.overlays.convictionfront
    if (!conv || conv.hideVanillaOnly === true || conv.entities.length === 0) {
      errors.push('Artless overlay #120 "convictionfront" must have bound D2R VFX entities')
    }

    // 3. Ambient Monsters: 108 rows keyed by hcIdx, preserving unitPart on necromage (364) & doomknight2/3 (311/312)
    if (monsterCount !== 108) {
      errors.push(`Expected 108 ambient monster entries in catalog.monsters, got ${String(monsterCount)}`)
    }
    const checkUnitPartMonster = (hcStr: string, expectedParts: readonly string[]): void => {
      const entry = catalog.monsters?.[hcStr]
      if (!entry) {
        errors.push(`Missing ambient monster hcIdx="${hcStr}"`)
        return
      }
      const seenParts = new Set<string>()
      for (let i = 0; i < entry.entities.length; i += 1) {
        const up = entry.entities[i]!.unitPart
        if (up) seenParts.add(up.part)
      }
      for (let i = 0; i < expectedParts.length; i += 1) {
        if (!seenParts.has(expectedParts[i]!)) {
          errors.push(`Ambient monster hcIdx="${hcStr}" missing unitPart "${expectedParts[i]!}"`)
        }
      }
    }
    checkUnitPartMonster('364', ['special4', 'special5'])
    checkUnitPartMonster('311', ['special3'])
    checkUnitPartMonster('312', ['special3', 'special4'])

    // 4. Monster Timelines: all 482 hcIdx rows (126 archetypes) incl. all 5 Act Bosses, clones, Ubers, sentries
    if (monsterTimelineCount !== 482) {
      errors.push(`Expected 482 monsterTimeline entries in catalog.monsterTimelines, got ${String(monsterTimelineCount)}`)
    }
    const requiredBossModes: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['156', ['SC', 'DT']], // Andariel
      ['211', ['DT']], // Duriel
      ['242', ['DT']], // Mephisto
      ['243', ['SC', 'S2', 'S3', 'DT']], // Diablo
      ['543', ['S3']], // Baal Throne
      ['544', ['SC', 'S1', 'DT']], // Baal Crab
      ['570', ['SC', 'S1', 'DT']], // Baal Clone (inherited via state_machine_filename)
      ['333', ['SC', 'S2', 'S3', 'DT']], // Diablo Clone
      ['704', ['DT']], // Uber Mephisto
      ['705', ['SC', 'S2', 'S3', 'DT']], // Uber Diablo
      ['706', ['DT']], // Uber Izual
      ['707', ['SC', 'DT']], // Uber Andariel
      ['708', ['DT']], // Uber Duriel
      ['709', ['SC', 'S1', 'DT']], // Uber Baal
      ['411', ['S1', 'S2']], // Charged Bolt Sentry
      ['412', ['S1', 'S2']], // Lightning Sentry (inherited via state_machine_filename)
    ]
    for (let i = 0; i < requiredBossModes.length; i += 1) {
      const [hcStr, modes] = requiredBossModes[i]!
      const tl = catalog.monsterTimelines?.[hcStr]
      if (!tl) {
        errors.push(`Missing required monsterTimeline hcIdx="${hcStr}"`)
        continue
      }
      for (let j = 0; j < modes.length; j += 1) {
        const mt = modes[j]!
        if (!tl[mt] || tl[mt]!.entities.length === 0) {
          errors.push(`monsterTimeline hcIdx="${hcStr}" missing required mode "${mt}"`)
        }
      }
    }
    const diabloDt = catalog.monsterTimelines?.['243']?.DT
    if (diabloDt && !diabloDt.entities.some((e) => (e.delaySec ?? 0) > 2.0)) {
      errors.push('Diablo DT timeline (243.DT) missing staged delaySec > 2.0s events')
    }

    // 5. Player States (Paladin Holy Shield 101) & Player Timelines (Paladin Charge S2 + 7-class DT)
    const holyShield = catalog.playerStates?.['101']
    if (!holyShield || holyShield.entities.length === 0) {
      errors.push('Missing Paladin Holy Shield in catalog.playerStates["101"]')
    }
    const palCharge = catalog.playerTimelines?.pal?.S2
    if (!palCharge || palCharge.entities.length === 0) {
      errors.push('Missing Paladin Charge in catalog.playerTimelines.pal.S2')
    }
    for (let i = 0; i < PLAYER_CLASS_TOKENS.length; i += 1) {
      const cls = PLAYER_CLASS_TOKENS[i]!
      const dt = catalog.playerTimelines?.[cls]?.DT
      if (!dt || dt.entities.length === 0 || !dt.entities.some((e) => (e.delaySec ?? 0) > 0)) {
        errors.push(`Missing 7-class death blood pool timeline in catalog.playerTimelines.${cls}.DT`)
      }
    }
  }

  return finalize()
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  return resolve(entry) === resolve(fileURLToPath(import.meta.url))
}

function runCli(): void {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const targetDir = args[0] ? resolve(args[0]) : resolve(process.cwd(), 'public/d2r-vfx')
  const report = verifyD2rVfxPackDir(targetDir)

  console.log(
    `[verify:d2r-vfx] dir=${targetDir} ok=${String(report.ok)} ` +
      `packs=${String(report.stats.packCount)} effects=${String(report.stats.effectCount)} ` +
      `missiles=${String(report.stats.missileCount)} (${String(report.stats.missileVfxCount)}vfx/${String(report.stats.missileHideCount)}hide/${String(report.stats.missileKeepVanillaCount)}keep2d) ` +
      `overlays=${String(report.stats.overlayCount)} (${String(report.stats.overlayVfxCount)}vfx/${String(report.stats.overlayHideCount)}hide) ` +
      `monsters=${String(report.stats.monsterCount)} monsterTimelines=${String(report.stats.monsterTimelineCount)} ` +
      `playerStates=${String(report.stats.playerStateCount)} playerTimelines=${String(report.stats.playerTimelineCount)} ` +
      `textures=${String(report.stats.textureCount)} meshes=${String(report.stats.meshCount)} ` +
      `pvfxBytes=${String(report.stats.pvfxBytes)} (${formatMb(report.stats.pvfxBytes)}) ` +
      `mediaBytes=${String(report.stats.mediaBytes)} (${formatMb(report.stats.mediaBytes)})`,
  )

  if (!report.ok) {
    console.error(`[verify:d2r-vfx] Found ${String(report.errors.length)} error(s):`)
    for (let i = 0; i < report.errors.length; i += 1) {
      console.error(`  ${String(i + 1)}. ${report.errors[i]}`)
    }
    process.exit(1)
  }
}

if (isMainModule()) {
  runCli()
}
