# `@multyverz/plugin-server`

Standalone Express registry and static bundle server for self-hosted Multyverz Plugin Fabric deployments, featuring SHA-256 Bearer API key authentication, Convex persistence, dev-URL hot reloading, and pluggable local filesystem or S3 / Cloudflare R2 asset storage.

* **npm:** `@multyverz/plugin-server` (`1.1.3`)
* **Entrypoint:** `createApp()` (Express application factory) + standalone CLI server (`node dist/index.js`)
* **Bundled Schema:** `convex/` directory included in package for instant Convex backend deployment
* **License:** `MIT`

> **Note on Multyverz World Host vs Self-Hosted Rooms:**
> Production properties inside the Multyverz 3D world use the built-in `/api/v2/plugins` Neon/PostgreSQL registrar and Forge Creator Studio pipeline. `@multyverz/plugin-server` is provided for standalone development environments, custom `@multyverz/plugin-core` host apps, and self-hosted enterprise rooms.

---

## 1. Installation & Quickstart

### Configure the backend

Install the server and its Convex peer in a Node project. Copy `convex.json` and the `convex/` directory from the installed package to a dedicated backend project with the same Convex dependency. Configure that deployment with a high-entropy `CONVEX_SERVER_SECRET` and deploy the bundled schema and functions. Set the same secret and the deployment URL in the Express process before calling `createApp()` or starting `node dist/index.js`. Never send the secret to plugins or browsers.

### Embed Programmatically in Node.js

```bash
npm install @multyverz/plugin-server convex@^1.52.0
```

```ts
import { createApp } from '@multyverz/plugin-server'

const app = createApp()
const port = Number(process.env.PORT ?? 3001)

app.listen(port, () => {
  console.log(`Plugin registry listening on http://localhost:${port}`)
})
```

---

## 2. Environment Variables

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `PORT` | `3001` | No | HTTP listen port when started directly. |
| `CONVEX_URL` | unset | Yes | Convex deployment base URL for the HTTP API. |
| `CONVEX_SERVER_SECRET` | unset | Yes | Shared backend secret checked on every query and mutation, including in development. |
| `ALLOWED_ORIGINS` | empty | No | Comma-separated allowed CORS origins. Empty allows all. Requests without Origin are accepted. Allowed asset requests receive a wildcard response header. |
| `NODE_ENV` | unset | No | Only `development` enables the local authentication options below. |
| `SKIP_AUTH` | `false` | No | In development only, `true` bypasses Bearer and plugin ownership checks. Takes precedence over the static token. Use only on an isolated local server. |
| `DEFAULT_ORG_ID` | `"dev-org"` | Dev only | Organization ID attached to requests in `SKIP_AUTH` or `API_KEY_SECRET` local development mode. |
| `API_KEY_SECRET` | unset | Dev only | When set in `NODE_ENV=development` (and `SKIP_AUTH` is not `true`), `requireDevAuth` accepts this static Bearer token while still enforcing `DEFAULT_ORG_ID` ownership. |
| `STORAGE_ADAPTER` | `"local"` | No | Asset backend selector: `"local"`, `"s3"`, or `"r2"`. |
| `STORAGE_LOCAL_PATH` | `"./plugin-assets"` | Local | Filesystem directory for uploaded plugin bundles when `STORAGE_ADAPTER=local`. |
| `STORAGE_PUBLIC_URL` | `http://localhost:${PORT}` (`local`) / required (`s3`, `r2`) | Required for `s3` / `r2` | Public URL prefix written into `baseURL` on upload (`${STORAGE_PUBLIC_URL}/assets/${pluginId}/${version}` when `STORAGE_ADAPTER=local`, or `${STORAGE_PUBLIC_URL}/${pluginId}/${version}` when `STORAGE_ADAPTER` is `s3` or `r2`). Trailing slashes are stripped automatically. |
| `STORAGE_S3_BUCKET` | `"multiverz-plugin-fabric"` | S3 / R2 | Target S3 or Cloudflare R2 bucket name. |
| `STORAGE_S3_REGION` | `"auto"` | S3 / R2 | AWS region (use `"auto"` for Cloudflare R2). |
| `STORAGE_S3_ACCESS_KEY` | `""` | S3 / R2 | S3 / R2 access key ID. |
| `STORAGE_S3_SECRET_KEY` | `""` | S3 / R2 | S3 / R2 secret access key. |
| `STORAGE_S3_ENDPOINT` | unset | R2 / MinIO | Custom S3-compatible endpoint URL (for example `https://<account>.r2.cloudflarestorage.com`). |

