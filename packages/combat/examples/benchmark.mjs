import { boxing, createCombat, projectState, skeletalContact } from '../index.mjs'

// Self-contained determinism & throughput benchmark with ambient globals removed.
const hrtime = process.hrtime.bigint.bind(process.hrtime)

const pose = (fistZ) => [
  [0.14, 1.48, fistZ],
  [-0.14, 1.48, fistZ * 0.9],
  [0, 1.62, 0.04],
  [0, 1.32, 0.02],
  [0, 0.96, 0],
]

const tracks = {
  guard: Array.from({ length: 23 }, () => pose(0.22)),
  jab: Array.from({ length: boxing.jab.duration }, (_, f) =>
    pose(f >= boxing.jab.first && f <= boxing.jab.last ? 0.78 : 0.24),
  ),
  cross: Array.from({ length: boxing.cross.duration }, (_, f) =>
    pose(f >= boxing.cross.first && f <= boxing.cross.last ? 0.88 : 0.24),
  ),
}

const ambientKeys = ['fetch', 'WebSocket', 'structuredClone', 'Date', 'performance']
const saved = new Map(ambientKeys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
for (const key of ambientKeys) {
  delete globalThis[key]
}
const origRandom = Math.random
Math.random = () => {
  throw new Error('Forbidden Math.random invocation')
}

try {
  const contact = skeletalContact(tracks)
  const engine = createCombat({ contact })
  let state = engine.start()
  const roomTicks = 5000
  const subStepsPerRoomTick = 3

  const t0 = hrtime()
  for (let tick = 0; tick < roomTicks; tick++) {
    for (let sub = 0; sub < subStepsPerRoomTick; sub++) {
      const p0 =
        sub === 0 && tick % 12 === 0
          ? { attack: 'jab', move: 1 }
          : { move: tick % 24 < 12 ? 1 : -1, block: tick % 7 === 0 }
      const p1 =
        sub === 0 && tick % 15 === 3
          ? { attack: 'cross', move: 1 }
          : { move: tick % 20 < 10 ? 1 : -1, block: tick % 5 === 0 }
      state = engine.step(state, [p0, p1])
    }
    projectState(state, 0)
    projectState(state, 1)
  }
  const elapsedMs = Number(hrtime() - t0) / 1e6
  console.log('Combat benchmark completed with ambient globals removed:', {
    roomTicks,
    total60HzSteps: roomTicks * subStepsPerRoomTick,
    totalMs: Number(elapsedMs.toFixed(3)),
    msPer20HzRoomTick: Number((elapsedMs / roomTicks).toFixed(5)),
    finalTick: state.tick,
    finalPositionsMm: state.actors.map((a) => a.x),
  })
} finally {
  Math.random = origRandom
  for (const [key, desc] of saved.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc)
  }
}
