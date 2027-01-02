/**
 * Shared test utilities for Phase 5 `realm-server/` integration tests.
 * Uses only portable paths (`os.tmpdir()`), `ws`, and public barrel exports.
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import {
  createRealmOnlineFlow,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../../src/netproto/index.ts'
import type { RealmScryptParams } from '../../src/server-host/index.ts'
import type { RealmServerHandle } from '../../realm-server/index.ts'

export const FAST_SCRYPT_PARAMS: RealmScryptParams = { N: 1024, r: 8, p: 1 }

export function makeTempRealmDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function removeTempRealmDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Best-effort temp cleanup.
  }
}

export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8_000,
  intervalMs = 20,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise<void>((res) => setTimeout(res, intervalMs))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
}

function rawDataToArrayBuffer(data: RawData): ArrayBuffer {
  if (Buffer.isBuffer(data)) {
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return out.buffer
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    const out = new Uint8Array(merged.byteLength)
    out.set(merged)
    return out.buffer
  }
  return data.slice(0)
}

/**
 * Wraps the `ws` npm `WebSocket` into `RealmWebSocketCtor` compatible with `createRealmOnlineFlow`,
 * optionally invoking `onSocketClose(url, code, reason)` for close-code assertions.
 */
export function createNodeWsCtor(options?: {
  readonly onSocketClose?: (url: string, code: number, reason: string) => void
  readonly origin?: string
}): RealmWebSocketCtor {
  return class NodeRealmWebSocketAdapter implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket

    constructor(url: string, protocols?: string | string[]) {
      const wsOpts = options?.origin !== undefined ? { headers: { Origin: options.origin } } : undefined
      this.ws =
        protocols !== undefined
          ? new WebSocket(url, protocols, wsOpts)
          : new WebSocket(url, wsOpts)
      this.ws.on('open', () => {
        this.onopen?.({})
      })
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          this.onmessage?.({ data: rawDataToArrayBuffer(data) })
        } else {
          const text = Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.from(data).toString('utf8')
          this.onmessage?.({ data: text })
        }
      })
      this.ws.on('error', (err: Error) => {
        this.onerror?.(err)
      })
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf.toString('utf8')
        options?.onSocketClose?.(url, code, reason)
        this.onclose?.({ code, reason })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }

    send(data: string | Uint8Array): void {
      this.ws.send(data)
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) {
          this.ws.close(code, reason)
        } else {
          this.ws.close()
        }
      }
    }
  }
}

export function createTestRealmFlow(
  baseUrl: string,
  opts?: {
    readonly onSocketClose?: (url: string, code: number, reason: string) => void
    readonly requestTimeoutMs?: number
    readonly wsConnectTimeoutMs?: number
    readonly gameHandshakeTimeoutMs?: number
  },
): RealmOnlineFlow {
  return createRealmOnlineFlow({
    baseUrl,
    itemTables: getDefault113cItemDataTables(),
    WebSocketCtor: createNodeWsCtor(
      opts?.onSocketClose !== undefined ? { onSocketClose: opts.onSocketClose } : undefined,
    ),
    requestTimeoutMs: opts?.requestTimeoutMs ?? 15_000,
    wsConnectTimeoutMs: opts?.wsConnectTimeoutMs ?? 15_000,
    gameHandshakeTimeoutMs: opts?.gameHandshakeTimeoutMs ?? 15_000,
  })
}

/**
 * Updates a character's unspent `statpts` and/or `gold` via `CharacterService.importD2s`
 * (which also atomically snapshots the prior save into the character's backup ring).
 */
export async function seedCharacterAttributes(
  server: RealmServerHandle,
  charName: string,
  patch: { readonly statpts?: number; readonly gold?: number; readonly strength?: number },
): Promise<{ readonly initialStrength: number; readonly initialStatPts: number; readonly initialGold: number }> {
  const tables = getDefault113cItemDataTables()
  const exported = await server.services.characters.exportD2s(charName)
  const decoded = readD2sSave113c(exported.d2sBytes, tables)
  const nextStrength = patch.strength ?? decoded.attributes.strength
  const nextStatPts = patch.statpts ?? decoded.attributes.statpts
  const nextGold = patch.gold ?? decoded.attributes.gold
  const updatedBytes = writeD2sSave113c(
    {
      ...decoded,
      attributes: {
        ...decoded.attributes,
        strength: nextStrength,
        statPts: nextStatPts,
        statpts: nextStatPts,
        gold: nextGold,
      },
    },
    tables,
  )
  await server.services.characters.importD2s(charName, updatedBytes, { reason: 'admin_import' })
  return {
    initialStrength: nextStrength,
    initialStatPts: nextStatPts,
    initialGold: nextGold,
  }
}

export interface RawWsProbe {
  readonly ws: WebSocket
  readonly messages: Array<{ readonly isBinary: boolean; readonly text?: string; readonly bytes?: Uint8Array }>
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>
  waitForMessage(index: number, timeoutMs?: number): Promise<{ readonly isBinary: boolean; readonly text?: string; readonly bytes?: Uint8Array }>
}

