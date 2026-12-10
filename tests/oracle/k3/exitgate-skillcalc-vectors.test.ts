import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  DATATBLS_GetDataTablesPtr113c,
  DATATBLS_GetSkillsTxtRecordInline113c,
} from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  SKILLS_AddSkillToUnit113c,
  SKILLS_AllocSkillList113c,
  SKILLS_EvaluateManaCost256ths113c,
  SKILLS_EvaluateSkillFormula113c,
  SKILLS_GetSkillCalcFieldById113c,
  SKILLS_GetSkillElemMaxDamage113c,
  SKILLS_GetSkillElemMinDamage113c,
  SKILLS_GetSkillPeriodicDelayOrLength113c,
  SKILLS_GetSkillPhysMaxDamage113c,
  SKILLS_GetSkillPhysMinDamage113c,
  SKILLS_GetSkillToHitBonus113c,
} from '../../../src/d2kern-113c/common/skills.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { D2UnitStrc_SIZE } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import {
  envFromHeader,
  type FnFileHeader,
  type FnLine,
  lineEnv,
} from '../../../tools/oracle/lib/fn-golden.ts'
import {
  createSkillCalcSparseMemory113c,
  K_ALL_SRV_CALC_SLOT_OFFS,
  parseSkillCalcVectors,
  SKILLCALC_RECORD_SIZE,
  verifySkillCalcVectors,
} from '../../../tools/oracle/vectors/skillcalc-vector.ts'
import {
  D2TV_KIND_SKILLCALC,
  D2TV_MAGIC,
} from '../../../tools/oracle/vectors/vector-format.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const FIXTURE_GZ_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k3/skillcalc-113c.d2tv.gz')
const FORMULAS_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/formulas')
const PINNED_RAW_SHA256 = '289ec5a1ea795107800bfa06b13ec4eba78ae8c7c3ebea1654c96e314c45f303'
const EXPECTED_SLVLS_1_TO_60 = Array.from({ length: 60 }, (_, i) => i + 1)
const HEX16_RE = /^[0-9a-f]{16}$/

