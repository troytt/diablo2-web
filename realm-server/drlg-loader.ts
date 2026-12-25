/**
 * Shared 5-Act 1.13c DRLG bundle loader (`realm-server/drlg-loader.ts`).
 *
 * Reads `drlg-bundle.json` + `drlg-bundle.bin` (with automatic `.gz` fallback via `node:zlib`
 * `gunzipSync`) ONCE at daemon startup into a single read-only `SharedArrayBuffer` shared across
 * all `game-worker.ts` worker threads via `workerData` — zero per-worker / per-game 21.7 MB copy.
 *
 * Strictly erasable TypeScript; imports only `node:*` and `src/server-host/index.ts` (Rule 13).
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { DrlgBundleData113c } from '../src/server-host/index.ts'

export const SYNTHETIC_DRLG_HASH = 'synthetic-test-world'
const HASH_SEPARATOR = new Uint8Array([0])

export interface SharedDrlgBundle {
  readonly manifestJson: string
  readonly sharedBinBuffer: SharedArrayBuffer
  readonly binByteLength: number
  readonly ds1Count: number
  readonly dt1Count: number
  readonly usedGzip: boolean
}

export interface LoadSharedDrlgBundleOptions {
  readonly drlgBundleDir: string | null
  readonly allowSyntheticWorldForTests?: boolean | undefined
}

export const MAX_DRLG_DECOMPRESSED_BYTES = 128 * 1024 * 1024 // 128 MiB zip-bomb ceiling

function readFileWithGzipFallback(
  dir: string,
  baseName: string,
): { readonly bytes: Buffer; readonly gzipped: boolean } {
  const plainPath = join(dir, baseName)
  if (existsSync(plainPath)) {
    try {
      const bytes = readFileSync(plainPath)
      if (bytes.byteLength > MAX_DRLG_DECOMPRESSED_BYTES) {
        throw new Error(`exceeds max allowed size (${MAX_DRLG_DECOMPRESSED_BYTES} bytes)`)
      }
      return { bytes, gzipped: false }
    } catch (err) {
      throw new Error(
        `Failed to read DRLG bundle file "${baseName}": ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
  const gzName = `${baseName}.gz`
  const gzPath = join(dir, gzName)
  if (existsSync(gzPath)) {
    try {
      const compressed = readFileSync(gzPath)
      const bytes = gunzipSync(compressed, { maxOutputLength: MAX_DRLG_DECOMPRESSED_BYTES })
      return { bytes, gzipped: true }
    } catch (err) {
      throw new Error(
        `Failed to decompress DRLG bundle file "${gzName}": ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
  throw new Error(`Missing DRLG bundle file "${baseName}" (and "${gzName}") in configured drlgBundleDir`)
}

function validateManifestJson(manifestJson: string): { readonly ds1Count: number; readonly dt1Count: number } {
  let parsed: unknown
  try {
    parsed = JSON.parse(manifestJson)
  } catch (err) {
    throw new Error(
      `Corrupt drlg-bundle.json: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Corrupt drlg-bundle.json: expected JSON object root')
  }
  const rec = parsed as { readonly ds1Files?: unknown; readonly dt1HeaderFiles?: unknown }
  const ds1Count =
    typeof rec.ds1Files === 'object' && rec.ds1Files !== null && !Array.isArray(rec.ds1Files)
      ? Object.keys(rec.ds1Files as Record<string, unknown>).length
      : 0
  const dt1Count =
    typeof rec.dt1HeaderFiles === 'object' &&
    rec.dt1HeaderFiles !== null &&
    !Array.isArray(rec.dt1HeaderFiles)
      ? Object.keys(rec.dt1HeaderFiles as Record<string, unknown>).length
      : 0
  if (ds1Count === 0 && dt1Count === 0) {
    throw new Error('Invalid drlg-bundle.json: both ds1Files and dt1HeaderFiles are empty')
  }
  return { ds1Count, dt1Count }
}

/**
 * Loads `drlg-bundle.{json,bin}` (or `.gz` fallbacks) into a `SharedArrayBuffer` once.
 * Returns `null` ONLY when `drlgBundleDir === null` AND `allowSyntheticWorldForTests === true`.
 */
export function loadSharedDrlgBundle(options: LoadSharedDrlgBundleOptions): SharedDrlgBundle | null {
  if (options.drlgBundleDir === null) {
    if (options.allowSyntheticWorldForTests === true) {
      return null
    }
    throw new Error('drlgBundleDir is required unless allowSyntheticWorldForTests is enabled')
  }
  const absDir = resolve(options.drlgBundleDir)
  const manifestRaw = readFileWithGzipFallback(absDir, 'drlg-bundle.json')
  const binRaw = readFileWithGzipFallback(absDir, 'drlg-bundle.bin')
  if (binRaw.bytes.byteLength === 0) {
    throw new Error('Invalid drlg-bundle.bin: binary data is empty')
  }
  const manifestJson = manifestRaw.bytes.toString('utf8')
  const { ds1Count, dt1Count } = validateManifestJson(manifestJson)

  const sharedBinBuffer = new SharedArrayBuffer(binRaw.bytes.byteLength)
  const sharedView = new Uint8Array(sharedBinBuffer)
  sharedView.set(binRaw.bytes)

  return {
    manifestJson,
    sharedBinBuffer,
    binByteLength: binRaw.bytes.byteLength,
    ds1Count,
    dt1Count,
    usedGzip: manifestRaw.gzipped || binRaw.gzipped,
  }
}

/** Wraps a `SharedArrayBuffer`-backed DRLG bundle into a zero-copy `DrlgBundleData113c` view. */
export function toDrlgBundleData(
  shared: { readonly manifestJson: string; readonly sharedBinBuffer: SharedArrayBuffer } | null,
): DrlgBundleData113c | undefined {
  if (shared === null) return undefined
  return {
    manifestJson: shared.manifestJson,
    binData: new Uint8Array(shared.sharedBinBuffer),
  }
}

/**
 * Computes the canonical SHA-256 hex digest of a loaded `SharedDrlgBundle`
 * (`sha256(utf8(manifestJson) + 0x00 + binBytes)`), or returns `SYNTHETIC_DRLG_HASH`
 * when `shared === null`.
 */
export function computeDrlgBundleHash(shared: SharedDrlgBundle | null): string {
  if (shared === null) return SYNTHETIC_DRLG_HASH
  const hash = createHash('sha256')
  hash.update(shared.manifestJson, 'utf8')
  hash.update(HASH_SEPARATOR)
  hash.update(new Uint8Array(shared.sharedBinBuffer))
  return hash.digest('hex')
}

/**
 * Computes the canonical SHA-256 hex digest directly from a `drlgBundleDir` on disk
 * (supporting `.gz` fallbacks) and immediately releases the buffers so a Control Plane
 * process retains 0 MB of DRLG memory while still enforcing cluster-wide DRLG parity.
 */
export function computeDrlgDirHash(drlgBundleDir: string): string {
  const absDir = resolve(drlgBundleDir)
  const manifestRaw = readFileWithGzipFallback(absDir, 'drlg-bundle.json')
  const binRaw = readFileWithGzipFallback(absDir, 'drlg-bundle.bin')
  if (binRaw.bytes.byteLength === 0) {
    throw new Error('Invalid drlg-bundle.bin: binary data is empty')
  }
  const manifestJson = manifestRaw.bytes.toString('utf8')
  validateManifestJson(manifestJson)
  const hash = createHash('sha256')
  hash.update(manifestJson, 'utf8')
  hash.update(HASH_SEPARATOR)
  hash.update(binRaw.bytes)
  return hash.digest('hex')
}
