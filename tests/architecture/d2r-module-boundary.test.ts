/**
 * Architectural boundary guard enforcing strict decoupling between `d2r-vfx` and
 * `d2r-ui`, preventing DOM/client leaks into `src/common/d2r-vfx`, and asserting
 * that removed `d2r-models` and `d2r-env` module directories do not exist.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')

function collectTsFiles(dirs: readonly string[]): string[] {
  const out: string[] = []
  const visit = (absDir: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(absDir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(absDir, name)
      const st = statSync(full)
      if (st.isDirectory()) {
        visit(full)
      } else if (name.endsWith('.ts') || name.endsWith('.tsx')) {
        out.push(full)
      }
    }
  }
  for (const rel of dirs) {
    visit(join(REPO_ROOT, rel))
  }
  return out
}

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

function extractRelativeImports(fileAbs: string): string[] {
  const src = readFileSync(fileAbs, 'utf8')
  const specifiers: string[] = []
  let match: RegExpExecArray | null
  IMPORT_RE.lastIndex = 0
  while ((match = IMPORT_RE.exec(src)) !== null) {
    const spec = match[1] ?? match[2]
    if (spec && spec.startsWith('.')) {
      const resolved = resolve(dirname(fileAbs), spec)
      specifiers.push(relative(REPO_ROOT, resolved).replace(/\\/g, '/'))
    }
  }
  return specifiers
}

describe('D2R module decoupling boundaries', () => {
  const VFX_DIRS = ['src/common/d2r-vfx', 'src/client/render/d2r-vfx'] as const
  const UI_DIRS = ['src/common/ui', 'src/client/ui'] as const
  const ALLOWED_SHARED_UI_HELPERS = new Set(['src/common/ui/d2r-path-utils.ts'])

  it('asserts removed d2r-models and d2r-env module directories do not exist', () => {
    for (const removedDir of [
      'src/common/d2r-models',
      'src/client/render/d2r-models',
      'src/common/d2r-env',
      'src/client/render/d2r-env',
    ]) {
      expect(existsSync(join(REPO_ROOT, removedDir)), `${removedDir} must not exist`).toBe(false)
    }
  })

  it('forbids d2r-vfx from importing anything in d2r-ui runtime or removed d2r-models/d2r-env paths', () => {
    const files = collectTsFiles(VFX_DIRS)
    expect(files.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const f of files) {
      const relF = relative(REPO_ROOT, f).replace(/\\/g, '/')
      for (const imp of extractRelativeImports(f)) {
        if (ALLOWED_SHARED_UI_HELPERS.has(imp)) continue
        if (
          imp.startsWith('src/common/d2r-env/') ||
          imp.startsWith('src/client/render/d2r-env/') ||
          imp.startsWith('src/common/d2r-models/') ||
          imp.startsWith('src/client/render/d2r-models/') ||
          imp.startsWith('src/common/ui/d2r-') ||
          imp.startsWith('src/client/ui/d2r-')
        ) {
          violations.push(`${relF} -> ${imp}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('forbids d2r-ui from importing anything in d2r-vfx', () => {
    const uiFiles = collectTsFiles(UI_DIRS).filter((f) =>
      relative(REPO_ROOT, f).replace(/\\/g, '/').includes('/d2r-'),
    )
    expect(uiFiles.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const f of uiFiles) {
      const relF = relative(REPO_ROOT, f).replace(/\\/g, '/')
      for (const imp of extractRelativeImports(f)) {
        if (
          imp.startsWith('src/common/d2r-vfx/') ||
          imp.startsWith('src/client/render/d2r-vfx/')
        ) {
          violations.push(`${relF} -> ${imp}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('forbids src/common/d2r-vfx from importing DOM/client modules', () => {
    const files = collectTsFiles(['src/common/d2r-vfx'])
    expect(files.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const f of files) {
      const relF = relative(REPO_ROOT, f).replace(/\\/g, '/')
      for (const imp of extractRelativeImports(f)) {
        if (imp.startsWith('src/client/')) {
          violations.push(`${relF} -> ${imp}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
