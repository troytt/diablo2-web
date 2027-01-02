#!/usr/bin/env npx tsx
/**
 * Diablo II: Resurrected HD Skill & Spell VFX Pack Orchestrator (`tools/d2r-baker/gen-d2r-vfx-packs.ts`).
 *
 * Strictly decoupled from `d2r-models` and `d2r-ui`. Exports the canonical 1.13c
 * missile/overlay/monster/skill/level tables to a temporary manifest, invokes the
 * PopcornFX v2 compiler & texture/mesh baker (`bake_d2r_vfx.py`) across all 13 packs
 * (`common`, `ama`..`sor`, `act1`..`act5`) under `public/d2r-vfx/`, and validates the
 * emitted Schema v2 catalog.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OVERLAY_TXT_ROWS } from '../../src/common/data/overlay-txt-rows.ts'
import { SKILLS_BY_ID } from '../../src/common/data/skills-catalog.ts'
import {
  validateD2rVfxCatalogManifest,
  type D2rVfxCatalogManifest,
} from '../../src/common/d2r-vfx/vfx-manifest.ts'
import { CANONICAL_113C_MISSILES } from '../../src/common/skills/missiles-data.ts'
import { SKILL_CLIENT_ROWS_113C } from '../../src/common/skills/skill-client-113c.ts'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import { CANONICAL_LEVEL_MONSTER_PLANS } from './level-monster-plans.ts'
import { hydrateNodeExternalData } from '../lib/hydrate-external-data.ts'
import { CANONICAL_LEVEL_LIGHTING } from '../../src/common/world/levels-meta.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
hydrateNodeExternalData()
const BAKE_VFX_PY = join(THIS_DIR, 'bake_d2r_vfx.py')

export interface GenerateD2rVfxOptions {
  readonly group: string
  readonly d2rDir?: string | undefined
  readonly outDir: string
  readonly bcdecBin?: string | undefined
  readonly clean?: boolean | undefined
}

function resolveD2rDir(explicit?: string): string {
  const candidate = explicit?.trim() || process.env.D2R_DATA_DIR?.trim() || join(homedir(), 'd2r-data')
  const abs = resolve(candidate)
  if (!existsSync(abs)) {
    throw new Error(`D2R data directory does not exist: ${abs} (pass --d2r-dir or set D2R_DATA_DIR)`)
  }
  return abs
}

function buildCanonical113cTablesPayload(): Record<string, unknown> {
  const missiles: Array<Record<string, unknown>> = []
  for (const [key, row] of Object.entries(CANONICAL_113C_MISSILES)) {
    const subs: string[] = []
    const candidates: ReadonlyArray<string | undefined> = [
      row.explosionMissile,
      row.hitSubMissile1,
      row.cltSubMissile1,
      row.cltSubMissile2,
      row.cltSubMissile3,
      row.cltHitSubMissile1,
      row.cltHitSubMissile2,
      row.cltHitSubMissile3,
      row.cltHitSubMissile4,
    ]
    for (let i = 0; i < candidates.length; i += 1) {
      const s = candidates[i]
      if (typeof s === 'string' && s.length > 0 && !subs.includes(s)) subs.push(s)
    }
    missiles.push({
      key,
      id: row.id,
      celFile: row.celFile ?? '',
      subMissiles: subs,
    })
  }

  const overlays = OVERLAY_TXT_ROWS.map((row, idx) => ({
    id: idx,
    name: row.name,
    filename: row.filename,
  }))

  const monsters = MONSTATS_113C_ROWS.map((row) => {
    const modeMissiles: string[] = []
    for (const val of Object.values(row.modeMissiles ?? {})) {
      if (typeof val === 'string' && val.length > 0) modeMissiles.push(val)
    }
    return {
      hcIdx: row.hcIdx,
      id: row.id,
      baseId: row.baseId,
      code: row.code,
      tc0: row.tc[0] ?? '',
      skills: row.skills.map((s) => s.skillId),
      modeMissiles,
    }
  })

  const levelActById = new Map<number, number>()
  for (const meta of Object.values(CANONICAL_LEVEL_LIGHTING)) {
    levelActById.set(meta.id, meta.act)
  }
  const monActs: Record<string, number[]> = {}
  for (const plan of Object.values(CANONICAL_LEVEL_MONSTER_PLANS)) {
    const act = levelActById.get(plan.id)
    if (act === undefined) continue
    for (let i = 0; i < plan.pool.length; i += 1) {
      const mid = plan.pool[i]!.toLowerCase()
      const existing = monActs[mid]
      if (existing === undefined) {
        monActs[mid] = [act]
      } else if (!existing.includes(act)) {
        existing.push(act)
      }
    }
  }

  const skills = Object.values(SKILLS_BY_ID).map((s) => ({
    id: s.id,
    name: s.name,
    classCode: s.classCode,
  }))

  return {
    missiles,
    overlays,
    monsters,
    skillClient: SKILL_CLIENT_ROWS_113C,
    skills,
    monActs,
  }
}

function runPythonScript(scriptPath: string, args: readonly string[]): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('python3', [scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdout += text
      process.stdout.write(text)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr += text
      process.stderr.write(text)
    })
    child.on('error', (err) => {
      rejectPromise(err)
    })
    child.on('close', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`python3 ${scriptPath} exited with code ${String(code)}\n${stderr}`))
        return
      }
      resolvePromise(stdout)
    })
  })
}

export async function generateD2rVfxPack(options: GenerateD2rVfxOptions): Promise<D2rVfxCatalogManifest> {
  const d2rRoot = resolveD2rDir(options.d2rDir)
  const outAbs = resolve(options.outDir)
  mkdirSync(outAbs, { recursive: true })

  const tempDir = mkdtempSync(join(tmpdir(), 'd2r-vfx-tables-'))
  const tablesJsonPath = join(tempDir, 'tables-113c.json')
  try {
    writeFileSync(tablesJsonPath, JSON.stringify(buildCanonical113cTablesPayload()), 'utf8')
    const args = [
      '--d2r-dir',
      d2rRoot,
      '--out',
      outAbs,
      '--group',
      options.group,
      '--tables-json',
      tablesJsonPath,
    ]
    if (options.bcdecBin) {
      args.push('--bcdec-bin', resolve(options.bcdecBin))
    }
    const shouldClean = options.clean ?? options.group === 'all'
    if (shouldClean) {
      args.push('--clean')
    }

    await runPythonScript(BAKE_VFX_PY, args)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }

  const catalogPath = join(outAbs, 'catalog.json')
  if (!existsSync(catalogPath)) {
    throw new Error(`bake_d2r_vfx.py did not emit ${catalogPath}`)
  }
  return validateD2rVfxCatalogManifest(JSON.parse(readFileSync(catalogPath, 'utf8')))
}

interface ParsedCliArgs {
  readonly group: string
  readonly d2rDir?: string | undefined
  readonly outDir: string
  readonly bcdecBin?: string | undefined
  readonly clean?: boolean | undefined
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let group = 'all'
  let d2rDir: string | undefined
  let outDir = resolve(process.cwd(), 'public/d2r-vfx')
  let bcdecBin: string | undefined
  let clean: boolean | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg.startsWith('--group=')) {
      group = arg.slice('--group='.length)
    } else if (arg === '--group' && argv[i + 1]) {
      group = argv[i + 1]!
      i += 1
    } else if (arg.startsWith('--d2r-dir=')) {
      d2rDir = arg.slice('--d2r-dir='.length)
    } else if (arg === '--d2r-dir' && argv[i + 1]) {
      d2rDir = argv[i + 1]!
      i += 1
    } else if (arg.startsWith('--out=')) {
      outDir = resolve(arg.slice('--out='.length))
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = resolve(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith('--bcdec-bin=')) {
      bcdecBin = arg.slice('--bcdec-bin='.length)
    } else if (arg === '--bcdec-bin' && argv[i + 1]) {
      bcdecBin = argv[i + 1]!
      i += 1
    } else if (arg === '--clean') {
      clean = true
    } else if (arg === '--no-clean') {
      clean = false
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return { group, d2rDir, outDir, bcdecBin, clean }
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  return resolve(entry) === resolve(fileURLToPath(import.meta.url))
}

async function runCli(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2))
  const catalog = await generateD2rVfxPack(parsed)
  console.log(
    `[pack:d2r-vfx] Baked group=${parsed.group} -> ${parsed.outDir} ` +
      `(packs=${String(Object.keys(catalog.packs).length)}, ` +
      `missiles=${String(Object.keys(catalog.missiles).length)}, ` +
      `overlays=${String(Object.keys(catalog.overlays).length)}, ` +
      `monsters=${String(Object.keys(catalog.monsters ?? {}).length)}, ` +
      `monsterTimelines=${String(Object.keys(catalog.monsterTimelines ?? {}).length)}, ` +
      `playerStates=${String(Object.keys(catalog.playerStates ?? {}).length)}, ` +
      `playerTimelines=${String(Object.keys(catalog.playerTimelines ?? {}).length)})`,
  )
}

if (isMainModule()) {
  runCli().catch((err: unknown) => {
    console.error(`[pack:d2r-vfx] ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
