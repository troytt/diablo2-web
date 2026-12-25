/**
 * PvPGN offline importer tests:
 * - Golden PvPGN `bnetd` BE-word `passhash1` vectors (explicitly asserting `!==` LE `hashBnetPassword`)
 * - Exact Unix `time_t` -> Windows 64-bit `FILETIME` conversion + source priority
 * - Full synthetic read-only PvPGN tree (`var/{users,charsave,charinfo,ladders}`) with `[clan]bob`,
 *   banned user, malformed accounts, orphan/missing/corrupt saves, malformed charinfo, binary &
 *   XML ladder files, and `--dry-run` zero-write check
 * - Transparent one-time `xsha1-v1` -> `scrypt-v1` upgrade with Case-Sensitivity Lockout Guard
 *   (mixed-case login #1 `MyPass123` -> lowercase login #2 `mypass123` succeeds, `resetPassword`
 *   restores case sensitivity, legacy XSha1 hex removed from disk)
 * - Every imported valid `.d2s` loads cleanly into `D2gsKernelBridge113c.createEmptyRealmGame`!
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  PVPGN_CHARINFO_FULL_SIZE,
  PVPGN_CHARINFO_MAGIC,
  PVPGN_CHARINFO_MIN_HEADER_SIZE,
  PVPGN_CHARINFO_VERSION,
  PVPGN_CHARSAVE_MAGIC,
  PVPGN_LADDER_HEADER_SIZE,
  PVPGN_NEWBIE_SAVE_SIZE,
  PVPGN_NEWBIE_SAVE_VERSION,
  computePvpgnLadderChecksum,
  importPvpgnDirectory,
  parsePvpgnCharInfo,
  parsePvpgnLadderFile,
  parsePvpgnNewbieSaveV89,
  parsePvpgnUserFile,
} from '../../realm-server/import/pvpgn-importer.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import {
  NodeRealmPasswordHasher,
  formatPvpgnPasshash1,
} from '../../realm-server/storage/password-hasher.ts'
import { hashBnetPassword } from '../../src/netproto/crypto/bnet-hash.ts'
import { bytesToHex, readD2s, verifyD2sChecksum, writeD2sSave113c } from '../../src/netproto/index.ts'
import {
  AccountService,
  D2gsKernelBridge113c,
  RealmDomainError,
  buildStarterRealmD2s113c,
  unixSecondsToWindowsFileTime,
  type D2gsRealmEnterGameInfo113c,
  type DrlgBundleData113c,
} from '../../src/server-host/index.ts'
import { encodeC2s0x68Logon } from '../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ORACLE_SAVES = resolve(HERE, '../fixtures/oracle/saves/k9')

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

/** Builds a 192-byte PvPGN `d2cs` charinfo file (`t_d2charinfo_file`). */
function buildPvpgnCharInfo192(opts: {
  readonly charName: string
  readonly accountName: string
  readonly realmName?: string | undefined
  readonly createTime: number
  readonly lastTime: number
  readonly portrait?: Uint8Array | undefined
  readonly summary?:
    | {
        readonly experience: number
        readonly charStatus: number
        readonly charLevel: number
        readonly charClass: number
      }
    | undefined
}): Uint8Array {
  const buf = new Uint8Array(192)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, PVPGN_CHARINFO_MAGIC, true)
  view.setUint32(0x04, PVPGN_CHARINFO_VERSION, true)
  view.setUint32(0x08, opts.createTime >>> 0, true)
  view.setUint32(0x0c, opts.lastTime >>> 0, true)
  const writeStr = (off: number, maxLen: number, str: string) => {
    const s = str.slice(0, maxLen - 1)
    for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i) & 0xff
  }
  writeStr(0x30, 16, opts.charName)
  writeStr(0x40, 16, opts.accountName)
  writeStr(0x50, 32, opts.realmName ?? 'D2Realm')
  if (opts.portrait !== undefined) {
    buf.set(opts.portrait.subarray(0, 34), 0x70)
  }
  if (opts.summary !== undefined) {
    view.setUint32(0xb0, opts.summary.experience >>> 0, true)
    view.setUint32(0xb4, opts.summary.charStatus >>> 0, true)
    view.setUint32(0xb8, opts.summary.charLevel >>> 0, true)
    view.setUint32(0xbc, opts.summary.charClass >>> 0, true)
  }
  return buf
}

/** Builds an authentic 130-byte PvPGN `d2cs` unplayed `newbie.save` stub (`v89`). */
function buildPvpgnNewbieSaveV89(opts: {
  readonly charName: string
  readonly classId: number
  readonly status: number
  readonly version?: number | undefined
  readonly magic?: number | undefined
}): Uint8Array {
  const buf = new Uint8Array(PVPGN_NEWBIE_SAVE_SIZE)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, opts.magic ?? PVPGN_CHARSAVE_MAGIC, true)
  view.setUint32(0x04, opts.version ?? PVPGN_NEWBIE_SAVE_VERSION, true)
  const name = opts.charName.slice(0, 15)
  for (let i = 0; i < name.length; i++) buf[0x08 + i] = name.charCodeAt(i) & 0xff
  view.setUint16(0x18, opts.status & 0xffff, true)
  buf[0x22] = opts.classId & 0xff
  return buf
}

function wrapSubarray(bytes: Uint8Array, byteOffset = 19): Uint8Array {
  const padded = new Uint8Array(byteOffset + bytes.byteLength + 17).fill(0xa5)
  padded.set(bytes, byteOffset)
  return padded.subarray(byteOffset, byteOffset + bytes.byteLength)
}

/** Builds an authentic PvPGN binary `d2ladder` file (`t_d2ladderfile_*`, 8-byte header + checksum). */
function buildPvpgnBinaryLadder(
  records: ReadonlyArray<{
    readonly experience: number
    readonly status: number
    readonly level: number
    readonly charClass: number
    readonly charName: string
  }>,
  ladderType = 0x1b,
): Uint8Array {
  return buildPvpgnBinaryLadderMulti([{ type: ladderType, records }])
}

function buildPvpgnBinaryLadderMulti(
  sections: ReadonlyArray<{
    readonly type: number
    readonly records: ReadonlyArray<{
      readonly experience: number
      readonly status: number
      readonly level: number
      readonly charClass: number
      readonly charName: string
    }>
  }>,
): Uint8Array {
  const maxType = sections.length
  const indexEnd = PVPGN_LADDER_HEADER_SIZE + maxType * 12
  let totalRecords = 0
  for (const s of sections) totalRecords += s.records.length
  const buf = new Uint8Array(indexEnd + totalRecords * 24)
  const view = new DataView(buf.buffer)
  view.setUint32(0, maxType, true)
  view.setUint32(4, 0, true) // checksum placeholder
  let cursor = indexEnd
  for (let sIdx = 0; sIdx < maxType; sIdx++) {
    const sec = sections[sIdx]!
    const base = PVPGN_LADDER_HEADER_SIZE + sIdx * 12
    view.setUint32(base + 0, sec.type >>> 0, true)
    view.setUint32(base + 4, cursor >>> 0, true)
    view.setUint32(base + 8, sec.records.length >>> 0, true)
    for (let i = 0; i < sec.records.length; i++) {
      const rec = sec.records[i]!
      const off = cursor + i * 24
      view.setUint32(off, rec.experience >>> 0, true)
      view.setUint16(off + 4, rec.status & 0xffff, true)
      buf[off + 6] = rec.level & 0xff
      buf[off + 7] = rec.charClass & 0xff
      for (let c = 0; c < Math.min(15, rec.charName.length); c++) {
        buf[off + 8 + c] = rec.charName.charCodeAt(c) & 0xff
      }
    }
    cursor += sec.records.length * 24
  }
  view.setUint32(4, computePvpgnLadderChecksum(buf), true)
  return buf
}

