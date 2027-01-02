/**
 * Issue #2212 Stage 2 Milestone M4a — Cluster Deploy Templates, Litestream Service/DR Script
 * & Operations Runbook Security/Hygiene Audit (`tests/realm-server/cluster-deploy-audit.test.ts`).
 *
 * Audits:
 * 1. `deploy/restore-from-litestream.sh`: mode `0o755`, `bash -n`, `set -euo pipefail`,
 *    `umask 077`, zero `sqlite3` CLI dependency (`node:sqlite` only), `--help`, `--dry-run`,
 *    and strict invalid-argument rejection.
 * 2. `deploy/litestream.example.yml`: SQLite path, S3/OSS placeholders, checkpoint/retention
 *    governance, and strictly env-var-only credentials.
 * 3. `deploy/d2-realm-litestream.service`: safe shutdown ordering (`Before=d2-realm.service`,
 *    ZERO `After=d2-realm.service` / `PartOf=d2-realm.service`), `Restart=always`, `RestartSec=5`,
 *    `TimeoutStopSec=30`, `EnvironmentFile=`, and least-privilege systemd sandboxing.
 * 4. `deploy/nginx-d2-realm-cluster.example.conf`: unified-entry `/api/v1/`, `/ws/chat`,
 *    `/ws/game/gs-01`, `/ws/game/gs-02`, `Upgrade`/`Connection`, `proxy_buffering off`,
 *    `location ^~ /admin { return 404; }`, and zero `:9090` / `:9443` public exposure.
 * 5. Cross-file security & hygiene audit across all cluster deploy assets + `deploy/README.md` +
 *    `docs/realm-server/{cutover-runbook,rollback-plan}.md`: zero hardcoded secrets, zero private
 *    keys, zero prod/RFC1918/CGNAT IPs, zero `/home/`/`/Users/` host paths, zero concrete
 *    non-example emails or public URLs, and operational documentation completeness.
 * 6. Gate 2 repair regressions (D03, D04, D06, R3-I1, R3-I3, R3-I4, R3-M1, R3-M3): Game Node example
 *    config, cluster mTLS notes, heartbeat/lease `REALM_CLUSTER_*` variables documented, importer ownership
 *    hand-off, Control Plane restart entry, `--verify-only` quiesced-database note, the importer CLI
 *    contract in `migration-rehearsal.md` §3.1, and the restore script's schema-version pin.
 */

import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../../realm-server/storage/migrations/index.ts'
import {
  SqliteRealmStorage,
  openNodeSqliteDatabase,
} from '../../realm-server/storage/sqlite-storage.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const DEPLOY_DIR = resolve(REPO_ROOT, 'deploy')
const DOCS_DIR = resolve(REPO_ROOT, 'docs', 'realm-server')

const RESTORE_SCRIPT = resolve(DEPLOY_DIR, 'restore-from-litestream.sh')
const LITESTREAM_YML = resolve(DEPLOY_DIR, 'litestream.example.yml')
const LITESTREAM_SERVICE = resolve(DEPLOY_DIR, 'd2-realm-litestream.service')
const NGINX_CLUSTER_CONF = resolve(DEPLOY_DIR, 'nginx-d2-realm-cluster.example.conf')
const DEPLOY_README = resolve(DEPLOY_DIR, 'README.md')
const CUTOVER_RUNBOOK = resolve(DOCS_DIR, 'cutover-runbook.md')
const ROLLBACK_PLAN = resolve(DOCS_DIR, 'rollback-plan.md')
const MIGRATION_REHEARSAL = resolve(DOCS_DIR, 'migration-rehearsal.md')
const REALM_SERVER_DIR = resolve(REPO_ROOT, 'realm-server')