describe('[K3] Exit-Gate SKILLCALC D2TV binary vector suite (v1.13c DLL parity)', () => {
  const gzBytes = readFileSync(FIXTURE_GZ_PATH)
  const rawBytes = gunzipSync(gzBytes)

  it('validates 80B D2TV header, pinned SHA-256, 210x60 effSlvl matrix (incl. 2..9), 32 calc slots, and 100% auraLen/auraRange coverage', () => {
    expect(statSync(FIXTURE_GZ_PATH).size).toBeLessThan(512 * 1024)

    const sha = createHash('sha256').update(rawBytes).digest('hex')
    expect(sha).toBe(PINNED_RAW_SHA256)

    expect(SKILLCALC_RECORD_SIZE).toBe(80)
    expect(rawBytes.byteLength).toBe(32 + 12_600 * 80)

    const { header, records } = parseSkillCalcVectors(rawBytes)
    expect(header.magic).toBe(D2TV_MAGIC)
    expect(header.version).toBe(1)
    expect(header.kind).toBe(D2TV_KIND_SKILLCALC)
    expect(header.recordSize).toBe(80)
    expect(header.recordCount).toBe(12_600)
    expect(records.length).toBe(12_600)

    /* All 7 playable classes (Amazon..Assassin) */
    const classes = new Set(records.map(r => r.charClass))
    expect([...classes].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6])

    /* Every one of the 210 player skills covers exact effective slvl {1..60} (closing missing 2..9) */
    const effSlvlsBySkill = new Map<number, number[]>()
    const effCountByLevel = new Map<number, number>()
    for (const r of records) {
      let arr = effSlvlsBySkill.get(r.skillId)
      if (arr === undefined) {
        arr = []
        effSlvlsBySkill.set(r.skillId, arr)
      }
      arr.push(r.effSlvl)
      effCountByLevel.set(r.effSlvl, (effCountByLevel.get(r.effSlvl) ?? 0) + 1)

      expect(r.baseSlvl).toBeGreaterThanOrEqual(1)
      expect(r.baseSlvl).toBeLessThanOrEqual(60)
      expect(r.bonusSlvl).toBeGreaterThanOrEqual(0)
      expect(r.effSlvl).toBe(r.baseSlvl + r.bonusSlvl)
      expect(r.allSrvCalcsHash).toMatch(HEX16_RE)
    }
    expect(effSlvlsBySkill.size).toBe(210)
    for (const [skillId, slvls] of effSlvlsBySkill) {
      expect(slvls.length, `skillId=${skillId} record count`).toBe(60)
      const uniqueSorted = [...new Set(slvls)].sort((a, b) => a - b)
      expect(uniqueSorted, `skillId=${skillId} effSlvl set`).toEqual(EXPECTED_SLVLS_1_TO_60)
    }
    for (let lv = 1; lv <= 60; lv++) {
      expect(effCountByLevel.get(lv), `global effSlvl=${lv} skill coverage`).toBe(210)
    }

    /* All 73 SkillCalc.txt field codes (0..72) & all 32 verified server calc slot offsets */
    const fieldCodes = new Set(records.map(r => r.calcFieldCode))
    expect(fieldCodes.size).toBe(73)
    const calcSlots = [...new Set(records.map(r => r.calcSlotOff))].sort((a, b) => a - b)
    expect(calcSlots).toEqual([...K_ALL_SRV_CALC_SLOT_OFFS])
    expect(new Set(records.map(r => r.allSrvCalcsHash)).size).toBeGreaterThan(5_000)

    /* Verify 100% active Skills.bin coverage for auralencalc (0x060) and aurarangecalc (0x064) + bonus categories */
    const mem = createSkillCalcSparseMemory113c(REPO_ROOT)
    const sgpt = DATATBLS_GetDataTablesPtr113c(mem) >>> 0
    const codeSize = mem.u32((sgpt + 0x44) >>> 0) >>> 0
    const nativeClassBySkill = new Map<number, number>()
    const auraLenActiveSkills = new Set<number>()
    const auraRangeActiveSkills = new Set<number>()
    for (const skillId of effSlvlsBySkill.keys()) {
      const pSkTxt = DATATBLS_GetSkillsTxtRecordInline113c(mem, skillId) >>> 0
      nativeClassBySkill.set(skillId, (mem.u8((pSkTxt + 0x0c) >>> 0) << 24) >> 24)
      const auraLenOff = mem.u32((pSkTxt + 0x60) >>> 0) >>> 0
      const auraRangeOff = mem.u32((pSkTxt + 0x64) >>> 0) >>> 0
      if (auraLenOff !== 0xffffffff && auraLenOff < codeSize) auraLenActiveSkills.add(skillId)
      if (auraRangeOff !== 0xffffffff && auraRangeOff < codeSize) auraRangeActiveSkills.add(skillId)
    }
    expect(auraLenActiveSkills.size).toBe(46)
    expect(auraRangeActiveSkills.size).toBe(60)

    let auraLenActivePos = 0
    let auraLenInactiveZero = 0
    let auraRangeActivePos = 0
    let auraRangePoisonExplosionZero = 0
    let auraRangeInactiveZero = 0
    let allSkillsBonusCount = 0
    let classBonusCount = 0
    let tabBonusCount = 0
    let singleSkillStat107Count = 0
    let nativeOskillCap3Count = 0
    let crossClassOskillUncappedCount = 0
    let shrineBonusCount = 0
    let fireBonusCount = 0

    for (const r of records) {
      if (auraLenActiveSkills.has(r.skillId)) {
        expect(r.auraLen, `active auraLen skill=${r.skillId} eff=${r.effSlvl}`).toBeGreaterThan(0)
        auraLenActivePos++
      } else {
        expect(r.auraLen, `inactive auraLen skill=${r.skillId}`).toBe(0)
        auraLenInactiveZero++
      }

      if (auraRangeActiveSkills.has(r.skillId)) {
        if (r.skillId === 83) {
          /* Skill #83 Poison Explosion has aurarangecalc='ln34' with empty Param3/4 -> legitimately 0 in 1.13c */
          expect(r.auraRange, `Poison Explosion (#83) auraRange eff=${r.effSlvl}`).toBe(0)
          auraRangePoisonExplosionZero++
        } else {
          expect(r.auraRange, `active auraRange skill=${r.skillId} eff=${r.effSlvl}`).toBeGreaterThan(0)
          auraRangeActivePos++
        }
      } else {
        expect(r.auraRange, `inactive auraRange skill=${r.skillId}`).toBe(0)
        auraRangeInactiveZero++
      }

      const nativeClass = nativeClassBySkill.get(r.skillId)!
      const sng = (r.packedSkillBonuses >>> 5) & 0x07
      if (r.allSkillsBonus > 0) allSkillsBonusCount++
      if ((r.packedSkillBonuses & 0x03) > 0) classBonusCount++
      if (((r.packedSkillBonuses >>> 2) & 0x07) > 0) tabBonusCount++
      if ((r.unitFlags & 0x01) === 0 && sng > 0) singleSkillStat107Count++
      if ((r.unitFlags & 0x01) !== 0 && r.charClass === nativeClass && sng > 3) nativeOskillCap3Count++
      if ((r.unitFlags & 0x01) !== 0 && r.charClass !== nativeClass && sng >= 4) crossClassOskillUncappedCount++
      if ((r.unitFlags & 0x02) !== 0) shrineBonusCount++
      if ((r.unitFlags & 0x04) !== 0) fireBonusCount++
    }

    expect(auraLenActivePos).toBe(2_760)
    expect(auraLenInactiveZero).toBe(9_840)
    expect(auraRangeActivePos).toBe(3_540)
    expect(auraRangePoisonExplosionZero).toBe(60)
    expect(auraRangeInactiveZero).toBe(9_000)

    /* Full bonus-category diversity retained under exact effSlvl calibration */
    expect(allSkillsBonusCount).toBeGreaterThan(5_000)
    expect(classBonusCount).toBeGreaterThan(5_000)
    expect(tabBonusCount).toBeGreaterThan(5_000)
    expect(singleSkillStat107Count).toBeGreaterThan(5_000)
    expect(nativeOskillCap3Count).toBeGreaterThan(300)
    expect(crossClassOskillUncappedCount).toBeGreaterThan(200)
    expect(shrineBonusCount).toBeGreaterThan(2_500)
    expect(fireBonusCount).toBeGreaterThan(1_500)

    /* Real synergy skills, bonus skill levels, elemental damage, physical damage, and lengths */
    expect(records.filter(r => r.synSkillId[0] !== 0xffff && r.synBaseLvl[0] > 0).length).toBeGreaterThan(5000)
    expect(records.filter(r => r.bonusSlvl > 0).length).toBeGreaterThan(10000)
    expect(records.filter(r => r.formulaVal !== 0).length).toBeGreaterThan(8000)
    expect(records.filter(r => r.calcFieldVal !== 0).length).toBeGreaterThan(3000)
    expect(records.filter(r => r.elemMaxDmg > 0).length).toBeGreaterThan(3500)
    expect(records.filter(r => r.physMaxDmg > 0).length).toBeGreaterThan(2000)
    expect(records.filter(r => r.elemLength > 0).length).toBeGreaterThan(1200)
    expect(records.filter(r => r.toHitBonus !== 0).length).toBeGreaterThan(2500)
    expect(records.filter(r => r.manaCost > 0).length).toBeGreaterThan(8500)
  })

  it('achieves 100% bit-exact parity on strict SparseMemory113c (0 mismatches across all 12,600 records + 4-field tamper rejection)', () => {
    const result = verifySkillCalcVectors(rawBytes)
    if (result.mismatches.length > 0) {
      const preview = result.mismatches
        .slice(0, 15)
        .map(
          m =>
            `rec#${m.index} (sk=${m.record.skillId} cls=${m.record.charClass} base=${m.record.baseSlvl} eff=${m.record.effSlvl} fc=${m.record.calcFieldCode} slot=0x${m.record.calcSlotOff.toString(16)} uf=0x${m.record.unitFlags.toString(16)}) ${m.field}: expected=${m.expected} actual=${m.actual}`,
        )
        .join('\n')
      expect.fail(`SKILLCALC mismatches (${result.mismatches.length}):\n${preview}`)
    }
    expect(result.mismatches.length).toBe(0)
    expect(result.totalRecords).toBe(12_600)

    /* Negative control: corrupt 4 distinct records at formulaVal (+32), auraLen (+64), auraRange (+68), and allSrvCalcsHash (+72) */
    const { records } = parseSkillCalcVectors(rawBytes)
    const recFormula = 500
    const recAuraLen = records.find(r => r.auraLen > 0 && r.index !== recFormula)!.index
    const recAuraRange = records.find(
      r => r.auraRange > 0 && r.index !== recFormula && r.index !== recAuraLen,
    )!.index
    const recHash = records.find(
      r => r.index !== recFormula && r.index !== recAuraLen && r.index !== recAuraRange,
    )!.index

    const corrupted = new Uint8Array(rawBytes)
    corrupted[32 + recFormula * SKILLCALC_RECORD_SIZE + 32] ^= 0x01
    corrupted[32 + recAuraLen * SKILLCALC_RECORD_SIZE + 64] ^= 0x01
    corrupted[32 + recAuraRange * SKILLCALC_RECORD_SIZE + 68] ^= 0x01
    corrupted[32 + recHash * SKILLCALC_RECORD_SIZE + 72] ^= 0x01

    const bad = verifySkillCalcVectors(corrupted)
    expect(bad.mismatches.length).toBe(4)
    expect(bad.mismatches.map(m => `${m.index}:${m.field}`).sort()).toEqual(
      [
        `${recFormula}:formulaVal`,
        `${recAuraLen}:auraLen`,
        `${recAuraRange}:auraRange`,
        `${recHash}:allSrvCalcsHash`,
      ].sort(),
    )
  }, 30_000)

  it('links P5.3 formula goldens (skills.ndjson + skilleval.ndjson: 0 mm, 210/210 class skills x slvl 1..60, 0/309,180 d2kern-113c mismatches)', () => {
    const skillsPath = resolve(FORMULAS_DIR, 'skills.ndjson')
    const skillevalPath = resolve(FORMULAS_DIR, 'skilleval.ndjson')
    expect(existsSync(skillsPath)).toBe(true)
    expect(existsSync(skillevalPath)).toBe(true)

    const { records: vectorRecords } = parseSkillCalcVectors(rawBytes)
    const classSkillIds = new Set(vectorRecords.map(r => r.skillId))
    expect(classSkillIds.size).toBe(210)

    const loadNdjson = (filePath: string): { header: FnFileHeader; lines: FnLine[] } => {
      const rawLines = readFileSync(filePath, 'utf8').trim().split('\n')
      const header = JSON.parse(rawLines[0]!) as FnFileHeader
      expect(header.schema).toBe('d2oracle-fn/1')
      const lines: FnLine[] = []
      for (let i = 1; i < rawLines.length; i++) {
        lines.push(JSON.parse(rawLines[i]!) as FnLine)
      }
      return { header, lines }
    }

    const skillsDoc = loadNdjson(skillsPath)
    const skillevalDoc = loadNdjson(skillevalPath)
    expect(skillsDoc.lines.length).toBe(6_791)
    expect(skillevalDoc.lines.length).toBe(4_818)

    let mmCount = 0
    const skillsClassCovered = new Set<number>()
    for (const row of skillsDoc.lines) {
      if ((row.mm?.length ?? 0) > 0) mmCount++
      if (row.lo === 1 && row.v.length === 60 && row.s !== undefined && classSkillIds.has(row.s)) {
        skillsClassCovered.add(row.s)
      }
    }
    const skillevalClassCovered = new Set<number>()
    for (const row of skillevalDoc.lines) {
      if ((row.mm?.length ?? 0) > 0) mmCount++
      if (row.lo === 1 && row.v.length === 60 && row.s !== undefined && classSkillIds.has(row.s)) {
        skillevalClassCovered.add(row.s)
      }
    }
    expect(mmCount).toBe(0)
    expect(skillsClassCovered.size).toBe(210)
    expect(skillevalClassCovered.size).toBe(210)

    /* Cross-evaluate all 5,153 class-skill lo=1 rows (309,180 cells across all 12 ops) on pure d2kern-113c */
    const mem = createSkillCalcSparseMemory113c(REPO_ROOT)
    const mismatches: string[] = []
    const seenOps = new Set<string>()
    let checkedRows = 0
    let checkedCells = 0
    let unitGuid = 1

    const datasets = [
      { name: 'skills.ndjson', baseEnv: envFromHeader(skillsDoc.header), lines: skillsDoc.lines },
      { name: 'skilleval.ndjson', baseEnv: envFromHeader(skillevalDoc.header), lines: skillevalDoc.lines },
    ] as const

    for (const ds of datasets) {
      for (const row of ds.lines) {
        if (row.lo !== 1 || row.v.length !== 60 || row.s === undefined || !classSkillIds.has(row.s)) {
          continue
        }
        checkedRows++
        seenOps.add(row.f)

        const skillId = row.s
        const argX = row.x ?? 0
        const env = lineEnv(ds.baseEnv, row)

        /* Mirror fnharness.dll.c: Barbarian (charClass=4), hydrate hard skills FIRST, stats SECOND */
        const pUnit = mem.alloc(D2UnitStrc_SIZE) >>> 0
        mem.setU32(pUnit, 0)
        mem.setU32((pUnit + 0x04) >>> 0, 4)
        mem.setU32((pUnit + 0x0c) >>> 0, unitGuid++ >>> 0)

        const pSkillList = SKILLS_AllocSkillList113c(mem, 0)
        mem.setU32((pUnit + 0xa8) >>> 0, pSkillList)
        for (const [sid, hval] of env.hard) {
          if ((hval | 0) > 0) {
            const pSk = SKILLS_AddSkillToUnit113c(mem, pUnit, sid) >>> 0
            if (pSk !== 0) mem.setU32((pSk + 0x28) >>> 0, hval | 0)
          }
        }

        STATLIST_CreateEx113c(mem, pUnit, 0, 0)
        for (const [statId, val] of env.stats) {
          STATLIST_SetUnitStat113c(mem, pUnit, statId, val | 0, 0)
        }

        let dwFormOff = 0xffffffff
        if (row.f === 'skform') {
          const pSkTxt = DATATBLS_GetSkillsTxtRecordInline113c(mem, skillId) >>> 0
          dwFormOff = pSkTxt !== 0 ? mem.u32((pSkTxt + argX) >>> 0) : 0xffffffff
        }

        for (let k = 0; k < row.v.length; k++) {
          const lvl = 1 + k
          const rawExpected = row.v[k]
          if (typeof rawExpected !== 'number') {
            mismatches.push(`${ds.name} f=${row.f} s=${skillId} x=${argX} lvl=${lvl}: non-numeric expected=${String(rawExpected)}`)
            continue
          }
          const expected = Object.is(rawExpected, -0) ? 0 : rawExpected
          let actual: number
          switch (row.f) {
            case 'skcalc':
              actual = SKILLS_GetSkillCalcFieldById113c(mem, pUnit, argX, skillId, lvl) | 0
              break
            case 'skform':
              actual = SKILLS_EvaluateSkillFormula113c(mem, pUnit, dwFormOff, skillId, lvl) | 0
              break
            case 'elmin':
            case 'eval.minElemDmg256':
              actual = SKILLS_GetSkillElemMinDamage113c(mem, pUnit, skillId, lvl, argX) | 0
              break
            case 'elmax':
            case 'eval.maxElemDmg256':
              actual = SKILLS_GetSkillElemMaxDamage113c(mem, pUnit, skillId, lvl, argX) | 0
              break
            case 'elen':
              actual = SKILLS_GetSkillPeriodicDelayOrLength113c(mem, pUnit, skillId, lvl, 0) | 0
              break
            case 'phmin':
              actual = SKILLS_GetSkillPhysMinDamage113c(mem, pUnit, skillId, lvl, argX) | 0
              break
            case 'phmax':
              actual = SKILLS_GetSkillPhysMaxDamage113c(mem, pUnit, skillId, lvl, argX) | 0
              break
            case 'tohit':
            case 'eval.toHitBonusPct':
              actual = SKILLS_GetSkillToHitBonus113c(mem, pUnit, skillId, lvl) | 0
              break
            case 'rawmana':
              actual = SKILLS_EvaluateManaCost256ths113c(mem, skillId, lvl) | 0
              break
            default:
              throw new Error(`Unexpected P5.3 op '${String(row.f)}' in ${ds.name}`)
          }
          checkedCells++
          if (actual !== expected && mismatches.length < 20) {
            mismatches.push(
              `${ds.name} f=${row.f} s=${skillId} x=${argX} lvl=${lvl}: expected=${expected} actual=${actual}`,
            )
          }
        }
      }
    }

    if (mismatches.length > 0) {
      expect.fail(`P5.3 d2kern-113c mismatches:\n${mismatches.join('\n')}`)
    }
    expect(checkedRows).toBe(5_153)
    expect(checkedCells).toBe(309_180)
    expect(seenOps.size).toBe(12)
  })
})
