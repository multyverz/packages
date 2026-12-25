import { CREATOR_MP_LIMITS, type CreatorFairRng, type CreatorMultiplayerRules, type CreatorRulesContext } from '@multyverz/multiplayer-protocol'
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten'

/**
 * Runs `rules.bundle.mjs` in QuickJS with the limits of the production room: 16 MiB of memory, a
 * 512 KiB stack, about 2 ms of CPU per call, no imports, no `Date` and no `Math.random()`.
 */
export interface SandboxedRules {
  readonly rules: CreatorMultiplayerRules
  dispose(): void
}

/** QuickJS polls its interrupt handler about 32 times per millisecond of work in the room. */
const POLLS_PER_MS = 32
const LOAD_BUDGET_MS = 15
const ENTRY = 'rules.bundle.mjs'

const GUEST = `
(() => {
  delete globalThis.Date
  Object.defineProperty(Math, 'random', { value() {
    throw new Error('Math.random() is forbidden by MVZ-PFG-v1; use ctx.rng')
  } })
  Object.freeze(Math)
  const SPAN = 0x100000000
  const draw = globalThis.__draw
  const nextUint32 = () => draw() >>> 0
  const nextInt = (max) => {
    if (!Number.isSafeInteger(max) || max < 1 || max > SPAN) throw new RangeError('Invalid nextInt maxExclusive')
    if (max === 1) return 0
    const limit = SPAN - (SPAN % max)
    for (;;) { const value = nextUint32(); if (value < limit) return value % max }
  }
  const shuffle = (items) => {
    if (!Array.isArray(items)) throw new TypeError('shuffle expects an array')
    const copy = items.slice()
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = nextInt(i + 1)
      const held = copy[i]; copy[i] = copy[j]; copy[j] = held
    }
    return copy
  }
  const rng = Object.freeze({ nextUint32, nextInt, nextFloat01: () => nextUint32() / SPAN, shuffle })
  globalThis.__call = (name, argsJson, ctxJson) => {
    const args = JSON.parse(argsJson)
    if (ctxJson !== '') {
      const ctx = JSON.parse(ctxJson)
      ctx.players.forEach(Object.freeze)
      Object.freeze(ctx.players)
      args.push(Object.freeze({ ...ctx, rng }))
    }
    const value = globalThis.__rules[name](...args)
    if (value === undefined) throw new Error('Reducer returned undefined')
    if (value !== null && typeof value.then === 'function') {
      throw new Error('Reducer returned a promise; rules must be synchronous')
    }
    return JSON.stringify(value)
  }
  globalThis.__describe = () => {
    const r = globalThis.__rules
    const { schemaVersion, profile, minPlayers, maxPlayers, tickHz, turnTimeoutMs } = r
    const functions = ['initRoom', 'onPlayerJoin', 'onPlayerLeave', 'onPlayerIntent', 'onTick', 'projectForViewer']
      .filter((name) => typeof r[name] === 'function')
    return JSON.stringify({ meta: { schemaVersion, profile, minPlayers, maxPlayers, tickHz, turnTimeoutMs }, functions })
  }
})()
`

export async function loadSandboxedRules(source: string): Promise<SandboxedRules> {
  const runtime = (await getQuickJS()).newRuntime()
  runtime.setMemoryLimit(CREATOR_MP_LIMITS.maxSandboxMemoryBytes)
  runtime.setMaxStackSize(512 * 1024)
  runtime.setModuleLoader((name) => {
    if (name === ENTRY) return source
    throw new Error(`Imports are not allowed in rules.bundle.mjs: ${name}`)
  })
  const vm: QuickJSContext = runtime.newContext()

  let polls = 0
  let maxPolls = 0
  let budgetMs = 0
  runtime.setInterruptHandler(() => (polls += 1) > maxPolls)
  const arm = (ms: number) => {
    polls = 0
    budgetMs = ms
    maxPolls = ms * POLLS_PER_MS
  }

  const unwrap = (result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle => {
    if (!result.error) return result.value
    const dumped = vm.dump(result.error) as { message?: string } | string
    result.error.dispose()
    const message = typeof dumped === 'string' ? dumped : dumped?.message ?? 'Unknown error'
    if (/interrupted/.test(message)) throw new Error(`Exceeded the ${budgetMs} ms CPU budget`)
    if (/out of memory/.test(message)) throw new Error('Exceeded the 16 MiB memory limit')
    throw new Error(message)
  }

  let rng: CreatorFairRng | null = null
  const invoke = (fn: string, args: string[], ms: number): string => {
    arm(ms)
    const target = vm.getProp(vm.global, fn)
    const handles = args.map((arg) => vm.newString(arg))
    try {
      const value = unwrap(vm.callFunction(target, vm.undefined, ...handles))
      try {
        return vm.getString(value)
      } finally {
        value.dispose()
      }
    } finally {
      target.dispose()
      for (const handle of handles) handle.dispose()
    }
  }

  const dispose = () => {
    vm.dispose()
    runtime.dispose()
  }

  try {
    const draw = vm.newFunction('__draw', () => vm.newNumber(rng!.nextUint32()))
    vm.setProp(vm.global, '__draw', draw)
    draw.dispose()
    arm(LOAD_BUDGET_MS)
    unwrap(vm.evalCode(GUEST, 'harness.js')).dispose()
    unwrap(
      vm.evalCode(
        `import * as m from '${ENTRY}'; globalThis.__rules = m.default ?? m.rules ?? m`,
        'bootstrap.mjs',
        { type: 'module' },
      ),
    ).dispose()
    const jobs = runtime.executePendingJobs()
    if (jobs.error) unwrap(jobs as never)

    const { meta, functions } = JSON.parse(invoke('__describe', [], LOAD_BUDGET_MS)) as {
      meta: Record<string, unknown>
      functions: string[]
    }
    const call = (name: string, args: unknown[], ctx: CreatorRulesContext | null): unknown => {
      rng = ctx?.rng ?? null
      const ctxJson = ctx ? JSON.stringify({ ...ctx, rng: undefined }) : ''
      return JSON.parse(invoke('__call', [name, JSON.stringify(args), ctxJson], CREATOR_MP_LIMITS.maxCallCpuMs))
    }
    const reducers: Record<string, unknown> = {
      initRoom: (ctx: CreatorRulesContext) => call('initRoom', [], ctx),
      projectForViewer: (state: unknown, viewer: string | null) => call('projectForViewer', [state, viewer], null),
    }
    for (const name of ['onPlayerJoin', 'onPlayerLeave', 'onPlayerIntent', 'onTick']) {
      reducers[name] = (...args: unknown[]) => call(name, args.slice(0, -1), args.at(-1) as CreatorRulesContext)
    }
    const present = Object.fromEntries(functions.map((name) => [name, reducers[name]]))
    return { rules: { ...meta, ...present } as unknown as CreatorMultiplayerRules, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
