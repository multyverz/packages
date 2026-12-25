import type { PostMessageTransport } from './transport/postmessage'
import type { PluginInitMessage, PeerInfo } from './transport/protocol'

const ROOM_EVENTS = ['peerJoined', 'peerLeft', 'newChatMessage'] as const

export type RoomEvent = (typeof ROOM_EVENTS)[number]

export const isRoomEvent = (name: string): name is RoomEvent =>
  (ROOM_EVENTS as readonly string[]).includes(name)

export type ChatMessage =
  | { type: 'text'; message: string }
  | { type: 'image'; image: File }
  | { type: 'file'; file: File }

type RoomListener = (data: unknown) => void

export class RoomAPI {
  private initData: PluginInitMessage | null = null
  private transport: PostMessageTransport
  private roomListeners = new Map<RoomEvent, Set<RoomListener>>()

  constructor(transport: PostMessageTransport) {
    this.transport = transport
  }

  /** Called by W3Plugin after PLUGIN_INIT arrives */
  _hydrate(initData: PluginInitMessage): void {
    this.initData = { ...initData, peers: [...(initData.peers ?? [])] }
  }

  // ─── Public API ─────────────────────────────────────────────────────────

  async getID(): Promise<string> {
    return this.requireInit().meetingId
  }

  async getName(): Promise<string> {
    return this.requireInit().roomName
  }

  async enabledBy(): Promise<string> {
    return this.requireInit().enabledBy
  }

  /** The participants now in the room, kept current as they join and leave. */
  async getPeers(): Promise<PeerInfo[]> {
    return [...this.requireInit().peers]
  }

  async getPeer(id?: string): Promise<PeerInfo | undefined> {
    const data = this.requireInit()
    if (!id || id === data.selfPeerId) {
      return {
        id: data.selfPeerId,
        name: data.selfName,
        isHost: false, // will be populated properly when we have role data
      }
    }
    return data.peers.find((p) => p.id === id)
  }

  async sendChatMessage(message: ChatMessage): Promise<void> {
    this.transport.sendEvent('__sendChatMessage', message)
  }

  /**
   * Sends an event from the plugin iframe up to the host application.
   * The host receives it via: pluginObject.on(eventName, callback)
   */
  emitEvent(eventName: string, data?: unknown): void {
    this.transport.sendEvent(eventName, data)
  }

  on(event: RoomEvent, callback: RoomListener): void {
    if (!this.roomListeners.has(event)) {
      this.roomListeners.set(event, new Set())
    }
    this.roomListeners.get(event)!.add(callback)
  }

  off(event: RoomEvent, callback: RoomListener): void {
    this.roomListeners.get(event)?.delete(callback)
  }

  /** Called internally when host relays room events (peerJoined etc.) */
  _emit(event: RoomEvent, data: unknown): void {
    const peer = data as PeerInfo | null | undefined
    if (this.initData && peer?.id && event !== 'newChatMessage') {
      const others = this.initData.peers.filter((p) => p.id !== peer.id)
      this.initData.peers = event === 'peerJoined' ? [...others, peer] : others
    }
    this.roomListeners.get(event)?.forEach((cb) => cb(data))
  }

  private requireInit(): PluginInitMessage {
    if (!this.initData) {
      throw new Error(
        '[multyverz/plugin-sdk] Room API called before plugin.init() resolved. ' +
          'Await MultyverzPlugin.init() before accessing room methods.',
      )
    }
    return this.initData
  }
}
