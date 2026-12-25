import { defineMultiplayerRules, type CreatorMultiplayerRules } from '../src/index'

export interface State {
  deck: number[]
  hands: Record<string, number[]>
  played: number[]
  ticks: number
}
export type Intent = { action: 'draw' } | { action: 'play'; card: number }
export interface View {
  deckCount: number
  hand: number[]
  played: number[]
}
export type Rules = CreatorMultiplayerRules<State, Intent, View>

/** Small hidden-hand game. Cards are 1000 to 1029 so that they never collide with counts. */
export const cardRules: Rules = defineMultiplayerRules<State, Intent, View>({
  schemaVersion: 1,
  profile: 'mp-turn-table-v1',
  minPlayers: 2,
  maxPlayers: 4,
  tickHz: 1,
  initRoom: (ctx) => ({
    deck: ctx.rng.shuffle(Array.from({ length: 30 }, (_, i) => 1000 + i)),
    hands: {},
    played: [],
    ticks: 0,
  }),
  onPlayerJoin: (state, player) => ({ ...state, hands: { ...state.hands, [player.playerId]: [] } }),
  onPlayerLeave(state, playerId) {
    const { [playerId]: hand = [], ...hands } = state.hands
    return { ...state, hands, deck: [...state.deck, ...hand] }
  },
  onPlayerIntent(state, playerId, intent) {
    const hand = state.hands[playerId]!
    if (intent.action === 'draw') {
      const [card, ...deck] = state.deck
      if (card === undefined) throw new Error('deck_empty')
      return { ...state, deck, hands: { ...state.hands, [playerId]: [...hand, card] } }
    }
    if (intent.action === 'play' && hand.includes(intent.card)) {
      return {
        ...state,
        hands: { ...state.hands, [playerId]: hand.filter((card) => card !== intent.card) },
        played: [...state.played, intent.card],
      }
    }
    throw new Error('illegal_move')
  },
  onTick: (state) => ({ ...state, ticks: state.ticks + 1 }),
  projectForViewer: (state, viewer) => ({
    deckCount: state.deck.length,
    hand: (viewer !== null && state.hands[viewer]) || [],
    played: state.played,
  }),
})

export const secretsFor = (state: State, viewer: string | null) => [
  ...state.deck,
  ...Object.entries(state.hands).flatMap(([id, hand]) => (id === viewer ? [] : hand)),
]
