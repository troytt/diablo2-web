/**
 * Issue #2212 Gate 2 regression tests for cluster entrypoints, configuration, admin surfaces and
 * cluster mutual TLS (REPAIR_PLAN §5.2 T-D).
 *
 * Covers findings A15 (PvPGN importer CLI), B14, C01, B20 / B25 / S3 (config), B24 / C08 (CLI
 * merge), C06, C07, D04, the SPEC Rev 4 mTLS matrix (R3-M1), the `leaseTtlMs`-only override
 * (R3-M2), and the default `sqlitePath` under a symlinked `dataDir` at entrypoint level (R3-I1/I2).
 *
 * Certificates for the mTLS matrix are generated at test time with the host `openssl` into a
 * temporary directory; the cases are skipped (not failed) when `openssl` is unavailable. No key
 * material is checked in.
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { connect as netConnect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealmDomainError } from '../../src/server-host/index.ts'
import {
  AdminAuditLog,
  SqliteRealmStorage,
  formatPrometheusMetrics,
  loadRealmServerConfigFromCli,
  resolveRealmServerConfig,
  startGameNode,
  startRealmServer,
  type ClusterNodeStatusSnapshot,
  type GameNodeHandle,
  type RealmLogEntry,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { CONTROL_LINK_TLS_FAILURE_LOG_MESSAGE } from '../../realm-server/game-node.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  waitUntil,
} from './daemon-test-helpers.ts'

const CLUSTER_SECRET = 'test-entry-cluster-secret-2212-7c1e'

const tempDirs: string[] = []
const servers: RealmServerHandle[] = []
const nodes: GameNodeHandle[] = []

function tempDir(prefix: string): string {
  const dir = makeTempRealmDir(prefix)
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const n of nodes.splice(0, nodes.length)) {
    await n.close().catch(() => {})
  }
  for (const s of servers.splice(0, servers.length)) {
    await s.close().catch(() => {})
  }
  while (tempDirs.length > 0) {
    removeTempRealmDir(tempDirs.pop()!)
  }
})

/** Resolves `true` when a TCP connect to the loopback port succeeds, `false` when refused. */
async function canConnect(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolveConn) => {
    const sock = netConnect(port, '127.0.0.1')
    sock.once('connect', () => {
      sock.destroy()
      resolveConn(true)
    })
    sock.once('error', () => {
      sock.destroy()
      resolveConn(false)
    })
  })
}

function controlInput(dir: string, extra?: Record<string, unknown>) {
  return {
    role: 'control' as const,
    storage: 'sqlite' as const,
    sqlitePath: join(dir, 'realm.sqlite'),
    host: '127.0.0.1',
    port: 0,
    tls: false as const,
    dataDir: dir,
    drlgBundleDir: null,
    allowSyntheticWorldForTests: true,
    workerMode: 'inline' as const,
    scryptParams: FAST_SCRYPT_PARAMS,
    logLevel: 'silent' as const,
    ...extra,
  }
}

function nodeConfigInput(cluster: Record<string, unknown>) {
  return {
    role: 'game-node' as const,
    host: '127.0.0.1',
    port: 0,
    tls: false as const,
    drlgBundleDir: null,
    allowSyntheticWorldForTests: true,
    cluster: {
      nodeId: 'gs-01',
      region: 'cn-sh',
      controlUrl: 'ws://127.0.0.1:9443',
      secret: CLUSTER_SECRET,
      ...cluster,
    },
  }
}

// ─── B14 / C01: startup failure and shutdown cleanup ─────────────────────────

