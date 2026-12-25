import { hmacSha256Bytes, hmacSha256BytesWebCrypto } from './cryptoPrimitives.js';
import {
  CLIENT_SEED_REGEX,
  DRAND_QUICKNET_GENESIS_UNIX_SEC,
  DRAND_QUICKNET_PERIOD_SEC,
  type DrawStepRecord,
  type FairByteStream,
} from './envelopes.js';

/**
 * MVZ-PFG-v1 §2.2, §2.3, §2.4 byte-identical stream derivation, client-seed combiner,
 * predetermined future drand round selector, and 32-bit rejection sampler.
 */

export interface FairStreamContext {
  serverSeed: string;
  gameId: string;
  venueId: string;
  installationId: string;
  roundNumber: number;
  combinedClientSeed: string;
  beaconRound: number | null;
  beaconRandomness: string | null;
}

export interface ClientSeedParticipant {
  playerId: string;
  seatIndex: number | null;
  clientSeed: string;
}

export function isValidClientSeed(seed: unknown): seed is string {
  return typeof seed === 'string' && CLIENT_SEED_REGEX.test(seed);
}

/**
 * Canonical multi-party client seed combiner (MVZ-PFG-v1 §2.2).
 * Sorts participants deterministically by `(seatIndex ?? 9999, playerId)` using English locale order.
 */
export function combineClientSeeds(participants: ReadonlyArray<ClientSeedParticipant>): string {
  if (participants.length === 0) return 'house-solo';
  for (const p of participants) {
    if (!p.playerId || typeof p.playerId !== 'string') {
      throw new TypeError('Participant playerId must be a non-empty string');
    }
    if (!isValidClientSeed(p.clientSeed)) {
      throw new RangeError(`Invalid clientSeed for ${p.playerId}: ${String(p.clientSeed)}`);
    }
  }
  const sorted = [...participants].sort((a, b) => {
    const sa = a.seatIndex ?? 9999;
    const sb = b.seatIndex ?? 9999;
    if (sa !== sb) return sa - sb;
    return a.playerId.localeCompare(b.playerId, 'en');
  });
  return sorted.map((p) => `${p.playerId}:${p.clientSeed}`).join('|');
}

/** Sub-turn / multi-roll substream convention (`:seq:{rollSeq}`) from fairness-primitives.md. */
export function formatSubstreamClientSeed(combinedClientSeed: string, rollSeq: number): string {
  if (!Number.isInteger(rollSeq) || rollSeq < 1) {
    throw new RangeError(`Invalid rollSeq: ${rollSeq}`);
  }
  return `${combinedClientSeed}:seq:${rollSeq}`;
}

export function formatBeaconTag(ctx: {
  beaconRound: number | null;
  beaconRandomness: string | null;
}): string {
  return ctx.beaconRound !== null && ctx.beaconRandomness
    ? `drand:${ctx.beaconRound}:${ctx.beaconRandomness}`
    : 'drand:offline';
}

/**
 * Canonical stream base message (MVZ-PFG-v1 §2.4 & fairness-primitives.md verbatim):
 * `"{gameId}|{venueId}|{installationId}|r:{roundNumber}|{combinedClientSeed}|{beaconTag}"`
 */
export function formatFairStreamMessage(ctx: Omit<FairStreamContext, 'serverSeed'>): string {
  if (!Number.isInteger(ctx.roundNumber) || ctx.roundNumber < 1) {
    throw new RangeError(`Invalid roundNumber: ${ctx.roundNumber}`);
  }
  const beaconTag = formatBeaconTag(ctx);
  return `${ctx.gameId}|${ctx.venueId}|${ctx.installationId}|r:${ctx.roundNumber}|${ctx.combinedClientSeed}|${beaconTag}`;
}

/**
 * Predetermined future drand quicknet round selection rule (§5.1):
 * Selects the `k`-th (`k = futureRoundOffsetPeriods >= 1`) quicknet round whose scheduled emission time
 * (`genesis + (round - 1) * 3s`) is strictly greater than `acceptCutoffMs` (`R = floor((cutoffSec - genesis) / 3) + 1 + k`).
 * The resulting emission lead satisfies `(k - 1) * 3,000 ms < drandQuicknetRoundUnixMs(R) - acceptCutoffMs <= k * 3,000 ms`
 * (pass `futureRoundOffsetPeriods >= 2` when at least one full `3,000 ms` period of margin is required).
 */
