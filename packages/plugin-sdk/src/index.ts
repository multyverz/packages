/**
 * @multyverz/plugin-sdk
 *
 * Usage:
 *   import MultyverzPlugin from '@multyverz/plugin-sdk'
 *   const plugin = await MultyverzPlugin.init()
 */

export { W3Plugin as MultyverzPlugin } from './plugin'
export { W3Plugin as default } from './plugin'
export { W3Plugin } from './plugin'
/** @deprecated Use MultyverzPlugin. Kept so that existing imports keep working. */
export { W3Plugin as DytePlugin } from './plugin'

export { RoomAPI } from './room'
export { StoreManager } from './stores/index'
export { Store } from './stores/store'

export type { PluginInitConfig, PluginMetadata } from './plugin'
export type { ChatMessage, RoomEvent } from './room'
export type { PeerInfo } from './transport/protocol'
export type {
  OutboundMessage,
  InboundMessage,
  PluginInitMessage,
  PluginDataMessage,
} from './transport/protocol'

export { RESERVED_EVENTS, PROTOCOL_NAMESPACE } from './transport/protocol'
