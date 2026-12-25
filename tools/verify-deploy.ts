// verify-deploy.ts — 线上部署自检（不需要浏览器）
//
// 检查 https://www.laiseek.xyz/diablo2/ 这一套入口是否真的可用：页面、资源包索引、
// 图集分页、以及按 HTTP range 读 .mpq 的 206；同时确认旧入口 /acts* 已经下线（410）。
// 可选追加闭服 Realm 探活（--check-realm / --realm-only / --realm-url）：
//   1. GET /api/v1/health
//   2. WS  /ws/chat 首帧鉴权协议握手探活（无需凭据）
//   3. WS  /ws/game 28B 二进制 HELLO 协议握手探活（无需凭据）
//
//   npx tsx tools/verify-deploy.ts
//   npx tsx tools/verify-deploy.ts --host=https://www.laiseek.xyz --check-realm
//   npx tsx tools/verify-deploy.ts --realm-only --realm-url=http://127.0.0.1:8443
//
// 退出码 0 全部通过，1 断言失败，2 参数错误。

import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket, type RawData } from 'ws'
import {
  RealmGameFrameType,
  decodeRealmGameFrame,
  encodeRealmGameFrame,
  realmSessionIdsEqual,
} from '../src/netproto/index.ts'

/** 默认公网入口，可用 `--host` 覆盖。 */
const DEFAULT_HOST = 'https://www.laiseek.xyz'
const DEFAULT_TIMEOUT_MS = 10_000
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 300_000

/** 单条部署探活断言的结果。 */
export interface DeployCheckResult {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
}

/** 解析后的 CLI 参数。 */
export interface VerifyDeployCliOptions {
  readonly host: string
  readonly checkRealm: boolean
  readonly realmOnly: boolean
  readonly realmUrl: string
  readonly timeoutMs: number
  readonly help: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
  }
  return new Uint8Array(data.slice(0))
}

function rawDataToUtf8(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function normalizeHttpBaseUrl(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new RangeError(`Invalid ${label}: URL must be non-empty`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new RangeError(`Invalid ${label}: "${raw}" is not a valid URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError(
      `Invalid ${label} protocol "${parsed.protocol}" (expected http: or https:)`,
    )
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new RangeError(`Invalid ${label}: embedded URL credentials are forbidden`)
  }
  const basePath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${basePath}`
}

function parseTimeoutMs(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(
      `Invalid --timeout-ms "${raw}": expected integer in [${MIN_TIMEOUT_MS}, ${MAX_TIMEOUT_MS}]`,
    )
  }
  const value = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
    throw new RangeError(
      `Invalid --timeout-ms "${raw}": expected integer in [${MIN_TIMEOUT_MS}, ${MAX_TIMEOUT_MS}]`,
    )
  }
  return value
}

function resolveProbeTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 1) {
    return DEFAULT_TIMEOUT_MS
  }
  return Math.trunc(timeoutMs)
}

/**
 * 解析 `verify-deploy.ts` CLI 参数；支持 `--flag=val` 与 `--flag val`，拒绝未知参数与非法值。
 */
