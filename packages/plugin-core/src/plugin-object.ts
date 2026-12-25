/**
 * Creates the plugin object that the meeting UI kit's plugin components and the host app use.
 */

import { EventEmitter } from 'eventemitter3'
import type { EmitHostEvent, ServerPluginRecord, PluginInfraConfig } from './types'
import { W3PostMessageBridge } from './postmessage-bridge'
import { W3_PLUGIN_ACTIVATE, W3_PLUGIN_DEACTIVATE, type RoomMessaging } from './room-messages'
import type { StoreSyncManager } from './store-sync'

export interface W3PluginObject {
  id: string
  name: string
  description: string
  picture: string
  baseURL: string
  organizationId: string
  /** The organization from PluginInfraConfig */
  orgId: string
  published: boolean
  private: boolean
  staggered: boolean
  tags: string[]
  type: string
  createdAt: Date
  updatedAt: Date
  config: unknown
  active: boolean
  enabledBy: string
  iframes: Map<string, HTMLIFrameElement>
  _bridges: Map<string, W3PostMessageBridge>
  /** Internal: another participant activated or deactivated the plugin for the room */
  _applyRemoteActivate: (enabledBy: string) => void
  _applyRemoteDeactivate: () => void
  /** Internal: hands an event from the plugin to host listeners. Returns false for reserved names. */
  _emitPluginEvent: (eventName: string, data: unknown) => boolean
  /** Internal: like _emitPluginEvent, and also sends it to every view except the one it came from */
  _deliverPluginEvent: (eventName: string, data: unknown, originViewId?: string) => void
  activate: () => Promise<void>
  deactivate: () => Promise<void>
  activateForSelf: () => Promise<void>
  deactivateForSelf: () => void
  enable: () => Promise<void>
  disable: () => void
  addPluginView: (iframe: HTMLIFrameElement, viewId?: string) => void
  removePluginView: (viewId?: string) => void
  sendData: (payload: { eventName: string; data?: unknown }) => void
  sendIframeEvent: (message: unknown) => void
  on: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  off: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  once: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  emit: (event: string, ...args: unknown[]) => boolean
  addListener: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  removeListener: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  removeAllListeners: (event?: string) => W3PluginObject
  listeners: (event: string) => ((...args: unknown[]) => void)[]
  listenerCount: (event: string) => number
  eventNames: () => (string | symbol)[]
  setMaxListeners: (n: number) => W3PluginObject
  getMaxListeners: () => number
  rawListeners: (event: string) => ((...args: unknown[]) => void)[]
  prependListener: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  prependOnceListener: (event: string, cb: (...args: unknown[]) => void) => W3PluginObject
  telemetry: Record<string, unknown>
  logger: typeof console
}

export interface PluginObjectHooks {
  /** Called after `active` changes and before the 'enabled' or 'closed' event */
  onActiveChange?: (plugin: W3PluginObject) => void
  /** Called when the plugin iframe makes a request of the host */
  emitHostEvent?: EmitHostEvent
}

/** Lifecycle events come from the host only, so a plugin cannot fake them. */
const HOST_ONLY_EVENTS = new Set(['ready', 'enabled', 'closed'])
const isHostOnlyEvent = (name: string) =>
  HOST_ONLY_EVENTS.has(name) || name.startsWith('host:') || name.startsWith('__')

