# `@multyverz/combat`

Deterministic `60 Hz` two-fighter combat simulation, 5-point skeletal capsule/sphere collision sweep, QuickJS-WASM-safe rollback history, and per-viewer input-queue redaction for Multyverz games.

* **Staged Release Version:** `1.0.0`
* **Registry Status:** Staged initial public release for npm (`@multyverz/combat@1.0.0`) and Bit Cloud (`multyverz.combat/combat@1.0.0`); not yet live on either registry prior to pre-publish gate sign-off.
* **Runtime Dependencies:** `0`
* **Environments:** Browser (ES2022+), Node.js `>= 20`, authoritative multiplayer rooms, and QuickJS-WASM (`16 MiB` isolate verified in `test/quickjs.test.mjs`)
* **Fairness Standard:** `MVZ-PFG-v1` compliant (zero `Math.random()`, zero wall-clock globals, integer-millimetre root positions, strict IEEE-754 arithmetic)
* **License:** `Apache-2.0`

---

## 1. Overview & Design Invariants

`@multyverz/combat` runs fixed-step 1v1 striking exchanges completely decoupled from rendering, audio, networking, DOM APIs, system clocks, or random number generators:

1. **Integer-Millimetre Axial Kinematics:** Root positions (`actor.x`), movement strides, stage half-widths (`halfWidth`), starting separation (`gap`), body-width separation (`minGap`), reach thresholds, and hit/block pushback distances are exact integers in millimetres.
2. **Simultaneous Hit Symmetry:** Contacts for both fighters (`0` and `1`) are evaluated against the pre-impact actor snapshot before either hit mutates health, stun, clip state, or position. Same-tick strikes trade symmetrically regardless of player slot order.
3. **Zero Ambient Authority & Zero-Per-Tick-Allocation Skeletal Sweep:** Runtime modules (`index.mjs`, `skeletal.mjs`, `history.mjs`) use relative imports only and never access `Date`, `performance`, `Math.random`, `crypto`, `structuredClone`, `fetch`, or `WebSocket`. `skeletalContact(tracks, radii?)` deep-copies and freezes pose tracks once at construction time, then evaluates 5-substep segment-to-sphere/capsule distances using pure scalar arithmetic with zero per-tick array allocations during `detect()`. Bit-identical execution between V8 and a `16 MiB` `QuickJS-WASM` isolate is verified in `test/quickjs.test.mjs` (`npm test`) and timed in `examples/benchmark.mjs` (`npm run bench`).
4. **Anti-Cheat Input-Buffer Privacy:** Buffered follow-up attacks (`actor.queue`, `actor.buffer`) live in canonical state for rollback accuracy and are scrubbed per viewer in one call via `projectState(state, viewerSide)`.

---

## 2. Installation

Once the staged `1.0.0` release is published to npm and Bit Cloud:

### From npm

```bash
npm install @multyverz/combat
# or
pnpm add @multyverz/combat
```

### From Bit Cloud

```bash
bit import multyverz.combat/combat
# or via Bit npm registry (@multyverz:registry=https://node-registry.bit.cloud/)
npm install @multyverz/combat.combat
```

---

## 3. Quickstart

```ts
import { createCombat, createHistory, HZ, projectState } from '@multyverz/combat'

const engine = createCombat()
const history = createHistory(engine, engine.start(), 12)

for (let tick = 1; tick <= HZ; tick++) {
  const p0 = tick === 1 ? { attack: 'jab' } : tick === 9 ? { attack: 'cross' } : {}
  const p1 = tick === 1 ? { attack: 'cross' } : {}
  const state = history.advance([p0, p1])

  for (const event of state.events) {
    console.log(`tick=${event.tick} ${event.kind} ${event.move} dmg=${event.damage} zone=${event.zone}`)
  }
}

// Project per-viewer state so Player 0 cannot inspect Player 1's buffered attack queue
const player0View = projectState(history.read(), 0)
console.log(player0View.actors.map((a) => a.health)) // [100, 61]
```

---

## 4. Complete API Reference

### `HZ`

```ts
export const HZ: 60 = 60
```

Canonical simulation step rate (`60` steps per second, `16.6667 ms` per step). Decouple render frame timing (`requestAnimationFrame`) and network room ticks (`20 Hz` or `30 Hz`) using fixed sub-step accumulation.

---

### `createCombat(options?: Options): Engine`

Creates an immutable, reusable combat rules evaluator. Validates all stage dimensions, move frame windows, cancel targets, and optional skeletal bone tracks upfront, throwing `RangeError` on invalid configuration.

#### `Options`