const CLUSTER_DEPLOY_FILES: readonly {
  readonly label: string
  readonly path: string
  readonly allowUnspecifiedBindIpv4: boolean
}[] = [
  { label: 'deploy/litestream.example.yml', path: LITESTREAM_YML, allowUnspecifiedBindIpv4: false },
  {
    label: 'deploy/d2-realm-litestream.service',
    path: LITESTREAM_SERVICE,
    allowUnspecifiedBindIpv4: false,
  },
  {
    label: 'deploy/restore-from-litestream.sh',
    path: RESTORE_SCRIPT,
    allowUnspecifiedBindIpv4: false,
  },
  {
    label: 'deploy/nginx-d2-realm-cluster.example.conf',
    path: NGINX_CLUSTER_CONF,
    allowUnspecifiedBindIpv4: false,
  },
  { label: 'deploy/README.md', path: DEPLOY_README, allowUnspecifiedBindIpv4: false },
  {
    label: 'docs/realm-server/cutover-runbook.md',
    path: CUTOVER_RUNBOOK,
    allowUnspecifiedBindIpv4: true,
  },
  {
    label: 'docs/realm-server/rollback-plan.md',
    path: ROLLBACK_PLAN,
    allowUnspecifiedBindIpv4: true,
  },
]

const tempDirs: string[] = []