describe('Issue #2212 Gate 2 regressions: startRealmServer startup failure & close() cleanup (B14, C01)', () => {
  it('B14: a missing cluster TLS file rejects startup and closes the already-opened storage', async () => {
    const dir = tempDir('d2web-entry-b14-')
    const storage = new SqliteRealmStorage({ sqlitePath: join(dir, 'override.sqlite') })
    const closeSpy = vi.spyOn(storage, 'close')

    await expect(
      startRealmServer({
        ...controlInput(dir),
        storageOverride: storage,
        cluster: {
          host: '127.0.0.1',
          port: 0,
          secret: CLUSTER_SECRET,
          tls: { certPath: join(dir, 'missing.crt'), keyPath: join(dir, 'missing.key') },
        },
      }),
    ).rejects.toThrow()
    expect(closeSpy).toHaveBeenCalled()

    // Same failure with the server-owned SQLite handle: no file descriptor may stay open on it.
    const ownedDir = tempDir('d2web-entry-b14-owned-')
    const ownedDb = join(ownedDir, 'realm.sqlite')
    await expect(
      startRealmServer({
        ...controlInput(ownedDir),
        cluster: {
          host: '127.0.0.1',
          port: 0,
          secret: CLUSTER_SECRET,
          tls: { certPath: join(ownedDir, 'missing.crt'), keyPath: join(ownedDir, 'missing.key') },
        },
      }),
    ).rejects.toThrow()
    if (existsSync('/proc/self/fd')) {
      const leaked = readdirSync('/proc/self/fd')
        .map((fd) => {
          try {
            return readlinkSync(`/proc/self/fd/${fd}`)
          } catch {
            return ''
          }
        })
        .filter((target) => target.startsWith(ownedDb))
      expect(leaked).toEqual([])
    }
  })

  it('C01: close() finishes hub, listener and storage cleanup (storage last) and rethrows the first step error', async () => {
    const dir = tempDir('d2web-entry-c01-')
    const storage = new SqliteRealmStorage({ sqlitePath: join(dir, 'realm.sqlite') })
    const control = await startRealmServer({
      ...controlInput(dir),
      storageOverride: storage,
      cluster: { host: '127.0.0.1', port: 0, tls: false, secret: CLUSTER_SECRET },
    })
    servers.push(control)
    const hubPort = Number(new URL(control.controlHub!.url).port)
    const httpPort = Number(new URL(control.url).port)
    expect(await canConnect(hubPort)).toBe(true)
    expect(await canConnect(httpPort)).toBe(true)

    // A lock owned by this boot whose release throws during the shutdown sweep.
    await storage.locks.acquireCharLock('CloseHero', {
      accountName: 'closeacct',
      state: 'ingame',
      owner: 'game',
      bootId: control.bootId,
      lockToken: 'close-lock-token-1',
      acquiredAt: Date.now(),
      gameId: 7,
      workerId: 0,
    })
    const releaseSpy = vi
      .spyOn(storage.locks, 'releaseCharLock')
      .mockRejectedValue(new Error('injected lock release failure'))
    const firstStepError = new Error('injected first shutdown step failure')
    vi.spyOn(control.gameManager, 'releaseAllOwnedLocks').mockImplementation(async () => {
      // Exercise the throwing lock release, then fail the step itself.
      await storage.locks.releaseCharLock('CloseHero', 'close-lock-token-1').catch(() => {})
      throw firstStepError
    })
    const hubCloseSpy = vi.spyOn(control.controlHub!, 'close')
    const storageCloseSpy = vi.spyOn(storage, 'close')

    await expect(control.close()).rejects.toBe(firstStepError)

    expect(releaseSpy).toHaveBeenCalled()
    expect(hubCloseSpy).toHaveBeenCalledTimes(1)
    expect(storageCloseSpy).toHaveBeenCalledTimes(1)
    expect(storageCloseSpy.mock.invocationCallOrder[0]!).toBeGreaterThan(
      hubCloseSpy.mock.invocationCallOrder[0]!,
    )
    expect(await canConnect(hubPort)).toBe(false)
    expect(await canConnect(httpPort)).toBe(false)
  })

  it('C01: a throwing lock release alone never leaves the hub, listener or storage open', async () => {
    const dir = tempDir('d2web-entry-c01b-')
    const storage = new SqliteRealmStorage({ sqlitePath: join(dir, 'realm.sqlite') })
    const control = await startRealmServer({
      ...controlInput(dir),
      storageOverride: storage,
      cluster: { host: '127.0.0.1', port: 0, tls: false, secret: CLUSTER_SECRET },
    })
    servers.push(control)
    const hubPort = Number(new URL(control.controlHub!.url).port)
    const httpPort = Number(new URL(control.url).port)
    await storage.locks.acquireCharLock('SweepHero', {
      accountName: 'sweepacct',
      state: 'ingame',
      owner: 'game',
      bootId: control.bootId,
      lockToken: 'sweep-lock-token-1',
      acquiredAt: Date.now(),
      gameId: 9,
      workerId: 0,
    })
    const injected = new Error('injected lock release failure')
    const releaseSpy = vi.spyOn(storage.locks, 'releaseCharLock').mockRejectedValue(injected)
    const storageCloseSpy = vi.spyOn(storage, 'close')

    const outcome = await control.close().then(
      () => null,
      (err: unknown) => err,
    )
    // Either the step swallows the error or close() rethrows exactly it; never a different error.
    if (outcome !== null) expect(outcome).toBe(injected)
    expect(releaseSpy).toHaveBeenCalled()
    expect(storageCloseSpy).toHaveBeenCalledTimes(1)
    expect(await canConnect(hubPort)).toBe(false)
    expect(await canConnect(httpPort)).toBe(false)
  })
})

// ─── B20 / B25 / S3 / R3-M2: cluster configuration validation ────────────────

