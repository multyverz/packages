import {
  CREATOR_MP_LIMITS,
  CREATOR_MP_PROFILE_SPECS,
  validateCreatorIntentPayload,
  type CreatorMultiplayerRules,
  type CreatorRulesContext,
  type CreatorRulesPlayer,
  type HostToPluginMultiplayerMessage,
  type MultiplayerFairnessReveal,
  type MultiplayerPeerSummary,
} from '@multyverz/multiplayer.multiplayer-protocol'
import { createMatchFairRng } from '@multyverz/multiplayer.multiplayer-protocol'
import { ReducerError, assertSize, callReducer, inspectRules, withSandboxGlobals, type RulesMetadata } from './reducers'

type WithoutEnvelope<T> = T extends unknown ? Omit<T, '_multyverz' | 'pluginId' | 'viewId'> : never

/** An `MP_*` host message without the envelope that the host bridge adds. */
export type MatchMessage = WithoutEnvelope<HostToPluginMultiplayerMessage>

export type MatchAction =
  | { readonly type: 'join'; readonly playerId: string; readonly displayName: string; readonly clientSeed?: string }
  | { readonly type: 'leave'; readonly playerId: string }
  | { readonly type: 'intent'; readonly playerId: string; readonly seq: number; readonly intent: unknown }
  | { readonly type: 'tick' }

export type EngineResult = { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail?: string }

export interface MatchLogEntry {
  readonly atMs: number
  readonly action: MatchAction
  readonly result: EngineResult
  readonly revision: number
  readonly stateDigest: string
  /** Digest of every message this action sent, so replays also prove identical viewer transcripts. */
  readonly messagesDigest: string
}

export interface MatchLog {
  readonly roomId: string
  readonly pluginId: string
  readonly version: string
  readonly serverSeedHex: string
  readonly entries: readonly MatchLogEntry[]
}

export interface MatchEngineOptions<TState, TIntent, TView> {
  readonly rules: CreatorMultiplayerRules<TState, TIntent, TView>
  /** 64 hex characters. The caller owns entropy; the engine never reads any. */
  readonly serverSeedHex: string
  readonly roomId?: string
  readonly pluginId?: string
  readonly version?: string
  readonly onMessage?: (playerId: string, message: MatchMessage) => void
  /** Records a replayable log. Defaults to true. */
  readonly record?: boolean
}

/** Fast 53-bit hash (cyrb53) for comparing replays. It detects bugs, not tampering. */
function digest(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    a = Math.imul(a ^ unit, 2654435761)
    b = Math.imul(b ^ unit, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, '0')
}

interface Seat {
  readonly player: CreatorRulesPlayer
  lastAckSeq: number
  windowStartedMs: number
  intentsInWindow: number
}

export interface MatchEngine<TState = unknown, TView = unknown> {
  readonly metadata: RulesMetadata
  readonly roomId: string
  readonly commitmentHex: string
  readonly closedReason: string | null
  readonly revision: number
  readonly tickCount: number
  readonly stateJson: string
  readonly stats: { readonly maxStateBytes: number; readonly maxViewBytes: number }
  getState(): TState
  getPeers(): MultiplayerPeerSummary[]
  project(viewerPlayerId: string | null): TView
  /** `atMs` is match time in milliseconds and must never decrease. */
  apply(action: MatchAction, atMs: number): EngineResult
  close(reason: string): MultiplayerFairnessReveal
  /** The recorded entry at `index`, if there is one. */
  entryAt(index: number): MatchLogEntry | undefined
  getLog(): MatchLog
}

/**
 * A synchronous, in-memory match with the semantics of the production `CreatorMatchRoom`: JSON state
 * between calls, seat allocation, sequence and rate checks, rollback on error, the three-strike tick
 * breaker and the `MVZ-PFG-v1` stream. It does not meter CPU or memory; QuickJS does that.
 */
