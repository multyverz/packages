import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import lock from '../contract.lock.json'
import {
  CREATOR_MP_LIMITS,
  CREATOR_MP_PROFILE_SPECS,
  SAFE_INTENT_TOKEN_RE,
  validateCreatorIntentPayload,
  validateWorldMovementInput,
} from '../src/index'

const error = (intent: unknown) => {
  const result = validateCreatorIntentPayload(intent)
  return result.ok ? null : result.error
}
const nest = (depth: number): unknown => (depth === 0 ? 1 : { n: nest(depth - 1) })

describe('canonical contract', () => {
  it('is byte-identical to the pinned multyverz contract', () => {
    const source = readFileSync(new URL('../src/contract.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    expect(createHash('sha256').update(source, 'utf8').digest('hex')).toBe(lock.sha256)
  })

  it('locks the 8, 16 and 32 player ceilings', () => {
    expect(Object.values(CREATOR_MP_PROFILE_SPECS).map((p) => [p.id, p.maxPlayers])).toEqual([
      ['mp-turn-table-v1', 8],
      ['mp-realtime-arena-v1', 16],
      ['mp-social-stage-v1', 32],
    ])
    expect(CREATOR_MP_PROFILE_SPECS['mp-realtime-arena-v1'].allowedTickHz).toEqual([10, 20])
  })
})

describe('validateCreatorIntentPayload', () => {
  it('accepts compact tokens and finite numbers', () => {
    expect(error({ action: 'play_card', card: 'S-10', at: [1, -2.5], ok: true, none: null })).toBeNull()
    expect(SAFE_INTENT_TOKEN_RE.test('a'.repeat(48))).toBe(true)
  })

  it.each([
    ['prose', { m: 'hey bob' }, 'freeform_chat_string_forbidden'],
    ['a trailing newline', { m: 'hey\n' }, 'freeform_chat_string_forbidden'],
    ['non-ASCII text', { m: 'h\u00e9' }, 'freeform_chat_string_forbidden'],
    ['an empty string', { m: '' }, 'invalid_string_length'],
    ['49 characters', { m: 'a'.repeat(49) }, 'invalid_string_length'],
    ['NaN', { n: NaN }, 'non_finite_number'],
    ['Infinity', { n: Infinity }, 'non_finite_number'],
    ['prose as a key', { 'hey bob': 1 }, 'forbidden_object_key'],
    ['a __proto__ key', JSON.parse('{"__proto__":{"admin":true}}'), 'forbidden_object_key'],
    ['a constructor key', { constructor: 1 }, 'forbidden_object_key'],
    ['a class instance', { d: new Map() }, 'non_plain_object'],
    ['undefined', { d: undefined }, 'unsupported_intent_type'],
    ['a bigint', { d: 1n }, 'unsupported_intent_type'],
    ['129 array items', { a: Array(129).fill(1) }, 'intent_array_too_large'],
    ['33 keys', Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 1])), 'intent_too_many_keys'],
    ['an array root', [1], 'intent_must_be_object'],
    ['a string root', 'hi', 'intent_must_be_object'],
    ['null', null, 'intent_must_be_object'],
  ])('rejects %s', (_name, intent, expected) => {
    expect(error(intent)).toBe(expected)
  })

  it('bounds depth and encoded size', () => {
    expect(error(nest(8))).toBeNull()
    expect(error(nest(9))).toBe('intent_depth_exceeded')
    const big = Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [`k${i}`, Array(30).fill('a'.repeat(48))]),
    )
    expect(error(big)).toBe('intent_bytes_exceeded')
    expect(CREATOR_MP_LIMITS.maxIntentJsonBytes).toBe(4096)
  })

  it('returns a detached copy', () => {
    const intent = { a: [1] }
    const result = validateCreatorIntentPayload(intent)
    intent.a.push(2)
    expect(result).toEqual({ ok: true, value: { a: [1] } })
  })
})

describe('validateWorldMovementInput', () => {
  const base = { seq: 1, moveX: 0, moveZ: 0, yaw: 0, buttons: 0, clientTimeMs: 0 }

  it('normalizes diagonal speed and yaw', () => {
    const result = validateWorldMovementInput({ ...base, moveX: 1, moveZ: 1, yaw: Math.PI * 3 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Math.hypot(result.value.moveX, result.value.moveZ)).toBeCloseTo(1)
    expect(Math.abs(result.value.yaw)).toBeCloseTo(Math.PI)
  })

  it.each([
    ['invalid_seq', { seq: 0 }],
    ['invalid_seq', { seq: 0x80000000 }],
    ['invalid_move_x', { moveX: 1.1 }],
    ['invalid_move_z', { moveZ: NaN }],
    ['invalid_yaw', { yaw: 13 }],
    ['invalid_buttons', { buttons: 256 }],
    ['invalid_client_time', { clientTimeMs: -1 }],
  ])('reports %s', (expected, patch) => {
    expect(validateWorldMovementInput({ ...base, ...patch })).toEqual({ ok: false, error: expected })
  })
})
