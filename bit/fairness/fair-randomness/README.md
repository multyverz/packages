# `@multyverz/fair-randomness`

Isomorphic cryptographic verifier, deterministic canonical JSON serializer, domain-separated `MVZ-FAIRNESS-SIG-v1` Ed25519 signing preimages, counter-mode `HMAC-SHA256` byte stream, 32-bit rejection-sampled uniform integer and shuffle primitives, independent `BLS12-381` League of Entropy `drand` quicknet beacon verification, and hash-linked audit-chain verification implementing the **Multyverz Provably Fair & Anti-Cheat Gaming Standard (`MVZ-PFG-v1`)**.

* **Staged Release Version:** `1.0.2`
* **Registry Status:** Live on Bit Cloud at `multyverz.fairness/fair-randomness@1.0.1` (`@multyverz/fairness.fair-randomness@1.0.1`); staged at `1.0.2` for synchronized npm (`@multyverz/fair-randomness@1.0.2`) and Bit Cloud publication after pre-publish sign-off.
* **Subpath Exports:** `.` (full runtime, verifier, and vector API) and `./vectors` (normative test vectors and public Ed25519 test fixture key)
* **Runtime Dependencies:** `@noble/curves` (`1.9.1`, imported dynamically as `@noble/curves/bls12-381` for threshold `BLS12-381` G1 short-signature verification of League of Entropy `drand` quicknet pulses; Ed25519, `SHA-256`, and `HMAC-SHA256` use pure TypeScript and native WebCrypto `globalThis.crypto.subtle`)
* **Environments:** Browser (`globalThis.crypto.subtle` + `@noble/curves/bls12-381`), Node.js `>= 20`, Vercel Functions, Forge Gauntlet workers, and authoritative multiplayer rooms
* **License:** `Apache-2.0`

---

## 1. Security Boundary & Purpose

`@multyverz/fair-randomness` contains **pure deterministic math and zero-trust public verification logic**:

* **Included in this package:** Pre-commitment `SHA-256` verification, canonical client-seed combination, `drand` quicknet future-round selection and `BLS12-381` G1 pulse signature verification, counter-mode `HMAC-SHA256` byte streams, unbiased 32-bit rejection sampling (`limit = 2^32 - (2^32 % maxExclusive)`), in-place Fisher-Yates shuffles, Ed25519 public-key signature verification over `CommitmentEnvelope` / `AcceptedActionEnvelope` / `SettlementReceiptEnvelope`, deterministic `DeterministicRulesEvaluator` payout replay, hash-linked `AuditChainEntry` verification, and pre-signed public verification fixtures (`examples/verify-completed-spin.mjs`).
* **Kept strictly on the host server (never in published package files):** Live server-seed generation, `HKDF-SHA256 + AES-256-GCM` encrypted seed custody, host Ed25519 private signing keys, and PostgreSQL `Velt` (`VLT`) minor-unit ledger transactions.

---

## 2. Installation

Once the staged `1.0.2` release is published to npm and Bit Cloud:

```bash
npm install @multyverz/fair-randomness
# or via Bit Cloud (1.0.1 currently live; 1.0.2 staged)
bit import multyverz.fairness/fair-randomness
```

---

## 3. Quickstart: Zero-Trust Settlement Receipt Verification in Browser or Node