describe('Issue #2212 Gate 2 regressions: cluster configuration validation (B20, B25, S3, R3-M2)', () => {
  it.each([
    { leaseTtlMs: 3_000, leaseRenewIntervalMs: 2_000, leaseSafetyMarginMs: 1_000, label: 'renew + margin == ttl' },
    { leaseTtlMs: 3_000, leaseRenewIntervalMs: 2_000, leaseSafetyMarginMs: 1_500, label: 'renew + margin > ttl' },
    { leaseTtlMs: 30_000, leaseRenewIntervalMs: 25_000, leaseSafetyMarginMs: 5_000, label: 'default ttl, sum == ttl' },
  ])('S3: rejects $label on both roles', ({ leaseTtlMs, leaseRenewIntervalMs, leaseSafetyMarginMs }) => {
    const lease = { leaseTtlMs, leaseRenewIntervalMs, leaseSafetyMarginMs }
    expect(() => resolveRealmServerConfig(nodeConfigInput(lease))).toThrow(
      /leaseRenewIntervalMs.*leaseSafetyMarginMs.*less than leaseTtlMs/,
    )
    const dir = tempDir('d2web-entry-s3-')
    expect(() =>
      resolveRealmServerConfig({
        ...controlInput(dir),
        cluster: { host: '127.0.0.1', port: 0, tls: false, secret: CLUSTER_SECRET, ...lease },
      }),
    ).toThrow(/leaseRenewIntervalMs.*leaseSafetyMarginMs.*less than leaseTtlMs/)
  })

  it('S3: accepts the largest renew + margin strictly below the ttl', () => {
    const cfg = resolveRealmServerConfig(
      nodeConfigInput({ leaseTtlMs: 3_000, leaseRenewIntervalMs: 2_000, leaseSafetyMarginMs: 999 }),
    )
    expect(cfg.cluster?.leaseRenewIntervalMs).toBe(2_000)
    expect(cfg.cluster?.leaseSafetyMarginMs).toBe(999)
  })

  it.each([1_000, 3_000, 30_000, 300_000])(
    'R3-M2: overriding only leaseTtlMs=%i resolves to valid derived renew and margin defaults',
    (leaseTtlMs) => {
      const dir = tempDir('d2web-entry-ttl-')
      const resolved = [
        resolveRealmServerConfig(nodeConfigInput({ leaseTtlMs })),
        resolveRealmServerConfig({
          ...controlInput(dir),
          cluster: { host: '127.0.0.1', port: 0, tls: false, secret: CLUSTER_SECRET, leaseTtlMs },
        }),
      ]
      for (const cfg of resolved) {
        const cluster = cfg.cluster!
        expect(cluster.leaseTtlMs).toBe(leaseTtlMs)
        expect(cluster.leaseRenewIntervalMs).toBeGreaterThanOrEqual(200)
        expect(cluster.leaseSafetyMarginMs).toBeGreaterThanOrEqual(100)
        expect(cluster.leaseRenewIntervalMs + cluster.leaseSafetyMarginMs).toBeLessThan(leaseTtlMs)
      }
    },
  )

  it.each(['caPath', 'certPath', 'keyPath'] as const)(
    'B20: rejects a NUL byte in cluster.clientTls.%s',
    (field) => {
      const clientTls = {
        caPath: '/nonexistent/ca.crt',
        certPath: '/nonexistent/node.crt',
        keyPath: '/nonexistent/node.key',
        [field]: '/nonexistent/evil\0.pem',
      }
      expect(() =>
        resolveRealmServerConfig(
          nodeConfigInput({ controlUrl: 'wss://control.example.com:9443', clientTls }),
        ),
      ).toThrow(new RegExp(`clientTls\\.${field}.*NUL`))
    },
  )

  it.each([
    'ws://0x7f000001:9443',
    'ws://0177.0.0.1:9443',
    'ws://2130706433:9443',
    'ws://127.1:9443',
    'ws://[0:0:0:0:0:0:0:1]:9443',
  ])('B25: rejects non-canonical loopback host in plaintext controlUrl %s', (controlUrl) => {
    expect(() => resolveRealmServerConfig(nodeConfigInput({ controlUrl }))).toThrow(
      /plaintext ws:\/\/ to non-loopback host/,
    )
    // The explicit private-link opt-in is unaffected.
    expect(
      resolveRealmServerConfig(nodeConfigInput({ controlUrl, allowInsecureNonLocalRpc: true })).cluster
        ?.allowInsecureNonLocalRpc,
    ).toBe(true)
  })

  it.each(['ws://127.0.0.1:9443', 'ws://[::1]:9443', 'ws://localhost:9443'])(
    'B25: still accepts canonical loopback controlUrl %s',
    (controlUrl) => {
      expect(resolveRealmServerConfig(nodeConfigInput({ controlUrl })).cluster?.controlUrl).toBe(controlUrl)
    },
  )

  it('B20: a malformed controlUrl error does not echo the supplied URL', () => {
    const marker = 'p4ssw0rd-marker-2212'
    for (const controlUrl of [`ws://[${marker}`, `not-a-url-${marker}`, `ws://${marker}:notaport`]) {
      let message = ''
      try {
        resolveRealmServerConfig(nodeConfigInput({ controlUrl }))
      } catch (err) {
        message = err instanceof Error ? err.message : String(err)
      }
      expect(message, `controlUrl ${JSON.stringify(controlUrl)} must be rejected`).not.toBe('')
      expect(message).not.toContain(marker)
    }
  })
})

// ─── B24 / C08: CLI, env and file merge for cluster TLS and alias flags ──────

