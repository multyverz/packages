import { simulateMultiplayerMatch } from '@multyverz/multiplayer-rules-sdk'
import { describe, expect, it } from 'vitest'
import { buildMultiplayerProject } from '../src/multiplayer/build.js'
import { loadSandboxedRules } from '../src/multiplayer/sandbox.js'
import type { State as CardState } from '../../starters/starter-turn-cards/src/rules.js'
import { canPlay, type Intent as CardIntent, type View as CardView } from '../../starters/starter-turn-cards/src/shared.js'
import type { View as ArenaView } from '../../starters/starter-realtime-arena/src/shared.js'
import type { View as TriviaView } from '../../starters/starter-social-trivia/src/shared.js'
import { starter } from './helpers.js'

/** Runs a built bundle in QuickJS with the room's memory and CPU limits. */
async function inSandbox<T>(name: string, run: (rules: never) => T): Promise<T> {
  const { rulesSource } = await buildMultiplayerProject(starter(name))
  const sandbox = await loadSandboxedRules(rulesSource)
  try {
    return run(sandbox.rules as never)
  } finally {
    sandbox.dispose()
  }
}

describe('built bundles inside QuickJS, with full rooms', () => {
  it('turn cards: 8 players, no hidden card leaves the sandbox', async () => {
    const result = await inSandbox('starter-turn-cards', (rules) =>
      simulateMultiplayerMatch<CardState, CardIntent, CardView>({
        rules,
        seed: 'sandbox',
        players: 8,
        steps: 60,
        secretsFor: (state, viewer) => [
          ...state.deck,
          ...Object.entries(state.hands).flatMap(([id, hand]) => (id === viewer ? [] : hand)),
        ],
        bot(view, { playerId }) {
          if (view.phase !== 'playing') return { action: 'start' }
          if (view.turnPlayerId !== playerId) return null
          const card = view.hand.find((held) => canPlay(held, view.topCard!))
          return card ? { action: 'play', card } : { action: 'draw' }
        },
      }),
    )
    expect(result.violations).toEqual([])
    expect(result.stats.acceptedIntents).toBeGreaterThan(30)
  })

  it('realtime arena: 16 players at 20 Hz', async () => {
    const result = await inSandbox('starter-realtime-arena', (rules) =>
      simulateMultiplayerMatch<unknown, unknown, ArenaView>({
        rules,
        seed: 'sandbox',
        players: 16,
        steps: 60,
        bot: (_view, { rng, step }) =>
          step % 4 === 0 ? { action: 'steer', x: rng.nextFloat01() * 2 - 1, y: rng.nextFloat01() * 2 - 1 } : null,
      }),
    )
    expect(result.violations).toEqual([])
    expect(result.stats.rejectedIntents).not.toHaveProperty('intent_rate_limited')
  })

  it('social trivia: 32 people', async () => {
    const result = await inSandbox('starter-social-trivia', (rules) =>
      simulateMultiplayerMatch<unknown, unknown, TriviaView>({
        rules,
        seed: 'sandbox',
        players: 32,
        steps: 40,
        bot(view, { rng }) {
          if (view.phase === 'lobby') return { action: 'start' }
          const choice = ['A', 'B', 'C', 'D'][rng.nextInt(4)]
          return view.phase === 'question' && !view.myChoice && rng.nextInt(10) === 0 ? { action: 'answer', choice } : null
        },
      }),
    )
    expect(result.violations).toEqual([])
  })

  it('gives the same match as plain JavaScript', async () => {
    const { default: native } = await import('../../starters/starter-realtime-arena/src/rules.js')
    const play = (rules: never) =>
      simulateMultiplayerMatch<unknown, unknown, unknown>({
        rules, seed: 'same', players: 3, steps: 80,
        bot: (_view, { rng }) => ({ action: 'steer', x: rng.nextFloat01(), y: -rng.nextFloat01() }),
      })
    expect(await inSandbox('starter-realtime-arena', play)).toEqual(play(native as never))
  })
})

describe('limits', () => {
  const rulesWith = (body: string) => `export default {
    schemaVersion: 1, profile: 'mp-turn-table-v1', minPlayers: 1, maxPlayers: 2,
    initRoom: () => ({}), onPlayerJoin: (s) => s, onPlayerLeave: (s) => s, onPlayerIntent(state) { ${body} },
  }`

  it.each([
    ['endless loops', 'while (true) {}', /2 ms CPU budget/],
    ['huge allocations', 'return new Array(4e6).fill(0).map((_, i) => ({ i }))', /memory limit|CPU budget/],
    ['Date', 'return { at: Date.now() }', /Date/],
    ['Math.random', 'return { n: Math.random() }', /Math\.random/],
    ['Node globals', 'return { cwd: process.cwd() }', /process/],
  ])('stops %s', async (_name, body, message) => {
    const { rules, dispose } = await loadSandboxedRules(rulesWith(body))
    const ctx = { roomId: 'r', pluginId: 'p', version: '1', tick: 0, elapsedMs: 0, players: [], rng: {} as never }
    expect(() => rules.onPlayerIntent({}, 'a', {}, ctx)).toThrow(message)
    dispose()
  })

  it('refuses imports', async () => {
    await expect(loadSandboxedRules("import 'node:fs'; export default {}")).rejects.toThrow(/Imports are not allowed/)
  })
})
