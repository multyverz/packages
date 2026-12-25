export interface PluginRecord {
  id: string
  org_id: string
  name: string
  description: string | null
  picture: string | null
  base_url: string
  dev_url: string | null
  version: string
  published: boolean
  private: boolean
  staggered: boolean
  tags: string[]
  type: string
  created_at: string
  updated_at: string
}

export interface PresetAssignment {
  id: string
  plugin_id: string
  preset_id: string
  access_control: 'FULL_ACCESS' | 'VIEW_ONLY'
}

interface AssetRecord {
  content_type: string
  size_bytes: number
}

// ─── Raw Convex HTTP helpers ─────────────────────────────────────────────────

export function convexConfig() {
  const url = process.env['CONVEX_URL']
  const serverSecret = process.env['CONVEX_SERVER_SECRET']
  if (!url) throw new Error('CONVEX_URL must be set')
  if (!serverSecret) throw new Error('CONVEX_SERVER_SECRET must be set')
  return { url, serverSecret }
}

async function convexCall(kind: 'query' | 'mutation', path: string, args: Record<string, unknown>): Promise<any> {
  const { url, serverSecret } = convexConfig()
  const res = await fetch(`${url}/api/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, args: { ...args, serverSecret }, format: 'json' }),
  })
  // Backend validation errors may echo arguments, including the server secret.
  if (!res.ok) throw new Error(`Convex ${kind} ${path} failed (${res.status})`)
  const json = await res.json() as { status: string; value: unknown }
  if (json.status !== 'success') throw new Error(`Convex ${kind} ${path} failed`)
  return json.value
}

const convexQuery = convexCall.bind(null, 'query')
const convexMutation = convexCall.bind(null, 'mutation')

// ─── Helpers: map Convex docs to PluginRecord ────────────────────────────────

function toPluginRecord(doc: any): PluginRecord {
  return {
    id: doc._id,
    org_id: doc.orgId,
    name: doc.name,
    description: doc.description,
    picture: doc.picture,
    base_url: doc.baseUrl,
    dev_url: doc.devUrl,
    version: doc.version,
    published: doc.published,
    private: doc.isPrivate,
    staggered: doc.staggered,
    tags: doc.tags,
    type: doc.type,
    created_at: new Date(doc._creationTime).toISOString(),
    updated_at: new Date(doc._creationTime).toISOString(),
  }
}

// ─── Plugin queries ───────────────────────────────────────────────────────────

export async function getPluginsByOrg(orgId: string, published?: boolean): Promise<PluginRecord[]> {
  const docs = await convexQuery('plugins:getByOrg', { orgId, published })
  return (docs as any[]).map(toPluginRecord)
}

export async function getPluginById(id: string): Promise<PluginRecord | null> {
  const doc = await convexQuery('plugins:getByStringId', { id })
  if (!doc) return null
  return toPluginRecord(doc)
}

export async function createPlugin(
  orgId: string,
  input: Omit<PluginRecord, 'id' | 'org_id' | 'created_at' | 'updated_at'>,
): Promise<PluginRecord> {
  const doc = await convexMutation('plugins:create', {
    orgId,
    name: input.name,
    description: input.description,
    picture: input.picture,
    baseUrl: input.base_url,
    devUrl: input.dev_url,
    version: input.version,
    published: input.published,
    isPrivate: input.private,
    staggered: input.staggered,
    tags: input.tags,
    type: input.type,
  })
  return toPluginRecord(doc)
}

export async function updatePlugin(
  id: string,
  input: Partial<Omit<PluginRecord, 'id' | 'org_id' | 'created_at' | 'updated_at'>>,
): Promise<PluginRecord> {
  const updates: Record<string, unknown> = { id }
  if (input.name !== undefined) updates['name'] = input.name
  if (input.description !== undefined) updates['description'] = input.description
  if (input.picture !== undefined) updates['picture'] = input.picture
  if (input.base_url !== undefined) updates['baseUrl'] = input.base_url
  if (input.dev_url !== undefined) updates['devUrl'] = input.dev_url
  if (input.version !== undefined) updates['version'] = input.version
  if (input.published !== undefined) updates['published'] = input.published
  if (input.private !== undefined) updates['isPrivate'] = input.private
  if (input.staggered !== undefined) updates['staggered'] = input.staggered
  if (input.tags !== undefined) updates['tags'] = input.tags
  if (input.type !== undefined) updates['type'] = input.type

  const doc = await convexMutation('plugins:update', updates)
  return toPluginRecord(doc)
}

export async function deletePlugin(id: string): Promise<void> {
  await convexMutation('plugins:remove', { id })
}

// ─── Preset assignments ──────────────────────────────────────────────────────

export async function getPresetAssignments(presetId: string): Promise<PresetAssignment[]> {
  const docs = await convexQuery('presets:getByPreset', { presetId })
  return (docs as any[]).map((doc: any) => ({
    id: doc._id,
    plugin_id: doc.pluginId,
    preset_id: doc.presetId,
    access_control: doc.accessControl,
  }))
}

export async function upsertPresetAssignment(
  pluginId: string,
  presetId: string,
  accessControl: 'FULL_ACCESS' | 'VIEW_ONLY',
): Promise<void> {
  await convexMutation('presets:upsert', { pluginId, presetId, accessControl })
}

export async function deletePresetAssignment(
  pluginId: string,
  presetId: string,
): Promise<void> {
  await convexMutation('presets:remove', { pluginId, presetId })
}

// ─── API Keys ────────────────────────────────────────────────────────────────

export async function getApiKeyByHash(
  keyHash: string,
): Promise<{ org_id: string; revoked_at: string | null } | null> {
  const doc = await convexQuery('apiKeys:getByKeyHash', { keyHash })
  if (!doc) return null
  return { org_id: doc.orgId, revoked_at: doc.revokedAt }
}

export async function updateApiKeyLastUsed(keyHash: string): Promise<void> {
  await convexMutation('apiKeys:updateLastUsed', {
    keyHash,
    lastUsed: new Date().toISOString(),
  })
}

// ─── Assets ──────────────────────────────────────────────────────────────────

export async function getAsset(
  pluginId: string,
  version: string,
  filePath: string,
): Promise<AssetRecord | null> {
  const doc = await convexQuery('assets:getAsset', { pluginId, version, filePath })
  if (!doc) return null
  return { content_type: doc.contentType, size_bytes: doc.sizeBytes }
}

export async function insertAssets(
  assets: Array<{
    pluginId: string
    version: string
    filePath: string
    storageKey: string
    contentType: string
    sizeBytes: number
  }>,
): Promise<void> {
  await convexMutation('assets:insertAssets', { assets })
}
