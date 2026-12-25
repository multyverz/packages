import test from 'node:test'
import assert from 'node:assert/strict'
import {
  boxing,
  cloneState,
  createCombat,
  createHistory,
  projectState,
  skeletalContact,
} from '../index.mjs'

const engine = createCombat()
const jab = { attack: 'jab' },
  cross = { attack: 'cross' },
  guard = { block: true }

function run(script, n = 40, sim = engine) {
  let s = sim.start()
  const events = []
  for (let i = 1; i <= n; i++) {
    const old = JSON.parse(JSON.stringify(s))
    const next = sim.step(s, script(i))
    assert.deepEqual(s, old)
    events.push(...next.events)
    s = next
  }
  return { ...s, events }
}

test('different startup times interrupt, same frame trades are symmetric', () => {
  const counter = run((i) => (i === 1 ? [jab, cross] : []))
  assert.deepEqual(
    counter.events.map((e) => e.kind),
    ['counter'],
  )
  const trade = run((i) => (i === 1 ? [jab, jab] : []))
  assert.deepEqual(
    trade.actors.map((a) => a.health),
    [88, 88],
  )
  assert.equal(trade.events.length, 2)
})

test('stop holds animation frames but remembers a follow-up', () => {
  const s = run((i) => (i === 1 ? [jab] : i === 6 ? [cross] : []), 8)
  assert.equal(s.actors[0].frame, 5)
  assert.equal(s.actors[0].queue, 'cross')
  assert.equal(s.freeze, 0)
})

test('clean contact chains, blocked jab cannot cancel', () => {
  const sequence = (i) => (i === 1 ? jab : i === 8 ? cross : {})
  const hits = run((i) => [sequence(i), {}], 23)
  assert.deepEqual(
    hits.events.map((e) => e.move),
    ['jab', 'cross'],
  )
  const blocks = run((i) => [sequence(i), guard], 40)
  assert.deepEqual(
    blocks.events.map((e) => e.kind),
    ['block'],
  )
  assert.equal(blocks.actors[1].health, 100)
})

test('blocking under pressure eventually breaks', () => {
  const sim = createCombat({ moves: { cross: { ...boxing.cross, push: 0 } } })
  const result = run((i) => [i % 30 === 1 ? cross : {}, guard], 90, sim)
  assert.deepEqual(
    result.events.map((e) => e.kind),
    ['block', 'block', 'break'],
  )
})

test('blocked cross can be punished while recovering', () => {
  const s = run((i) => [i === 1 ? cross : {}, i === 18 ? jab : guard], 42)
  assert.deepEqual(
    s.events.map((e) => e.kind),
    ['block', 'punish'],
  )
})

test('walking out of range causes a miss and pressing in respects body width', () => {
  const s = run((i) => [i === 1 ? jab : {}, { move: -1 }], 80)
  assert.equal(s.events.length, 0)
  assert.equal(s.actors[1].x, 1500)
  const t = run(() => [{ move: 1 }, { move: 1 }], 90)
  assert.equal(t.actors[1].x - t.actors[0].x, 760)
})

test('late input re-simulation matches on-time inputs and expires old ticks', () => {
  const h = createHistory(engine, undefined, 12)
  let expected = engine.start()
  for (let i = 1; i <= 12; i++) {
    h.advance([i === 1 ? jab : {}, {}])
    expected = engine.step(expected, [i === 1 ? jab : {}, i === 4 ? guard : {}])
  }
  const result = h.correct(4, 1, guard)
  assert.deepEqual(result.state, expected)
  result.state.actors[0].health = -50
  assert.equal(h.read().actors[0].health, 100)
  h.advance([])
  assert.throws(() => h.correct(1, 0, {}), RangeError)
})

test('rollback can replace a confirmed-looking hit with a block', () => {
  const h = createHistory(engine)
  for (let i = 1; i <= 8; i++) h.advance(i === 1 ? [jab] : [])
  assert.equal(h.read().actors[1].health, 88)
  const result = h.correct(5, 1, guard)
  assert.equal(result.state.actors[1].health, 100)
  assert.deepEqual(
    result.events.map((e) => e.kind),
    ['block'],
  )
})

test('unknown requests cannot alter move tables and non-finite axes are neutral', () => {
  const s = run(() => [{ attack: 'constructor', move: Infinity }, { attack: '__proto__' }])
  assert.equal(s.events.length, 0)
  assert.equal(s.actors[0].x, -480)
  assert.throws(() => createCombat({ moves: { jab: boxing.jab } }), RangeError)
  assert.throws(() => createCombat({ gap: 22 }), RangeError)
  assert.throws(() => skeletalContact({ jab: [[]] }), TypeError)
})

test('sweep catches a fast fist between poses in either direction', () => {
  const frame = (z) => [
    [0, 1, z],
    [0, 1, z],
    [0, 1, 0],
    [0, 0.7, 0],
    [0, 0.4, 0],
  ]
  const detect = skeletalContact({ guard: [frame(0)], jab: [frame(0), frame(2)] })
  for (const i of [0, 1]) {
    const before = engine.start().actors
    before[i].clip = 'jab'
    const after = [
      { ...before[0] },
      { ...before[1] },
    ]
    after[i].frame = 1
    assert.equal(detect(before, after, i, boxing.jab), 'HEAD')
  }
})

