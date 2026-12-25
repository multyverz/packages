import {
  AUDIT_GENESIS_HASH,
  canonicalSha256Hex,
  combineClientSeeds,
  computeAcceptedActionDigest,
  computeAuditEntryHash,
  computeCommitmentDigest,
  computeReceiptHash,
  createFairByteStream,
  FAIR_STREAM_VECTOR_V1,
  formatSettlementKey,
  SYNTHETIC_HOST_ED25519_PUBLIC_KEY,
  verifyAuditChain,
  verifySettlementReceipt,
} from '../dist/index.js';

/**
 * Standalone worked example:
 * Reconstructs and verifies a completed Video Slots spin offline from a pre-signed
 * SettlementReceiptEnvelope fixture and approved rules artifact, with zero network
 * calls and zero private keys anywhere in this package.
 */

const FIXTURE_SIGNATURES = Object.freeze({
  commitment:
    'JXkURKqYpcfi0z_I7vX9tpjdDGkusLH3kB41owonxUT_m9oh9u6s3izht3BwlN6QbBEyYciSVunXb9pQtoOYAQ',
  acceptedAction:
    'qLWZsxBDsmZjWUKNC6N3OjILBuCFuFht3OhKcOdJMd8xt8Z8J75DgaWie26_rEnYKLEbwioObMj2O9dxY0MECA',
  settlementReceipt:
    'q7-oU7zossUbxRxTbQNA-LKPnKPZ5RYGAPo5BR0I17yN6tLVzirt0DZFtxnkcvZ04vUU6mD7ZwjgPs3dAdGJCw',
});

// Minimal self-contained 5-reel x 64-stop rules artifact for the standalone worked example
const WORKED_RULES_ARTIFACT = {
  rulesVersion: 'MVZ-SLOTS-EXAMPLE-v1',
  reelCount: 5,
  stopsPerReel: 64,
  payMultiplierOnPairOf56And57: 4,
};

const exampleEvaluator = {
  rulesConfigDigest(rules) {
    return canonicalSha256Hex(rules);
  },
  evaluate({ stream, acceptedAction, rules }) {
    const stops = [];
    for (let r = 0; r < rules.reelCount; r++) {
      stops.push(stream.nextUniformInt(rules.stopsPerReel, `reel_${r}`));
    }
    const hit = stops[0] === 56 && stops[2] === 57;
    const payoutMinor = hit ? acceptedAction.wagerMinor * rules.payMultiplierOnPairOf56And57 : 0;
    return {
      outcome: { reelStops: stops, hit },
      payoutMinor,
    };
  },
};

const v = FAIR_STREAM_VECTOR_V1;
const rulesDigest = exampleEvaluator.rulesConfigDigest(WORKED_RULES_ARTIFACT);

const unsignedCommitment = {
  v: 1,
  proofId: 'prf_example_commit_0001',
  protocolProfile: 'mvz-pfg-managed-commit-v1',
  gameId: v.context.gameId,
  venueId: v.context.venueId,
  installationId: v.context.installationId,
  releaseVersion: '1.1.0',
  engineDigest: '1'.repeat(64),
  clientDigest: '2'.repeat(64),
  rulesConfigDigest: rulesDigest,
  roundNumber: v.context.roundNumber,
  serverSeedHash: v.expectedServerSeedHash,
  acceptCutoffMs: 1796500060000,
  beaconPolicy: {
    mode: 'offline-commit-reveal',
    chainHash: null,
    periodSec: null,
    futureRoundOffsetPeriods: null,
    timeoutMs: null,
  },
  issuedAtMs: 1796500000000,
  hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
};
const commitment = {
  ...unsignedCommitment,
  hostSignature: FIXTURE_SIGNATURES.commitment,
};

const combinedSeed = combineClientSeeds([
  { playerId: 'mvz:uSyntheticPlayer01', seatIndex: 0, clientSeed: 'lucky-pharaoh-777' },
]);

