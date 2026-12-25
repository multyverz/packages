/**
 * Individual named store: a last-write-wins key-value map with subscriptions.
 * Setting a key to `undefined` is the same as deleting it.
 * Changes made locally are broadcast to all peers via the transport layer.
 */

type StoreCallback = (key: string, value: unknown) => void
type KeyCallback = (value: unknown) => void

/** A record without a prototype, so keys such as "constructor" hold only what was stored. */
const emptyRecord = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>

export class Store {
  readonly name: string
  private data = emptyRecord()
  private keySubscribers = new Map<string, Set<KeyCallback>>()
  private globalSubscribers = new Set<StoreCallback>()
  /** Called by StoreManager when a peer update arrives */
  private onLocalChange: (key: string, value: unknown) => void

  constructor(name: string, onLocalChange: (key: string, value: unknown) => void) {
    this.name = name
    this.onLocalChange = onLocalChange
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  set(key: string, value: unknown): void {
    this.write(key, value)
    this.notifySubscribers(key, value)
    // Tell the transport to broadcast this mutation to all peers
    this.onLocalChange(key, value)
  }

  get(key: string): unknown {
    return this.data[key]
  }

  getAll(): Record<string, unknown> {
    return { ...this.data }
  }

  delete(key: string): void {
    this.set(key, undefined)
  }

  clear(): void {
    const keys = Object.keys(this.data)
    this.data = emptyRecord()
    keys.forEach((key) => {
      this.notifySubscribers(key, undefined)
      this.onLocalChange(key, undefined)
    })
  }

  /**
   * Subscribe to changes on a specific key.
   * Returns an unsubscribe function.
   */
  subscribe(key: string, callback: KeyCallback): () => void {
    if (!this.keySubscribers.has(key)) {
      this.keySubscribers.set(key, new Set())
    }
    this.keySubscribers.get(key)!.add(callback)
    return () => this.keySubscribers.get(key)?.delete(callback)
  }

  /**
   * Subscribe to ALL changes in this store.
   * Returns an unsubscribe function.
   */
  subscribeAll(callback: StoreCallback): () => void {
    this.globalSubscribers.add(callback)
    return () => this.globalSubscribers.delete(callback)
  }

  // ─── Internal: called by StoreManager when a remote update arrives ────────

  _applyRemoteUpdate(key: string, value: unknown): void {
    this.write(key, value)
    this.notifySubscribers(key, value)
  }

  _hydrate(data: Record<string, unknown>): void {
    this.data = emptyRecord()
    for (const [key, value] of Object.entries(data)) this.write(key, value)
  }

  private write(key: string, value: unknown): void {
    if (value === undefined) delete this.data[key]
    else this.data[key] = value
  }

  private notifySubscribers(key: string, value: unknown): void {
    this.keySubscribers.get(key)?.forEach((cb) => cb(value))
    this.globalSubscribers.forEach((cb) => cb(key, value))
  }
}
