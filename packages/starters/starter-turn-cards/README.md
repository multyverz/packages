# Match Five

A card game for 2 to 8 players. Match the suit or number of the top card, or draw. The first player with no cards wins.

```sh
npm install
npm run dev    # four players side by side, reloads when you save
npm test       # simulated matches
npm run build  # dist/index.html and dist/rules.bundle.mjs
```

- `src/rules.ts` runs on the server. `projectForViewer` sends each player only their own hand and the size of everything else.
- `src/client.ts` draws the game. It must not import `rules.ts`; the build stops if it does.
- `src/shared.ts` has the types and helpers that both sides use.
- `tests/rules.test.ts` plays whole matches and fails if a hidden card reaches another player.