test('entry pose 0 sweeps into frame 1 on first: 1 fast strikes', () => {
  const frame = (z) => [
    [0, 1, z],
    [0, 1, z],
    [0, 1, 0],
    [0, 0.7, 0],
    [0, 0.4, 0],
  ]
  const fastMove = {
    hand: 0,
    first: 1,
    last: 2,
    duration: 4,
    reach: 1000,
    damage: 10,
    pressure: 10,
    stop: 2,
    stun: 8,
    blockStun: 6,
    push: 20,
  }
  const contact = skeletalContact({
    guard: [frame(0)],
    snap: [frame(0), frame(2), frame(0), frame(0)],
  })
  const sim = createCombat({ moves: { snap: fastMove }, contact, guardFrames: 1 })
  const s1 = sim.step(sim.start(), [{ attack: 'snap' }, {}])
  assert.equal(s1.actors[0].frame, 1)
  assert.equal(s1.events.length, 1)
  assert.equal(s1.events[0].zone, 'HEAD')
})

test('upfront track validation catches short guard or move tracks and freezes caller arrays', () => {
  const frame = (z) => [
    [0, 1, z],
    [0, 1, z],
    [0, 1, 0],
    [0, 0.7, 0],
    [0, 0.4, 0],
  ]
  const rawTracks = {
    guard: Array.from({ length: 10 }, () => frame(0)),
    jab: Array.from({ length: 22 }, () => frame(0)),
    cross: Array.from({ length: 26 }, () => frame(0)),
  }
  const shortGuardContact = skeletalContact(rawTracks)
  assert.throws(() => createCombat({ contact: shortGuardContact, guardFrames: 23 }), RangeError)

  const mutablePose = frame(0)
  const validTracks = {
    guard: [mutablePose],
    jab: Array.from({ length: 22 }, () => frame(0)),
    cross: Array.from({ length: 26 }, () => frame(0)),
  }
  const safeContact = skeletalContact(validTracks)
  mutablePose[0][2] = 0.96
  const sim = createCombat({ contact: safeContact, guardFrames: 1 })
  const s = run((i) => (i === 1 ? [jab, {}] : []), 10, sim)
  assert.equal(s.events.length, 0)
})

test('createHistory runs cleanly when structuredClone is absent (QuickJS-WASM parity)', () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')
  try {
    delete globalThis.structuredClone
    assert.equal(typeof globalThis.structuredClone, 'undefined')
    const h = createHistory(engine, undefined, 8)
    h.advance([jab])
    const snap = h.read()
    assert.equal(snap.tick, 1)
    const corr = h.correct(1, 1, guard)
    assert.equal(corr.state.tick, 1)
  } finally {
    if (desc) Object.defineProperty(globalThis, 'structuredClone', desc)
  }
})

test('projectState scrubs opponent and spectator queues without mutating canonical state', () => {
  const s = run((i) => (i === 1 ? [jab, jab] : i === 6 ? [cross, jab] : []), 7)
  assert.equal(s.actors[0].queue, 'cross')
  assert.equal(s.actors[1].queue, 'jab')

  const p0 = projectState(s, 0)
  assert.equal(p0.actors[0].queue, 'cross')
  assert.ok(p0.actors[0].buffer > 0)
  assert.equal(p0.actors[1].queue, '')
  assert.equal(p0.actors[1].buffer, 0)

  const p1 = projectState(s, 1)
  assert.equal(p1.actors[0].queue, '')
  assert.equal(p1.actors[0].buffer, 0)
  assert.equal(p1.actors[1].queue, 'jab')

  const spec = projectState(s, null)
  assert.equal(spec.actors[0].queue, '')
  assert.equal(spec.actors[1].queue, '')
  assert.equal(s.actors[0].queue, 'cross')
})

test('zero-damage zero-hitstop shove moves and null inputs are supported safely', () => {
  const shove = {
    hand: 0,
    first: 3,
    last: 5,
    duration: 12,
    reach: 1050,
    damage: 0,
    pressure: 0,
    stop: 0,
    stun: 8,
    blockStun: 4,
    push: 220,
  }
  const sim = createCombat({ moves: { shove } })
  let s = sim.start()
  s = sim.step(s, null)
  assert.equal(s.tick, 1)
  const res = run((i) => (i === 1 ? [{ attack: 'shove' }, {}] : []), 10, sim)
  assert.equal(res.events.length, 1)
  assert.equal(res.events[0].damage, 0)
  assert.equal(res.actors[1].health, 100)
  assert.equal(res.actors[1].x, 480 + 220)
})

test('cloneState returns an isolated deep copy of actors and events', () => {
  const s = run((i) => (i === 1 ? [jab, jab] : []), 6)
  assert.ok(s.events.length > 0)
  const copy = cloneState(s)
  assert.deepEqual(copy, s)
  assert.notEqual(copy, s)
  assert.notEqual(copy.actors, s.actors)
  assert.notEqual(copy.actors[0], s.actors[0])
  assert.notEqual(copy.events, s.events)
  assert.notEqual(copy.events[0], s.events[0])

  copy.actors[0].health = 1
  copy.events[0].damage = 999
  assert.equal(s.actors[0].health, 88)
  assert.equal(s.events[0].damage, 12)
})

test('skeletalContact detect throws RangeError on out-of-range frames without mutating or allocating arrays', () => {
  const frame = (z) => [
    [0, 1, z],
    [0, 1, z],
    [0, 1, 0],
    [0, 0.7, 0],
    [0, 0.4, 0],
  ]
  const detect = skeletalContact({ guard: [frame(0)], jab: [frame(0), frame(1.2)] })
  const before = engine.start().actors
  const after = [{ ...before[0], clip: 'jab', frame: 99 }, { ...before[1] }]
  assert.throws(() => detect(before, after, 0, boxing.jab), RangeError)
})
