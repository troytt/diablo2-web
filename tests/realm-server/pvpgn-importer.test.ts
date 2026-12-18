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
  PVPGN_CHARINFO_MAGIC,
  PVPGN_CHARINFO_VERSION,
  PVPGN_LADDER_HEADER_SIZE,
  PVPGN_NEWBIE_SAVE_SIZE,
  PVPGN_NEWBIE_SAVE_VERSION,
  computePvpgnLadderChecksum,
  importPvpgnDirectory,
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
  readonly realmName?: string
  readonly createTime: number
  readonly lastTime: number
  readonly summary?: {
    readonly experience: number
    readonly charStatus: number
    readonly charLevel: number
    readonly charClass: number
  }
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
  readonly version?: number
}): Uint8Array {
  const buf = new Uint8Array(PVPGN_NEWBIE_SAVE_SIZE)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, 0xaa55aa55, true)
  view.setUint32(0x04, opts.version ?? PVPGN_NEWBIE_SAVE_VERSION, true)
  const name = opts.charName.slice(0, 15)
  for (let i = 0; i < name.length; i++) buf[0x08 + i] = name.charCodeAt(i) & 0xff
  view.setUint16(0x18, opts.status & 0xffff, true)
  buf[0x22] = opts.classId & 0xff
  return buf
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
})