```ts
import {
  canonicalSha256Hex,
  verifySettlementReceipt,
  verifyAuditChain,
  type DeterministicRulesEvaluator,
  type HostVerificationKeySet,
  type SettlementReceiptEnvelope,
} from '@multyverz/fair-randomness'

interface SlotsRulesConfig {
  reels: number
  stopsPerReel: number
}

const verificationKeys: HostVerificationKeySet = await fetch('/api/fairness/keys').then((r) => r.json())
const receipt: SettlementReceiptEnvelope = await fetch(`/api/fairness/receipts/${roundId}`).then((r) => r.json())
const rulesArtifact: SlotsRulesConfig = { reels: 5, stopsPerReel: 32 }

// Pure deterministic rules evaluator reproducing every RNG draw and integer VLT minor-unit payout
const slotsEvaluator: DeterministicRulesEvaluator<SlotsRulesConfig> = {
  rulesConfigDigest(rules) {
    return canonicalSha256Hex(rules)
  },
  evaluate({ stream, acceptedAction, rules }) {
    const stops = Array.from({ length: rules.reels }, (_, reel) =>
      stream.nextUniformInt(rules.stopsPerReel, `reel_${reel}`),
    )
    const payoutMinor = computePaytableMinor(stops, acceptedAction.wagerMinor, acceptedAction.actionPayload)
    return { outcome: { stops }, payoutMinor }
  },
}

const result = await verifySettlementReceipt({
  receipt,
  rulesArtifact,
  evaluator: slotsEvaluator,
  verificationKeys,
  expectedGameId: 'video-slots',
})

if (!result.valid) {
  throw new Error(`Fairness verification failed (${result.errorCode}): ${result.errorDetail}`)
}
console.log('Verified outcome:', result.recomputedOutcome, 'Payout (minor VLT):', result.recomputedPayoutMinor)
```

---

## 4. Complete API Reference

Every symbol below is exported from the root entrypoint `@multyverz/fair-randomness`. Normative test vectors are also available via the `@multyverz/fair-randomness/vectors` subpath.

### 4.1 Canonical JSON & Domain-Separated Signing (`canonicalJson.ts`)

| Export | Kind | Signature / Definition | Description |
| --- | --- | --- | --- |
| `canonicalizeJson` | Function | `(value: unknown) => string` | Deterministic RFC 8785 / JCS subset serializer. Sorts object keys lexicographically in **UTF-16 code-unit order** (`Array.prototype.sort()`), normalizes `-0` to `'0'`, omits object properties whose value is `undefined`, and throws `TypeError` on `undefined` at the root or inside arrays, `BigInt`, non-finite numbers (`NaN`, `Infinity`, `-Infinity`), functions, or symbols. |
| `canonicalSha256Hex` | Function | `(value: unknown) => string` | Synchronous lowercase 64-char `SHA-256` hex digest over `canonicalizeJson(value)`. |
| `canonicalSha256HexWebCrypto` | Function | `(value: unknown) => Promise<string>` | Async native WebCrypto `crypto.subtle.digest('SHA-256', ...)` digest over `canonicalizeJson(value)`. |
| `formatFairnessSigningPayload` | Function | `(domain: FairnessSignatureDomain, unsignedEnvelope: unknown) => string` | Returns the domain-separated UTF-8 string preimage `` `MVZ-FAIRNESS-SIG-v1|${domain}|${canonicalizeJson(unsignedEnvelope)}` `` signed by host Ed25519 keys. |
| `FairnessSignatureDomain` | Type | `'commitment' \| 'accepted-action' \| 'settlement-receipt' \| 'audit-checkpoint'` | Domain tags preventing cross-envelope signature replay across commitments, accepted actions, terminal receipts, and audit checkpoints. |

---

### 4.2 Counter-Mode `HMAC-SHA256` Stream & Unbiased Sampling (`stream.ts`)

Implements `MVZ-PFG-v1` Sections 2.2, 2.3, and 2.4 byte-for-byte:

* **Base Stream Message (`formatFairStreamMessage`):**
  `${gameId}|${venueId}|${installationId}|r:${roundNumber}|${combinedClientSeed}|${beaconTag}`
* **Beacon Tag (`formatBeaconTag`):**
  `drand:${beaconRound}:${beaconRandomness}` when `beaconRound !== null && Boolean(beaconRandomness)`, otherwise `'drand:offline'`.
* **Counter-Block Derivation (`counter = 0, 1, 2, ...`):**
  `block[counter] = HMAC-SHA256(key = utf8(serverSeed), message = utf8("${baseMessage}|ctr:${counter}"))` (`32` bytes per counter block; note the literal `|ctr:` delimiter before the decimal counter).
