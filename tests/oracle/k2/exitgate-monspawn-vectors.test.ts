import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import { evaluateMonSpawnVector113c } from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts'
import {
  createK2DatatblsMemory113c,
  MONSPAWN_RECORD_SIZE,
  parseMonSpawnVectors,
  verifyMonSpawnVectors,
} from '../../../tools/oracle/vectors/monspawn-vector.ts'
import { D2TV_MAGIC } from '../../../tools/oracle/vectors/vector-format.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const FIXTURE_GZ_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k2/monspawn-113c.d2tv.gz')
const EMITTER_C_PATH = resolve(REPO_ROOT, 'tools/oracle/vectors/monspawn-emitter.c')
const EVALUATORS_TS_PATH = resolve(REPO_ROOT, 'src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts')
const PINNED_RAW_SHA256 = 'f90396f8347f225cf38817c700293493b12105b2a5a216d8513c2026a233f5b3'
const EMPTY_SHA256 = createHash('sha256').update(new Uint8Array(0)).digest('hex')

/** All 136 Diablo II v1.13c levels (`1..136`), including all 38 Act 1 wilderness/dungeon levels (`2..39`). */
const ALL_136_LEVEL_IDS = Array.from({ length: 136 }, (_, i) => i + 1)
const ACT1_WILDERNESS_DUNGEON_LEVELS = Array.from({ length: 38 }, (_, i) => i + 2)
/** Exact 11 levels with `MonDen == 0` across all 3 difficulties (`Levels.txt`). */
const EMPTY_11_LEVEL_IDS = [1, 20, 40, 50, 75, 103, 109, 120, 121, 132, 136]
const EMPTY_11_SET = new Set(EMPTY_11_LEVEL_IDS)
const SPAWNABLE_125_LEVEL_IDS = ALL_136_LEVEL_IDS.filter(id => !EMPTY_11_SET.has(id))
const ACT1_SPAWNABLE_37_LEVEL_IDS = ACT1_WILDERNESS_DUNGEON_LEVELS.filter(id => !EMPTY_11_SET.has(id))