| Option | Type | Default | Constraints & Description |
| --- | --- | --- | --- |
| `moves` | `Record<string, Move>` | `boxing` | Non-empty map of move IDs (`/^[a-z][a-z0-9_-]*$/`, excluding `'guard'`) to `Move` definitions. Stored in a frozen `Object.create(null)` table so prototype keys (`__proto__`, `constructor`) are ignored safely. |
| `contact` | `Contact` | `undefined` | Optional custom or skeletal collision detector (`skeletalContact(tracks, radii)`). When omitted, falls back to axial distance check (`actors[1].x - actors[0].x <= move.reach` returning `'BODY'`). |
| `halfWidth` | `number` | `1500` | Positive safe integer (mm). Stage boundary clamp `[-halfWidth, +halfWidth]` (`3.0 m` total arena width by default). |
| `gap` | `number` | `960` | Positive safe integer (mm), `minGap <= gap <= 2 * halfWidth`. Initial fighter separation (`actors[0].x = -480`, `actors[1].x = +480`). |
| `minGap` | `number` | `760` | Positive safe integer (mm). Minimum body-width separation enforced after movement. |
| `guardFrames` | `number` | `23` | Positive safe integer. Loop length of the idle `'guard'` animation cycle (`0 .. guardFrames - 1`). |
| `buffer` | `number` | `11` | Positive safe integer. Number of non-frozen ticks a recognized `attack` press stays queued waiting for idle `'guard'` or a hit-confirm `cancel` window. |

#### `Engine` Interface

| Member | Signature | Description |
| --- | --- | --- |
| `start` | `() => State` | Returns a fresh initial `State` at `tick: 0`, `freeze: 0`, both actors at `health: 100`, `guard: 100`, `clip: 'guard'`, `frame: 0`, placed at `-Math.floor(gap / 2)` and `+Math.ceil(gap / 2)`. |
| `step` | `(state: State, inputs?: Input[] \| null) => State` | Pure transition function. Advances simulation by `1` tick (`1/60 s`) without mutating `state` or `inputs`, returning a new plain JSON-serializable `State`. |
| `moves` | `Readonly<Record<string, Readonly<Move>>>` | Frozen null-prototype dictionary of validated `Move` records. |

---

### `Move` Schema & Built-In `boxing` Moveset

```ts
export type Side = 0 | 1

export type Move = {
  hand: Side          // 0 = lead striking point, 1 = rear striking point
  first: number       // First active contact pose (>= 1, <= last)
  last: number        // Last active contact pose (>= first, < duration)
  duration: number    // Total ticks before returning to guard (> last)
  reach: number       // Axial fallback reach in millimetres (> 0)
  damage: number      // Base health damage on unblocked hit (>= 0; 0 allows shoves)
  pressure: number    // Guard meter reduction on blocked strike (>= 0)
  stop: number        // Shared hitstop freeze ticks on unblocked hit (>= 0)
  stun: number        // Victim hitstun ticks on unblocked hit (> 0; +10 on guard break)
  blockStun: number   // Defender blockstun ticks on blocked strike (> 0)
  push: number        // Knockback in millimetres (>= 0; floor(push / 3) on block)
  cancel?: {
    into: string      // Target move key (must exist in moves)
    from: number      // Inclusive start pose of cancel window (>= first)
    to: number        // Inclusive end pose of cancel window (>= from, < duration)
  }
}
```

#### Built-in `boxing` Table

| Move | `hand` | `first..last` | `duration` | `reach` | `damage` | `pressure` | `stop` | `stun` | `blockStun` | `push` | `cancel` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `jab` | `0` | `5..11` | `22` | `1020 mm` | `12` | `22` | `3` | `14` | `12` | `48 mm` | `cross` (`9..12`) |
| `cross` | `1` | `8..16` | `26` | `1140 mm` | `23` | `39` | `5` | `19` | `8` | `148 mm` | none |

---

### `Input`, `Actor`, `ContactEvent`, and `State`

```ts
export type Pair<T> = [T, T]
export type EventKind = 'hit' | 'block' | 'break' | 'counter' | 'punish'

export type Input = {
  attack?: string  // Move ID sent on button press edge only
  move?: number    // Continuous footwork axis in [-1, +1]: +1 = approach, -1 = retreat
  block?: boolean  // Hold true to guard while in idle 'guard' clip with guard > 0
}
```

#### Frame-by-Frame Combat Mechanics
1. **Input Queueing & Hitstop Freeze (`state.freeze`):**
   * On every `step()`, recognized `input.attack` names overwrite `actor.queue` and reset `actor.buffer = buffer` (`11` ticks), **even during hitstop freeze**.
   * If `prev.freeze > 0`, `state.freeze` decrements by `1` and both fighters hold their exact poses, stun counters, and input buffers without advancing frames.
