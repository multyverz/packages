/**
 * Fetches plugins from your registry, builds the plugin objects, and attaches them to the
 * meeting so the meeting UI kit's plugin components work against your own infrastructure.
 */

import { EventEmitter } from 'eventemitter3'
import type { PluginHostEvents, PluginInfraConfig, ServerPluginRecord } from './types'
import { createW3PluginObject } from './plugin-object'
import type { W3PluginObject } from './plugin-object'
import {
  onRoomMessage,
  W3_PLUGIN_ACTIVATE,
  W3_PLUGIN_DEACTIVATE,
  W3_PLUGIN_EVENT,
  type RoomMessaging,
} from './room-messages'
import { StoreSyncManager } from './store-sync'

// ─── PluginList ───────────────────────────────────────────────────────────────
// Mimics the .all and .active interfaces on meeting.plugins

export class PluginList {
  private items: W3PluginObject[] = []
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>()

  get length(): number {
    return this.items.length
  }

  toArray(): W3PluginObject[] {
    return [...this.items]
  }

  // Array-like methods the meeting UI kit expects
  forEach(cb: (item: W3PluginObject, index: number, arr: W3PluginObject[]) => void): void {
    this.items.forEach(cb)
  }

  map<T>(cb: (item: W3PluginObject, index: number, arr: W3PluginObject[]) => T): T[] {
    return this.items.map(cb)
  }

  filter(cb: (item: W3PluginObject, index: number, arr: W3PluginObject[]) => boolean): W3PluginObject[] {
    return this.items.filter(cb)
  }

  find(cb: (item: W3PluginObject, index: number, arr: W3PluginObject[]) => boolean): W3PluginObject | undefined {
    return this.items.find(cb)
  }

  some(cb: (item: W3PluginObject, index: number, arr: W3PluginObject[]) => boolean): boolean {
    return this.items.some(cb)
  }

  [Symbol.iterator](): Iterator<W3PluginObject> {
    return this.items[Symbol.iterator]()
  }

  addListener(event: string, callback: (...args: unknown[]) => void): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(callback)
  }

  removeListener(event: string, callback: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(callback)
  }

  _setItems(items: W3PluginObject[]): void {
    this.items = items
    this.listeners.get('stateUpdate')?.forEach((cb) => cb())
  }

  _addItem(item: W3PluginObject): void {
    this.items.push(item)
    this.listeners.get('stateUpdate')?.forEach((cb) => cb())
  }

  _removeItem(id: string): void {
    this.items = this.items.filter((p) => p.id !== id)
    this.listeners.get('stateUpdate')?.forEach((cb) => cb())
  }
}

// ─── Fetch plugins from server ────────────────────────────────────────────────

/** Loads the organization's plugins. Throws on an HTTP error or a malformed response. */
export async function fetchPluginsFromServer(
  config: PluginInfraConfig,
): Promise<ServerPluginRecord[]> {
  const res = await fetch(`${config.serverURL}/v2/plugins/user`, {
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      ...(config.orgId ? { 'X-Org-Id': config.orgId } : {}),
      ...(config.devMode ? { 'X-Dev-Mode': 'true' } : {}),
    },
  })
  if (!res.ok) {
    throw new Error(
      `[plugin-core] Failed to fetch plugins: ${res.status} ${res.statusText}`,
    )
  }
  const json = (await res.json()) as { data?: ServerPluginRecord[] } | null
  if (!json || !Array.isArray(json.data)) {
    throw new Error('[plugin-core] Malformed registry response: expected { data: [...] }')
  }
  return json.data
}

// ─── W3PluginManager ──────────────────────────────────────────────────────────

/**
 * Owns the plugins of one meeting: the lists, the store sync and the room messages.
 * Emits the requests plugins make of the host (see PluginHostEvents).
 */
export class W3PluginManager extends EventEmitter<PluginHostEvents> {
  readonly all = new PluginList()
  readonly active = new PluginList()
  readonly storeSync: StoreSyncManager
  readonly orgId: string
  private stopListening: (() => void)[] = []
  private started: Promise<void> | null = null

  constructor(
    private readonly meeting: unknown,
    private readonly config: PluginInfraConfig,
  ) {
    super()
    this.orgId = config.orgId
    this.storeSync = new StoreSyncManager(meeting)
  }

