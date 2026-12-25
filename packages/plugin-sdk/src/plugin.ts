import { PostMessageTransport, detectPluginId } from './transport/postmessage'
import type { PluginInitMessage } from './transport/protocol'
import { RoomAPI, isRoomEvent } from './room'
import { StoreManager } from './stores/index'

type EventListener = (...args: unknown[]) => void

export interface PluginInitConfig {
  /** Optionally override pluginId detection */
  pluginId?: string
  /** Reject init() when the host has not answered after this many milliseconds. Default: wait forever. */
  timeoutMs?: number
  /** Only accept messages from this host origin. Default: the origin that sends the first PLUGIN_INIT. */
  hostOrigin?: string
  /** Called once with the plugin, just after init() resolves and before 'ready' listeners */
  onReady?: (plugin: W3Plugin) => void
}

export interface PluginMetadata {
  id: string
  name?: string
  meetingId: string
  enabledBy: string
}

/**
 * The main SDK class for use inside plugin iframes, also exported as MultyverzPlugin.
 *
 * Usage:
 *   import MultyverzPlugin from '@multyverz/plugin-sdk'
 *   const plugin = await MultyverzPlugin.init()
 */
export class W3Plugin {
  // ─── Public properties ────────────────────────────────────────────────────

  /** Plugin ID (populated after init resolves) */
  readonly id: string
  readonly meetingId: string
  readonly authToken: string
  readonly enabledBy: string
  readonly room: RoomAPI
  readonly stores: StoreManager

  // ─── Private ─────────────────────────────────────────────────────────────

  private transport: PostMessageTransport
  private eventListeners = new Map<string, Set<EventListener>>()

  private isReady = false

  // ─── Constructor (private: use static init()) ─────────────────────────────

  private constructor(initData: PluginInitMessage, transport: PostMessageTransport) {
    this.id = initData.pluginId
    this.meetingId = initData.meetingId
    this.authToken = initData.authToken
    this.enabledBy = initData.enabledBy
    this.transport = transport
    this.room = new RoomAPI(transport)
    this.room._hydrate(initData)
    this.stores = new StoreManager(initData.pluginId, transport)

    // Wire inbound PLUGIN_DATA to the room (participant and chat events) and to this plugin object
    this.transport.on('data', (msg) => {
      if (isRoomEvent(msg.eventName)) this.room._emit(msg.eventName, msg.data)
      this._emit(msg.eventName, msg.data)
    })

    // Wire close to the 'closed' reserved event
    this.transport.on('close', () => {
      this._emit('closed', undefined)
    })
  }

  // ─── Static factory ───────────────────────────────────────────────────────

  /**
   * Initialize the plugin SDK. Announces the plugin to the host every 250 ms until it answers.
   *
   * Resolves once the host has sent PLUGIN_INIT. Rejects when the host closes the plugin first, or
   * after `timeoutMs` when that is set. Without `timeoutMs` it waits for the host forever.
   *
   * @example
   * const plugin = await MultyverzPlugin.init({ timeoutMs: 10_000 })
   */
  static async init(config: PluginInitConfig = {}): Promise<W3Plugin> {
    const pluginId = config.pluginId ?? detectPluginId()
    const transport = new PostMessageTransport(pluginId, config.hostOrigin)

    return new Promise((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined

      const fail = (reason: string) => {
        clearTimeout(timeout)
        transport.destroy()
        reject(new Error(`[multyverz/plugin-sdk] ${reason}`))
      }
      const onCloseBeforeInit = () => fail('The host closed the plugin before it was initialized.')

      transport.on('close', onCloseBeforeInit)
      transport.on('init', (initData) => {
        clearTimeout(timeout)
        transport.off('close', onCloseBeforeInit)
        const instance = new W3Plugin(initData, transport)
        resolve(instance)
        queueMicrotask(() => {
          try {
            config.onReady?.(instance)
          } finally {
            instance.isReady = true
            instance._emit('ready', undefined)
          }
        })
      })

      if (config.timeoutMs !== undefined) {
        timeout = setTimeout(
          () => fail(`The host did not answer within ${config.timeoutMs} ms.`),
          config.timeoutMs,
        )
      }
      transport.connect()
    })
  }

  /** Stops all communication with the host and removes every listener. */
  destroy(): void {
    this.transport.destroy()
    this.eventListeners.clear()
  }

  // ─── EventEmitter interface (mirrors Node EventEmitter) ─────────────────

  /**
   * Sends an event to the host app. With `peerIds`, it goes to those participants instead:
   * to their host app, and to their copy of this plugin through on(eventName).
   */
  emit(eventName: string, data?: unknown, peerIds?: string[]): void {
    this.transport.sendEvent(eventName, data, peerIds)
  }

  /** A 'ready' listener added after the plugin is ready is still called, in a microtask. */
  on(eventName: string, callback: EventListener): this {
    if (!this.eventListeners.has(eventName)) {
      this.eventListeners.set(eventName, new Set())
    }
    this.eventListeners.get(eventName)!.add(callback)
    if (eventName === 'ready' && this.isReady) {
      queueMicrotask(() => {
        // It may have been removed in the meantime.
        if (this.eventListeners.get('ready')?.has(callback)) callback(undefined)
      })
    }
    return this
  }

  addListener(eventName: string, callback: EventListener): this {
    return this.on(eventName, callback)
  }

  off(eventName: string, callback: EventListener): this {
    this.eventListeners.get(eventName)?.delete(callback)
    return this
  }

  once(eventName: string, callback: EventListener): this {
    const wrapper: EventListener = (...args) => {
      callback(...args)
      this.off(eventName, wrapper)
    }
    return this.on(eventName, wrapper)
  }

  removeListeners(eventName?: string): void {
    if (eventName) {
      this.eventListeners.delete(eventName)
    } else {
      this.eventListeners.clear()
    }
  }

  // ─── Staggered plugin controls ────────────────────────────────────────────

  async enablePluginForUser(peerId: string): Promise<void> {
    this.transport.sendEvent('__enableForUser', { peerId })
  }

  async disablePluginForUser(peerId: string): Promise<void> {
    this.transport.sendEvent('__disableForUser', { peerId })
  }

  async enablePluginForAll(): Promise<void> {
    this.transport.sendEvent('__enableForAll', {})
  }

  async disablePluginForAll(): Promise<void> {
    this.transport.sendEvent('__disableForAll', {})
  }

  // ─── Peer/plugin info ─────────────────────────────────────────────────────

  async getPeerInfo(peerId?: string) {
    return this.room.getPeer(peerId)
  }

  async getPluginInitiatorId(): Promise<string> {
    return this.enabledBy
  }

  getStores(): StoreManager {
    return this.stores
  }

  async getPluginData(): Promise<PluginMetadata> {
    return {
      id: this.id,
      meetingId: this.meetingId,
      enabledBy: this.enabledBy,
    }
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  _emit(eventName: string, data: unknown): void {
    this.eventListeners.get(eventName)?.forEach((cb) => cb(data))
  }
}
