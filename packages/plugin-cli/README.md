# `@multyverz/plugin-cli`

Command-line toolkit for scaffolding, building, simulating, replay-auditing, and managing Multyverz stage plugins and authoritative creator multiplayer games.

* **Version:** this README documents the staged release `1.1.0`. The live npm release is `1.0.1`.
* **Binaries:** `plugin-cli` and `multyverz-plugin` (the same command)
* **Node Engine:** `>= 20`
* **Embedded Sandbox:** Includes `quickjs-emscripten` (`0.32.0`) and `esbuild` so `plugin-cli dev` and `plugin-cli build` execute the exact same QuickJS-WASM rules isolate, memory/CPU caps, and AST checks as production Multyverz `CreatorMatchRoom` servers and Forge Gauntlet (`G-MP-01..06`).
* **License:** `MIT`

---

## 1. Installation

```bash
# Global install
npm install -g @multyverz/plugin-cli

# Or invoke directly with npx / pnpm dlx
npx @multyverz/plugin-cli create my-arena --template mp-realtime-arena-v1
```

---

## 2. Collaborative Plugin Workflow

```bash
plugin-cli config set server https://plugins.example.com
plugin-cli config set api-key <your-org-api-key>

plugin-cli create my-app        # asks for the rest: description, URL, template, staggered
cd my-app
npm install
npm run dev                     # Vite on http://localhost:5173
plugin-cli dev                  # in another terminal: the registry serves your local URL until Ctrl+C
npm run build
plugin-cli publish --version 1.0.1
```

* **Templates:** `vanilla`, `react` and `vue` are each a complete Vite + TypeScript project that uses `@multyverz/plugin-sdk`. Pass `--template react` to skip that question. The folder name is the plugin name in lowercase with hyphens.
* **Registration:** `create` registers the plugin. If the registry cannot be reached, the project is still created with `"registered": false`, and the first `publish` registers it.
* **Publishing:** `publish` uploads `dist/`, checks that the registry serves every file, and saves the new `version` and `baseURL` in `plugin.config.json`. It stops with exit code `1` when `dist/index.html` is missing, when the registry refuses the upload, or when a file is not served afterwards.
* **Files:** `files.include` and `files.exclude` in `plugin.config.json` are glob patterns. Only files in `dist/` are uploaded.
* **Self-hosted plugins:** `plugin-cli publish --no-upload` publishes the version and keeps your own URL.

---

## 3. Authoritative Multiplayer Workflow (`MVZ-CREATOR-MP-v1`)

### Step 1: Scaffold from an Official Starter Template

```bash
plugin-cli create my-card-table --template mp-turn-table-v1
cd my-card-table
npm install
```

| `--template <id>` | Profile | Seats | Server Tick | Starter Game Included |
| --- | --- | --- | --- | --- |
| `mp-turn-table-v1` | Turn-based table / cards / board | `2` to `8` | `0 Hz` (event-driven) | Hidden-hand card duel demonstrating `projectForViewer` secret redaction and `ctx.rng.shuffle` |
| `mp-realtime-arena-v1` | Real-time action / sports / combat | `1` to `16` | `10 Hz` or `20 Hz` | `20 Hz` multi-player arena with authoritative movement, collisions, and client input seq acks |
| `mp-social-stage-v1` | Live trivia / party / audience stage | `1` to `32` | `0`, `1`, or `5 Hz` | Multi-round live trivia stage keeping unrevealed answers private until round lock |

### Step 2: Run the Multi-Seat QuickJS Split Preview

