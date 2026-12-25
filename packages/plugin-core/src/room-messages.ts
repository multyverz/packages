/** Room data messages shared by the plugin manager, the bridge and the store sync. */

export const W3_PLUGIN_ACTIVATE = 'W3_PLUGIN_ACTIVATE'
export const W3_PLUGIN_DEACTIVATE = 'W3_PLUGIN_DEACTIVATE'
export const W3_PLUGIN_EVENT = 'W3_PLUGIN_EVENT'
export const W3_STORE_UPDATE = 'W3_STORE_UPDATE'

type Listener = (...args: unknown[]) => void

export interface RoomMessaging {
  self?: { id?: string }
  participants?: {
    broadcastMessage?: (
      type: string,
      payload: Record<string, unknown>,
      target?: { participantIds: string[] },
    ) => unknown
    on?: (event: string, callback: Listener) => unknown
    off?: (event: string, callback: Listener) => unknown
  }
}

// The event name depends on the meeting client version.
const MESSAGE_EVENTS = ['broadcastedMessage', 'dataMessage']

/** Calls `handle` for every room message from another participant. Returns an unsubscribe function. */
export function onRoomMessage(
  meeting: RoomMessaging,
  handle: (type: string, payload: Record<string, unknown>) => void,
): () => void {
  const { participants } = meeting
  if (!participants?.on) return () => {}

  const listener: Listener = (...args) => {
    // Either ({ type, payload }) or (participant, { type, payload })
    const data = (args.length >= 2 ? args[1] : args[0]) as Record<string, unknown> | null | undefined
    if (!data || typeof data !== 'object') return
    const payload = (data['payload'] ?? data) as Record<string, unknown>
    if (!payload || typeof payload !== 'object') return
    const type = data['type'] ?? payload['type']
    if (typeof type !== 'string') return
    // Some transports echo a broadcast to its sender, which has already applied it.
    const selfId = meeting.self?.id
    if (selfId && payload['fromPeerId'] === selfId) return
    handle(type, payload)
  }

  for (const event of MESSAGE_EVENTS) participants.on(event, listener)
  return () => {
    for (const event of MESSAGE_EVENTS) participants.off?.(event, listener)
  }
}
