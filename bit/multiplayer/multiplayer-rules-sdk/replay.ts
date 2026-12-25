import type { CreatorMultiplayerRules } from '@multyverz/multiplayer.multiplayer-protocol'
import { createMatchEngine, type MatchEngine, type MatchLog, type MatchLogEntry } from './engine'

export interface ReplayStep<TState, TView> {
  readonly index: number
  /** The entry as recorded. */
  readonly recorded: MatchLogEntry
  /** The entry as produced by this replay. */
  readonly replayed: MatchLogEntry
  readonly matches: boolean
  readonly engine: MatchEngine<TState, TView>
}

export type ReplayResult =
  | { readonly identical: true }
  | { readonly identical: false; readonly divergedAt: number; readonly expected: MatchLogEntry; readonly actual: MatchLogEntry }

/**
 * Runs a recorded log again and compares the outcome, state digest and message digest of every step.
 * Comparison covers the whole log; `divergedAt` is the first step that differs.
 */
export function replayMatch<TState, TIntent, TView = TState>(
  rules: CreatorMultiplayerRules<TState, TIntent, TView>,
  log: MatchLog,
  onStep?: (step: ReplayStep<TState, TView>) => void,
): ReplayResult {
  const engine = createMatchEngine({
    rules,
    roomId: log.roomId,
    pluginId: log.pluginId,
    version: log.version,
    serverSeedHex: log.serverSeedHex,
  })
  let result: ReplayResult = { identical: true }
  for (const [index, recorded] of log.entries.entries()) {
    const outcome = engine.apply(recorded.action, recorded.atMs)
    // A replay that already closed records nothing more, so describe the refusal instead.
    const replayed = engine.entryAt(index) ?? { ...recorded, result: outcome, stateDigest: '', messagesDigest: '' }
    const matches =
      replayed.revision === recorded.revision &&
      replayed.stateDigest === recorded.stateDigest &&
      replayed.messagesDigest === recorded.messagesDigest &&
      JSON.stringify(replayed.result) === JSON.stringify(recorded.result)
    if (!matches && result.identical) {
      result = { identical: false, divergedAt: index, expected: recorded, actual: replayed }
    }
    onStep?.({ index, recorded, replayed, matches, engine })
  }
  return result
}
