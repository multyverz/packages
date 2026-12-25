# `@multyverz/multiplayer-rules-sdk`

Authoring SDK, sandbox-emulating match engine, hostile-payload bot simulator, secret-leak auditor, and deterministic replay verifier for Multyverz authoritative creator multiplayer rules (`MVZ-CREATOR-MP-v1`).

* **npm:** `@multyverz/multiplayer-rules-sdk` (staged `1.0.2` for the unified npm and Bit release)
* **Bit Cloud** (live `1.0.1`) `multyverz.multiplayer/multiplayer-rules-sdk` (`@multyverz/multiplayer.multiplayer-rules-sdk`)
* **Tree-Shaking (`sideEffects: false`):** Only `defineMultiplayerRules` (a zero-overhead identity helper) enters your production `rules.bundle.mjs`; all simulation, fuzzing, and replay harnesses stay strictly in your test suite.
* **License:** `MIT`

---

## 1. Installation

```bash
npm install @multyverz/multiplayer-rules-sdk @multyverz/multiplayer-protocol
# or via Bit Cloud
bit import multyverz.multiplayer/multiplayer-rules-sdk
```

---

## 2. Authoring Authoritative Rules (`defineMultiplayerRules`)

Your rules module (`src/rules.ts`) runs inside an isolated **QuickJS-WASM** VM on the Multyverz `CreatorMatchRoom` server (`16 MiB` heap limit, `2 ms` synchronous CPU limit per call, zero network/filesystem/clock access).

```ts
import { defineMultiplayerRules } from '@multyverz/multiplayer-rules-sdk'

interface CardState {
  phase: 'waiting' | 'active' | 'done'
  deck: string[]
  hands: Record<string, string[]>
  scores: Record<string, number>
}

type CardIntent = { action: 'draw' } | { action: 'fold' }

interface PlayerView {
  phase: CardState['phase']
  myHand: string[]
  opponentCardCounts: Record<string, number>
  scores: Record<string, number>
  deckRemaining: number
}

export default defineMultiplayerRules<CardState, CardIntent, PlayerView>({
  schemaVersion: 1,
  profile: 'mp-turn-table-v1',
  minPlayers: 2,
  maxPlayers: 4,
  tickHz: 0,

  initRoom(ctx) {
    return {
      phase: 'waiting',
      deck: ctx.rng.shuffle(['S-A', 'S-K', 'H-A', 'H-K', 'D-A', 'D-K', 'C-A', 'C-K']),
      hands: {},
      scores: {},
    }
  },

  onPlayerJoin(state, player) {
    const deck = state.deck.slice()
    const drawn = deck.splice(0, 2)
    const hands = { ...state.hands, [player.playerId]: drawn }
    const scores = { ...state.scores, [player.playerId]: 0 }
    const phase = Object.keys(hands).length >= 2 ? 'active' : 'waiting'
    return { ...state, phase, deck, hands, scores }
  },

  onPlayerLeave(state, playerId) {
    const { [playerId]: _removed, ...hands } = state.hands
    return { ...state, hands }
  },

  onPlayerIntent(state, playerId, intent) {
    if (state.phase !== 'active') return state
    if (intent.action === 'draw' && state.deck.length > 0) {
      const [top, ...rest] = state.deck
      return {
        ...state,
        deck: rest,
        hands: { ...state.hands, [playerId]: [...(state.hands[playerId] ?? []), top!] },
        scores: { ...state.scores, [playerId]: (state.scores[playerId] ?? 0) + 1 },
      }
    }
    return state
  },

  // REQUIRED for hidden-information games: never leak undealt deck cards or opponent hands!
  projectForViewer(state, viewerPlayerId) {
    const opponentCardCounts: Record<string, number> = {}
    for (const [pid, cards] of Object.entries(state.hands)) {
      if (pid !== viewerPlayerId) opponentCardCounts[pid] = cards.length
    }
    return {
      phase: state.phase,
      myHand: viewerPlayerId ? (state.hands[viewerPlayerId] ?? []) : [],
      opponentCardCounts,
      scores: state.scores,
      deckRemaining: state.deck.length,
    }
  },
})
```

---

## 3. Sandbox Rules & Forbidden Globals (Forge Gauntlet `G-MP-01..06`)

The local engine uses `withSandboxGlobals` as a same-realm determinism harness during initialization, actions and viewer projection. It temporarily hides configurable globals and restores them after the call. It provides no security sandbox or CPU/RAM metering. Run only trusted rules locally. Production isolates rules in separate QuickJS-WASM runtimes.