export function parseVerifyDeployArgs(argv: readonly string[]): VerifyDeployCliOptions {
  let rawHost: string | undefined
  let rawRealmUrl: string | undefined
  let checkRealm = false
  let realmOnly = false
  let timeoutMs = DEFAULT_TIMEOUT_MS
  let help = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--check-realm') {
      checkRealm = true
      continue
    }
    if (arg === '--realm-only') {
      realmOnly = true
      checkRealm = true
      continue
    }
    if (arg.startsWith('--host=')) {
      const value = arg.slice('--host='.length)
      if (value.trim().length === 0) {
        throw new RangeError('Missing value for --host')
      }
      rawHost = value
      continue
    }
    if (arg === '--host') {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--') || next.trim().length === 0) {
        throw new RangeError('Missing value for --host')
      }
      rawHost = next
      i += 1
      continue
    }
    if (arg.startsWith('--realm-url=')) {
      const value = arg.slice('--realm-url='.length)
      if (value.trim().length === 0) {
        throw new RangeError('Missing value for --realm-url')
      }
      rawRealmUrl = value
      checkRealm = true
      continue
    }
    if (arg === '--realm-url') {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--') || next.trim().length === 0) {
        throw new RangeError('Missing value for --realm-url')
      }
      rawRealmUrl = next
      checkRealm = true
      i += 1
      continue
    }
    if (arg.startsWith('--timeout-ms=')) {
      timeoutMs = parseTimeoutMs(arg.slice('--timeout-ms='.length))
      continue
    }
    if (arg === '--timeout-ms') {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new RangeError('Missing value for --timeout-ms')
      }
      timeoutMs = parseTimeoutMs(next)
      i += 1
      continue
    }
    if (arg.startsWith('-')) {
      throw new RangeError(`Unknown CLI flag "${arg}"`)
    }
    throw new RangeError(`Unexpected positional argument "${arg}"`)
  }

  const host = normalizeHttpBaseUrl(rawHost ?? DEFAULT_HOST, '--host')
  const realmUrl =
    rawRealmUrl !== undefined ? normalizeHttpBaseUrl(rawRealmUrl, '--realm-url') : host

  return {
    host,
    checkRealm,
    realmOnly,
    realmUrl,
    timeoutMs,
    help,
  }
}

/**
 * 将 `http(s)://` Realm 入口 URL 转换为对应的 `ws(s)://.../ws/{chat|game}` 地址，
 * 保留非根路径前缀，剥离 query/hash，拒绝内嵌凭据或非 HTTP(S) 协议。
 */
