/**
 * `@multyverz/multiplayer-plugin-adapter`
 *
 * Runs inside the creator iframe (`sandbox="allow-scripts"`, `default-src 'none'`). The iframe has no
 * network access: every message goes through `postMessage` to the Multyverz `MultiplayerHostBridge`.
 */
import {
  CREATOR_MP_PROFILE_SPECS,
  MULTIPLAYER_CAPABILITY_MATCH,
  SAFE_INTENT_TOKEN_RE,
  validateCreatorIntentPayload,
  type CreatorMultiplayerProfileId,
  type HostToPluginMultiplayerMessage,
  type MultiplayerFairnessReveal,
  type MultiplayerPeerSummary,
  type PluginToHostMultiplayerMessage,
} from '@multyverz/multiplayer.multiplayer-protocol'
import { bytesToHex, verifyFairnessReveal, type FairnessFailure } from '@multyverz/multiplayer.multiplayer-protocol'

export type { MultiplayerFairnessReveal, MultiplayerPeerSummary } from '@multyverz/multiplayer.multiplayer-protocol'

export type MultiplayerStatus = 'connecting' | 'ready' | 'joining' | 'playing' | 'closed'

export interface FairnessReport {
  /** True when the revealed seed matches the commitment received on joining. */
  readonly verified: boolean
  readonly error: FairnessFailure | null
  /**
   * Whether this player's own seed is in the transcript. It can be false in an honest match: the room
   * keeps the first seed recorded for a seat, so a player who takes over a seat contributes none.
   */
  readonly ownSeedIncluded: boolean
  readonly reveal: MultiplayerFairnessReveal
}

export interface MultiplayerClientState<TView> {
  readonly status: MultiplayerStatus
  readonly roomId: string | null
  readonly selfPlayerId: string | null
  readonly seatIndex: number | null
  readonly profile: CreatorMultiplayerProfileId | null
  readonly peers: readonly MultiplayerPeerSummary[]
  /** Deserialized projection from the host. Treat nested values as read-only. */
  readonly view: TView | null
  readonly revision: number
  readonly tick: number
  /** Sequence of the last intent the room applied. */
  readonly ackSeq: number
  readonly lastRejection: { readonly seq: number; readonly reason: string } | null
  readonly closedReason: string | null
  readonly fairnessCommitmentHex: string | null
  /** Set on a reveal if the join supplied a commitment. */
  readonly fairness: FairnessReport | null
}

export type JoinResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }
export type SendResult = { readonly ok: true; readonly seq: number } | { readonly ok: false; readonly error: string }