describe('[K2] Exit-Gate MONSPAWN D2TV binary vector suite (v1.13c unhooked 0x6FC67A20 DLL parity)', () => {
  const gzBytes = readFileSync(FIXTURE_GZ_PATH)
  const rawBytes = new Uint8Array(gunzipSync(gzBytes))

  it('validates D2TV header, pinned SHA-256 digest, compact size, and full 136-level / Act 1..5 / 5-category / Classic+Exp coverage', () => {
    expect(statSync(FIXTURE_GZ_PATH).size).toBeLessThan(256 * 1024)

    const sha = createHash('sha256').update(rawBytes).digest('hex')
    expect(sha).toBe(PINNED_RAW_SHA256)

    const { header, records } = parseMonSpawnVectors(rawBytes)
    expect(header.magic).toBe(D2TV_MAGIC)
    expect(header.version).toBe(1)
    expect(header.kind).toBe('MONSPAWN')
    expect(header.recordSize).toBe(MONSPAWN_RECORD_SIZE)
    expect(header.recordSize).toBe(96)
    expect(header.recordCount).toBe(2448)
    expect(records.length).toBe(2448)

    // 2,448 distinct initial game seeds + canonical edge seeds on records 0..2
    const distinctSeeds = new Set(records.map(r => `${r.initGameSeedLo}:${r.initGameSeedHi}`))
    expect(distinctSeeds.size).toBe(2448)
    expect([records[0]!.initGameSeedLo, records[0]!.initGameSeedHi]).toEqual([1, 666])
    expect([records[1]!.initGameSeedLo, records[1]!.initGameSeedHi]).toEqual([0xffffffff, 0xffffffff])
    expect([records[2]!.initGameSeedLo, records[2]!.initGameSeedHi]).toEqual([0, 1])

    const levels = new Set(records.map(r => r.levelId))
    expect([...levels].sort((a, b) => a - b)).toEqual(ALL_136_LEVEL_IDS)

    for (const lvl of ACT1_WILDERNESS_DUNGEON_LEVELS) {
      expect(levels.has(lvl), `Act 1 level ${lvl} must be covered`).toBe(true)
    }

    // Every one of the 136 levels must cover 18 rounds, all 3 diffs (6 each), and all 3 room dimension profiles.
    for (const lvl of ALL_136_LEVEL_IDS) {
      const lvlRecs = records.filter(r => r.levelId === lvl)
      expect(lvlRecs.length).toBe(18)
      expect(lvlRecs.filter(r => r.difficulty === 0).length).toBe(6)
      expect(lvlRecs.filter(r => r.difficulty === 1).length).toBe(6)
      expect(lvlRecs.filter(r => r.difficulty === 2).length).toBe(6)
      const dims = new Set(lvlRecs.map(r => `${r.roomSubW}x${r.roomSubH}`))
      expect([...dims].sort()).toEqual(['40x40', '40x50', '50x40'])
    }

    const acts = new Set(
      records.map(r => {
        if (r.levelId < 40) return 1
        if (r.levelId < 75) return 2
        if (r.levelId < 103) return 3
        if (r.levelId < 109) return 4
        return 5
      }),
    )
    expect([...acts].sort()).toEqual([1, 2, 3, 4, 5])

    const players = new Set(records.map(r => r.nPlayers))
    expect([...players].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

    // Classic & Expansion coverage
    const classicRecs = records.filter(r => r.bExpansion === 0)
    const expRecs = records.filter(r => r.bExpansion === 1)
    expect(classicRecs.length).toBe(648)
    expect(expRecs.length).toBe(1800)
    expect(classicRecs.reduce((acc, r) => acc + r.spawnedTotal, 0)).toBeGreaterThanOrEqual(2_000)
    expect(expRecs.reduce((acc, r) => acc + r.spawnedTotal, 0)).toBeGreaterThanOrEqual(6_000)

    // Exact 11 empty levels: every record must have spawnedTotal === 0 and EMPTY_SHA256
    for (const lvl of EMPTY_11_LEVEL_IDS) {
      const lvlRecs = records.filter(r => r.levelId === lvl)
      for (const r of lvlRecs) {
        expect(r.spawnedTotal, `empty level ${lvl} rec#${r.index}`).toBe(0)
        expect(r.seqSha256, `empty level ${lvl} rec#${r.index} sha`).toBe(EMPTY_SHA256)
      }
    }

    // Exact 125 spawning levels and exact 37 Act 1 spawnable levels
    const spawnedLevels = new Set(records.filter(r => r.spawnedTotal > 0).map(r => r.levelId))
    expect([...spawnedLevels].sort((a, b) => a - b)).toEqual(SPAWNABLE_125_LEVEL_IDS)
    for (const lvl of ACT1_SPAWNABLE_37_LEVEL_IDS) {
      expect(spawnedLevels.has(lvl), `Act 1 spawnable level ${lvl} must spawn monsters`).toBe(true)
    }

    // Level 110 (Bloody Foothills): MonDen = [0, 650, 650] -> 0 on Normal, > 0 on NM & Hell
    const lvl110 = records.filter(r => r.levelId === 110)
    expect(lvl110.filter(r => r.difficulty === 0).every(r => r.spawnedTotal === 0)).toBe(true)
    expect(lvl110.filter(r => r.difficulty === 1).some(r => r.spawnedTotal > 0)).toBe(true)
    expect(lvl110.filter(r => r.difficulty === 2).some(r => r.spawnedTotal > 0)).toBe(true)

    // Per-record partition & hash consistency across ALL 2,448 records
    const distinctNonEmptyHashes = new Set<string>()
    let totalSpawned = 0
    let totalNormal = 0
    let totalParty = 0
    let totalUniq = 0
    let totalBossMin = 0
    let totalChamp = 0
    let a1Spawned = 0
    let a1Normal = 0
    let a1Party = 0
    let a1Uniq = 0
    let a1BossMin = 0
    let a1Champ = 0

    for (const r of records) {
      expect(r.spawnedTotal).toBe(
        r.normalPackMembers + r.partyMinions + r.uniqueBosses + r.bossMinions + r.champions,
      )
      expect(r.spawnedTotal === 0).toBe(r.seqSha256 === EMPTY_SHA256)
      if (r.spawnedTotal > 0) distinctNonEmptyHashes.add(r.seqSha256)

      totalSpawned += r.spawnedTotal
      totalNormal += r.normalPackMembers
      totalParty += r.partyMinions
      totalUniq += r.uniqueBosses
      totalBossMin += r.bossMinions
      totalChamp += r.champions

      if (r.levelId >= 2 && r.levelId <= 39) {
        a1Spawned += r.spawnedTotal
        a1Normal += r.normalPackMembers
        a1Party += r.partyMinions
        a1Uniq += r.uniqueBosses
        a1BossMin += r.bossMinions
        a1Champ += r.champions
      }
    }

    expect(distinctNonEmptyHashes.size).toBeGreaterThanOrEqual(1_000)

    // Strong non-trivial global category floors
    expect(totalSpawned).toBeGreaterThanOrEqual(10_000)
    expect(totalNormal).toBeGreaterThanOrEqual(4_000)
    expect(totalParty).toBeGreaterThanOrEqual(800)
    expect(totalUniq).toBeGreaterThanOrEqual(600)
    expect(totalBossMin).toBeGreaterThanOrEqual(2_500)
    expect(totalChamp).toBeGreaterThanOrEqual(300)

    // Strong non-trivial Act 1 (levels 2..39) category floors
    expect(a1Spawned).toBeGreaterThanOrEqual(2_000)
    expect(a1Normal).toBeGreaterThanOrEqual(700)
    expect(a1Party).toBeGreaterThanOrEqual(300)
    expect(a1Uniq).toBeGreaterThanOrEqual(150)
    expect(a1BossMin).toBeGreaterThanOrEqual(600)
    expect(a1Champ).toBeGreaterThanOrEqual(60)
  })

  it('achieves 100% bit-exact parity (0 mismatches across all 2,448 records / 136 levels including seqSha256 and dual 64-bit PRNG seeds)', () => {
    const result = verifyMonSpawnVectors(rawBytes)
    if (result.mismatches.length > 0) {
      const preview = result.mismatches
        .slice(0, 10)
        .map(
          m =>
            `rec#${m.index} (lvl=${m.record.levelId} diff=${m.record.difficulty} spawned=${m.record.spawnedTotal}) ${m.field}: expected=${m.expected} actual=${m.actual}`,
        )
        .join('\n')
      expect.fail(`MONSPAWN mismatches (${result.mismatches.length}):\n${preview}`)
    }
    expect(result.mismatches.length).toBe(0)
    expect(result.totalRecords).toBe(2448)
  })

  it('per-unit sequence entry audit over all 2,448 records: wNameSeed (pMonData + 0x14) is live in seqBytes[+60..+61] and no 64B entry field is dead', () => {
    const { records } = parseMonSpawnVectors(rawBytes)
    const mem = createK2DatatblsMemory113c()

    // 64B MonSpawnUnitSeqEntry layout (monspawn-emitter.c): [offset, byteLength, name]
    const fields: readonly (readonly [number, number, string])[] = [
      [0, 4, 'dwUnitId'],
      [4, 2, 'classId'],
      [6, 2, 'x'],
      [8, 2, 'y'],
      [10, 1, 'monFlags'],
      [11, 1, 'umods[0]'],
      [12, 1, 'umods[1]'],
      [13, 1, 'umods[2]'],
      [14, 1, 'umods[3]'],
      [20, 2, 'mlvl'],
      [22, 2, 'ac'],
      [24, 4, 'maxHp'],
      [28, 4, 'exp'],
      [32, 2, 'fireRes'],
      [34, 2, 'lightRes'],
      [36, 2, 'coldRes'],
      [38, 2, 'poisRes'],
      [40, 4, 'hpRegen'],
      [44, 4, 'leaderGuid'],
      [48, 4, 'unitSeedLo'],
      [52, 4, 'unitSeedHi'],
      [56, 2, 'physRes'],
      [58, 2, 'magRes'],
      [60, 2, 'nameSeed'],
    ]
    const fieldValues = fields.map(() => new Set<number>())
    const animModes = new Set<number>()
    const nameSeedLoBytes = new Set<number>()
    const nameSeedHiBytes = new Set<number>()
    const distinctEliteNameSeeds = new Set<number>()

    let totalUnits = 0
    let uniqueBossUnits = 0
    let championUnits = 0
    let nonZeroUniqueBossNameSeeds = 0
    let nonZeroChampionNameSeeds = 0
    let nonZeroOtherNameSeeds = 0
    let expectedUniqueBosses = 0
    let expectedChampions = 0
    let hashSensitivityChecks = 0

    for (const rec of records) {
      expectedUniqueBosses += rec.uniqueBosses
      expectedChampions += rec.champions
      if (rec.spawnedTotal === 0) continue

      mem.resetOverlay()
      const out = evaluateMonSpawnVector113c(mem, rec)
      // The evaluator bytes are only trusted when they hash to the real-DLL recorded digest.
      expect(createHash('sha256').update(out.seqBytes).digest('hex'), `rec#${rec.index} seqSha256`).toBe(
        rec.seqSha256,
      )
      expect(out.seqBytes.byteLength).toBe(rec.spawnedTotal * 64)
      const view = new DataView(out.seqBytes.buffer, out.seqBytes.byteOffset, out.seqBytes.byteLength)

      let firstEliteOff = -1
      for (let i = 0; i < rec.spawnedTotal; i++) {
        const off = i * 64
        totalUnits++
        for (let f = 0; f < fields.length; f++) {
          const [fOff, fLen] = fields[f]!
          const v =
            fLen === 4
              ? view.getUint32(off + fOff, true)
              : fLen === 2
                ? view.getUint16(off + fOff, true)
                : view.getUint8(off + fOff)
          fieldValues[f]!.add(v)
        }
        animModes.add(view.getUint16(off + 62, true))

        const monFlags = out.seqBytes[off + 10]!
        const nameSeed = view.getUint16(off + 60, true)
        const isChampion = (monFlags & 0x04) !== 0
        const isUniqueBoss = !isChampion && (monFlags & 0x10) === 0 && (monFlags & 0x08) !== 0
        if (isChampion || isUniqueBoss) {
          if (isChampion) {
            championUnits++
            if (nameSeed !== 0) nonZeroChampionNameSeeds++
          } else {
            uniqueBossUnits++
            if (nameSeed !== 0) nonZeroUniqueBossNameSeeds++
          }
          distinctEliteNameSeeds.add(nameSeed)
          nameSeedLoBytes.add(nameSeed & 0xff)
          nameSeedHiBytes.add(nameSeed >>> 8)
          if (firstEliteOff < 0 && nameSeed !== 0) firstEliteOff = off
        } else if (nameSeed !== 0) {
          nonZeroOtherNameSeeds++
        }
      }

      // Zeroing the 2 nameSeed bytes of one elite unit must break the real-DLL digest.
      if (firstEliteOff >= 0 && hashSensitivityChecks < 64) {
        const zeroed = new Uint8Array(out.seqBytes)
        zeroed[firstEliteOff + 60] = 0
        zeroed[firstEliteOff + 61] = 0
        expect(createHash('sha256').update(zeroed).digest('hex')).not.toBe(rec.seqSha256)
        hashSensitivityChecks++
      }
    }

    expect(totalUnits).toBe(records.reduce((acc, r) => acc + r.spawnedTotal, 0))
    expect(totalUnits).toBeGreaterThanOrEqual(10_000)

    // Category counts derived from seqBytes must equal the DLL-recorded counters.
    expect(uniqueBossUnits).toBe(expectedUniqueBosses)
    expect(championUnits).toBe(expectedChampions)
    expect(uniqueBossUnits).toBeGreaterThanOrEqual(600)
    expect(championUnits).toBeGreaterThanOrEqual(300)

    // wNameSeed: rolled for every unique boss and champion, never for normal / party / boss-minion units.
    expect(nonZeroUniqueBossNameSeeds).toBe(uniqueBossUnits)
    expect(nonZeroChampionNameSeeds).toBe(championUnits)
    expect(nonZeroOtherNameSeeds).toBe(0)
    expect(distinctEliteNameSeeds.size).toBeGreaterThanOrEqual(1_500)
    expect(nameSeedLoBytes.size).toBeGreaterThanOrEqual(200)
    expect(nameSeedHiBytes.size).toBeGreaterThanOrEqual(200)
    expect(hashSensitivityChecks).toBe(64)

    // Dead-field guard: every recorded field must vary across the fixture.
    for (let f = 0; f < fields.length; f++) {
      expect(fieldValues[f]!.size, `seq entry field ${fields[f]![2]} (+${fields[f]![0]}) is constant`).toBeGreaterThan(1)
    }
    // animMode (+62) is the single legitimately constant field: every freshly spawned monster is in mode 1.
    expect([...animModes]).toEqual([1])
  })

  it('multi-field negative tamper control: flipping 1 bit in spawnedTotal, seqSha256, outGameSeedLo, or outRoomSeedLo fails verification', () => {
    const { records } = parseMonSpawnVectors(rawBytes)
    const target = records.find(r => r.levelId === 2 && r.spawnedTotal > 0)
    expect(target).toBeDefined()
    const baseOff = 32 + target!.index * MONSPAWN_RECORD_SIZE
    const mem = createK2DatatblsMemory113c()

    const cases: readonly (readonly [number, string])[] = [
      [32, 'spawnedTotal'],
      [48, 'seqSha256'],
      [80, 'outGameSeedLo'],
      [88, 'outRoomSeedLo'],
    ]

    for (const [byteOff, expectedField] of cases) {
      const tampered = new Uint8Array(rawBytes)
      tampered[baseOff + byteOff] ^= 0x01
      const res = verifyMonSpawnVectors(tampered, mem)
      expect(res.mismatches.length, `tamper ${expectedField}`).toBeGreaterThanOrEqual(1)
      expect(
        res.mismatches.some(m => m.index === target!.index && m.field === expectedField),
        `expected mismatch on rec#${target!.index} field=${expectedField}`,
      ).toBe(true)
    }
  })

  it('CopyOnWritePageMemory113c resetOverlay isolates mutations from frozen base pages', () => {
    const mem = createK2DatatblsMemory113c()
    const pSgpt = mem.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const pMonStats = mem.u32((pSgpt + 0xa78) >>> 0) >>> 0
    expect(pMonStats).toBeGreaterThan(0)

    const origWord = mem.u32(pMonStats) >>> 0
    const sentinel = (origWord ^ 0x5a5a5a5a) >>> 0
    mem.setU32(pMonStats, sentinel)
    expect(mem.u32(pMonStats) >>> 0).toBe(sentinel)

    mem.resetOverlay()
    expect(mem.u32(pMonStats) >>> 0).toBe(origWord)
  })

  it('static source guards enforce unhooked 0x6FC67A20/0x6FCEA760 emitter and bound-only TS evaluator (zero DLL hooks, zero local copies, zero manual VA hits)', () => {
    const emitterSrc = readFileSync(EMITTER_C_PATH, 'utf8')
    expect(emitterSrc).toMatch(/0x6FC67A20/i)
    expect(emitterSrc).toMatch(/0x6FCEA760/i)
    expect(emitterSrc).not.toMatch(/\binstall_jmp_hook\b/)
    expect(emitterSrc).not.toMatch(
      /GetProcAddress\s*\(\s*g?_?h(?:Game|Com)\b[^)]*\)[\s\S]{0,160}hook_module_iat_ptr/,
    )
    expect(emitterSrc).not.toMatch(/hook_module_iat_ptr\s*\([^,]+,\s*[^,]*0x6F[CD]/i)
    expect(emitterSrc).not.toMatch(
      /\b(?:call_UsesPartyBossGroup|call_RollPackRarityType|call_ChooseMonsterClass|call_MonsterInitStats)\b/,
    )

    const evalSrc = readFileSync(EVALUATORS_TS_PATH, 'utf8')
    const deletedLocals = [
      'selectLevelMonsters113c',
      'rollChampionOrUniqueMods113c',
      'initMonsterStatsExact113c',
      'checkMonsterMonTypeMask113c',
      'checkMonUModEligible113c',
      'appendMonsterUMod113c',
      'rollChampionUMod113c',
      'rollUniqueUMod113c',
    ]
    for (const sym of deletedLocals) {
      expect(evalSrc, `deleted local copy ${sym} must not reappear`).not.toContain(sym)
    }
    expect(evalSrc).toContain('MONREG_SelectRegionMonsterTypes_6FCEA760_113c')
    expect(evalSrc).toContain('REGPOP_PopulateRoomMonsters113c')
    expect(evalSrc).not.toMatch(/\bhitD2(?:Game|Common)Va113c\b/)

    // wNameSeed lives at pMonsterData + 0x14 (D2Game 0x6FC43055 writer, 0x6FCACD3E reader); +0x18 is not a name seed.
    expect(emitterSrc).toMatch(/entry\.nameSeed\s*=\s*U16\(pMonData \+ 0x14u\)/)
    expect(emitterSrc).not.toMatch(/pMonData\s*\+\s*0x18/i)
    expect(evalSrc).toMatch(/const nameSeed = pMonData !== 0 \? m\.u16\(\(pMonData \+ 0x14\) >>> 0\) : 0/)
    expect(evalSrc).not.toMatch(/pMonData\s*\+\s*0x18/i)

    // dwAnimMode lives at pUnit + 0x10 (D2Game 0x6FD01F1E `mov [ebp+0x10], eax` in SUNIT_AllocUnitData's
    // UNIT_MONSTER case). The recorded value is 1 for every unit, exactly like pUnit + 0x00 (UNIT_MONSTER),
    // so vector parity cannot tell the two offsets apart: pin the read site in both sources.
    expect(emitterSrc).toMatch(/entry\.animMode\s*=\s*\(uint16_t\)U32\(pUnit \+ 0x10u\);/)
    expect(evalSrc).toMatch(/const animMode = m\.u32\(\(pUnit \+ 0x10\) >>> 0\) & 0xffff/)

    // Zero code patches inside D2Game.dll / D2Common.dll: the only VirtualProtect call sites are the IAT thunk
    // write/restore pair in hook_module_iat_ptr and the D2Common .data unprotect in load_datatbls_img.
    expect((emitterSrc.match(/\bVirtualProtect\s*\(/g) ?? []).length).toBe(3)
    expect((emitterSrc.match(/VirtualProtect\(&thunk->u1\.Function, sizeof\(void \*\),/g) ?? []).length).toBe(2)
    expect(emitterSrc).toMatch(/VirtualProtect\(\(void \*\)\(uintptr_t\)\(D2COM_VA\(0x99000u\) \+ \(uint32_t\)g_com_rebase\),/)
    expect(emitterSrc).not.toMatch(/\b(?:WriteProcessMemory|FlushInstructionCache)\b/)
  })

  it('reserved input bytes (+26..+27) are zero in every record', () => {
    const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
    for (let i = 0; i < 2448; i++) {
      expect(view.getUint16(32 + i * MONSPAWN_RECORD_SIZE + 26, true), `rec#${i} reservedIn`).toBe(0)
    }
  })
})