export function toRealmWebSocketUrl(
  realmBaseUrl: string,
  wsPath: '/ws/chat' | '/ws/game',
): string {
  const trimmed = realmBaseUrl.trim()
  if (trimmed.length === 0) {
    throw new RangeError('Invalid realm base URL: must be non-empty')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new RangeError(`Invalid realm base URL: "${realmBaseUrl}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError(
      `Invalid realm base URL protocol "${parsed.protocol}" (expected http: or https:)`,
    )
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new RangeError('Realm base URL must not contain embedded credentials')
  }
  parsed.search = ''
  parsed.hash = ''
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  const basePath = parsed.pathname.replace(/\/+$/, '')
  return `${wsProtocol}//${parsed.host}${basePath}${wsPath}`
}

/**
 * 探活 `GET /api/v1/health`：仅在 HTTP 200 且返回 `{ ok: true, status: "ok", version: "<non-empty>" }` 时通过。
 */
export async function probeRealmHealth(
  realmBaseUrl: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<DeployCheckResult> {
  const name = 'realm /api/v1/health'
  const effectiveTimeout = resolveProbeTimeoutMs(timeoutMs)
  let baseUrl: string
  try {
    baseUrl = normalizeHttpBaseUrl(realmBaseUrl, 'realmBaseUrl')
  } catch (err) {
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    }
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/health`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(effectiveTimeout),
    })
    const text = await response.text()
    if (response.status !== 200) {
      return { name, ok: false, detail: `HTTP ${String(response.status)}` }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      return {
        name,
        ok: false,
        detail: `HTTP 200 malformed JSON (${err instanceof Error ? err.message : String(err)})`,
      }
    }
    if (
      !isPlainObject(parsed) ||
      parsed.ok !== true ||
      parsed.status !== 'ok' ||
      typeof parsed.version !== 'string' ||
      parsed.version.trim().length === 0
    ) {
      return {
        name,
        ok: false,
        detail: `HTTP 200 unexpected health payload: ${text.slice(0, 120)}`,
      }
    }
    return {
      name,
      ok: true,
      detail: `HTTP 200 ok (version=${parsed.version})`,
    }
  } catch (err) {
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 探活 `/ws/chat` 协议握手（无需凭据）：
 * 发送空 token 的首帧 auth，验证服务端升级 101、返回文本 JSON `{ type: "error", code: "UNAUTHENTICATED" }`
 * 并以 WS 关闭码 `4001` 结束。
 */
export async function probeRealmChatWs(
  realmBaseUrl: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<DeployCheckResult> {
  const name = 'realm /ws/chat handshake'
  const effectiveTimeout = resolveProbeTimeoutMs(timeoutMs)
  let wsUrl: string
  try {
    wsUrl = toRealmWebSocketUrl(realmBaseUrl, '/ws/chat')
  } catch (err) {
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    }
  }

  return await new Promise<DeployCheckResult>((resolveResult) => {
    let settled = false
    let opened = false
    let sawExpectedAuthReject = false
    const ws = new WebSocket(wsUrl, { handshakeTimeout: effectiveTimeout })

    const finish = (ok: boolean, detail: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (ws.readyState !== WebSocket.CLOSED) {
        try {
          ws.terminate()
        } catch {
          // ignore teardown errors
        }
      }
      resolveResult({ name, ok, detail })
    }

    const timer = setTimeout(() => {
      finish(false, `timeout after ${String(effectiveTimeout)}ms`)
    }, effectiveTimeout)

    ws.on('error', (err: Error) => {
      finish(false, `WS error: ${err.message}`)
    })

    ws.on('unexpected-response', (_req, res: IncomingMessage) => {
      const status = res.statusCode ?? 0
      res.resume()
      res.destroy()
      finish(false, `HTTP ${String(status)} (WS upgrade rejected)`)
    })

    ws.on('open', () => {
      if (settled) return
      opened = true
      try {
        ws.send(JSON.stringify({ type: 'auth', token: '' }))
      } catch (err) {
        finish(false, `WS send failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    })

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (settled) return
      if (sawExpectedAuthReject) {
        finish(false, 'unexpected extra frame on /ws/chat after UNAUTHENTICATED')
        return
      }
      if (isBinary) {
        finish(false, 'unexpected binary frame on /ws/chat')
        return
      }
      const text = rawDataToUtf8(data)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        finish(false, 'malformed JSON frame on /ws/chat')
        return
      }
      if (
        !isPlainObject(parsed) ||
        parsed.type !== 'error' ||
        parsed.code !== 'UNAUTHENTICATED'
      ) {
        finish(false, `unexpected /ws/chat frame: ${text.slice(0, 120)}`)
        return
      }
      sawExpectedAuthReject = true
    })

    ws.on('close', (code: number) => {
      if (!opened) {
        finish(false, `WS closed before open (code=${String(code)})`)
        return
      }
      if (!sawExpectedAuthReject) {
        finish(false, `WS closed without UNAUTHENTICATED frame (code=${String(code)})`)
        return
      }
      if (code !== 4001) {
        finish(false, `expected WS close 4001, got ${String(code)}`)
        return
      }
      finish(true, 'HTTP 101 + UNAUTHENTICATED JSON + close 4001')
    })
  })
}

/**
 * 探活 `/ws/game` 二进制帧握手（无需凭据）：
 * 发送 28 字节二进制 `HELLO`（空 `sessionToken` + 随机非零 16B `sessionId`），验证服务端升级 101、
 * 回传同 `sessionId` 的二进制 `HELLO` S2C `{ ok: false, code: "UNAUTHENTICATED" }` 并以 `4001` 关闭。
 */
