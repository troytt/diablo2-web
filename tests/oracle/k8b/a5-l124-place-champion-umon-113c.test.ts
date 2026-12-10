/**
 * `[#2083]` data pin: Act 5 `L124` Halls of Vaught reaches `Levels.txt` `umon` in Normal through a
 * DS1 monster preset, independent of `MonUMin` / `MonUMax`.
 *
 * `D2Game.dll:0x6FC67CF0` (preset monster spawner, a separate function from the room-population
 * routine that owns the `0x6FCFF080` elite roll) dispatches `MonPlace` index `3`
 * (`place_champion`) through jump-table slot `0x6FC68220 -> 0x6FC67FA9`, which calls
 * `0x6FCFF4A0` with `eax = 1` (`0x6FC67FC2: mov eax,0x1`). In Normal that reads
 * `LevelsTxt.wUMon[rand % nNumUMon]`. All four `Act 5 - Temple Final Room` DS1s carry one such
 * preset, so `546:putriddefiler1` (in `umon` only on `L124`) can spawn there; the `L122` / `L123`
 * maze DS1s carry none, so their `umon`-only classes (`437`, `438`, `545`) stay unreachable.
 */
import { describe, expect, it } from 'vitest'

import { getSharedMountedArchives } from '../../../src/baker/mpq-archive-source.ts'
import { decodeDs1 } from '../../../src/common/formats/ds1.ts'

function readTable(name: string): string[][] {
  return getSharedMountedArchives()
    .readText(`data\\global\\excel\\${name}`)
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split('\t'))
}

function act5PresetNames(): string[] {
  const names: string[] = []
  for (const row of readTable('MonPreset.txt').slice(1)) {
    if (row[0] === '5') names.push(row[1] ?? '')
  }
  return names
}

function presetNamesOfLvlPrest(lvlPrestName: string, presets: readonly string[]): string[][] {
  const table = readTable('LvlPrest.txt')
  const header = table[0]!
  const row = table.find((r) => r[0] === lvlPrestName)
  if (row === undefined) throw new Error(`LvlPrest.txt has no row "${lvlPrestName}"`)
  const perFile: string[][] = []
  for (let i = 1; i <= 6; i++) {
    const file = row[header.indexOf(`File${String(i)}`)]
    if (file === undefined || file === '' || file === '0') continue
    const ds1 = decodeDs1(
      getSharedMountedArchives().readBytes(`data\\global\\tiles\\${file.replace(/\//g, '\\')}`),
    )
    perFile.push(
      ds1.objects.filter((o) => o.type === 1).map((o) => presets[o.id] ?? `#${String(o.id)}`),
    )
  }
  return perFile
}

describe('[#2083] L124 place_champion preset reaches umon in Normal', () => {
  it('Levels.txt: L122..L124 have no Normal elite-pack budget and L124 umon adds putriddefiler1', () => {
    const table = readTable('Levels.txt')
    const header = table[0]!
    const col = (name: string): number => header.indexOf(name)
    const byId = new Map(table.slice(1).map((r) => [Number(r[col('Id')]), r]))
    for (const id of [122, 123, 124]) {
      const row = byId.get(id)!
      expect(Number(row[col('MonUMin')] ?? 0) || 0).toBe(0)
      expect(Number(row[col('MonUMax')] ?? 0) || 0).toBe(0)
    }
    const l124 = byId.get(124)!
    const mon = [1, 2, 3].map((i) => l124[col(`mon${String(i)}`)])
    const umon = [1, 2, 3].map((i) => l124[col(`umon${String(i)}`)])
    expect(mon).toEqual(['minion6', 'succubus4', 'putriddefiler2'])
    expect(umon).toEqual(['minion6', 'succubus4', 'putriddefiler1'])
    const l123 = byId.get(123)!
    expect([1, 2, 3].map((i) => l123[col(`umon${String(i)}`)])).toContain('baaltaunt')
  })

  it('MonPlace index 3 is place_champion and Act 5 MonPreset exposes it', () => {
    const monPlace = readTable('MonPlace.txt')
      .slice(1)
      .map((r) => r[0])
    expect(monPlace[3]).toBe('place_champion')
    expect(act5PresetNames()).toContain('place_champion')
  })

  it('every Temple Final Room DS1 carries exactly one place_champion preset', () => {
    const presets = act5PresetNames()
    const perFile = presetNamesOfLvlPrest('Act 5 - Temple Final Room', presets)
    expect(perFile).toHaveLength(4)
    for (const names of perFile) {
      expect(names.filter((n) => n === 'place_champion')).toHaveLength(1)
    }
  })

  it('no L122 / L123 maze DS1 carries a place_champion, place_unique_pack or baaltaunt preset', () => {
    const presets = act5PresetNames()
    const rows = readTable('LvlPrest.txt')
      .map((r) => r[0] ?? '')
      .filter((name) => /^Act 5 - Temple (NE|NW|SE|SW)/.test(name))
    expect(rows.length).toBeGreaterThanOrEqual(11)
    for (const name of rows) {
      for (const names of presetNamesOfLvlPrest(name, presets)) {
        expect(names).not.toContain('place_champion')
        expect(names).not.toContain('place_unique_pack')
        expect(names).not.toContain('baaltaunt')
      }
    }
  })
})
