/**
 * Bounded FIFO fetch queue with URL deduplication and pending cancellation
 * (`src/client/render/d2r-fetch-queue.ts`).
 *
 * Shared cleanly between the static D2R UI service (`d2r-ui-service.ts`) and
 * the dynamic D2R VFX service (`d2r-vfx-service.ts`). Zero WebGL imports.
 */

export class CancelledLoadError extends Error {
  constructor() {
    super('D2R asset load cancelled')
    this.name = 'CancelledLoadError'
  }
}

export type FetchPriority = 'high' | 'low'

interface QueuedFetchTask {
  readonly url: string
  readonly run: () => void
  readonly cancel: () => void
}

export class BoundedFetchQueue {
  private readonly maxConcurrent: number
  private readonly fetchImpl: typeof fetch | undefined
  private activeCount = 0
  private readonly pendingHigh: QueuedFetchTask[] = []
  private readonly pendingLow: QueuedFetchTask[] = []
  private readonly inflightByUrl = new Map<string, Promise<unknown>>()

  constructor(maxConcurrent: number, fetchImpl: typeof fetch | undefined) {
    this.maxConcurrent = Math.max(1, Math.trunc(maxConcurrent))
    this.fetchImpl = fetchImpl
  }

  fetchJson(
    url: string,
    cacheMode?: RequestCache,
    priority: FetchPriority = 'high',
  ): Promise<unknown> {
    return this.enqueue(
      url,
      async (res) => {
        if (typeof res.json === 'function') {
          return res.json()
        }
        const buf = await res.arrayBuffer()
        return JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf))) as unknown
      },
      cacheMode,
      priority,
    )
  }

  fetchBytes(url: string, priority: FetchPriority = 'high'): Promise<Uint8Array> {
    return this.enqueue(
      url,
      async (res) => new Uint8Array(await res.arrayBuffer()),
      undefined,
      priority,
    )
  }

  /** Promote an already-queued low-priority URL to the high-priority queue without starting a new fetch. */
  promote(url: string): void {
    for (let i = 0; i < this.pendingLow.length; i += 1) {
      if (this.pendingLow[i]!.url === url) {
        const promoted = this.pendingLow.splice(i, 1)[0]!
        this.pendingHigh.push(promoted)
        return
      }
    }
  }

  cancelPending(): void {
    const high = this.pendingHigh.splice(0, this.pendingHigh.length)
    const low = this.pendingLow.splice(0, this.pendingLow.length)
    for (let i = 0; i < high.length; i += 1) {
      high[i]!.cancel()
    }
    for (let i = 0; i < low.length; i += 1) {
      low[i]!.cancel()
    }
    this.inflightByUrl.clear()
  }

  private enqueue<T>(
    url: string,
    parse: (res: Response) => Promise<T>,
    cacheMode?: RequestCache,
    priority: FetchPriority = 'high',
  ): Promise<T> {
    const existing = this.inflightByUrl.get(url)
    if (existing !== undefined) {
      if (priority === 'high') {
        this.promote(url)
      }
      return existing as Promise<T>
    }

    let settled = false
    const ref: { promise: Promise<T> | null } = { promise: null }
    const promise = new Promise<T>((resolve, reject) => {
      const execute = (): void => {
        this.activeCount += 1
        void (async () => {
          try {
            if (!this.fetchImpl) {
              throw new Error('fetch is unavailable')
            }
            const res =
              cacheMode !== undefined ? await this.fetchImpl(url, { cache: cacheMode }) : await this.fetchImpl(url)
            if (!res.ok) {
              throw new Error(`HTTP ${String(res.status)} fetching ${url}`)
            }
            const parsed = await parse(res)
            resolve(parsed)
          } catch (err) {
            reject(err)
          } finally {
            settled = true
            this.activeCount -= 1
            if (ref.promise !== null && this.inflightByUrl.get(url) === ref.promise) {
              this.inflightByUrl.delete(url)
            }
            this.pump()
          }
        })()
      }

      if (this.activeCount < this.maxConcurrent) {
        execute()
      } else {
        const task: QueuedFetchTask = {
          url,
          run: execute,
          cancel: () => {
            settled = true
            if (ref.promise !== null && this.inflightByUrl.get(url) === ref.promise) {
              this.inflightByUrl.delete(url)
            }
            reject(new CancelledLoadError())
          },
        }
        if (priority === 'low') {
          this.pendingLow.push(task)
        } else {
          this.pendingHigh.push(task)
        }
      }
    })
    ref.promise = promise

    if (!settled) {
      this.inflightByUrl.set(url, promise)
    }
    return promise
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrent) {
      let next: QueuedFetchTask | undefined
      if (this.pendingHigh.length > 0) {
        next = this.pendingHigh.shift()
      } else if (this.pendingLow.length > 0) {
        next = this.pendingLow.shift()
      } else {
        break
      }
      if (next !== undefined) {
        next.run()
      }
    }
  }
}
