/**
 * Shared in-process HTTP harness for the showcase suites (`tests/oracle/kN/kN-showcase.test.ts`).
 *
 * Each showcase suite mounts its `/api/kN-showcase/` middleware on a throwaway `node:http` server and
 * talks to it with the global `fetch` — both ends live on the SAME event loop as the test body.
 * Two properties of that setup made the suites fail in a loaded full `npx vitest run` while passing
 * when run alone (issue #2087):
 *
 * 1. Idle keep-alive race. `http.Server.keepAliveTimeout` defaults to 5 s. The showcase handlers and
 *    several test bodies are synchronous and CPU-heavy (lockstep replays, 6,924-vector PATH sweeps).
 *    Whenever one of them keeps the loop busy past the 5 s mark after the last response, the server's
 *    idle timers fire as soon as the loop is free and destroy every pooled socket, and the next
 *    `fetch` rejects within milliseconds with `TypeError: fetch failed` / `read ECONNRESET`.
 *    The harness therefore disables the server-side idle timeout: only the client (which always knows
 *    its own pool state) and `close()` retire connections, so no request can be reset mid-flight.
 *
 * 2. Vitest's default 5 s per-test budget. Tests that drive live lockstep replays through the HTTP
 *    route need seconds of pure CPU even on an idle machine and scale with machine load; they must
 *    declare {@link SHOWCASE_LIVE_REPLAY_TEST_TIMEOUT_MS} instead of inheriting the default.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type ShowcaseHttpMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void

export interface ShowcaseTestServer {
  /** `http://127.0.0.1:<kernel-assigned port>` — no trailing slash. */
  readonly baseUrl: string
  /** Stops listening, retires every connection and resolves once the server is fully closed. */
  close(): Promise<void>
}

/**
 * Per-test budget for showcase tests whose request path executes live `src/d2kern-113c` lockstep
 * replays. Measured on an idle host these take 2.5–3.5 s per test and 2.2–2.6x that inside a full
 * parallel `npx vitest run`, which straddles Vitest's 5 s default.
 */
export const SHOWCASE_LIVE_REPLAY_TEST_TIMEOUT_MS = 60_000

/**
 * Mounts `middleware` on a loopback HTTP server bound to a kernel-assigned free port. Requests the
 * middleware passes on (`next()`) are answered with `404 Not Found`.
 */
export async function startShowcaseTestServer(
  middleware: ShowcaseHttpMiddleware,
): Promise<ShowcaseTestServer> {
  const server = createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404
      res.end('Not Found')
    })
  })
  // 0 disables the server-side idle keep-alive timeout (see the file header for why).
  server.keepAliveTimeout = 0

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()))
        // With the idle timeout disabled nothing else would retire pooled client sockets.
        server.closeIdleConnections()
      }),
  }
}