export function selectFutureDrandQuicknetRound(
  acceptCutoffMs: number,
  futureRoundOffsetPeriods = 1
): number {
  if (!Number.isFinite(acceptCutoffMs) || acceptCutoffMs <= 0) {
    throw new RangeError(`Invalid acceptCutoffMs: ${acceptCutoffMs}`);
  }
  if (!Number.isInteger(futureRoundOffsetPeriods) || futureRoundOffsetPeriods < 1) {
    throw new RangeError(`Invalid futureRoundOffsetPeriods: ${futureRoundOffsetPeriods}`);
  }
  const cutoffSec = acceptCutoffMs / 1000;
  // Quicknet round R publishes at unix time `genesis + (R - 1) * period`.
  // Smallest R with `genesis + (R - 1) * period > cutoffSec` is `floor((cutoffSec - genesis) / period) + 2`.
  const elapsedPeriods = Math.floor((cutoffSec - DRAND_QUICKNET_GENESIS_UNIX_SEC) / DRAND_QUICKNET_PERIOD_SEC);
  return Math.max(1, elapsedPeriods + 1 + futureRoundOffsetPeriods);
}

export function drandQuicknetRoundUnixMs(round: number): number {
  if (!Number.isInteger(round) || round < 1) {
    throw new RangeError(`Invalid drand round: ${round}`);
  }
  return (DRAND_QUICKNET_GENESIS_UNIX_SEC + (round - 1) * DRAND_QUICKNET_PERIOD_SEC) * 1000;
}

export function formatSettlementKey(params: {
  installationId: string;
  gameId: string;
  roundNumber: number;
  playerId: string;
}): string {
  return `${params.installationId}:${params.gameId}:r${params.roundNumber}:${params.playerId}`;
}

/**
 * Synchronous deterministic counter-mode HMAC-SHA256 byte stream and unbiased 32-bit rejection sampler.
 * Reproduces fairness-primitives.md byte-for-byte including edge and error cases.
 */
export function createFairByteStream(ctx: FairStreamContext): FairByteStream {
  if (typeof ctx.serverSeed !== 'string' || ctx.serverSeed.length === 0) {
    throw new TypeError('serverSeed must be a non-empty string');
  }
  const beaconTag = formatBeaconTag(ctx);
  const baseMessage = formatFairStreamMessage(ctx);
  let counter = 0;
  let buffer: Uint8Array = new Uint8Array(0);
  let view = new DataView(buffer.buffer);
  let offset = 0;
  const recordedDraws: DrawStepRecord[] = [];

  function refill(): void {
    buffer = hmacSha256Bytes(ctx.serverSeed, `${baseMessage}|ctr:${counter}`);
    view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    counter += 1;
    offset = 0;
  }

  function nextUint32(): number {
    if (offset + 4 > buffer.byteLength) refill();
    const val = view.getUint32(offset, false); // big-endian uint32
    offset += 4;
    return val;
  }

  function nextUniformInt(maxExclusive: number, tag = `draw_${recordedDraws.length}`): number {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0 || maxExclusive > 0x1_0000_0000) {
      throw new RangeError(`Invalid maxExclusive: ${maxExclusive}`);
    }
    if (maxExclusive === 1) {
      recordedDraws.push({
        step: recordedDraws.length,
        tag,
        maxExclusive: 1,
        value: 0,
        rejections: 0,
      });
      return 0;
    }
    const range = 0x1_0000_0000;
    const limit = range - (range % maxExclusive);
    let rejections = 0;
    while (true) {
      const candidate = nextUint32();
      if (candidate < limit) {
        const value = candidate % maxExclusive;
        recordedDraws.push({
          step: recordedDraws.length,
          tag,
          maxExclusive,
          value,
          rejections,
        });
        return value;
      }
      rejections += 1;
    }
  }

  function nextFloat01(): number {
    return nextUint32() / 0x1_0000_0000;
  }

  function nextGaussianApprox(): number {
    const sum = nextFloat01() + nextFloat01() + nextFloat01() + nextFloat01();
    return (sum - 2.0) * 1.7320508075688772;
  }

  function shuffleInPlace<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = nextUniformInt(i + 1, `shuffle_${i}`);
      const tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
    return items;
  }

  return {
    baseMessage,
    beaconTag,
    nextUint32,
    nextUniformInt,
    nextFloat01,
    nextGaussianApprox,
    shuffleInPlace,
    blocksConsumed: () => counter,
    draws: () => recordedDraws.map((d) => ({ ...d })),
  };
}

/**
 * Derives `blockCount` counter-mode HMAC-SHA256 blocks through native WebCrypto (`crypto.subtle.sign`)
 * so browser and Node verifiers prove hardware/native WebCrypto byte-identity against the sync stream.
 */
export async function deriveStreamBlocksWebCrypto(
  serverSeed: string,
  baseMessage: string,
  blockCount: number
): Promise<Uint8Array[]> {
  if (!Number.isInteger(blockCount) || blockCount < 0) {
    throw new RangeError(`Invalid blockCount: ${blockCount}`);
  }
  const blocks: Uint8Array[] = [];
  for (let ctr = 0; ctr < blockCount; ctr++) {
    blocks.push(await hmacSha256BytesWebCrypto(serverSeed, `${baseMessage}|ctr:${ctr}`));
  }
  return blocks;
}
