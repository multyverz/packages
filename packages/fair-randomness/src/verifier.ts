import {
  canonicalizeJson,
  canonicalSha256Hex,
  formatFairnessSigningPayload,
} from './canonicalJson.js';
import {
  bytesToHex,
  hexToBytes,
  isSha256Hex,
  sha256HexWebCrypto,
  timingSafeEqualHex,
  verifyEd25519SignatureWebCrypto,
} from './cryptoPrimitives.js';
import {
  AUDIT_GENESIS_HASH,
  DRAND_QUICKNET_CHAIN_HASH,
  DRAND_QUICKNET_PUBLIC_KEY_HEX,
  SUPPORTED_PROTOCOL_PROFILES,
  type AcceptedActionEnvelope,
  type AuditChainEntry,
  type CommitmentEnvelope,
  type DeterministicRulesEvaluator,
  type DrawStepRecord,
  type DrawTranscriptEnvelope,
  type HostVerificationKey,
  type HostVerificationKeySet,
  type SettlementReceiptEnvelope,
  type UnsignedAcceptedActionEnvelope,
  type UnsignedCommitmentEnvelope,
  type UnsignedSettlementReceiptEnvelope,
} from './envelopes.js';
import {
  createFairByteStream,
  deriveStreamBlocksWebCrypto,
  drandQuicknetRoundUnixMs,
  formatBeaconTag,
  formatFairStreamMessage,
  formatSettlementKey,
} from './stream.js';

export type FairnessVerifyErrorCode =
  | 'MALFORMED_ENVELOPE'
  | 'UNSUPPORTED_PROTOCOL_PROFILE'
  | 'PROFILE_DOWNGRADE_DETECTED'
  | 'CONTEXT_MISMATCH'
  | 'CROSS_INSTALL_REPLAY'
  | 'SETTLEMENT_KEY_MISMATCH'
  | 'RULES_DIGEST_MISMATCH'
  | 'COMMITMENT_DIGEST_MISMATCH'
  | 'UNKNOWN_HOST_KEY'
  | 'INVALID_HOST_SIGNATURE'
  | 'RECEIPT_HASH_MISMATCH'
  | 'MISSING_REVEALED_SEED'
  | 'SEED_COMMITMENT_MISMATCH'
  | 'INVALID_BEACON_EVIDENCE'
  | 'TRANSCRIPT_MISMATCH'
  | 'OUTCOME_MISMATCH'
  | 'PAYOUT_MISMATCH'
  | 'INVALID_VOID_SETTLEMENT';

export interface VerifyReceiptResult<TOutcome = Record<string, unknown>> {
  valid: boolean;
  beaconVerification: 'independent-quicknet' | 'none';
  errorCode: FairnessVerifyErrorCode | null;
  errorDetail: string | null;
  recomputedOutcome: TOutcome | null;
  recomputedPayoutMinor: number | null;
}

/** Verify the pinned Quicknet chain's unchained G1 signature over SHA-256(uint64_be(round)). */
export async function verifyQuicknetPulse(round: number, signatureHex: string, randomnessHex: string): Promise<boolean> {
  if (!Number.isSafeInteger(round) || round < 1 || !/^[0-9a-f]{96}$/i.test(signatureHex) || !isSha256Hex(randomnessHex)) {
    return false;
  }
  try {
    const randomness = await sha256HexWebCrypto(hexToBytes(signatureHex));
    if (!timingSafeEqualHex(randomness, randomnessHex.toLowerCase())) return false;
    const { bls12_381 } = await import('@noble/curves/bls12-381');
    const roundBytes = new Uint8Array(8);
    new DataView(roundBytes.buffer).setBigUint64(0, BigInt(round), false);
    return bls12_381.verifyShortSignature(signatureHex, await sha256HexWebCrypto(roundBytes), DRAND_QUICKNET_PUBLIC_KEY_HEX);
  } catch {
    return false;
  }
}

