/** Used by both sides. This file ends up in the browser, so keep secrets in `rules.ts`. */
export type Intent = { action: 'start' } | { action: 'play'; card: string } | { action: 'draw' }

export interface View {
  phase: 'lobby' | 'playing' | 'finished'
  round: number
  players: { playerId: string; cards: number; inRound: boolean }[]
  turnPlayerId: string | null
  secondsLeft: number
  hand: string[]
  topCard: string | null
  deckCount: number
  winners: string[]
}

/** Cards look like `R-07`: they match when the suit or the rank is the same. */
export const canPlay = (card: string, top: string): boolean => {
  const [suit, rank] = card.split('-')
  const [topSuit, topRank] = top.split('-')
  return suit === topSuit || rank === topRank
}