async function makeTempDir(prefix = 'd2web-deploy-audit-'): Promise<string> {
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

interface CmdResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function execCmd(
  bin: string,
  args: readonly string[],
  opts?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined },
): Promise<CmdResult> {
  return new Promise((resolveCmd) => {
    execFile(
      bin,
      [...args],
      {
        cwd: opts?.cwd ?? REPO_ROOT,
        timeout: opts?.timeoutMs ?? 15_000,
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

function isAllowedIpv4(ip: string, allowUnspecifiedBind: boolean): boolean {
  if (ip === '127.0.0.1') return true
  if (allowUnspecifiedBind && ip === '0.0.0.0') return true
  // Strictly RFC 5737 TEST-NET-1 / TEST-NET-2 / TEST-NET-3 documentation ranges only.
  // Explicitly excludes RFC 1918 (10/8, 172.16/12, 192.168/16), CGNAT (100.64/10), and prod IPs.
  return ip.startsWith('192.0.2.') || ip.startsWith('198.51.100.') || ip.startsWith('203.0.113.')
}

function isAllowedPlaceholderSecretValue(val: string): boolean {
  return (
    val.startsWith('<') ||
    val.startsWith('$') ||
    val.startsWith('${') ||
    val === '...' ||
    val === '%s' ||
    val === '%s\\n' ||
    val.startsWith('/{sub(')
  )
}

function isAllowedUrlHost(host: string): boolean {
  const lower = host.toLowerCase()
  return (
    lower === '127.0.0.1' ||
    lower === '[::1]' ||
    lower === 'localhost' ||
    lower === 'd2_realm_backend' ||
    lower === 'd2_realm_control' ||
    lower === 'd2_realm_gs_01' ||
    lower === 'd2_realm_gs_02' ||
    lower === 'example.com' ||
    lower.endsWith('.example.com') ||
    /^<[a-z0-9_]+>$/.test(lower)
  )
}

// ─── 1. deploy/restore-from-litestream.sh Audit ──────────────────────────────

describe('M4a-Deploy-1: deploy/restore-from-litestream.sh Script & CLI Safety', () => {
  it('exists with mode 0o755, passes bash -n, enforces strict shell hardening, and uses node:sqlite', async () => {
    expect(existsSync(RESTORE_SCRIPT)).toBe(true)

    if (process.platform !== 'win32') {
      const mode = statSync(RESTORE_SCRIPT).mode & 0o777
      expect(mode).toBe(0o755)
    }

    const syntax = await execCmd('bash', ['-n', RESTORE_SCRIPT])
    expect(syntax.code, `bash -n failed: ${syntax.stderr}`).toBe(0)

    const body = readFileSync(RESTORE_SCRIPT, 'utf8')
    expect(body.startsWith('#!/usr/bin/env bash')).toBe(true)
    expect(body).toContain('set -euo pipefail')
    expect(body).toContain('umask 077')
    expect(body).toContain("process.getBuiltinModule('node:sqlite')")
    // Must not depend on external `sqlite3` CLI binary in active script lines
    const active = stripHashComments(body)
    expect(active).not.toMatch(/\bsqlite3\b/)
  })

  it('supports --help and --dry-run (without creating files/dirs) and fails closed on invalid arguments', async () => {
    const helpRes = await execCmd(RESTORE_SCRIPT, ['--help'])
    expect(helpRes.code).toBe(0)
    expect(helpRes.stdout).toContain('Usage: restore-from-litestream.sh')
    expect(helpRes.stdout).toContain('--verify-only')
    expect(helpRes.stdout).toContain('--prepare-existing')
    expect(helpRes.stdout).toContain('--timestamp')

    const dir = await makeTempDir()
    const missingParent = join(dir, 'nonexistent-parent')
    const plannedTarget = join(missingParent, 'realm.sqlite')
    const dryRes = await execCmd(RESTORE_SCRIPT, [
      '--config',
      LITESTREAM_YML,
      '--output',
      plannedTarget,
      '--timestamp',
      '2026-12-23T04:00:00Z',
      '--dry-run',
    ])
    expect(dryRes.code, dryRes.stderr).toBe(0)
    expect(existsSync(missingParent)).toBe(false)
    expect(existsSync(plannedTarget)).toBe(false)

    const dryJson = JSON.parse(dryRes.stdout) as Record<string, unknown>
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.mode).toBe('restore')
    expect(dryJson.ready).toBe(false)
    expect(dryJson.timestamp).toBe('2026-12-23T04:00:00Z')
    expect(dryJson.epochStride).toBe(1000)
    expect(Array.isArray(dryJson.plannedCommand)).toBe(true)
    expect(Array.isArray(dryJson.actions)).toBe(true)

    // Invalid flags fail closed with exit code 2
    const badCombos: readonly (readonly string[])[] = [
      [], // missing --output/--db
      ['--output', plannedTarget, '--verify-only', '--prepare-existing'],
      ['--output', plannedTarget, '--timestamp', 'not-a-timestamp'],
      ['--output', plannedTarget, '--epoch-bump', '0'],
      ['--output', plannedTarget, '--epoch-bump', '99999999'],
      ['--output', plannedTarget, '--config', LITESTREAM_YML, '--replica', 's3://bucket/path'],
    ]
    for (let i = 0; i < badCombos.length; i++) {
      const res = await execCmd(RESTORE_SCRIPT, badCombos[i]!)
      expect(res.code, `Expected non-zero for args ${JSON.stringify(badCombos[i])}`).toBe(2)
    }
  })
})

// ─── 2. deploy/litestream.example.yml & d2-realm-litestream.service Audit ────

describe('M4a-Deploy-2: Litestream Config & Systemd Unit Hardening', () => {
  it('validates deploy/litestream.example.yml replication parameters and env-only credentials', () => {
    expect(existsSync(LITESTREAM_YML)).toBe(true)
    const raw = readFileSync(LITESTREAM_YML, 'utf8')
    const active = stripHashComments(raw)

    expect(active).toContain('access-key-id: ${LITESTREAM_ACCESS_KEY_ID}')
    expect(active).toContain('secret-access-key: ${LITESTREAM_SECRET_ACCESS_KEY}')
    expect(active).toContain('path: /srv/d2-realm/data/realm.sqlite')
    expect(active).toContain('type: s3')
    expect(active).toContain('bucket: <LITESTREAM_BUCKET>')
    expect(active).toContain('endpoint: https://<S3_OR_OSS_ENDPOINT>')
    expect(active).toContain('region: <S3_REGION>')
    expect(active).toContain('sync-interval: 1s')
    expect(active).toContain('snapshot-interval: 6h')
    expect(active).toContain('retention: 168h')
    expect(active).toContain('retention-check-interval: 1h')
    expect(active).toContain('validation-interval: 12h')
    expect(active).toContain('min-checkpoint-page-count: 1000')
    expect(active).toContain('max-checkpoint-page-count: 10000')
    expect(active).toContain('checkpoint-interval: 1m')
  })

  it('validates deploy/d2-realm-litestream.service safe shutdown ordering (Before=d2-realm.service, ZERO After=/PartOf=d2-realm.service) & sandboxing', () => {
    expect(existsSync(LITESTREAM_SERVICE)).toBe(true)
    const raw = readFileSync(LITESTREAM_SERVICE, 'utf8')
    const active = stripHashComments(raw)

    expect(active).toContain('[Unit]')
    expect(active).toContain('[Service]')
    expect(active).toContain('[Install]')

    // Audit C2: Litestream MUST start before and stop AFTER d2-realm.service so final shutdown
    // saves flush into SQLite WAL and replicate before Litestream exits!
    expect(active).toMatch(/^Before=d2-realm\.service\s*$/m)
    expect(active).toMatch(/^After=network-online\.target\s*$/m)
    expect(active).toMatch(/^Wants=network-online\.target\s*$/m)
    expect(active).not.toMatch(/^\s*After=.*\bd2-realm\.service\b/m)
    expect(active).not.toMatch(/^\s*PartOf=.*\bd2-realm\.service\b/m)
    expect(active).not.toMatch(/^\s*BindsTo=.*\bd2-realm\.service\b/m)

    // Lifecycle & restart durability
    expect(active).toMatch(/^Restart=always\s*$/m)
    expect(active).toMatch(/^RestartSec=5\s*$/m)
    expect(active).toMatch(/^KillSignal=SIGTERM\s*$/m)
    expect(active).toMatch(/^TimeoutStopSec=30\s*$/m)

    // Privilege drop & sandboxing
    expect(active).toMatch(/^User=d2realm\s*$/m)
    expect(active).toMatch(/^Group=d2realm\s*$/m)
    expect(active).toMatch(/^UMask=0077\s*$/m)
    expect(active).toMatch(/^EnvironmentFile=\/etc\/d2-realm\/litestream\.env\s*$/m)
    expect(active).toContain('ExecStart=/usr/local/bin/litestream replicate -config /etc/d2-realm/litestream.yml')
    expect(active).toContain('NoNewPrivileges=true')
    expect(active).toContain('PrivateTmp=true')
    expect(active).toContain('ProtectSystem=strict')
    expect(active).toContain('ProtectHome=true')
    expect(active).toContain('ProtectControlGroups=true')
    expect(active).toContain('ProtectKernelTunables=true')
    expect(active).toContain('ProtectKernelModules=true')
    expect(active).toContain('ReadWritePaths=/srv/d2-realm/data')
    expect(active).toMatch(/^CapabilityBoundingSet=\s*$/m)
    expect(active).toContain('RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX')
    expect(active).toContain('WantedBy=multi-user.target')
  })
})

// ─── 3. deploy/nginx-d2-realm-cluster.example.conf Audit ─────────────────────

describe('M4a-Deploy-3: Unified-Entry Nginx Cluster Template Audit', () => {
  it('enforces /admin 404 denial, /ws/game/gs-01 & gs-02 Upgrade routing, and zero :9090/:9443 public exposure', () => {
    expect(existsSync(NGINX_CLUSTER_CONF)).toBe(true)
    const raw = readFileSync(NGINX_CLUSTER_CONF, 'utf8')
    const active = stripHashComments(raw)

    expect(active).toContain('limit_conn_zone')
    expect(active).toContain('limit_conn ')
    expect(active).toContain('server_name <REALM_DOMAIN>;')
    expect(active).toContain('ssl_certificate <TLS_CERT_PATH>;')
    expect(active).toContain('ssl_certificate_key <TLS_KEY_PATH>;')
    expect(active).toContain('ssl_protocols TLSv1.2 TLSv1.3;')

    // Control Plane & Game Node upstreams
    expect(active).toContain('upstream d2_realm_control')
    expect(active).toContain('upstream d2_realm_gs_01')
    expect(active).toContain('upstream d2_realm_gs_02')

    // REST & Chat -> Control Plane
    expect(active).toMatch(/location\s+\/api\/v1\/\s*\{[^}]*proxy_pass\s+http:\/\/d2_realm_control;/s)
    expect(active).toMatch(
      /location\s+=\s+\/ws\/chat\s*\{[^}]*proxy_pass\s+http:\/\/d2_realm_control;[^}]*Upgrade[^}]*Connection[^}]*proxy_buffering\s+off;/s,
    )

    // Game Node WebSocket routes (/ws/game/gs-01 & /ws/game/gs-02) with Upgrade/Connection/unbuffered
    expect(active).toMatch(
      /location\s+=\s+\/ws\/game\/gs-01\s*\{[^}]*proxy_pass\s+http:\/\/d2_realm_gs_01;[^}]*Upgrade[^}]*Connection[^}]*proxy_buffering\s+off;/s,
    )
    expect(active).toMatch(
      /location\s+=\s+\/ws\/game\/gs-02\s*\{[^}]*proxy_pass\s+http:\/\/d2_realm_gs_02;[^}]*Upgrade[^}]*Connection[^}]*proxy_buffering\s+off;/s,
    )

    // Strict /admin 404 denial
    expect(active).toMatch(/location\s+\^~\s+\/admin\s*\{\s*return\s+404;\s*\}/s)

    // ZERO :9090 (Admin) or :9443 (Cluster RPC) exposure anywhere in active Nginx directives!
    expect(active).not.toMatch(/:9090\b/)
    expect(active).not.toMatch(/:9443\b/)
  })
})