export async function probeRealmGameWs(
  realmBaseUrl: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<DeployCheckResult> {
  const name = 'realm /ws/game handshake'
  const effectiveTimeout = resolveProbeTimeoutMs(timeoutMs)
  let wsUrl: string
  try {
    wsUrl = toRealmWebSocketUrl(realmBaseUrl, '/ws/game')
  } catch (err) {
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    }
  }

  const probeSessionId = new Uint8Array(randomBytes(16))
  if (probeSessionId.every((byte) => byte === 0)) {
    probeSessionId[0] = 1
  }

  return await new Promise<DeployCheckResult>((resolveResult) => {
    let settled = false
    let opened = false
    let sawExpectedHelloReject = false
    const ws = new WebSocket(wsUrl, { handshakeTimeout: effectiveTimeout })

    const finish = (ok: boolean, detail: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (ws.readyState !== WebSocket.CLOSED) {
        try {
          ws.terminate()
        } catch {
          // ignore teardown errors
        }
      }
      resolveResult({ name, ok, detail })
    }

    const timer = setTimeout(() => {
      finish(false, `timeout after ${String(effectiveTimeout)}ms`)
    }, effectiveTimeout)

    ws.on('error', (err: Error) => {
      finish(false, `WS error: ${err.message}`)
    })

    ws.on('unexpected-response', (_req, res: IncomingMessage) => {
      const status = res.statusCode ?? 0
      res.resume()
      res.destroy()
      finish(false, `HTTP ${String(status)} (WS upgrade rejected)`)
    })

    ws.on('open', () => {
      if (settled) return
      opened = true
      try {
        const frame = encodeRealmGameFrame({
          frameType: RealmGameFrameType.HELLO,
          flags: 0,
          seq: 0,
          ackSeq: 0,
          sessionId: probeSessionId,
          payload: Buffer.from(JSON.stringify({ sessionToken: '' }), 'utf8'),
        })
        ws.send(frame, { binary: true })
      } catch (err) {
        finish(false, `WS send failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    })

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (settled) return
      if (sawExpectedHelloReject) {
        finish(false, 'unexpected extra frame on /ws/game after HELLO UNAUTHENTICATED')
        return
      }
      if (!isBinary) {
        finish(false, 'unexpected text frame on /ws/game (expected binary HELLO)')
        return
      }
      const raw = rawDataToUint8Array(data)
      let decoded: ReturnType<typeof decodeRealmGameFrame>
      try {
        decoded = decodeRealmGameFrame(raw)
      } catch (err) {
        finish(
          false,
          `malformed binary frame on /ws/game: ${err instanceof Error ? err.message : String(err)}`,
        )
        return
      }
      if (decoded.frameType !== RealmGameFrameType.HELLO) {
        finish(
          false,
          `unexpected /ws/game frameType 0x${decoded.frameType.toString(16).padStart(2, '0')}`,
        )
        return
      }
      if (!realmSessionIdsEqual(decoded.sessionId, probeSessionId)) {
        finish(false, 'HELLO S2C sessionId mismatch')
        return
      }
      const payloadText = Buffer.from(
        decoded.payload.buffer,
        decoded.payload.byteOffset,
        decoded.payload.byteLength,
      ).toString('utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(payloadText)
      } catch {
        finish(false, 'malformed JSON in HELLO S2C payload')
        return
      }
      if (!isPlainObject(parsed) || parsed.ok !== false || parsed.code !== 'UNAUTHENTICATED') {
        finish(false, `unexpected HELLO S2C payload: ${payloadText.slice(0, 120)}`)
        return
      }
      sawExpectedHelloReject = true
    })

    ws.on('close', (code: number) => {
      if (!opened) {
        finish(false, `WS closed before open (code=${String(code)})`)
        return
      }
      if (!sawExpectedHelloReject) {
        finish(false, `WS closed without HELLO UNAUTHENTICATED frame (code=${String(code)})`)
        return
      }
      if (code !== 4001) {
        finish(false, `expected WS close 4001, got ${String(code)}`)
        return
      }
      finish(true, 'HTTP 101 + binary HELLO UNAUTHENTICATED + close 4001')
    })
  })
}

/**
 * 依次运行全部 3 项 Realm 探活（`/api/v1/health`、`/ws/chat`、`/ws/game`）。
 */
export async function runRealmProbes(
  realmBaseUrl: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<readonly DeployCheckResult[]> {
  const health = await probeRealmHealth(realmBaseUrl, timeoutMs)
  const chat = await probeRealmChatWs(realmBaseUrl, timeoutMs)
  const game = await probeRealmGameWs(realmBaseUrl, timeoutMs)
  return [health, chat, game]
}

function formatUsage(): string {
  return [
    'Usage: npx tsx tools/verify-deploy.ts [OPTIONS]',
    '',
    'Options:',
    `  --host <url>           Target site URL (default: ${DEFAULT_HOST})`,
    '  --check-realm          Also run Realm health & WebSocket handshake probes',
    '  --realm-only           Run ONLY Realm probes (skip static /diablo2/ & /acts* checks)',
    '  --realm-url <url>      Override Realm base URL (implies --check-realm; default: --host)',
    `  --timeout-ms <int>     Per-probe timeout in ms (default: ${String(DEFAULT_TIMEOUT_MS)}, range: ${String(MIN_TIMEOUT_MS)}..${String(MAX_TIMEOUT_MS)})`,
    '  -h, --help             Show this help message and exit 0',
  ].join('\n')
}

/**
 * 取一个 URL，返回状态码、头与正文；网络错误与超时也算作结果，不抛出。
 */
async function probeStatic(
  host: string,
  path: string,
  timeoutMs: number,
  init?: RequestInit,
): Promise<{ status: number; headers: Headers; text: string }> {
  try {
    const response = await fetch(`${host}${path}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      ...init,
    })
    const text = init?.method === 'HEAD' ? '' : await response.text()
    return { status: response.status, headers: response.headers, text }
  } catch (err) {
    return { status: 0, headers: new Headers(), text: (err as Error).message }
  }
}

/**
 * 线上自检主流程。
 */
async function main(): Promise<void> {
  let options: VerifyDeployCliOptions
  try {
    options = parseVerifyDeployArgs(process.argv.slice(2))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Error: ${message}\n\n${formatUsage()}\n`)
    process.exitCode = 2
    return
  }

  if (options.help) {
    process.stdout.write(`${formatUsage()}\n`)
    return
  }

  const checks: DeployCheckResult[] = []
  const recordCheck = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} — ${detail}`)
  }

  if (!options.realmOnly) {
    console.log(`host: ${options.host}\n`)

    // 页面：入口要 200，且引用的资源都带 /diablo2/ 前缀（base 配错会立刻在这里暴露）
    const page = await probeStatic(options.host, '/diablo2/', options.timeoutMs)
    recordCheck('/diablo2/ 200', page.status === 200, `HTTP ${String(page.status)}`)
    const assetPaths = [...page.text.matchAll(/(?:src|href)="(\/diablo2\/assets\/[^"]+)"/g)].map(
      (match) => match[1]!,
    )
    recordCheck(
      '页面引用 /diablo2/assets/*',
      assetPaths.length > 0,
      `${String(assetPaths.length)} 个资源引用`,
    )
    // 三级选择器：章节 / 场景 / 细分场景。断言三个 id 都在，多了会漏、少了会错位。
    const selectors = ['id="act"', 'id="scene"', 'id="variant"']
    recordCheck(
      '页面是地图页（含三级选择器）',
      selectors.every((id) => page.text.includes(id)),
      `acts.html 已被入口 rewrite 命中；选择器 ${String(selectors.filter((id) => page.text.includes(id)).length)}/3`,
    )
    recordCheck(
      'header 上没有多余站内链接',
      !/<header[^>]*>[\s\S]*?<a\s/.test(page.text),
      'header 只留标题与 HUD',
    )
    if (assetPaths[0] !== undefined) {
      const asset = await probeStatic(options.host, assetPaths[0], options.timeoutMs, {
        method: 'HEAD',
      })
      recordCheck('首个资源可达', asset.status === 200, `${assetPaths[0]} → HTTP ${String(asset.status)}`)
    }

    // 资源包索引：条数、调色板、每条 path 都有 scene.json
    const index = await probeStatic(options.host, '/diablo2/packs/index.json', options.timeoutMs)
    recordCheck('资源包索引 200', index.status === 200, `HTTP ${String(index.status)}`)
    let levels: { act: number; path: string; label: string }[] = []
    let palettes: Record<string, number[]> = {}
    try {
      const parsed = JSON.parse(index.text) as { levels?: typeof levels; palettes?: typeof palettes }
      levels = parsed.levels ?? []
      palettes = parsed.palettes ?? {}
    } catch (err) {
      recordCheck('索引是 JSON', false, (err as Error).message)
    }
    recordCheck('索引是 JSON', levels.length > 0, `${String(levels.length)} 个地图块`)
    recordCheck(
      '索引带 act 调色板',
      Object.keys(palettes).length >= 5,
      `${String(Object.keys(palettes).length)} 组，每组 ${String(palettes.act1?.length ?? 0)} 字节`,
    )
    const actCounts = new Map<number, number>()
    for (const level of levels) actCounts.set(level.act, (actCounts.get(level.act) ?? 0) + 1)
    recordCheck(
      '五个 act 都有地图',
      actCounts.size === 5,
      [...actCounts]
        .sort((left, right) => left[0] - right[0])
        .map(([act, count]) => `act${String(act)}:${String(count)}`)
        .join(' '),
    )

    // 抽第一个和最后一个地图块，确认 scene.json 与第一页 PNG 真的在
    for (const entry of [levels[0], levels[levels.length - 1]]) {
      if (entry === undefined) continue
      const scene = await probeStatic(
        options.host,
        `/diablo2/packs/${entry.path}/scene.json`,
        options.timeoutMs,
      )
      recordCheck(
        `scene.json 200（${entry.label}）`,
        scene.status === 200,
        `HTTP ${String(scene.status)}`,
      )
      let page0: string | null = null
      try {
        const parsed = JSON.parse(scene.text) as { pages?: { file: string }[] }
        page0 = parsed.pages?.[0]?.file ?? null
      } catch {
        /* 上面那条断言已经失败，这里只补详情 */
      }
      if (page0 !== null) {
        const png = await probeStatic(
          options.host,
          `/diablo2/packs/${entry.path}/${page0}`,
          options.timeoutMs,
          { method: 'HEAD' },
        )
        recordCheck(
          `首屏图集 200（${entry.label}）`,
          png.status === 200,
          `${page0} → HTTP ${String(png.status)}`,
        )
      }
    }

    // 归档：只暴露 .mpq，且必须支持 Range（否则页面回退到整文件下载）
    const range = await probeStatic(options.host, '/diablo2/data/d2char.mpq', options.timeoutMs, {
      headers: { Range: 'bytes=0-1023' },
    })
    recordCheck(
      'd2char.mpq Range 206',
      range.status === 206,
      `HTTP ${String(range.status)} ${range.headers.get('content-range') ?? ''}`,
    )
    const traversal = await probeStatic(
      options.host,
      '/diablo2/data/..%2f..%2fetc%2fpasswd',
      options.timeoutMs,
    )
    recordCheck('归档路径穿越被拒', traversal.status !== 200, `HTTP ${String(traversal.status)}`)

    // 旧入口下线：页面、资源包、归档三条都不该再服务内容
    for (const path of ['/acts/', '/acts-packs/index.json', '/acts-data/d2char.mpq']) {
      const gone = await probeStatic(options.host, path, options.timeoutMs)
      recordCheck(`旧入口下线 ${path}`, gone.status === 410, `HTTP ${String(gone.status)}`)
    }
  }

  if (options.checkRealm) {
    console.log(`${options.realmOnly ? '' : '\n'}realm: ${options.realmUrl}\n`)
    const realmResults = await runRealmProbes(options.realmUrl, options.timeoutMs)
    for (const result of realmResults) {
      recordCheck(result.name, result.ok, result.detail)
    }
  }

  const passed = checks.filter((entry) => entry.ok).length
  console.log(`\n${String(passed)}/${String(checks.length)} passed`)
  if (passed !== checks.length) process.exitCode = 1
}

function safeRealpath(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  void main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`Fatal error: ${message}\n`)
    process.exitCode = 1
  })
}
