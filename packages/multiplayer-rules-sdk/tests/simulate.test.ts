import { verifyFairnessReveal } from '@multyverz/multiplayer-protocol/fairness'
import { describe, expect, it } from 'vitest'
import { simulateMultiplayerMatch, type SimulationOptions } from '../src/index'
import { cardRules, secretsFor, type Intent, type Rules, type State, type View } from './fixtures'

const run = (rules: Rules, extra: Partial<SimulationOptions<State, Intent, View>> = {}) =>
  simulateMultiplayerMatch<State, Intent, View>({
    rules,
    seed: 'test',
    players: 3,
    steps: 80,
    secretsFor,
    bot: (view, { rng }) =>
      view.hand.length > 2 ? { action: 'play', card: view.hand[rng.nextInt(view.hand.length)]! } : { action: 'draw' },
    invariant(state) {
      const all = [...state.deck, ...state.played, ...Object.values(state.hands).flat()]
      if (new Set(all).size !== 30 || all.length !== 30) throw new Error('cards were lost or duplicated')
    },
    ...extra,
  })

const codes = (result: ReturnType<typeof run>) => result.violations.map((v) => v.code)

describe('simulateMultiplayerMatch', () => {
  it('passes correct rules, including hostile input and roster changes', () => {
    const result = run(cardRules, {
      roster: [{ step: 20, playerId: 'p2', action: 'leave' }, { step: 40, playerId: 'p2', action: 'join' }],
    })
    expect(result.violations).toEqual([])
    expect(result.stats.acceptedIntents).toBeGreaterThan(20)
    expect(result.stats.hostileIntents).toBeGreaterThan(5)
    expect(verifyFairnessReveal(result.fairnessReveal!, result.commitmentHex!)).toEqual({ ok: true })
  })

  it('is a pure function of the seed', () => {
    expect(run(cardRules)).toEqual(run(cardRules))
    expect(run(cardRules, { seed: 'other' }).finalState).not.toEqual(run(cardRules).finalState)
  })

  it('finds a missing projection', () => {
    const { projectForViewer: _omit, ...open } = cardRules
    expect(codes(run(open as Rules, { bot: () => ({ action: 'draw' }) }))).toContain('secret_leaked')
  })

  it.each([
    ['joined into a string', (s: State) => ({ note: s.deck.join(',') })],
    ['used as object keys', (s: State) => ({ note: Object.fromEntries(s.deck.map((c) => [c, 1])) })],
  ])('finds secrets %s', (_name, extra) => {
    const leaky = { ...cardRules, projectForViewer: (s: State, v: string | null) => ({ ...cardRules.projectForViewer!(s, v), ...extra(s) }) }
    expect(codes(run(leaky))).toContain('secret_leaked')
  })

  it('finds state hidden in module variables', () => {
    let calls = 0
    const impure: Rules = { ...cardRules, onTick: (state) => ({ ...state, ticks: (calls += 1) }) }
    expect(codes(run(impure))).toContain('nondeterministic')
  })

  it('finds broken invariants, oversized state and invalid specs', () => {
    expect(codes(run({ ...cardRules, onPlayerLeave: (s, id) => ({ ...s, hands: { ...s.hands, [id]: [] } }) }, {
      roster: [{ step: 30, playerId: 'p1', action: 'leave' }],
    }))).toContain('invariant_failed')
    expect(codes(run({ ...cardRules, onTick: (s) => ({ ...s, pad: 'x'.repeat(70_000) }) }))).toContain('state_too_large')
    expect(codes(run({ ...cardRules, maxPlayers: 9 }))).toEqual(['invalid_rules'])
    expect(codes(run({ ...cardRules, tickHz: 20 }))).toEqual(['invalid_rules'])
  })
})
