# Quick Quiz

Live trivia for up to 32 people. Everyone answers the same question, and faster correct answers score more.

```sh
npm install
npm run dev    # four players side by side, reloads when you save
npm test       # simulated matches
npm run build  # dist/index.html and dist/rules.bundle.mjs
```

- `src/questions.ts` has the questions. The first choice of each one is the correct answer; the rules shuffle them. Never import this file in `client.ts`, or the answers reach the browser.
- `src/rules.ts` runs on the server and hides the answer until the reveal.
- `src/shared.ts` has the types that both sides use.
- Players send only an answer letter or one of four reactions. There is no text input, so there is nothing to moderate.
