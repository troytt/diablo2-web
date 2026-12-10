/**
 * `#2096` (`[K9-2]`): regression tests for the unified v1.13c S2C padding normalizer,
 * `trace-diff.ts` / `replay-113c.ts` / `import-play-recording.ts` alignment, narrowed
 * `0x3E` + `0x00` framing split, and `isOutOfFrameGoldSetAttribute` multiplicity enforcement.
 */

import { describe, expect, it } from 'vitest'
import {
  compareOracleWithRecording,
  normalizeLockstepPacket,
} from '../../../tools/oracle/import-play-recording.ts'
import { diffFrame113c } from '../../../tools/oracle/kern-replay/replay-113c.ts'
import {
  expandOracle0x3eZeroTailPackets113c,
  normalizeS2cPacket113c,
} from '../../../tools/oracle/lib/s2c-normalizer.ts'
import {
  diffS2cFramePackets,
  type TraceFrame,
  type TraceHeader,
} from '../../../tools/oracle/lib/trace-diff.ts'

const mkOracle = (s2c: readonly string[]): string =>
  `${JSON.stringify({ schema: 'd2oracle/1', s2c: true })}\n${JSON.stringify({ frame: 3, s2c })}\n`

const mkCap = (s2c: readonly string[]): string => {
  const header = JSON.stringify({ v: 1, meta: { createdAt: '2026-01-01T00:00:00.000Z' } })
  const rows = s2c.map((hex) => JSON.stringify({ t: 1120, conn: 'game', dir: 's2c', hex }))
  return `${[header, ...rows].join('\n')}\n`
}

function flipByte(hex: string, byteIdx: number): string {
  const off = byteIdx * 2
  const orig = Number.parseInt(hex.slice(off, off + 2), 16)
  const flipped = (orig ^ 0x55).toString(16).padStart(2, '0')
  return `${hex.slice(0, off)}${flipped}${hex.slice(off + 2)}`
}

function assertExactByteMask(
  label: string,
  baseHex: string,
  maskedBytes: ReadonlySet<number>,
): void {
  const numBytes = baseHex.length / 2
  const baseNorm = normalizeS2cPacket113c(baseHex)
  expect(baseNorm.length, `${label}: length preserved`).toBe(baseHex.length)

  for (let b = 0; b < numBytes; b++) {
    const mutated = flipByte(baseHex, b)
    const mutatedNorm = normalizeS2cPacket113c(mutated)
    if (maskedBytes.has(b)) {
      expect(mutatedNorm, `${label}: masked byte +0x${b.toString(16)} must normalize identically`).toBe(
        baseNorm,
      )
      expect(baseNorm.slice(b * 2, b * 2 + 2), `${label}: masked byte +0x${b.toString(16)} must be zeroed`).toBe(
        '00',
      )
    } else {
      expect(
        mutatedNorm,
        `${label}: semantic byte +0x${b.toString(16)} must remain sensitive`,
      ).not.toBe(baseNorm)
    }
  }
}

