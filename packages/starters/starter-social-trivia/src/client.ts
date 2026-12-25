import { createMultiplayerPluginClient, type MultiplayerClientState } from '@multyverz/multiplayer-plugin-adapter'
import { CHOICES, REACTIONS, type Intent, type View } from './shared'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const game = createMultiplayerPluginClient<View, Intent>()

const choiceButtons = CHOICES.map((choice) => {
  const button = document.createElement('button')
  button.type = 'button'
  button.onclick = () => game.send({ action: 'answer', choice })
  $('choices').append(button)
  return { choice, button }
})
const reactionButtons = REACTIONS.map((reaction) => {
  const button = document.createElement('button')
  button.type = 'button'
  button.onclick = () => game.send({ action: 'react', reaction })
  $('reactions').append(button)
  return { reaction, button }
})

function headline(view: View | null): string {
  if (!view) return 'Quick Quiz'
  if (view.phase === 'finished') return 'Final scores'
  return view.prompt ?? 'Quick Quiz'
}

function statusText({ status, view, closedReason, peers }: MultiplayerClientState<View>): string {
  if (status === 'closed') return `The quiz ended (${closedReason}).`
  if (!view) return 'Joining the quiz...'
  switch (view.phase) {
    case 'lobby': return `${peers.length} here. Anyone can start.`
    case 'question': return view.myChoice ? `Locked in. ${view.answeredCount} of ${view.scores.length} answered.` : 'Faster answers score more.'
    case 'reveal': return view.myChoice === view.answer ? 'Correct!' : view.myChoice ? 'Not this time.' : 'You ran out of time.'
    case 'finished': return ''
  }
}

function render(state: MultiplayerClientState<View>) {
  const { view, selfPlayerId, peers } = state
  const live = state.status === 'playing'
  $('prompt').textContent = headline(view)
  $('status').textContent = statusText(state)
  if (!view) return

  const asking = view.phase === 'question' || view.phase === 'reveal'
  $('meta').textContent = asking ? `Question ${view.round + 1} of ${view.roundCount}, ${view.secondsLeft}s` : ''
  $('choices').hidden = !asking
  for (const [index, { choice, button }] of choiceButtons.entries()) {
    const votes = view.tally ? ` (${view.tally[choice]})` : ''
    button.textContent = `${choice}. ${view.choices[index] ?? ''}${votes}`
    button.disabled = !live || view.phase !== 'question' || view.myChoice !== null
    button.className = view.answer === choice ? 'correct' : view.myChoice === choice ? 'mine' : ''
  }
  for (const { reaction, button } of reactionButtons) {
    button.textContent = `${reaction} ${view.reactions[reaction] || ''}`
    button.disabled = !live
  }

  const start = $('start')
  start.hidden = !live || asking
  start.textContent = view.phase === 'finished' ? 'Play again' : 'Start the quiz'

  $('scores').replaceChildren(
    ...(view.phase === 'lobby' ? [] : view.scores.slice(0, 8)).map(({ playerId, score }) => {
      const item = document.createElement('li')
      const name = peers.find((p) => p.playerId === playerId)?.displayName ?? 'A player'
      item.textContent = `${name}: ${score}`
      item.classList.toggle('me', playerId === selfPlayerId)
      return item
    }),
  )
}

$('start').onclick = () => game.send({ action: 'start' })
game.subscribe(render)
render(game.getState())
void game.join()
