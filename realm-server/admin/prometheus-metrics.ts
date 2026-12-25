/**
 * Pure Prometheus Text Exposition Format v0.0.4 serializer for closed-realm telemetry
 * (`realm-server/admin/prometheus-metrics.ts`).
 *
 * Guarantees:
 * - Valid Prometheus v0.0.4 syntax (`# HELP` + `# TYPE` emitted once per metric family,
 *   RFC-compliant metric/label identifiers, escaped help/label values, trailing `\n`).
 * - Strictly finite, non-negative values (never emits `NaN`, `Inf`, `-Inf`, `-0`, or `< 0`).
 * - Strictly cumulative, monotonically non-decreasing histogram buckets with
 *   `bucket[+Inf] === _count >= bucket[0.04] >= ... >= bucket[0.001] >= 0`.
 * - Zero secrets, tokens, or player/account PII in metric names or labels.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import type { RealmServerStatusSnapshot } from '../server.ts'
import { TICK_HISTOGRAM_BOUNDS_MS } from '../worker-protocol.ts'

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8'

export interface PrometheusExtraMetrics {
  readonly savesSucceededTotal?: number | undefined
  readonly saveRetriesTotal?: number | undefined
  readonly savePersistentFailuresTotal?: number | undefined
}

const WORKER_STATES = ['starting', 'ready', 'crashed', 'stopping', 'stopped'] as const
const CLUSTER_NODE_STATES = ['online', 'draining', 'offline'] as const

type WorkerStateKey = (typeof WORKER_STATES)[number]
type ClusterNodeStateKey = (typeof CLUSTER_NODE_STATES)[number]

function escapeHelpText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')
}

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}

function nonNegFinite(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0
  }
  return value
}

function nonNegInt(value: number): number {
  return Math.floor(nonNegFinite(value))
}

function pushMetricHeader(
  lines: string[],
  name: string,
  help: string,
  type: 'gauge' | 'counter' | 'histogram',
): void {
  lines.push(`# HELP ${name} ${escapeHelpText(help)}`)
  lines.push(`# TYPE ${name} ${type}`)
}

function pushScalarGauge(lines: string[], name: string, help: string, value: number): void {
  pushMetricHeader(lines, name, help, 'gauge')
  lines.push(`${name} ${value}`)
}

function pushScalarCounter(lines: string[], name: string, help: string, value: number): void {
  pushMetricHeader(lines, name, help, 'counter')
  lines.push(`${name} ${value}`)
}

/** Formats a `RealmServerStatusSnapshot` and optional save counters into Prometheus v0.0.4 text. */
export function formatPrometheusMetrics(
  status: RealmServerStatusSnapshot,
  extra?: PrometheusExtraMetrics,
): string {
  const lines: string[] = []

  // ── Daemon Health & Metadata ────────────────────────────────────────────
  pushScalarGauge(
    lines,
    'd2_realm_up',
    'Whether the closed-realm server is up and accepting traffic (1=ok, 0=shutting_down).',
    status.status === 'ok' ? 1 : 0,
  )

  pushMetricHeader(
    lines,
    'd2_realm_info',
    'Static version and worker mode metadata for the closed-realm server.',
    'gauge',
  )
  lines.push(
    `d2_realm_info{version="${escapeLabelValue(String(status.version))}",worker_mode="${escapeLabelValue(String(status.workerMode))}"} 1`,
  )

  pushScalarGauge(
    lines,
    'd2_realm_uptime_seconds',
    'Seconds elapsed since the realm server started.',
    nonNegFinite(status.uptimeSec),
  )

  pushScalarGauge(
    lines,
    'd2_realm_drlg_loaded',
    'Whether the full 5-Act shared DRLG bundle is loaded (1=yes, 0=no).',
    status.hasFullDrlg ? 1 : 0,
  )

  pushScalarGauge(
    lines,
    'd2_realm_shared_drlg_bytes',
    'Size in bytes of the shared SharedArrayBuffer DRLG bundle.',
    nonNegInt(status.sharedDrlgBytes),
  )

  // ── Gameplay & Connection Gauges ────────────────────────────────────────
  pushScalarGauge(
    lines,
    'd2_realm_active_games',
    'Current number of active game rooms.',
    nonNegInt(status.activeGames),
  )

  pushScalarGauge(
    lines,
    'd2_realm_online_players',
    'Current number of players entered into active game rooms.',
    nonNegInt(status.onlinePlayers),
  )

  pushScalarGauge(
    lines,
    'd2_realm_attached_game_clients',
    'Current number of attached /ws/game client connections.',
    nonNegInt(status.attachedGameClients),
  )

  pushScalarGauge(
    lines,
    'd2_realm_pending_join_tickets',
    'Current number of pending unconsumed game join tickets.',
    nonNegInt(status.pendingJoinTickets),
  )

  pushScalarGauge(
    lines,
    'd2_realm_online_chat_users',
    'Current number of authenticated users connected to /ws/chat.',
    nonNegInt(status.onlineChatUsers),
  )

  const totalConns = nonNegInt(status.connections.total)
  const chatWsConns = nonNegInt(status.connections.chatWs)
  const gameWsConns = nonNegInt(status.connections.gameWs)
  const httpConns = Math.max(0, totalConns - chatWsConns - gameWsConns)

  pushScalarGauge(
    lines,
    'd2_realm_connections_active',
    'Total active TCP/HTTP/WebSocket connections tracked by the realm server.',
    totalConns,
  )

  pushMetricHeader(
    lines,
    'd2_realm_connections',
    'Active connections broken down by transport type.',
    'gauge',
  )
  lines.push(`d2_realm_connections{type="http"} ${httpConns}`)
  lines.push(`d2_realm_connections{type="chat_ws"} ${chatWsConns}`)
  lines.push(`d2_realm_connections{type="game_ws"} ${gameWsConns}`)

  // ── Worker Pool & Supervision ───────────────────────────────────────────
  const workerStateCounts: Record<WorkerStateKey, number> = {
    starting: 0,
    ready: 0,
    crashed: 0,
    stopping: 0,
    stopped: 0,
  }
  for (const w of status.workers) {
    if (Object.hasOwn(workerStateCounts, w.state)) {
      workerStateCounts[w.state]++
    }
  }
  pushMetricHeader(
    lines,
    'd2_realm_workers',
    'Current number of game shard workers by lifecycle state.',
    'gauge',
  )
  for (const state of WORKER_STATES) {
    lines.push(`d2_realm_workers{state="${state}"} ${workerStateCounts[state]}`)
  }

  pushScalarCounter(
    lines,
    'd2_realm_worker_crashes_total',
    'Total number of unexpected game shard worker exits.',
    nonNegInt(status.workerCrashCount),
  )

  pushScalarCounter(
    lines,
    'd2_realm_worker_respawns_total',
    'Total number of replacement game shard workers spawned after crashes.',
    nonNegInt(status.workerRespawnCount),
  )

  // ── 25 FPS Tick Latency Histogram & Overruns ────────────────────────────
  const hist = status.tickHistogram
  let cumulative = 0
  const finiteBuckets: Array<{ readonly le: string; readonly count: number }> = []
  for (let i = 0; i < TICK_HISTOGRAM_BOUNDS_MS.length; i++) {
    cumulative += nonNegInt(hist.counts[i] ?? 0)
    finiteBuckets.push({
      le: String(TICK_HISTOGRAM_BOUNDS_MS[i]! / 1000),
      count: cumulative,
    })
  }
  let cumulativeAllBuckets = cumulative
  for (let i = TICK_HISTOGRAM_BOUNDS_MS.length; i < hist.counts.length; i++) {
    cumulativeAllBuckets += nonNegInt(hist.counts[i] ?? 0)
  }
  const totalCount = Math.max(cumulativeAllBuckets, nonNegInt(hist.tickCount))

  const rawTotalMs =
    hist.totalDurationMs !== undefined &&
    Number.isFinite(hist.totalDurationMs) &&
    hist.totalDurationMs >= 0
      ? hist.totalDurationMs
      : Number.isFinite(hist.avgMs) &&
          hist.avgMs >= 0 &&
          Number.isFinite(hist.tickCount) &&
          hist.tickCount >= 0
        ? hist.avgMs * hist.tickCount
        : 0
  const sumSeconds = nonNegFinite(rawTotalMs / 1000)

  pushMetricHeader(
    lines,
    'd2_realm_tick_duration_seconds',
    'Observed 25 FPS game worker tick duration in seconds.',
    'histogram',
  )
  for (const bucket of finiteBuckets) {
    lines.push(`d2_realm_tick_duration_seconds_bucket{le="${bucket.le}"} ${bucket.count}`)
  }
  lines.push(`d2_realm_tick_duration_seconds_bucket{le="+Inf"} ${totalCount}`)
  lines.push(`d2_realm_tick_duration_seconds_sum ${sumSeconds}`)
  lines.push(`d2_realm_tick_duration_seconds_count ${totalCount}`)

  pushScalarGauge(
    lines,
    'd2_realm_tick_duration_max_seconds',
    'Maximum observed 25 FPS tick duration in seconds.',
    nonNegFinite(nonNegFinite(hist.maxMs) / 1000),
  )

  pushScalarCounter(
    lines,
    'd2_realm_tick_overruns_total',
    'Total number of ticks exceeding the configured tick interval budget.',
    nonNegInt(status.totalOverrunCount),
  )

  // ── Character Save Persistence ──────────────────────────────────────────
  pushScalarCounter(
    lines,
    'd2_realm_save_errors_total',
    'Total storage and character save validation errors observed.',
    nonNegInt(status.storageErrorCount),
  )

  pushScalarGauge(
    lines,
    'd2_realm_saves_in_flight',
    'Current number of in-flight character save writes.',
    nonNegInt(status.inFlightSaves),
  )

  if (extra?.savesSucceededTotal !== undefined) {
    pushScalarCounter(
      lines,
      'd2_realm_saves_succeeded_total',
      'Total number of character saves successfully persisted.',
      nonNegInt(extra.savesSucceededTotal),
    )
  }

  if (extra?.saveRetriesTotal !== undefined) {
    pushScalarCounter(
      lines,
      'd2_realm_save_retries_total',
      'Total number of character save retry attempts scheduled.',
      nonNegInt(extra.saveRetriesTotal),
    )
  }

  if (extra?.savePersistentFailuresTotal !== undefined) {
    pushScalarCounter(
      lines,
      'd2_realm_save_persistent_failures_total',
      'Total number of character saves that failed permanently or exhausted retries.',
      nonNegInt(extra.savePersistentFailuresTotal),
    )
  }

  // ── Cluster Node Gauges (Control Plane / Multi-Node Only, Audit I8) ─────
  const clusterNodes = status.nodes
  const emitClusterMetrics = status.role === 'control'
  if (emitClusterMetrics) {
    const nodesList = clusterNodes ?? []
    const nodeStateCounts: Record<ClusterNodeStateKey, number> = {
      online: 0,
      draining: 0,
      offline: 0,
    }
    for (const node of nodesList) {
      if (Object.hasOwn(nodeStateCounts, node.state)) {
        nodeStateCounts[node.state]++
      }
    }
    pushMetricHeader(
      lines,
      'd2_realm_cluster_nodes',
      'Current number of cluster game nodes by lifecycle state.',
      'gauge',
    )
    for (const state of CLUSTER_NODE_STATES) {
      lines.push(`d2_realm_cluster_nodes{state="${state}"} ${nodeStateCounts[state]}`)
    }

    if (nodesList.length > 0) {
      pushMetricHeader(
        lines,
        'd2_realm_cluster_node_active_games',
        'Current number of active game rooms hosted on each cluster game node.',
        'gauge',
      )
      for (const node of nodesList) {
        const labels = `node_id="${escapeLabelValue(node.nodeId)}",region="${escapeLabelValue(node.region)}"`
        lines.push(`d2_realm_cluster_node_active_games{${labels}} ${nonNegInt(node.activeGames)}`)
      }

      pushMetricHeader(
        lines,
        'd2_realm_cluster_node_active_clients',
        'Current number of active game clients connected to each cluster game node.',
        'gauge',
      )
      for (const node of nodesList) {
        const labels = `node_id="${escapeLabelValue(node.nodeId)}",region="${escapeLabelValue(node.region)}"`
        lines.push(
          `d2_realm_cluster_node_active_clients{${labels}} ${nonNegInt(node.activeClients)}`,
        )
      }

      pushMetricHeader(
        lines,
        'd2_realm_cluster_node_tick_p99_seconds',
        '99th percentile 25 FPS tick duration in seconds on each cluster game node.',
        'gauge',
      )
      for (const node of nodesList) {
        const labels = `node_id="${escapeLabelValue(node.nodeId)}",region="${escapeLabelValue(node.region)}"`
        lines.push(
          `d2_realm_cluster_node_tick_p99_seconds{${labels}} ${nonNegFinite(nonNegFinite(node.tickP99Ms) / 1000)}`,
        )
      }

      pushMetricHeader(
        lines,
        'd2_realm_cluster_node_rss_bytes',
        'Resident memory size in bytes on each cluster game node.',
        'gauge',
      )
      for (const node of nodesList) {
        const labels = `node_id="${escapeLabelValue(node.nodeId)}",region="${escapeLabelValue(node.region)}"`
        lines.push(`d2_realm_cluster_node_rss_bytes{${labels}} ${nonNegInt(node.rssBytes)}`)
      }
    }
  }

  // ── Process & Node.js Memory Gauges ─────────────────────────────────────
  pushScalarGauge(
    lines,
    'process_resident_memory_bytes',
    'Resident memory size in bytes.',
    nonNegInt(status.memoryUsage.rss),
  )

  pushScalarGauge(
    lines,
    'nodejs_heap_size_total_bytes',
    'Total V8 heap size allocated in bytes.',
    nonNegInt(status.memoryUsage.heapTotal),
  )

  pushScalarGauge(
    lines,
    'nodejs_heap_size_used_bytes',
    'V8 heap size currently used in bytes.',
    nonNegInt(status.memoryUsage.heapUsed),
  )

  pushScalarGauge(
    lines,
    'nodejs_external_memory_bytes',
    'Memory usage of C++ objects bound to V8 JavaScript objects in bytes.',
    nonNegInt(status.memoryUsage.external),
  )

  return `${lines.join('\n')}\n`
}
