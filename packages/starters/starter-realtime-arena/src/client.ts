import { createMultiplayerPluginClient, type MultiplayerClientState } from '@multyverz/multiplayer-plugin-adapter'
import { ARENA, ORB_RADIUS, PLAYER_RADIUS, type Intent, type View } from './shared'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = $<HTMLCanvasElement>('arena')
const paint = canvas.getContext('2d')!
const game = createMultiplayerPluginClient<View, Intent>()

/* Rendering: draw one update behind and blend, so 20 updates a second look smooth at any frame rate. */

const UPDATE_MS = 50
let previous: View | null = null
let current: View | null = null
let receivedAt = 0

const hue = (seat: number) => (seat * 137.5) % 360

function draw() {
  requestAnimationFrame(draw)
  const ratio = devicePixelRatio || 1
  const width = Math.round(innerWidth * ratio)
  const height = Math.round(innerHeight * ratio)
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
  paint.setTransform(1, 0, 0, 1, 0, 0)
  paint.fillStyle = '#10121c'
  paint.fillRect(0, 0, width, height)
  if (!current) return

  const scale = Math.min(width / ARENA.width, height / ARENA.height)
  paint.setTransform(scale, 0, 0, scale, (width - ARENA.width * scale) / 2, (height - ARENA.height * scale) / 2)
  paint.fillStyle = '#1b1f30'
  paint.fillRect(0, 0, ARENA.width, ARENA.height)

  paint.fillStyle = '#ffd34d'
  for (const orb of current.orbs) circle(orb.x, orb.y, ORB_RADIUS)

  const { selfPlayerId, peers } = game.getState()
  const blend = Math.min(1, (performance.now() - receivedAt) / UPDATE_MS)
  paint.textAlign = 'center'
  paint.font = '600 22px system-ui, sans-serif'
  for (const runner of current.runners) {
    const before = previous?.runners.find((r) => r.id === runner.id)
    // A long jump is a respawn, not movement.
    const from = before && Math.hypot(before.x - runner.x, before.y - runner.y) < 120 ? before : runner
    const x = from.x + (runner.x - from.x) * blend
    const y = from.y + (runner.y - from.y) * blend
    const peer = peers.find((p) => p.playerId === runner.id)
    paint.fillStyle = `hsl(${hue(peer?.seatIndex ?? 0)} 75% ${runner.dashing ? 80 : 62}%)`
    circle(x, y, PLAYER_RADIUS)
    if (runner.id === selfPlayerId) {
      paint.lineWidth = 5
      paint.strokeStyle = '#fff'
      paint.stroke()
    }
    paint.fillStyle = '#fff'
    paint.fillText(peer?.displayName ?? '', x, y - PLAYER_RADIUS - 12)
  }
}

function circle(x: number, y: number, radius: number) {
  paint.beginPath()
  paint.arc(x, y, radius, 0, Math.PI * 2)
  paint.fill()
}

/* Input: only the direction is sent, only when it changes, and never faster than the rate limit. */

const SEND_EVERY_MS = 80
const held = new Set<string>()
const KEYS: Record<string, [number, number]> = {
  KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
}
let drag: { id: number; x: number; y: number } | null = null
let touchDirection: [number, number] = [0, 0]
let sent = '0,0'

function direction(): [number, number] {
  if (drag) return touchDirection
  let x = 0
  let y = 0
  for (const code of held) {
    x += KEYS[code]![0]
    y += KEYS[code]![1]
  }
  return [Math.sign(x), Math.sign(y)]
}

setInterval(() => {
  const [x, y] = direction()
  const next = `${x},${y}`
  if (next !== sent && game.send({ action: 'steer', x, y }).ok) sent = next
}, SEND_EVERY_MS)

const dash = () => game.send({ action: 'dash' })

addEventListener('keydown', (event) => {
  if (event.code === 'Space') {
    event.preventDefault()
    if (!event.repeat) dash()
  } else if (KEYS[event.code]) {
    event.preventDefault()
    held.add(event.code)
  }
})
addEventListener('keyup', (event) => held.delete(event.code))
addEventListener('blur', () => held.clear())
canvas.onpointerdown = (event) => {
  canvas.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  touchDirection = [0, 0]
}
canvas.onpointermove = (event) => {
  if (drag?.id !== event.pointerId) return
  const x = event.clientX - drag.x
  const y = event.clientY - drag.y
  const length = Math.hypot(x, y)
  touchDirection = length < 10 ? [0, 0] : [Math.round((x / length) * 100) / 100, Math.round((y / length) * 100) / 100]
}
canvas.onpointerup = canvas.onpointercancel = () => (drag = null)
$('dash').onclick = dash

/* Heads-up display */

function statusText({ status, view, closedReason }: MultiplayerClientState<View>): string {
  if (status === 'closed') return `The match ended (${closedReason}).`
  if (!view) return 'Joining the arena...'
  if (view.phase === 'waiting') return 'Waiting for another player. Steer with WASD, arrows or by dragging.'
  if (view.phase === 'results') {
    const best = Math.max(...view.runners.map((r) => r.score))
    const names = view.runners.filter((r) => r.score === best).map((r) => nameOf(r.id))
    return `${names.join(' and ')} won with ${best}. Next round soon.`
  }
  return ''
}

const nameOf = (id: string) => {
  const { selfPlayerId, peers } = game.getState()
  return id === selfPlayerId ? 'You' : peers.find((p) => p.playerId === id)?.displayName ?? 'A player'
}

game.subscribe((state) => {
  if (state.view && state.view !== current) {
    previous = current
    current = state.view
    receivedAt = performance.now()
  }
  $('status').textContent = statusText(state)
  const view = state.view
  if (!view) return
  $('clock').textContent = view.phase === 'running' ? `${view.secondsLeft}s` : ''
  $<HTMLButtonElement>('dash').disabled = !view.runners.find((r) => r.id === state.selfPlayerId)?.dashReady
  $('scores').replaceChildren(
    ...[...view.runners].sort((a, b) => b.score - a.score).slice(0, 5).map((runner) => {
      const item = document.createElement('li')
      item.textContent = `${nameOf(runner.id)} ${runner.score}`
      return item
    }),
  )
})
draw()
void game.join()