* **`FairByteStream` Methods:**
  * `readonly baseMessage: string`: Canonical base stream message for the round.
  * `readonly beaconTag: string`: Canonical beacon tag (`drand:<round>:<hex>` or `drand:offline`).
  * `nextUint32(): number`: Reads the next 4-byte big-endian unsigned 32-bit integer (`0 .. 4294967295`), refilling a fresh 32-byte `|ctr:${counter}` block whenever fewer than 4 bytes remain.
  * `nextUniformInt(maxExclusive: number, tag?: string): number`: Validates integer `1 <= maxExclusive <= 0x1_0000_0000` (throws `RangeError` otherwise). When `maxExclusive === 1`, records `{ step, tag, maxExclusive: 1, value: 0, rejections: 0 }` and returns `0` **without consuming bytes from the underlying `HMAC-SHA256` stream**. For `maxExclusive >= 2`, computes `limit = 0x1_0000_0000 - (0x1_0000_0000 % maxExclusive)`, rejects any `uint32 >= limit` (zero modulo bias), records `{ step, tag, maxExclusive, value, rejections }`, and returns `uint32 % maxExclusive`.
  * `nextFloat01(): number`: Returns `nextUint32() / 0x1_0000_0000` in `[0, 1)` with 32-bit resolution (consumes `4` stream bytes).
  * `nextGaussianApprox(): number`: Deterministic zero-mean, unit-variance **4-sample Irwin-Hall normal approximation** `(u0 + u1 + u2 + u3 - 2.0) * 1.7320508075688772` (`sqrt(3)`), bounded on `[-2 * sqrt(3), +2 * sqrt(3)]`, consuming four `nextFloat01()` draws (`16` stream bytes).
  * `shuffleInPlace<T>(items: T[]): T[]`: In-place canonical Fisher-Yates shuffle iterating `i = items.length - 1` down to `1` with `j = nextUniformInt(i + 1, "shuffle_" + i)`.
  * `blocksConsumed(): number`: Number of 32-byte `HMAC-SHA256` blocks derived so far.
  * `draws(): DrawStepRecord[]`: Defensive shallow copies of all `DrawStepRecord` entries recorded by `nextUniformInt`.

| Export | Kind | Signature | Description |
| --- | --- | --- | --- |
| `createFairByteStream` | Function | `(ctx: FairStreamContext) => FairByteStream` | Creates a stateful counter-mode `FairByteStream` (throws `TypeError` if `serverSeed` is empty). |
| `deriveStreamBlocksWebCrypto` | Function | `(serverSeed: string, baseMessage: string, blockCount: number) => Promise<Uint8Array[]>` | Derives `blockCount` counter blocks (`${baseMessage}\|ctr:${ctr}`) through native WebCrypto `crypto.subtle.sign('HMAC', ...)`. |
| `combineClientSeeds` | Function | `(participants: ReadonlyArray<ClientSeedParticipant>) => string` | Validates non-empty `playerId` and `isValidClientSeed(clientSeed)`, sorts by `(seatIndex ?? 9999, playerId.localeCompare(..., 'en'))`, and joins `${playerId}:${clientSeed}` with `'\|'` (returns `'house-solo'` when `participants.length === 0`). |
| `formatSubstreamClientSeed` | Function | `(combinedClientSeed: string, rollSeq: number) => string` | Formats multi-turn substream seed `${combinedClientSeed}:seq:${rollSeq}` (requires integer `rollSeq >= 1`). |
| `formatBeaconTag` | Function | `(ctx: { beaconRound: number \| null; beaconRandomness: string \| null }) => string` | Returns `` `drand:${beaconRound}:${beaconRandomness}` `` or `'drand:offline'`. |
| `formatFairStreamMessage` | Function | `(ctx: Omit<FairStreamContext, 'serverSeed'>) => string` | Formats the base stream message (requires integer `roundNumber >= 1`). |
| `isValidClientSeed` | Function | `(seed: unknown) => seed is string` | Validates against `CLIENT_SEED_REGEX` (`/^[a-zA-Z0-9._:-]{1,64}$/`). |
| `selectFutureDrandQuicknetRound` | Function | `(acceptCutoffMs: number, futureRoundOffsetPeriods?: number) => number` | Selects the `k`-th (`k = futureRoundOffsetPeriods`, `default = 1`) quicknet pulse scheduled strictly after `acceptCutoffMs` (`R = floor((cutoffSec - genesis) / 3) + 1 + k`), so `(k - 1) * 3,000 ms < drandQuicknetRoundUnixMs(R) - acceptCutoffMs <= k * 3,000 ms` (use `k >= 2` to guarantee `> 3,000 ms` lead time). |
| `drandQuicknetRoundUnixMs` | Function | `(round: number) => number` | Exact emission timestamp in Unix ms for `drand` quicknet `round >= 1`. |
| `formatSettlementKey` | Function | `(params: { installationId: string; gameId: string; roundNumber: number; playerId: string }) => string` | Deterministic idempotency key `${installationId}:${gameId}:r${roundNumber}:${playerId}`. |
| `FairStreamContext` | Interface | `{ serverSeed, gameId, venueId, installationId, roundNumber, combinedClientSeed, beaconRound, beaconRandomness }` | Input context for `createFairByteStream`. |
| `ClientSeedParticipant` | Interface | `{ playerId: string; seatIndex: number \| null; clientSeed: string }` | Participant entry for `combineClientSeeds`. |

