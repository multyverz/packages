# `@multyverz/multiplayer-protocol`

Zero-dependency wire contract, profile specifications, hostile-payload validators, Ed25519 admission ticket claims, and pure synchronous `MVZ-PFG-v1` commit-reveal primitives (`./fairness`) for the Multyverz Creator Multiplayer Platform (`MVZ-CREATOR-MP-v1`).

* **npm:** `@multyverz/multiplayer-protocol` (staged `1.0.2` for the unified npm and Bit release)
* **Bit Cloud** (live `1.0.1`) `multyverz.multiplayer/multiplayer-protocol` (`@multyverz/multiplayer.multiplayer-protocol`)
* **Subpath Exports:** `.` (wire schemas & validators) and `./fairness` (pure TypeScript `SHA-256`, `HMAC-SHA256`, 32-bit rejection-sampled RNG, and commit-reveal verifier)
* **Runtime Dependencies:** `0`
* **Environments:** Browser opaque iframes, Node.js `>= 20`, authoritative rooms, QuickJS-WASM isolates, and Forge Gauntlet validators
* **Contract Lock:** The monorepo repository-sync check `pnpm --filter @multyverz/multiplayer-protocol run contract:check` compares the SHA-256 of `src/contract.ts` (LF line endings) with `contract.lock.json`. The script and source live in the repository only. The tarball includes the lock and has no CLI.
* **License:** `MIT`

---

The root `validateCreatorIntentPayload` measures UTF-8 with `TextEncoder`, available in Node, browsers and host validators. The `./fairness` entry point has zero `TextEncoder` dependency and can run inside the rules runtime.

## 1. Platform Invariants Enforced by Protocol

1. **Free-Play / Non-Wagering Boundary (v1):** Creator match schemas carry zero `VLT`, `UPX`, or wallet balance fields. Creator reducers cannot mutate player financial ledgers.
2. **Token-Only Intents (Zero Unmoderated Freeform Chat):** Every string key and string value inside a player intent must match `SAFE_INTENT_TOKEN_RE` (`/^[A-Za-z0-9_.:-]{1,48}$/`). Spaces, sentences, and prose strings are rejected at ingress with `'freeform_chat_string_forbidden'`.
3. **Profile-Scoped Capacity & Rate Limits (`CREATOR_MP_PROFILE_SPECS`):** Strict seat ceilings, tick rates, and per-player intent rate limits per game archetype.
4. **Dual-Artifact Attestation & Provable Fairness (`MVZ-PFG-v1`):** Admission tickets pin `rulesSha256`, and match randomness derives deterministically from pre-committed `SHA-256(serverSeedHex)` + canonical per-seat `clientSeedTranscript` via `HMAC-SHA256`.

---

## 2. Installation

```bash
npm install @multyverz/multiplayer-protocol
# or via Bit Cloud
bit import multyverz.multiplayer/multiplayer-protocol
```

---

## 3. Root Entrypoint API Reference (`@multyverz/multiplayer-protocol`)

### Protocol Constants

| Constant | Value | Purpose |
| --- | --- | --- |
| `MULTIPLAYER_PROTOCOL_VERSION` | `1` | Wire protocol version tag (`v: 1`). |
| `MULTIPLAYER_TICKET_ISSUER` | `'multyverz-api'` | Expected `iss` claim on Ed25519 room admission tickets. |
| `MULTIPLAYER_TICKET_AUDIENCE` | `'multyverz-colyseus'` | Expected `aud` claim on Ed25519 room admission tickets. |
| `MULTIPLAYER_CAPABILITY_MATCH` | `'multiplayer.room.match'` | Required host capability grant in `PLUGIN_INIT` to join matches. |
| `MULTIPLAYER_CAPABILITY_SCORES` | `'multiplayer.persistence.scores'` | Optional capability grant for integer score persistence. |
| `SAFE_INTENT_TOKEN_RE` | `/^[A-Za-z0-9_.:-]{1,48}$/` | Token regex enforced on all intent object keys, string values, `matchKey`, and `clientSeed`. |

---

### Tickets and administrative requests