/** The parts of `window` the client uses. Tests can pass a stand-in. */
export interface PluginWindow {
  readonly parent: { postMessage(message: unknown, targetOrigin: string): void }
  readonly location: { readonly search: string }
  readonly name: string
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

export interface MultiplayerClientOptions {
  /** Defaults to the id in the page URL (`?id=`, `?pluginId=`) or `window.name`. */
  readonly pluginId?: string
  readonly viewId?: string
  readonly window?: PluginWindow
}

export interface MultiplayerPluginClient<TView, TIntent> {
  readonly pluginId: string
  getState(): MultiplayerClientState<TView>
  /** Calls the listener after every change. Returns the function that unsubscribes. */
  subscribe(listener: (state: MultiplayerClientState<TView>) => void): () => void
  /** Joins once the host is ready. Resolves with a reason on failure; it never rejects. */
  join(options?: { readonly matchKey?: string; readonly clientSeed?: string }): Promise<JoinResult>
  /** Validates, rate-checks and sends one intent. Nothing is sent when the result is not ok. */
  send(intent: TIntent): SendResult
  leave(): void
  destroy(): void
}

const READY_RETRY_MS = 250

export function detectPluginId(source: Pick<PluginWindow, 'location' | 'name'>): string {
  const params = new URLSearchParams(source.location.search)
  return params.get('pluginId') ?? params.get('plugin_id') ?? params.get('id') ?? source.name ?? ''
}

function randomSeed(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
}

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validPeers(peers: unknown, maxPlayers: number): peers is MultiplayerPeerSummary[] {
  if (!Array.isArray(peers) || peers.length > maxPlayers) return false
  for (const peer of peers) {
    if (!peer || typeof peer !== 'object' || !isId(peer.playerId) || typeof peer.displayName !== 'string' ||
        !isCounter(peer.seatIndex) || peer.seatIndex >= maxPlayers || typeof peer.connected !== 'boolean') return false
  }
  return true
}

function validReveal(value: unknown): value is MultiplayerFairnessReveal {
  if (!value || typeof value !== 'object') return false
  const reveal = value as Record<string, unknown>
  return typeof reveal.serverSeedHex === 'string' && typeof reveal.serverSeedCommitmentHex === 'string' &&
    typeof reveal.clientSeedTranscript === 'string' && isCounter(reveal.totalDraws)
}

export function createMultiplayerPluginClient<TView = unknown, TIntent = unknown>(
  options: MultiplayerClientOptions = {},
): MultiplayerPluginClient<TView, TIntent> {
  const win = options.window ?? (globalThis as unknown as PluginWindow)
  const pluginId = options.pluginId ?? detectPluginId(win)
  const viewId = options.viewId ?? 'plugin-main'
  if (!pluginId) throw new Error('Could not find the plugin id. Pass { pluginId } to createMultiplayerPluginClient().')

  const noRoom = {
    roomId: null,
    selfPlayerId: null,
    seatIndex: null,
    profile: null,
    peers: [],
    view: null,
    revision: 0,
    tick: 0,
    ackSeq: 0,
    lastRejection: null,
    closedReason: null,
    fairnessCommitmentHex: null,
    fairness: null,
  } as const

  let state: MultiplayerClientState<TView> = { status: 'connecting', ...noRoom }
  const listeners = new Set<(state: MultiplayerClientState<TView>) => void>()
  let hostOrigin: string | null = null
  let hostAllowsMatches = false
  let destroyed = false
  let seq = 0
  let sentAt: number[] = []
  let clientSeed = ''
  let pendingJoin: { matchKey: string | undefined; resolve: (result: JoinResult) => void } | null = null

  const getState = () => Object.freeze({ ...state, peers: Object.freeze([...state.peers]) })

  const update = (patch: Partial<MultiplayerClientState<TView>>) => {
    state = { ...state, ...patch }
    const snapshot = getState()
    for (const listener of [...listeners]) listener(snapshot)
  }

  type Unwrapped<T> = T extends unknown ? Omit<T, '_multyverz' | 'pluginId' | 'viewId'> : never
  const post = (message: Unwrapped<PluginToHostMultiplayerMessage> | { type: 'PLUGIN_READY' }) => {
    // The frame is opaque and cannot know the host origin before the first reply. Nothing sent is secret.
    win.parent.postMessage({ _multyverz: true, pluginId, viewId, ...message }, hostOrigin ?? '*')
  }

  const settleJoin = (result: JoinResult) => {
    const pending = pendingJoin
    pendingJoin = null
    pending?.resolve(result)
  }

  const startJoin = () => {
    if (!pendingJoin) return
    if (!hostAllowsMatches) {
      settleJoin({ ok: false, reason: 'multiplayer_not_granted' })
      update({ status: 'closed', closedReason: 'multiplayer_not_granted' })
      return
    }
    const joining = pendingJoin
    const { matchKey } = joining
    update({ status: 'joining', ...noRoom })
    if (pendingJoin !== joining) return
    post({ type: 'MP_JOIN_MATCH', clientSeed, ...(matchKey === undefined ? {} : { matchKey }) })
  }

  const onClosed = (reason: string, reveal: MultiplayerFairnessReveal | null) => {
    clearInterval(readyTimer)
    let fairness: FairnessReport | null = null
    if (reveal && state.fairnessCommitmentHex !== null) {
      const check = verifyFairnessReveal(reveal, state.fairnessCommitmentHex)
      fairness = {
        verified: check.ok,
        error: check.ok ? null : check.error,
        ownSeedIncluded: String(reveal.clientSeedTranscript)
          .split('|')
          .includes(`${state.seatIndex}:${state.selfPlayerId}:${clientSeed}`),
        reveal,
      }
    }
    settleJoin({ ok: false, reason })
    update({ status: 'closed', closedReason: reason, fairness })
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== (win.parent as unknown)) return
    if (hostOrigin !== null && event.origin !== hostOrigin) return
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== 'object' || data._multyverz !== true) return
    if (data.pluginId !== pluginId || (data.viewId ?? viewId) !== viewId) return

    if (data.type === 'PLUGIN_INIT') {
      if (state.status !== 'connecting' || !Array.isArray(data.capabilities) ||
          !data.capabilities.every((cap) => typeof cap === 'string')) return
      clearInterval(readyTimer)
      // An opaque or file host reports "null", which is not a valid target origin.
      hostOrigin = event.origin && event.origin !== 'null' ? event.origin : null
      hostAllowsMatches = data.capabilities.includes(MULTIPLAYER_CAPABILITY_MATCH)
      const queued = pendingJoin
      update({ status: 'ready' })
      if (pendingJoin === queued) startJoin()
      return
    }
    if (data.type === 'PLUGIN_CLOSE') {
      onClosed('host_closed', null)
      return
    }

