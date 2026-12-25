/**
 * Orb Rush: steer around the arena and collect the most orbs before the clock runs out.
 *
 * Clients send only a steering direction. The server moves everyone, 20 times a second, so a modified
 * client cannot teleport, speed up or award itself points.
 */
import { defineMultiplayerRules, type CreatorFairRng } from '@multyverz/multiplayer-rules-sdk'
import { ARENA, ORB_RADIUS, PLAYER_RADIUS, type Intent, type View } from './shared'

export const TICK_HZ = 20
const SPEED = 380
const DASH_SPEED = 1100
const DASH_TICKS = 4
const DASH_COOLDOWN_TICKS = 40
const ORB_COUNT = 14
const ROUND_TICKS = 60 * TICK_HZ
const RESULT_TICKS = 6 * TICK_HZ

export interface Runner {
  id: string
  x: number
  y: number
  /** Steering direction, never longer than 1. */
  dx: number
  dy: number
  dash: number
  cooldown: number
  score: number
}

export interface State {
  phase: 'waiting' | 'running' | 'results'
  ticksLeft: number
  runners: Runner[]
  orbs: { x: number; y: number }[]
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
/** One decimal keeps the state small and every engine's JSON identical. */
const tidy = (value: number) => Math.round(value * 10) / 10

const place = (rng: CreatorFairRng, margin: number) => ({
  x: margin + rng.nextInt(ARENA.width - margin * 2),
  y: margin + rng.nextInt(ARENA.height - margin * 2),
})

const spawn = (id: string, rng: CreatorFairRng): Runner => ({
  id,
  ...place(rng, 80),
  dx: 0,
  dy: 0,
  dash: 0,
  cooldown: 0,
  score: 0,
})

const startRound = (state: State, rng: CreatorFairRng): State => ({
  phase: 'running',
  ticksLeft: ROUND_TICKS,
  runners: state.runners.map((runner) => ({ ...spawn(runner.id, rng), dx: runner.dx, dy: runner.dy })),
  orbs: Array.from({ length: ORB_COUNT }, () => place(rng, 40)),
})

const wait = (state: State): State => ({ ...state, phase: 'waiting', ticksLeft: 0, orbs: [] })

function move(runner: Runner, seconds: number): Runner {
  const speed = runner.dash > 0 ? DASH_SPEED : SPEED
  return {
    ...runner,
    x: tidy(clamp(runner.x + runner.dx * speed * seconds, PLAYER_RADIUS, ARENA.width - PLAYER_RADIUS)),
    y: tidy(clamp(runner.y + runner.dy * speed * seconds, PLAYER_RADIUS, ARENA.height - PLAYER_RADIUS)),
    dash: Math.max(0, runner.dash - 1),
    cooldown: Math.max(0, runner.cooldown - 1),
  }
}

export default defineMultiplayerRules<State, Intent, View>({
  schemaVersion: 1,
  profile: 'mp-realtime-arena-v1',
  minPlayers: 2,
  maxPlayers: 16,
  tickHz: TICK_HZ,

  initRoom: () => ({ phase: 'waiting', ticksLeft: 0, runners: [], orbs: [] }),

  onPlayerJoin: (state, player, ctx) => ({ ...state, runners: [...state.runners, spawn(player.playerId, ctx.rng)] }),

  onPlayerLeave(state, playerId) {
    const next = { ...state, runners: state.runners.filter((runner) => runner.id !== playerId) }
    return next.runners.length < 2 ? wait(next) : next
  },

  onPlayerIntent(state, playerId, intent) {
    const change = (patch: Partial<Runner>): State => ({
      ...state,
      runners: state.runners.map((runner) => (runner.id === playerId ? { ...runner, ...patch } : runner)),
    })
    if (intent.action === 'steer') {
      const { x, y } = intent
      if (typeof x !== 'number' || typeof y !== 'number') throw new Error('bad_direction')
      const dx = clamp(x, -1, 1)
      const dy = clamp(y, -1, 1)
      const length = Math.max(1, Math.sqrt(dx * dx + dy * dy))
      return change({ dx: Math.round((dx / length) * 1000) / 1000, dy: Math.round((dy / length) * 1000) / 1000 })
    }
    if (intent.action === 'dash') {
      const runner = state.runners.find((r) => r.id === playerId)!
      if (runner.cooldown > 0) throw new Error('dash_not_ready')
      return change({ dash: DASH_TICKS, cooldown: DASH_COOLDOWN_TICKS })
    }
    throw new Error('unknown_action')
  },

  onTick(state, dtMs, ctx) {
    if (state.phase !== 'running' && state.runners.length >= 2 && state.ticksLeft <= 0) return startRound(state, ctx.rng)

    const runners = state.runners.map((runner) => move(runner, dtMs / 1000))
    if (state.phase !== 'running') return { ...state, runners, ticksLeft: Math.max(0, state.ticksLeft - 1) }

    const reach = (PLAYER_RADIUS + ORB_RADIUS) ** 2
    const orbs = state.orbs.map((orb) => {
      let best: Runner | null = null
      let bestDistance = reach
      for (const runner of runners) {
        const distance = (runner.x - orb.x) ** 2 + (runner.y - orb.y) ** 2
        // Closest runner wins, so seat order gives no advantage.
        if (distance < bestDistance) {
          best = runner
          bestDistance = distance
        }
      }
      if (!best) return orb
      best.score += 1
      return place(ctx.rng, 40)
    })
    const ticksLeft = state.ticksLeft - 1
    return ticksLeft > 0
      ? { ...state, runners, orbs, ticksLeft }
      : { phase: 'results', runners, orbs: [], ticksLeft: RESULT_TICKS }
  },

  // Nothing here is secret. The projection keeps 20 updates a second small.
  projectForViewer: (state) => ({
    phase: state.phase,
    secondsLeft: Math.ceil(state.ticksLeft / TICK_HZ),
    orbs: state.orbs,
    runners: state.runners.map(({ id, x, y, score, dash, cooldown }) => ({
      id,
      x,
      y,
      score,
      dashing: dash > 0,
      dashReady: cooldown === 0,
    })),
  }),
})
