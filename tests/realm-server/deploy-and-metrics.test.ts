/**
 * Issue #2208 acceptance & integration test suite (`tests/realm-server/deploy-and-metrics.test.ts`,
 * SPEC_2208.md §3.11):
 * 1. Standalone `deploy/` templates validation & zero-secret / zero-PII / zero-prod-IP audit
 * 2. `deploy/backup-realm-data.sh` end-to-end execution, `.d2s` checksum + header `fileSize`
 *    validation, JSON/NDJSON validation, symlink & path-overlap rejection, dry-run, and retention
 * 3. Prometheus `GET /admin/metrics` formatter unit tests + live Admin HTTP integration tests
 *    (auth parity, method enforcement, live game/save/error telemetry, worker-crash monotonicity)
 * 4. `tools/verify-deploy.ts` CLI argument parsing + live `/api/v1/health`, `/ws/chat`, `/ws/game`
 *    probes + negative/echo-server fail-fast tests
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sChecksum,
  writeD2sSave113c,
  type RealmOnlineFlow,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  CharacterService,
  type CharacterStore,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
  PROMETHEUS_CONTENT_TYPE,
  TICK_HISTOGRAM_LABELS,
  formatPrometheusMetrics,
  loadRealmServerConfigFromCli,
  resolveRealmServerConfig,
  startAdminServer,
  startRealmServer,
  type AdminAuditEntry,
  type AdminServerHandle,
  type PrometheusExtraMetrics,
  type RealmServerHandle,
  type RealmServerStatusSnapshot,
  type TickLatencyHistogramSnapshot,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import { formatPvpgnPasshash1 } from '../../realm-server/storage/password-hasher.ts'
import {
  parseVerifyDeployArgs,
  probeRealmChatWs,
  probeRealmGameWs,
  probeRealmHealth,
  runRealmProbes,
  toRealmWebSocketUrl,
} from '../../tools/verify-deploy.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const DEPLOY_DIR = resolve(REPO_ROOT, 'deploy')
const BACKUP_SCRIPT = resolve(DEPLOY_DIR, 'backup-realm-data.sh')
const CONFIG_EXAMPLE = resolve(DEPLOY_DIR, 'config.example.json')
const SYSTEMD_UNIT = resolve(DEPLOY_DIR, 'd2-realm.service')
const NGINX_CONF = resolve(DEPLOY_DIR, 'nginx-d2-realm.conf')
const DEPLOY_README = resolve(DEPLOY_DIR, 'README.md')
const VERIFY_DEPLOY_SCRIPT = resolve(REPO_ROOT, 'tools', 'verify-deploy.ts')
const TSX_BIN = resolve(REPO_ROOT, 'node_modules', '.bin', 'tsx')

const METRICS_ADMIN_TOKEN = 'test-prom-admin-token-2208-a7c3e91b'
const METRICS_USER_PASS = 'MetricsPass2208!'

const DEPLOY_FILES = [
  'd2-realm.service',
  'nginx-d2-realm.conf',
  'config.example.json',
  'backup-realm-data.sh',
  'README.md',
] as const

const EXPECTED_HISTOGRAM_LE = ['0.001', '0.005', '0.01', '0.02', '0.03', '0.04', '+Inf'] as const

// Strict Prometheus v0.0.4 sample line regex (explicitly disallows NaN/Inf/+Inf/-Inf sample values).
const PROM_SAMPLE_LINE_RE =
  /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*"(?:,[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*")*)\})? ([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)$/

const PROM_HELP_RE = /^# HELP ([a-zA-Z_:][a-zA-Z0-9_:]*) .+$/
const PROM_TYPE_RE = /^# TYPE ([a-zA-Z_:][a-zA-Z0-9_:]*) (counter|gauge|histogram|summary|untyped)$/

interface CmdResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function execCmd(
  bin: string,
  args: readonly string[],
  opts?: {
    readonly cwd?: string
    readonly env?: NodeJS.ProcessEnv
    readonly timeoutMs?: number
  },
): Promise<CmdResult> {
  return new Promise((resolveCmd) => {
    execFile(
      bin,
      [...args],
      {
        cwd: opts?.cwd ?? REPO_ROOT,
        env: opts?.env ?? process.env,
        timeout: opts?.timeoutMs ?? 20_000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err === null) {
          resolveCmd({ code: 0, stdout, stderr })
          return
        }
        const rawCode = (err as { readonly code?: unknown }).code
        const code = typeof rawCode === 'number' ? rawCode : 1
        resolveCmd({ code, stdout, stderr })
      },
    )
  })
}

function stripHashComments(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*[#;]/.test(line))
    .join('\n')
}

function isAllowedDocOrLoopbackIpv4(ip: string): boolean {
  if (ip === '127.0.0.1') return true
  // RFC 5737 TEST-NET-1/2/3 documentation ranges
  return ip.startsWith('192.0.2.') || ip.startsWith('198.51.100.') || ip.startsWith('203.0.113.')
}

interface ParsedPromSample {
  readonly name: string
  readonly labels: Readonly<Record<string, string>>
  readonly rawLabels: string
  readonly value: number
}

interface ParsedPromExposition {
  readonly helps: ReadonlyMap<string, string>
  readonly types: ReadonlyMap<string, string>
  readonly samples: readonly ParsedPromSample[]
}

function parsePromLabels(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (raw.length === 0) return out
  const pairRe = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\\n]|\\["\\n])*)"/g
  let m: RegExpExecArray | null
  while ((m = pairRe.exec(raw)) !== null) {
    out[m[1]!] = m[2]!
  }
  return out
}

/**
 * Strictly parses Prometheus v0.0.4 exposition text and asserts structural validity:
 * - trailing newline
 * - unique `# HELP` and `# TYPE` per metric family
 * - every sample line conforms to v0.0.4 syntax with finite numeric values (no NaN/Inf)
 * - every sample belongs to a declared metric family
 */
function parseAndValidatePrometheus(text: string): ParsedPromExposition {
  expect(text.endsWith('\n'), 'Prometheus exposition must end with trailing newline').toBe(true)
  const helps = new Map<string, string>()
  const types = new Map<string, string>()
  const samples: ParsedPromSample[] = []

  const lines = text.slice(0, -1).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.length === 0) continue
    if (line.startsWith('# HELP ')) {
      const m = PROM_HELP_RE.exec(line)
      expect(m, `Invalid # HELP line #${i + 1}: ${line}`).not.toBeNull()
      const name = m![1]!
      expect(helps.has(name), `Duplicate # HELP for ${name}`).toBe(false)
      helps.set(name, line)
      continue
    }
    if (line.startsWith('# TYPE ')) {
      const m = PROM_TYPE_RE.exec(line)
      expect(m, `Invalid # TYPE line #${i + 1}: ${line}`).not.toBeNull()
      const name = m![1]!
      expect(types.has(name), `Duplicate # TYPE for ${name}`).toBe(false)
      types.set(name, m![2]!)
      continue
    }
    expect(line.startsWith('#'), `Unexpected comment line #${i + 1}: ${line}`).toBe(false)
    const m = PROM_SAMPLE_LINE_RE.exec(line)
    expect(m, `Invalid Prometheus sample line #${i + 1}: ${line}`).not.toBeNull()
    const name = m![1]!
    const rawLabels = m![2] ?? ''
    const value = Number(m![3]!)
    expect(Number.isFinite(value), `Non-finite metric value on line #${i + 1}: ${line}`).toBe(true)
    samples.push({
      name,
      labels: parsePromLabels(rawLabels),
      rawLabels,
      value,
    })
  }

  // Every declared family must have both # HELP and # TYPE.
  for (const name of types.keys()) {
    expect(helps.has(name), `Missing # HELP for typed metric ${name}`).toBe(true)
  }
  for (const name of helps.keys()) {
    expect(types.has(name), `Missing # TYPE for documented metric ${name}`).toBe(true)
  }

  // Every sample must map to a declared family (accounting for histogram _bucket/_sum/_count suffixes).
  for (const sample of samples) {
    const family =
      types.has(sample.name)
        ? sample.name
        : sample.name.endsWith('_bucket')
          ? sample.name.slice(0, -'_bucket'.length)
          : sample.name.endsWith('_sum')
            ? sample.name.slice(0, -'_sum'.length)
            : sample.name.endsWith('_count')
              ? sample.name.slice(0, -'_count'.length)
              : sample.name
    expect(types.has(family), `Sample ${sample.name} has no # TYPE family declaration`).toBe(true)
  }

  return { helps, types, samples }
}

function getMetricValue(
  parsed: ParsedPromExposition,
  name: string,
  matchLabels?: Readonly<Record<string, string>>,
): number {
  const matched = parsed.samples.filter((s) => {
    if (s.name !== name) return false
    if (matchLabels === undefined) return Object.keys(s.labels).length === 0
    for (const [k, v] of Object.entries(matchLabels)) {
      if (s.labels[k] !== v) return false
    }
    return Object.keys(s.labels).length === Object.keys(matchLabels).length
  })
  expect(
    matched.length,
    `Expected exactly 1 sample for ${name}${matchLabels !== undefined ? JSON.stringify(matchLabels) : ''}`,
  ).toBe(1)
  return matched[0]!.value
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  return readFileSync(auditPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AdminAuditEntry)
}

function assertAdminSecurityHeaders(res: Response): void {
  expect(res.headers.get('content-security-policy')).toBe(
    ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
  )
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('x-frame-options')).toBe('DENY')
  expect(res.headers.get('access-control-allow-origin')).toBeNull()
}

