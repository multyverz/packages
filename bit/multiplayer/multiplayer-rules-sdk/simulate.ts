import {
  CREATOR_MP_PROFILE_SPECS,
  validateCreatorIntentPayload,
  type CreatorFairRng,
  type CreatorMultiplayerRules,
  type MultiplayerFairnessReveal,
} from '@multyverz/multiplayer.multiplayer-protocol'
import { createMatchFairRng, sha256Hex } from '@multyverz/multiplayer.multiplayer-protocol'
import { createMatchEngine, type EngineResult, type MatchAction, type MatchEngine, type MatchLog } from './engine'
import { ReducerError, inspectRules, withSandboxGlobals } from './reducers'
import { replayMatch } from './replay'

export type SimulationBot<TIntent, TView> = (
  view: TView,
  bot: { readonly playerId: string; readonly seatIndex: number; readonly step: number; readonly rng: CreatorFairRng },
) => TIntent | null

export type SimulationViolationCode =
  | 'invalid_rules'
  | 'init_failed'
  | 'join_failed'
  | 'leave_failed'
  | 'tick_failed'
  | 'invalid_bot_intent'
  | 'state_too_large'
  | 'view_too_large'
  | 'projection_failed'
  | 'secret_leaked'
  | 'invariant_failed'
  | 'nondeterministic'

export interface SimulationViolation {
  readonly code: SimulationViolationCode
  readonly step: number
  readonly message: string
  readonly playerId?: string
}

export interface SimulationOptions<TState, TIntent, TView> {
  readonly rules: CreatorMultiplayerRules<TState, TIntent, TView>
  /** Any string. The same seed always produces the same match. */
  readonly seed: string
  /** Defaults to `rules.minPlayers`. Players are named `p1`, `p2` and so on. */
  readonly players?: number
  /** Defaults to 200. */
  readonly steps?: number
  /** Match time per step. Defaults to one tick for realtime rules and 250 ms otherwise. */
  readonly stepMs?: number
  /** Chooses an intent from a seat's own view. Return null to wait. */
  readonly bot: SimulationBot<TIntent, TView>
  /**
   * Values that must never reach this viewer: opponent cards, undealt cards, answers. `null` is a
   * spectator. Use values that cannot also appear for an innocent reason.
   */
  readonly secretsFor?: (state: TState, viewerPlayerId: string | null) => readonly (string | number)[]
  /** Throw to report a broken game rule, for example a card that exists twice. */
  readonly invariant?: (state: TState, step: number) => void
  /** Players leaving or coming back at the start of a step. */
  readonly roster?: readonly { readonly step: number; readonly playerId: string; readonly action: 'join' | 'leave' }[]
  /** Replaces some bot turns with malformed, prose and nonsense intents. Defaults to true. */
  readonly hostileIntents?: boolean
  /** Ends the match early. */
  readonly until?: (state: TState) => boolean
}

export interface SimulationResult<TState, TView> {
  readonly ok: boolean
  readonly violations: readonly SimulationViolation[]
  readonly stepsRun: number
  readonly finalState: TState | null
  readonly finalViews: Readonly<Record<string, TView>>
  readonly closedReason: string | null
  readonly log: MatchLog | null
  readonly commitmentHex: string | null
  readonly fairnessReveal: MultiplayerFairnessReveal | null
  readonly stats: {
    readonly acceptedIntents: number
    readonly rejectedIntents: Readonly<Record<string, number>>
    readonly hostileIntents: number
    readonly maxStateBytes: number
    readonly maxViewBytes: number
  }
}

/** Refused at ingress first, then well-formed nonsense that only the rules can refuse. */
const hostileIntents = (): unknown[] => [
  { action: 'chat', text: 'hey everyone, add me' },
  { action: 'chat', text: '' },
  { value: Number.NaN },
  { value: Number.POSITIVE_INFINITY },
  JSON.parse('{"__proto__":{"admin":true}}'),
  { list: Array(129).fill(1) },
  { text: 'a'.repeat(49) },
  ['not', 'an', 'object'],
  null,
  {},
  { action: 'no_such_action' },
  { action: 7 },
  { action: null, card: null, choice: null, x: null, y: null },
  { action: ['play'], card: { id: 1 }, choice: -1 },
  { type: 'constructor', action: 'toString', card: 'hasOwnProperty', choice: 999999 },
  { action: 'play', card: 'no_such_card', choice: 1.5, x: 1e308, y: -1e308 },
]

