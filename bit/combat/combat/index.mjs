export { skeletalContact } from './skeletal.mjs'
export { createHistory, cloneState } from './history.mjs'

export const HZ = 60
export const boxing = Object.freeze({
  jab: Object.freeze({
    hand: 0,
    first: 5,
    last: 11,
    duration: 22,
    reach: 1020,
    damage: 12,
    pressure: 22,
    stop: 3,
    stun: 14,
    blockStun: 12,
    push: 48,
    cancel: Object.freeze({ into: 'cross', from: 9, to: 12 }),
  }),
  cross: Object.freeze({
    hand: 1,
    first: 8,
    last: 16,
    duration: 26,
    reach: 1140,
    damage: 23,
    pressure: 39,
    stop: 5,
    stun: 19,
    blockStun: 8,
    push: 148,
  }),
})

const bounds = (x, a, b) => Math.min(b, Math.max(a, x))
const positive = (x) => Number.isSafeInteger(x) && x > 0
const nonNegative = (x) => Number.isSafeInteger(x) && x >= 0
const idle = () => ({ clip: 'guard', frame: 0, hit: false, connected: false })
const fighter = (x) => ({
  ...idle(),
  x,
  health: 100,
  guard: 100,
  blocking: false,
  stun: 0,
  reaction: '',
  zone: '',
  locked: 0,
  queue: '',
  buffer: 0,
  stride: 0,
})

// Scrubs buffered attack intentions for non-viewer actors so opponents cannot read 11-tick input queues.
export function projectState(state, viewerSide = null) {
  const validSide = viewerSide === 0 || viewerSide === 1 ? viewerSide : null
  return {
    tick: state.tick,
    freeze: state.freeze,
    actors: [
      validSide === 0 ? { ...state.actors[0] } : { ...state.actors[0], queue: '', buffer: 0 },
      validSide === 1 ? { ...state.actors[1] } : { ...state.actors[1], queue: '', buffer: 0 },
    ],
    events: state.events.map((e) => ({ ...e })),
  }
}

