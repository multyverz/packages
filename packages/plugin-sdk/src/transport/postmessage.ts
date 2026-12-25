/**
 * @multyverz/plugin-sdk: PostMessage Transport (iframe side)
 *
 * Handles all communication between the plugin iframe and the host page.
 * Emits typed events that the Plugin class subscribes to.
 */

import type {
  OutboundMessage,
  PluginInitMessage,
  PluginDataMessage,
  StoreDataMessage,
  StoreUpdateInbound,
} from './protocol'
import {
  isInboundMessage,
  makeReadyMessage,
  makeEventMessage,
  makeStorePopulateRequest,
  makeStoreUpdateOutbound,
} from './protocol'

type TransportEventMap = {
  init: PluginInitMessage
  data: PluginDataMessage
  close: null
  storeData: StoreDataMessage
  storeUpdate: StoreUpdateInbound
}

type TransportListener<K extends keyof TransportEventMap> = (
  payload: TransportEventMap[K],
) => void

/** How often to announce the plugin until the host, which may load later, answers */
const READY_RETRY_MS = 250

export class PostMessageTransport {
  private pluginId: string
  private viewId: string = 'plugin-main'
  private listeners = new Map<string, Set<TransportListener<keyof TransportEventMap>>>()
  private messageHandler: (event: MessageEvent) => void
  private connected = false
  private initialized = false
  private readyTimer: ReturnType<typeof setInterval> | undefined
  /** The only origin messages are accepted from. Set by the caller or by the first PLUGIN_INIT. */
  private hostOrigin: string | null

  constructor(pluginId: string, hostOrigin?: string) {
    this.pluginId = pluginId
    this.hostOrigin = hostOrigin ? new URL(hostOrigin).origin : null
    this.messageHandler = this.handleMessage.bind(this)
  }

  /**
   * Start listening for messages and announce the plugin to the host until it answers.
   * Called once during init().
   */
  connect(): void {
    if (this.connected) return
    this.connected = true
    window.addEventListener('message', this.messageHandler)
    const announce = () => this.post(makeReadyMessage(this.pluginId))
    this.readyTimer = setInterval(announce, READY_RETRY_MS)
    announce()
  }

  destroy(): void {
    clearInterval(this.readyTimer)
    window.removeEventListener('message', this.messageHandler)
    this.listeners.clear()
    this.connected = false
    this.initialized = false
  }

  // ─── Outbound ────────────────────────────────────────────────────────────

  sendEvent(eventName: string, data?: unknown, targetPeerIds?: string[]): void {
    this.post(makeEventMessage(this.pluginId, this.viewId, eventName, data, targetPeerIds))
  }

  requestStore(storeName: string): void {
    this.post(makeStorePopulateRequest(this.pluginId, storeName))
  }

  broadcastStoreUpdate(storeName: string, key: string, value: unknown): void {
    this.post(makeStoreUpdateOutbound(this.pluginId, storeName, key, value))
  }

  private post(message: OutboundMessage): void {
    // The host origin is unknown before PLUGIN_INIT, and an opaque host ("null") cannot be addressed.
    const target = this.hostOrigin && this.hostOrigin !== 'null' ? this.hostOrigin : '*'
    window.parent.postMessage(message, target)
  }

  // ─── Inbound ─────────────────────────────────────────────────────────────

  private handleMessage(event: MessageEvent): void {
    if (event.source !== window.parent) return
    if (this.hostOrigin !== null && event.origin !== this.hostOrigin) return
    const msg = event.data as unknown
    if (!isInboundMessage(msg)) return
    // Without a detected ID, the plugin learns it from PLUGIN_INIT.
    if (msg.pluginId !== this.pluginId && !(msg.type === 'PLUGIN_INIT' && this.pluginId === '')) return

    if (msg.type === 'PLUGIN_INIT') {
      // The host answers every announcement, so more than one can arrive.
      if (this.initialized) return
      this.initialized = true
      clearInterval(this.readyTimer)
      this.hostOrigin = event.origin
      this.pluginId = msg.pluginId
      this.viewId = msg.viewId
      this.emit('init', msg)
      return
    }
    if (msg.type === 'PLUGIN_CLOSE') {
      if (this.initialized && msg.viewId !== undefined && msg.viewId !== this.viewId) return
      clearInterval(this.readyTimer)
      this.emit('close', null)
      return
    }
    if (!this.initialized) return
    if ('viewId' in msg && msg.viewId !== undefined && msg.viewId !== this.viewId) return

    switch (msg.type) {
      case 'PLUGIN_DATA':
        this.emit('data', msg)
        break
      case 'STORE_DATA':
        this.emit('storeData', msg)
        break
      case 'STORE_UPDATE':
        this.emit('storeUpdate', msg)
        break
    }
  }

  // ─── Typed EventEmitter ───────────────────────────────────────────────────

  on<K extends keyof TransportEventMap>(event: K, listener: TransportListener<K>): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set())
    }
    this.listeners.get(event)!.add(listener as TransportListener<keyof TransportEventMap>)
  }

  off<K extends keyof TransportEventMap>(event: K, listener: TransportListener<K>): void {
    this.listeners.get(event)?.delete(listener as TransportListener<keyof TransportEventMap>)
  }

  private emit<K extends keyof TransportEventMap>(
    event: K,
    payload: TransportEventMap[K],
  ): void {
    this.listeners.get(event)?.forEach((listener) => {
      ;(listener as TransportListener<K>)(payload)
    })
  }
}

/**
 * Auto-detect the pluginId from the page URL (?pluginId=, ?plugin_id= or ?id=), then window.name.
 * Returns an empty string when neither has it. The plugin then learns its ID from PLUGIN_INIT.
 */
export function detectPluginId(): string {
  const params = new URLSearchParams(window.location.search)
  return params.get('pluginId') || params.get('plugin_id') || params.get('id') || window.name || ''
}
