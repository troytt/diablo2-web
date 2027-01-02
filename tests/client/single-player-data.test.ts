import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bakeExcelTables } from '../../src/baker/packers/pack-excel-tables.ts'
import { getSharedDataRegistry } from '../../src/common/data/data-registry.ts'
import { REGISTRY_FILES, registryFileOf } from '../../src/common/data/registry-files.ts'

const MPQS = 'samples/d2'

describe('Single Player data tables', () => {
  it('keeps the dead browser loader single-player-data.ts removed', () => {
    expect(existsSync(join(process.cwd(), 'src', 'client', 'session', 'single-player-data.ts'))).toBe(false)
  })

  it.skipIf(!existsSync(join(MPQS, 'd2data.mpq')))('bakes the Excel tables consumed by baker/tests into D2DataRegistry', { timeout: 60_000 }, async () => {
    const out = mkdtempSync(join(tmpdir(), 'excel-'))
    try {
      expect(await bakeExcelTables(MPQS, out)).toBe(REGISTRY_FILES.size)
      const dir = join(out, 'packs', 'excel')
      const registry = getSharedDataRegistry({
        readBytes: (path) => {
          const full = join(dir, registryFileOf(path))
          return existsSync(full) ? new Uint8Array(readFileSync(full)) : null
        },
      })
      expect(registry.getSkillById(47)?.skill).toBe('Fire Ball')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