    if (data.viewId !== viewId) return
    const message = data as unknown as HostToPluginMultiplayerMessage<TView>
    const playing = state.status === 'playing'
    switch (message.type) {
      case 'MP_ROOM_JOINED': {
        if (state.status !== 'joining' || !isId(message.roomId) || !isId(message.selfPlayerId) ||
            typeof message.profile !== 'string' || !Object.prototype.hasOwnProperty.call(CREATOR_MP_PROFILE_SPECS, message.profile) ||
            !isCounter(message.revision) || !isCounter(message.seatIndex) || message.view === undefined ||
            typeof message.fairnessCommitmentHex !== 'string' || !/^[0-9a-f]{64}$/i.test(message.fairnessCommitmentHex)) return
        const { maxPlayers } = CREATOR_MP_PROFILE_SPECS[message.profile]
        if (message.seatIndex >= maxPlayers || !validPeers(message.peers, maxPlayers)) return
        sentAt = []
        settleJoin({ ok: true })
        update({
          status: 'playing',
          roomId: message.roomId,
          selfPlayerId: message.selfPlayerId,
          seatIndex: message.seatIndex,
          profile: message.profile,
          revision: message.revision,
          peers: message.peers,
          view: message.view,
          fairnessCommitmentHex: message.fairnessCommitmentHex,
        })
        break
      }
      case 'MP_VIEW_PATCH':
        if (!playing || !isCounter(message.revision) || message.revision < state.revision ||
            !isCounter(message.ackSeq) || !isCounter(message.tick) || message.view === undefined) return
        update({ view: message.view, revision: message.revision, ackSeq: message.ackSeq, tick: message.tick })
        break
      case 'MP_PEER_UPDATE':
        if (!playing || !state.profile || !isCounter(message.revision) || message.revision < state.revision ||
            !validPeers(message.peers, CREATOR_MP_PROFILE_SPECS[state.profile].maxPlayers)) return
        update({ peers: message.peers })
        break
      case 'MP_INTENT_REJECTED':
        if (!playing || !isCounter(message.seq) || !isId(message.reason)) return
        update({ lastRejection: { seq: message.seq, reason: message.reason } })
        break
      case 'MP_ROOM_CLOSED':
        if (state.status === 'closed' || !isId(message.reason) ||
            (message.fairnessReveal != null && !validReveal(message.fairnessReveal))) return
        onClosed(message.reason, message.fairnessReveal ?? null)
        break
    }
  }

  win.addEventListener('message', onMessage)
  // The host may attach its listener after this frame has loaded, so keep announcing until it answers.
  const readyTimer = setInterval(() => post({ type: 'PLUGIN_READY' }), READY_RETRY_MS)
  post({ type: 'PLUGIN_READY' })

  const leave = () => {
    // The host answers with MP_ROOM_CLOSED, which moves the state to closed.
    if (!destroyed && (state.status === 'playing' || state.status === 'joining')) post({ type: 'MP_LEAVE_MATCH' })
  }

  return {
    pluginId,
    getState,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    join({ matchKey, clientSeed: seed } = {}) {
      if (destroyed) return Promise.resolve({ ok: false, reason: 'client_destroyed' })
      if (matchKey !== undefined && (typeof matchKey !== 'string' || !SAFE_INTENT_TOKEN_RE.test(matchKey))) {
        return Promise.resolve({ ok: false, reason: 'invalid_match_key' })
      }
      if (seed !== undefined && (typeof seed !== 'string' || !SAFE_INTENT_TOKEN_RE.test(seed))) {
        return Promise.resolve({ ok: false, reason: 'invalid_client_seed' })
      }
      try {
        clientSeed = seed ?? randomSeed()
      } catch {
        return Promise.resolve({ ok: false, reason: 'crypto_unavailable' })
      }
      settleJoin({ ok: false, reason: 'superseded' })
      return new Promise((resolve) => {
        pendingJoin = { matchKey, resolve }
        if (state.status !== 'connecting') startJoin()
      })
    },
    send(intent) {
      if (destroyed || state.status !== 'playing' || state.profile === null) return { ok: false, error: 'not_connected' }
      const checked = validateCreatorIntentPayload(intent)
      if (!checked.ok) return { ok: false, error: checked.error }
      const now = performance.now()
      sentAt = sentAt.filter((at) => now - at < 1000)
      if (sentAt.length >= CREATOR_MP_PROFILE_SPECS[state.profile].maxIntentsPerSecond) {
        return { ok: false, error: 'intent_rate_limited' }
      }
      sentAt.push(now)
      seq += 1
      post({ type: 'MP_SEND_INTENT', seq, intent: checked.value })
      return { ok: true, seq }
    },
    leave,
    destroy() {
      if (destroyed) return
      leave()
      destroyed = true
      clearInterval(readyTimer)
      win.removeEventListener('message', onMessage)
      settleJoin({ ok: false, reason: 'client_destroyed' })
      listeners.clear()
    },
  }
}
