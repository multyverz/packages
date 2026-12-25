import { describe, expect, it } from 'vitest'
import { createMatchEngine, replayMatch, type MatchMessage } from '../src/index'
import { cardRules, type Rules } from './fixtures'

const SEED = '5a'.repeat(32)

function room(rules: Rules = cardRules) {
  const sent: [string, MatchMessage][] = []
  const engine = createMatchEngine({ rules, serverSeedHex: SEED, onMessage: (id, m) => sent.push([id, m]) })
  const join = (id: string, at = 0) => engine.apply({ type: 'join', playerId: id, displayName: id }, at)
  const play = (id: string, seq: number, intent: unknown, at = 0) =>
    engine.apply({ type: 'intent', playerId: id, seq, intent }, at)
  return { engine, sent, join, play }
}

describe('match engine', () => {
  it('sends a joined snapshot, then acknowledges intents to every seat', () => {
    const { engine, sent, join, play } = room()
    join('a')
    join('b')
    expect(sent.map(([id, m]) => [id, m.type])).toEqual([
      ['a', 'MP_ROOM_JOINED'],
      ['b', 'MP_ROOM_JOINED'],
      ['a', 'MP_PEER_UPDATE'],
      ['a', 'MP_VIEW_PATCH'],
    ])
    sent.length = 0
    expect(play('b', 1, { action: 'draw' })).toEqual({ ok: true })
    expect(sent.map(([id, m]) => [id, m.type === 'MP_VIEW_PATCH' && m.ackSeq])).toEqual([['a', 0], ['b', 1]])
    expect(engine.getPeers().map((p) => p.seatIndex)).toEqual([0, 1])
  })

  it('refuses stale sequences, prose and rate bursts without touching state', () => {
    const { engine, join, play } = room()
    join('a')
    play('a', 5, { action: 'draw' })
    const before = engine.stateJson
    expect(play('a', 5, { action: 'draw' })).toMatchObject({ reason: 'stale_or_duplicate_seq' })
    expect(play('a', 6, { action: 'hello there' })).toMatchObject({ reason: 'freeform_chat_string_forbidden' })
    expect(play('a', 6, { action: 'play', card: 1 })).toMatchObject({
      reason: 'sandbox_runtime_exception',
      detail: 'illegal_move',
    })
    expect(engine.stateJson).toBe(before)
    play('a', 6, { action: 'draw' })
    expect(play('a', 7, { action: 'draw' })).toMatchObject({ reason: 'intent_rate_limited' })
    expect(play('a', 7, { action: 'draw' }, 1000)).toEqual({ ok: true })
  })

  it('enforces the room size and reuses the lowest free seat', () => {
    const { engine, join } = room()
    for (const id of ['a', 'b', 'c', 'd']) join(id)
    expect(join('e')).toMatchObject({ reason: 'room_full' })
    engine.apply({ type: 'leave', playerId: 'b' }, 0)
    join('e')
    expect(engine.getPeers().find((p) => p.playerId === 'e')?.seatIndex).toBe(1)
  })

  it('rolls back oversized state and oversized views', () => {
    const grow = (size: number): Rules => ({
      ...cardRules,
      onPlayerIntent: (state) => ({ ...state, played: Array(size).fill(1000) }),
      projectForViewer: (state) => ({ deckCount: 0, hand: [], played: state.played }),
    })
    for (const [size, reason] of [[20_000, 'sandbox_state_size_exceeded'], [8_000, 'sandbox_view_size_exceeded']] as const) {
      const { engine, join, play } = room(grow(size))
      join('a')
      const before = engine.stateJson
      expect(play('a', 1, {})).toMatchObject({ reason })
      expect(engine.stateJson).toBe(before)
    }
  })

  it('closes after three consecutive tick faults and reveals the seed', () => {
    const { engine, sent, join } = room({ ...cardRules, onTick: () => { throw new Error('boom') } })
    join('a')
    for (let i = 1; i <= 3; i += 1) engine.apply({ type: 'tick' }, i * 1000)
    expect(engine.closedReason).toBe('circuit_breaker:sandbox_runtime_exception')
    expect(sent.at(-1)![1]).toMatchObject({ type: 'MP_ROOM_CLOSED', fairnessReveal: { serverSeedHex: SEED } })
    expect(join('b')).toMatchObject({ ok: false })
  })

  it.each([
    ['Date', () => new Date()],
    ['console', () => console.log('x')],
    ['structuredClone', () => structuredClone({})],
    ['setTimeout', () => setTimeout(() => {}, 0)],
  ])('hides %s from rules and restores it afterwards', (name, use) => {
    const { join, play } = room({ ...cardRules, onPlayerIntent: (state) => { use(); return state } })
    join('a')
    expect(play('a', 1, {})).toMatchObject({ detail: `${name} is not available inside the room sandbox` })
    expect((globalThis as Record<string, unknown>)[name]).toBeDefined()
  })

  it('blocks Math.random during initialization and direct viewer projection', () => {
    const original = Math.random
    expect(() => room({ ...cardRules, initRoom(ctx) {
      Math.random()
      return cardRules.initRoom(ctx)
    } })).toThrow(/Math\.random/)
    const { engine } = room({ ...cardRules, projectForViewer: () => ({
      deckCount: Math.random(), played: [], hand: [],
    }) })
    expect(() => engine.project(null)).toThrow(/Math\.random/)
    expect(Math.random).toBe(original)
  })

  it('refuses Math.random and async rules', () => {
    const random = Math.random
    for (const [fn, message] of [
      [() => ({ deck: [Math.random()] }), /Math\.random/],
      [async () => ({}), /must be synchronous/],
    ] as const) {
      const { join, play } = room({ ...cardRules, onPlayerIntent: fn as never })
      join('a')
      expect(play('a', 1, {})).toMatchObject({ detail: expect.stringMatching(message) })
    }
    expect(Math.random).toBe(random)
  })

  it('replays a JSON round-tripped log identically and pinpoints tampering', () => {
    const { engine, join, play } = room()
    join('a')
    join('b')
    for (let i = 1; i <= 6; i += 1) play(i % 2 ? 'a' : 'b', i, { action: 'draw' }, i * 300)
    engine.apply({ type: 'tick' }, 2000)
    const log = JSON.parse(JSON.stringify(engine.getLog())) as ReturnType<typeof engine.getLog>
    expect(replayMatch(cardRules, log)).toEqual({ identical: true })
    expect(replayMatch(cardRules, { ...log, serverSeedHex: 'ff'.repeat(32) })).toMatchObject({
      identical: false,
      divergedAt: 0,
    })
  })
})