async function seedAuthoritativeRealmData(dataDir: string): Promise<{
  readonly charFilePath: string
  readonly validD2sBytes: Uint8Array
}> {
  const tables = getDefault113cItemDataTables()
  const storage = new FileRealmStorage({ dataDir, tables })
  await storage.init('backup-seed-boot')

  await storage.accounts.create({
    username: 'BackupUser',
    passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('seed-pass') },
    banned: false,
    createdAt: 1_700_000_000_000,
  })

  const chars = new CharacterService({
    characters: storage.characters,
    locks: storage.locks,
    clock: { nowMs: () => 1_700_000_000_000 },
    random: { randomBytes: (n) => new Uint8Array(n).fill(5) },
    bootId: 'backup-seed-boot',
    tables,
  })
  const created = await chars.createCharacter('BackupUser', { name: 'BackHero', classId: 1 })
  const decoded = readD2sSave113c(created.d2sBytes, tables)
  const updated = writeD2sSave113c(
    { ...decoded, attributes: { ...decoded.attributes, gold: 4321 } },
    tables,
  )
  // Importing a second save populates `backups/<safeKey>/*.d2s` alongside `chars/backhero.d2s`.
  await chars.importD2s('BackHero', updated, { reason: 'admin_import' })

  await storage.ladder.upsertEntry({
    mode: 'sc_exp',
    name: 'BackHero',
    charClass: 1,
    level: 5,
    experience: 12_345,
    hardcore: false,
    dead: false,
    expansion: true,
    ladder: true,
    updatedAt: 1_700_000_001_000,
  })
  await storage.sessions.set({
    token: 'seed-session-token',
    accountName: 'BackupUser',
    createdAt: 1_700_000_000_000,
    expiresAt: 1_900_000_000_000,
    lastSeenAt: 1_700_000_000_000,
  })

  // Seed audit NDJSON + ephemeral lock + in-flight temp file (last two MUST be excluded).
  mkdirSync(join(dataDir, 'audit'), { recursive: true })
  writeFileSync(
    join(dataDir, 'audit', 'admin-audit.ndjson'),
    `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', actor: 'ops', method: 'POST', path: '/admin/api/broadcast', ok: true, statusCode: 200, summary: 'seed' })}\n`,
    'utf8',
  )
  mkdirSync(join(dataDir, 'locks'), { recursive: true })
  writeFileSync(
    join(dataDir, 'locks', 'backhero.lock.json'),
    JSON.stringify({ charName: 'BackHero', state: 'ingame' }),
    'utf8',
  )
  writeFileSync(
    join(dataDir, 'chars', 'backhero.d2s.tmp.12345.1.deadbeef'),
    Buffer.from([0xde, 0xad, 0xbe, 0xef]),
  )

  const charFilePath = join(dataDir, 'chars', 'backhero.d2s')
  return { charFilePath, validD2sBytes: updated }
}

function makeSyntheticStatus(
  overrides?: Partial<RealmServerStatusSnapshot>,
): RealmServerStatusSnapshot {
  const defaultHist: TickLatencyHistogramSnapshot = {
    labels: [...TICK_HISTOGRAM_LABELS],
    counts: [1, 2, 3, 4, 5, 6, 7],
    tickCount: 28,
    overrunCount: 2,
    totalDurationMs: 560,
    avgMs: 20,
    p50Ms: 20,
    p95Ms: 40,
    p99Ms: 55.5,
    maxMs: 55.5,
  }
  return {
    status: 'ok',
    draining: false,
    drain: {
      enabled: false,
      reason: null,
      startedAt: null,
      deadlineMs: null,
      remainingMs: null,
      expiredAt: null,
      autoClosing: false,
      autoClosedRooms: 0,
    },
    version: '1.13c',
    bootId: 'boot-synthetic-1',
    startedAt: 1_700_000_000_000,
    uptimeSec: 123,
    workerMode: 'thread',
    hasFullDrlg: true,
    sharedDrlgBytes: 21_000_000,
    connections: { total: 10, chatWs: 3, gameWs: 2 },
    activeGames: 2,
    onlinePlayers: 4,
    attachedGameClients: 4,
    pendingJoinTickets: 1,
    onlineChatUsers: 3,
    workers: [
      {
        workerId: 0,
        threadId: 1,
        mode: 'thread',
        state: 'ready',
        activeGames: 2,
        activeClients: 4,
        gameIds: [1, 2],
        histogram: defaultHist,
        sharedDrlgBytes: 21_000_000,
        games: [],
      },
      {
        workerId: 1,
        threadId: 2,
        mode: 'thread',
        state: 'starting',
        activeGames: 0,
        activeClients: 0,
        gameIds: [],
        histogram: defaultHist,
        sharedDrlgBytes: 21_000_000,
        games: [],
      },
    ],
    tickHistogram: defaultHist,
    totalOverrunCount: 2,
    workerCrashCount: 1,
    workerRespawnCount: 1,
    storageErrorCount: 3,
    inFlightSaves: 1,
    memoryUsage: {
      rss: 104_857_600,
      heapTotal: 67_108_864,
      heapUsed: 33_554_432,
      external: 4_194_304,
    },
    ...overrides,
  }
}

function wrapStorageWithFailToggle(
  base: FileRealmStorage,
  shouldFailChar: (charName: string, reason: string) => boolean,
): RealmStorage {
  const wrappedChars: CharacterStore = {
    listByAccount: (a) => base.characters.listByAccount(a),
    listAll: () => base.characters.listAll(),
    get: (c) => base.characters.get(c),
    getMeta: (c) => base.characters.getMeta(c),
    create: (m, b, o) => base.characters.create(m, b, o),
    saveD2s: async (charName, d2sBytes, summary, reason, updatedAt) => {
      if (shouldFailChar(charName, reason)) {
        throw new Error(`Injected persistent disk error for ${charName} (${reason})`)
      }
      return await base.characters.saveD2s(charName, d2sBytes, summary, reason, updatedAt)
    },
    updateMeta: (m) => base.characters.updateMeta(m),
    touchSelectedAt: (c, a, t) => base.characters.touchSelectedAt(c, a, t),
    delete: (c) => base.characters.delete(c),
    listBackups: (c) => base.characters.listBackups(c),
    readBackup: (c, v) => base.characters.readBackup(c, v),
    restoreBackup: (c, v, t) => base.characters.restoreBackup(c, v, t),
  }
  return {
    accounts: base.accounts,
    characters: wrappedChars,
    locks: base.locks,
    ladder: base.ladder,
    sessions: base.sessions,
    stats: base.stats,
  }
}

async function spendOneStrengthAndWait(
  realmServer: RealmServerHandle,
  charName: string,
  adapter: {
    send(cmd: { readonly type: 'AddStatPoint'; readonly statId: number; readonly count: number }): void
    onEvent(cb: (ev: ServerEvent) => void): () => void
  },
  expectedStatPts: number,
): Promise<void> {
  await waitUntil(
    async () => (await realmServer.storage.locks.getCharLock(charName))?.state === 'ingame',
    5_000,
    20,
    `${charName} ingame lock`,
  )
  let updated = false
  const off = adapter.onEvent((ev) => {
    if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === expectedStatPts) {
      updated = true
    }
  })
  try {
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => updated, 5_000, 20, `${charName} statpts=${expectedStatPts} S2C update`)
  } finally {
    off()
  }
}

async function listenHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ readonly server: Server; readonly port: number; readonly url: string }> {
  const server = createServer(handler)
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })
  const port = (server.address() as AddressInfo).port
  return { server, port, url: `http://127.0.0.1:${port}` }
}

async function closeHttpServer(server: Server): Promise<void> {
  await new Promise<void>((resolveClose) => {
    server.close(() => resolveClose())
  })
}

// ─── 1. Standalone deploy/ Templates & Security Audit ────────────────────────

