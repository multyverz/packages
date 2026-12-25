/** Used by both sides. This file ends up in the browser, so keep secrets in `rules.ts`. */
export const CHOICES = ['A', 'B', 'C', 'D'] as const
export const REACTIONS = ['clap', 'wow', 'laugh', 'fire'] as const
export type Choice = (typeof CHOICES)[number]
export type Reaction = (typeof REACTIONS)[number]

export type Intent =
  | { action: 'start' }
  | { action: 'answer'; choice: Choice }
  | { action: 'react'; reaction: Reaction }

export interface View {
  phase: 'lobby' | 'question' | 'reveal' | 'finished'
  round: number
  roundCount: number
  secondsLeft: number
  prompt: string | null
  choices: string[]
  myChoice: Choice | null
  answeredCount: number
  /** Null until the reveal. */
  answer: Choice | null
  tally: Record<Choice, number> | null
  scores: { playerId: string; score: number }[]
  reactions: Record<Reaction, number>
}
