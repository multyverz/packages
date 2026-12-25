import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  createFairRngFromSource,
  createMatchFairRng,
  hmacSha256,
  recomputeUint32Draw,
  sanitizeClientSeed,
  sha256,
  utf8Bytes,
  verifyFairnessReveal,
} from '../src/fairness'

const SEED = 'ab'.repeat(32)

describe('primitives match node:crypto', () => {
  it('SHA-256 at every length around the padding boundaries', () => {
    for (let length = 0; length <= 200; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37) & 255)
      expect(Buffer.from(sha256(bytes)).toString('hex')).toBe(createHash('sha256').update(bytes).digest('hex'))
    }
  })

  it('HMAC-SHA256 for short, block-sized and oversized keys', () => {
    for (const size of [0, 1, 32, 64, 65, 200]) {
      const key = Uint8Array.from({ length: size }, (_, i) => i & 255)
      const message = utf8Bytes(`message ${size}`)
      expect(Buffer.from(hmacSha256(key, message)).toString('hex')).toBe(
        createHmac('sha256', key).update(message).digest('hex'),
      )
    }
  })

  it('UTF-8 encoding, including lone surrogates', () => {
    for (const text of ['plain', '\u00e9\u4e16', '\u{1f3b2}', 'a\ud800b', '\udc00']) {
      expect(Buffer.from(utf8Bytes(text))).toEqual(Buffer.from(new TextEncoder().encode(text)))
    }
  })
})

describe('match stream', () => {
  // Independent restatement of services/multiplayer/src/sandbox/fairRng.ts at 2bb945f.
  const reference = (roomId: string, transcript: string, index: number) =>
    createHmac('sha256', Buffer.from(SEED, 'hex'))
      .update(`${roomId}|${transcript}|${index}`, 'utf8')
      .digest()
      .readUInt32BE(0)

  it('matches the production draw derivation as seats join', () => {
    const fair = createMatchFairRng('room-1', SEED)
    expect(fair.rng.nextUint32()).toBe(reference('room-1', 'empty', 0))
    fair.recordPlayerSeed(1, 'mvz:u2', 'bob')
    fair.recordPlayerSeed(0, 'mvz:u1', 'alice')
    expect(fair.getClientSeedTranscript()).toBe('0:mvz:u1:alice|1:mvz:u2:bob')
    expect(fair.rng.nextUint32()).toBe(reference('room-1', '0:mvz:u1:alice|1:mvz:u2:bob', 1))
    expect(recomputeUint32Draw('room-1', SEED, 'empty', 0)).toBe(reference('room-1', 'empty', 0))
  })

  it('returns zero without advancing the draw index for nextInt(1)', () => {
    const fair = createMatchFairRng('r', SEED)
    expect(fair.rng.nextInt(1)).toBe(0)
    expect(fair.getTotalDraws()).toBe(0)
    expect(fair.rng.nextUint32()).toBe(reference('r', 'empty', 0))
  })

  it('requires valid seeds, room IDs, transcripts and raw draw indices', () => {
    for (const seed of [SEED.slice(2), SEED + '00', 'z'.repeat(64)]) {
      expect(() => recomputeUint32Draw('r', seed, 'empty', 0)).toThrow(TypeError)
    }
    expect(() => recomputeUint32Draw('', SEED, 'empty', 0)).toThrow(TypeError)
    expect(() => recomputeUint32Draw('r', SEED, '', 0)).toThrow(TypeError)
    for (const index of [-1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => recomputeUint32Draw('r', SEED, 'empty', index)).toThrow(RangeError)
    }
  })

  it('keeps the first seed for a seat', () => {
    const fair = createMatchFairRng('r', SEED)
    fair.recordPlayerSeed(0, 'a', 'first')
    fair.recordPlayerSeed(0, 'b', 'second')
    expect(fair.getClientSeedTranscript()).toBe('0:a:first')
  })

  it('rejects biased candidates instead of folding them', () => {
    // 2^32 % 3 is 1, so 0xffffffff is the only biased candidate.
    const queue = [0xffffffff, 5]
    expect(createFairRngFromSource(() => queue.shift()!).nextInt(3)).toBe(2)
    expect(queue).toHaveLength(0)
  })

  it('shuffles without mutating and rejects invalid bounds', () => {
    const { rng } = createMatchFairRng('r', SEED)
    const items = Object.freeze([1, 2, 3, 4, 5])
    expect([...rng.shuffle(items)].sort()).toEqual([1, 2, 3, 4, 5])
    for (const bad of [0, -1, 1.5, NaN, 2 ** 32 + 1]) expect(() => rng.nextInt(bad)).toThrow(RangeError)
    expect(rng.nextInt(1)).toBe(0)
  })

  it('sanitizes client seeds like the room does', () => {
    expect(sanitizeClientSeed(' a b! ', 'x')).toBe('ab')
    expect(sanitizeClientSeed('!!!', 'mvz:u1')).toBe('seed_mvz:u1')
    expect(sanitizeClientSeed(undefined, 'mvz:u1')).toBe('seed_mvz:u1')
  })

  it('refuses a malformed server seed', () => {
    expect(() => createMatchFairRng('r', 'nope')).toThrow(TypeError)
  })
})

describe('verifyFairnessReveal', () => {
  const fair = createMatchFairRng('r', SEED)

  it('accepts an honest reveal', () => {
    expect(verifyFairnessReveal(fair.reveal(), fair.commitmentHex)).toEqual({ ok: true })
  })

  it('normalizes uppercase seed hex before hashing', () => {
    const reveal = { ...fair.reveal(), serverSeedHex: SEED.toUpperCase() }
    expect(verifyFairnessReveal(reveal, fair.commitmentHex)).toEqual({ ok: true })
  })

  it('catches a swapped seed, a swapped commitment and garbage', () => {
    const other = createMatchFairRng('r', 'cd'.repeat(32))
    expect(verifyFairnessReveal({ ...fair.reveal(), serverSeedHex: 'cd'.repeat(32) }, fair.commitmentHex)).toEqual({
      ok: false,
      error: 'seed_does_not_match_commitment',
    })
    // Internally consistent, but not what was promised at join time.
    expect(verifyFairnessReveal(other.reveal(), fair.commitmentHex)).toEqual({
      ok: false,
      error: 'commitment_changed_since_join',
    })
    expect(verifyFairnessReveal(null as never, fair.commitmentHex)).toEqual({ ok: false, error: 'malformed_reveal' })
  })
})
