import { fileURLToPath } from 'node:url'
import { boxing, createCombat, projectState, skeletalContact } from '../index.mjs'

// Self-contained determinism & throughput benchmark across global-stripped V8 and QuickJS-WASM.
const hrtime = process.hrtime.bigint.bind(process.hrtime)
const entryPath = fileURLToPath(new URL('../index.mjs', import.meta.url))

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

let v8Summary
try {
  const contact = skeletalContact(tracks)
  const engine = createCombat({ contact })
  let state = engine.start()
  const roomTicks = 1000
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
  v8Summary = {
    roomTicks,
    total60HzSteps: roomTicks * subStepsPerRoomTick,
    totalMs: Number(elapsedMs.toFixed(3)),
    msPer20HzRoomTick: Number((elapsedMs / roomTicks).toFixed(5)),
    finalTick: state.tick,
    finalPositionsMm: state.actors.map((a) => a.x),
  }
  console.log('V8 benchmark (ambient globals removed):', v8Summary)
} finally {
  Math.random = origRandom
  for (const [key, desc] of saved.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc)
  }
}

try {
  const [{ buildSync }, { newQuickJSWASMModule }] = await Promise.all([
    import('esbuild'),
    import('quickjs-emscripten'),
  ])
  const bundled = buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: 'iife',
    globalName: 'CombatLib',
    write: false,
    target: 'es2020',
  }).outputFiles[0].text

  const QuickJS = await newQuickJSWASMModule()
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(512 * 1024)
  const vm = runtime.newContext()
  try {
    const setupRes = vm.evalCode(
      `
      delete globalThis.Date;
      Math.random = () => { throw new Error('Forbidden Math.random'); };
      ${bundled}
      const tracks = ${JSON.stringify(tracks)};
      const engine = CombatLib.createCombat({ contact: CombatLib.skeletalContact(tracks) });
      globalThis.__state = engine.start();
      globalThis.__stepRoomTick = (tick) => {
        let state = globalThis.__state;
        for (let sub = 0; sub < 3; sub++) {
          const p0 = sub === 0 && tick % 12 === 0
            ? { attack: 'jab', move: 1 }
            : { move: tick % 24 < 12 ? 1 : -1, block: tick % 7 === 0 };
          const p1 = sub === 0 && tick % 15 === 3
            ? { attack: 'cross', move: 1 }
            : { move: tick % 20 < 10 ? 1 : -1, block: tick % 5 === 0 };
          state = engine.step(state, [p0, p1]);
        }
        CombatLib.projectState(state, 0);
        CombatLib.projectState(state, 1);
        globalThis.__state = state;
      };
      `,
      'qjs-setup.js',
    )
    if (setupRes.error) throw new Error(JSON.stringify(vm.dump(setupRes.error)))
    setupRes.value.dispose()

    const qjsTicks = 1000
    const t0 = hrtime()
    const runRes = vm.evalCode(
      `
      for (let tick = 0; tick < ${qjsTicks}; tick++) globalThis.__stepRoomTick(tick);
      JSON.stringify({ finalTick: globalThis.__state.tick, finalPositionsMm: globalThis.__state.actors.map((a) => a.x) });
      `,
      'qjs-bench.js',
    )
    const elapsedMs = Number(hrtime() - t0) / 1e6
    if (runRes.error) throw new Error(JSON.stringify(vm.dump(runRes.error)))
    const parsed = JSON.parse(vm.getString(runRes.value))
    runRes.value.dispose()

    console.log('QuickJS-WASM benchmark (16 MiB isolate, 3 x 60 Hz sub-steps + 2 projections per 20 Hz tick):', {
      roomTicks: qjsTicks,
      total60HzSteps: qjsTicks * 3,
      totalMs: Number(elapsedMs.toFixed(3)),
      msPer20HzRoomTick: Number((elapsedMs / qjsTicks).toFixed(4)),
      parityWithV8:
        parsed.finalTick === v8Summary.finalTick &&
        JSON.stringify(parsed.finalPositionsMm) === JSON.stringify(v8Summary.finalPositionsMm),
      ...parsed,
    })
  } finally {
    vm.dispose()
    runtime.dispose()
  }
} catch {
  // Optional when running outside a dev workspace without quickjs-emscripten installed
}
