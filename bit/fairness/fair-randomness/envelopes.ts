/**
 * Typed proof envelopes, protocol profiles, and deterministic evaluator contracts for @multyverz/fair-randomness.
 */

export const SUPPORTED_PROTOCOL_PROFILES = [
  'mvz-pfg-v1',
  'mvz-pfg-managed-commit-v1',
  'mvz-pfg-managed-drand-v1',
] as const;

export type FairnessProtocolProfile = (typeof SUPPORTED_PROTOCOL_PROFILES)[number];

export const DRAND_QUICKNET_CHAIN_HASH =
  '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
export const DRAND_QUICKNET_GENESIS_UNIX_SEC = 1692803367;
export const DRAND_QUICKNET_PERIOD_SEC = 3;
export const DRAND_QUICKNET_PUBLIC_KEY_HEX =
  '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a';

export const AUDIT_GENESIS_HASH = '0'.repeat(64);
export const CLIENT_SEED_REGEX = /^[a-zA-Z0-9._:-]{1,64}$/;

export interface BeaconSelectionPolicy {
  mode: 'offline-commit-reveal' | 'drand-quicknet-future-round';
  chainHash: string | null;
  periodSec: number | null;
  /** Number of 3-second quicknet periods after acceptance cutoff to target (>= 1). */
  futureRoundOffsetPeriods: number | null;
  /** Maximum milliseconds past scheduled beacon time before round fails closed to VOIDED + refund. */
  timeoutMs: number | null;
}

export interface BeaconEvidence {
  provider: 'drand-quicknet' | 'offline-commit-reveal';
  chainHash: string | null;
  round: number | null;
  randomness: string | null;
  signature: string | null;
  publishedAtMs: number | null;
}

export interface UnsignedCommitmentEnvelope {
  v: 1;
  proofId: string;
  protocolProfile: FairnessProtocolProfile;
  gameId: string;
  venueId: string;
  installationId: string;
  releaseVersion: string;
  engineDigest: string;
  clientDigest: string;
  rulesConfigDigest: string;
  roundNumber: number;
  serverSeedHash: string;
  acceptCutoffMs: number;
  beaconPolicy: BeaconSelectionPolicy;
  issuedAtMs: number;
  hostKeyId: string;
}

export interface CommitmentEnvelope extends UnsignedCommitmentEnvelope {
  hostSignature: string;
}

export interface UnsignedAcceptedActionEnvelope<TActionPayload = Record<string, unknown>> {
  v: 1;
  proofId: string;
  commitmentProofId: string;
  commitmentDigest: string;
  protocolProfile: FairnessProtocolProfile;
  gameId: string;
  venueId: string;
  installationId: string;
  roundNumber: number;
  playerId: string;
  commandId: string;
  acceptedRevision: number;
  actionType: string;
  actionPayload: TActionPayload;
  clientSeed: string;
  combinedClientSeed: string;
  wagerMinor: number;
  currency: 'VLT';
  scheduledBeaconRound: number | null;
  acceptedAtMs: number;
  voidDeadlineMs: number;
  hostKeyId: string;
}

export interface AcceptedActionEnvelope<TActionPayload = Record<string, unknown>>
  extends UnsignedAcceptedActionEnvelope<TActionPayload> {
  hostSignature: string;
}

export interface DrawStepRecord {
  step: number;
  tag: string;
  maxExclusive: number;
  value: number;
  rejections: number;
}

export interface DrawTranscriptEnvelope {
  v: 1;
  baseMessage: string;
  beaconTag: string;
  beaconEvidence: BeaconEvidence;
  draws: DrawStepRecord[];
  blocksConsumed: number;
}

export type ManagedRoundTerminalStatus = 'SETTLED' | 'VOIDED';

export interface UnsignedSettlementReceiptEnvelope<
  TOutcome = Record<string, unknown>,
  TActionPayload = Record<string, unknown>,
> {
  v: 1;
  proofId: string;
  status: ManagedRoundTerminalStatus;
  /** Deterministic key: `{installationId}:{gameId}:r{roundNumber}:{playerId}` per MVZ-PFG-v1 §5. */
  settlementKey: string;
  commitment: CommitmentEnvelope;
  acceptedAction: AcceptedActionEnvelope<TActionPayload>;
  /** Revealed 64-hex or UTF-8 server seed preimage on terminal SETTLED (or safe single-player VOIDED); null if withheld. */
  revealedServerSeed: string | null;
  drawTranscript: DrawTranscriptEnvelope | null;
  outcome: TOutcome | null;
  wagerMinor: number;
  payoutMinor: number;
  netDeltaMinor: number;
  currency: 'VLT';
  voidReason: string | null;
  voidPolicy: 'REFUND_RESERVED_ONCE' | null;
  prevReceiptHash: string;
  receiptHash: string;
  auditEntryHash: string;
  settledAtMs: number;
  hostKeyId: string;
}

export interface SettlementReceiptEnvelope<
  TOutcome = Record<string, unknown>,
  TActionPayload = Record<string, unknown>,
> extends UnsignedSettlementReceiptEnvelope<TOutcome, TActionPayload> {
  hostSignature: string;
}

export interface AuditChainEntry {
  index: number;
  prevHash: string;
  installationId: string;
  gameId: string;
  roundNumber: number;
  proofId: string;
  protocolProfile: FairnessProtocolProfile;
  status: ManagedRoundTerminalStatus;
  serverSeedHash: string;
  revealedServerSeed: string | null;
  combinedClientSeed: string;
  beaconRound: number | null;
  beaconRandomness: string | null;
  acceptedActionDigest: string;
  rulesConfigDigest: string;
  totalWageredMinor: number;
  totalPayoutMinor: number;
  settledAtMs: number;
  entryHash: string;
}

export interface HostVerificationKey {
  kid: string;
  alg: 'Ed25519';
  /** Raw 32-byte Ed25519 public key in 64-char lowercase hex. */
  publicKeyHex: string;
  /** Optional SPKI base64url representation. */
  publicKeySpkiBase64?: string;
  status: 'active' | 'retired';
  createdAtMs: number;
  retiredAtMs: number | null;
}

export interface HostVerificationKeySet {
  version: 1;
  keys: HostVerificationKey[];
}

export interface FairByteStream {
  readonly baseMessage: string;
  readonly beaconTag: string;
  nextUint32(): number;
  nextUniformInt(maxExclusive: number, tag?: string): number;
  nextFloat01(): number;
  nextGaussianApprox(): number;
  shuffleInPlace<T>(items: T[]): T[];
  blocksConsumed(): number;
  draws(): DrawStepRecord[];
}

export interface DeterministicRulesEvaluator<
  TRules = unknown,
  TOutcome = Record<string, unknown>,
  TActionPayload = Record<string, unknown>,
> {
  rulesConfigDigest(rules: TRules): string;
  evaluate(input: {
    stream: FairByteStream;
    acceptedAction: AcceptedActionEnvelope<TActionPayload>;
    rules: TRules;
  }): {
    outcome: TOutcome;
    payoutMinor: number;
  };
}
