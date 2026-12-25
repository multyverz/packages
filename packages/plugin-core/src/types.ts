export interface PluginInfraConfig {
  /** Base URL of your plugin registry, without a trailing slash */
  serverURL: string
  /**
   * Bearer credential for the registry. In a browser this must be a short-lived session token
   * minted by your backend, never an organization-wide secret key.
   */
  apiKey: string
  /** Organization ID, sent as `X-Org-Id` when it is not empty */
  orgId: string
  /** Sends `X-Dev-Mode: true` to the registry */
  devMode?: boolean
  /**
   * Also give the meeting auth token to plugins in opaque (sandboxed, no `allow-same-origin`) iframes.
   * Such a frame has no origin to address, so whatever document it currently shows can read the token.
   * Default: false.
   */
  allowOpaqueAuthToken?: boolean
}

/** Shape returned by GET /v2/plugins/user */
export interface ServerPluginRecord {
  id: string
  name: string
  description: string
  picture: string
  /** URL the plugin iframe loads. Its origin is the only one the bridge trusts. */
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

/**
 * Requests a plugin iframe makes of the host, emitted on both the plugin object and the
 * W3PluginManager. They are requests only: check the user's permissions, then act.
 */
export interface PluginHostEvents {
  'host:enableForUser': (request: PluginHostRequest & { peerId: string }) => void
  'host:disableForUser': (request: PluginHostRequest & { peerId: string }) => void
  'host:enableForAll': (request: PluginHostRequest) => void
  'host:disableForAll': (request: PluginHostRequest) => void
  'host:sendChatMessage': (request: PluginHostRequest & { message: unknown }) => void
}

export interface PluginHostRequest {
  pluginId: string
  viewId: string
}

/** Forwards a host request to the manager */
export type EmitHostEvent = <K extends keyof PluginHostEvents>(
  event: K,
  request: Parameters<PluginHostEvents[K]>[0],
) => void
