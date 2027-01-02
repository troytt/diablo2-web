/**
 * @file tools/perf/bench-bundle.ts
 * Suite A: Production bundle & startup footprint audit reading `dist/` and `dist/play.html`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { round, type BundleBenchmarkResult, type BundleChunkInfo } from './benchmark-types.ts'

const KERNEL_CHUNK_RE =
  /sparse-memory|d2gs-kernel-bridge|local-kernel-d2gs|loopback-adapter-impl|loopback-kernel-worker|d2kern-loopback-worker|c2s-dispatch/

function walkFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      walkFiles(full, out)
    } else if (st.isFile()) {
      out.push(full)
    }
  }
}

export function runBundleBenchmark(distDir: string): BundleBenchmarkResult {
  const absDist = resolve(distDir)
  const playHtmlPath = join(absDist, 'play.html')
  if (!existsSync(playHtmlPath)) {
    throw new Error(`Missing production build at ${playHtmlPath}; run "npm run build" first.`)
  }

  const html = readFileSync(playHtmlPath, 'utf8')
  const eagerSet = new Set<string>()
  const linkRe = /(?:src|href)="(\.?\/?assets\/[^"]+\.js)"/g
  let match: RegExpExecArray | null
  while ((match = linkRe.exec(html)) !== null) {
    const rel = match[1]!.replace(/^\.\//, '').replace(/^\//, '')
    eagerSet.add(rel)
  }

  const assetsDir = join(absDist, 'assets')
  const assetFiles: string[] = []
  walkFiles(assetsDir, assetFiles)
  assetFiles.sort()

  const chunks: BundleChunkInfo[] = []
  let eagerJsRawBytes = 0
  let eagerJsGzipBytes = 0
  let lazyJsRawBytes = 0
  let lazyJsGzipBytes = 0
  let eagerJsCount = 0
  let lazyJsCount = 0
  const eagerKernelChunks: string[] = []
  let bakedUiMetaJson: { readonly file: string; readonly rawKB: number; readonly gzipKB: number } | null = null

  for (const full of assetFiles) {
    const rel = relative(absDist, full).replace(/\\/g, '/')
    if (rel.endsWith('.js')) {
      const buf = readFileSync(full)
      const gz = gzipSync(buf, { level: 9 })
      const eager = eagerSet.has(rel)
      chunks.push({
        file: rel,
        rawKB: round(buf.byteLength / 1000, 2),
        gzipKB: round(gz.byteLength / 1000, 2),
        eager,
      })
      if (eager) {
        eagerJsCount++
        eagerJsRawBytes += buf.byteLength
        eagerJsGzipBytes += gz.byteLength
        if (KERNEL_CHUNK_RE.test(rel)) {
          eagerKernelChunks.push(rel)
        }
      } else {
        lazyJsCount++
        lazyJsRawBytes += buf.byteLength
        lazyJsGzipBytes += gz.byteLength
      }
    } else if (/^assets\/baked-ui-meta[^/]*\.json$/.test(rel)) {
      const buf = readFileSync(full)
      const gz = gzipSync(buf, { level: 9 })
      bakedUiMetaJson = {
        file: rel,
        rawKB: round(buf.byteLength / 1000, 2),
        gzipKB: round(gz.byteLength / 1000, 2),
      }
    }
  }

  const workerPath = join(absDist, 'd2kern-loopback-worker.js')
  let workerChunk: { readonly file: string; readonly rawKB: number; readonly gzipKB: number } | null = null
  if (existsSync(workerPath)) {
    const buf = readFileSync(workerPath)
    const gz = gzipSync(buf, { level: 9 })
    workerChunk = {
      file: 'd2kern-loopback-worker.js',
      rawKB: round(buf.byteLength / 1000, 2),
      gzipKB: round(gz.byteLength / 1000, 2),
    }
  }

  let sourceMapCount = 0
  let sourceMapBytes = 0
  const allDistFiles: string[] = []
  walkFiles(absDist, allDistFiles)
  for (const full of allDistFiles) {
    if (full.endsWith('.map')) {
      sourceMapCount++
      sourceMapBytes += statSync(full).size
    }
  }

  const topChunks = [...chunks].sort((a, b) => b.rawKB - a.rawKB).slice(0, 12)

  return {
    distDir: absDist,
    eagerJsCount,
    eagerJsRawKB: round(eagerJsRawBytes / 1000, 2),
    eagerJsGzipKB: round(eagerJsGzipBytes / 1000, 2),
    lazyJsCount,
    lazyJsRawKB: round(lazyJsRawBytes / 1000, 2),
    lazyJsGzipKB: round(lazyJsGzipBytes / 1000, 2),
    totalDistJsRawKB: round((eagerJsRawBytes + lazyJsRawBytes) / 1000, 2),
    totalDistJsGzipKB: round((eagerJsGzipBytes + lazyJsGzipBytes) / 1000, 2),
    eagerKernelChunks,
    workerChunk,
    bakedUiMetaJson,
    sourceMapCount,
    sourceMapTotalKB: round(sourceMapBytes / 1000, 2),
    topChunks,
  }
}
