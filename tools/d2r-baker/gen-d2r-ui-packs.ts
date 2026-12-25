#!/usr/bin/env tsx
/**
 * D2R HD Static UI & Icons Pack Generator (`tools/d2r-baker/gen-d2r-ui-packs.ts`).
 *
 * Orchestrates baking `public/d2r-ui/` independently from the 3D/VFX pack (`public/d2r/`).
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

function parseArgs(argv: readonly string[]): {
  outRoot: string
  d2rDir: string
  indexOnly: boolean
  uiOnly: boolean
  iconsOnly: boolean
  skillsOnly: boolean
  phases: string[]
} {
  let outRoot = 'public/d2r-ui'
  let d2rDir = process.env.D2R_DATA_DIR?.trim() || join(homedir(), 'd2r-data', 'extracted-hd')
  let indexOnly = false
  let uiOnly = false
  let iconsOnly = false
  let skillsOnly = false
  const phases: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--out-root' && argv[i + 1]) {
      outRoot = argv[++i]!
    } else if (a === '--d2r-dir' && argv[i + 1]) {
      d2rDir = argv[++i]!
    } else if (a === '--index-only') {
      indexOnly = true
    } else if (a === '--ui-only') {
      uiOnly = true
    } else if (a === '--icons-only') {
      iconsOnly = true
    } else if (a === '--skills-only') {
      skillsOnly = true
    } else if (a === '--phase' && argv[i + 1]) {
      phases.push(argv[++i]!)
    }
  }
  return { outRoot: resolve(outRoot), d2rDir: resolve(d2rDir), indexOnly, uiOnly, iconsOnly, skillsOnly, phases }
}

export function writeD2rUiIndex(outRoot: string): void {
  mkdirSync(outRoot, { recursive: true })
  const opt = (rel: string): string | undefined => (existsSync(join(outRoot, rel)) ? rel : undefined)
  const index = {
    schema: 1,
    version: '1.0.0-d2r-ui',
    generatedAt: new Date().toISOString(),
    ...(opt('icons/items-hd.json') ? { itemIconsManifest: 'icons/items-hd.json' } : {}),
    ...(opt('skills/skills-hd.json') ? { skillIconsManifest: 'skills/skills-hd.json' } : {}),
    ...(opt('skill-panels/manifest.json') ? { skillPanelsManifest: 'skill-panels/manifest.json' } : {}),
    ...(opt('sheets/manifest.json') ? { sheetsManifest: 'sheets/manifest.json' } : {}),
    ...(opt('cursors/manifest.json') ? { cursorsManifest: 'cursors/manifest.json' } : {}),
    ...(opt('atlases/manifest.json') ? { atlasesManifest: 'atlases/manifest.json' } : {}),
    ...(opt('automap/manifest.json') ? { automapManifest: 'automap/manifest.json' } : {}),
    ...(opt('frontend/manifest.json') ? { frontendManifest: 'frontend/manifest.json' } : {}),
  }
  writeFileSync(join(outRoot, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

function main(): void {
  const args = parseArgs(process.argv.slice(2))
  mkdirSync(args.outRoot, { recursive: true })
  const bakerDir = resolve(import.meta.dirname)
  const runAll = !args.indexOnly && !args.uiOnly && !args.iconsOnly && !args.skillsOnly

  if (runAll || args.iconsOnly) {
    execFileSync(
      'python3',
      [join(bakerDir, 'bake_d2r_icons.py'), '--d2r-dir', args.d2rDir, '--out-dir', join(args.outRoot, 'icons')],
      { stdio: 'inherit' },
    )
  }
  if (runAll || args.skillsOnly) {
    execFileSync(
      'python3',
      [join(bakerDir, 'bake_d2r_skills.py'), '--d2r-dir', args.d2rDir, '--out-root', args.outRoot],
      { stdio: 'inherit' },
    )
  }
  if ((runAll || args.uiOnly) && existsSync(join(bakerDir, 'bake_d2r_ui.py'))) {
    const pyArgs = [join(bakerDir, 'bake_d2r_ui.py'), '--d2r-dir', args.d2rDir, '--out-root', args.outRoot]
    for (const p of args.phases) {
      pyArgs.push('--phase', p)
    }
    execFileSync('python3', pyArgs, { stdio: 'inherit' })
  }

  writeD2rUiIndex(args.outRoot)
  console.log(`[pack:d2r-ui] Wrote ${join(args.outRoot, 'index.json')}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