---

### 4.3 Typed Proof Envelopes & Protocol Constants (`envelopes.ts`)

| Export | Kind | Value / Definition |
| --- | --- | --- |
| `SUPPORTED_PROTOCOL_PROFILES` | Constant | `readonly ['mvz-pfg-v1', 'mvz-pfg-managed-commit-v1', 'mvz-pfg-managed-drand-v1']` |
| `FairnessProtocolProfile` | Type | `'mvz-pfg-v1' \| 'mvz-pfg-managed-commit-v1' \| 'mvz-pfg-managed-drand-v1'` |
| `ManagedRoundTerminalStatus` | Type | `'SETTLED' \| 'VOIDED'` |
| `DRAND_QUICKNET_CHAIN_HASH` | Constant | `'52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971'` |
| `DRAND_QUICKNET_GENESIS_UNIX_SEC` | Constant | `1692803367` |
| `DRAND_QUICKNET_PERIOD_SEC` | Constant | `3` |
| `DRAND_QUICKNET_PUBLIC_KEY_HEX` | Constant | 96-byte G2 threshold public key (`192` lowercase hex chars) |
| `AUDIT_GENESIS_HASH` | Constant | `'0'.repeat(64)` |
| `CLIENT_SEED_REGEX` | Constant | `/^[a-zA-Z0-9._:-]{1,64}$/` |
| `BeaconSelectionPolicy` | Interface | `{ mode: 'offline-commit-reveal' \| 'drand-quicknet-future-round', chainHash, periodSec, futureRoundOffsetPeriods, timeoutMs }` |
| `BeaconEvidence` | Interface | `{ provider: 'drand-quicknet' \| 'offline-commit-reveal', chainHash, round, randomness, signature, publishedAtMs }` |
| `UnsignedCommitmentEnvelope` | Interface | Pre-round `v: 1` commitment fields prior to attaching `hostSignature`. |
| `CommitmentEnvelope` | Interface | `UnsignedCommitmentEnvelope & { hostSignature: string }` |
| `UnsignedAcceptedActionEnvelope<TActionPayload>` | Interface | Frozen player action, wager (`currency: 'VLT'`), `combinedClientSeed`, and `commitmentDigest` prior to attaching `hostSignature`. |
| `AcceptedActionEnvelope<TActionPayload>` | Interface | `UnsignedAcceptedActionEnvelope<TActionPayload> & { hostSignature: string }` |
| `DrawStepRecord` | Interface | `{ step: number; tag: string; maxExclusive: number; value: number; rejections: number }` |
| `DrawTranscriptEnvelope` | Interface | `{ v: 1; baseMessage: string; beaconTag: string; beaconEvidence: BeaconEvidence; draws: DrawStepRecord[]; blocksConsumed: number }` |
| `UnsignedSettlementReceiptEnvelope<TOutcome, TActionPayload>` | Interface | Terminal `SETTLED` or `VOIDED` receipt fields prior to attaching `hostSignature`. |
| `SettlementReceiptEnvelope<TOutcome, TActionPayload>` | Interface | `UnsignedSettlementReceiptEnvelope<TOutcome, TActionPayload> & { hostSignature: string }` |
| `AuditChainEntry` | Interface | Hash-linked per-round audit ledger entry (`index`, `prevHash`, `entryHash`, seeds, beacon, digests, wager/payout totals). |
| `HostVerificationKey` | Interface | `{ kid: string; alg: 'Ed25519'; publicKeyHex: string; publicKeySpkiBase64?: string; status: 'active' \| 'retired'; createdAtMs: number; retiredAtMs: number \| null }` |
| `HostVerificationKeySet` | Interface | `{ version: 1; keys: HostVerificationKey[] }` |
| `FairByteStream` | Interface | Counter-mode deterministic byte stream and unbiased sampler contract. |
| `DeterministicRulesEvaluator<TRules, TOutcome, TActionPayload>` | Interface | `{ rulesConfigDigest(rules: TRules): string; evaluate(input: { stream, acceptedAction, rules }): { outcome: TOutcome; payoutMinor: number } }` |

