/**
 * @multyverz/plugin-sdk: Wire Protocol
 *
 * All messages between the plugin iframe and the host meeting client
 * use window.postMessage with these exact JSON envelopes.
 *
 * The _multyverz: true field acts as a namespace guard so we can safely
 * ignore unrelated postMessage traffic from other sources.
 */

// ─── Namespace guard ────────────────────────────────────────────────────────

export const PROTOCOL_NAMESPACE = '_multyverz' as const

// ─── Message types ───────────────────────────────────────────────────────────

export type OutboundMessageType =
  | 'PLUGIN_READY'    // iframe to host: "I loaded, send me init data"
  | 'PLUGIN_EVENT'    // iframe to host: custom event or reserved event emission
  | 'STORE_POPULATE'  // iframe to host: "give me this store's current data"
  | 'STORE_UPDATE'    // iframe to host: "I changed a store key, broadcast it"

export type InboundMessageType =
  | 'PLUGIN_INIT'        // host to iframe: initialization context (after READY)
  | 'PLUGIN_DATA'        // host to iframe: custom data from host app (sendData)
  | 'PLUGIN_CLOSE'       // host to iframe: plugin is being deactivated
  | 'PLUGIN_STATE_UPDATE' // host to iframe: internal state change
  | 'STORE_DATA'         // host to iframe: full store contents after STORE_POPULATE
  | 'STORE_UPDATE'       // host to iframe: a peer changed a store key

// ─── Outbound message shapes (iframe → host) ─────────────────────────────────

/** First message sent by the SDK after the iframe loads */
export interface PluginReadyMessage {
  type: 'PLUGIN_READY'
  pluginId: string
  [PROTOCOL_NAMESPACE]: true
}

/** Custom or reserved event emitted from the plugin to the host */
export interface PluginEventMessage {
  type: 'PLUGIN_EVENT'
  pluginId: string
  viewId: string
  eventName: string
  data?: unknown
  /** undefined = this client's host app only, string[] = these participants */
  targetPeerIds?: string[]
  [PROTOCOL_NAMESPACE]: true
}

/** Plugin requests the current contents of a named store */
export interface StorePopulateRequest {
  type: 'STORE_POPULATE'
  pluginId: string
  storeName: string
  [PROTOCOL_NAMESPACE]: true
}

/** Plugin notifies host of a local store mutation to be broadcast */
export interface StoreUpdateOutbound {
  type: 'STORE_UPDATE'
  pluginId: string
  storeName: string
  key: string
  value: unknown
  [PROTOCOL_NAMESPACE]: true
}

export type OutboundMessage =
  | PluginReadyMessage
  | PluginEventMessage
  | StorePopulateRequest
  | StoreUpdateOutbound

// ─── Inbound message shapes (host → iframe) ──────────────────────────────────

export interface PeerInfo {
  id: string
  name: string
  picture?: string
  isHost: boolean
  customParticipantId?: string
}

/** Host sends this after receiving PLUGIN_READY and it populates the SDK with meeting context */
export interface PluginInitMessage {
  type: 'PLUGIN_INIT'
  pluginId: string
  viewId: string
  /** Meeting auth token. Empty in an opaque iframe unless the host opted in. */
  authToken: string
  meetingId: string
  selfPeerId: string
  selfName: string
  /** Peer ID of whoever called plugin.activate() */
  enabledBy: string
  roomName: string
  peers: PeerInfo[]
  [PROTOCOL_NAMESPACE]: true
}

/** Host sends data from the application layer (plugin.sendData() calls) */
export interface PluginDataMessage {
  type: 'PLUGIN_DATA'
  pluginId: string
  viewId: string
  eventName: string
  data?: unknown
  [PROTOCOL_NAMESPACE]: true
}

/** Host signals that the plugin is being closed (deactivate was called) */
export interface PluginCloseMessage {
  type: 'PLUGIN_CLOSE'
  pluginId: string
  viewId: string
  [PROTOCOL_NAMESPACE]: true
}