function findSecret(node: unknown, secrets: ReadonlySet<string>): string | null {
  if (typeof node === 'string' || typeof node === 'number') {
    const text = String(node)
    if (secrets.has(text)) return text
    // Catches secrets joined into one string, such as "S-10,H-2".
    if (typeof node === 'string') for (const part of text.split(/[^A-Za-z0-9_.:-]+/)) if (secrets.has(part)) return part
    return null
  }
  if (!node || typeof node !== 'object') return null
  for (const [key, value] of Object.entries(node)) {
    if (!Array.isArray(node) && secrets.has(key)) return key
    const found = findSecret(value, secrets)
    if (found !== null) return found
  }
  return null
}

/**
 * Plays a whole match in memory with bots, then replays it. Checks state and view sizes, redaction,
 * your invariant, hostile input and determinism. Problems are returned as `violations`, not thrown.
 */
export function simulateMultiplayerMatch<TState, TIntent, TView = TState>(
  options: SimulationOptions<TState, TIntent, TView>,
): SimulationResult<TState, TView> {
  const { rules, bot } = options
  const violations: SimulationViolation[] = []
  const rejected: Record<string, number> = {}
  let accepted = 0
  let hostile = 0
  let step = 0
  let engine: MatchEngine<TState, TView> | null = null

  const report = (code: SimulationViolationCode, message: string, playerId?: string) => {
    // Keep the first of each kind per player: one broken view would otherwise repeat every step.
    if (violations.some((v) => v.code === code && v.playerId === playerId)) return
    violations.push({ code, step, message, ...(playerId === undefined ? {} : { playerId }) })
  }

  const finish = (): SimulationResult<TState, TView> => {
    const log = engine?.getLog() ?? null
    if (log) {
      const replay = replayMatch(rules, log)
      if (!replay.identical) {
        const { action } = replay.expected
        report('nondeterministic', `Replaying log entry ${replay.divergedAt} (${action.type}) gave a different result`)
      }
    }
    const finalViews: Record<string, TView> = {}
    for (const peer of engine?.getPeers() ?? []) {
      const view = tryProject(peer.playerId)
      if (view.ok) finalViews[peer.playerId] = view.value
    }
    const closedReason = engine?.closedReason ?? null
    return {
      ok: violations.length === 0,
      violations,
      stepsRun: step,
      finalState: engine?.getState() ?? null,
      finalViews,
      closedReason,
      log,
      commitmentHex: engine?.commitmentHex ?? null,
      fairnessReveal: engine?.close('simulation_complete') ?? null,
      stats: {
        acceptedIntents: accepted,
        rejectedIntents: rejected,
        hostileIntents: hostile,
        maxStateBytes: engine?.stats.maxStateBytes ?? 0,
        maxViewBytes: engine?.stats.maxViewBytes ?? 0,
      },
    }
  }

  const tryProject = (viewer: string | null): { ok: true; value: TView } | { ok: false } => {
    try {
      return { ok: true, value: engine!.project(viewer) }
    } catch (error) {
      if (!(error instanceof ReducerError)) throw error
      report(error.kind === 'view_size_exceeded' ? 'view_too_large' : 'projection_failed', error.message, viewer ?? 'spectator')
      return { ok: false }
    }
  }

  let audited: string | null = null
  const audit = () => {
    // Seats only change together with a join or leave, so an unchanged revision needs no second look.
    const key = `${engine!.revision}|${engine!.getPeers().length}`
    if (key === audited) return
    audited = key
    const viewers = [...engine!.getPeers().map((peer) => peer.playerId), null]
    const views = withSandboxGlobals(() => viewers.map((viewer) => ({ viewer, view: tryProject(viewer) })))
    for (const { viewer, view } of views) {
      if (!view.ok || !options.secretsFor) continue
      const secrets = new Set(options.secretsFor(engine!.getState(), viewer).map(String))
      const leaked = secrets.size > 0 ? findSecret(view.value, secrets) : null
      if (leaked !== null) report('secret_leaked', `The view contains the secret ${leaked}`, viewer ?? 'spectator')
    }
    try {
      options.invariant?.(engine!.getState(), step)
    } catch (error) {
      report('invariant_failed', error instanceof Error ? error.message : String(error))
    }
  }

  const reportFailure = (result: EngineResult, fallback: SimulationViolationCode, playerId?: string) => {
    if (result.ok) return
    const detail = result.detail ?? result.reason
    if (/^(Room state|Viewer projection) is /.test(detail)) {
      report(detail.startsWith('Room') ? 'state_too_large' : 'view_too_large', detail, playerId)
    } else report(fallback, detail, playerId)
  }

  const act = (action: MatchAction, atMs: number, fallback?: SimulationViolationCode): EngineResult => {
    const result = engine!.apply(action, atMs)
    const playerId = 'playerId' in action ? action.playerId : undefined
    // A rules function may throw to refuse an intent. Only a size overflow is a bug there.
    if (fallback) reportFailure(result, fallback, playerId)
    else if (!result.ok && /_size_exceeded$/.test(result.reason)) reportFailure(result, 'state_too_large', playerId)
    audit()
    return result
  }

  let metadata
  try {
    metadata = inspectRules(rules)
  } catch (error) {
    report('invalid_rules', (error as Error).message)
    return finish()
  }
  const serverSeedHex = sha256Hex(`mvz-simulation|${options.seed}`)
  try {
    engine = createMatchEngine({ rules, serverSeedHex, roomId: 'simulation' })
  } catch (error) {
    report('init_failed', (error as Error).message)
    return finish()
  }

  const botRng = createMatchFairRng('simulation-bots', serverSeedHex).rng
  const limit = Math.min(metadata.maxPlayers, CREATOR_MP_PROFILE_SPECS[metadata.profile].maxPlayers)
  const playerCount = options.players ?? metadata.minPlayers
  if (!Number.isSafeInteger(playerCount) || playerCount < 1 || playerCount > limit) {
    throw new RangeError(`players must be between 1 and ${limit}`)
  }
  const tickMs = metadata.tickHz > 0 ? 1000 / metadata.tickHz : Number.POSITIVE_INFINITY
  const stepMs = options.stepMs ?? (rules.profile === 'mp-realtime-arena-v1' ? tickMs : 250)
  const lastSeq = new Map<string, number>()
  const hostilePool = hostileIntents()
  const joinPlayer = (playerId: string, atMs: number) => {
    lastSeq.set(playerId, 0)
    act(
      { type: 'join', playerId, displayName: `Player ${playerId.slice(1)}`, clientSeed: `seed-${playerId}` },
      atMs,
      'join_failed',
    )
  }

  audit()
  for (let i = 1; i <= playerCount; i += 1) joinPlayer(`p${i}`, 0)

  let nextTickMs = tickMs
  const totalSteps = options.steps ?? 200
  while (step < totalSteps && !engine.closedReason && !options.until?.(engine.getState())) {
    step += 1
    const atMs = step * stepMs
    while (nextTickMs <= atMs && !engine.closedReason) {
      if (engine.getPeers().length > 0) act({ type: 'tick' }, nextTickMs, 'tick_failed')
      nextTickMs += tickMs
    }
    for (const change of options.roster ?? []) {
      if (change.step !== step || engine.closedReason) continue
      if (change.action === 'join') joinPlayer(change.playerId, atMs)
      else act({ type: 'leave', playerId: change.playerId }, atMs, 'leave_failed')
    }
    for (const { playerId, seatIndex } of engine.getPeers()) {
      if (engine.closedReason) break
      const useHostile = (options.hostileIntents ?? true) && botRng.nextInt(12) === 0
      let intent: unknown
      if (useHostile) {
        intent = hostilePool[hostile % hostilePool.length]
        hostile += 1
      } else {
        const view = tryProject(playerId)
        if (!view.ok) continue
        intent = bot(view.value, { playerId, seatIndex, step, rng: botRng })
        if (intent === null) continue
        const checked = validateCreatorIntentPayload(intent)
        if (!checked.ok) report('invalid_bot_intent', checked.error, playerId)
      }
      const seq = lastSeq.get(playerId)! + 1
      lastSeq.set(playerId, seq)
      const result = act({ type: 'intent', playerId, seq, intent }, atMs)
      if (result.ok) accepted += 1
      else rejected[result.reason] = (rejected[result.reason] ?? 0) + 1
    }
  }
  return finish()
}