// All distances inside the rules are integer millimetres. No global clock or RNG.
export function createCombat({
  moves = boxing,
  contact,
  halfWidth = 1500,
  gap = 960,
  minGap = 760,
  guardFrames = 23,
  buffer = 11,
} = {}) {
  if (
    ![halfWidth, gap, minGap, guardFrames, buffer].every(positive) ||
    minGap > gap ||
    gap > 2 * halfWidth ||
    (contact && typeof contact !== 'function')
  )
    throw new RangeError('Invalid combat configuration')
  if (!moves || typeof moves !== 'object') throw new RangeError('Missing moves')
  const table = Object.create(null)
  for (const [key, m] of Object.entries(moves)) {
    if (
      !m ||
      !/^[a-z][a-z0-9_-]*$/.test(key) ||
      key === 'guard' ||
      ![m.first, m.last, m.duration, m.reach, m.stun, m.blockStun].every(positive) ||
      ![m.damage, m.pressure, m.stop, m.push].every(nonNegative) ||
      ![0, 1].includes(m.hand) ||
      m.first > m.last ||
      m.last >= m.duration
    )
      throw new RangeError('Invalid move ' + key)
    const c = m.cancel
    if (
      c &&
      (!Object.hasOwn(moves, c.into) ||
        !positive(c.from) ||
        !positive(c.to) ||
        c.from < m.first ||
        c.to < c.from ||
        c.to >= m.duration)
    )
      throw new RangeError('Invalid cancel ' + key)
    table[key] = Object.freeze({ ...m, cancel: c && Object.freeze({ ...c }) })
  }
  if (!Object.keys(table).length) throw new RangeError('Missing moves')
  Object.freeze(table)
  if (contact && typeof contact.validateTracks === 'function') {
    contact.validateTracks(table, guardFrames)
  }
  const start = () => ({
    tick: 0,
    freeze: 0,
    actors: [fighter(-Math.floor(gap / 2)), fighter(Math.ceil(gap / 2))],
    events: [],
  })
  function step(prev, inputs = []) {
    const list = Array.isArray(inputs) ? inputs : []
    const actors = [
      { ...prev.actors[0] },
      { ...prev.actors[1] },
    ]
    const state = { tick: prev.tick + 1, freeze: Math.max(0, prev.freeze - 1), actors, events: [] }
    for (let i = 0; i < 2; i++) {
      const a = actors[i]
      const attack = list[i]?.attack
      if (typeof attack === 'string' && table[attack]) {
        a.queue = attack
        a.buffer = buffer
      }
    }
    // Preserve buffered edges while both animation clocks are stopped.
    if (prev.freeze) return state
    for (let i = 0; i < 2; i++) {
      const a = actors[i]
      const input = list[i] ?? {}
      a.stride = 0
      if (a.locked) a.locked--
      if (a.stun > 0) {
        if (!--a.stun) {
          a.reaction = ''
          a.zone = ''
        }
      } else {
        const c = table[a.clip]?.cancel
        const chain = c && a.connected && a.queue === c.into && a.frame >= c.from && a.frame <= c.to
        if (a.queue && (a.clip === 'guard' || chain)) {
          Object.assign(a, idle(), { clip: a.queue, queue: '', buffer: 0 })
        }
        a.blocking = a.clip === 'guard' && input.block === true && a.guard > 0
        if (a.clip === 'guard') {
          const axis = Number.isFinite(input.move) ? bounds(input.move, -1, 1) : 0
          a.stride = Math.round(axis * (a.blocking ? 10 : axis < 0 ? 25 : 34))
          a.x = bounds(a.x + (i ? -1 : 1) * a.stride, -halfWidth, halfWidth)
          a.frame = (a.frame + 1) % guardFrames
          if (!a.blocking && !a.locked) a.guard = Math.min(100, a.guard + 1)
        } else if (++a.frame >= table[a.clip].duration) Object.assign(a, idle())
      }
      if (a.buffer && !--a.buffer) a.queue = ''
    }
    if (actors[1].x - actors[0].x < minGap) {
      actors[0].x = bounds(
        Math.floor((actors[0].x + actors[1].x - minGap) / 2),
        -halfWidth,
        halfWidth - minGap,
      )
      actors[1].x = actors[0].x + minGap
    }
    // Collect both contacts before applying either. Only same-frame hits trade.
    for (let i = 0; i < 2; i++) {
      const a = actors[i],
        m = table[a.clip],
        target = actors[1 - i]
      if (!m || a.hit || a.frame < m.first || a.frame > m.last) continue
      const zone = contact
        ? contact(prev.actors, actors, i, m)
        : actors[1].x - actors[0].x <= m.reach
          ? 'BODY'
          : ''
      if (!zone) continue
      const other = table[target.clip]
      const kind = target.blocking
        ? target.guard <= m.pressure
          ? 'break'
          : 'block'
        : other && target.frame < other.first
          ? 'counter'
          : other && target.frame > other.last
            ? 'punish'
            : 'hit'
      state.events.push({
        tick: state.tick,
        source: i,
        target: 1 - i,
        move: a.clip,
        kind,
        zone,
        damage: kind === 'block' ? 0 : m.damage + (kind === 'counter' || kind === 'punish' ? 4 : 0),
      })
    }
    for (const e of state.events) {
      const a = actors[e.source],
        b = actors[e.target],
        m = table[e.move]
      const blocked = e.kind === 'block'
      if (a.clip !== 'guard') {
        a.hit = true
        a.connected = !blocked
      }
      if (b.blocking) b.guard = Math.max(0, b.guard - m.pressure)
      b.health = Math.max(0, b.health - e.damage)
      b.stun = blocked ? m.blockStun : m.stun + (e.kind === 'break' ? 10 : 0)
      b.locked = 38
      b.reaction = e.kind
      b.zone = e.zone
      b.x = bounds(
        b.x + (e.source ? -1 : 1) * (blocked ? Math.floor(m.push / 3) : m.push),
        -halfWidth,
        halfWidth,
      )
      if (!blocked) {
        Object.assign(b, idle(), { blocking: false, queue: '', buffer: 0 })
      }
      state.freeze = Math.max(state.freeze, blocked ? 2 : m.stop)
    }
    return state
  }
  return Object.freeze({ start, step, moves: table })
}