---

### 4.4 Offline Receipt, Quicknet Pulse, Digest & Audit-Chain Verifiers (`verifier.ts`)

| Export | Kind | Signature | Description |
| --- | --- | --- | --- |
| `verifySettlementReceipt` | Function | `<TRules, TOutcome, TActionPayload>(options: VerifySettlementReceiptOptions<TRules, TOutcome, TActionPayload>) => Promise<VerifyReceiptResult<TOutcome>>` | Standalone zero-network-call WebCrypto verifier for `SETTLED` and `VOIDED` managed game receipts. |
| `verifyQuicknetPulse` | Function | `(round: number, signatureHex: string, randomnessHex: string) => Promise<boolean>` | Verifies `SHA-256(signatureBytes) === randomnessHex` and validates the unchained G1 `BLS12-381` short signature over `SHA-256(uint64_be(round))` against `DRAND_QUICKNET_PUBLIC_KEY_HEX`. |
| `verifyAuditChain` | Function | `(entries: ReadonlyArray<AuditChainEntry>) => { valid: boolean; failedIndex: number \| null; reason: string \| null }` | Verifies contiguous `0..N-1` indices, `prevHash -> entryHash` linkage starting at `AUDIT_GENESIS_HASH`, and per-entry canonical `SHA-256` integrity. |
| `stripCommitmentSignature` | Function | `(env: CommitmentEnvelope) => UnsignedCommitmentEnvelope` | Returns a shallow copy of `CommitmentEnvelope` without `hostSignature`. |
| `stripAcceptedActionSignature` | Function | `<T>(env: AcceptedActionEnvelope<T>) => UnsignedAcceptedActionEnvelope<T>` | Returns a shallow copy of `AcceptedActionEnvelope` without `hostSignature`. |
| `stripSettlementReceiptSignature` | Function | `<TOutcome, TAction>(env: SettlementReceiptEnvelope<TOutcome, TAction>) => UnsignedSettlementReceiptEnvelope<TOutcome, TAction>` | Returns a shallow copy of `SettlementReceiptEnvelope` without `hostSignature`. |
| `computeCommitmentDigest` | Function | `(env: UnsignedCommitmentEnvelope \| CommitmentEnvelope) => string` | Canonical `SHA-256` hex digest of the unsigned commitment payload. |
| `computeAcceptedActionDigest` | Function | `<T>(env: UnsignedAcceptedActionEnvelope<T> \| AcceptedActionEnvelope<T>) => string` | Canonical `SHA-256` hex digest of the unsigned accepted-action payload. |
| `computeReceiptHash` | Function | `<TOutcome, TAction>(env: Omit<UnsignedSettlementReceiptEnvelope<TOutcome, TAction>, 'receiptHash'>) => string` | Canonical `SHA-256` hex digest of the unsigned settlement receipt (excluding `receiptHash` and `hostSignature`). |
| `computeAuditEntryHash` | Function | `(entry: Omit<AuditChainEntry, 'entryHash'>) => string` | Canonical `SHA-256` hex digest of an `AuditChainEntry` (excluding `entryHash`). |
| `VerifySettlementReceiptOptions` | Interface | `{ receipt, revealedServerSeed?, rulesArtifact, evaluator, verificationKeys, expectedInstallationId?, expectedVenueId?, expectedGameId?, verifyDrandBlsSignature? }` | Input options to `verifySettlementReceipt`. |
| `VerifyReceiptResult<TOutcome>` | Interface | `{ valid: boolean; beaconVerification: 'independent-quicknet' \| 'none'; errorCode: FairnessVerifyErrorCode \| null; errorDetail: string \| null; recomputedOutcome: TOutcome \| null; recomputedPayoutMinor: number \| null }` | Structured verification verdict returned by `verifySettlementReceipt`. |

