/**
 * Bounded FIFO fetch queue with URL deduplication and pending cancellation
 * (`src/client/render/d2r-fetch-queue.ts`).
 *
 * Shared cleanly between the static D2R UI service (`d2r-ui-service.ts`) and
 * the dynamic D2R 3D/VFX service (`d2r-assets-service.ts`). Zero WebGL imports.
 */

export class CancelledLoadError extends Error {
  constructor() {
    super('D2R asset load cancelled')
    this.name = 'CancelledLoadError'
  }
}

interface QueuedFetchTask {
  readonly run: () => void
  readonly cancel: () => void
}

export class BoundedFetchQueue {
  private readonly maxConcurrent: number
  private readonly fetchImpl: typeof fetch | undefined
  private activeCount = 0
  private readonly pendingQueue: QueuedFetchTask[] = []
  private readonly inflightByUrl = new Map<string, Promise<unknown>>()

  constructor(maxConcurrent: number, fetchImpl: typeof fetch | undefined) {
    this.maxConcurrent = Math.max(1, Math.trunc(maxConcurrent))
    this.fetchImpl = fetchImpl
  }

  fetchJson(url: string, cacheMode?: RequestCache): Promise<unknown> {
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
    )
  }

  fetchBytes(url: string): Promise<Uint8Array> {
    return this.enqueue(url, async (res) => new Uint8Array(await res.arrayBuffer()))
  }

  cancelPending(): void {
    const toCancel = this.pendingQueue.splice(0, this.pendingQueue.length)
    for (const task of toCancel) {
      task.cancel()
    }
    this.inflightByUrl.clear()
  }

  private enqueue<T>(url: string, parse: (res: Response) => Promise<T>, cacheMode?: RequestCache): Promise<T> {
    const existing = this.inflightByUrl.get(url)
    if (existing !== undefined) {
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
        this.pendingQueue.push({
          run: execute,
          cancel: () => {
            settled = true
            if (ref.promise !== null && this.inflightByUrl.get(url) === ref.promise) {
              this.inflightByUrl.delete(url)
            }
            reject(new CancelledLoadError())
          },
        })
      }
    })
    ref.promise = promise

    if (!settled) {
      this.inflightByUrl.set(url, promise)
    }
    return promise
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrent && this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!
      next.run()
    }
  }
}
