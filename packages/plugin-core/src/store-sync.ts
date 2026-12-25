/**
 * Keeps each plugin's named stores in memory and synchronizes updates between
 * the local iframes and the other participants in the room.
 */

import type { W3PostMessageBridge } from './postmessage-bridge'
import { onRoomMessage, W3_STORE_UPDATE, type RoomMessaging } from './room-messages'

export class StoreSyncManager {
  private meeting: RoomMessaging
  /** pluginId, then storeName, then key */
  private stores = new Map<string, Map<string, Map<string, unknown>>>()
  /** pluginId, then viewId */
  private bridges = new Map<string, Map<string, W3PostMessageBridge>>()

  constructor(meeting: unknown) {
    this.meeting = meeting as RoomMessaging
  }

  /**
   * Register a bridge so store updates can be forwarded to its iframe.
   */
  registerBridge(
    pluginId: string,
    viewId: string,
    bridge: W3PostMessageBridge,
  ): void {
    if (!this.bridges.has(pluginId)) this.bridges.set(pluginId, new Map())
    this.bridges.get(pluginId)!.set(viewId, bridge)
  }

  /**
   * Unregister a bridge when the plugin view is removed.
   */
  unregisterBridge(pluginId: string, viewId: string): void {
    this.bridges.get(pluginId)?.delete(viewId)
  }

  /**
   * Returns the current snapshot of a named store for a plugin.
   */
  getStoreSnapshot(
    pluginId: string,
    storeName: string,
  ): Record<string, unknown> {
    const pluginStores = this.stores.get(pluginId)
    if (!pluginStores) return {}
    const store = pluginStores.get(storeName)
    if (!store) return {}
    return Object.fromEntries(store.entries())
  }

  /**
   * Apply a store update from a local iframe. A value of `undefined` deletes the key.
   * 1. Update the in-memory store
   * 2. Forward to all other local iframes for this plugin (excluding origin)
   * 3. Broadcast to all remote peers via the room
   */
  applyUpdate(
    pluginId: string,
    storeName: string,
    key: string,
    value: unknown,
    fromPeerId: string,
    originViewId?: string,
  ): void {
    // 1. Update in-memory store
    this.write(pluginId, storeName, key, value)

    // 2. Forward to all local iframes (except the one that originated the update)
    const pluginBridges = this.bridges.get(pluginId)
    if (pluginBridges) {
      for (const [viewId, bridge] of pluginBridges) {
        if (viewId === originViewId) continue
        bridge.sendStoreUpdate(storeName, key, value, fromPeerId)
      }
    }

    // 3. Broadcast to remote peers via the room
    this.meeting.participants?.broadcastMessage?.(W3_STORE_UPDATE, {
      pluginId,
      storeName,
      key,
      value,
      fromPeerId,
    })
  }

  /**
   * Apply a store update received from a remote peer. `undefined` deletes the key.
   * 1. Update the in-memory store
   * 2. Forward to all local iframes for this plugin
   * (No re-broadcast: the sender already broadcast to all peers)
   */
  applyRemoteUpdate(
    pluginId: string,
    storeName: string,
    key: string,
    value: unknown,
    fromPeerId: string,
  ): void {
    // 1. Update in-memory store
    this.write(pluginId, storeName, key, value)

    // 2. Forward to all local iframes
    const pluginBridges = this.bridges.get(pluginId)
    if (pluginBridges) {
      for (const bridge of pluginBridges.values()) {
        bridge.sendStoreUpdate(storeName, key, value, fromPeerId)
      }
    }
  }

  /**
   * Listen for store updates from the other participants. Call this once.
   * Returns a function that stops listening.
   */
  listenForRemoteUpdates(): () => void {
    return onRoomMessage(this.meeting, (type, { pluginId, storeName, key, value, fromPeerId }) => {
      if (type !== W3_STORE_UPDATE) return
      if (typeof pluginId !== 'string' || typeof storeName !== 'string' || typeof key !== 'string') return
      this.applyRemoteUpdate(pluginId, storeName, key, value, typeof fromPeerId === 'string' ? fromPeerId : '')
    })
  }

  private write(pluginId: string, storeName: string, key: string, value: unknown): void {
    if (!this.stores.has(pluginId)) this.stores.set(pluginId, new Map())
    const pluginStores = this.stores.get(pluginId)!
    if (!pluginStores.has(storeName)) pluginStores.set(storeName, new Map())
    const store = pluginStores.get(storeName)!
    if (value === undefined) store.delete(key)
    else store.set(key, value)
  }
}