* `MultiplayerRoomKind` accepts `world_zone`, `creator_match` or `sandbox`.
* `MultiplayerTicketClaims` describes the signed admission payload. Check `v`, `iss` and `aud` against the constants above. Consume the UUID `jti` once. `sub` is the public player ID, `name` the display name and nullable `uid` the server-only account subject. `roomKind` scopes the ticket, `authorityEpoch` fences handoffs and `iat` / `exp` set the lifetime. Optional scope fields are `zoneId`, `venueId`, `installationId`, `pluginId`, `version`, `profile`, `rulesSha256` and `matchKey`. This type performs no signature verification.
* `InternalEvictRequest` carries `issuedAt` and `reason` (`banned`, `removed` or `session_revoked`), with optional `accountId`, `playerId` and nullable `venueId`.
* `InternalQuarantinePluginRequest` carries `pluginId`, optional nullable `version`, `reason` and `issuedAt`.

### `CREATOR_MP_PROFILE_SPECS`

Each `CreatorMultiplayerProfileId` maps to a `CreatorProfileSpec` with its `id` and the four settings below.

```ts
export type CreatorMultiplayerProfileId =
  | 'mp-turn-table-v1'
  | 'mp-realtime-arena-v1'
  | 'mp-social-stage-v1'
```

| Profile ID | `mode` | `maxPlayers` | `maxIntentsPerSecond` | `allowedTickHz` | Target Game Archetypes |
| --- | --- | --- | --- | --- | --- |
| `mp-turn-table-v1` | `'turn_based'` | `8` | `5` / sec | `[0, 1]` | Card games, board games, turn-based tactics, dice |
| `mp-realtime-arena-v1` | `'realtime_tick'` | `16` | `20` / sec | `[10, 20]` | Real-time arenas, 1v1 combat (`@multyverz/combat`), sports |
| `mp-social-stage-v1` | `'turn_based'` | `32` | `8` / sec | `[0, 1, 5]` | Live trivia, audience voting, party stage games |

---

### `CREATOR_MP_LIMITS`

| Limit Key | Value | Enforcement Layer |
| --- | --- | --- |
| `maxTicketTtlSeconds` | `45` (`45 s`) | Single-use `jti` Ed25519 join ticket expiry (`server/multiplayerAuthRouter.ts`). |
| `maxRulesBundleBytes` | `524,288` (`512 KiB`) | Uncompressed `rules.bundle.mjs` size cap. |
| `maxRulesCompressedBytes` | `131,072` (`128 KiB`) | Compressed rules artifact size cap. |
| `maxSandboxMemoryBytes` | `16,777,216` (`16 MiB`) | Hard QuickJS-WASM runtime heap ceiling per room isolate. |
| `maxCallCpuMs` | `2` (`2 ms`) | Maximum synchronous guest CPU budget per reducer / tick invocation. |
| `maxConsecutiveTickFaults` | `3` | Three-strike circuit breaker closing a faulting room with `circuit_breaker:*`. |
| `maxStateJsonBytes` | `65,536` (`64 KiB`) | Maximum UTF-8 byte length of serialized room state `TState`. |
| `maxViewerStateJsonBytes` | `32,768` (`32 KiB`) | Maximum UTF-8 byte length of serialized per-viewer projection `TPlayerView`. |
| `maxIntentJsonBytes` | `4,096` (`4 KiB`) | Maximum UTF-8 byte length of serialized player `TIntent`. |
| `maxIntentDepth` | `8` | Maximum nested object/array depth in `TIntent`. |
| `maxIntentArrayLength` | `128` | Maximum array elements per array in `TIntent`. |
| `maxIntentObjectKeys` | `32` | Maximum keys per object in `TIntent`. |
| `maxIntentTokenLength` | `48` | Maximum character length of any string token or key in `TIntent`. |
| `emptyRoomDisposeMs` | `30,000` (`30 s`) | Grace period before an empty room disposes. |
| `idleRoomDisposeMs` | `900,000` (`15 min`) | Idle match room disposal timeout. |

---

### `validateCreatorIntentPayload(intent: unknown): ValidationResult<unknown>`

Recursively validates untrusted player intents before they reach QuickJS guest memory and returns a clean JSON-roundtripped plain object on `{ ok: true, value }`, or `{ ok: false, error }` with one of these deterministic rejection codes:

