# `@multyverz/plugin-sdk`

Zero-dependency guest iframe SDK for Multyverz stage plugins, providing room participant discovery, bidirectional host/peer events, staggered view activation, and synchronized reactive key-value stores.

* **Version:** this README documents the staged release `1.0.1`. The live npm release is `1.0.0`, which lacks the `MultyverzPlugin` named export, `destroy()`, every `init()` option except `pluginId`, the `?id=` parameter, announcement retries and origin checks.
* **Runtime Dependencies:** `0`
* **Module Formats:** Dual ESM (`dist/index.mjs`) + CommonJS (`dist/index.js`) + TypeScript declarations (`dist/index.d.ts`)
* **License:** `MIT`

---

## 1. Overview & Handshake Lifecycle

`@multyverz/plugin-sdk` runs **inside the plugin `<iframe>`** and communicates with `@multyverz/plugin-core` in the parent host window over `window.postMessage` using `_multyverz: true` JSON envelopes:

1. **Plugin ID Detection:** `W3Plugin.init(config?)` resolves `pluginId` from `config.pluginId`, URL query parameters (`?pluginId=`, `?plugin_id=`, `?id=`), or `window.name`, in that order. If none is set, the plugin learns its ID from the host.
2. **Ready Announcement:** Sends `{ _multyverz: true, type: 'PLUGIN_READY', pluginId }` to `window.parent` every `250 ms` until the host answers, closes the plugin, or `init()` times out.
3. **Context Hydration:** When the host responds with `PLUGIN_INIT`, the SDK hydrates `plugin.id`, `plugin.meetingId`, `plugin.authToken`, `plugin.enabledBy`, `plugin.room` (`RoomAPI`), and `plugin.stores` (`StoreManager`), resolves the `init()` Promise, calls `onReady`, and emits `'ready'`.
4. **Message Checks:** Only messages from `window.parent` with this plugin's ID (and view ID, when present) are accepted. The origin that sent `PLUGIN_INIT` becomes the only accepted origin, and everything after that is posted to exactly that origin.

> **Choosing the right guest SDK:**
> * Use **`@multyverz/plugin-sdk`** for collaborative room apps, media/stage widgets, shared whiteboards, and overlays.
> * Use **`@multyverz/multiplayer-plugin-adapter`** for authoritative turn-based, real-time arena (`10/20 Hz`), or social trivia games running inside an offline `default-src 'none'` iframe backed by a QuickJS-WASM `CreatorMatchRoom`.

---

## 2. Installation

```bash
npm install @multyverz/plugin-sdk
# or
pnpm add @multyverz/plugin-sdk
```

---

## 3. Quickstart

```ts
import MultyverzPlugin from '@multyverz/plugin-sdk'

async function main() {
  const plugin = await MultyverzPlugin.init()

  const self = await plugin.room.getPeer()
  const peers = await plugin.room.getPeers()
  console.log(`Connected as ${self?.name} in room ${await plugin.room.getName()} (${peers.length} peers)`)

  // Hydrate or create a synchronized key-value store across all room participants
  const boardStore = await plugin.stores.populate('canvas-state')

  boardStore.subscribe('activeTool', (tool) => {
    console.log('Active tool updated:', tool)
  })

  // Broadcast a store mutation to all local views and remote participants
  boardStore.set('activeTool', 'pen')

  // Listen for custom data pushed from the host via pluginObject.sendData(...)
  plugin.on('hostThemeChanged', (theme) => {
    console.log('Host theme:', theme)
  })

  // Emit a custom event up to the host application
  plugin.room.emitEvent('slideSelected', { index: 3 })
}

main()
```

---

## 4. Complete API Reference

### `MultyverzPlugin` (also the `default` export, and exported as `W3Plugin`)

#### Static Factory

```ts
static async init(config?: PluginInitConfig): Promise<W3Plugin>

export interface PluginInitConfig {
  /** Override automatic URL/window.name pluginId detection */
  pluginId?: string
  /** Reject when the host has not answered after this many milliseconds. Default: wait forever. */
  timeoutMs?: number
  /** Only accept this host origin. Default: the origin that sends the first PLUGIN_INIT. */
  hostOrigin?: string
  /** Called once with the plugin, just before 'ready' is emitted */
  onReady?: (plugin: W3Plugin) => void
}
```

`init()` rejects when `timeoutMs` passes, or when the host closes the plugin before it is initialized. Set `hostOrigin` when you know where your plugin is embedded, so that no other site can act as its host.

A `'ready'` listener works whenever you add it: if the plugin is already ready, the listener is called in a microtask.

#### Instance Properties

| Property | Type | Description |
| --- | --- | --- |
| `id` | `string` | Resolved `pluginId`. |
| `meetingId` | `string` | Host meeting / room session ID. |
| `authToken` | `string` | Meeting token supplied by the host. Empty in a sandboxed iframe with an opaque origin, unless the host opted in. |
| `enabledBy` | `string` | Peer ID of the participant who activated the plugin. |
| `room` | `RoomAPI` | Participant roster, room metadata, chat, and host event emitter. |
| `stores` | `StoreManager` | Synchronized named key-value store manager. |

#### Instance Methods