describe('Issue #2212 Gate 2 regressions: CLI / env / file merge (B24, C08)', () => {
  function writeControlConfig(dir: string, cluster: Record<string, unknown>): string {
    const file = join(dir, 'realm.json')
    writeFileSync(
      file,
      JSON.stringify({
        role: 'control',
        storage: 'sqlite',
        host: '127.0.0.1',
        port: 8443,
        tls: false,
        dataDir: join(dir, 'data'),
        cluster: { host: '127.0.0.1', port: 9441, secret: CLUSTER_SECRET, ...cluster },
      }),
    )
    return file
  }

  it('B24: --cluster-tls-ca alone merges into the file cluster.tls and keeps cert and key', () => {
    const dir = tempDir('d2web-entry-b24-')
    const file = writeControlConfig(dir, {
      tls: { certPath: join(dir, 'file.crt'), keyPath: join(dir, 'file.key') },
    })
    const viaCli = loadRealmServerConfigFromCli(['--config', file, `--cluster-tls-ca=${join(dir, 'ca.crt')}`], {})
    expect(viaCli.cluster?.tls).toEqual({
      certPath: join(dir, 'file.crt'),
      keyPath: join(dir, 'file.key'),
      caPath: join(dir, 'ca.crt'),
    })
    const viaEnv = loadRealmServerConfigFromCli(['--config', file], {
      REALM_CLUSTER_TLS_CA: join(dir, 'env-ca.crt'),
    })
    expect(viaEnv.cluster?.tls).toEqual({
      certPath: join(dir, 'file.crt'),
      keyPath: join(dir, 'file.key'),
      caPath: join(dir, 'env-ca.crt'),
    })
  })

  it('B24: --cluster-tls-ca alone without any cluster TLS cert/key throws instead of being dropped', () => {
    const dir = tempDir('d2web-entry-b24-noca-')
    const noTls = writeControlConfig(dir, {})
    expect(() =>
      loadRealmServerConfigFromCli(['--config', noTls, `--cluster-tls-ca=${join(dir, 'ca.crt')}`], {}),
    ).toThrow(/cluster-tls-ca/)
    expect(() =>
      loadRealmServerConfigFromCli(
        ['--dev-no-tls', '--role=control', '--cluster-secret', CLUSTER_SECRET, `--cluster-tls-ca=${join(dir, 'ca.crt')}`],
        {},
      ),
    ).toThrow(/cluster-tls-ca/)
  })

  it('B24: a cert-only override keeps the file key and CA; a key-only override keeps the file cert', () => {
    const dir = tempDir('d2web-entry-b24-cert-')
    const file = writeControlConfig(dir, {
      tls: {
        certPath: join(dir, 'file.crt'),
        keyPath: join(dir, 'file.key'),
        caPath: join(dir, 'file-ca.crt'),
      },
    })
    const certOnly = loadRealmServerConfigFromCli(
      ['--config', file, `--cluster-tls-cert=${join(dir, 'new.crt')}`],
      {},
    )
    expect(certOnly.cluster?.tls).toEqual({
      certPath: join(dir, 'new.crt'),
      keyPath: join(dir, 'file.key'),
      caPath: join(dir, 'file-ca.crt'),
    })
    const keyOnly = loadRealmServerConfigFromCli(
      ['--config', file, `--cluster-tls-key=${join(dir, 'new.key')}`],
      {},
    )
    expect(keyOnly.cluster?.tls).toEqual({
      certPath: join(dir, 'file.crt'),
      keyPath: join(dir, 'new.key'),
      caPath: join(dir, 'file-ca.crt'),
    })
  })

  it('B24: a non-object file cluster.clientTls is rejected rather than coerced to {}', () => {
    const dir = tempDir('d2web-entry-b24-ctls-')
    const file = join(dir, 'node.json')
    for (const clientTls of ['oops', 7, ['a'], true]) {
      writeFileSync(
        file,
        JSON.stringify({
          role: 'game-node',
          host: '127.0.0.1',
          tls: false,
          cluster: {
            nodeId: 'gs-01',
            controlUrl: 'wss://control.example.com:9443',
            secret: CLUSTER_SECRET,
            clientTls,
          },
        }),
      )
      expect(() => loadRealmServerConfigFromCli(['--config', file], {})).toThrow(/clientTls/)
    }
  })

  it('C08: alias flags are last-wins in either order', () => {
    const base = ['--dev-no-tls', '--role=control', '--cluster-secret', CLUSTER_SECRET]
    const aliasLast = loadRealmServerConfigFromCli(
      [...base, '--allow-insecure-non-local-rpc=false', '--cluster-allow-insecure-non-local-rpc=true'],
      {},
    )
    expect(aliasLast.cluster?.allowInsecureNonLocalRpc).toBe(true)
    const canonicalLast = loadRealmServerConfigFromCli(
      [...base, '--cluster-allow-insecure-non-local-rpc=true', '--allow-insecure-non-local-rpc=false'],
      {},
    )
    expect(canonicalLast.cluster?.allowInsecureNonLocalRpc).toBe(false)
    // CLI still beats env.
    const cliOverEnv = loadRealmServerConfigFromCli(
      [...base, '--cluster-allow-insecure-non-local-rpc=false'],
      { REALM_ALLOW_INSECURE_NON_LOCAL_RPC: 'true' },
    )
    expect(cliOverEnv.cluster?.allowInsecureNonLocalRpc).toBe(false)
  })

  it('C08: an empty env value does not mask its alias', () => {
    const base = ['--dev-no-tls', '--role=control', '--cluster-secret', CLUSTER_SECRET]
    const insecure = loadRealmServerConfigFromCli(base, {
      REALM_ALLOW_INSECURE_NON_LOCAL_RPC: '',
      REALM_CLUSTER_ALLOW_INSECURE_NON_LOCAL_RPC: 'true',
    })
    expect(insecure.cluster?.allowInsecureNonLocalRpc).toBe(true)

    const dir = tempDir('d2web-entry-c08-')
    const aliasPath = join(dir, 'alias.sqlite')
    const sqlite = loadRealmServerConfigFromCli([...base, '--storage=sqlite'], {
      REALM_SERVER_SQLITE_PATH: '',
      REALM_SQLITE_PATH: aliasPath,
      REALM_SERVER_SQLITE_WAL_AUTOCHECKPOINT: '',
      REALM_SQLITE_WAL_AUTOCHECKPOINT: '250',
    })
    expect(sqlite.sqlitePath).toBe(aliasPath)
    expect(sqlite.sqliteWalAutocheckpoint).toBe(250)

    // The primary name still wins when it is non-empty.
    const primary = loadRealmServerConfigFromCli([...base, '--storage=sqlite'], {
      REALM_SERVER_SQLITE_PATH: join(dir, 'primary.sqlite'),
      REALM_SQLITE_PATH: aliasPath,
    })
    expect(primary.sqlitePath).toBe(join(dir, 'primary.sqlite'))
  })
})

// ─── C06 / C07: admin surfaces ───────────────────────────────────────────────