const unsignedAccepted = {
  v: 1,
  proofId: 'prf_example_accept_0001',
  commitmentProofId: commitment.proofId,
  commitmentDigest: computeCommitmentDigest(commitment),
  protocolProfile: commitment.protocolProfile,
  gameId: commitment.gameId,
  venueId: commitment.venueId,
  installationId: commitment.installationId,
  roundNumber: commitment.roundNumber,
  playerId: 'mvz:uSyntheticPlayer01',
  commandId: 'cmd_spin_example_0001',
  acceptedRevision: 2,
  actionType: 'spin',
  actionPayload: { betMinor: 100 },
  clientSeed: 'lucky-pharaoh-777',
  combinedClientSeed: combinedSeed,
  wagerMinor: 100,
  currency: 'VLT',
  scheduledBeaconRound: null,
  acceptedAtMs: 1796500005000,
  voidDeadlineMs: 1796500065000,
  hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
};
const acceptedAction = {
  ...unsignedAccepted,
  hostSignature: FIXTURE_SIGNATURES.acceptedAction,
};

const runStream = createFairByteStream({
  ...v.context,
  serverSeed: v.serverSeed,
});
const { outcome, payoutMinor } = exampleEvaluator.evaluate({
  stream: runStream,
  acceptedAction,
  rules: WORKED_RULES_ARTIFACT,
});

const drawTranscript = {
  v: 1,
  baseMessage: runStream.baseMessage,
  beaconTag: runStream.beaconTag,
  beaconEvidence: {
    provider: 'offline-commit-reveal',
    chainHash: null,
    round: null,
    randomness: null,
    signature: null,
    publishedAtMs: null,
  },
  draws: runStream.draws(),
  blocksConsumed: runStream.blocksConsumed(),
};

const auditBase = {
  index: 0,
  prevHash: AUDIT_GENESIS_HASH,
  installationId: commitment.installationId,
  gameId: commitment.gameId,
  roundNumber: commitment.roundNumber,
  proofId: 'prf_example_receipt_0001',
  protocolProfile: commitment.protocolProfile,
  status: 'SETTLED',
  serverSeedHash: commitment.serverSeedHash,
  revealedServerSeed: v.serverSeed,
  combinedClientSeed: combinedSeed,
  beaconRound: null,
  beaconRandomness: null,
  acceptedActionDigest: computeAcceptedActionDigest(acceptedAction),
  rulesConfigDigest: rulesDigest,
  totalWageredMinor: 100,
  totalPayoutMinor: payoutMinor,
  settledAtMs: 1796500005120,
};
const auditEntryHash = computeAuditEntryHash(auditBase);

const receiptWithoutHash = {
  v: 1,
  proofId: 'prf_example_receipt_0001',
  status: 'SETTLED',
  settlementKey: formatSettlementKey({
    installationId: commitment.installationId,
    gameId: commitment.gameId,
    roundNumber: commitment.roundNumber,
    playerId: acceptedAction.playerId,
  }),
  commitment,
  acceptedAction,
  revealedServerSeed: v.serverSeed,
  drawTranscript,
  outcome,
  wagerMinor: 100,
  payoutMinor,
  netDeltaMinor: payoutMinor - 100,
  currency: 'VLT',
  voidReason: null,
  voidPolicy: null,
  prevReceiptHash: AUDIT_GENESIS_HASH,
  auditEntryHash,
  settledAtMs: 1796500005120,
  hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
};
const unsignedReceipt = {
  ...receiptWithoutHash,
  receiptHash: computeReceiptHash(receiptWithoutHash),
};
const receipt = {
  ...unsignedReceipt,
  hostSignature: FIXTURE_SIGNATURES.settlementReceipt,
};

const verification = await verifySettlementReceipt({
  receipt,
  revealedServerSeed: v.serverSeed,
  rulesArtifact: WORKED_RULES_ARTIFACT,
  evaluator: exampleEvaluator,
  verificationKeys: { version: 1, keys: [SYNTHETIC_HOST_ED25519_PUBLIC_KEY] },
  expectedInstallationId: 'inst_79mb_slots_a',
});
const chainCheck = verifyAuditChain([{ ...auditBase, entryHash: auditEntryHash }]);

if (!verification.valid || !chainCheck.valid) {
  console.error('Verification failed:', { verification, chainCheck });
  process.exit(1);
}
console.log('Offline completed-spin verification PASSED:', {
  proofId: receipt.proofId,
  reelStops: verification.recomputedOutcome.reelStops,
  wagerMinor: receipt.wagerMinor,
  payoutMinor: verification.recomputedPayoutMinor,
  auditChainValid: chainCheck.valid,
});