/** Internal state update. The SDK recognizes it but does not act on it. */
export interface PluginStateUpdateMessage {
  type: 'PLUGIN_STATE_UPDATE'
  pluginId: string
  viewId: string
  state: Record<string, unknown>
  [PROTOCOL_NAMESPACE]: true
}

/** Full store snapshot sent in response to STORE_POPULATE */
export interface StoreDataMessage {
  type: 'STORE_DATA'
  pluginId: string
  storeName: string
  data: Record<string, unknown>
  [PROTOCOL_NAMESPACE]: true
}

/** A peer changed a store key. Forwarded to all local iframes */
export interface StoreUpdateInbound {
  type: 'STORE_UPDATE'
  pluginId: string
  storeName: string
  key: string
  value: unknown
  fromPeerId: string
  [PROTOCOL_NAMESPACE]: true
}

export type InboundMessage =
  | PluginInitMessage
  | PluginDataMessage
  | PluginCloseMessage
  | PluginStateUpdateMessage
  | StoreDataMessage
  | StoreUpdateInbound

// ─── Reserved event names ─────────────────────────────────────────────────────

/**
 * Names reserved by the system. Do not use them as custom event names.
 * This SDK fires 'ready' and 'closed'.
 */
export const RESERVED_EVENTS = [
  'ready',            // fired after PLUGIN_INIT is received
  'enabled',          // fired when plugin is activated for this user
  'closed',           // fired when plugin is deactivated
  'dyteStateUpdate',  // legacy wire name, kept for existing hosts and not fired by this SDK
  'toggleViewMode',   // plugin → host: toggle view-only input blocker
] as const

export type ReservedEvent = (typeof RESERVED_EVENTS)[number]

// ─── Message factory helpers ──────────────────────────────────────────────────

export function makeReadyMessage(pluginId: string): PluginReadyMessage {
  return { type: 'PLUGIN_READY', pluginId, [PROTOCOL_NAMESPACE]: true }
}

export function makeEventMessage(
  pluginId: string,
  viewId: string,
  eventName: string,
  data?: unknown,
  targetPeerIds?: string[],
): PluginEventMessage {
  const msg: PluginEventMessage = {
    type: 'PLUGIN_EVENT',
    pluginId,
    viewId,
    eventName,
    [PROTOCOL_NAMESPACE]: true,
  }
  if (data !== undefined) msg.data = data
  if (targetPeerIds !== undefined) msg.targetPeerIds = targetPeerIds
  return msg
}

export function makeStorePopulateRequest(
  pluginId: string,
  storeName: string,
): StorePopulateRequest {
  return { type: 'STORE_POPULATE', pluginId, storeName, [PROTOCOL_NAMESPACE]: true }
}

export function makeStoreUpdateOutbound(
  pluginId: string,
  storeName: string,
  key: string,
  value: unknown,
): StoreUpdateOutbound {
  return { type: 'STORE_UPDATE', pluginId, storeName, key, value, [PROTOCOL_NAMESPACE]: true }
}

// ─── Type guards ──────────────────────────────────────────────────────────────

export function ismultyverzMessage(msg: unknown): msg is InboundMessage | OutboundMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    PROTOCOL_NAMESPACE in msg &&
    (msg as Record<string, unknown>)[PROTOCOL_NAMESPACE] === true
  )
}

export function isInboundMessage(msg: unknown): msg is InboundMessage {
  if (!ismultyverzMessage(msg)) return false
  const inboundTypes: string[] = [
    'PLUGIN_INIT',
    'PLUGIN_DATA',
    'PLUGIN_CLOSE',
    'PLUGIN_STATE_UPDATE',
    'STORE_DATA',
    'STORE_UPDATE',
  ]
  return inboundTypes.includes((msg as { type: string }).type)
}
