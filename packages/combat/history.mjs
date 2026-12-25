// Explicit plain-data cloners avoid structuredClone so rollback history runs identically in browsers, Node, and QuickJS-WASM.
function cloneInput(inp) {
  if (!inp || typeof inp !== 'object') return {}
  const out = {}
  if (inp.attack !== undefined) out.attack = inp.attack
  if (inp.move !== undefined) out.move = inp.move
  if (inp.block !== undefined) out.block = inp.block
  return out
}

function clonePairInputs(inputs) {
  const list = Array.isArray(inputs) ? inputs : []
  return [cloneInput(list[0]), cloneInput(list[1])]
}

export function cloneState(state) {
  return {
    tick: state.tick,
    freeze: state.freeze,
    actors: [{ ...state.actors[0] }, { ...state.actors[1] }],
    events: state.events.map((e) => ({ ...e })),
  }
}

// Inputs and snapshots are plain data. Callers own event presentation and confirmation.
export function createHistory(engine, initial = engine.start(), capacity = 12) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid history size')
  const entries = []
  let current = cloneState(initial)
  return {
    read: () => cloneState(current),
    advance(inputs) {
      const pair = clonePairInputs(inputs)
      entries.push({ before: current, inputs: pair })
      if (entries.length > capacity) entries.shift()
      current = engine.step(current, pair)
      return cloneState(current)
    },
    correct(tick, player, input) {
      const first = entries.findIndex((e) => e.before.tick + 1 === tick)
      if (first < 0 || ![0, 1].includes(player))
        throw new RangeError('Unknown player or tick outside history')
      entries[first].inputs[player] = cloneInput(input)
      current = entries[first].before
      const events = []
      for (const entry of entries.slice(first)) {
        entry.before = current
        current = engine.step(current, entry.inputs)
        events.push(...current.events)
      }
      return { state: cloneState(current), events: events.map((e) => ({ ...e })) }
    },
  }
}
