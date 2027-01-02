/**
 * `#2082` (`K8b-5` Act 5 Group `A5G2`): regression tests for the oracle-parity finding of the `A5G2`
 * real-DLL lockstep verification.
 *
 * 1. `D2Game.dll:0x6FCAD5F0` (`NET_SendPacket21_UpdateUnitSkill`) builds the 12-byte `S2C 0x21` on an
 *    uninitialized `sub esp,0xc` frame and never stores tail byte `+0x0B`; `D2Client.dll:0x6FB5C910`
 *    reads only `+1..+9` (`kb/network/d2game-s2c-21-update-skill-padding-6fcad5f0-113c.md`).
 *    `compareOracleWithRecording` therefore ignores only that byte while every written byte
 *    (`+0x00..+0x0A`) stays strict.
 */

import { describe, expect, it } from 'vitest'
import { compareOracleWithRecording } from '../../../tools/oracle/import-play-recording.ts'

const mkOracle = (hex: string): string =>
  `${JSON.stringify({ schema: 'd2oracle/1' })}\n${JSON.stringify({ frame: 3, s2c: [hex] })}\n`
const mkCap = (hex: string): string =>
  `${JSON.stringify({ v: 1, meta: { createdAt: '2026-01-01T00:00:00.000Z' } })}\n${JSON.stringify({ t: 1120, conn: 'game', dir: 's2c', hex })}\n`

describe('K8b-5 A5G2 oracle parity', () => {
  // Exact wire bytes of the real 1.13c DLL after `C2S 0x3B` on Telekinesis (`0x2B`) vs. the kernel.
  const dll21 = '210000010000002b00010001'
  const ts21 = '210000010000002b00010000'

  it('S2C 0x21 lockstep comparison ignores the never-written tail byte +0x0B', () => {
    expect(compareOracleWithRecording(mkOracle(dll21), mkCap(ts21), 3, { legacyInFrameOnlyTrace: true }).firstDivergence).toBeNull()
    expect(
      compareOracleWithRecording(mkOracle('2100000100000036000100ff'), mkCap('210000010000003600010000'), 3, { legacyInFrameOnlyTrace: true })
        .firstDivergence,
    ).toBeNull()
  })

  it('S2C 0x21 lockstep comparison keeps every written byte (+0x00..+0x0A) strict', () => {
    const variants: readonly string[] = [
      '210100010000002b00010000', // +1 unit type
      '210001010000002b00010000', // +2 arg2
      '210000020000002b00010000', // +3..+6 unit GUID
      '210000010000003600010000', // +7..+8 skill id
      '210000010000002b00020000', // +9 base level
      '210000010000002b00010100', // +0x0A bonus levels
    ]
    for (const hex of variants) {
      expect(
        compareOracleWithRecording(mkOracle(dll21), mkCap(hex), 3, { legacyInFrameOnlyTrace: true }).firstDivergence,
        hex,
      ).not.toBeNull()
    }
  })

  it('the +0x0B rule applies to 12-byte S2C 0x21 only', () => {
    // `0x22` (`0x6FCAD570`) does write `+0x0B` (state-7 flag), so it must stay strict there.
    expect(
      compareOracleWithRecording(mkOracle('220000010000002b00010001'), mkCap('220000010000002b00010000'), 3, { legacyInFrameOnlyTrace: true })
        .firstDivergence,
    ).not.toBeNull()
  })
})