> **Protect hidden information.** Omitting `projectForViewer` transmits the full `TState` to every connected viewer. Return only the fields each player or spectator may see.
>
> **Keep audit data private.** `engine.getLog()` and `SimulationResult` include `serverSeedHex` for local audit and replay. Never broadcast either during a live match. Share only `commitmentHex` until the reveal.
>
> **Digest limits.** `stateDigest` and `messagesDigest` are fast `cyrb53` determinism checks. They provide no cryptographic authentication or tamper protection.

* **Banned / Deleted Globals (`33` hidden ambient globals):** `Date`, `performance`, `Intl`, `eval`, `Function`, `WeakRef`, `FinalizationRegistry`, `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource`, `crypto`, `console`, `process`, `Buffer`, `require`, `window`, `document`, `navigator`, `localStorage`, `sessionStorage`, `indexedDB`, `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`, `structuredClone`, `TextEncoder`, `TextDecoder`, `URL`, `atob`, `btoa`.
* **`Math.random()` is Poisoned:** Throws `Error('Math.random() is forbidden by MVZ-PFG-v1; use ctx.rng')`. Always draw randomness from `ctx.rng.nextInt(maxExclusive)`, `ctx.rng.nextUint32()`, `ctx.rng.nextFloat01()`, or `ctx.rng.shuffle(items)`.
* **Pure JSON Return Values:** Every lifecycle hook must run synchronously (no `async` / Promises) and return a JSON-serializable object (`<= 64 KiB` for room state, `<= 32 KiB` for `projectForViewer`). Returning `undefined` or throwing inside `onPlayerIntent` cleanly rolls back that intent without corrupting room state.

---

## 4. Complete Testing & Audit API Reference

### `simulateMultiplayerMatch(options: SimulationOptions<TState, TIntent, TView>): SimulationResult<TState, TView>`

The simulator plays a seeded match and checks projections for every seat and a `null` spectator when the revision or seat count changes. It also runs your invariant and replays the log. With `hostileIntents` enabled, each bot turn has a 1 in 12 chance of being replaced by the next entry in a rotating pool of 16 hostile intent payloads. These include invalid JSON values, prose, oversized arrays, prototype keys and legal tokens for impossible moves. A short run may exercise only some of them.

#### `SimulationOptions<TState, TIntent, TView>`

| Option | Meaning |
| --- | --- |
| `rules`, `seed` | Required rules object and reproducible string seed for the room and a distinct bot stream. |
| `bot` | Required `SimulationBot<TIntent, TView>`. Receives `(view, { playerId, seatIndex, step, rng })` and returns an intent or `null` to wait. |
| `players` | Defaults to `minPlayers`. A safe integer between 1 and the room limit is required or a `RangeError` is thrown. Seats start with IDs `p1`, `p2`, etc. |
| `steps`, `stepMs` | Up to 200 steps by default. Each step advances one realtime arena tick or 250 ms for other profiles. |
| `roster` | Array of `{ step, playerId, action }`. Apply `join` or `leave` after due ticks and before bot turns, starting at step 1. |
| `hostileIntents` | Defaults to `true`. Set to `false` to run only your bot. |
| `secretsFor(state, viewerPlayerId)` | Return forbidden strings or numbers per viewer. Choose distinctive values so ordinary counters do not look like leaks. |
| `invariant(state, step)` | Throw on a broken rule during an audit. |
| `until(state)` | Return true to stop before the next step. |

`SimulationResult<TState, TView>` contains `ok` (no violations), `violations`, `stepsRun`, `finalState`, `finalViews` keyed by connected player ID, `closedReason` before simulator cleanup, `log`, `commitmentHex` and `fairnessReveal`. Without a running engine the state, log, commitment and reveal are null and views are empty. `stats` reports `acceptedIntents`, `rejectedIntents` by reason, injected `hostileIntents`, `maxStateBytes` and `maxViewBytes`. A `SimulationViolation` records `code`, `step`, `message` and optional `playerId`. Only the first per code and player is retained.

