import { simulateMultiplayerMatch, type SimulationOptions } from '@multyverz/multiplayer-rules-sdk'
import { describe, expect, it } from 'vitest'
import rules, { type State } from '../src/rules'
import { CHOICES, REACTIONS, type Intent, type View } from '../src/shared'

const simulate = (extra: Partial<SimulationOptions<State, Intent, View>> = {}) =>
  simulateMultiplayerMatch<State, Intent, View>({
    rules,
    seed: 'trivia',
    players: 6,
    steps: 400,
    // Later questions are secret too.
    secretsFor: (state) => state.rounds.slice(state.round + 1).map((round) => round.prompt),
    bot(view, { rng }) {
      if (view.phase === 'lobby') return { action: 'start' }
      if (view.phase === 'question' && !view.myChoice && rng.nextInt(20) === 0) {
        return { action: 'answer', choice: CHOICES[rng.nextInt(4)]! }
      }
      return rng.nextInt(40) === 0 ? { action: 'react', reaction: REACTIONS[rng.nextInt(4)]! } : null
    },
    ...extra,
  })

describe('Quick Quiz', () => {
  it('finishes a quiz with 32 people', () => {
    const result = simulate({ players: 32, until: (state) => state.phase === 'finished' })
    expect(result.violations).toEqual([])
    expect(result.finalState!.phase).toBe('finished')
    expect(Object.values(result.finalState!.scores).some((score) => score > 0)).toBe(true)
  })

  it('shows nothing that depends on the answer or on other picks before the reveal', () => {
    const state = simulate({ steps: 1, hostileIntents: false }).finalState!
    expect(state.phase).toBe('question')
    const answered: State = { ...state, picks: { p2: { choice: 'A', points: 250 } } }
    const views = CHOICES.map((answer) => {
      const rounds = state.rounds.map((round) => ({ ...round, answer }))
      const picks = { p2: { choice: answer, points: answer === 'A' ? 250 : 0 } }
      return rules.projectForViewer!({ ...answered, rounds, picks }, 'p1')
    })
    for (const view of views) expect(view).toEqual(views[0])
    expect(views[0]).toMatchObject({ answer: null, tally: null, answeredCount: 1 })
  })

  it('reveals early when the last undecided person leaves', () => {
    const result = simulate({
      players: 2,
      steps: 5,
      hostileIntents: false,
      roster: [{ step: 4, playerId: 'p2', action: 'leave' }],
      bot: (view, { playerId }) =>
        view.phase === 'lobby' ? { action: 'start' } : playerId === 'p1' && !view.myChoice ? { action: 'answer', choice: 'A' } : null,
    })
    expect(result.violations).toEqual([])
    expect(result.finalState!.phase).toBe('reveal')
  })

  it('survives people coming and going', () => {
    const roster = Array.from({ length: 20 }, (_, i) => ({
      step: 10 + i * 5,
      playerId: `p${1 + (i % 4)}`,
      action: Math.floor(i / 4) % 2 === 0 ? ('leave' as const) : ('join' as const),
    }))
    expect(simulate({ roster }).violations).toEqual([])
  })
})
