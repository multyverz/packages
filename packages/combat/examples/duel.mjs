import { createCombat, createHistory, HZ, projectState } from '../index.mjs'

const engine = createCombat()
const history = createHistory(engine)
for (let tick = 1; tick <= HZ; tick++) {
  const left = tick === 1 ? { attack: 'jab' } : tick === 9 ? { attack: 'cross' } : {}
  const right = tick === 1 ? { attack: 'cross' } : {}
  const state = history.advance([left, right])
  for (const event of state.events) console.log(event.tick, event.kind, event.move, event.damage)
}
const p0View = projectState(history.read(), 0)
console.log(
  'Health',
  p0View.actors.map((a) => a.health),
)
