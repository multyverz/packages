/**
 * Quick Quiz: everyone answers the same question at once, and faster correct answers score more.
 *
 * Players send only fixed tokens: a choice letter or one of four reactions. There is no text input.
 */
import { defineMultiplayerRules, type CreatorFairRng } from '@multyverz/multiplayer-rules-sdk'
import { QUESTIONS } from './questions'
import { CHOICES, REACTIONS, type Choice, type Intent, type Reaction, type View } from './shared'

const ROUNDS = 5
const ANSWER_SECONDS = 15
const REVEAL_SECONDS = 5

interface Round {
  prompt: string
  choices: string[]
  answer: Choice
}

export interface State {
  phase: 'lobby' | 'question' | 'reveal' | 'finished'
  rounds: Round[]
  round: number
  secondsLeft: number
  scores: Record<string, number>
  picks: Record<string, { choice: Choice; points: number }>
  reactions: Record<Reaction, number>
}

const noReactions = (): Record<Reaction, number> => ({ clap: 0, wow: 0, laugh: 0, fire: 0 })

function pickRounds(rng: CreatorFairRng): Round[] {
  return rng.shuffle(QUESTIONS).slice(0, ROUNDS).map(({ prompt, choices }) => {
    const shuffled = rng.shuffle(choices)
    return { prompt, choices: shuffled, answer: CHOICES[shuffled.indexOf(choices[0])]! }
  })
}

const ask = (state: State, round: number): State => ({
  ...state,
  phase: 'question',
  round,
  secondsLeft: ANSWER_SECONDS,
  picks: {},
  reactions: noReactions(),
})

function reveal(state: State): State {
  const scores = { ...state.scores }
  for (const [playerId, pick] of Object.entries(state.picks)) {
    if (playerId in scores) scores[playerId]! += pick.points
  }
  return { ...state, phase: 'reveal', secondsLeft: REVEAL_SECONDS, scores }
}

const everyoneAnswered = (state: State) => Object.keys(state.scores).every((playerId) => playerId in state.picks)

export default defineMultiplayerRules<State, Intent, View>({
  schemaVersion: 1,
  profile: 'mp-social-stage-v1',
  minPlayers: 1,
  maxPlayers: 32,
  tickHz: 1,

  initRoom: () => ({
    phase: 'lobby',
    rounds: [],
    round: 0,
    secondsLeft: 0,
    scores: {},
    picks: {},
    reactions: noReactions(),
  }),

  onPlayerJoin: (state, player) => ({ ...state, scores: { ...state.scores, [player.playerId]: 0 } }),

  onPlayerLeave(state, playerId) {
    const { [playerId]: _score, ...scores } = state.scores
    const { [playerId]: _pick, ...picks } = state.picks
    const next = { ...state, scores, picks }
    // The last person still thinking may be the one who left.
    return next.phase === 'question' && Object.keys(scores).length > 0 && everyoneAnswered(next) ? reveal(next) : next
  },

  onPlayerIntent(state, playerId, intent, ctx) {
    switch (intent.action) {
      case 'start': {
        if (state.phase !== 'lobby' && state.phase !== 'finished') throw new Error('quiz_in_progress')
        const scores = Object.fromEntries(Object.keys(state.scores).map((id) => [id, 0]))
        return ask({ ...state, scores, rounds: pickRounds(ctx.rng) }, 0)
      }
      case 'answer': {
        if (state.phase !== 'question') throw new Error('not_accepting_answers')
        if (!CHOICES.includes(intent.choice)) throw new Error('unknown_choice')
        if (playerId in state.picks) throw new Error('already_answered')
        const correct = state.rounds[state.round]!.answer === intent.choice
        const points = correct ? 100 + state.secondsLeft * 10 : 0
        const next = { ...state, picks: { ...state.picks, [playerId]: { choice: intent.choice, points } } }
        return everyoneAnswered(next) ? reveal(next) : next
      }
      case 'react': {
        if (!REACTIONS.includes(intent.reaction)) throw new Error('unknown_reaction')
        const count = Math.min(999, state.reactions[intent.reaction] + 1)
        return { ...state, reactions: { ...state.reactions, [intent.reaction]: count } }
      }
      default:
        throw new Error('unknown_action')
    }
  },

  onTick(state) {
    if (state.phase !== 'question' && state.phase !== 'reveal') return state
    if (state.secondsLeft > 1) return { ...state, secondsLeft: state.secondsLeft - 1 }
    if (state.phase === 'question') return reveal(state)
    return state.round + 1 < state.rounds.length
      ? ask(state, state.round + 1)
      : { ...state, phase: 'finished', secondsLeft: 0 }
  },

  /** Hides the answer, later questions and other people's picks until the reveal. */
  projectForViewer(state, viewerPlayerId) {
    const asked = state.phase === 'question' || state.phase === 'reveal'
    const round = asked ? state.rounds[state.round]! : null
    const picks = Object.values(state.picks)
    const count = (choice: Choice) => picks.filter((pick) => pick.choice === choice).length
    return {
      phase: state.phase,
      round: state.round,
      roundCount: ROUNDS,
      secondsLeft: state.secondsLeft,
      prompt: round?.prompt ?? null,
      choices: round?.choices ?? [],
      myChoice: (viewerPlayerId !== null && state.picks[viewerPlayerId]?.choice) || null,
      answeredCount: picks.length,
      answer: state.phase === 'reveal' ? round!.answer : null,
      tally: state.phase === 'reveal' ? { A: count('A'), B: count('B'), C: count('C'), D: count('D') } : null,
      scores: Object.entries(state.scores)
        .map(([playerId, score]) => ({ playerId, score }))
        .sort((a, b) => b.score - a.score),
      reactions: state.reactions,
    }
  },
})
