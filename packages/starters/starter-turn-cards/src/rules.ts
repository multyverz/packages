/**
 * Match Five: play a card that shares the top card's suit or rank, or draw one. The first player with
 * an empty hand wins.
 *
 * Everything here runs on the server. Hands and the deck live in `State`; only what
 * `projectForViewer` returns ever reaches a browser.
 */
import {
  defineMultiplayerRules,
  type CreatorFairRng,
  type CreatorRulesContext,
} from '@multyverz/multiplayer-rules-sdk'
import { canPlay, type Intent, type View } from './shared'

export const TURN_SECONDS = 20
export const HAND_SIZE = 5
const SUITS = ['R', 'G', 'B', 'Y']
const RANKS = 13

export interface State {
  phase: 'lobby' | 'playing' | 'finished'
  round: number
  /** Everyone in the room, in seat order. */
  seated: string[]
  /** Players dealt into this round, in turn order. */
  order: string[]
  turn: number
  secondsLeft: number
  hands: Record<string, string[]>
  deck: string[]
  /** Last item is the visible top card. */
  pile: string[]
  /** Turns in a row in which nobody could play or draw. */
  stuckTurns: number
  winners: string[]
}

/** A card is `suit-rank`, for example `R-07`. */
export const createDeck = (): string[] =>
  SUITS.flatMap((suit) => Array.from({ length: RANKS }, (_, i) => `${suit}-${String(i + 1).padStart(2, '0')}`))

const topOf = (state: State): string => state.pile[state.pile.length - 1]!

function deal(state: State, rng: CreatorFairRng): State {
  // Shuffled here, not in initRoom, so that every player's seed is already part of the draw.
  const deck = rng.shuffle(createDeck())
  const hands: Record<string, string[]> = {}
  for (const playerId of state.seated) hands[playerId] = deck.splice(0, HAND_SIZE).sort()
  return {
    ...state,
    phase: 'playing',
    round: state.round + 1,
    order: state.seated.slice(),
    turn: rng.nextInt(state.seated.length),
    secondsLeft: TURN_SECONDS,
    hands,
    pile: deck.splice(0, 1),
    deck,
    stuckTurns: 0,
    winners: [],
  }
}

const finish = (state: State, winners: string[]): State => ({ ...state, phase: 'finished', winners, secondsLeft: 0 })

function nextTurn(state: State): State {
  if (state.stuckTurns >= state.order.length) {
    const fewest = Math.min(...state.order.map((id) => state.hands[id]!.length))
    return finish(state, state.order.filter((id) => state.hands[id]!.length === fewest))
  }
  return { ...state, turn: (state.turn + 1) % state.order.length, secondsLeft: TURN_SECONDS }
}

function drawAndPass(state: State, rng: CreatorFairRng): State {
  const playerId = state.order[state.turn]!
  let { deck, pile } = state
  if (deck.length === 0 && pile.length > 1) {
    deck = rng.shuffle(pile.slice(0, -1))
    pile = pile.slice(-1)
  }
  const [card, ...rest] = deck
  if (card === undefined) return nextTurn({ ...state, stuckTurns: state.stuckTurns + 1 })
  const hands = { ...state.hands, [playerId]: [...state.hands[playerId]!, card].sort() }
  return nextTurn({ ...state, deck: rest, pile, hands, stuckTurns: 0 })
}

function play(state: State, playerId: string, card: string): State {
  const hand = state.hands[playerId]!
  if (!hand.includes(card)) throw new Error('card_not_in_hand')
  if (!canPlay(card, topOf(state))) throw new Error('card_does_not_match')
  const left = hand.filter((held) => held !== card)
  const next = { ...state, hands: { ...state.hands, [playerId]: left }, pile: [...state.pile, card], stuckTurns: 0 }
  return left.length === 0 ? finish(next, [playerId]) : nextTurn(next)
}

export default defineMultiplayerRules<State, Intent, View>({
  schemaVersion: 1,
  profile: 'mp-turn-table-v1',
  minPlayers: 2,
  maxPlayers: 8,
  // One tick per second drives the turn timer.
  tickHz: 1,
  turnTimeoutMs: TURN_SECONDS * 1000,

  initRoom: () => ({
    phase: 'lobby',
    round: 0,
    seated: [],
    order: [],
    turn: 0,
    secondsLeft: 0,
    hands: {},
    deck: [],
    pile: [],
    stuckTurns: 0,
    winners: [],
  }),

  // Someone who arrives during a round watches until the next deal.
  onPlayerJoin: (state, _player, ctx) => ({ ...state, seated: ctx.players.map((p) => p.playerId) }),

  onPlayerLeave(state, playerId, ctx: CreatorRulesContext) {
    const seated = ctx.players.map((p) => p.playerId)
    const index = state.order.indexOf(playerId)
    if (state.phase !== 'playing' || index < 0) return { ...state, seated }

    const { [playerId]: returned = [], ...hands } = state.hands
    const order = state.order.filter((id) => id !== playerId)
    const next: State = {
      ...state,
      seated,
      order,
      hands,
      // Shuffled back in, so nobody learns where the leaver's cards went.
      deck: ctx.rng.shuffle([...state.deck, ...returned]),
      stuckTurns: 0,
    }
    if (order.length < 2) return finish(next, order)
    if (index < state.turn) return { ...next, turn: state.turn - 1 }
    if (index === state.turn) return { ...next, turn: state.turn % order.length, secondsLeft: TURN_SECONDS }
    return next
  },

  onPlayerIntent(state, playerId, intent, ctx) {
    if (intent.action === 'start') {
      if (state.phase === 'playing') throw new Error('round_in_progress')
      if (state.seated.length < 2) throw new Error('need_two_players')
      return deal(state, ctx.rng)
    }
    if (state.phase !== 'playing') throw new Error('no_round')
    if (state.order[state.turn] !== playerId) throw new Error('not_your_turn')
    if (intent.action === 'play') return play(state, playerId, intent.card)
    if (intent.action === 'draw') return drawAndPass(state, ctx.rng)
    throw new Error('unknown_action')
  },

  onTick(state, _dtMs, ctx) {
    if (state.phase !== 'playing') return state
    if (state.secondsLeft > 1) return { ...state, secondsLeft: state.secondsLeft - 1 }
    return drawAndPass(state, ctx.rng)
  },

  /** The security boundary: opponents become card counts and the deck becomes its size. */
  projectForViewer(state, viewerPlayerId) {
    const inRound = (id: string) => state.phase !== 'lobby' && state.order.includes(id)
    return {
      phase: state.phase,
      round: state.round,
      players: state.seated.map((playerId) => ({
        playerId,
        cards: inRound(playerId) ? state.hands[playerId]!.length : 0,
        inRound: inRound(playerId),
      })),
      turnPlayerId: state.phase === 'playing' ? state.order[state.turn]! : null,
      secondsLeft: state.secondsLeft,
      hand: viewerPlayerId !== null && inRound(viewerPlayerId) ? state.hands[viewerPlayerId]! : [],
      topCard: state.pile.length > 0 ? topOf(state) : null,
      deckCount: state.deck.length,
      winners: state.winners,
    }
  },
})