export interface VerifySettlementReceiptOptions<
  TRules = unknown,
  TOutcome = Record<string, unknown>,
  TActionPayload = Record<string, unknown>,
> {
  receipt: SettlementReceiptEnvelope<TOutcome, TActionPayload>;
  /** Optional override when verifying with a separately supplied revealed seed. */
  revealedServerSeed?: string;
  rulesArtifact: TRules;
  evaluator: DeterministicRulesEvaluator<TRules, TOutcome, TActionPayload>;
  verificationKeys: HostVerificationKeySet;
  expectedInstallationId?: string;
  expectedVenueId?: string;
  expectedGameId?: string;
  /** Optional threshold BLS12-381 signature verifier for drand quicknet pulses. */
  verifyDrandBlsSignature?: (pulse: {
    round: number;
    signatureHex: string;
    randomnessHex: string;
  }) => Promise<boolean> | boolean;
}

export function stripCommitmentSignature(env: CommitmentEnvelope): UnsignedCommitmentEnvelope {
  const { hostSignature: _sig, ...unsigned } = env;
  return unsigned;
}

export function stripAcceptedActionSignature<T>(
  env: AcceptedActionEnvelope<T>
): UnsignedAcceptedActionEnvelope<T> {
  const { hostSignature: _sig, ...unsigned } = env;
  return unsigned;
}

export function stripSettlementReceiptSignature<TOutcome, TAction>(
  env: SettlementReceiptEnvelope<TOutcome, TAction>
): UnsignedSettlementReceiptEnvelope<TOutcome, TAction> {
  const { hostSignature: _sig, ...unsigned } = env;
  return unsigned;
}

export function computeCommitmentDigest(env: UnsignedCommitmentEnvelope | CommitmentEnvelope): string {
  const unsigned = 'hostSignature' in env ? stripCommitmentSignature(env) : env;
  return canonicalSha256Hex(unsigned);
}

export function computeAcceptedActionDigest<T>(
  env: UnsignedAcceptedActionEnvelope<T> | AcceptedActionEnvelope<T>
): string {
  const unsigned = 'hostSignature' in env ? stripAcceptedActionSignature(env) : env;
  return canonicalSha256Hex(unsigned);
}

export function computeReceiptHash<TOutcome, TAction>(
  env: Omit<UnsignedSettlementReceiptEnvelope<TOutcome, TAction>, 'receiptHash'>
): string {
  return canonicalSha256Hex(env);
}

export function computeAuditEntryHash(entry: Omit<AuditChainEntry, 'entryHash'>): string {
  return canonicalSha256Hex(entry);
}

export function verifyAuditChain(entries: ReadonlyArray<AuditChainEntry>): {
  valid: boolean;
  failedIndex: number | null;
  reason: string | null;
} {
  let expectedPrev = AUDIT_GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.index !== i) {
      return { valid: false, failedIndex: i, reason: `Expected index ${i}, got ${e.index}` };
    }
    if (!timingSafeEqualHex(e.prevHash, expectedPrev)) {
      return { valid: false, failedIndex: i, reason: 'Broken prevHash link in audit chain' };
    }
    const { entryHash, ...rest } = e;
    const expectedHash = computeAuditEntryHash(rest);
    if (!timingSafeEqualHex(entryHash, expectedHash)) {
      return { valid: false, failedIndex: i, reason: 'Audit entryHash mismatch' };
    }
    expectedPrev = entryHash;
  }
  return { valid: true, failedIndex: null, reason: null };
}

function findVerificationKey(
  keySet: HostVerificationKeySet,
  kid: string,
  signedAtMs: number
): HostVerificationKey | null {
  const found = keySet.keys.find((k) => k.kid === kid && k.alg === 'Ed25519');
  if (!found) return null;
  // Retired keys remain valid for receipts issued before retirement (+60s clock-skew grace), keeping historical proofs verifiable.
  if (found.retiredAtMs !== null && signedAtMs > found.retiredAtMs + 60_000) {
    return null;
  }
  return found;
}

