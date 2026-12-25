import { Store } from './store'
import type { PostMessageTransport } from '../transport/postmessage'
import type { StoreDataMessage, StoreUpdateInbound } from '../transport/protocol'

export class StoreManager {
  private stores = new Map<string, Store>()
  private transport: PostMessageTransport
  private pluginId: string
  /** Pending populate promises waiting for STORE_DATA response */
  private pendingPopulates = new Map<string, { promise: Promise<Store>; resolve: (s: Store) => void }>()

  constructor(pluginId: string, transport: PostMessageTransport) {
    this.pluginId = pluginId
    this.transport = transport
    this.transport.on('storeData', this.handleStoreData.bind(this))
    this.transport.on('storeUpdate', this.handleStoreUpdate.bind(this))
  }

  /**
   * Request store data from host and return a hydrated Store instance.
   * Usage: `await plugin.stores.populate('myStore')`
   */
  async populate(storeName: string): Promise<Store> {
    const pending = this.pendingPopulates.get(storeName)
    if (pending) return pending.promise
    // Return existing store if already populated
    if (this.stores.has(storeName)) {
      return this.stores.get(storeName)!
    }

    const store = new Store(storeName, (key, value) => {
      this.transport.broadcastStoreUpdate(storeName, key, value)
    })
    this.stores.set(storeName, store)
    let resolve!: (s: Store) => void
    const promise = new Promise<Store>((r) => { resolve = r })
    this.pendingPopulates.set(storeName, { promise, resolve })
    this.transport.requestStore(storeName)
    return promise
  }

  get(storeName: string): Store | undefined {
    return this.stores.get(storeName)
  }

  getAll(): Record<string, Store> {
    return Object.fromEntries(this.stores.entries())
  }

  private handleStoreData(msg: StoreDataMessage): void {
    const store = this.stores.get(msg.storeName)
    if (!store) return
    store._hydrate(msg.data)
    const pending = this.pendingPopulates.get(msg.storeName)
    if (pending) {
      this.pendingPopulates.delete(msg.storeName)
      pending.resolve(store)
    }
  }

  private handleStoreUpdate(msg: StoreUpdateInbound): void {
    const store = this.stores.get(msg.storeName)
    if (!store) return
    store._applyRemoteUpdate(msg.key, msg.value)
  }
}
