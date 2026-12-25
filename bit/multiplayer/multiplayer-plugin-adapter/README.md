# `@multyverz/multiplayer-plugin-adapter`

Zero-network browser iframe client for Multyverz authoritative creator multiplayer games (`MVZ-CREATOR-MP-v1`), communicating exclusively through the host `MultiplayerHostBridge` over `_multyverz` `postMessage` and automatically verifying `MVZ-PFG-v1` server-seed reveals on match close.

* **npm:** `@multyverz/multiplayer-plugin-adapter` (staged `1.0.2` for the unified npm and Bit release)
* **Bit Cloud** (live `1.0.1`) `multyverz.multiplayer/multiplayer-plugin-adapter` (`@multyverz/multiplayer.multiplayer-plugin-adapter`)
* **Runtime Dependencies:** `@multyverz/multiplayer-protocol` (`^1.0.2`)
* **Iframe Security Profile:** Designed for `sandbox="allow-scripts"` (opaque `"null"` origin) with `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`
* **License:** `MIT`

---

## 1. Architecture & Connection State Machine

Inside Multyverz and Forge Creator Studio (`ForgePrivatePreview` / `SplitPreview` / Forge Gauntlet `G-MP-04`), creator multiplayer client frames have **zero direct network access** (`fetch`, `WebSocket`, `XMLHttpRequest`, `sendBeacon`, and `RTCPeerConnection` are blocked by CSP and static Gauntlet checks).

The client communicates with the match room through the host window. `MultiplayerStatus` describes five phases.

| Current status | Event | Result |
| --- | --- | --- |
| `connecting` | Construction | Send `PLUGIN_READY` immediately and every 250 ms. A call to `join()` queues the request. |
| `connecting` | `PLUGIN_INIT` with a capabilities array | Stop retries, enter `ready`, pin a non-opaque host origin and process any queued join. |
| `ready` or `closed` | Valid `join()` with the match grant | Clear room fields and enter `joining`. |
| `joining` | Another valid `join()` | Resolve the old promise with `superseded` and send the new request. The same replacement rule applies to queued joins while connecting. |
| `playing` | Valid `join()` | Rejoin directly through `joining` with cleared room fields. Wait for the new snapshot before sending intents. |
| `joining` | Valid `MP_ROOM_JOINED` | Enter `playing`, reset rate history and resolve the pending join. |
| `playing` | `MP_VIEW_PATCH`, `MP_PEER_UPDATE` or `MP_INTENT_REJECTED` | Update the projection, roster or rejection and stay in `playing`. |
| `joining` or `playing` | `leave()` | Request departure. The host confirms with `MP_ROOM_CLOSED`. |
| Any active phase | `PLUGIN_CLOSE` or `MP_ROOM_CLOSED` | Stop retries, enter `closed` and fail any pending join. A close before initialization leaves no match grant. |

A join without `multiplayer.room.match` after the handshake enters `closed` with `multiplayer_not_granted`. Rejoining uses the existing grant. Create a new client for a fresh handshake after early closure. `destroy()` ends the client permanently, leaving its last snapshot readable.

Only messages from the parent with the matching namespace, plugin and pinned origin are processed. Multiplayer messages must match `viewId`. A host with an opaque origin uses the wildcard post target. Malformed messages are ignored, including unknown profiles, invalid counters and malformed peer lists.

---

## 2. Installation

```bash
npm install @multyverz/multiplayer-plugin-adapter @multyverz/multiplayer-protocol
# or via Bit Cloud
bit import multyverz.multiplayer/multiplayer-plugin-adapter
```

---

## 3. Quickstart