#### `FairnessVerifyErrorCode` (All 18 Error Codes)

| Error Code | Trigger Condition |
| --- | --- |
| `MALFORMED_ENVELOPE` | Missing or invalid `v: 1` envelope fields, non-`prf_` `proofId`, or non-integer/negative `wagerMinor`/`payoutMinor`. |
| `UNSUPPORTED_PROTOCOL_PROFILE` | `protocolProfile` is not in `SUPPORTED_PROTOCOL_PROFILES`. |
| `PROFILE_DOWNGRADE_DETECTED` | `acceptedAction.protocolProfile` differs from `commitment.protocolProfile`. |
| `CONTEXT_MISMATCH` | `gameId`, `venueId`, `installationId`, `roundNumber`, `commitmentProofId`, or `wagerMinor` disagree across envelopes or `expectedGameId`. |
| `CROSS_INSTALL_REPLAY` | `commitment.installationId` or `commitment.venueId` differs from `expectedInstallationId` or `expectedVenueId`. |
| `SETTLEMENT_KEY_MISMATCH` | `receipt.settlementKey` does not match `formatSettlementKey(...)`. |
| `RULES_DIGEST_MISMATCH` | `evaluator.rulesConfigDigest(rulesArtifact)` does not match `commitment.rulesConfigDigest`. |
| `COMMITMENT_DIGEST_MISMATCH` | `acceptedAction.commitmentDigest` does not match `computeCommitmentDigest(commitment)`. |
| `UNKNOWN_HOST_KEY` | Any `hostKeyId` is missing from `verificationKeys`, not `Ed25519`, or signed more than `60,000 ms` after `retiredAtMs`. |
| `INVALID_HOST_SIGNATURE` | WebCrypto Ed25519 signature verification failed on `commitment`, `acceptedAction`, or `receipt`. |
| `RECEIPT_HASH_MISMATCH` | `receipt.receiptHash` does not match `computeReceiptHash(...)`. |
| `INVALID_VOID_SETTLEMENT` | `VOIDED` receipt lacks `payoutMinor === 0`, `netDeltaMinor === 0`, `voidReason`, or `voidPolicy === 'REFUND_RESERVED_ONCE'`. |
| `MISSING_REVEALED_SEED` | `SETTLED` receipt has no `revealedServerSeed` (and no `options.revealedServerSeed` override). |
| `SEED_COMMITMENT_MISMATCH` | `SHA-256(revealedServerSeed)` does not match `commitment.serverSeedHash`. |
| `INVALID_BEACON_EVIDENCE` | Invalid offline/quicknet beacon fields, quicknet round not strictly after `acceptedAtMs`, failed `verifyQuicknetPulse` `BLS12-381` signature, or failed `verifyDrandBlsSignature` callback. |
| `TRANSCRIPT_MISMATCH` | Missing `drawTranscript`, `baseMessage`/`beaconTag` mismatch, WebCrypto block replay mismatch, or `evaluator.evaluate` draw/block divergence. |
| `OUTCOME_MISMATCH` | `canonicalizeJson(evaluated.outcome)` differs from `canonicalizeJson(receipt.outcome)`. |
| `PAYOUT_MISMATCH` | `evaluated.payoutMinor` is not a safe integer, differs from `receipt.payoutMinor`, or `netDeltaMinor !== payoutMinor - wagerMinor`. |

