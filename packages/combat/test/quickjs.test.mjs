import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { newQuickJSWASMModule } from 'quickjs-emscripten'
import { boxing, cloneState, createCombat, createHistory, projectState, skeletalContact } from '../index.mjs'

const entryPath = fileURLToPath(new URL('../index.mjs', import.meta.url))

function runReferenceScenario({ createCombatFn, createHistoryFn, projectStateFn, cloneStateFn, skeletalContactFn, boxingTable }) {
  const pose = (fistZ) => [
    [0.14, 1.48, fistZ],
    [-0.14, 1.48, fistZ * 0.9],
    [0, 1.62, 0.04],
    [0, 1.32, 0.02],
    [0, 0.96, 0],
  ]
  const tracks = {
    guard: Array.from({ length: 23 }, () => pose(0.22)),
    jab: Array.from({ length: boxingTable.jab.duration }, (_, f) =>
      pose(f >= boxingTable.jab.first && f <= boxingTable.jab.last ? 0.78 : 0.24),
    ),
    cross: Array.from({ length: boxingTable.cross.duration }, (_, f) =>
      pose(f >= boxingTable.cross.first && f <= boxingTable.cross.last ? 0.88 : 0.24),
    ),
  }
  const engine = createCombatFn({ contact: skeletalContactFn(tracks) })
  const history = createHistoryFn(engine, engine.start(), 12)

  for (let tick = 1; tick <= 120; tick++) {
    const p0 =
      tick % 24 === 1
        ? { attack: 'jab', move: 1 }
        : tick % 24 === 9
          ? { attack: 'cross', move: 1 }
          : { move: tick % 16 < 8 ? 1 : -1, block: tick % 11 === 0 }
    const p1 =
      tick % 30 === 4
        ? { attack: 'cross', move: 1 }
        : { move: tick % 20 < 10 ? 1 : -1, block: tick % 7 === 0 }
    history.advance([p0, p1])
  }

  const corrected = history.correct(115, 1, { block: true })
  const cloned = cloneStateFn(corrected.state)
  return {
    state: cloned,
    rollbackEvents: corrected.events,
    view0: projectStateFn(cloned, 0),
    view1: projectStateFn(cloned, 1),
    spectatorView: projectStateFn(cloned, null),
  }
}

test('executes bit-identically inside an isolated 16 MiB QuickJS-WASM runtime with Date and Math.random removed', async () => {
  const v8Result = runReferenceScenario({
    createCombatFn: createCombat,
    createHistoryFn: createHistory,
    projectStateFn: projectState,
    cloneStateFn: cloneState,
    skeletalContactFn: skeletalContact,
    boxingTable: boxing,
  })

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
    const script = `
      delete globalThis.Date;
      Math.random = () => { throw new Error('Forbidden Math.random in QuickJS-WASM'); };
      ${bundled}
      const runScenario = ${runReferenceScenario.toString()};
      JSON.stringify(runScenario({
        createCombatFn: CombatLib.createCombat,
        createHistoryFn: CombatLib.createHistory,
        projectStateFn: CombatLib.projectState,
        cloneStateFn: CombatLib.cloneState,
        skeletalContactFn: CombatLib.skeletalContact,
        boxingTable: CombatLib.boxing,
      }));
    `
    const evalRes = vm.evalCode(script, 'combat-quickjs.js')
    if (evalRes.error) {
      const errText = vm.dump(evalRes.error)
      evalRes.error.dispose()
      assert.fail(`QuickJS-WASM evaluation failed: ${JSON.stringify(errText)}`)
    }
    const quickjsJson = vm.getString(evalRes.value)
    evalRes.value.dispose()

    assert.deepEqual(JSON.parse(quickjsJson), v8Result)
  } finally {
    vm.dispose()
    runtime.dispose()
  }
})