---

## 3. Authentication Model

Outside the explicit development bypass, every `/v2/plugins/*` route requires:

```http
Authorization: Bearer <raw-org-api-key>
```

The default `requireAuth` middleware looks up the hexadecimal SHA-256 hash of the raw token in the Convex `apiKeys` table. Provision keys administratively with `keyHash`, `orgId`, `revokedAt: null` and `lastUsed: null`. Store only the hash. The server rejects revoked keys, records `lastUsed` asynchronously and binds the key's `orgId` to the request.

Every plugin ID route checks ownership before reading or modifying the plugin, including publication, dev overrides and preset assignments. Missing and cross-organization records both return `404`. Invalid IDs and versions return `400`. Each must match `/^[A-Za-z0-9._-]{1,64}$/` and cannot be `.` or `..`. Asset paths are normalized relative to the version directory. Backslashes, null bytes, colons, parent segments and duplicate normalized upload paths are rejected.

---

## 4. Complete HTTP API Reference

### `GET /health`
Unauthenticated health probe.
* **Response `200`:** `{ "status": "ok", "timestamp": "2026-12-24T00:00:00.000Z" }`

### `GET /v2/plugins/user`
Lists the authenticated organization's published plugins and unpublished drafts together. Use `?published=true` for releases or `?published=false` for drafts. Other values return `400`. The query returns the newest **500 matching records** at most, after filtering, with no pagination. When `devUrl` is set it overrides `baseURL`.
* **Response `200`:** `{ "success": true, "data": ServerPluginRecord[] }`

### `GET /v2/plugins/:id`
Fetches a single plugin record by ID.
* **Response `200`:** `{ "success": true, "data": ServerPluginRecord }`
* **Response `404`:** `{ "success": false, "error": "Plugin not found" }`

### `POST /v2/plugins`
Registers a new plugin record under `req.orgId`.
* **Request Body (Zod-validated JSON):**
  ```json
  {
    "name": "Whiteboard",
    "description": "Collaborative vector canvas",
    "baseURL": "https://plugins.example.com/assets/whiteboard/1.0.0",
    "picture": "https://plugins.example.com/icons/whiteboard.png",
    "staggered": false,
    "private": false,
    "published": false,
    "tags": ["collaboration", "canvas"]
  }
  ```
* **Response `201`:** `{ "success": true, "data": ServerPluginRecord }`

### `PUT /v2/plugins/:id`
Partially updates `name`, `description`, `baseURL`, `picture`, `staggered`, or `tags`.

### `DELETE /v2/plugins/:id`
Removes a plugin registration.
* **Response `200`:** `{ "success": true }`

### `POST /v2/plugins/:id/publish`
Publishes a new version (`multipart/form-data`, up to `50 MiB` per file via `multer`):
* **With `files` attached:** Uploads every file under `${pluginId}/${version}/${relativePath}` to the configured `StorageAdapter` (`Cache-Control: public, max-age=31536000, immutable` on S3/R2), records asset metadata in the database, updates `base_url` via `storage.publicUrl("${pluginId}/${version}")` (`${STORAGE_PUBLIC_URL}/assets/${pluginId}/${version}` for `local`, `${STORAGE_PUBLIC_URL}/${pluginId}/${version}` for `s3`/`r2`), and sets `published: true`.
* **Without `files` (metadata-only):** Marks `published: true` and updates `version` while keeping the self-hosted `base_url`.

### `POST /v2/plugins/:id/presets/:presetId` & `DELETE /v2/plugins/:id/presets/:presetId`
Assigns or removes role-preset permissions (`{ "accessControl": "FULL_ACCESS" | "VIEW_ONLY" }`).

### `POST /v2/plugins/:id/dev`
Sets or clears a live local development override URL (`{ "devURL": "http://localhost:5173" }` or `{ "devURL": null }`), used by `plugin-cli dev`.

### `GET /assets/*`
Public static asset delivery route (`Access-Control-Allow-Origin: *`) serving registered files from the configured storage adapter.