describe('M1: Standalone deploy/ Templates & Security Audit', () => {
  it('provides all 5 deploy/ files with executable backup script passing bash -n', async () => {
    for (const file of DEPLOY_FILES) {
      const fullPath = resolve(DEPLOY_DIR, file)
      expect(existsSync(fullPath), `Missing deploy/${file}`).toBe(true)
    }

    const mode = statSync(BACKUP_SCRIPT).mode
    expect(mode & 0o111, 'deploy/backup-realm-data.sh must be executable').not.toBe(0)

    const syntax = await execCmd('bash', ['-n', BACKUP_SCRIPT])
    expect(syntax.code, `bash -n failed: ${syntax.stderr}`).toBe(0)

    const scriptBody = readFileSync(BACKUP_SCRIPT, 'utf8')
    expect(scriptBody.startsWith('#!/usr/bin/env bash')).toBe(true)
    expect(scriptBody).toContain('set -euo pipefail')
    expect(scriptBody).toContain('umask 077')
  })

  it('validates deploy/d2-realm.service sandboxing, 7-phase shutdown timing, and V8 JIT compatibility', () => {
    const raw = readFileSync(SYSTEMD_UNIT, 'utf8')
    const active = stripHashComments(raw)

    expect(active).toContain('[Unit]')
    expect(active).toContain('[Service]')
    expect(active).toContain('[Install]')
    expect(active).toContain('User=d2realm')
    expect(active).toContain('Group=d2realm')
    expect(active).toContain('EnvironmentFile=/etc/d2-realm/realm.env')
    expect(active).toContain('KillSignal=SIGTERM')
    expect(active).toContain('TimeoutStopSec=30')
    expect(active).toContain('NoNewPrivileges=true')
    expect(active).toContain('PrivateTmp=true')
    expect(active).toContain('ProtectSystem=strict')
    expect(active).toContain('ProtectHome=true')
    expect(active).toContain('ProtectControlGroups=true')
    expect(active).toContain('ProtectKernelTunables=true')
    expect(active).toContain('ProtectKernelModules=true')
    expect(active).toContain('ReadWritePaths=/srv/d2-realm/data')
    expect(active).toMatch(/^CapabilityBoundingSet=\s*$/m)
    expect(active).toContain('RestrictAddressFamilies=')
    // V8 JIT requires W+X mappings; MemoryDenyWriteExecute=true MUST NOT be enabled.
    expect(active).not.toMatch(/^\s*MemoryDenyWriteExecute\s*=\s*true\b/im)
  })

  it('validates deploy/nginx-d2-realm.conf WS/API routing, connection limits, and zero :9090 admin exposure', () => {
    const raw = readFileSync(NGINX_CONF, 'utf8')
    const active = stripHashComments(raw)

    expect(active).toContain('limit_conn_zone')
    expect(active).toContain('limit_conn ')
    expect(active).toContain('location /api/v1/')
    expect(active).toContain('location ~ ^/ws/(chat|game)$')
    expect(active).toContain('Upgrade')
    expect(active).toMatch(/proxy_buffering\s+off;/)
    expect(active).toContain('<REALM_DOMAIN>')
    expect(active).toContain('<TLS_CERT_PATH>')
    expect(active).toContain('<TLS_KEY_PATH>')
    expect(active).toMatch(/location\s+\^~\s+\/admin\s*\{[^}]*return\s+404\s*;/s)
    // Defense-in-depth: never proxy_pass to :9090 anywhere in active Nginx directives.
    expect(active).not.toMatch(/proxy_pass\b[^;\n]*:9090/)
  })

  it('parses deploy/config.example.json cleanly with REALM_ADMIN_TOKEN and fails closed without it', () => {
    const raw = readFileSync(CONFIG_EXAMPLE, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    expect(typeof parsed).toBe('object')
    expect(parsed).not.toBeNull()

    const adminObj = parsed.admin as Record<string, unknown> | undefined
    expect(adminObj).toBeDefined()
    expect('token' in adminObj!, 'config.example.json must omit admin.token').toBe(false)

    const withToken = loadRealmServerConfigFromCli([`--config=${CONFIG_EXAMPLE}`], {
      REALM_ADMIN_TOKEN: 'example-valid-token-123',
    })
    const resolved = resolveRealmServerConfig(withToken)
    expect(resolved.host).toBe('127.0.0.1')
    expect(resolved.port).toBe(8443)
    expect(resolved.tls).toBe(false)
    expect(resolved.trustProxy).toBe(true)
    expect(resolved.trustedProxyHops).toBe(1)
    expect(resolved.enableBattleNetEvents).toBe(false)
    expect(resolved.limits.maxConnectionsPerIp).toBe(resolved.limits.maxGlobalConnections)
    expect(resolved.admin?.enabled).toBe(true)
    expect(resolved.admin?.host).toBe('127.0.0.1')
    expect(resolved.admin?.port).toBe(9090)
    expect(resolved.admin?.allowNonLocalhostAdmin).toBe(false)

    // Fail-closed invariant: omitting REALM_ADMIN_TOKEN must throw RangeError.
    const withoutToken = loadRealmServerConfigFromCli([`--config=${CONFIG_EXAMPLE}`], {})
    expect(() => resolveRealmServerConfig(withoutToken)).toThrow(RangeError)
  })

  it('audits all deploy/* files for zero hardcoded secrets, zero prod IPs, zero real domains, and zero host paths', () => {
    const readme = readFileSync(DEPLOY_README, 'utf8')
    expect(readme).toContain('/admin/metrics')
    expect(readme).toContain('127.0.0.1:9090')
    expect(readme).toContain('verify-deploy.ts')
    expect(readme).toContain('backup-realm-data.sh')

    for (const file of DEPLOY_FILES) {
      const content = readFileSync(resolve(DEPLOY_DIR, file), 'utf8')

      // No embedded private keys.
      expect(content, `${file} contains private key header`).not.toMatch(
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
      )

      // No hardcoded machine home paths.
      expect(content, `${file} contains hardcoded /home/ path`).not.toMatch(/\/home\/[A-Za-z0-9._-]+/)
      expect(content, `${file} contains hardcoded /Users/ path`).not.toMatch(/\/Users\/[A-Za-z0-9._-]+/)

      // No non-loopback / non-documentation IPv4 addresses.
      for (const match of content.matchAll(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g)) {
        const ip = match[1]!
        expect(isAllowedDocOrLoopbackIpv4(ip), `${file} contains forbidden IPv4 literal ${ip}`).toBe(
          true,
        )
      }

      // Every URL in deploy/* must point to loopback, local Nginx upstream, RFC 2606 example.com, or <PLACEHOLDER>.
      for (const match of content.matchAll(/\b(?:https?|wss?):\/\/([^\s/'":`);]+)/g)) {
        const host = match[1]!.toLowerCase()
        const allowed =
          host === '127.0.0.1' ||
          host === '[::1]' ||
          host === 'localhost' ||
          host === 'd2_realm_backend' ||
          host === 'example.com' ||
          host.endsWith('.example.com') ||
          /^<[a-z0-9_]+>$/.test(host)
        expect(allowed, `${file} contains non-placeholder URL host "${host}"`).toBe(true)
      }

      // No concrete non-example email addresses.
      for (const match of content.matchAll(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g)) {
        const domain = match[2]!.toLowerCase()
        expect(
          domain === 'example.com' || domain.endsWith('.example.com'),
          `${file} contains concrete email domain "${domain}"`,
        ).toBe(true)
      }

      // No hardcoded inline token values on REALM_ADMIN_TOKEN= or Authorization: Bearer lines.
      for (const match of content.matchAll(/REALM_ADMIN_TOKEN=([^\s"'#)`]+)/g)) {
        const val = match[1]!
        expect(
          val.startsWith('<') ||
            val.startsWith('$') ||
            val === '...' ||
            val === '%s' ||
            val === '%s\\n',
          `${file} embeds non-placeholder REALM_ADMIN_TOKEN="${val}"`,
        ).toBe(true)
      }
      for (const match of content.matchAll(/Authorization:\s*Bearer\s+([^\s"'`]+)/gi)) {
        const val = match[1]!
        expect(
          val.startsWith('<') || val.startsWith('$'),
          `${file} embeds non-placeholder Bearer token "${val}"`,
        ).toBe(true)
      }
    }
  })
})

// ─── 2. deploy/backup-realm-data.sh End-to-End Tests ─────────────────────────

describe('M1: deploy/backup-realm-data.sh End-to-End Execution', () => {
  const tempDirs: string[] = []

  function mkTemp(prefix: string): string {
    const dir = makeTempRealmDir(prefix)
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  })

  it('creates 0600 archive + portable .sha256 sidecar, includes authoritative dirs, and excludes locks/ & *.tmp.*', async () => {
    const root = mkTemp('d2backup-happy-')
    const dataDir = join(root, 'data dir with spaces')
    const backupDir = join(root, 'backup dir with spaces')
    await seedAuthoritativeRealmData(dataDir)

    const helpRes = await execCmd(BACKUP_SCRIPT, ['--help'])
    expect(helpRes.code).toBe(0)

    const res = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(res.code, `backup script failed: ${res.stderr}\n${res.stdout}`).toBe(0)

    const entries = readdirSync(backupDir).sort()
    const archives = entries.filter((f) => f.endsWith('.tar.gz'))
    const sidecars = entries.filter((f) => f.endsWith('.sha256'))
    expect(archives).toHaveLength(1)
    expect(sidecars).toHaveLength(1)

    const archiveName = archives[0]!
    const sidecarName = sidecars[0]!
    expect(sidecarName).toBe(`${archiveName}.sha256`)

    const archivePath = join(backupDir, archiveName)
    const sidecarPath = join(backupDir, sidecarName)

    // Strict 0600 permissions under umask 077.
    expect(statSync(archivePath).mode & 0o777).toBe(0o600)
    expect(statSync(sidecarPath).mode & 0o777).toBe(0o600)

    // Portable basename sidecar + SHA-256 verification.
    const sidecarText = readFileSync(sidecarPath, 'utf8').trim()
    const expectedHash = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
    expect(sidecarText).toBe(`${expectedHash}  ${archiveName}`)

    const verifyHash = await execCmd('sha256sum', ['-c', sidecarName], { cwd: backupDir })
    expect(verifyHash.code, `sha256sum -c failed: ${verifyHash.stderr}`).toBe(0)

    // Inspect tarball contents: authoritative dirs included; locks/ and *.tmp.* excluded.
    const listTar = await execCmd('tar', ['-tzf', archivePath])
    expect(listTar.code).toBe(0)
    const tarFiles = listTar.stdout
      .split('\n')
      .map((l) => l.trim().replace(/^\.\//, ''))
      .filter((l) => l.length > 0)

    expect(tarFiles.some((f) => f.startsWith('accounts/') && f.endsWith('.json'))).toBe(true)
    expect(tarFiles.some((f) => f.startsWith('chars/') && f.endsWith('.d2s'))).toBe(true)
    expect(tarFiles.some((f) => f.startsWith('meta/') && f.endsWith('.json'))).toBe(true)
    expect(tarFiles.some((f) => f.startsWith('backups/') && f.endsWith('.d2s'))).toBe(true)
    expect(tarFiles.some((f) => f === 'audit/admin-audit.ndjson')).toBe(true)
    expect(tarFiles.some((f) => /(?:^|\/)locks(?:\/|$)/.test(f))).toBe(false)
    expect(tarFiles.some((f) => f.includes('.tmp.'))).toBe(false)
  })

  it('supports --dry-run without creating backup-dir or modifying/deleting existing archives', async () => {
    const root = mkTemp('d2backup-dryrun-')
    const dataDir = join(root, 'data')
    const missingBackupDir = join(root, 'does-not-exist-yet')
    await seedAuthoritativeRealmData(dataDir)

    const dryMissing = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      missingBackupDir,
      '--dry-run',
    ])
    expect(dryMissing.code, dryMissing.stderr).toBe(0)
    expect(existsSync(missingBackupDir), '--dry-run must not create missing backup-dir').toBe(false)
    expect(`${dryMissing.stdout}\n${dryMissing.stderr}`).toMatch(/dry_run=true/i)
    expect(`${dryMissing.stdout}\n${dryMissing.stderr}`).toMatch(/pruned=0/i)

    // Now seed 2 real archives and confirm --dry-run with --retention-count=1 touches nothing.
    const backupDir = join(root, 'backups')
    expect((await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])).code).toBe(0)
    expect((await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])).code).toBe(0)
    const beforeFiles = readdirSync(backupDir).sort()
    expect(beforeFiles.filter((f) => f.endsWith('.tar.gz'))).toHaveLength(2)

    const dryExisting = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      backupDir,
      '--retention-count',
      '1',
      '--dry-run',
    ])
    expect(dryExisting.code, dryExisting.stderr).toBe(0)
    expect(readdirSync(backupDir).sort()).toEqual(beforeFiles)
  })

  it('rejects corrupt .d2s (both checksum mismatch AND header fileSize mismatch) and corrupt JSON without writing archives', async () => {
    const root = mkTemp('d2backup-corrupt-')
    const dataDir = join(root, 'data')
    const backupDir = join(root, 'backups')
    const { charFilePath, validD2sBytes } = await seedAuthoritativeRealmData(dataDir)

    // Create 1 valid baseline backup to prove subsequent failures preserve existing backups.
    const baseline = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(baseline.code).toBe(0)
    const baselineFiles = readdirSync(backupDir).sort()
    expect(baselineFiles).toHaveLength(2)

    // 1. Flip 1 byte in .d2s -> rotating checksum mismatch.
    const badChecksum = validD2sBytes.slice()
    badChecksum[0x24] = (badChecksum[0x24]! ^ 0xff) & 0xff
    writeFileSync(charFilePath, badChecksum)

    const resChecksum = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(resChecksum.code).not.toBe(0)
    expect(`${resChecksum.stdout}\n${resChecksum.stderr}`).toContain('backhero.d2s')
    expect(readdirSync(backupDir).sort()).toEqual(baselineFiles)

    // 2. Header fileSize mismatch WITH recomputed rotating checksum!
    const badFileSize = new Uint8Array(validD2sBytes.byteLength + 8)
    badFileSize.set(validD2sBytes)
    // Header u32 LE @ 0x08 still says validD2sBytes.byteLength, while file length is +8.
    writeD2sChecksum(badFileSize)
    writeFileSync(charFilePath, badFileSize)

    const resFileSize = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(resFileSize.code).not.toBe(0)
    expect(`${resFileSize.stdout}\n${resFileSize.stderr}`).toContain('backhero.d2s')
    expect(readdirSync(backupDir).sort()).toEqual(baselineFiles)

    // Restore valid .d2s, then inject malformed JSON in accounts/.
    writeFileSync(charFilePath, validD2sBytes)
    const brokenJsonPath = join(dataDir, 'accounts', 'broken.json')
    writeFileSync(brokenJsonPath, '{"username": "broken", invalid', 'utf8')

    const resJson = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(resJson.code).not.toBe(0)
    expect(`${resJson.stdout}\n${resJson.stderr}`).toContain('broken.json')
    expect(readdirSync(backupDir).sort()).toEqual(baselineFiles)
  })

  it('enforces operator safeguards: rejects path overlap, empty data-dir, unknown flags, symlinks, and ignores unmanaged archives', async () => {
    const root = mkTemp('d2backup-safe-')
    const dataDir = join(root, 'data')
    await seedAuthoritativeRealmData(dataDir)

    // Unknown CLI flag -> exit 2.
    const unknownFlag = await execCmd(BACKUP_SCRIPT, ['--bogus-flag'])
    expect(unknownFlag.code).toBe(2)

    // --backup-dir equal to --data-dir -> exit 2.
    const equalDir = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', dataDir])
    expect(equalDir.code).toBe(2)

    // --backup-dir nested inside --data-dir -> exit 2.
    const nestedDir = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      join(dataDir, 'nested', 'backups'),
    ])
    expect(nestedDir.code).toBe(2)

    // Empty data-dir with zero authoritative subdirectories -> non-zero exit.
    const emptyDataDir = join(root, 'empty-data')
    mkdirSync(emptyDataDir, { recursive: true })
    const emptyRes = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      emptyDataDir,
      '--backup-dir',
      join(root, 'empty-backups'),
    ])
    expect(emptyRes.code).not.toBe(0)

    // Symlink inside chars/ -> rejected non-zero, zero archive created.
    const outsideTarget = join(root, 'outside.txt')
    writeFileSync(outsideTarget, 'outside secret', 'utf8')
    const symlinkBackupDir = join(root, 'symlink-backups')
    symlinkSync(outsideTarget, join(dataDir, 'chars', 'evil-link.d2s'))
    const symRes = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      symlinkBackupDir,
    ])
    expect(symRes.code).not.toBe(0)
    if (existsSync(symlinkBackupDir)) {
      expect(readdirSync(symlinkBackupDir).filter((f) => f.endsWith('.tar.gz'))).toEqual([])
    }

    // Remove symlink and confirm unrelated `<prefix>-manual.tar.gz` is NEVER pruned by retention!
    const cleanDataDir = join(root, 'clean-data')
    await seedAuthoritativeRealmData(cleanDataDir)
    const retainDir = join(root, 'retain-unmanaged')
    mkdirSync(retainDir, { recursive: true })
    const manualTar = join(retainDir, 'd2-realm-data-manual.tar.gz')
    const manualSha = join(retainDir, 'd2-realm-data-manual.tar.gz.sha256')
    writeFileSync(manualTar, 'manual archive', 'utf8')
    writeFileSync(manualSha, '0000  d2-realm-data-manual.tar.gz\n', 'utf8')
    const oldDate = new Date(Date.now() - 30 * 86_400 * 1000)
    utimesSync(manualTar, oldDate, oldDate)
    utimesSync(manualSha, oldDate, oldDate)

    const retainRes = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      cleanDataDir,
      '--backup-dir',
      retainDir,
      '--retention-count',
      '1',
      '--retention-days',
      '1',
    ])
    expect(retainRes.code, retainRes.stderr).toBe(0)
    expect(existsSync(manualTar), 'Unmanaged operator file must never be pruned').toBe(true)
    expect(existsSync(manualSha), 'Unmanaged operator sidecar must never be pruned').toBe(true)
  })

  it('applies retention-count (including same-second suffix ordering 0 < 1 < 2) and retention-days pruning', async () => {
    const root = mkTemp('d2backup-retention-')
    const dataDir = join(root, 'data')
    await seedAuthoritativeRealmData(dataDir)

    // Part A: 3 rapid sequential backups with --retention-count=2 -> exactly 2 newest archives + 2 sidecars kept.
    const countDir = join(root, 'count-backups')
    const r1 = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      countDir,
      '--retention-count',
      '2',
      '--retention-days',
      '0',
    ])
    expect(r1.code, r1.stderr).toBe(0)
    const firstArchive = readdirSync(countDir).find((f) => f.endsWith('.tar.gz'))!
    expect(firstArchive).toBeDefined()

    const r2 = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      countDir,
      '--retention-count',
      '2',
      '--retention-days',
      '0',
    ])
    expect(r2.code, r2.stderr).toBe(0)

    const r3 = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      countDir,
      '--retention-count',
      '2',
      '--retention-days',
      '0',
    ])
    expect(r3.code, r3.stderr).toBe(0)

    const afterCount = readdirSync(countDir).sort()
    expect(afterCount.filter((f) => f.endsWith('.tar.gz'))).toHaveLength(2)
    expect(afterCount.filter((f) => f.endsWith('.sha256'))).toHaveLength(2)
    expect(afterCount).not.toContain(firstArchive)
    expect(afterCount).not.toContain(`${firstArchive}.sha256`)

    // Part B: Deterministic same-second collision suffix sort regression (0 < 1 < 2, NOT ASCII '.' > '-').
    const suffixDir = join(root, 'suffix-sort-backups')
    mkdirSync(suffixDir, { recursive: true })
    const sameMtime = new Date(Date.now() - 120_000)
    const baseName = 'd2-realm-data-20260101T000000Z.tar.gz'
    const suf1Name = 'd2-realm-data-20260101T000000Z-01.tar.gz'
    const suf2Name = 'd2-realm-data-20260101T000000Z-02.tar.gz'
    for (const name of [baseName, suf1Name, suf2Name]) {
      const p = join(suffixDir, name)
      const s = join(suffixDir, `${name}.sha256`)
      writeFileSync(p, name, 'utf8')
      writeFileSync(s, `0000  ${name}\n`, 'utf8')
      utimesSync(p, sameMtime, sameMtime)
      utimesSync(s, sameMtime, sameMtime)
    }

    const sufRes = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      suffixDir,
      '--retention-count',
      '3',
      '--retention-days',
      '0',
    ])
    expect(sufRes.code, sufRes.stderr).toBe(0)
    const suffixRemaining = readdirSync(suffixDir)
    expect(suffixRemaining.filter((f) => f.endsWith('.tar.gz'))).toHaveLength(3)
    expect(suffixRemaining).toContain(suf2Name)
    expect(suffixRemaining).toContain(suf1Name)
    expect(suffixRemaining).not.toContain(baseName)
    expect(suffixRemaining).not.toContain(`${baseName}.sha256`)

    // Part C: --retention-days=7 removes 15-day-old backdated archive + sidecar while keeping new archive.
    const daysDir = join(root, 'days-backups')
    const d1 = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      daysDir,
      '--retention-count',
      '0',
      '--retention-days',
      '0',
    ])
    expect(d1.code, d1.stderr).toBe(0)
    const oldArchive = readdirSync(daysDir).find((f) => f.endsWith('.tar.gz'))!
    const oldSidecar = `${oldArchive}.sha256`
    const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400 * 1000)
    utimesSync(join(daysDir, oldArchive), fifteenDaysAgo, fifteenDaysAgo)
    utimesSync(join(daysDir, oldSidecar), fifteenDaysAgo, fifteenDaysAgo)

    const d2 = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      daysDir,
      '--retention-count',
      '0',
      '--retention-days',
      '7',
    ])
    expect(d2.code, d2.stderr).toBe(0)
    const daysRemaining = readdirSync(daysDir)
    expect(daysRemaining).not.toContain(oldArchive)
    expect(daysRemaining).not.toContain(oldSidecar)
    expect(daysRemaining.filter((f) => f.endsWith('.tar.gz'))).toHaveLength(1)
    expect(daysRemaining.filter((f) => f.endsWith('.sha256'))).toHaveLength(1)
  })

  it('handles backup-dir paths containing backslashes without sha256sum escape failure', async () => {
    const root = mkTemp('d2backup-backslash-')
    const dataDir = join(root, 'data')
    const backupDir = join(root, 'bak\\with\\backslash')
    await seedAuthoritativeRealmData(dataDir)

    const res = await execCmd(BACKUP_SCRIPT, ['--data-dir', dataDir, '--backup-dir', backupDir])
    expect(res.code, `backup failed on backslash path: ${res.stderr}\n${res.stdout}`).toBe(0)

    const archives = readdirSync(backupDir).filter((f) => f.endsWith('.tar.gz'))
    expect(archives).toHaveLength(1)
    const verifyHash = await execCmd('sha256sum', ['-c', `${archives[0]!}.sha256`], {
      cwd: backupDir,
    })
    expect(verifyHash.code, verifyHash.stderr).toBe(0)
  })

  it('rejects non-standard NaN/Infinity JSON in accounts and audit under python3 fallback (node parity)', async () => {
    const root = mkTemp('d2backup-pyjson-')
    const pyBinDir = join(root, 'py-only-bin')
    mkdirSync(pyBinDir, { recursive: true })
    const toolNames = [
      'bash',
      'env',
      'python3',
      'tar',
      'gzip',
      'date',
      'mktemp',
      'mkdir',
      'mv',
      'chmod',
      'rm',
      'tail',
      'cat',
      'sha256sum',
      'shasum',
      'printf',
    ]
    for (const tool of toolNames) {
      const found = await execCmd('which', [tool])
      if (found.code === 0) {
        const resolved = found.stdout.trim().split('\n')[0]
        if (resolved !== undefined && resolved.length > 0) {
          symlinkSync(resolved, join(pyBinDir, tool))
        }
      }
    }
    const pyEnv: NodeJS.ProcessEnv = { ...process.env, PATH: pyBinDir }

    // 1. Non-standard NaN in accounts/*.json must be rejected under python3 just like node.
    const dataDir = join(root, 'data')
    const backupDir = join(root, 'backups')
    await seedAuthoritativeRealmData(dataDir)
    writeFileSync(join(dataDir, 'accounts', 'nan-corrupt.json'), '{"gold": NaN}\n', 'utf8')

    const resAccount = await execCmd(
      BACKUP_SCRIPT,
      ['--data-dir', dataDir, '--backup-dir', backupDir],
      { env: pyEnv },
    )
    expect(resAccount.code, 'python3 fallback must reject NaN JSON').not.toBe(0)

    // 2. Non-standard Infinity in audit/admin-audit.ndjson must also be rejected under python3.
    const dataDirAudit = join(root, 'data-audit')
    const backupDirAudit = join(root, 'backups-audit')
    await seedAuthoritativeRealmData(dataDirAudit)
    writeFileSync(
      join(dataDirAudit, 'audit', 'admin-audit.ndjson'),
      '{"ok":true}\n{"statusCode":Infinity}\n',
      'utf8',
    )

    const resAudit = await execCmd(
      BACKUP_SCRIPT,
      ['--data-dir', dataDirAudit, '--backup-dir', backupDirAudit],
      { env: pyEnv },
    )
    expect(resAudit.code, 'python3 fallback must reject Infinity NDJSON').not.toBe(0)
  })

  it('rejects dangling symlink --backup-dir pointing inside --data-dir with exit 2', async () => {
    const root = mkTemp('d2backup-dangling-overlap-')
    const dataDir = join(root, 'data')
    await seedAuthoritativeRealmData(dataDir)

    const danglingLink = join(root, 'backup-link-into-data')
    symlinkSync(join(dataDir, 'nonexistent-nested-dir'), danglingLink)

    const resDry = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      danglingLink,
      '--dry-run',
    ])
    expect(
      resDry.code,
      `dangling symlink pointing inside --data-dir must exit 2: stdout=${resDry.stdout} stderr=${resDry.stderr}`,
    ).toBe(2)
  })

  it('rejects out-of-range --retention-count and --retention-days without 64-bit bash integer wrap-around', async () => {
    const root = mkTemp('d2backup-intwrap-')
    const dataDir = join(root, 'data')
    const backupDir = join(root, 'backups')
    await seedAuthoritativeRealmData(dataDir)
    mkdirSync(backupDir, { recursive: true })

    const seeded = [
      'd2-realm-data-20261220T000000Z.tar.gz',
      'd2-realm-data-20261221T000000Z.tar.gz',
      'd2-realm-data-20261222T000000Z.tar.gz',
    ]
    for (const name of seeded) {
      writeFileSync(join(backupDir, name), name, 'utf8')
      writeFileSync(join(backupDir, `${name}.sha256`), `0000  ${name}\n`, 'utf8')
    }

    // 2^64 + 1 = 18446744073709551617 wraps to 1 in 64-bit bash arithmetic $((10#...)) and would delete all 3 backups!
    const resCount = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      backupDir,
      '--retention-count=18446744073709551617',
      '--retention-days=0',
    ])
    expect(resCount.code, `huge --retention-count must be rejected with exit 2: ${resCount.stdout}`).toBe(2)
    for (const name of seeded) {
      expect(existsSync(join(backupDir, name)), `seeded archive ${name} must not be pruned`).toBe(true)
    }

    const resDays = await execCmd(BACKUP_SCRIPT, [
      '--data-dir',
      dataDir,
      '--backup-dir',
      backupDir,
      '--retention-count=0',
      '--retention-days=18446744073709551617',
    ])
    expect(resDays.code, `huge --retention-days must be rejected with exit 2: ${resDays.stdout}`).toBe(2)
  })

  it('verifies and archives valid accounts containing ".tmp." while excluding real atomic temp files under both node and python3 fallback', async () => {
    const root = mkTemp('d2backup-tmp-acct-')
    const pyBinDir = join(root, 'py-only-bin')
    mkdirSync(pyBinDir, { recursive: true })
    const toolNames = [
      'bash',
      'env',
      'python3',
      'tar',
      'gzip',
      'date',
      'mktemp',
      'mkdir',
      'mv',
      'chmod',
      'rm',
      'tail',
      'head',
      'cat',
      'sha256sum',
      'shasum',
      'printf',
    ]
    for (const tool of toolNames) {
      const found = await execCmd('which', [tool])
      if (found.code === 0) {
        const resolved = found.stdout.trim().split('\n')[0]
        if (resolved !== undefined && resolved.length > 0) {
          symlinkSync(resolved, join(pyBinDir, tool))
        }
      }
    }
    const runtimeEnvs: ReadonlyArray<{ readonly name: 'node' | 'python3'; readonly env: NodeJS.ProcessEnv }> = [
      { name: 'node', env: process.env },
      { name: 'python3', env: { ...process.env, PATH: pyBinDir } },
    ]

    for (const rt of runtimeEnvs) {
      const dataDir = join(root, `data-${rt.name}`)
      const backupDir = join(root, `backups-${rt.name}`)
      await seedAuthoritativeRealmData(dataDir)

      // Valid Realm accounts whose filenames contain ".tmp." (NEW_ACCOUNT_NAME_RE allows '.').
      const tmpAcct1 = join(dataDir, 'accounts', 'player.tmp.json')
      const tmpAcct2 = join(dataDir, 'accounts', 'a.tmp.b.json')
      writeFileSync(
        tmpAcct1,
        JSON.stringify({ username: 'player.tmp', banned: false, createdAt: 1_700_000_000_000 }),
        'utf8',
      )
      writeFileSync(
        tmpAcct2,
        JSON.stringify({ username: 'a.tmp.b', banned: false, createdAt: 1_700_000_000_000 }),
        'utf8',
      )

      // Real in-flight atomic temp files matching FileRealmStorage TEMP_FILE_RE
      // (`\.tmp\.\d+\.\d+(?:\.[0-9a-f]+)?$`), deliberately holding broken JSON to prove exclusion.
      writeFileSync(join(dataDir, 'accounts', 'player.tmp.json.tmp.99.2'), '{inflight-broken', 'utf8')
      writeFileSync(
        join(dataDir, 'accounts', 'a.tmp.b.json.tmp.42.7.0a1b2c3d'),
        '{inflight-broken',
        'utf8',
      )

      // 1. Happy path: valid .tmp. accounts are archived; real atomic temp files are excluded.
      const resOk = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', dataDir, '--backup-dir', backupDir],
        { env: rt.env },
      )
      expect(
        resOk.code,
        `[${rt.name}] backup failed with valid .tmp. accounts: ${resOk.stderr}\n${resOk.stdout}`,
      ).toBe(0)

      const archives = readdirSync(backupDir).filter((f) => f.endsWith('.tar.gz'))
      expect(archives, `[${rt.name}] expected 1 archive`).toHaveLength(1)
      const listTar = await execCmd('tar', ['-tzf', join(backupDir, archives[0]!)])
      expect(listTar.code).toBe(0)
      const tarFiles = new Set(
        listTar.stdout
          .split('\n')
          .map((l) => l.trim().replace(/^\.\//, ''))
          .filter((l) => l.length > 0),
      )

      expect(tarFiles.has('accounts/player.tmp.json'), `[${rt.name}] must include accounts/player.tmp.json`).toBe(true)
      expect(tarFiles.has('accounts/a.tmp.b.json'), `[${rt.name}] must include accounts/a.tmp.b.json`).toBe(true)
      expect(
        tarFiles.has('chars/backhero.d2s.tmp.12345.1.deadbeef'),
        `[${rt.name}] must exclude chars/backhero.d2s.tmp.12345.1.deadbeef`,
      ).toBe(false)
      expect(
        tarFiles.has('accounts/player.tmp.json.tmp.99.2'),
        `[${rt.name}] must exclude accounts/player.tmp.json.tmp.99.2`,
      ).toBe(false)
      expect(
        tarFiles.has('accounts/a.tmp.b.json.tmp.42.7.0a1b2c3d'),
        `[${rt.name}] must exclude accounts/a.tmp.b.json.tmp.42.7.0a1b2c3d`,
      ).toBe(false)

      // 2. Verification parity: corrupting accounts/player.tmp.json MUST fail verification (not be skipped).
      writeFileSync(tmpAcct1, '{"username": "player.tmp", broken', 'utf8')
      const corruptBackupDir = join(root, `backups-corrupt-${rt.name}`)
      const resCorrupt = await execCmd(
        BACKUP_SCRIPT,
        ['--data-dir', dataDir, '--backup-dir', corruptBackupDir],
        { env: rt.env },
      )
      expect(
        resCorrupt.code,
        `[${rt.name}] corrupt accounts/player.tmp.json must fail verification`,
      ).not.toBe(0)
      expect(`${resCorrupt.stdout}\n${resCorrupt.stderr}`).toContain('player.tmp.json')
      if (existsSync(corruptBackupDir)) {
        expect(readdirSync(corruptBackupDir).filter((f) => f.endsWith('.tar.gz'))).toEqual([])
      }
    }
  })
})