2. **Stun, Cancel Windows, Guard & Footwork:**
   * Fighters with `stun > 0` decrement `stun` by `1` and cannot move, start attacks, or change block state. When `stun` reaches `0`, `reaction` and `zone` clear to `''`.
   * **Continuous Blockstun Guard:** Because `actor.blocking` is only re-evaluated when `stun === 0`, a fighter who successfully blocks a strike remains in `blocking: true` for all `blockStun` ticks even if `input.block` is released mid-blockstun.
   * **Hit-Confirm Cancels:** An active move with `cancel: { into, from, to }` transitions immediately into `into` (`frame: 1`) only when `actor.connected === true` (clean unblocked hit, counter, punish, or guard break; blocked strikes set `connected = false`), `actor.queue === into`, and `prev.frame` is within `[from, to]`.
   * **Footwork Strides:** Movement is permitted only in `clip === 'guard'` while `stun === 0`. Per-tick displacement is `Math.round(clamp(move, -1, 1) * speed)` where `speed` is `34 mm/tick` advancing, `25 mm/tick` retreating, and `10 mm/tick` while blocking (`blocking === true`).
   * **Guard Meter Recovery:** Guard starts at `100`. Taking a hit or blocking sets `actor.locked = 38` ticks. Once `locked === 0`, `guard` recovers by `+1` per tick (up to `100`) while in `clip === 'guard'` and `!blocking`.
3. **Outcome Classification (`EventKind`):**
   * `'block'`: Target is `blocking` and `target.guard > move.pressure`. Deals `0` health damage, reduces `target.guard` by `move.pressure`, applies `move.blockStun`, `2` freeze ticks, and `Math.floor(move.push / 3)` pushback.
   * `'break'`: Target is `blocking` and `target.guard <= move.pressure`. Drops `target.guard` to `0`, deals full `move.damage`, interrupts target to `guard`, and applies `move.stun + 10` stun ticks.
   * `'counter'`: Target is unblocked in an attack startup (`target.frame < other.first`). Deals `move.damage + 4` damage.
   * `'punish'`: Target is unblocked in attack recovery (`target.frame > other.last`). Deals `move.damage + 4` damage.
   * `'hit'`: Standard clean hit (`move.damage` damage, `move.stun` stun, `move.stop` freeze, `move.push` knockback).

---

### `skeletalContact(tracks, radii?): Contact`

```ts
export type Point = readonly [number, number, number] | [number, number, number]
export type Bones = readonly [Point, Point, Point, Point, Point] | [Point, Point, Point, Point, Point]
export type Contact = ((prev: Pair<Actor>, next: Pair<Actor>, i: Side, move: Readonly<Move>) => string) & {
  validateTracks?: (moves: Record<string, Readonly<Move>>, guardFrames: number) => void
}

export function skeletalContact(
  tracks: Record<string, readonly Bones[] | Bones[]>,
  radii?: { headRadius?: number; bodyRadius?: number },
): Contact
```

Builds a 5-substep continuous collision detector over 5-point skeletal pose tracks (`[leadFist, rearFist, head, chest, hips]` in local metres). Defaults to `headRadius = 0.205` m and `bodyRadius = 0.276` m. Deep-copies and freezes all track arrays once on construction so subsequent per-tick `detect()` sweeps perform zero temporary array allocations, and attaches `validateTracks` so `createCombat()` verifies `tracks.guard.length >= guardFrames` and `tracks[move].length >= move.duration` at startup. See [MOTIONS.md](./MOTIONS.md) for full coordinate and rig details.

---

### `cloneState(state): State`

```ts
export function cloneState(state: State): State
```

Deep-copies a combat `State` snapshot (`tick`, `freeze`, both `Actor` records, and all `ContactEvent` objects) using explicit plain-object spreads with zero reliance on `structuredClone`. Used internally by `createHistory` and exported for custom state history, replay fixtures, and deterministic QuickJS-WASM tests.

---

### `createHistory(engine, initial?, capacity?)`

```ts
export function createHistory(
  engine: Engine,
  initial?: State,
  capacity?: number, // default 12 ticks (200 ms at 60 Hz)
): {
  read(): State
  advance(inputs?: Input[] | null): State
  correct(tick: number, player: Side, input?: Input | null): { state: State; events: ContactEvent[] }
}
```