  /** Loads the plugins and starts listening to the room. Never rejects: on failure the lists stay empty. */
  init(): Promise<void> {
    this.started ??= this.start()
    return this.started
  }

  /** Stops listening to the room and disconnects every mounted plugin view on this client only. */
  destroy(): void {
    for (const stop of this.stopListening.splice(0)) stop()
    for (const plugin of this.all) {
      for (const viewId of [...plugin.iframes.keys()]) plugin.removePluginView(viewId)
    }
    this.removeAllListeners()
  }

  private async start(): Promise<void> {
    // Listen before fetching, so store updates that arrive meanwhile are kept.
    this.stopListening.push(this.storeSync.listenForRemoteUpdates())

    let records: ServerPluginRecord[] = []
    try {
      records = await fetchPluginsFromServer(this.config)
    } catch (err) {
      console.warn(
        '[plugin-core] Could not load plugins. The meeting will work without them.',
        (err as Error).message,
      )
    }

    this.all._setItems(
      records.map((record) =>
        createW3PluginObject(record, this.meeting, this.config, this.storeSync, {
          onActiveChange: (plugin) => {
            if (!plugin.active) this.active._removeItem(plugin.id)
            else if (!this.active.some((item) => item.id === plugin.id)) this.active._addItem(plugin)
          },
          emitHostEvent: (event, request) => {
            ;(this.emit as (event: string, request: unknown) => boolean).call(this, event, request)
          },
        }),
      ),
    )
    this.stopListening.push(
      onRoomMessage(this.meeting as RoomMessaging, (type, payload) => this.handleRoomMessage(type, payload)),
    )
  }

  private handleRoomMessage(type: string, payload: Record<string, unknown>): void {
    const plugin = this.all.find((item) => item.id === payload['pluginId'])
    if (!plugin) return

    switch (type) {
      case W3_PLUGIN_ACTIVATE:
        plugin._applyRemoteActivate(typeof payload['enabledBy'] === 'string' ? payload['enabledBy'] : '')
        break
      case W3_PLUGIN_DEACTIVATE:
        plugin._applyRemoteDeactivate()
        break
      case W3_PLUGIN_EVENT: {
        const { eventName, data, targetPeerIds } = payload
        const selfId = (this.meeting as RoomMessaging).self?.id
        // The transport may ignore the target list, so every receiver checks it too.
        if (typeof eventName !== 'string' || !Array.isArray(targetPeerIds) || !targetPeerIds.includes(selfId)) return
        plugin._deliverPluginEvent(eventName, data)
        break
      }
    }
  }
}

// ─── patchMeeting ─────────────────────────────────────────────────────────────

/**
 * Loads your plugins and replaces meeting.plugins.all and meeting.plugins.active.
 * Other properties of meeting.plugins are kept.
 */
export async function patchMeeting(
  meeting: unknown,
  config: PluginInfraConfig,
): Promise<W3PluginManager> {
  const manager = new W3PluginManager(meeting, config)
  await manager.init()

  const m = meeting as { plugins?: Record<string, unknown> }
  const plugins = m.plugins ?? {}
  plugins['all'] = manager.all
  plugins['active'] = manager.active
  if (!m.plugins) {
    Object.defineProperty(m, 'plugins', { value: plugins, writable: true, configurable: true })
  }
  return manager
}

/**
 * Initializes the optional host meeting client and patches the meeting in one call.
 *
 * Usage:
 *   const meeting = await initWithPlugins(meetingInitOptions, pluginConfig)
 */
export async function initWithPlugins(
  meetingInitOptions: Record<string, unknown>,
  pluginConfig: PluginInfraConfig,
): Promise<unknown> {
  // Loaded on demand, because the meeting client is an optional peer dependency.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let meetingClient: any

  try {
    const loaded = await import('@cloudflare/realtimekit')
    meetingClient = loaded.default ?? loaded
  } catch {
    throw new Error(
      '[plugin-core] initWithPlugins() needs the optional meeting client listed in this package\'s ' +
        'peerDependencies. Install it, or initialize the meeting yourself and call patchMeeting().',
    )
  }

  const meeting = await meetingClient.init(meetingInitOptions)
  await patchMeeting(meeting, pluginConfig)
  return meeting
}