// ─── 4. Cross-File Security, Secret, IP, Path & Hygiene Audit ────────────────

describe('M4a-Deploy-4: Cross-File Zero-Secret, Zero-Prod-IP, Zero-Host-Path & Runbook Hygiene Audit', () => {
  it('verifies all cluster deploy assets and runbooks contain zero secrets, private keys, prod/RFC1918 IPs, host home paths, or concrete domains', () => {
    for (let i = 0; i < CLUSTER_DEPLOY_FILES.length; i++) {
      const entry = CLUSTER_DEPLOY_FILES[i]!
      expect(existsSync(entry.path), `Missing ${entry.label}`).toBe(true)
      const content = readFileSync(entry.path, 'utf8')

      // 1. Zero embedded private keys
      expect(content, `${entry.label} embeds a private key`).not.toMatch(
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
      )

      // 2. Zero AWS access key IDs
      expect(content, `${entry.label} embeds an AWS access key ID`).not.toMatch(
        /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
      )

      // 3. Zero hardcoded secrets on env assignments or Bearer headers
      const secretEnvPatterns: readonly RegExp[] = [
        /REALM_CLUSTER_SECRET=([^\s"'#)`]+)/g,
        /LITESTREAM_SECRET_ACCESS_KEY=([^\s"'#)`]+)/g,
        /LITESTREAM_ACCESS_KEY_ID=([^\s"'#)`]+)/g,
        /REALM_ADMIN_TOKEN=([^\s"'#)`]+)/g,
      ]
      for (let p = 0; p < secretEnvPatterns.length; p++) {
        for (const match of content.matchAll(secretEnvPatterns[p]!)) {
          const val = match[1]!
          expect(
            isAllowedPlaceholderSecretValue(val),
            `${entry.label} embeds non-placeholder secret value "${val}"`,
          ).toBe(true)
        }
      }
      for (const match of content.matchAll(/Authorization:\s*Bearer\s+([^\s"'`]+)/gi)) {
        const val = match[1]!
        expect(
          val.startsWith('<') || val.startsWith('$'),
          `${entry.label} embeds non-placeholder Bearer token "${val}"`,
        ).toBe(true)
      }

      // 4. Zero hardcoded machine /home/ or /Users/ paths
      expect(content, `${entry.label} contains hardcoded /home/ path`).not.toMatch(
        /\/home\/[A-Za-z0-9._-]+/,
      )
      expect(content, `${entry.label} contains hardcoded /Users/ path`).not.toMatch(
        /\/Users\/[A-Za-z0-9._-]+/,
      )

      // 5. Zero prod, RFC 1918 (10.x, 172.16-31.x, 192.168.x), or CGNAT (100.64-127.x) IPv4 literals
      for (const match of content.matchAll(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g)) {
        const ip = match[1]!
        expect(
          isAllowedIpv4(ip, entry.allowUnspecifiedBindIpv4),
          `${entry.label} contains forbidden IPv4 literal ${ip}`,
        ).toBe(true)
      }

      // 6. Zero concrete non-example emails
      for (const match of content.matchAll(
        /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
      )) {
        const domain = match[2]!.toLowerCase()
        expect(
          domain === 'example.com' || domain.endsWith('.example.com'),
          `${entry.label} contains concrete email domain "${domain}"`,
        ).toBe(true)
      }

      // 7. Zero non-placeholder public URL hosts
      for (const match of content.matchAll(/\b(?:https?|wss?):\/\/([^\s/'":`);]+)/g)) {
        const host = match[1]!
        expect(
          isAllowedUrlHost(host),
          `${entry.label} contains non-placeholder URL host "${host}"`,
        ).toBe(true)
      }
    }
  })

  it('verifies deploy/README.md, cutover-runbook.md & rollback-plan.md document SQLite, Litestream DR & multi-node cluster operations', () => {
    const readme = readFileSync(DEPLOY_README, 'utf8')
    const cutover = readFileSync(CUTOVER_RUNBOOK, 'utf8')
    const rollback = readFileSync(ROLLBACK_PLAN, 'utf8')

    // deploy/README.md covers all new cluster/SQLite/Litestream assets
    expect(readme).toContain('migrate-file-to-sqlite.ts')
    expect(readme).toContain('restore-from-litestream.sh')
    expect(readme).toContain('litestream.example.yml')
    expect(readme).toContain('d2-realm-litestream.service')
    expect(readme).toContain('nginx-d2-realm-cluster.example.conf')
    expect(readme).toContain('REALM_CLUSTER_SECRET')
    expect(readme).toContain('/admin/api/nodes')

    // cutover-runbook.md covers SQLite migration, Litestream, Control Plane & Game Nodes
    expect(cutover).toContain('migrate-file-to-sqlite.ts')
    expect(cutover).toContain('restore-from-litestream.sh')
    expect(cutover).toContain('REALM_CLUSTER_SECRET')
    expect(cutover).toContain('"role": "control"')
    expect(cutover).toContain('"role": "game-node"')
    expect(cutover).toContain('/admin/api/nodes')

    // rollback-plan.md covers SQLite -> File reverse migration & Litestream PITR restore
    expect(rollback).toContain('migrate-file-to-sqlite.ts')
    expect(rollback).toContain('--reverse')
    expect(rollback).toContain('restore-from-litestream.sh')
  })
})

// ─── 6. Gate 2 Repair Regressions (Docs, Runbook & Schema Pin) ───────────────

/** Joins every `radius`-line window around a line matching `anchor` (empty string when none match). */
function windowsAround(text: string, anchor: RegExp, radius: number): string {
  const lines = text.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (anchor.test(lines[i]!)) {
      out.push(lines.slice(Math.max(0, i - radius), i + radius + 1).join('\n'))
    }
  }
  return out.join('\n')
}

/** Returns the body of the markdown section whose heading starts with `headingPrefix`. */
function markdownSection(text: string, headingPrefix: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.startsWith(headingPrefix))
  if (start < 0) return ''
  const level = /^#+/.exec(headingPrefix)?.[0].length ?? 1
  const headingRe = new RegExp(`^#{1,${String(level)}} `)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (headingRe.test(lines[i]!)) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

describe('M4a-Deploy-5: Gate 2 Repair Regressions (Cluster Docs, Runbook Entries & Schema Pin)', () => {
  it('D03/D04/R3-M1: the runbook Game Node example boots (allowInsecureNonLocalHttp) and states the cluster mTLS consequences', () => {
    const cutover = readFileSync(CUTOVER_RUNBOOK, 'utf8')

    // D03: the Game Node example sets the flag that lets `tls: false` bind off loopback, at the
    // config path used by deploy/d2-realm.service.
    const gameNode = windowsAround(cutover, /"role": "game-node"/, 3)
    expect(gameNode).toContain('"allowInsecureNonLocalHttp": true')
    expect(gameNode).toContain('/etc/d2-realm/config.json')

    // D04: a CA on the Control Plane means client certificates are enforced on every Game Node.
    const mtls = windowsAround(cutover, /cluster\.tls\.caPath|"caPath"/, 4)
    expect(mtls).toMatch(/mTLS|mutual TLS/i)
    expect(mtls).toMatch(/client cert/i)
    expect(mtls).toMatch(/clientTls/)

    // R3-M1: nodes without a client certificate are refused, and a plain HTTPS probe of the
    // cluster port fails once a CA is set.
    expect(mtls).toMatch(/refus|reject/i)
    const probe = windowsAround(cutover, /probe/i, 2)
    expect(probe).toMatch(/9443|cluster (?:RPC )?port/i)
    expect(probe).toMatch(/fail/i)
  })

  it('D06: the heartbeat/lease REALM_CLUSTER_* variables are documented in the runbook, and the README importer example hands the database to the service user', () => {
    const cutover = readFileSync(CUTOVER_RUNBOOK, 'utf8')
    const readme = readFileSync(DEPLOY_README, 'utf8')

    // The five heartbeat/lease variables are read by the entrypoint and must be documented next to
    // their flags, together with the three flags Gate 2 found missing from the runbook.
    const entrypoint = readFileSync(resolve(REALM_SERVER_DIR, 'index.ts'), 'utf8')
    for (const name of [
      'REALM_CLUSTER_HEARTBEAT_INTERVAL_MS',
      'REALM_CLUSTER_HEARTBEAT_TIMEOUT_MS',
      'REALM_CLUSTER_LEASE_TTL_MS',
      'REALM_CLUSTER_LEASE_RENEW_INTERVAL_MS',
      'REALM_CLUSTER_LEASE_SAFETY_MARGIN_MS',
    ]) {
      expect(entrypoint.includes(name), `${name} is no longer read by realm-server/index.ts`).toBe(true)
      expect(cutover.includes(name), `${name} is not documented in cutover-runbook.md`).toBe(true)
    }
    for (const flag of ['--sqlite-busy-timeout-ms', '--node-max-games', '--pending-save-dump-dir']) {
      expect(cutover.includes(flag), `${flag} is not documented in cutover-runbook.md`).toBe(true)
    }

    // The importer example runs under sudo, so it must not leave a root-owned 0600 database.
    const importerExample = windowsAround(readme, /pvpgn-importer\.ts/, 8)
    expect(importerExample).toContain('--storage=sqlite')
    expect(importerExample).toMatch(/chown\b[^\n]*\bd2realm\b/)
  })

  it('R3-I4/R3-I1/R3-M3: the runbook has the Control Plane restart entry, the path rule, and the --verify-only quiesced-database note', () => {
    const cutover = readFileSync(CUTOVER_RUNBOOK, 'utf8')

    // Control Plane crash/restart with live Game Nodes (SPEC §4.4.1).
    const restart = windowsAround(cutover, /Control Plane[^\n]*(?:crash|restart)/i, 12)
    expect(restart, 'no Control Plane crash/restart entry found').not.toBe('')
    expect(restart).toContain('4010')
    expect(restart).toMatch(/\blos[te]\b|\blosing\b|\bloss\b/i)
    expect(restart).toMatch(/last[^\n]{0,60}\bsave\b/i)
    expect(restart).toMatch(/SIGTERM|graceful/i)

    // Path rule: directories may be symlinks, the database file and its sidecars may not.
    const pathRule = windowsAround(cutover, /symlink/i, 1)
    expect(pathRule).toMatch(/-wal/)
    expect(pathRule).toMatch(/-shm/)
    expect(pathRule).toMatch(/director/i)

    // --verify-only is for a stopped or freshly restored database.
    const verifyOnly = windowsAround(cutover, /--verify-only/, 6)
    expect(verifyOnly).toMatch(/stopped|quiesced|freshly restored|not (?:a )?live/i)
  })

  it('R3-I3: migration-rehearsal.md §3.1 documents the SQLite importer flags and exit 2 on unknown flags', () => {
    const section = markdownSection(readFileSync(MIGRATION_REHEARSAL, 'utf8'), '### 3.1')
    expect(section, 'migration-rehearsal.md has no §3.1').not.toBe('')
    expect(section).toContain('--storage')
    expect(section).toContain('--sqlite-path')
    // `--out` is optional with `--storage=sqlite --sqlite-path`, and `=` forms are accepted.
    expect(section).toMatch(/--storage=sqlite/)
    expect(section).toMatch(/optional/i)
    // Exit code 2 covers unknown flags and missing values.
    const exit2 = section
      .split('\n')
      .filter((line) => /`2`/.test(line))
      .join('\n')
    expect(exit2).toMatch(/unknown/i)
    expect(exit2).toMatch(/missing/i)
  })

  it('R3-M3: restore-from-litestream.sh accepts exactly the schema version that the migrations produce', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'pin.sqlite')
    const storage = new SqliteRealmStorage({ sqlitePath: dbPath })
    try {
      await storage.init('boot-schema-pin')
    } finally {
      storage.close()
    }

    const setUserVersion = (version: number): void => {
      const db = openNodeSqliteDatabase(dbPath)
      try {
        db.exec(`PRAGMA user_version = ${String(version)}`)
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } finally {
        db.close()
      }
    }

    // A database created by the current migrations must verify, and report that version.
    const ok = await execCmd(RESTORE_SCRIPT, ['--verify-only', '--output', dbPath])
    expect(ok.code, ok.stderr).toBe(0)
    expect((JSON.parse(ok.stdout) as { schemaVersion?: unknown }).schemaVersion).toBe(
      CURRENT_SQLITE_SCHEMA_VERSION,
    )

    // One above and one below are both refused (the pin is an equality, not a lower bound).
    for (const version of [CURRENT_SQLITE_SCHEMA_VERSION + 1, CURRENT_SQLITE_SCHEMA_VERSION - 1]) {
      setUserVersion(version)
      const res = await execCmd(RESTORE_SCRIPT, ['--verify-only', '--output', dbPath])
      expect(res.code, `user_version=${String(version)} was accepted: ${res.stdout}`).not.toBe(0)
      expect(res.stderr).toMatch(/user_version/)
    }
  })

  it('R3F-I9: rollback-plan.md Scenario D pre-rollback backup runs inside sudo bash without unprivileged command substitution', () => {
    const scenarioD = markdownSection(readFileSync(ROLLBACK_PLAN, 'utf8'), '## 8. Scenario D')
    expect(scenarioD, 'rollback-plan.md has no Scenario D section').not.toBe('')
    expect(scenarioD).toContain('sudo bash -eu -o pipefail -c')
    expect(scenarioD).not.toContain('$(cd /srv/d2-realm/data')
    expect(scenarioD.indexOf('tar -czf')).toBeGreaterThan(
      scenarioD.indexOf('sudo bash -eu -o pipefail -c'),
    )
  })

  it('R3F-M16: cutover-runbook.md §3.5 documents the SQLite env aliases, cluster insecure-RPC alias flag, and lease inequality', () => {
    const section = markdownSection(readFileSync(CUTOVER_RUNBOOK, 'utf8'), '### 3.5')
    expect(section, 'cutover-runbook.md has no §3.5').not.toBe('')
    expect(section).toContain('REALM_SQLITE_PATH')
    expect(section).toContain('REALM_SQLITE_WAL_AUTOCHECKPOINT')
    expect(section).toContain('--cluster-allow-insecure-non-local-rpc')
    expect(section).toContain('leaseRenewIntervalMs + leaseSafetyMarginMs < leaseTtlMs')
  })
})
