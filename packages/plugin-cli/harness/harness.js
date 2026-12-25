/**
 * The local stand-in for the Multyverz page. Each seat is an opaque sandboxed iframe, and this file
 * plays the part of `MultiplayerHostBridge`: it answers PLUGIN_READY and relays MP_* messages.
 */
const $ = (id) => document.getElementById(id)
const VIEW_ID = 'plugin-main'

let status = null
let seats = []

const post = (path, body) =>
  fetch(path, { method: 'POST', body: JSON.stringify(body ?? {}) }).then((response) => response.json())

/* Seats */

function createSeat(number) {
  const root = document.createElement('div')
  root.className = 'seat'
  const bar = document.createElement('div')
  bar.className = 'bar'
  const label = document.createElement('strong')
  label.textContent = `Seat ${number}`
  const state = document.createElement('span')
  state.className = 'state'
  const spacer = document.createElement('span')
  spacer.className = 'spacer'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Reconnect'
  const frame = document.createElement('iframe')
  frame.title = `Seat ${number}`
  frame.setAttribute('sandbox', 'allow-scripts')
  bar.append(label, state, spacer, button)
  root.append(bar, frame)

  // One request at a time per seat, so intents arrive in the order they were sent.
  let queue = Promise.resolve()
  const seat = {
    number,
    root,
    frame,
    setState: (text) => (state.textContent = text),
    act(action) {
      const { generation } = status
      queue = queue.then(() => post('/action', { ...action, seat: number, generation })).catch(() => {})
      return queue
    },
    send(message) {
      frame.contentWindow?.postMessage(
        { _multyverz: true, pluginId: status.manifest.pluginId, viewId: VIEW_ID, ...message },
        '*',
      )
    },
    load() {
      const { pluginId, version } = status.manifest
      frame.src = `/client?id=${encodeURIComponent(pluginId)}&version=${version}&generation=${status.generation}&t=${performance.now()}`
      seat.setState('loading')
    },
  }
  button.onclick = async () => {
    await seat.act({ type: 'leave' })
    seat.load()
  }
  return seat
}

addEventListener('message', async (event) => {
  const seat = seats.find((candidate) => candidate.frame.contentWindow === event.source)
  const data = event.data
  if (!seat || event.origin !== 'null' || data?._multyverz !== true) return
  if (data.pluginId !== status.manifest.pluginId || (data.viewId ?? VIEW_ID) !== VIEW_ID) return
  switch (data.type) {
    case 'PLUGIN_READY':
      seat.send({ type: 'PLUGIN_INIT', capabilities: status.manifest.capabilities })
      break
    case 'MP_JOIN_MATCH': {
      const result = await seat.act({ type: 'join', clientSeed: data.clientSeed })
      if (result && !result.ok) {
        seat.setState(result.reason)
        seat.send({ type: 'MP_ROOM_CLOSED', reason: result.reason, fairnessReveal: null })
      }
      break
    }
    case 'MP_SEND_INTENT':
      void seat.act({ type: 'intent', seq: data.seq, intent: data.intent })
      break
    case 'MP_LEAVE_MATCH':
      await seat.act({ type: 'leave' })
      seat.setState('left')
      seat.send({ type: 'MP_ROOM_CLOSED', reason: 'left_by_plugin', fairnessReveal: null })
      break
  }
})

function onMatchMessage({ generation, seat: number, message }) {
  if (generation !== status?.generation) return
  const seat = seats[number - 1]
  if (!seat) return
  if (message.type === 'MP_ROOM_JOINED') seat.setState('playing')
  if (message.type === 'MP_VIEW_PATCH') seat.setState(`revision ${message.revision}`)
  if (message.type === 'MP_INTENT_REJECTED') seat.setState(`refused: ${message.reason}`)
  if (message.type === 'MP_ROOM_CLOSED') seat.setState('closed')
  seat.send(message)
}

