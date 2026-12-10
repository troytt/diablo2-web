import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { evaluateItemgenVector113c } from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts'
import {
  ITEMGEN_RECORD_SIZE,
  parseItemGenVectors,
  verifyItemGenVectors,
} from '../../../tools/oracle/vectors/itemgen-vector.ts'
import { createK2DatatblsMemory113c } from '../../../tools/oracle/vectors/monspawn-vector.ts'
import { D2TV_MAGIC } from '../../../tools/oracle/vectors/vector-format.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const FIXTURE_GZ_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/k2/itemgen-113c.d2tv.gz')
const PINNED_RAW_SHA256 = '78d2c85f662cd467c1451b1ca8f81d7a593687f2bceba4ac6b94c31469dcbc26'

/** All 8 Diablo II v1.13c item qualities: Low, Normal, Superior, Magic, Set, Rare, Unique, Crafted. */
const ALL_8_QUALITIES = [1, 2, 3, 4, 5, 6, 7, 8]
const ALL_99_ILVLS = Array.from({ length: 99 }, (_, i) => i + 1)
const DATA_ACHIEVABLE_SET_UNIQ_ILVLS = Array.from({ length: 97 }, (_, i) => i + 3)

const EXPECTED_KEY_MISC_IDS = [
  508, // elx (Elixir)
  513, 514, 517, // vps, yps, wms
  518, 519, // tbk, ibk
  520, 522, // amu, rin
  523, // gld
  526, 528, // aqv, cqv
  529, 530, 645, // tsc, isc, 0sc
  543, // key
  603, 604, 605, // cm1..cm3
  643, // jew
  658, // std (Standard of Heroes)
  ...Array.from({ length: 30 }, (_, i) => 557 + i), // 30 gems
  ...Array.from({ length: 10 }, (_, i) => 587 + i), // hp1..hp5, mp1..mp5
  ...Array.from({ length: 5 }, (_, i) => 597 + i), // 5 skulls
  ...Array.from({ length: 33 }, (_, i) => 610 + i), // r01..r33 runes
]