| Error Code | Trigger Condition |
| --- | --- |
| `'intent_must_be_object'` | Root payload is `null`, primitive, or an `Array`. |
| `'intent_depth_exceeded'` | Nesting depth exceeds `8`. |
| `'non_finite_number'` | Contains `NaN`, `Infinity`, or `-Infinity`. |
| `'invalid_string_length'` | Any string value is empty (`""`) or longer than `48` characters. |
| `'freeform_chat_string_forbidden'` | Any string contains whitespace or characters outside `[A-Za-z0-9_.:-]`. |
| `'intent_array_too_large'` | Any array has length `> 128`. |
| `'non_plain_object'` | Object prototype is neither `Object.prototype` nor `null` (for example class instances, `Map`, `Date`). |
| `'intent_too_many_keys'` | Any object has `> 32` keys. |
| `'forbidden_object_key'` | Object contains `__proto__`, `constructor`, `prototype`, or a key failing `SAFE_INTENT_TOKEN_RE`. |
| `'unsupported_intent_type'` | Contains functions, `Symbol`, `BigInt`, or `undefined` properties. |
| `'intent_unserializable'` | `JSON.stringify` threw after structural checks. |
| `'intent_bytes_exceeded'` | UTF-8 JSON representation exceeds `4,096` bytes. |

---

### `validateWorldMovementInput(raw: unknown): ValidationResult<WorldMovementInput>`

Both validators return `ValidationResult<T>`, either `{ ok: true, value: T }` or `{ ok: false, error: string }`. Movement validation returns a normalized `WorldMovementInput`. All bounds are inclusive.

| Input | Accepted values and output | Error |
| --- | --- | --- |
| Packet | Non-null object excluding arrays | `invalid_input_object` |
| `seq` | Safe integer 1 through `0x7fffffff` | `invalid_seq` |
| `moveX` | Finite number from -1.0001 to 1.0001 | `invalid_move_x` |
| `moveZ` | Same range. Vectors longer than one are scaled to unit length. | `invalid_move_z` |
| `yaw` | Finite radians from -4π to 4π, wrapped to [-π, π] | `invalid_yaw` |
| `buttons` | Safe integer 0 to 255. Bit 0 is sprint, bit 1 is jump. Missing or null defaults to 0. | `invalid_buttons` |
| `clientTimeMs` | Finite number at least 0. Missing or null defaults to 0. | `invalid_client_time` |

### Rules and projections

`defineMultiplayerRules(spec)` returns its input with `CreatorMultiplayerRules<TState, TIntent, TPlayerView = TState>` typing. Set `schemaVersion: 1`, `profile`, `minPlayers`, `maxPlayers` and optionally `tickHz` and `turnTimeoutMs`. Return the next state synchronously from `initRoom(ctx)`, `onPlayerJoin(state, player, ctx)`, `onPlayerLeave(state, playerId, ctx)`, `onPlayerIntent(state, playerId, intent, ctx)` and optional `onTick(state, dtMs, ctx)`. Use `projectForViewer(state, viewerPlayerId)` to redact private data, including for a `null` spectator.

* `CreatorRulesContext` supplies `roomId`, `pluginId`, `version`, `tick`, `elapsedMs`, `players` and `rng`.
* `CreatorRulesPlayer` contains `playerId`, `displayName` and `seatIndex`. `MultiplayerPeerSummary` also includes boolean `connected`.
* `CreatorFairRng` supplies `nextUint32()`, `nextFloat01()` in [0, 1), unbiased `nextInt(maxExclusive)` and `shuffle(items)`, which returns a shuffled copy.
* `MultiplayerFairnessReveal` includes `serverSeedHex`, `serverSeedCommitmentHex`, `clientSeedTranscript` and `totalDraws` (raw draws).

---

### Host-Iframe `postMessage` Unions

Every message carries `_multyverz: true` and `pluginId: string`:

* **Plugin -> Host (`PluginToHostMultiplayerMessage`):**
  * `MP_JOIN_MATCH`: `{ _multyverz: true, pluginId, viewId?, type: 'MP_JOIN_MATCH', matchKey?, clientSeed? }`
  * `MP_SEND_INTENT`: `{ _multyverz: true, pluginId, viewId?, type: 'MP_SEND_INTENT', seq: number, intent: unknown }`
  * `MP_LEAVE_MATCH`: `{ _multyverz: true, pluginId, viewId?, type: 'MP_LEAVE_MATCH' }`
* **Host -> Plugin (`HostToPluginMultiplayerMessage<TPlayerView>`):**
  * `MP_ROOM_JOINED`: `{ _multyverz: true, pluginId, viewId, type: 'MP_ROOM_JOINED', roomId, selfPlayerId, seatIndex, profile, revision, peers, fairnessCommitmentHex, view }`
  * `MP_VIEW_PATCH`: `{ _multyverz: true, pluginId, viewId, type: 'MP_VIEW_PATCH', revision, ackSeq, tick, view }`
  * `MP_PEER_UPDATE`: `{ _multyverz: true, pluginId, viewId, type: 'MP_PEER_UPDATE', revision, peers }`
  * `MP_INTENT_REJECTED`: `{ _multyverz: true, pluginId, viewId, type: 'MP_INTENT_REJECTED', seq, reason }`
  * `MP_ROOM_CLOSED`: `{ _multyverz: true, pluginId, viewId, type: 'MP_ROOM_CLOSED', reason, fairnessReveal? }`