| Method | Signature | Description |
| --- | --- | --- |
| `emit` | `(eventName: string, data?: unknown, peerIds?: string[]) => void` | Without `peerIds`, sends an event to the host app on this client. With `peerIds`, sends it to those participants instead: to their host app, and to `on(eventName)` in their copy of the plugin. |
| `on` / `addListener` | `(eventName: string, cb: (...args: unknown[]) => void) => this` | Subscribe to inbound `PLUGIN_DATA` events or reserved lifecycle events (`'ready'`, `'closed'`). |
| `once` | `(eventName: string, cb: (...args: unknown[]) => void) => this` | One-shot event subscription. |
| `off` | `(eventName: string, cb: (...args: unknown[]) => void) => this` | Unsubscribe a specific callback. |
| `removeListeners` | `(eventName?: string) => void` | Clears listeners for `eventName`, or all listeners when omitted. |
| `getPeerInfo` | `(peerId?: string) => Promise<PeerInfo \| undefined>` | Returns `PeerInfo` for `peerId` (or the local user when omitted). |
| `getPluginInitiatorId` | `() => Promise<string>` | Resolves `this.enabledBy`. |
| `getStores` | `() => StoreManager` | Returns `this.stores`. |
| `getPluginData` | `() => Promise<PluginMetadata>` | Resolves `{ id, meetingId, enabledBy }`. |
| `enablePluginForUser` / `disablePluginForUser` | `(peerId: string) => Promise<void>` | Asks the host to open or close the plugin for one participant. |
| `enablePluginForAll` / `disablePluginForAll` | `() => Promise<void>` | Asks the host to open or close the plugin for the whole room. |
| `destroy` | `() => void` | Stops all communication with the host and removes every listener. |

The enable, disable and chat calls are requests. Their promises resolve once the request is sent, not when the host has acted on it, and the host may refuse.

---

### `RoomAPI` (`plugin.room`)

| Method | Signature | Description |
| --- | --- | --- |
| `getID()` | `() => Promise<string>` | Room / meeting ID. |
| `getName()` | `() => Promise<string>` | Human-readable room title. |
| `enabledBy()` | `() => Promise<string>` | Peer ID of the activating user. |
| `getPeers()` | `() => Promise<PeerInfo[]>` | The other participants, kept current as they join and leave: `PeerInfo` is `{ id, name, picture?, isHost, customParticipantId? }`. `isHost` is always `false` with the current host package. |
| `getPeer(id?)` | `(id?: string) => Promise<PeerInfo \| undefined>` | Lookup a participant by `id` (defaults to local participant). |
| `sendChatMessage(msg)` | `(message: ChatMessage) => Promise<void>` | Asks the host to post a text, image, or file `ChatMessage`. |
| `emitEvent(name, data?)` | `(eventName: string, data?: unknown) => void` | Emits a custom event received on the host via `pluginObject.on(eventName, cb)`. |
| `on(event, cb)` / `off(event, cb)` | `(event: RoomEvent, cb: (data: unknown) => void) => void` | Listen to `'peerJoined'` and `'peerLeft'` (with a `PeerInfo`), or `'newChatMessage'`. The host package does not relay chat by itself: the last one fires when the host app calls `sendData({ eventName: 'newChatMessage', data })`. |

---

### `StoreManager` (`plugin.stores`) & `Store`

```ts
const store: Store = await plugin.stores.populate('scoreboard')
```

* **`StoreManager.populate(storeName: string): Promise<Store>`**: Sends `STORE_POPULATE` to the host, awaits `STORE_DATA`, hydrates the `Store`, and caches it for subsequent calls.
* **`StoreManager.get(storeName: string): Store | undefined`**: Synchronous lookup of an already-populated store.
* **`StoreManager.getAll(): Record<string, Store>`**: Snapshot dictionary of all populated stores.

#### `Store` Methods

| Method | Signature | Description |
| --- | --- | --- |
| `name` | `readonly string` | Store identifier. |
| `get(key)` | `(key: string) => unknown` | Reads current local value for `key`. |
| `getAll()` | `() => Record<string, unknown>` | Shallow clone of all key-value pairs in this store. |
| `set(key, value)` | `(key: string, value: unknown) => void` | Updates local value, fires local subscribers, and sends `STORE_UPDATE` to broadcast across peers. Setting `undefined` deletes the key. |
| `delete(key)` | `(key: string) => void` | Removes `key` here and for every peer. Subscribers get `undefined`. |
| `clear()` | `() => void` | Deletes every key in the store and notifies subscribers/peers. |
| `subscribe(key, cb)` | `(key: string, cb: (value: unknown) => void) => () => void` | Subscribes to mutations on a single `key`. Returns an unsubscribe function. |
| `subscribeAll(cb)` | `(cb: (key: string, value: unknown) => void) => () => void` | Subscribes to all key changes in this store. Returns an unsubscribe function. |

---

## 5. Wire Protocol Exports & Reserved Events

`@multyverz/plugin-sdk` exports its wire constants and TypeScript message unions for custom host harnesses and unit tests:

* **`PROTOCOL_NAMESPACE`**: `'_multyverz'`
* **`RESERVED_EVENTS`**: read-only array of names that you must not use for custom events: `'ready'`, `'enabled'`, `'closed'`, `'toggleViewMode'`, and one legacy state-update name. This SDK fires only `'ready'` and `'closed'`. Names that start with `__` or `host:` are reserved too.
* **Exported Types:** `PluginInitConfig`, `PluginMetadata`, `ChatMessage`, `RoomEvent`, `PeerInfo`, `OutboundMessage`, `InboundMessage`, `PluginInitMessage`, `PluginDataMessage`.
* **Exported Classes:** `MultyverzPlugin` (`default`, `W3Plugin`), `RoomAPI`, `StoreManager`, `Store`. You get instances from `init()`; do not construct them yourself. One more deprecated alias of `MultyverzPlugin` remains so that existing imports keep working.
