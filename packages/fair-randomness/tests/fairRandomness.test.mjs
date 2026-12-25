import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  AUDIT_GENESIS_HASH,
  bytesToHex,
  canonicalizeJson,
  canonicalSha256Hex,
  combineClientSeeds,
  computeAcceptedActionDigest,
  computeAuditEntryHash,
  computeCommitmentDigest,
  computeReceiptHash,
  createFairByteStream,
  deriveStreamBlocksWebCrypto,
  DRAND_QUICKNET_CHAIN_HASH,
  drandQuicknetRoundUnixMs,
  FAIR_STREAM_VECTOR_V1,
  formatFairnessSigningPayload,
  formatSettlementKey,
  formatSubstreamClientSeed,
  hmacSha256Hex,
  NEGATIVE_SAMPLER_BOUNDS,
  selectFutureDrandQuicknetRound,
  sha256Hex,
  sha256HexWebCrypto,
  SYNTHETIC_HOST_ED25519_PUBLIC_KEY,
  verifyAuditChain,
  verifySettlementReceipt,
} from '../dist/index.js';

const SYNTHETIC_PRIV_PKCS8 = Buffer.concat([
  Buffer.from('302e020100300506032b657004220420', 'hex'),
  Buffer.from('aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899', 'hex'),
]);
const syntheticPrivKey = crypto.createPrivateKey({
  key: SYNTHETIC_PRIV_PKCS8,
  format: 'der',
  type: 'pkcs8',
});

function signDomain(domain, unsignedPayload) {
  const msg = Buffer.from(formatFairnessSigningPayload(domain, unsignedPayload), 'utf8');
  return crypto.sign(null, msg, syntheticPrivKey).toString('base64url');
}

const SAMPLE_RULES = {
  version: 'MVZ-SLOTS-TEST-v1',
  reels: 5,
  stops: 64,
  winStop0: 56,
  winStop2: 57,
  multiplier: 4,
};

const sampleEvaluator = {
  rulesConfigDigest: (r) => canonicalSha256Hex(r),
  evaluate({ stream, acceptedAction, rules }) {
    const reelStops = [];
    for (let i = 0; i < rules.reels; i++) {
      reelStops.push(stream.nextUniformInt(rules.stops, `reel_${i}`));
    }
    const won = reelStops[0] === rules.winStop0 && reelStops[2] === rules.winStop2;
    const effectiveBetMinor =
      typeof acceptedAction.actionPayload?.effectiveBetMinor === 'number'
        ? acceptedAction.actionPayload.effectiveBetMinor
        : acceptedAction.wagerMinor;
    const payoutMinor = won ? effectiveBetMinor * rules.multiplier : 0;
    return {
      outcome: { reelStops, won },
      payoutMinor,
    };
  },
};

