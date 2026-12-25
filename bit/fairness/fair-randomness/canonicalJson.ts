import { sha256Hex, sha256HexWebCrypto } from './cryptoPrimitives.js';

/**
 * Canonical deterministic JSON serialization (RFC 8785 / JCS subset) and SHA-256 digest rules.
 *
 * - Object keys sorted lexicographically by UTF-16 code units.
 * - Undefined object fields omitted; undefined at root or inside arrays throws TypeError.
 * - Non-finite numbers (NaN, Infinity, -Infinity) and BigInt throw TypeError.
 * - Negative zero normalized to `0`.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Non-finite number in canonical JSON: ${String(value)}`);
    }
    if (Object.is(value, -0)) return '0';
    return JSON.stringify(value);
  }
  if (t === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      if (item === undefined) {
        throw new TypeError('Undefined array element is not permitted in canonical JSON');
      }
      return canonicalizeJson(item);
    });
    return `[${items.join(',')}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
    return `{${pairs.join(',')}}`;
  }
  throw new TypeError(`Unsupported type in canonical JSON: ${t}`);
}

export function canonicalSha256Hex(value: unknown): string {
  return sha256Hex(canonicalizeJson(value));
}

export async function canonicalSha256HexWebCrypto(value: unknown): Promise<string> {
  return sha256HexWebCrypto(canonicalizeJson(value));
}

/** Domain-separated UTF-8 signing preimage for versioned host Ed25519 signatures. */
export type FairnessSignatureDomain = 'commitment' | 'accepted-action' | 'settlement-receipt' | 'audit-checkpoint';

export function formatFairnessSigningPayload(domain: FairnessSignatureDomain, unsignedEnvelope: unknown): string {
  return `MVZ-FAIRNESS-SIG-v1|${domain}|${canonicalizeJson(unsignedEnvelope)}`;
}