export async function openRawWsProbe(url: string, headers?: Readonly<Record<string, string>>): Promise<RawWsProbe> {
  const ws = new WebSocket(url, headers !== undefined ? { headers } : undefined)
  const messages: Array<{ readonly isBinary: boolean; readonly text?: string; readonly bytes?: Uint8Array }> = []
  const waiters: Array<() => void> = []

  ws.on('message', (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      const ab = rawDataToArrayBuffer(data)
      messages.push({ isBinary: true, bytes: new Uint8Array(ab) })
    } else {
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8')
      messages.push({ isBinary: false, text })
    }
    const pending = waiters.splice(0, waiters.length)
    for (const wake of pending) wake()
  })

  const closed = new Promise<{ readonly code: number; readonly reason: string }>((resolveClose) => {
    ws.once('close', (code: number, reasonBuf: Buffer) => {
      resolveClose({ code, reason: reasonBuf.toString('utf8') })
      const pending = waiters.splice(0, waiters.length)
      for (const wake of pending) wake()
    })
  })

  await new Promise<void>((resolveOpen, rejectOpen) => {
    const onErr = (err: Error): void => {
      ws.removeListener('open', onOpen)
      rejectOpen(err)
    }
    const onOpen = (): void => {
      ws.removeListener('error', onErr)
      resolveOpen()
    }
    ws.once('error', onErr)
    ws.once('open', onOpen)
  })
  // Prevent unhandled error after open.
  ws.on('error', () => {})

  return {
    ws,
    messages,
    closed,
    async waitForMessage(index: number, timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs
      while (messages.length <= index) {
        if (ws.readyState === WebSocket.CLOSED) {
          throw new Error(`WebSocket closed before message #${index} arrived (got ${messages.length})`)
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for WS message #${index} (got ${messages.length})`)
        }
        await new Promise<void>((resolveWait) => {
          const timer = setTimeout(resolveWait, Math.min(remaining, 100))
          waiters.push(() => {
            clearTimeout(timer)
            resolveWait()
          })
        })
      }
      return messages[index]!
    },
  }
}

function signalProcessGroup(pid: number | undefined, sig: NodeJS.Signals, fallback: (s: NodeJS.Signals) => void): void {
  if (pid !== undefined && process.platform !== 'win32') {
    try {
      process.kill(-pid, sig)
      return
    } catch {
      // Fall through to direct child signal if process group already exited.
    }
  }
  try {
    fallback(sig)
  } catch {
    // Best-effort teardown.
  }
}

/**
 * Spawns a child in its own POSIX process group (`detached: true`) and enforces an explicit
 * timeout with `SIGTERM` -> `SIGKILL` escalation to `-child.pid` so descendant worker threads
 * and tsx wrappers can never leak on timeout.
 */
export function spawnWithGroupTimeout(
  bin: string,
  args: readonly string[],
  opts: {
    readonly cwd?: string
    readonly timeoutMs: number
    readonly killGraceMs?: number
    readonly maxBufferBytes?: number
    readonly env?: NodeJS.ProcessEnv
    readonly label: string
  },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const killGraceMs = opts.killGraceMs ?? 2_500
  const maxBufferBytes = opts.maxBufferBytes ?? 8 * 1024 * 1024
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(bin, [...args], {
      cwd: opts.cwd ?? process.cwd(),
      env: opts.env ?? process.env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    let overflowed = false
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | null = null

    const escalateKill = (): void => {
      signalProcessGroup(child.pid, 'SIGTERM', (s) => child.kill(s))
      if (killTimer === null) {
        killTimer = setTimeout(() => {
          killTimer = null
          if (child.exitCode === null && child.signalCode === null) {
            signalProcessGroup(child.pid, 'SIGKILL', (s) => child.kill(s))
          }
        }, killGraceMs)
        killTimer.unref()
      }
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      escalateKill()
    }, opts.timeoutMs)
    timeoutTimer.unref()

    const clearTimers = (): void => {
      clearTimeout(timeoutTimer)
      if (killTimer !== null) {
        clearTimeout(killTimer)
        killTimer = null
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > maxBufferBytes) {
        overflowed = true
        escalateKill()
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
      if (stderrBytes > maxBufferBytes) {
        overflowed = true
        escalateKill()
        return
      }
      stderrChunks.push(chunk)
    })

    child.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimers()
      rejectRun(new Error(`${opts.label} spawn error: ${err.message}`))
    })

    child.once('close', (code, signal) => {
      if (settled) return
      settled = true
      clearTimers()
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')
      if (timedOut) {
        rejectRun(
          new Error(
            `${opts.label} timed out after ${opts.timeoutMs}ms (signal=${String(signal)})\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`,
          ),
        )
        return
      }
      if (overflowed) {
        rejectRun(new Error(`${opts.label} exceeded maxBufferBytes (${maxBufferBytes})`))
        return
      }
      if (code !== 0) {
        rejectRun(
          new Error(
            `${opts.label} exited with code=${String(code)} signal=${String(signal)}\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`,
          ),
        )
        return
      }
      resolveRun({ stdout, stderr })
    })
  })
}
