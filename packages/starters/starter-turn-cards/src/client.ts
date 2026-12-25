import { createMultiplayerPluginClient, type MultiplayerClientState } from '@multyverz/multiplayer-plugin-adapter'
import { canPlay, type Intent, type View } from './shared'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const SUIT_NAMES: Record<string, string> = { R: 'red', G: 'green', B: 'blue', Y: 'yellow' }

const game = createMultiplayerPluginClient<View, Intent>()

function paintCard(element: HTMLElement, card: string) {
  const [suit, rank] = card.split('-') as [string, string]
  element.className = `card ${SUIT_NAMES[suit]}`
  element.textContent = String(Number(rank))
  element.setAttribute('aria-label', `${SUIT_NAMES[suit]} ${Number(rank)}`)
}

function statusText({ status, view, selfPlayerId, peers, closedReason, fairness }: MultiplayerClientState<View>): string {
  const nameOf = (id: string) => (id === selfPlayerId ? 'You' : peers.find((p) => p.playerId === id)?.displayName ?? 'A player')
  if (status === 'closed') {
    const proof = fairness ? (fairness.verified ? ' The shuffle was verified as fair.' : ' The shuffle could not be verified.') : ''
    return `The match ended (${closedReason}).${proof}`
  }
  if (!view) return 'Joining the table...'
  if (view.phase === 'lobby') return view.players.length < 2 ? 'Waiting for another player.' : 'Ready to deal.'
  if (view.phase === 'finished') return `${view.winners.map(nameOf).join(' and ')} won the round.`
  if (view.turnPlayerId === selfPlayerId) return `Your turn: match the suit or number, or draw. ${view.secondsLeft}s`
  if (!view.players.find((p) => p.playerId === selfPlayerId)?.inRound) return 'You will be dealt in next round.'
  return `Waiting for ${nameOf(view.turnPlayerId!)}. ${view.secondsLeft}s`
}

function render(state: MultiplayerClientState<View>) {
  const { view, selfPlayerId, peers } = state
  const live = state.status === 'playing'
  $('status').textContent = statusText(state)
  if (!view) return

  const myTurn = live && view.turnPlayerId === selfPlayerId
  $('players').replaceChildren(
    ...view.players.map(({ playerId, cards, inRound }) => {
      const item = document.createElement('li')
      const name = playerId === selfPlayerId ? 'You' : peers.find((p) => p.playerId === playerId)?.displayName ?? '...'
      item.textContent = inRound ? `${name}: ${cards}` : name
      item.classList.toggle('active', playerId === view.turnPlayerId)
      return item
    }),
  )

  const deck = $<HTMLButtonElement>('deck')
  deck.disabled = !myTurn
  deck.textContent = view.phase === 'playing' ? `Draw (${view.deckCount})` : ''
  if (view.topCard) paintCard($('top'), view.topCard)

  const start = $('start')
  start.hidden = !live || view.phase === 'playing' || view.players.length < 2
  start.textContent = view.phase === 'lobby' ? 'Deal cards' : 'Deal again'

  $('hand').replaceChildren(
    ...view.hand.map((card) => {
      const button = document.createElement('button')
      button.type = 'button'
      paintCard(button, card)
      button.disabled = !myTurn || !canPlay(card, view.topCard!)
      button.onclick = () => game.send({ action: 'play', card })
      return button
    }),
  )
}

$('deck').onclick = () => game.send({ action: 'draw' })
$('start').onclick = () => game.send({ action: 'start' })
game.subscribe(render)
render(game.getState())
void game.join()
