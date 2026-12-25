# Combat Motion Intake & Skeletal Geometry Specification

This guide defines the 5-point skeletal collision contract consumed by `skeletalContact(tracks, radii)` in `@multyverz/combat` and the motion-capture preparation workflow used by Multyverz fighting and sports adapters.

## 1. Motion Capture Sourcing Priorities

Prioritize defensive reactions, guard loops, and footwork alongside offensive strikes so hit confirmation and spacing read clearly at `60 Hz`.

| Priority | Take Category | Acceptance Criteria |
| --- | --- | --- |
| 1 | Head hit (left, right, straight) | Crisp head snap, shoulder follow-through, clean recovery into idle guard |
| 2 | Body shot (left, right, center) | Torso fold, grounded weight transfer, zero foot skate |
| 3 | Guard idle and blocked impacts | Hands protecting cheekbones, elbows covering ribs, zero chest mesh penetration |
| 4 | Advance and retreat cycles | Seamless single-stride cycle, consistent lead foot, planted contact frames |
| 5 | Evasion (slip left/right, duck/rise) | Distinct head center displacement outside the `0.205 m` head sphere |
| 6 | Hooks, uppercuts, and shoves | Guard-to-contact-to-guard arc with clear wrist alignment and return pose |

### Capture Hygiene
* Archive the raw `.fbx` or `.glb`, the editable Studio `.mvpose` session, and a reference preview video together.
* Preserve native source timing. Upsampling a `30 fps` take to `60 Hz` via linear interpolation does not invent mid-swing acceleration detail.
* Use explicit clip identifiers (for example `body-hit-left-01`) and record lead foot, striking hand (`0` = lead, `1` = rear), first active contact pose, peak reaction pose, and return-to-guard frame.

## 2. 5-Point Skeletal Proxy Contract (`Bones`)

Pass `skeletalContact(tracks, radii)` as the `contact` option of `createCombat({ moves, contact, guardFrames })`:

```ts
import { createCombat, skeletalContact, type Bones } from '@multyverz/combat'
```

### Coordinate Space & Joint Ordering
Every pose in `tracks[clipName]` is a `Bones` tuple containing **five `[x, y, z]` coordinates in local metres**, with the fighter facing **`+Z`** and **`+Y` up**, in this exact index order:

| Index | Joint Role | Typical Rig Mapping | Collision Primitive |
| --- | --- | --- | --- |
| `0` | Lead striking point (`hand: 0`) | Left knuckle midpoint | Swept striking point (`t` in `[0, 0.25, 0.5, 0.75, 1]`) |
| `1` | Rear striking point (`hand: 1`) | Right knuckle midpoint | Swept striking point (`t` in `[0, 0.25, 0.5, 0.75, 1]`) |
| `2` | Head center | Head / skull center | Sphere (`headRadius`, default `0.205 m`) |
| `3` | Upper torso center | Upper spine / chest | Capsule endpoint A (`bodyRadius`, default `0.276 m`) |
| `4` | Lower torso center | Pelvis / hips | Capsule endpoint B (`bodyRadius`, default `0.276 m`) |

### World Mirroring & Root Translation
For fighter `side` (`0` on the left facing `+Z`, `1` on the right facing `-Z`) at root coordinate `actor.x` (integer millimetres):
* `sign = side === 0 ? +1 : -1`
* World X (lateral): `sign * localX`
* World Y (vertical): `localY`
* World Z (fight axis): `(actor.x / 1000) + (sign * localZ)`

### Track Length & Pose `0` Entry Anchor Rules
* **`tracks.guard`** MUST exist and contain at least `guardFrames` poses (indices `0` through `guardFrames - 1`, default `23`).
* **Every move `k` in `moves`** MUST exist in `tracks[k]` and contain at least `moves[k].duration` poses (indices `0` through `duration - 1`; for example, a `22`-tick jab requires `22` poses at indices `0..21`).
* `createCombat()` validates all track keys and frame counts upfront at initialization and throws `RangeError` immediately if any track is missing or short. `skeletalContact()` deep-freezes all copied track coordinates so external array mutation cannot alter simulation results.
* **Pose `0` (`tracks[move][0]`)** is the pre-step entry anchor matching the guard transition pose. Active emitted simulation frames run from `1` through `duration - 1`, returning to `guard` frame `0` on tick `duration`. When a move begins (`next.frame === 1`), `skeletalContact` sweeps continuously from `tracks[move][0]` to `tracks[move][1]`, ensuring fast `first: 1` strikes never miss mid-substep collisions.

### Continuous Sub-Frame Sweep & Cross-Engine Determinism
* Between `prev` and `next` ticks, `skeletalContact` evaluates `5` evenly spaced linear interpolation samples (`t = 0, 0.25, 0.5, 0.75, 1`).
* At each sample `t`, head proximity is tested before torso capsule proximity (`'HEAD'` takes precedence over `'BODY'`).
* Distance checks use pure scalar squared-distance comparisons (`dx*dx + dy*dy + dz*dz < radius * radius`) without `Math.hypot` or temporary array allocations, guaranteeing bit-identical IEEE-754 outcomes across V8, JavaScriptCore (Safari/iOS), SpiderMonkey, and QuickJS-WASM.
