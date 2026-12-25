/**
 * Host side of the plugin iframe connection.
 *
 * 1. addPluginView() creates the bridge and calls connect().
 * 2. The plugin SDK in the iframe sends PLUGIN_READY.
 * 3. The bridge answers with PLUGIN_INIT, which carries the meeting context.
 * 4. After that, events, store updates and participant changes flow both ways.
 */

import { W3_PLUGIN_EVENT, type RoomMessaging } from './room-messages'
import type { StoreSyncManager } from './store-sync'
import type { EmitHostEvent, PluginHostEvents } from './types'

const PROTOCOL_NAMESPACE = '_multyverz' as const

type Listener = (...args: unknown[]) => void

/** Minimal meeting shape used by the bridge */
interface MeetingLike {
  meta?: { meetingId?: string; roomName?: string; meetingTitle?: string }
  self?: { id?: string; name?: string }
  participants?: NonNullable<RoomMessaging['participants']> & {
    active?: { toArray?: () => ParticipantLike[] }
    joined?: {
      toArray?: () => ParticipantLike[]
      on?: (event: string, callback: Listener) => unknown
      off?: (event: string, callback: Listener) => unknown
    }
  }
  __authToken?: string
}

interface ParticipantLike {
  id?: string
  name?: string
  picture?: string
  customParticipantId?: string
}

interface PluginLike {
  id: string
  baseURL: string
  enabledBy: string
  emit: (event: string, ...args: unknown[]) => boolean
  _emitPluginEvent: (eventName: string, data: unknown) => boolean
  _deliverPluginEvent: (eventName: string, data: unknown, originViewId?: string) => void
}

export interface W3PostMessageBridgeOptions {
  /** See PluginInfraConfig.allowOpaqueAuthToken */
  allowOpaqueAuthToken?: boolean
  /** Receives plugin requests in addition to the plugin object */
  emitHostEvent?: EmitHostEvent
}

const toPeerInfo = (p: ParticipantLike) => ({
  id: p.id ?? '',
  name: p.name ?? '',
  picture: p.picture,
  isHost: false,
  customParticipantId: p.customParticipantId,
})

export class W3PostMessageBridge {
  private iframe: HTMLIFrameElement
  private viewId: string
  private pluginId: string
  private plugin: PluginLike
  private meeting: MeetingLike
  private storeSync: StoreSyncManager | undefined
  private options: W3PostMessageBridgeOptions
  private messageHandler: ((e: MessageEvent) => void) | null = null
  private stopPeerEvents: (() => void) | null = null
  private initialized = false
  private warnedOrigin = false

  constructor(
    plugin: unknown,
    iframe: HTMLIFrameElement,
    viewId: string,
    meeting: unknown,
    storeSync?: StoreSyncManager,
    options: W3PostMessageBridgeOptions = {},
  ) {
    this.plugin = plugin as PluginLike
    this.iframe = iframe
    this.viewId = viewId
    this.pluginId = (plugin as PluginLike).id
    this.meeting = meeting as MeetingLike
    this.storeSync = storeSync
    this.options = options
  }

  connect(): void {
    if (this.messageHandler) return
    this.messageHandler = this.handleMessage.bind(this)
    window.addEventListener('message', this.messageHandler)
    this.listenForPeers()
  }

