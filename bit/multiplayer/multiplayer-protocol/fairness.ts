/**
 * `MVZ-PFG-v1` commit-reveal primitives for creator match rooms.
 *
 * Pure synchronous TypeScript with no platform crypto, so one implementation runs in Node, in the
 * creator iframe and in a QuickJS isolate. Draw for draw identical to `CreatorMatchRoom`:
 *
 *   commitment = SHA-256(utf8(serverSeedHex))
 *   draw[i]    = first 32 bits, big endian, of
 *                HMAC-SHA256(key = bytes(serverSeedHex), `${roomId}|${clientSeedTranscript}|${i}`)
 */
import type { CreatorFairRng, MultiplayerFairnessReveal } from './contract'

const UINT32_SPAN = 0x1_0000_0000
const HEX_32_BYTES_RE = /^[0-9a-f]{64}$/i

/* ------------------------------------------------------------------ SHA-256 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/** UTF-8 encoder that matches `TextEncoder`, including U+FFFD for lone surrogates. */
export function utf8Bytes(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    let cp = text.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdfff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (cp <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00)
        i += 1
      } else {
        cp = 0xfffd
      }
    }
    if (cp < 0x80) out.push(cp)
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63))
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63))
    else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63))
    }
  }
  return Uint8Array.from(out)
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) throw new TypeError('Invalid hex string')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function sha256(message: Uint8Array): Uint8Array {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const padded = new Uint8Array((((message.length + 8) >> 6) + 1) << 6)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(message.length / 0x2000_0000), false)
  view.setUint32(padded.length - 4, (message.length << 3) >>> 0, false)

  const w = new Uint32Array(64)
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(block + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15]!
      const y = w[i - 2]!
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
      hh = g; g = f; f = e; e = (d + t1) | 0
      d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0]! += a; h[1]! += b; h[2]! += c; h[3]! += d; h[4]! += e; h[5]! += f; h[6]! += g; h[7]! += hh
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  h.forEach((word, i) => outView.setUint32(i * 4, word, false))
  return out
}

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8Bytes(text)))
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64)
  block.set(key.length > 64 ? sha256(key) : key)
  const inner = new Uint8Array(64 + message.length)
  const outer = new Uint8Array(96)
  for (let i = 0; i < 64; i += 1) {
    inner[i] = block[i]! ^ 0x36
    outer[i] = block[i]! ^ 0x5c
  }
  inner.set(message, 64)
  outer.set(sha256(inner), 64)
  return sha256(outer)
}

/* ------------------------------------------------------------------ Sampling */

/** Wraps a raw uint32 source with the unbiased `ctx.rng` surface (32-bit rejection sampling). */
export function createFairRngFromSource(nextRaw: () => number): CreatorFairRng {
  const nextUint32 = (): number => nextRaw() >>> 0
  const nextInt = (maxExclusive: number): number => {
    if (!Number.isSafeInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > UINT32_SPAN) {
      throw new RangeError(`Invalid nextInt maxExclusive: ${String(maxExclusive)}`)
    }
    if (maxExclusive === 1) return 0
    const limit = UINT32_SPAN - (UINT32_SPAN % maxExclusive)
    for (;;) {
      const candidate = nextUint32()
      if (candidate < limit) return candidate % maxExclusive
    }
  }
  return Object.freeze({
    nextUint32,
    nextInt,
    nextFloat01: () => nextUint32() / UINT32_SPAN,
    shuffle: <T>(items: readonly T[]): T[] => {
      if (!Array.isArray(items)) throw new TypeError('shuffle expects an array')
      const copy = items.slice() as T[]
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = nextInt(i + 1)
        const tmp = copy[i]!
        copy[i] = copy[j]!
        copy[j] = tmp
      }
      return copy
    },
  })
}

/* ------------------------------------------------------------------ Match stream */

export function sanitizeClientSeed(raw: unknown, fallbackPlayerId: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 48)
    if (cleaned.length > 0) return cleaned
  }
  return `seed_${fallbackPlayerId.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 32)}`
}

export interface MatchFairRng {
  readonly commitmentHex: string
  readonly rng: CreatorFairRng
  /** First seed recorded for a seat wins, exactly as in the production room. */
  recordPlayerSeed(seatIndex: number, playerId: string, rawClientSeed?: unknown): void
  getClientSeedTranscript(): string
  getTotalDraws(): number
  reveal(): MultiplayerFairnessReveal
}