export function createMatchEngine<TState, TIntent, TView = TState>(
  options: MatchEngineOptions<TState, TIntent, TView>,
): MatchEngine<TState, TView> {
  const { rules, onMessage } = options
  const metadata = inspectRules(rules)
  const roomId = options.roomId ?? 'local-room'
  const pluginId = options.pluginId ?? 'local-plugin'
  const version = options.version ?? '0.0.0'
  const profile = CREATOR_MP_PROFILE_SPECS[metadata.profile]
  const record = options.record ?? true
  const fair = createMatchFairRng(roomId, options.serverSeedHex)

  const seats = new Map<string, Seat>()
  const entries: MatchLogEntry[] = []
  const stats = { maxStateBytes: 0, maxViewBytes: 0 }
  let outbox: [string, MatchMessage][] = []
  let clockMs = 0
  let tick = 0
  let revision = 1
  let tickFaults = 0
  let closedReason: string | null = null

  const seated = () => [...seats.values()].sort((a, b) => a.player.seatIndex - b.player.seatIndex)

  const context = (): CreatorRulesContext =>
    Object.freeze({
      roomId,
      pluginId,
      version,
      tick,
      elapsedMs: clockMs,
      players: Object.freeze(seated().map((seat) => seat.player)),
      rng: fair.rng,
    })

  const measure = (json: string, limit: 'state' | 'view'): string => {
    const key = limit === 'state' ? 'maxStateBytes' : 'maxViewBytes'
    stats[key] = Math.max(stats[key], assertSize(json, limit))
    return json
  }

  const call = (run: () => unknown, limit: 'state' | 'view'): string => measure(callReducer(run), limit)

  let stateJson = withSandboxGlobals(() => call(() => rules.initRoom(context()), 'state'))

  const parse = () => JSON.parse(stateJson) as TState

  const projectJson = (json: string, viewer: string | null): string => {
    // Without projectForViewer the room sends the whole state to everyone.
    if (!rules.projectForViewer) return measure(json, 'view')
    return call(() => rules.projectForViewer!(JSON.parse(json) as TState, viewer), 'view')
  }

  /** Projects for every seat before committing, so an oversized or crashing view rolls back. */
  const commit = (next: string): Map<string, string> => {
    const views = new Map<string, string>()
    for (const { player } of seated()) views.set(player.playerId, projectJson(next, player.playerId))
    if (next !== stateJson) {
      stateJson = next
      revision += 1
    }
    return views
  }

  const send = (playerId: string, message: MatchMessage) => outbox.push([playerId, message])

  const sendViews = (views: Map<string, string>, skip?: string) => {
    for (const [playerId, view] of views) {
      if (playerId === skip) continue
      send(playerId, {
        type: 'MP_VIEW_PATCH',
        revision,
        ackSeq: seats.get(playerId)!.lastAckSeq,
        tick,
        view: JSON.parse(view) as unknown,
      })
    }
  }

  const getPeers = (): MultiplayerPeerSummary[] => seated().map((seat) => ({ ...seat.player, connected: true }))

  const sendPeers = (skip?: string) => {
    for (const playerId of seats.keys()) {
      if (playerId !== skip) send(playerId, { type: 'MP_PEER_UPDATE', revision, peers: getPeers() })
    }
  }

  const failure = (error: unknown): EngineResult => {
    if (!(error instanceof ReducerError)) throw error
    return { ok: false, reason: `sandbox_${error.kind}`, detail: error.message }
  }

  const removeSeat = (playerId: string): EngineResult => {
    seats.delete(playerId)
    try {
      const views = commit(call(() => rules.onPlayerLeave(parse(), playerId, context()), 'state'))
      sendPeers()
      sendViews(views)
      return { ok: true }
    } catch (error) {
      // The seat is gone either way. As in production, the previous state stands.
      sendPeers()
      return failure(error)
    }
  }

  const join = (action: Extract<MatchAction, { type: 'join' }>): EngineResult => {
    const { playerId } = action
    if (seats.size >= Math.min(profile.maxPlayers, metadata.maxPlayers)) return { ok: false, reason: 'room_full' }
    if (seats.has(playerId)) {
      send(playerId, { type: 'MP_ROOM_CLOSED', reason: 'duplicate_session_replaced', fairnessReveal: null })
      removeSeat(playerId)
    }
    const taken = new Set(seated().map((seat) => seat.player.seatIndex))
    let seatIndex = 0
    while (taken.has(seatIndex)) seatIndex += 1
    const player = Object.freeze({ playerId, displayName: action.displayName, seatIndex })
    fair.recordPlayerSeed(seatIndex, playerId, action.clientSeed)
    seats.set(playerId, { player, lastAckSeq: 0, windowStartedMs: clockMs, intentsInWindow: 0 })
    try {
      const views = commit(call(() => rules.onPlayerJoin(parse(), player, context()), 'state'))
      send(playerId, {
        type: 'MP_ROOM_JOINED',
        roomId,
        selfPlayerId: playerId,
        seatIndex,
        profile: metadata.profile,
        revision,
        peers: getPeers(),
        fairnessCommitmentHex: fair.commitmentHex,
        view: JSON.parse(views.get(playerId)!) as unknown,
      })
      sendPeers(playerId)
      sendViews(views, playerId)
      return { ok: true }
    } catch (error) {
      seats.delete(playerId)
      return { ...failure(error), reason: 'on_player_join_fault' } as EngineResult
    }
  }

  const intent = (
    action: Extract<MatchAction, { type: 'intent' }>,
    checked: ReturnType<typeof validateCreatorIntentPayload>,
  ): EngineResult => {
    const seat = seats.get(action.playerId)
    if (!seat) return { ok: false, reason: 'not_connected' }
    const seq = Number.isSafeInteger(action.seq) && action.seq >= 1 ? action.seq : 0
    const reject = (result: EngineResult): EngineResult => {
      if (!result.ok) send(action.playerId, { type: 'MP_INTENT_REJECTED', seq, reason: result.reason })
      return result
    }
    if (clockMs - seat.windowStartedMs >= 1000) {
      seat.windowStartedMs = clockMs
      seat.intentsInWindow = 0
    }
    seat.intentsInWindow += 1
    if (seat.intentsInWindow > profile.maxIntentsPerSecond) return reject({ ok: false, reason: 'intent_rate_limited' })
    if (seq <= seat.lastAckSeq) return reject({ ok: false, reason: 'stale_or_duplicate_seq' })
    if (!checked.ok) return reject({ ok: false, reason: checked.error })
    try {
      const views = commit(
        call(() => rules.onPlayerIntent(parse(), action.playerId, checked.value as TIntent, context()), 'state'),
      )
      seat.lastAckSeq = seq
      sendViews(views)
      return { ok: true }
    } catch (error) {
      return reject(failure(error))
    }
  }

  const step = (): EngineResult => {
    if (!rules.onTick || metadata.tickHz === 0) return { ok: false, reason: 'ticks_disabled' }
    if (seats.size === 0) return { ok: false, reason: 'room_empty' }
    tick += 1
    const before = revision
    try {
      const views = commit(call(() => rules.onTick!(parse(), 1000 / metadata.tickHz, context()), 'state'))
      tickFaults = 0
      if (revision !== before) sendViews(views)
      return { ok: true }
    } catch (error) {
      tickFaults += 1
      const result = failure(error)
      if (tickFaults >= CREATOR_MP_LIMITS.maxConsecutiveTickFaults) {
        shutDown(`circuit_breaker:${result.ok ? '' : result.reason}`)
      }
      return result
    }
  }

  const shutDown = (reason: string) => {
    closedReason = reason
    for (const playerId of seats.keys()) {
      send(playerId, { type: 'MP_ROOM_CLOSED', reason, fairnessReveal: fair.reveal() })
    }
  }

  const flush = (): string => {
    const messages = outbox
    outbox = []
    const messagesDigest = record ? digest(JSON.stringify(messages)) : ''
    for (const [playerId, message] of messages) onMessage?.(playerId, message)
    return messagesDigest
  }

  return {
    metadata,
    roomId,
    commitmentHex: fair.commitmentHex,
    stats,
    get closedReason() { return closedReason },
    get revision() { return revision },
    get tickCount() { return tick },
    get stateJson() { return stateJson },
    getState: parse,
    getPeers,
    project: (viewer) => withSandboxGlobals(() => JSON.parse(projectJson(stateJson, viewer)) as TView),
    apply(action, atMs) {
      if (closedReason) return { ok: false, reason: closedReason }
      if (!Number.isFinite(atMs) || atMs < clockMs) throw new RangeError('Match time must not go backwards')
      clockMs = Math.round(atMs)
      // Checked out here because the contract's validator uses TextEncoder, which the sandbox hides.
      const checked = validateCreatorIntentPayload(action.type === 'intent' ? action.intent : null)
      // One sandbox per action: it covers the reducer and every seat's projection.
      const result = withSandboxGlobals((): EngineResult => {
        switch (action.type) {
          case 'join': return join(action)
          case 'leave':
            return seats.has(action.playerId) ? removeSeat(action.playerId) : { ok: false, reason: 'not_connected' }
          case 'intent': return intent(action, checked)
          case 'tick': return step()
        }
      })
      const messagesDigest = flush()
      if (record) {
        entries.push({ atMs: clockMs, action, result, revision, stateDigest: digest(stateJson), messagesDigest })
      }
      return result
    },
    close(reason) {
      if (!closedReason) {
        shutDown(reason)
        flush()
      }
      return fair.reveal()
    },
    entryAt: (index) => entries[index],
    getLog: () => ({
      roomId,
      pluginId,
      version,
      serverSeedHex: fair.reveal().serverSeedHex,
      entries: entries.slice(),
    }),
  }
}
