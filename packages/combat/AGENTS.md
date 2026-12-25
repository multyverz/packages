# Extending `@multyverz/combat`

- Run `node --test test/*.test.mjs` and `node examples/duel.mjs` in this package directory.
- Keep the package independent of game assets, the DOM, Three.js, room frameworks, `structuredClone`, wall clocks, and random sources so it executes identically in browsers, Node, and QuickJS-WASM (`CreatorMatchRoom`).
- Keep public state JSON-serializable. Preserve simultaneous hit symmetry, strict IEEE-754 arithmetic, and replay equivalence. Never overwrite previous snapshots.
- Change `index.d.ts`, `test/engine.test.mjs`, and `README.md` together when altering the public API.
- Always call `projectState(state, viewerSide)` before transmitting match state to players or spectators so buffered opponent attack queues remain private.