---

## 4. Fairness Subpath API (`@multyverz/multiplayer-protocol/fairness`)

Pure synchronous TypeScript implementation of `SHA-256`, `HMAC-SHA256`, and `MVZ-PFG-v1` 32-bit rejection sampling that runs identically in Node, browsers, and QuickJS-WASM with zero platform crypto imports:

```ts
import {
  createMatchFairRng,
  verifyFairnessReveal,
  recomputeUint32Draw,
  createFairRngFromSource,
  sha256Hex,
  hmacSha256,
} from '@multyverz/multiplayer-protocol/fairness'
```

### Commit-Reveal Formula (`CreatorMatchRoom` Exact Match)
* **Pre-commitment (`MP_ROOM_JOINED.fairnessCommitmentHex`):**
  `commitmentHex = SHA-256(utf8(serverSeedHex.toLowerCase()))`
* **Client Seed Transcript (`clientSeedTranscript`):**
  Sorted ascending by `seatIndex`, formatted as `${seatIndex}:${playerId}:${sanitizedClientSeed}` joined by `'|'` (or `'empty'` before any seat joins). The first seed recorded for a seat is immutable for the match.
* **Draw `i` (`0`-indexed):**
  `drawUint32[i] = BigEndianUint32(HMAC-SHA256(key = hexToBytes(serverSeedHex), message = utf8("${roomId}|${transcriptAtDraw}|${i}"))[0..3])`
* **Unbiased Range Mapping (`nextInt(maxExclusive)`):**
  Uses strict 32-bit rejection sampling (`limit = 2^32 - (2^32 % maxExclusive)`), retrying whenever `candidate >= limit` so modulo bias is strictly zero.
* **Post-Match Verification (`verifyFairnessReveal(reveal, commitmentHexAtJoin)`):**
  Always compare against the `fairnessCommitmentHex` captured at `MP_ROOM_JOINED` time. Returns `{ ok: true }` or `{ ok: false, error: 'malformed_reveal' | 'seed_does_not_match_commitment' | 'commitment_changed_since_join' }`.

### Streams and verification

`createMatchFairRng(roomId, serverSeedHex)` accepts 64 hex characters and returns a `MatchFairRng`. Generate the secret seed outside this module. Publish `commitmentHex` before play and keep the seed private until the match ends.

| Member or function | Behavior |
| --- | --- |
| `recordPlayerSeed(seatIndex, playerId, rawClientSeed?)` | Saves only the first seed for the seat. |
| `getClientSeedTranscript()`, `getTotalDraws()` | Read the current transcript and the next raw `drawIndex`. |
| `rng`, `createFairRngFromSource(nextRaw)` | Both expose `CreatorFairRng`. The latter wraps a caller-supplied uint32 source. `nextInt` accepts integer bounds 1 through 2^32. `nextInt(1)` returns `0` without advancing `drawIndex`. |
| `reveal()` | Returns the current `MultiplayerFairnessReveal`. |
| `verifyFairnessReveal(reveal, commitmentHexAtJoin)` | Validates the seed format and hashes lowercase seed text. `FairnessVerification` is the success or error union above. `FairnessFailure` names its three error codes. This verifies the server commitment only. |
| `recomputeUint32Draw(roomId, serverSeedHex, transcriptAtDraw, drawIndex)` | Returns one raw draw. Supply a nonempty match ID and combined client seed transcript, 64 hex seed characters and a nonnegative safe integer index. Use `empty` before any seat joins, then the transcript in effect at each draw. Invalid strings throw `TypeError` and invalid indices throw `RangeError`. |

### Byte and seed helpers

* `utf8Bytes(text)` returns a `Uint8Array` and encodes lone surrogates as U+FFFD.
* `bytesToHex(bytes)` produces lowercase hex. `hexToBytes(hex)` decodes pairs of hex digits or throws `TypeError`.
* `sha256(message)` and `hmacSha256(key, message)` take byte arrays and return 32 bytes. `sha256Hex(text)` hashes UTF-8 text and returns lowercase hex.
* `sanitizeClientSeed(raw, fallbackPlayerId)` trims and retains up to 48 token characters. Missing or empty results become `seed_` followed by up to 32 token characters from the fallback ID.