describe('PvPGN Golden BE-Word `passhash1` Vectors & Unix->FILETIME Conversion', () => {
  it('matches canonical PvPGN bnetd `%08x`×5 output and differs from raw LE hashBnetPassword', () => {
    const vectors: ReadonlyArray<readonly [string, string]> = [
      ['password', '1d0dc8ecc058e776258cdab9ff6a10ff1629248e'],
      ['test', 'd9baa5b649fe62ad9e384c5c31a27e739c5f4165'],
      ['123456', '3a9fb1381f4a6c0ec1a1f97a74bccea69aac8900'],
      ['mypass123', '6273ceb803d19c16f5c74bbfbd6ad63f6a634e5b'],
    ]
    for (const [plain, expectedBeHex] of vectors) {
      const actualBe = formatPvpgnPasshash1(plain)
      const upperBe = formatPvpgnPasshash1(plain.toUpperCase())
      const rawLe = bytesToHex(hashBnetPassword(plain))
      expect(actualBe).toBe(expectedBeHex)
      expect(upperBe).toBe(expectedBeHex)
      // Must NOT equal raw LE wire-format bytes; each 32-bit word is byte-swapped!
      expect(actualBe).not.toBe(rawLe)
      let swapped = ''
      for (let w = 0; w < 5; w++) {
        const chunk = rawLe.slice(w * 8, w * 8 + 8)
        swapped += chunk.slice(6, 8) + chunk.slice(4, 6) + chunk.slice(2, 4) + chunk.slice(0, 2)
      }
      expect(actualBe).toBe(swapped)
    }
  })

  it('converts Unix seconds to Windows 64-bit FILETIME accurately', () => {
    const epoch1970 = unixSecondsToWindowsFileTime(0)
    const combined1970 = (BigInt(epoch1970.hi >>> 0) << 32n) | BigInt(epoch1970.lo >>> 0)
    expect(combined1970).toBe(116444736000000000n)

    const t = unixSecondsToWindowsFileTime(1_700_000_000)
    const combinedT = (BigInt(t.hi >>> 0) << 32n) | BigInt(t.lo >>> 0)
    expect(combinedT).toBe((1_700_000_000n + 11644473600n) * 10_000_000n)
  })

  it('parses PvPGN flat user files (BOM, escapes, lock flags) and hardens binary & XML ladder parsers', () => {
    const user = parsePvpgnUserFile(
      '\uFEFF' +
        [
          '# PvPGN account dump',
          '"BNET\\\\acct\\\\userid"="42"',
          '"BNET\\\\acct\\\\username"="[clan]bob"',
          `"BNET\\\\acct\\\\passhash1"="${formatPvpgnPasshash1('Secret!').toUpperCase()}"`,
          '"BNET\\\\acct\\\\ctime"="1690000000"',
          '"BNET\\\\acct\\\\lastlogin_time"="1700000000"',
          '"BNET\\\\auth\\\\lock"="true"',
          '"BNET\\\\auth\\\\lockreason"="line1\\nline2\\tok"',
        ].join('\r\n'),
    )
    expect(user.username).toBe('[clan]bob')
    expect(user.passhash1).toBe(formatPvpgnPasshash1('Secret!'))
    expect(user.userId).toBe(42)
    expect(user.createdSec).toBe(1690000000)
    expect(user.lastLoginSec).toBe(1700000000)
    expect(user.banned).toBe(true)
    expect(user.banReason).toBe('line1\nline2\tok')

    // I5: XML ladder unescapes &apos;, rejects empty <class></class> (must NOT coerce to Amazon 0),
    // and validates 1.13c char names.
    const xml =
      '<D2ladder>' +
      '<char><name>O&apos;Brien</name><level>92</level><experience>1950000000</experience><class>1</class><status>100</status></char>' +
      '<char><name>EmptyClass</name><level>99</level><experience>3000000000</experience><class></class><status>96</status></char>' +
      '<char><name>BadName1</name><level>99</level><experience>3000000000</experience><class>2</class><status>96</status></char>' +
      '</D2ladder>'
    const parsedXml = parsePvpgnLadderFile(new TextEncoder().encode(xml), true, 5000)
    expect(parsedXml.ok).toBe(true)
    expect(parsedXml.format).toBe('xml')
    expect(parsedXml.entries).toHaveLength(1)
    expect(parsedXml.entries[0]).toMatchObject({ mode: 'hc_exp', name: "O'Brien", level: 92, hardcore: true })

    // I5: binary ladder rejects overlapping index ranges (amplification DoS guard, valid 8B checksum)
    const overlapBuf = new Uint8Array(PVPGN_LADDER_HEADER_SIZE + 2 * 12 + 24)
    const ov = new DataView(overlapBuf.buffer)
    ov.setUint32(0, 2, true)
    ov.setUint32(8, 0, true)
    ov.setUint32(12, 32, true)
    ov.setUint32(16, 1, true)
    ov.setUint32(20, 1, true)
    ov.setUint32(24, 32, true) // overlaps index 0!
    ov.setUint32(28, 1, true)
    ov.setUint32(4, computePvpgnLadderChecksum(overlapBuf), true)
    const overlapRes = parsePvpgnLadderFile(overlapBuf, true, 5000)
    expect(overlapRes.ok).toBe(false)
    expect(overlapRes.error).toContain('Overlapping')

    // Rejects corrupted checksum on authentic 8-byte t_d2ladderfile_header
    const validLadder = buildPvpgnBinaryLadderMulti([
      {
        type: 0x09, // D2LADDER_STD_OVERALL (Classic SC)
        records: [{ experience: 500_000, status: 0x40, level: 42, charClass: 1, charName: 'ClassicAce' }],
      },
      {
        type: 0x1b, // D2LADDER_EXP_STD_OVERALL (Expansion SC inside unified ladder.D2DV)
        records: [{ experience: 900_000, status: 0x40, level: 77, charClass: 5, charName: 'ExpDruid' }],
      },
    ])
    const parsedMixed = parsePvpgnLadderFile(validLadder, false, 5000)
    expect(parsedMixed.ok).toBe(true)
    expect(parsedMixed.format).toBe('binary')
    expect(parsedMixed.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mode: 'sc_classic', name: 'ClassicAce', expansion: false, level: 42 }),
        expect.objectContaining({ mode: 'sc_exp', name: 'ExpDruid', expansion: true, level: 77 }),
      ]),
    )
    const badCsum = validLadder.slice()
    badCsum[4] = (badCsum[4]! ^ 0x01) & 0xff
    const badCsumRes = parsePvpgnLadderFile(badCsum, false, 5000)
    expect(badCsumRes.ok).toBe(false)
    expect(badCsumRes.error).toContain('checksum mismatch')
  })

  it('enforces parsePvpgnCharInfo length boundaries (0x6f..0xc0) and non-zero byteOffset subarrays', () => {
    expect(PVPGN_CHARINFO_MIN_HEADER_SIZE).toBe(0x70)
    expect(PVPGN_CHARINFO_FULL_SIZE).toBe(0xc0)

    const portrait = Uint8Array.from({ length: 34 }, (_, i) => (i + 1) & 0xff)
    const full = buildPvpgnCharInfo192({
      charName: 'BoundaryHero',
      accountName: 'BoundaryAcct',
      realmName: 'TestRealm',
      createTime: 1_700_000_123,
      lastTime: 1_700_000_456,
      portrait,
      summary: { experience: 123_456, charStatus: 0x65, charLevel: 42, charClass: 5 },
    })

    // < 0x70 -> null
    expect(parsePvpgnCharInfo(full.subarray(0, 0x6f))).toBeNull()

    // 0x70 -> header only (no portrait, no summary)
    const at70 = parsePvpgnCharInfo(full.subarray(0, 0x70))
    expect(at70).not.toBeNull()
    expect(at70).toMatchObject({
      createTime: 1_700_000_123,
      lastTime: 1_700_000_456,
      charName: 'BoundaryHero',
      accountName: 'BoundaryAcct',
      realmName: 'TestRealm',
    })
    expect(at70!.portrait).toBeUndefined()
    expect(at70!.summary).toBeUndefined()

    // 0x91 -> still no portrait, no summary
    const at91 = parsePvpgnCharInfo(full.subarray(0, 0x91))
    expect(at91?.portrait).toBeUndefined()
    expect(at91?.summary).toBeUndefined()

    // 0x92 -> 34-byte portrait present, no summary
    const at92 = parsePvpgnCharInfo(full.subarray(0, 0x92))
    expect(at92?.portrait).toEqual(portrait)
    expect(at92?.portrait?.byteLength).toBe(34)
    expect(at92?.summary).toBeUndefined()

    // 0xbf -> portrait present, still no summary
    const atBf = parsePvpgnCharInfo(full.subarray(0, 0xbf))
    expect(atBf?.portrait).toEqual(portrait)
    expect(atBf?.summary).toBeUndefined()

    // 0xc0 -> full portrait + 16-byte summary
    const atC0 = parsePvpgnCharInfo(full)
    expect(atC0?.portrait).toEqual(portrait)
    expect(atC0?.summary).toEqual({
      experience: 123_456,
      charStatus: 0x65,
      charLevel: 42,
      charClass: 5,
    })

    // Non-zero byteOffset subarray produces identical result
    expect(parsePvpgnCharInfo(wrapSubarray(full, 23))).toEqual(atC0)
  })

  it('validates all 8 v89 newbie.save status combinations, edge rejections, and non-zero byteOffset subarrays', () => {
    expect(PVPGN_CHARSAVE_MAGIC).toBe(0xaa55aa55)

    const allEightCombos = [
      { status: 0x01, classId: 0, expansion: false, hardcore: false, ladder: false },
      { status: 0x05, classId: 1, expansion: false, hardcore: true, ladder: false },
      { status: 0x21, classId: 5, expansion: true, hardcore: false, ladder: false },
      { status: 0x25, classId: 6, expansion: true, hardcore: true, ladder: false },
      { status: 0x41, classId: 2, expansion: false, hardcore: false, ladder: true },
      { status: 0x45, classId: 3, expansion: false, hardcore: true, ladder: true },
      { status: 0x61, classId: 4, expansion: true, hardcore: false, ladder: true },
      { status: 0x65, classId: 6, expansion: true, hardcore: true, ladder: true },
    ] as const

    for (const tc of allEightCombos) {
      const stub = buildPvpgnNewbieSaveV89({
        charName: `Hero${tc.status.toString(16)}`,
        classId: tc.classId,
        status: tc.status,
      })
      const direct = parsePvpgnNewbieSaveV89(stub)
      expect(direct).toEqual({
        charName: `Hero${tc.status.toString(16)}`,
        classId: tc.classId,
        status: tc.status,
        expansion: tc.expansion,
        hardcore: tc.hardcore,
        ladder: tc.ladder,
      })
      expect(parsePvpgnNewbieSaveV89(wrapSubarray(stub, 17))).toEqual(direct)
    }

    const rejectedCases: ReadonlyArray<readonly [string, Uint8Array]> = [
      ['len=129', new Uint8Array(129)],
      ['len=131', new Uint8Array(131)],
      ['bad magic', buildPvpgnNewbieSaveV89({ charName: 'BadMagic', classId: 1, status: 0x61, magic: 0x11223344 })],
      ['bad version', buildPvpgnNewbieSaveV89({ charName: 'BadVer', classId: 1, status: 0x61, version: 0x58 })],
      ['missing INIT', buildPvpgnNewbieSaveV89({ charName: 'NoInit', classId: 1, status: 0x60 })],
      ['DEAD bit 0x08', buildPvpgnNewbieSaveV89({ charName: 'DeadStub', classId: 1, status: 0x69 })],
      ['unknown bit 0x81', buildPvpgnNewbieSaveV89({ charName: 'UnkLo', classId: 1, status: 0x81 })],
      ['unknown bit 0x0101', buildPvpgnNewbieSaveV89({ charName: 'UnkHi', classId: 1, status: 0x0101 })],
      ['classByte > 6', buildPvpgnNewbieSaveV89({ charName: 'BadCls', classId: 7, status: 0x61 })],
      ['Classic Druid', buildPvpgnNewbieSaveV89({ charName: 'ClsDruid', classId: 5, status: 0x01 })],
      ['Classic Assassin', buildPvpgnNewbieSaveV89({ charName: 'ClsAsn', classId: 6, status: 0x41 })],
      ['empty name', buildPvpgnNewbieSaveV89({ charName: '', classId: 1, status: 0x61 })],
      ['whitespace name', buildPvpgnNewbieSaveV89({ charName: '   ', classId: 1, status: 0x61 })],
    ]
    for (const [label, buf] of rejectedCases) {
      expect(parsePvpgnNewbieSaveV89(buf), label).toBeNull()
    }
  })

  it('verifies binary ladder checksum bit-31 carry, O(1) indexEnd check before checksum, subarray safety, and D2DV type boundaries', () => {
    // Golden bit-31 carry wraparound vector (bytes 4..7 non-zero must be treated as 0):
    // i=0 (0x80) -> 0x80; 24 zero steps -> 0x80000000; i=25 (0x05) -> carry=1, (0+5+1)=6;
    // 10 zero steps -> 6 << 10 = 0x00001800.
    const carryBuf = new Uint8Array(36)
    carryBuf[0] = 0x80
    carryBuf.set([0xde, 0xad, 0xbe, 0xef], 4)
    carryBuf[25] = 0x05
    expect(computePvpgnLadderChecksum(carryBuf)).toBe(0x00001800)
    expect(computePvpgnLadderChecksum(wrapSubarray(carryBuf, 13))).toBe(0x00001800)

    // < 8 bytes rejected
    const tooShort = parsePvpgnLadderFile(new Uint8Array(7), false, 5000)
    expect(tooShort.ok).toBe(false)
    expect(tooShort.format).toBe('invalid')
    expect(tooShort.error).toContain('too short')

    // Invalid maxType bounds (0 and > 64)
    for (const badMaxType of [0, 65]) {
      const hdr = new Uint8Array(8)
      new DataView(hdr.buffer).setUint32(0, badMaxType, true)
      const res = parsePvpgnLadderFile(hdr, false, 5000)
      expect(res.ok).toBe(false)
      expect(res.error).toContain('maxtype')
    }

    // M3: Truncated index table (< 8 + maxType * 12) MUST fail BEFORE checksum verification
    // even when the stored checksum is intentionally bogus!
    const truncIdx = new Uint8Array(32)
    const tv = new DataView(truncIdx.buffer)
    tv.setUint32(0, 10, true) // indexEnd = 8 + 10 * 12 = 128 > 32
    tv.setUint32(4, 0xdeadbeef, true) // intentionally invalid checksum
    const truncRes = parsePvpgnLadderFile(truncIdx, false, 5000)
    expect(truncRes.ok).toBe(false)
    expect(truncRes.error).toContain('Truncated binary ladder index table')
    expect(truncRes.error).not.toContain('checksum mismatch')

    // Unified ladder.D2DV (`defaultExpansion = false`) exact boundary types:
    // 0x00 & 0x12 -> Classic, 0x13 & 0x22 -> Expansion (even without 0x20 in raw record status),
    // 0x23 -> non-Expansion.
    const boundaryLadder = buildPvpgnBinaryLadderMulti([
      {
        type: 0x00,
        records: [{ experience: 400_000, status: 0x44, level: 30, charClass: 0, charName: 'ClHcZero' }],
      },
      {
        type: 0x12,
        records: [{ experience: 500_000, status: 0x40, level: 35, charClass: 1, charName: 'ClScUpper' }],
      },
      {
        type: 0x13,
        records: [{ experience: 600_000, status: 0x44, level: 40, charClass: 5, charName: 'ExHcLower' }],
      },
      {
        type: 0x22,
        records: [{ experience: 700_000, status: 0x40, level: 45, charClass: 6, charName: 'ExScUpper' }],
      },
      {
        type: 0x23,
        records: [{ experience: 300_000, status: 0x40, level: 25, charClass: 2, charName: 'BeyondExp' }],
      },
    ])
    const parsedDirect = parsePvpgnLadderFile(boundaryLadder, false, 5000)
    expect(parsedDirect.ok).toBe(true)
    expect(parsedDirect.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'ClHcZero', mode: 'hc_classic', expansion: false, hardcore: true }),
        expect.objectContaining({ name: 'ClScUpper', mode: 'sc_classic', expansion: false, hardcore: false }),
        expect.objectContaining({ name: 'ExHcLower', mode: 'hc_exp', expansion: true, hardcore: true }),
        expect.objectContaining({ name: 'ExScUpper', mode: 'sc_exp', expansion: true, hardcore: false }),
        expect.objectContaining({ name: 'BeyondExp', mode: 'sc_classic', expansion: false, hardcore: false }),
      ]),
    )
    // Non-zero byteOffset subarray parity
    expect(parsePvpgnLadderFile(wrapSubarray(boundaryLadder, 29), false, 5000)).toEqual(parsedDirect)
  })

  it('parses valid binary ladder files across maxType 1..64 including maxType=60 (0x3c) without XML misclassification', () => {
    // LE u32 maxType = 60 encodes as [0x3c, 0x00, 0x00, 0x00], where 0x3c is ASCII '<'.
    // Valid binary ladders with maxType = 60 (populated or empty) MUST parse as binary, not XML.
    const sections60 = Array.from({ length: 60 }, (_, idx) => ({
      type: idx,
      records:
        idx === 0x1b
          ? [{ experience: 900_000, status: 0x60, level: 88, charClass: 1, charName: 'SixtyHero' }]
          : [],
    }))
    const ladder60 = buildPvpgnBinaryLadderMulti(sections60)
    expect(ladder60[0]).toBe(0x3c)
    expect(ladder60[1]).toBe(0x00)

    const parsed60 = parsePvpgnLadderFile(ladder60, false, 5000)
    expect(parsed60.ok).toBe(true)
    expect(parsed60.format).toBe('binary')
    expect(parsed60.entries).toHaveLength(1)
    expect(parsed60.entries[0]).toMatchObject({
      name: 'SixtyHero',
      mode: 'sc_exp',
      level: 88,
      experience: 900_000,
    })
    expect(parsePvpgnLadderFile(wrapSubarray(ladder60, 29), false, 5000)).toEqual(parsed60)

    // Empty valid binary ladder with maxType = 60
    const empty60 = buildPvpgnBinaryLadderMulti(
      Array.from({ length: 60 }, (_, idx) => ({ type: idx, records: [] })),
    )
    const parsedEmpty60 = parsePvpgnLadderFile(empty60, false, 5000)
    expect(parsedEmpty60).toEqual({ ok: true, format: 'binary', entries: [] })

    // Truncated binary ladder with maxType = 60 MUST fail fast with index table diagnostic, not XML error
    const trunc60 = new Uint8Array(PVPGN_LADDER_HEADER_SIZE + 60 * 12 - 1)
    const tv = new DataView(trunc60.buffer)
    tv.setUint32(0, 60, true)
    tv.setUint32(4, 0xdeadbeef, true)
    const trunc60Res = parsePvpgnLadderFile(trunc60, false, 5000)
    expect(trunc60Res.ok).toBe(false)
    expect(trunc60Res.error).toContain('Truncated binary ladder index table')
    expect(trunc60Res.error).not.toContain('XML')
    expect(trunc60Res.error).not.toContain('checksum mismatch')
  })
})