export function createW3PluginObject(
  serverPlugin: ServerPluginRecord,
  meeting: unknown,
  config: PluginInfraConfig,
  storeSync?: StoreSyncManager,
  hooks: PluginObjectHooks = {},
): W3PluginObject {
  const emitter = new EventEmitter()
  const m = meeting as RoomMessaging
  const selfId = () => m.self?.id ?? ''

  const bridges = new Map<string, W3PostMessageBridge>()
  const iframes = new Map<string, HTMLIFrameElement>()

  const setActive = (enabledBy: string) => {
    plugin.active = true
    plugin.enabledBy = enabledBy
    hooks.onActiveChange?.(plugin)
    emitter.emit('enabled')
  }

  const setInactive = () => {
    plugin.active = false
    for (const [viewId, bridge] of bridges) {
      bridge.sendClose()
      bridge.destroy()
      storeSync?.unregisterBridge(serverPlugin.id, viewId)
    }
    bridges.clear()
    iframes.clear()
    hooks.onActiveChange?.(plugin)
    emitter.emit('closed')
  }

  const plugin: W3PluginObject = {
    // Static fields from server
    id: serverPlugin.id,
    name: serverPlugin.name,
    description: serverPlugin.description,
    picture: serverPlugin.picture,
    baseURL: serverPlugin.baseURL,
    organizationId: serverPlugin.organizationId,
    orgId: config.orgId,
    published: serverPlugin.published,
    private: serverPlugin.private,
    staggered: serverPlugin.staggered,
    tags: serverPlugin.tags,
    type: serverPlugin.type,
    createdAt: serverPlugin.createdAt ? new Date(serverPlugin.createdAt) : new Date(),
    updatedAt: serverPlugin.updatedAt ? new Date(serverPlugin.updatedAt) : new Date(),
    config: undefined,

    // Runtime state
    active: false,
    enabledBy: '',
    iframes,
    _bridges: bridges,

    // ── activate() and deactivate(): for everyone in the room ──
    activate: async () => {
      m.participants?.broadcastMessage?.(W3_PLUGIN_ACTIVATE, {
        pluginId: serverPlugin.id,
        enabledBy: selfId(),
        fromPeerId: selfId(),
      })
      setActive(selfId())
    },

    deactivate: async () => {
      m.participants?.broadcastMessage?.(W3_PLUGIN_DEACTIVATE, {
        pluginId: serverPlugin.id,
        fromPeerId: selfId(),
      })
      setInactive()
    },

    // ── activateForSelf() and deactivateForSelf(): this client only (staggered plugins) ──
    activateForSelf: async () => setActive(selfId()),
    deactivateForSelf: () => setInactive(),

    // ── Room messages. Repeated messages change nothing, so events fire once per transition. ──
    _applyRemoteActivate: (enabledBy) => {
      if (plugin.active) plugin.enabledBy = enabledBy
      else setActive(enabledBy)
    },
    _applyRemoteDeactivate: () => {
      if (plugin.active || bridges.size > 0) setInactive()
    },

    _emitPluginEvent: (eventName, data) => {
      if (isHostOnlyEvent(eventName)) return false
      emitter.emit(eventName, data)
      return true
    },

    _deliverPluginEvent: (eventName, data, originViewId) => {
      if (!plugin._emitPluginEvent(eventName, data)) return
      for (const [viewId, bridge] of bridges) {
        if (viewId !== originViewId) bridge.send(eventName, data)
      }
    },

    // Deprecated aliases
    enable: async () => plugin.activateForSelf(),
    disable: () => plugin.deactivateForSelf(),

    // ── addPluginView(): creates a W3PostMessageBridge ──
    addPluginView: (iframe: HTMLIFrameElement, viewId = 'plugin-main') => {
      // Clean up existing bridge for this viewId
      if (bridges.has(viewId)) {
        bridges.get(viewId)!.destroy()
        storeSync?.unregisterBridge(serverPlugin.id, viewId)
      }

      iframes.set(viewId, iframe)

      const bridge = new W3PostMessageBridge(
        plugin,
        iframe,
        viewId,
        meeting,
        storeSync,
        {
          allowOpaqueAuthToken: config.allowOpaqueAuthToken ?? false,
          ...(hooks.emitHostEvent ? { emitHostEvent: hooks.emitHostEvent } : {}),
        },
      )
      bridges.set(viewId, bridge)

      if (storeSync) {
        storeSync.registerBridge(serverPlugin.id, viewId, bridge)
      }

      bridge.connect()
    },

    // ── removePluginView() ──
    removePluginView: (viewId = 'plugin-main') => {
      const bridge = bridges.get(viewId)
      if (bridge) {
        bridge.destroy()
        bridges.delete(viewId)
        storeSync?.unregisterBridge(serverPlugin.id, viewId)
      }
      iframes.delete(viewId)
    },

    // ── sendData(): sends PLUGIN_DATA to all registered iframes ──
    sendData: (payload: { eventName: string; data?: unknown }) => {
      for (const bridge of bridges.values()) {
        bridge.send(payload.eventName, payload.data)
      }
    },

    sendIframeEvent: (message: unknown) => {
      const msg = message as { eventName?: string; data?: unknown }
      if (msg.eventName) {
        plugin.sendData({ eventName: msg.eventName, data: msg.data })
      }
    },

    // ── EventEmitter delegation ──
    on: (event, cb) => { emitter.on(event, cb); return plugin },
    off: (event, cb) => { emitter.off(event, cb); return plugin },
    once: (event, cb) => { emitter.once(event, cb); return plugin },
    emit: (event, ...args) => emitter.emit(event, ...args),
    addListener: (event, cb) => { emitter.on(event, cb); return plugin },
    removeListener: (event, cb) => { emitter.off(event, cb); return plugin },
    removeAllListeners: (event?) => {
      if (event) emitter.removeAllListeners(event)
      else emitter.removeAllListeners()
      return plugin
    },
    listeners: (event) => emitter.listeners(event) as ((...args: unknown[]) => void)[],
    listenerCount: (event) => emitter.listenerCount(event),
    eventNames: () => emitter.eventNames(),
    setMaxListeners: (_n) => plugin,
    getMaxListeners: () => 10,
    rawListeners: (event) => emitter.listeners(event) as ((...args: unknown[]) => void)[],
    prependListener: (event, cb) => {
      // eventemitter3 doesn't support prepend, so this adds normally
      emitter.on(event, cb)
      return plugin
    },
    prependOnceListener: (event, cb) => {
      emitter.once(event, cb)
      return plugin
    },

    // No-op telemetry
    telemetry: {},
    logger: console,
  }

  return plugin
}
