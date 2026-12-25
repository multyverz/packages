import {
  CREATOR_MP_LIMITS,
  CREATOR_MP_PROFILE_SPECS,
  type CreatorMultiplayerProfileId,
  type CreatorMultiplayerRules,
} from '@multyverz/multiplayer.multiplayer-protocol'

export type ReducerErrorKind =
  | 'invalid_rules_spec'
  | 'runtime_exception'
  | 'state_size_exceeded'
  | 'view_size_exceeded'

export class ReducerError extends Error {
  constructor(
    readonly kind: ReducerErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'ReducerError'
  }
}

/* ------------------------------------------------------------------ Sandbox globals */

/**
 * Globals that rules must not touch. The room deletes `Date`, Gauntlet G-MP-01 bans some others, and
 * the rest are Node or browser APIs that do not exist in QuickJS. Hiding them here makes a mistake
 * fail in a local test instead of in a live room.
 */
const HIDDEN_GLOBALS = [
  'Date', 'performance', 'Intl', 'eval', 'Function', 'WeakRef', 'FinalizationRegistry',
  'fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource', 'crypto', 'console', 'process', 'Buffer',
  'require', 'window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'indexedDB',
  'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame',
  'structuredClone', 'TextEncoder', 'TextDecoder', 'URL', 'atob', 'btoa',
] as const

let sandboxed = false

/** Runs synchronous code without the globals above. Nested calls reuse the outer sandbox. */
export function withSandboxGlobals<T>(run: () => T): T {
  if (sandboxed) return run()
  const scope = globalThis as unknown as Record<string, unknown>
  // Read everything before deleting anything: in Node, reading a lazy global such as WebSocket loads
  // library code that needs the others.
  const hidden = HIDDEN_GLOBALS.flatMap((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(scope, name)
    return descriptor?.configurable ? [{ name, descriptor }] : []
  })
  const originalRandom = Object.getOwnPropertyDescriptor(Math, 'random')!
  sandboxed = true
  try {
    for (const { name } of hidden) delete scope[name]
    Object.defineProperty(Math, 'random', {
      ...originalRandom,
      value: () => {
        throw new Error('Math.random() is forbidden by MVZ-PFG-v1; use ctx.rng')
      },
    })
    return run()
  } finally {
    sandboxed = false
    Object.defineProperty(Math, 'random', originalRandom)
    for (const { name, descriptor } of hidden) Object.defineProperty(scope, name, descriptor)
  }
}

/* ------------------------------------------------------------------ Calls */

export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    if (unit < 0x80) bytes += 1
    else if (unit < 0x800) bytes += 2
    else if (unit >= 0xd800 && unit <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i += 1
    } else bytes += 3
  }
  return bytes
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const missing = /^(\w+) is not defined$/.exec(error.message)?.[1]
  return missing && (HIDDEN_GLOBALS as readonly string[]).includes(missing)
    ? `${missing} is not available inside the room sandbox`
    : error.message
}

/** Runs one rules function the way the room does and returns its JSON. Size is checked separately. */
export function callReducer(run: () => unknown): string {
  let json: string
  try {
    json = withSandboxGlobals(() => {
      const value = run()
      if (value === undefined) throw new Error('Reducer returned undefined')
      if (typeof (value as { then?: unknown } | null)?.then === 'function') {
        throw new Error('Reducer returned a promise; rules must be synchronous')
      }
      const encoded = JSON.stringify(value) as string | undefined
      if (typeof encoded !== 'string') throw new Error('Reducer returned a value that is not JSON')
      return encoded
    })
  } catch (error) {
    throw new ReducerError('runtime_exception', describe(error))
  }
  return json
}

/** Returns the UTF-8 size, or throws when it is over the limit. */
export function assertSize(json: string, limit: 'state' | 'view'): number {
  const max = limit === 'state' ? CREATOR_MP_LIMITS.maxStateJsonBytes : CREATOR_MP_LIMITS.maxViewerStateJsonBytes
  const bytes = utf8ByteLength(json)
  if (bytes > max) {
    throw new ReducerError(
      limit === 'state' ? 'state_size_exceeded' : 'view_size_exceeded',
      `${limit === 'state' ? 'Room state' : 'Viewer projection'} is ${bytes} bytes; the limit is ${max}`,
    )
  }
  return bytes
}

/* ------------------------------------------------------------------ Metadata */

export interface RulesMetadata {
  readonly schemaVersion: 1
  readonly profile: CreatorMultiplayerProfileId
  readonly minPlayers: number
  readonly maxPlayers: number
  readonly tickHz: number
  readonly turnTimeoutMs: number | null
  readonly hasOnTick: boolean
  readonly hasProjectForViewer: boolean
}

/** Applies the same admission checks as the room's bundle loader. Throws `ReducerError`. */
export function inspectRules(rules: unknown): RulesMetadata {
  const fail = (message: string): never => {
    throw new ReducerError('invalid_rules_spec', message)
  }
  if (!rules || typeof rules !== 'object') return fail('Rules must export an object from defineMultiplayerRules()')
  const r = rules as CreatorMultiplayerRules
  for (const name of ['initRoom', 'onPlayerJoin', 'onPlayerLeave', 'onPlayerIntent'] as const) {
    if (typeof r[name] !== 'function') fail(`Rules are missing ${name}()`)
  }
  if (r.schemaVersion !== 1) fail(`Unsupported schemaVersion: ${String(r.schemaVersion)}`)
  if (!Object.prototype.hasOwnProperty.call(CREATOR_MP_PROFILE_SPECS, r.profile)) {
    fail(`Unknown profile: ${String(r.profile)}`)
  }
  const spec = CREATOR_MP_PROFILE_SPECS[r.profile]
  if (
    !Number.isSafeInteger(r.minPlayers) ||
    !Number.isSafeInteger(r.maxPlayers) ||
    r.minPlayers < 1 ||
    r.maxPlayers < r.minPlayers ||
    r.maxPlayers > spec.maxPlayers
  ) {
    fail(`Invalid player bounds [${r.minPlayers}, ${r.maxPlayers}]; ${r.profile} allows 1 to ${spec.maxPlayers}`)
  }
  const tickHz = typeof r.tickHz === 'number' ? r.tickHz : 0
  if (!spec.allowedTickHz.includes(tickHz)) {
    fail(`tickHz ${tickHz} is not allowed for ${r.profile}; use one of ${spec.allowedTickHz.join(', ')}`)
  }
  const hasOnTick = typeof r.onTick === 'function'
  if (tickHz > 0 && !hasOnTick) fail(`tickHz is ${tickHz} but there is no onTick()`)
  const timeout = r.turnTimeoutMs
  return {
    schemaVersion: 1,
    profile: r.profile,
    minPlayers: r.minPlayers,
    maxPlayers: r.maxPlayers,
    tickHz,
    turnTimeoutMs: typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 ? Math.round(timeout) : null,
    hasOnTick,
    hasProjectForViewer: typeof r.projectForViewer === 'function',
  }
}
