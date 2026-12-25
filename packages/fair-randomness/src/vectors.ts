/**
 * Published positive and negative cryptographic test vectors for @multyverz/fair-randomness.
 * Every vector must pass identically in Node and in Browser WebCrypto.
 */

export interface StreamTestVector {
  id: string;
  serverSeed: string;
  expectedServerSeedHash: string;
  context: {
    gameId: string;
    venueId: string;
    installationId: string;
    roundNumber: number;
    combinedClientSeed: string;
    beaconRound: number | null;
    beaconRandomness: string | null;
  };
  expectedBaseMessage: string;
  expectedBlock0Hex: string;
  expectedBlock1Hex: string;
  expectedFirst8Uint32: readonly [number, number, number, number, number, number, number, number];
  expectedFiveReelStops64: readonly [number, number, number, number, number];
  /** Boundary vector: maxExclusive = 0x80000001 (2147483649) -> limit = 2147483649 -> rejects u32[0..2], accepts u32[3]. */
  expectedHighBoundaryDraw: {
    maxExclusive: number;
    value: number;
    rejections: number;
  };
}

export const FAIR_STREAM_VECTOR_V1: StreamTestVector = {
  id: 'mvz-fair-stream-slots-base-v1',
  serverSeed: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
  expectedServerSeedHash: 'da755f2f38e33e8871369d2166194343aca291752c4e529399ae0f4a8cb1aafd',
  context: {
    gameId: 'app-slots',
    venueId: 'sf:79-meadowbrook',
    installationId: 'inst_79mb_slots_a',
    roundNumber: 1,
    combinedClientSeed: 'mvz:uSyntheticPlayer01:lucky-pharaoh-777',
    beaconRound: null,
    beaconRandomness: null,
  },
  expectedBaseMessage:
    'app-slots|sf:79-meadowbrook|inst_79mb_slots_a|r:1|mvz:uSyntheticPlayer01:lucky-pharaoh-777|drand:offline',
  expectedBlock0Hex: 'e447cc38b716c18f98f5c3b9275bd94bdab9cfcd682bc7c0c71d02c84448f28a',
  expectedBlock1Hex: 'acfc4eb1d00e7d38a9f80178e02df99506cca59bfc48cfbc39deb3bce38b5d78',
  expectedFirst8Uint32: [
    3829910584,
    3071721871,
    2566243257,
    660330827,
    3669610445,
    1747699648,
    3340567240,
    1145631370,
  ],
  expectedFiveReelStops64: [56, 15, 57, 11, 13],
  expectedHighBoundaryDraw: {
    maxExclusive: 0x8000_0001,
    value: 660330827,
    rejections: 3,
  },
};

export const NEGATIVE_SAMPLER_BOUNDS: ReadonlyArray<{ label: string; badMaxExclusive: number }> = [
  { label: 'zero', badMaxExclusive: 0 },
  { label: 'negative', badMaxExclusive: -6 },
  { label: 'non-integer-float', badMaxExclusive: 6.5 },
  { label: 'above-2^32', badMaxExclusive: 0x1_0000_0001 },
  { label: 'nan', badMaxExclusive: Number.NaN },
  { label: 'positive-infinity', badMaxExclusive: Number.POSITIVE_INFINITY },
];

export const SYNTHETIC_HOST_ED25519_PUBLIC_KEY = {
  kid: 'mvz-fixture-ed25519-2026-01',
  alg: 'Ed25519' as const,
  publicKeyHex: 'cce0ca9ad24b8cba903f4c73c79fd50aa90953bc05d67c4299f72f071b672d5a',
  publicKeySpkiBase64: 'MCowBQYDK2VwAyEAzODKmtJLjLqQP0xzx5_VCqkJU7wF1nxCmfcvBxtnLVo',
  status: 'active' as const,
  createdAtMs: 1796428800000,
  retiredAtMs: null,
};
