# Orb Rush

A realtime arena for up to 16 players at 20 updates per second. Steer to collect orbs, and dash to get there first.

```sh
npm install
npm run dev    # four players side by side, reloads when you save
npm test       # simulated matches
npm run build  # dist/index.html and dist/rules.bundle.mjs
```

- `src/rules.ts` runs on the server and moves every runner in `onTick`. Players send only a direction, so they cannot teleport or change their speed.
- `src/client.ts` draws the game and smooths movement between updates. It must not import `rules.ts`; the build stops if it does.
- `src/shared.ts` has the types and constants that both sides use.
- `tests/rules.test.ts` plays full matches with 16 bots.
