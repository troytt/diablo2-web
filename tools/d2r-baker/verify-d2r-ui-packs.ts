#!/usr/bin/env tsx
/**
 * Strict verifier for a baked D2R HD Static UI & Icons pack (`public/d2r-ui/`).
 *
 * Usage:
 *   npm run verify:d2r-ui -- public/d2r-ui
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import {
  validateD2rHdItemIconsManifest,
  validateD2rHdSkillPanelsManifest,
  validateD2rUiAtlasesManifest,
  validateD2rUiAutomapManifest,
  validateD2rUiCatalogIndex,
  validateD2rUiCursorsManifest,
  validateD2rUiFrontendManifest,
  validateD2rUiSheetsManifest,
  type D2rUiSheetEntry,
} from '../../src/common/ui/d2r-ui-assets.ts'

const MAX_SHEET_BYTES = 2 * 1024 * 1024
const MAX_ATLAS_BYTES = 4 * 1024 * 1024
const MAX_CURSOR_BYTES = 512 * 1024

function resolveContained(baseDir: string, rel: string, label: string): string {
  const absBase = resolve(baseDir)
  const prefix = absBase.endsWith(sep) ? absBase : `${absBase}${sep}`
  const target = resolve(absBase, rel)
  if (!target.startsWith(prefix)) {
    throw new Error(`${label}: path "${rel}" escapes ${absBase}`)
  }
  return target
}

function readJson(filePath: string, label: string): unknown {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new Error(`${label}: missing file ${filePath}`)
  }
  return JSON.parse(readFileSync(filePath, 'utf8')) as unknown
}

function assertWebpFile(filePath: string, maxBytes: number, label: string): number {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new Error(`${label}: missing WebP file ${filePath}`)
  }
  const size = statSync(filePath).size
  if (size < 12) throw new Error(`${label}: truncated file (${String(size)} bytes)`)
  if (size > maxBytes) {
    throw new Error(`${label}: file (${String(size)} bytes) exceeds budget ${String(maxBytes)}`)
  }
  const buf = readFileSync(filePath)
  const isRiffWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  if (!isRiffWebp && !isPng) {
    throw new Error(`${label}: expected WebP or PNG header in ${filePath}`)
  }
  return size
}

function verifySheet(manifestAbs: string, key: string, entry: D2rUiSheetEntry, maxBytes: number): number {
  const abs = resolveContained(dirname(manifestAbs), entry.file, `sheet.${key}`)
  return assertWebpFile(abs, maxBytes, `sheet.${key}`)
}

export interface D2rUiVerifySummary {
  readonly dir: string
  readonly itemIcons: number
  readonly skillIcons: number
  readonly skillPanels: number
  readonly sheets: number
  readonly cursors: number
  readonly atlases: number
  readonly automap: number
  readonly frontend: number
  readonly totalBytes: number
}

export function verifyD2rUiPack(packDir: string): D2rUiVerifySummary {
  const root = resolve(packDir)
  const indexAbs = resolveContained(root, 'index.json', 'index')
  const index = validateD2rUiCatalogIndex(readJson(indexAbs, 'index'))
  let totalBytes = statSync(indexAbs).size
  const counted = new Set<string>([indexAbs])
  const addBytes = (abs: string, bytes: number): void => {
    if (!counted.has(abs)) {
      counted.add(abs)
      totalBytes += bytes
    }
  }

  let itemIcons = 0
  if (index.itemIconsManifest) {
    const mAbs = resolveContained(root, index.itemIconsManifest, 'itemIconsManifest')
    const m = validateD2rHdItemIconsManifest(readJson(mAbs, 'itemIconsManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const p of m.pages) {
      const pAbs = p.file.includes('/')
        ? resolveContained(root, p.file, 'itemIconPage')
        : resolveContained(dirname(mAbs), p.file, 'itemIconPage')
      addBytes(pAbs, assertWebpFile(pAbs, MAX_ATLAS_BYTES, `itemIconPage:${p.file}`))
    }
    itemIcons = Object.keys(m.rects).length
  }

  let skillIcons = 0
  if (index.skillIconsManifest) {
    const mAbs = resolveContained(root, index.skillIconsManifest, 'skillIconsManifest')
    const m = validateD2rHdItemIconsManifest(readJson(mAbs, 'skillIconsManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const p of m.pages) {
      const pAbs = p.file.includes('/')
        ? resolveContained(root, p.file, 'skillIconPage')
        : resolveContained(dirname(mAbs), p.file, 'skillIconPage')
      addBytes(pAbs, assertWebpFile(pAbs, MAX_ATLAS_BYTES, `skillIconPage:${p.file}`))
    }
    skillIcons = Object.keys(m.rects).length
  }

  let skillPanels = 0
  if (index.skillPanelsManifest) {
    const mAbs = resolveContained(root, index.skillPanelsManifest, 'skillPanelsManifest')
    const m = validateD2rHdSkillPanelsManifest(readJson(mAbs, 'skillPanelsManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    const dir = dirname(mAbs)
    for (const rel of [m.shared.panelBg.file, m.shared.treeBg.file, m.shared.closeBtn.file]) {
      const fAbs = resolveContained(dir, rel, 'skillPanelShared')
      addBytes(fAbs, assertWebpFile(fAbs, MAX_SHEET_BYTES, `skillPanelShared:${rel}`))
    }
    for (const [cls, entry] of Object.entries(m.classes)) {
      if (!entry) continue
      for (const rel of entry.tabs) {
        const fAbs = resolveContained(dir, rel, `skillPanel:${cls}`)
        addBytes(fAbs, assertWebpFile(fAbs, MAX_SHEET_BYTES, `skillPanel:${cls}:${rel}`))
        skillPanels += 1
      }
    }
  }

  let sheets = 0
  if (index.sheetsManifest) {
    const mAbs = resolveContained(root, index.sheetsManifest, 'sheetsManifest')
    const m = validateD2rUiSheetsManifest(readJson(mAbs, 'sheetsManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const [k, entry] of Object.entries(m.sheets)) {
      const fAbs = resolveContained(dirname(mAbs), entry.file, `sheet.${k}`)
      addBytes(fAbs, verifySheet(mAbs, k, entry, MAX_SHEET_BYTES))
      sheets += 1
    }
  }

  let cursors = 0
  if (index.cursorsManifest) {
    const mAbs = resolveContained(root, index.cursorsManifest, 'cursorsManifest')
    const m = validateD2rUiCursorsManifest(readJson(mAbs, 'cursorsManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const [k, entry] of Object.entries(m.cursors)) {
      if (!entry) continue
      const fAbs = resolveContained(dirname(mAbs), entry.file, `cursor.${k}`)
      addBytes(fAbs, assertWebpFile(fAbs, MAX_CURSOR_BYTES, `cursor.${k}`))
      cursors += 1
    }
  }

  let atlases = 0
  if (index.atlasesManifest) {
    const mAbs = resolveContained(root, index.atlasesManifest, 'atlasesManifest')
    const m = validateD2rUiAtlasesManifest(readJson(mAbs, 'atlasesManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const k of ['quests', 'portraits'] as const) {
      const entry = m[k]
      if (!entry) continue
      const fAbs = resolveContained(dirname(mAbs), entry.file, `atlas.${k}`)
      addBytes(fAbs, verifySheet(mAbs, k, entry, MAX_ATLAS_BYTES))
      atlases += 1
    }
  }

  let automap = 0
  if (index.automapManifest) {
    const mAbs = resolveContained(root, index.automapManifest, 'automapManifest')
    const m = validateD2rUiAutomapManifest(readJson(mAbs, 'automapManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const [k, entry] of Object.entries(m.atlases)) {
      const fAbs = resolveContained(dirname(mAbs), entry.file, `automap.${k}`)
      addBytes(fAbs, verifySheet(mAbs, k, entry, MAX_ATLAS_BYTES))
      automap += 1
    }
  }

  let frontend = 0
  if (index.frontendManifest) {
    const mAbs = resolveContained(root, index.frontendManifest, 'frontendManifest')
    const m = validateD2rUiFrontendManifest(readJson(mAbs, 'frontendManifest'))
    addBytes(mAbs, statSync(mAbs).size)
    for (const [k, entry] of Object.entries(m.images)) {
      const fAbs = resolveContained(dirname(mAbs), entry.file, `frontend.${k}`)
      addBytes(fAbs, verifySheet(mAbs, k, entry, MAX_SHEET_BYTES))
      frontend += 1
    }
  }

  return { dir: root, itemIcons, skillIcons, skillPanels, sheets, cursors, atlases, automap, frontend, totalBytes }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] ?? 'public/d2r-ui'
  const summary = verifyD2rUiPack(dir)
  console.log(
    `[verify:d2r-ui] dir=${summary.dir} ok=true itemIcons=${summary.itemIcons} skillIcons=${summary.skillIcons} skillPanels=${summary.skillPanels} sheets=${summary.sheets} cursors=${summary.cursors} atlases=${summary.atlases} automap=${summary.automap} frontend=${summary.frontend} totalBytes=${summary.totalBytes}`,
  )
}