// ─── 3. Prometheus GET /admin/metrics Unit & Live Integration Tests ──────────

describe('M2: Prometheus Metrics Formatter & Live GET /admin/metrics', () => {
  it('formats valid Prometheus v0.0.4 exposition with cumulative monotonic buckets, label escaping, and exact _sum', () => {
    expect(PROMETHEUS_CONTENT_TYPE).toBe('text/plain; version=0.0.4; charset=utf-8')

    const status = makeSyntheticStatus({
      // Inject escapable characters via cast to verify Prometheus label escaping.
      version: '1.13c"quote\\slash\nnewline' as RealmServerStatusSnapshot['version'],
    })
    const extra: PrometheusExtraMetrics = {
      savesSucceededTotal: 42,
      saveRetriesTotal: 5,
      savePersistentFailuresTotal: 1,
    }
    const text = formatPrometheusMetrics(status, extra)
    const parsed = parseAndValidatePrometheus(text)

    // Verify escaping in d2_realm_info label values.
    const infoSamples = parsed.samples.filter((s) => s.name === 'd2_realm_info')
    expect(infoSamples).toHaveLength(1)
    expect(infoSamples[0]!.labels.version).toBe('1.13c\\"quote\\\\slash\\nnewline')
    expect(infoSamples[0]!.labels.worker_mode).toBe('thread')
    expect(infoSamples[0]!.value).toBe(1)

    // Core gauges & counters.
    expect(getMetricValue(parsed, 'd2_realm_up')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_uptime_seconds')).toBe(123)
    expect(getMetricValue(parsed, 'd2_realm_drlg_loaded')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_shared_drlg_bytes')).toBe(21_000_000)
    expect(getMetricValue(parsed, 'd2_realm_active_games')).toBe(2)
    expect(getMetricValue(parsed, 'd2_realm_online_players')).toBe(4)
    expect(getMetricValue(parsed, 'd2_realm_attached_game_clients')).toBe(4)
    expect(getMetricValue(parsed, 'd2_realm_pending_join_tickets')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_online_chat_users')).toBe(3)
    expect(getMetricValue(parsed, 'd2_realm_connections_active')).toBe(10)
    expect(getMetricValue(parsed, 'd2_realm_connections', { type: 'http' })).toBe(5)
    expect(getMetricValue(parsed, 'd2_realm_connections', { type: 'chat_ws' })).toBe(3)
    expect(getMetricValue(parsed, 'd2_realm_connections', { type: 'game_ws' })).toBe(2)
    expect(getMetricValue(parsed, 'd2_realm_workers', { state: 'ready' })).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_workers', { state: 'starting' })).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_workers', { state: 'crashed' })).toBe(0)
    expect(getMetricValue(parsed, 'd2_realm_workers', { state: 'stopping' })).toBe(0)
    expect(getMetricValue(parsed, 'd2_realm_workers', { state: 'stopped' })).toBe(0)
    expect(getMetricValue(parsed, 'd2_realm_worker_crashes_total')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_worker_respawns_total')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_tick_overruns_total')).toBe(2)
    expect(getMetricValue(parsed, 'd2_realm_save_errors_total')).toBe(3)
    expect(getMetricValue(parsed, 'd2_realm_saves_in_flight')).toBe(1)
    expect(getMetricValue(parsed, 'd2_realm_saves_succeeded_total')).toBe(42)
    expect(getMetricValue(parsed, 'd2_realm_save_retries_total')).toBe(5)
    expect(getMetricValue(parsed, 'd2_realm_save_persistent_failures_total')).toBe(1)
    expect(getMetricValue(parsed, 'process_resident_memory_bytes')).toBe(104_857_600)
    expect(getMetricValue(parsed, 'nodejs_heap_size_total_bytes')).toBe(67_108_864)
    expect(getMetricValue(parsed, 'nodejs_heap_size_used_bytes')).toBe(33_554_432)
    expect(getMetricValue(parsed, 'nodejs_external_memory_bytes')).toBe(4_194_304)

    // Cumulative histogram buckets for disjoint [1, 2, 3, 4, 5, 6, 7] -> [1, 3, 6, 10, 15, 21, 28].
    const expectedCumulative = [1, 3, 6, 10, 15, 21, 28]
    for (let i = 0; i < EXPECTED_HISTOGRAM_LE.length; i++) {
      expect(
        getMetricValue(parsed, 'd2_realm_tick_duration_seconds_bucket', {
          le: EXPECTED_HISTOGRAM_LE[i]!,
        }),
      ).toBe(expectedCumulative[i])
    }
    expect(getMetricValue(parsed, 'd2_realm_tick_duration_seconds_count')).toBe(28)
    expect(getMetricValue(parsed, 'd2_realm_tick_duration_seconds_sum')).toBeCloseTo(0.56, 6)
    expect(getMetricValue(parsed, 'd2_realm_tick_duration_max_seconds')).toBeCloseTo(0.0555, 6)
  })

  it('sanitizes NaN, Infinity, -Infinity, and negative values to non-negative finite numbers', () => {
    const poisoned = makeSyntheticStatus({
      status: 'shutting_down',
      uptimeSec: Number.NaN,
      sharedDrlgBytes: Number.POSITIVE_INFINITY,
      activeGames: -5,
      onlinePlayers: Number.NEGATIVE_INFINITY,
      connections: { total: -2, chatWs: Number.NaN, gameWs: Number.POSITIVE_INFINITY },
      tickHistogram: {
        labels: [...TICK_HISTOGRAM_LABELS],
        counts: [-1, Number.NaN, Number.POSITIVE_INFINITY, -0, 2, -3, Number.NEGATIVE_INFINITY],
        tickCount: -10,
        overrunCount: Number.NaN,
        totalDurationMs: Number.POSITIVE_INFINITY,
        avgMs: Number.NaN,
        p50Ms: Number.NaN,
        p95Ms: Number.NaN,
        p99Ms: Number.NaN,
        maxMs: -99,
      },
      totalOverrunCount: -4,
      workerCrashCount: Number.NaN,
      workerRespawnCount: Number.NEGATIVE_INFINITY,
      storageErrorCount: -1,
      inFlightSaves: Number.POSITIVE_INFINITY,
      memoryUsage: {
        rss: Number.NaN,
        heapTotal: -100,
        heapUsed: Number.POSITIVE_INFINITY,
        external: Number.NEGATIVE_INFINITY,
      },
    })
    const text = formatPrometheusMetrics(poisoned, {
      savesSucceededTotal: Number.NaN,
      saveRetriesTotal: -7,
      savePersistentFailuresTotal: Number.POSITIVE_INFINITY,
    })

    expect(text).not.toMatch(/\b(?:NaN|Inf|-Inf|\+Inf)\b(?!")/)
    const parsed = parseAndValidatePrometheus(text)
    expect(getMetricValue(parsed, 'd2_realm_up')).toBe(0)
    for (const sample of parsed.samples) {
      expect(Number.isFinite(sample.value), `Non-finite ${sample.name}`).toBe(true)
      expect(sample.value, `Negative ${sample.name}`).toBeGreaterThanOrEqual(0)
    }
    // +Inf bucket must equal _count even under poisoned inputs.
    expect(getMetricValue(parsed, 'd2_realm_tick_duration_seconds_bucket', { le: '+Inf' })).toBe(
      getMetricValue(parsed, 'd2_realm_tick_duration_seconds_count'),
    )
  })

  describe('Live Admin HTTP /admin/metrics Integration', () => {
    let dataDir = ''
    let server!: RealmServerHandle
    let admin!: AdminServerHandle
    let failSaveForChar: string | null = null
    const extraAdmins: AdminServerHandle[] = []
    const openFlows: RealmOnlineFlow[] = []

    function fetchMetrics(
      path = '/admin/metrics',
      init?: RequestInit & { readonly skipAuth?: boolean },
    ): Promise<Response> {
      const headers = new Headers(init?.headers)
      if (!init?.skipAuth && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${METRICS_ADMIN_TOKEN}`)
      }
      return fetch(`${admin.url}${path}`, { ...init, headers })
    }

    beforeAll(async () => {
      dataDir = makeTempRealmDir('d2realm-metrics-live-')
      const baseStorage = new FileRealmStorage({
        dataDir,
        tables: getDefault113cItemDataTables(),
      })
      await baseStorage.init('metrics-live-init')
      const wrappedStorage = wrapStorageWithFailToggle(
        baseStorage,
        (charName) => failSaveForChar !== null && charName.toLowerCase() === failSaveForChar.toLowerCase(),
      )

      server = await startRealmServer({
        host: '127.0.0.1',
        port: 0,
        tls: false,
        dataDir,
        drlgBundleDir: null,
        allowSyntheticWorldForTests: true,
        workerMode: 'inline',
        logLevel: 'silent',
        scryptParams: FAST_SCRYPT_PARAMS,
        allowTestFaultInjection: true,
        workerCrashRespawnDelayMs: 20,
        saveRetryDelaysMs: [5, 10, 15],
        storageOverride: wrappedStorage,
        limits: {
          maxConnectionsPerIp: 64,
          rateLimit: {
            register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
            login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
            api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
          },
        },
        admin: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          token: METRICS_ADMIN_TOKEN,
        },
      })
      expect(server.admin).not.toBeNull()
      admin = server.admin!
    }, 30_000)

    afterEach(async () => {
      failSaveForChar = null
      while (openFlows.length > 0) {
        await openFlows.pop()!.close().catch(() => {})
      }
      for (const room of server.listRooms()) {
        await server.scheduler.endGame(room.gameId).catch(() => {})
      }
      while (extraAdmins.length > 0) {
        await extraAdmins.pop()!.close().catch(() => {})
      }
    }, 20_000)

    afterAll(async () => {
      if (server !== undefined) {
        await server.close()
      }
      removeTempRealmDir(dataDir)
    }, 20_000)

    it('enforces auth parity (401/query-token/429), method restrictions (GET/HEAD/405), security headers, and audit rules', async () => {
      const auditPath = admin.config.auditLogPath
      const auditBefore = readDiskAuditEntries(auditPath).length

      // Missing Authorization -> 401 + WWW-Authenticate + security headers.
      const unauth = await fetchMetrics('/admin/metrics', { skipAuth: true })
      expect(unauth.status).toBe(401)
      expect(unauth.headers.get('www-authenticate')).toContain('Bearer')
      assertAdminSecurityHeaders(unauth)

      // Wrong Bearer token -> 401.
      const wrong = await fetchMetrics('/admin/metrics', {
        skipAuth: true,
        headers: { Authorization: 'Bearer wrong-token-value' },
      })
      expect(wrong.status).toBe(401)

      // Query token rejected EVEN with valid Bearer header -> 401.
      const queryOnly = await fetchMetrics(
        `/admin/metrics?token=${encodeURIComponent(METRICS_ADMIN_TOKEN)}`,
        { skipAuth: true },
      )
      expect(queryOnly.status).toBe(401)
      const queryWithBearer = await fetchMetrics(
        `/admin/metrics?token=${encodeURIComponent(METRICS_ADMIN_TOKEN)}`,
      )
      expect(queryWithBearer.status).toBe(401)

      // GET /admin/metrics -> 200 + Prometheus Content-Type + security headers + NO audit log append.
      const getRes = await fetchMetrics('/admin/metrics')
      expect(getRes.status).toBe(200)
      expect(getRes.headers.get('content-type')).toBe(PROMETHEUS_CONTENT_TYPE)
      assertAdminSecurityHeaders(getRes)
      const bodyText = await getRes.text()
      const parsed = parseAndValidatePrometheus(bodyText)
      expect(getMetricValue(parsed, 'd2_realm_up')).toBe(1)
      expect(getMetricValue(parsed, 'process_resident_memory_bytes')).toBeGreaterThan(0)
      expect(getMetricValue(parsed, 'd2_realm_uptime_seconds')).toBeGreaterThanOrEqual(0)
      expect(getMetricValue(parsed, 'd2_realm_active_games')).toBe(0)
      expect(getMetricValue(parsed, 'd2_realm_online_players')).toBe(0)

      // HEAD /admin/metrics -> 200 + empty body + matching Content-Length + NO audit log append.
      const headRes = await fetchMetrics('/admin/metrics', { method: 'HEAD' })
      expect(headRes.status).toBe(200)
      expect(headRes.headers.get('content-type')).toBe(PROMETHEUS_CONTENT_TYPE)
      assertAdminSecurityHeaders(headRes)
      expect(Number(headRes.headers.get('content-length'))).toBeGreaterThan(0)
      expect(await headRes.text()).toBe('')

      // OPTIONS /admin/metrics -> 405 + Allow: GET, HEAD + NO audit log append (non-mutating).
      const optRes = await fetchMetrics('/admin/metrics', { method: 'OPTIONS' })
      expect(optRes.status).toBe(405)
      expect(optRes.headers.get('allow')).toBe('GET, HEAD')
      expect(readDiskAuditEntries(auditPath).length).toBe(auditBefore)

      // POST /admin/metrics -> 405 + Allow: GET, HEAD + durable audit entry (mutating).
      const postRes = await fetchMetrics('/admin/metrics', { method: 'POST' })
      expect(postRes.status).toBe(405)
      expect(postRes.headers.get('allow')).toBe('GET, HEAD')
      const postJson = (await postRes.json()) as { readonly ok: boolean; readonly code: string }
      expect(postJson.ok).toBe(false)
      expect(postJson.code).toBe('METHOD_NOT_ALLOWED')
      const auditAfterPost = readDiskAuditEntries(auditPath)
      expect(auditAfterPost.length).toBe(auditBefore + 1)
      expect(auditAfterPost[auditAfterPost.length - 1]!.path).toBe('/admin/metrics')
      expect(auditAfterPost[auditAfterPost.length - 1]!.statusCode).toBe(405)

      // Brute-force failed auth on /admin/metrics -> 429 + Retry-After.
      const tightAdmin = await startAdminServer(server, {
        host: '127.0.0.1',
        port: 0,
        token: METRICS_ADMIN_TOKEN,
        maxFailedAuthPerMinute: 3,
      })
      extraAdmins.push(tightAdmin)
      for (let i = 0; i < 3; i++) {
        const failRes = await fetch(`${tightAdmin.url}/admin/metrics`, {
          headers: { Authorization: 'Bearer bad-guess' },
        })
        expect(failRes.status).toBe(401)
      }
      const rateLimited = await fetch(`${tightAdmin.url}/admin/metrics`, {
        headers: { Authorization: 'Bearer bad-guess' },
      })
      expect(rateLimited.status).toBe(429)
      expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    })

    it('tracks live games, connections, tick histogram, saves, save errors, and preserves monotonicity across worker crash', async () => {
      const flow = createTestRealmFlow(server.url)
      openFlows.push(flow)

      await flow.createAccount('metricuser', METRICS_USER_PASS)
      await flow.login('metricuser', METRICS_USER_PASS)
      await flow.enterRealm()
      await flow.createCharacter({ name: 'MetricHero', classId: 1 })
      await seedCharacterAttributes(server, 'MetricHero', { statpts: 5 })
      await flow.selectCharacter('MetricHero')
      await flow.enterChat()
      await flow.createGame({ name: 'MetricRoom', difficulty: 0 })
      const adapter = await flow.joinGame('MetricRoom')

      await spendOneStrengthAndWait(server, 'MetricHero', adapter, 4)

      // Wait until at least 3 game ticks with positive measured duration have executed.
      await waitUntil(
        async () => {
          const st = await server.refreshStatus()
          return st.tickHistogram.tickCount >= 3 && (st.tickHistogram.totalDurationMs ?? 0) > 0
        },
        5_000,
        25,
        'active game tick telemetry',
      )

      const activeRes = await fetchMetrics('/admin/metrics')
      expect(activeRes.status).toBe(200)
      const activeText = await activeRes.text()
      const activeProm = parseAndValidatePrometheus(activeText)

      expect(getMetricValue(activeProm, 'd2_realm_active_games')).toBe(1)
      expect(getMetricValue(activeProm, 'd2_realm_online_players')).toBe(1)
      expect(getMetricValue(activeProm, 'd2_realm_connections', { type: 'chat_ws' })).toBeGreaterThanOrEqual(1)
      expect(getMetricValue(activeProm, 'd2_realm_connections', { type: 'game_ws' })).toBe(1)

      const activeCount = getMetricValue(activeProm, 'd2_realm_tick_duration_seconds_count')
      const activeInfBucket = getMetricValue(activeProm, 'd2_realm_tick_duration_seconds_bucket', {
        le: '+Inf',
      })
      const activeSum = getMetricValue(activeProm, 'd2_realm_tick_duration_seconds_sum')
      expect(activeCount).toBeGreaterThanOrEqual(3)
      expect(activeInfBucket).toBe(activeCount)
      expect(activeSum).toBeGreaterThan(0)

      // Leave game -> save-on-leave increments d2_realm_saves_succeeded_total.
      const savesBefore = getMetricValue(activeProm, 'd2_realm_saves_succeeded_total')
      await flow.leaveToLobby()
      await waitUntil(
        async () => (await server.storage.locks.getCharLock('MetricHero')) === null,
        5_000,
        20,
        'MetricHero lock release after leave save',
      )

      const afterSaveProm = parseAndValidatePrometheus(await (await fetchMetrics('/admin/metrics')).text())
      expect(getMetricValue(afterSaveProm, 'd2_realm_saves_succeeded_total')).toBeGreaterThanOrEqual(
        savesBefore + 1,
      )

      // Trigger worker crash and verify strict Prometheus monotonicity of tick histogram & overruns!
      await flow.createGame({ name: 'CrashRoom', difficulty: 0 })
      await flow.joinGame('CrashRoom')
      await waitUntil(
        async () => (await server.refreshStatus()).tickHistogram.tickCount > activeCount,
        5_000,
        25,
        'additional ticks before crash',
      )

      const preCrashProm = parseAndValidatePrometheus(await (await fetchMetrics('/admin/metrics')).text())
      const preBuckets = new Map<string, number>()
      for (const le of EXPECTED_HISTOGRAM_LE) {
        preBuckets.set(
          le,
          getMetricValue(preCrashProm, 'd2_realm_tick_duration_seconds_bucket', { le }),
        )
      }
      const preSum = getMetricValue(preCrashProm, 'd2_realm_tick_duration_seconds_sum')
      const preCount = getMetricValue(preCrashProm, 'd2_realm_tick_duration_seconds_count')
      const preOverruns = getMetricValue(preCrashProm, 'd2_realm_tick_overruns_total')
      expect(preCount).toBeGreaterThan(0)
      expect(preSum).toBeGreaterThan(0)

      const activeWorker = server.scheduler.getWorkerStats()[0]!
      expect(activeWorker).toBeDefined()
      await server.forceCrashWorkerForTest(activeWorker.workerId, 42)
      await waitUntil(
        () => server.scheduler.getWorkerStats().some((w) => w.state === 'ready'),
        5_000,
        20,
        'replacement worker ready after crash',
      )

      const postCrashProm = parseAndValidatePrometheus(await (await fetchMetrics('/admin/metrics')).text())
      expect(getMetricValue(postCrashProm, 'd2_realm_worker_crashes_total')).toBeGreaterThanOrEqual(1)
      expect(getMetricValue(postCrashProm, 'd2_realm_worker_respawns_total')).toBeGreaterThanOrEqual(1)
      for (const le of EXPECTED_HISTOGRAM_LE) {
        expect(
          getMetricValue(postCrashProm, 'd2_realm_tick_duration_seconds_bucket', { le }),
          `Bucket le=${le} must remain monotonic across worker crash`,
        ).toBeGreaterThanOrEqual(preBuckets.get(le)!)
      }
      expect(
        getMetricValue(postCrashProm, 'd2_realm_tick_duration_seconds_sum'),
      ).toBeGreaterThanOrEqual(preSum)
      expect(
        getMetricValue(postCrashProm, 'd2_realm_tick_duration_seconds_count'),
      ).toBeGreaterThanOrEqual(preCount)
      expect(
        getMetricValue(postCrashProm, 'd2_realm_tick_overruns_total'),
      ).toBeGreaterThanOrEqual(preOverruns)

      // Trigger persistent save failure on a dedicated character -> verify save error counters.
      await flow.close()
      const flow2 = createTestRealmFlow(server.url)
      openFlows.push(flow2)
      await flow2.login('metricuser', METRICS_USER_PASS)
      await flow2.enterRealm()
      await flow2.createCharacter({ name: 'FailSaveHero', classId: 1 })
      await seedCharacterAttributes(server, 'FailSaveHero', { statpts: 5 })
      await flow2.selectCharacter('FailSaveHero')
      await flow2.createGame({ name: 'FailSaveRoom', difficulty: 0 })
      const failAdapter = await flow2.joinGame('FailSaveRoom')
      await spendOneStrengthAndWait(server, 'FailSaveHero', failAdapter, 4)

      failSaveForChar = 'FailSaveHero'
      await flow2.leaveToLobby()
      await waitUntil(
        () =>
          server.saveCoordinator.inFlightCount === 0 &&
          server.saveCoordinator.persistentFailures >= 1,
        5_000,
        20,
        'persistent save failure completion',
      )
      failSaveForChar = null

      const finalText = await (await fetchMetrics('/admin/metrics')).text()
      const finalProm = parseAndValidatePrometheus(finalText)
      expect(getMetricValue(finalProm, 'd2_realm_save_errors_total')).toBeGreaterThanOrEqual(1)
      expect(getMetricValue(finalProm, 'd2_realm_save_retries_total')).toBeGreaterThanOrEqual(1)
      expect(
        getMetricValue(finalProm, 'd2_realm_save_persistent_failures_total'),
      ).toBeGreaterThanOrEqual(1)

      // Zero secrets or credentials in metrics payload.
      expect(finalText).not.toContain(METRICS_ADMIN_TOKEN)
      expect(finalText).not.toContain(METRICS_USER_PASS)
      expect(finalText).not.toContain('passwordHash')
      expect(finalText).not.toContain('saltHex')
    }, 30_000)
  })
})

// ─── 4. tools/verify-deploy.ts Realm Probes Unit & Integration Tests ─────────

describe('M3: tools/verify-deploy.ts Realm Health & WebSocket Probes', () => {
  const tempDirs: string[] = []
  const servers: RealmServerHandle[] = []
  const httpServers: Server[] = []
  const wsServers: WebSocketServer[] = []

  afterEach(async () => {
    while (wsServers.length > 0) {
      const wss = wsServers.pop()!
      await new Promise<void>((res) => wss.close(() => res()))
    }
    while (httpServers.length > 0) {
      await closeHttpServer(httpServers.pop()!)
    }
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    while (tempDirs.length > 0) {
      removeTempRealmDir(tempDirs.pop()!)
    }
  }, 20_000)

  it('parses CLI flags strictly, preserves default behavior, and rejects invalid arguments', () => {
    const defaults = parseVerifyDeployArgs([])
    expect(defaults.checkRealm).toBe(false)
    expect(defaults.realmOnly).toBe(false)
    expect(defaults.realmUrl).toBe(defaults.host)
    expect(defaults.timeoutMs).toBe(10_000)
    expect(defaults.help).toBe(false)

    const eqHost = parseVerifyDeployArgs(['--host=https://realm.example.com///', '--check-realm'])
    expect(eqHost.host).toBe('https://realm.example.com')
    expect(eqHost.realmUrl).toBe('https://realm.example.com')
    expect(eqHost.checkRealm).toBe(true)
    expect(eqHost.realmOnly).toBe(false)

    const splitArgs = parseVerifyDeployArgs([
      '--host',
      'https://realm.example.com/',
      '--realm-only',
      '--realm-url',
      'http://127.0.0.1:8443/',
      '--timeout-ms',
      '2500',
    ])
    expect(splitArgs.host).toBe('https://realm.example.com')
    expect(splitArgs.realmOnly).toBe(true)
    expect(splitArgs.checkRealm).toBe(true)
    expect(splitArgs.realmUrl).toBe('http://127.0.0.1:8443')
    expect(splitArgs.timeoutMs).toBe(2_500)

    // --realm-url alone implies checkRealm: true
    const realmUrlOnly = parseVerifyDeployArgs(['--realm-url=http://127.0.0.1:8443'])
    expect(realmUrlOnly.checkRealm).toBe(true)
    expect(realmUrlOnly.realmOnly).toBe(false)

    expect(parseVerifyDeployArgs(['--help']).help).toBe(true)
    expect(parseVerifyDeployArgs(['-h']).help).toBe(true)

    // Strict rejection of unknown flags, positional args, missing values, bad URLs, bad timeouts.
    for (const bad of [
      ['--unknown-flag'],
      ['unexpected-positional'],
      ['--host'],
      ['--realm-url'],
      ['--timeout-ms'],
      ['--host=ftp://realm.example.com'],
      ['--realm-url=not-a-url'],
      ['--timeout-ms=50'],
      ['--timeout-ms=999999'],
      ['--timeout-ms=abc'],
    ]) {
      expect(() => parseVerifyDeployArgs(bad), `Expected rejection for ${JSON.stringify(bad)}`).toThrow()
    }
  })

  it('converts HTTP(S) base URLs to WS(S) URLs preserving base paths, stripping query/hash, and rejecting credentials', () => {
    expect(toRealmWebSocketUrl('http://127.0.0.1:8443', '/ws/chat')).toBe('ws://127.0.0.1:8443/ws/chat')
    expect(toRealmWebSocketUrl('https://realm.example.com/', '/ws/game')).toBe(
      'wss://realm.example.com/ws/game',
    )
    expect(toRealmWebSocketUrl('https://realm.example.com/nested/base/', '/ws/chat')).toBe(
      'wss://realm.example.com/nested/base/ws/chat',
    )
    expect(toRealmWebSocketUrl('https://realm.example.com/base?foo=1#frag', '/ws/game')).toBe(
      'wss://realm.example.com/base/ws/game',
    )

    expect(() => toRealmWebSocketUrl('ftp://realm.example.com', '/ws/chat')).toThrow()
    expect(() => toRealmWebSocketUrl('https://user:pass@realm.example.com', '/ws/chat')).toThrow()
    expect(() => toRealmWebSocketUrl('https://user@realm.example.com', '/ws/game')).toThrow()
  })

  it('passes all 3 realm probes against a live RealmServer with zero leaked sockets and exits 0 via CLI', async () => {
    const dir = makeTempRealmDir('d2verify-live-')
    tempDirs.push(dir)
    const server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: dir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
    })
    servers.push(server)

    const started = Date.now()
    const results = await runRealmProbes(server.url, 5_000)
    const elapsedMs = Date.now() - started

    expect(results).toHaveLength(3)
    for (const r of results) {
      expect(r.ok, `Probe "${r.name}" failed: ${r.detail}`).toBe(true)
    }
    expect(elapsedMs).toBeLessThan(2_000)

    await waitUntil(
      () => {
        const st = server.getStatus()
        return st.connections.chatWs === 0 && st.connections.gameWs === 0
      },
      2_000,
      20,
      'zero leftover WS connections after probes',
    )

    // CLI subprocess positive check + --help / unknown flag exit codes.
    const cliOk = await execCmd(TSX_BIN, [
      VERIFY_DEPLOY_SCRIPT,
      '--realm-only',
      `--realm-url=${server.url}`,
      '--timeout-ms=5000',
    ])
    expect(cliOk.code, `CLI failed:\n${cliOk.stderr}\n${cliOk.stdout}`).toBe(0)
    expect(cliOk.stdout).toContain('3/3 passed')

    const cliHelp = await execCmd(TSX_BIN, [VERIFY_DEPLOY_SCRIPT, '--help'])
    expect(cliHelp.code).toBe(0)

    const cliBad = await execCmd(TSX_BIN, [VERIFY_DEPLOY_SCRIPT, '--bogus-unknown-flag'])
    expect(cliBad.code).toBe(2)
  }, 25_000)

  it('fails cleanly on unreachable ports, HTTP 404/502 rejections, and misleading WS echo servers', async () => {
    // 1. Unreachable closed port -> all 3 probes return ok: false without throwing.
    const temp = await listenHttpServer((_req, res) => {
      res.statusCode = 200
      res.end('ok')
    })
    const closedUrl = temp.url
    await closeHttpServer(temp.server)

    const unreachable = await runRealmProbes(closedUrl, 1_500)
    expect(unreachable).toHaveLength(3)
    for (const r of unreachable) {
      expect(r.ok).toBe(false)
    }

    // 2. Dummy HTTP server returning 404 on /api/v1/health & /ws/chat and 502 on /ws/game.
    const rejectSrv = await listenHttpServer((_req, res) => {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: false }))
    })
    httpServers.push(rejectSrv.server)
    rejectSrv.server.on('upgrade', (req, socket) => {
      const status = req.url === '/ws/game' ? '502 Bad Gateway' : '404 Not Found'
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      socket.destroy()
    })

    const h404 = await probeRealmHealth(rejectSrv.url, 2_000)
    expect(h404.ok).toBe(false)
    expect(h404.detail).toContain('404')

    const c404 = await probeRealmChatWs(rejectSrv.url, 2_000)
    expect(c404.ok).toBe(false)
    expect(c404.detail).toContain('404')

    const g502 = await probeRealmGameWs(rejectSrv.url, 2_000)
    expect(g502.ok).toBe(false)
    expect(g502.detail).toContain('502')

    // CLI subprocess exits with code 1 on failing realm probes.
    const cliFail = await execCmd(TSX_BIN, [
      VERIFY_DEPLOY_SCRIPT,
      '--realm-only',
      `--realm-url=${rejectSrv.url}`,
      '--timeout-ms=2000',
    ])
    expect(cliFail.code).toBe(1)

    // 3. Misleading WS echo server (upgrades 101 and echoes frames without closing 4001) -> fails fast!
    const echoHttp = await listenHttpServer((_req, res) => {
      res.statusCode = 200
      res.end('ok')
    })
    httpServers.push(echoHttp.server)
    const wss = new WebSocketServer({ server: echoHttp.server })
    wsServers.push(wss)
    wss.on('connection', (ws) => {
      ws.on('message', (data, isBinary) => {
        ws.send(data, { binary: isBinary })
      })
    })

    const echoStart = Date.now()
    const [chatEcho, gameEcho] = await Promise.all([
      probeRealmChatWs(echoHttp.url, 5_000),
      probeRealmGameWs(echoHttp.url, 5_000),
    ])
    const echoElapsedMs = Date.now() - echoStart

    expect(chatEcho.ok).toBe(false)
    expect(gameEcho.ok).toBe(false)
    // Must fail fast upon receiving unexpected protocol echo rather than waiting for 5s timeout.
    expect(echoElapsedMs).toBeLessThan(2_000)
  }, 25_000)

  it('terminates half-open WebSocket.CLOSING sockets cleanly on timeout without hanging the Node event loop', async () => {
    const openSockets: Socket[] = []
    const halfOpenSrv = createNetServer({ allowHalfOpen: true }, (sock) => {
      openSockets.push(sock)
      let reqBuf = ''
      let upgraded = false
      let replied = false
      sock.on('data', (chunk) => {
        if (!upgraded) {
          reqBuf += chunk.toString('utf8')
          if (reqBuf.includes('\r\n\r\n')) {
            if (reqBuf.startsWith('GET /api/v1/health')) {
              const body = JSON.stringify({ ok: true, status: 'ok', version: '1.13c' })
              sock.write(
                `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${String(body.length)}\r\nConnection: close\r\n\r\n${body}`,
              )
              sock.end()
              return
            }
            const keyMatch = /Sec-WebSocket-Key:\s*(\S+)/i.exec(reqBuf)
            if (keyMatch === null) {
              sock.destroy()
              return
            }
            upgraded = true
            const accept = createHash('sha1')
              .update(`${keyMatch[1]!}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
              .digest('base64')
            sock.write(
              `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
            )
          }
        } else if (!replied) {
          replied = true
          // Send WS Close frame (code 4001) WITHOUT sending TCP FIN so client enters WebSocket.CLOSING.
          sock.write(Buffer.from([0x88, 0x02, 0x0f, 0xa1]))
        }
      })
    })

    await new Promise<void>((resolveListen, rejectListen) => {
      halfOpenSrv.once('error', rejectListen)
      halfOpenSrv.listen(0, '127.0.0.1', () => {
        halfOpenSrv.removeListener('error', rejectListen)
        resolveListen()
      })
    })
    const port = (halfOpenSrv.address() as AddressInfo).port
    const url = `http://127.0.0.1:${String(port)}`

    try {
      const cliResult = await new Promise<{
        readonly code: number | null
        readonly timedOut: boolean
        readonly elapsedMs: number
        readonly stdout: string
        readonly stderr: string
      }>((resolveCli) => {
        const started = Date.now()
        const child = spawn(
          TSX_BIN,
          [VERIFY_DEPLOY_SCRIPT, '--realm-only', `--realm-url=${url}`, '--timeout-ms=300'],
          { cwd: REPO_ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
        )
        let stdout = ''
        let stderr = ''
        let timedOut = false
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8')
        })
        const killTimer = setTimeout(() => {
          timedOut = true
          if (child.pid !== undefined) {
            try {
              process.kill(-child.pid, 'SIGKILL')
            } catch {
              // ignore already exited
            }
          }
        }, 4_000)
        child.on('close', (code) => {
          clearTimeout(killTimer)
          resolveCli({
            code,
            timedOut,
            elapsedMs: Date.now() - started,
            stdout,
            stderr,
          })
        })
      })

      expect(
        cliResult.timedOut,
        `CLI hung event loop on WebSocket.CLOSING half-open socket (${String(cliResult.elapsedMs)}ms):\n${cliResult.stdout}\n${cliResult.stderr}`,
      ).toBe(false)
      expect(cliResult.code).toBe(1)
    } finally {
      for (const sock of openSockets) {
        sock.destroy()
      }
      await new Promise<void>((resolveClose) => {
        halfOpenSrv.close(() => resolveClose())
      })
    }
  }, 15_000)
})