function replayDrawsFromBlocks(
  blocks: ReadonlyArray<Uint8Array>,
  expectedDraws: ReadonlyArray<DrawStepRecord>
): { ok: boolean; detail: string | null } {
  let blockIdx = 0;
  let offset = 0;

  const nextU32 = (): number | null => {
    if (blockIdx >= blocks.length) return null;
    const blk = blocks[blockIdx];
    const dv = new DataView(blk.buffer, blk.byteOffset, blk.byteLength);
    const val = dv.getUint32(offset, false);
    offset += 4;
    if (offset >= 32) {
      blockIdx += 1;
      offset = 0;
    }
    return val;
  };

  for (let i = 0; i < expectedDraws.length; i++) {
    const exp = expectedDraws[i];
    if (exp.step !== i) {
      return { ok: false, detail: `Draw step index mismatch at ${i}: got ${exp.step}` };
    }
    if (!Number.isInteger(exp.maxExclusive) || exp.maxExclusive <= 0 || exp.maxExclusive > 0x1_0000_0000) {
      return { ok: false, detail: `Invalid maxExclusive in transcript step ${i}: ${exp.maxExclusive}` };
    }
    if (exp.maxExclusive === 1) {
      if (exp.value !== 0 || exp.rejections !== 0) {
        return { ok: false, detail: `Step ${i} maxExclusive=1 must have value=0, rejections=0` };
      }
      continue;
    }
    const range = 0x1_0000_0000;
    const limit = range - (range % exp.maxExclusive);
    let rejections = 0;
    while (true) {
      const candidate = nextU32();
      if (candidate === null) {
        return { ok: false, detail: `Transcript exhausted blocks early at step ${i}` };
      }
      if (candidate < limit) {
        const value = candidate % exp.maxExclusive;
        if (value !== exp.value || rejections !== exp.rejections) {
          return {
            ok: false,
            detail: `Step ${i} mismatch: expected (${exp.value}, rej=${exp.rejections}), derived (${value}, rej=${rejections})`,
          };
        }
        break;
      }
      rejections += 1;
    }
  }

  const usedBlocks = offset === 0 ? blockIdx : blockIdx + 1;
  if (usedBlocks !== blocks.length) {
    return {
      ok: false,
      detail: `blocksConsumed mismatch: transcript recorded ${blocks.length}, replay used ${usedBlocks}`,
    };
  }
  return { ok: true, detail: null };
}

/**
 * Standalone, zero-network-call WebCrypto verifier for completed (SETTLED or VOIDED) managed game receipts.
 * Runs identically in Node 20+ and modern browsers via `globalThis.crypto.subtle`.
 */
export async function verifySettlementReceipt<
  TRules = unknown,
  TOutcome = Record<string, unknown>,
  TActionPayload = Record<string, unknown>,
