import { simulateMultiplayerMatch, type SimulationOptions } from '@multyverz/multiplayer-rules-sdk'
import { describe, expect, it } from 'vitest'
import rules, { type State } from '../src/rules'
import { ARENA, PLAYER_RADIUS, type Intent, type View } from '../src/shared'

const MAX_STEP = 1100 / 20 + 0.2

/** Steers at the nearest orb and dashes now and then. */
const chase: SimulationOptions<State, Intent, View>['bot'] = (view, { playerId, step, rng }) => {
  const me = view.runners.find((r) => r.id === playerId)!
  if (me.dashReady && rng.nextInt(30) === 0) return { action: 'dash' }
  if (step % 3 !== 0) return null
  const away = (o: { x: number; y: number }) => Math.hypot(o.x - me.x, o.y - me.y)
  const [orb] = [...view.orbs].sort((a, b) => away(a) - away(b))
  if (!orb) return { action: 'steer', x: 0, y: 0 }
  const distance = Math.max(1, away(orb))
  return { action: 'steer', x: (orb.x - me.x) / distance, y: (orb.y - me.y) / distance }
}

const simulate = (extra: Partial<SimulationOptions<State, Intent, View>> = {}) =>
  simulateMultiplayerMatch<State, Intent, View>({
    rules,
    seed: 'arena',
    players: 4,
    steps: 200,
    bot: chase,
    invariant(state) {
      for (const { x, y, dx, dy } of state.runners) {
        if (![x, y, dx, dy].every(Number.isFinite)) throw new Error('position is not a number')
        const inside = x >= PLAYER_RADIUS && x <= ARENA.width - PLAYER_RADIUS && y >= PLAYER_RADIUS && y <= ARENA.height - PLAYER_RADIUS
        if (!inside) throw new Error('a runner left the arena')
        if (Math.hypot(dx, dy) > 1.001) throw new Error('a runner steers faster than allowed')
      }
    },
    ...extra,
  })

describe('Orb Rush', () => {
  it('runs 16 players at 20 Hz with hostile input', () => {
    const result = simulate({ players: 16 })
    expect(result.violations).toEqual([])
    expect(result.log!.entries.filter((e) => e.action.type === 'tick')).toHaveLength(200)
    expect(result.finalState!.runners.reduce((sum, r) => sum + r.score, 0)).toBeGreaterThan(20)
    expect(result.stats.maxViewBytes).toBeLessThan(4096)
  })

  it('finishes a round, shows results and starts another', () => {
    const phases: string[] = []
    const result = simulate({
      players: 2,
      steps: 1400,
      invariant: (state) => void (phases.at(-1) !== state.phase && phases.push(state.phase)),
    })
    expect(result.violations).toEqual([])
    expect(phases).toEqual(['waiting', 'running', 'results', 'running'])
  })

  it('limits movement per tick whatever the client sends', () => {
    let previous: State | null = null
    const result = simulate({
      bot: (_view, { step }) => (step % 5 ? { action: 'steer', x: 1e300, y: -1e300 } : { action: 'dash' }),
      invariant(state) {
        const before = previous
        previous = state
        if (!before || before.phase !== state.phase) return
        for (const runner of state.runners) {
          const was = before.runners.find((r) => r.id === runner.id)
          if (was && Math.hypot(runner.x - was.x, runner.y - was.y) > MAX_STEP) throw new Error('a runner teleported')
        }
      },
    })
    expect(result.violations).toEqual([])
  })

  it('goes back to waiting when only one player is left', () => {
    const result = simulate({ players: 2, steps: 40, roster: [{ step: 20, playerId: 'p2', action: 'leave' }] })
    expect(result.violations).toEqual([])
    expect(result.finalState).toMatchObject({ phase: 'waiting', orbs: [] })
  })
})