  destroy(): void {
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler)
      this.messageHandler = null
    }
    this.stopPeerEvents?.()
    this.stopPeerEvents = null
    this.initialized = false
  }

  /** Send PLUGIN_DATA to the iframe */
  send(eventName: string, data?: unknown): void {
    this.post({ type: 'PLUGIN_DATA', viewId: this.viewId, eventName, data })
  }

  /** Send PLUGIN_CLOSE to the iframe */
  sendClose(): void {
    this.post({ type: 'PLUGIN_CLOSE', viewId: this.viewId })
  }

  /** Send a STORE_UPDATE to this iframe. A value of `undefined` deletes the key. */
  sendStoreUpdate(
    storeName: string,
    key: string,
    value: unknown,
    fromPeerId: string,
  ): void {
    this.post({ type: 'STORE_UPDATE', storeName, key, value, fromPeerId })
  }

  // ─── Origins ──────────────────────────────────────────────────────────────

  /** True when the sandbox gives the frame an opaque origin, which it reports as "null". */
  private isOpaque(): boolean {
    const sandbox = this.iframe.getAttribute('sandbox')
    return sandbox !== null && !sandbox.toLowerCase().split(/\s+/).includes('allow-same-origin')
  }

  /** The origin of the plugin's baseURL, or null when it is not an HTTP(S) URL. */
  private pluginOrigin(): string | null {
    try {
      const url = new URL(this.plugin.baseURL, window.location.href)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
    } catch {
      return null
    }
  }

  /** An opaque frame can only be addressed with "*". Any other frame gets its exact origin. */
  private targetOrigin(): string | null {
    return this.isOpaque() ? '*' : this.pluginOrigin()
  }

  private post(message: Record<string, unknown>): void {
    const target = this.targetOrigin()
    if (target === null) {
      this.warnOnce(`its baseURL is not an HTTP(S) URL, so there is no origin to send messages to`)
      return
    }
    this.iframe.contentWindow?.postMessage(
      { ...message, pluginId: this.pluginId, [PROTOCOL_NAMESPACE]: true },
      target,
    )
  }

  private warnOnce(reason: string): void {
    if (this.warnedOrigin) return
    this.warnedOrigin = true
    console.warn(`[plugin-core] Plugin ${this.pluginId} is not connected: ${reason}`)
  }

  // ─── Inbound ──────────────────────────────────────────────────────────────

  private handleMessage(event: MessageEvent): void {
    // Only handle messages from our iframe
    if (!event.source || event.source !== this.iframe.contentWindow) return
    const msg = event.data as Record<string, unknown> | null
    if (!msg || typeof msg !== 'object' || msg[PROTOCOL_NAMESPACE] !== true) return

    const expected = this.isOpaque() ? 'null' : this.pluginOrigin()
    if (expected === null || event.origin !== expected) {
      this.warnOnce(`its iframe is on ${event.origin}, but ${expected ?? 'an HTTP(S) baseURL'} was expected`)
      return
    }
    // A plugin that could not detect its ID announces an empty one and learns it from PLUGIN_INIT.
    const isUnnamedReady = msg['type'] === 'PLUGIN_READY' && msg['pluginId'] === ''
    if (msg['pluginId'] !== this.pluginId && !isUnnamedReady) return
    if (msg['viewId'] !== undefined && msg['viewId'] !== this.viewId) return

    switch (msg['type']) {
      case 'PLUGIN_READY':
        this.sendInit()
        break

      case 'PLUGIN_EVENT':
        if (typeof msg['eventName'] === 'string') {
          this.handlePluginEvent(msg['eventName'], msg['data'], msg['targetPeerIds'])
        }
        break

      case 'STORE_POPULATE': {
        const storeName = msg['storeName']
        if (this.storeSync && typeof storeName === 'string') {
          this.post({
            type: 'STORE_DATA',
            storeName,
            data: this.storeSync.getStoreSnapshot(this.pluginId, storeName),
          })
        }
        break
      }

      case 'STORE_UPDATE': {
        const { storeName, key, value } = msg
        if (typeof storeName === 'string' && typeof key === 'string') {
          this.storeSync?.applyUpdate(
            this.pluginId,
            storeName,
            key,
            value,
            this.meeting.self?.id ?? '',
            this.viewId, // the sender does not need its own update back
          )
        }
        break
      }
    }
  }

  private handlePluginEvent(eventName: string, data: unknown, targetPeerIds: unknown): void {
    const base = { pluginId: this.pluginId, viewId: this.viewId }
    const peerId = (data as { peerId?: unknown } | null | undefined)?.peerId

    switch (eventName) {
      case '__enableForUser':
        if (typeof peerId === 'string') this.request('host:enableForUser', { ...base, peerId })
        return
      case '__disableForUser':
        if (typeof peerId === 'string') this.request('host:disableForUser', { ...base, peerId })
        return
      case '__enableForAll':
        this.request('host:enableForAll', base)
        return
      case '__disableForAll':
        this.request('host:disableForAll', base)
        return
      case '__sendChatMessage':
        this.request('host:sendChatMessage', { ...base, message: data })
        return
    }

    if (targetPeerIds === undefined) {
      // Not addressed to anyone: an event for this client's host app only.
      this.plugin._emitPluginEvent(eventName, data)
      return
    }
    if (!Array.isArray(targetPeerIds)) return

    const targets = targetPeerIds.filter((id): id is string => typeof id === 'string')
    const selfId = this.meeting.self?.id ?? ''
    const others = targets.filter((id) => id !== selfId)
    if (others.length > 0) {
      this.meeting.participants?.broadcastMessage?.(
        W3_PLUGIN_EVENT,
        { pluginId: this.pluginId, eventName, data, targetPeerIds: others, fromPeerId: selfId },
        { participantIds: others },
      )
    }
    if (targets.includes(selfId)) this.plugin._deliverPluginEvent(eventName, data, this.viewId)
  }

  private request<K extends keyof PluginHostEvents>(
    event: K,
    request: Parameters<PluginHostEvents[K]>[0],
  ): void {
    this.plugin.emit(event, request)
    this.options.emitHostEvent?.(event, request)
  }

  // ─── Participants ─────────────────────────────────────────────────────────

  private listenForPeers(): void {
    const joined = this.meeting.participants?.joined
    if (!joined?.on) return
    const relay = (eventName: string): Listener => (participant) => {
      // Before PLUGIN_INIT the change is already covered by the roster that message will carry.
      if (this.initialized && participant) this.send(eventName, toPeerInfo(participant as ParticipantLike))
    }
    const onJoined = relay('peerJoined')
    const onLeft = relay('peerLeft')
    joined.on('participantJoined', onJoined)
    joined.on('participantLeft', onLeft)
    this.stopPeerEvents = () => {
      joined.off?.('participantJoined', onJoined)
      joined.off?.('participantLeft', onLeft)
    }
  }

  private sendInit(): void {
    const m = this.meeting
    const participants =
      m.participants?.joined?.toArray?.() ??
      m.participants?.active?.toArray?.() ??
      []

    // Any document an opaque frame shows can read a "*" message, so the token needs an opt-in there.
    const mayHaveToken = !this.isOpaque() || this.options.allowOpaqueAuthToken === true

    this.post({
      type: 'PLUGIN_INIT',
      viewId: this.viewId,
      authToken: mayHaveToken ? m.__authToken ?? '' : '',
      meetingId: m.meta?.meetingId ?? '',
      selfPeerId: m.self?.id ?? '',
      selfName: m.self?.name ?? '',
      enabledBy: this.plugin.enabledBy,
      roomName: m.meta?.roomName ?? m.meta?.meetingTitle ?? '',
      peers: participants.map(toPeerInfo),
    })
    this.initialized = true

    // Fire 'ready' on the plugin object so host listeners can react
    this.plugin.emit('ready', { viewId: this.viewId })
  }
}