>(
  options: VerifySettlementReceiptOptions<TRules, TOutcome, TActionPayload>
): Promise<VerifyReceiptResult<TOutcome>> {
  const fail = (
    code: FairnessVerifyErrorCode,
    detail: string
  ): VerifyReceiptResult<TOutcome> => ({
    valid: false,
    beaconVerification: 'none',
    errorCode: code,
    errorDetail: detail,
    recomputedOutcome: null,
    recomputedPayoutMinor: null,
  });

  const { receipt, rulesArtifact, evaluator, verificationKeys } = options;
  if (
    !receipt ||
    receipt.v !== 1 ||
    !receipt.commitment ||
    receipt.commitment.v !== 1 ||
    !receipt.acceptedAction ||
    receipt.acceptedAction.v !== 1 ||
    typeof receipt.proofId !== 'string' ||
    !receipt.proofId.startsWith('prf_') ||
    !Number.isSafeInteger(receipt.wagerMinor) ||
    receipt.wagerMinor < 0 ||
    !Number.isSafeInteger(receipt.payoutMinor) ||
    receipt.payoutMinor < 0 ||
    !Number.isSafeInteger(receipt.netDeltaMinor)
  ) {
    return fail('MALFORMED_ENVELOPE', 'Receipt or nested commitment/acceptedAction is missing required v1 fields');
  }

  const { commitment, acceptedAction } = receipt;

  // 1. Supported protocol profile + zero profile downgrade check (§5.1)
  if (
    !(SUPPORTED_PROTOCOL_PROFILES as readonly string[]).includes(commitment.protocolProfile) ||
    !(SUPPORTED_PROTOCOL_PROFILES as readonly string[]).includes(acceptedAction.protocolProfile)
  ) {
    return fail('UNSUPPORTED_PROTOCOL_PROFILE', `Unsupported protocolProfile: ${commitment.protocolProfile}`);
  }
  if (commitment.protocolProfile !== acceptedAction.protocolProfile) {
    return fail(
      'PROFILE_DOWNGRADE_DETECTED',
      `Accepted profile ${acceptedAction.protocolProfile} differs from committed profile ${commitment.protocolProfile}`
    );
  }

  // 2. Cross-installation / context binding
  if (
    options.expectedInstallationId &&
    commitment.installationId !== options.expectedInstallationId
  ) {
    return fail(
      'CROSS_INSTALL_REPLAY',
      `Receipt installationId ${commitment.installationId} does not match expected ${options.expectedInstallationId}`
    );
  }
  if (options.expectedVenueId && commitment.venueId !== options.expectedVenueId) {
    return fail(
      'CROSS_INSTALL_REPLAY',
      `Receipt venueId ${commitment.venueId} does not match expected ${options.expectedVenueId}`
    );
  }
  if (options.expectedGameId && commitment.gameId !== options.expectedGameId) {
    return fail(
      'CONTEXT_MISMATCH',
      `Receipt gameId ${commitment.gameId} does not match expected ${options.expectedGameId}`
    );
  }
  if (
    commitment.gameId !== acceptedAction.gameId ||
    commitment.venueId !== acceptedAction.venueId ||
    commitment.installationId !== acceptedAction.installationId ||
    commitment.roundNumber !== acceptedAction.roundNumber ||
    commitment.proofId !== acceptedAction.commitmentProofId ||
    acceptedAction.wagerMinor !== receipt.wagerMinor
  ) {
    return fail('CONTEXT_MISMATCH', 'Commitment, acceptedAction, and receipt context fields do not match');
  }

  const expectedSettlementKey = formatSettlementKey({
    installationId: commitment.installationId,
    gameId: commitment.gameId,
    roundNumber: commitment.roundNumber,
    playerId: acceptedAction.playerId,
  });
  if (receipt.settlementKey !== expectedSettlementKey) {
    return fail(
      'SETTLEMENT_KEY_MISMATCH',
      `Expected settlementKey ${expectedSettlementKey}, got ${receipt.settlementKey}`
    );
  }

  // 3. Rules/config digest check
  const computedRulesDigest = evaluator.rulesConfigDigest(rulesArtifact);
  if (!timingSafeEqualHex(commitment.rulesConfigDigest, computedRulesDigest)) {
    return fail(
      'RULES_DIGEST_MISMATCH',
      `Committed rulesConfigDigest ${commitment.rulesConfigDigest} does not match rules artifact ${computedRulesDigest}`
    );
  }

  // 4. Commitment digest link in acceptedAction
  const commitmentDigest = computeCommitmentDigest(commitment);
  if (!timingSafeEqualHex(acceptedAction.commitmentDigest, commitmentDigest)) {
    return fail('COMMITMENT_DIGEST_MISMATCH', 'acceptedAction.commitmentDigest does not match commitment');
  }

  // 5. Verify all three host Ed25519 signatures (commitment, acceptedAction, receipt) via WebCrypto
  const commitKey = findVerificationKey(verificationKeys, commitment.hostKeyId, commitment.issuedAtMs);
  const acceptKey = findVerificationKey(verificationKeys, acceptedAction.hostKeyId, acceptedAction.acceptedAtMs);
  const receiptKey = findVerificationKey(verificationKeys, receipt.hostKeyId, receipt.settledAtMs);
  if (!commitKey || !acceptKey || !receiptKey) {
    return fail('UNKNOWN_HOST_KEY', 'One or more hostKeyId entries are missing or expired for their timestamp');
  }

  const [commitSigOk, acceptSigOk, receiptSigOk] = await Promise.all([
    verifyEd25519SignatureWebCrypto({
      publicKeyHex: commitKey.publicKeyHex,
      publicKeySpkiBase64: commitKey.publicKeySpkiBase64,
      message: formatFairnessSigningPayload('commitment', stripCommitmentSignature(commitment)),
      signatureBase64Url: commitment.hostSignature,
    }),
    verifyEd25519SignatureWebCrypto({
      publicKeyHex: acceptKey.publicKeyHex,
      publicKeySpkiBase64: acceptKey.publicKeySpkiBase64,
      message: formatFairnessSigningPayload('accepted-action', stripAcceptedActionSignature(acceptedAction)),
      signatureBase64Url: acceptedAction.hostSignature,
    }),
    verifyEd25519SignatureWebCrypto({
      publicKeyHex: receiptKey.publicKeyHex,
      publicKeySpkiBase64: receiptKey.publicKeySpkiBase64,
      message: formatFairnessSigningPayload('settlement-receipt', stripSettlementReceiptSignature(receipt)),
      signatureBase64Url: receipt.hostSignature,
    }),
  ]);
  if (!commitSigOk || !acceptSigOk || !receiptSigOk) {
    return fail('INVALID_HOST_SIGNATURE', 'Ed25519 host signature verification failed');
  }

  // 6. Receipt hash integrity
  const { receiptHash, ...unsignedReceiptWithoutHash } = stripSettlementReceiptSignature(receipt);
  const expectedReceiptHash = computeReceiptHash(unsignedReceiptWithoutHash);
  if (!timingSafeEqualHex(receiptHash, expectedReceiptHash)) {
    return fail('RECEIPT_HASH_MISMATCH', 'receipt.receiptHash does not match canonical payload digest');
  }

  // 7. Terminal VOIDED path
  if (receipt.status === 'VOIDED') {
    if (
      receipt.payoutMinor !== 0 ||
      receipt.netDeltaMinor !== 0 ||
      !receipt.voidReason ||
      receipt.voidPolicy !== 'REFUND_RESERVED_ONCE'
    ) {
      return fail(
        'INVALID_VOID_SETTLEMENT',
        'VOIDED receipt must have payoutMinor=0, netDeltaMinor=0, voidReason, and REFUND_RESERVED_ONCE policy'
      );
    }
    if (receipt.revealedServerSeed !== null) {
      const revealedHash = await sha256HexWebCrypto(receipt.revealedServerSeed);
      if (!timingSafeEqualHex(revealedHash, commitment.serverSeedHash)) {
        return fail('SEED_COMMITMENT_MISMATCH', 'Revealed seed on VOIDED receipt failed SHA-256 preimage check');
      }
    }
    return {
      valid: true,
      beaconVerification: 'none',
      errorCode: null,
      errorDetail: null,
      recomputedOutcome: null,
      recomputedPayoutMinor: 0,
    };
  }

  // 8. Terminal SETTLED path: verify revealed server seed against SHA-256 commitment via WebCrypto
  const seedToVerify = options.revealedServerSeed ?? receipt.revealedServerSeed;
  if (!seedToVerify || typeof seedToVerify !== 'string') {
    return fail('MISSING_REVEALED_SEED', 'SETTLED receipt requires revealedServerSeed');
  }
  const computedSeedHash = await sha256HexWebCrypto(seedToVerify);
  if (!isSha256Hex(commitment.serverSeedHash) || !timingSafeEqualHex(computedSeedHash, commitment.serverSeedHash)) {
    return fail(
      'SEED_COMMITMENT_MISMATCH',
      `SHA-256(revealedServerSeed)=${computedSeedHash} != serverSeedHash=${commitment.serverSeedHash}`
    );
  }

  // 9. Verify drand beacon evidence when using the anchored profile (`mvz-pfg-managed-drand-v1`)
  const transcript: DrawTranscriptEnvelope | null = receipt.drawTranscript;
  if (!transcript || transcript.v !== 1 || !Array.isArray(transcript.draws)) {
    return fail('TRANSCRIPT_MISMATCH', 'Missing or malformed drawTranscript on SETTLED receipt');
  }

  if (commitment.protocolProfile === 'mvz-pfg-managed-drand-v1') {
    const ev = transcript.beaconEvidence;
    if (
      !ev ||
      ev.provider !== 'drand-quicknet' ||
      ev.chainHash !== DRAND_QUICKNET_CHAIN_HASH ||
      ev.round === null || !Number.isSafeInteger(ev.round) || ev.round < 1 ||
      commitment.beaconPolicy?.mode !== 'drand-quicknet-future-round' ||
      commitment.beaconPolicy.chainHash !== DRAND_QUICKNET_CHAIN_HASH ||
      ev.round !== acceptedAction.scheduledBeaconRound ||
      !ev.randomness ||
      !isSha256Hex(ev.randomness) ||
      !ev.signature ||
      !/^[0-9a-f]{96}$/i.test(ev.signature)
    ) {
      return fail('INVALID_BEACON_EVIDENCE', 'Anchored drand profile requires valid quicknet round, randomness, and 48-byte G1 signature');
    }
    // Scheduled beacon emission time must strictly follow acceptance timestamp so inputs were frozen before pulse existed
    const pulseTimeMs = drandQuicknetRoundUnixMs(ev.round);
    if (pulseTimeMs <= acceptedAction.acceptedAtMs) {
      return fail(
        'INVALID_BEACON_EVIDENCE',
        `Scheduled drand round ${ev.round} (${pulseTimeMs}) did not occur strictly after acceptedAtMs (${acceptedAction.acceptedAtMs})`
      );
    }
    try {
      if (!await verifyQuicknetPulse(ev.round, ev.signature, ev.randomness)) {
        return fail('INVALID_BEACON_EVIDENCE', 'Quicknet pulse failed verification under the trusted chain key');
      }
      if (options.verifyDrandBlsSignature && !await options.verifyDrandBlsSignature({
        round: ev.round,
        signatureHex: ev.signature.toLowerCase(),
        randomnessHex: ev.randomness.toLowerCase(),
      })) {
        return fail('INVALID_BEACON_EVIDENCE', 'Additional drand signature verification failed');
      }
    } catch {
      return fail('INVALID_BEACON_EVIDENCE', 'Quicknet signature verification failed');
    }
  } else {
    const ev = transcript.beaconEvidence;
    if (!ev || commitment.beaconPolicy?.mode !== 'offline-commit-reveal' ||
        commitment.beaconPolicy.chainHash !== null || acceptedAction.scheduledBeaconRound !== null ||
        ev.provider !== 'offline-commit-reveal' || ev.round !== null || ev.randomness !== null ||
        ev.chainHash !== null || ev.signature !== null || ev.publishedAtMs !== null) {
      return fail('INVALID_BEACON_EVIDENCE', 'Malformed offline beaconEvidence');
    }
  }

  // 10. Recompute canonical baseMessage and verify every HMAC-SHA256 block via WebCrypto
  const streamCtx = {
    gameId: commitment.gameId,
    venueId: commitment.venueId,
    installationId: commitment.installationId,
    roundNumber: commitment.roundNumber,
    combinedClientSeed: acceptedAction.combinedClientSeed,
    beaconRound: transcript.beaconEvidence.round,
    beaconRandomness: transcript.beaconEvidence.randomness,
  };
  const expectedBaseMessage = formatFairStreamMessage(streamCtx);
  const expectedBeaconTag = formatBeaconTag(streamCtx);
  if (transcript.baseMessage !== expectedBaseMessage || transcript.beaconTag !== expectedBeaconTag) {
    return fail('TRANSCRIPT_MISMATCH', 'Transcript baseMessage or beaconTag does not match canonical round inputs');
  }

  const webCryptoBlocks = await deriveStreamBlocksWebCrypto(
    seedToVerify,
    expectedBaseMessage,
    transcript.blocksConsumed
  );

  // Cross-check sync HMAC blocks == WebCrypto HMAC blocks byte-for-byte
  const replayCheck = replayDrawsFromBlocks(webCryptoBlocks, transcript.draws);
  if (!replayCheck.ok) {
    return fail('TRANSCRIPT_MISMATCH', replayCheck.detail ?? 'Draw transcript mismatch');
  }

  // 11. Re-execute deterministic rules evaluator and compare outcome + exact integer minor-unit payout
  const freshStream = createFairByteStream({
    ...streamCtx,
    serverSeed: seedToVerify,
  });
  const evaluated = evaluator.evaluate({
    stream: freshStream,
    acceptedAction,
    rules: rulesArtifact,
  });

  const evalDraws = freshStream.draws();
  if (
    freshStream.blocksConsumed() !== transcript.blocksConsumed ||
    evalDraws.length !== transcript.draws.length ||
    evalDraws.some(
      (d, idx) =>
        d.maxExclusive !== transcript.draws[idx].maxExclusive ||
        d.value !== transcript.draws[idx].value ||
        d.rejections !== transcript.draws[idx].rejections
    )
  ) {
    return fail('TRANSCRIPT_MISMATCH', 'Evaluator draw consumption diverged from recorded drawTranscript');
  }

  // Also ensure sync stream block bytes matched WebCrypto block bytes
  if (transcript.blocksConsumed > 0) {
    const checkStream = createFairByteStream({ ...streamCtx, serverSeed: seedToVerify });
    for (let b = 0; b < webCryptoBlocks.length; b++) {
      const dv = new DataView(
        webCryptoBlocks[b].buffer,
        webCryptoBlocks[b].byteOffset,
        webCryptoBlocks[b].byteLength
      );
      for (let off = 0; off < 32; off += 4) {
        if (checkStream.nextUint32() !== dv.getUint32(off, false)) {
          return fail('TRANSCRIPT_MISMATCH', `Sync vs WebCrypto block mismatch at block ${b}`);
        }
      }
    }
  }

  if (canonicalizeJson(evaluated.outcome) !== canonicalizeJson(receipt.outcome)) {
    return fail(
      'OUTCOME_MISMATCH',
      `Recomputed outcome does not match receipt outcome (${bytesToHex(new Uint8Array([0]))})`
    );
  }

  if (
    !Number.isSafeInteger(evaluated.payoutMinor) ||
    evaluated.payoutMinor !== receipt.payoutMinor ||
    receipt.netDeltaMinor !== receipt.payoutMinor - receipt.wagerMinor
  ) {
    return fail(
      'PAYOUT_MISMATCH',
      `Expected payoutMinor=${evaluated.payoutMinor} and netDelta=${evaluated.payoutMinor - receipt.wagerMinor}, got payoutMinor=${receipt.payoutMinor} netDelta=${receipt.netDeltaMinor}`
    );
  }

  return {
    valid: true,
    beaconVerification: commitment.protocolProfile === 'mvz-pfg-managed-drand-v1' ? 'independent-quicknet' : 'none',
    errorCode: null,
    errorDetail: null,
    recomputedOutcome: evaluated.outcome,
    recomputedPayoutMinor: evaluated.payoutMinor,
  };
}