```bash
plugin-cli dev --seats 4 --port 5173
# Fix the 64-hex server seed for reproducible shuffles and bug reproduction:
plugin-cli dev --seats 4 --seed 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

What `plugin-cli dev` runs locally:
* Bundles `src/rules.ts` into a zero-import ESM module and loads it inside a **real `QuickJS-WASM` isolate** (`16 MiB` heap ceiling, `512 KiB` stack ceiling, `Date` deleted, `Math.random()` poisoned, `MVZ-PFG-v1` `HMAC-SHA256` RNG stream).
* Mounts `N` side-by-side `sandbox="allow-scripts"` + `default-src 'none'` opaque iframes (`--seats 4` by default) connected over `_multyverz` `postMessage` to an in-process `CreatorMatchRoom` loop stepping at the rules bundle's declared `tickHz` (`10` or `20 Hz` for `mp-realtime-arena-v1`, or event-driven / low-rate ticks for turn-based and social profiles).
* **Hot Reload with Crash Isolation:** Saving `src/client.ts` or `src/rules.ts` rebuilds automatically; if a save fails compilation or static AST rules, the error banner displays while the active match keeps running uninterrupted.
* **Deterministic Replay Inspector:** Click **Inspect Replay** in the preview header to re-execute the recorded `MatchLog` from step `0`, comparing every `stateDigest` and per-viewer `messagesDigest` and allowing frame-by-frame inspection of hidden vs projected state.

### Step 3: Build & Validate Dual Artifacts

```bash
plugin-cli build
```

Produces three verified outputs in `dist/`:
1. **`dist/index.html`** (`<= 32 KiB`): One file with every script and stylesheet inlined. The build puts this policy first in `<head>`:
   ```html
   <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;">
   ```
   It refuses remote scripts and styles, scripts that use `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource`, `WebTransport`, `RTCPeerConnection`, `navigator.sendBeacon` or `import()`, and any import of the server rules.
2. **`dist/rules.bundle.mjs`** (`<= 512 KiB`, and `<= 128 KiB` with gzip): Self-contained synchronous ESM rules bundle with no imports. The build refuses these names, also as names of your own variables:
   * time and randomness: `Date`, `performance`, `Math.random`, `setTimeout`, `setInterval`, `setImmediate`
   * network and workers: `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource`, `Worker`
   * page and storage: `window`, `document`, `navigator`, `localStorage`, `sessionStorage`
   * Node.js: `process`, `require`, `Buffer`
   * code loading and engine internals: `eval`, `Function`, `import()`, `globalThis`, `WeakRef`, `FinalizationRegistry`
3. **`dist/multiplayer.manifest.json`**: Contains `pluginId`, `version`, `profile`, `clientSha256`, `rulesSha256`, and declared capabilities (`["multiplayer.room.match"]`), ready for **Forge Creator Studio** validation and dual-artifact signing.

These source checks give early feedback. The sandboxed iframe, its policy and the rules sandbox are what enforce the limits.

> **Publishing Note:** Calling `plugin-cli publish` inside a multiplayer project intentionally exits with code `1` and directs you to **Forge Creator Studio**, because all authoritative multiplayer releases require Gauntlet `G-MP-01..06` dual-artifact attestation and Sentinel approval.

---

## 4. Complete Command Reference

| Command | Options | Description |
| --- | --- | --- |
| `plugin-cli create [name]` | `--template <id>` | Creates a collaborative plugin (`vanilla`, `react`, `vue`) and asks for whatever you did not pass. With `mp-turn-table-v1`, `mp-realtime-arena-v1` or `mp-social-stage-v1`, creates that multiplayer starter without questions; `name` is then required and must be 3 to 64 lowercase letters, digits or hyphens. |
| `plugin-cli dev` | `--port <port>` (`5173`)<br/>`--plugin-id <id>`<br/>`--seats <count>` (`4`)<br/>`--seed <64-hex>` | Launches the multi-seat QuickJS split preview for multiplayer projects (or registers `devURL` with `@multyverz/plugin-server` for standard collaborative plugins). |
| `plugin-cli build` | none | Compiles, scans, and hashes a multiplayer project into `dist/index.html`, `dist/rules.bundle.mjs`, and `dist/multiplayer.manifest.json`. |
| `plugin-cli publish` | `--version <version>`<br/>`--upload` (default)<br/>`--no-upload` | Uploads `dist/` to the configured `@multyverz/plugin-server` registry (`POST /v2/plugins/:id/publish`) and publishes it. Refuses multiplayer projects. |
| `plugin-cli list` | none | Lists all plugins registered to your organization on the configured `@multyverz/plugin-server`. |
| `plugin-cli delete <plugin-id>` | none | Asks for confirmation, then deletes a plugin registration from the configured `@multyverz/plugin-server`. |
| `plugin-cli init-server` | `--dir <directory>` | Scaffolds a standalone `@multyverz/plugin-server` for local development, with its Convex functions and a private `.env` that has a generated `CONVEX_SERVER_SECRET`. |
| `plugin-cli config set <key> <value>` | `key`: `server` \| `api-key` | Saves the setting in `~/.multyverz/plugin-cli.json`. Secrets are printed as `***` and their last 4 characters (only `***` when 8 characters or shorter). |
| `plugin-cli config get` | none | Prints the server URL, the masked API key and the config file path. |

`plugin-cli --version` prints the CLI version, and `plugin-cli <command> --help` lists the options of a command.

### Stored Credentials & CI Environment Variables

The API key saved by `plugin-cli config set` is stored as plain text in `~/.multyverz/plugin-cli.json`. On macOS and Linux the folder has mode `0700` and the file mode `0600`, so only your user can read them. On Windows they have the permissions of your user profile. For stateless CI pipelines, set `PLUGIN_CLI_SERVER_URL` and `PLUGIN_CLI_API_KEY` in the process environment to override `~/.multyverz/plugin-cli.json` without writing credentials to disk. The key can manage every plugin in your organization: never put it in a plugin or in browser code.