describe('[#2096] Unified v1.13c S2C normalizer (all 7 disassembly-proven masks)', () => {
  it('re-exports normalizeS2cPacket113c as normalizeLockstepPacket and lowercases hex', () => {
    expect(normalizeLockstepPacket).toBe(normalizeS2cPacket113c)
    expect(normalizeS2cPacket113c('9C001D10AABB')).toBe('9c001d10aabb')
    expect(normalizeS2cPacket113c('2A0301DEADBEAF0800000075060000')).toBe(
      '2a0301000000000800000075060000',
    )
  })

  it('0x21 (UpdateSkill, 12B): masks ONLY byte +0xB; bytes +0..+0xA remain sensitive', () => {
    const pkt = '210000010000002b000102ff'
    assertExactByteMask('S2C 0x21', pkt, new Set([11]))
  })

  it('0x22 (UpdateSkillStatus, 12B): masks ONLY bytes +2 and +0xA; all other bytes remain sensitive', () => {
    // Real-DLL trace example (`a2g5-a2q2-a2q6-true-tomb-duriel-act3` F11)
    const pkt = '22008b01000000db00018e00'
    assertExactByteMask('S2C 0x22', pkt, new Set([2, 10]))
  })

  it('0x2605 (OverheadChat, >= 12B): masks ONLY bytes +8..+9 on minimum 12B and real 16B packets', () => {
    // 12B minimum (`24` hex chars): empty szNick + empty szMessage
    assertExactByteMask('S2C 0x2605 (12B min)', '260500021b000000308a0000', new Set([8, 9]))
    // 16B real-DLL trace example (`ama-bow` F628, shrine "3698")
    assertExactByteMask(
      'S2C 0x2605 (16B real)',
      '260500021b000000308a003336393800',
      new Set([8, 9]),
    )
  })

  it('0x27 (NPCInfo, 40B): masks ONLY +7, per-slot +9+4*i (i < count), and unused slots', () => {
    // bCount = 0 -> +7 and +8..+39 masked; +0..+6 sensitive
    const count0 = `27010500000000aa${'cc'.repeat(32)}`
    assertExactByteMask(
      'S2C 0x27 (bCount=0)',
      count0,
      new Set([7, ...Array.from({ length: 32 }, (_, i) => 8 + i)]),
    )

    // bCount = 2 -> +7, +9, +13, and +16..+39 masked; +0..+6, +8, +10..+11, +12, +14..+15 sensitive
    const count2 = `27020700000002aa03bb7c0d01cc8811${'ee'.repeat(24)}`
    assertExactByteMask(
      'S2C 0x27 (bCount=2)',
      count2,
      new Set([7, 9, 13, ...Array.from({ length: 24 }, (_, i) => 16 + i)]),
    )

    // bCount = 8 -> +7 and each slot's +9+4*i masked; all 8 slots' nMenu & wStringId sensitive
    const count8 = `27010900000008aa${'01bb3412'.repeat(8)}`
    assertExactByteMask(
      'S2C 0x27 (bCount=8)',
      count8,
      new Set([7, 9, 13, 17, 21, 25, 29, 33, 37]),
    )
  })

  it('0x2A (NpcTransaction, 15B): masks ONLY bytes +3..+6; all other bytes remain sensitive', () => {
    // Real-DLL trace example (`bar-combat-1` F255)
    assertExactByteMask('S2C 0x2A', '2a0301020070fc0800000075060000', new Set([3, 4, 5, 6]))
  })

  it('0x50 (QuestItemState, 15B): masks ONLY proven trailing stack bytes for subtypes 2/4/D/17/24; 0x0001 untouched', () => {
    assertExactByteMask(
      'S2C 0x50 (0x0002)',
      `5002001234${'ab'.repeat(10)}`,
      new Set([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
    )
    assertExactByteMask(
      'S2C 0x50 (0x000D)',
      `500d005678${'cd'.repeat(10)}`,
      new Set([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
    )
    assertExactByteMask(
      'S2C 0x50 (0x0024)',
      `5024009abc${'ef'.repeat(10)}`,
      new Set([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
    )
    assertExactByteMask(
      'S2C 0x50 (0x0004)',
      '50040001000200030004000500beef',
      new Set([13, 14]),
    )
    assertExactByteMask(
      'S2C 0x50 (0x0017)',
      `501700${'de'.repeat(12)}`,
      new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
    )
    // Subtype 0x0001 (`0x6FC55640`) writes all 15 bytes: ZERO bytes masked
    assertExactByteMask('S2C 0x50 (0x0001)', '500100112233445566778899aabbcc', new Set())
  })

  it('0x82 (PortalOwnership, 29B): masks ONLY bytes strictly after first NUL in szName[16] (+5..+20)', () => {
    // "Oracle\0" = 4f 72 61 63 6c 65 00 at +5..+11; residue at +12..+20; portals at +21..+28
    const pkt = '82010000004f7261636c6500168f0154010203047c5401000057010000'
    assertExactByteMask(
      'S2C 0x82 (Oracle)',
      pkt,
      new Set([12, 13, 14, 15, 16, 17, 18, 19, 20]),
    )
    // 15-char name + NUL at last byte +20 (0 trailing pad bytes)
    const fullName = `8201000000${'41'.repeat(15)}005401000057010000`
    assertExactByteMask('S2C 0x82 (15-char name)', fullName, new Set())
  })
})

describe('[#2096] Negative & malformed boundary checks', () => {
  it('leaves wrong-length packets untouched across all 7 opcodes', () => {
    const malformed = [
      '210000010000002b000102', // 11B 0x21
      '210000010000002b000102ffaa', // 13B 0x21
      '22008b01000000db00018e', // 11B 0x22
      '22008b01000000db00018e00aa', // 13B 0x22
      '2a0301020070fc08000000750600', // 14B 0x2A
      '2a0301020070fc0800000075060000aa', // 16B 0x2A
      `27010500000001aa${'cc'.repeat(31)}`, // 39B 0x27
      `5002001234${'ab'.repeat(9)}`, // 14B 0x50
      '82010000004f7261636c6500168f0154010203047c54010000570100', // 28B 0x82
    ]
    for (const pkt of malformed) {
      expect(normalizeS2cPacket113c(pkt), pkt).toBe(pkt)
    }
  })

  it('0x2605 rejects 22-char (11B) truncated, odd-length, and non-0x05 chat packets', () => {
    // 22 hex chars (11 bytes) — below proven 12B minimum (`0x6FC9ACB0 -> 0x6FCAB470`)
    expect(normalizeS2cPacket113c('260500021b000000308a00')).toBe('260500021b000000308a00')
    // Odd length (25 hex chars)
    expect(normalizeS2cPacket113c('260500021b000000308a0000a')).toBe('260500021b000000308a0000a')
    // Non-0x05 chat types (0x01 normal, 0x02 whisper, 0x04 system, 0x06 echo) keep +8..+9 intact
    for (const chatType of ['01', '02', '04', '06', '07']) {
      const pkt = `26${chatType}00021b00000004aa003336393800`
      expect(normalizeS2cPacket113c(pkt), `chatType=${chatType}`).toBe(pkt)
    }
  })

  it('0x27 clamps rawCount > 8 per D2Common.#10619 while preserving byte +6, and rejects non-hex rawCount', () => {
    const count09 = `27010900000009ff${'01bb3412'.repeat(8)}`
    const count08 = `2701090000000800${'01003412'.repeat(8)}`
    const countFF = `270109000000ffff${'01bb3412'.repeat(8)}`

    // All 8 slots are clamped and masked (+7 and +9+4*i zeroed), while byte +6 (`09` / `ff`) stays intact
    expect(normalizeS2cPacket113c(count09)).toBe(`2701090000000900${'01003412'.repeat(8)}`)
    expect(normalizeS2cPacket113c(countFF)).toBe(`270109000000ff00${'01003412'.repeat(8)}`)
    expect(normalizeS2cPacket113c(count09)).not.toBe(normalizeS2cPacket113c(count08))
    expect(normalizeS2cPacket113c(count09)).not.toBe(normalizeS2cPacket113c(countFF))

    // Non-hex count bytes (`zz` -> NaN, `0g` -> partial hex) returned untouched
    const badZz = `270109000000zzff${'01bb3412'.repeat(8)}`
    const bad0g = `2701090000000gff${'01bb3412'.repeat(8)}`
    expect(normalizeS2cPacket113c(badZz)).toBe(badZz)
    expect(normalizeS2cPacket113c(bad0g)).toBe(bad0g)
  })

  it('0x50 leaves unknown subtypes untouched and 0x82 leaves no-NUL szName untouched', () => {
    const unknown50 = `5099001234${'ab'.repeat(10)}`
    expect(normalizeS2cPacket113c(unknown50)).toBe(unknown50)

    // 16 non-zero bytes in +5..+20 (no NUL byte)
    const noNul82 = `8201000000${'41'.repeat(16)}5401000057010000`
    expect(normalizeS2cPacket113c(noNul82)).toBe(noNul82)
  })
})

describe('[#2096] Alignment across trace-diff.ts, replay-113c.ts, and import-play-recording.ts', () => {
  const header: TraceHeader = {
    schema: 'd2oracle/1',
    source: 'oracle',
    s2c: true,
    unitFields: ['id', 'class', 'mode', 'x', 'y', 'seedLo', 'seedHi'],
    statIds: [],
  }

  const pairs: readonly { readonly name: string; readonly dll: string; readonly ts: string; readonly badSemantic: string }[] = [
    {
      name: '0x21',
      dll: '210000010000002b00010001',
      ts: '210000010000002b00010000',
      badSemantic: '210000010000002b00010100',
    },
    {
      name: '0x22',
      dll: '22008b01000000db00018e00',
      ts: '22000001000000db00010000',
      badSemantic: '22000001000000db00010001',
    },
    {
      name: '0x2605',
      dll: '260500021b000000308a003336393800',
      ts: '260500021b0000000000003336393800',
      badSemantic: '260500021b0000000000003336393900',
    },
    {
      name: '0x27',
      dll: `27010500000001aa03bb7c0d${'ee'.repeat(28)}`,
      ts: `270105000000010003007c0d${'00'.repeat(28)}`,
      badSemantic: `270105000000010003007d0d${'00'.repeat(28)}`,
    },
    {
      name: '0x2A',
      dll: '2a0301020070fc0800000075060000',
      ts: '2a0301000000000800000075060000',
      badSemantic: '2a0301000000000800000076060000',
    },
    {
      name: '0x50 (0x0002)',
      dll: `5002001234${'ab'.repeat(10)}`,
      ts: `5002001234${'00'.repeat(10)}`,
      badSemantic: `5002001235${'00'.repeat(10)}`,
    },
    {
      name: '0x50 (0x0004)',
      dll: '50040001000200030004000500beef',
      ts: '500400010002000300040005000000',
      badSemantic: '500400010002000300040006000000',
    },
    {
      name: '0x50 (0x000D)',
      dll: `500d005678${'cd'.repeat(10)}`,
      ts: `500d005678${'00'.repeat(10)}`,
      badSemantic: `500d005679${'00'.repeat(10)}`,
    },
    {
      name: '0x50 (0x0017)',
      dll: `501700${'de'.repeat(12)}`,
      ts: `501700${'00'.repeat(12)}`,
      badSemantic: `501800${'00'.repeat(12)}`,
    },
    {
      name: '0x50 (0x0024)',
      dll: `5024009abc${'ef'.repeat(10)}`,
      ts: `5024009abc${'00'.repeat(10)}`,
      badSemantic: `5024009abd${'00'.repeat(10)}`,
    },
    {
      name: '0x82',
      dll: '82010000004f7261636c650000168f01540100007c5401000057010000',
      ts: '82010000004f7261636c65000000000000000000005401000057010000',
      badSemantic: '82010000004f7261636c65000000000000000000005401000058010000',
    },
  ]

  it('produces identical accept/reject decisions across diffS2cFramePackets, diffFrame113c, and compareOracleWithRecording', () => {
    for (const p of pairs) {
      expect(normalizeLockstepPacket(p.dll), p.name).toBe(normalizeLockstepPacket(p.ts))
      expect(diffS2cFramePackets([p.dll], [p.ts]), `${p.name} diffS2cFramePackets accept`).toBeNull()
      expect(
        compareOracleWithRecording(mkOracle([p.dll]), mkCap([p.ts]), 3).firstDivergence,
        `${p.name} compareOracleWithRecording accept`,
      ).toBeNull()

      const gf: TraceFrame = { frame: 3, s2c: [p.dll] }
      const af: TraceFrame = { frame: 3, s2c: [p.ts] }
      expect(diffFrame113c(gf, af, header, 'strict'), `${p.name} diffFrame113c accept`).toBeNull()

      // Semantic change MUST fail in all three comparators
      expect(
        diffS2cFramePackets([p.dll], [p.badSemantic]),
        `${p.name} diffS2cFramePackets reject`,
      ).not.toBeNull()
      expect(
        compareOracleWithRecording(mkOracle([p.dll]), mkCap([p.badSemantic]), 3).firstDivergence,
        `${p.name} compareOracleWithRecording reject`,
      ).not.toBeNull()
      expect(
        diffFrame113c(gf, { frame: 3, s2c: [p.badSemantic] }, header, 'strict'),
        `${p.name} diffFrame113c reject`,
      ).not.toBeNull()
    }
  })
})

describe('[#2096] Narrowed 0x3E + 0x00 framing expansion vs generic concat rejection', () => {
  it('expands valid 34B 0x3E + zero-tail buffers and matches client-framed packets', () => {
    // Real-DLL 34B 0x3E from `bar-combat-2` F1608 (`bLen = 0x07` + `27 × 0x00`)
    const pkt3e = `3e070422b10300${'00'.repeat(27)}`
    const expanded = expandOracle0x3eZeroTailPackets113c([pkt3e])
    expect(expanded).toEqual(['3e070422b10300', ...Array<string>(27).fill('00')])

    const report = compareOracleWithRecording(mkOracle([pkt3e]), mkCap(expanded), 3)
    expect(report.firstDivergence).toBeNull()
    expect(report.matchingFrames).toBe(1)
    expect(report.oraclePackets).toBe(28)
    expect(report.recordingPackets).toBe(28)

    // Edge bLen = 2 (32 zero tail bytes) and bLen = 33 (1 zero tail byte)
    const min3e = `3e02${'00'.repeat(32)}`
    expect(expandOracle0x3eZeroTailPackets113c([min3e])).toEqual([
      '3e02',
      ...Array<string>(32).fill('00'),
    ])
    const max3e = `3e21${'aa'.repeat(31)}00`
    expect(expandOracle0x3eZeroTailPackets113c([max3e])).toEqual([`3e21${'aa'.repeat(31)}`, '00'])
  })

  it('rejects arbitrary non-0x3E concatenation and non-zero or malformed 0x3E tails', () => {
    // Non-0x3E concatenation MUST fail (formerly passed under `o.join('') === c.join('')`)
    expect(
      compareOracleWithRecording(mkOracle(['0d00', '01']), mkCap(['0d0001']), 3).firstDivergence,
    ).not.toBeNull()
    expect(
      compareOracleWithRecording(mkOracle(['0d0001']), mkCap(['0d00', '01']), 3).firstDivergence,
    ).not.toBeNull()
    expect(
      compareOracleWithRecording(
        mkOracle(['6d01000000541146128000']),
        mkCap(['6d010000005411461280', '00']),
        3,
      ).firstDivergence,
    ).not.toBeNull()

    // Non-zero byte in 0x3E tail must NOT be expanded
    const dirtyTail3e = `3e070422b10300${'00'.repeat(26)}01`
    expect(expandOracle0x3eZeroTailPackets113c([dirtyTail3e])).toEqual([dirtyTail3e])
    expect(
      compareOracleWithRecording(
        mkOracle([dirtyTail3e]),
        mkCap(['3e070422b10300', ...Array<string>(26).fill('00'), '01']),
        3,
      ).firstDivergence,
    ).not.toBeNull()

    // Malformed bLen (0, 1, 34, 35, non-hex) or non-34B length must NOT be expanded
    const bad3eCases = [
      `3e00${'00'.repeat(32)}`,
      `3e01${'00'.repeat(32)}`,
      `3e22${'aa'.repeat(32)}`,
      `3e23${'00'.repeat(32)}`,
      `3ezz${'00'.repeat(32)}`,
      `3e070422b10300${'00'.repeat(26)}`, // 33B, not 34B
    ]
    for (const bad of bad3eCases) {
      expect(expandOracle0x3eZeroTailPackets113c([bad]), bad).toEqual([bad])
    }
  })
})

describe('[#2096] isOutOfFrameGoldSetAttribute multiplicity enforcement', () => {
  it('allows at most 1 unmatched out-of-frame gold stat-0x0E packet per frame (bar-combat-1 pattern)', () => {
    // 0x1E (bar-combat-1 F255/F272/F406), 0x1D, and 0x1F single out-of-frame gold packets
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1e0e7506']), 3).firstDivergence,
    ).toBeNull()
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1d0e05']), 3).firstDivergence,
    ).toBeNull()
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1f0e75060000']), 3).firstDivergence,
    ).toBeNull()
    // Uppercase hex also handled consistently
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1E0E7506']), 3).firstDivergence,
    ).toBeNull()
  })

  it('rejects >= 2 excess unmatched gold stat-0x0E packets on a single frame', () => {
    // 2 identical excess gold packets when oracle has 0
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1e0e7506', '1e0e7506']), 3).firstDivergence,
    ).not.toBeNull()

    // 2 distinct excess gold packets when oracle has 0
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1e0e7506', '1e0e5508']), 3).firstDivergence,
    ).not.toBeNull()

    // Mixed 0x1D + 0x1E excess gold packets when oracle has 0
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1d0e05', '1e0e7506']), 3).firstDivergence,
    ).not.toBeNull()
  })

  it('accounts for oracle gold packets by exact multiplicity and never drops non-gold stat packets', () => {
    // 1 matched in-frame gold packet -> accepted
    expect(
      compareOracleWithRecording(mkOracle(['1e0e7506']), mkCap(['1e0e7506']), 3).firstDivergence,
    ).toBeNull()

    // 1 matched in-frame + 1 legitimate post-frame out-of-frame gold packet -> accepted
    expect(
      compareOracleWithRecording(mkOracle(['1e0e7506']), mkCap(['1e0e7506', '1e0e7506']), 3)
        .firstDivergence,
    ).toBeNull()

    // 1 matched in-frame + 2 excess gold packets -> REJECTED
    expect(
      compareOracleWithRecording(
        mkOracle(['1e0e7506']),
        mkCap(['1e0e7506', '1e0e7506', '1e0e7506']),
        3,
      ).firstDivergence,
    ).not.toBeNull()

    // Wrong gold value compared to oracle -> REJECTED
    expect(
      compareOracleWithRecording(mkOracle(['1e0e7506']), mkCap(['1e0e9999']), 3).firstDivergence,
    ).not.toBeNull()

    // Non-gold stat packet (stat 0x0F goldbank or stat 0x06 HP) MUST NOT be dropped
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1e0f7506']), 3).firstDivergence,
    ).not.toBeNull()
    expect(
      compareOracleWithRecording(mkOracle([]), mkCap(['1d0605']), 3).firstDivergence,
    ).not.toBeNull()
  })
})