```ts
import { createMultiplayerPluginClient } from '@multyverz/multiplayer-plugin-adapter'

interface ArenaView {
  tick: number
  players: Record<string, { x: number; y: number; score: number }>
}

type ArenaIntent = { action: 'move'; dx: number; dy: number } | { action: 'dash' }

const client = createMultiplayerPluginClient<ArenaView, ArenaIntent>()

const unsubscribe = client.subscribe((state) => {
  if (state.status === 'playing' && state.view) {
    renderArena(state.view, state.selfPlayerId, state.peers)
  }
  if (state.lastRejection) {
    console.warn(`Intent #${state.lastRejection.seq} rejected: ${state.lastRejection.reason}`)
  }
  if (state.status === 'closed' && state.fairness) {
    console.log('Provably fair seed verified:', state.fairness.verified, state.fairness.reveal)
  }
})

// Safe to call immediately before PLUGIN_INIT arrives; resolves once MP_ROOM_JOINED arrives
const joined = await client.join()
if (!joined.ok) {
  console.error('Could not join match:', joined.reason)
}

// Send token-only player intent
const sent = client.send({ action: 'move', dx: 1, dy: 0 })
if (!sent.ok) {
  console.warn('Blocked locally before postMessage:', sent.error)
}
```

---

## 4. Complete API Reference

### `createMultiplayerPluginClient<TView, TIntent>(options?: MultiplayerClientOptions): MultiplayerPluginClient<TView, TIntent>`

#### `MultiplayerClientOptions`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `pluginId` | `string` | `detectPluginId(window)` | Explicit plugin identifier. Defaults to `?pluginId=`, `?plugin_id=`, `?id=` query parameter, or `window.name`. Throws `Error` if empty. |
| `viewId` | `string` | `'plugin-main'` | Logical view channel ID matched against inbound host envelopes (`(data.viewId ?? viewId) === viewId`). Keep `'plugin-main'` for standard single-frame and multi-seat `SplitPreview` compatibility. |
| `window` | `PluginWindow` | `globalThis` | Dependency-injected window stand-in (`parent.postMessage`, `location.search`, `name`, `addEventListener`, `removeEventListener`) for headless unit testing. |

---

### `MultiplayerPluginClient<TView, TIntent>` Methods

| Method | Signature | Description |
| --- | --- | --- |
| `pluginId` | `readonly string` | Resolved plugin identifier. |
| `getState()` | `() => MultiplayerClientState<TView>` | Returns a shallow-frozen snapshot with a frozen copy of the peers array. Nested objects remain shared. |
| `subscribe(cb)` | `(listener: (state: MultiplayerClientState<TView>) => void) => () => void` | Invokes `listener` after every state transition. Returns an unsubscribe function. |
| `join(opts?)` | `(options?: { matchKey?: string; clientSeed?: string }) => Promise<JoinResult>` | Queues or sends `MP_JOIN_MATCH`. Auto-generates a 128-bit cryptographic hex `clientSeed` via `crypto.getRandomValues` when omitted. Never rejects; resolves `{ ok: true }` or `{ ok: false, reason }`. |
| `send(intent)` | `(intent: TIntent) => SendResult` | Validates `intent`, checks per-profile sliding-window rate limit, increments `seq`, posts `MP_SEND_INTENT`, and returns `{ ok: true, seq }` or `{ ok: false, error }`. |
| `leave()` | `() => void` | Posts `MP_LEAVE_MATCH` when `'playing'` or `'joining'`. |
| `destroy()` | `() => void` | Calls `leave()`, stops the `PLUGIN_READY` timer, removes the `message` listener, resolves any pending `join()` with `'client_destroyed'`, and clears subscribers. |

---

### `MultiplayerClientState<TView>` & `FairnessReport`

| Field | Type | Description |
| --- | --- | --- |
| `status` | `'connecting' \| 'ready' \| 'joining' \| 'playing' \| 'closed'` | Lifecycle phase. |
| `roomId` | `string \| null` | Authoritative match room ID once joined. |
| `selfPlayerId` | `string \| null` | Pseudonymous player ID (`mvz:u...`) assigned to this seat. |
| `seatIndex` | `number \| null` | 0-indexed seat number (`0 .. maxPlayers - 1`). |
| `profile` | `CreatorMultiplayerProfileId \| null` | Active room profile (`mp-turn-table-v1`, `mp-realtime-arena-v1`, or `mp-social-stage-v1`). |
| `peers` | `readonly MultiplayerPeerSummary[]` | Connected seat roster (`{ playerId, displayName, seatIndex, connected }`). |
| `view` | `TView \| null` | Deserialized projection payload from the host. Treat it as read-only. Updated by `MP_ROOM_JOINED` or `MP_VIEW_PATCH` (out-of-order patches with `revision < state.revision` are ignored). |
| `revision` | `number` | Monotonic server state revision counter. |
| `tick` | `number` | Authoritative room tick index from latest `MP_VIEW_PATCH`. |
| `ackSeq` | `number` | Highest `seq` from this client acknowledged by the server room. |
| `lastRejection` | `{ seq: number; reason: string } \| null` | Most recent `MP_INTENT_REJECTED` notice from the room. |
| `closedReason` | `string \| null` | Terminal reason (`'multiplayer_not_granted'`, `'host_closed'`, `'match_complete'`, `'plugin_quarantined'`, etc.). |
| `fairnessCommitmentHex` | `string \| null` | Pre-committed `SHA-256(serverSeedHex)` received at `MP_ROOM_JOINED`. |
| `fairness` | `FairnessReport \| null` | Populated only when `MP_ROOM_CLOSED` supplies a reveal and `MP_ROOM_JOINED` supplied a `fairnessCommitmentHex`. `{ verified: boolean, error: FairnessFailure \| null, ownSeedIncluded: boolean, reveal: MultiplayerFairnessReveal }`. |

`MultiplayerPeerSummary` and `MultiplayerFairnessReveal` are re-exported protocol types. The latter carries `serverSeedHex`, `serverSeedCommitmentHex`, `clientSeedTranscript` and `totalDraws`. `FairnessReport.verified` checks the server seed against the original commitment. `error` is null on success or `malformed_reveal`, `seed_does_not_match_commitment` or `commitment_changed_since_join`. `ownSeedIncluded` independently checks the seat, player and seed in the transcript. A replacement player may see false because the first seed for a seat wins.

### Window and results

`PluginWindow` requires `parent.postMessage(message, targetOrigin)`, `location.search`, `name` and message `addEventListener` / `removeEventListener` methods. `detectPluginId(source)` takes just `location` and `name`. It uses the first present value in the order `pluginId`, `plugin_id`, `id`, then the window name, falling back to an empty string.

`JoinResult` resolves to `{ ok: true }` or `{ ok: false, reason }`. The local reasons are listed below. A host may also supply any `MP_ROOM_CLOSED.reason` such as `room_full`.

| Reason | When it occurs |
| --- | --- |
| `invalid_match_key`, `invalid_client_seed` | An explicit value fails `/^[A-Za-z0-9_.:-]{1,48}$/`. |
| `crypto_unavailable` | Automatic seed generation failed. An explicit valid seed bypasses generation. |
| `superseded` | A newer valid join replaced a queued or pending join. |
| `multiplayer_not_granted` | The host did not grant match access. |
| `host_closed` | The host sent `PLUGIN_CLOSE` during a pending join. |
| `client_destroyed` | The client was destroyed before or during the request. |

`SendResult` uses `{ ok: true, seq }` for a posted intent and `{ ok: false, error }` for a local failure. `seq` increases across joins. Watch `ackSeq` and `lastRejection` for the host's decision.

* `not_connected` means the client is outside `playing` or destroyed. `intent_rate_limited` means the profile limit was reached in the last 1,000 ms (sliding window).
* Shape errors include `intent_must_be_object`, `non_plain_object`, `forbidden_object_key` and `unsupported_intent_type`.
* Value errors include `non_finite_number`, `invalid_string_length` and `freeform_chat_string_forbidden`.
* Size and serialization errors include `intent_depth_exceeded`, `intent_array_too_large`, `intent_too_many_keys`, `intent_bytes_exceeded` and `intent_unserializable`.
