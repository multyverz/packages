/** Used by both sides. This file ends up in the browser, so keep secrets in `rules.ts`. */
export const ARENA = { width: 1600, height: 900 }
export const PLAYER_RADIUS = 26
export const ORB_RADIUS = 12

export type Intent = { action: 'steer'; x: number; y: number } | { action: 'dash' }

export interface View {
  phase: 'waiting' | 'running' | 'results'
  secondsLeft: number
  runners: { id: string; x: number; y: number; score: number; dashing: boolean; dashReady: boolean }[]
  orbs: { x: number; y: number }[]
}
