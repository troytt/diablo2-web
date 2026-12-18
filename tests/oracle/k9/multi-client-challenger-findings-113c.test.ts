/**
 * `#2107` (`[K9-13]`): Independent Challenger RED Finding Tests.
 *
 * Each test in this file pins a concrete, reproducible failure exposed on
 * commit `c1bda718` in code newly added by `#2107`. All tests are expected to
 * fail on `c1bda718` and pass without edits once BUG-1, BUG-2, and BUG-3 are
 * fixed:
 *
 * - BUG-1a (`tools/oracle/run-oracle-scenario.sh:16-64, 88`):
 *   `eval "$(python3 ...)"` discards `python3`'s `SystemExit` on invalid
 *   `charName`, falls back to `ORACLE_CHAR_NAME=Oracle`, and invokes `run-oracle.sh`.
 * - BUG-1b (`tools/oracle/run-headless-oracle.sh:19-157`):
 *   Same `eval "$(python3 ...)"` exit-status swallowing: top-level invalid
 *   `charName` / `playersX` proceeds into `hook/build.sh` (and prefix copy),
 *   and `clients[]` errors fall through to `SAVE: unbound variable`.
 * - BUG-2a (`src/server-host/d2gs-kernel-bridge-113c.ts:5039`):
 *   Completing `C2S 0x6C` with corrupt/short `.d2s` bytes calls
 *   `parseAssembledClientSave113c` without `try/catch`, throwing uncaught out
 *   of `stepFrame()` and leaking `pClient+0x17C/+0x180` instead of rejecting
 *   cleanly with a 5-byte Queue-0 `S2C 0xB4` (`D2Game:0x6FC76140` -> `0x09` /
 *   `0x6FC761D1` -> `0x0E`).
 * - BUG-2b (`src/server-host/d2gs-kernel-bridge-113c.ts:5059-5080`):
 *   Error-`0x0E` rejection on `C2S 0x6B` never unlinks `pClient` from
 *   `pGame->pClientList (+0x88)`, global client-ID hash (`0x6FD307B8`), or
 *   global name hash (`0x6FD303B8`), and never decrements `pGame->nClients
 *   (+0x8C)` (violating `D2Game:0x6FC4E3DD -> 0x6FC6B7F0`).
 * - BUG-3a/b/c (`tools/oracle/headless/d2host-113c.c:612-642, 1304-1312`):
 *   Direct `d2host-113c-oof.exe` CLI fails open (`rc=0`) on `--clients 2`
 *   without `--scenario`, `clients 1` + `q0c` targeting unknown `clientId 2`,
 *   and single-client scenarios containing an orphan `client 2 ...` directive.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import { encodeC2s0x68Logon, encodeC2s0x6cSaveChunks } from '../../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVE_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

function linkedListContains(
  u32: (addr: number) => number,
  head: number,
  nextOffset: number,
  target: number,
): boolean {
  let cur = head >>> 0
  const needle = target >>> 0
  let guard = 0
  while (cur !== 0 && guard++ < 128) {
    if (cur === needle) return true
    cur = u32((cur + nextOffset) >>> 0) >>> 0
  }
  return false
}

function anyHashBucketContains(
  u32: (addr: number) => number,
  tableBase: number,
  bucketCount: number,
  nextOffset: number,
  target: number,
): boolean {
  for (let b = 0; b < bucketCount; b++) {
    const head = u32((tableBase + (b << 2)) >>> 0) >>> 0
    if (linkedListContains(u32, head, nextOffset, target)) return true
  }
  return false
}

describe('[#2107] Challenger Findings — BUG-1: shell eval "$(python3 ...)" swallows validation exit', () => {
  it('BUG-1a: run-oracle-scenario.sh aborts immediately on invalid charName instead of falling back to Oracle and invoking run-oracle.sh', () => {
    const work = mkdtempSync(join(tmpdir(), 'k9-bug1a-'))
    try {
      const oracleDir = join(work, 'tools', 'oracle')
      mkdirSync(oracleDir, { recursive: true })
      const scriptCopy = join(oracleDir, 'run-oracle-scenario.sh')
      copyFileSync(resolve(REPO_ROOT, 'tools/oracle/run-oracle-scenario.sh'), scriptCopy)
      chmodSync(scriptCopy, 0o755)

      const stubRunOracle = join(oracleDir, 'run-oracle.sh')
      writeFileSync(
        stubRunOracle,
        '#!/usr/bin/env bash\necho "STUB_RUN_ORACLE_CALLED ORACLE_CHAR_NAME=${ORACLE_CHAR_NAME:-}"\nexit 99\n',
      )
      chmodSync(stubRunOracle, 0o755)

      for (const badName of ['../evil', 'a/b', 'SixteenCharsLong']) {
        const scnPath = join(work, 'bad.json')
        const outPath = join(work, 'out.ndjson')
        writeFileSync(
          scnPath,
          JSON.stringify({
            seed: 1,
            save: 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s',
            frames: 5,
            difficulty: 0,
            charName: badName,
          }),
        )
        const res = spawnSync('bash', [scriptCopy, scnPath, outPath], {
          cwd: work,
          encoding: 'utf8',
          timeout: 10_000,
        })
        expect(res.stdout, `charName=${badName} invoked run-oracle.sh`).not.toContain(
          'STUB_RUN_ORACLE_CALLED',
        )
        expect(res.status, `charName=${badName} exit code`).not.toBe(0)
        expect(res.status, `charName=${badName} hit stub`).not.toBe(99)
        expect(res.stderr, `charName=${badName} stderr`).toMatch(/invalid charName/i)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('BUG-1b: run-headless-oracle.sh aborts immediately when scenario python validator exits non-zero (never enters build.sh or unbound variable)', () => {
    const work = mkdtempSync(join(tmpdir(), 'k9-bug1b-'))
    try {
      const oracleDir = join(work, 'tools', 'oracle')
      mkdirSync(join(oracleDir, 'hook'), { recursive: true })
      mkdirSync(join(oracleDir, 'headless'), { recursive: true })
      const scriptCopy = join(oracleDir, 'run-headless-oracle.sh')
      copyFileSync(resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'), scriptCopy)
      chmodSync(scriptCopy, 0o755)

      for (const sub of ['hook/build.sh', 'headless/build.sh']) {
        const stub = join(oracleDir, sub)
        writeFileSync(stub, '#!/usr/bin/env bash\necho "STUB_BUILD_CALLED" >&2\nexit 99\n')
        chmodSync(stub, 0o755)
      }

      const cases: ReadonlyArray<readonly [string, Record<string, unknown>, RegExp]> = [
        [
          'bad_top_charName',
          {
            seed: 1,
            save: 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s',
            frames: 5,
            difficulty: 0,
            charName: '../evil',
          },
          /invalid charName/i,
        ],
        [
          'bad_playersX',
          {
            seed: 1,
            save: 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s',
            frames: 5,
            difficulty: 0,
            playersX: 99,
          },
          /invalid playersX/i,
        ],
        [
          'empty_clients',
          {
            seed: 1,
            save: 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s',
            frames: 5,
            difficulty: 0,
            oracleS2cOutOfFrame: true,
            clients: [],
          },
          /clients/i,
        ],
      ]

      for (const [label, scn, expectedErr] of cases) {
        const scnPath = join(work, `${label}.json`)
        const outPath = join(work, `${label}.ndjson`)
        writeFileSync(scnPath, JSON.stringify(scn))
        const res = spawnSync('bash', [scriptCopy, scnPath, outPath], {
          cwd: work,
          encoding: 'utf8',
          timeout: 10_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: join(work, 'no-oracle'),
            ORACLE_BUILD: join(work, 'no-build'),
          },
        })
        expect(res.stderr, `${label} reached build.sh`).not.toContain('STUB_BUILD_CALLED')
        expect(res.status, `${label} exit`).not.toBe(0)
        expect(res.status, `${label} hit build stub`).not.toBe(99)
        expect(res.stderr, `${label} hit bash unbound variable`).not.toMatch(/unbound variable/i)
        expect(res.stderr, `${label} validation message`).toMatch(expectedErr)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('[#2107] Challenger Findings — BUG-2: C2S 0x6C corrupt save crash & 0x6B 0x0E kernel client-list leak', () => {
  it('BUG-2a: completing C2S 0x6C with corrupt/short .d2s bytes must not throw out of stepFrame(); rejects with Queue-0 S2C 0xB4 and frees save buffer', async () => {
    const resolver = await getSharedBootstrapResolver()
    const hostD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = ad.bridge.m
    const q0B4ByCid = new Map<number, Uint8Array>()
    const unsub = ad.bridge.onUncompressedS2CPacket((p) => {
      if (p.queue === 0 && p.bytes[0] === 0xb4 && !q0B4ByCid.has(p.clientId)) {
        q0B4ByCid.set(p.clientId, p.bytes.slice())
      }
    })
    try {
      ad.bridge.stepFrame()

      const corruptPayloads: ReadonlyArray<readonly [number, string, Uint8Array]> = [
        [2, 'ShortSave', new Uint8Array(64)],
        [3, 'BadMagic', new Uint8Array(765)],
      ]
      for (const [cid, name, badBytes] of corruptPayloads) {
        const h = ad.bridge.registerHeadlessClient(cid, {
          defaultCharName: name,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        ad.bridge.feedC2SPacket(cid, encodeC2s0x68Logon(3, name, 1, 12345))
        for (const ch of encodeC2s0x6cSaveChunks(badBytes)) {
          ad.bridge.feedC2SPacket(cid, ch)
        }
        ad.bridge.feedC2SPacket(cid, new Uint8Array([0x6b]))

        expect(() => ad.bridge.stepFrame(), `${name} must not crash stepFrame`).not.toThrow()

        const b4 = q0B4ByCid.get(cid)
        expect(b4, `${name} Queue-0 S2C 0xB4`).toBeDefined()
        expect(b4!.byteLength, `${name} S2C 0xB4 length`).toBe(5)
        const errCode = new DataView(b4!.buffer, b4!.byteOffset, b4!.byteLength).getUint32(1, true)
        // D2Game:0x6FC76140 returns 0x09 (bad header/magic) or 0x0C (bad checksum); 0x6FC761D1 returns 0x0E.
        expect([0x09, 0x0c, 0x0e], `${name} error code 0x${errCode.toString(16)}`).toContain(errCode)
        expect(h.getPlayerPtr(), `${name} pPlayer`).toBe(0)
        expect(h.getClientState(), `${name} dwClientState`).toBe(5)
        expect(m.u32((h.pClient + 0x17c) >>> 0), `${name} pSaveBuffer freed`).toBe(0)
        expect(m.u32((h.pClient + 0x180) >>> 0), `${name} cbSaveBuffer cleared`).toBe(0)
      }
    } finally {
      unsub()
    }
  })

  it('BUG-2b: C2S 0x6B error-0x0E rejection must unlink pClient from pGame+0x88, ID/name hashes & decrement pGame+0x8C (D2Game:0x6FC4E3DD -> 0x6FC6B7F0)', async () => {
    const resolver = await getSharedBootstrapResolver()
    const hostD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s')))
    const palD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-pal-guest.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = ad.bridge.m
    const pGame = ad.bridge.pGame
    const readU32 = (addr: number): number => m.u32(addr >>> 0) >>> 0

    const q0B4ByCid = new Map<number, string>()
    const unsub = ad.bridge.onUncompressedS2CPacket((p) => {
      if (p.queue === 0 && p.bytes[0] === 0xb4) {
        q0B4ByCid.set(p.clientId, Buffer.from(p.bytes).toString('hex'))
      }
    })
    try {
      ad.bridge.stepFrame()
      const nClientsBefore = readU32(pGame + 0x8c)
      expect(nClientsBefore).toBe(1)

      const rejected: ReadonlyArray<readonly [number, string, readonly Uint8Array[]]> = [
        [2, 'RejectMiss', []],
        [3, 'RejectOver', [new Uint8Array([0x6c, 4, 0x00, 0x20, 0, 0, 1, 2, 3, 4])]],
        [4, 'RejectPart', [encodeC2s0x6cSaveChunks(palD2s)[0]!]],
      ]
      for (const [cid, name, chunks] of rejected) {
        const h = ad.bridge.registerHeadlessClient(cid, {
          defaultCharName: name,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        ad.bridge.feedC2SPacket(cid, encodeC2s0x68Logon(3, name, 1, 12345))
        for (const ch of chunks) ad.bridge.feedC2SPacket(cid, ch)
        ad.bridge.feedC2SPacket(cid, new Uint8Array([0x6b]))
        ad.bridge.stepFrame()

        expect(q0B4ByCid.get(cid), name).toBe('b40e000000')
        expect(h.getPlayerPtr(), name).toBe(0)
        expect(h.getClientState(), name).toBe(5)
        expect(readU32(h.pClient + 0x17c), name).toBe(0)
        expect(readU32(h.pClient + 0x180), name).toBe(0)

        // Canonical CLIENTS_RemoveClientFromGame (0x6FC6B7F0) cleanup invariants:
        expect(readU32(pGame + 0x8c), `${name} leaked pGame->nClients (+0x8C)`).toBe(nClientsBefore)
        expect(
          linkedListContains(readU32, readU32(pGame + 0x88), 0x4a8, h.pClient),
          `${name} still linked in pGame->pClientList (+0x88)`,
        ).toBe(false)
        expect(
          linkedListContains(readU32, readU32(0x6fd307b8 + ((cid & 0xff) << 2)), 0x4ac, h.pClient),
          `${name} still linked in ID hash 0x6FD307B8`,
        ).toBe(false)
        expect(
          anyHashBucketContains(readU32, 0x6fd303b8, 256, 0x4b0, h.pClient),
          `${name} still linked in name hash 0x6FD303B8`,
        ).toBe(false)
      }

      // Subsequent frames continue cleanly with only Client 1 alive.
      for (let i = 0; i < 3; i++) ad.bridge.stepFrame()
      expect(readU32(pGame + 0x8c)).toBe(1)
    } finally {
      unsub()
    }
  })
})

describe('[#2107] Challenger Findings — BUG-3: direct d2host-113c-oof.exe CLI/scenario fail-closed gaps', () => {
  let workDir = ''
  let pfxDir = ''
  let wineDir = ''

  function runD2HostOof(
    scenarioText: string,
    extraArgs: readonly string[],
  ): {
    readonly status: number | null
    readonly done: boolean
    readonly stderr: string
    readonly stdout: string
  } {
    const driveC = join(pfxDir, 'drive_c')
    const outDir = join(driveC, 'oracle', 'out')
    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(driveC, 'oracle', 'scenario.txt'), scenarioText, 'utf8')

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WINEPREFIX: pfxDir,
      WINESERVER: join(wineDir, 'wineserver'),
      WINELOADER: join(wineDir, 'wine'),
      WINEDEBUG: '-all',
      WINEDLLOVERRIDES: 'mscoree,mshtml=;winex11.drv=;winedbg.exe=d',
    }
    delete env['DISPLAY']

    const res = spawnSync(
      join(wineDir, 'wine'),
      [
        'd2host-113c.exe',
        '--seed',
        '1',
        '--frames',
        '8',
        '--difficulty',
        '0',
        '--players',
        '1',
        '--char',
        'MpSorc',
        '--oracle-dll',
        'd2oracle.dll',
        ...extraArgs,
      ],
      {
        cwd: join(driveC, 'D2'),
        env,
        encoding: 'utf8',
        timeout: 45_000,
      },
    )
    spawnSync(join(wineDir, 'wineserver'), ['-k'], { env, stdio: 'ignore', timeout: 10_000 })
    return {
      status: res.status,
      done: existsSync(join(outDir, 'done')),
      stderr: res.stderr ?? '',
      stdout: res.stdout ?? '',
    }
  }

  beforeAll(() => {
    expect(isOracleToolchainAvailable113c()).toBe(true)
    const root = process.env['D2_ORACLE_ROOT'] ?? join(homedir(), '.local', 'opt', 'd2oracle')
    wineDir = join(root, 'wine', 'root', 'usr', 'lib', 'x86_64-linux-gnu', 'wine')
    workDir = mkdtempSync(join(tmpdir(), 'k9-bug3-d2host-'))

    const envBuild = process.env['ORACLE_BUILD']
    let buildDir: string
    if (
      envBuild &&
      existsSync(join(envBuild, 'd2host-113c-oof.exe')) &&
      existsSync(join(envBuild, 'd2oracle-oof.dll'))
    ) {
      buildDir = envBuild
    } else {
      buildDir = join(workDir, 'build')
      mkdirSync(buildDir, { recursive: true })
      execFileSync('bash', [resolve(REPO_ROOT, 'tools/oracle/hook/build.sh'), buildDir], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
        timeout: 60_000,
      })
      execFileSync('bash', [resolve(REPO_ROOT, 'tools/oracle/headless/build.sh'), buildDir], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
        timeout: 60_000,
      })
    }

    pfxDir = join(workDir, 'pfx')
    mkdirSync(pfxDir, { recursive: true })
    // Keep trailing `/.` outside `path.join`, which otherwise normalizes it away.
    execFileSync('cp', ['-a', `${join(root, 'wine', 'prefix')}/.`, `${pfxDir}/`], {
      timeout: 60_000,
    })

    const driveC = join(pfxDir, 'drive_c')
    expect(existsSync(join(driveC, 'D2', 'D2Game.dll'))).toBe(true)
    const saveDir = join(driveC, 'D2', 'Save')
    rmSync(saveDir, { recursive: true, force: true })
    mkdirSync(saveDir, { recursive: true })
    mkdirSync(join(driveC, 'oracle', 'out'), { recursive: true })
    copyFileSync(join(buildDir, 'd2host-113c-oof.exe'), join(driveC, 'D2', 'd2host-113c.exe'))
    copyFileSync(join(buildDir, 'd2oracle-oof.dll'), join(driveC, 'D2', 'd2oracle.dll'))
    copyFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s'), join(saveDir, 'MpSorc.d2s'))
    copyFileSync(resolve(SAVE_DIR, 'k9-mp-pal-guest.d2s'), join(saveDir, 'MpPal.d2s'))
  }, 120_000)

  afterAll(() => {
    if (workDir) {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('BUG-3a: rejects --clients 2 when --scenario is omitted', () => {
    const res = runD2HostOof('frames 8\n', ['--clients', '2'])
    expect(res.done, `unexpected done=true stdout=${res.stdout}`).toBe(false)
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBeNull()
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBe(0)
    expect(res.stderr).toMatch(/\[d2host-113c\].*(scenario|clients)/i)
  }, 60_000)

  it('BUG-3b: rejects q0c targeting unknown clientId 2 in a clients=1 scenario', () => {
    const res = runD2HostOof('frames 8\nclients 1\nq0c 5 2 6d0102030405060708\n', [
      '--scenario',
      'C:\\oracle\\scenario.txt',
    ])
    expect(res.done, `unexpected done=true stdout=${res.stdout}`).toBe(false)
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBeNull()
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBe(0)
    expect(res.stderr).toMatch(/\[d2host-113c\].*(q0c|clientId|clients)/i)
  }, 60_000)

  it('BUG-3c: rejects orphan client 2 directive in a single-client scenario (no clients >= 2)', () => {
    const res = runD2HostOof('frames 8\nclient 2 4 MpPal Save\\MpPal.d2s\n', [
      '--scenario',
      'C:\\oracle\\scenario.txt',
    ])
    expect(res.done, `unexpected done=true stdout=${res.stdout}`).toBe(false)
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBeNull()
    expect(res.status, `stdout=${res.stdout} stderr=${res.stderr}`).not.toBe(0)
    expect(res.stderr).toMatch(/\[d2host-113c\].*(client|clients)/i)
  }, 60_000)
})
