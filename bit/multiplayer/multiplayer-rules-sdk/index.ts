/**
 * `@multyverz/multiplayer-rules-sdk`
 *
 * Import `defineMultiplayerRules` from your rules module. Everything else here is test tooling, and
 * is tree-shaken out of `rules.bundle.mjs`.
 */
export {
  CREATOR_MP_LIMITS,
  CREATOR_MP_PROFILE_SPECS,
  SAFE_INTENT_TOKEN_RE,
  defineMultiplayerRules,
  validateCreatorIntentPayload,
} from '@multyverz/multiplayer.multiplayer-protocol'
export type {
  CreatorFairRng,
  CreatorMultiplayerProfileId,
  CreatorMultiplayerRules,
  CreatorProfileSpec,
  CreatorRulesContext,
  CreatorRulesPlayer,
  MultiplayerFairnessReveal,
  MultiplayerPeerSummary,
} from '@multyverz/multiplayer.multiplayer-protocol'

export { ReducerError, inspectRules, type ReducerErrorKind, type RulesMetadata } from './reducers'
export {
  createMatchEngine,
  type EngineResult,
  type MatchAction,
  type MatchEngine,
  type MatchEngineOptions,
  type MatchLog,
  type MatchLogEntry,
  type MatchMessage,
} from './engine'
export { replayMatch, type ReplayResult, type ReplayStep } from './replay'
export {
  simulateMultiplayerMatch,
  type SimulationBot,
  type SimulationOptions,
  type SimulationResult,
  type SimulationViolation,
  type SimulationViolationCode,
} from './simulate'
