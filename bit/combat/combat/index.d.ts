export type Side = 0 | 1
export type Pair<T> = [T, T]
export type Input = { attack?: string; move?: number; block?: boolean }
export type Move = {
  hand: Side
  first: number
  last: number
  duration: number
  reach: number
  damage: number
  pressure: number
  stop: number
  stun: number
  blockStun: number
  push: number
  cancel?: { into: string; from: number; to: number }
}
export type EventKind = 'hit' | 'block' | 'break' | 'counter' | 'punish'
export type ContactEvent = {
  tick: number
  source: Side
  target: Side
  move: string
  zone: string
  kind: EventKind
  damage: number
}
export type Actor = {
  x: number
  clip: string
  frame: number
  health: number
  guard: number
  blocking: boolean
  stride: number
  stun: number
  reaction: EventKind | ''
  zone: string
  locked: number
  hit: boolean
  connected: boolean
  queue: string
  buffer: number
}
export type State = { tick: number; freeze: number; actors: Pair<Actor>; events: ContactEvent[] }
export type Contact = ((prev: Pair<Actor>, next: Pair<Actor>, i: Side, move: Readonly<Move>) => string) & {
  validateTracks?: (moves: Record<string, Readonly<Move>>, guardFrames: number) => void
}
export type Options = {
  moves?: Record<string, Move>
  contact?: Contact
  halfWidth?: number
  gap?: number
  minGap?: number
  guardFrames?: number
  buffer?: number
}
export interface Engine {
  start(): State
  step(state: State, inputs?: Input[] | null): State
  readonly moves: Readonly<Record<string, Readonly<Move>>>
}
export type Point = readonly [number, number, number] | [number, number, number]
export type Bones = readonly [Point, Point, Point, Point, Point] | [Point, Point, Point, Point, Point]
export const HZ: 60
export const boxing: Readonly<Record<'jab' | 'cross', Readonly<Move>>>
export function createCombat(options?: Options): Engine
export function skeletalContact(
  tracks: Record<string, readonly Bones[] | Bones[]>,
  radii?: { headRadius?: number; bodyRadius?: number },
): Contact
export function createHistory(
  engine: Engine,
  initial?: State,
  capacity?: number,
): {
  read(): State
  advance(inputs?: Input[] | null): State
  correct(tick: number, player: Side, input?: Input | null): { state: State; events: ContactEvent[] }
}
export function cloneState(state: State): State
export function projectState(state: State, viewerSide?: Side | null): State