Ring-buffered rollback and client-prediction helper. Uses `cloneState` (no `structuredClone`), running identically in browsers, Node.js, and QuickJS-WASM:
* `advance([left, right])`: Steps forward one tick and returns an isolated `State` copy.
* `correct(tick, player, input)`: Replaces `player`'s input at 1-indexed `tick` within the retained `capacity` window, re-simulates forward to the present tick, and returns `{ state, events }` containing the authoritative state and all `ContactEvent`s emitted from `tick` onward. Throws `RangeError` if `tick` has aged out of the window (resync from authoritative room state in that case).
* `read()`: Returns an isolated deep copy of the latest `State`.

---

### `projectState(state: State, viewerSide?: Side | null): State`

```ts
export function projectState(state: State, viewerSide?: Side | null): State
```

Anti-cheat state projection helper for multiplayer rooms:
* `viewerSide === 0`: Preserves `actors[0].queue` and `actors[0].buffer` for local prediction reconciliation while scrubbing `actors[1].queue = ''` and `actors[1].buffer = 0`.
* `viewerSide === 1`: Preserves `actors[1]` and scrubs `actors[0].queue = ''` and `actors[0].buffer = 0`.
* `viewerSide === null` or `undefined` (spectators): Scrubs `queue` and `buffer` on **both** actors.

---

## 5. Integration with Multyverz Creator Multiplayer (`mp-realtime-arena-v1`)

In a `20 Hz` `CreatorMatchRoom` (`dtMs = 50 ms`), step `3` fixed `60 Hz` combat sub-steps per room tick, applying queued attack press edges only on sub-step `0` and held `{ move, block }` across all `3` sub-steps:

```ts
import { defineMultiplayerRules } from '@multyverz/multiplayer-rules-sdk'
import { createCombat, projectState, type Input, type Side, type State } from '@multyverz/combat'

type RoomState = {
  combat: State
  fighters: [string | null, string | null]
  held: [{ move: number; block: boolean }, { move: number; block: boolean }]
  pendingAttack: [string, string]
}

type CombatIntent =
  | { type: 'control'; move: number; block: boolean }
  | { type: 'strike'; moveId: 'jab' | 'cross' }

const engine = createCombat()

export default defineMultiplayerRules<RoomState, CombatIntent, State>({
  schemaVersion: 1,
  profile: 'mp-realtime-arena-v1',
  minPlayers: 2,
  maxPlayers: 2,
  tickHz: 20,

  initRoom() {
    return {
      combat: engine.start(),
      fighters: [null, null],
      held: [{ move: 0, block: false }, { move: 0, block: false }],
      pendingAttack: ['', ''],
    }
  },

  onPlayerJoin(state, player) {
    const fighters: [string | null, string | null] = [...state.fighters]
    if (player.seatIndex === 0 || player.seatIndex === 1) fighters[player.seatIndex] = player.playerId
    return { ...state, fighters }
  },

  onPlayerLeave(state, playerId) {
    const fighters = state.fighters.map((id) => (id === playerId ? null : id)) as [string | null, string | null]
    return { ...state, fighters }
  },

  onPlayerIntent(state, playerId, intent) {
    const side = state.fighters.indexOf(playerId)
    if (side !== 0 && side !== 1) return state
    if (intent.type === 'control') {
      const held = [...state.held] as RoomState['held']
      held[side] = { move: Math.max(-1, Math.min(1, intent.move)), block: Boolean(intent.block) }
      return { ...state, held }
    }
    if (intent.type === 'strike') {
      const pendingAttack = [...state.pendingAttack] as [string, string]
      pendingAttack[side] = intent.moveId
      return { ...state, pendingAttack }
    }
    return state
  },

  onTick(state) {
    let combat = state.combat
    for (let sub = 0; sub < 3; sub++) {
      const inputs: [Input, Input] = [
        { ...state.held[0], ...(sub === 0 && state.pendingAttack[0] ? { attack: state.pendingAttack[0] } : {}) },
        { ...state.held[1], ...(sub === 0 && state.pendingAttack[1] ? { attack: state.pendingAttack[1] } : {}) },
      ]
      combat = engine.step(combat, inputs)
    }
    return { ...state, combat, pendingAttack: ['', ''] }
  },

  projectForViewer(state, viewerPlayerId) {
    const idx = viewerPlayerId ? state.fighters.indexOf(viewerPlayerId) : -1
    const viewerSide: Side | null = idx === 0 || idx === 1 ? idx : null
    return projectState(state.combat, viewerSide)
  },
})
```

---

## 6. Verification

```bash
npm test
npm run typecheck
npm run bench
node examples/duel.mjs
```
