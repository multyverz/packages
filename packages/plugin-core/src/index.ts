/**
 * @multyverz/plugin-core
 *
 * Host-side plugin layer. Call patchMeeting() after your meeting client has initialized
 * to serve meeting.plugins from your own registry.
 */

export type { PluginInfraConfig, ServerPluginRecord, PluginHostEvents, PluginHostRequest } from './types'
export {
  W3PluginManager,
  PluginList,
  patchMeeting,
  initWithPlugins,
  fetchPluginsFromServer,
} from './plugin-manager'
export { createW3PluginObject } from './plugin-object'
export type { W3PluginObject, PluginObjectHooks } from './plugin-object'
export { W3PostMessageBridge } from './postmessage-bridge'
export type { W3PostMessageBridgeOptions } from './postmessage-bridge'
export { StoreSyncManager } from './store-sync'