/** `serverSeedHex` is required: callers own entropy, and this module never reads any. */
export function createMatchFairRng(roomId: string, serverSeedHex: string): MatchFairRng {
  if (!HEX_32_BYTES_RE.test(serverSeedHex)) {
    throw new TypeError('serverSeedHex must be 64 hexadecimal characters')
  }
  const seedHex = serverSeedHex.toLowerCase()
  const key = hexToBytes(seedHex)
  const commitmentHex = sha256Hex(seedHex)
  const seeds = new Map<number, string>()
  let totalDraws = 0

  const getClientSeedTranscript = (): string =>
    seeds.size === 0
      ? 'empty'
      : [...seeds.entries()].sort((a, b) => a[0] - b[0]).map(([seat, entry]) => `${seat}:${entry}`).join('|')

  const rng = createFairRngFromSource(() => {
    const draw = drawUint32(key, roomId, getClientSeedTranscript(), totalDraws)
    totalDraws += 1
    return draw
  })

  return {
    commitmentHex,
    rng,
    recordPlayerSeed(seatIndex, playerId, rawClientSeed) {
      if (!seeds.has(seatIndex)) {
        seeds.set(seatIndex, `${playerId}:${sanitizeClientSeed(rawClientSeed, playerId)}`)
      }
    },
    getClientSeedTranscript,
    getTotalDraws: () => totalDraws,
    reveal: () => ({
      serverSeedHex: seedHex,
      serverSeedCommitmentHex: commitmentHex,
      clientSeedTranscript: getClientSeedTranscript(),
      totalDraws,
    }),
  }
}

function drawUint32(key: Uint8Array, roomId: string, transcript: string, drawIndex: number): number {
  const digest = hmacSha256(key, utf8Bytes(`${roomId}|${transcript}|${drawIndex}`))
  return new DataView(digest.buffer).getUint32(0, false)
}

/* ------------------------------------------------------------------ Verification */

export type FairnessFailure =
  | 'malformed_reveal'
  | 'seed_does_not_match_commitment'
  | 'commitment_changed_since_join'

export type FairnessVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: FairnessFailure }

/**
 * Proves that the revealed server seed is the one committed to when the player joined.
 *
 * Always pass the commitment received in `MP_ROOM_JOINED`. Comparing a reveal only with the
 * commitment inside that same reveal proves nothing, because both arrive together.
 */
export function verifyFairnessReveal(
  reveal: MultiplayerFairnessReveal,
  commitmentHexAtJoin: string,
): FairnessVerification {
  if (
    !reveal ||
    typeof reveal !== 'object' ||
    typeof reveal.serverSeedHex !== 'string' ||
    !HEX_32_BYTES_RE.test(reveal.serverSeedHex) ||
    typeof reveal.serverSeedCommitmentHex !== 'string' ||
    typeof reveal.clientSeedTranscript !== 'string' ||
    !Number.isSafeInteger(reveal.totalDraws) ||
    reveal.totalDraws < 0
  ) {
    return { ok: false, error: 'malformed_reveal' }
  }
  if (sha256Hex(reveal.serverSeedHex.toLowerCase()) !== reveal.serverSeedCommitmentHex) {
    return { ok: false, error: 'seed_does_not_match_commitment' }
  }
  if (reveal.serverSeedCommitmentHex !== commitmentHexAtJoin) {
    return { ok: false, error: 'commitment_changed_since_join' }
  }
  return { ok: true }
}

/**
 * Recomputes one raw draw. `transcriptAtDraw` is the client seed transcript when the draw happened,
 * which is shorter than the revealed transcript for draws made before the last player joined.
 */
export function recomputeUint32Draw(
  roomId: string,
  serverSeedHex: string,
  transcriptAtDraw: string,
  drawIndex: number,
): number {
  if (typeof serverSeedHex !== 'string' || !HEX_32_BYTES_RE.test(serverSeedHex)) {
    throw new TypeError('serverSeedHex must be 64 hexadecimal characters')
  }
  if (typeof roomId !== 'string' || !roomId.trim()) throw new TypeError('roomId must be non-empty')
  if (typeof transcriptAtDraw !== 'string' || !transcriptAtDraw.trim()) {
    throw new TypeError('transcriptAtDraw must be non-empty')
  }
  if (!Number.isSafeInteger(drawIndex) || drawIndex < 0) {
    throw new RangeError('drawIndex must be a non-negative safe integer')
  }
  return drawUint32(hexToBytes(serverSeedHex), roomId, transcriptAtDraw, drawIndex)
}
