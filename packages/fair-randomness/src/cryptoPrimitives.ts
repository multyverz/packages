/**
 * Isomorphic SHA-256, HMAC-SHA256, and WebCrypto signature helpers for @multyverz/fair-randomness.
 *
 * Zero external dependencies and zero Node `Buffer` dependency so identical bytes execute synchronously
 * in Node and browsers, while async WebCrypto (`globalThis.crypto.subtle`) methods independently verify
 * commitments, HMAC blocks, and Ed25519 host signatures through native SubtleCrypto.
 */

const encoder = new TextEncoder();

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function utf8ToBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new TypeError('Invalid hex string');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buf = (globalThis as unknown as { Buffer: { from(s: string, e: string): Uint8Array } }).Buffer.from(
    padded,
    'base64'
  );
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let b64: string;
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    b64 = btoa(bin);
  } else {
    b64 = (globalThis as unknown as { Buffer: { from(b: Uint8Array): { toString(e: string): string } } }).Buffer
      .from(bytes)
      .toString('base64');
  }
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** Pure FIPS-180-4 SHA-256 digest over raw bytes. */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLenHi = Math.floor((data.length * 8) / 0x1_0000_0000);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  for (let chunk = 0; chunk < paddedLen; chunk += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(chunk + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);
  return out;
}

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? utf8ToBytes(input) : input;
  return bytesToHex(sha256Bytes(bytes));
}

/** Pure RFC-2104 HMAC-SHA256 over raw key and message bytes. */
export function hmacSha256Bytes(keyInput: string | Uint8Array, msgInput: string | Uint8Array): Uint8Array {
  const rawKey = typeof keyInput === 'string' ? utf8ToBytes(keyInput) : keyInput;
  const msg = typeof msgInput === 'string' ? utf8ToBytes(msgInput) : msgInput;
  const key = rawKey.length > 64 ? sha256Bytes(rawKey) : rawKey;

  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64 + msg.length);
  for (let i = 0; i < 64; i++) {
    const kb = i < key.length ? key[i] : 0;
    oKeyPad[i] = kb ^ 0x5c;
    iKeyPad[i] = kb ^ 0x36;
  }
  iKeyPad.set(msg, 64);
  const inner = sha256Bytes(iKeyPad);

  const outer = new Uint8Array(64 + 32);
  outer.set(oKeyPad, 0);
  outer.set(inner, 64);
  return sha256Bytes(outer);
}

export function hmacSha256Hex(keyInput: string | Uint8Array, msgInput: string | Uint8Array): string {
  return bytesToHex(hmacSha256Bytes(keyInput, msgInput));
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto globalThis.crypto.subtle is unavailable in this environment');
  }
  return subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Native WebCrypto SHA-256 digest (Node 20+ and browsers). */
export async function sha256HexWebCrypto(input: string | Uint8Array): Promise<string> {
  const subtle = getSubtle();
  const bytes = typeof input === 'string' ? utf8ToBytes(input) : input;
  const digest = await subtle.digest('SHA-256', toArrayBuffer(bytes));
  return bytesToHex(new Uint8Array(digest));
}

/** Native WebCrypto HMAC-SHA256 block derivation (Node 20+ and browsers). */
export async function hmacSha256BytesWebCrypto(
  keyInput: string | Uint8Array,
  msgInput: string | Uint8Array
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const rawKey = typeof keyInput === 'string' ? utf8ToBytes(keyInput) : keyInput;
  const msg = typeof msgInput === 'string' ? utf8ToBytes(msgInput) : msgInput;
  const cryptoKey = await subtle.importKey(
    'raw',
    toArrayBuffer(rawKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await subtle.sign('HMAC', cryptoKey, toArrayBuffer(msg));
  return new Uint8Array(sig);
}

/**
 * Verifies an Ed25519 signature over UTF-8 message bytes using native WebCrypto (`Ed25519` SPKI or 32-byte raw hex).
 */
export async function verifyEd25519SignatureWebCrypto(params: {
  publicKeyHex?: string;
  publicKeySpkiBase64?: string;
  message: string | Uint8Array;
  signatureBase64Url: string;
}): Promise<boolean> {
  try {
    const subtle = getSubtle();
    const msgBytes = typeof params.message === 'string' ? utf8ToBytes(params.message) : params.message;
    const sigBytes = base64UrlToBytes(params.signatureBase64Url);
    if (sigBytes.length !== 64) return false;

    let key: CryptoKey;
    if (params.publicKeyHex) {
      const rawPub = hexToBytes(params.publicKeyHex);
      if (rawPub.length !== 32) return false;
      key = await subtle.importKey('raw', toArrayBuffer(rawPub), { name: 'Ed25519' }, false, ['verify']);
    } else if (params.publicKeySpkiBase64) {
      const spki = base64UrlToBytes(params.publicKeySpkiBase64);
      key = await subtle.importKey('spki', toArrayBuffer(spki), { name: 'Ed25519' }, false, ['verify']);
    } else {
      return false;
    }

    return await subtle.verify({ name: 'Ed25519' }, key, toArrayBuffer(sigBytes), toArrayBuffer(msgBytes));
  } catch {
    return false;
  }
}
