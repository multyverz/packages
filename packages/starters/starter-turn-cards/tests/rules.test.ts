import { simulateMultiplayerMatch, type SimulationOptions } from '@multyverz/multiplayer-rules-sdk'
import { describe, expect, it } from 'vitest'
import rules, { createDeck, type State } from '../src/rules'
import { canPlay, type Intent, type View } from '../src/shared'

const deckSize = createDeck().length

/** Every card this viewer is not allowed to know. */
const secretsFor = (state: State, viewer: string | null) => [
  ...state.deck,
  ...Object.entries(state.hands).flatMap(([id, hand]) => (id === viewer ? [] : hand)),
]

const simulate = (extra: Partial<SimulationOptions<State, Intent, View>> = {}) =>
  simulateMultiplayerMatch<State, Intent, View>({
    rules,
    seed: 'cards',
    players: 4,
    steps: 400,
    secretsFor,
    bot(view, { playerId }) {
      if (view.phase !== 'playing') return { action: 'start' }
      if (view.turnPlayerId !== playerId) return null
      const card = view.hand.find((c) => canPlay(c, view.topCard!))
      return card ? { action: 'play', card } : { action: 'draw' }
    },
    invariant(state) {
      if (state.phase === 'lobby') return
      const cards = [...state.deck, ...state.pile, ...Object.values(state.hands).flat()]
      if (cards.length !== deckSize || new Set(cards).size !== deckSize) throw new Error('cards lost or duplicated')
      if (state.phase === 'playing' && !state.order[state.turn]) throw new Error('nobody has the turn')
    },
    ...extra,
  })

describe('Match Five', () => {
  it.each([2, 3, 4, 5, 6, 7, 8])('plays fair rounds with %i players and leaks nothing', (players) => {
    const result = simulate({ players, seed: `cards-${players}` })
    expect(result.violations).toEqual([])
    expect(result.finalState!.round).toBeGreaterThan(1)
  })

  it('keeps every card accounted for while players leave and return', () => {
    const result = simulate({
      players: 5,
      roster: [
        { step: 10, playerId: 'p1', action: 'leave' },
        { step: 14, playerId: 'p3', action: 'leave' },
        { step: 30, playerId: 'p1', action: 'join' },
        { step: 31, playerId: 'p5', action: 'leave' },
        { step: 60, playerId: 'p3', action: 'join' },
      ],
    })
    expect(result.violations).toEqual([])
  })

  it('gives a viewer the same view whatever the hidden cards are', () => {
    const state = simulate({ steps: 3, hostileIntents: false }).finalState!
    expect(state.phase).toBe('playing')
    // Rotate all cards p1 cannot see. If p1's view changes, some of it was derived from a secret.
    const hidden = secretsFor(state, 'p1') as string[]
    const rotated = [...hidden.slice(7), ...hidden.slice(0, 7)]
    const deck = rotated.splice(0, state.deck.length)
    const hands = Object.fromEntries(
      Object.entries(state.hands).map(([id, hand]) => [id, id === 'p1' ? hand : rotated.splice(0, hand.length)]),
    )
    const swapped: State = { ...state, deck, hands }
    expect(swapped.deck).not.toEqual(state.deck)
    expect(rules.projectForViewer!(swapped, 'p1')).toEqual(rules.projectForViewer!(state, 'p1'))
  })

  it('draws for a player who runs out of time', () => {
    const result = simulate({
      players: 2,
      steps: 100,
      hostileIntents: false,
      bot: (view) => (view.phase === 'lobby' ? { action: 'start' } : null),
    })
    expect(result.violations).toEqual([])
    const { hands } = result.finalState!
    expect(hands.p1!.length + hands.p2!.length).toBe(11)
  })
})