describe('PvPGN Offline Importer End-to-End (Dry-Run, Edge Cases, Login Upgrade & Kernel Load)', () => {
  let drlgBundleData: DrlgBundleData113c
  let oracleSorcSave: Uint8Array

  beforeAll(async () => {
    const resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 0, mapSeed: 0x12345678 })
    if (resolved?.drlgBundleData === undefined) {
      throw new Error('Expected drlgBundleData from shared bootstrap resolver')
    }
    drlgBundleData = resolved.drlgBundleData
    const raw = await readFile(join(ORACLE_SAVES, 'k9-mp-sorc-host.d2s'))
    oracleSorcSave = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
  })

  it('imports synthetic PvPGN tree, skips/reports all edge cases, upgrades mixed->lower password, and kernel-loads every imported .d2s', async () => {
    const pvpgnRoot = await makeTempDir('d2web-pvpgn-src-')
    const dryOutDir = join(await makeTempDir('d2web-pvpgn-dry-'), 'never-created')
    const outDir = await makeTempDir('d2web-pvpgn-out-')

    const usersDir = join(pvpgnRoot, 'var', 'users')
    const charsaveDir = join(pvpgnRoot, 'var', 'charsave')
    const charinfoDir = join(pvpgnRoot, 'var', 'charinfo')
    const laddersDir = join(pvpgnRoot, 'var', 'ladders')
    for (const d of [usersDir, charsaveDir, charinfoDir, laddersDir]) {
      await mkdir(d, { recursive: true })
    }

    // ── Accounts ─────────────────────────────────────────────────────────────
    const passhashAlice = formatPvpgnPasshash1('MyPass123')
    const passhashBob = formatPvpgnPasshash1('ClanPass9')
    const passhashBanned = formatPvpgnPasshash1('BanPass')
    await writeFile(
      join(usersDir, 'Alice'),
      `"BNET\\\\acct\\\\username"="Alice"\n"BNET\\\\acct\\\\passhash1"="${passhashAlice}"\n"BNET\\\\acct\\\\ctime"="1680000000"\n`,
    )
    await writeFile(
      join(usersDir, '[clan]bob'),
      `"BNET\\\\acct\\\\username"="[clan]bob"\n"BNET\\\\acct\\\\passhash1"="${passhashBob}"\n"BNET\\\\acct\\\\ctime"="1685000000"\n`,
    )
    await writeFile(
      join(usersDir, 'BadUser'),
      `"BNET\\\\acct\\\\username"="BadUser"\n"BNET\\\\acct\\\\passhash1"="${passhashBanned}"\n"BNET\\\\auth\\\\lock"="true"\n"BNET\\\\auth\\\\lockreason"="rule violation"\n`,
    )
    // Malformed accounts (bad passhash length & missing passhash)
    await writeFile(
      join(usersDir, 'BrokenHash'),
      `"BNET\\\\acct\\\\username"="BrokenHash"\n"BNET\\\\acct\\\\passhash1"="deadbeef"\n`,
    )
    await writeFile(join(usersDir, 'NoHash'), `"BNET\\\\acct\\\\username"="NoHash"\n`)

    // ── Valid saves (3 modes + 1 real oracle k9 .d2s) ────────────────────────
    const aliceLadderRaw = buildStarterRealmD2s113c({
      name: 'AliceLad',
      classId: 0,
      expansion: true,
      hardcore: false,
      ladder: true,
      mapSeed: 0x11112222,
      timestampSec: 1_695_000_000,
    })
    const aliceDecoded = readD2s(aliceLadderRaw)
    const aliceLadderD2s = writeD2sSave113c({
      ...aliceDecoded,
      level: 12,
      attributes: { ...aliceDecoded.attributes, level: 12, experience: 84_210 },
    })
    // Character with charinfo.createTime === 0 -> must fall back to .d2s lastPlayedTimestamp!
    const bobClassicHcD2s = buildStarterRealmD2s113c({
      name: 'BobIron',
      classId: 4,
      expansion: false,
      hardcore: true,
      ladder: true,
      mapSeed: 0x33334444,
      timestampSec: 1_691_234_567,
    })
    // Character with both createTime===0 and lastPlayed===0 -> falls back to import nowMs!
    const bobNlD2s = buildStarterRealmD2s113c({
      name: 'BobNonLad',
      classId: 3,
      expansion: true,
      hardcore: false,
      ladder: false,
      mapSeed: 0x55556666,
      timestampSec: 0,
    })
    // Corrupt .d2s (bad checksum)
    const corruptD2s = aliceLadderD2s.slice()
    corruptD2s[0x0c] = (corruptD2s[0x0c]! ^ 0x55) & 0xff

    // Write charsaves (mixed case to verify case-insensitive linking)
    await writeFile(join(charsaveDir, 'alicelad'), aliceLadderD2s)
    await writeFile(join(charsaveDir, 'MPSORC'), oracleSorcSave)
    await writeFile(join(charsaveDir, 'bobiron'), bobClassicHcD2s)
    await writeFile(join(charsaveDir, 'bobnonlad'), bobNlD2s)
    await writeFile(join(charsaveDir, 'corruptchar'), corruptD2s)
    await writeFile(join(charsaveDir, 'orphanhero'), bobNlD2s)
    await writeFile(join(charsaveDir, 'brokenacctchar'), bobNlD2s)
    await writeFile(join(charsaveDir, 'noacctchar'), bobNlD2s)

    // Write charinfo trees
    await mkdir(join(charinfoDir, 'alice'), { recursive: true })
    await mkdir(join(charinfoDir, '[clan]bob'), { recursive: true })
    await mkdir(join(charinfoDir, 'brokenhash'), { recursive: true })
    await mkdir(join(charinfoDir, 'ghostacct'), { recursive: true })

    await writeFile(
      join(charinfoDir, 'alice', 'alicelad'),
      buildPvpgnCharInfo192({
        charName: 'AliceLad',
        accountName: 'Alice',
        createTime: 1_700_000_000,
        lastTime: 1_700_100_000,
      }),
    )
    await writeFile(
      join(charinfoDir, 'alice', 'mpsorc'),
      buildPvpgnCharInfo192({
        charName: 'MpSorc',
        accountName: 'Alice',
        createTime: 1_700_000_500,
        lastTime: 1_700_050_000,
      }),
    )
    await writeFile(
      join(charinfoDir, 'alice', 'missingsave'),
      buildPvpgnCharInfo192({
        charName: 'MissingSave',
        accountName: 'Alice',
        createTime: 1_700_000_000,
        lastTime: 1_700_000_000,
      }),
    )
    await writeFile(
      join(charinfoDir, 'alice', 'corruptchar'),
      buildPvpgnCharInfo192({
        charName: 'CorruptChar',
        accountName: 'Alice',
        createTime: 1_700_000_000,
        lastTime: 1_700_000_000,
      }),
    )
    await writeFile(join(charinfoDir, 'alice', 'badinfo'), new Uint8Array([0, 1, 2, 3, 4]))

    await writeFile(
      join(charinfoDir, '[clan]bob', 'bobiron'),
      buildPvpgnCharInfo192({
        charName: 'BobIron',
        accountName: '[clan]bob',
        createTime: 0, // fallback #2 -> .d2s lastPlayedTimestamp (1_691_234_567)
        lastTime: 0,
      }),
    )
    await writeFile(
      join(charinfoDir, '[clan]bob', 'bobnonlad'),
      buildPvpgnCharInfo192({
        charName: 'BobNonLad',
        accountName: '[clan]bob',
        createTime: 0, // fallback #3 -> import nowMs (1_710_000_000)
        lastTime: 0,
      }),
    )
    // Duplicate char referencing AliceLad under another account
    await writeFile(
      join(charinfoDir, '[clan]bob', 'alicelad'),
      buildPvpgnCharInfo192({
        charName: 'AliceLad',
        accountName: '[clan]bob',
        createTime: 1_700_000_000,
        lastTime: 1_700_000_000,
      }),
    )
    // Characters under malformed & missing accounts
    await writeFile(
      join(charinfoDir, 'brokenhash', 'brokenacctchar'),
      buildPvpgnCharInfo192({
        charName: 'BrokenAcctChar',
        accountName: 'BrokenHash',
        createTime: 1_700_000_000,
        lastTime: 1_700_000_000,
      }),
    )
    await writeFile(
      join(charinfoDir, 'ghostacct', 'noacctchar'),
      buildPvpgnCharInfo192({
        charName: 'NoAcctChar',
        accountName: 'GhostAcct',
        createTime: 1_700_000_000,
        lastTime: 1_700_000_000,
      }),
    )

    // ── Ladders (1 valid binary D2XP + 1 malformed D2DV) ─────────────────────
    await writeFile(
      join(laddersDir, 'ladder.D2XP'),
      buildPvpgnBinaryLadder([
        { experience: 2_500_000_000, status: 0x60, level: 96, charClass: 3, charName: 'LadderKing' },
      ]),
    )
    await writeFile(join(laddersDir, 'ladder.D2DV'), new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x00]))

    const IMPORT_NOW_MS = 1_710_000_000_000

    // 1. Dry-run writes ZERO files!
    const dryReport = await importPvpgnDirectory({
      pvpgnDir: pvpgnRoot,
      outDir: dryOutDir,
      dryRun: true,
      nowMs: IMPORT_NOW_MS,
    })
    expect(dryReport.dryRun).toBe(true)
    expect(existsSync(dryOutDir)).toBe(false)
    expect(dryReport.accountsImported).toBe(3)
    expect(dryReport.malformedAccountsSkipped).toBe(2)
    expect(dryReport.charsImported).toBe(4) // AliceLad, MpSorc, BobIron, BobNonLad
    expect(dryReport.newbieSavesConverted).toBe(0)
    expect(dryReport.orphanSavesSkipped).toBe(1)
    expect(dryReport.orphanSaves).toEqual(['orphanhero'])
    expect(dryReport.missingSavesSkipped).toBe(1)
    expect(dryReport.corruptSavesSkipped).toBe(1)
    expect(dryReport.corruptSaves).toEqual(['corruptchar'])
    expect(dryReport.missingAccountCharsSkipped).toBe(2)
    expect(dryReport.malformedCharinfoSkipped).toBe(1)
    expect(dryReport.duplicateCharsSkipped).toBe(1)
    // Ladder = LadderKing (binary D2XP) + AliceLad (sc_exp backfill) + BobIron (hc_classic backfill)
    expect(dryReport.ladderEntries).toBe(3)
    expect(dryReport.ladderFilesParsed).toEqual(['ladder.D2XP'])
    expect(dryReport.issues.some((i) => i.category === 'malformed_ladder' && i.file === 'ladder.D2DV')).toBe(true)

    // 2. Real import
    const report = await importPvpgnDirectory({
      pvpgnDir: pvpgnRoot,
      outDir,
      nowMs: IMPORT_NOW_MS,
    })
    expect(report.dryRun).toBe(false)
    expect(report.accountsImported).toBe(3)
    expect(report.charsImported).toBe(4)
    expect(existsSync(join(outDir, 'accounts', '%5bclan%5dbob.json'))).toBe(true)

    const storage = new FileRealmStorage({ dataDir: outDir })
    await storage.init('post-import-boot')

    // Verify FILETIME fallback priorities (1: charinfo, 2: .d2s lastPlayed, 3: import now)
    expect((await storage.characters.getMeta('AliceLad'))?.playerInfoFileTime).toEqual(
      unixSecondsToWindowsFileTime(1_700_000_000),
    )
    expect((await storage.characters.getMeta('BobIron'))?.playerInfoFileTime).toEqual(
      unixSecondsToWindowsFileTime(1_691_234_567),
    )
    expect((await storage.characters.getMeta('BobNonLad'))?.playerInfoFileTime).toEqual(
      unixSecondsToWindowsFileTime(1_710_000_000),
    )

    // Verify ladder persisted (binary + backfilled saves)
    const scExpLadder = await storage.ladder.query({ mode: 'sc_exp' })
    expect(scExpLadder.entries.map((e) => e.name)).toEqual(['LadderKing', 'AliceLad'])
    const hcClassicLadder = await storage.ladder.query({ mode: 'hc_classic' })
    expect(hcClassicLadder.entries.map((e) => e.name)).toEqual(['BobIron'])

    // 3. Verify legacy passhash preserved as xsha1-v1 + transparent one-time upgrade + lockout guard
    const alicePre = await storage.accounts.getByUsername('Alice')
    expect(alicePre?.passwordHash).toEqual({ scheme: 'xsha1-v1', hex: passhashAlice })

    let clockMs = IMPORT_NOW_MS + 1000
    const accountService = new AccountService({
      accounts: storage.accounts,
      hasher: new NodeRealmPasswordHasher(),
      clock: { nowMs: () => clockMs },
    })

    // First login with MIXED-CASE password ("MyPass123") upgrades to scrypt-v1 (caseInsensitiveLegacy: true)
    const login1 = await accountService.login({ username: 'alice', password: 'MyPass123' })
    expect(login1.upgradedFromLegacyHash).toBe(true)
    const rawAliceOnDisk = await readFile(join(outDir, 'accounts', 'alice.json'), 'utf8')
    expect(rawAliceOnDisk).not.toContain(passhashAlice) // legacy XSha1 completely gone!
    const alicePost = await storage.accounts.getByUsername('Alice')
    expect(alicePost?.passwordHash.scheme).toBe('scrypt-v1')
    if (alicePost?.passwordHash.scheme === 'scrypt-v1') {
      expect(alicePost.passwordHash.caseInsensitiveLegacy).toBe(true)
    }

    // Second login with LOWERCASE ("mypass123") MUST STILL SUCCEED!
    clockMs += 1000
    const login2 = await accountService.login({ username: 'Alice', password: 'mypass123' })
    expect(login2.upgradedFromLegacyHash).toBe(false)
    await expect(
      accountService.login({ username: 'Alice', password: 'WrongPassword' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })

    // resetPassword clears caseInsensitiveLegacy -> case-sensitive enforcement
    await accountService.resetPassword('Alice', 'StrictNewPass!')
    await expect(
      accountService.login({ username: 'Alice', password: 'strictnewpass!' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect((await accountService.login({ username: 'Alice', password: 'StrictNewPass!' })).account.username).toBe('Alice')

    // Legacy bracket account `[clan]bob` authenticates & upgrades seamlessly
    const bobLogin = await accountService.login({ username: '[CLAN]BOB', password: 'clanpass9' })
    expect(bobLogin.upgradedFromLegacyHash).toBe(true)
    expect(bobLogin.account.username).toBe('[clan]bob')

    // Banned PvPGN account rejected
    try {
      await accountService.login({ username: 'BadUser', password: 'BanPass' })
      throw new Error('Expected ACCOUNT_BANNED')
    } catch (err) {
      expect(err).toBeInstanceOf(RealmDomainError)
      expect((err as RealmDomainError).code).toBe('ACCOUNT_BANNED')
      expect((err as RealmDomainError).message).toContain('rule violation')
    }

    // 4. I5: rejects outDir equal to or nested inside read-only pvpgnDir
    await expect(
      importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: pvpgnRoot }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(
      importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: join(pvpgnRoot, 'sub-out') }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    // 5. C1 regression: idempotent re-run preserves upgraded passwords AND all existing/backfilled ladder rows!
    await storage.ladder.upsertEntry({
      mode: 'sc_classic',
      name: 'PreExisting',
      charClass: 2,
      level: 88,
      experience: 1_400_000_000,
      hardcore: false,
      dead: false,
      expansion: false,
      ladder: true,
      updatedAt: IMPORT_NOW_MS,
    })
    const rerun = await importPvpgnDirectory({
      pvpgnDir: pvpgnRoot,
      outDir,
      nowMs: IMPORT_NOW_MS + 5000,
    })
    expect(rerun.accountsImported).toBe(0)
    expect(rerun.duplicateAccountsSkipped).toBe(3)
    expect(rerun.charsImported).toBe(0)
    expect(rerun.ladderEntries).toBe(4) // LadderKing + AliceLad + BobIron + PreExisting preserved!
    expect((await storage.ladder.query({ mode: 'sc_exp' })).entries.map((e) => e.name)).toEqual([
      'LadderKing',
      'AliceLad',
    ])
    expect((await storage.ladder.query({ mode: 'hc_classic' })).entries.map((e) => e.name)).toEqual([
      'BobIron',
    ])
    expect((await storage.ladder.query({ mode: 'sc_classic' })).entries.map((e) => e.name)).toEqual([
      'PreExisting',
    ])
    expect((await storage.accounts.getByUsername('Alice'))?.passwordHash.scheme).toBe('scrypt-v1')

    // 5. EVERY imported valid .d2s loads cleanly into D2gsKernelBridge113c.createEmptyRealmGame!
    const allImportedMetas = await storage.characters.listAll()
    expect(allImportedMetas).toHaveLength(4)
    const TOKEN = 0x22334455
    const PLAYER_DATA = 0x66778899
    let gid = 200

    for (const meta of allImportedMetas) {
      const rec = (await storage.characters.get(meta.charName))!
      expect(verifyD2sChecksum(rec.d2sBytes)).toBe(true)
      const decoded = readD2s(rec.d2sBytes)
      const gameId = gid++
      const entered: D2gsRealmEnterGameInfo113c[] = []
      const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
        realmHost: {
          findPlayerToken: (_name, tok, g) =>
            tok === TOKEN && g === gameId
              ? { accountName: meta.accountName, playerData: PLAYER_DATA }
              : null,
          getDatabaseCharacter: () => {},
          enterGame: (info) => entered.push(info),
          getLadderSeasonStart: () => ({ lo: 0, hi: 0 }),
        },
        drlgBundleData,
        initSeed: 0x30000000 + gameId,
        gameId,
        gameName: `Imp${gameId}`,
        expansion: meta.summary.expansion,
        hardcore: meta.summary.hardcore,
        ladder: meta.summary.ladder,
        difficulty: 0,
      })
      const opcodes: number[] = []
      bridge.onUncompressedS2CPacket((pkt) => {
        if (pkt.clientId === 1) opcodes.push(pkt.bytes[0]!)
      })
      try {
        const handle = bridge.registerHeadlessClient(1, {
          defaultCharName: meta.charName,
          defaultCharClass: decoded.classId,
          wireFormat: 'uncompressed',
          logonComplete: true,
        })
        bridge.feedC2SPacket(1, encodeC2s0x68Logon(decoded.classId, meta.charName, gameId, TOKEN))
        bridge.stepFrame()
        expect(
          bridge.deliverRealmCharacter(1, {
            save: rec.d2sBytes,
            playerData: PLAYER_DATA,
            playerInfo: meta.playerInfoFileTime,
          }),
        ).toBe(rec.d2sBytes.byteLength)
        bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
        bridge.stepFrame()
        expect(opcodes, `Imported ${meta.charName} rejected with 0xB4`).not.toContain(0xb4)
        expect(handle.getPlayerPtr(), `Imported ${meta.charName} playerPtr`).not.toBe(0)
        expect(entered).toHaveLength(1)
        expect(entered[0]).toMatchObject({
          gameId,
          charName: meta.charName,
          charClass: decoded.classId,
          level: decoded.level,
        })
      } finally {
        bridge.endGame()
      }
    }
  }, 60_000)

  it('converts authentic 130-byte v89 PvPGN newbie.save stubs into deterministic kernel-loadable v96 .d2s and rejects invalid stubs', async () => {
    // Unit-level v89 parser guards
    expect(parsePvpgnNewbieSaveV89(new Uint8Array(129))).toBeNull()
    expect(
      parsePvpgnNewbieSaveV89(
        buildPvpgnNewbieSaveV89({ charName: 'BadVer', classId: 1, status: 0x61, version: 0x58 }),
      ),
    ).toBeNull()
    expect(
      parsePvpgnNewbieSaveV89(buildPvpgnNewbieSaveV89({ charName: 'NoInit', classId: 1, status: 0x60 })),
    ).toBeNull()
    expect(
      parsePvpgnNewbieSaveV89(buildPvpgnNewbieSaveV89({ charName: 'DeadNew', classId: 1, status: 0x69 })),
    ).toBeNull()
    expect(
      parsePvpgnNewbieSaveV89(buildPvpgnNewbieSaveV89({ charName: 'BadCls', classId: 7, status: 0x61 })),
    ).toBeNull()
    expect(
      parsePvpgnNewbieSaveV89(
        buildPvpgnNewbieSaveV89({ charName: 'ClsDruid', classId: 5, status: 0x01 }), // Classic Druid illegal
      ),
    ).toBeNull()

    const root = await makeTempDir('d2realm-pvpgn-v89-')
    const pvpgnRoot = join(root, 'pvpgn')
    const out1 = join(root, 'out1')
    const out2 = join(root, 'out2')
    for (const sub of ['users', 'charsave', 'charinfo/newbieacct', 'ladders']) {
      await mkdir(join(pvpgnRoot, 'var', sub), { recursive: true })
    }
    await writeFile(
      join(pvpgnRoot, 'var', 'users', 'newbieacct'),
      `"BNET\\\\acct\\\\username"="NewbieAcct"\n"BNET\\\\acct\\\\passhash1"="${formatPvpgnPasshash1('Pass123')}"\n`,
    )

    // All 6 real observed PvPGN v89 status flag combinations
    const validCases = [
      { charName: 'StubClScNl', classId: 0 as const, status: 0x01, exp: false, hc: false, lad: false },
      { charName: 'StubExScNl', classId: 1 as const, status: 0x21, exp: true, hc: false, lad: false },
      { charName: 'StubClScLd', classId: 2 as const, status: 0x41, exp: false, hc: false, lad: true },
      { charName: 'StubClHcLd', classId: 3 as const, status: 0x45, exp: false, hc: true, lad: true },
      { charName: 'StubExScLd', classId: 4 as const, status: 0x61, exp: true, hc: false, lad: true },
      { charName: 'StubExHcLd', classId: 6 as const, status: 0x65, exp: true, hc: true, lad: true },
    ]
    const createSec = 1_750_000_000
    for (const tc of validCases) {
      const lower = tc.charName.toLowerCase()
      await writeFile(
        join(pvpgnRoot, 'var', 'charsave', lower),
        buildPvpgnNewbieSaveV89({ charName: tc.charName, classId: tc.classId, status: tc.status }),
      )
      await writeFile(
        join(pvpgnRoot, 'var', 'charinfo', 'newbieacct', lower),
        buildPvpgnCharInfo192({
          charName: tc.charName,
          accountName: 'NewbieAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: tc.status, charLevel: 1, charClass: tc.classId },
        }),
      )
    }

    // Invalid v89 stubs that must be rejected as corrupt_save (not converted)
    await writeFile(
      join(pvpgnRoot, 'var', 'charsave', 'mismatchcls'),
      buildPvpgnNewbieSaveV89({ charName: 'MismatchCls', classId: 1, status: 0x61 }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charinfo', 'newbieacct', 'mismatchcls'),
      buildPvpgnCharInfo192({
        charName: 'MismatchCls',
        accountName: 'NewbieAcct',
        createTime: createSec,
        lastTime: createSec,
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 4 },
      }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charsave', 'mismatchname'),
      buildPvpgnNewbieSaveV89({ charName: 'OtherName', classId: 1, status: 0x61 }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charinfo', 'newbieacct', 'mismatchname'),
      buildPvpgnCharInfo192({
        charName: 'MismatchName',
        accountName: 'NewbieAcct',
        createTime: createSec,
        lastTime: createSec,
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 1 },
      }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charsave', 'nosummary'),
      buildPvpgnNewbieSaveV89({ charName: 'NoSummary', classId: 1, status: 0x61 }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charinfo', 'newbieacct', 'nosummary'),
      buildPvpgnCharInfo192({
        charName: 'NoSummary',
        accountName: 'NewbieAcct',
        createTime: createSec,
        lastTime: createSec,
        // Truncate to 0x70 (no 16-byte summary)
      }).subarray(0, 0x70),
    )

    const nowMs = 1_760_000_000_000
    const dry = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: out1, dryRun: true, nowMs })
    const r1 = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: out1, nowMs })
    const r2 = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: out2, nowMs })
    const rerun = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir: out1, nowMs })

    expect(dry.charsImported).toBe(6)
    expect(dry.newbieSavesConverted).toBe(6)
    expect(dry.corruptSavesSkipped).toBe(3)
    expect(r1.charsImported).toBe(6)
    expect(r1.newbieSavesConverted).toBe(6)
    expect(r1.corruptSavesSkipped).toBe(3)
    expect(r2.newbieSavesConverted).toBe(6)
    expect(rerun.charsImported).toBe(0)
    expect(rerun.newbieSavesConverted).toBe(0)

    const storage1 = new FileRealmStorage({ dataDir: out1 })
    const storage2 = new FileRealmStorage({ dataDir: out2 })
    const TOKEN = 0x33445566
    const PLAYER_DATA = 0x778899aa
    let gid = 1
    for (const tc of validCases) {
      const rec1 = await storage1.characters.get(tc.charName)
      const rec2 = await storage2.characters.get(tc.charName)
      expect(rec1).not.toBeNull()
      expect(rec2).not.toBeNull()
      // Deterministic identical bytes across independent imports
      expect(Buffer.compare(Buffer.from(rec1!.d2sBytes), Buffer.from(rec2!.d2sBytes))).toBe(0)
      expect(verifyD2sChecksum(rec1!.d2sBytes)).toBe(true)
      const decoded = readD2s(rec1!.d2sBytes)
      expect(decoded.classId).toBe(tc.classId)
      expect(decoded.level).toBe(1)
      expect(rec1!.meta.summary.expansion).toBe(tc.exp)
      expect(rec1!.meta.summary.hardcore).toBe(tc.hc)
      expect(rec1!.meta.summary.ladder).toBe(tc.lad)

      // Verify converted v96 .d2s loads cleanly into D2gsKernelBridge113c
      const gameId = gid++
      let entered = false
      const opcodes: number[] = []
      const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
        realmHost: {
          findPlayerToken: (_n, tok, g) =>
            tok === TOKEN && g === gameId ? { accountName: 'NewbieAcct', playerData: PLAYER_DATA } : null,
          getDatabaseCharacter: () => {},
          enterGame: () => {
            entered = true
          },
          getLadderSeasonStart: () => ({ lo: 0, hi: 0 }),
        },
        drlgBundleData,
        initSeed: 0x40000000 + gameId,
        gameId,
        gameName: `V89${gameId}`,
        expansion: tc.exp,
        hardcore: tc.hc,
        ladder: tc.lad,
        difficulty: 0,
      })
      bridge.onUncompressedS2CPacket((pkt) => {
        if (pkt.clientId === 1) opcodes.push(pkt.bytes[0]!)
      })
      try {
        const handle = bridge.registerHeadlessClient(1, {
          defaultCharName: tc.charName,
          defaultCharClass: tc.classId,
          wireFormat: 'uncompressed',
          logonComplete: true,
        })
        bridge.feedC2SPacket(1, encodeC2s0x68Logon(tc.classId, tc.charName, gameId, TOKEN))
        bridge.stepFrame()
        expect(
          bridge.deliverRealmCharacter(1, {
            save: rec1!.d2sBytes,
            playerData: PLAYER_DATA,
            playerInfo: rec1!.meta.playerInfoFileTime,
          }),
        ).toBe(rec1!.d2sBytes.byteLength)
        bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
        bridge.stepFrame()
        expect(opcodes).not.toContain(0xb4)
        expect(handle.getPlayerPtr()).not.toBe(0)
        expect(entered).toBe(true)
      } finally {
        bridge.endGame()
      }
    }
  }, 60_000)

  it('reports explicit v89 guard diagnostics, all 6 charinfo summary mismatches, invalid_char_name classification, and leaves destination sessions untouched', async () => {
    const root = await makeTempDir('d2realm-pvpgn-v89-diag-')
    const pvpgnRoot = join(root, 'pvpgn')
    const outDir = join(root, 'out')
    for (const sub of ['users', 'charsave', 'charinfo/diagacct', 'ladders']) {
      await mkdir(join(pvpgnRoot, 'var', sub), { recursive: true })
    }
    await writeFile(
      join(pvpgnRoot, 'var', 'users', 'diagacct'),
      `"BNET\\\\acct\\\\username"="DiagAcct"\n"BNET\\\\acct\\\\passhash1"="${formatPvpgnPasshash1('DiagPass1')}"\n`,
    )

    // Pre-seed legacy sessions.json in outDir to prove importer passes { hydrateSessions: false }
    // and never scans, migrates, or unlinks destination session files.
    const legacySessionPath = join(outDir, 'sessions', 'sessions.json')
    const legacySessionPayload = JSON.stringify({
      schemaVersion: 1,
      sessions: [
        {
          token: 'preserve-me-during-import',
          accountName: 'DiagAcct',
          createdAt: 1000,
          expiresAt: 9_999_999_999_999,
          lastSeenAt: 1000,
        },
      ],
    })
    await mkdir(join(outDir, 'sessions'), { recursive: true })
    await writeFile(legacySessionPath, legacySessionPayload)

    const createSec = 1_750_000_000
    // Two valid stubs covering the remaining 2 of the 8 status combos (0x05 Classic HC NL, 0x25 Exp HC NL)
    const validStubs = [
      { file: 'valclhcnl', charName: 'ValClHcNl', classId: 2 as const, status: 0x05 },
      { file: 'valexhcnl', charName: 'ValExHcNl', classId: 5 as const, status: 0x25 },
    ]
    for (const tc of validStubs) {
      await writeFile(
        join(pvpgnRoot, 'var', 'charsave', tc.file),
        buildPvpgnNewbieSaveV89({ charName: tc.charName, classId: tc.classId, status: tc.status }),
      )
      await writeFile(
        join(pvpgnRoot, 'var', 'charinfo', 'diagacct', tc.file),
        buildPvpgnCharInfo192({
          charName: tc.charName,
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: tc.status, charLevel: 1, charClass: tc.classId },
        }),
      )
    }

    // M1: Authentic 130-byte v89 headers failing each internal guard must emit explicit v89 diagnostics
    // (NEVER falling through to "Invalid .d2s save size: 130 bytes") and land in corruptSaves[].
    const v89GuardFailures: ReadonlyArray<{
      readonly file: string
      readonly charName: string
      readonly stub: Uint8Array
      readonly summary: {
        readonly experience: number
        readonly charStatus: number
        readonly charLevel: number
        readonly charClass: number
      }
      readonly expectedPattern: RegExp
    }> = [
      {
        file: 'guarddead',
        charName: 'GuardDead',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardDead', classId: 1, status: 0x69 }),
        summary: { experience: 0, charStatus: 0x69, charLevel: 1, charClass: 1 },
        expectedPattern: /dead|0x0?8/i,
      },
      {
        file: 'guardnoinit',
        charName: 'GuardNoInit',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardNoInit', classId: 1, status: 0x60 }),
        summary: { experience: 0, charStatus: 0x60, charLevel: 1, charClass: 1 },
        expectedPattern: /init|0x0?1/i,
      },
      {
        file: 'guardunkbits',
        charName: 'GuardUnkBits',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardUnkBits', classId: 1, status: 0x81 }),
        summary: { experience: 0, charStatus: 0x81, charLevel: 1, charClass: 1 },
        expectedPattern: /0x81/i,
      },
      {
        file: 'guardbadcls',
        charName: 'GuardBadCls',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardBadCls', classId: 7, status: 0x61 }),
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 7 },
        expectedPattern: /class/i,
      },
      {
        file: 'guardclsdruid',
        charName: 'GuardClsDruid',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardClsDruid', classId: 5, status: 0x01 }),
        summary: { experience: 0, charStatus: 0x01, charLevel: 1, charClass: 5 },
        expectedPattern: /druid|assassin/i,
      },
      {
        file: 'guardclsasn',
        charName: 'GuardClsAsn',
        stub: buildPvpgnNewbieSaveV89({ charName: 'GuardClsAsn', classId: 6, status: 0x41 }),
        summary: { experience: 0, charStatus: 0x41, charLevel: 1, charClass: 6 },
        expectedPattern: /druid|assassin/i,
      },
      {
        file: 'guardblankname',
        charName: 'GuardBlankName',
        stub: buildPvpgnNewbieSaveV89({ charName: '', classId: 1, status: 0x61 }),
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 1 },
        expectedPattern: /empty|blank|name/i,
      },
    ]

    for (const tc of v89GuardFailures) {
      await writeFile(join(pvpgnRoot, 'var', 'charsave', tc.file), tc.stub)
      await writeFile(
        join(pvpgnRoot, 'var', 'charinfo', 'diagacct', tc.file),
        buildPvpgnCharInfo192({
          charName: tc.charName,
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: tc.summary,
        }),
      )
    }

    // M4: All 6 charinfo summary mismatch conditions against valid v89 stubs
    const summaryMismatchCases: ReadonlyArray<{
      readonly file: string
      readonly charName: string
      readonly charinfoBytes: Uint8Array
    }> = [
      {
        file: 'sumtruncbf',
        charName: 'SumTruncBf',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumTruncBf',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
        }).subarray(0, 0xbf),
      },
      {
        file: 'sumexpnonzero',
        charName: 'SumExpNonZero',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumExpNonZero',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 500, charStatus: 0x61, charLevel: 1, charClass: 1 },
        }),
      },
      {
        file: 'sumleveltwo',
        charName: 'SumLevelTwo',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumLevelTwo',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: 0x61, charLevel: 2, charClass: 1 },
        }),
      },
      {
        file: 'sumclsmismatch',
        charName: 'SumClsMismatch',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumClsMismatch',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 3 },
        }),
      },
      {
        file: 'sumdeadbit',
        charName: 'SumDeadBit',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumDeadBit',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: 0x69, charLevel: 1, charClass: 1 },
        }),
      },
      {
        file: 'sumstatusdiff',
        charName: 'SumStatusDiff',
        charinfoBytes: buildPvpgnCharInfo192({
          charName: 'SumStatusDiff',
          accountName: 'DiagAcct',
          createTime: createSec,
          lastTime: createSec,
          summary: { experience: 0, charStatus: 0x65, charLevel: 1, charClass: 1 },
        }),
      },
    ]

    for (const tc of summaryMismatchCases) {
      await writeFile(
        join(pvpgnRoot, 'var', 'charsave', tc.file),
        buildPvpgnNewbieSaveV89({ charName: tc.charName, classId: 1, status: 0x61 }),
      )
      await writeFile(join(pvpgnRoot, 'var', 'charinfo', 'diagacct', tc.file), tc.charinfoBytes)
    }

    // Invalid 1.13c char name on otherwise valid v89 stub -> invalidCharNamesSkipped (NOT corruptSavesSkipped)
    await writeFile(
      join(pvpgnRoot, 'var', 'charsave', 'badstub1'),
      buildPvpgnNewbieSaveV89({ charName: 'BadStub1', classId: 1, status: 0x61 }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charinfo', 'diagacct', 'badstub1'),
      buildPvpgnCharInfo192({
        charName: 'BadStub1',
        accountName: 'DiagAcct',
        createTime: createSec,
        lastTime: createSec,
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 1 },
      }),
    )

    // Non-v89 130-byte save (wrong version) still falls through to standard .d2s validation -> corrupt_save
    await writeFile(
      join(pvpgnRoot, 'var', 'charsave', 'nonv89stub'),
      buildPvpgnNewbieSaveV89({ charName: 'NonV89Stub', classId: 1, status: 0x61, version: 0x58 }),
    )
    await writeFile(
      join(pvpgnRoot, 'var', 'charinfo', 'diagacct', 'nonv89stub'),
      buildPvpgnCharInfo192({
        charName: 'NonV89Stub',
        accountName: 'DiagAcct',
        createTime: createSec,
        lastTime: createSec,
        summary: { experience: 0, charStatus: 0x61, charLevel: 1, charClass: 1 },
      }),
    )

    const nowMs = 1_760_000_000_000
    const expectedCorruptCount = v89GuardFailures.length + summaryMismatchCases.length + 1
    const dry = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir, dryRun: true, nowMs })
    const real = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir, nowMs })
    const rerun = await importPvpgnDirectory({ pvpgnDir: pvpgnRoot, outDir, nowMs })

    for (const report of [dry, real]) {
      expect(report.charsImported).toBe(2)
      expect(report.newbieSavesConverted).toBe(2)
      expect(report.invalidCharNamesSkipped).toBe(1)
      expect(report.corruptSavesSkipped).toBe(expectedCorruptCount)
      expect(report.corruptSaves).toHaveLength(expectedCorruptCount)
      expect(report.corruptSaves).not.toContain('badstub1')
      expect(report.corruptSaves).toContain('nonv89stub')

      for (const tc of v89GuardFailures) {
        expect(report.corruptSaves).toContain(tc.file)
        const issue = report.issues.find((i) => i.category === 'corrupt_save' && i.file === tc.file)
        expect(issue, `Missing corrupt_save issue for ${tc.file}`).toBeDefined()
        expect(issue!.reason).not.toContain('Invalid .d2s save size')
        expect(issue!.reason).toMatch(tc.expectedPattern)
      }

      for (const tc of summaryMismatchCases) {
        expect(report.corruptSaves).toContain(tc.file)
        const issue = report.issues.find((i) => i.category === 'corrupt_save' && i.file === tc.file)
        expect(issue, `Missing corrupt_save issue for ${tc.file}`).toBeDefined()
        expect(issue!.reason).not.toContain('Invalid .d2s save size')
      }

      const badNameIssue = report.issues.find(
        (i) => i.category === 'invalid_char_name' && i.file === 'badstub1',
      )
      expect(badNameIssue).toBeDefined()
    }

    expect(rerun.charsImported).toBe(0)
    expect(rerun.newbieSavesConverted).toBe(0)

    // Pre-existing legacy sessions.json must remain untouched by offline PvPGN import.
    expect(existsSync(legacySessionPath)).toBe(true)
    expect(await readFile(legacySessionPath, 'utf8')).toBe(legacySessionPayload)
  })
})
