# `@multyverz/plugin-core`

Host-side plugin manager, `_multyverz` `postMessage` iframe bridge, and real-time multi-peer `StoreSyncManager` for the Multyverz Plugin Fabric.

* **Version:** this README documents the staged release `1.0.6`. The live npm release is `1.0.5`, which lacks `W3PluginManager`, the `fetchPluginsFromServer` export, origin checks, `host:*` events, targeted events and participant relay.
* **Peer Dependencies:** one optional package, the host meeting client listed in `peerDependencies`. Only `initWithPlugins()` needs it.
* **Runtime Dependencies:** `eventemitter3` (`^5.0.1`)
* **Module Formats:** Dual ESM (`dist/index.mjs`) + CommonJS (`dist/index.js`) + TypeScript declarations (`dist/index.d.ts`)
* **License:** `MIT`

---

## 1. Architecture & Role

`@multyverz/plugin-core` runs inside the **host application window** (never inside the guest plugin iframe). It connects a host room/meeting instance and a plugin registry endpoint (`/v2/plugins/user`) to sandboxed `<iframe>` plugin views:

1. **Registry Discovery (`fetchPluginsFromServer` / `patchMeeting`):** Queries your plugin registry (`@multyverz/plugin-server` or Multyverz `/api/v2/plugins`) using a short-lived Bearer session token and materializes `W3PluginObject` instances under `meeting.plugins.all` and `meeting.plugins.active`.
2. **Iframe Handshake (`W3PostMessageBridge`):** Listens for `{ _multyverz: true, type: 'PLUGIN_READY', pluginId }` from a mounted `HTMLIFrameElement` (`event.source === iframe.contentWindow`, with the origin of the plugin's `baseURL`) and replies with `PLUGIN_INIT` containing room identity, participant roster, `viewId`, and `enabledBy`.
3. **Synchronized Stores (`StoreSyncManager`):** Maintains per-plugin named key-value stores in host memory, replicates mutations across multiple local views of the same plugin without echo loops, and broadcasts `W3_STORE_UPDATE` payloads across remote room participants.
4. **Peer Activation Sync:** Broadcasts and observes `W3_PLUGIN_ACTIVATE` and `W3_PLUGIN_DEACTIVATE` room data messages so room-wide activations open and close the same way on every client, while supporting local-only (`activateForSelf` / `deactivateForSelf`) staggered plugins.

---

## 2. Installation

```bash
npm install @multyverz/plugin-core
# or
pnpm add @multyverz/plugin-core
```

---

## 3. Quickstart

### Patching an Existing Meeting / Room Client

```ts
import { patchMeeting, type PluginInfraConfig } from '@multyverz/plugin-core'

// Your backend checks the signed-in user, then mints a short-lived token for the registry.
const { token } = await fetch('/api/plugin-session', { method: 'POST' }).then((res) => res.json())

const pluginConfig: PluginInfraConfig = {
  serverURL: 'https://plugins.example.com',
  apiKey: token,
  orgId: 'org-merced-manor',
}

const manager = await patchMeeting(meeting, pluginConfig)

// List available plugins
const allPlugins = meeting.plugins.all.toArray()
const whiteboard = meeting.plugins.all.find((p) => p.id === 'whiteboard-v1')

if (whiteboard) {
  // Listen for custom events emitted by @multyverz/plugin-sdk inside the iframe
  whiteboard.on('strokeCommitted', (payload) => {
    console.log('Stroke from plugin:', payload)
  })

  // Activate for all participants in the room
  await whiteboard.activate()

  // Mount into a sandboxed iframe element
  const iframe = document.createElement('iframe')
  iframe.sandbox.add('allow-scripts')
  const url = new URL(whiteboard.baseURL)
  url.searchParams.set('pluginId', whiteboard.id)
  iframe.src = url.href

  whiteboard.addPluginView(iframe, 'plugin-main')
  document.getElementById('stage')!.appendChild(iframe)
}

// A plugin asks for something. Your app decides whether this user may do it.
manager.on('host:enableForAll', async ({ pluginId }) => {
  if (currentUser.isHost) await manager.all.find((p) => p.id === pluginId)?.activate()
})
```

> **Never put an organization API key in browser code.** Everything in a browser bundle is public, including values that a bundler copies from `process.env`. Keep the key on your backend and give the browser a short-lived session token.

### One-Call Host Meeting Integration

```ts
import { initWithPlugins } from '@multyverz/plugin-core'

const meeting = await initWithPlugins(
  { authToken: roomAuthToken, defaults: { audio: true, video: false } },
  {
    serverURL: 'https://plugins.example.com',
    apiKey: token, // short-lived session token from your backend
    orgId: 'org-merced-manor',
  },
)
```

---

## 4. Complete API Reference

### `PluginInfraConfig`

```ts
export interface PluginInfraConfig {
  /** Base URL of your @multyverz/plugin-server or host registry (no trailing slash) */
  serverURL: string
  /** Bearer token for GET {serverURL}/v2/plugins/user. In a browser: a short-lived session token. */
  apiKey: string
  /** Sent as the X-Org-Id header when it is not empty. Also exposed as manager.orgId and plugin.orgId. */
  orgId: string
  /** When true, sends the header X-Dev-Mode: true */
  devMode?: boolean
  /** Give the meeting auth token to opaque iframes too. Default false. See Security Considerations. */
  allowOpaqueAuthToken?: boolean
}
```

### `ServerPluginRecord`

Shape returned by `GET /v2/plugins/user`:

```ts
export interface ServerPluginRecord {
  id: string
  name: string
  description: string
  picture: string
  baseURL: string
  organizationId: string
  published: boolean
  private: boolean
  staggered: boolean
  tags: string[]
  type: string
  createdAt: string
  updatedAt: string
}
```

---

### `patchMeeting(meeting: unknown, config: PluginInfraConfig): Promise<W3PluginManager>`

Creates a `W3PluginManager`, awaits `manager.init()`, attaches its lists as `meeting.plugins.all` and `meeting.plugins.active` (other properties of `meeting.plugins` are kept), and returns the manager.

### `initWithPlugins(meetingInitOptions, pluginConfig): Promise<unknown>`

Loads the optional host meeting client, initializes it with `meetingInitOptions`, runs `patchMeeting(meeting, pluginConfig)` and returns the patched `meeting`. Throws a descriptive `Error` when the optional peer dependency is not installed.

### `fetchPluginsFromServer(config: PluginInfraConfig): Promise<ServerPluginRecord[]>`

Requests `${config.serverURL}/v2/plugins/user`. Throws on a non-2xx status, and on a 2xx response whose body is not `{ data: [...] }`.

---

### `W3PluginManager`

Owns the plugins of one meeting. It is an `EventEmitter` for [host requests](#host-requests).

| Member | Type | Description |
| --- | --- | --- |
| `new W3PluginManager(meeting, config)` | constructor | Does nothing until `init()`. |
| `all`, `active` | `PluginList` | Every plugin, and the plugins that are active on this client. |
| `storeSync` | `StoreSyncManager` | The shared stores of all plugins. |
| `orgId` | `string` | The organization from the config. |
| `init()` | `() => Promise<void>` | Loads the plugins and listens to the room. If the registry is unreachable, returns an error or sends a malformed response, it logs a warning and leaves both lists empty, so the meeting itself keeps working. |
| `destroy()` | `() => void` | Stops listening to the room, disconnects every mounted view on this client, and removes the manager's listeners. |

#### Host requests

A plugin can ask the host to do something. The request is emitted on both the plugin object and the manager, and **nothing else happens**: check that this user may do it, then act. The types are exported as `PluginHostEvents` and `PluginHostRequest`.

| Event | SDK call in the iframe | Payload |
| --- | --- | --- |
| `'host:enableForUser'` | `plugin.enablePluginForUser(peerId)` | `{ pluginId, viewId, peerId }` |
| `'host:disableForUser'` | `plugin.disablePluginForUser(peerId)` | `{ pluginId, viewId, peerId }` |
| `'host:enableForAll'` | `plugin.enablePluginForAll()` | `{ pluginId, viewId }` |
| `'host:disableForAll'` | `plugin.disablePluginForAll()` | `{ pluginId, viewId }` |
| `'host:sendChatMessage'` | `plugin.room.sendChatMessage(message)` | `{ pluginId, viewId, message }` |

---

### `PluginList`

Array-like observable collection mounted on `meeting.plugins.all` and `meeting.plugins.active`.

| Member | Signature | Description |
| --- | --- | --- |
| `length` | `number` (getter) | Number of plugins in the list. |
| `toArray()` | `() => W3PluginObject[]` | Shallow copy of the underlying array. |
| `forEach` / `map` / `filter` / `find` / `some` | Standard array iteration signatures | Delegate directly to the internal `W3PluginObject[]` array. |
| `[Symbol.iterator]()` | `() => Iterator<W3PluginObject>` | Supports `for (const p of meeting.plugins.all)`. |
| `addListener(event, cb)` | `(event: string, cb: (...args: unknown[]) => void) => void` | Subscribe to `'stateUpdate'` notifications whenever items are set, added, or removed. |
| `removeListener(event, cb)` | `(event: string, cb: (...args: unknown[]) => void) => void` | Unsubscribe a `'stateUpdate'` listener. |

---

### `createW3PluginObject(serverPlugin, meeting, config, storeSync?, hooks?): W3PluginObject`

Factory producing an EventEmitter-backed plugin controller. `patchMeeting` calls it for you. The optional `hooks` (`PluginObjectHooks`) are `onActiveChange(plugin)` and `emitHostEvent(event, request)`:

| Property / Method | Type | Description |
| --- | --- | --- |
| `id`, `name`, `description`, `picture`, `baseURL`, `organizationId`, `published`, `private`, `staggered`, `tags`, `type` | Static metadata fields | Hydrated from `ServerPluginRecord`. |
| `createdAt`, `updatedAt` | `Date` | Parsed timestamps (defaults to current `Date` if absent). |
| `orgId` | `string` | The organization from `PluginInfraConfig`. |
| `active` | `boolean` | Whether this plugin is currently active locally. |
| `enabledBy` | `string` | Participant ID that activated the plugin. |
| `iframes` | `Map<string, HTMLIFrameElement>` | Mounted iframe elements keyed by `viewId`. |
| `config`, `telemetry`, `logger` | `unknown`, `{}`, `console` | Placeholders that the meeting UI kit expects. |
| `activate()` | `() => Promise<void>` | Broadcasts `W3_PLUGIN_ACTIVATE` to the room, marks the plugin active, adds it to `meeting.plugins.active`, and emits `'enabled'`. |
| `deactivate()` | `() => Promise<void>` | Broadcasts `W3_PLUGIN_DEACTIVATE` to the room, marks the plugin inactive, sends `PLUGIN_CLOSE` to all mounted views, disconnects them, removes the plugin from `meeting.plugins.active`, and emits `'closed'`. |
| `activateForSelf()` | `() => Promise<void>` | Local-only activation for staggered plugins (no room broadcast). |
| `deactivateForSelf()` | `() => void` | The same as `deactivate()` without the room broadcast. |
| `enable()`, `disable()` | `() => Promise<void>`, `() => void` | Deprecated aliases of `activateForSelf()` and `deactivateForSelf()`. |
| `addPluginView(iframe, viewId?)` | `(iframe: HTMLIFrameElement, viewId?: string) => void` | Attaches a `W3PostMessageBridge` to `iframe` (default `viewId = 'plugin-main'`), registers it with `StoreSyncManager`, and begins listening for `PLUGIN_READY`. Replaces any prior bridge sharing the same `viewId`. |
| `removePluginView(viewId?)` | `(viewId?: string) => void` | Destroys the bridge for `viewId` (default `'plugin-main'`) and removes its iframe reference. |
| `sendData(payload)` | `(payload: { eventName: string; data?: unknown }) => void` | Pushes a `PLUGIN_DATA` envelope to all mounted views of this plugin. |
| `sendIframeEvent(message)` | `(message: unknown) => void` | Compatibility alias forwarding `{ eventName, data }` to `sendData()`. |
| `on`, `off`, `once`, `emit`, `addListener`, `removeListener`, `removeAllListeners`, `prependListener`, `prependOnceListener`, `listeners`, `rawListeners`, `listenerCount`, `eventNames`, `setMaxListeners`, `getMaxListeners` | `EventEmitter` methods | See the events below. The `prepend*` methods add to the end, and the two `MaxListeners` methods have no effect. |

Members that start with `_` are internal.

#### Plugin events

| Event | Payload | When |
| --- | --- | --- |
| `'enabled'` | none | The plugin became active here. `active`, `enabledBy` and `meeting.plugins.active` are already updated. |
| `'closed'` | none | The plugin became inactive here. Its views are already disconnected. |
| `'ready'` | `{ viewId }` | A view connected and received its context. Fires again if the iframe reloads. |
| `'host:*'` | see [Host requests](#host-requests) | The plugin asked the host for something. |
| any other name | the event data | The plugin called `emit()` or `room.emitEvent()`. |

A plugin cannot fake lifecycle events: names that it sends are dropped when they are `'ready'`, `'enabled'` or `'closed'`, or start with `host:` or `__`.

#### Activation by another participant

* `W3_PLUGIN_ACTIVATE` sets `active` and `enabledBy`, adds the plugin to `meeting.plugins.active` and emits `'enabled'`. It does not mount an iframe; do that in your `'enabled'` listener. If the plugin is already active, only `enabledBy` changes.
* `W3_PLUGIN_DEACTIVATE` does the same as `deactivateForSelf()`: views get `PLUGIN_CLOSE` and are disconnected, and `'closed'` is emitted. If the plugin is already inactive and has no views, nothing happens.
* A client ignores its own broadcasts when the room echoes them.

#### Events for other participants

`plugin.emit(name, data)` in the iframe reaches only the host app on the same client. With a list of participants, `plugin.emit(name, data, peerIds)` is sent to them through the room as `W3_PLUGIN_EVENT`. Each listed participant's host app receives it as a plugin event, and their mounted views receive it as `PLUGIN_DATA`. Nobody else does, including the sender's own host app unless it is listed.

---

### `W3PostMessageBridge`

Low-level host-to-iframe `window.postMessage` transport for a single `(pluginId, viewId, iframe)` tuple.

* **Constructor:** `new W3PostMessageBridge(plugin, iframe, viewId, meeting, storeSync?, options?)`. The options (`W3PostMessageBridgeOptions`) are `allowOpaqueAuthToken` and `emitHostEvent`. `addPluginView()` creates bridges for you.
* **Inbound Validation:** Accepts a message only when it comes from `iframe.contentWindow`, has the expected origin, has `_multyverz === true`, and matches `pluginId` (and `viewId` when present). `PLUGIN_READY` may have an empty `pluginId`, because the plugin then learns its ID from `PLUGIN_INIT`.
* **Origins:** The expected origin is the origin of the plugin's `baseURL`, and every message is posted to exactly that origin. For an opaque iframe (a `sandbox` attribute without `allow-same-origin`) the expected origin is `"null"`, and messages are posted to `"*"` because such a frame cannot be addressed. If the origins do not match, the bridge logs one warning and stays disconnected.
* **Participants:** When someone joins or leaves the meeting, initialized views receive `PLUGIN_DATA` with the event name `peerJoined` or `peerLeft`. The SDK exposes these as `plugin.room.on(...)`. `PeerInfo.isHost` is always `false` in this version.
* **Outbound Methods:**
  * `connect(): void` and `destroy(): void`
  * `send(eventName: string, data?: unknown): void` (sends `PLUGIN_DATA`)
  * `sendClose(): void` (sends `PLUGIN_CLOSE`)
  * `sendStoreUpdate(storeName: string, key: string, value: unknown, fromPeerId: string): void` (sends `STORE_UPDATE`)

---

### `StoreSyncManager`

Coordinates named key-value stores (`pluginId -> storeName -> key -> value`) across local iframes and remote participants:

* `registerBridge(pluginId, viewId, bridge)` / `unregisterBridge(pluginId, viewId)`
* `getStoreSnapshot(pluginId, storeName): Record<string, unknown>`
* `applyUpdate(pluginId, storeName, key, value, fromPeerId, originViewId?)`: Updates host memory (a `value` of `undefined` deletes the key), forwards to sibling local views (skipping `originViewId` to prevent echo), and broadcasts `W3_STORE_UPDATE` over `meeting.participants.broadcastMessage`.
* `applyRemoteUpdate(pluginId, storeName, key, value, fromPeerId)`: Applies incoming peer updates and fans out to local views without re-broadcasting.
* `listenForRemoteUpdates(): () => void`: Subscribes to `meeting.participants` `'broadcastedMessage'` and `'dataMessage'` events. Returns a function that unsubscribes.

---

## 5. Security Considerations

* **Auth token:** `PLUGIN_INIT` carries the meeting auth token only to an iframe with a real origin, addressed to that origin. An opaque iframe gets an empty `authToken`, because any document shown in it could read the message. Set `allowOpaqueAuthToken: true` only if you control everything the frame can load.
* **Room messages are not proof of permission:** any participant who can broadcast in the room can activate or deactivate plugins and change shared stores. Enforce permissions in your meeting configuration.
* **Always sandbox plugin iframes:** Mount untrusted or third-party plugins with `sandbox="allow-scripts"` (omitting `allow-same-origin`) so the guest document executes in a unique opaque origin (`"null"`) and cannot read parent cookies, `localStorage`, or DOM state.
* **Authoritative multiplayer separation:** `StoreSyncManager` is a collaborative last-write-wins key-value store designed for cooperative stage tools (whiteboards, polls, media controllers). For competitive or hidden-information multiplayer games, use `@multyverz/multiplayer-rules-sdk` + `@multyverz/multiplayer-plugin-adapter` backed by the authoritative Multyverz match server.