describe('Issue #2212 Gate 2 regressions: admin metrics and audit hook (C06, C07)', () => {
  it("C06: formatPrometheusMetrics emits cluster metrics only for role 'control', even when nodes are present", async () => {
    const dir = tempDir('d2web-entry-c06-')
    const control = await startRealmServer({
      ...controlInput(dir),
      cluster: { host: '127.0.0.1', port: 0, tls: false, secret: CLUSTER_SECRET },
    })
    servers.push(control)
    const status = control.getStatus()
    const node: ClusterNodeStatusSnapshot = {
      nodeId: 'gs-01',
      nodeBootId: 'boot-c06-1',
      region: 'cn-sh',
      state: 'online',
      draining: false,
      drainReason: null,
      workerMode: 'inline',
      drlgHash: 'synthetic-test-world',
      maxGames: 8,
      activeGames: 1,
      activeClients: 2,
      tickAvgMs: 1,
      tickP95Ms: 2,
      tickP99Ms: 3,
      rssBytes: 1_000,
      heapUsedBytes: 500,
      connectedAt: 1,
      lastHeartbeatAt: 2,
      heartbeatAgeMs: 3,
      offlineAt: null,
    }

    for (const role of ['all', undefined] as const) {
      const text = formatPrometheusMetrics({ ...status, role, nodes: [node] } as typeof status)
      expect(text, `role=${String(role)}`).not.toMatch(/d2_realm_cluster_/)
      expect(text).toMatch(/^d2_realm_up /m)
    }
    const controlText = formatPrometheusMetrics({ ...status, role: 'control', nodes: [node] } as typeof status)
    expect(controlText).toMatch(/^d2_realm_cluster_nodes\{state="online"\} 1$/m)
    const emptyControlText = formatPrometheusMetrics({ ...status, role: 'control', nodes: [] } as typeof status)
    expect(emptyControlText).toMatch(/^d2_realm_cluster_nodes\{state="online"\} 0$/m)
  })

  it('C07: an onAppended hook returning a rejected promise (or throwing) causes no unhandledRejection and keeps the entry durable', async () => {
    const dir = tempDir('d2web-entry-c07-')
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      let calls = 0
      const log = new AdminAuditLog(join(dir, 'audit.ndjson'), {
        onAppended: (() => {
          calls++
          if (calls === 1) return Promise.reject(new Error('injected async mirror failure'))
          if (calls === 2) throw new Error('injected sync mirror failure')
          // A thenable that rejects without being a native Promise.
          return { then: (_ok: unknown, fail: (err: Error) => void) => fail(new Error('injected thenable failure')) }
        }) as unknown as (entry: unknown) => void,
      })
      for (let i = 0; i < 3; i++) {
        const entry = await log.append({
          actor: 'op',
          method: 'POST',
          path: `/admin/api/nodes/gs-0${i}/drain`,
          ok: true,
          statusCode: 200,
          summary: `drain ${i}`,
        })
        expect(entry.path).toBe(`/admin/api/nodes/gs-0${i}/drain`)
      }
      expect(calls).toBe(3)
      // Unhandled rejections are reported after the microtask queue drains and a macrotask turn.
      await new Promise<void>((r) => setImmediate(r))
      await new Promise<void>((r) => setImmediate(r))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

// ─── D04 / R3-M1: cluster mutual TLS matrix ──────────────────────────────────

interface MtlsMaterial {
  readonly caCert: string
  readonly serverCert: string
  readonly serverKey: string
  readonly nodeCert: string
  readonly nodeKey: string
  readonly otherCaNodeCert: string
  readonly otherCaNodeKey: string
}

function opensslAvailable(): boolean {
  try {
    return spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0
  } catch {
    return false
  }
}

const HAS_OPENSSL = opensslAvailable()
const OPENSSL_SKIP_REASON = HAS_OPENSSL ? '' : ' [skipped: host openssl not available]'

/** Generates two throwaway CAs, a server certificate for 127.0.0.1 and two client certificates. */
function generateMtlsMaterial(dir: string): MtlsMaterial {
  const cnf = join(dir, 'openssl.cnf')
  writeFileSync(cnf, '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=unused\n')
  writeFileSync(
    join(dir, 'server.ext'),
    'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n',
  )
  writeFileSync(join(dir, 'client.ext'), 'extendedKeyUsage=clientAuth\n')
  const run = (args: readonly string[]): void => {
    const res = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' })
    if (res.status !== 0) {
      throw new Error(`openssl ${args[0]} failed (${String(res.status)}): ${res.stderr}`)
    }
  }
  const ecKey = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  const makeCa = (name: string): void => {
    run([
      'req', '-x509', '-config', cnf, ...ecKey, '-sha256', '-days', '2',
      '-subj', `/CN=d2web test ${name}`,
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout', `${name}.key`, '-out', `${name}.crt`,
    ])
  }
  const makeLeaf = (name: string, ca: string, cn: string, ext: string): void => {
    run(['req', '-new', '-config', cnf, ...ecKey, '-subj', `/CN=${cn}`, '-keyout', `${name}.key`, '-out', `${name}.csr`])
    run([
      'x509', '-req', '-in', `${name}.csr`, '-CA', `${ca}.crt`, '-CAkey', `${ca}.key`,
      '-CAcreateserial', '-sha256', '-days', '2', '-extfile', ext, '-out', `${name}.crt`,
    ])
  }
  makeCa('ca')
  makeCa('other-ca')
  makeLeaf('server', 'ca', '127.0.0.1', 'server.ext')
  makeLeaf('node', 'ca', 'gs-01', 'client.ext')
  makeLeaf('other-node', 'other-ca', 'gs-01', 'client.ext')
  return {
    caCert: join(dir, 'ca.crt'),
    serverCert: join(dir, 'server.crt'),
    serverKey: join(dir, 'server.key'),
    nodeCert: join(dir, 'node.crt'),
    nodeKey: join(dir, 'node.key'),
    otherCaNodeCert: join(dir, 'other-node.crt'),
    otherCaNodeKey: join(dir, 'other-node.key'),
  }
}

describe('Issue #2212 Gate 2 regressions: cluster mutual TLS matrix (D04, R3-M1)', () => {
  async function bootTlsControl(material: MtlsMaterial, withClientCa: boolean): Promise<RealmServerHandle> {
    const dir = tempDir('d2web-entry-mtls-ctl-')
    const control = await startRealmServer({
      ...controlInput(dir),
      cluster: {
        host: '127.0.0.1',
        port: 0,
        secret: CLUSTER_SECRET,
        tls: {
          certPath: material.serverCert,
          keyPath: material.serverKey,
          ...(withClientCa ? { caPath: material.caCert } : {}),
        },
      },
    })
    servers.push(control)
    expect(control.controlHub!.url.startsWith('wss://')).toBe(true)
    return control
  }

  async function bootTlsNode(
    control: RealmServerHandle,
    material: MtlsMaterial,
    clientCert: { readonly certPath: string; readonly keyPath: string } | null,
    logs: RealmLogEntry[],
  ): Promise<GameNodeHandle> {
    const hubPort = new URL(control.controlHub!.url).port
    const node = await startGameNode({
      role: 'game-node',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      maxWorkers: 1,
      logLevel: 'warn',
      logSink: (entry) => {
        logs.push(entry)
      },
      cluster: {
        nodeId: 'gs-01',
        region: 'cn-sh',
        controlUrl: `wss://127.0.0.1:${hubPort}`,
        secret: CLUSTER_SECRET,
        reconnectBaseDelayMs: 50,
        reconnectMaxDelayMs: 100,
        clientTls: { caPath: material.caCert, ...(clientCert ?? {}) },
      },
    })
    nodes.push(node)
    return node
  }

  const tlsFailures = (logs: readonly RealmLogEntry[]): RealmLogEntry[] =>
    logs.filter((e) => e.msg === CONTROL_LINK_TLS_FAILURE_LOG_MESSAGE)

  /** Asserts a refused node logged the diagnostic at least twice (it keeps retrying) and never registered. */
  async function expectRefusedAndRetrying(
    control: RealmServerHandle,
    node: GameNodeHandle,
    logs: RealmLogEntry[],
  ): Promise<RealmLogEntry[]> {
    await waitUntil(() => tlsFailures(logs).length >= 2, 10_000, 20, 'two mTLS refusal diagnostics (node keeps retrying)')
    expect(await node.waitForRegistered(150)).toBe(false)
    expect(node.isConnected).toBe(false)
    expect(node.isShuttingDown).toBe(false)
    expect(control.listClusterNodes()).toEqual([])
    const failures = tlsFailures(logs)
    for (const entry of failures) {
      expect(entry.level).toBe('warn')
      expect(entry.component).toBe('game-node')
      expect(String(entry.hint)).toContain('cluster.clientTls.certPath')
      expect(String(entry.hint)).toContain('keyPath')
      expect(JSON.stringify(entry)).not.toMatch(/PRIVATE KEY|BEGIN CERTIFICATE/)
      expect(JSON.stringify(entry)).not.toContain(CLUSTER_SECRET)
    }
    return failures
  }

  it(`with a CA: a node without a client certificate is refused, logs the diagnostic and keeps retrying${OPENSSL_SKIP_REASON}`, async (ctx) => {
    if (!HAS_OPENSSL) return ctx.skip()
    const material = generateMtlsMaterial(tempDir('d2web-entry-mtls-pki-'))
    const control = await bootTlsControl(material, true)
    const logs: RealmLogEntry[] = []
    const node = await bootTlsNode(control, material, null, logs)
    const failures = await expectRefusedAndRetrying(control, node, logs)
    expect(failures.every((e) => e.clientCertificateConfigured === false)).toBe(true)
    expect(String(failures[0]!.hint)).toMatch(/no client certificate/)
  }, 30_000)

  it(`with a CA: a node whose certificate is signed by a different CA is refused${OPENSSL_SKIP_REASON}`, async (ctx) => {
    if (!HAS_OPENSSL) return ctx.skip()
    const material = generateMtlsMaterial(tempDir('d2web-entry-mtls-pki-'))
    const control = await bootTlsControl(material, true)
    const logs: RealmLogEntry[] = []
    const node = await bootTlsNode(
      control,
      material,
      { certPath: material.otherCaNodeCert, keyPath: material.otherCaNodeKey },
      logs,
    )
    const failures = await expectRefusedAndRetrying(control, node, logs)
    expect(failures.every((e) => e.clientCertificateConfigured === true)).toBe(true)
    expect(String(failures[0]!.hint)).toMatch(/not signed/)
  }, 30_000)

  it(`with a CA: a node with a valid client certificate registers${OPENSSL_SKIP_REASON}`, async (ctx) => {
    if (!HAS_OPENSSL) return ctx.skip()
    const material = generateMtlsMaterial(tempDir('d2web-entry-mtls-pki-'))
    const control = await bootTlsControl(material, true)
    const logs: RealmLogEntry[] = []
    const node = await bootTlsNode(
      control,
      material,
      { certPath: material.nodeCert, keyPath: material.nodeKey },
      logs,
    )
    expect(await node.waitForRegistered(10_000)).toBe(true)
    expect(control.listClusterNodes().map((n) => `${n.nodeId}:${n.state}`)).toEqual(['gs-01:online'])
    expect(tlsFailures(logs)).toEqual([])
  }, 30_000)

  it(`without a CA: registration works with no client certificate${OPENSSL_SKIP_REASON}`, async (ctx) => {
    if (!HAS_OPENSSL) return ctx.skip()
    const material = generateMtlsMaterial(tempDir('d2web-entry-mtls-pki-'))
    const control = await bootTlsControl(material, false)
    const logs: RealmLogEntry[] = []
    const node = await bootTlsNode(control, material, null, logs)
    expect(await node.waitForRegistered(10_000)).toBe(true)
    expect(control.listClusterNodes().map((n) => `${n.nodeId}:${n.state}`)).toEqual(['gs-01:online'])
    expect(tlsFailures(logs)).toEqual([])
  }, 30_000)
})

// ─── A15: pvpgn-importer.ts CLI argument validation ──────────────────────────

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TSX_BIN = resolve(REPO_ROOT, 'node_modules', '.bin', 'tsx')
const PVPGN_IMPORTER_CLI = resolve(REPO_ROOT, 'realm-server', 'import', 'pvpgn-importer.ts')

interface PvpgnCliFixture {
  readonly pvpgnDir: string
  readonly outDir: string
  readonly sqlitePath: string
}

function makeMinimalPvpgnFixture(prefix: string): PvpgnCliFixture {
  const root = tempDir(prefix)
  const pvpgnDir = join(root, 'pvpgn')
  for (const sub of ['users', 'charsave', 'charinfo', 'ladders']) {
    mkdirSync(join(pvpgnDir, 'var', sub), { recursive: true })
  }
  return {
    pvpgnDir,
    outDir: join(root, 'out'),
    sqlitePath: join(root, 'realm.sqlite'),
  }
}

function runPvpgnImporterCli(
  args: readonly string[],
  cwd = REPO_ROOT,
): {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
} {
  const res = spawnSync(TSX_BIN, [PVPGN_IMPORTER_CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 20_000,
  })
  expect(res.error).toBeUndefined()
  expect(res.signal).toBeNull()
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

describe('Issue #2212 Gate 2 regressions: pvpgn-importer CLI argument validation (A15)', () => {
  it.each<{ readonly label: string; readonly buildArgs: (fx: PvpgnCliFixture) => readonly string[] }>([
    { label: '--help', buildArgs: () => ['--help'] },
    { label: '-h', buildArgs: () => ['-h'] },
    { label: 'unknown flag', buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--bogus'] },
    { label: 'stray positional argument', buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, 'extra'] },
    { label: 'missing value for --pvpgn', buildArgs: (fx) => ['--out', fx.outDir, '--pvpgn'] },
    { label: 'missing value for --out', buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out'] },
    { label: 'missing value for --storage', buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--storage'] },
    {
      label: 'missing value for --sqlite-path',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--storage', 'sqlite', '--sqlite-path'],
    },
    {
      label: 'missing value for --season-start-unix',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--season-start-unix'],
    },
    {
      label: 'stray --sqlite-path with default file storage',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--sqlite-path', fx.sqlitePath],
    },
    {
      label: 'stray --sqlite-path with --storage=file',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--storage=file', '--sqlite-path', fx.sqlitePath],
    },
    {
      label: 'empty --sqlite-path= with --storage=sqlite',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--storage=sqlite', '--sqlite-path='],
    },
    {
      label: 'invalid --storage=bogus',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--storage=bogus'],
    },
    {
      label: 'missing --out when --storage=file',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--storage=file'],
    },
    {
      label: 'R3F-M10: flag-like value after --pvpgn',
      buildArgs: (fx) => ['--pvpgn', '--dry-run', '--out', fx.outDir],
    },
    {
      label: 'R3F-M10: flag-like value after --sqlite-path',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--storage=sqlite', '--sqlite-path', '--dry-run'],
    },
    {
      label: 'R3F-M10: empty --season-start-unix=',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--out', fx.outDir, '--season-start-unix='],
    },
    {
      label: 'R3F-M10: whitespace-only --sqlite-path=',
      buildArgs: (fx) => ['--pvpgn', fx.pvpgnDir, '--storage=sqlite', '--sqlite-path=   '],
    },
  ])(
    'A15: exits 2 with usage and writes no output on $label',
    ({ buildArgs }) => {
      const fx = makeMinimalPvpgnFixture('d2web-entry-a15-err-')
      const runCwd = join(dirname(fx.pvpgnDir), 'cwd')
      mkdirSync(runCwd)
      const result = runPvpgnImporterCli(buildArgs(fx), runCwd)
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(/^Usage: pvpgn-importer\.ts\b/)
      expect(result.stdout).toBe('')
      expect(existsSync(fx.outDir)).toBe(false)
      expect(existsSync(fx.sqlitePath)).toBe(false)
      expect(existsSync(join(runCwd, '--dry-run'))).toBe(false)
      expect(readdirSync(runCwd)).toEqual([])
    },
    30_000,
  )

  it.each<{
    readonly label: string
    readonly buildArgs: (fx: PvpgnCliFixture) => readonly string[]
    readonly expectedOutDir: (fx: PvpgnCliFixture) => string
  }>([
    {
      label: 'sqlite = forms without --out',
      buildArgs: (fx) => [`--pvpgn=${fx.pvpgnDir}`, '--storage=sqlite', `--sqlite-path=${fx.sqlitePath}`, '--dry-run'],
      expectedOutDir: (fx) => dirname(fx.sqlitePath),
    },
    {
      label: 'sqlite space-separated forms with --in and without --out',
      buildArgs: (fx) => ['--in', fx.pvpgnDir, '--storage', 'sqlite', '--sqlite-path', fx.sqlitePath, '--dry-run'],
      expectedOutDir: (fx) => dirname(fx.sqlitePath),
    },
    {
      label: 'file = forms',
      buildArgs: (fx) => [`--pvpgn=${fx.pvpgnDir}`, `--out=${fx.outDir}`, '--dry-run'],
      expectedOutDir: (fx) => fx.outDir,
    },
    {
      label: 'R3F-M10: non-finite --season-start-unix=abc ignored per docs',
      buildArgs: (fx) => [`--pvpgn=${fx.pvpgnDir}`, `--out=${fx.outDir}`, '--season-start-unix=abc', '--dry-run'],
      expectedOutDir: (fx) => fx.outDir,
    },
  ])(
    'A15: exits 0 on --dry-run ($label) without creating any output DB or directory',
    ({ buildArgs, expectedOutDir }) => {
      const fx = makeMinimalPvpgnFixture('d2web-entry-a15-ok-')
      const result = runPvpgnImporterCli(buildArgs(fx))
      expect(result.status, `stderr: ${result.stderr}`).toBe(0)
      expect(result.stderr).toBe('')
      const report = JSON.parse(result.stdout) as {
        readonly dryRun: boolean
        readonly pvpgnDir: string
        readonly outDir: string
        readonly accountsImported: number
        readonly charsImported: number
      }
      expect(report.dryRun).toBe(true)
      expect(report.pvpgnDir).toBe(fx.pvpgnDir)
      expect(report.outDir).toBe(expectedOutDir(fx))
      expect(report.accountsImported).toBe(0)
      expect(report.charsImported).toBe(0)
      expect(existsSync(fx.sqlitePath)).toBe(false)
      expect(existsSync(`${fx.sqlitePath}-wal`)).toBe(false)
      expect(existsSync(`${fx.sqlitePath}-shm`)).toBe(false)
      expect(existsSync(fx.outDir)).toBe(false)
    },
    30_000,
  )
})

// ─── R3-I1/I2: default sqlitePath under a symlinked dataDir ──────────────────

describe('Issue #2212 Gate 2 regressions: symlinked dataDir default sqlitePath (R3-I1/I2)', () => {
  it('R3-I1/I2 (c): startRealmServer derives default realm.sqlite under a symlinked dataDir and creates it in the real target', async () => {
    const root = tempDir('d2web-entry-r3-symlink-')
    const realDataDir = join(root, 'real-data')
    const linkDataDir = join(root, 'link-data')
    mkdirSync(realDataDir)
    symlinkSync(realDataDir, linkDataDir)

    const handle = await startRealmServer({
      role: 'all',
      host: '127.0.0.1',
      port: 0,
      tls: false,
      storage: 'sqlite',
      dataDir: linkDataDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      scryptParams: FAST_SCRYPT_PARAMS,
      logLevel: 'silent',
    })
    servers.push(handle)

    const realDbPath = join(realDataDir, 'realm.sqlite')
    expect(existsSync(realDbPath)).toBe(true)
    const dbStat = lstatSync(realDbPath)
    expect(dbStat.isFile()).toBe(true)
    expect(dbStat.isSymbolicLink()).toBe(false)
    expect(dbStat.size).toBeGreaterThan(0)
    expect(lstatSync(linkDataDir).isSymbolicLink()).toBe(true)

    const idx = servers.indexOf(handle)
    if (idx !== -1) servers.splice(idx, 1)
    await expect(handle.close()).resolves.toBeUndefined()
  })
})

// ─── R3F-M12 / R3F-I10: sqlitePath whitespace & HTTP INTERNAL_ERROR redaction

describe('Issue #2212 Gate 2 Run 3 regressions: sqlitePath whitespace and HTTP INTERNAL_ERROR redaction (R3F-M12, R3F-I10)', () => {
  it('R3F-M12: resolveRealmServerConfig preserves trailing space in sqlitePath, matches only exact :memory:, and rejects whitespace-only values', () => {
    const dir = tempDir('d2web-entry-r3f-m12-')
    const base = {
      role: 'all' as const,
      storage: 'sqlite' as const,
      dataDir: dir,
      host: '127.0.0.1',
      tls: false as const,
    }
    const trailing = resolveRealmServerConfig({ ...base, sqlitePath: join(dir, 'trail ') })
    expect(trailing.sqlitePath).toBe(resolve(join(dir, 'trail ')))
    expect(trailing.sqlitePath.endsWith('trail ')).toBe(true)

    expect(resolveRealmServerConfig({ ...base, sqlitePath: ':memory:' }).sqlitePath).toBe(':memory:')
    const paddedMemory = resolveRealmServerConfig({ ...base, sqlitePath: ' :memory: ' })
    expect(paddedMemory.sqlitePath).not.toBe(':memory:')
    expect(paddedMemory.sqlitePath).toBe(resolve(' :memory: '))

    expect(() => resolveRealmServerConfig({ ...base, sqlitePath: '   \t ' })).toThrow(RangeError)
  })

  it('R3F-I10: public HTTP API redacts 500/504 INTERNAL_ERROR and logs the real message, while preserving 503 messages', async () => {
    const dir = tempDir('d2web-entry-r3f-i10-')
    const storage = new SqliteRealmStorage({ sqlitePath: join(dir, 'realm.sqlite') })
    const logs: RealmLogEntry[] = []
    const server = await startRealmServer({
      ...controlInput(dir),
      role: 'all',
      storageOverride: storage,
      logLevel: 'error',
      logSink: (entry) => {
        logs.push(entry)
      },
    })
    servers.push(server)

    const querySpy = vi.spyOn(storage.ladder, 'query')
    querySpy
      .mockRejectedValueOnce(new RealmDomainError('INTERNAL_ERROR', 'secret node stack', 500))
      .mockRejectedValueOnce(new RealmDomainError('INTERNAL_ERROR', 'secret node stack', 504))
      .mockRejectedValueOnce(new RealmDomainError('INTERNAL_ERROR', 'Social service is unavailable', 503))

    const r500 = await fetch(`${server.url}/api/v1/ladder?mode=sc_exp`)
    const b500 = (await r500.json()) as { readonly ok: boolean; readonly code: string; readonly message: string }
    expect(r500.status).toBe(500)
    expect(b500).toEqual({ ok: false, code: 'INTERNAL_ERROR', message: 'Internal server error' })
    expect(JSON.stringify(b500)).not.toContain('secret node stack')

    const r504 = await fetch(`${server.url}/api/v1/ladder?mode=sc_exp`)
    const b504 = (await r504.json()) as { readonly ok: boolean; readonly code: string; readonly message: string }
    expect(r504.status).toBe(504)
    expect(b504).toEqual({ ok: false, code: 'INTERNAL_ERROR', message: 'Gateway timeout' })
    expect(JSON.stringify(b504)).not.toContain('secret node stack')

    const r503 = await fetch(`${server.url}/api/v1/ladder?mode=sc_exp`)
    const b503 = (await r503.json()) as { readonly ok: boolean; readonly code: string; readonly message: string }
    expect(r503.status).toBe(503)
    expect(b503).toEqual({ ok: false, code: 'INTERNAL_ERROR', message: 'Social service is unavailable' })

    const httpErrors = logs.filter((e) => e.level === 'error' && e.component === 'http')
    expect(httpErrors.some((e) => e.httpStatus === 500 && e.error === 'secret node stack')).toBe(true)
    expect(httpErrors.some((e) => e.httpStatus === 504 && e.error === 'secret node stack')).toBe(true)
    expect(httpErrors.some((e) => e.httpStatus === 503)).toBe(false)
  })
})
