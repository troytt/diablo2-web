/**
 * Minimal strongly-typed event emitter with zero Node or DOM dependencies.
 */

export class TypedEmitter<T> {
  private readonly listeners = new Set<(event: T) => void>()
  private singleListener: ((event: T) => void) | null = null
  private snapshot: Array<(event: T) => void> | null = null

  on(listener: (event: T) => void): () => void {
    const prevSize = this.listeners.size
    this.listeners.add(listener)
    if (this.listeners.size !== prevSize) {
      this.singleListener = this.listeners.size === 1 ? listener : null
      this.snapshot = null
    }
    return () => {
      if (this.listeners.delete(listener)) {
        this.singleListener =
          this.listeners.size === 1 ? (this.listeners.values().next().value ?? null) : null
        this.snapshot = null
      }
    }
  }

  emit(event: T): void {
    const size = this.listeners.size
    if (size === 0) return
    if (size === 1) {
      this.singleListener!(event)
      return
    }
    let list = this.snapshot
    if (list === null) {
      list = Array.from(this.listeners)
      this.snapshot = list
    }
    for (let i = 0; i < list.length; i++) {
      list[i]!(event)
    }
  }

  clear(): void {
    if (this.listeners.size === 0) return
    this.listeners.clear()
    this.singleListener = null
    this.snapshot = null
  }

  get size(): number {
    return this.listeners.size
  }
}

export { TypedEmitter as Emitter }