```ts
import { expect, test } from 'vitest'
import { simulateMultiplayerMatch } from '@multyverz/multiplayer-rules-sdk'
import rules from '../src/rules'

test('passes 300-step bot simulation with zero secret leaks and identical replay', () => {
  const result = simulateMultiplayerMatch({
    rules,
    seed: 'canary-seed-01',
    players: 4,
    steps: 300,
    hostileIntents: true,
    bot(view, { rng }) {
      return view.phase === 'active' && view.deckRemaining > 0 && rng.nextInt(2) === 0
        ? { action: 'draw' }
        : { action: 'fold' }
    },
    secretsFor(state, viewerPlayerId) {
      // Every undealt card and every other player's private hand cards must be absent from viewer's projection
      const hidden = [...state.deck]
      for (const [pid, hand] of Object.entries(state.hands)) {
        if (pid !== viewerPlayerId) hidden.push(...hand)
      }
      return hidden
    },
    invariant(state) {
      const seen = new Set([
        ...state.deck,
        ...Object.values(state.hands).flat(),
      ])
      if (seen.size !== 8) throw new Error('Card duplication or loss detected')
    },
  })

  expect(result.ok).toBe(true)
  expect(result.violations).toEqual([])
})
```

#### `SimulationViolationCode` Values

| Code | Meaning |
| --- | --- |
| `'invalid_rules'` | `inspectRules(rules)` rejected `schemaVersion`, `profile`, `minPlayers`/`maxPlayers`, or `tickHz`. |
| `'init_failed'` / `'join_failed'` / `'leave_failed'` / `'tick_failed'` | Lifecycle reducer threw a `ReducerError` or triggered the 3-strike tick circuit breaker. |
| `'invalid_bot_intent'` | Your `bot()` callback emitted an intent rejected by `validateCreatorIntentPayload`. |
| `'state_too_large'` / `'view_too_large'` | State exceeded `64 KiB` or viewer projection exceeded `32 KiB`. |
| `'projection_failed'` | `projectForViewer` threw or returned non-JSON. |
| `'secret_leaked'` | A value returned by `secretsFor(state, viewer)` appeared in `viewer`'s projected `TView` (including inside comma/token-joined strings or object keys). |
| `'invariant_failed'` | Your `invariant(state, step)` callback threw an error. |
| `'nondeterministic'` | `replayMatch(rules, log)` produced a different `revision`, `stateDigest`, `messagesDigest`, or `result` on re-execution. |

---

### `createMatchEngine(options: MatchEngineOptions<TState, TIntent, TView>): MatchEngine<TState, TView>`

`MatchEngineOptions` requires `rules` and a caller-generated `serverSeedHex` of 64 hex characters. Optional `roomId`, `pluginId` and `version` default to `local-room`, `local-plugin` and `0.0.0`. Set `record: false` to disable entry recording (default `true`). The optional `onMessage(playerId, message)` receives each outgoing `MatchMessage` after the action.

The local match engine (`LocalMatchEngine` behavior, exported as `MatchEngine`) tracks each seat in a **1,000 ms fixed window** starting at join and restarting on the first intent at or after expiry. Rejected intents consume window budget, including stale sequences and malformed payloads. The limit comes from the profile.

#### Actions and outcomes

`apply(action, atMs)` accepts finite, nondecreasing match milliseconds starting at zero and rounds to the nearest millisecond. Invalid or backwards time throws `RangeError`. Each `MatchAction` has one of the following forms.

| Action | Behavior |
| --- | --- |
| `{ type: 'join', playerId, displayName, clientSeed? }` | Allocates the lowest free seat. Capacity is checked first. Replacing a connected session sends `duplicate_session_replaced` to the old session. |
| `{ type: 'leave', playerId }` | Releases the seat even if the leave reducer fails. |
| `{ type: 'intent', playerId, seq, intent }` | Requires a positive safe integer `seq` greater than the last accepted value. The reducer receives a validated JSON copy. |
| `{ type: 'tick' }` | Advances one tick with `dtMs = 1000 / tickHz`. Three consecutive faults close the match with `circuit_breaker:<reason>`. |

`EngineResult` is `{ ok: true }` or `{ ok: false, reason, detail? }`. `detail` carries diagnostics for reducer faults. Failed reductions or projections leave committed state unchanged.

* `room_full` or `on_player_join_fault` rejects a join. `not_connected` rejects an absent player's leave or intent.
* `ticks_disabled` means there is no active tick handler. `room_empty` means there are no seats to tick.
* `intent_rate_limited` and `stale_or_duplicate_seq` enforce the budget and sequence checks.
* `validateCreatorIntentPayload` can return `intent_must_be_object`, `intent_depth_exceeded`, `non_finite_number`, `invalid_string_length`, `freeform_chat_string_forbidden`, `intent_array_too_large`, `non_plain_object`, `intent_too_many_keys`, `forbidden_object_key`, `unsupported_intent_type`, `intent_unserializable` or `intent_bytes_exceeded`.
* `sandbox_runtime_exception` covers throws, async results and invalid JSON. `sandbox_state_size_exceeded` and `sandbox_view_size_exceeded` enforce byte limits. Once closed, the engine returns the close reason.