function buildSignedFixture({
  protocolProfile = 'mvz-pfg-managed-commit-v1',
  acceptedProfile = protocolProfile,
  status = 'SETTLED',
  beaconEvidence = null,
  scheduledBeaconRound = null,
  wagerMinor = 250,
  actionPayload = { betMinor: 250, effectiveBetMinor: 250 },
} = {}) {
  const v = FAIR_STREAM_VECTOR_V1;
  const rulesDigest = sampleEvaluator.rulesConfigDigest(SAMPLE_RULES);
  const unsignedCommitment = {
    v: 1,
    proofId: 'prf_test_commit_01',
    protocolProfile,
    gameId: v.context.gameId,
    venueId: v.context.venueId,
    installationId: v.context.installationId,
    releaseVersion: '1.1.0',
    engineDigest: 'a'.repeat(64),
    clientDigest: 'b'.repeat(64),
    rulesConfigDigest: rulesDigest,
    roundNumber: v.context.roundNumber,
    serverSeedHash: v.expectedServerSeedHash,
    acceptCutoffMs: 1796500060000,
    beaconPolicy:
      protocolProfile === 'mvz-pfg-managed-drand-v1'
        ? {
            mode: 'drand-quicknet-future-round',
            chainHash: DRAND_QUICKNET_CHAIN_HASH,
            periodSec: 3,
            futureRoundOffsetPeriods: 1,
            timeoutMs: 12000,
          }
        : {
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
    hostSignature: signDomain('commitment', unsignedCommitment),
  };

  const unsignedAccepted = {
    v: 1,
    proofId: 'prf_test_accept_01',
    commitmentProofId: commitment.proofId,
    commitmentDigest: computeCommitmentDigest(commitment),
    protocolProfile: acceptedProfile,
    gameId: commitment.gameId,
    venueId: commitment.venueId,
    installationId: commitment.installationId,
    roundNumber: commitment.roundNumber,
    playerId: 'mvz:uSyntheticPlayer01',
    commandId: 'cmd_spin_test_01',
    acceptedRevision: 1,
    actionType: 'spin',
    actionPayload,
    clientSeed: 'lucky-pharaoh-777',
    combinedClientSeed: v.context.combinedClientSeed,
    wagerMinor,
    currency: 'VLT',
    scheduledBeaconRound,
    acceptedAtMs: 1796500005000,
    voidDeadlineMs: 1796500065000,
    hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
  };
  const acceptedAction = {
    ...unsignedAccepted,
    hostSignature: signDomain('accepted-action', unsignedAccepted),
  };

  if (status === 'VOIDED') {
    const auditBase = {
      index: 0,
      prevHash: AUDIT_GENESIS_HASH,
      installationId: commitment.installationId,
      gameId: commitment.gameId,
      roundNumber: commitment.roundNumber,
      proofId: 'prf_test_receipt_void_01',
      protocolProfile: commitment.protocolProfile,
      status: 'VOIDED',
      serverSeedHash: commitment.serverSeedHash,
      revealedServerSeed: null,
      combinedClientSeed: acceptedAction.combinedClientSeed,
      beaconRound: null,
      beaconRandomness: null,
      acceptedActionDigest: computeAcceptedActionDigest(acceptedAction),
      rulesConfigDigest: rulesDigest,
      totalWageredMinor: 250,
      totalPayoutMinor: 0,
      settledAtMs: 1796500066000,
    };
    const auditEntryHash = computeAuditEntryHash(auditBase);
    const receiptNoHash = {
      v: 1,
      proofId: 'prf_test_receipt_void_01',
      status: 'VOIDED',
      settlementKey: formatSettlementKey({
        installationId: commitment.installationId,
        gameId: commitment.gameId,
        roundNumber: commitment.roundNumber,
        playerId: acceptedAction.playerId,
      }),
      commitment,
      acceptedAction,
      revealedServerSeed: null,
      drawTranscript: null,
      outcome: null,
      wagerMinor: 250,
      payoutMinor: 0,
      netDeltaMinor: 0,
      currency: 'VLT',
      voidReason: 'BEACON_TIMEOUT',
      voidPolicy: 'REFUND_RESERVED_ONCE',
      prevReceiptHash: AUDIT_GENESIS_HASH,
      auditEntryHash,
      settledAtMs: 1796500066000,
      hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
    };
    const unsignedReceipt = { ...receiptNoHash, receiptHash: computeReceiptHash(receiptNoHash) };
    return {
      receipt: { ...unsignedReceipt, hostSignature: signDomain('settlement-receipt', unsignedReceipt) },
      auditEntry: { ...auditBase, entryHash: auditEntryHash },
    };
  }

  const ev = beaconEvidence ?? {
    provider: 'offline-commit-reveal',
    chainHash: null,
    round: null,
    randomness: null,
    signature: null,
    publishedAtMs: null,
  };

  const stream = createFairByteStream({
    ...v.context,
    serverSeed: v.serverSeed,
    beaconRound: ev.round,
    beaconRandomness: ev.randomness,
  });
  const { outcome, payoutMinor } = sampleEvaluator.evaluate({
    stream,
    acceptedAction,
    rules: SAMPLE_RULES,
  });
  const drawTranscript = {
    v: 1,
    baseMessage: stream.baseMessage,
    beaconTag: stream.beaconTag,
    beaconEvidence: ev,
    draws: stream.draws(),
    blocksConsumed: stream.blocksConsumed(),
  };

  const auditBase = {
    index: 0,
    prevHash: AUDIT_GENESIS_HASH,
    installationId: commitment.installationId,
    gameId: commitment.gameId,
    roundNumber: commitment.roundNumber,
    proofId: 'prf_test_receipt_01',
    protocolProfile: commitment.protocolProfile,
    status: 'SETTLED',
    serverSeedHash: commitment.serverSeedHash,
    revealedServerSeed: v.serverSeed,
    combinedClientSeed: acceptedAction.combinedClientSeed,
    beaconRound: ev.round,
    beaconRandomness: ev.randomness,
    acceptedActionDigest: computeAcceptedActionDigest(acceptedAction),
    rulesConfigDigest: rulesDigest,
    totalWageredMinor: wagerMinor,
    totalPayoutMinor: payoutMinor,
    settledAtMs: 1796500010000,
  };
  const auditEntryHash = computeAuditEntryHash(auditBase);

  const receiptNoHash = {
    v: 1,
    proofId: 'prf_test_receipt_01',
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
    wagerMinor,
    payoutMinor,
    netDeltaMinor: payoutMinor - wagerMinor,
    currency: 'VLT',
    voidReason: null,
    voidPolicy: null,
    prevReceiptHash: AUDIT_GENESIS_HASH,
    auditEntryHash,
    settledAtMs: 1796500010000,
    hostKeyId: SYNTHETIC_HOST_ED25519_PUBLIC_KEY.kid,
  };
  const unsignedReceipt = { ...receiptNoHash, receiptHash: computeReceiptHash(receiptNoHash) };
  return {
    receipt: { ...unsignedReceipt, hostSignature: signDomain('settlement-receipt', unsignedReceipt) },
    auditEntry: { ...auditBase, entryHash: auditEntryHash },
  };
}

test('matches pinned MVZ-PFG-v1 §2.4 stream vector byte-for-byte in sync TS and WebCrypto', async () => {
  const v = FAIR_STREAM_VECTOR_V1;
  assert.equal(sha256Hex(v.serverSeed), v.expectedServerSeedHash);
  assert.equal(await sha256HexWebCrypto(v.serverSeed), v.expectedServerSeedHash);

  const blk0Sync = hmacSha256Hex(v.serverSeed, `${v.expectedBaseMessage}|ctr:0`);
  const blk1Sync = hmacSha256Hex(v.serverSeed, `${v.expectedBaseMessage}|ctr:1`);
  assert.equal(blk0Sync, v.expectedBlock0Hex);
  assert.equal(blk1Sync, v.expectedBlock1Hex);

  const webBlocks = await deriveStreamBlocksWebCrypto(v.serverSeed, v.expectedBaseMessage, 2);
  assert.equal(bytesToHex(webBlocks[0]), v.expectedBlock0Hex);
  assert.equal(bytesToHex(webBlocks[1]), v.expectedBlock1Hex);

  const u32Stream = createFairByteStream({ ...v.context, serverSeed: v.serverSeed });
  assert.equal(u32Stream.baseMessage, v.expectedBaseMessage);
  const first8 = Array.from({ length: 8 }, () => u32Stream.nextUint32());
  assert.deepEqual(first8, [...v.expectedFirst8Uint32]);

  const reelStream = createFairByteStream({ ...v.context, serverSeed: v.serverSeed });
  const stops = Array.from({ length: 5 }, (_, i) => reelStream.nextUniformInt(64, `reel_${i}`));
  assert.deepEqual(stops, [...v.expectedFiveReelStops64]);

  // High rejection-sampling boundary: 0x80000001 rejects u32[0..2] (>= 2147483649) and accepts u32[3]
  const boundaryStream = createFairByteStream({ ...v.context, serverSeed: v.serverSeed });
  const val = boundaryStream.nextUniformInt(v.expectedHighBoundaryDraw.maxExclusive, 'boundary');
  assert.equal(val, v.expectedHighBoundaryDraw.value);
  assert.equal(boundaryStream.draws()[0].rejections, v.expectedHighBoundaryDraw.rejections);

  // maxExclusive === 1 consumes 0 stream bytes and returns 0
  const oneStream = createFairByteStream({ ...v.context, serverSeed: v.serverSeed });
  assert.equal(oneStream.nextUniformInt(1, 'trivial'), 0);
  assert.equal(oneStream.blocksConsumed(), 0);
});

test('enforces negative rejection-sampling bound checks and canonical JSON/seed rules', () => {
  const s = createFairByteStream({
    ...FAIR_STREAM_VECTOR_V1.context,
    serverSeed: FAIR_STREAM_VECTOR_V1.serverSeed,
  });
  for (const bad of NEGATIVE_SAMPLER_BOUNDS) {
    assert.throws(() => s.nextUniformInt(bad.badMaxExclusive), RangeError, bad.label);
  }
  // 2^32 exact upper bound IS valid
  const full32 = s.nextUniformInt(0x1_0000_0000, 'full32');
  assert.equal(full32, FAIR_STREAM_VECTOR_V1.expectedFirst8Uint32[0]);

  assert.equal(combineClientSeeds([]), 'house-solo');
  assert.equal(
    combineClientSeeds([
      { playerId: 'mvz:uB', seatIndex: 2, clientSeed: 'seedB' },
      { playerId: 'mvz:uC', seatIndex: null, clientSeed: 'seedC' },
      { playerId: 'mvz:uA', seatIndex: 0, clientSeed: 'seedA' },
    ]),
    'mvz:uA:seedA|mvz:uB:seedB|mvz:uC:seedC'
  );
  assert.equal(formatSubstreamClientSeed('mvz:uA:seedA', 3), 'mvz:uA:seedA:seq:3');
  assert.throws(() => canonicalizeJson({ bad: Number.NaN }), TypeError);
});

test('verifies valid settled receipt, audit chain, and retired key rotation via WebCrypto', async () => {
  const { receipt, auditEntry } = buildSignedFixture();
  const keySet = { version: 1, keys: [SYNTHETIC_HOST_ED25519_PUBLIC_KEY] };

  const ok = await verifySettlementReceipt({
    receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
    expectedInstallationId: 'inst_79mb_slots_a',
    expectedVenueId: 'sf:79-meadowbrook',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.recomputedPayoutMinor, 1000);
  assert.deepEqual(verifyAuditChain([auditEntry]), { valid: true, failedIndex: null, reason: null });

  // Historical receipt remains verifiable after key rotation when retiredAtMs >= settledAtMs
  const rotatedKeys = {
    version: 1,
    keys: [
      {
        ...SYNTHETIC_HOST_ED25519_PUBLIC_KEY,
        status: 'retired',
        retiredAtMs: receipt.settledAtMs + 5000,
      },
    ],
  };
  const okAfterRotation = await verifySettlementReceipt({
    receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: rotatedKeys,
  });
  assert.equal(okAfterRotation.valid, true);
});

test('rejects tampered seed, rules digest, cross-install replay, altered payout, and profile downgrade', async () => {
  const keySet = { version: 1, keys: [SYNTHETIC_HOST_ED25519_PUBLIC_KEY] };
  const { receipt } = buildSignedFixture();

  // 1. Cross-installation replay
  const crossInstall = await verifySettlementReceipt({
    receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
    expectedInstallationId: 'inst_79mb_slots_b',
  });
  assert.equal(crossInstall.valid, false);
  assert.equal(crossInstall.errorCode, 'CROSS_INSTALL_REPLAY');

  // 2. Altered rules artifact
  const badRules = await verifySettlementReceipt({
    receipt,
    rulesArtifact: { ...SAMPLE_RULES, multiplier: 10 },
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(badRules.valid, false);
  assert.equal(badRules.errorCode, 'RULES_DIGEST_MISMATCH');

  // 3. Tampered revealed seed override
  const badSeed = await verifySettlementReceipt({
    receipt,
    revealedServerSeed: 'ff'.repeat(32),
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(badSeed.valid, false);
  assert.equal(badSeed.errorCode, 'SEED_COMMITMENT_MISMATCH');

  // 4. Tampered payout with re-signed receipt (caught by evaluator payout check!)
  const forgedNoHash = {
    ...receipt,
    payoutMinor: 999900,
    netDeltaMinor: 999900 - 250,
  };
  delete forgedNoHash.hostSignature;
  delete forgedNoHash.receiptHash;
  const forgedUnsigned = { ...forgedNoHash, receiptHash: computeReceiptHash(forgedNoHash) };
  const forgedReceipt = {
    ...forgedUnsigned,
    hostSignature: signDomain('settlement-receipt', forgedUnsigned),
  };
  const badPayout = await verifySettlementReceipt({
    receipt: forgedReceipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(badPayout.valid, false);
  assert.equal(badPayout.errorCode, 'PAYOUT_MISMATCH');

  // 5. Profile downgrade after acceptance
  const downgraded = buildSignedFixture({
    protocolProfile: 'mvz-pfg-managed-drand-v1',
    acceptedProfile: 'mvz-pfg-managed-commit-v1',
  });
  const downgradeRes = await verifySettlementReceipt({
    receipt: downgraded.receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(downgradeRes.valid, false);
  assert.equal(downgradeRes.errorCode, 'PROFILE_DOWNGRADE_DETECTED');
});

test('verifies drand quicknet future-round anchored profile and fail-closed VOIDED receipts', async () => {
  const keySet = { version: 1, keys: [SYNTHETIC_HOST_ED25519_PUBLIC_KEY] };
  const cutoffMs = 1796500060000;
  const futureRound = selectFutureDrandQuicknetRound(cutoffMs, 1);
  assert.ok(drandQuicknetRoundUnixMs(futureRound) > cutoffMs);

  // Archived League of Entropy quicknet pulse for this fixture's cutoff.
  assert.equal(futureRound, 34565566);
  const signature = 'aa65e97230a52e2793a97871253b82bad121b3b32ebbe1f41366edc5128b3d50d16932e2dc485b4ed30b93223f873f5f';
  const randomness = '3e4ce28138ab6244a1c4987075d3bfa6fa9d427d8f9f7449a6e16b554f1f9712';

  const anchored = buildSignedFixture({
    protocolProfile: 'mvz-pfg-managed-drand-v1',
    scheduledBeaconRound: futureRound,
    beaconEvidence: {
      provider: 'drand-quicknet',
      chainHash: DRAND_QUICKNET_CHAIN_HASH,
      round: futureRound,
      randomness,
      signature,
      publishedAtMs: drandQuicknetRoundUnixMs(futureRound),
    },
  });

  const okAnchored = await verifySettlementReceipt({
    receipt: anchored.receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(okAnchored.valid, true);
  assert.equal(okAnchored.beaconVerification, 'independent-quicknet');
  const options = {rulesArtifact: SAMPLE_RULES, evaluator: sampleEvaluator, verificationKeys: keySet};
  for (const fixture of [
    {protocolProfile: 'mvz-pfg-managed-drand-v1', scheduledBeaconRound: futureRound + 1,
      beaconEvidence: {...anchored.receipt.drawTranscript.beaconEvidence, round: futureRound + 1}},
    {beaconEvidence: anchored.receipt.drawTranscript.beaconEvidence},
    {beaconEvidence: {...anchored.receipt.drawTranscript.beaconEvidence, provider: 'unknown'}},
  ]) {
    const result = await verifySettlementReceipt({...options, receipt: buildSignedFixture(fixture).receipt,
      verifyDrandBlsSignature: () => true});
    assert.equal(result.valid, false);
    assert.equal(result.beaconVerification, 'none');
  }

  // Fails closed when BLS signature check returns false
  const badBls = await verifySettlementReceipt({
    receipt: anchored.receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
    verifyDrandBlsSignature: () => false,
  });
  assert.equal(badBls.valid, false);
  assert.equal(badBls.errorCode, 'INVALID_BEACON_EVIDENCE');

  // Terminal VOIDED refund receipt verifies cleanly
  const voided = buildSignedFixture({
    protocolProfile: 'mvz-pfg-managed-drand-v1',
    scheduledBeaconRound: futureRound,
    status: 'VOIDED',
  });
  const okVoid = await verifySettlementReceipt({
    receipt: voided.receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(okVoid.valid, true);
  assert.equal(okVoid.beaconVerification, 'none');
  assert.equal(okVoid.recomputedPayoutMinor, 0);

  // Free-spin entitlement round with wagerMinor=0 and positive payout verifies cleanly
  const freeSpin = buildSignedFixture({
    wagerMinor: 0,
    actionPayload: { isFreeSpin: true, effectiveBetMinor: 250 },
  });
  const okFreeSpin = await verifySettlementReceipt({
    receipt: freeSpin.receipt,
    rulesArtifact: SAMPLE_RULES,
    evaluator: sampleEvaluator,
    verificationKeys: keySet,
  });
  assert.equal(okFreeSpin.valid, true);
  assert.equal(okFreeSpin.recomputedPayoutMinor, 1000);
});
