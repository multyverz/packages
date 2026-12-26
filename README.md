# `@multyverz/*` Packages

Official monorepo for all public `@multyverz/*` npm packages and Bit Cloud components (`https://bit.cloud/multyverz`).

## Package & Component Matrix

| Package | Version | License | Bit Cloud Component | Description |
| --- | --- | --- | --- | --- |
| [`@multyverz/plugin-core`](./packages/plugin-core) | `1.0.6` | `MIT` | npm only | Host-side plugin registry loader, `_multyverz` `postMessage` bridge, and `StoreSyncManager` |
| [`@multyverz/plugin-sdk`](./packages/plugin-sdk) | `1.0.1` | `MIT` | npm only | Zero-dependency guest iframe SDK for room presence, custom events, and synchronized stores |
| [`@multyverz/plugin-server`](./packages/plugin-server) | `1.1.3` | `MIT` | npm only | Self-hosted Express + Convex + S3/local plugin registry and static bundle server |
| [`@multyverz/plugin-cli`](./packages/plugin-cli) | `1.1.0` | `MIT` | npm only | CLI scaffolder, multi-seat QuickJS-WASM multiplayer preview, and three-file multiplayer builder |
| [`@multyverz/multiplayer-protocol`](./packages/multiplayer-protocol) | `1.0.2` | `MIT` | `multyverz.multiplayer/multiplayer-protocol` | Zero-dependency wire contracts, profile ceilings, intent validator, and `./fairness` match RNG |
| [`@multyverz/multiplayer-rules-sdk`](./packages/multiplayer-rules-sdk) | `1.0.2` | `MIT` | `multyverz.multiplayer/multiplayer-rules-sdk` | `defineMultiplayerRules`, determinism globals harness, bot fuzzer, and replay verifier |
| [`@multyverz/multiplayer-plugin-adapter`](./packages/multiplayer-plugin-adapter) | `1.0.2` | `MIT` | `multyverz.multiplayer/multiplayer-plugin-adapter` | Zero-network `sandbox="allow-scripts"` iframe client (`createMultiplayerPluginClient`) |
| [`@multyverz/fair-randomness`](./packages/fair-randomness) | `1.0.2` | `Apache-2.0` | `multyverz.fairness/fair-randomness` | `MVZ-PFG-v1` canonical JSON, `HMAC-SHA256` rejection sampler, `drand` `BLS12-381` verifier, and `verifySettlementReceipt` |
| [`@multyverz/combat`](./packages/combat) | `1.0.0` | `Apache-2.0` | `multyverz.combat/combat` | Deterministic `60 Hz` two-fighter simulation, 5-point `skeletalContact`, rollback `createHistory`, and `projectState` |

## Topological Publish Order

Always pack and publish with `pnpm` (so `workspace:^` and `workspace:*` rewrite to exact semver ranges) in strict dependency order:

1. **Tier 0 (zero workspace runtime dependencies):**
   * `@multyverz/multiplayer-protocol` (`1.0.2`)
   * `@multyverz/plugin-core` (`1.0.6`)
   * `@multyverz/plugin-sdk` (`1.0.1`)
   * `@multyverz/plugin-server` (`1.1.3`)
   * `@multyverz/fair-randomness` (`1.0.2`)
   * `@multyverz/combat` (`1.0.0`)
2. **Tier 1 (depends on `@multyverz/multiplayer-protocol`):**
   * `@multyverz/multiplayer-rules-sdk` (`1.0.2`)
   * `@multyverz/multiplayer-plugin-adapter` (`1.0.2`)
3. **Tier 2 (runtime dependencies on `multiplayer-protocol`, `multiplayer-rules-sdk`, and `plugin-core`; `multiplayer-plugin-adapter` is a test/dev dependency):**
   * `@multyverz/plugin-cli` (`1.1.0`)

## Bit Cloud Workspace (`bit/`)

All five Bit Cloud components (`multyverz.multiplayer/{multiplayer-protocol,multiplayer-rules-sdk,multiplayer-plugin-adapter}`, `multyverz.fairness/fair-randomness`, and `multyverz.combat/combat`) are tracked in the self-contained [`bit/`](./bit) workspace (`bit/workspace.jsonc` and `bit/.bitmap`, synchronized from `packages/*` via `pnpm run bit:sync` and verified via `pnpm run bit:verify`).

## Development & Release Gate

```bash
pnpm install
pnpm run release:gate
```

`pnpm run release:gate` first runs `pnpm run bit:verify` (`scripts/verify-bit-workspace.mjs`), which regenerates every Bit component tree into a temporary directory, fails on any file that is missing, extra or different in `bit/`, and checks `bit/.bitmap` scopes, `rootDir`s, staged versions and the `@noble/curves` pin against the package manifests. It then compiles all 9 packages from source, runs strict TypeScript checks, executes every unit and QuickJS-WASM integration test suite, packs all 9 `.tgz` tarballs into `artifacts/tarballs/`, and runs `scripts/audit-publish-tarballs.mjs` to verify compiled entrypoints, `.d.ts` declarations, rewritten semver dependencies, `LICENSE` and `README.md` presence, and copy/security hygiene inside every tarball.