#### `MatchEngine<TState, TView>` members

| Member | Meaning |
| --- | --- |
| `metadata`, `roomId`, `commitmentHex`, `closedReason` | Inspected rules, room identifier, seed commitment and nullable close reason. |
| `revision`, `tickCount` | Revision starts at 1 and increments on changed state JSON. Tick count includes faulting ticks. |
| `stateJson`, `getState()` | Serialized authoritative state and a freshly parsed copy. |
| `getPeers()`, `project(viewerPlayerId)` | Seat-ordered roster and parsed viewer projection. Use `null` for a spectator. |
| `stats` | Peak measured `maxStateBytes` and `maxViewBytes`. |
| `close(reason)` | Sends a room closure and returns the `MultiplayerFairnessReveal`. |
| `entryAt(index)`, `getLog()` | Read a zero-based entry (or `undefined`) and the private replay log. |

`MatchMessage` omits the host envelope. Its `type` selects `MP_ROOM_JOINED` (`roomId`, `selfPlayerId`, `seatIndex`, `profile`, `revision`, `peers`, `fairnessCommitmentHex`, `view`), `MP_VIEW_PATCH` (`revision`, `ackSeq`, `tick`, `view`), `MP_PEER_UPDATE` (`revision`, `peers`), `MP_INTENT_REJECTED` (`seq`, `reason`) or `MP_ROOM_CLOSED` (`reason` and optional nullable `fairnessReveal`).

### `replayMatch(rules, log, onStep?): ReplayResult`

`MatchLog` holds `roomId`, `pluginId`, `version`, `serverSeedHex` and ordered `entries`. Each `MatchLogEntry` stores `atMs`, `action`, `result`, `revision`, `stateDigest` and `messagesDigest`. Replay compares the last four fields for every entry. The optional callback receives a `ReplayStep` with `index`, `recorded`, `replayed`, `matches` and the replay `engine`. The result is `{ identical: true }` or `{ identical: false, divergedAt, expected, actual }` for the first mismatch.

### `inspectRules(rules): RulesMetadata`

Checks required hooks, `schemaVersion: 1`, known `profile`, integer `minPlayers` and `maxPlayers` within the profile and allowed `tickHz` (default 0). Positive frequencies require `onTick`. Metadata returns those settings, rounded positive `turnTimeoutMs` or `null`, `hasOnTick` and `hasProjectForViewer`. `ReducerError(kind, message)` extends `Error` with a `kind` of type `ReducerErrorKind`. Admission failures use `invalid_rules_spec`. Execution failures use `runtime_exception`, `state_size_exceeded` or `view_size_exceeded`.

### Protocol re-exports

* `defineMultiplayerRules` returns a typed `CreatorMultiplayerRules<TState, TIntent, TView>` specification. In addition to the metadata settings, provide `initRoom(ctx)`, `onPlayerJoin(state, player, ctx)`, `onPlayerLeave(state, playerId, ctx)` and `onPlayerIntent(state, playerId, intent, ctx)`. Optional hooks are `onTick(state, dtMs, ctx)` and `projectForViewer(state, viewerPlayerId)`.
* `CreatorRulesContext` contains `roomId`, `pluginId`, `version`, `tick`, `elapsedMs`, `players` and `rng` (`CreatorFairRng`, methods above). Each `CreatorRulesPlayer` has `playerId`, `displayName` and `seatIndex`. `MultiplayerPeerSummary` adds `connected`.
* `CREATOR_MP_PROFILE_SPECS` maps each `CreatorMultiplayerProfileId` to a `CreatorProfileSpec` with `id`, `mode`, `maxPlayers`, `maxIntentsPerSecond` and `allowedTickHz`. `CREATOR_MP_LIMITS` holds protocol size, time, memory and structure limits.
* `SAFE_INTENT_TOKEN_RE` permits 1 to 48 characters from `[A-Za-z0-9_.:-]`. `validateCreatorIntentPayload(intent)` returns `{ ok: true, value }` or `{ ok: false, error }` with a validation code listed above.
* `MultiplayerFairnessReveal` contains `serverSeedHex`, `serverSeedCommitmentHex`, `clientSeedTranscript` and `totalDraws`.