describe('[K2] Exit-Gate ITEMGEN D2TV binary vector suite (v1.13c unhooked 0x6FC31490 + 0x6FC32380 + #10987 parity)', () => {
  const gzBytes = readFileSync(FIXTURE_GZ_PATH)
  const rawBytes = gunzipSync(gzBytes)

  it('validates D2TV header, pinned SHA-256, dual-mode coverage (8x99 ilvls, 97/99 Set/Unique, 98/98 Misc, Mode 1 TCs)', () => {
    expect(statSync(FIXTURE_GZ_PATH).size).toBeLessThan(512 * 1024)

    const sha = createHash('sha256').update(rawBytes).digest('hex')
    expect(sha).toBe(PINNED_RAW_SHA256)

    const { header, records } = parseItemGenVectors(rawBytes)
    expect(header.magic).toBe(D2TV_MAGIC)
    expect(header.version).toBe(1)
    expect(header.kind).toBe('ITEMGEN')
    expect(header.recordSize).toBe(ITEMGEN_RECORD_SIZE)
    expect(header.recordCount).toBe(3600)
    expect(records.length).toBe(3600)

    const mode0 = records.filter(r => r.mode === 0)
    const mode1 = records.filter(r => r.mode === 1)
    expect(mode0.length).toBe(2600)
    expect(mode1.length).toBe(1000)

    const mode1NonEmpty = mode1.filter(r => r.createdCount > 0)
    const mode1Multi = mode1.filter(r => r.createdCount >= 2)
    expect(mode1NonEmpty.length).toBeGreaterThanOrEqual(400)
    expect(mode1Multi.length).toBeGreaterThanOrEqual(100)

    // Every created record must carry a valid non-empty #10987 bitstream & SHA-256;
    // every record carries a valid 64-hex-char dropSeqSha256.
    for (const r of records) {
      expect(r.dropSeqSha256).toMatch(/^[0-9a-f]{64}$/)
      if (r.createdCount > 0) {
        expect(r.bitstreamBytes).toBeGreaterThanOrEqual(12)
        expect(r.totalBitstreamBytes).toBeGreaterThanOrEqual(r.bitstreamBytes)
        expect(r.bitstreamSha256).toMatch(/^[0-9a-f]{64}$/)
        expect(r.bitstreamSha256).not.toBe('0'.repeat(64))
      } else {
        expect(r.bitstreamBytes).toBe(0)
        expect(r.bitstreamSha256).toBe('0'.repeat(64))
      }
    }

    // Mode 0 requested quality set === [1..8] AND every quality covers ALL 99/99 requested ilvls 1..99.
    const requestedQualities = new Set(mode0.map(r => r.quality))
    expect([...requestedQualities].sort((a, b) => a - b)).toEqual(ALL_8_QUALITIES)

    for (const q of ALL_8_QUALITIES) {
      const reqIlvls = new Set(mode0.filter(r => r.quality === q && r.ilvl >= 1 && r.ilvl <= 99).map(r => r.ilvl))
      expect([...reqIlvls].sort((a, b) => a - b), `requested ilvl coverage for q=${q}`).toEqual(ALL_99_ILVLS)
    }

    // Mode 0 final quality ilvl coverage:
    // - q=1,2,3,4,6,8: 99/99 (1..99)
    // - q=5 (Set, fileIndex>=0, itemFormat>=1): 97/99 (3..99 = 100% of data-achievable SetItems.txt ilvls)
    // - q=7 (Unique, fileIndex>=0, itemFormat>=1): 97/99 (3..99 = 100% of data-achievable UniqueItems.txt ilvls)
    for (const q of [1, 2, 3, 4, 6, 8]) {
      const finIlvls = new Set(
        mode0
          .filter(r => r.createdCount === 1 && r.finalQuality === q && r.firstIlvl >= 1 && r.firstIlvl <= 99)
          .map(r => r.firstIlvl),
      )
      expect([...finIlvls].sort((a, b) => a - b), `final ilvl coverage for q=${q}`).toEqual(ALL_99_ILVLS)
    }
    for (const q of [5, 7]) {
      const finIlvls = new Set(
        mode0
          .filter(
            r =>
              r.createdCount === 1 &&
              r.finalQuality === q &&
              r.fileIndex >= 0 &&
              r.itemFormat >= 1 &&
              r.firstIlvl >= 1 &&
              r.firstIlvl <= 99,
          )
          .map(r => r.firstIlvl),
      )
      expect([...finIlvls].sort((a, b) => a - b), `final ilvl coverage for q=${q}`).toEqual(
        DATA_ACHIEVABLE_SET_UNIQ_ILVLS,
      )
    }

    // Authentic low-ilvl (1, 2) and higher-ilvl Failed Set (5->4) & Failed Unique (7->6) downgrades
    const failedSets = mode0.filter(
      r => r.createdCount === 1 && r.quality === 5 && r.finalQuality === 4 && r.itemFormat >= 1,
    )
    expect(failedSets.length).toBeGreaterThanOrEqual(30)
    expect(failedSets.some(r => r.ilvl === 1)).toBe(true)
    expect(failedSets.some(r => r.ilvl === 2)).toBe(true)
    expect(failedSets.some(r => r.ilvl > 2)).toBe(true)

    const failedUniques = mode0.filter(
      r => r.createdCount === 1 && r.quality === 7 && r.finalQuality === 6 && r.itemFormat >= 1,
    )
    expect(failedUniques.length).toBeGreaterThanOrEqual(30)
    expect(failedUniques.some(r => r.ilvl === 1)).toBe(true)
    expect(failedUniques.some(r => r.ilvl === 2)).toBe(true)
    expect(failedUniques.some(r => r.ilvl > 2)).toBe(true)

    // All 98 spawnable Misc.txt bases (id 508..658 with nSpawnable != 0 && nQuest == 0)
    const mem = createK2DatatblsMemory113c()
    const nItems = mem.u32(0x6fdefb94)
    const pItems = mem.u32(0x6fdefb98)
    const expectedMiscIds: number[] = []
    for (let id = 508; id < nItems; id++) {
      const pTxt = pItems + id * 0x1a8
      if (mem.u8(pTxt + 0x133) !== 0 && mem.u8(pTxt + 0x12a) === 0) {
        expectedMiscIds.push(id)
      }
    }
    expect(expectedMiscIds.length).toBe(98)
    expect(EXPECTED_KEY_MISC_IDS.slice().sort((a, b) => a - b)).toEqual(expectedMiscIds)

    const coveredMiscIds = new Set(
      records.filter(r => r.createdCount > 0 && expectedMiscIds.includes(r.firstItemId)).map(r => r.firstItemId),
    )
    expect([...coveredMiscIds].sort((a, b) => a - b)).toEqual(expectedMiscIds)

    // Mode 0 D2GAME_CreateItemEx edge branches & item diversity
    expect([...new Set(mode0.map(r => r.itemFormat))].sort((a, b) => a - b)).toEqual([0, 2, 100, 101])
    expect([...new Set(mode0.map(r => r.difficulty))].sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect(mode0.filter(r => r.ilvl === 0 && r.createdCount === 1 && r.firstIlvl === 1).length).toBeGreaterThanOrEqual(
      10,
    )
    expect(mode0.filter(r => (r.dropFlags & 0x10) !== 0 && r.createdCount === 1).length).toBeGreaterThanOrEqual(10)
    expect(mode0.filter(r => (r.dropFlags & 0x20) !== 0 && r.createdCount === 1).length).toBeGreaterThanOrEqual(15)
    expect(
      mode0.filter(r => r.targetId === 556 && (r.dropFlags & 0x20) !== 0 && r.createdCount === 1).length,
    ).toBeGreaterThanOrEqual(4)
    expect(
      mode0.filter(r => r.targetId === 556 && (r.dropFlags & 0x20) === 0 && r.createdCount === 0).length,
    ).toBeGreaterThanOrEqual(2)
    expect(
      mode0.filter(r => r.bExpansion === 0 && r.targetId !== 556 && r.createdCount === 0).length,
    ).toBeGreaterThanOrEqual(10)
    expect(
      mode0.filter(r => r.uniqueSetIdx > 0 && r.quality === 5 && r.finalQuality === 5 && r.fileIndex === r.uniqueSetIdx - 1)
        .length,
    ).toBeGreaterThanOrEqual(4)
    expect(
      mode0.filter(r => r.uniqueSetIdx > 0 && r.quality === 7 && r.finalQuality === 7 && r.fileIndex === r.uniqueSetIdx - 1)
        .length,
    ).toBeGreaterThanOrEqual(10)
    // Replenish Durability (Skullder's Ire 367/218) & Replenish Quantity (Titan's Revenge 295/282)
    expect(
      mode0.some(r => r.targetId === 367 && r.uniqueSetIdx === 218 && r.finalQuality === 7 && r.fileIndex === 217),
    ).toBe(true)
    expect(
      mode0.some(r => r.targetId === 295 && r.uniqueSetIdx === 282 && r.finalQuality === 7 && r.fileIndex === 281),
    ).toBe(true)
    // Cow King set (setId 0x1D: fileIndex 117..119)
    expect(
      mode0.filter(r => (r.dropFlags & 0x40) !== 0 && r.finalQuality === 5 && r.fileIndex >= 117 && r.fileIndex <= 119)
        .length,
    ).toBeGreaterThanOrEqual(4)
    expect(mode0.filter(r => r.sockets > 0).length).toBeGreaterThan(200)
    expect(mode0.filter(r => (r.itemFlags & 0x400000) !== 0).length).toBeGreaterThan(200)
    expect(mode0.filter(r => r.autoAffix > 0).length).toBeGreaterThan(100)

    // Mode 1 TreasureClass pipeline coverage
    expect(new Set(mode1.map(r => r.targetId)).size).toBeGreaterThanOrEqual(50)
    expect([...new Set(mode1.map(r => r.difficulty))].sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect([...new Set(mode1.map(r => r.bExpansion))].sort((a, b) => a - b)).toEqual([0, 1])
    expect([...new Set(mode1.map(r => r.nPartyFactor))].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect([...new Set(mode1.map(r => r.dropFlags & 1))].sort((a, b) => a - b)).toEqual([0, 1])
    expect([...new Set(mode1.map(r => r.maxDrops))].sort((a, b) => a - b)).toEqual([1, 3, 6])
    expect(
      [...new Set(mode1.filter(r => r.ilvl >= 1 && r.ilvl <= 99).map(r => r.ilvl))].sort((a, b) => a - b),
    ).toEqual(ALL_99_ILVLS)
    expect(mode1.some(r => r.ilvl === 110)).toBe(true)
    expect(Math.min(...mode1.map(r => r.mfBonus))).toBe(0)
    expect(Math.max(...mode1.map(r => r.mfBonus))).toBe(500)
    expect(Math.min(...mode1.map(r => r.goldFind))).toBe(-150)
    expect(Math.max(...mode1.map(r => r.goldFind))).toBe(500)
    const mode1Quals = new Set(mode1NonEmpty.map(r => r.finalQuality))
    for (const q of [2, 4, 5, 6, 7]) {
      expect(mode1Quals.has(q), `Mode 1 dropped finalQuality=${q}`).toBe(true)
    }

    // Named Unique TC 997 (ROP (H)) at ilvl=110 -> genuine Annihilus (proving 0x6FC31880 pDrop+0x40!)
    expect(
      mode1.filter(
        r =>
          r.targetId === 997 &&
          r.ilvl === 110 &&
          r.createdCount === 1 &&
          r.firstItemId === 603 &&
          r.finalQuality === 7 &&
          r.fileIndex === 381,
      ).length,
    ).toBeGreaterThanOrEqual(20)
    // ROP (H) at ilvl=85 -> failed unique downgrade (lvl=110 > 85)
    expect(
      mode1.filter(
        r => r.targetId === 997 && r.ilvl === 85 && r.createdCount === 1 && r.firstItemId === 603 && r.finalQuality !== 7,
      ).length,
    ).toBeGreaterThanOrEqual(10)

    // Gold mul + GoldFind (stat 79): positive gold, negative clamp (-150, maxDrops=6 -> 0), maxDrops=1 quirk (> 0)
    expect(mode1.filter(r => r.createdCount > 0 && r.firstItemId === 523 && r.goldOrQty > 0).length).toBeGreaterThan(50)
    expect(
      mode1.filter(
        r => r.createdCount > 0 && r.goldFind === -150 && r.maxDrops === 6 && r.firstItemId === 523 && r.goldOrQty === 0,
      ).length,
    ).toBeGreaterThanOrEqual(2)
    expect(
      mode1.filter(
        r => r.createdCount === 1 && r.goldFind === -150 && r.maxDrops === 1 && r.firstItemId === 523 && r.goldOrQty > 0,
      ).length,
    ).toBeGreaterThanOrEqual(1)

    // Cow King (986..988) with cowKingDropper=1 (0x187)
    expect(
      mode1.filter(r => r.targetId >= 986 && r.targetId <= 988 && (r.dropFlags & 2) !== 0 && r.createdCount > 0).length,
    ).toBeGreaterThanOrEqual(10)

    // Countess (1004..1006): Expansion yields runes via Countess Rune; Classic skips Countess Rune (0 runes)
    let countessExpRunes = 0
    let countessClsRunes = 0
    for (const r of mode1) {
      if (r.targetId < 1004 || r.targetId > 1006) continue
      mem.resetOverlay()
      const out = evaluateItemgenVector113c(mem, r)
      const dv = new DataView(
        out.dropSeqStream.buffer,
        out.dropSeqStream.byteOffset,
        out.dropSeqStream.byteLength,
      )
      let off = 0
      while (off < out.dropSeqStream.length) {
        const itemId = dv.getUint16(off + 4, true)
        const serLen = dv.getUint16(off + 40, true)
        if (itemId >= 610 && itemId <= 642) {
          if (r.bExpansion === 1) countessExpRunes++
          else countessClsRunes++
        }
        off += 42 + serLen
      }
    }
    expect(countessExpRunes).toBeGreaterThanOrEqual(10)
    expect(countessClsRunes).toBe(0)
  })

  it('achieves 100% bit-exact parity (0 mismatches across all 3,600 Mode 0 + Mode 1 records including #10987 SHA-256, dropSeqSha256, and all 4 separate 64-bit end seeds)', () => {
    const result = verifyItemGenVectors(rawBytes)
    if (result.mismatches.length > 0) {
      const preview = result.mismatches
        .slice(0, 15)
        .map(
          m =>
            `rec#${m.index} (mode=${m.record.mode} target=${m.record.targetId} ilvl=${m.record.ilvl} q=${m.record.quality}->${m.record.finalQuality} diff=${m.record.difficulty} df=0x${m.record.dropFlags.toString(16)} fmt=${m.record.itemFormat}) ${m.field}: expected=${m.expected} actual=${m.actual}`,
        )
        .join('\n')
      expect.fail(`ITEMGEN mismatches (${result.mismatches.length}):\n${preview}`)
    }
    expect(result.mismatches.length).toBe(0)
    expect(result.totalRecords).toBe(3600)
  })

  it('negative tamper controls: flipping 1 bit in Mode 0 #10987 SHA-256, Mode 1 dropSeqSha256, or separate end seeds fails verification', () => {
    const sharedMem = createK2DatatblsMemory113c()
    const tampered = new Uint8Array(rawBytes)

    // 1. Tamper Mode 0 record #0 bitstreamSha256 (+136)
    tampered[32 + 0 * ITEMGEN_RECORD_SIZE + 136] ^= 0x01
    // 2. Tamper Mode 0 record #1 separate unit & item end seeds (+120, +128)
    tampered[32 + 1 * ITEMGEN_RECORD_SIZE + 120] ^= 0x01
    tampered[32 + 1 * ITEMGEN_RECORD_SIZE + 128] ^= 0x01
    // 3. Tamper Mode 1 record #2600 dropSeqSha256 (+168)
    tampered[32 + 2600 * ITEMGEN_RECORD_SIZE + 168] ^= 0x01
    // 4. Tamper Mode 1 record #2601 outGameSeedLo (+104) & record #2602 outDropperSeedLo (+112)
    tampered[32 + 2601 * ITEMGEN_RECORD_SIZE + 104] ^= 0x01
    tampered[32 + 2602 * ITEMGEN_RECORD_SIZE + 112] ^= 0x01

    const res = verifyItemGenVectors(tampered, sharedMem)
    expect(res.mismatches.length).toBe(6)
    expect(res.mismatches.some(m => m.index === 0 && m.field === 'bitstreamSha256')).toBe(true)
    expect(res.mismatches.some(m => m.index === 1 && m.field === 'outUnitSeedLo')).toBe(true)
    expect(res.mismatches.some(m => m.index === 1 && m.field === 'outItemSeedLo')).toBe(true)
    expect(res.mismatches.some(m => m.index === 2600 && m.field === 'dropSeqSha256')).toBe(true)
    expect(res.mismatches.some(m => m.index === 2601 && m.field === 'outGameSeedLo')).toBe(true)
    expect(res.mismatches.some(m => m.index === 2602 && m.field === 'outDropperSeedLo')).toBe(true)
  })

  it('static anti-evasion guards: itemgen-emitter.c calls unhooked 0x6FC31490 & 0x6FC32380 with zero D2Game/D2Common hooks and TS evaluator calls bound kernel ports', () => {
    const emitterSrc = readFileSync(resolve(REPO_ROOT, 'tools/oracle/vectors/itemgen-emitter.c'), 'utf8')
    const emitterNoComments = emitterSrc.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')
    expect(emitterNoComments).toContain('0x6FC31490')
    expect(emitterNoComments).toContain('0x6FC32380')
    expect(emitterNoComments).not.toContain('install_jmp_hook')
    expect(emitterNoComments).not.toContain('__asm__')
    expect(emitterNoComments).not.toContain('PAGE_EXECUTE_READWRITE')
    expect(emitterNoComments).not.toMatch(/VirtualProtect\s*\([^)]*(D2Game|D2Common|g_hGame|g_hCom|D2GAME_VA|D2COM_VA)/)
    // The only VirtualProtect call sites are the IAT thunk write/restore pair; no other code-patching primitive.
    expect((emitterNoComments.match(/\bVirtualProtect\s*\(/g) ?? []).length).toBe(2)
    expect((emitterNoComments.match(/VirtualProtect\(&thunk->u1\.Function, sizeof\(void \*\),/g) ?? []).length).toBe(2)
    expect(emitterNoComments).not.toMatch(/\b(?:WriteProcessMemory|FlushInstructionCache)\b/)

    const evalSrc = readFileSync(
      resolve(REPO_ROOT, 'src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts'),
      'utf8',
    )
    const itemgenSection = evalSrc.slice(evalSrc.indexOf('export function evaluateItemgenVector113c'))
    expect(itemgenSection).toContain('D2GAME_CreateItemEx_6FC31490_113c(')
    expect(itemgenSection).toContain('ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(')
    expect(itemgenSection).toContain('ITEMS_SerializeItemToBuffer113c(')
    expect(itemgenSection).not.toContain('ITEMS_InitCreatedItemStats_6FC31070_113c(')
  })
})