function onStatus(next) {
  const changed = next.generation !== status?.generation
  status = next
  $('error').hidden = !next.error
  $('error').textContent = next.error ? `Build failed. The previous version is still running.\n${next.error}` : ''
  $('title').textContent = `${next.manifest.name} ${next.manifest.version}`
  $('room').textContent = next.closedReason ? `Closed: ${next.closedReason}` : `${next.manifest.profile}, match ${next.generation}`
  if (!changed) return
  if (seats.length !== next.seats) {
    seats = Array.from({ length: next.seats }, (_, index) => createSeat(index + 1))
    $('seats').replaceChildren(...seats.map((seat) => seat.root))
  }
  for (const seat of seats) seat.load()
}

const events = new EventSource('/events')
events.onmessage = ({ data }) => {
  const event = JSON.parse(data)
  if (event.kind === 'status') onStatus(event)
  else onMatchMessage(event)
}
events.onerror = () => ($('room').textContent = 'Lost the dev server. Reconnecting...')

$('restart').onclick = () => post('/restart')
$('end').onclick = () => post('/action', { type: 'end', generation: status.generation })

/* Replay inspector */

let replay = null
let selected = 0

const describe = ({ atMs, action, result }) => {
  const who = action.playerId ? ` ${action.playerId}` : ''
  const what = action.type === 'intent' ? ` ${JSON.stringify(action.intent)}` : ''
  return `${(atMs / 1000).toFixed(2)}s ${action.type}${who}${what}${result.ok ? '' : `  refused: ${result.detail ?? result.reason}`}`
}

function visibleSteps() {
  const showTicks = $('ticks').checked
  return replay.steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => showTicks || step.action.type !== 'tick' || !step.matches)
}

function renderSteps() {
  $('steps').replaceChildren(
    ...visibleSteps().map(({ step, index }) => {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = describe(step)
      button.classList.toggle('refused', !step.result.ok)
      button.classList.toggle('diverged', !step.matches)
      button.dataset.index = String(index)
      button.onclick = () => select(index)
      item.append(button)
      return item
    }),
  )
}

async function select(index) {
  selected = index
  for (const button of $('steps').querySelectorAll('button')) {
    const isCurrent = button.dataset.index === String(index)
    button.setAttribute('aria-current', String(isCurrent))
    if (isCurrent) button.scrollIntoView({ block: 'nearest' })
  }
  const detail = await fetch(`/inspect/${index}`).then((response) => response.json())
  if (selected !== index) return
  const choices = { 'Server state': detail.state }
  for (const [viewer, view] of Object.entries(detail.views ?? {})) choices[`View of ${viewer}`] = view
  const wanted = $('viewer').value
  $('viewer').replaceChildren(...Object.keys(choices).map((name) => new Option(name, name, false, name === wanted)))
  const show = () => ($('detail').textContent = JSON.stringify(choices[$('viewer').value], null, 2))
  $('viewer').onchange = show
  show()
}

function moveSelection(offset) {
  const steps = visibleSteps()
  const at = steps.findIndex(({ index }) => index >= selected)
  const target = steps[(at < 0 ? steps.length : at) + offset]
  if (target) void select(target.index)
}

async function openInspector() {
  $('inspector').hidden = false
  $('verdict').textContent = 'Replaying...'
  replay = await post('/inspect')
  const count = replay.steps.length
  const scope = replay.totalEntries > count ? `First ${count} of ${replay.totalEntries} steps` : `${count} steps`
  $('verdict').textContent = replay.identical
    ? `${scope} replayed identically`
    : `Not deterministic: step ${replay.divergedAt + 1} gave a different result`
  renderSteps()
  if (count > 0) void select(replay.divergedAt ?? count - 1)
}

$('inspect').onclick = $('refresh').onclick = openInspector
$('close').onclick = () => ($('inspector').hidden = true)
$('ticks').onchange = renderSteps
$('previous').onclick = () => moveSelection(-1)
$('next').onclick = () => moveSelection(1)