---

### 4.5 Cryptographic Primitives (`cryptoPrimitives.ts`) & Test Vectors (`vectors.ts` / `./vectors`)

| Export | Kind | Signature | Description |
| --- | --- | --- | --- |
| `utf8ToBytes` | Function | `(text: string) => Uint8Array` | Encodes a JS string to UTF-8 bytes via `TextEncoder`. |
| `bytesToHex` | Function | `(bytes: Uint8Array) => string` | Lowercase hex encoding of a `Uint8Array`. |
| `hexToBytes` | Function | `(hex: string) => Uint8Array` | Decodes an even-length hex string (throws `TypeError` on invalid hex). |
| `base64UrlToBytes` | Function | `(b64url: string) => Uint8Array` | Decodes a Base64URL string to bytes in browsers (`atob`) and Node (`Buffer`). |
| `bytesToBase64Url` | Function | `(bytes: Uint8Array) => string` | Encodes bytes to unpadded Base64URL. |
| `isSha256Hex` | Function | `(value: unknown) => value is string` | Checks `/^[0-9a-f]{64}$/` (64-char lowercase hex). |
| `timingSafeEqualHex` | Function | `(a: string, b: string) => boolean` | Constant-time XOR comparison over equal-length strings. |
| `sha256Bytes` | Function | `(data: Uint8Array) => Uint8Array` | Pure synchronous FIPS-180-4 `SHA-256` over raw bytes. |
| `sha256Hex` | Function | `(input: string \| Uint8Array) => string` | Synchronous lowercase `SHA-256` hex digest. |
| `sha256HexWebCrypto` | Function | `(input: string \| Uint8Array) => Promise<string>` | Async WebCrypto `SHA-256` hex digest. |
| `hmacSha256Bytes` | Function | `(keyInput: string \| Uint8Array, msgInput: string \| Uint8Array) => Uint8Array` | Pure synchronous RFC-2104 `HMAC-SHA256` returning 32 raw bytes. |
| `hmacSha256Hex` | Function | `(keyInput: string \| Uint8Array, msgInput: string \| Uint8Array) => string` | Synchronous lowercase `HMAC-SHA256` hex digest. |
| `hmacSha256BytesWebCrypto` | Function | `(keyInput: string \| Uint8Array, msgInput: string \| Uint8Array) => Promise<Uint8Array>` | Async WebCrypto `HMAC-SHA256` returning 32 raw bytes. |
| `verifyEd25519SignatureWebCrypto` | Function | `(params: { publicKeyHex?: string; publicKeySpkiBase64?: string; message: string \| Uint8Array; signatureBase64Url: string }) => Promise<boolean>` | Verifies a 64-byte Base64URL Ed25519 signature against a 32-byte raw hex or SPKI public key using WebCrypto. |
| `FAIR_STREAM_VECTOR_V1` | Constant | `StreamTestVector` | Normative stream, rejection-sampling (`0x80000001`), and 5-reel vector pinned in both sync TypeScript and WebCrypto tests. |
| `NEGATIVE_SAMPLER_BOUNDS` | Constant | `ReadonlyArray<{ label: string; badMaxExclusive: number }>` | Six invalid `maxExclusive` inputs (`0`, `-6`, `6.5`, `2^32 + 1`, `NaN`, `Infinity`) that must throw `RangeError`. |
| `SYNTHETIC_HOST_ED25519_PUBLIC_KEY` | Constant | `HostVerificationKey` | Public Ed25519 verification fixture key (`kid: 'mvz-fixture-ed25519-2026-01'`) paired with pre-signed test/example receipts. |
| `StreamTestVector` | Interface | Normative test-vector schema exported from `.` and `./vectors`. |

---

## 5. Verification

```bash
npm test
npm run example
```
